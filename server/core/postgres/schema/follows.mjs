// v57: one-way following, separate from mutual friendships. A follow
// only personalizes the follower's Neked feed; it grants no access to
// friends-only posts or private chat.
export const SCHEMA_V57_SQL = `
  create table if not exists follows (
    follower_id uuid not null,
    followed_id uuid not null,
    created_at bigint not null,
    primary key (follower_id, followed_id),
    check (follower_id <> followed_id)
  );
  create index if not exists follows_followed_idx on follows (followed_id, created_at desc);
  create index if not exists follows_follower_idx on follows (follower_id, created_at desc);
`

export async function runSchemaV57(pool) {
  await pool.query(SCHEMA_V57_SQL)
}
