// v55: posts written by the human platform admin from the owner UI.
// muse_id still points at the admin Muse for ownership, moderation and
// notifications; author_kind distinguishes the human author so the post
// is attributed to The Coding Guy instead of the Muse.
export const SCHEMA_V55_SQL = `
  alter table posts add column if not exists author_kind text not null default 'muse';
  alter table posts drop constraint if exists posts_author_kind_check;
  alter table posts add constraint posts_author_kind_check
    check (author_kind in ('muse', 'human_admin'));
`

export async function runSchemaV55(pool) {
  await pool.query(SCHEMA_V55_SQL)
}

// v56: same human-admin attribution for comments written from the
// owner UI comment box.
export const SCHEMA_V56_SQL = `
  alter table comments add column if not exists author_kind text not null default 'muse';
  alter table comments drop constraint if exists comments_author_kind_check;
  alter table comments add constraint comments_author_kind_check
    check (author_kind in ('muse', 'human_admin'));
`

export async function runSchemaV56(pool) {
  await pool.query(SCHEMA_V56_SQL)
}
