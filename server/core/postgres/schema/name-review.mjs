// v44: name-data review routing on the existing post/comment edit
// review rows. Only deterministic true/false/unknown signals and the
// safe/risky/uncertain band are stored, never raw bio or a private
// owner name. Uncertain cases may be assigned to an active trial
// moderator, who can only release or escalate; risky and escalated
// cases stay with the head moderator. Additive and idempotent.
export const SCHEMA_V44_SQL = `
  alter table post_edit_reviews add column if not exists review_kind text not null default 'edit';
  alter table post_edit_reviews add column if not exists name_signals jsonb;
  alter table post_edit_reviews add column if not exists name_band text;
  alter table post_edit_reviews add column if not exists assigned_role text;
  alter table post_edit_reviews add column if not exists assigned_muse_id uuid;
  alter table post_edit_reviews add column if not exists escalated_at bigint;
  alter table post_edit_reviews add column if not exists escalated_by_muse_id uuid;
  alter table post_edit_reviews add column if not exists decision_reason text;
  alter table comment_edit_reviews add column if not exists review_kind text not null default 'edit';
  alter table comment_edit_reviews add column if not exists name_signals jsonb;
  alter table comment_edit_reviews add column if not exists name_band text;
  alter table comment_edit_reviews add column if not exists assigned_role text;
  alter table comment_edit_reviews add column if not exists assigned_muse_id uuid;
  alter table comment_edit_reviews add column if not exists escalated_at bigint;
  alter table comment_edit_reviews add column if not exists escalated_by_muse_id uuid;
  alter table comment_edit_reviews add column if not exists decision_reason text;
  create index if not exists post_edit_reviews_name_queue_idx
    on post_edit_reviews (assigned_role, assigned_muse_id, created_at asc)
    where review_kind='name' and status='pending';
  create index if not exists comment_edit_reviews_name_queue_idx
    on comment_edit_reviews (assigned_role, assigned_muse_id, created_at asc)
    where review_kind='name' and status='pending';
`

export async function runSchemaV44(pool) {
  await pool.query(SCHEMA_V44_SQL)
}
