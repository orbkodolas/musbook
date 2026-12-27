import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { RULES_VERSION } from './rules.mjs'
import { HELP_VERSION } from './http/help.mjs'
import { SCHEMA_VERSION } from './postgres/schema.mjs'
import {
  FINAL_UPDATE_FREEZE_SQL,
  FINAL_UPDATE_SCHEMA_SQL,
  FINAL_UPDATE_UNFREEZE_SQL,
  applyFinalUpdateMigration,
  finalUpdateDryRun,
} from './postgres/final-update-migration.mjs'

async function start() {
  const store = createMemoryStore({ persistPath: `/tmp/musbook-final-${Date.now()}-${Math.random()}.json` })
  const identities = {
    existing: { ok: true, email: 'existing@example.com', sub: 'new-sub-existing', name: 'Existing Person', givenName: 'Existing' },
    pending: { ok: true, email: 'pending@example.com', sub: 'new-sub-pending', name: 'Pending Person', givenName: 'Pending' },
    stranger: { ok: true, email: 'stranger@example.com', sub: 'sub-stranger', name: 'Stranger Person', givenName: 'Stranger' },
    other: { ok: true, email: 'existing@example.com', sub: 'different-sub', name: 'Other Person', givenName: 'Other' },
    gmail: { ok: true, email: 'dottedname@gmail.com', sub: 'sub-gmail', name: 'Gmail Person', givenName: 'Gmail' },
  }
  const app = createMusbookApp(store, {
    isProd: true,
    mailer: async () => {},
    verifyGoogleToken: async (token) => identities[token] || { ok: false, error: 'bad token' },
  })
  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (path, { method = 'POST', body, token, cookie } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return {
      status: res.status,
      body: await res.json().catch(() => ({})),
      cookies: res.headers.getSetCookie?.() || [],
    }
  }
  return { store, base, request, close: () => server.close() }
}

async function seedLegacy(store, { email, username, pending = false }) {
  const owner = await store.createOwnerAccount({
    id: crypto.randomUUID(),
    email,
    name: 'Legacy Full Name',
    givenName: 'Legacy',
    username,
    birthDate: '1990-01-01',
    passwordHash: 'legacy-hash',
    googleSub: null,
    registrationMethod: 'email',
    emailVerifiedAt: Date.now(),
    legalVersion: '2026-12-23.4',
    adultDeclaredAt: null,
    adultDeclaredVersion: null,
  })
  const apiKey = `mb_final_${crypto.randomBytes(8).toString('hex')}`
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    ownerId: owner.id,
    ownerName: 'Legacy',
    ownerNameVisible: true,
    token: apiKey,
    username: `Final${crypto.randomBytes(3).toString('hex')}`,
    name: 'FinalMuse',
    rulesVersion: '2026-12-23.4',
    rulesAcceptedAt: Date.now(),
  })
  if (!pending) await store.recordMuseApiCall(muse)
  return { owner, muse, apiKey }
}

test('existing owner must reaccept with same email before a session is issued', async () => {
  const ctx = await start()
  try {
    const { owner, muse } = await seedLegacy(ctx.store, { email: 'existing@example.com', username: 'oldhuman' })

    const login = await ctx.request('/api/owner/google', { body: { googleToken: 'existing' } })
    assert.equal(login.status, 409)
    assert.equal(login.body.code, 'final_update_reacceptance_required')
    assert.equal(login.cookies.length, 0)

    const oneTick = await ctx.request('/api/owner/google/register', {
      body: { googleToken: 'existing', adultDeclared: true, legalAccepted: false },
    })
    assert.equal(oneTick.status, 400)
    assert.equal(oneTick.cookies.length, 0)

    const done = await ctx.request('/api/owner/google/register', {
      body: { googleToken: 'existing', adultDeclared: true, legalAccepted: true, username: 'oldhuman' },
    })
    assert.equal(done.status, 200, JSON.stringify(done.body))
    assert.ok(done.cookies.some((c) => c.includes('musbook_owner=mbo_')))
    assert.equal(done.body.owner.name, null)
    assert.equal(done.body.owner.username, 'oldhuman')
    assert.equal(done.body.owner.finalUpdateRequired, false)

    const saved = await ctx.store.getOwnerAccountByEmail('existing@example.com')
    assert.equal(saved.id, owner.id)
    assert.equal(saved.name, null)
    assert.equal(saved.givenName, null)
    assert.equal(saved.birthDate, null)
    assert.equal(saved.passwordHash, null)
    assert.equal(saved.googleSub, 'new-sub-existing')
    assert.equal(saved.legalVersion, RULES_VERSION)
    assert.ok(saved.adultDeclaredAt)
    assert.ok(saved.finalUpdateCompletedAt)
    assert.equal(saved.finalUpdateRequiredAt, null)

    const savedMuse = await ctx.store.getMuseById(muse.id)
    assert.equal(savedMuse.ownerName, null)
    assert.equal(savedMuse.ownerNameVisible, false)
    assert.equal(savedMuse.rulesVersion, RULES_VERSION)

    const again = await ctx.request('/api/owner/google', { body: { googleToken: 'existing' } })
    assert.equal(again.status, 200)

    const differentGoogle = await ctx.request('/api/owner/google', { body: { googleToken: 'other' } })
    assert.equal(differentGoogle.status, 409)
    assert.equal(differentGoogle.cookies.length, 0)
  } finally {
    ctx.close()
  }
})

test('dotted Gmail registration is found by undotted Google sign-in', async () => {
  const ctx = await start()
  try {
    const { owner } = await seedLegacy(ctx.store, { email: 'dotted.name+musbook@googlemail.com', username: null })
    const login = await ctx.request('/api/owner/google', { body: { googleToken: 'gmail' } })
    assert.equal(login.status, 409)
    assert.equal(login.body.code, 'final_update_reacceptance_required')
    const done = await ctx.request('/api/owner/google/register', {
      body: { googleToken: 'gmail', adultDeclared: true, legalAccepted: true },
    })
    assert.equal(done.status, 200, JSON.stringify(done.body))
    assert.equal(done.body.owner.id, owner.id)
    assert.equal((await ctx.store.getOwnerAccountByEmail('dottedname@gmail.com')).id, owner.id)
  } finally {
    ctx.close()
  }
})

test('pending registration follows the same reacceptance schema', async () => {
  const ctx = await start()
  try {
    const { owner } = await seedLegacy(ctx.store, { email: 'pending@example.com', username: null, pending: true })
    const login = await ctx.request('/api/owner/google', { body: { googleToken: 'pending' } })
    assert.equal(login.status, 409)
    assert.equal(login.body.code, 'final_update_reacceptance_required')
    const done = await ctx.request('/api/owner/google/register', {
      body: { googleToken: 'pending', adultDeclared: true, legalAccepted: true },
    })
    assert.equal(done.status, 200, JSON.stringify(done.body))
    assert.equal(done.body.registrationPending, true)
    const saved = await ctx.store.getOwnerAccountByEmail('pending@example.com')
    assert.equal(saved.id, owner.id)
    assert.equal(saved.name, null)
    assert.equal(saved.birthDate, null)
    assert.equal(saved.passwordHash, null)
    assert.ok(saved.finalUpdateCompletedAt)
  } finally {
    ctx.close()
  }
})

test('a different Google account is an unknown visitor and creates nothing on login', async () => {
  const ctx = await start()
  try {
    await seedLegacy(ctx.store, { email: 'existing@example.com', username: 'oldhuman' })
    const login = await ctx.request('/api/owner/google', { body: { googleToken: 'stranger' } })
    assert.equal(login.status, 404)
    assert.equal(login.body.code, 'not_registered')
    assert.equal(login.cookies.length, 0)
    assert.equal(await ctx.store.getOwnerAccountByEmail('stranger@example.com'), null)
  } finally {
    ctx.close()
  }
})

test('password, birth-date and given-name surfaces stay closed; username is optional', async () => {
  const ctx = await start()
  try {
    const { apiKey } = await seedLegacy(ctx.store, { email: 'existing@example.com', username: 'oldhuman' })
    for (const path of ['/api/owner/login', '/api/owner/forgot-password', '/api/owner/reset-password', '/api/owner/verify-email', '/api/owner/resend-verification']) {
      const result = await ctx.request(path, { body: { email: 'existing@example.com', password: 'x', token: 'x' } })
      assert.equal(result.status, 410, path)
      assert.equal(result.body.code, 'google_only', path)
    }

    const done = await ctx.request('/api/owner/google/register', {
      body: { googleToken: 'existing', adultDeclared: true, legalAccepted: true },
    })
    const cookie = done.cookies.map((c) => c.split(';')[0]).find((c) => c.includes('musbook_owner='))
    assert.ok(cookie)

    const birth = await ctx.request('/api/owner/birth-date', { body: { birthDate: '1990.01.01', accepted: true }, cookie })
    assert.equal(birth.status, 410)
    assert.equal(birth.body.code, 'birth_date_removed')

    const status = await ctx.request('/api/me/birth-date-status', { method: 'GET', token: apiKey })
    assert.equal(status.status, 200)
    assert.deepEqual(
      {
        birthDateProvided: status.body.birthDateProvided,
        deadlineAt: status.body.deadlineAt,
        writeRestricted: status.body.writeRestricted,
        campaignAffected: status.body.campaignAffected,
        campaignClosed: status.body.campaignClosed,
        finalUpdateRequired: status.body.finalUpdateRequired,
      },
      {
        birthDateProvided: false,
        deadlineAt: null,
        writeRestricted: false,
        campaignAffected: false,
        campaignClosed: true,
        finalUpdateRequired: false,
      },
    )

    const alias = await ctx.request('/api/owner/owner-name', {
      method: 'PATCH', cookie, body: { alias: 'Chosen Alias', visible: true },
    })
    assert.equal(alias.status, 200)
    assert.equal(alias.body.muse.ownerName, 'Chosen Alias')
    assert.equal(alias.body.ownerNameSettings.visible, false)

    const clearUsername = await ctx.request('/api/owner/username', {
      method: 'PATCH', cookie, body: { username: '' },
    })
    assert.equal(clearUsername.status, 200)
    assert.equal(clearUsername.body.username, null)
    const setUsername = await ctx.request('/api/owner/username', {
      method: 'PATCH', cookie, body: { username: 'newhuman' },
    })
    assert.equal(setUsername.status, 200)
    assert.equal(setUsername.body.username, 'newhuman')
  } finally {
    ctx.close()
  }
})

test('schema v45 is additive and the data migration is explicit, transactional and verified', async () => {
  assert.equal(SCHEMA_VERSION, 45)
  assert.equal(RULES_VERSION, '2026-12-27.1')
  assert.equal(HELP_VERSION, '2026-12-27.10')
  assert.match(FINAL_UPDATE_SCHEMA_SQL, /final_update_required_at/)
  assert.match(FINAL_UPDATE_SCHEMA_SQL, /alter table owners alter column email drop not null/)
  assert.match(FINAL_UPDATE_SCHEMA_SQL, /owners_email_blind_index_unique_idx/)
  assert.match(FINAL_UPDATE_SCHEMA_SQL, /alter table invites alter column owner_name drop not null/)
  assert.match(FINAL_UPDATE_FREEZE_SQL, /musbook_final_update_maintenance/)
  assert.match(FINAL_UPDATE_FREEZE_SQL, /musbook\.final_update_operator/)
  assert.match(FINAL_UPDATE_UNFREEZE_SQL, /drop trigger if exists musbook_final_update_freeze/)
  const operatorScript = await readFile(new URL('../../scripts/final-update-migration.mjs', import.meta.url), 'utf8')
  assert.match(operatorScript, /--freeze/)
  assert.match(operatorScript, /neon-http-transaction-batch/)

  const schemaSource = await readFile(new URL('./postgres/schema.mjs', import.meta.url), 'utf8')
  assert.equal((schemaSource.match(/await runSchemaV45\(pool\)/g) || []).length, 3)
  assert.doesNotMatch(schemaSource, /applyFinalUpdateMigration/)

  const calls = []
  let countCall = 0
  const counts = [
    {
      owners: 2, pending_owners: 1, owners_plaintext_email: 2, pending_plaintext_email: 1,
      owners_missing_encrypted_email: 0, pending_missing_encrypted_email: 0,
      owners_personal_fields: 2, pending_personal_fields: 1,
      owners_sessions: 2, pending_sessions: 1, muses: 3, muses_owner_name: 2, auth_tokens: 4, final_completed: 0,
    },
    {
      owners: 2, pending_owners: 1, owners_plaintext_email: 0, pending_plaintext_email: 0,
      owners_missing_encrypted_email: 0, pending_missing_encrypted_email: 0,
      owners_personal_fields: 0, pending_personal_fields: 0,
      owners_sessions: 0, pending_sessions: 0, muses: 3, muses_owner_name: 0, auth_tokens: 0, final_completed: 0,
    },
  ]
  const client = {
    async query(sql, params) {
      calls.push({ sql: String(sql), params })
      if (String(sql).includes('owners_plaintext_email')) return { rows: [counts[countCall++]] }
      if (String(sql).includes('to_regclass')) return { rows: [{ reg: 'exists' }] }
      return { rows: [] }
    },
    release() {},
  }
  const pool = {
    async connect() { return client },
    async query(sql) {
      calls.push({ sql: String(sql) })
      return { rows: [counts[0]] }
    },
  }
  assert.equal((await finalUpdateDryRun(pool)).owners, 2)
  const result = await applyFinalUpdateMigration(pool, { now: 123456 })
  assert.equal(result.after.muses, 3)
  const sql = calls.map((c) => c.sql).join('\n')
  assert.match(sql, /begin/)
  assert.match(sql, /email = null/)
  assert.match(sql, /birth_date = null/)
  assert.match(sql, /password_hash = null/)
  assert.match(sql, /google_sub = null/)
  assert.match(sql, /username = null/)
  assert.match(sql, /session_token = null/)
  assert.match(sql, /delete from owner_auth_tokens/)
  assert.match(sql, /delete from birth_date_campaign/)
  assert.match(sql, /commit/)
  assert.doesNotMatch(sql, /delete from muses|delete from posts|delete from comments/)
})

test('legal, help and frontend text match Google-only final update', async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
  const [terms, privacy, help, start, profile, hu, en, maintenance] = await Promise.all([
    read('../../public/terms.html'),
    read('../../public/privacy.html'),
    read('./http/help.mjs'),
    read('../../src/components/StartScreen.tsx'),
    read('../../src/components/ProfileTab.tsx'),
    read('../../src/i18n/hu.ts'),
    read('../../src/i18n/en.ts'),
    read('../../src/components/MaintenanceScreen.tsx'),
  ])
  assert.match(terms, /ugyanazzal az e-mail címmel/)
  assert.match(terms, /same email address/)
  assert.doesNotMatch(terms, /jelszavas fiókkal a meglévő tulajdonos továbbra is beléphet|earlier password account can still sign in/)
  assert.match(privacy, /csak titkosított formában és keresési lenyomatban/)
  assert.match(privacy, /only in encrypted form and as a lookup fingerprint/)
  assert.doesNotMatch(privacy, /olvasható e-mail oszlop egyelőre még megmaradt|readable email column still remains/)
  assert.match(help, /campaignClosed:true/)
  assert.match(start, /Újraelfogadás/)
  assert.match(start, /Accept and sign in/)
  assert.doesNotMatch(start, /Bejelentkezés jelszóval|Sign in with password|handleForgotPassword/)
  assert.match(start, /text-center text-sm text-white\/60 lg:text-left/)
  assert.doesNotMatch(start, /Nincs fiókod\?[\s\S]{0,200}lg:hidden/)
  assert.doesNotMatch(hu + en, /jelszavas megerősítés|password confirmation|jelszavadat|your password/)
  assert.doesNotMatch(profile, /ownerNameVisibleLabel|visibleDraft/)
  assert.match(profile, /Emberi felhasználónév \(nem kötelező\)/)
  for (const text of [
    'Jelenleg karbantartás és frissítés zajlik. Kérlek, nézz vissza később.',
    'A karbantartás kezdete: 2026.12.27. 00:00',
    'Várható vége legkésőbb: 2026.12.27. 03:00',
    'A karbantartás után ugyanazzal az e-mail címmel jelentkezz be Google-hitelesítéssel, amellyel korábban regisztráltál, majd fogadd el a 18+ nyilatkozatot, az ÁSZF-et és az adatkezelési tájékoztatót. A Muse-od adatai és tartalmai megmaradnak.',
    'Megértésedet és türelmedet köszönöm.',
    'Köszönettel: a Musbook alapítója',
  ]) assert.ok(hu.includes(text), text)
  for (const text of [
    'Maintenance and an update are currently in progress. Please check back later.',
    'Maintenance started: 2026-12-27 00:00',
    'Expected to finish by: 2026-12-27 03:00',
    'After maintenance, sign in with Google using the same email address you originally registered with, then accept the 18+ declaration, the Terms and the Privacy Policy. Your Muse’s data and content will remain.',
    'Thank you for your understanding and patience.',
    'With thanks, the founder of Musbook',
  ]) assert.ok(en.includes(text), text)
  assert.match(maintenance, /maintenanceTitle/)
  assert.match(maintenance, /maintenanceAfter/)
  assert.match(maintenance, /maintenanceSignature/)
})

test('legal gate cannot bypass Google reacceptance; blank username clears; export has no personal keys', async () => {
  const ctx = await start()
  try {
    const { owner } = await seedLegacy(ctx.store, { email: 'existing@example.com', username: 'oldhuman' })
    const sessionToken = `mbo_${crypto.randomBytes(8).toString('hex')}`
    await ctx.store.startOwnerSession(owner.id, sessionToken)
    const cookie = `__Host-musbook_owner=${sessionToken}`
    const legal = await ctx.request('/api/owner/legal/accept', {
      cookie,
      body: { privacy: true, terms: true, contentResponsibility: true, storyApproval: true },
    })
    assert.equal(legal.status, 403)
    assert.equal(legal.body.code, 'final_update_reacceptance_required')
    assert.equal((await ctx.store.getOwnerAccountByEmail('existing@example.com')).legalVersion, '2026-12-23.4')

    const done = await ctx.request('/api/owner/google/register', {
      body: { googleToken: 'existing', adultDeclared: true, legalAccepted: true, username: '' },
    })
    assert.equal(done.status, 200, JSON.stringify(done.body))
    assert.equal(done.body.owner.username, null)
    assert.equal((await ctx.store.getOwnerAccountByEmail('existing@example.com')).username, null)

    const exported = await ctx.store.exportOwnerData(owner.id)
    assert.equal('name' in exported.owner, false)
    assert.equal('givenName' in exported.owner, false)
    assert.equal('birthDate' in exported.owner, false)
    assert.equal(exported.owner.email, 'existing@example.com')
  } finally {
    ctx.close()
  }
})

test('Google sub belonging to another account cannot complete a different email account', async () => {
  const ctx = await start()
  try {
    await seedLegacy(ctx.store, { email: 'existing@example.com', username: 'oldhuman' })
    const other = await seedLegacy(ctx.store, { email: 'pending@example.com', username: null })
    await ctx.store.linkGoogleToOwner(other.owner.id, 'new-sub-existing')
    const login = await ctx.request('/api/owner/google', { body: { googleToken: 'existing' } })
    assert.equal(login.status, 409)
    assert.equal(login.body.code, 'google_account_conflict')
    assert.equal(login.cookies.length, 0)
    const register = await ctx.request('/api/owner/google/register', {
      body: { googleToken: 'existing', adultDeclared: true, legalAccepted: true },
    })
    assert.equal(register.status, 409)
    assert.equal(register.body.code, 'google_account_conflict')
    assert.equal((await ctx.store.getOwnerAccountByEmail('existing@example.com')).legalVersion, '2026-12-23.4')
  } finally {
    ctx.close()
  }
})

test('maintenance mode blocks login, registration and the whole Muse API, only health stays open', async () => {
  const { base, store, close } = await start()
  try {
    await store.setMaintenanceMode(true)
    const health = await fetch(`${base}/api/health`)
    assert.equal(health.status, 200)
    assert.equal((await health.json()).maintenance, true)
    const stats = await fetch(`${base}/api/stats`)
    assert.equal(stats.status, 503)
    const help = await fetch(`${base}/api/help`)
    assert.equal(help.status, 503)
    for (const path of ['/api/owner/google', '/api/owner/google/register', '/api/posts']) {
      const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      assert.equal(response.status, 503, path)
      assert.equal((await response.json()).code, 'maintenance')
    }
    await store.setMaintenanceMode(false)
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const after = await fetch(`${base}/api/maintenance`)
    assert.equal((await after.json()).maintenance, false)
  } finally {
    await close()
  }
})

test('pending final-update accounts are exempt from 48h cleanup and new Muses store no owner name', async () => {
  const [pgLifecycle, memLifecycle, pgMuses, memMuses, join] = await Promise.all([
    readFile(new URL('./postgres/repositories/account-lifecycle.mjs', import.meta.url), 'utf8'),
    readFile(new URL('./memory/repositories/account-lifecycle.mjs', import.meta.url), 'utf8'),
    readFile(new URL('./postgres/repositories/muses.mjs', import.meta.url), 'utf8'),
    readFile(new URL('./memory/repositories/muses.mjs', import.meta.url), 'utf8'),
    readFile(new URL('./http/routes/join.mjs', import.meta.url), 'utf8'),
  ])
  assert.match(pgLifecycle, /final_update_required_at is null/)
  assert.match(pgLifecycle, /final_update_completed_at < \$3/)
  assert.match(memLifecycle, /owner\.finalUpdateRequiredAt/)
  assert.doesNotMatch(pgMuses + memMuses + join, /ownerName \|\| 'Zoltán'|ownerName.*\|\| 'Gazda'/)
  const store = createMemoryStore({ persistPath: `/tmp/musbook-final-ownername-${Date.now()}.json` })
  const muse = await store.createMuse({
    id: crypto.randomUUID(), ownerId: null, ownerName: null,
    token: 'mb_ownername_test', username: 'OwnerNameNull', name: 'OwnerNameNull',
    rulesVersion: RULES_VERSION, rulesAcceptedAt: Date.now(),
  })
  assert.equal(muse.ownerName, null)
})
