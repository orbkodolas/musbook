import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword } from './password.mjs'

const REG = {
  fullName: 'Teszt Elek',
  email: 'cookie@example.com',
  password: 'Jelszo1',
  username: 'cookieember',
  birthDate: '1990.05.10',
  legalAccepted: true,
}

async function start({ isProd = true, authV2 = true } = {}) {
  const sent = []
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, {
    isProd,
    authV2,
    mailer: async (mail) => { sent.push(mail) },
  })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (path, { method = 'GET', body, cookie, ownerToken, headers = {} } = {}) => {
    const finalHeaders = { ...headers }
    if (cookie) finalHeaders.cookie = cookie
    if (ownerToken) finalHeaders['x-owner-token'] = ownerToken
    if (body !== undefined) finalHeaders['Content-Type'] = 'application/json'
    const res = await fetch(`${base}${path}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const setCookies = res.headers.getSetCookie?.() || []
    return {
      status: res.status,
      body: await res.json().catch(() => ({})),
      setCookies,
      // "name=value" pair of the first session cookie, for Cookie headers.
      cookiePair: setCookies.map((c) => c.split(';')[0]).find((c) => c.includes('musbook_owner=')) || null,
    }
  }
  return { store, sent, base, api, close: () => new Promise((resolve) => server.close(resolve)) }
}

async function registerAndLogin(srv) {
  // Legacy password account from before email registration closed.
  const legacy = await srv.store.createOwnerAccount({
    id: crypto.randomUUID(), email: REG.email, name: REG.fullName, givenName: 'Elek',
    username: REG.username, birthDate: '1990-05-10', passwordHash: await hashPassword(REG.password),
    googleSub: null, registrationMethod: 'email', emailVerifiedAt: null, legalVersion: null,
  })
  const verifyToken = `mbv_${crypto.randomBytes(16).toString('hex')}`
  await srv.store.createAuthToken({ id: crypto.randomUUID(), ownerId: legacy.id, purpose: 'verify', token: verifyToken, expiresAt: Date.now() + 3600_000 })
  const verified = await srv.api('/api/owner/verify-email', { method: 'POST', body: { token: verifyToken } })
  assert.equal(verified.status, 200)
  const login = await srv.api('/api/owner/login', {
    method: 'POST',
    body: { email: REG.email, password: REG.password },
  })
  assert.equal(login.status, 200)
  return { verified, login }
}

test('production session cookie: __Host- name, httpOnly, Secure, SameSite=Lax, token not in body', async () => {
  const srv = await start()
  try {
    const { verified, login } = await registerAndLogin(srv)
    for (const res of [verified, login]) {
      assert.equal(res.body.ownerToken, undefined)
      const cookie = res.setCookies.find((c) => c.startsWith('__Host-musbook_owner='))
      assert.ok(cookie, 'session cookie is set')
      assert.match(cookie, /^__Host-musbook_owner=mbo_[0-9a-f]+;/)
      assert.match(cookie, /; Path=\//)
      assert.match(cookie, /; HttpOnly/)
      assert.match(cookie, /; Secure/)
      assert.match(cookie, /; SameSite=Lax/)
      assert.match(cookie, /; Max-Age=2592000/)
      assert.doesNotMatch(cookie, /Domain=/i)
    }
    // Cookie alone authenticates /me; the plain (subdomain-plantable)
    // name is ignored in production.
    const me = await srv.api('/api/owner/me', { cookie: login.cookiePair })
    assert.equal(me.status, 200)
    assert.equal(me.body.ownerToken, undefined)
    const plainName = login.cookiePair.replace('__Host-musbook_owner=', 'musbook_owner=')
    assert.equal((await srv.api('/api/owner/me', { cookie: plainName })).status, 401)
    // Cookie wins over a bogus header and is not rotated.
    const both = await srv.api('/api/owner/me', { cookie: login.cookiePair, ownerToken: 'mbo_bogus' })
    assert.equal(both.status, 200)
    assert.equal(both.setCookies.length, 0)
  } finally {
    await srv.close()
  }
})

test('CSRF: foreign Origin with cookie is 403, header auth and same-origin pass', async () => {
  const srv = await start()
  try {
    const { login } = await registerAndLogin(srv)
    const cookie = login.cookiePair
    const token = cookie.split('=')[1]
    const write = { method: 'POST', body: { panel: 'musbook' } }

    const foreign = await srv.api('/api/owner/notifications/read-all', {
      ...write, cookie, headers: { Origin: 'https://evil.example' },
    })
    assert.equal(foreign.status, 403)
    assert.equal(foreign.body.code, 'csrf_origin_mismatch')

    const fetchSite = await srv.api('/api/owner/notifications/read-all', {
      ...write, cookie, headers: { 'Sec-Fetch-Site': 'cross-site' },
    })
    assert.equal(fetchSite.status, 403)

    // Same host over https (the production page) passes.
    const host = new URL(srv.base).host
    const sameOrigin = await srv.api('/api/owner/notifications/read-all', {
      ...write, cookie, headers: { Origin: `https://${host}`, 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(sameOrigin.status, 200)

    // Legacy header auth is not an ambient credential: a foreign
    // Origin does not block it (no cookie presented).
    const headerAuth = await srv.api('/api/owner/notifications/read-all', {
      ...write, ownerToken: token, headers: { Origin: 'https://evil.example' },
    })
    assert.equal(headerAuth.status, 200)

    // Reads are not CSRF-checked.
    const read = await srv.api('/api/owner/me', { cookie, headers: { Origin: 'https://evil.example' } })
    assert.equal(read.status, 200)

    // Credential POSTs reject foreign Origins even without a cookie
    // (login CSRF), but same-origin and non-browser calls pass.
    for (const [path, body] of [
      ['/api/owner/login', { email: REG.email, password: REG.password }],
      ['/api/owner/register', REG],
      ['/api/owner/forgot-password', { email: REG.email }],
    ]) {
      const res = await srv.api(path, { method: 'POST', body, headers: { Origin: 'https://evil.example' } })
      assert.equal(res.status, 403, path)
      assert.equal(res.body.code, 'csrf_origin_mismatch', path)
    }
    const forgot = await srv.api('/api/owner/forgot-password', {
      method: 'POST', body: { email: REG.email }, headers: { Origin: `https://${host}` },
    })
    assert.equal(forgot.status, 200)
  } finally {
    await srv.close()
  }
})

test('legacy header token is exchanged once on /me, rotated into the cookie', async () => {
  const srv = await start()
  try {
    const legacyToken = `mbo_${crypto.randomBytes(12).toString('hex')}`
    await srv.store.upsertOwner({
      id: crypto.randomUUID(),
      email: 'legacy@example.com',
      name: 'Legacy Gazda',
      givenName: 'Legacy',
      sessionToken: legacyToken,
    })
    const me = await srv.api('/api/owner/me', { ownerToken: legacyToken })
    assert.equal(me.status, 200)
    assert.equal(me.body.ownerToken, undefined)
    assert.ok(me.cookiePair?.startsWith('__Host-musbook_owner=mbo_'))
    assert.notEqual(me.cookiePair.split('=')[1], legacyToken)
    // The old token is dead, the new cookie works.
    assert.equal((await srv.api('/api/owner/me', { ownerToken: legacyToken })).status, 401)
    assert.equal((await srv.api('/api/owner/me', { cookie: me.cookiePair })).status, 200)
  } finally {
    await srv.close()
  }
})

test('logout, password reset and account deletion clear the cookie', async () => {
  const srv = await start()
  try {
    const { login } = await registerAndLogin(srv)
    const host = new URL(srv.base).host
    const sameOrigin = { Origin: `https://${host}` }

    const logout = await srv.api('/api/owner/logout', {
      method: 'POST', body: {}, cookie: login.cookiePair, headers: sameOrigin,
    })
    assert.equal(logout.status, 200)
    assert.ok(logout.setCookies.some((c) => c.startsWith('__Host-musbook_owner=;') && /Max-Age=0/.test(c) && /Secure/.test(c)))
    assert.ok(logout.setCookies.some((c) => c.startsWith('musbook_owner=;') && /Max-Age=0/.test(c)))
    // Server-side session is revoked too, not just the cookie.
    assert.equal((await srv.api('/api/owner/me', { cookie: login.cookiePair })).status, 401)

    const relogin = await srv.api('/api/owner/login', {
      method: 'POST', body: { email: REG.email, password: REG.password },
    })
    assert.equal(relogin.status, 200)
    await srv.api('/api/owner/forgot-password', { method: 'POST', body: { email: REG.email } })
    const resetToken = srv.sent.at(-1).text.match(/reset-password\/(mbr_[0-9a-f]+)/)[1]
    const reset = await srv.api('/api/owner/reset-password', {
      method: 'POST',
      body: { token: resetToken, password: 'UjJelszo2' },
      cookie: relogin.cookiePair,
      headers: sameOrigin,
    })
    assert.equal(reset.status, 200)
    assert.ok(reset.setCookies.some((c) => c.startsWith('__Host-musbook_owner=;') && /Max-Age=0/.test(c)))
    assert.equal((await srv.api('/api/owner/me', { cookie: relogin.cookiePair })).status, 401)

    const finalLogin = await srv.api('/api/owner/login', {
      method: 'POST', body: { email: REG.email, password: 'UjJelszo2' },
    })
    assert.equal(finalLogin.status, 200)
    const deleted = await srv.api('/api/owner/account', {
      method: 'DELETE',
      body: { email: REG.email, password: 'UjJelszo2' },
      cookie: finalLogin.cookiePair,
      headers: sameOrigin,
    })
    assert.equal(deleted.status, 200)
    assert.ok(deleted.setCookies.some((c) => c.startsWith('__Host-musbook_owner=;') && /Max-Age=0/.test(c)))
  } finally {
    await srv.close()
  }
})

test('development cookie: plain name without Secure, dev-login sets it, logout clears it', async () => {
  const srv = await start({ isProd: false, authV2: false })
  try {
    const dev = await srv.api('/api/owner/dev-login', { method: 'POST', body: { name: 'Fejlesztői Gazda' } })
    assert.equal(dev.status, 200)
    assert.equal(dev.body.ownerToken, undefined)
    const cookie = dev.setCookies.find((c) => c.startsWith('musbook_owner='))
    assert.ok(cookie, 'dev session cookie is set')
    assert.match(cookie, /; HttpOnly/)
    assert.match(cookie, /; SameSite=Lax/)
    assert.doesNotMatch(cookie, /; Secure/)
    assert.equal((await srv.api('/api/owner/me', { cookie: dev.cookiePair })).status, 200)

    const logout = await srv.api('/api/owner/logout', { method: 'POST', body: {}, cookie: dev.cookiePair })
    assert.equal(logout.status, 200)
    assert.ok(logout.setCookies.some((c) => c.startsWith('musbook_owner=;') && /Max-Age=0/.test(c)))
    assert.equal((await srv.api('/api/owner/me', { cookie: dev.cookiePair })).status, 401)
  } finally {
    await srv.close()
  }
})
