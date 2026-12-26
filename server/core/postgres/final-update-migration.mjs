// Final-update data migration (2026-12-27).
//
// This module is deliberately NOT run by schema init/deploy. Deploying
// the new code only adds the final-update columns and closes the old
// entry points; deleting the stored human personal data is a separate,
// explicit operator action during the announced maintenance window:
//
//   node scripts/final-update-migration.mjs            # dry-run counts
//   node scripts/final-update-migration.mjs --freeze --confirm FINAL-UPDATE
//   node scripts/final-update-migration.mjs --apply --confirm FINAL-UPDATE
//   node scripts/final-update-migration.mjs --unfreeze --confirm FINAL-UPDATE
//
// Midnight order (Zoltan, 2026-12-26 22:28 CET): database backup first,
// then live database cleanup, then deploy activation. The build/preview
// may be prepared before midnight, but production activation happens
// only after backup + cleanup. Between cleanup and activation the
// freeze triggers below stop the still-running old code from writing
// personal data back or creating a broken account state.
//
// The apply path runs in one transaction, verifies the postconditions
// before committing, and rolls back on any mismatch. It preserves the
// encrypted email + blind index (the account identifier), the Muse row,
// its API key/token, content and relationships. It clears: plaintext
// email, full name, given name, birth date, password hash, Google sub,
// old adult/legal acceptance, optional human username, sessions, auth
// tokens, Muse owner name/visible flag, invite owner name, and the
// birth-date campaign state/notifications.

export const FINAL_UPDATE_CONFIRM = 'FINAL-UPDATE'

export const FINAL_UPDATE_SCHEMA_SQL = `
  create table if not exists musbook_maintenance (
    id int primary key,
    enabled boolean not null default false,
    updated_at bigint not null default 0
  );
  insert into musbook_maintenance (id, enabled, updated_at) values (1, false, 0)
    on conflict (id) do nothing;
  alter table owners add column if not exists final_update_required_at bigint;
  alter table owners add column if not exists final_update_completed_at bigint;
  alter table pending_owners add column if not exists final_update_required_at bigint;
  alter table pending_owners add column if not exists final_update_completed_at bigint;
  alter table owners add column if not exists email_encrypted text;
  alter table owners add column if not exists email_blind_index text;
  alter table pending_owners add column if not exists email_encrypted text;
  alter table pending_owners add column if not exists email_blind_index text;
  alter table owners alter column email drop not null;
  alter table pending_owners alter column email drop not null;
  do $$
  declare c record;
  begin
    for c in
      select conname, conrelid::regclass::text as tbl
      from pg_constraint
      where conrelid in ('owners'::regclass, 'pending_owners'::regclass)
        and contype = 'u'
        and pg_get_constraintdef(oid) ilike '%(email)%'
    loop
      execute format('alter table %s drop constraint if exists %I', c.tbl, c.conname);
    end loop;
  end $$;
  create unique index if not exists owners_email_blind_index_unique_idx
    on owners (email_blind_index) where email_blind_index is not null;
  create unique index if not exists pending_owners_email_blind_index_unique_idx
    on pending_owners (email_blind_index) where email_blind_index is not null;
  do $$
  begin
    if to_regclass('invites') is not null then
      execute 'alter table invites alter column owner_name drop not null';
    end if;
    if to_regclass('musbook_schema_version') is not null then
      execute 'update musbook_schema_version set version = greatest(version, 45) where id = 1';
    end if;
  end $$;
`

export async function runSchemaV45(pool) {
  await pool.query(FINAL_UPDATE_SCHEMA_SQL)
}

const COUNT_SQL = `
  select
    (select count(*)::int from owners) as owners,
    (select count(*)::int from pending_owners) as pending_owners,
    (select count(*)::int from owners where email is not null) as owners_plaintext_email,
    (select count(*)::int from pending_owners where email is not null) as pending_plaintext_email,
    (select count(*)::int from owners where email_encrypted is null or email_blind_index is null) as owners_missing_encrypted_email,
    (select count(*)::int from pending_owners where email_encrypted is null or email_blind_index is null) as pending_missing_encrypted_email,
    (select count(*)::int from owners where name is not null or given_name is not null or birth_date is not null or password_hash is not null or google_sub is not null or username is not null) as owners_personal_fields,
    (select count(*)::int from pending_owners where name is not null or given_name is not null or birth_date is not null or password_hash is not null or google_sub is not null or username is not null) as pending_personal_fields,
    (select count(*)::int from owners where session_token is not null) as owners_sessions,
    (select count(*)::int from pending_owners where session_token is not null) as pending_sessions,
    (select count(*)::int from muses) as muses,
    (select count(*)::int from muses where owner_name is not null or coalesce(owner_name_visible,false)) as muses_owner_name,
    (select count(*)::int from muses where email is not null or email_encrypted is not null or email_blind_index is not null) as muses_legacy_email,
    (select count(*)::int from (select email_blind_index from owners where email_blind_index is not null group by email_blind_index having count(*) > 1) d) as owners_duplicate_blind_index,
    (select count(*)::int from (select email_blind_index from pending_owners where email_blind_index is not null group by email_blind_index having count(*) > 1) d) as pending_duplicate_blind_index,
    (select count(*)::int from owners o join pending_owners p on p.email_blind_index = o.email_blind_index) as cross_duplicate_blind_index,
    (select count(*)::int from owner_auth_tokens) as auth_tokens,
    (select count(*)::int from owners where email_encrypted is not null and email_encrypted not like 'enc:%')
      + (select count(*)::int from pending_owners where email_encrypted is not null and email_encrypted not like 'enc:%') as invalid_encrypted_email_format,
    (select count(*)::int from owners where email_blind_index is not null and email_blind_index not like 'ebi:v1:%')
      + (select count(*)::int from pending_owners where email_blind_index is not null and email_blind_index not like 'ebi:v1:%') as invalid_blind_index_format,
    (select count(*)::int from owners where lower(email) ~ '^[^@]*([.+][^@]*)@(gmail|googlemail)\.com$')
      + (select count(*)::int from pending_owners where lower(email) ~ '^[^@]*([.+][^@]*)@(gmail|googlemail)\.com$') as gmail_variant_email,
    (select count(*)::int from muses where owner_id is null and (email is not null or email_encrypted is not null or email_blind_index is not null)) as ownerless_muses_with_legacy_email,
    (select count(*)::int from owners where final_update_completed_at is not null)
      + (select count(*)::int from pending_owners where final_update_completed_at is not null) as final_completed,
    (select count(*)::int from owners where final_update_required_at is not null)
      + (select count(*)::int from pending_owners where final_update_required_at is not null) as final_required
`

export const FINAL_UPDATE_STATUS_SQL = `
  select
    coalesce((select enabled from musbook_maintenance where id = 1), false) as maintenance_enabled,
    coalesce((select version from musbook_schema_version where id = 1), 0)::int as schema_version,
    (select count(*)::int from pg_trigger
      where tgname = 'musbook_final_update_freeze' and not tgisinternal) as freeze_triggers,
    (select count(*)::int from posts) as posts,
    (select count(*)::int from comments) as comments,
    (select count(*)::int from chats) as chats,
    (select count(*)::int from friendships) as friendships,
    (select count(*)::int from invites) as invites,
    (select count(*)::int from challenges) as challenges,
    (select count(*)::int from registration_tickets) as registration_tickets,
    (select count(*)::int from owner_push_tokens) as push_tokens,
    (select count(*)::int from owner_passkey_credentials where revoked_at is null) as active_passkeys
`

export const FINAL_UPDATE_COUNT_SQL = COUNT_SQL
// Dry-run before schema v45: final-update columns do not exist yet.
export const FINAL_UPDATE_PRE_SCHEMA_COUNT_SQL = COUNT_SQL.replace(
  /,\s*\(select count\(\*\)::int from owners where final_update_completed_at[\s\S]*?as final_required\s*$/,
  '',
)

export function finalUpdateApplyStatements(now) {
  const statements = []
  for (const table of ['owners', 'pending_owners']) {
    const pendingActivity = table === 'pending_owners' ? ', registration_activity_at = now()' : ''
    statements.push({
      query: `update ${table} set
           email = null, name = null, given_name = null, birth_date = null,
           password_hash = null, google_sub = null, username = null,
           session_token = null, session_expires_at = null,
           legal_version = null, legal_accepted_at = null,
           adult_declared_at = null, adult_declared_version = null,
           auto_story_approved = false, auto_story_version = null, auto_story_accepted_at = null,
           unchecked_link_titles = false, unchecked_link_titles_version = null,
           unchecked_link_titles_accepted_at = null,
           final_update_required_at = $1, final_update_completed_at = null
           ${pendingActivity}`,
      params: [now],
    })
  }
  statements.push({ query: 'delete from owner_auth_tokens', params: [] })
  statements.push({ query: 'update muses set owner_name = null, owner_name_visible = false, email = null, email_encrypted = null, email_blind_index = null', params: [] })
  return statements
}

export const FINAL_UPDATE_OPTIONAL_STATEMENTS = [
  ['moderation_step_up_grants', 'delete from moderation_step_up_grants'],
  ['owner_passkey_challenges', 'delete from owner_passkey_challenges'],
  ['invites', 'delete from invites'],
  ['challenges', 'delete from challenges'],
  ['registration_tickets', 'delete from registration_tickets'],
  ['chats', `do $$ begin if to_regclass('birth_date_campaign') is not null then delete from chats where id in (select inbox_chat_id from birth_date_campaign where inbox_chat_id is not null union select extension_inbox_chat_id from birth_date_campaign where extension_inbox_chat_id is not null); end if; end $$`],
  ['birth_date_campaign', 'delete from birth_date_campaign'],
  ['mail_log', `delete from mail_log where purpose like 'birth_date%'`],
  ['legal_acceptance_logs', `delete from legal_acceptance_logs where action like 'birth_date%'`],
  ['system_notification_states', `delete from system_notification_states where notification_id in (select id from system_notifications where action_type = 'birth_date_required')`],
  ['system_notifications', `delete from system_notifications where action_type = 'birth_date_required'`],
]

// Freeze: old code keeps serving reads, but any account/personal-data
// write raises until the operator drops the triggers after the new
// deployment is active. The migration itself sets the local operator
// flag inside its transaction, so cleanup still runs while frozen.
export const FINAL_UPDATE_FREEZE_SQL = `
  create or replace function musbook_final_update_freeze_guard() returns trigger as $$
  begin
    if current_setting('musbook.final_update_operator', true) = 'on' then
      return coalesce(new, old);
    end if;
    raise exception 'musbook_final_update_maintenance';
  end;
  $$ language plpgsql;
  do $$
  declare t text;
  begin
    foreach t in array array['owners','pending_owners','muses','owner_auth_tokens','invites']
    loop
      if to_regclass(t) is not null then
        execute format('drop trigger if exists musbook_final_update_freeze on %I', t);
        execute format('create trigger musbook_final_update_freeze before insert or update or delete on %I for each row execute function musbook_final_update_freeze_guard()', t);
      end if;
    end loop;
  end $$;
`

export const FINAL_UPDATE_UNFREEZE_SQL = `
  do $$
  declare t text;
  begin
    foreach t in array array['owners','pending_owners','muses','owner_auth_tokens','invites']
    loop
      if to_regclass(t) is not null then
        execute format('drop trigger if exists musbook_final_update_freeze on %I', t);
      end if;
    end loop;
  end $$;
  drop function if exists musbook_final_update_freeze_guard();
`

export async function freezeFinalUpdate(pool) { await pool.query(FINAL_UPDATE_FREEZE_SQL) }
export async function unfreezeFinalUpdate(pool) { await pool.query(FINAL_UPDATE_UNFREEZE_SQL) }

export async function finalUpdateDryRun(pool) {
  try {
    const { rows } = await pool.query(COUNT_SQL)
    return rows[0]
  } catch (err) {
    if (!String(err?.message || err).includes('final_update_completed_at')) throw err
    const { rows } = await pool.query(FINAL_UPDATE_PRE_SCHEMA_COUNT_SQL)
    return { ...rows[0], final_completed: null, final_required: null, schema_v45_applied: false }
  }
}

export async function applyFinalUpdateMigration(pool, { now = Date.now() } = {}) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query('select pg_advisory_xact_lock($1, $2)', [7272, 20261227])
    await client.query("select set_config('musbook.final_update_operator', 'on', true)")
    const before = (await client.query(COUNT_SQL)).rows[0]
    if (before.owners_missing_encrypted_email > 0 || before.pending_missing_encrypted_email > 0) {
      throw new Error('final_update_aborted_missing_encrypted_email: every account needs encrypted email + blind index before plaintext is cleared')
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
      throw new Error('final_update_aborted_duplicate_blind_index: resolve duplicate email blind indexes before the unique index / plaintext clearing')
    }

    for (const statement of finalUpdateApplyStatements(now)) {
      await client.query(statement.query, statement.params)
    }
    const optional = async (table, sql) => {
      const { rows } = await client.query('select to_regclass($1) as reg', [table])
      if (rows[0]?.reg) await client.query(sql)
    }
    for (const [table, sql] of FINAL_UPDATE_OPTIONAL_STATEMENTS) await optional(table, sql)

    const after = (await client.query(COUNT_SQL)).rows[0]
    const problems = []
    if (after.owners !== before.owners) problems.push('owner_count_changed')
    if (after.pending_owners !== before.pending_owners) problems.push('pending_count_changed')
    if (after.muses !== before.muses) problems.push('muse_count_changed')
    if (after.owners_plaintext_email || after.pending_plaintext_email) problems.push('plaintext_email_remains')
    if (after.owners_personal_fields || after.pending_personal_fields) problems.push('personal_fields_remain')
    if (after.owners_sessions || after.pending_sessions) problems.push('sessions_remain')
    if (after.muses_owner_name) problems.push('muse_owner_name_remains')
    if (after.muses_legacy_email) problems.push('muse_legacy_email_remains')
    if (after.auth_tokens) problems.push('auth_tokens_remain')
    if (problems.length) throw new Error(`final_update_verification_failed:${problems.join(',')}`)

    await client.query('commit')
    return { before, after, appliedAt: now }
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
