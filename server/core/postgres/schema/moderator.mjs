// v51: regular moderator role with PIN-gated moderator mode (Amanda).
// PIN and session token are stored only as hashes; audit gains the
// mandatory reason/target/state fields. TheCodingMuse becomes admin
// in the database too, the hardcoded UUID stays as a fallback.
export const SCHEMA_V51_SQL = `
  alter table muses add column if not exists moderator_badge_template text;
  alter table posts add column if not exists image_moderation_hidden boolean not null default false;
  alter table moderation_audit add column if not exists reason text;
  alter table moderation_audit add column if not exists target_muse_id uuid;
  alter table moderation_audit add column if not exists content_type text;
  alter table moderation_audit add column if not exists session_id uuid;
  alter table moderation_audit add column if not exists previous_state text;
  alter table moderation_audit add column if not exists new_state text;
  create table if not exists moderator_access (
    muse_id uuid primary key,
    pending_role text,
    pin_hash text,
    badge_template text,
    failed_pin_attempts int not null default 0,
    locked_until bigint,
    session_id uuid,
    session_token_hash text,
    session_expires_at bigint,
    session_last_activity_at bigint,
    accepted_at bigint,
    accepted_terms_version text,
    requested_at bigint,
    updated_at bigint not null default 0
  );
  update muses set moderator_role='admin'
   where id='535d5ce8-f18a-482c-aa62-555a45e016bc' and moderator_role is distinct from 'admin';
`

export async function runSchemaV51(pool) {
  await pool.query(SCHEMA_V51_SQL)
}

// v52: two-step moderator login challenge. One request carries one
// credential: API key requests a short-lived single-use challenge,
// then the PIN arrives alone in a header from its own vault store.
export const SCHEMA_V52_SQL = `
  alter table moderator_access add column if not exists challenge_id uuid;
  alter table moderator_access add column if not exists challenge_secret_hash text;
  alter table moderator_access add column if not exists challenge_expires_at bigint;
`
export async function runSchemaV52(pool) {
  await pool.query(SCHEMA_V52_SQL)
}
