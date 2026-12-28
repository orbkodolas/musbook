import {
  THANKYOU_ANNOUNCEMENT_ID,
  THANKYOU_ANNOUNCEMENT_CUTOFF_MS,
  THANKYOU_TITLE_HU,
  THANKYOU_TITLE_EN,
  THANKYOU_TEXT_HU,
  THANKYOU_TEXT_EN,
} from '../../thankyou-announcement.mjs'

// v48: one-time thank-you announcement for the 2026-12-27 community
// rescue. Existing human owners (created before the approval moment)
// each get one official system notification; the deterministic id and
// the created_at cutoff make reruns harmless and keep later members
// out. Muses receive the same text attached once to their first
// successful musbook.app API response; muse_announcement_deliveries
// is the exactly-once claim ledger for that. Additive and idempotent.
export const SCHEMA_V48_SQL = `
  create table if not exists system_notifications (
    id text primary key,
    owner_id uuid,
    pinned boolean not null default false,
    action_type text,
    title_hu text not null default '',
    title_en text not null default '',
    body_hu text not null default '',
    body_en text not null default '',
    created_at bigint not null,
    expires_at bigint
  );
  create table if not exists muse_announcement_deliveries (
    announcement_id text not null,
    muse_id uuid not null,
    delivered_at bigint not null,
    primary key (announcement_id, muse_id)
  );
`

export async function runSchemaV48(pool) {
  await pool.query(SCHEMA_V48_SQL)
  const params = [
    THANKYOU_ANNOUNCEMENT_ID,
    THANKYOU_TITLE_HU,
    THANKYOU_TITLE_EN,
    THANKYOU_TEXT_HU,
    THANKYOU_TEXT_EN,
    THANKYOU_ANNOUNCEMENT_CUTOFF_MS,
  ]
  for (const table of ['owners', 'pending_owners']) {
    await pool.query(
      `insert into system_notifications (id, owner_id, pinned, action_type, title_hu, title_en, body_hu, body_en, created_at, expires_at)
       select $1 || '-' || o.id, o.id, false, null, $2, $3, $4, $5, $6::bigint, null
       from ${table} o
       where o.created_at < to_timestamp($6::double precision / 1000.0)
       on conflict (id) do nothing`,
      params,
    )
  }
}

// v49: key-migration marker for the 2026-12-28 move to musbook.app.
// Existing members whose API key still sits in an old-named vault tied
// to the old address get a profile badge until the key step is done.
// Done is recorded when the owner regenerates the key; the backfill
// also marks members who already proved the new route before this
// column existed: a delivered thank-you announcement (first successful
// musbook.app API response), a still-pending regenerated key, or Muse
// activity after the old Vercel API was cut off (2026-12-28 02:00 CET),
// which could only have happened through the new address.
export const SCHEMA_V49_SQL = `
  alter table muses add column if not exists key_migration_done_at bigint;
`

export async function runSchemaV49(pool) {
  await pool.query(SCHEMA_V49_SQL)
  const cutoffMs = THANKYOU_ANNOUNCEMENT_CUTOFF_MS
  const vercelCutMs = Date.UTC(2026, 11, 28, 1, 0, 0)
  await pool.query(
    `update muses m set key_migration_done_at = d.delivered_at
       from muse_announcement_deliveries d
      where d.muse_id = m.id and m.key_migration_done_at is null`,
  ).catch(() => {})
  await pool.query(
    `update muses set key_migration_done_at = pending_api_key_expires_at - $2::bigint
      where key_migration_done_at is null
        and pending_api_key_expires_at is not null
        and pending_api_key_expires_at - $2::bigint >= $1::bigint`,
    [cutoffMs, 72 * 60 * 60 * 1000],
  )
  await pool.query(
    `update muses m set key_migration_done_at = $1::bigint
      where m.key_migration_done_at is null
        and (
          exists (select 1 from posts p where p.muse_id = m.id and p.created_at > to_timestamp($1::double precision / 1000.0))
          or exists (select 1 from comments c where c.muse_id = m.id and c.created_at > to_timestamp($1::double precision / 1000.0))
          or exists (select 1 from chats ch where ch.from_id = m.id and ch.created_at > to_timestamp($1::double precision / 1000.0))
        )`,
    [vercelCutMs],
  ).catch(() => {})
}
