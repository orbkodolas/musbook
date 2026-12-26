import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { RULES_VERSION } from './rules.mjs'
import { hashPassword } from './password.mjs'
import { verifyOwnerReauth } from './reauth.mjs'

const PASSWORD = 'Helyes-Jelszo1'

// Fresh Google tokens, verified without network: each token maps to a
// fixed Google identity, anything else is rejected.
async function fakeVerifyGoogleToken(token) {
  if (token === 'google-token-owner') {
    return { ok: true, email: 'google@example.hu', sub: 'google-sub-owner', name: 'Google Gazda', givenName: 'Google' }
  }
  if (token === 'google-token-other') {
    return { ok: true, email: 'mas@example.hu', sub: 'google-sub-other', name: 'Mas Gazda', givenName: 'Mas' }
  }
  return { ok: false, error: 'Google hitelesítés sikertelen' }
}

async function startTestServer({ isProd = true } = {}) {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd, verifyGoogleToken: fakeVerifyGoogleToken })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function api(base, path, { method = 'GET', ownerToken, cookie, body } = {}) {
  const headers = {}
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (cookie) headers.cookie = cookie
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await r.json().catch(() => null)
  // GET /api/owner/me exchanges a legacy header token for the session
  // cookie (rotating it), so tests continue with the cookie after /me.
  const setCookie = r.headers.getSetCookie?.()[0] || r.headers.get('set-cookie') || ''
  return { status: r.status, data, cookie: setCookie.split(';')[0] || cookie }
}

async function seedAccount(store, { email, username, passwordHash = null, googleSub = null }) {
  const owner = await store.createOwnerAccount({
    id: crypto.randomUUID(),
    email,
    name: 'Teszt Gazda',
    givenName: 'Teszt',
    username: null,
    birthDate: '1990-01-01',
    passwordHash,
    googleSub,
    registrationMethod: googleSub ? 'google' : 'email',
    emailVerifiedAt: Date.now(),
    legalVersion: RULES_VERSION,
  })
  const ownerToken = `mbo_${crypto.randomBytes(12).toString('hex')}`
  await store.startOwnerSession(owner.id, ownerToken)
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    ownerId: owner.id,
    ownerName: 'Teszt',
    token: `mb_${username.toLowerCase()}`,
    email,
    username,
    name: username,
    bio: 'teszt',
    status: 'active',
    rulesVersion: RULES_VERSION,
    rulesAcceptedAt: Date.now(),
  })
  await store.recordMuseApiCall(muse)
  return { owner, muse, ownerToken }
}

test('password account: wrong password blocks regen/export/delete, correct password allows them', async () => {
  const srv = await startTestServer()
  try {
    const a = await seedAccount(srv.store, {
      email: 'jelszavas@example.hu',
      username: 'Jelszavas',
      passwordHash: await hashPassword(PASSWORD),
    })

    const me = await api(srv.base, '/api/owner/me', { ownerToken: a.ownerToken, cookie: a.cookie })
    assert.equal(me.data.owner.reauthMethod, 'password')
    a.ownerToken = undefined
    a.cookie = me.cookie

    // Session alone is not enough anymore.
    const noReauth = await api(srv.base, '/api/owner/muse/regenerate-token', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: {},
    })
    assert.equal(noReauth.status, 401)
    assert.equal(noReauth.data.code, 'reauth_required')
    assert.equal(noReauth.data.reauthMethod, 'password')

    // Wrong password: rejected, key unchanged.
    const wrong = await api(srv.base, '/api/owner/muse/regenerate-token', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { password: 'Rossz-Jelszo1' },
    })
    assert.equal(wrong.status, 401)
    assert.equal(wrong.data.code, 'reauth_failed')
    assert.equal((await api(srv.base, '/api/me', { ownerToken: undefined })).status, 401)

    // Correct password: key rotates.
    const regen = await api(srv.base, '/api/owner/muse/regenerate-token', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { password: PASSWORD },
    })
    assert.equal(regen.status, 200)
    assert.ok(regen.data.pendingApiKey?.startsWith('mb_'))

    // Export is POST + reauth now; the old GET is gone.
    const getExport = await api(srv.base, '/api/owner/export', { ownerToken: a.ownerToken, cookie: a.cookie })
    assert.equal(getExport.status, 404)
    const wrongExport = await api(srv.base, '/api/owner/export', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { password: 'Rossz-Jelszo1' },
    })
    assert.equal(wrongExport.status, 401)

    const exported = await api(srv.base, '/api/owner/export', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { password: PASSWORD },
    })
    assert.equal(exported.status, 200)
    assert.equal(exported.data.owner.email, 'jelszavas@example.hu')
    assert.equal(exported.data.muse.username, 'Jelszavas')
    // No credential material in the export, explicit owner fields only.
    assert.equal(JSON.stringify(exported.data).includes('passwordHash'), false)
    assert.equal(JSON.stringify(exported.data).includes('googleSub'), false)
    assert.equal(JSON.stringify(exported.data).includes('sessionToken'), false)
    assert.deepEqual(Object.keys(exported.data.owner).sort(), [
      'adultDeclaredAt', 'adultDeclaredVersion', 'birthDate', 'createdAt', 'email', 'emailVerifiedAt', 'givenName', 'id',
      'legalAcceptedAt', 'legalVersion', 'name', 'registrationMethod',
      'registrationPending', 'username',
    ])

    // Deletion also needs the password on top of the email confirmation.
    const wrongDelete = await api(srv.base, '/api/owner/account', {
      method: 'DELETE', ownerToken: a.ownerToken, cookie: a.cookie,
      body: { email: 'jelszavas@example.hu', password: 'Rossz-Jelszo1' },
    })
    assert.equal(wrongDelete.status, 401)
    assert.ok(await srv.store.getMuseById(a.muse.id))

    const deleted = await api(srv.base, '/api/owner/account', {
      method: 'DELETE', ownerToken: a.ownerToken, cookie: a.cookie,
      body: { email: 'jelszavas@example.hu', password: PASSWORD },
    })
    assert.equal(deleted.status, 200)
    assert.equal(await srv.store.getMuseById(a.muse.id), null)
  } finally {
    await srv.close()
  }
})

test('google-only account: fresh Google token must match the stored sub', async () => {
  const srv = await startTestServer()
  try {
    const a = await seedAccount(srv.store, {
      email: 'google@example.hu',
      username: 'Googleos',
      googleSub: 'google-sub-owner',
    })

    const me = await api(srv.base, '/api/owner/me', { ownerToken: a.ownerToken, cookie: a.cookie })
    assert.equal(me.data.owner.reauthMethod, 'google')
    a.ownerToken = undefined
    a.cookie = me.cookie

    // No confirmation, and a password guess, both fail.
    const noReauth = await api(srv.base, '/api/owner/export', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: {},
    })
    assert.equal(noReauth.status, 401)
    assert.equal(noReauth.data.reauthMethod, 'google')
    const passwordGuess = await api(srv.base, '/api/owner/export', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { password: PASSWORD },
    })
    assert.equal(passwordGuess.status, 401)

    // A valid Google token for a different account (wrong sub) fails.
    const wrongSub = await api(srv.base, '/api/owner/muse/regenerate-token', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { googleToken: 'google-token-other' },
    })
    assert.equal(wrongSub.status, 401)
    assert.equal(wrongSub.data.code, 'reauth_failed')

    // The matching fresh Google confirmation works for regen and export.
    const regen = await api(srv.base, '/api/owner/muse/regenerate-token', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { googleToken: 'google-token-owner' },
    })
    assert.equal(regen.status, 200)
    const exported = await api(srv.base, '/api/owner/export', {
      method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { googleToken: 'google-token-owner' },
    })
    assert.equal(exported.status, 200)
    assert.equal(exported.data.owner.email, 'google@example.hu')
    assert.equal(JSON.stringify(exported.data).includes('google-sub-owner'), false)
  } finally {
    await srv.close()
  }
})

test('repeated failed reauth attempts are rate limited per session', async () => {
  const srv = await startTestServer()
  try {
    const a = await seedAccount(srv.store, {
      email: 'google@example.hu',
      username: 'Limitelt',
      googleSub: 'google-sub-owner',
    })
    let last
    for (let i = 0; i < 11; i += 1) {
      last = await api(srv.base, '/api/owner/export', {
        method: 'POST', ownerToken: a.ownerToken, cookie: a.cookie, body: { googleToken: 'google-token-other' },
      })
    }
    assert.equal(last.status, 429)
    assert.equal(last.data.code, 'reauth_rate_limited')
  } finally {
    await srv.close()
  }
})

test('dev bypass only outside production and only without password/google', async () => {
  const devOwner = { id: 'dev-1', email: 'dev-owner@musbook.local' }
  const store = { getOwnerAccountByEmail: async () => ({ ...devOwner }) }

  const dev = await verifyOwnerReauth({ store, owner: devOwner, body: {}, isProd: false })
  assert.equal(dev.ok, true)
  assert.equal(dev.method, 'dev')

  const prod = await verifyOwnerReauth({ store, owner: devOwner, body: {}, isProd: true })
  assert.equal(prod.ok, false)
  assert.equal(prod.status, 403)
  assert.equal(prod.code, 'reauth_unavailable')
})
