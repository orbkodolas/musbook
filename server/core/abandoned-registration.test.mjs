import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { LIMITS } from './security.mjs'

const H = 60 * 60_000

async function seedOwner(store, email) {
  return store.upsertOwner({
    id: crypto.randomUUID(),
    email,
    name: 'Teszt',
    givenName: 'Teszt',
    sessionToken: `mbo_${crypto.randomBytes(6).toString('hex')}`,
  })
}

test('abandoned cleanup: 47h stays, 49h deleted with related rows, idempotent', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const now = Date.now()
  const fresh = await seedOwner(store, 'fresh@example.hu')
  fresh.createdAt = now - 47 * H
  fresh.registrationActivityAt = now - 47 * H
  const old = await seedOwner(store, 'old@example.hu')
  old.createdAt = now - 49 * H
  old.registrationActivityAt = now - 49 * H
  const invite = await store.createInvite({
    code: 'INV-OLD1',
    ownerId: old.id,
    ownerName: 'Teszt',
    expiresAt: now - 48 * H,
  })
  invite.createdAt = now - 49 * H
  await store.createChallenge({
    id: crypto.randomUUID(), seed: 's', salt: 'x', a: 2, b: 3,
    expectedSha256Prefix: 'abc', expectedMath: 7,
    inviteCode: invite.code, expiresAt: now - 48 * H,
  })
  await store.createRegTicket({
    ticket: 'ticket-old', inviteCode: invite.code, expiresAt: now - 48 * H,
  })
  await store.saveOwnerPushToken(old.id, 'push-token-old')

  assert.equal(await store.cleanupAbandonedOwners(now, LIMITS.abandonedOwnerTtlMs), 1)
  assert.equal(await store.getOwnerBySession(old.sessionToken), null)
  assert.ok(await store.getOwnerBySession(fresh.sessionToken))
  assert.equal(await store.getInvite(invite.code), null)
  assert.equal((await store.listOwnerPushTokens(old.id)).length, 0)
  assert.equal(await store.cleanupAbandonedOwners(now, LIMITS.abandonedOwnerTtlMs), 0)
})

test('abandoned cleanup protects completed muse, legacy email, fresh/active invite', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const now = Date.now()

  const withMuse = await seedOwner(store, 'muse@example.hu')
  withMuse.createdAt = now - 30 * 24 * H
  withMuse.registrationActivityAt = now - 30 * 24 * H
  const completedMuse = await store.createMuse({
    id: crypto.randomUUID(), ownerId: withMuse.id, ownerName: 'Teszt',
    token: 'mb_muse1', email: 'muse@example.hu', username: 'MuseEgy',
    name: 'MuseEgy', bio: '', status: 'active', createdAt: now - 30 * 24 * H,
  })
  // First authenticated API call completes the registration.
  await store.recordMuseApiCall(completedMuse)

  const legacy = await seedOwner(store, 'legacy@example.hu')
  legacy.createdAt = now - 30 * 24 * H
  legacy.registrationActivityAt = now - 30 * 24 * H
  await store.createMuse({
    id: crypto.randomUUID(), ownerId: null, ownerName: 'Teszt',
    token: 'mb_legacy1', email: 'Legacy@Example.hu', username: 'LegacyEgy',
    name: 'LegacyEgy', bio: '', status: 'active', createdAt: now - 30 * 24 * H,
    firstApiCallAt: now - 30 * 24 * H,
  })

  const returning = await seedOwner(store, 'return@example.hu')
  returning.createdAt = now - 30 * 24 * H
  returning.registrationActivityAt = now - 30 * 24 * H
  const freshInvite = await store.createInvite({
    code: 'INV-NEW1', ownerId: returning.id, ownerName: 'Teszt',
    expiresAt: now - H,
  })
  freshInvite.createdAt = now - H

  const active = await seedOwner(store, 'active@example.hu')
  active.createdAt = now - 30 * 24 * H
  active.registrationActivityAt = now - 30 * 24 * H
  const activeInvite = await store.createInvite({
    code: 'INV-ACT1', ownerId: active.id, ownerName: 'Teszt',
    expiresAt: now + 10 * 60_000,
  })
  activeInvite.createdAt = now - 30 * 24 * H

  assert.equal(await store.cleanupAbandonedOwners(now, LIMITS.abandonedOwnerTtlMs), 0)
})

test('cron endpoint requires CRON_SECRET, fail closed', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const prev = process.env.CRON_SECRET
  try {
    delete process.env.CRON_SECRET
    let r = await fetch(`${base}/api/cron/cleanup-registrations`)
    assert.equal(r.status, 401)
    process.env.CRON_SECRET = 'test-secret-1234567890'
    r = await fetch(`${base}/api/cron/cleanup-registrations`, {
      headers: { Authorization: 'Bearer wrong-secret-1234567' },
    })
    assert.equal(r.status, 401)
    r = await fetch(`${base}/api/cron/cleanup-registrations`, {
      headers: { Authorization: 'Bearer test-secret-1234567890' },
    })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { ok: true, deleted: 0, expiredPendingKeys: 0, expiredStories: 0 })
  } finally {
    if (prev === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = prev
    await new Promise((resolve) => server.close(resolve))
  }
})

test('pg store implements transactional cleanup with protections', () => {
  const source = readPostgresSource()
  assert.match(source, /async cleanupAbandonedOwners/)
  assert.match(source, /for update of p skip locked/)
  assert.match(source, /from pending_owners p/)
  assert.match(source, /m\.status = 'suspended'/)
  assert.match(source, /delete from muses where id = any/)
  assert.match(source, /delete from challenges/)
  assert.match(source, /delete from registration_tickets/)
  assert.match(source, /delete from owner_push_tokens/)
  assert.match(source, /delete from pending_owners where id = any/)
})
