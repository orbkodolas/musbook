// Upgrade path for databases already at schema v13..v40. One query,
// exactly as it ran inline before the split: multi-statement simple
// queries are atomic in Postgres, so this stays a single query.
export const LEGACY_UPGRADE_SQL = `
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
      `

export async function runLegacyUpgrade(pool) {
  await pool.query(LEGACY_UPGRADE_SQL)
}
