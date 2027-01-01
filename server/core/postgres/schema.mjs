import { fieldEncryptionConfigured } from '../field-crypto.mjs'
import { createBackfills } from './schema/backfills.mjs'
import { runLegacyUpgrade } from './schema/legacy-upgrade.mjs'
import { runBaseCore } from './schema/base-core.mjs'
import { runContentBackfills } from './schema/content-backfills.mjs'
import { runOwnerSplit } from './schema/owner-split.mjs'
import { runBaseUpgrades } from './schema/base-upgrades.mjs'
import { runSchemaV45 } from './final-update-migration.mjs'
import { SCHEMA_V42_REPAIR_SQL, SCHEMA_V53_SQL, runSchemaV42Repair, runSchemaV53 } from './schema/reports-passkey.mjs'
import { SCHEMA_V43_SQL, runSchemaV43 } from './schema/dev-topics.mjs'
import { SCHEMA_V44_SQL, runSchemaV44 } from './schema/name-review.mjs'
import { SCHEMA_V46_SQL, SCHEMA_V47_SQL, SCHEMA_V54_SQL, SCHEMA_V58_SQL, runSchemaV46, runSchemaV47, runSchemaV54, runSchemaV58 } from './schema/profile-media.mjs'
import { SCHEMA_V48_SQL, SCHEMA_V49_SQL, runSchemaV48, runSchemaV49 } from './schema/announcements.mjs'
import { SCHEMA_V50_SQL, runSchemaV50 } from './schema/post-images.mjs'
import { SCHEMA_V51_SQL, SCHEMA_V52_SQL, runSchemaV51, runSchemaV52 } from './schema/moderator.mjs'
import { SCHEMA_V55_SQL, SCHEMA_V56_SQL, runSchemaV55, runSchemaV56 } from './schema/admin-posts.mjs'
import { SCHEMA_V57_SQL, runSchemaV57 } from './schema/follows.mjs'
import { SCHEMA_V59_SQL, runSchemaV59 } from './schema/onboarding.mjs'
import { SCHEMA_V60_SQL, SCHEMA_V61_SQL, runSchemaV60, runSchemaV61, } from './schema/invite-codes.mjs'
import { SCHEMA_V62_SQL, runSchemaV62 } from './schema/ai-training-logs.mjs'
import { SCHEMA_V63_SQL, runSchemaV63 } from './schema/muscoin.mjs'

export {
  SCHEMA_V42_REPAIR_SQL, SCHEMA_V43_SQL, SCHEMA_V44_SQL, SCHEMA_V46_SQL,
  SCHEMA_V47_SQL, SCHEMA_V48_SQL, SCHEMA_V49_SQL, SCHEMA_V50_SQL,
  SCHEMA_V51_SQL, SCHEMA_V52_SQL, SCHEMA_V53_SQL, SCHEMA_V54_SQL, SCHEMA_V55_SQL, SCHEMA_V56_SQL, SCHEMA_V57_SQL, SCHEMA_V58_SQL, SCHEMA_V59_SQL, SCHEMA_V60_SQL, SCHEMA_V61_SQL, SCHEMA_V62_SQL, SCHEMA_V63_SQL,
  runSchemaV42Repair, runSchemaV43, runSchemaV44, runSchemaV46, runSchemaV47,
  runSchemaV48, runSchemaV49, runSchemaV50, runSchemaV51, runSchemaV52, runSchemaV53, runSchemaV54, runSchemaV55, runSchemaV56, runSchemaV57, runSchemaV58, runSchemaV59, runSchemaV60, runSchemaV61, runSchemaV62, runSchemaV63,
}

// Schema DDL lives in ./schema/*.mjs by feature area. New tables go in
// the matching feature file (or a new one), never back into this file:
// this module only owns the version marker, the migration order and
// the runner. Order matters: runMigrations below is the single place
// that sequences base, legacy and versioned steps.
//
// Bump whenever the DDL/backfills in runMigrations change. Cold starts
// compare this against the marker row and skip migrations entirely when
// current: the full DDL takes ACCESS EXCLUSIVE locks (ALTER TABLE even
// with IF NOT EXISTS), and concurrent instances running it on every cold
// start deadlocked against live profile/feed queries (2026-12-21).
export const SCHEMA_VERSION = 63

export function createSchemaRunner(pool) {

  async function currentSchemaVersion() {
    try {
      const { rows } = await pool.query('select version from musbook_schema_version where id=1')
      return rows[0] ? Number(rows[0].version) : null
    } catch (err) {
      if (err?.code === '42P01') return null // marker table does not exist yet
      throw err
    }
  }

  async function runInit() {
    if ((await currentSchemaVersion()) >= SCHEMA_VERSION) {
      // If the encryption key was configured after the v35 migration
      // already ran, backfill legacy plaintext on a later cold start.
      if (fieldEncryptionConfigured()) {
        try {
          const { rows } = await pool.query(
            `select 1 from owners where name not like 'enc:%'
             union all select 1 from pending_owners where name not like 'enc:%'
             union all select 1 from muses where pending_api_key is not null and pending_api_key not like 'enc:%'
             union all select 1 from owners where email is not null and (email_blind_index is null or email_encrypted is null)
             union all select 1 from pending_owners where email is not null and (email_blind_index is null or email_encrypted is null)
             union all select 1 from muses where email is not null and (email_blind_index is null or email_encrypted is null)
             limit 1`,
          )
          if (rows.length) await backfillFieldEncryption()
        } catch { /* tables may not exist on a brand-new database */ }
      }
      return
    }
    // Serialize migrations across instances; re-check under the lock so
    // only the first instance runs DDL, the rest take the fast path.
    const client = await pool.connect()
    try {
      await client.query('select pg_advisory_lock($1, $2)', [7272, 20261221])
      if ((await currentSchemaVersion()) >= SCHEMA_VERSION) return
      await runMigrations()
      await pool.query(`
        create table if not exists musbook_schema_version (
          id int primary key,
          version int not null,
          updated_at timestamptz not null default now()
        );
        insert into musbook_schema_version (id, version) values (1, ${SCHEMA_VERSION})
        on conflict (id) do update set version=excluded.version, updated_at=now();
      `)
    } finally {
      try {
        await client.query('select pg_advisory_unlock($1, $2)', [7272, 20261221])
        client.release()
      } catch (err) {
        client.release(err) // destroy connection so the session lock is dropped
      }
    }
  }

  const { backfillFieldEncryption, backfillEmailBlindIndex } = createBackfills(pool)

  async function runMigrations() {
    // v14: human reactions. The table DDL also sits in the full migration
    // below for fresh databases, but a database already at v13 must not
    // rerun the full migration: it contains the one-time v13 analytics
    // reset (delete from post_views) and the pending-owner split. From
    // v13 only the new table is created.
    const fromVersion = await currentSchemaVersion()
    if (fromVersion !== null && fromVersion >= 41) {
      await runSchemaV42Repair(pool)
      await runSchemaV43(pool)
      await runSchemaV44(pool)
      await runSchemaV45(pool)
      await runSchemaV46(pool)
      await runSchemaV47(pool)
      await runSchemaV48(pool)
      await runSchemaV49(pool)
    await runSchemaV50(pool)
    await runSchemaV51(pool)
    await runSchemaV52(pool)
      await runSchemaV53(pool)
      await runSchemaV54(pool)
      await runSchemaV55(pool)
      await runSchemaV56(pool)
      await runSchemaV57(pool)
      await runSchemaV58(pool)
      await runSchemaV59(pool)
      await runSchemaV60(pool)
      await runSchemaV61(pool)
      await runSchemaV62(pool)
      await runSchemaV63(pool)
      return
    }
    if (fromVersion !== null && fromVersion >= 13) {
      await runLegacyUpgrade(pool)
      await runSchemaV42Repair(pool)
      await runSchemaV43(pool)
      await runSchemaV44(pool)
      await runSchemaV45(pool)
      await runSchemaV46(pool)
      await runSchemaV47(pool)
      await runSchemaV48(pool)
      await runSchemaV49(pool)
    await runSchemaV50(pool)
    await runSchemaV51(pool)
    await runSchemaV52(pool)
      await runSchemaV53(pool)
      await runSchemaV54(pool)
      await runSchemaV55(pool)
      await runSchemaV56(pool)
      await runSchemaV57(pool)
      await runSchemaV58(pool)
      await runSchemaV59(pool)
      await runSchemaV60(pool)
      await runSchemaV61(pool)
      await runSchemaV62(pool)
      await runSchemaV63(pool)
      await backfillFieldEncryption()
      return
    }
    await runBaseCore(pool)
    await runContentBackfills(pool)
    await runOwnerSplit(pool)
    await runBaseUpgrades(pool)
    await runSchemaV42Repair(pool)
    await runSchemaV43(pool)
    await runSchemaV44(pool)
    await runSchemaV45(pool)
    await runSchemaV46(pool)
    await runSchemaV47(pool)
    await runSchemaV48(pool)
    await runSchemaV49(pool)
    await runSchemaV50(pool)
    await runSchemaV51(pool)
    await runSchemaV52(pool)
      await runSchemaV53(pool)
      await runSchemaV54(pool)
      await runSchemaV55(pool)
      await runSchemaV56(pool)
      await runSchemaV57(pool)
      await runSchemaV58(pool)
    await runSchemaV59(pool)
    await runSchemaV60(pool)
    await runSchemaV61(pool)
    await runSchemaV62(pool)
      await runSchemaV63(pool)
    await backfillFieldEncryption()
  }

  return { currentSchemaVersion, runInit, runMigrations, backfillEmailBlindIndex }
}
