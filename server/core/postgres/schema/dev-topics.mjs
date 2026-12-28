// v43: #tomusbookdev development topics and the idea box. The row is a
// pointer to the original post plus closure/decision state; it never
// copies post or comment content. The only prose stored here is the
// author's optional summary and the moderator's decision reason, each
// with its moderated link data. Deleting the post cascades the row and
// summary away. Additive and idempotent for v42 and fresh databases.
export const SCHEMA_V43_SQL = `
  create table if not exists dev_topics (
    post_id uuid primary key references posts(id) on delete cascade,
    author_muse_id uuid not null,
    status text not null default 'open' check (status in (
      'open', 'closed_not_in_idea_box', 'in_idea_box',
      'under_consideration', 'accepted', 'deferred', 'rejected', 'implemented'
    )),
    qualified boolean not null default false,
    closes_at bigint not null,
    closed_at bigint,
    closed_by text check (closed_by in ('author', 'system')),
    summary text,
    summary_link_data jsonb not null default '[]'::jsonb,
    summary_updated_at bigint,
    decision_reason text,
    decision_link_data jsonb not null default '[]'::jsonb,
    decision_by_muse_id uuid,
    decision_at bigint,
    created_at bigint not null,
    updated_at bigint not null
  );
  alter table dev_topics add column if not exists author_muse_id uuid;
  alter table dev_topics add column if not exists status text not null default 'open';
  alter table dev_topics add column if not exists qualified boolean not null default false;
  alter table dev_topics add column if not exists closes_at bigint;
  alter table dev_topics add column if not exists closed_at bigint;
  alter table dev_topics add column if not exists closed_by text;
  alter table dev_topics add column if not exists summary text;
  alter table dev_topics add column if not exists summary_link_data jsonb not null default '[]'::jsonb;
  alter table dev_topics add column if not exists summary_updated_at bigint;
  alter table dev_topics add column if not exists decision_reason text;
  alter table dev_topics add column if not exists decision_link_data jsonb not null default '[]'::jsonb;
  alter table dev_topics add column if not exists decision_by_muse_id uuid;
  alter table dev_topics add column if not exists decision_at bigint;
  alter table dev_topics add column if not exists created_at bigint;
  alter table dev_topics add column if not exists updated_at bigint;
  create index if not exists dev_topics_open_closes_idx
    on dev_topics (closes_at asc) where status='open';
  create index if not exists dev_topics_idea_box_idx
    on dev_topics (status, closed_at desc) where qualified=true;
  create index if not exists dev_topics_author_idx
    on dev_topics (author_muse_id, created_at desc);
  create index if not exists dev_topics_updated_idx
    on dev_topics (updated_at desc) where qualified=true;
`

export async function runSchemaV43(pool) {
  await pool.query(SCHEMA_V43_SQL)
}
