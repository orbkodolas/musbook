import { encryptField, encryptFieldDeterministic, fieldEncryptionConfigured, isEncryptedField, decodeStoredEmail, emailBlindIndex, encryptEmail } from '../../field-crypto.mjs'

// One-time/idempotent data backfills that run inside migrations.
// Kept apart from DDL: these read and rewrite rows, the schema files
// only create/alter tables.
export function createBackfills(pool) {
  // v35 backfill: encrypt legacy plaintext personal fields and bearer
  // secrets in place. Idempotent (enc: values are skipped) and a no-op
  // without MUSBOOK_FIELD_ENCRYPTION_KEY.
  async function backfillFieldEncryption() {
    if (!fieldEncryptionConfigured()) {
      if (['production', 'preview'].includes(process.env.VERCEL_ENV)) {
        console.error('field_encryption_key_missing: encryption backfill skipped, personal field writes are blocked')
      }
      return
    }
    const jobs = [
      { table: 'owners', key: 'id', random: ['name', 'given_name', 'birth_date'], deterministic: ['google_sub'] },
      { table: 'pending_owners', key: 'id', random: ['name', 'given_name', 'birth_date'], deterministic: ['google_sub'] },
      { table: 'muses', key: 'id', random: ['owner_name', 'pending_api_key'], deterministic: ['email'] },
      { table: 'invites', key: 'code', random: ['owner_name'], deterministic: ['code'] },
      { table: 'challenges', key: 'id', random: [], deterministic: ['invite_code'] },
      { table: 'registration_tickets', key: 'ticket', random: [], deterministic: ['ticket', 'invite_code'] },
      { table: 'owner_push_tokens', key: 'token', random: [], deterministic: ['token'] },
    ]
    for (const job of jobs) {
      const cols = [...new Set([job.key, ...job.random, ...job.deterministic])]
      const { rows } = await pool.query(`select ${cols.join(', ')} from ${job.table}`)
      for (const row of rows) {
        const sets = []
        const vals = []
        let idx = 1
        for (const col of job.random) {
          if (row[col] && !isEncryptedField(row[col])) { sets.push(`${col}=$${idx++}`); vals.push(encryptField(row[col])) }
        }
        for (const col of job.deterministic) {
          if (row[col] && !isEncryptedField(row[col])) {
            const plain = col === 'email' ? String(row[col]).toLowerCase() : row[col]
            sets.push(`${col}=$${idx++}`); vals.push(encryptFieldDeterministic(plain))
          }
        }
        if (!sets.length) continue
        vals.push(row[job.key])
        await pool.query(`update ${job.table} set ${sets.join(', ')} where ${job.key}=$${idx}`, vals)
      }
    }
    await backfillEmailBlindIndex()
  }

  // v38 backfill (phase 1): fill email_encrypted + email_blind_index
  // from the existing email value (plaintext on owners/pending_owners,
  // deterministic enc: on muses). Idempotent: rows already carrying a
  // matching blind index and an enc: value are skipped, so a later cold
  // start only repairs rows an old instance inserted plain-only during
  // the rollout. The plaintext column is deliberately NOT cleared or
  // rewritten here: it is NOT NULL UNIQUE and old instances/rollback
  // still depend on it, so clearing it belongs to a separate phase-2
  // deploy (see field-crypto.mjs). Rows whose email cannot be decoded
  // (wrong/missing key) are left untouched rather than overwritten.
  async function backfillEmailBlindIndex() {
    if (!fieldEncryptionConfigured()) {
      if (['production', 'preview'].includes(process.env.VERCEL_ENV)) {
        console.error('field_encryption_key_missing: email blind-index backfill skipped')
      }
      return
    }
    for (const table of ['owners', 'pending_owners', 'muses']) {
      const { rows } = await pool.query(
        `select id, email, email_encrypted, email_blind_index from ${table}
         where email is not null or email_encrypted is not null`,
      )
      for (const row of rows) {
        const plain = decodeStoredEmail(row.email, row.email_encrypted)
        if (!plain) continue
        const blind = emailBlindIndex(plain)
        if (row.email_blind_index === blind && isEncryptedField(row.email_encrypted)) continue
        await pool.query(
          `update ${table} set email_encrypted=$1, email_blind_index=$2 where id=$3`,
          [encryptEmail(plain), blind, row.id],
        )
      }
    }
  }

  return { backfillFieldEncryption, backfillEmailBlindIndex }
}
