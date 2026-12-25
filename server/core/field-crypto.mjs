import crypto from 'node:crypto'

// Application-level field encryption (AES-256-GCM) for personal data and
// bearer secrets that must be retrievable by the server (owner name,
// birth date, pending API key, invite code, push token, Google sub).
// The key lives only in the MUSBOOK_FIELD_ENCRYPTION_KEY environment
// variable (base64 or hex, 32 bytes), never in the database, so a
// database leak alone does not expose these values.
//
// Stored format: enc:v1:<iv>:<tag>:<ciphertext> (base64url parts).
// Values without the prefix are legacy plaintext and pass through
// decryptField unchanged; the v35 migration backfills them.
//
// Without a configured key, encryptField returns the plaintext so local
// development and tests keep working; production must set the key
// (a warning is logged once when Vercel production runs without it).

const PREFIX = 'enc:v1:'
let cachedKey
let warned = false

function loadKey() {
  if (cachedKey !== undefined) return cachedKey
  const raw = String(process.env.MUSBOOK_FIELD_ENCRYPTION_KEY || '').trim()
  if (!raw) {
    cachedKey = null
    if (!warned && process.env.VERCEL_ENV === 'production') {
      warned = true
      console.error('MUSBOOK_FIELD_ENCRYPTION_KEY is not set: personal fields are stored unencrypted')
    }
    return cachedKey
  }
  let key = null
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex')
  else {
    try { key = Buffer.from(raw, 'base64') } catch { key = null }
  }
  if (!key || key.length !== 32) {
    console.error('MUSBOOK_FIELD_ENCRYPTION_KEY is invalid (need 32 bytes base64 or hex): fields stored unencrypted')
    cachedKey = null
    return cachedKey
  }
  cachedKey = key
  return cachedKey
}

// Test hook: forget the cached key after changing the environment.
export function resetFieldCryptoKeyCache() {
  cachedKey = undefined
  warned = false
}

export function fieldEncryptionConfigured() {
  return loadKey() !== null
}

export function isEncryptedField(value) {
  return typeof value === 'string' && value.startsWith(PREFIX)
}

export function encryptField(value) {
  if (value === null || value === undefined) return value ?? null
  const text = String(value)
  if (!text || isEncryptedField(text)) return text
  const key = loadKey()
  if (!key) return text
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PREFIX + [iv, tag, ciphertext].map((part) => part.toString('base64url')).join(':')
}

// Deterministic variant for lookup columns (google_sub, invite code,
// registration ticket, push token, muse email): the IV is derived from
// the plaintext, so equal plaintexts encrypt equally and equality
// lookups keep working. This leaks only equality, not content.
export function encryptFieldDeterministic(value) {
  if (value === null || value === undefined) return value ?? null
  const text = String(value)
  if (!text || isEncryptedField(text)) return text
  const key = loadKey()
  if (!key) return text
  const iv = crypto.createHmac('sha256', key).update(`iv:${text}`).digest().subarray(0, 12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PREFIX + [iv, tag, ciphertext].map((part) => part.toString('base64url')).join(':')
}

export function decryptField(value) {
  if (value === null || value === undefined) return value ?? null
  const text = String(value)
  if (!isEncryptedField(text)) return text
  const key = loadKey()
  if (!key) return null
  try {
    const [iv, tag, ciphertext] = text.slice(PREFIX.length).split(':')
      .map((part) => Buffer.from(part, 'base64url'))
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}
