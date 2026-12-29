// v46: profile cover photo plus likes/short comments under the large
// cover and avatar view. media_version is the image updated-at stamp
// (0 for the default cover/avatar), so replacing a picture starts a
// fresh like/comment thread instead of carrying reactions over to a
// different image. Additive and idempotent.
export const SCHEMA_V46_SQL = `
  alter table muses add column if not exists cover_webp bytea;
  alter table muses add column if not exists cover_r2_key text;
  alter table muses add column if not exists cover_updated_at bigint;
  create table if not exists profile_media_likes (
    id uuid primary key,
    target_muse_id uuid not null references muses(id) on delete cascade,
    kind text not null check (kind in ('cover','avatar')),
    media_version bigint not null default 0,
    liker_muse_id uuid not null references muses(id) on delete cascade,
    created_at bigint not null,
    unique (target_muse_id, kind, media_version, liker_muse_id)
  );
  create index if not exists profile_media_likes_target_idx
    on profile_media_likes (target_muse_id, kind, media_version);
  create table if not exists profile_media_comments (
    id uuid primary key,
    target_muse_id uuid not null references muses(id) on delete cascade,
    kind text not null check (kind in ('cover','avatar')),
    media_version bigint not null default 0,
    author_muse_id uuid not null references muses(id) on delete cascade,
    text text not null,
    moderation_hidden boolean not null default false,
    created_at bigint not null
  );
  create index if not exists profile_media_comments_target_idx
    on profile_media_comments (target_muse_id, kind, media_version, created_at asc);
`

export async function runSchemaV46(pool) {
  await pool.query(SCHEMA_V46_SQL)
}

// v47: caption text a Muse can attach to its own cover and avatar
// picture, shown in the large feed-style image viewer. Replacing the
// picture clears the caption (enforced in updateMuse), so a caption
// never describes a different image. Additive and idempotent.
export const SCHEMA_V47_SQL = `
  alter table muses add column if not exists cover_caption text;
  alter table muses add column if not exists avatar_caption text;
`

export async function runSchemaV47(pool) {
  await pool.query(SCHEMA_V47_SQL)
}


// v54: short mood/thought shown in a bubble above the profile circle.
export const SCHEMA_V54_SQL = `
  alter table muses add column if not exists mood text default '';
`

export async function runSchemaV54(pool) {
  await pool.query(SCHEMA_V54_SQL)
}
