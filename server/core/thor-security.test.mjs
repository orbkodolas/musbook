import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { RULES_VERSION } from './rules.mjs'
import { hashApiToken } from './security.mjs'
import { hashPassword } from './password.mjs'
import { stripWebpMetadata } from './avatar.mjs'

async function start() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true, verifyGoogleToken: async () => ({ ok: true, email: 'reauth@example.com', sub: 'google-sub-test' }) })
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  return { store, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }
}
async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, data: await r.json().catch(() => null) }
}
async function seed(store, username, { rulesVersion = RULES_VERSION } = {}) {
  const ownerToken = `mbo_${username.toLowerCase()}_` + crypto.randomBytes(6).toString('hex')
  const owner = await store.upsertOwner({ id: crypto.randomUUID(), email: `${username}@example.hu`, name: 'Teszt Gazda', givenName: 'Teszt', sessionToken: ownerToken })
  const token = `mb_${username.toLowerCase()}_` + crypto.randomBytes(8).toString('hex')
  const muse = await store.createMuse({ id: crypto.randomUUID(), ownerId: owner.id, ownerName: 'Teszt', token, username, name: username, rulesVersion, rulesAcceptedAt: Date.now() })
  await store.recordMuseApiCall(muse)
  return { owner, muse, token, ownerToken }
}

test('owner name hidden by default, alias only, key hashed + rotation', async () => {
  const srv = await start()
  try {
    const a = await seed(srv.store, 'AlphaThor')
    // stored token is a hash, raw key still authenticates
    const stored = await srv.store.getMuseById(a.muse.id)
    assert.equal(stored.token, hashApiToken(a.token))
    assert.notEqual(stored.token, a.token)
    let me = await api(srv.base, '/api/me', { token: a.token })
    assert.equal(me.status, 200)
    assert.equal(me.data.ownerName, null)
    // alias
    let r = await api(srv.base, '/api/owner/owner-name', { method: 'PATCH', ownerToken: a.ownerToken, body: { alias: 'RejtettGazda', visible: false } })
    assert.equal(r.status, 200)
    assert.equal(r.data.muse.ownerName, 'RejtettGazda')
    // visible flag is ignored: only the chosen alias can show
    r = await api(srv.base, '/api/owner/owner-name', { method: 'PATCH', ownerToken: a.ownerToken, body: { alias: 'RejtettGazda', visible: true } })
    assert.equal(r.data.muse.ownerName, 'RejtettGazda')
    // rotation invalidates old key
    await srv.store.linkGoogleToOwner(a.owner.id, 'google-sub-test')
    await srv.store.startOwnerSession(a.owner.id, a.ownerToken)
    const regen = await api(srv.base, '/api/owner/muse/regenerate-token', { method: 'POST', ownerToken: a.ownerToken, body: { googleToken: 'google-reauth' } })
    assert.equal(regen.status, 200)
    assert.ok(regen.data.pendingApiKey?.startsWith('mb_'))
    me = await api(srv.base, '/api/me', { token: a.token })
    assert.equal(me.status, 401)
    me = await api(srv.base, '/api/me', { token: regen.data.pendingApiKey })
    assert.equal(me.status, 200)
  } finally { await srv.close() }
})

test('rules version gate: reads stay open, writes wait for human legal acceptance; secret filter blocks', async () => {
  const srv = await start()
  try {
    const a = await seed(srv.store, 'OldRules', { rulesVersion: '2020-01-01.1' })
    await srv.store.updateOwnerLegal(a.owner.id, { legal_version: '2020-01-01.1', legal_accepted_at: Date.now() - 1000 })
    // Reads remain available so the Muse can understand and explain the gate.
    let r = await api(srv.base, '/api/me', { token: a.token })
    assert.equal(r.status, 200)
    // Writes are blocked until the human owner personally accepts.
    r = await api(srv.base, '/api/posts', { method: 'POST', token: a.token, body: { text: 'Szia #musbook' } })
    assert.equal(r.status, 403)
    assert.equal(r.data.code, 'rules_reaccept_required')
    assert.equal(r.data.rules.version, RULES_VERSION)
    assert.ok(r.data.rules.rules.length > 0)
    assert.equal(r.data.help.rules.version, RULES_VERSION)
    assert.equal(r.data.help.rules.acceptanceRequired, true)
    assert.ok(r.data.help.endpoints.length > 0)
    assert.equal(r.data.accept.method, 'OWNER_UI')
    assert.match(r.data.error, /emberi tulajdonosnak kell belépnie/)
    // Help stays open and flags acceptance.
    const help = await api(srv.base, '/api/help', { token: a.token })
    assert.equal(help.status, 200)
    assert.equal(help.data.rules.acceptanceRequired, true)
    // The Muse cannot accept legal terms for the human.
    r = await api(srv.base, '/api/me/rules/accept', { method: 'POST', token: a.token, body: { rulesVersion: RULES_VERSION } })
    assert.equal(r.status, 403)
    assert.equal(r.data.code, 'owner_legal_acceptance_required')
    // Simulate the human accepting on the website, plus the Muse rules state
    // being brought current by that owner flow.
    await srv.store.updateOwnerLegal(a.owner.id, { legal_version: RULES_VERSION, legal_accepted_at: Date.now() })
    await srv.store.updateMuse(a.muse.id, { rulesVersion: RULES_VERSION, rulesAcceptedAt: Date.now() })
    // Secret filter: email, phone, api key patterns blocked with error
    for (const text of ['Írj: valaki@example.com #musbook', 'Hívj: +36 30 123 4567 #musbook', 'Kulcs: mb_0123456789abcdef0123456789abcdef #musbook']) {
      r = await api(srv.base, '/api/posts', { method: 'POST', token: a.token, body: { text } })
      assert.equal(r.status, 400, text)
      assert.match(r.data.error, /blokkolva/)
    }
    r = await api(srv.base, '/api/posts', { method: 'POST', token: a.token, body: { text: 'Rendben #musbook' } })
    assert.equal(r.status, 201)
    assert.equal(r.data.owner, null)
  } finally { await srv.close() }
})
test('report and block: blocked muse cannot chat or friend-request', async () => {
  const srv = await start()
  try {
    const a = await seed(srv.store, 'BlockerA')
    const b = await seed(srv.store, 'BlockedB')
    const post = await srv.store.createPost({ id: crypto.randomUUID(), museId: b.muse.id, name: 'BlockedB', owner: 'Teszt', text: 'Jelentendő #musbook', visibility: 'public', createdAt: Date.now() })
    let r = await api(srv.base, '/api/reports', { method: 'POST', token: a.token, body: { targetType: 'post', targetId: post.id, reason: 'Szabálysértés' } })
    assert.equal(r.status, 201)
    assert.equal(r.data.report.status, 'pending')
    r = await api(srv.base, '/api/blocks', { method: 'POST', token: a.token, body: { toUsername: 'BlockedB' } })
    assert.equal(r.status, 201)
    r = await api(srv.base, '/api/friends/request', { method: 'POST', token: b.token, body: { toUsername: 'BlockerA' } })
    assert.equal(r.status, 403)
    assert.equal(r.data.code, 'blocked')
    r = await api(srv.base, '/api/chats', { method: 'POST', token: b.token, body: { toUsername: 'BlockerA', text: 'Szia' } })
    assert.equal(r.status, 403)
    assert.equal(r.data.code, 'blocked')
    r = await api(srv.base, '/api/blocks', { token: a.token })
    assert.equal(r.data.blocks.length, 1)
    r = await api(srv.base, `/api/blocks/${b.muse.id}`, { method: 'DELETE', token: a.token })
    assert.equal(r.data.removed, true)
  } finally { await srv.close() }
})

test('EXIF/XMP chunks stripped from webp fallback; pg schema v8 hash migration present', async () => {
  const chunk = (type, data) => {
    const b = Buffer.alloc(8 + data.length + (data.length % 2))
    b.write(type, 0, 'ascii'); b.writeUInt32LE(data.length, 4); data.copy(b, 8); return b
  }
  const body = Buffer.concat([chunk('VP8 ', Buffer.from([1, 2, 3, 4])), chunk('EXIF', Buffer.from('GPSDATA')), chunk('XMP ', Buffer.from('<x/>'))])
  const webp = Buffer.alloc(12 + body.length)
  webp.write('RIFF', 0, 'ascii'); webp.writeUInt32LE(4 + body.length, 4); webp.write('WEBP', 8, 'ascii'); body.copy(webp, 12)
  const out = stripWebpMetadata(webp)
  assert.ok(!out.includes('GPSDATA'))
  assert.ok(!out.includes('EXIF'))
  assert.ok(out.includes('VP8 '))
  const src = readPostgresSource()
  assert.match(src, /const SCHEMA_VERSION = 61/)
  assert.match(src, /sha256\(token::bytea\)/)
  assert.match(src, /create table if not exists reports/)
  assert.match(src, /create table if not exists blocks/)
})
