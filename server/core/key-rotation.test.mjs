import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  ROTATION_JOBS,
  blindIndexWithKey,
  decryptWithKey,
  rotateFieldEncryption,
  rotationKeysFromEnv,
} from './key-rotation.mjs'
import {
  emailBlindIndex,
  encryptEmail,
  encryptField,
  encryptFieldDeterministic,
  resetFieldCryptoKeyCache,
} from './field-crypto.mjs'

// One-time field-key rotation: old key decrypts, new key encrypts,
// blind indexes recomputed, one transaction, counts verified,
// rollback on any failure. Synthetic data only, in-memory keys.

const oldKey = crypto.randomBytes(32)
const newKey = crypto.randomBytes(32)

function withOldKey(fn) {
  const prev = process.env.MUSBOOK_FIELD_ENCRYPTION_KEY
  const prevNext = process.env.MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT
  process.env.MUSBOOK_FIELD_ENCRYPTION_KEY = oldKey.toString('base64')
  delete process.env.MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT
  resetFieldCryptoKeyCache()
  try { return fn() } finally {
    if (prev === undefined) delete process.env.MUSBOOK_FIELD_ENCRYPTION_KEY
    else process.env.MUSBOOK_FIELD_ENCRYPTION_KEY = prev
    if (prevNext === undefined) delete process.env.MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT
    else process.env.MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT = prevNext
    resetFieldCryptoKeyCache()
  }
}

function seedTables() {
  return withOldKey(() => ({
    owners: [
      { id: 'o1', name: null, given_name: null, birth_date: null, email_encrypted: encryptEmail('elek@example.com'), google_sub: encryptFieldDeterministic('sub-1'), email_blind_index: emailBlindIndex('elek@example.com') },
      { id: 'o2', name: null, given_name: null, birth_date: null, email_encrypted: encryptEmail('anna@example.com'), google_sub: null, email_blind_index: emailBlindIndex('anna@example.com') },
    ],
    pending_owners: [
      { id: 'p1', name: null, given_name: null, birth_date: null, email_encrypted: encryptEmail('pending@example.com'), google_sub: encryptFieldDeterministic('sub-p1'), email_blind_index: emailBlindIndex('pending@example.com') },
    ],
    muses: [
      { id: 'm1', owner_name: null, pending_api_key: null, email_encrypted: null, email: null, email_blind_index: null },
    ],
    invites: [
      { code: encryptFieldDeterministic('ABC123'), owner_name: '' },
    ],
    challenges: [{ id: 'c1', invite_code: encryptFieldDeterministic('ABC123') }],
    registration_tickets: [{ ticket: encryptFieldDeterministic('ticket-1'), invite_code: encryptFieldDeterministic('ABC123') }],
    owner_push_tokens: [{ token: encryptFieldDeterministic('push-token-1') }],
    public_content_reports: [
      { id: 'r1', contact_email_encrypted: encryptField('reporter@example.com'), reporter_name_encrypted: encryptField('Jelentő') },
    ],
  }))
}

// Minimal fake transaction client: snapshot on begin, restore on
// rollback, generic select/update over the seeded tables.
function fakeClient(tables) {
  let snapshot = null
  const calls = []
  return {
    calls,
    async query(sql, params = []) {
      calls.push(sql.split(' ')[0])
      if (sql === 'begin') { snapshot = structuredClone(tables); return { rows: [] } }
      if (sql === 'commit') { snapshot = null; return { rows: [] } }
      if (sql === 'rollback') {
        if (snapshot) for (const k of Object.keys(tables)) tables[k] = snapshot[k]
        snapshot = null
        return { rows: [] }
      }
      if (sql.startsWith('select pg_advisory') || sql.startsWith('lock table')) return { rows: [] }
      const select = /^select (.+) from (\w+)$/.exec(sql)
      if (select) {
        const cols = select[1].split(', ')
        return { rows: tables[select[2]].map((row) => Object.fromEntries(cols.map((c) => [c, row[c] ?? null]))) }
      }
      const update = /^update (\w+) set (.+) where (\w+)=\$(\d+)$/.exec(sql)
      if (update) {
        const [, table, assignments, keyCol, keyIdx] = update
        const row = tables[table].find((r) => r[keyCol] === params[Number(keyIdx) - 1])
        if (!row) return { rows: [], rowCount: 0 }
        for (const assignment of assignments.split(', ')) {
          const m = /^(\w+)=\$(\d+)$/.exec(assignment)
          row[m[1]] = params[Number(m[2]) - 1]
        }
        return { rows: [], rowCount: 1 }
      }
      throw new Error(`unexpected sql: ${sql}`)
    },
  }
}

async function runRotation(tables, dryRun) {
  const client = fakeClient(tables)
  await client.query('begin')
  try {
    const result = await rotateFieldEncryption(client, { oldKey, newKey, dryRun })
    await client.query('commit')
    return result
  } catch (err) {
    await client.query('rollback')
    if (err.code === 'field_key_rotation_dry_run') return { ok: true, dryRun: true, ...err.counts }
    throw err
  }
}

test('rotation keys: missing or identical keys are refused', () => {
  assert.throws(() => rotationKeysFromEnv({}), (e) => e.code === 'field_key_rotation_keys_missing')
  const same = oldKey.toString('base64')
  assert.throws(
    () => rotationKeysFromEnv({ MUSBOOK_FIELD_ENCRYPTION_KEY: same, MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT: same }),
    (e) => e.code === 'field_key_rotation_same_key',
  )
  const keys = rotationKeysFromEnv({ MUSBOOK_FIELD_ENCRYPTION_KEY: same, MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT: newKey.toString('base64') })
  assert.equal(keys.oldKey.length, 32)
  assert.equal(keys.newKey.length, 32)
})

test('dry run proves decrypt/re-encrypt and changes nothing', async () => {
  const tables = seedTables()
  const before = structuredClone(tables)
  const result = await runRotation(tables, true)
  assert.equal(result.dryRun, true)
  // owners 2 email + 1 google_sub, pending 1+1, invites 1, challenges 1,
  // tickets 2, push 1, reports 2 = 12 fields, 3 blind indexes.
  assert.equal(result.totalFields, 12)
  assert.equal(result.totalBlindIndexes, 3)
  assert.deepEqual(tables, before)
})

test('real rotation: only the new key reads, blind index recomputed', async () => {
  const tables = seedTables()
  const result = await runRotation(tables, false)
  assert.equal(result.ok, true)
  assert.equal(result.totalFields, 12)
  assert.equal(result.totalBlindIndexes, 3)
  assert.equal(decryptWithKey(tables.owners[0].email_encrypted, newKey), 'elek@example.com')
  assert.equal(decryptWithKey(tables.owners[0].email_encrypted, oldKey), null)
  assert.equal(decryptWithKey(tables.owners[0].google_sub, newKey), 'sub-1')
  assert.equal(tables.owners[0].email_blind_index, blindIndexWithKey('elek@example.com', newKey))
  assert.notEqual(tables.owners[0].email_blind_index, blindIndexWithKey('elek@example.com', oldKey))
  assert.equal(decryptWithKey(tables.invites[0].code, newKey), 'ABC123')
  assert.equal(decryptWithKey(tables.owner_push_tokens[0].token, newKey), 'push-token-1')
  assert.equal(decryptWithKey(tables.public_content_reports[0].reporter_name_encrypted, newKey), 'Jelentő')
  // Second run is a no-op: everything already on the new key.
  const again = await runRotation(tables, false)
  assert.equal(again.alreadyRotated, true)
  assert.equal(again.totalFields, 0)
})

test('undecryptable field aborts and rolls back everything', async () => {
  const tables = seedTables()
  tables.owners[1].email_encrypted = withOldKey(() => encryptEmail('anna@example.com'))
  // Corrupt one field so neither key reads it.
  tables.pending_owners[0].google_sub = 'enc:v1:AAAA:AAAA:AAAA'
  const before = structuredClone(tables)
  await assert.rejects(() => runRotation(tables, false), (e) => e.code === 'field_key_rotation_undecryptable')
  assert.deepEqual(tables, before)
})

test('unexpected plaintext aborts instead of guessing semantics', async () => {
  const tables = seedTables()
  tables.owners[0].google_sub = 'plain-sub'
  const before = structuredClone(tables)
  await assert.rejects(() => runRotation(tables, false), (e) => e.code === 'field_key_rotation_plaintext_found')
  assert.deepEqual(tables, before)
})

test('mixed old/new state is refused', async () => {
  const tables = seedTables()
  await runRotation(tables, false)
  // One field back on the old key: mixed state must not commit over.
  tables.owners[0].google_sub = withOldKey(() => encryptFieldDeterministic('sub-1'))
  const before = structuredClone(tables)
  await assert.rejects(() => runRotation(tables, false), (e) => e.code === 'field_key_rotation_mixed_state')
  assert.deepEqual(tables, before)
})

test('blind index mismatch aborts', async () => {
  const tables = seedTables()
  tables.owners[0].email_blind_index = null
  await assert.rejects(() => runRotation(tables, false), (e) => e.code === 'field_key_rotation_blind_mismatch')
})

test('jobs cover every encrypted column family', () => {
  const tables = ROTATION_JOBS.map((j) => j.table)
  assert.deepEqual(tables, ['owners', 'pending_owners', 'muses', 'invites', 'challenges', 'registration_tickets', 'owner_push_tokens', 'public_content_reports'])
})
