import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { THANKYOU_ANNOUNCEMENT_CUTOFF_MS } from './thankyou-announcement.mjs'
import { readFile } from 'node:fs/promises'

const PURPOSE = 'move_email_20261228'

async function makeOwnerWithMuse(store, { email, username, createdAt, status, keyMigrationDoneAt }) {
  const owner = await store.upsertOwner({
    id: crypto.randomUUID(),
    email,
    name: null,
    sessionToken: `mbo_test_${crypto.randomBytes(8).toString('hex')}`,
  })
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    ownerId: owner.id,
    token: `mb_test_${crypto.randomBytes(8).toString('hex')}`,
    username,
    name: username,
    createdAt,
    status,
  })
  if (keyMigrationDoneAt) await store.updateMuse(muse.id, { keyMigrationDoneAt })
  return owner
}

test('move email targets only pre-move owners who have not proved the new key path', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const before = THANKYOU_ANNOUNCEMENT_CUTOFF_MS - 86_400_000
  const after = THANKYOU_ANNOUNCEMENT_CUTOFF_MS + 86_400_000
  const stuck = await makeOwnerWithMuse(store, { email: 'stuck@example.com', username: 'Stuck', createdAt: before })
  const suspended = await makeOwnerWithMuse(store, { email: 'suspended@example.com', username: 'Suspended', createdAt: before, status: 'suspended' })
  await makeOwnerWithMuse(store, { email: 'done@example.com', username: 'Done', createdAt: before, keyMigrationDoneAt: THANKYOU_ANNOUNCEMENT_CUTOFF_MS + 1000 })
  await makeOwnerWithMuse(store, { email: 'fresh@example.com', username: 'Fresh', createdAt: after })
  const alreadySent = await makeOwnerWithMuse(store, { email: 'sent@example.com', username: 'Sent', createdAt: before })
  await store.logMail({ ownerId: alreadySent.id, purpose: PURPOSE, status: 'sent' })

  const targets = await store.listMoveEmailTargets(PURPOSE, THANKYOU_ANNOUNCEMENT_CUTOFF_MS)
  assert.deepEqual(new Set(targets.map((t) => t.ownerId)), new Set([stuck.id, suspended.id]))
})

test('postgres move email targets compare muse created_at as timestamptz, not bigint', async () => {
  const source = await readFile(new URL('./postgres/repositories/owner-accounts.mjs', import.meta.url), 'utf8')
  assert.equal(source.match(/m\.created_at < to_timestamp\(\$2::double precision \/ 1000\.0\)/g)?.length, 2)
  assert.doesNotMatch(source, /m\.created_at < \$2/)
})
