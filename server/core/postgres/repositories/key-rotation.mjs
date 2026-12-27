import { rotateFieldEncryption, rotationKeysFromEnv } from '../../key-rotation.mjs'

// One-time field-key rotation against Postgres. One transaction:
// commit only after every field is re-encrypted and verified, rollback
// on any failure (including the dry-run sentinel). Counts only ever
// leave this function, never values.
export function createKeyRotationRepository({ pool }) {
  return {
    async rotateFieldEncryptionKey({ dryRun = true } = {}) {
      const { oldKey, newKey } = rotationKeysFromEnv()
      const client = await pool.connect()
      try {
        await client.query('begin')
        const result = await rotateFieldEncryption(client, { oldKey, newKey, dryRun })
        await client.query('commit')
        return result
      } catch (err) {
        try { await client.query('rollback') } catch { /* keep original */ }
        if (err?.code === 'field_key_rotation_dry_run') {
          return { ok: true, alreadyRotated: false, dryRun: true, ...err.counts }
        }
        throw err
      } finally {
        client.release()
      }
    },
  }
}
