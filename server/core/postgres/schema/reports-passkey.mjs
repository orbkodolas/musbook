// v42 repair: production reached the v41 marker while the v39
// public-report and moderation step-up tables were absent, so owner
// reauthentication failed with Postgres 42P01 when it tried to store
// the 15-minute grant. This DDL is deliberately idempotent and also
// creates the passkey tables. Passkeys store only a credential ID and
// public key; biometric data, the phone PIN and the private key never
// reach Musbook. Challenges are stored only as SHA-256 hashes.
export const SCHEMA_V42_REPAIR_SQL = `
  create table if not exists public_content_reports (
    id uuid primary key,
    reference_code text unique not null,
    category text not null,
    url text not null,
    target_type text,
    target_id uuid,
    description text not null default '',
    contact_email_encrypted text,
    reporter_name_encrypted text,
    good_faith boolean not null default false,
    reporter_ip_hash text,
    status text not null default 'pending',
    decision_reason text,
    decided_by text,
    decided_at bigint,
    appeal_status text,
    appeal_reason text,
    appeal_at bigint,
    created_at bigint not null
  );
  alter table public_content_reports add column if not exists reference_code text;
  alter table public_content_reports add column if not exists category text;
  alter table public_content_reports add column if not exists url text;
  alter table public_content_reports add column if not exists target_type text;
  alter table public_content_reports add column if not exists target_id uuid;
  alter table public_content_reports add column if not exists description text not null default '';
  alter table public_content_reports add column if not exists contact_email_encrypted text;
  alter table public_content_reports add column if not exists reporter_name_encrypted text;
  alter table public_content_reports add column if not exists good_faith boolean not null default false;
  alter table public_content_reports add column if not exists reporter_ip_hash text;
  alter table public_content_reports add column if not exists status text not null default 'pending';
  alter table public_content_reports add column if not exists decision_reason text;
  alter table public_content_reports add column if not exists decided_by text;
  alter table public_content_reports add column if not exists decided_at bigint;
  alter table public_content_reports add column if not exists appeal_status text;
  alter table public_content_reports add column if not exists appeal_reason text;
  alter table public_content_reports add column if not exists appeal_at bigint;
  alter table public_content_reports add column if not exists created_at bigint;
  create unique index if not exists public_content_reports_reference_code_idx
    on public_content_reports (reference_code);
  create index if not exists public_content_reports_status_idx
    on public_content_reports (status, created_at desc);
  create index if not exists public_content_reports_ip_idx
    on public_content_reports (reporter_ip_hash, created_at desc);
  alter table if exists reports add column if not exists decision_reason text;
  alter table if exists reports add column if not exists appeal_status text;
  alter table if exists reports add column if not exists appeal_reason text;
  alter table if exists reports add column if not exists appeal_at bigint;
  alter table if exists moderation_hidden_posts add column if not exists reason text;

  create table if not exists moderation_step_up_grants (
    id uuid primary key,
    owner_id uuid not null,
    muse_id uuid,
    expires_at bigint not null,
    created_at bigint not null,
    revoked_at bigint
  );
  alter table moderation_step_up_grants add column if not exists owner_id uuid;
  alter table moderation_step_up_grants add column if not exists muse_id uuid;
  alter table moderation_step_up_grants add column if not exists expires_at bigint;
  alter table moderation_step_up_grants add column if not exists created_at bigint;
  alter table moderation_step_up_grants add column if not exists revoked_at bigint;
  create index if not exists moderation_step_up_grants_active_idx
    on moderation_step_up_grants (muse_id, owner_id, expires_at desc)
    where revoked_at is null;
  create index if not exists moderation_step_up_grants_owner_idx
    on moderation_step_up_grants (owner_id, expires_at desc)
    where revoked_at is null;

  create table if not exists owner_passkey_credentials (
    id uuid primary key,
    owner_id uuid not null,
    muse_id uuid,
    credential_id text unique not null,
    public_key text not null,
    counter bigint not null default 0,
    transports jsonb not null default '[]'::jsonb,
    device_label text not null default 'Passkey',
    device_type text,
    backed_up boolean not null default false,
    created_at bigint not null,
    last_used_at bigint,
    revoked_at bigint
  );
  alter table owner_passkey_credentials add column if not exists owner_id uuid;
  alter table owner_passkey_credentials add column if not exists muse_id uuid;
  alter table owner_passkey_credentials add column if not exists credential_id text;
  alter table owner_passkey_credentials add column if not exists public_key text;
  alter table owner_passkey_credentials add column if not exists counter bigint not null default 0;
  alter table owner_passkey_credentials add column if not exists transports jsonb not null default '[]'::jsonb;
  alter table owner_passkey_credentials add column if not exists device_label text not null default 'Passkey';
  alter table owner_passkey_credentials add column if not exists device_type text;
  alter table owner_passkey_credentials add column if not exists backed_up boolean not null default false;
  alter table owner_passkey_credentials add column if not exists created_at bigint;
  alter table owner_passkey_credentials add column if not exists last_used_at bigint;
  alter table owner_passkey_credentials add column if not exists revoked_at bigint;
  create unique index if not exists owner_passkey_credentials_credential_idx
    on owner_passkey_credentials (credential_id);
  create index if not exists owner_passkey_credentials_owner_idx
    on owner_passkey_credentials (owner_id, created_at desc)
    where revoked_at is null;

  create table if not exists owner_passkey_challenges (
    id uuid primary key,
    owner_id uuid not null,
    muse_id uuid,
    purpose text not null check (purpose in ('registration', 'step_up')),
    challenge_hash text not null,
    expires_at bigint not null,
    consumed_at bigint,
    created_at bigint not null
  );
  alter table owner_passkey_challenges add column if not exists owner_id uuid;
  alter table owner_passkey_challenges add column if not exists muse_id uuid;
  alter table owner_passkey_challenges add column if not exists purpose text;
  alter table owner_passkey_challenges add column if not exists challenge_hash text;
  alter table owner_passkey_challenges add column if not exists expires_at bigint;
  alter table owner_passkey_challenges add column if not exists consumed_at bigint;
  alter table owner_passkey_challenges add column if not exists created_at bigint;
  create index if not exists owner_passkey_challenges_owner_idx
    on owner_passkey_challenges (owner_id, purpose, expires_at desc)
    where consumed_at is null;
`

export async function runSchemaV42Repair(pool) {
  await pool.query(SCHEMA_V42_REPAIR_SQL)
}

// v53: human-interface reports share the public-report queue. The
// reporter owner id is stored only for duplicate/rate-limit control
// and is never projected to the author, community or moderator queue.
export const SCHEMA_V53_SQL = `
  alter table public_content_reports add column if not exists reporter_owner_id uuid;
  alter table public_content_reports add column if not exists source text not null default 'public';
  create unique index if not exists public_content_reports_human_pending_idx
    on public_content_reports (reporter_owner_id, target_type, target_id)
    where reporter_owner_id is not null and status = 'pending';
  create index if not exists public_content_reports_human_recent_idx
    on public_content_reports (reporter_owner_id, created_at desc)
    where reporter_owner_id is not null;
`

export async function runSchemaV53(pool) {
  await pool.query(SCHEMA_V53_SQL)
}
