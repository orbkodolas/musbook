import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  applyEmailStorage,
  decryptField,
  emailBlindIndex,
  encryptEmail,
  encryptField,
  encryptFieldDeterministic,
  fieldEncryptionRotationPrepared,
  plaintextFieldsAllowed,
  resetFieldCryptoKeyCache,
} from './field-crypto.mjs'

// Audit point 1: without a valid key, personal/secret field writes fail
// instead of storing plaintext. Only an explicit local/test opt-in may
// store plaintext, and never on Vercel production/preview.

const ENV_KEYS = ['MUSBOOK_FIELD_ENCRYPTION_KEY', 'MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT', 'MUSBOOK_ALLOW_PLAINTEXT_FIELDS', 'VERCEL_ENV', 'NODE_ENV']

function withEnv(values, fn) {
  const previous = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  for (const k of ENV_KEYS) {
    if (values[k] === undefined) delete process.env[k]
    else process.env[k] = values[k]
  }
  resetFieldCryptoKeyCache()
  try {
    return fn()
  } finally {
    for (const k of ENV_KEYS) {
      if (previous[k] === undefined) delete process.env[k]
      else process.env[k] = previous[k]
    }
    resetFieldCryptoKeyCache()
  }
}

test('missing key: encrypt, deterministic, blind index and email all throw', () => {
  withEnv({}, () => {
    for (const fn of [
      () => encryptField('Teszt Elek'),
      () => encryptFieldDeterministic('sub-1'),
      () => emailBlindIndex('elek@example.com'),
      () => encryptEmail('elek@example.com'),
    ]) {
      assert.throws(fn, (err) => err.code === 'field_encryption_key_missing' && !err.message.includes('Teszt') && !err.message.includes('elek'))
    }
    // Empty values stay empty, no key needed.
    assert.equal(encryptField(null), null)
    assert.equal(encryptField(''), '')
    assert.equal(emailBlindIndex(''), null)
  })
})

test('invalid key: writes throw the same way', () => {
  withEnv({ MUSBOOK_FIELD_ENCRYPTION_KEY: 'not-a-32-byte-key' }, () => {
    assert.throws(() => encryptField('Teszt Elek'), /field_encryption_key_missing/)
    assert.throws(() => emailBlindIndex('elek@example.com'), /field_encryption_key_missing/)
  })
})

test('explicit local opt-in allows plaintext, Vercel production/preview ignores it', () => {
  withEnv({ MUSBOOK_ALLOW_PLAINTEXT_FIELDS: '1' }, () => {
    assert.equal(plaintextFieldsAllowed(), true)
    assert.equal(encryptField('Teszt Elek'), 'Teszt Elek')
    assert.equal(emailBlindIndex('elek@example.com'), null)
  })
  for (const vercelEnv of ['production', 'preview']) {
    withEnv({ MUSBOOK_ALLOW_PLAINTEXT_FIELDS: '1', VERCEL_ENV: vercelEnv }, () => {
      assert.equal(plaintextFieldsAllowed(), false)
      assert.throws(() => encryptField('Teszt Elek'), /field_encryption_key_missing/)
    })
  }
  withEnv({ MUSBOOK_ALLOW_PLAINTEXT_FIELDS: '1', NODE_ENV: 'production' }, () => {
    assert.equal(plaintextFieldsAllowed(), false)
    assert.throws(() => encryptField('Teszt Elek'), /field_encryption_key_missing/)
  })
})

test('valid key roundtrip still works in production mode', () => {
  const key = crypto.randomBytes(32).toString('base64')
  withEnv({ MUSBOOK_FIELD_ENCRYPTION_KEY: key, VERCEL_ENV: 'production' }, () => {
    const enc = encryptField('Teszt Elek')
    assert.ok(enc.startsWith('enc:v1:'))
    assert.equal(decryptField(enc), 'Teszt Elek')
    assert.match(emailBlindIndex('elek@example.com'), /^ebi:v1:/)
  })
})

test('decrypt without key returns null, never plaintext; legacy plaintext reads pass', () => {
  const key = crypto.randomBytes(32).toString('base64')
  const enc = withEnv({ MUSBOOK_FIELD_ENCRYPTION_KEY: key }, () => encryptField('Teszt Elek'))
  withEnv({}, () => {
    assert.equal(decryptField(enc), null)
    assert.equal(decryptField('legacy plain'), 'legacy plain')
  })
})

test('applyEmailStorage failure leaves no partial record', () => {
  withEnv({}, () => {
    const record = { email: 'old@example.com', emailEncrypted: 'enc:v1:x', emailBlindIndex: 'ebi:v1:x' }
    assert.throws(() => applyEmailStorage(record, 'new@example.com'), /field_encryption_key_missing/)
    assert.deepEqual(record, { email: 'old@example.com', emailEncrypted: 'enc:v1:x', emailBlindIndex: 'ebi:v1:x' })
  })
})


test('key rotation preparation: next key decrypts, writes stay on current key', () => {
  const current = crypto.randomBytes(32).toString('base64')
  const next = crypto.randomBytes(32).toString('base64')
  let encryptedWithNext
  withEnv({ MUSBOOK_FIELD_ENCRYPTION_KEY: next }, () => {
    encryptedWithNext = encryptField('rotation@example.com')
    assert.equal(fieldEncryptionRotationPrepared(), false)
  })
  withEnv({ MUSBOOK_FIELD_ENCRYPTION_KEY: current, MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT: next }, () => {
    assert.equal(fieldEncryptionRotationPrepared(), true)
    assert.equal(decryptField(encryptedWithNext), 'rotation@example.com')
    const written = encryptField('current@example.com')
    assert.equal(decryptField(written), 'current@example.com')
    // A value written now must not require the next key: removing NEXT
    // still decrypts it with the current primary.
    delete process.env.MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT
    resetFieldCryptoKeyCache()
    assert.equal(decryptField(written), 'current@example.com')
    assert.equal(decryptField(encryptedWithNext), null)
  })
})
