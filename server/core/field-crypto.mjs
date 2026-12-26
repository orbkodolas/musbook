import crypto from 'node:crypto'

// Application-level field encryption (AES-256-GCM) for personal data and
// bearer secrets that must be retrievable by the server (owner name,
// birth date, pending API key, invite code, push token, Google sub,
// owner/Muse email).
// The key lives only in the MUSBOOK_FIELD_ENCRYPTION_KEY environment
// variable (base64 or hex, 32 bytes), never in the database, so a
// database leak alone does not expose these values.
//
// Stored format: enc:v1:<iv>:<tag>:<ciphertext> (base64url parts).
// Values without the prefix are legacy plaintext and pass through
// decryptField unchanged; the v35 migration backfills them.
//
// Fail closed (audit point 1, 2026-12-26): without a valid key, writing
// a personal/secret field throws instead of storing plaintext. The only
// exception is an explicit local/test opt-in,
// MUSBOOK_ALLOW_PLAINTEXT_FIELDS=1, which is ignored on Vercel
// production/preview and when NODE_ENV=production. Reading stays
// available: decryptField of an enc: value without the key returns null,
// never plaintext.

const PREFIX = 'enc:v1:'
let cachedKey
let cachedNextKey
let warned = false

function parseKey(rawValue) {
  const raw = String(rawValue || '').trim()
  if (!raw) return null
  let key = null
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex')
  else {
    try { key = Buffer.from(raw, 'base64') } catch { key = null }
  }
  return key && key.length === 32 ? key : null
}

function loadKey() {
  if (cachedKey !== undefined) return cachedKey
  const raw = String(process.env.MUSBOOK_FIELD_ENCRYPTION_KEY || '').trim()
  if (!raw) {
    cachedKey = null
    if (!warned && ['production', 'preview'].includes(process.env.VERCEL_ENV)) {
      warned = true
      console.error('field_encryption_key_missing: personal field writes are blocked')
    }
    return cachedKey
  }
  const key = parseKey(raw)
  if (!key) {
    console.error('field_encryption_key_invalid: personal field writes are blocked')
    cachedKey = null
    return cachedKey
  }
  cachedKey = key
  return cachedKey
}

// Test hook: forget the cached key after changing the environment.
export function resetFieldCryptoKeyCache() {
  cachedKey = undefined
  cachedNextKey = undefined
  warned = false
}

// Key-rotation preparation: a future rotation adds the new backed-up key
// as MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT beside the current key. Reads try
// the current key first, then the next key; writes still use the current
// key until an explicit, verified re-encryption migration switches the
// primary. No key is created or stored by this code.
function loadNextKey() {
  if (cachedNextKey !== undefined) return cachedNextKey
  cachedNextKey = parseKey(process.env.MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT)
  return cachedNextKey
}

export function fieldEncryptionRotationPrepared() {
  return Boolean(loadKey() && loadNextKey())
}

export function fieldEncryptionConfigured() {
  return loadKey() !== null
}

export function plaintextFieldsAllowed() {
  if (!['1', 'true'].includes(String(process.env.MUSBOOK_ALLOW_PLAINTEXT_FIELDS || '').trim().toLowerCase())) return false
  if (['production', 'preview'].includes(process.env.VERCEL_ENV)) return false
  if (process.env.NODE_ENV === 'production') return false
  return true
}

// Returns the key, or null only in explicit local/test plaintext mode.
// Otherwise throws a generic error carrying no value or key material, so
// the affected write fails before any partial record is stored.
function requireKey() {
  const key = loadKey()
  if (key) return key
  if (plaintextFieldsAllowed()) return null
  const err = new Error('field_encryption_key_missing')
  err.code = 'field_encryption_key_missing'
  throw err
}

export function isEncryptedField(value) {
  return typeof value === 'string' && value.startsWith(PREFIX)
}

export function encryptField(value) {
  if (value === null || value === undefined) return value ?? null
  const text = String(value)
  if (!text || isEncryptedField(text)) return text
  const key = requireKey()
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
  const key = requireKey()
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
  const keys = [loadKey(), loadNextKey()].filter(Boolean)
  if (!keys.length) return null
  const [iv, tag, ciphertext] = text.slice(PREFIX.length).split(':')
    .map((part) => Buffer.from(part, 'base64url'))
  for (const key of keys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    } catch { /* try the rotation key */ }
  }
  return null
}

// --- Email blind index (schema v38, phase 1 of 2) ---
//
// Email lookup must not need the plaintext column: email_encrypted holds
// the address AES-256-GCM encrypted with a random IV (so equal addresses
// do not encrypt equally), and email_blind_index holds a keyed HMAC for
// equality lookup. The blind-index key is derived from the existing
// field key with domain separation (no new environment variable), and
// the HMAC input is domain-separated and versioned too, so the index
// cannot be reused as an oracle for any other field and a future v2 can
// coexist during rotation.
//
// Phase 1 keeps the legacy plaintext `email` column dual-written (see
// schema.mjs): old instances during a rolling deploy and a rollback to
// the previous release still read/write only that column, and it is
// NOT NULL UNIQUE, so clearing it in the same deploy would break them
// (and clearing to '' would collide on the unique constraint). Phase 2,
// a separate deploy once no old instance remains, clears/drops the
// plaintext column; every lookup below already works from the blind
// index + encrypted value alone, with plaintext only as a fallback for
// rows an old instance inserted during the phase-1 rollout.

export function normalizeEmail(email) {
  const norm = String(email || '').trim().toLowerCase()
  return norm || null
}

// Gmail identity equivalence: dots in the local part, +tags and the
// googlemail.com domain all deliver to the same Google account. The
// stored address and blind index keep the exact registered form; this
// canonical form is only an identity-match fallback so a Google sign-in
// returning the undotted form still finds a dotted registration.
export function canonicalEmailIdentity(email) {
  const norm = normalizeEmail(email)
  if (!norm) return null
  const match = /^([^@]+)@(gmail|googlemail)\.com$/.exec(norm)
  if (!match) return norm
  return `${match[1].split('+')[0].replaceAll('.', '')}@gmail.com`
}

export function emailBlindIndex(email) {
  const norm = normalizeEmail(email)
  if (!norm) return null
  const key = requireKey()
  if (!key) return null
  const blindKey = crypto.createHmac('sha256', key)
    .update('musbook:email-blind-index-key:v1')
    .digest()
  const mac = crypto.createHmac('sha256', blindKey)
    .update(`musbook:email-blind-index:v1:${norm}`)
    .digest('hex')
  return `ebi:v1:${mac}`
}

export function encryptEmail(email) {
  const norm = normalizeEmail(email)
  return norm ? encryptField(norm) : null
}

// Decode a stored email from its phase-1 columns. The encrypted value
// wins; the legacy plaintext column is only a fallback (it may itself
// be a deterministic enc: value, as on muses.email). Returns null when
// neither decodes (e.g. wrong/missing key after phase 2).
export function decodeStoredEmail(plain, encrypted) {
  if (encrypted) {
    const decoded = decryptField(encrypted)
    if (decoded) return normalizeEmail(decoded)
  }
  if (plain) {
    const decoded = decryptField(plain)
    if (decoded) return normalizeEmail(decoded)
  }
  return null
}

// Store only encrypted email + blind index on a record object
// (memory store shape; Postgres writes the same values as columns).
export function applyEmailStorage(record, email) {
  const norm = normalizeEmail(email)
  // Compute first: a missing-key failure must not leave a partial record.
  const emailEncrypted = norm ? encryptEmail(norm) : null
  const blindIndex = norm ? emailBlindIndex(norm) : null
  record.email = null // final update: no plaintext email column value
  record.emailEncrypted = emailEncrypted
  record.emailBlindIndex = blindIndex
  return record
}

// Backfill email_encrypted/email_blind_index from whatever representation
// a legacy record has. Never (re)writes the plaintext column: a record
// whose plaintext was already cleared (phase 2) stays cleared. Without
// a configured key this is a no-op, so plaintext is not copied into the
// encrypted column pretending to be protected. Returns true if changed.
export function backfillEmailStorage(record) {
  if (!record || !fieldEncryptionConfigured()) return false
  const plain = decodeStoredEmail(record.email, record.emailEncrypted)
  if (!plain) return false
  let changed = false
  if (!isEncryptedField(record.emailEncrypted)) {
    record.emailEncrypted = encryptEmail(plain)
    changed = true
  }
  const blind = emailBlindIndex(plain)
  if (record.emailBlindIndex !== blind) {
    record.emailBlindIndex = blind
    changed = true
  }
  return changed
}

// Equality check for a stored record against a candidate address: blind
// index first, legacy plaintext/decoded comparison as fallback for rows
// written before the backfill or by an old instance.
export function storedEmailMatches(record, email) {
  const norm = normalizeEmail(email)
  if (!record || !norm) return false
  const blind = emailBlindIndex(norm)
  if (blind && record.emailBlindIndex === blind) return true
  // A stale blind index (email changed by an old instance that only
  // wrote plaintext) must not veto the plaintext fallback in phase 1.
  // Gmail dot/+tag/googlemail forms are the same Google identity.
  return canonicalEmailIdentity(decodeStoredEmail(record.email, record.emailEncrypted))
    === canonicalEmailIdentity(norm)
}

// Do two stored records carry the same address? Blind indexes decide
// when both have one; otherwise compare decoded values. Used to link a
// Muse to its owner without either plaintext column.
export function sameStoredEmail(a, b) {
  if (!a || !b) return false
  if (a.emailBlindIndex && a.emailBlindIndex === b.emailBlindIndex) return true
  const left = decodeStoredEmail(a.email, a.emailEncrypted)
  const right = decodeStoredEmail(b.email, b.emailEncrypted)
  return Boolean(left && right && canonicalEmailIdentity(left) === canonicalEmailIdentity(right))
}

// Copy of a stored record for callers: decoded email, storage internals
// (encrypted value and blind index) removed so they never leak into an
// API response or export.
export function withDecodedEmail(record) {
  if (!record) return record
  const { emailEncrypted, emailBlindIndex, ...rest } = record
  return { ...rest, email: decodeStoredEmail(record.email, emailEncrypted) }
}
