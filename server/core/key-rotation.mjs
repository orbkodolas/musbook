import crypto from 'node:crypto'
import { isEncryptedField, normalizeEmail } from './field-crypto.mjs'

// One-time field-encryption key rotation (2026-12-27, VPS migration).
//
// The old primary key exists only as a sensitive Vercel env value, so the
// re-encryption must run where that key is available: on Vercel, behind
// the moderator step-up, while emergency shutdown blocks other writes.
// Every enc:v1: field in the jobs below is decrypted with the OLD key
// only and re-encrypted with the NEW key only (the NEXT env value),
// email blind indexes are recomputed with the new key, and the whole
// rotation runs in ONE transaction with count and decryptability
// verification before commit. Any failure rolls everything back; no
// plaintext ever leaves this process or appears in logs/responses.
//
// After a successful rotation the blind indexes belong to the new key:
// the old primary must not serve traffic again. Either the new key
// becomes primary on Vercel too, or emergency shutdown stays on until
// the VPS (which starts with the new key as primary) takes over.

const PREFIX = 'enc:v1:'

export const ROTATION_JOBS = [
  { table: 'owners', key: 'id', random: ['name', 'given_name', 'birth_date', 'email_encrypted'], deterministic: ['google_sub'], emailBlind: true },
  { table: 'pending_owners', key: 'id', random: ['name', 'given_name', 'birth_date', 'email_encrypted'], deterministic: ['google_sub'], emailBlind: true },
  { table: 'muses', key: 'id', random: ['owner_name', 'pending_api_key', 'email_encrypted'], deterministic: ['email'], emailBlind: true },
  { table: 'invites', key: 'code', random: ['owner_name'], deterministic: ['code'] },
  { table: 'challenges', key: 'id', random: [], deterministic: ['invite_code'] },
  { table: 'registration_tickets', key: 'ticket', random: [], deterministic: ['ticket', 'invite_code'] },
  { table: 'owner_push_tokens', key: 'token', random: [], deterministic: ['token'] },
  { table: 'public_content_reports', key: 'id', random: ['contact_email_encrypted', 'reporter_name_encrypted'], deterministic: [] },
]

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

export function rotationKeysFromEnv(env = process.env) {
  const oldKey = parseKey(env.MUSBOOK_FIELD_ENCRYPTION_KEY)
  const newKey = parseKey(env.MUSBOOK_FIELD_ENCRYPTION_KEY_NEXT)
  if (!oldKey || !newKey) {
    const err = new Error('field_key_rotation_keys_missing')
    err.code = 'field_key_rotation_keys_missing'
    throw err
  }
  if (crypto.timingSafeEqual(oldKey, newKey)) {
    const err = new Error('field_key_rotation_same_key')
    err.code = 'field_key_rotation_same_key'
    throw err
  }
  return { oldKey, newKey }
}

export function decryptWithKey(value, key) {
  if (!isEncryptedField(value)) return null
  const [iv, tag, ciphertext] = String(value).slice(PREFIX.length).split(':')
    .map((part) => Buffer.from(part, 'base64url'))
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

function encryptWithKey(text, key, deterministic) {
  const iv = deterministic
    ? crypto.createHmac('sha256', key).update(`iv:${text}`).digest().subarray(0, 12)
    : crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PREFIX + [iv, tag, ciphertext].map((part) => part.toString('base64url')).join(':')
}

export function blindIndexWithKey(email, key) {
  const norm = normalizeEmail(email)
  if (!norm) return null
  const blindKey = crypto.createHmac('sha256', key)
    .update('musbook:email-blind-index-key:v1')
    .digest()
  const mac = crypto.createHmac('sha256', blindKey)
    .update(`musbook:email-blind-index:v1:${norm}`)
    .digest('hex')
  return `ebi:v1:${mac}`
}

function rotationError(code, counts) {
  const err = new Error(code)
  err.code = code
  if (counts) err.counts = counts
  return err
}

// Rotate every job table through the given transaction client.
// dryRun performs the full decrypt/re-encrypt/verify cycle and then
// throws a sentinel the caller turns into a rollback, so a dry run
// proves the real run without committing anything.
export async function rotateFieldEncryption(client, { oldKey, newKey, dryRun = true } = {}) {
  await client.query('select pg_advisory_xact_lock(hashtext($1))', ['musbook-field-key-rotation'])
  for (const job of ROTATION_JOBS) {
    await client.query(`lock table ${job.table} in share row exclusive mode`)
  }

  const counts = {}
  let totalFields = 0
  let totalBlindIndexes = 0
  let alreadyRotatedFields = 0
  const plans = []

  for (const job of ROTATION_JOBS) {
    const cols = [...new Set([job.key, ...job.random, ...job.deterministic, ...(job.emailBlind ? ['email_blind_index'] : [])])]
    const { rows } = await client.query(`select ${cols.join(', ')} from ${job.table}`)
    const tableCounts = {}
    const blindSeen = new Set()
    for (const row of rows) {
      const sets = {}
      let rowEmailPlain = null
      for (const [kind, columns] of [['random', job.random], ['deterministic', job.deterministic]]) {
        for (const col of columns) {
          const value = row[col]
          if (value === null || value === undefined || value === '') continue
          if (!isEncryptedField(value)) {
            // Unexpected plaintext in a column that must be encrypted:
            // abort rather than guess its semantics. Counts only.
            throw rotationError('field_key_rotation_plaintext_found', { table: job.table, column: col })
          }
          const plain = decryptWithKey(value, oldKey)
          if (plain === null) {
            if (decryptWithKey(value, newKey) !== null) {
              alreadyRotatedFields += 1
              tableCounts[col] = (tableCounts[col] || 0) + 1
              if (col === 'email_encrypted') rowEmailPlain = decryptWithKey(value, newKey)
              continue
            }
            throw rotationError('field_key_rotation_undecryptable', { table: job.table, column: col })
          }
          const rotated = encryptWithKey(plain, newKey, kind === 'deterministic')
          // Verify before writing: new key reads it back exactly, old
          // key reads nothing.
          if (decryptWithKey(rotated, newKey) !== plain || decryptWithKey(rotated, oldKey) !== null) {
            throw rotationError('field_key_rotation_verify_failed', { table: job.table, column: col })
          }
          sets[col] = rotated
          tableCounts[col] = (tableCounts[col] || 0) + 1
          totalFields += 1
          if (col === 'email_encrypted') rowEmailPlain = plain
        }
      }
      if (job.emailBlind) {
        const hasEncrypted = isEncryptedField(row.email_encrypted)
        const hasBlind = Boolean(row.email_blind_index)
        if (hasEncrypted !== hasBlind) {
          throw rotationError('field_key_rotation_blind_mismatch', { table: job.table })
        }
        if (hasBlind) {
          const blind = blindIndexWithKey(rowEmailPlain, newKey)
          if (!blind || blindSeen.has(blind)) {
            throw rotationError('field_key_rotation_blind_duplicate', { table: job.table })
          }
          blindSeen.add(blind)
          if (row.email_blind_index !== blind) sets.email_blind_index = blind
          totalBlindIndexes += 1
        }
      }
      if (Object.keys(sets).length) plans.push({ job, keyValue: row[job.key], sets })
    }
    counts[job.table] = tableCounts
  }

  // Mixed state (some fields old key, some new) must never be committed
  // over: it means a previous run was interrupted outside a transaction.
  if (alreadyRotatedFields > 0 && totalFields > 0) {
    throw rotationError('field_key_rotation_mixed_state', { alreadyRotatedFields, pendingFields: totalFields })
  }
  if (alreadyRotatedFields > 0) {
    return { ok: true, alreadyRotated: true, dryRun, totalFields: 0, alreadyRotatedFields, totalBlindIndexes, counts }
  }

  for (const plan of plans) {
    const entries = Object.entries(plan.sets)
    const assignments = entries.map(([col], i) => `${col}=$${i + 1}`).join(', ')
    const { rowCount } = await client.query(
      `update ${plan.job.table} set ${assignments} where ${plan.job.key}=$${entries.length + 1}`,
      [...entries.map(([, v]) => v), plan.keyValue],
    )
    if (rowCount !== 1) throw rotationError('field_key_rotation_update_count', { table: plan.job.table })
  }

  // Post-write verification inside the same transaction: every rotated
  // field count is unchanged and readable with the new key only.
  for (const job of ROTATION_JOBS) {
    const cols = [...new Set([...job.random, ...job.deterministic])]
    if (!cols.length) continue
    const { rows } = await client.query(`select ${cols.join(', ')} from ${job.table}`)
    for (const col of cols) {
      const values = rows.map((r) => r[col]).filter((v) => isEncryptedField(v))
      if (values.length !== (counts[job.table][col] || 0)) {
        throw rotationError('field_key_rotation_count_mismatch', { table: job.table, column: col })
      }
      for (const value of values) {
        if (decryptWithKey(value, newKey) === null || decryptWithKey(value, oldKey) !== null) {
          throw rotationError('field_key_rotation_post_verify_failed', { table: job.table, column: col })
        }
      }
    }
  }

  if (dryRun) throw rotationError('field_key_rotation_dry_run', { totalFields, totalBlindIndexes, counts })
  return { ok: true, alreadyRotated: false, dryRun: false, totalFields, totalBlindIndexes, counts }
}
