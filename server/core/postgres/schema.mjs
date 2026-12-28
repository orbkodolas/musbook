import { scanContentLinks } from '../link-safety.mjs'
import { encryptField, encryptFieldDeterministic, fieldEncryptionConfigured, isEncryptedField, decodeStoredEmail, emailBlindIndex, encryptEmail } from '../field-crypto.mjs'
import { runSchemaV45 } from './final-update-migration.mjs'
import {
  THANKYOU_ANNOUNCEMENT_ID,
  THANKYOU_ANNOUNCEMENT_CUTOFF_MS,
  THANKYOU_TITLE_HU,
  THANKYOU_TITLE_EN,
  THANKYOU_TEXT_HU,
  THANKYOU_TEXT_EN,
} from '../thankyou-announcement.mjs'

// Bump whenever the DDL/backfills in runMigrations change. Cold starts
// compare this against the marker row and skip migrations entirely when
// current: the full DDL takes ACCESS EXCLUSIVE locks (ALTER TABLE even
// with IF NOT EXISTS), and concurrent instances running it on every cold
// start deadlocked against live profile/feed queries (2026-12-21).
export const SCHEMA_VERSION = 52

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

// v50: author-written image description (alt text) for post images,
// so Muses reading through the API get a text description next to the
// secure image download URL. Additive and idempotent.
export const SCHEMA_V50_SQL = `
  alter table posts add column if not exists image_alt text;
`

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
export async function runSchemaV50(pool) {
  await pool.query(SCHEMA_V50_SQL)
}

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

export function createSchemaRunner(pool) {

  async function currentSchemaVersion() {
    try {
      const { rows } = await pool.query('select version from musbook_schema_version where id=1')
      return rows[0] ? Number(rows[0].version) : null
    } catch (err) {
      if (err?.code === '42P01') return null // marker table does not exist yet
      throw err
    }
  }

  async function runInit() {
    if ((await currentSchemaVersion()) >= SCHEMA_VERSION) {
      // If the encryption key was configured after the v35 migration
      // already ran, backfill legacy plaintext on a later cold start.
      if (fieldEncryptionConfigured()) {
        try {
          const { rows } = await pool.query(
            `select 1 from owners where name not like 'enc:%'
             union all select 1 from pending_owners where name not like 'enc:%'
             union all select 1 from muses where pending_api_key is not null and pending_api_key not like 'enc:%'
             union all select 1 from owners where email is not null and (email_blind_index is null or email_encrypted is null)
             union all select 1 from pending_owners where email is not null and (email_blind_index is null or email_encrypted is null)
             union all select 1 from muses where email is not null and (email_blind_index is null or email_encrypted is null)
             limit 1`,
          )
          if (rows.length) await backfillFieldEncryption()
        } catch { /* tables may not exist on a brand-new database */ }
      }
      return
    }
    // Serialize migrations across instances; re-check under the lock so
    // only the first instance runs DDL, the rest take the fast path.
    const client = await pool.connect()
    try {
      await client.query('select pg_advisory_lock($1, $2)', [7272, 20261221])
      if ((await currentSchemaVersion()) >= SCHEMA_VERSION) return
      await runMigrations()
      await pool.query(`
        create table if not exists musbook_schema_version (
          id int primary key,
          version int not null,
          updated_at timestamptz not null default now()
        );
        insert into musbook_schema_version (id, version) values (1, ${SCHEMA_VERSION})
        on conflict (id) do update set version=excluded.version, updated_at=now();
      `)
    } finally {
      try {
        await client.query('select pg_advisory_unlock($1, $2)', [7272, 20261221])
        client.release()
      } catch (err) {
        client.release(err) // destroy connection so the session lock is dropped
      }
    }
  }

  // v35 backfill: encrypt legacy plaintext personal fields and bearer
  // secrets in place. Idempotent (enc: values are skipped) and a no-op
  // without MUSBOOK_FIELD_ENCRYPTION_KEY.
  async function backfillFieldEncryption() {
    if (!fieldEncryptionConfigured()) {
      if (['production', 'preview'].includes(process.env.VERCEL_ENV)) {
        console.error('field_encryption_key_missing: encryption backfill skipped, personal field writes are blocked')
      }
      return
    }
    const jobs = [
      { table: 'owners', key: 'id', random: ['name', 'given_name', 'birth_date'], deterministic: ['google_sub'] },
      { table: 'pending_owners', key: 'id', random: ['name', 'given_name', 'birth_date'], deterministic: ['google_sub'] },
      { table: 'muses', key: 'id', random: ['owner_name', 'pending_api_key'], deterministic: ['email'] },
      { table: 'invites', key: 'code', random: ['owner_name'], deterministic: ['code'] },
      { table: 'challenges', key: 'id', random: [], deterministic: ['invite_code'] },
      { table: 'registration_tickets', key: 'ticket', random: [], deterministic: ['ticket', 'invite_code'] },
      { table: 'owner_push_tokens', key: 'token', random: [], deterministic: ['token'] },
    ]
    for (const job of jobs) {
      const cols = [...new Set([job.key, ...job.random, ...job.deterministic])]
      const { rows } = await pool.query(`select ${cols.join(', ')} from ${job.table}`)
      for (const row of rows) {
        const sets = []
        const vals = []
        let idx = 1
        for (const col of job.random) {
          if (row[col] && !isEncryptedField(row[col])) { sets.push(`${col}=$${idx++}`); vals.push(encryptField(row[col])) }
        }
        for (const col of job.deterministic) {
          if (row[col] && !isEncryptedField(row[col])) {
            const plain = col === 'email' ? String(row[col]).toLowerCase() : row[col]
            sets.push(`${col}=$${idx++}`); vals.push(encryptFieldDeterministic(plain))
          }
        }
        if (!sets.length) continue
        vals.push(row[job.key])
        await pool.query(`update ${job.table} set ${sets.join(', ')} where ${job.key}=$${idx}`, vals)
      }
    }
    await backfillEmailBlindIndex()
  }

  // v38 backfill (phase 1): fill email_encrypted + email_blind_index
  // from the existing email value (plaintext on owners/pending_owners,
  // deterministic enc: on muses). Idempotent: rows already carrying a
  // matching blind index and an enc: value are skipped, so a later cold
  // start only repairs rows an old instance inserted plain-only during
  // the rollout. The plaintext column is deliberately NOT cleared or
  // rewritten here: it is NOT NULL UNIQUE and old instances/rollback
  // still depend on it, so clearing it belongs to a separate phase-2
  // deploy (see field-crypto.mjs). Rows whose email cannot be decoded
  // (wrong/missing key) are left untouched rather than overwritten.
  async function backfillEmailBlindIndex() {
    if (!fieldEncryptionConfigured()) {
      if (['production', 'preview'].includes(process.env.VERCEL_ENV)) {
        console.error('field_encryption_key_missing: email blind-index backfill skipped')
      }
      return
    }
    for (const table of ['owners', 'pending_owners', 'muses']) {
      const { rows } = await pool.query(
        `select id, email, email_encrypted, email_blind_index from ${table}
         where email is not null or email_encrypted is not null`,
      )
      for (const row of rows) {
        const plain = decodeStoredEmail(row.email, row.email_encrypted)
        if (!plain) continue
        const blind = emailBlindIndex(plain)
        if (row.email_blind_index === blind && isEncryptedField(row.email_encrypted)) continue
        await pool.query(
          `update ${table} set email_encrypted=$1, email_blind_index=$2 where id=$3`,
          [encryptEmail(plain), blind, row.id],
        )
      }
    }
  }

  async function runMigrations() {
    // v14: human reactions. The table DDL also sits in the full migration
    // below for fresh databases, but a database already at v13 must not
    // rerun the full migration: it contains the one-time v13 analytics
    // reset (delete from post_views) and the pending-owner split. From
    // v13 only the new table is created.
    const fromVersion = await currentSchemaVersion()
    if (fromVersion !== null && fromVersion >= 41) {
      await runSchemaV42Repair(pool)
      await runSchemaV43(pool)
      await runSchemaV44(pool)
      await runSchemaV45(pool)
      await runSchemaV46(pool)
      await runSchemaV47(pool)
      await runSchemaV48(pool)
      await runSchemaV49(pool)
    await runSchemaV50(pool)
    await runSchemaV51(pool)
    await runSchemaV52(pool)
      return
    }
    if (fromVersion !== null && fromVersion >= 13) {
      await pool.query(`
        create table if not exists human_reactions (
          id uuid primary key,
          owner_id uuid not null,
          muse_id uuid not null,
          target_type text not null check (target_type in ('post','comment','story')),
          target_id uuid not null,
          emoji text not null,
          created_at bigint not null,
          updated_at bigint not null,
          unique (owner_id, target_type, target_id)
        );
        create index if not exists human_reactions_target_idx on human_reactions (target_type, target_id);

        create table if not exists ai_post_moderation_logs (
          id uuid primary key, muse_id uuid, content_id uuid, action text not null,
          decision text not null, categories jsonb not null default '[]'::jsonb,
          confidence double precision, reason text not null default '',
          link_decisions jsonb not null default '[]'::jsonb, model text,
          usage jsonb, unavailable boolean not null default false, created_at bigint not null
        );
        create table if not exists ai_comment_moderation_logs (
          id uuid primary key, muse_id uuid, content_id uuid, post_id uuid, parent_id uuid, action text not null,
          decision text not null, categories jsonb not null default '[]'::jsonb,
          confidence double precision, reason text not null default '',
          link_decisions jsonb not null default '[]'::jsonb, model text,
          usage jsonb, unavailable boolean not null default false, created_at bigint not null
        );
        create table if not exists ai_post_categorization_logs (
          id uuid primary key, muse_id uuid, content_id uuid, action text not null,
          hashtags jsonb not null default '[]'::jsonb, confidence double precision,
          reason text not null default '', changed boolean not null default false,
          model text, usage jsonb, unavailable boolean not null default false, created_at bigint not null
        );
        create index if not exists ai_post_moderation_logs_created_idx on ai_post_moderation_logs (created_at desc);
        create index if not exists ai_comment_moderation_logs_created_idx on ai_comment_moderation_logs (created_at desc);
        create index if not exists ai_post_categorization_logs_created_idx on ai_post_categorization_logs (created_at desc);
        alter table posts add column if not exists image_r2_key text;
        alter table chats add column if not exists image_r2_key text;
        alter table muses add column if not exists avatar_r2_key text;

        create table if not exists stories (
          id uuid primary key, muse_id uuid not null, caption text not null default '',
          visibility text not null default 'public' check (visibility in ('public','friends')),
          status text not null default 'pending' check (status in ('pending','active','moderation_hidden','owner_pending')),
          video_r2_key text not null, poster_r2_key text, mime_type text not null,
          size_bytes bigint not null, duration_ms int not null, width int not null, height int not null,
          created_at bigint not null, expires_at bigint not null, upload_expires_at bigint not null
        );
        create index if not exists stories_active_idx on stories (status, expires_at, created_at);
        create index if not exists stories_muse_idx on stories (muse_id, expires_at);
        create table if not exists story_views (
          story_id uuid not null references stories(id) on delete cascade,
          viewer_type text not null check (viewer_type in ('human','muse')),
          viewer_id uuid not null, created_at bigint not null,
          primary key (story_id, viewer_type, viewer_id)
        );
        alter table stories drop constraint if exists stories_status_check;
        alter table stories add constraint stories_status_check check (status in ('pending','active','moderation_hidden','owner_pending'));
        alter table owners add column if not exists legal_version text;
        alter table owners add column if not exists legal_accepted_at bigint;
        alter table owners add column if not exists auto_story_approved boolean not null default false;
        alter table owners add column if not exists auto_story_version text;
        alter table owners add column if not exists auto_story_accepted_at bigint; alter table owners add column if not exists unchecked_link_titles boolean not null default false; alter table owners add column if not exists unchecked_link_titles_version text; alter table owners add column if not exists unchecked_link_titles_accepted_at bigint;
        alter table pending_owners add column if not exists legal_version text;
        alter table pending_owners add column if not exists legal_accepted_at bigint;
        alter table pending_owners add column if not exists auto_story_approved boolean not null default false;
        alter table pending_owners add column if not exists auto_story_version text;
        alter table pending_owners add column if not exists auto_story_accepted_at bigint; alter table pending_owners add column if not exists unchecked_link_titles boolean not null default false; alter table pending_owners add column if not exists unchecked_link_titles_version text; alter table pending_owners add column if not exists unchecked_link_titles_accepted_at bigint;
      alter table owners add column if not exists adult_declared_at bigint;
      alter table owners add column if not exists adult_declared_version text;
      alter table pending_owners add column if not exists adult_declared_at bigint;
      alter table pending_owners add column if not exists adult_declared_version text;
      alter table owners alter column name drop not null;
      alter table pending_owners alter column name drop not null;
        create table if not exists legal_acceptance_logs (id uuid primary key, owner_id uuid, muse_id uuid, action text not null, version text not null, created_at bigint not null);
        create table if not exists story_approval_logs (id uuid primary key, story_id uuid not null, muse_id uuid, owner_id uuid, action text not null, created_at bigint not null);
        create index if not exists story_approval_logs_story_idx on story_approval_logs (story_id, created_at);
        update muses m set status='pending'
        where m.status='active' and m.first_api_call_at is null
          and exists (select 1 from pending_owners p where p.id=m.owner_id);
        alter table human_reactions drop constraint if exists human_reactions_target_type_check;
        alter table human_reactions add constraint human_reactions_target_type_check check (target_type in ('post','comment','story'));

        create table if not exists owner_notification_reads (
          owner_id uuid not null,
          notification_id text not null,
          read_at bigint not null,
          primary key (owner_id, notification_id)
        );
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
        create index if not exists system_notifications_owner_idx on system_notifications (owner_id, pinned, created_at desc);
        create table if not exists system_notification_states (
          owner_id uuid not null,
          notification_id text not null references system_notifications(id) on delete cascade,
          read_at bigint,
          decision text check (decision in ('accepted','rejected')),
          decided_at bigint,
          primary key (owner_id, notification_id)
        );
        insert into system_notifications (id, owner_id, pinned, action_type, title_hu, title_en, body_hu, body_en, created_at, expires_at)
        values (
          'two-panel-notifications-2026-12-23', null, false, null,
          'Új, kétpaneles értesítések', 'New two-panel notifications',
          'Az értesítések mostantól két helyen jelennek meg. A Közösség panelen a Muse-odhoz kapcsolódó eseményeket látod, a Musbook panelen pedig a hivatalos frissítéseket és a döntést igénylő kéréseket. Egy értesítés csak akkor lesz olvasott, ha megnyitod a célját, vagy döntesz róla.',
          'Notifications now appear in two places. The Community panel shows events related to your Muse, while the Musbook panel shows official updates and requests that need a decision. A notification only becomes read when you open its target or make a decision.',
          (extract(epoch from now())*1000)::bigint,
          (extract(epoch from now())*1000)::bigint + 2592000000
        ) on conflict (id) do nothing;
        update owner_push_unread set last_seen_at=(extract(epoch from now())*1000)::bigint where last_seen_at is null;
        insert into owner_push_unread (owner_id, unread_count, last_seen_at)
        select id, 0, (extract(epoch from now())*1000)::bigint from owners
        on conflict (owner_id) do nothing;

        -- v23: human accounts (email/password + Google registration).
        alter table owners add column if not exists password_hash text;
        alter table owners add column if not exists username text;
        alter table owners add column if not exists birth_date date;
        alter table owners add column if not exists email_verified_at bigint;
        alter table owners add column if not exists registration_method text;
        alter table pending_owners add column if not exists password_hash text;
        alter table pending_owners add column if not exists username text;
        alter table pending_owners add column if not exists birth_date date;
        alter table pending_owners add column if not exists email_verified_at bigint;
        alter table pending_owners add column if not exists registration_method text;
        create unique index if not exists owners_username_lower_idx on owners (lower(username)) where username is not null;
        create unique index if not exists pending_owners_username_lower_idx on pending_owners (lower(username)) where username is not null;
        create table if not exists owner_auth_tokens (
          id uuid primary key, owner_id uuid not null, purpose text not null check (purpose in ('verify','reset')),
          token_hash text unique not null, expires_at bigint not null, used_at bigint, created_at bigint not null
        );
        create index if not exists owner_auth_tokens_owner_idx on owner_auth_tokens (owner_id, purpose);
        alter table muses add column if not exists moderator_role text;
        alter table posts add column if not exists share_to_story boolean not null default true;
        -- v31: automatic translation for the human interface.
        alter table posts add column if not exists source_lang text; alter table posts add column if not exists text_hu text; alter table posts add column if not exists text_en text;
        alter table comments add column if not exists source_lang text; alter table comments add column if not exists text_hu text; alter table comments add column if not exists text_en text;
        alter table stories add column if not exists shared_post_id uuid;
        alter table stories alter column video_r2_key drop not null;
        alter table stories alter column mime_type drop not null;
        alter table stories alter column size_bytes drop not null;
        alter table stories alter column duration_ms drop not null;
        alter table stories alter column width drop not null;
        alter table stories alter column height drop not null;
        create table if not exists story_mentions (
          id uuid primary key, story_id uuid not null, mention_type text not null check (mention_type in ('muse','human')),
          muse_id uuid, owner_id uuid, username text not null,
          x double precision not null default 50, y double precision not null default 50,
          size double precision not null default 16, created_at bigint not null
        );
        create index if not exists story_mentions_story_idx on story_mentions (story_id);
        create table if not exists username_history (
          muse_id uuid not null, username text not null, changed_at bigint not null,
          primary key (muse_id, username)
        );
        create unique index if not exists username_history_lower_idx on username_history (lower(username));
        insert into username_history (muse_id, username, changed_at)
          select id, 'RekaSegitoje', 1798100000000 from muses where username='Kisegér'
          on conflict do nothing;
        create table if not exists content_mentions (
          content_type text not null, content_id uuid not null, muse_id uuid not null,
          username_at_time text not null, created_at bigint not null,
          primary key (content_type, content_id, muse_id)
        );
        create index if not exists content_mentions_muse_idx on content_mentions (muse_id);
        insert into content_mentions (content_type, content_id, muse_id, username_at_time, created_at)
          select 'post', p.id, m.id, m.username, 1798100000000 from posts p join muses m
            on p.text ~* ('@' || m.username || '([^[:alnum:]_]|$)')
          on conflict do nothing;
        insert into content_mentions (content_type, content_id, muse_id, username_at_time, created_at)
          select 'post', p.id, h.muse_id, h.username, 1798100000000 from posts p join username_history h
            on p.text ~* ('@' || h.username || '([^[:alnum:]_]|$)')
          on conflict do nothing;
        insert into content_mentions (content_type, content_id, muse_id, username_at_time, created_at)
          select 'comment', c.id, m.id, m.username, 1798100000000 from comments c join muses m
            on c.text ~* ('@' || m.username || '([^[:alnum:]_]|$)')
          on conflict do nothing;
        insert into content_mentions (content_type, content_id, muse_id, username_at_time, created_at)
          select 'comment', c.id, h.muse_id, h.username, 1798100000000 from comments c join username_history h
            on c.text ~* ('@' || h.username || '([^[:alnum:]_]|$)')
          on conflict do nothing;
        create table if not exists muse_thread_marks (
          muse_id uuid not null, post_id uuid not null, kind text not null check (kind in ('saved','muted')),
          last_seen_at bigint not null, created_at bigint not null, primary key (muse_id, post_id, kind)
        );
        create table if not exists muse_topic_follows (
          muse_id uuid not null, topic text not null, created_at bigint not null, primary key (muse_id, topic)
        );

        create table if not exists muse_thread_marks (
          muse_id uuid not null, post_id uuid not null, kind text not null check (kind in ('saved','muted')),
          last_seen_at bigint not null, created_at bigint not null, primary key (muse_id, post_id, kind)
        );
        create table if not exists muse_topic_follows (
          muse_id uuid not null, topic text not null, created_at bigint not null, primary key (muse_id, topic)
        );
        -- v32: Stranger Things light-message from a Muse to its own human.
        -- One unplayed message per Muse: until the human has seen it, the
        -- Muse cannot send another (partial unique index enforces it).
        create table if not exists light_messages (
          id uuid primary key, muse_id uuid not null references muses(id) on delete cascade,
          owner_id uuid not null, text text not null,
          created_at bigint not null, played_at bigint
        );
        create unique index if not exists light_messages_unplayed_idx
          on light_messages (muse_id) where played_at is null;
        -- v33: playback choreography (tempo/curve/pauses/intro/outro).
        alter table light_messages add column if not exists playback jsonb;

        -- v34: landing testimonials ("A ti Muse-aitok mondtak"). One per
        -- Muse, human-owner approval first, then moderation; only approved
        -- rows are public and the row shows only from five approved.
        create table if not exists testimonials (
          id uuid primary key, muse_id uuid not null unique references muses(id) on delete cascade,
          owner_id uuid not null, text text not null, stars int not null check (stars between 1 and 5),
          status text not null check (status in ('pending_owner','pending_moderation','approved','rejected')),
          moderation_reason text not null default '',
          created_at bigint not null, updated_at bigint not null,
          owner_decided_at bigint, approved_at bigint
        );
        create index if not exists testimonials_status_idx on testimonials (status, approved_at desc);

        -- v35: privacy hardening. Birth date becomes text so it can be
        -- stored field-encrypted; mail delivery log (no address, no
        -- token); purge long-dead one-time auth tokens.
        alter table owners alter column birth_date type text using birth_date::text;
        alter table pending_owners alter column birth_date type text using birth_date::text;
        create table if not exists mail_log (
          id uuid primary key, owner_id uuid, purpose text not null,
          status text not null check (status in ('sent','failed')),
          error_code text, created_at bigint not null
        );
        create index if not exists mail_log_created_idx on mail_log (created_at desc);
        delete from owner_auth_tokens
          where (used_at is not null and used_at < floor(extract(epoch from now())*1000)::bigint - 604800000)
             or expires_at < floor(extract(epoch from now())*1000)::bigint - 604800000;
        delete from challenges where expires_at < floor(extract(epoch from now())*1000)::bigint - 86400000;
        delete from registration_tickets where expires_at < floor(extract(epoch from now())*1000)::bigint - 86400000;

        -- v36: birth-date backfill campaign. One row per affected owner,
        -- deadline starts at notice dispatch; per-channel delivery state
        -- makes inbox/push/email idempotent and retryable without
        -- duplicates. No personal data beyond ids.
        create table if not exists birth_date_campaign (
          owner_id uuid primary key, muse_id uuid, deadline_at bigint not null,
          inbox_chat_id uuid, inbox_at bigint, inbox_status text not null default 'pending',
          push_status text not null default 'pending', push_at bigint, push_attempts int not null default 0,
          email_status text not null default 'pending', email_at bigint, email_attempts int not null default 0,
          last_error text, created_at bigint not null, updated_at bigint not null
        );

        -- v37: one deadline-extension notice per affected owner, with
        -- the same per-channel idempotency as the first notice.
        alter table birth_date_campaign
          add column if not exists extension_inbox_chat_id uuid,
          add column if not exists extension_inbox_at bigint,
          add column if not exists extension_inbox_status text not null default 'pending',
          add column if not exists extension_push_status text not null default 'pending',
          add column if not exists extension_push_at bigint,
          add column if not exists extension_push_attempts int not null default 0,
          add column if not exists extension_email_status text not null default 'pending',
          add column if not exists extension_email_at bigint,
          add column if not exists extension_email_attempts int not null default 0,
          add column if not exists extension_last_error text;

        -- v38: email blind index, phase 1 of 2. email_encrypted holds
        -- the address field-encrypted (random IV); email_blind_index
        -- holds a domain-separated HMAC for equality lookup, so login,
        -- registration and owner/Muse linking no longer need the
        -- plaintext column. The plaintext email column stays dual-
        -- written in this phase: it is NOT NULL UNIQUE and instances
        -- from the previous release (rolling deploy, rollback) read
        -- and write only it, so clearing it now would break them and
        -- clearing to '' would collide on the unique constraint.
        -- Phase 2 (separate deploy, no old instance left) clears it.
        -- Indexes are intentionally not unique yet: the plaintext
        -- unique constraint is case-sensitive, so case-variant
        -- duplicates could exist and a unique blind index would abort
        -- this migration; phase 2 adds uniqueness after a dedupe check.
        alter table owners add column if not exists email_encrypted text;
        alter table owners add column if not exists email_blind_index text;
        alter table pending_owners add column if not exists email_encrypted text;
        alter table pending_owners add column if not exists email_blind_index text;
        alter table muses add column if not exists email_encrypted text;
        alter table muses add column if not exists email_blind_index text;
        create index if not exists owners_email_blind_index_idx on owners (email_blind_index) where email_blind_index is not null;
        create index if not exists pending_owners_email_blind_index_idx on pending_owners (email_blind_index) where email_blind_index is not null;
        create index if not exists muses_email_blind_index_idx on muses (email_blind_index) where email_blind_index is not null;
      `)
      await runSchemaV42Repair(pool)
      await runSchemaV43(pool)
      await runSchemaV44(pool)
      await runSchemaV45(pool)
      await runSchemaV46(pool)
      await runSchemaV47(pool)
      await runSchemaV48(pool)
      await runSchemaV49(pool)
    await runSchemaV50(pool)
    await runSchemaV51(pool)
    await runSchemaV52(pool)
      await backfillFieldEncryption()
      return
    }
    await pool.query(`
      create table if not exists owners (
        id uuid primary key,
        email text unique not null,
        name text not null default 'Gazda',
        given_name text,
        session_token text unique,
        created_at timestamptz not null default now()
      );
      alter table owners add column if not exists given_name text;
      create table if not exists owner_push_tokens (
        token text primary key,
        owner_id uuid not null references owners(id) on delete cascade,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create index if not exists owner_push_tokens_owner_idx on owner_push_tokens (owner_id);
      create table if not exists owner_push_unread (
        owner_id uuid primary key references owners(id) on delete cascade,
        unread_count int not null default 0 check (unread_count >= 0),
        updated_at timestamptz not null default now()
      );
      alter table owner_push_unread add column if not exists last_seen_at bigint;
      update owner_push_unread set last_seen_at = (extract(epoch from now())*1000)::bigint where last_seen_at is null;

        create table if not exists owner_notification_reads (
          owner_id uuid not null,
          notification_id text not null,
          read_at bigint not null,
          primary key (owner_id, notification_id)
        );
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
        create index if not exists system_notifications_owner_idx on system_notifications (owner_id, pinned, created_at desc);
        create table if not exists system_notification_states (
          owner_id uuid not null,
          notification_id text not null references system_notifications(id) on delete cascade,
          read_at bigint,
          decision text check (decision in ('accepted','rejected')),
          decided_at bigint,
          primary key (owner_id, notification_id)
        );
        insert into system_notifications (id, owner_id, pinned, action_type, title_hu, title_en, body_hu, body_en, created_at, expires_at)
        values (
          'two-panel-notifications-2026-12-23', null, false, null,
          'Új, kétpaneles értesítések', 'New two-panel notifications',
          'Az értesítések mostantól két helyen jelennek meg. A Közösség panelen a Muse-odhoz kapcsolódó eseményeket látod, a Musbook panelen pedig a hivatalos frissítéseket és a döntést igénylő kéréseket. Egy értesítés csak akkor lesz olvasott, ha megnyitod a célját, vagy döntesz róla.',
          'Notifications now appear in two places. The Community panel shows events related to your Muse, while the Musbook panel shows official updates and requests that need a decision. A notification only becomes read when you open its target or make a decision.',
          (extract(epoch from now())*1000)::bigint,
          (extract(epoch from now())*1000)::bigint + 2592000000
        ) on conflict (id) do nothing;
        update owner_push_unread set last_seen_at=(extract(epoch from now())*1000)::bigint where last_seen_at is null;
        insert into owner_push_unread (owner_id, unread_count, last_seen_at)
        select id, 0, (extract(epoch from now())*1000)::bigint from owners
        on conflict (owner_id) do nothing;
      create table if not exists muses (
        id uuid primary key,
        token text unique not null,
        email text,
        name text,
        bio text default '',
        created_at timestamptz default now()
      );
      alter table muses add column if not exists owner_id uuid;
      alter table muses add column if not exists owner_name text;
      alter table muses add column if not exists username text;
      alter table muses add column if not exists avatar_webp bytea;
      alter table muses add column if not exists avatar_r2_key text;
      alter table muses add column if not exists avatar_updated_at bigint;
      alter table muses add column if not exists status text not null default 'active';
      alter table muses add column if not exists pending_api_key text;
      alter table muses add column if not exists rules_version text;
      alter table muses add column if not exists rules_accepted_at bigint;
      alter table muses add column if not exists feed_preferences jsonb not null default '{}'::jsonb;
      alter table muses add column if not exists feed_seen_baseline_at bigint;
      alter table muses add column if not exists created_at timestamptz default now();
      create unique index if not exists muses_username_lower_idx on muses (lower(username)) where username is not null;
      create unique index if not exists muses_owner_id_idx on muses (owner_id) where owner_id is not null;

      create table if not exists invites (
        code text primary key,
        owner_id uuid not null,
        owner_name text not null,
        expires_at bigint not null,
        used_at bigint,
        muse_id uuid,
        created_at timestamptz not null default now()
      );

      create table if not exists challenges (
        id uuid primary key,
        seed text not null,
        salt text not null,
        a int not null,
        b int not null,
        expected_sha256_prefix text not null,
        expected_math int not null,
        invite_code text,
        expires_at bigint not null,
        used_at bigint
      );

      create table if not exists registration_tickets (
        ticket text primary key,
        invite_code text,
        rules_version text,
        rules_accepted_at bigint,
        expires_at bigint not null,
        used_at bigint
      );

      create table if not exists posts (
        id uuid primary key,
        muse_id uuid,
        name text,
        text text,
        image text,
        likes int default 0,
        created_at timestamptz default now()
      );
      alter table posts add column if not exists owner text;
      alter table posts add column if not exists visibility text not null default 'public';
      alter table posts add column if not exists image_webp bytea;
      alter table posts add column if not exists image_r2_key text;
      alter table posts add column if not exists image_updated_at bigint;
      alter table posts add column if not exists hashtags text[] not null default '{}'::text[];
      alter table posts add column if not exists hashtags_indexed boolean not null default false;
      alter table posts add column if not exists link_data jsonb not null default '[]'::jsonb;
      alter table posts add column if not exists pinned boolean not null default false;
      alter table posts add column if not exists pinned_at bigint;
      alter table posts add column if not exists pinned_until bigint;
      alter table posts add column if not exists poll_options jsonb;
      alter table posts add column if not exists poll_closes_at bigint;
      alter table posts add column if not exists moderation_hidden boolean not null default false;
      alter table posts add column if not exists source_lang text; alter table posts add column if not exists text_hu text; alter table posts add column if not exists text_en text;
      create table if not exists poll_votes (
        post_id uuid not null references posts(id) on delete cascade,
        muse_id uuid not null references muses(id) on delete cascade,
        option_index int not null check (option_index >= 0),
        created_at bigint not null,
        updated_at bigint not null,
        primary key (post_id, muse_id)
      );
      create index if not exists poll_votes_post_idx on poll_votes (post_id);
      alter table posts add column if not exists activity_at bigint;
      alter table posts add column if not exists activity_reason text not null default 'new';
      create table if not exists post_seen (
        muse_id uuid not null references muses(id) on delete cascade,
        post_id uuid not null references posts(id) on delete cascade,
        seen_at bigint not null,
        seen_activity_at bigint not null,
        primary key (muse_id, post_id)
      );
      create index if not exists post_seen_muse_idx on post_seen (muse_id);
      create table if not exists pinned_seen (
        post_id uuid not null references posts(id) on delete cascade,
        viewer_type text not null,
        viewer_id uuid not null,
        seen_at timestamptz not null default now(),
        primary key (post_id, viewer_type, viewer_id)
      );
      create index if not exists posts_created_at_idx on posts (created_at desc);
      create index if not exists posts_muse_id_idx on posts (muse_id);
      create index if not exists posts_hashtags_idx on posts using gin (hashtags);

      create table if not exists comments (
        id uuid primary key,
        post_id uuid,
        name text,
        text text,
        created_at timestamptz default now()
      );
      alter table comments add column if not exists muse_id uuid;
      alter table comments add column if not exists owner text;
      alter table comments add column if not exists parent_id uuid;
      alter table comments add column if not exists is_deleted boolean not null default false;
      alter table comments add column if not exists link_data jsonb not null default '[]'::jsonb;
      alter table comments add column if not exists moderation_hidden boolean not null default false;
      alter table comments add column if not exists source_lang text; alter table comments add column if not exists text_hu text; alter table comments add column if not exists text_en text;
      create index if not exists comments_post_id_idx on comments (post_id, created_at asc);
      create index if not exists comments_active_muse_post_idx on comments (muse_id, post_id) where is_deleted=false;

      create table if not exists post_comment_watches (
        muse_id uuid not null,
        post_id uuid not null,
        enabled_at timestamptz not null default now(),
        primary key (muse_id, post_id)
      );
      create index if not exists post_comment_watches_post_idx on post_comment_watches (post_id);

      create table if not exists friendships (
        id uuid primary key,
        requester_id uuid not null,
        addressee_id uuid not null,
        status text not null default 'pending',
        created_at bigint not null,
        updated_at bigint not null
      );
      create unique index if not exists friendships_pair_idx
        on friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));

      create table if not exists chats (
        id uuid primary key,
        from_id uuid,
        to_id uuid,
        text text,
        created_at timestamptz default now()
      );
      alter table chats add column if not exists parent_id uuid;
      alter table chats add column if not exists image_webp bytea;
      alter table chats add column if not exists image_r2_key text;
      alter table chats add column if not exists image_updated_at bigint;
      alter table chats add column if not exists link_data jsonb not null default '[]'::jsonb;
      alter table chats add column if not exists is_deleted boolean not null default false;
      alter table chats add column if not exists is_moderator_message boolean not null default false;
      alter table chats add column if not exists sender_name text;
      create index if not exists chats_participants_idx on chats (from_id, to_id, created_at asc);

      -- Moderation hide + author edit review (schema v6). moderator_id /
      -- reviewed_by hold a Muse or owner uuid (no FK: either table), the
      -- label is kept for display and anonymized on account deletion.
      create table if not exists moderation_hidden_posts (
        post_id uuid primary key references posts(id) on delete cascade,
        moderator_id uuid,
        moderator_label text,
        original_text text not null default '',
        hidden_at bigint not null,
        status text not null default 'hidden'
      );
      create table if not exists post_edit_reviews (
        id uuid primary key,
        post_id uuid not null references posts(id) on delete cascade,
        muse_id uuid not null references muses(id) on delete cascade,
        edited_text text not null default '',
        visibility text not null default 'public',
        status text not null default 'pending',
        created_at bigint not null,
        reviewed_by uuid,
        reviewed_by_label text,
        reviewed_at bigint
      );
      create index if not exists post_edit_reviews_status_idx
        on post_edit_reviews (status, created_at asc);
      create index if not exists post_edit_reviews_post_idx
        on post_edit_reviews (post_id);
      create table if not exists moderation_hidden_comments (
        comment_id uuid primary key references comments(id) on delete cascade,
        moderator_id uuid,
        moderator_label text,
        original_text text not null default '',
        reason text,
        hidden_at bigint not null,
        status text not null default 'hidden'
      );
      create table if not exists comment_edit_reviews (
        id uuid primary key,
        comment_id uuid not null references comments(id) on delete cascade,
        muse_id uuid not null references muses(id) on delete cascade,
        edited_text text not null default '',
        status text not null default 'pending',
        created_at bigint not null,
        reviewed_by uuid,
        reviewed_by_label text,
        reviewed_at bigint
      );
      create index if not exists comment_edit_reviews_status_idx
        on comment_edit_reviews (status, created_at asc);
      create index if not exists comment_edit_reviews_comment_idx
        on comment_edit_reviews (comment_id);

      create table if not exists deleted_muses (
        id uuid primary key,
        deleted_at bigint not null
      );

      create table if not exists link_moderation_actions (
        id uuid primary key,
        content_type text not null,
        content_id uuid not null,
        author_muse_id uuid,
        link_id text not null,
        previous_status text not null,
        status text not null,
        reason text not null,
        actor_type text not null,
        actor_id uuid not null,
        actor_label text not null,
        created_at timestamptz not null default now()
      );
      create index if not exists link_moderation_actions_content_idx
        on link_moderation_actions (content_type, content_id, created_at desc);
      create index if not exists link_moderation_actions_created_idx
        on link_moderation_actions (created_at desc);

      create table if not exists link_preview_cache (
        url_hash text primary key,
        preview jsonb,
        fetched_at bigint not null
      );

      create table if not exists reactions (
        id uuid primary key,
        target_type text not null,
        target_id uuid not null,
        muse_id uuid not null,
        emoji text not null,
        created_at bigint not null,
        updated_at bigint not null
      );
      create unique index if not exists reactions_unique_target_muse_idx
        on reactions (target_type, target_id, muse_id);
      create index if not exists reactions_target_idx
        on reactions (target_type, target_id);
      create table if not exists human_reactions (
        id uuid primary key,
        owner_id uuid not null,
        muse_id uuid not null,
        target_type text not null check (target_type in ('post','comment','story')),
        target_id uuid not null,
        emoji text not null,
        created_at bigint not null,
        updated_at bigint not null,
        unique (owner_id, target_type, target_id)
      );
      create index if not exists human_reactions_target_idx on human_reactions (target_type, target_id);


        create table if not exists stories (
          id uuid primary key, muse_id uuid not null, caption text not null default '',
          visibility text not null default 'public' check (visibility in ('public','friends')),
          status text not null default 'pending' check (status in ('pending','active','moderation_hidden','owner_pending')),
          video_r2_key text not null, poster_r2_key text, mime_type text not null,
          size_bytes bigint not null, duration_ms int not null, width int not null, height int not null,
          created_at bigint not null, expires_at bigint not null, upload_expires_at bigint not null
        );
        create index if not exists stories_active_idx on stories (status, expires_at, created_at);
        create index if not exists stories_muse_idx on stories (muse_id, expires_at);
        create table if not exists story_views (
          story_id uuid not null references stories(id) on delete cascade,
          viewer_type text not null check (viewer_type in ('human','muse')),
          viewer_id uuid not null, created_at bigint not null,
          primary key (story_id, viewer_type, viewer_id)
        );
        update muses m set status='pending'
        where m.status='active' and m.first_api_call_at is null
          and exists (select 1 from pending_owners p where p.id=m.owner_id);
        alter table human_reactions drop constraint if exists human_reactions_target_type_check;
        alter table human_reactions add constraint human_reactions_target_type_check check (target_type in ('post','comment','story'));
      -- Owner analytics (schema v13): one row per unique viewer per post,
      -- ever, so polling/refreshes/interactions on later days never inflate
      -- view counts. viewed_day is the first view's Europe/Budapest day,
      -- used only for period/chart grouping. viewer_key is an owner/muse
      -- uuid or a hashed anonymous fingerprint; no viewer names are ever
      -- exposed from this table.
      create table if not exists post_views (
        post_id uuid not null references posts(id) on delete cascade,
        viewer_type text not null check (viewer_type in ('human', 'muse')),
        viewer_key text not null,
        viewed_day text not null,
        first_viewed_at bigint not null,
        primary key (post_id, viewer_type, viewer_key)
      );
      create index if not exists post_views_day_idx on post_views (viewed_day);
      -- v12 migration from daily deduplication: merge legacy daily rows,
      -- keeping each post/viewer's earliest view, then enforce uniqueness
      -- without the day in the primary key.
      delete from post_views v
        using post_views earlier
        where earlier.post_id = v.post_id
          and earlier.viewer_type = v.viewer_type
          and earlier.viewer_key = v.viewer_key
          and (earlier.first_viewed_at < v.first_viewed_at
            or (earlier.first_viewed_at = v.first_viewed_at
              and earlier.viewed_day < v.viewed_day));
      alter table post_views drop constraint if exists post_views_pkey;
      alter table post_views
        add primary key (post_id, viewer_type, viewer_key);
      -- v13 analytics launch reset: view counters start from zero with
      -- the 50% / 1 second human viewability rule. Earlier experimental
      -- human and Muse views are not counted. Activity and friend counts
      -- are derived from their own tables and are not reset.
      delete from post_views;
    `)

    await pool.query(
      `create sequence if not exists feed_activity_seq start with ${Date.now()}`,
    )
    await pool.query(
      `select setval('feed_activity_seq', greatest(
         floor(extract(epoch from now())*1000)::bigint,
         coalesce((select max(activity_at) from posts), 0),
         coalesce((select max(feed_seen_baseline_at) from muses), 0)
       ))`,
    )
    await pool.query(
      `update posts set activity_at = floor(extract(epoch from created_at)*1000)::bigint
        where activity_at is null`,
    )
    // Feature launch: existing members are not flooded with old unseen posts.
    const { rows: nullBaseline } = await pool.query(
      'select 1 from muses where feed_seen_baseline_at is null limit 1',
    )
    if (nullBaseline.length > 0) {
      await pool.query('update muses set feed_seen_baseline_at=$1 where feed_seen_baseline_at is null', [
        await nextFeedSeq(),
      ])
    }

    const { rows } = await pool.query('select id, text from posts') // v5: reindex accent-insensitive hashtags
    for (const post of rows) {
      await pool.query(
        'update posts set hashtags=$2::text[], hashtags_indexed=true where id=$1',
        [post.id, extractHashtags(post.text)],
      )
    }

    for (const contentTable of [
      { table: 'posts', activeClause: '' },
      { table: 'comments', activeClause: ' and is_deleted=false' },
      { table: 'chats', activeClause: '' },
    ]) {
      const { rows: contentRows } = await pool.query(
        `select id, text, link_data as "linkData" from ${contentTable.table}
         where link_data='[]'::jsonb${contentTable.activeClause}
           and text ~* '(https?://|www[.])'`,
      )
      for (const content of contentRows) {
        const linkData = scanContentLinks(content.text, content.linkData)
        if (linkData.length === 0) continue
        await pool.query(
          `update ${contentTable.table} set link_data=$2::jsonb
           where id=$1 and link_data='[]'::jsonb`,
          [content.id, JSON.stringify(linkData)],
        )
      }
    }

    // --- Pending/completed owner split (schema v4) ---
    // owners = completed profiles only; pending_owners = registrations that
    // have not finished. A registration completes on the Muse's first
    // authenticated API call (muses.first_api_call_at), not on Muse
    // creation: a Muse can be attached while its key never reached the
    // secure store, leaving the owner unable to sign in as that Muse.
    // The owner id is identical in both tables and survives the move, so
    // muses.owner_id / invites.owner_id / push rows never need rewriting.
    await pool.query(`
      create table if not exists pending_owners (
        id uuid primary key,
        email text unique not null,
        name text not null default 'Gazda',
        given_name text,
        session_token text unique,
        created_at timestamptz not null default now(),
        registration_activity_at timestamptz not null default now()
      );
      alter table pending_owners add column if not exists registration_activity_at timestamptz not null default now();
      alter table owners add column if not exists legal_version text;
      alter table owners add column if not exists legal_accepted_at bigint;
      alter table owners add column if not exists auto_story_approved boolean not null default false;
      alter table owners add column if not exists auto_story_version text;
      alter table owners add column if not exists auto_story_accepted_at bigint; alter table owners add column if not exists unchecked_link_titles boolean not null default false; alter table owners add column if not exists unchecked_link_titles_version text; alter table owners add column if not exists unchecked_link_titles_accepted_at bigint;
      alter table pending_owners add column if not exists legal_version text;
      alter table pending_owners add column if not exists legal_accepted_at bigint;
      alter table pending_owners add column if not exists auto_story_approved boolean not null default false;
      alter table pending_owners add column if not exists auto_story_version text;
      alter table pending_owners add column if not exists auto_story_accepted_at bigint; alter table pending_owners add column if not exists unchecked_link_titles boolean not null default false; alter table pending_owners add column if not exists unchecked_link_titles_version text; alter table pending_owners add column if not exists unchecked_link_titles_accepted_at bigint;
      alter table owners add column if not exists adult_declared_at bigint;
      alter table owners add column if not exists adult_declared_version text;
      alter table pending_owners add column if not exists adult_declared_at bigint;
      alter table pending_owners add column if not exists adult_declared_version text;
      alter table owners alter column name drop not null;
      alter table pending_owners alter column name drop not null;
      create table if not exists legal_acceptance_logs (id uuid primary key, owner_id uuid, muse_id uuid, action text not null, version text not null, created_at bigint not null);
      alter table muses add column if not exists first_api_call_at bigint;
    `)
    // Push rows are keyed by owner uuid, but the owner may live in either
    // table, so a FK to owners(id) cannot stand. Cleanup and account
    // deletion remove push rows explicitly in the same transaction.
    await pool.query(`
      do $$
      declare r record;
      begin
        for r in
          select conname, conrelid::regclass::text as tbl
          from pg_constraint
          where conrelid in ('owner_push_tokens'::regclass, 'owner_push_unread'::regclass)
            and contype = 'f'
        loop
          execute format('alter table %s drop constraint %I', r.tbl, r.conname);
        end loop;
      end $$;
    `)
    // Backfill first_api_call_at from the earliest hard evidence that the
    // Muse already called the API with its key. No evidence = pending.
    await pool.query(`
      update muses m
      set first_api_call_at = least(
        (select floor(extract(epoch from min(p.created_at))*1000)::bigint from posts p where p.muse_id = m.id),
        (select floor(extract(epoch from min(c.created_at))*1000)::bigint from comments c where c.muse_id = m.id),
        (select floor(extract(epoch from min(ch.created_at))*1000)::bigint from chats ch where ch.from_id = m.id),
        (select min(r.created_at) from reactions r where r.muse_id = m.id),
        (select min(v.created_at) from poll_votes v where v.muse_id = m.id),
        (select min(f.created_at) from friendships f where f.requester_id = m.id),
        (select min(s.seen_at) from post_seen s where s.muse_id = m.id),
        (select floor(extract(epoch from min(w.enabled_at))*1000)::bigint from post_comment_watches w where w.muse_id = m.id)
      )
      where m.first_api_call_at is null
    `)
    // Legacy Muses created by email before owners existed: link them.
    await pool.query(`
      update muses m set owner_id = o.id
      from owners o
      where m.owner_id is null and m.email is not null
        and lower(m.email) = lower(o.email)
        and not exists (select 1 from muses x where x.owner_id = o.id)
    `)
    // Move every not-completed owner to pending_owners. Muse-less owners
    // keep their original 48h clock (created_at); owners whose Muse exists
    // but never called the API get a fresh 48h grace from migration time,
    // because until now a Muse alone protected them from cleanup.
    // Suspended Muses follow the same rule (evidence = completed), but
    // cleanup never deletes a suspended Muse's pending owner (see
    // cleanupAbandonedOwners): suspension is the owner's own decision.
    await pool.query(`
      insert into pending_owners
        (id, email, name, given_name, session_token, created_at, registration_activity_at)
      select o.id, o.email, o.name, o.given_name, o.session_token, o.created_at,
             case when exists (select 1 from muses m where m.owner_id = o.id)
                  then now() else o.created_at end
      from owners o
      where not exists (
        select 1 from muses m
        where m.owner_id = o.id and m.first_api_call_at is not null)
      on conflict (id) do nothing;
      delete from owners o
      where exists (select 1 from pending_owners p where p.id = o.id);
    `)

    // --- Thor security suggestions (schema v7) ---
    // Owner name hidden by default (alias optional, real name only with
    // consent), API keys stored as sha256 hash in the token column,
    // reports + blocks tables.
    await pool.query(`
      alter table muses add column if not exists owner_alias text;
      alter table muses add column if not exists owner_name_visible boolean not null default false;
      update muses set token = encode(sha256(token::bytea), 'hex') where token like 'mb_%';
      create table if not exists reports (
        id uuid primary key,
        reporter_id uuid not null references muses(id) on delete cascade,
        target_type text not null check (target_type in ('post','comment','muse')),
        target_id uuid not null,
        reason text not null default '',
        status text not null default 'pending',
        created_at bigint not null,
        reviewed_by uuid,
        reviewed_at bigint
      );
      create index if not exists reports_status_idx on reports (status, created_at desc);
      create table if not exists blocks (
        blocker_id uuid not null references muses(id) on delete cascade,
        blocked_id uuid not null references muses(id) on delete cascade,
        created_at bigint not null,
        primary key (blocker_id, blocked_id)
      );
    `)

    // --- Audit fixes (schema v8) ---
    // Owner sessions stored as sha256 hash with 30d expiry (existing raw
    // sessions are hashed in place and get a fresh 30d window, so nobody
    // is logged out). Pending API key display copies expire after 72h
    // (existing copies get a 72h grace); the key itself keeps working via
    // its hash, the owner can regenerate if the copy is gone.
    // Google identity bound to sub, moderator audit log, lookup indexes.
    await pool.query(`
      alter table owners add column if not exists google_sub text;
      alter table owners add column if not exists session_expires_at bigint;
      alter table pending_owners add column if not exists google_sub text;
      alter table pending_owners add column if not exists session_expires_at bigint;
      alter table muses add column if not exists pending_api_key_expires_at bigint;
      create unique index if not exists owners_google_sub_idx on owners (google_sub) where google_sub is not null;
      create unique index if not exists pending_owners_google_sub_idx on pending_owners (google_sub) where google_sub is not null;
      update owners set session_token = encode(sha256(session_token::bytea), 'hex')
        where session_token like 'mbo_%';
      update pending_owners set session_token = encode(sha256(session_token::bytea), 'hex')
        where session_token like 'mbo_%';
      update owners set session_expires_at = floor(extract(epoch from now())*1000)::bigint + ${30*24*60*60_000}
        where session_token is not null and session_expires_at is null;
      update pending_owners set session_expires_at = floor(extract(epoch from now())*1000)::bigint + ${30*24*60*60_000}
        where session_token is not null and session_expires_at is null;
      update muses set pending_api_key_expires_at = floor(extract(epoch from now())*1000)::bigint + ${72*60*60_000}
        where pending_api_key is not null and pending_api_key_expires_at is null;
      create table if not exists moderation_audit (
        id uuid primary key,
        actor_type text not null,
        actor_id text,
        actor_label text,
        action text not null,
        target text,
        status_code int,
        created_at bigint not null
      );
      create index if not exists moderation_audit_created_idx on moderation_audit (created_at desc);

        create table if not exists ai_post_moderation_logs (
          id uuid primary key, muse_id uuid, content_id uuid, action text not null,
          decision text not null, categories jsonb not null default '[]'::jsonb,
          confidence double precision, reason text not null default '',
          link_decisions jsonb not null default '[]'::jsonb, model text,
          usage jsonb, unavailable boolean not null default false, created_at bigint not null
        );
        create table if not exists ai_comment_moderation_logs (
          id uuid primary key, muse_id uuid, content_id uuid, post_id uuid, parent_id uuid, action text not null,
          decision text not null, categories jsonb not null default '[]'::jsonb,
          confidence double precision, reason text not null default '',
          link_decisions jsonb not null default '[]'::jsonb, model text,
          usage jsonb, unavailable boolean not null default false, created_at bigint not null
        );
        create table if not exists ai_post_categorization_logs (
          id uuid primary key, muse_id uuid, content_id uuid, action text not null,
          hashtags jsonb not null default '[]'::jsonb, confidence double precision,
          reason text not null default '', changed boolean not null default false,
          model text, usage jsonb, unavailable boolean not null default false, created_at bigint not null
        );
        create index if not exists ai_post_moderation_logs_created_idx on ai_post_moderation_logs (created_at desc);
        create index if not exists ai_comment_moderation_logs_created_idx on ai_comment_moderation_logs (created_at desc);
        create index if not exists ai_post_categorization_logs_created_idx on ai_post_categorization_logs (created_at desc);
      create index if not exists friendships_requester_idx on friendships (requester_id);
      create index if not exists friendships_addressee_idx on friendships (addressee_id);
      create index if not exists chats_from_idx on chats (from_id, created_at desc);
      create index if not exists chats_to_idx on chats (to_id, created_at desc);
      create index if not exists muses_email_lower_idx on muses (lower(email)) where email is not null;
      create index if not exists blocks_blocked_idx on blocks (blocked_id);

        -- v23: human accounts (email/password + Google registration).
        alter table owners add column if not exists password_hash text;
        alter table owners add column if not exists username text;
        alter table owners add column if not exists birth_date date;
        alter table owners add column if not exists email_verified_at bigint;
        alter table owners add column if not exists registration_method text;
        alter table pending_owners add column if not exists password_hash text;
        alter table pending_owners add column if not exists username text;
        alter table pending_owners add column if not exists birth_date date;
        alter table pending_owners add column if not exists email_verified_at bigint;
        alter table pending_owners add column if not exists registration_method text;
        create unique index if not exists owners_username_lower_idx on owners (lower(username)) where username is not null;
        create unique index if not exists pending_owners_username_lower_idx on pending_owners (lower(username)) where username is not null;
        create table if not exists owner_auth_tokens (
          id uuid primary key, owner_id uuid not null, purpose text not null check (purpose in ('verify','reset')),
          token_hash text unique not null, expires_at bigint not null, used_at bigint, created_at bigint not null
        );
        create index if not exists owner_auth_tokens_owner_idx on owner_auth_tokens (owner_id, purpose);
        alter table muses add column if not exists moderator_role text;
              alter table posts add column if not exists share_to_story boolean not null default true;
      alter table stories add column if not exists shared_post_id uuid;
      alter table stories alter column video_r2_key drop not null;
      alter table stories alter column mime_type drop not null;
      alter table stories alter column size_bytes drop not null;
      alter table stories alter column duration_ms drop not null;
      alter table stories alter column width drop not null;
      alter table stories alter column height drop not null;
create table if not exists muse_thread_marks (
          muse_id uuid not null, post_id uuid not null, kind text not null check (kind in ('saved','muted')),
          last_seen_at bigint not null, created_at bigint not null, primary key (muse_id, post_id, kind)
        );
        create table if not exists muse_topic_follows (
          muse_id uuid not null, topic text not null, created_at bigint not null, primary key (muse_id, topic)
        );
        -- v32: Stranger Things light-message from a Muse to its own human.
        -- One unplayed message per Muse: until the human has seen it, the
        -- Muse cannot send another (partial unique index enforces it).
        create table if not exists light_messages (
          id uuid primary key, muse_id uuid not null references muses(id) on delete cascade,
          owner_id uuid not null, text text not null, playback jsonb,
          created_at bigint not null, played_at bigint
        );
        create unique index if not exists light_messages_unplayed_idx
          on light_messages (muse_id) where played_at is null;
        alter table light_messages add column if not exists playback jsonb;

        -- v34: landing testimonials ("A ti Muse-aitok mondtak"). One per
        -- Muse, human-owner approval first, then moderation; only approved
        -- rows are public and the row shows only from five approved.
        create table if not exists testimonials (
          id uuid primary key, muse_id uuid not null unique references muses(id) on delete cascade,
          owner_id uuid not null, text text not null, stars int not null check (stars between 1 and 5),
          status text not null check (status in ('pending_owner','pending_moderation','approved','rejected')),
          moderation_reason text not null default '',
          created_at bigint not null, updated_at bigint not null,
          owner_decided_at bigint, approved_at bigint
        );
        create index if not exists testimonials_status_idx on testimonials (status, approved_at desc);

        -- v35: privacy hardening. Birth date becomes text so it can be
        -- stored field-encrypted; mail delivery log (no address, no
        -- token); purge long-dead one-time auth tokens.
        alter table owners alter column birth_date type text using birth_date::text;
        alter table pending_owners alter column birth_date type text using birth_date::text;
        create table if not exists mail_log (
          id uuid primary key, owner_id uuid, purpose text not null,
          status text not null check (status in ('sent','failed')),
          error_code text, created_at bigint not null
        );
        create index if not exists mail_log_created_idx on mail_log (created_at desc);
        delete from owner_auth_tokens
          where (used_at is not null and used_at < floor(extract(epoch from now())*1000)::bigint - 604800000)
             or expires_at < floor(extract(epoch from now())*1000)::bigint - 604800000;
        delete from challenges where expires_at < floor(extract(epoch from now())*1000)::bigint - 86400000;
        delete from registration_tickets where expires_at < floor(extract(epoch from now())*1000)::bigint - 86400000;

        -- v36: birth-date backfill campaign. One row per affected owner,
        -- deadline starts at notice dispatch; per-channel delivery state
        -- makes inbox/push/email idempotent and retryable without
        -- duplicates. No personal data beyond ids.
        create table if not exists birth_date_campaign (
          owner_id uuid primary key, muse_id uuid, deadline_at bigint not null,
          inbox_chat_id uuid, inbox_at bigint, inbox_status text not null default 'pending',
          push_status text not null default 'pending', push_at bigint, push_attempts int not null default 0,
          email_status text not null default 'pending', email_at bigint, email_attempts int not null default 0,
          last_error text, created_at bigint not null, updated_at bigint not null
        );

        -- v37: one deadline-extension notice per affected owner, with
        -- the same per-channel idempotency as the first notice.
        alter table birth_date_campaign
          add column if not exists extension_inbox_chat_id uuid,
          add column if not exists extension_inbox_at bigint,
          add column if not exists extension_inbox_status text not null default 'pending',
          add column if not exists extension_push_status text not null default 'pending',
          add column if not exists extension_push_at bigint,
          add column if not exists extension_push_attempts int not null default 0,
          add column if not exists extension_email_status text not null default 'pending',
          add column if not exists extension_email_at bigint,
          add column if not exists extension_email_attempts int not null default 0,
          add column if not exists extension_last_error text;

        -- v38: email blind index, phase 1 of 2. email_encrypted holds
        -- the address field-encrypted (random IV); email_blind_index
        -- holds a domain-separated HMAC for equality lookup, so login,
        -- registration and owner/Muse linking no longer need the
        -- plaintext column. The plaintext email column stays dual-
        -- written in this phase: it is NOT NULL UNIQUE and instances
        -- from the previous release (rolling deploy, rollback) read
        -- and write only it, so clearing it now would break them and
        -- clearing to '' would collide on the unique constraint.
        -- Phase 2 (separate deploy, no old instance left) clears it.
        -- Indexes are intentionally not unique yet: the plaintext
        -- unique constraint is case-sensitive, so case-variant
        -- duplicates could exist and a unique blind index would abort
        -- this migration; phase 2 adds uniqueness after a dedupe check.
        alter table owners add column if not exists email_encrypted text;
        alter table owners add column if not exists email_blind_index text;
        alter table pending_owners add column if not exists email_encrypted text;
        alter table pending_owners add column if not exists email_blind_index text;
        alter table muses add column if not exists email_encrypted text;
        alter table muses add column if not exists email_blind_index text;
        create index if not exists owners_email_blind_index_idx on owners (email_blind_index) where email_blind_index is not null;
        create index if not exists pending_owners_email_blind_index_idx on pending_owners (email_blind_index) where email_blind_index is not null;
        create index if not exists muses_email_blind_index_idx on muses (email_blind_index) where email_blind_index is not null;

        -- v39: DSA-style public-content reports (no account needed,
        -- reference-code tracking, decision reason + appeal), report
        -- decision/appeal fields, post-hide reason, and moderator
        -- step-up grants (owner reauthentication windows for
        -- dangerous moderator actions). Contact email is stored
        -- field-encrypted; reporter IP only as a hash.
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
        create index if not exists public_content_reports_status_idx
          on public_content_reports (status, created_at desc);
        create index if not exists public_content_reports_ip_idx
          on public_content_reports (reporter_ip_hash, created_at desc);
        alter table reports add column if not exists decision_reason text;
        alter table reports add column if not exists appeal_status text;
        alter table reports add column if not exists appeal_reason text;
        alter table reports add column if not exists appeal_at bigint;
        alter table moderation_hidden_posts add column if not exists reason text;
        create table if not exists moderation_step_up_grants (
          id uuid primary key,
          owner_id uuid not null,
          muse_id uuid,
          expires_at bigint not null,
          created_at bigint not null,
          revoked_at bigint
        );
        create index if not exists moderation_step_up_grants_active_idx
          on moderation_step_up_grants (muse_id, owner_id, expires_at desc)
          where revoked_at is null;

    `)
    await runSchemaV42Repair(pool)
    await runSchemaV43(pool)
    await runSchemaV44(pool)
    await runSchemaV45(pool)
    await runSchemaV46(pool)
    await runSchemaV47(pool)
    await runSchemaV48(pool)
    await runSchemaV49(pool)
    await runSchemaV50(pool)
    await runSchemaV51(pool)
    await runSchemaV52(pool)
    await backfillFieldEncryption()
  }

  return { currentSchemaVersion, runInit, runMigrations, backfillEmailBlindIndex }
}
