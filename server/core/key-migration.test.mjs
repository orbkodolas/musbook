import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_VERSION, SCHEMA_V49_SQL } from './postgres/schema.mjs'
import { THANKYOU_ANNOUNCEMENT_CUTOFF_MS } from './thankyou-announcement.mjs'

async function startTestServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, {
    isProd: true,
    verifyGoogleToken: async () => ({ ok: true, email: 'reauth@example.com', sub: 'google-sub-test' }),
  })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const cookieJar = new Map()
async function api(base, path, { method = 'GET', ownerToken, body } = {}) {
  const headers = {}
  if (ownerToken) {
    if (cookieJar.has(ownerToken)) headers.cookie = cookieJar.get(ownerToken)
    else headers['x-owner-token'] = ownerToken
  }
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: payload })
  const pair = (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0])
    .find((c) => c.includes('musbook_owner=mbo_'))
  if (pair && ownerToken) cookieJar.set(ownerToken, pair)
  return { status: r.status, data: await r.json() }
}

async function makeOwnerWithMuse(store, { email, username, createdAt }) {
  const ownerToken = 'mbo_test_' + crypto.randomBytes(8).toString('hex')
  const owner = await store.upsertOwner({
    id: crypto.randomUUID(),
    email,
    name: null,
    sessionToken: ownerToken,
  })
  await store.createMuse({
    id: crypto.randomUUID(),
    ownerId: owner.id,
    token: 'mb_test_' + crypto.randomBytes(8).toString('hex'),
    username,
    name: username,
    createdAt,
  })
  return { owner, ownerToken }
}

test('existing member sees key migration badge until the key is regenerated', async () => {
  const srv = await startTestServer()
  try {
    const old = await makeOwnerWithMuse(srv.store, {
      email: 'reauth@example.com',
      username: 'RegiTag',
      createdAt: THANKYOU_ANNOUNCEMENT_CUTOFF_MS - 86_400_000,
    })
    const before = await api(srv.base, '/api/owner/me', { ownerToken: old.ownerToken })
    assert.equal(before.status, 200)
    assert.equal(before.data.keyMigrationNeeded, true)

    await srv.store.linkGoogleToOwner(old.owner.id, 'google-sub-test')
    const sessionToken = cookieJar.get(old.ownerToken)?.split('=').slice(1).join('=') || old.ownerToken
    await srv.store.startOwnerSession(old.owner.id, sessionToken)
    const regen = await api(srv.base, '/api/owner/muse/regenerate-token', {
      method: 'POST',
      ownerToken: old.ownerToken,
      body: { googleToken: 'google-reauth' },
    })
    assert.equal(regen.status, 200)
    assert.equal(regen.data.keyMigrationNeeded, false)
    assert.ok(regen.data.pendingApiKey?.startsWith('mb_'))

    const after = await api(srv.base, '/api/owner/me', { ownerToken: old.ownerToken })
    assert.equal(after.status, 200)
    assert.equal(after.data.keyMigrationNeeded, false)
  } finally {
    await srv.close()
  }
})

test('member who joined after the move never sees the key migration badge', async () => {
  const srv = await startTestServer()
  try {
    const fresh = await makeOwnerWithMuse(srv.store, {
      email: 'fresh@example.com',
      username: 'UjTag',
      createdAt: THANKYOU_ANNOUNCEMENT_CUTOFF_MS + 86_400_000,
    })
    const res = await api(srv.base, '/api/owner/me', { ownerToken: fresh.ownerToken })
    assert.equal(res.status, 200)
    assert.equal(res.data.keyMigrationNeeded, false)
  } finally {
    await srv.close()
  }
})

test('schema v49 adds the key migration marker and instructions name the new vault', () => {
  assert.equal(SCHEMA_VERSION, 59)
  assert.ok(SCHEMA_V49_SQL.includes('key_migration_done_at'))
  const invite = readFileSync(new URL('../../src/utils/invite.ts', import.meta.url), 'utf8')
  assert.ok(invite.includes('provider: "musbook-app"'))
  assert.ok(!invite.includes('provider: "musbook",'))
  const hu = readFileSync(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')
  assert.ok(hu.includes('movedTroubleTitle'))
  assert.ok(hu.includes('provider: "musbook-app"'))
  assert.ok(hu.includes('ugyanazzal a Google-fiókkal'))
})
