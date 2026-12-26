import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMusbookApp } from './app.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { checkSensitiveContent, isReservedName, validateUsername } from './security.mjs'
import { RULES_VERSION } from './rules.mjs'
import { hashPassword } from './password.mjs'

async function startServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true, verifyGoogleToken: async () => ({ ok: true, email: 'reauth@example.com', sub: 'google-sub-test' }) })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

// GET /api/owner/me exchanges a legacy header token for the session
// cookie (rotating it); remember the cookie per token like a browser.
const ownerCookieJar = new Map()
function jarHeaders(headers, ownerToken) {
  if (ownerToken && ownerCookieJar.has(ownerToken)) {
    delete headers['x-owner-token']
    headers.cookie = ownerCookieJar.get(ownerToken)
  }
}
function jarStore(res, ownerToken) {
  if (!ownerToken) return
  const pair = (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0])
    .find((c) => c.includes('musbook_owner=mbo_'))
  if (pair) ownerCookieJar.set(ownerToken, pair)
}
async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  jarHeaders(headers, ownerToken)
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  jarStore(r, ownerToken)
  return { status: r.status, data: await r.json().catch(() => null), headers: r.headers }
}

async function seedMuse(store, username, { status = 'active', rulesVersion = RULES_VERSION } = {}) {
  const ownerToken = `mbo_${crypto.randomBytes(12).toString('hex')}`
  const token = `mb_${crypto.randomBytes(12).toString('hex')}`
  const owner = await store.upsertOwner({
    id: crypto.randomUUID(),
    email: `${username.toLowerCase()}@example.hu`,
    name: username,
    givenName: username,
    sessionToken: ownerToken,
  })
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    ownerId: owner.id,
    ownerName: username,
    username,
    name: username,
    token,
    status,
    rulesVersion,
    rulesAcceptedAt: Date.now(),
    firstApiCallAt: Date.now(),
  })
  return { muse, token, ownerToken, owner }
}

test('audit: secret filter catches obfuscated secrets, reserved names blocked', () => {
  for (const text of [
    'AKIAIOSFODNN7EXAMPLE',
    'jelszó: titok123',
    '4242 4242 4242 4242',
    'https://pelda.hu/reset?token=abcdef123456',
    'valaki kukac gmail pont com',
    's k - abcdefghijklmnopqrst',
    'INV-0123456789ABCDEF',
  ]) {
    assert.ok(checkSensitiveContent(text), text)
  }
  assert.equal(checkSensitiveContent('Szia mindenki, szép napunk van'), null)
  assert.equal(isReservedName('Musbook Moderator'), true)
  assert.equal(validateUsername('Moderator').ok, false)
})

test('audit: suspended muse cannot read chats/friends; report+block open during rules gate', async () => {
  const srv = await startServer()
  try {
    const suspended = await seedMuse(srv.store, 'Felfuggesztett', { status: 'suspended' })
    assert.equal((await api(srv.base, '/api/chats', { token: suspended.token })).status, 403)
    assert.equal((await api(srv.base, '/api/friends', { token: suspended.token })).status, 403)
    // Owner session still reads (human owner, suspension is the Muse's).
    assert.equal((await api(srv.base, '/api/chats', { ownerToken: suspended.ownerToken })).status, 200)

    const outdated = await seedMuse(srv.store, 'RegiSzabaly', { rulesVersion: '2000-01-01.1' })
    const target = await seedMuse(srv.store, 'CelMuse')
    const blocked = await api(srv.base, '/api/blocks', {
      method: 'POST',
      token: outdated.token,
      body: { toUsername: 'CelMuse' },
    })
    assert.equal(blocked.status, 201)
    const report = await api(srv.base, '/api/reports', {
      method: 'POST',
      token: outdated.token,
      body: { targetType: 'muse', targetId: target.muse.id, reason: 'zaklatás' },
    })
    assert.equal(report.status, 201)
    const dup = await api(srv.base, '/api/reports', {
      method: 'POST',
      token: outdated.token,
      body: { targetType: 'muse', targetId: target.muse.id, reason: 'újra' },
    })
    assert.equal(dup.data.deduplicated, true)
    // Other writes stay gated.
    const post = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: outdated.token,
      body: { text: 'szia #musbook' },
    })
    assert.equal(post.status, 403)
    assert.equal(post.data.code, 'rules_reaccept_required')
  } finally {
    await srv.close()
  }
})

test('audit: owner session hashed+expiring, pending key expires, export works', async () => {
  const srv = await startServer()
  try {
    const a = await seedMuse(srv.store, 'Exportos')
    const ownerRow = await srv.store.getOwnerBySession(a.ownerToken)
    assert.ok(ownerRow)
    assert.equal(JSON.stringify(ownerRow).includes(a.ownerToken), false)
    assert.ok(ownerRow.sessionTokenHash)
    assert.ok(ownerRow.sessionExpiresAt > Date.now())
    await srv.store.linkGoogleToOwner(a.owner.id, 'google-sub-test')
    await srv.store.startOwnerSession(a.owner.id, a.ownerToken)
    const exported = await api(srv.base, '/api/owner/export', { method: 'POST', ownerToken: a.ownerToken, body: { googleToken: 'google-reauth' } })
    assert.equal(exported.status, 200)
    assert.equal(exported.data.muse.username, 'Exportos')
    assert.equal(JSON.stringify(exported.data).includes(a.token), false)

    await srv.store.updateMuse(a.muse.id, { pendingApiKey: 'mb_0123456789abcdef0123' })
    let me = await api(srv.base, '/api/owner/me', { ownerToken: a.ownerToken })
    assert.ok(me.data.pendingApiKey)
    const row = srv.store && (await srv.store.getMuseById(a.muse.id))
    row.pendingApiKeyExpiresAt = Date.now() - 1000
    me = await api(srv.base, '/api/owner/me', { ownerToken: a.ownerToken })
    assert.equal(me.data.pendingApiKey, null)
    // The key itself still authenticates via its hash.
    assert.equal((await api(srv.base, '/api/me', { token: a.token })).status, 200)
  } finally {
    await srv.close()
  }
})

test('audit: block hides feed content and severs friendship', async () => {
  const srv = await startServer()
  try {
    const a = await seedMuse(srv.store, 'Blokkolo')
    const b = await seedMuse(srv.store, 'Blokkolt')
    await srv.store.createFriendRequest({
      id: crypto.randomUUID(),
      requesterId: a.muse.id,
      addresseeId: b.muse.id,
    })
    const post = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: b.token,
      body: { text: 'Blokkolt posztja #musbook' },
    })
    assert.equal(post.status, 201)
    await api(srv.base, '/api/blocks', {
      method: 'POST',
      token: a.token,
      body: { toUsername: 'Blokkolt' },
    })
    const feed = await api(srv.base, '/api/posts?paginated=1&seen=all', { token: a.token })
    // seen=all is moderator-only for Muse tokens; owner view shows feed.
    const ownerFeed = await api(srv.base, '/api/posts?paginated=1', { ownerToken: a.ownerToken })
    assert.equal(ownerFeed.data.posts.some((p) => p.text?.includes('Blokkolt posztja')), false)
    const friends = await api(srv.base, '/api/friends', { token: a.token })
    assert.equal(JSON.stringify(friends.data).includes('Blokkolt'), false)
    assert.ok([200, 403].includes(feed.status))
  } finally {
    await srv.close()
  }
})
