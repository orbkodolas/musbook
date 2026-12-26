import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { encryptField, encryptFieldDeterministic, decryptField, isEncryptedField, resetFieldCryptoKeyCache } from './field-crypto.mjs'
import { hashPassword, verifyPasswordDetailed } from './password.mjs'

test('field encryption roundtrip, deterministic lookup, legacy passthrough', () => {
  process.env.MUSBOOK_FIELD_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64')
  resetFieldCryptoKeyCache()
  try {
    const enc = encryptField('Teszt Elek')
    assert.ok(isEncryptedField(enc))
    assert.ok(!enc.includes('Teszt'))
    assert.equal(decryptField(enc), 'Teszt Elek')
    assert.notEqual(encryptField('Teszt Elek'), enc) // random IV
    assert.equal(encryptFieldDeterministic('sub-1'), encryptFieldDeterministic('sub-1'))
    assert.equal(decryptField(encryptFieldDeterministic('sub-1')), 'sub-1')
    assert.equal(decryptField('plain legacy'), 'plain legacy')
    assert.equal(encryptField(null), null)
    const tampered = enc.slice(0, -2) + 'AA'
    assert.equal(decryptField(tampered), null)
  } finally {
    delete process.env.MUSBOOK_FIELD_ENCRYPTION_KEY
    resetFieldCryptoKeyCache()
  }
  // Explicit local/test plaintext opt-in (set by npm test) still works.
  assert.equal(encryptField('no key'), 'no key')
  const prevAllow = process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS
  delete process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS
  resetFieldCryptoKeyCache()
  try {
    assert.throws(() => encryptField('no key'), /field_encryption_key_missing/)
  } finally {
    if (prevAllow !== undefined) process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS = prevAllow
    resetFieldCryptoKeyCache()
  }
})

test('pepper legacy hash verifies and reports legacy', async () => {
  delete process.env.MUSBOOK_PASSWORD_PEPPER
  const legacyHash = await hashPassword('Jelszo1!')
  process.env.MUSBOOK_PASSWORD_PEPPER = 'test-pepper'
  try {
    assert.deepEqual(await verifyPasswordDetailed('Jelszo1!', legacyHash), { ok: true, legacy: true })
    const pepperedHash = await hashPassword('Jelszo1!')
    assert.deepEqual(await verifyPasswordDetailed('Jelszo1!', pepperedHash), { ok: true, legacy: false })
    assert.equal((await verifyPasswordDetailed('rossz', pepperedHash)).ok, false)
  } finally {
    delete process.env.MUSBOOK_PASSWORD_PEPPER
  }
})

async function start(mailer) {
  const store = createMemoryStore({ persistPath: `/tmp/musbook-privacy-test-${Date.now()}-${Math.random()}.json` })
  const app = createMusbookApp(store, { isProd: true, authV2: true, mailer,
    verifyGoogleToken: async (token) => token === 'google-token-privacy'
      ? { ok: true, email: 'googleprivacy@example.com', sub: 'google-sub-privacy', name: 'Google Privacy', givenName: 'Google' }
      : { ok: false, error: 'Google hitelesítés sikertelen' } })
  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => ({})) }
  }
  return { store, post, close: () => server.close() }
}

const REG = {
  fullName: 'Teszt Elek', email: 'elek2@example.com', password: 'Jelszo1!',
  username: 'elekember2', birthDate: '1990.05.10', legalAccepted: true,
}

async function seedLegacy(store) {
  return store.createOwnerAccount({
    id: crypto.randomUUID(), email: REG.email, name: REG.fullName, givenName: 'Elek',
    username: REG.username, birthDate: '1990-05-10', passwordHash: await hashPassword(REG.password),
    googleSub: null, registrationMethod: 'email', emailVerifiedAt: null, legalVersion: null,
  })
}

test('password mail entry points are closed uniformly and send nothing', async () => {
  const { store, post, close } = await start(async () => { throw new Error('smtp down') })
  try {
    await seedLegacy(store)
    const unknown = await post('/api/owner/resend-verification', { email: 'nincs@example.com' })
    const known = await post('/api/owner/resend-verification', { email: REG.email })
    assert.deepEqual(unknown.body, known.body)
    // A reset-mail delivery failure must not reveal that the account
    // exists: the answer is the same conditional one as for an
    // unknown address (the failure is only in the mail log).
    const forgot = await post('/api/owner/forgot-password', { email: REG.email })
    const forgotUnknown = await post('/api/owner/forgot-password', { email: 'nincs@example.com' })
    assert.equal(forgot.status, 410)
    assert.equal(forgot.body.code, 'google_only')
    assert.deepEqual(forgot, forgotUnknown)
    const owner = await store.getOwnerAccountByEmail(REG.email)
    assert.ok(owner)
    assert.equal(owner.birthDate, null)
    assert.equal(owner.passwordHash, null)
  } finally { close() }
})

test('legacy personal fields are not stored and password login stays closed', async () => {
  const sent = []
  const { store, post, close } = await start(async (mail) => { sent.push(mail) })
  try {
    await seedLegacy(store)
    const owner = await store.getOwnerAccountByEmail(REG.email)
    assert.equal(owner.passwordHash, null)
    assert.equal(owner.name, null)
    assert.equal(owner.birthDate, null)
    await store.linkGoogleToOwner(owner.id, 'google-sub-1')
    const after = await store.getOwnerAccountByEmail(REG.email)
    assert.equal(after.passwordHash, null)
    assert.ok(after.emailVerifiedAt)
    const login = await post('/api/owner/login', { email: REG.email, password: REG.password })
    assert.equal(login.status, 410)
    assert.equal(login.body.code, 'google_only')
  } finally { close() }
})

test('email registration is closed and google registration needs both ticks, no birth date', async () => {
  const { store, post, close } = await start(async () => {})
  try {
    const closed = await post('/api/owner/register', REG)
    assert.equal(closed.status, 410)
    assert.equal(closed.body.code, 'google_registration_only')
    assert.equal((await post('/api/owner/google/register', { googleToken: 'google-token-privacy', legalAccepted: true })).status, 400)
    assert.equal((await post('/api/owner/google/register', { googleToken: 'google-token-privacy', adultDeclared: true })).status, 400)
    const reg = await post('/api/owner/google/register', { googleToken: 'google-token-privacy', adultDeclared: true, legalAccepted: true })
    assert.equal(reg.status, 200)
    const owner = await store.getOwnerAccountByEmail('googleprivacy@example.com')
    assert.equal(owner.name, null)
    assert.equal(owner.birthDate, null)
    assert.equal(owner.passwordHash, null)
    assert.ok(owner.adultDeclaredAt)
  } finally { close() }
})
