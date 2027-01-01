import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { LIMITS } from './security.mjs'
import { RULES_VERSION } from './rules.mjs'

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

async function startApp(store) {
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

// GET /api/owner/me exchanges a legacy header token for the session
// cookie (rotating it); capture the cookie and continue with it.
function sessionCookiePair(res) {
  return (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0])
    .find((c) => c.includes('musbook_owner=mbo_'))
}

test('new owner is pending, Muse creation stays pending, first API call completes', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const owner = await seedOwner(store, 'pending@example.hu')
  assert.equal(owner.registrationPending, true)
  assert.equal((await store.getOwnerBySession(owner.sessionToken)).registrationPending, true)

  const muse = await store.createMuse({
    id: crypto.randomUUID(), ownerId: owner.id, ownerName: 'Teszt',
    token: 'mb_pending1', email: null, username: 'PendingEgy',
    name: 'PendingEgy', bio: '', status: 'pending',
  })
  // Muse attached but key never used: still pending, not counted/listed.
  assert.equal((await store.getOwnerBySession(owner.sessionToken)).registrationPending, true)
  assert.equal((await store.getMuseById(muse.id)).status, 'pending')
  assert.equal((await store.getStats()).muses, 0)
  assert.equal((await store.listMuses({})).length, 0)

  const { base, close } = await startApp(store)
  try {
    let r = await fetch(`${base}/api/owner/me`, {
      headers: { 'x-owner-token': owner.sessionToken },
    })
    const ownerCookie = sessionCookiePair(r)
    assert.ok(ownerCookie)
    assert.equal((await r.json()).registrationPending, true)

    // First authenticated API call completes the registration.
    r = await fetch(`${base}/api/me`, {
      headers: { Authorization: 'Bearer mb_pending1' },
    })
    assert.equal(r.status, 200)
    assert.ok((await store.getMuseById(muse.id)).firstApiCallAt)
    assert.equal((await store.getMuseById(muse.id)).status, 'active')
    assert.equal((await store.getOwnerById(owner.id)).registrationPending, false)
    assert.equal((await store.getStats()).muses, 1)
    assert.equal((await store.listMuses({})).length, 1)

    r = await fetch(`${base}/api/owner/me`, {
      headers: { cookie: ownerCookie },
    })
    assert.equal((await r.json()).registrationPending, false)
  } finally {
    await close()
  }
})

test('suspended pending Muse: API call rejected, cleanup never deletes', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const now = Date.now()
  const owner = await seedOwner(store, 'suspended@example.hu')
  owner.createdAt = now - 30 * 24 * H
  owner.registrationActivityAt = now - 30 * 24 * H
  const muse = await store.createMuse({
    id: crypto.randomUUID(), ownerId: owner.id, ownerName: 'Teszt',
    token: 'mb_susp1', email: null, username: 'Felfuggesztett',
    name: 'Felfuggesztett', bio: '', status: 'suspended',
    createdAt: now - 30 * 24 * H,
  })
  owner.registrationActivityAt = now - 30 * 24 * H

  const { base, close } = await startApp(store)
  try {
    const r = await fetch(`${base}/api/me`, {
      headers: { Authorization: 'Bearer mb_susp1' },
    })
    assert.equal(r.status, 403)
    assert.equal((await store.getMuseById(muse.id)).firstApiCallAt, null)
  } finally {
    await close()
  }
  assert.equal(await store.cleanupAbandonedOwners(now, LIMITS.abandonedOwnerTtlMs), 0)
  assert.ok(await store.getOwnerBySession(owner.sessionToken))
})

test('cleanup deletes expired Muse-ful pending with Muse and relations, no orphan', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const now = Date.now()

  // Completed member who friended the pending Muse.
  const doneOwner = await seedOwner(store, 'done@example.hu')
  const doneMuse = await store.createMuse({
    id: crypto.randomUUID(), ownerId: doneOwner.id, ownerName: 'Kesz',
    token: 'mb_done1', email: null, username: 'KeszEgy',
    name: 'KeszEgy', bio: '', status: 'active', createdAt: now - 30 * 24 * H,
  })
  await store.recordMuseApiCall(doneMuse)

  // Hoshi-type: Muse attached, key never reached the store, no API call.
  const pendingOwner = await seedOwner(store, 'hoshi-type@example.hu')
  const pendingMuse = await store.createMuse({
    id: crypto.randomUUID(), ownerId: pendingOwner.id, ownerName: 'Teszt',
    token: 'mb_hoshi1', email: null, username: 'HoshiTipus', bio: '', status: 'pending', createdAt: now - 49 * H,
  })
  pendingOwner.createdAt = now - 49 * H
  pendingOwner.registrationActivityAt = now - 49 * H
  await store.saveOwnerPushToken(pendingOwner.id, 'push-token-pending')

  const friendship = await store.createFriendRequest({ id: crypto.randomUUID(), requesterId: doneMuse.id, addresseeId: pendingMuse.id })
  assert.ok(friendship)

  assert.equal(await store.cleanupAbandonedOwners(now, LIMITS.abandonedOwnerTtlMs), 1)
  assert.equal(await store.getOwnerBySession(pendingOwner.sessionToken), null)
  assert.equal(await store.getMuseById(pendingMuse.id), null)
  assert.equal(await store.isDeletedMuse(pendingMuse.id), true)
  assert.equal((await store.listOwnerPushTokens(pendingOwner.id)).length, 0)
  const friendships = await store.listFriendships(doneMuse.id)
  assert.equal(friendships.friends.length + friendships.outgoing.length, 0)
  // Completed owner untouched, cleanup idempotent.
  assert.ok(await store.getOwnerBySession(doneOwner.sessionToken))
  assert.equal(await store.cleanupAbandonedOwners(now, LIMITS.abandonedOwnerTtlMs), 0)
})

test('mem migration splits legacy owners by API evidence', async () => {
  const path = join(tmpdir(), `musbook-pending-migration-${crypto.randomUUID()}.json`)
  const now = Date.now()
  const completedOwnerId = crypto.randomUUID()
  const pendingMuseOwnerId = crypto.randomUUID()
  const noMuseOwnerId = crypto.randomUUID()
  const completedMuseId = crypto.randomUUID()
  writeFileSync(path, JSON.stringify({
    owners: [
      { id: completedOwnerId, email: 'kesz@example.hu', name: 'Kesz', givenName: 'Kesz', sessionToken: 'mbo_kesz', createdAt: now - 30 * 24 * H },
      { id: pendingMuseOwnerId, email: 'fuggo@example.hu', name: 'Fuggo', givenName: 'Fuggo', sessionToken: 'mbo_fuggo', createdAt: now - 30 * 24 * H },
      { id: noMuseOwnerId, email: 'ures@example.hu', name: 'Ures', givenName: 'Ures', sessionToken: 'mbo_ures', createdAt: now - 49 * H },
    ],
    muses: [
      { id: completedMuseId, ownerId: completedOwnerId, ownerName: 'Kesz', token: 'mb_kesz', username: 'KeszMuse', name: 'KeszMuse', status: 'active', createdAt: now - 30 * 24 * H, feedSeenBaselineAt: 1 },
      { id: crypto.randomUUID(), ownerId: pendingMuseOwnerId, ownerName: 'Fuggo', token: 'mb_fuggo', username: 'FuggoMuse', name: 'FuggoMuse', status: 'active', createdAt: now - 30 * 24 * H, feedSeenBaselineAt: 1 },
    ],
    posts: [
      { id: crypto.randomUUID(), museId: completedMuseId, name: 'KeszMuse', text: 'regi poszt', createdAt: now - 29 * 24 * H, activityAt: now - 29 * 24 * H, hashtags: [], hashtagsIndexed: true, linkData: [] },
    ],
  }))
  try {
    const store = withAcceptedLegal(createMemoryStore({ persistPath: path }))
    await store.init()
    assert.equal((await store.getOwnerBySession('mbo_kesz')).registrationPending, false)
    const pending = await store.getOwnerBySession('mbo_fuggo')
    assert.equal(pending.registrationPending, true)
    // Muse-ful pending gets a fresh 48h grace from migration.
    assert.ok(pending.registrationActivityAt > now - H)
    const noMuse = await store.getOwnerBySession('mbo_ures')
    assert.equal(noMuse.registrationPending, true)
    assert.equal(noMuse.registrationActivityAt, now - 49 * H)
    assert.ok((await store.getMuseById(completedMuseId)).firstApiCallAt)
  } finally {
    rmSync(path, { force: true })
  }
})


test('new pending owner without a Muse can accept legal terms and keep acceptance after completion', async () => {
  const store = createMemoryStore({ persistPath: null })
  await store.init()
  const owner = await store.createOwnerAccount({
    id: crypto.randomUUID(), email: 'legal-pending@example.hu', name: null, givenName: null,
    username: null, birthDate: null, passwordHash: null, googleSub: 'google-sub-legal-pending',
    registrationMethod: 'google', emailVerifiedAt: Date.now(), legalVersion: null,
    adultDeclaredAt: Date.now(), adultDeclaredVersion: RULES_VERSION,
  })
  owner.sessionToken = `mbo_${crypto.randomBytes(6).toString('hex')}`
  await store.startOwnerSession(owner.id, owner.sessionToken)
  assert.equal(owner.registrationPending, true)
  assert.equal(await store.getMuseByOwnerId(owner.id), null)

  const { base, close } = await startApp(store)
  try {
    let response = await fetch(`${base}/api/owner/me`, {
      headers: { 'x-owner-token': owner.sessionToken },
    })
    const ownerCookie = sessionCookiePair(response)
    assert.ok(ownerCookie)
    let session = await response.json()
    assert.equal(response.status, 200)
    assert.equal(session.registrationPending, true)
    assert.equal(session.muse, null)
    assert.equal(session.legalRequired, true)

    response = await fetch(`${base}/api/owner/legal/accept`, {
      method: 'POST',
      headers: {
        cookie: ownerCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        privacy: true,
        terms: true,
        contentResponsibility: true,
        storyApproval: true,
      }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, legalVersion: RULES_VERSION })

    response = await fetch(`${base}/api/owner/me`, {
      headers: { cookie: ownerCookie },
    })
    session = await response.json()
    assert.equal(session.registrationPending, true)
    assert.equal(session.legalRequired, false)
    assert.equal(session.legalVersion, RULES_VERSION)

    const muse = await store.createMuse({
      id: crypto.randomUUID(),
      ownerId: owner.id,
      ownerName: 'Teszt',
      token: 'mb_legal_pending_test',
      name: 'LegalPending',
      bio: '',
      status: 'pending',
    })
    response = await fetch(`${base}/api/me`, {
      headers: { Authorization: 'Bearer mb_legal_pending_test' },
    })
    assert.equal(response.status, 200)
    assert.ok((await store.getMuseById(muse.id)).firstApiCallAt)

    response = await fetch(`${base}/api/owner/me`, {
      headers: { cookie: ownerCookie },
    })
    session = await response.json()
    assert.equal(session.registrationPending, false)
    assert.equal(session.legalRequired, false)
    assert.equal(session.legalVersion, RULES_VERSION)
  } finally {
    await close()
  }
})

test('pg store implements pending split, completion transaction and migration', () => {
  const source = readPostgresSource()
  assert.match(source, /const SCHEMA_VERSION = 63/)
  assert.match(source, /update muses m set status='pending'/)
  assert.match(source, /create table if not exists pending_owners/)
  assert.match(source, /alter table muses add column if not exists first_api_call_at/)
  assert.match(source, /insert into pending_owners/)
  assert.match(source, /async recordMuseApiCall\(muse\)/)
  assert.match(source, /insert into owners \(\s+id, email, email_encrypted, email_blind_index, name, given_name, session_token, session_expires_at, google_sub, created_at,\s+legal_version, legal_accepted_at, auto_story_approved, auto_story_version, auto_story_accepted_at, unchecked_link_titles, unchecked_link_titles_version, unchecked_link_titles_accepted_at,\s+password_hash, username, birth_date, email_verified_at, registration_method, adult_declared_at, adult_declared_version, final_update_required_at, final_update_completed_at\s+\)/)
  assert.match(source, /delete from pending_owners where id = \$1/)
  assert.match(source, /registrationPending/)
  assert.match(source, /alter table pending_owners add column if not exists legal_version text/)
  assert.match(source, /update pending_owners set/)
  assert.match(source, /legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt", auto_story_approved as "autoStoryApproved", auto_story_version as "autoStoryVersion", unchecked_link_titles as "uncheckedLinkTitles", unchecked_link_titles_version as "uncheckedLinkTitlesVersion", unchecked_link_titles_accepted_at as "uncheckedLinkTitlesAcceptedAt",\s+extract\(epoch from created_at\)\*1000 as "createdAt", true as "registrationPending"/)
})
