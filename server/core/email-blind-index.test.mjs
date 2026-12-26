import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import {
  applyEmailStorage,
  backfillEmailStorage,
  decodeStoredEmail,
  emailBlindIndex,
  encryptEmail,
  encryptFieldDeterministic,
  isEncryptedField,
  normalizeEmail,
  resetFieldCryptoKeyCache,
  sameStoredEmail,
  storedEmailMatches,
  withDecodedEmail,
} from './field-crypto.mjs'
import { createSchemaRunner, SCHEMA_VERSION } from './postgres/schema.mjs'
import { createOwnerAccountsRepository } from './postgres/repositories/owner-accounts.mjs'
import { createOwnerIdentityRepository } from './postgres/repositories/owner-identity.mjs'
import { createOwnerNotificationsRepository } from './postgres/repositories/owner-notifications.mjs'
import { createMusesRepository } from './postgres/repositories/muses.mjs'
import { createExportRepository } from './postgres/repositories/export.mjs'
import { createAccountDeletionRepository } from './postgres/repositories/account-deletion.mjs'
import { createAccountLifecycleRepository } from './postgres/repositories/account-lifecycle.mjs'
import { readPostgresSource } from './test-helpers.mjs'
import { hashPassword } from './password.mjs'

// Schema v38 phase 1: email_encrypted (random-IV AES-256-GCM) +
// email_blind_index (domain-separated HMAC) alongside the legacy
// plaintext column, which stays dual-written until a phase-2 deploy
// can clear it without breaking old instances / rollback.

async function withKey(fn) {
  const previous = process.env.MUSBOOK_FIELD_ENCRYPTION_KEY
  process.env.MUSBOOK_FIELD_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
  resetFieldCryptoKeyCache()
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.MUSBOOK_FIELD_ENCRYPTION_KEY
    else process.env.MUSBOOK_FIELD_ENCRYPTION_KEY = previous
    resetFieldCryptoKeyCache()
  }
}

function withoutKey(fn) {
  const previous = process.env.MUSBOOK_FIELD_ENCRYPTION_KEY
  const previousAllow = process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS
  delete process.env.MUSBOOK_FIELD_ENCRYPTION_KEY
  process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS = '1'
  resetFieldCryptoKeyCache()
  try {
    return fn()
  } finally {
    if (previous !== undefined) process.env.MUSBOOK_FIELD_ENCRYPTION_KEY = previous
    if (previousAllow === undefined) delete process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS
    else process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS = previousAllow
    resetFieldCryptoKeyCache()
  }
}

const tmpPath = () => `/tmp/musbook-email-blind-${Date.now()}-${Math.random()}.json`

test('blind index is deterministic, normalized and domain-separated', async () => {
  await withKey(async () => {
    const index = emailBlindIndex('Elek@Example.COM ')
    assert.match(index, /^ebi:v1:[0-9a-f]{64}$/)
    assert.equal(index, emailBlindIndex('elek@example.com'))
    assert.notEqual(index, emailBlindIndex('masik@example.com'))
    assert.ok(!index.includes('elek'))
    // Not a bare hash of the address and not an HMAC under the field
    // key itself: the index key is derived with domain separation.
    const bare = crypto.createHash('sha256').update('elek@example.com').digest('hex')
    assert.ok(!index.endsWith(bare))
    const fieldKey = Buffer.from(process.env.MUSBOOK_FIELD_ENCRYPTION_KEY, 'base64')
    const direct = crypto.createHmac('sha256', fieldKey).update('elek@example.com').digest('hex')
    assert.ok(!index.endsWith(direct))
    const blindKey = crypto.createHmac('sha256', fieldKey)
      .update('musbook:email-blind-index-key:v1').digest()
    const expected = crypto.createHmac('sha256', blindKey)
      .update('musbook:email-blind-index:v1:elek@example.com').digest('hex')
    assert.equal(index, `ebi:v1:${expected}`)
    assert.equal(emailBlindIndex(''), null)
    assert.equal(emailBlindIndex(null), null)
    assert.equal(normalizeEmail('  A@B.hu '), 'a@b.hu')
    assert.equal(normalizeEmail(''), null)
  })
})

test('blind index changes with the field key', async () => {
  let first
  await withKey(async () => { first = emailBlindIndex('elek@example.com') })
  await withKey(async () => {
    assert.notEqual(emailBlindIndex('elek@example.com'), first)
  })
})

test('without a key there is no blind index and plaintext fallback works', () => {
  withoutKey(() => {
    assert.equal(emailBlindIndex('elek@example.com'), null)
    assert.equal(encryptEmail('Elek@Example.com'), 'elek@example.com')
    assert.equal(decodeStoredEmail('elek@example.com', null), 'elek@example.com')
    assert.ok(storedEmailMatches({ email: 'elek@example.com' }, 'ELEK@example.com'))
    // Backfill must not copy plaintext into the encrypted column.
    const record = { email: 'elek@example.com' }
    assert.equal(backfillEmailStorage(record), false)
    assert.equal(record.emailEncrypted, undefined)
  })
})

test('encrypted email uses a random IV and decodes without plaintext', async () => {
  await withKey(async () => {
    const a = encryptEmail('elek@example.com')
    const b = encryptEmail('elek@example.com')
    assert.ok(isEncryptedField(a))
    assert.notEqual(a, b)
    assert.ok(!a.includes('elek'))
    assert.equal(decodeStoredEmail(null, a), 'elek@example.com')
    assert.equal(decodeStoredEmail('', a), 'elek@example.com')
    // Legacy deterministic muses.email value also decodes.
    assert.equal(
      decodeStoredEmail(encryptFieldDeterministic('elek@example.com'), null),
      'elek@example.com',
    )
    // Tampered ciphertext falls back to plaintext in phase 1, and to
    // null once plaintext is gone (phase 2) instead of guessing.
    const tampered = a.slice(0, -2) + 'AA'
    assert.equal(decodeStoredEmail('elek@example.com', tampered), 'elek@example.com')
    assert.equal(decodeStoredEmail(null, tampered), null)
    assert.equal(encryptEmail(null), null)
  })
})

test('record helpers: apply, backfill, match, strip', async () => {
  await withKey(async () => {
    const record = applyEmailStorage({ id: '1' }, 'Elek@Example.com')
    assert.equal(record.email, 'elek@example.com') // phase-1 dual write
    assert.ok(isEncryptedField(record.emailEncrypted))
    assert.equal(record.emailBlindIndex, emailBlindIndex('elek@example.com'))
    assert.ok(storedEmailMatches(record, ' ELEK@example.com'))
    assert.ok(!storedEmailMatches(record, 'masik@example.com'))
    assert.ok(sameStoredEmail(record, applyEmailStorage({}, 'elek@example.com')))
    assert.ok(!sameStoredEmail(record, applyEmailStorage({}, 'masik@example.com')))
    assert.ok(!sameStoredEmail(record, { email: null }))
    const view = withDecodedEmail(record)
    assert.equal(view.email, 'elek@example.com')
    assert.equal(view.emailEncrypted, undefined)
    assert.equal(view.emailBlindIndex, undefined)

    // Legacy plaintext-only record backfills once, then is idempotent.
    const legacy = { email: 'Regi@Example.com' }
    assert.equal(backfillEmailStorage(legacy), true)
    assert.ok(isEncryptedField(legacy.emailEncrypted))
    assert.equal(legacy.emailBlindIndex, emailBlindIndex('regi@example.com'))
    assert.equal(backfillEmailStorage(legacy), false)

    // Phase-2 shape: plaintext already cleared. Lookup and decode
    // still work, and backfill never resurrects the plaintext.
    const cleared = { ...record, email: null }
    assert.ok(storedEmailMatches(cleared, 'elek@example.com'))
    assert.equal(withDecodedEmail(cleared).email, 'elek@example.com')
    assert.equal(backfillEmailStorage(cleared), false)
    assert.equal(cleared.email, null)

    // Stale blind index (email changed by an old plain-only instance)
    // does not veto the plaintext fallback.
    const stale = { email: 'uj@example.com', emailBlindIndex: emailBlindIndex('regi@example.com') }
    assert.ok(storedEmailMatches(stale, 'uj@example.com'))
  })
})

test('memory store dual-writes and looks up by blind index', async () => {
  await withKey(async () => {
    const persistPath = tmpPath()
    const store = createMemoryStore({ persistPath })
    await store.init()
    const owner = await store.createOwnerAccount({
      id: crypto.randomUUID(), email: 'Elek@Example.com', name: 'Teszt Elek',
      givenName: 'Elek', username: 'elekember', birthDate: '1990-05-10',
      passwordHash: 'hash', registrationMethod: 'email',
      emailVerifiedAt: Date.now(), legalVersion: null,
    })
    assert.equal(owner.email, 'elek@example.com')
    assert.equal(owner.emailEncrypted, undefined)
    assert.equal(owner.emailBlindIndex, undefined)

    const saved = JSON.parse(readFileSync(persistPath, 'utf8'))
    const stored = saved.pendingOwners[0]
    assert.equal(stored.email, 'elek@example.com') // phase-1 dual write
    assert.ok(isEncryptedField(stored.emailEncrypted))
    assert.ok(!stored.emailEncrypted.includes('elek'))
    assert.equal(stored.emailBlindIndex, emailBlindIndex('elek@example.com'))

    assert.equal((await store.getOwnerAccountByEmail('ELEK@example.com')).id, owner.id)
    assert.equal(await store.getOwnerAccountByEmail('nincs@example.com'), null)
    assert.equal(await store.ownerEmailExists('elek@EXAMPLE.com'), true)
    assert.equal(await store.ownerEmailExists('nincs@example.com'), false)

    await store.startOwnerSession(owner.id, 'mbo_test_session')
    const bySession = await store.getOwnerBySession('mbo_test_session')
    assert.equal(bySession.email, 'elek@example.com')
    assert.equal(bySession.emailBlindIndex, undefined)
    assert.equal((await store.getOwnerById(owner.id)).email, 'elek@example.com')

    const muse = await store.createMuse({
      id: crypto.randomUUID(), ownerId: null, email: 'elek@example.com',
      username: 'elekmuse', name: 'ElekMuse', token: 'mb_test_token',
    })
    assert.equal((await store.getMuseByEmail('Elek@Example.com')).id, muse.id)
    assert.equal(await store.getMuseByEmail('nincs@example.com'), null)

    const targets = await store.listBirthDateCampaignTargets()
    assert.equal(targets.length, 0) // birth date present
    const exported = await store.exportOwnerData(owner.id)
    assert.equal(exported.owner.email, 'elek@example.com')
    assert.equal(exported.owner.emailEncrypted, undefined)
    assert.equal(exported.owner.emailBlindIndex, undefined)
    assert.equal(exported.muse.id, muse.id) // linked by blind index
  })
})

test('memory store works with plaintext cleared (phase-2 shape)', async () => {
  await withKey(async () => {
    const persistPath = tmpPath()
    const store = createMemoryStore({ persistPath })
    await store.init()
    const owner = await store.upsertOwner({
      id: crypto.randomUUID(), email: 'fazis2@example.com', name: 'Fázis Kettő',
      givenName: 'Fázis', sessionToken: 'mbo_phase2',
    })
    const muse = await store.createMuse({
      id: crypto.randomUUID(), ownerId: null, email: 'fazis2@example.com',
      username: 'fazis2muse', name: 'Fazis2', token: 'mb_phase2',
    })
    // Simulate the phase-2 deploy clearing every plaintext email.
    const saved = JSON.parse(readFileSync(persistPath, 'utf8'))
    for (const record of [...saved.owners, ...saved.pendingOwners, ...saved.muses]) {
      record.email = null
    }
    writeFileSync(persistPath, JSON.stringify(saved))

    const reopened = createMemoryStore({ persistPath })
    await reopened.init()
    assert.equal((await reopened.getOwnerAccountByEmail('fazis2@example.com')).id, owner.id)
    assert.equal(await reopened.ownerEmailExists('fazis2@example.com'), true)
    const bySession = await reopened.getOwnerBySession('mbo_phase2')
    assert.equal(bySession.email, 'fazis2@example.com')
    assert.equal((await reopened.getMuseByEmail('fazis2@example.com')).id, muse.id)
    const exported = await reopened.exportOwnerData(owner.id)
    assert.equal(exported.owner.email, 'fazis2@example.com')
    assert.equal(exported.muse.id, muse.id)
    // Deletion finds the email-linked Muse by blind index alone.
    assert.equal(await reopened.deleteOwnerAccount(owner.id), true)
    assert.equal(await reopened.getOwnerAccountByEmail('fazis2@example.com'), null)
    assert.equal(await reopened.getMuseByEmail('fazis2@example.com'), null)
    // Init/backfill did not resurrect plaintext anywhere.
    const after = JSON.parse(readFileSync(persistPath, 'utf8'))
    assert.equal(after.owners.length + after.pendingOwners.length + after.muses.length, 0)
  })
})

test('memory init backfills legacy plaintext records', async () => {
  await withKey(async () => {
    const persistPath = tmpPath()
    writeFileSync(persistPath, JSON.stringify({
      pendingOwners: [{
        id: crypto.randomUUID(), email: 'Regi@Example.com', name: 'Régi Ember',
        givenName: 'Régi', createdAt: Date.now(), registrationPending: true,
        registrationActivityAt: Date.now(),
      }],
      muses: [{
        id: crypto.randomUUID(), ownerId: null, email: 'regi@example.com',
        username: 'regimuse', name: 'RegiMuse', status: 'pending',
        feedSeenBaselineAt: 1, createdAt: Date.now(),
      }],
    }))
    const store = createMemoryStore({ persistPath })
    await store.init()
    const saved = JSON.parse(readFileSync(persistPath, 'utf8'))
    const owner = saved.pendingOwners[0]
    assert.ok(isEncryptedField(owner.emailEncrypted))
    assert.equal(owner.emailBlindIndex, emailBlindIndex('regi@example.com'))
    assert.equal(saved.muses[0].emailBlindIndex, owner.emailBlindIndex)
    assert.equal(saved.muses[0].ownerId, owner.id) // legacy link kept
    assert.equal((await store.getOwnerAccountByEmail('regi@example.com')).id, owner.id)
  })
})

test('app: legacy verify mail, login, admin check, export, delete use decoded email', async () => {
  await withKey(async () => {
    const sent = []
    const previousAdmins = process.env.MUSBOOK_ADMIN_EMAILS
    process.env.MUSBOOK_ADMIN_EMAILS = 'admin@example.com'
    const store = createMemoryStore({ persistPath: tmpPath() })
    const app = createMusbookApp(store, {
      isProd: true, authV2: true, mailer: async (mail) => { sent.push(mail) },
    })
    const server = app.listen(0)
    const base = `http://127.0.0.1:${server.address().port}`
    const call = async (method, path, body, auth) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(auth?.token ? { 'x-owner-token': auth.token } : {}),
          ...(auth?.cookie ? { cookie: auth.cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return {
        status: res.status,
        body: await res.json().catch(() => ({})),
        setCookie: res.headers.get('set-cookie'),
      }
    }
    try {
      const legacy = await store.createOwnerAccount({
        id: crypto.randomUUID(), email: 'admin@example.com', name: 'Admin Ember', givenName: 'Ember',
        username: 'adminember', birthDate: '1990-05-10', passwordHash: await hashPassword('Jelszo1!'),
        googleSub: null, registrationMethod: 'email', emailVerifiedAt: null, legalVersion: null,
      })
      const token = `mbv_${crypto.randomBytes(16).toString('hex')}`
      await store.createAuthToken({ id: crypto.randomUUID(), ownerId: legacy.id, purpose: 'verify', token, expiresAt: Date.now() + 3600_000 })
      assert.equal((await call('POST', '/api/owner/verify-email', { token })).status, 200)
      assert.equal(sent[0].to, 'admin@example.com') // mail to decoded address
      const login = await call('POST', '/api/owner/login', {
        email: 'ADMIN@example.com', password: 'Jelszo1!',
      })
      assert.equal(login.status, 200)
      // Session travels as a body token or an httpOnly cookie,
      // depending on the release; either proves the decoded email.
      const auth = login.body.ownerToken
        ? { token: login.body.ownerToken }
        : { cookie: String(login.setCookie || '').split(';')[0] }
      assert.ok(auth.token || auth.cookie, JSON.stringify(login.body))
      assert.equal(login.body.owner.email, 'admin@example.com')
      assert.equal(login.body.isAdmin, true)
      // Admin email check runs on the decoded session email.
      const admin = await call('GET', '/api/admin/birth-date-campaign', undefined, auth)
      assert.equal(admin.status, 200, JSON.stringify(admin.body))
      const exported = await call('POST', '/api/owner/export', { password: 'Jelszo1!' }, auth)
      assert.equal(exported.status, 200)
      assert.equal(exported.body.owner.email, 'admin@example.com')
      assert.equal(exported.body.owner.emailBlindIndex, undefined)
      assert.equal(exported.body.owner.emailEncrypted, undefined)
      const deleted = await call('DELETE', '/api/owner/account', { email: 'admin@example.com', password: 'Jelszo1!' }, auth)
      assert.equal(deleted.status, 200)
      assert.equal(await store.ownerEmailExists('admin@example.com'), false)
    } finally {
      if (previousAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
      else process.env.MUSBOOK_ADMIN_EMAILS = previousAdmins
      server.close()
    }
  })
})

// --- Postgres: no live database in tests, so drive the repositories
// and the schema runner with a recording fake pool and assert the SQL
// shape and parameters (blind index, dual write, decoded email).

function fakePool(handler) {
  const calls = []
  const pool = {
    calls,
    async query(sql, params) {
      calls.push({ sql: String(sql), params })
      return handler(String(sql), params, calls) || { rows: [], rowCount: 0 }
    },
    async connect() {
      return {
        query: (sql, params) => pool.query(sql, params),
        release() {},
      }
    },
  }
  return pool
}

test('pg owner account create dual-writes and lookup uses blind index', async () => {
  await withKey(async () => {
    const id = crypto.randomUUID()
    const pool = fakePool((sql, params) => {
      if (sql.includes('insert into pending_owners')) {
        return { rows: [{
          id, email: params[1], emailEncrypted: params[2], name: params[4],
          givenName: params[5], registrationPending: true,
        }] }
      }
      if (sql.includes('from owners')) return { rows: [] }
      if (sql.includes('from pending_owners')) {
        return { rows: [{
          id, email: null, emailEncrypted: encryptEmail('elek@example.com'),
          name: 'Teszt', registrationPending: true,
        }] }
      }
      return { rows: [] }
    })
    const repo = createOwnerAccountsRepository({ pool })
    const created = await repo.createOwnerAccount({
      id, email: 'Elek@Example.com', name: 'Teszt Elek', givenName: 'Elek',
      username: 'elekember', birthDate: '1990-05-10', passwordHash: 'hash',
      registrationMethod: 'email', emailVerifiedAt: Date.now(), legalVersion: null,
    })
    const insert = pool.calls.find((c) => c.sql.includes('insert into pending_owners'))
    assert.match(insert.sql, /email, email_encrypted, email_blind_index/)
    assert.equal(insert.params[1], 'elek@example.com') // phase-1 dual write
    assert.ok(isEncryptedField(insert.params[2]))
    assert.equal(insert.params[3], emailBlindIndex('elek@example.com'))
    assert.equal(created.email, 'elek@example.com')
    assert.equal(created.emailEncrypted, undefined)

    // Lookup by blind index; the row decodes even with plaintext gone.
    const found = await repo.getOwnerAccountByEmail('ELEK@example.com')
    const lookup = pool.calls.find((c) => c.sql.includes('email_blind_index = $1'))
    assert.ok(lookup, 'lookup must use the blind index')
    assert.equal(lookup.params[0], emailBlindIndex('elek@example.com'))
    assert.equal(lookup.params[1], 'elek@example.com') // plaintext fallback
    assert.equal(found.email, 'elek@example.com')
    assert.equal(found.emailEncrypted, undefined)
    assert.equal(await repo.getOwnerAccountByEmail(''), null)
  })
})

test('pg ownerEmailExists and muse lookup/create use blind index', async () => {
  await withKey(async () => {
    const pool = fakePool((sql, params) => {
      if (sql.includes('as taken')) return { rows: [{ taken: true }] }
      if (sql.includes('insert into muses')) {
        return { rows: [{
          id: params[0], owner_id: null, email: params[8],
          email_encrypted: params[9], username: params[11], name: params[12],
          status: 'pending', created_at: new Date(),
        }] }
      }
      if (sql.includes('from muses')) {
        return { rows: [{
          id: crypto.randomUUID(), owner_id: null, email: null,
          email_encrypted: encryptEmail('elek@example.com'),
          username: 'elekmuse', name: 'ElekMuse', status: 'active',
          created_at: new Date(),
        }] }
      }
      return { rows: [] }
    })
    const identity = createOwnerIdentityRepository({ pool })
    assert.equal(await identity.ownerEmailExists('Elek@Example.com'), true)
    const exists = pool.calls.find((c) => c.sql.includes('as taken'))
    assert.match(exists.sql, /owners where email_blind_index = \$2/)
    assert.match(exists.sql, /pending_owners where email_blind_index = \$2/)
    assert.equal(exists.params[1], emailBlindIndex('elek@example.com'))

    const muses = createMusesRepository({
      pool, nextFeedSeq: async () => 1, touchPendingOwnerActivity: async () => {},
    })
    const created = await muses.createMuse({
      id: crypto.randomUUID(), email: 'Elek@Example.com', username: 'elekmuse',
      name: 'ElekMuse', token: 'mb_test',
    })
    const insert = pool.calls.find((c) => c.sql.includes('insert into muses'))
    assert.match(insert.sql, /email, email_encrypted, email_blind_index/)
    assert.equal(insert.params[8], encryptFieldDeterministic('elek@example.com'))
    assert.ok(isEncryptedField(insert.params[9]))
    assert.notEqual(insert.params[9], insert.params[8]) // random IV, not deterministic
    assert.equal(insert.params[10], emailBlindIndex('elek@example.com'))
    assert.equal(created.email, 'elek@example.com')

    const found = await muses.getMuseByEmail('elek@example.com')
    const lookup = pool.calls.filter((c) => c.sql.includes('from muses')).at(-1)
    assert.match(lookup.sql, /email_blind_index = \$1/)
    assert.equal(lookup.params[0], emailBlindIndex('elek@example.com'))
    assert.equal(found.email, 'elek@example.com')
    assert.equal(found.emailBlindIndex, undefined)
  })
})

test('pg session owner and export decode email, never expose storage fields', async () => {
  await withKey(async () => {
    const ownerId = crypto.randomUUID()
    const pool = fakePool((sql) => {
      if (sql.includes('session_token=$1')) {
        return { rows: [{
          id: ownerId, email: null,
          emailEncrypted: encryptEmail('admin@example.com'),
          name: 'Admin', registrationPending: false,
        }] }
      }
      if (sql.includes('from owners where id=$1')) {
        return { rows: [{
          id: ownerId, email: null,
          emailEncrypted: encryptEmail('admin@example.com'),
          name: 'Admin', registrationPending: false,
        }] }
      }
      return { rows: [] }
    })
    const notifications = createOwnerNotificationsRepository({ pool })
    const owner = await notifications.getOwnerBySession('mbo_test')
    assert.equal(owner.email, 'admin@example.com') // admin check / mail value
    assert.equal(owner.emailEncrypted, undefined)

    const exporter = createExportRepository({
      pool,
      getMuseByOwnerId: async () => null,
      getMuseByEmail: async (email) => {
        assert.equal(email, 'admin@example.com')
        return null
      },
      listChats: async () => [], listFriendships: async () => null,
      listBlocks: async () => [],
    })
    const exported = await exporter.exportOwnerData(ownerId)
    assert.equal(exported.owner.email, 'admin@example.com')
    assert.equal(exported.owner.emailEncrypted, undefined)
    assert.equal(exported.owner.emailBlindIndex, undefined)
  })
})

test('pg schema v38 DDL in both migration paths, plaintext not cleared', () => {
  assert.equal(SCHEMA_VERSION, 42)
  const src = readPostgresSource()
  // Incremental (>=13) and fresh-database branches both add the columns.
  assert.equal(src.match(/add column if not exists email_encrypted text/g).length, 6)
  assert.equal(src.match(/add column if not exists email_blind_index text/g).length, 6)
  assert.equal(src.match(/create index if not exists (owners|pending_owners|muses)_email_blind_index_idx/g).length, 6)
  // Phase 1 must not clear the plaintext column: old instances and
  // rollback still depend on the NOT NULL UNIQUE column.
  assert.doesNotMatch(src, /set email\s*=\s*(null|'')/)
  assert.doesNotMatch(src, /alter table (owners|pending_owners|muses) drop column if exists email\b/)
})

test('pg migration from v37 backfills blind index from plaintext', async () => {
  await withKey(async () => {
    const legacy = {
      owners: [{ id: crypto.randomUUID(), email: 'Elek@Example.com', email_encrypted: null, email_blind_index: null }],
      pending_owners: [{ id: crypto.randomUUID(), email: 'pending@example.com', email_encrypted: null, email_blind_index: null }],
      muses: [{
        id: crypto.randomUUID(),
        email: encryptFieldDeterministic('elek@example.com'),
        email_encrypted: null, email_blind_index: null,
      }],
    }
    const pool = fakePool((sql) => {
      if (sql.includes('select version from musbook_schema_version')) {
        return { rows: [{ version: 37 }] }
      }
      const backfill = sql.match(/select id, email, email_encrypted, email_blind_index from (\w+)/)
      if (backfill) return { rows: legacy[backfill[1]] || [] }
      return { rows: [], rowCount: 1 }
    })
    await createSchemaRunner(pool).runInit()
    const ddl = pool.calls.map((c) => c.sql).join('\n')
    assert.match(ddl, /alter table owners add column if not exists email_blind_index/)
    assert.match(ddl, /insert into musbook_schema_version \(id, version\) values \(1, 42\)/)
    const updates = pool.calls.filter((c) => /update (owners|pending_owners|muses) set email_encrypted/.test(c.sql))
    assert.equal(updates.length, 3)
    for (const update of updates) {
      assert.ok(isEncryptedField(update.params[0]))
      assert.match(update.params[1], /^ebi:v1:[0-9a-f]{64}$/)
      assert.doesNotMatch(update.sql, /\bemail\s*=/) // plaintext untouched
    }
    assert.equal(updates[0].params[1], emailBlindIndex('elek@example.com'))
    assert.equal(updates[2].params[1], emailBlindIndex('elek@example.com'))
    assert.equal(decodeStoredEmail(null, updates[0].params[0]), 'elek@example.com')
  })
})

test('pg fast path repairs plain-only rows inserted by an old instance', async () => {
  await withKey(async () => {
    const row = {
      id: crypto.randomUUID(), email: 'uj@example.com',
      email_encrypted: null, email_blind_index: null,
    }
    let probeAnswered = false
    const pool = fakePool((sql) => {
      if (sql.includes('select version from musbook_schema_version')) {
        return { rows: [{ version: SCHEMA_VERSION }] }
      }
      if (sql.includes('email_blind_index is null')) {
        probeAnswered = true
        return { rows: [{ '?column?': 1 }] }
      }
      if (/select id, email, email_encrypted, email_blind_index from owners/.test(sql)) {
        return { rows: [row] }
      }
      return { rows: [], rowCount: 1 }
    })
    await createSchemaRunner(pool).runInit()
    assert.ok(probeAnswered)
    const update = pool.calls.find((c) => c.sql.includes('update owners set email_encrypted'))
    assert.ok(update, 'plain-only row must be backfilled on cold start')
    assert.equal(update.params[1], emailBlindIndex('uj@example.com'))
    // No DDL on the fast path.
    assert.ok(!pool.calls.some((c) => /alter table/i.test(c.sql)))
  })
})

test('pg deletion links Muse by blind index with plaintext cleared', async () => {
  await withKey(async () => {
    const ownerId = crypto.randomUUID()
    const museId = crypto.randomUUID()
    const pool = fakePool((sql) => {
      if (sql.includes('from owners where id=$1')) {
        return { rows: [{
          id: ownerId, email: null,
          email_encrypted: encryptEmail('elek@example.com'),
          email_blind_index: emailBlindIndex('elek@example.com'),
        }] }
      }
      if (sql.includes('select id from muses')) return { rows: [{ id: museId }] }
      return { rows: [], rowCount: 1 }
    })
    const repo = createAccountDeletionRepository({ pool })
    assert.equal(await repo.deleteOwnerAccount(ownerId), true)
    const lookup = pool.calls.find((c) => c.sql.includes('select id from muses'))
    assert.match(lookup.sql, /email_blind_index=\$2/)
    assert.equal(lookup.params[1], emailBlindIndex('elek@example.com'))
    assert.ok(pool.calls.some((c) => c.sql.includes('delete from muses where id=$1')))
    assert.ok(pool.calls.some((c) => c.sql.includes('delete from owners where id=$1')))
  })
})

test('pg abandoned cleanup matches Muse by blind index', async () => {
  await withKey(async () => {
    const ownerId = crypto.randomUUID()
    const pool = fakePool((sql) => {
      if (sql.includes('from pending_owners p')) {
        return { rows: [{
          id: ownerId, email: null,
          email_encrypted: encryptEmail('pending@example.com'),
          email_blind_index: emailBlindIndex('pending@example.com'),
        }] }
      }
      if (sql.includes('select id from muses')) return { rows: [] }
      return { rows: [], rowCount: 1 }
    })
    const repo = createAccountLifecycleRepository({ pool })
    assert.equal(await repo.cleanupAbandonedOwners(Date.now(), 1000), 1)
    const eligibility = pool.calls.find((c) => c.sql.includes('from pending_owners p'))
    assert.match(eligibility.sql, /m\.email_blind_index = p\.email_blind_index/)
    const museLookup = pool.calls.find((c) => c.sql.includes('select id from muses'))
    assert.match(museLookup.sql, /email_blind_index = any\(\$2\)/)
    assert.deepEqual(museLookup.params[1], [emailBlindIndex('pending@example.com')])
  })
})

test('pg pending-to-owners move carries email storage columns', async () => {
  await withKey(async () => {
    const ownerId = crypto.randomUUID()
    const pool = fakePool((sql) => {
      if (sql.includes('select id from pending_owners')) return { rows: [{ id: ownerId }] }
      if (sql.includes('select id from owners')) return { rows: [{ id: ownerId }] }
      return { rows: [], rowCount: 1 }
    })
    const repo = createOwnerIdentityRepository({ pool })
    const muse = { id: crypto.randomUUID(), ownerId, status: 'pending', firstApiCallAt: null }
    await repo.recordMuseApiCall(muse)
    const move = pool.calls.find((c) => c.sql.includes('insert into owners'))
    assert.match(move.sql, /id, email, email_encrypted, email_blind_index/)
    assert.match(move.sql, /select id, email, email_encrypted, email_blind_index/)
  })
})

test('pg upsertOwner matches and fills blind index, google email change rewrites it', async () => {
  await withKey(async () => {
    const pool = fakePool((sql, params) => {
      if (sql.startsWith('update owners')) {
        return { rows: [{
          id: crypto.randomUUID(), email: params[0],
          emailEncrypted: params[8], name: 'Teszt', registrationPending: false,
        }] }
      }
      return { rows: [] }
    })
    const repo = createOwnerIdentityRepository({ pool })
    const owner = await repo.upsertOwner({
      id: crypto.randomUUID(), email: 'Elek@Example.com', name: 'Teszt Elek',
      givenName: 'Elek', sessionToken: 'mbo_test', googleSub: 'sub-1',
    })
    const update = pool.calls.find((c) => c.sql.startsWith('update owners'))
    assert.match(update.sql, /email_blind_index = \$8 or email = \$1/)
    assert.match(update.sql, /email_blind_index = case when/)
    assert.equal(update.params[7], emailBlindIndex('elek@example.com'))
    assert.ok(isEncryptedField(update.params[8]))
    assert.equal(owner.email, 'elek@example.com')
    assert.equal(owner.emailEncrypted, undefined)
  })
})
