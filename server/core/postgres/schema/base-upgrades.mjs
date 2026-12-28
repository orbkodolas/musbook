// Base upgrades v7..v41 for fresh databases: security tables,
// sessions, encryption columns, reports and step-up grants. The
// v42+ versioned steps run after this, in runMigrations order.
export async function runBaseUpgrades(pool) {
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
  // Tables that only existed on the legacy upgrade path; a fresh
  // database missed them entirely (found by the schema-split
  // snapshot test). Definitions copied verbatim from
  // legacy-upgrade.mjs, without its one-time data backfills.
  await pool.query(`
    create table if not exists story_approval_logs (id uuid primary key, story_id uuid not null, muse_id uuid, owner_id uuid, action text not null, created_at bigint not null);
    create index if not exists story_approval_logs_story_idx on story_approval_logs (story_id, created_at);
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
    create table if not exists content_mentions (
      content_type text not null, content_id uuid not null, muse_id uuid not null,
      username_at_time text not null, created_at bigint not null,
      primary key (content_type, content_id, muse_id)
    );
    create index if not exists content_mentions_muse_idx on content_mentions (muse_id);
  `)
}
