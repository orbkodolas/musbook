#!/usr/bin/env node
// Operator-only final-update migration. Default is a read-only dry run
// with aggregate counts only. Mutating modes require the exact
// confirmation word; DATABASE_URL is never printed.
//
// Midnight order: --maintenance-on -> backup branch -> dry-run ->
// --schema -> --freeze -> --apply -> deploy activation -> --unfreeze ->
// --maintenance-off -> smoke.
//
// --http uses Neon's SQL-over-HTTP endpoint (the VM cannot open direct
// Postgres TCP/SSL). Apply over HTTP sends every cleanup statement plus
// in-transaction verification as ONE non-interactive transaction batch,
// so it commits or rolls back as a unit.
import { createPostgresPool } from '../server/core/postgres/pool.mjs'
import {
  FINAL_UPDATE_CONFIRM,
  FINAL_UPDATE_COUNT_SQL,
  FINAL_UPDATE_FREEZE_SQL,
  FINAL_UPDATE_OPTIONAL_STATEMENTS,
  FINAL_UPDATE_PRE_SCHEMA_COUNT_SQL,
  FINAL_UPDATE_SCHEMA_SQL,
  FINAL_UPDATE_STATUS_SQL,
  FINAL_UPDATE_UNFREEZE_SQL,
  applyFinalUpdateMigration,
  finalUpdateApplyStatements,
  finalUpdateDryRun,
  freezeFinalUpdate,
  runSchemaV45,
  unfreezeFinalUpdate,
} from '../server/core/postgres/final-update-migration.mjs'

const argv = process.argv.slice(2)
const args = new Set(argv)
const mode = args.has('--apply') ? 'apply'
  : args.has('--freeze') ? 'freeze'
  : args.has('--unfreeze') ? 'unfreeze'
  : args.has('--schema') ? 'schema'
  : args.has('--maintenance-on') ? 'maintenance-on'
  : args.has('--maintenance-off') ? 'maintenance-off'
  : args.has('--status') ? 'status'
  : 'dry-run'
const useHttp = args.has('--http')
const confirmArg = argv.find((arg) => arg.startsWith('--confirm='))
const confirmed = confirmArg?.slice('--confirm='.length) === FINAL_UPDATE_CONFIRM
const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
  console.error('DATABASE_URL is required (value is never printed).')
  process.exit(2)
}
if (!['dry-run', 'status'].includes(mode) && !confirmed) {
  console.error(`Refusing ${mode} without --confirm=${FINAL_UPDATE_CONFIRM}`)
  process.exit(2)
}

// --- Neon HTTP transport -------------------------------------------------
function neonHttpEndpoint(url) {
  const parsed = new URL(url)
  const labels = parsed.hostname.split('.')
  labels[0] = 'api'
  return `https://${labels.join('.')}/sql`
}

async function neonHttp(queries) {
  const response = await fetch(neonHttpEndpoint(databaseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': databaseUrl,
    },
    body: JSON.stringify({ queries }),
    signal: AbortSignal.timeout(60_000),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(`neon_http_${response.status}:${body.message || body.error || 'query_failed'}`)
  }
  return body.results || []
}

// Split a SQL script into statements, respecting dollar-quoted bodies
// ($$ ... $$) and single-quoted strings, for the HTTP transport which
// accepts one statement per query entry.
function splitSql(sql) {
  const statements = []
  let current = ''
  let i = 0
  while (i < sql.length) {
    if (sql.startsWith('$$', i)) {
      const end = sql.indexOf('$$', i + 2)
      const stop = end === -1 ? sql.length : end + 2
      current += sql.slice(i, stop)
      i = stop
    } else if (sql[i] === "'") {
      let j = i + 1
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1
      current += sql.slice(i, j + 1)
      i = j + 1
    } else if (sql[i] === ';') {
      if (current.trim()) statements.push(current.trim())
      current = ''
      i += 1
    } else {
      current += sql[i]
      i += 1
    }
  }
  if (current.trim()) statements.push(current.trim())
  return statements
}

async function httpDryRun() {
  try {
    const [result] = await neonHttp([{ query: FINAL_UPDATE_COUNT_SQL, params: [] }])
    return result.rows[0]
  } catch (err) {
    if (!String(err?.message || err).includes('final_update_completed_at')) throw err
    const [result] = await neonHttp([{ query: FINAL_UPDATE_PRE_SCHEMA_COUNT_SQL, params: [] }])
    return { ...result.rows[0], final_completed: null, final_required: null, schema_v45_applied: false }
  }
}

async function httpExistingTables() {
  const names = FINAL_UPDATE_OPTIONAL_STATEMENTS.map(([table]) => table)
  const [result] = await neonHttp([{
    query: 'select table_name from information_schema.tables where table_schema = current_schema() and table_name = any($1)',
    params: [names],
  }])
  return new Set(result.rows.map((row) => row.table_name))
}

async function httpApply() {
  const [statusResult] = await neonHttp([{ query: FINAL_UPDATE_STATUS_SQL, params: [] }])
  const status = statusResult.rows[0]
  if (status.maintenance_enabled !== true || status.freeze_triggers < 5 || status.schema_version < 45) {
    throw new Error(`final_update_apply_blocked: maintenance=${status.maintenance_enabled} freeze_triggers=${status.freeze_triggers} schema_version=${status.schema_version}`)
  }
  const before = await httpDryRun()
  if (before.owners_missing_encrypted_email > 0 || before.pending_missing_encrypted_email > 0) {
    throw new Error('final_update_aborted_missing_encrypted_email')
  }
  if (before.final_completed > 0) {
    throw new Error('final_update_already_completed: refusing to rerun cleanup after owners completed reacceptance')
  }
  if (before.final_required > 0) {
    const clean = before.owners_plaintext_email === 0 && before.pending_plaintext_email === 0
      && before.owners_personal_fields === 0 && before.pending_personal_fields === 0
      && before.owners_sessions === 0 && before.pending_sessions === 0
    throw new Error(clean && before.final_required === before.owners + before.pending_owners
      ? 'final_update_already_applied: cleanup postconditions already hold; do not rerun'
      : 'final_update_ambiguous_state: some accounts already require reacceptance; stop and inspect aggregate counts')
  }
  if (before.owners_duplicate_blind_index > 0 || before.pending_duplicate_blind_index > 0 || before.cross_duplicate_blind_index > 0) {
    throw new Error('final_update_aborted_duplicate_blind_index')
  }
  const existing = await httpExistingTables()
  const now = Date.now()
  const preverify = `
    do $$
    declare c record;
    begin
      select * into c from (${FINAL_UPDATE_COUNT_SQL}) counts;
      if c.owners <> ${Number(before.owners)} or c.pending_owners <> ${Number(before.pending_owners)} or c.muses <> ${Number(before.muses)} then
        raise exception 'final_update_precondition_failed:count_changed_since_dry_run';
      end if;
      if c.owners_missing_encrypted_email > 0 or c.pending_missing_encrypted_email > 0 then
        raise exception 'final_update_aborted_missing_encrypted_email';
      end if;
      if c.owners_duplicate_blind_index > 0 or c.pending_duplicate_blind_index > 0 or c.cross_duplicate_blind_index > 0 then
        raise exception 'final_update_aborted_duplicate_blind_index';
      end if;
      if c.final_completed > 0 or c.final_required > 0 then
        raise exception 'final_update_ambiguous_state:reacceptance_state_changed_since_dry_run';
      end if;
    end $$`
  const verify = `
    do $$
    declare c record;
    begin
      select * into c from (${FINAL_UPDATE_COUNT_SQL}) counts;
      if c.owners <> ${Number(before.owners)} or c.pending_owners <> ${Number(before.pending_owners)} or c.muses <> ${Number(before.muses)} then
        raise exception 'final_update_verification_failed:count_changed';
      end if;
      if c.owners_plaintext_email > 0 or c.pending_plaintext_email > 0
         or c.owners_personal_fields > 0 or c.pending_personal_fields > 0
         or c.owners_sessions > 0 or c.pending_sessions > 0
         or c.muses_owner_name > 0 or c.muses_legacy_email > 0 or c.auth_tokens > 0 then
        raise exception 'final_update_verification_failed:personal_data_remains';
      end if;
      if c.final_required <> c.owners + c.pending_owners or c.final_completed <> 0 then
        raise exception 'final_update_verification_failed:reacceptance_state';
      end if;
    end $$`
  const queries = [
    { query: 'select pg_advisory_xact_lock($1, $2)', params: [7272, 20261227] },
    { query: "select set_config('musbook.final_update_operator', 'on', true)", params: [] },
    { query: preverify, params: [] },
    ...finalUpdateApplyStatements(now),
    ...FINAL_UPDATE_OPTIONAL_STATEMENTS
      .filter(([table]) => existing.has(table))
      .map(([, query]) => ({ query, params: [] })),
    { query: verify, params: [] },
    { query: FINAL_UPDATE_COUNT_SQL, params: [] },
  ]
  const results = await neonHttp(queries)
  return { before, after: results[results.length - 1].rows[0], appliedAt: now, transport: 'neon-http-transaction-batch' }
}

async function runHttp() {
  if (mode === 'dry-run') return { mode, counts: await httpDryRun() }
  if (mode === 'status') {
    const [counts, status] = await Promise.all([
      httpDryRun(),
      neonHttp([{ query: FINAL_UPDATE_STATUS_SQL, params: [] }]).then(([result]) => result.rows[0]),
    ])
    return { mode, counts, status }
  }
  if (mode === 'schema') {
    await neonHttp(splitSql(FINAL_UPDATE_SCHEMA_SQL).map((query) => ({ query, params: [] })))
    return { mode, schemaVersion: 45 }
  }
  if (mode === 'freeze') {
    await neonHttp(splitSql(FINAL_UPDATE_FREEZE_SQL).map((query) => ({ query, params: [] })))
    return { mode, frozen: true }
  }
  if (mode === 'maintenance-on' || mode === 'maintenance-off') {
    const enabled = mode === 'maintenance-on'
    await neonHttp([{
      query: `create table if not exists musbook_maintenance (
                id int primary key, enabled boolean not null default false, updated_at bigint not null default 0)`,
      params: [],
    }, {
      query: `insert into musbook_maintenance (id, enabled, updated_at) values (1, $1, $2)
              on conflict (id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at`,
      params: [enabled, Date.now()],
    }])
    return { mode, maintenance: enabled }
  }
  if (mode === 'unfreeze') {
    await neonHttp(splitSql(FINAL_UPDATE_UNFREEZE_SQL).map((query) => ({ query, params: [] })))
    return { mode, frozen: false }
  }
  return { mode: 'applied', ...(await httpApply()) }
}

async function runTcp() {
  const pool = createPostgresPool(databaseUrl)
  try {
    if (mode === 'dry-run') return { mode, counts: await finalUpdateDryRun(pool) }
    if (mode === 'status') {
      const [counts, status] = await Promise.all([
        finalUpdateDryRun(pool),
        pool.query(FINAL_UPDATE_STATUS_SQL).then(({ rows }) => rows[0]),
      ])
      return { mode, counts, status }
    }
    if (mode === 'schema') { await runSchemaV45(pool); return { mode, schemaVersion: 45 } }
    if (mode === 'freeze') { await freezeFinalUpdate(pool); return { mode, frozen: true } }
    if (mode === 'maintenance-on' || mode === 'maintenance-off') {
      const enabled = mode === 'maintenance-on'
      await pool.query(`create table if not exists musbook_maintenance (
        id int primary key, enabled boolean not null default false, updated_at bigint not null default 0)`)
      await pool.query(
        `insert into musbook_maintenance (id, enabled, updated_at) values (1, $1, $2)
         on conflict (id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at`,
        [enabled, Date.now()],
      )
      return { mode, maintenance: enabled }
    }
    if (mode === 'unfreeze') { await unfreezeFinalUpdate(pool); return { mode, frozen: false } }
    return { mode: 'applied', ...(await applyFinalUpdateMigration(pool)) }
  } finally {
    await pool.end()
  }
}

try {
  console.log(JSON.stringify(useHttp ? await runHttp() : await runTcp(), null, 2))
} catch (err) {
  console.error(String(err?.message || err))
  process.exit(1)
}
