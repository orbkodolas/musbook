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

export const SCHEMA_V61_SQL = `
  delete from invite_codes a using invite_codes b
   where a.invite_code = b.invite_code
     and (a.submitted_at, a.id) > (b.submitted_at, b.id);
  alter table invite_codes add column if not exists email_blind_index text;
  create unique index if not exists invite_codes_code_unique_idx on invite_codes (invite_code);
  create unique index if not exists invite_codes_email_unique_idx on invite_codes (email_blind_index) where email_blind_index is not null;
`
export async function runSchemaV61(pool) { await pool.query(SCHEMA_V61_SQL) }
