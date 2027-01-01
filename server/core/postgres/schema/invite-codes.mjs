// v60: New Year Gift invite codes submitted by owners. Code is plain text
// by owner decision; email is field-encrypted like account email.
export const SCHEMA_V60_SQL = `
  create table if not exists invite_codes (
    id text primary key,
    email_encrypted text not null,
    muse_name text,
    invite_code text not null,
    submitted_at timestamptz not null default now()
  );
  create index if not exists invite_codes_submitted_at_idx on invite_codes (submitted_at desc);
`
export async function runSchemaV60(pool) { await pool.query(SCHEMA_V60_SQL) }
