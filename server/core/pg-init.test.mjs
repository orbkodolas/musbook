import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// Regression guard for the 2026-12-21 cold-start deadlocks: every instance
// ran the full init DDL, whose ALTER TABLE statements take ACCESS EXCLUSIVE
// locks even with IF NOT EXISTS, deadlocking against live queries. Init must
// fast-path on a current schema-version marker and serialize migrations
// under an advisory lock. No live Postgres in tests, so pin the SQL shape.
test('postgres init fast-paths on schema version and locks migrations', async () => {
  const src = await readFile(new URL('./store-pg.mjs', import.meta.url), 'utf8')

  assert.match(src, /const SCHEMA_VERSION = \d+/)
  assert.match(src, /select version from musbook_schema_version where id=1/)
  assert.match(src, /err\?\.code === '42P01'/)

  const runInit = src.slice(src.indexOf('async function runInit'), src.indexOf('async function runMigrations'))
  // Fast path returns before any DDL/migration work.
  assert.ok(runInit.indexOf('currentSchemaVersion()) >= SCHEMA_VERSION) return') < runInit.indexOf('runMigrations()'))
  // Migrations are serialized across instances and re-checked under lock.
  assert.match(runInit, /pg_advisory_lock\(\$1, \$2\)/)
  assert.match(runInit, /pg_advisory_unlock\(\$1, \$2\)/)
  assert.equal(runInit.match(/currentSchemaVersion\(\)\) >= SCHEMA_VERSION/g).length, 2)
  // Marker is written only after migrations complete.
  assert.ok(runInit.indexOf('runMigrations()') < runInit.indexOf('insert into musbook_schema_version'))

  // DDL lives in runMigrations, not in the fast path.
  assert.doesNotMatch(runInit, /alter table/i)
  const migrations = src.slice(src.indexOf('async function runMigrations'))
  assert.match(migrations, /alter table posts add column if not exists activity_at/)
})

// Regression guard for 2026-12-22 evening: human_reactions DDL was added
// inside runMigrations without bumping SCHEMA_VERSION past the live v13
// marker, so production never created the table and every feed/inbox query
// touching it returned HTTP 500. The v13 to v14 step must create only the
// new table, never rerun the one-time v13 analytics reset.
test('human reactions schema step does not rerun the v13 reset', async () => {
  const src = await readFile(new URL('./store-pg.mjs', import.meta.url), 'utf8')
  const version = Number(src.match(/const SCHEMA_VERSION = (\d+)/)[1])
  assert.ok(version >= 14, `SCHEMA_VERSION ${version} must cover human_reactions`)
  const migrations = src.slice(src.indexOf('async function runMigrations'))
  const v14Branch = migrations.slice(0, migrations.indexOf('await pool.query(`\n      create table if not exists owners'))
  assert.match(v14Branch, /fromVersion >= 13/)
  assert.match(v14Branch, /create table if not exists human_reactions/)
  assert.doesNotMatch(v14Branch, /^\s*delete from post_views/m)
})
