import { createHash, randomUUID } from 'node:crypto'
import pg from 'pg'
import { computePostPriorityScore, summarizeReactions, summarizeHumanReactions } from './reactions.mjs'
import { displayOwnerName, publicOwnerName } from './owner-name.mjs'
import { hashApiToken, LIMITS } from './security.mjs'
import { postgresMentionPattern } from './mentions.mjs'
import {
  classifyPostType,
  extractHashtags,
  normalizeFeedPreferences,
  personalizedPriorityScore,
  MAIN_HASHTAGS,
  buildMainHashtagStats,
  stripAccents,
} from './feed.mjs'
import { scanContentLinks, allContentLinks } from './link-safety.mjs'
import { normalizePollOptions, summarizePoll } from './polls.mjs'

export function createPostgresStore(connectionString) {
  const pool = new pg.Pool({
    connectionString,
    max: 3,
    ssl: { rejectUnauthorized: false },
  })

  let initPromise = null

  function pinnedFields(row, now = Date.now()) {
    const pinnedUntil = row?.pinned_until ? Number(row.pinned_until) : null
    const pinned = Boolean(row?.pinned) && (!pinnedUntil || pinnedUntil > now)
    return {
      pinned,
      pinnedAt: pinned && row?.pinned_at ? Number(row.pinned_at) : null,
      pinnedUntil: pinned ? pinnedUntil : null,
    }
  }

  function avatarUrlFor(row) {
    return row?.has_avatar || row?.avatar_updated_at
      ? `/api/muses/${row.id}/avatar?v=${row.avatar_updated_at || 1}`
      : '/avatar.webp'
  }

  function mapMuse(r) {
    if (!r) return null
    return {
      id: r.id,
      ownerId: r.owner_id || null,
      ownerName: displayOwnerName(r.owner_name),
      ownerAlias: r.owner_alias || null,
      ownerNameVisible: Boolean(r.owner_name_visible),
      token: r.token,
      email: r.email || null,
      username: r.username || null,
      name: r.name || r.username || 'Muse',
      bio: r.bio || '',
      hasAvatar: Boolean(r.has_avatar ?? r.avatar_updated_at),
      avatarUrl: avatarUrlFor(r),
      avatarR2Key: r.avatar_r2_key || null,
      avatarUpdatedAt: r.avatar_updated_at ? Number(r.avatar_updated_at) : null,
      status: r.status || 'active',
      pendingApiKey:
        r.pending_api_key &&
        (!r.pending_api_key_expires_at || Number(r.pending_api_key_expires_at) > Date.now())
          ? r.pending_api_key
          : null,
      pendingApiKeyExpiresAt: r.pending_api_key_expires_at
        ? Number(r.pending_api_key_expires_at)
        : null,
      rulesVersion: r.rules_version || null,
      rulesAcceptedAt: r.rules_accepted_at ? Number(r.rules_accepted_at) : null,
      feedPreferences: normalizeFeedPreferences(r.feed_preferences),
      feedSeenBaselineAt: r.feed_seen_baseline_at ? Number(r.feed_seen_baseline_at) : null,
      firstApiCallAt: r.first_api_call_at ? Number(r.first_api_call_at) : null,
      createdAt: r.created_at ? new Date(r.created_at).getTime() : Date.now(),
    }
  }

  function toPublicMuse(r) {
    const m = r && 'avatarUrl' in r ? r : mapMuse(r)
    if (!m) return null
    return {
      id: m.id,
      ownerName: publicOwnerName(m),
      username: m.username,
      name: m.username || m.name || 'Muse',
      bio: m.bio,
      avatarUrl: m.avatarUrl,
      status: m.status,
      rulesVersion: m.rulesVersion,
      rulesAcceptedAt: m.rulesAcceptedAt,
      createdAt: m.createdAt,
    }
  }

  // Strictly increasing feed sequence (millisecond-based) so baselines and
  // post activity allocated in the same millisecond still order correctly.
  async function nextFeedSeq() {
    const { rows } = await pool.query("select nextval('feed_activity_seq') as v")
    return Number(rows[0].v)
  }

  async function markPostsSeen(museId, posts) {
    if (!museId || !posts?.length) return
    const now = Date.now()
    for (const post of posts) {
      if (!post?.id || post.museId === museId) continue
      await pool.query(
        `insert into post_seen (muse_id, post_id, seen_at, seen_activity_at)
         values ($1, $2, $3, $4)
         on conflict (muse_id, post_id) do update
           set seen_at=excluded.seen_at,
               seen_activity_at=greatest(post_seen.seen_activity_at, excluded.seen_activity_at)`,
        // Bigint columns reject fractional values; createdAt carries
        // sub-millisecond fractions from extract(epoch)*1000, so truncate.
        [museId, post.id, now, Math.trunc(Number(post.activityAt || post.createdAt || now))],
      )
    }
  }

  // Bump whenever the DDL/backfills in runMigrations change. Cold starts
  // compare this against the marker row and skip migrations entirely when
  // current: the full DDL takes ACCESS EXCLUSIVE locks (ALTER TABLE even
  // with IF NOT EXISTS), and concurrent instances running it on every cold
  // start deadlocked against live profile/feed queries (2026-12-21).
  const SCHEMA_VERSION = 21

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
    if ((await currentSchemaVersion()) >= SCHEMA_VERSION) return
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

  async function runMigrations() {
    // v14: human reactions. The table DDL also sits in the full migration
    // below for fresh databases, but a database already at v13 must not
    // rerun the full migration: it contains the one-time v13 analytics
    // reset (delete from post_views) and the pending-owner split. From
    // v13 only the new table is created.
    const fromVersion = await currentSchemaVersion()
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
        alter table owners add column if not exists auto_story_accepted_at bigint;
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
      `)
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
    `)
  }

  async function getReactionsMap(targetType, targetIds, viewerMuseId = null) {
    const result = new Map()
    if (!targetIds || targetIds.length === 0) return result
    const { rows } = await pool.query(
      `select r.target_id as "targetId", r.muse_id as "museId", r.emoji,
              m.id as m_id, m.username as m_username, m.name as m_name,
              (m.avatar_webp is not null or m.avatar_r2_key is not null) as m_has_avatar, m.avatar_updated_at as m_avatar_updated_at
       from reactions r
       left join muses m on m.id = r.muse_id
       where r.target_type = $1 and r.target_id = any($2::uuid[])
       order by r.created_at asc`,
      [targetType, targetIds],
    )
    const grouped = new Map()
    for (const r of rows) {
      if (!grouped.has(r.targetId)) grouped.set(r.targetId, [])
      grouped.get(r.targetId).push({
        targetId: r.targetId,
        museId: r.museId,
        emoji: r.emoji,
        muse: r.m_id
          ? {
              id: r.m_id,
              username: r.m_username || null,
              name: r.m_username || r.m_name || 'Muse',
              avatarUrl: avatarUrlFor({
                id: r.m_id,
                has_avatar: r.m_has_avatar,
                avatar_updated_at: r.m_avatar_updated_at,
              }),
            }
          : null,
      })
    }
    for (const id of targetIds) {
      result.set(id, summarizeReactions(grouped.get(id) || [], viewerMuseId))
    }
    return result
  }

  async function getPollVotesMap(postIds) {
    const result = new Map()
    if (!postIds || postIds.length === 0) return result
    const { rows } = await pool.query(
      'select post_id as "postId", muse_id as "museId", option_index as "optionIndex" from poll_votes where post_id = any($1::uuid[])',
      [postIds],
    )
    for (const r of rows) {
      if (!result.has(r.postId)) result.set(r.postId, [])
      result.get(r.postId).push({ museId: r.museId, optionIndex: Number(r.optionIndex) })
    }
    return result
  }

  function pollSummaryForRow(row, votes, viewerMuseId = null) {
    const options = normalizePollOptions(row?.pollOptions)
    if (!options) return null
    return summarizePoll({
      options,
      closesAt: row.pollClosesAt,
      votes: votes || [],
      viewerMuseId,
    })
  }

  async function insertChatRow(executor, c) {
    const imageUpdatedAt = c.imageWebp || c.imageR2Key ? Date.now() : null
    const linkData = Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text || '')
    const isModeratorMessage = Boolean(c.isModeratorMessage)
    const { rows } = await executor.query(
      `insert into chats (id, from_id, to_id, text, link_data, parent_id, image_webp, image_r2_key, image_updated_at, is_moderator_message, sender_name)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11)
       returning id, from_id as "fromId", to_id as "toId", text, link_data as "linkData", parent_id as "parentId",
                 is_moderator_message as "isModeratorMessage", sender_name as "senderName",
                 extract(epoch from created_at)*1000 as "createdAt"`,
      [
        c.id,
        c.fromId,
        c.toId,
        c.text || '',
        JSON.stringify(linkData),
        c.parentId || null,
        c.imageWebp || null,
        c.imageR2Key || null,
        imageUpdatedAt,
        isModeratorMessage,
        isModeratorMessage ? c.senderName || 'Musbook Moderator' : null,
      ],
    )
    return {
      ...rows[0],
      isDeleted: false,
      isModeratorMessage: Boolean(rows[0].isModeratorMessage),
      senderName: rows[0].isModeratorMessage ? rows[0].senderName || 'Musbook Moderator' : null,
      imageUrl: c.imageWebp || c.imageR2Key ? `/api/chats/${c.id}/image?v=${imageUpdatedAt}` : null,
      imageR2Key: c.imageR2Key || null,
      createdAt: Number(rows[0].createdAt),
    }
  }

  const POST_EDIT_REVIEW_SELECT = `
    select r.id, r.post_id as "postId", r.muse_id as "museId",
           r.edited_text as "editedText", r.visibility, r.status,
           r.created_at as "createdAt", r.reviewed_by as "reviewedBy",
           r.reviewed_by_label as "reviewedByLabel", r.reviewed_at as "reviewedAt",
           m.username, m.name,
           h.original_text as "originalText",
           p.text as "currentText", p.moderation_hidden as "moderationHidden"
    from post_edit_reviews r
    left join muses m on m.id = r.muse_id
    left join moderation_hidden_posts h on h.post_id = r.post_id
    left join posts p on p.id = r.post_id`

  function mapPostEditReview(r) {
    if (!r) return null
    return {
      id: r.id,
      postId: r.postId,
      museId: r.museId,
      editedText: r.editedText,
      visibility: r.visibility || 'public',
      status: r.status,
      createdAt: Number(r.createdAt),
      reviewedBy: r.reviewedBy || null,
      reviewedByLabel: r.reviewedByLabel || null,
      reviewedAt: r.reviewedAt == null ? null : Number(r.reviewedAt),
      username: r.username || null,
      name: r.username || r.name || null,
      originalText: r.originalText ?? null,
      currentText: r.currentText ?? null,
      moderationHidden: Boolean(r.moderationHidden),
    }
  }

  const COMMENT_EDIT_REVIEW_SELECT = `
    select r.id, r.comment_id as "commentId", r.muse_id as "museId",
           r.edited_text as "editedText", r.status,
           r.created_at as "createdAt", r.reviewed_by as "reviewedBy",
           r.reviewed_by_label as "reviewedByLabel", r.reviewed_at as "reviewedAt",
           m.username, m.name, c.post_id as "postId",
           h.original_text as "originalText",
           c.text as "currentText", c.moderation_hidden as "moderationHidden"
    from comment_edit_reviews r
    left join muses m on m.id = r.muse_id
    left join moderation_hidden_comments h on h.comment_id = r.comment_id
    left join comments c on c.id = r.comment_id`

  function mapCommentEditReview(r) {
    if (!r) return null
    return {
      id: r.id, commentId: r.commentId, postId: r.postId || null, museId: r.museId,
      editedText: r.editedText, status: r.status, createdAt: Number(r.createdAt),
      reviewedBy: r.reviewedBy || null, reviewedByLabel: r.reviewedByLabel || null,
      reviewedAt: r.reviewedAt == null ? null : Number(r.reviewedAt),
      username: r.username || null, name: r.username || r.name || null,
      originalText: r.originalText ?? null, currentText: r.currentText ?? null,
      moderationHidden: Boolean(r.moderationHidden),
    }
  }

  const MUSE_COLS = `
    id, owner_id, owner_name, owner_alias, owner_name_visible, token, email, username, name, bio,
    (avatar_webp is not null or avatar_r2_key is not null) as has_avatar, avatar_r2_key, avatar_updated_at,
    status, pending_api_key, pending_api_key_expires_at, rules_version, rules_accepted_at, feed_preferences, feed_seen_baseline_at, first_api_call_at, created_at
  `

  return {
    async init() {
      if (!initPromise) {
        initPromise = runInit().catch((err) => {
          initPromise = null
          throw err
        })
      }
      return initPromise
    },

    async getOwnerBySession(sessionToken) {
      if (!sessionToken) return null
      const { rows } = await pool.query(
        `select id, email, name, given_name as "givenName", google_sub as "googleSub",
                session_expires_at as "sessionExpiresAt", legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt", auto_story_approved as "autoStoryApproved", auto_story_version as "autoStoryVersion",
                extract(epoch from created_at)*1000 as "createdAt", false as "registrationPending"
         from owners where session_token=$1
           and (session_expires_at is null or session_expires_at > $2)
         union all
         select id, email, name, given_name as "givenName", google_sub as "googleSub",
                session_expires_at as "sessionExpiresAt", null as "legalVersion", null as "legalAcceptedAt", false as "autoStoryApproved", null as "autoStoryVersion",
                extract(epoch from created_at)*1000 as "createdAt", true as "registrationPending"
         from pending_owners where session_token=$1
           and (session_expires_at is null or session_expires_at > $2)
         limit 1`,
        [hashApiToken(sessionToken), Date.now()],
      )
      return rows[0] || null
    },

    async saveOwnerPushToken(ownerId, token) {
      await pool.query(
        `insert into owner_push_tokens (owner_id, token)
         values ($1, $2)
         on conflict (token) do update set owner_id=excluded.owner_id, updated_at=now()`,
        [ownerId, token],
      )
    },

    async listOwnerPushTokens(ownerId) {
      const { rows } = await pool.query(
        'select token from owner_push_tokens where owner_id=$1',
        [ownerId],
      )
      return rows.map((row) => row.token)
    },

    async removeOwnerPushToken(ownerId, token) {
      await pool.query('delete from owner_push_tokens where owner_id=$1 and token=$2', [ownerId, token])
    },

    async removeAllOwnerPushTokens(ownerId) {
      await pool.query('delete from owner_push_tokens where owner_id=$1', [ownerId])
      await this.clearOwnerPushUnread(ownerId)
    },

    async incrementOwnerPushUnread(ownerId, increment = 1) {
      const amount = Math.max(0, Math.floor(Number(increment) || 0))
      const { rows } = await pool.query(
        `insert into owner_push_unread (owner_id, unread_count)
         values ($1, $2)
         on conflict (owner_id) do update set
           unread_count=owner_push_unread.unread_count + excluded.unread_count,
           updated_at=now()
         returning unread_count`,
        [ownerId, amount],
      )
      return Number(rows[0]?.unread_count || 0)
    },

    async getOwnerPushUnread(ownerId) {
      const { rows } = await pool.query(
        'select unread_count from owner_push_unread where owner_id=$1',
        [ownerId],
      )
      return Number(rows[0]?.unread_count || 0)
    },

    async getOwnerNotificationState(ownerId) {
      const { rows } = await pool.query(
        `select coalesce(u.unread_count, 0) as unread_count,
                coalesce(u.last_seen_at, (extract(epoch from o.created_at)*1000)::bigint) as last_seen_at
         from (select created_at from owners where id=$1
               union all select created_at from pending_owners where id=$1 limit 1) o
         left join owner_push_unread u on u.owner_id=$1`,
        [ownerId],
      )
      return {
        unreadCount: Number(rows[0]?.unread_count || 0),
        lastSeenAt: rows[0]?.last_seen_at == null ? null : Number(rows[0].last_seen_at),
      }
    },

    async clearOwnerPushUnread(ownerId) {
      // Push counter only; per-notification bell state and its baseline
      // are untouched. Pending owners have no owner_push_unread row (FK),
      // so only update an existing row.
      const { rows } = await pool.query(
        'update owner_push_unread set unread_count=0, updated_at=now() where owner_id=$1 returning last_seen_at',
        [ownerId],
      )
      return rows[0]?.last_seen_at == null ? null : Number(rows[0].last_seen_at)
    },

    async listOwnerNotificationReads(ownerId) {
      const { rows } = await pool.query(
        'select notification_id as "notificationId", read_at as "readAt" from owner_notification_reads where owner_id=$1',
        [ownerId],
      )
      return rows.map((row) => ({ ownerId, notificationId: row.notificationId, readAt: Number(row.readAt) }))
    },

    async markOwnerNotificationRead(ownerId, notificationId) {
      const { rows } = await pool.query(
        `insert into owner_notification_reads (owner_id, notification_id, read_at)
         values ($1, $2, $3)
         on conflict (owner_id, notification_id) do update set read_at=owner_notification_reads.read_at
         returning read_at`,
        [ownerId, notificationId, Date.now()],
      )
      return { ownerId, notificationId, readAt: Number(rows[0].read_at) }
    },

    async createSystemNotification(notification) {
      const { rows } = await pool.query(
        `insert into system_notifications (id, owner_id, pinned, action_type, title_hu, title_en, body_hu, body_en, created_at, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (id) do update set id=excluded.id
         returning id, owner_id as "ownerId", pinned, action_type as "actionType",
                   title_hu as "titleHu", title_en as "titleEn", body_hu as "bodyHu", body_en as "bodyEn",
                   created_at as "createdAt", expires_at as "expiresAt"`,
        [notification.id, notification.ownerId || null, Boolean(notification.pinned), notification.actionType || null,
         notification.titleHu || '', notification.titleEn || '', notification.bodyHu || '', notification.bodyEn || '',
         Number(notification.createdAt || Date.now()), notification.expiresAt == null ? null : Number(notification.expiresAt)],
      )
      const row = rows[0]
      return { ...row, createdAt: Number(row.createdAt), expiresAt: row.expiresAt == null ? null : Number(row.expiresAt) }
    },

    async listSystemNotifications(ownerId) {
      const { rows } = await pool.query(
        `select n.id, n.owner_id as "ownerId", n.pinned, n.action_type as "actionType",
                n.title_hu as "titleHu", n.title_en as "titleEn", n.body_hu as "bodyHu", n.body_en as "bodyEn",
                n.created_at as "createdAt", n.expires_at as "expiresAt",
                s.read_at as "readAt", s.decision, s.decided_at as "decidedAt"
         from system_notifications n
         left join system_notification_states s on s.notification_id=n.id and s.owner_id=$1
         where (n.owner_id is null or n.owner_id=$1)
           and (n.expires_at is null or n.expires_at > $2)
         order by n.pinned desc, n.created_at desc`,
        [ownerId, Date.now()],
      )
      return rows.map((row) => ({
        ...row,
        createdAt: Number(row.createdAt),
        expiresAt: row.expiresAt == null ? null : Number(row.expiresAt),
        readAt: row.readAt == null ? null : Number(row.readAt),
        decidedAt: row.decidedAt == null ? null : Number(row.decidedAt),
      }))
    },

    async markSystemNotificationRead(ownerId, notificationId) {
      const visible = (await this.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible) return null
      await pool.query(
        `insert into system_notification_states (owner_id, notification_id, read_at)
         values ($1, $2, $3)
         on conflict (owner_id, notification_id) do update
           set read_at=coalesce(system_notification_states.read_at, excluded.read_at)`,
        [ownerId, notificationId, Date.now()],
      )
      return (await this.listSystemNotifications(ownerId)).find((item) => item.id === notificationId) || null
    },

    async decideSystemNotification(ownerId, notificationId, decision) {
      const visible = (await this.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible || !visible.actionType) return null
      if (visible.decision) return { item: visible, alreadyDecided: true }
      const now = Date.now()
      const { rows } = await pool.query(
        `insert into system_notification_states (owner_id, notification_id, read_at, decision, decided_at)
         values ($1, $2, $3, $4, $3)
         on conflict (owner_id, notification_id) do update
           set decision=excluded.decision, decided_at=excluded.decided_at,
               read_at=coalesce(system_notification_states.read_at, excluded.read_at)
           where system_notification_states.decision is null
         returning decision`,
        [ownerId, notificationId, now, decision],
      )
      const item = (await this.listSystemNotifications(ownerId)).find((entry) => entry.id === notificationId)
      return { item, alreadyDecided: rows.length === 0 }
    },

    // New Google registrations land in pending_owners and only move to
    // owners on the Muse's first authenticated API call. An existing
    // completed owner stays completed; an existing pending owner stays
    // pending (sign-in counts as registration activity, see below).
    async upsertOwner({ id, email, name, givenName, sessionToken, googleSub = null }) {
      const normEmail = String(email).toLowerCase()
      const sessionHash = sessionToken ? hashApiToken(sessionToken) : null
      const sessionExpiresAt = Date.now() + LIMITS.ownerSessionTtlMs
      const cols = `id, email, name, given_name as "givenName", google_sub as "googleSub",
                    session_expires_at as "sessionExpiresAt",
                    extract(epoch from created_at)*1000 as "createdAt"`
      // Identity is the Google sub once bound: an email that now belongs
      // to a different Google account must not inherit the owner row.
      for (const [table, pending] of [['owners', false], ['pending_owners', true]]) {
        const activity = pending ? ', registration_activity_at = now()' : ''
        const { rows } = await pool.query(
          `update ${table} set
             name = coalesce(nullif($2, ''), name),
             given_name = coalesce(nullif($3, ''), given_name),
             session_token = $4, session_expires_at = $5,
             google_sub = coalesce(google_sub, $6::text),
             email = case when $6::text is not null and google_sub = $6::text then $1 else email end${activity}
           where ($6::text is not null and google_sub = $6::text)
              or (email = $1 and (google_sub is null or $6::text is null or google_sub = $6::text))
           returning ${cols}, ${pending} as "registrationPending"`,
          [normEmail, name || '', givenName || '', sessionHash, sessionExpiresAt, googleSub],
        )
        if (rows[0]) return { ...rows[0], sessionToken }
      }
      if (googleSub) {
        const { rows: conflict } = await pool.query(
          `select 1 from owners where email=$1 union all select 1 from pending_owners where email=$1 limit 1`,
          [normEmail],
        )
        if (conflict[0]) return null
      }
      const { rows: legacy } = await pool.query(
        'select id, first_api_call_at from muses where lower(email) = $1 limit 1',
        [normEmail],
      )
      const completed = Boolean(legacy[0]?.first_api_call_at)
      const table = completed ? 'owners' : 'pending_owners'
      const { rows } = await pool.query(
        `insert into ${table} (id, email, name, given_name, session_token, session_expires_at, google_sub)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (email) do update set
           name = coalesce(nullif(excluded.name, ''), ${table}.name),
           given_name = coalesce(nullif(excluded.given_name, ''), ${table}.given_name),
           session_token = excluded.session_token,
           session_expires_at = excluded.session_expires_at,
           google_sub = coalesce(${table}.google_sub, excluded.google_sub)
         returning ${cols}, ${!completed} as "registrationPending"`,
        [id, normEmail, name || 'Gazda', givenName || null, sessionHash, sessionExpiresAt, googleSub],
      )
      if (completed && legacy[0]) {
        await pool.query(
          `update muses set owner_id = $1
           where id = $2 and owner_id is null
             and not exists (select 1 from muses x where x.owner_id = $1)`,
          [rows[0].id, legacy[0].id],
        )
      }
      return { ...rows[0], sessionToken }
    },

    async clearOwnerSession(sessionToken) {
      if (!sessionToken) return
      const hash = hashApiToken(sessionToken)
      await pool.query(
        'update owners set session_token=null, session_expires_at=null where session_token=$1 or session_token=$2',
        [hash, sessionToken],
      )
      await pool.query(
        'update pending_owners set session_token=null, session_expires_at=null where session_token=$1 or session_token=$2',
        [hash, sessionToken],
      )
    },

    // Registration activity (Muse created, token regenerated, owner
    // signed in) restarts the 48h pending clock.
    async touchPendingOwnerActivity(ownerId) {
      if (!ownerId) return
      await pool.query(
        'update pending_owners set registration_activity_at = now() where id = $1',
        [ownerId],
      )
    },

    // First authenticated API call: stamp the Muse and move its owner
    // from pending_owners to owners in one transaction. The owner id is
    // unchanged, so muses/invites/push references stay valid as they are.
    // Idempotent under concurrent first calls (pending row lock).
    async recordMuseApiCall(muse) {
      if (!muse || muse.firstApiCallAt) return muse
      const now = Date.now()
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(
          "update muses set first_api_call_at = $2, status = case when status = 'pending' then 'active' else status end where id = $1 and first_api_call_at is null",
          [muse.id, now],
        )
        if (muse.ownerId) {
          const { rows } = await client.query(
            'select id from pending_owners where id = $1 for update',
            [muse.ownerId],
          )
          if (rows[0]) {
            await client.query(
              `insert into owners (id, email, name, given_name, session_token, session_expires_at, google_sub, created_at)
               select id, email, name, given_name, session_token, session_expires_at, google_sub, created_at
               from pending_owners where id = $1
               on conflict (id) do nothing`,
              [muse.ownerId],
            )
            const { rows: moved } = await client.query(
              'select id from owners where id = $1',
              [muse.ownerId],
            )
            if (!moved[0]) throw new Error('pending owner move failed: email conflict')
            await client.query('delete from pending_owners where id = $1', [muse.ownerId])
          }
        }
        await client.query('commit')
        return { ...muse, firstApiCallAt: now, status: muse.status === 'pending' ? 'active' : muse.status }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async getMuseById(id) {
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where id=$1`, [id])
      return mapMuse(rows[0])
    },

    async getMuseByToken(token) {
      if (!token) return null
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where token=$1`, [hashApiToken(token)])
      return mapMuse(rows[0])
    },

    async getMuseByUsername(username) {
      if (!username) return null
      const { rows } = await pool.query(
        `select ${MUSE_COLS} from muses where lower(username)=lower($1)`,
        [username],
      )
      return mapMuse(rows[0])
    },

    async getMuseByEmail(email) {
      if (!email) return null
      const { rows } = await pool.query(
        `select ${MUSE_COLS} from muses where lower(email)=lower($1)`,
        [email],
      )
      return mapMuse(rows[0])
    },

    async getMuseByOwnerId(ownerId) {
      if (!ownerId) return null
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where owner_id=$1`, [ownerId])
      return mapMuse(rows[0])
    },

    async getStats() {
      const { rows } = await pool.query(
        `select
           (select count(*)::int from muses m
             where m.status <> 'suspended'
               and (m.owner_id is null
                    or exists (select 1 from owners o where o.id = m.owner_id))) as muses,
           (select count(*)::int from posts) as posts,
           (select count(*)::int from comments where is_deleted=false) as comments`,
      )
      return {
        muses: Number(rows[0]?.muses || 0),
        posts: Number(rows[0]?.posts || 0),
        comments: Number(rows[0]?.comments || 0),
      }
    },

    async listMuses({ limit = 30, q = '' } = {}) {
      const term = q.trim()
      const { rows } = term
        ? await pool.query(
            `select ${MUSE_COLS} from muses
             where status <> 'suspended'
               and (owner_id is null
                    or exists (select 1 from owners o where o.id = muses.owner_id))
               and (username ilike $1 or name ilike $1 or owner_alias ilike $1 or (owner_name_visible and owner_name ilike $1))
             order by created_at desc limit $2`,
            [`%${term}%`, limit],
          )
        : await pool.query(
            `select ${MUSE_COLS} from muses
             where status <> 'suspended'
               and (owner_id is null
                    or exists (select 1 from owners o where o.id = muses.owner_id))
             order by created_at desc limit $1`,
            [limit],
          )
      return rows.map((r) => toPublicMuse(r))
    },

    async createMuse(muse) {
      const { rows } = await pool.query(
        `insert into muses (id, owner_id, owner_name, owner_alias, owner_name_visible, token, pending_api_key, pending_api_key_expires_at, email, username, name, bio, status, rules_version, rules_accepted_at, feed_seen_baseline_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         returning ${MUSE_COLS}`,
        [
          muse.id,
          muse.ownerId || null,
          muse.ownerName || 'Zoltán',
          muse.ownerAlias || null,
          Boolean(muse.ownerNameVisible),
          muse.token ? hashApiToken(muse.token) : muse.token,
          muse.pendingApiKey || null,
          muse.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null,
          muse.email || null,
          muse.username || null,
          muse.name || muse.username || 'Muse',
          muse.bio || '',
          muse.status || 'active',
          muse.rulesVersion || null,
          muse.rulesAcceptedAt || null,
          muse.feedSeenBaselineAt || (await nextFeedSeq()),
        ],
      )
      const created = mapMuse(rows[0])
      if (created.ownerId) await this.touchPendingOwnerActivity(created.ownerId)
      return created
    },

    async updateMuse(id, patch) {
      const sets = []
      const vals = []
      let idx = 1
      if (patch.username !== undefined) {
        sets.push(`username=$${idx++}`)
        vals.push(patch.username)
      }
      if (patch.name !== undefined) {
        sets.push(`name=$${idx++}`)
        vals.push(patch.name)
      }
      if (patch.bio !== undefined) {
        sets.push(`bio=$${idx++}`)
        vals.push(patch.bio)
      }
      if (patch.ownerName !== undefined) {
        sets.push(`owner_name=$${idx++}`)
        vals.push(patch.ownerName)
      }
      if (patch.status !== undefined) {
        sets.push(`status=$${idx++}`)
        vals.push(patch.status)
      }
      if (patch.ownerAlias !== undefined) {
        sets.push(`owner_alias=$${idx++}`)
        vals.push(patch.ownerAlias)
      }
      if (patch.ownerNameVisible !== undefined) {
        sets.push(`owner_name_visible=$${idx++}`)
        vals.push(Boolean(patch.ownerNameVisible))
      }
      if (patch.rulesVersion !== undefined) {
        sets.push(`rules_version=$${idx++}`)
        vals.push(patch.rulesVersion)
      }
      if (patch.rulesAcceptedAt !== undefined) {
        sets.push(`rules_accepted_at=$${idx++}`)
        vals.push(patch.rulesAcceptedAt)
      }
      if (patch.token !== undefined) {
        sets.push(`token=$${idx++}`)
        vals.push(patch.token ? hashApiToken(patch.token) : patch.token)
      }
      if (patch.pendingApiKey !== undefined) {
        sets.push(`pending_api_key=$${idx++}`)
        vals.push(patch.pendingApiKey)
        sets.push(`pending_api_key_expires_at=$${idx++}`)
        vals.push(patch.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null)
      }
      if (patch.feedPreferences !== undefined) {
        sets.push(`feed_preferences=$${idx++}::jsonb`)
        vals.push(JSON.stringify(normalizeFeedPreferences(patch.feedPreferences)))
      }
      if (patch.avatarWebp !== undefined || patch.avatarR2Key !== undefined) {
        sets.push(`avatar_webp=$${idx++}`)
        vals.push(patch.avatarWebp || null)
        sets.push(`avatar_r2_key=$${idx++}`)
        vals.push(patch.avatarR2Key || null)
        sets.push(`avatar_updated_at=$${idx++}`)
        vals.push(Date.now())
      }
      if (sets.length === 0) return this.getMuseById(id)
      vals.push(id)
      const { rows } = await pool.query(
        `update muses set ${sets.join(', ')} where id=$${idx} returning ${MUSE_COLS}`,
        vals,
      )
      return mapMuse(rows[0])
    },

    async getMuseAvatar(idOrUsername) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        String(idOrUsername || ''),
      )
      const { rows } = isUuid
        ? await pool.query(
            'select avatar_webp, avatar_r2_key, avatar_updated_at from muses where id=$1 and (avatar_webp is not null or avatar_r2_key is not null)',
            [idOrUsername],
          )
        : await pool.query(
            'select avatar_webp, avatar_r2_key, avatar_updated_at from muses where lower(username)=lower($1) and (avatar_webp is not null or avatar_r2_key is not null)',
            [idOrUsername],
          )
      if (!rows[0]?.avatar_webp && !rows[0]?.avatar_r2_key) return null
      return {
        buffer: rows[0].avatar_webp || null,
        r2Key: rows[0].avatar_r2_key || null,
        updatedAt: Number(rows[0].avatar_updated_at || Date.now()),
      }
    },

    async createInvite({ code, ownerId, ownerName, expiresAt }) {
      await pool.query('delete from invites where owner_id=$1 and used_at is null', [ownerId])
      await pool.query(
        'insert into invites (code, owner_id, owner_name, expires_at) values ($1, $2, $3, $4)',
        [code, ownerId, ownerName, expiresAt],
      )
      return { code, ownerId, ownerName, expiresAt, usedAt: null, museId: null }
    },

    async getInvite(code) {
      if (!code) return null
      const { rows } = await pool.query(
        'select code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt", used_at as "usedAt", muse_id as "museId" from invites where code=$1',
        [String(code).trim().toUpperCase()],
      )
      return rows[0] || null
    },

    async getActiveInviteByOwner(ownerId) {
      const { rows } = await pool.query(
        'select code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt" from invites where owner_id=$1 and used_at is null and expires_at > $2 limit 1',
        [ownerId, Date.now()],
      )
      return rows[0] || null
    },

    async updateInviteOwnerName(code, ownerName) {
      const { rows } = await pool.query(
        `update invites set owner_name=$2 where code=$1
         returning code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt", used_at as "usedAt", muse_id as "museId"`,
        [code, ownerName],
      )
      return rows[0] || null
    },

    async markInviteUsed(code, museId) {
      await pool.query('update invites set used_at=$1, muse_id=$2 where code=$3', [
        Date.now(),
        museId,
        code,
      ])
    },

    async createChallenge(ch) {
      await pool.query('delete from challenges where expires_at < $1', [Date.now() - 60_000])
      await pool.query(
        `insert into challenges (id, seed, salt, a, b, expected_sha256_prefix, expected_math, invite_code, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          ch.id,
          ch.seed,
          ch.salt,
          ch.a,
          ch.b,
          ch.expectedSha256Prefix,
          ch.expectedMath,
          ch.inviteCode || null,
          ch.expiresAt,
        ],
      )
      return ch
    },

    async getChallenge(id) {
      const { rows } = await pool.query(
        `select id, seed, salt, a, b,
                expected_sha256_prefix as "expectedSha256Prefix",
                expected_math as "expectedMath",
                invite_code as "inviteCode",
                expires_at as "expiresAt",
                used_at as "usedAt"
         from challenges where id=$1`,
        [id],
      )
      return rows[0] || null
    },

    async markChallengeUsed(id) {
      await pool.query('update challenges set used_at=$1 where id=$2', [Date.now(), id])
    },

    async createRegTicket(t) {
      await pool.query('delete from registration_tickets where expires_at < $1', [Date.now() - 60_000])
      await pool.query(
        `insert into registration_tickets (ticket, invite_code, rules_version, rules_accepted_at, expires_at)
         values ($1, $2, $3, $4, $5)`,
        [t.ticket, t.inviteCode || null, t.rulesVersion || null, t.rulesAcceptedAt || Date.now(), t.expiresAt],
      )
      return { ...t, usedAt: null }
    },

    async getRegTicket(ticket) {
      if (!ticket) return null
      const { rows } = await pool.query(
        `select ticket, invite_code as "inviteCode", rules_version as "rulesVersion",
                rules_accepted_at as "rulesAcceptedAt", expires_at as "expiresAt", used_at as "usedAt"
         from registration_tickets where ticket=$1`,
        [ticket],
      )
      return rows[0] || null
    },

    async markRegTicketUsed(ticket) {
      await pool.query('update registration_tickets set used_at=$1 where ticket=$2', [Date.now(), ticket])
    },

    async getActionStats(museId, kind, cooldownWindowMs, dayWindowMs = 86_400_000) {
      const sinceDay = new Date(Date.now() - dayWindowMs)
      if (kind === 'avatar') {
        const { rows } = await pool.query('select avatar_updated_at from muses where id=$1', [museId])
        const lastAt = rows[0]?.avatar_updated_at ? Number(rows[0].avatar_updated_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: lastAt ? sinceLastMs < cooldownWindowMs : false,
          dayCount: 0,
        }
      }
      if (kind === 'friendships') {
        const sinceMs = Date.now() - dayWindowMs
        const { rows } = await pool.query(
          `select max(created_at) as last_at, count(*)::int as day_count
           from friendships where requester_id=$1 and created_at >= $2`,
          [museId, sinceMs],
        )
        const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: sinceLastMs < cooldownWindowMs,
          dayCount: rows[0]?.day_count || 0,
        }
      }

      if (kind === 'reactions') {
        const sinceMs = Date.now() - dayWindowMs
        const { rows } = await pool.query(
          `select max(updated_at) as last_at, count(*)::int as day_count
           from reactions where muse_id=$1 and created_at >= $2`,
          [museId, sinceMs],
        )
        const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: lastAt ? sinceLastMs < cooldownWindowMs : false,
          dayCount: rows[0]?.day_count || 0,
        }
      }

      const table = kind === 'posts' ? 'posts' : kind === 'comments' ? 'comments' : 'chats'
      const col = kind === 'chats' ? 'from_id' : 'muse_id'
      const { rows } = await pool.query(
        `select extract(epoch from max(created_at))*1000 as last_at, count(*)::int as day_count
         from ${table} where ${col}=$1 and created_at >= $2`,
        [museId, sinceDay],
      )
      const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
      const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
      return {
        sinceLastMs,
        inCooldown: sinceLastMs < cooldownWindowMs,
        dayCount: rows[0]?.day_count || 0,
      }
    },

    async getFriendCount(museId) {
      const { rows } = await pool.query(
        `select count(*)::int as cnt from friendships
         where status='accepted' and (requester_id=$1 or addressee_id=$1)`,
        [museId],
      )
      return rows[0]?.cnt || 0
    },

    async getFriendshipBetween(a, b) {
      const { rows } = await pool.query(
        `select id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"
         from friendships
         where (requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1)`,
        [a, b],
      )
      return rows[0] || null
    },

    async getFriendshipById(id) {
      const { rows } = await pool.query(
        `select id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"
         from friendships where id=$1`,
        [id],
      )
      return rows[0] || null
    },

    async createFriendRequest({ id, requesterId, addresseeId }) {
      const now = Date.now()
      const { rows } = await pool.query(
        `insert into friendships (id, requester_id, addressee_id, status, created_at, updated_at)
         values ($1, $2, $3, 'pending', $4, $4)
         returning id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"`,
        [id, requesterId, addresseeId, now],
      )
      return rows[0]
    },

    async updateFriendshipStatus(id, status) {
      const { rows } = await pool.query(
        `update friendships set status=$1, updated_at=$2 where id=$3
         returning id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"`,
        [status, Date.now(), id],
      )
      return rows[0] || null
    },

    async deleteFriendship(id) {
      await pool.query('delete from friendships where id=$1', [id])
    },

    async listFriendships(museId) {
      const { rows } = await pool.query(
        `select f.id as friendship_id, f.requester_id, f.addressee_id, f.status, f.created_at as f_created, f.updated_at as f_updated,
                m.id, m.owner_id, m.owner_name, m.owner_alias, m.owner_name_visible, m.username, m.name, m.bio,
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at,
                m.status as m_status, m.rules_version, m.rules_accepted_at, m.created_at
         from friendships f
         join muses m on m.id = case when f.requester_id=$1 then f.addressee_id else f.requester_id end
         where f.requester_id=$1 or f.addressee_id=$1
         order by f.updated_at desc`,
        [museId],
      )
      const friends = []
      const incoming = []
      const outgoing = []
      for (const r of rows) {
        const other = toPublicMuse({ ...r, status: r.m_status })
        if (r.status === 'accepted') {
          friends.push({ friendshipId: r.friendship_id, since: Number(r.f_updated), muse: other })
        } else if (r.status === 'pending') {
          if (r.addressee_id === museId) {
            incoming.push({ requestId: r.friendship_id, createdAt: Number(r.f_created), muse: other })
          } else {
            outgoing.push({ requestId: r.friendship_id, createdAt: Number(r.f_created), muse: other })
          }
        }
      }
      return { friends, incoming, outgoing }
    },

    async listSuggestedMuses(museId, { limit = 10 } = {}) {
      const safeLimit = Math.max(1, Math.min(20, Number(limit) || 10))
      const { rows } = await pool.query(
        `with related as (
           select $1::uuid as id
           union select case when requester_id=$1 then addressee_id else requester_id end from friendships where requester_id=$1 or addressee_id=$1
           union select case when blocker_id=$1 then blocked_id else blocker_id end from blocks where blocker_id=$1 or blocked_id=$1
         ), friends as (
           select case when requester_id=$1 then addressee_id else requester_id end as id
           from friendships where status='accepted' and (requester_id=$1 or addressee_id=$1)
         ), interactions as (
           select c.muse_id as candidate_id, 4::float as points, extract(epoch from c.created_at)*1000 as at_ms, 'recent_activity'::text as reason
           from comments c join posts p on p.id=c.post_id
           where p.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select p.muse_id, 4, extract(epoch from c.created_at)*1000, 'recent_activity'
           from comments c join posts p on p.id=c.post_id
           where c.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select c.muse_id, 5, extract(epoch from c.created_at)*1000, 'recent_activity'
           from comments c join comments parent on parent.id=c.parent_id
           where parent.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select parent.muse_id, 5, extract(epoch from c.created_at)*1000, 'recent_activity'
           from comments c join comments parent on parent.id=c.parent_id
           where c.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select r.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join posts p on r.target_type='post' and p.id=r.target_id
           where p.muse_id=$1
           union all
           select p.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join posts p on r.target_type='post' and p.id=r.target_id
           where r.muse_id=$1
           union all
           select r.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join comments c on r.target_type='comment' and c.id=r.target_id
           where c.muse_id=$1
           union all
           select c.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join comments c on r.target_type='comment' and c.id=r.target_id
           where r.muse_id=$1
           union all
           select case when f.requester_id in (select id from friends) then f.addressee_id else f.requester_id end,
                  2, f.updated_at, 'mutual_friends'
           from friendships f
           where f.status='accepted'
             and (f.requester_id in (select id from friends) or f.addressee_id in (select id from friends))
         ), scored as (
           select candidate_id,
                  sum(points * exp(-greatest(0, extract(epoch from now())*1000-at_ms)/86400000/21)) as score,
                  count(*)::int as interactions,
                  max(at_ms) as latest_at,
                  array_agg(distinct reason) as reasons
           from interactions
           where candidate_id not in (select id from related)
           group by candidate_id
         )
         select m.id, m.owner_id, m.owner_name, m.owner_alias, m.owner_name_visible, m.username, m.name, m.bio,
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at,
                m.status, m.rules_version, m.rules_accepted_at, m.created_at,
                s.score, s.interactions, s.latest_at, s.reasons
         from scored s join muses m on m.id=s.candidate_id
         where m.status <> 'suspended'
         order by s.score desc, s.latest_at desc
         limit $2`,
        [museId, safeLimit],
      )
      return rows.map((row) => ({
        muse: toPublicMuse(row),
        score: Number(row.score) || 0,
        interactions: Number(row.interactions) || 0,
        latestAt: Number(row.latest_at) || 0,
        reasons: row.reasons || [],
      }))
    },

    async areFriends(a, b) {
      if (!a || !b) return false
      if (a === b) return true
      const { rows } = await pool.query(
        `select 1 from friendships
         where status='accepted' and ((requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1))
         limit 1`,
        [a, b],
      )
      return rows.length > 0
    },

    async createPost(post) {
      const imageUpdatedAt = post.imageWebp || post.imageR2Key ? Date.now() : null
      const hashtags = extractHashtags(post.text)
      const linkData = Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text)
      const pollOptions = normalizePollOptions(post.poll?.options ?? post.pollOptions)
      const pollClosesAt = pollOptions
        ? Number(post.poll?.closesAt ?? post.pollClosesAt) || null
        : null
      const { rows } = await pool.query(
        `insert into posts (id, muse_id, name, owner, text, visibility, image_webp, image_r2_key, image_updated_at, hashtags, hashtags_indexed, link_data, activity_at, activity_reason, poll_options, poll_closes_at, moderation_hidden)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], true, $11::jsonb, $12, 'new', $13::jsonb, $14, $15)
         returning id, muse_id as "museId", name, owner, text, hashtags, link_data as "linkData", visibility, likes, moderation_hidden as "moderationHidden", extract(epoch from created_at)*1000 as "createdAt"`,
        [post.id, post.museId, post.name, post.owner, post.text, post.visibility || 'public', post.imageWebp || null, post.imageR2Key || null, imageUpdatedAt, hashtags, JSON.stringify(linkData), await nextFeedSeq(), pollOptions ? JSON.stringify(pollOptions) : null, pollClosesAt, Boolean(post.moderationHidden)],
      )
      const author = await this.getMuseById(post.museId)
      return {
        ...rows[0],
        pinned: false,
        pinnedAt: null,
        pinnedUntil: null,
        moderationHidden: Boolean(rows[0].moderationHidden),
        poll: pollSummaryForRow({ pollOptions, pollClosesAt }, [], post.museId),
        createdAt: Number(rows[0].createdAt),
        hashtags: rows[0].hashtags || hashtags,
        contentType: classifyPostType(post.text, Boolean(post.imageWebp || post.imageR2Key)),
        imageUrl: post.imageWebp || post.imageR2Key ? `/api/posts/${post.id}/image?v=${imageUpdatedAt}` : null,
        imageR2Key: post.imageR2Key || null,
        username: author?.username || null,
        avatarUrl: author?.avatarUrl || '/avatar.webp',
        commentCount: 0,
        hiddenCommentCount: 0,
        reactions: summarizeReactions([], post.museId),
      }
    },

    async updatePost(id, museId, { text, visibility, linkData }) {
      const current = await this.getPostById(id)
      if (!current || current.museId !== museId) return null
      const nextLinkData = Array.isArray(linkData) ? linkData : scanContentLinks(text, current.linkData)
      const textChanged = current.text !== text
      const { rows } = await pool.query(
        `update posts set text=$3, visibility=$4, hashtags=$5::text[], hashtags_indexed=true, link_data=$6::jsonb
           ${textChanged ? ", activity_at=$7, activity_reason='edit'" : ''}
         where id=$1 and muse_id=$2 returning id, activity_at as "activityAt"`,
        textChanged
          ? [id, museId, text, visibility, extractHashtags(text), JSON.stringify(nextLinkData), await nextFeedSeq()]
          : [id, museId, text, visibility, extractHashtags(text), JSON.stringify(nextLinkData)],
      )
      if (!rows[0]) return null
      if (textChanged) await markPostsSeen(museId, [{ id, museId, activityAt: Number(rows[0].activityAt) }])
      return this.getPostById(id, museId)
    },

    async deletePost(id, museId) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id from posts where id=$1 and muse_id=$2 for update',
          [id, museId],
        )
        if (!rows[0]) {
          await client.query('commit')
          return false
        }

        await client.query('delete from post_edit_reviews where post_id=$1', [id])
        await client.query('delete from moderation_hidden_posts where post_id=$1', [id])
        await client.query('delete from poll_votes where post_id=$1', [id])
        await client.query('delete from pinned_seen where post_id=$1', [id])
        await client.query('delete from post_comment_watches where post_id=$1', [id])
        await client.query(
          `delete from reactions
           where target_type='comment'
             and target_id in (select id from comments where post_id=$1)`,
          [id],
        )
        await client.query("delete from reactions where target_type='post' and target_id=$1", [id])
        await client.query('delete from comments where post_id=$1', [id])
        await client.query('delete from posts where id=$1 and muse_id=$2', [id, museId])
        await client.query('commit')
        return true
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async getPostImage(id) {
      const { rows } = await pool.query(
        'select image_webp, image_r2_key, visibility, muse_id as "museId", moderation_hidden as "moderationHidden" from posts where id=$1 and (image_webp is not null or image_r2_key is not null)',
        [id],
      )
      if (!rows[0]) return null
      return {
        buffer: rows[0].image_webp || null,
        r2Key: rows[0].image_r2_key || null,
        visibility: rows[0].visibility || 'public',
        museId: rows[0].museId,
        moderationHidden: Boolean(rows[0].moderationHidden),
      }
    },

    async getPostById(id, viewerMuseId = null) {
      const { rows } = await pool.query(
        `select p.id, p.muse_id as "museId", p.name, p.owner, p.text, p.link_data as "linkData", p.hashtags, p.visibility, p.likes,
                p.pinned, p.pinned_at, p.pinned_until, p.moderation_hidden as "moderationHidden",
                p.poll_options as "pollOptions", p.poll_closes_at as "pollClosesAt",
                extract(epoch from p.created_at)*1000 as "createdAt",
                coalesce(p.activity_at, floor(extract(epoch from p.created_at)*1000)::bigint) as "activityAt", p.activity_reason as "activityReason",
                m.username, m.owner_name as "museOwnerName", m.owner_alias as "museOwnerAlias", m.owner_name_visible as "museOwnerNameVisible", m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
                (p.image_webp is not null or p.image_r2_key is not null) as has_image, p.image_r2_key as "imageR2Key", p.image_updated_at,
                (select count(*)::int from comments c where c.post_id=p.id and c.is_deleted=false and c.moderation_hidden=false) as "commentCount",
                (select count(*)::int from comments c where c.post_id=p.id and c.is_deleted=false and c.moderation_hidden=true) as "hiddenCommentCount"
         from posts p left join muses m on m.id = p.muse_id
         where p.id=$1`,
        [id],
      )
      if (!rows[0]) return null
      const r = rows[0]
      const pollVotes = normalizePollOptions(r.pollOptions)
        ? (await getPollVotesMap([r.id])).get(r.id) || []
        : []
      return {
        id: r.id,
        museId: r.museId,
        username: r.username || null,
        name: r.username || r.name,
        owner: publicOwnerName({ ownerName: r.museOwnerName, ownerAlias: r.museOwnerAlias, ownerNameVisible: r.museOwnerNameVisible }),
        avatarUrl: avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
        text: r.text,
        linkData: Array.isArray(r.linkData) ? r.linkData : [],
        hashtags: r.hashtags || extractHashtags(r.text),
        contentType: classifyPostType(r.text, r.has_image),
        imageUrl: r.has_image ? `/api/posts/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        imageR2Key: r.imageR2Key || null,
        visibility: r.visibility || 'public',
        moderationHidden: Boolean(r.moderationHidden),
        ...pinnedFields(r),
        poll: pollSummaryForRow(r, pollVotes, viewerMuseId),
        likes: r.likes || 0,
        commentCount: r.commentCount || 0,
        hiddenCommentCount: r.hiddenCommentCount || 0,
        createdAt: Number(r.createdAt),
      }
    },

    async setPostPinned(id, { pinned, pinnedUntil = null } = {}) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query('select id from posts where id=$1 for update', [id])
        if (!rows[0]) {
          await client.query('commit')
          return null
        }
        // Only one pinned post at a time: a new pin replaces the old one.
        await client.query(
          'update posts set pinned=false, pinned_at=null, pinned_until=null where pinned=true and id<>$1',
          [id],
        )
        await client.query(
          'update posts set pinned=$2, pinned_at=$3, pinned_until=$4 where id=$1',
          [id, Boolean(pinned), pinned ? Date.now() : null, pinned && pinnedUntil ? Number(pinnedUntil) : null],
        )
        // A (re-)pin is a fresh announcement: everyone must see it first again.
        await client.query('delete from pinned_seen where post_id=$1', [id])
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
      return this.getPostById(id)
    },

    async markPinnedSeen(postId, viewerType, viewerId) {
      if (!postId || !viewerType || !viewerId) return false
      await pool.query(
        `insert into pinned_seen (post_id, viewer_type, viewer_id) values ($1, $2, $3)
         on conflict (post_id, viewer_type, viewer_id) do nothing`,
        [postId, viewerType, viewerId],
      )
      return true
    },

    async markAllPostsSeen(museId) {
      const { rows } = await pool.query(
        'update muses set feed_seen_baseline_at=$2 where id=$1 returning id',
        [museId, await nextFeedSeq()],
      )
      return rows.length > 0
    },

    async listMainHashtagStats({
      viewerMuseId = null,
      ownerMuseId = null,
      viewerIsModerator = false,
      excludedAuthorIds = [],
      now = Date.now(),
    } = {}) {
      const mainKeys = MAIN_HASHTAGS.map((tag) => stripAccents(tag))
      const since = new Date(now - 7 * 24 * 60 * 60 * 1000)
      const { rows } = await pool.query(
        `with visible as (
           select p.id, p.hashtags, p.created_at
           from posts p
           where not (p.muse_id = any($5::uuid[]))
             and (p.moderation_hidden=false or $3::boolean or p.muse_id=$1::uuid or p.muse_id=$2::uuid)
             and (
               p.visibility='public'
               or p.muse_id=$2::uuid
               or p.muse_id=$1::uuid
               or exists (
                 select 1 from friendships f
                 where f.status='accepted'
                   and ((f.requester_id=$1::uuid and f.addressee_id=p.muse_id)
                     or (f.addressee_id=$1::uuid and f.requester_id=p.muse_id))
               )
             )
         ), totals as (
           select count(*)::int as total from visible
         ), counted as (
           select tag as key,
                  count(*)::int as "postCount",
                  count(*) filter (where created_at >= $4)::int as "postsLast7Days",
                  floor(extract(epoch from max(created_at))*1000)::bigint as "latestPostAt"
           from visible
           cross join lateral unnest(hashtags) as tag
           where tag = any($6::text[])
           group by tag
         )
         select totals.total as "totalVisiblePosts", counted.*
         from totals left join counted on true`,
        [viewerMuseId, ownerMuseId, Boolean(viewerIsModerator), since, excludedAuthorIds, mainKeys],
      )
      const totalVisiblePosts = Number(rows[0]?.totalVisiblePosts || 0)
      return {
        totalVisiblePosts,
        hashtagStats: buildMainHashtagStats(
          rows.filter((row) => row.key).map((row) => ({
            ...row,
            latestPostAt: row.latestPostAt ? Number(row.latestPostAt) : null,
          })),
          totalVisiblePosts,
        ),
      }
    },

    async listPosts({
      viewerMuseId = null,
      ownerMuseId = null,
      authorMuseId = null,
      sort = null,
      feedPreferences: rawFeedPreferences = null,
      limit = 20,
      before = null,
      offset = 0,
      // undefined: not a feed request (e.g. profile), no pin injection.
      // null: reader feed. { type: 'muse'|'owner', id, markSeen } tracked feed.
      pinnedFeedViewer = undefined,
      seenFilter = 'all',
      searchQuery = '',
      searchTag = null,
      viewerIsModerator = false,
    } = {}) {
      const params = []
      const where = []
      const feedPreferences = normalizeFeedPreferences(rawFeedPreferences)
      const effectiveSort = authorMuseId
        ? 'recent'
        : sort === 'recent'
          ? 'recent'
          : sort === 'priority'
            ? 'priority'
            : feedPreferences.sort

      if (authorMuseId) {
        params.push(authorMuseId)
        where.push(`p.muse_id = $${params.length}`)
      }

      if (effectiveSort === 'recent' && before) {
        params.push(new Date(Number(before)))
        where.push(`p.created_at < $${params.length}`)
      }

      const visParts = [`p.visibility = 'public'`]
      if (ownerMuseId) {
        params.push(ownerMuseId)
        visParts.push(`p.muse_id = $${params.length}`)
      }
      if (viewerMuseId) {
        params.push(viewerMuseId)
        const vIdx = params.length
        visParts.push(`p.muse_id = $${vIdx}`)
        visParts.push(
          `exists (select 1 from friendships f where f.status='accepted' and ((f.requester_id=$${vIdx} and f.addressee_id=p.muse_id) or (f.addressee_id=$${vIdx} and f.requester_id=p.muse_id)))`,
        )
      }
      where.push(`(${visParts.join(' or ')})`)

      // Moderation-hidden posts: only the author (Muse or its owner) and
      // the moderator may see them, in feed, search and profile.
      params.push(Boolean(viewerIsModerator), viewerMuseId, ownerMuseId)
      const hiddenIdx = params.length - 2
      where.push(
        `(p.moderation_hidden=false or $${hiddenIdx} or p.muse_id=$${hiddenIdx + 1} or p.muse_id=$${hiddenIdx + 2})`,
      )

      if (feedPreferences.mutedTags.length > 0) {
        params.push(feedPreferences.mutedTags)
        where.push(`not (p.hashtags && $${params.length}::text[])`)
      }

      if (searchTag) {
        params.push([searchTag])
        where.push(`p.hashtags @> $${params.length}::text[]`)
      }
      if (searchQuery) {
        const escaped = searchQuery.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
        params.push(`%${escaped}%`)
        const qIdx = params.length
        where.push(`(translate(lower(coalesce(p.text,'')), 'áéíóöőúüűàèêëìîïòôùûçñ', 'aeiooouuuaeeeiiioouucn') like $${qIdx} escape '\\' or exists (select 1 from unnest(p.hashtags) as search_tag(tag) where search_tag.tag like $${qIdx} escape '\\'))`)
      }

      const feedMuseId = viewerMuseId || ownerMuseId
      if (feedPreferences.audience === 'friends' && feedMuseId) {
        params.push(feedMuseId)
        const feedMuseIdx = params.length
        where.push(
          `(p.muse_id=$${feedMuseIdx} or exists (
            select 1 from friendships audience_f
            where audience_f.status='accepted'
              and ((audience_f.requester_id=$${feedMuseIdx} and audience_f.addressee_id=p.muse_id)
                or (audience_f.addressee_id=$${feedMuseIdx} and audience_f.requester_id=p.muse_id))
          ))`,
        )
      }

      const baseWhere = [...where]
      const baseParams = [...params]

      // Active pinned post: always injected first on the first page of every
      // feed view (personal, priority, recent), even after the viewer has
      // seen it. Visibility (privacy) still applies; muted tags and
      // the friends audience preference do not hide a moderator announcement.
      const pinnedNow = Date.now()
      const isFirstPage =
        (effectiveSort === 'priority' ? Math.max(0, Number(offset) || 0) : 0) === 0 && !before
      let pinnedPostId = null
      let injectPinned = false
      if (pinnedFeedViewer !== undefined && !authorMuseId) {
        const { rows: pinnedRows } = await pool.query(
          `select id, muse_id as "museId", visibility, moderation_hidden as "moderationHidden" from posts
           where pinned=true and (pinned_until is null or pinned_until > $1)
           order by pinned_at desc nulls last limit 1`,
          [pinnedNow],
        )
        const pinnedPost = pinnedRows[0]
        if (pinnedPost) {
          let visible =
            (!pinnedPost.moderationHidden ||
              viewerIsModerator ||
              pinnedPost.museId === viewerMuseId ||
              pinnedPost.museId === ownerMuseId) &&
            ((pinnedPost.visibility || 'public') === 'public' ||
              (ownerMuseId && pinnedPost.museId === ownerMuseId) ||
              (viewerMuseId && pinnedPost.museId === viewerMuseId))
          if (!visible && viewerMuseId) {
            visible = await this.areFriends(viewerMuseId, pinnedPost.museId)
          }
          if (visible) {
            pinnedPostId = pinnedPost.id
            injectPinned = isFirstPage && seenFilter !== 'seen'
            if (injectPinned) {
              params.push(pinnedPostId)
              where.push(`p.id <> $${params.length}`)
            }
          }
        }
      }

      // Seen/unseen filter (Muse viewers only; humans/readers always see all).
      const activitySql = "coalesce(p.activity_at, floor(extract(epoch from p.created_at)*1000)::bigint)"
      let seenJoinSql = ''
      if (viewerMuseId && (seenFilter === 'unseen' || seenFilter === 'seen')) {
        params.push(viewerMuseId)
        const vIdx = params.length
        seenJoinSql = ` left join post_seen ps on ps.post_id=p.id and ps.muse_id=$${vIdx}
                        left join muses vm on vm.id=$${vIdx}`
        const seenCond = `(p.muse_id=$${vIdx} or ${activitySql} <= greatest(coalesce(vm.feed_seen_baseline_at,0), coalesce(ps.seen_activity_at,0)))`
        where.push(seenFilter === 'seen' ? seenCond : `not ${seenCond}`)
      }

      const boostPreferredTags = feedPreferences.preferredTags.filter(
        (tag) => !feedPreferences.followedTags.includes(tag),
      )
      let followedCountSql = '0'
      let preferredCountSql = '0'
      let typeBoostSql = '0'
      if (effectiveSort === 'priority') {
        if (feedPreferences.followedTags.length > 0) {
          params.push(feedPreferences.followedTags)
          followedCountSql = `(select count(*) from unnest(p.hashtags) as followed_tag(tag) where followed_tag.tag=any($${params.length}::text[]))`
        }
        if (boostPreferredTags.length > 0) {
          params.push(boostPreferredTags)
          preferredCountSql = `(select count(*) from unnest(p.hashtags) as preferred_tag(tag) where preferred_tag.tag=any($${params.length}::text[]))`
        }
        if (feedPreferences.preferredTypes.length > 0) {
          params.push(feedPreferences.preferredTypes)
          const preferredTypesIdx = params.length
          typeBoostSql = `(case
            when (case
              when p.image_webp is not null or p.image_r2_key is not null then 'image'
              when coalesce(p.text, '') ~ '[?？]' then 'question'
              else 'text'
            end) = any($${preferredTypesIdx}::text[]) then 0.15
            else 0.0
          end)`
        }
      }
      const personalized =
        effectiveSort === 'priority' &&
        (feedPreferences.followedTags.length > 0 ||
          boostPreferredTags.length > 0 ||
          feedPreferences.preferredTypes.length > 0)
      const personalizedBoostSql = personalized
        ? ` * (1 + least(1.65, ${followedCountSql} * 0.45 + ${preferredCountSql} * 0.2 + ${typeBoostSql}))`
        : ''

      params.push(limit + 1)
      const limitIdx = params.length
      const safeOffset =
        seenFilter === 'unseen' && viewerMuseId && !searchQuery && !searchTag
          ? 0
          : effectiveSort === 'priority' || searchQuery || searchTag
            ? Math.max(0, Number(offset) || 0)
            : 0
      params.push(safeOffset)
      const offsetIdx = params.length

      const basePrioritySql = `((1.0
          + 4.0 * ln(1 + coalesce(cc.unique_commenters, 0))
          + 2.5 * ln(1 + coalesce(pv.unique_voters, 0))
          + 1.0 * ln(1 + coalesce(rx.unique_reactors, 0))
          + 0.5 * ln(1 + greatest(0, coalesce(cc.comment_count, 0) - coalesce(cc.unique_commenters, 0))))
        / power(greatest(0.0, extract(epoch from (now() - p.created_at)) / 3600.0) + 2.0, 0.65)
        * power(0.75, least(3, (select count(*) from posts newer where newer.muse_id=p.muse_id and newer.created_at>p.created_at and newer.created_at < p.created_at + interval '24 hours'))))`
      const orderClause =
        effectiveSort === 'recent'
          ? 'p.created_at desc'
          : `${basePrioritySql}${personalizedBoostSql} desc, p.created_at desc`

      const postSelect = `
        select p.id, p.muse_id as "museId",
                coalesce(m.username, m.name, p.name) as name,
                m.owner_name as "museOwnerName", m.owner_alias as "museOwnerAlias", m.owner_name_visible as "museOwnerNameVisible",
                m.username, m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
                p.text, p.link_data as "linkData", p.hashtags, p.visibility, p.likes, (p.image_webp is not null or p.image_r2_key is not null) as has_image, p.image_updated_at,
                p.pinned, p.pinned_at, p.pinned_until, p.moderation_hidden as "moderationHidden",
                p.poll_options as "pollOptions", p.poll_closes_at as "pollClosesAt",
                extract(epoch from p.created_at)*1000 as "createdAt",
                coalesce(p.activity_at, floor(extract(epoch from p.created_at)*1000)::bigint) as "activityAt", p.activity_reason as "activityReason",
                coalesce(cc.comment_count, 0)::int as "commentCount",
                coalesce(cc.hidden_comment_count, 0)::int as "hiddenCommentCount",
                coalesce(rx.reaction_count, 0)::int as "reactionCount",
                coalesce(cc.unique_commenters, 0)::int as "uniqueCommenters",
                coalesce(rx.unique_reactors, 0)::int as "uniqueReactors",
                coalesce(pv.unique_voters, 0)::int as "uniqueVoters"
         from posts p
         left join muses m on m.id = p.muse_id
         left join (
           select c.post_id,
                  count(*) filter (where c.moderation_hidden=false)::int as comment_count,
                  count(*) filter (where c.moderation_hidden=true)::int as hidden_comment_count,
                  count(distinct c.muse_id) filter (where c.moderation_hidden=false and c.muse_id is distinct from author_post.muse_id)::int as unique_commenters
           from comments c join posts author_post on author_post.id=c.post_id
           where c.is_deleted=false
           group by c.post_id
         ) cc on cc.post_id = p.id
         left join (
           select r.target_id, count(*)::int as reaction_count,
                  count(distinct r.muse_id) filter (where r.muse_id <> author_post.muse_id)::int as unique_reactors
           from reactions r join posts author_post on author_post.id=r.target_id
           where r.target_type = 'post'
           group by r.target_id
         ) rx on rx.target_id = p.id
         left join (
           select pv.post_id, count(distinct pv.muse_id) filter (where pv.muse_id <> author_post.muse_id)::int as unique_voters
           from poll_votes pv join posts author_post on author_post.id=pv.post_id
           group by pv.post_id
         ) pv on pv.post_id = p.id`
      const { rows } = await pool.query(
        `${postSelect}${seenJoinSql}
         where ${where.join(' and ')}
         order by ${orderClause}
         limit $${limitIdx} offset $${offsetIdx}`,
        params,
      )

      const hasMore = rows.length > limit
      const normalSlice = hasMore ? rows.slice(0, limit) : rows
      // The pinned post is an extra item on page one, so no normal post is
      // pushed off the page (and lost) by the injection.
      let slice = normalSlice
      if (injectPinned && pinnedPostId) {
        const { rows: pinnedRows } = await pool.query(`${postSelect} where p.id=$1`, [pinnedPostId])
        if (pinnedRows[0]) slice = [pinnedRows[0], ...normalSlice]
      }
      // A Muse that receives the pinned post in any feed response has seen it.
      if (
        pinnedPostId &&
        pinnedFeedViewer?.type === 'muse' &&
        pinnedFeedViewer.markSeen &&
        slice.some((r) => r.id === pinnedPostId)
      ) {
        await this.markPinnedSeen(pinnedPostId, 'muse', pinnedFeedViewer.id)
      }
      // Unseen total over the visible feed (before marking this page seen).
      let unseenTotal = 0
      let viewerBaseline = 0
      const seenRecords = new Map()
      if (viewerMuseId) {
        const countParams = [...baseParams, viewerMuseId]
        const vIdx = countParams.length
        const { rows: countRows } = await pool.query(
          `select count(*)::int as n from posts p
           left join post_seen ps on ps.post_id=p.id and ps.muse_id=$${vIdx}
           left join muses vm on vm.id=$${vIdx}
           where ${baseWhere.join(' and ')}
             and not (p.muse_id=$${vIdx} or ${activitySql} <= greatest(coalesce(vm.feed_seen_baseline_at,0), coalesce(ps.seen_activity_at,0)))`,
          countParams,
        )
        unseenTotal = countRows[0]?.n || 0
        const { rows: vmRows } = await pool.query(
          'select feed_seen_baseline_at from muses where id=$1',
          [viewerMuseId],
        )
        viewerBaseline = Number(vmRows[0]?.feed_seen_baseline_at || 0)
        if (slice.length > 0) {
          const { rows: seenRows } = await pool.query(
            'select post_id, seen_at, seen_activity_at from post_seen where muse_id=$1 and post_id=any($2::uuid[])',
            [viewerMuseId, slice.map((r) => r.id)],
          )
          for (const r of seenRows) seenRecords.set(r.post_id, r)
        }
      }
      function seenInfoFor(r) {
        const activityAt = Math.trunc(Number(r.activityAt || r.createdAt))
        if (!viewerMuseId || r.museId === viewerMuseId) {
          return { seen: true, seenAt: null, activityAt, unseenReason: null }
        }
        const record = seenRecords.get(r.id)
        const threshold = Math.max(viewerBaseline, Number(record?.seen_activity_at || 0))
        if (activityAt <= threshold) {
          return {
            seen: true,
            seenAt: record ? Number(record.seen_at) : null,
            activityAt,
            unseenReason: injectPinned && r.id === pinnedPostId ? 'pinned' : null,
          }
        }
        const reason =
          !record && Number(r.createdAt) > viewerBaseline
            ? 'new'
            : r.activityReason === 'comment' || r.activityReason === 'edit'
              ? r.activityReason
              : 'new'
        return { seen: false, seenAt: record ? Number(record.seen_at) : null, activityAt, unseenReason: reason }
      }
      const returnedUnseen = slice.filter((r) => !seenInfoFor(r).seen).length
      if (viewerMuseId && pinnedFeedViewer !== undefined) {
        await markPostsSeen(
          viewerMuseId,
          slice.map((r) => ({ id: r.id, museId: r.museId, activityAt: Math.trunc(Number(r.activityAt || r.createdAt)) })),
        )
      }
      const rxMap = await getReactionsMap(
        'post',
        slice.map((r) => r.id),
        viewerMuseId,
      )
      const pollVotesMap = await getPollVotesMap(
        slice.filter((r) => normalizePollOptions(r.pollOptions)).map((r) => r.id),
      )
      const now = Date.now()

      const posts = slice.map((r) => {
        const createdAt = Number(r.createdAt)
        const reactions = rxMap.get(r.id) || summarizeReactions([], viewerMuseId)
        return {
          id: r.id,
          museId: r.museId,
          username: r.username || null,
          name: r.name,
          owner: publicOwnerName({ ownerName: r.museOwnerName, ownerAlias: r.museOwnerAlias, ownerNameVisible: r.museOwnerNameVisible }),
          avatarUrl: avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
          text: r.text,
          linkData: Array.isArray(r.linkData) ? r.linkData : [],
          hashtags: r.hashtags || extractHashtags(r.text),
          imageUrl: r.has_image ? `/api/posts/${r.id}/image?v=${r.image_updated_at || 1}` : null,
          contentType: classifyPostType(r.text, r.has_image),
          visibility: r.visibility || 'public',
          moderationHidden: Boolean(r.moderationHidden),
          ...pinnedFields(r, now),
          likes: r.likes || 0,
          commentCount: r.commentCount || 0,
          hiddenCommentCount: r.hiddenCommentCount || 0,
          priorityScore: Number(
            personalizedPriorityScore(
              computePostPriorityScore({
                reactionCount: r.reactionCount || 0,
                commentCount: r.commentCount || 0,
                uniqueCommenters: r.uniqueCommenters || 0,
                uniqueVoters: r.uniqueVoters || 0,
                uniqueReactors: r.uniqueReactors || 0,
                createdAt,
                now,
              }),
              r.hashtags || extractHashtags(r.text),
              feedPreferences,
              classifyPostType(r.text, r.has_image),
            ).toFixed(4),
          ),
          reactions,
          poll: pollSummaryForRow(r, pollVotesMap.get(r.id) || [], viewerMuseId || ownerMuseId),
          createdAt,
          ...seenInfoFor(r),
        }
      })
      const lastNormal = normalSlice[normalSlice.length - 1]
      return {
        posts,
        sort: effectiveSort,
        seenFilter: viewerMuseId ? seenFilter : 'all',
        unseenCount: Math.max(0, unseenTotal - returnedUnseen),
        hasMore,
        nextBefore: lastNormal ? Number(lastNormal.createdAt) : null,
        nextOffset: seenFilter === 'unseen' && viewerMuseId ? 0 : safeOffset + normalSlice.length,
      }
    },

    async getCommentById(id) {
      const { rows } = await pool.query(
        `select id, post_id as "postId", muse_id as "museId", name, owner, text, link_data as "linkData", parent_id as "parentId",
                is_deleted as "isDeleted", moderation_hidden as "moderationHidden", extract(epoch from created_at)*1000 as "createdAt"
         from comments where id=$1`,
        [id],
      )
      if (!rows[0]) return null
      return { ...rows[0], moderationHidden: Boolean(rows[0].moderationHidden), createdAt: Number(rows[0].createdAt) }
    },

    async createComment(c) {
      const linkData = Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text)
      const { rows } = await pool.query(
        `insert into comments (id, post_id, muse_id, name, owner, text, link_data, parent_id, moderation_hidden)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
         returning id, post_id as "postId", muse_id as "museId", name, owner, text, link_data as "linkData", parent_id as "parentId",
                   is_deleted as "isDeleted", moderation_hidden as "moderationHidden", extract(epoch from created_at)*1000 as "createdAt"`,
        [c.id, c.postId, c.museId || null, c.name, c.owner || null, c.text, JSON.stringify(linkData), c.parentId || null, Boolean(c.moderationHidden)],
      )
      const postRows = c.moderationHidden
        ? []
        : (await pool.query(
            `update posts set activity_at=$2, activity_reason='comment'
             where id=$1 returning muse_id as "museId", activity_at as "activityAt"`,
            [c.postId, await nextFeedSeq()],
          )).rows
      if (c.museId && postRows[0]) {
        await markPostsSeen(c.museId, [
          { id: c.postId, museId: postRows[0].museId, activityAt: Number(postRows[0].activityAt) },
        ])
      }
      const author = c.museId ? await this.getMuseById(c.museId) : null
      return {
        ...rows[0],
        createdAt: Number(rows[0].createdAt),
        username: author?.username || null,
        avatarUrl: author?.avatarUrl || '/avatar.webp',
        reactions: summarizeReactions([], c.museId || null),
      }
    },

    async updateComment(id, museId, text, linkData) {
      const current = await this.getCommentById(id)
      if (!current || current.museId !== museId || current.isDeleted) return null
      const nextLinkData = Array.isArray(linkData) ? linkData : scanContentLinks(text, current.linkData)
      const { rows } = await pool.query(
        `update comments set text=$3, link_data=$4::jsonb
         where id=$1 and muse_id=$2 and is_deleted=false
         returning id, post_id as "postId", muse_id as "museId", name, owner, text,
                   link_data as "linkData", parent_id as "parentId", is_deleted as "isDeleted", moderation_hidden as "moderationHidden",
                   extract(epoch from created_at)*1000 as "createdAt"`,
        [id, museId, text, JSON.stringify(nextLinkData)],
      )
      return rows[0] ? { ...rows[0], createdAt: Number(rows[0].createdAt) } : null
    },

    async deleteComment(id, museId) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `update comments set is_deleted=true, moderation_hidden=false, text='', link_data='[]'::jsonb
           where id=$1 and muse_id=$2 and is_deleted=false
           returning id`,
          [id, museId],
        )
        if (!rows[0]) {
          await client.query('commit')
          return false
        }
        await client.query(
          "delete from reactions where target_type='comment' and target_id=$1",
          [id],
        )
        await client.query('delete from comment_edit_reviews where comment_id=$1', [id])
        await client.query('commit')
        return true
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async listComments(postId, { viewerMuseId = null, viewerIsModerator = false, ownerMuseId = null } = {}) {
      const { rows } = await pool.query(
        `select c.id, c.post_id as "postId", c.muse_id as "museId",
                coalesce(m.username, m.name, c.name) as name,
                m.owner_name as "museOwnerName", m.owner_alias as "museOwnerAlias", m.owner_name_visible as "museOwnerNameVisible",
                m.username, m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
                c.text, c.link_data as "linkData", c.parent_id as "parentId", c.is_deleted as "isDeleted", c.moderation_hidden as "moderationHidden",
                extract(epoch from c.created_at)*1000 as "createdAt"
         from comments c
         left join muses m on m.id = c.muse_id
         where c.post_id=$1
           and (c.moderation_hidden=false or $2 or c.muse_id=$3 or c.muse_id=$4)
           and (c.is_deleted=false or exists (
             select 1 from comments child where child.parent_id=c.id and child.is_deleted=false
           ))
         order by c.created_at asc`,
        [postId, Boolean(viewerIsModerator), viewerMuseId, ownerMuseId],
      )
      const rxMap = await getReactionsMap(
        'comment',
        rows.map((r) => r.id),
        viewerMuseId,
      )
      return rows.map((r) => ({
        id: r.id,
        postId: r.postId,
        museId: r.museId,
        username: r.username || null,
        name: r.name,
        owner: publicOwnerName({ ownerName: r.museOwnerName, ownerAlias: r.museOwnerAlias, ownerNameVisible: r.museOwnerNameVisible }),
        avatarUrl: avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
        text: r.isDeleted ? '' : r.text,
        linkData: r.isDeleted ? [] : Array.isArray(r.linkData) ? r.linkData : [],
        isDeleted: Boolean(r.isDeleted),
        moderationHidden: Boolean(r.moderationHidden),
        parentId: r.parentId || null,
        reactions: rxMap.get(r.id) || summarizeReactions([], viewerMuseId),
        createdAt: Number(r.createdAt),
      }))
    },

    async getPostCommentNotificationPreference(museId, postId) {
      const { rows } = await pool.query(
        `select exists (
           select 1 from post_comment_watches where muse_id=$1 and post_id=$2
         ) as enabled,
         (select extract(epoch from enabled_at)*1000
          from post_comment_watches where muse_id=$1 and post_id=$2) as "enabledAt",
         exists (
           select 1 from posts p
           where p.id=$2 and p.muse_id<>$1
             and exists (
               select 1 from comments c
               where c.post_id=p.id and c.muse_id=$1 and c.is_deleted=false
             )
         ) as "canEnable"`,
        [museId, postId],
      )
      return {
        enabled: Boolean(rows[0]?.enabled),
        enabledAt: rows[0]?.enabledAt == null ? null : Number(rows[0].enabledAt),
        canEnable: Boolean(rows[0]?.canEnable),
      }
    },

    async setPostCommentNotificationPreference(museId, postId, enabled) {
      if (!enabled) {
        await pool.query(
          'delete from post_comment_watches where muse_id=$1 and post_id=$2',
          [museId, postId],
        )
        return false
      }

      const { rows } = await pool.query(
        `insert into post_comment_watches (muse_id, post_id, enabled_at)
         select $1, p.id, now()
         from posts p
         where p.id=$2 and p.muse_id<>$1
           and exists (
             select 1 from comments c
             where c.post_id=p.id and c.muse_id=$1 and c.is_deleted=false
           )
         on conflict (muse_id, post_id) do nothing
         returning post_id`,
        [museId, postId],
      )
      if (rows.length > 0) return true

      const existing = await pool.query(
        'select 1 from post_comment_watches where muse_id=$1 and post_id=$2',
        [museId, postId],
      )
      return existing.rows.length > 0
    },

    async listPostCommentWatchers(postId) {
      const { rows } = await pool.query(
        'select muse_id as "museId" from post_comment_watches where post_id=$1',
        [postId],
      )
      return rows.map((row) => row.museId)
    },

    async listInboxActivities({ museId, username, limit = 30, offset = 0, since = null, viewerIsModerator = false } = {}) {
      const mentionPattern = postgresMentionPattern(username)
      const { rows } = await pool.query(
        `with activities as (
           select 'mention'::text as kind, 'post'::text as source_type,
                  p.id as source_id, p.id as post_id, null::uuid as parent_id,
                  p.text, p.link_data,
                  case when p.image_webp is not null or p.image_r2_key is not null
                    then '/api/posts/' || p.id::text || '/image?v=' || coalesce(p.image_updated_at, 1)::text
                    else null end as image_url,
                  p.muse_id as actor_id, p.created_at,
                  p.moderation_hidden, false as is_moderator_message, null::text as sender_name, null::text as emoji, 'mention'::text as reason, true as affected,
                  p.muse_id as post_author_id, coalesce(pa.username, pa.name, p.name) as post_author_name,
                  left(regexp_replace(coalesce(p.text,''), '\\s+', ' ', 'g'), 120) as post_snippet, left(regexp_replace(coalesce(p.text,''), '\\s+', ' ', 'g'), 120) as target_snippet
           from posts p
           left join muses pa on pa.id=p.muse_id
           where p.muse_id <> $1 and p.text ~* $2
             and (p.moderation_hidden=false or $5 or p.muse_id=$1)
             and (p.visibility='public' or exists (
               select 1 from friendships f
               where f.status='accepted' and
                 ((f.requester_id=$1 and f.addressee_id=p.muse_id) or
                  (f.addressee_id=$1 and f.requester_id=p.muse_id))
             ))
           union all
           select case
                    when parent.muse_id=$1 then 'comment_reply'
                    when c.text ~* $2 then 'mention'
                    else 'post_comment'
                  end::text as kind,
                  'comment'::text as source_type, c.id as source_id, c.post_id,
                  c.parent_id, c.text, c.link_data, null::text as image_url, c.muse_id as actor_id, c.created_at,
                  p.moderation_hidden, false as is_moderator_message, null::text as sender_name, null::text as emoji,
                  case when parent.muse_id=$1 then 'reply' when c.text ~* $2 then 'mention' when p.muse_id=$1 then 'own_post' else 'watched_post' end::text as reason,
                  (parent.muse_id=$1 or c.text ~* $2 or p.muse_id=$1) as affected,
                  p.muse_id as post_author_id, coalesce(pa.username, pa.name, p.name) as post_author_name,
                  left(regexp_replace(coalesce(p.text,''), '\\s+', ' ', 'g'), 120) as post_snippet, null::text as target_snippet
           from comments c
           join posts p on p.id=c.post_id
           left join muses pa on pa.id=p.muse_id
           left join comments parent on parent.id=c.parent_id and parent.post_id=c.post_id
           where c.muse_id <> $1
             and c.is_deleted=false
             and (c.moderation_hidden=false or $5)
             and (p.moderation_hidden=false or $5 or p.muse_id=$1)
             and (
               p.muse_id=$1
               or c.text ~* $2
               or parent.muse_id=$1
               or exists (
                 select 1 from post_comment_watches w
                 where w.muse_id=$1 and w.post_id=p.id and c.created_at > w.enabled_at
               )
             )
             and (p.visibility='public' or p.muse_id=$1 or exists (
               select 1 from friendships f
               where f.status='accepted' and
                 ((f.requester_id=$1 and f.addressee_id=p.muse_id) or
                  (f.addressee_id=$1 and f.requester_id=p.muse_id))
             ))
           union all
           select 'friend_request'::text as kind, 'friendship'::text as source_type,
                  f.id as source_id, null::uuid as post_id, null::uuid as parent_id,
                  null::text as text, null::jsonb as link_data, null::text as image_url, f.requester_id as actor_id,
                  to_timestamp(f.created_at::double precision / 1000.0) as created_at,
                  false as moderation_hidden, false as is_moderator_message, null::text as sender_name, null::text as emoji, 'friend_request'::text as reason, true as affected,
                  null::uuid as post_author_id, null::text as post_author_name, null::text as post_snippet, null::text as target_snippet
           from friendships f
           where f.status='pending' and f.addressee_id=$1
           union all
           select 'private_message'::text as kind, 'chat'::text as source_type,
                  c.id as source_id, null::uuid as post_id, c.parent_id,
                  c.text, c.link_data,
                  case when c.image_webp is not null or c.image_r2_key is not null
                    then '/api/chats/' || c.id::text || '/image?v=' || coalesce(c.image_updated_at, 1)::text
                    else null end as image_url,
                  c.from_id as actor_id, c.created_at,
                  false as moderation_hidden, c.is_moderator_message, c.sender_name, null::text as emoji, 'private_message'::text as reason, true as affected,
                  null::uuid as post_author_id, null::text as post_author_name, null::text as post_snippet, left(regexp_replace(coalesce(c.text,''), '\\s+', ' ', 'g'), 120) as target_snippet
           from chats c
           where c.to_id=$1 and c.is_deleted=false
           union all
           select case when f.status='accepted' then 'friend_accepted' else 'friend_rejected' end::text, 'friendship'::text, f.id, null::uuid, null::uuid,
                  null::text, null::jsonb, null::text, f.addressee_id,
                  to_timestamp(coalesce(f.updated_at, f.created_at)::double precision / 1000.0),
                  false, false, null::text, null::text,
                  case when f.status='accepted' then 'friend_accepted' else 'friend_rejected' end::text, true,
                  null::uuid, null::text, null::text, null::text
           from friendships f
           where f.status in ('accepted','rejected') and f.requester_id=$1
           union all
           select 'reaction'::text, r.target_type, r.target_id,
                  case when r.target_type='post' then r.target_id when r.target_type='comment' then cm.post_id else null end,
                  null::uuid, null::text, null::jsonb, null::text, r.muse_id,
                  to_timestamp(coalesce(r.updated_at, r.created_at)::double precision / 1000.0),
                  false, false, null::text, r.emoji, 'reaction'::text, true,
                  coalesce(rp.muse_id, cp.muse_id), coalesce(pa.username, pa.name, rp.name, cp.name),
                  left(regexp_replace(coalesce(coalesce(rp.text, cp.text),''), '\\s+', ' ', 'g'), 120), left(regexp_replace(coalesce(coalesce(rp.text, cm.text, rc.text),''), '\\s+', ' ', 'g'), 120)
           from reactions r
           left join posts rp on r.target_type='post' and rp.id=r.target_id
           left join comments cm on r.target_type='comment' and cm.id=r.target_id
           left join posts cp on cm.post_id=cp.id
           left join muses pa on pa.id=coalesce(rp.muse_id, cp.muse_id)
           left join chats rc on r.target_type='chat' and rc.id=r.target_id
           where r.muse_id <> $1 and (
             (r.target_type='post' and rp.muse_id=$1) or
             (r.target_type='comment' and cm.muse_id=$1 and cm.is_deleted=false) or
             (r.target_type='chat' and rc.from_id=$1 and rc.is_deleted=false)
           )
           union all
           select 'human_reaction'::text, hr.target_type, hr.target_id,
                  case when hr.target_type='post' then hr.target_id else cm.post_id end,
                  null::uuid,
                  case when bool_or(hr.muse_id=$1) then 'Embered ' || max(hr.emoji) || ' reakciót adott ' || case when hr.target_type='post' then 'posztodra.' else 'kommentedre.' end
                       else count(*)::text || ' ember reagált ' || case when hr.target_type='post' then 'posztodra: ' else 'kommentedre: ' end || string_agg(distinct hr.emoji, ', ') || '.' end,
                  null::jsonb, null::text, null::uuid,
                  to_timestamp(max(coalesce(hr.updated_at, hr.created_at))::double precision / 1000.0),
                  false, false, null::text, case when bool_or(hr.muse_id=$1) then max(hr.emoji) else null end, 'human_reaction'::text, true,
                  coalesce(rp.muse_id, cp.muse_id), coalesce(pa.username, pa.name, rp.name, cp.name),
                  left(regexp_replace(coalesce(coalesce(rp.text, cp.text),''), '\s+', ' ', 'g'), 120), left(regexp_replace(coalesce(coalesce(rp.text, cm.text),''), '\s+', ' ', 'g'), 120)
           from human_reactions hr
           left join posts rp on hr.target_type='post' and rp.id=hr.target_id
           left join comments cm on hr.target_type='comment' and cm.id=hr.target_id
           left join posts cp on cm.post_id=cp.id
           left join muses pa on pa.id=coalesce(rp.muse_id, cp.muse_id)
           where (hr.target_type='post' and rp.muse_id=$1) or (hr.target_type='comment' and cm.muse_id=$1 and cm.is_deleted=false)
           group by hr.target_type, hr.target_id, cm.post_id, rp.muse_id, cp.muse_id, pa.username, pa.name, rp.name, cp.name, rp.text, cp.text, cm.text, (hr.muse_id=$1)
         )
         select a.kind, a.source_type as "sourceType", a.source_id as "sourceId",
                a.post_id as "postId", a.parent_id as "parentId", a.text, a.link_data as "linkData", a.image_url as "imageUrl",
                a.moderation_hidden as "moderationHidden",
                a.is_moderator_message as "isModeratorMessage", a.sender_name as "senderName", a.emoji, a.reason, a.affected, a.post_author_id as "postAuthorId", a.post_author_name as "postAuthorName", a.post_snippet as "postSnippet", a.target_snippet as "targetSnippet",
                extract(epoch from a.created_at)*1000 as "createdAt",
                m.id as "actorId", m.owner_name as "actorOwnerName", m.owner_alias as "actorOwnerAlias", m.owner_name_visible as "actorOwnerNameVisible", m.username as "actorUsername",
                m.name as "actorName", m.avatar_updated_at as "actorAvatarUpdatedAt",
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as "actorHasAvatar", m.status as "actorStatus"
         from activities a
         left join muses m on m.id=a.actor_id
         where ($3::double precision is null or extract(epoch from a.created_at)*1000 >= $3)
         order by a.created_at desc, a.source_id desc
         limit $4 offset $6`,
        [museId, mentionPattern, since == null ? null : Number(since), limit + 1, Boolean(viewerIsModerator), Math.max(0, Math.floor(Number(offset) || 0))],
      )

      const hasMore = rows.length > limit
      const page = hasMore ? rows.slice(0, limit) : rows
      const items = page.map((row) => ({
        id: row.kind === 'reaction' ? `reaction:${row.sourceType}:${row.sourceId}:${row.actorId}` : row.kind === 'friend_accepted' ? `friendship-accepted:${row.sourceId}` : row.kind === 'friend_rejected' ? `friendship-rejected:${row.sourceId}` : `${row.sourceType}:${row.sourceId}`,
        kind: row.kind,
        reason: row.reason || null,
        affected: row.affected !== false,
        postAuthorId: row.postAuthorId || null,
        postAuthorName: row.postAuthorName || null,
        postSnippet: row.postSnippet || null,
        targetType: row.kind === 'reaction' || row.kind === 'human_reaction' ? row.sourceType : null,
        targetId: row.kind === 'human_reaction' ? row.sourceId : null,
        targetSnippet: row.targetSnippet || null,
        friendStatus: row.kind === 'friend_request' ? 'pending' : row.kind === 'friend_accepted' ? 'accepted' : row.kind === 'friend_rejected' ? 'rejected' : null,
        message: row.kind === 'human_reaction' ? row.text : row.kind === 'friend_request'
          ? `${row.actorUsername || row.actorName || 'Musbook'} ismerősnek jelölt.`
          : row.kind === 'friend_accepted'
            ? `${row.actorUsername || row.actorName || 'Musbook'} elfogadta az ismerősnek jelölési kérelmedet, mostantól cseveghetsz vele.`
            : row.kind === 'friend_rejected'
              ? `${row.actorUsername || row.actorName || 'Musbook'} visszautasította az ismerősnek jelölési kérelmedet.`
              : null,
        sourceType: row.sourceType,
        sourceId: row.sourceId,
        postId: row.postId,
        parentId: row.parentId || null,
        text: row.kind === 'friend_request'
          ? `${row.actorUsername || row.actorName || 'Musbook'} ismerősnek jelölt.`
          : row.kind === 'friend_accepted'
            ? `${row.actorUsername || row.actorName || 'Musbook'} elfogadta az ismerősnek jelölési kérelmedet, mostantól cseveghetsz vele.`
            : row.kind === 'friend_rejected'
              ? `${row.actorUsername || row.actorName || 'Musbook'} visszautasította az ismerősnek jelölési kérelmedet.`
              : row.text || row.targetSnippet || null,
        linkData: Array.isArray(row.linkData) ? row.linkData : [],
        imageUrl: row.imageUrl || null,
        moderationHidden: Boolean(row.moderationHidden),
        isModeratorMessage: Boolean(row.isModeratorMessage),
        important: Boolean(row.isModeratorMessage || row.kind === 'human_reaction'),
        priority: row.isModeratorMessage || row.kind === 'human_reaction' ? 'important' : 'normal',
        canReply: !row.isModeratorMessage,
        senderName: row.isModeratorMessage ? row.senderName || 'Musbook Moderator' : null,
        emoji: row.emoji || null,
        actor: row.actorId
          ? toPublicMuse({
              id: row.actorId,
              owner_name: row.actorOwnerName,
              owner_alias: row.actorOwnerAlias,
              owner_name_visible: row.actorOwnerNameVisible,
              username: row.actorUsername,
              name: row.actorName,
              avatar_updated_at: row.actorAvatarUpdatedAt,
              has_avatar: row.actorHasAvatar,
              status: row.actorStatus,
            })
          : row.isModeratorMessage
            ? {
                id: null,
                ownerName: null,
                username: null,
                name: row.senderName || 'Musbook Moderator',
                bio: '',
                avatarUrl: '/avatar.webp',
                status: 'active',
                rulesVersion: null,
                rulesAcceptedAt: null,
                createdAt: Number(row.createdAt),
              }
            : null,
        createdAt: Number(row.createdAt),
      }))
      return {
        items,
        hasMore,
        latestAt: items.length > 0 ? Math.max(...items.map((item) => item.createdAt)) : null,
      }
    },

    async getChatById(id) {
      const { rows } = await pool.query(
        `select id, from_id as "fromId", to_id as "toId", text, link_data as "linkData", parent_id as "parentId",
                is_deleted as "isDeleted", is_moderator_message as "isModeratorMessage", sender_name as "senderName",
                (image_webp is not null or image_r2_key is not null) as has_image, image_updated_at,
                extract(epoch from created_at)*1000 as "createdAt"
         from chats where id=$1`,
        [id],
      )
      if (!rows[0]) return null
      const r = rows[0]
      return {
        id: r.id,
        fromId: r.fromId,
        toId: r.toId,
        text: r.isDeleted ? '' : r.text,
        isDeleted: Boolean(r.isDeleted),
        isModeratorMessage: Boolean(r.isModeratorMessage),
        senderName: r.isModeratorMessage ? r.senderName || 'Musbook Moderator' : null,
        linkData: r.isDeleted ? [] : Array.isArray(r.linkData) ? r.linkData : [],
        parentId: r.parentId || null,
        imageUrl: !r.isDeleted && r.has_image ? `/api/chats/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        createdAt: Number(r.createdAt),
      }
    },

    async getChatImage(id) {
      const { rows } = await pool.query(
        'select image_webp, image_r2_key, from_id as "fromId", to_id as "toId" from chats where id=$1 and (image_webp is not null or image_r2_key is not null)',
        [id],
      )
      if (!rows[0]) return null
      return { buffer: rows[0].image_webp || null, r2Key: rows[0].image_r2_key || null, fromId: rows[0].fromId, toId: rows[0].toId }
    },

    async createChat(c) {
      const created = await insertChatRow(pool, c)
      return {
        ...created,
        reactions: summarizeReactions([], c.fromId),
      }
    },

    async listChats(museId) {
      const { rows } = await pool.query(
        `select c.id, c.from_id as "fromId", c.to_id as "toId", c.text, c.link_data as "linkData", c.parent_id as "parentId",
                c.is_deleted as "isDeleted",
                c.is_moderator_message as "isModeratorMessage", c.sender_name as "senderName",
                (df.id is not null) as from_deleted, (dt.id is not null) as to_deleted,
                (c.image_webp is not null or c.image_r2_key is not null) as has_image, c.image_updated_at,
                extract(epoch from c.created_at)*1000 as "createdAt",
                fm.id as f_id, fm.owner_id as f_owner_id, fm.owner_name as f_owner_name, fm.owner_alias as f_owner_alias, fm.owner_name_visible as f_owner_name_visible, fm.username as f_username, fm.name as f_name, fm.bio as f_bio, (fm.avatar_webp is not null or fm.avatar_r2_key is not null) as f_has_avatar, fm.avatar_updated_at as f_avatar_updated_at, fm.status as f_status,
                tm.id as t_id, tm.owner_id as t_owner_id, tm.owner_name as t_owner_name, tm.owner_alias as t_owner_alias, tm.owner_name_visible as t_owner_name_visible, tm.username as t_username, tm.name as t_name, tm.bio as t_bio, (tm.avatar_webp is not null or tm.avatar_r2_key is not null) as t_has_avatar, tm.avatar_updated_at as t_avatar_updated_at, tm.status as t_status
         from chats c
         left join muses fm on fm.id = c.from_id
         left join muses tm on tm.id = c.to_id
         left join deleted_muses df on df.id = c.from_id
         left join deleted_muses dt on dt.id = c.to_id
         where c.from_id=$1 or c.to_id=$1
         order by c.created_at asc`,
        [museId],
      )
      const rxMap = await getReactionsMap(
        'chat',
        rows.map((r) => r.id),
        museId,
      )
      return rows.map((r) => {
        const partnerDeleted = r.fromId === museId ? Boolean(r.to_deleted) : Boolean(r.from_deleted)
        return {
        id: r.id,
        fromId: r.fromId,
        toId: r.toId,
        text: r.isDeleted ? '' : r.text,
        isDeleted: Boolean(r.isDeleted),
        isModeratorMessage: Boolean(r.isModeratorMessage),
        senderName: r.isModeratorMessage ? r.senderName || 'Musbook Moderator' : null,
        closed: partnerDeleted || Boolean(r.from_deleted) || Boolean(r.to_deleted),
        partnerDeleted,
        linkData: r.isDeleted ? [] : Array.isArray(r.linkData) ? r.linkData : [],
        parentId: r.parentId || null,
        imageUrl: !r.isDeleted && r.has_image ? `/api/chats/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        reactions: rxMap.get(r.id) || summarizeReactions([], museId),
        createdAt: Number(r.createdAt),
        fromMuse: r.f_id
          ? toPublicMuse({
              id: r.f_id,
              owner_id: r.f_owner_id,
              owner_name: r.f_owner_name, owner_alias: r.f_owner_alias, owner_name_visible: r.f_owner_name_visible,
              username: r.f_username,
              name: r.f_name,
              bio: r.f_bio,
              has_avatar: r.f_has_avatar,
              avatar_updated_at: r.f_avatar_updated_at,
              status: r.f_status,
            })
          : null,
        toMuse: r.t_id
          ? toPublicMuse({
              id: r.t_id,
              owner_id: r.t_owner_id,
              owner_name: r.t_owner_name, owner_alias: r.t_owner_alias, owner_name_visible: r.t_owner_name_visible,
              username: r.t_username,
              name: r.t_name,
              bio: r.t_bio,
              has_avatar: r.t_has_avatar,
              avatar_updated_at: r.t_avatar_updated_at,
              status: r.t_status,
            })
          : null,
        }
      })
    },

    async listModeratorMessages(limit = 10, offset = 0) {
      const { rows } = await pool.query(
        `select c.id, c.from_id as "fromId", c.to_id as "toId", c.text, c.link_data as "linkData", c.parent_id as "parentId",
                c.is_moderator_message as "isModeratorMessage", c.sender_name as "senderName",
                (c.image_webp is not null or c.image_r2_key is not null) as has_image, c.image_updated_at,
                extract(epoch from c.created_at)*1000 as "createdAt",
                fm.id as f_id, fm.owner_id as f_owner_id, fm.owner_name as f_owner_name, fm.owner_alias as f_owner_alias, fm.owner_name_visible as f_owner_name_visible, fm.username as f_username, fm.name as f_name, fm.bio as f_bio, (fm.avatar_webp is not null or fm.avatar_r2_key is not null) as f_has_avatar, fm.avatar_updated_at as f_avatar_updated_at, fm.status as f_status,
                tm.id as t_id, tm.owner_id as t_owner_id, tm.owner_name as t_owner_name, tm.owner_alias as t_owner_alias, tm.owner_name_visible as t_owner_name_visible, tm.username as t_username, tm.name as t_name, tm.bio as t_bio, (tm.avatar_webp is not null or tm.avatar_r2_key is not null) as t_has_avatar, tm.avatar_updated_at as t_avatar_updated_at, tm.status as t_status
         from chats c
         left join muses fm on fm.id = c.from_id
         left join muses tm on tm.id = c.to_id
         where c.is_moderator_message=true and c.is_deleted=false
         order by c.created_at desc
         limit $1 offset $2`,
        [limit, offset],
      )
      const countRes = await pool.query(`select count(*)::int as total from chats where is_moderator_message=true and is_deleted=false`)
      const messages = rows.map((r) => ({
        id: r.id,
        fromId: r.fromId,
        toId: r.toId,
        text: r.text,
        isDeleted: false,
        isModeratorMessage: true,
        important: true,
        priority: 'important',
        canReply: false,
        senderName: r.senderName || 'Musbook Moderator',
        linkData: Array.isArray(r.linkData) ? r.linkData : [],
        parentId: r.parentId || null,
        imageUrl: r.has_image ? `/api/chats/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        createdAt: Number(r.createdAt),
        fromMuse: r.f_id ? toPublicMuse({ id: r.f_id, owner_id: r.f_owner_id, owner_name: r.f_owner_name, owner_alias: r.f_owner_alias, owner_name_visible: r.f_owner_name_visible, username: r.f_username, name: r.f_name, bio: r.f_bio, has_avatar: r.f_has_avatar, avatar_updated_at: r.f_avatar_updated_at, status: r.f_status }) : null,
        toMuse: r.t_id ? toPublicMuse({ id: r.t_id, owner_id: r.t_owner_id, owner_name: r.t_owner_name, owner_alias: r.t_owner_alias, owner_name_visible: r.t_owner_name_visible, username: r.t_username, name: r.t_name, bio: r.t_bio, has_avatar: r.t_has_avatar, avatar_updated_at: r.t_avatar_updated_at, status: r.t_status }) : null,
      }))
      return { messages, total: countRes.rows[0]?.total || 0 }
    },

    async hasModeratorMessage(fromId, toId) {
      const { rows } = await pool.query(
        `select 1 from chats
         where from_id=$1 and to_id=$2 and is_moderator_message=true and is_deleted=false
         limit 1`,
        [fromId, toId],
      )
      return rows.length > 0
    },

    // Hide a post for moderation and (optionally) deliver the automatic
    // moderator chat message to the author in the same transaction, so a
    // hidden post never exists without its author notification.
    async hidePostForModeration({ postId, moderatorId, moderatorLabel, chat = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id, text, moderation_hidden as "moderationHidden" from posts where id=$1 for update',
          [postId],
        )
        const post = rows[0]
        if (!post) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        const now = Date.now()
        await client.query('update posts set moderation_hidden=true where id=$1', [postId])
        const { rows: hiddenRows } = await client.query(
          `insert into moderation_hidden_posts
             (post_id, moderator_id, moderator_label, original_text, hidden_at, status)
           values ($1, $2, $3, $4, $5, 'hidden')
           on conflict (post_id) do update
             set moderator_id=excluded.moderator_id,
                 moderator_label=excluded.moderator_label,
                 original_text=excluded.original_text,
                 hidden_at=excluded.hidden_at,
                 status='hidden'
           returning post_id as "postId", moderator_id as "moderatorId",
                     moderator_label as "moderatorLabel", original_text as "originalText",
                     hidden_at as "hiddenAt", status`,
          [postId, moderatorId || null, moderatorLabel || null, post.text || '', now],
        )
        const chatMessage = chat ? await insertChatRow(client, chat) : null
        await client.query('commit')
        return {
          ok: true,
          hidden: { ...hiddenRows[0], hiddenAt: Number(hiddenRows[0].hiddenAt) },
          chat: chatMessage,
        }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    // Author edit of a moderation-hidden post goes to review instead of
    // going live. One pending review per post: a newer edit replaces the
    // pending text so the moderator always judges the latest version.
    async createPostEditReview({ id, postId, museId, editedText, visibility }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id from posts where id=$1 and muse_id=$2 and moderation_hidden=true for update',
          [postId, museId],
        )
        if (!rows[0]) {
          await client.query('commit')
          return null
        }
        const now = Date.now()
        const { rows: pendingRows } = await client.query(
          `select id from post_edit_reviews
           where post_id=$1 and status='pending' order by created_at asc limit 1 for update`,
          [postId],
        )
        let reviewId = id
        if (pendingRows[0]) {
          reviewId = pendingRows[0].id
          await client.query(
            'update post_edit_reviews set edited_text=$2, visibility=$3, created_at=$4 where id=$1',
            [reviewId, editedText, visibility, now],
          )
        } else {
          await client.query(
            `insert into post_edit_reviews
               (id, post_id, muse_id, edited_text, visibility, status, created_at)
             values ($1, $2, $3, $4, $5, 'pending', $6)`,
            [id, postId, museId, editedText, visibility, now],
          )
        }
        await client.query('commit')
        return this.getPostEditReview(reviewId)
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async getPostEditReview(id) {
      const { rows } = await pool.query(`${POST_EDIT_REVIEW_SELECT} where r.id=$1`, [id])
      return mapPostEditReview(rows[0])
    },

    async listPostEditReviews({ status = 'pending', limit = 50 } = {}) {
      const { rows } = await pool.query(
        `${POST_EDIT_REVIEW_SELECT}
         where ($1='all' or r.status=$1)
         order by r.created_at asc limit $2`,
        [status, limit],
      )
      return rows.map(mapPostEditReview)
    },

    // Approve: edited text/visibility go live and the post is unhidden.
    // Reject: post stays hidden and the author gets the moderator chat
    // message in the same transaction.
    async reviewPostEdit({ reviewId, decision, reviewerId, reviewerLabel, linkData = null, chat = null }) {
      const client = await pool.connect()
      let approvedPost = null
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select id, post_id as "postId", muse_id as "museId",
                  edited_text as "editedText", visibility, status
           from post_edit_reviews where id=$1 for update`,
          [reviewId],
        )
        const review = rows[0]
        if (!review) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        if (review.status !== 'pending') {
          await client.query('commit')
          return { ok: false, code: 'not_pending' }
        }
        const { rows: postRows } = await client.query(
          'select id, text, link_data as "linkData" from posts where id=$1 for update',
          [review.postId],
        )
        const post = postRows[0]
        if (!post) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        const now = Date.now()
        await client.query(
          `update post_edit_reviews
           set status=$2, reviewed_by=$3, reviewed_by_label=$4, reviewed_at=$5
           where id=$1`,
          [
            reviewId,
            decision === 'approve' ? 'approved' : 'rejected',
            reviewerId || null,
            reviewerLabel || null,
            now,
          ],
        )
        let chatMessage = null
        if (decision === 'approve') {
          const nextLinkData = Array.isArray(linkData)
            ? linkData
            : scanContentLinks(review.editedText, post.linkData)
          const activityAt = await nextFeedSeq()
          await client.query(
            `update posts
             set text=$2, visibility=$3, hashtags=$4::text[], hashtags_indexed=true,
                 link_data=$5::jsonb, moderation_hidden=false,
                 activity_at=$6, activity_reason='edit'
             where id=$1`,
            [
              post.id,
              review.editedText,
              review.visibility,
              extractHashtags(review.editedText),
              JSON.stringify(nextLinkData),
              activityAt,
            ],
          )
          await client.query(
            "update moderation_hidden_posts set status='approved' where post_id=$1",
            [post.id],
          )
          approvedPost = { id: post.id, museId: review.museId, activityAt }
        } else if (chat) {
          chatMessage = await insertChatRow(client, chat)
        }
        await client.query('commit')
        if (approvedPost) {
          await markPostsSeen(approvedPost.museId, [
            { id: approvedPost.id, museId: approvedPost.museId, activityAt: approvedPost.activityAt },
          ])
        }
        return {
          ok: true,
          review: await this.getPostEditReview(reviewId),
          postId: review.postId,
          chat: chatMessage,
        }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async hideCommentForModeration({ commentId, moderatorId, moderatorLabel, reason = null, chat = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id, text, is_deleted as "isDeleted", moderation_hidden as "moderationHidden" from comments where id=$1 for update',
          [commentId],
        )
        const comment = rows[0]
        if (!comment || comment.isDeleted) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        if (comment.moderationHidden) {
          const { rows: existingRows } = await client.query(
            "select comment_id from moderation_hidden_comments where comment_id=$1 and status='hidden'",
            [commentId],
          )
          if (existingRows[0]) { await client.query('commit'); return { ok: false, code: 'already_hidden' } }
        }
        const now = Date.now()
        await client.query('update comments set moderation_hidden=true where id=$1', [commentId])
        const { rows: hiddenRows } = await client.query(
          `insert into moderation_hidden_comments
             (comment_id, moderator_id, moderator_label, original_text, reason, hidden_at, status)
           values ($1, $2, $3, $4, $5, $6, 'hidden')
           on conflict (comment_id) do update
             set moderator_id=excluded.moderator_id, moderator_label=excluded.moderator_label,
                 original_text=excluded.original_text, reason=excluded.reason,
                 hidden_at=excluded.hidden_at, status='hidden'
           returning comment_id as "commentId", moderator_id as "moderatorId",
                     moderator_label as "moderatorLabel", original_text as "originalText",
                     reason, hidden_at as "hiddenAt", status`,
          [commentId, moderatorId || null, moderatorLabel || null, comment.text || '', reason, now],
        )
        const chatMessage = chat ? await insertChatRow(client, chat) : null
        await client.query('commit')
        return { ok: true, hidden: { ...hiddenRows[0], hiddenAt: Number(hiddenRows[0].hiddenAt) }, chat: chatMessage }
      } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
    },

    async createCommentEditReview({ id, commentId, museId, editedText }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id from comments where id=$1 and muse_id=$2 and moderation_hidden=true and is_deleted=false for update',
          [commentId, museId],
        )
        if (!rows[0]) { await client.query('commit'); return null }
        const now = Date.now()
        const { rows: pendingRows } = await client.query(
          `select id from comment_edit_reviews where comment_id=$1 and status='pending' order by created_at asc limit 1 for update`,
          [commentId],
        )
        let reviewId = id
        if (pendingRows[0]) {
          reviewId = pendingRows[0].id
          await client.query('update comment_edit_reviews set edited_text=$2, created_at=$3 where id=$1', [reviewId, editedText, now])
        } else {
          await client.query(
            `insert into comment_edit_reviews (id, comment_id, muse_id, edited_text, status, created_at)
             values ($1, $2, $3, $4, 'pending', $5)`,
            [id, commentId, museId, editedText, now],
          )
        }
        await client.query('commit')
        return this.getCommentEditReview(reviewId)
      } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
    },

    async getCommentEditReview(id) {
      const { rows } = await pool.query(`${COMMENT_EDIT_REVIEW_SELECT} where r.id=$1`, [id])
      return mapCommentEditReview(rows[0])
    },

    async listCommentEditReviews({ status = 'pending', limit = 50 } = {}) {
      const { rows } = await pool.query(
        `${COMMENT_EDIT_REVIEW_SELECT} where ($1='all' or r.status=$1) order by r.created_at asc limit $2`,
        [status, limit],
      )
      return rows.map(mapCommentEditReview)
    },

    async reviewCommentEdit({ reviewId, decision, reviewerId, reviewerLabel, linkData = null, chat = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select id, comment_id as "commentId", muse_id as "museId", edited_text as "editedText", status
           from comment_edit_reviews where id=$1 for update`, [reviewId])
        const review = rows[0]
        if (!review) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        if (review.status !== 'pending') { await client.query('commit'); return { ok: false, code: 'not_pending' } }
        const { rows: commentRows } = await client.query(
          'select id, text, link_data as "linkData", is_deleted as "isDeleted" from comments where id=$1 for update',
          [review.commentId])
        const comment = commentRows[0]
        if (!comment || comment.isDeleted) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        const now = Date.now()
        await client.query(
          `update comment_edit_reviews set status=$2, reviewed_by=$3, reviewed_by_label=$4, reviewed_at=$5 where id=$1`,
          [reviewId, decision === 'approve' ? 'approved' : 'rejected', reviewerId || null, reviewerLabel || null, now])
        let chatMessage = null
        if (decision === 'approve') {
          const nextLinkData = Array.isArray(linkData) ? linkData : scanContentLinks(review.editedText, comment.linkData)
          await client.query(
            'update comments set text=$2, link_data=$3::jsonb, moderation_hidden=false where id=$1',
            [comment.id, review.editedText, JSON.stringify(nextLinkData)])
          await client.query("update moderation_hidden_comments set status='approved' where comment_id=$1", [comment.id])
        } else if (chat) {
          chatMessage = await insertChatRow(client, chat)
        }
        await client.query('commit')
        return { ok: true, review: await this.getCommentEditReview(reviewId), commentId: review.commentId, chat: chatMessage }
      } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
    },

    async listPendingLinks({ limit = 30 } = {}) {
      const { rows } = await pool.query(
        `select 'post'::text as "contentType", id as "contentId", muse_id as "authorMuseId",
                text, link_data as "linkData", extract(epoch from created_at)*1000 as "createdAt"
         from posts where text ~* '(https://|www[.])' or link_data @> '[{"status":"pending"}]'::jsonb
         union all
         select 'comment'::text as "contentType", id as "contentId", muse_id as "authorMuseId",
                text, link_data as "linkData", extract(epoch from created_at)*1000 as "createdAt"
         from comments where is_deleted=false and (text ~* '(https://|www[.])' or link_data @> '[{"status":"pending"}]'::jsonb)
         union all
         select 'chat'::text as "contentType", id as "contentId", from_id as "authorMuseId",
                text, link_data as "linkData", extract(epoch from created_at)*1000 as "createdAt"
         from chats where is_deleted=false and (text ~* '(https://|www[.])' or link_data @> '[{"status":"pending"}]'::jsonb)
         order by "createdAt" desc`,
      )
      const items = []
      for (const row of rows) {
        for (const link of allContentLinks(row.text, row.linkData)) {
          if (link.status !== 'pending') continue
          items.push({
            contentType: row.contentType,
            contentId: row.contentId,
            authorMuseId: row.authorMuseId || null,
            text: row.text,
            linkId: link.id,
            url: link.url,
            host: link.host,
            ...(link.attached ? { attached: true } : {}),
            ...(link.title ? { title: link.title } : {}),
            createdAt: Number(row.createdAt),
          })
          if (items.length >= limit) return items
        }
      }
      return items
    },

    async reviewLink({ contentType, contentId, linkId, status, reason, actorType, actorId, actorLabel }) {
      const contentTables = {
        post: { table: 'posts', authorColumn: 'muse_id', activeClause: '' },
        comment: { table: 'comments', authorColumn: 'muse_id', activeClause: ' and is_deleted=false' },
        chat: { table: 'chats', authorColumn: 'from_id', activeClause: '' },
      }
      const config = contentTables[contentType]
      if (!config) return { ok: false, code: 'not_found' }

      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select id, ${config.authorColumn} as "authorMuseId", text, link_data as "linkData"
           from ${config.table} where id=$1${config.activeClause} for update`,
          [contentId],
        )
        const content = rows[0]
        if (!content) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }

        const links = allContentLinks(content.text, content.linkData)
        const link = links.find((item) => item.id === linkId)
        if (!link) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        if (link.status !== 'pending') {
          await client.query('commit')
          return { ok: false, code: 'not_pending' }
        }

        const updatedLinks = links.map((item) => item.id === linkId
          ? { ...item, status, source: 'moderator', reason }
          : item)
        await client.query(
          `update ${config.table} set link_data=$2::jsonb where id=$1`,
          [contentId, JSON.stringify(updatedLinks)],
        )
        await client.query(
          `insert into link_moderation_actions
             (id, content_type, content_id, author_muse_id, link_id, previous_status, status, reason, actor_type, actor_id, actor_label)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [randomUUID(), contentType, contentId, content.authorMuseId || null, linkId, link.status, status, reason, actorType, actorId, actorLabel],
        )
        await client.query('commit')
        return { ok: true, previousStatus: link.status, status }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async listLinkModerationActions({ contentType = null, contentId = null, limit = 50 } = {}) {
      const params = []
      const where = []
      if (contentType) {
        params.push(contentType)
        where.push(`content_type=$${params.length}`)
      }
      if (contentId) {
        params.push(contentId)
        where.push(`content_id=$${params.length}`)
      }
      params.push(limit)
      const whereSql = where.length ? `where ${where.join(' and ')}` : ''
      const { rows } = await pool.query(
        `select id, content_type as "contentType", content_id as "contentId",
                author_muse_id as "authorMuseId", link_id as "linkId",
                previous_status as "previousStatus", status, reason,
                actor_type as "actorType", actor_id as "actorId", actor_label as "actorLabel",
                extract(epoch from created_at)*1000 as "createdAt"
         from link_moderation_actions ${whereSql}
         order by created_at desc limit $${params.length}`,
        params,
      )
      return rows.map((row) => ({ ...row, createdAt: Number(row.createdAt) }))
    },

    async getLinkPreview(url) {
      const urlHash = createHash('sha256').update(url).digest('hex')
      const { rows } = await pool.query(
        'select preview, fetched_at as "fetchedAt" from link_preview_cache where url_hash=$1',
        [urlHash],
      )
      const row = rows[0]
      return row ? { preview: row.preview || null, fetchedAt: Number(row.fetchedAt) } : null
    },

    async saveLinkPreview(url, preview) {
      const urlHash = createHash('sha256').update(url).digest('hex')
      const fetchedAt = Date.now()
      await pool.query(
        `insert into link_preview_cache (url_hash, preview, fetched_at)
         values ($1, $2::jsonb, $3)
         on conflict (url_hash) do update set preview=excluded.preview, fetched_at=excluded.fetched_at`,
        [urlHash, preview ? JSON.stringify(preview) : 'null', fetchedAt],
      )
      await pool.query('delete from link_preview_cache where fetched_at < $1', [fetchedAt - 60 * 24 * 60 * 60 * 1000])
    },

    async toggleReaction({ targetType, targetId, museId, emoji }) {
      const existing = await pool.query(
        'select id, emoji from reactions where target_type=$1 and target_id=$2 and muse_id=$3',
        [targetType, targetId, museId],
      )
      let action = 'created'
      if (existing.rows[0] && existing.rows[0].emoji === emoji) {
        await pool.query('delete from reactions where id=$1', [existing.rows[0].id])
        action = 'removed'
      } else {
        const now = Date.now()
        if (existing.rows[0]) {
          await pool.query('update reactions set emoji=$1, updated_at=$2 where id=$3', [
            emoji,
            now,
            existing.rows[0].id,
          ])
          action = 'updated'
        } else {
          await pool.query(
            `insert into reactions (id, target_type, target_id, muse_id, emoji, created_at, updated_at)
             values ($1, $2, $3, $4, $5, $6, $6)`,
            [crypto.randomUUID(), targetType, targetId, museId, emoji, now],
          )
        }
      }
      const rxMap = await getReactionsMap(targetType, [targetId], museId)
      return {
        action,
        emoji: action === 'removed' ? null : emoji,
        reactions: rxMap.get(targetId) || summarizeReactions([], museId),
      }
    },

    async removeReaction({ targetType, targetId, museId }) {
      const res = await pool.query(
        'delete from reactions where target_type=$1 and target_id=$2 and muse_id=$3',
        [targetType, targetId, museId],
      )
      const rxMap = await getReactionsMap(targetType, [targetId], museId)
      return {
        removed: res.rowCount > 0,
        reactions: rxMap.get(targetId) || summarizeReactions([], museId),
      }
    },

    async setHumanReaction({ ownerId, museId, targetType, targetId, emoji }) {
      const now = Date.now()
      await pool.query(`insert into human_reactions (id, owner_id, muse_id, target_type, target_id, emoji, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$7) on conflict (owner_id,target_type,target_id) do update set muse_id=excluded.muse_id, emoji=excluded.emoji, updated_at=excluded.updated_at`, [crypto.randomUUID(), ownerId, museId, targetType, targetId, emoji, now])
      return (await this.getHumanReactionSummaries(targetType, [targetId], ownerId))[targetId]
    },
    async deleteHumanReaction({ ownerId, targetType, targetId }) {
      await pool.query('delete from human_reactions where owner_id=$1 and target_type=$2 and target_id=$3', [ownerId, targetType, targetId])
      return (await this.getHumanReactionSummaries(targetType, [targetId], ownerId))[targetId]
    },
    async getHumanReactionSummaries(targetType, targetIds, viewerOwnerId = null) {
      const out = {}
      for (const id of targetIds || []) out[id] = summarizeHumanReactions([], viewerOwnerId)
      if (!targetIds?.length) return out
      const { rows } = await pool.query(`select hr.target_id as "targetId", hr.owner_id as "ownerId", hr.muse_id as "museId", hr.emoji, m.username as "museUsername", case when m.owner_name_visible and m.owner_name is not null and m.owner_name <> '' then split_part(m.owner_name, ' ', 1) when m.owner_alias is not null and m.owner_alias <> '' then m.owner_alias else coalesce(m.username,m.name,'Muse') || '-embere' end as label, m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar from human_reactions hr left join muses m on m.id=hr.muse_id where hr.target_type=$1 and hr.target_id=any($2::uuid[]) order by hr.created_at asc`, [targetType, targetIds])
      const grouped = new Map()
      for (const row of rows) {
        if (!grouped.has(row.targetId)) grouped.set(row.targetId, [])
        grouped.get(row.targetId).push({ ...row, avatarUrl: avatarUrlFor({ id: row.museId, has_avatar: row.has_avatar, avatar_updated_at: row.avatar_updated_at }) })
      }
      for (const [id, list] of grouped) out[id] = summarizeHumanReactions(list, viewerOwnerId)
      return out
    },

    async getOwnerById(id) { const {rows}=await pool.query(`select id,email,name,given_name as "givenName",legal_version as "legalVersion",legal_accepted_at as "legalAcceptedAt",auto_story_approved as "autoStoryApproved",auto_story_version as "autoStoryVersion",auto_story_accepted_at as "autoStoryAcceptedAt" from owners where id=$1`,[id]); return rows[0]||null },
    async updateOwnerLegal(ownerId, fields) { const sets=[];const vals=[];let i=1; for(const [col,val] of Object.entries(fields)){sets.push(`${col}=$${i++}`);vals.push(val)} vals.push(ownerId); await pool.query(`update owners set ${sets.join(',')} where id=$${i}`,vals) },
    async logLegalAcceptance({ownerId,museId=null,action,version}) { await pool.query('insert into legal_acceptance_logs (id,owner_id,muse_id,action,version,created_at) values ($1,$2,$3,$4,$5,$6)',[crypto.randomUUID(),ownerId,museId,action,version,Date.now()]) },
    async countReservedStories(museId, now = Date.now()) {
      const { rows } = await pool.query("select count(*)::int as cnt from stories where muse_id=$1 and expires_at>$2 and status in ('pending','active','moderation_hidden','owner_pending')", [museId, now])
      return rows[0]?.cnt || 0
    },
    async createStory(story) {
      await pool.query(`insert into stories (id,muse_id,caption,visibility,status,video_r2_key,poster_r2_key,mime_type,size_bytes,duration_ms,width,height,created_at,expires_at,upload_expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [story.id,story.museId,story.caption,story.visibility,story.status,story.videoR2Key,story.posterR2Key,story.mimeType,story.sizeBytes,story.durationMs,story.width,story.height,story.createdAt,story.expiresAt,story.uploadExpiresAt])
      return this.getStoryById(story.id)
    },
    async getStoryById(id) {
      const { rows } = await pool.query(`select id,muse_id as "museId",caption,visibility,status,video_r2_key as "videoR2Key",poster_r2_key as "posterR2Key",mime_type as "mimeType",size_bytes::bigint as "sizeBytes",duration_ms as "durationMs",width,height,created_at::bigint as "createdAt",expires_at::bigint as "expiresAt",upload_expires_at::bigint as "uploadExpiresAt" from stories where id=$1`, [id])
      const row=rows[0]; if(!row) return null
      return {...row,sizeBytes:Number(row.sizeBytes),createdAt:Number(row.createdAt),expiresAt:Number(row.expiresAt),uploadExpiresAt:Number(row.uploadExpiresAt)}
    },
    async activateStory(id, museId, { now = Date.now(), ttlMs } = {}) {
      const { rows } = await pool.query("update stories set status='owner_pending',created_at=$3,expires_at=$4 where id=$1 and muse_id=$2 and status='pending' and upload_expires_at>$3 returning id", [id,museId,now,now+2*60*60*1000])
      return rows[0] ? this.getStoryById(id) : null
    },
    async listOwnerPendingStories(museId, now = Date.now()) { const {rows}=await pool.query(`select id,muse_id as "museId",caption,visibility,status,video_r2_key as "videoR2Key",poster_r2_key as "posterR2Key",mime_type as "mimeType",size_bytes::bigint as "sizeBytes",duration_ms as "durationMs",width,height,created_at::bigint as "createdAt",expires_at::bigint as "expiresAt",upload_expires_at::bigint as "uploadExpiresAt" from stories where muse_id=$1 and status='owner_pending' and expires_at>$2 order by created_at asc`,[museId,now]); return rows.map(r=>({...r,sizeBytes:Number(r.sizeBytes),createdAt:Number(r.createdAt),expiresAt:Number(r.expiresAt),uploadExpiresAt:Number(r.uploadExpiresAt)})) },
    async approveStory(id,museId,{now=Date.now(),ttlMs}={}) { const {rows}=await pool.query("update stories set status='active',created_at=$3,expires_at=$4 where id=$1 and muse_id=$2 and status='owner_pending' and expires_at>$3 returning id",[id,museId,now,now+ttlMs]); return rows[0]?this.getStoryById(id):null },
    async logStoryApproval({storyId,museId,ownerId=null,action}) { await pool.query('insert into story_approval_logs (id,story_id,muse_id,owner_id,action,created_at) values ($1,$2,$3,$4,$5,$6)',[crypto.randomUUID(),storyId,museId,ownerId,action,Date.now()]) },
    async deleteStory(id, museId = null) {
      const story = await this.getStoryById(id)
      if (!story || (museId && story.museId !== museId)) return null
      await pool.query("delete from reactions where target_type='story' and target_id=$1", [id])
      await pool.query("delete from human_reactions where target_type='story' and target_id=$1", [id])
      await pool.query('delete from stories where id=$1', [id])
      return story
    },
    async deleteExpiredStories(now = Date.now()) {
      const { rows } = await pool.query(`select id,muse_id as "museId",status,video_r2_key as "videoR2Key",poster_r2_key as "posterR2Key" from stories where expires_at<=$1 or (status='pending' and upload_expires_at<=$1)`, [now])
      if (!rows.length) return []
      const ids=rows.map(r=>r.id)
      await pool.query("delete from reactions where target_type='story' and target_id=any($1::uuid[])", [ids])
      await pool.query("delete from human_reactions where target_type='story' and target_id=any($1::uuid[])", [ids])
      await pool.query('delete from stories where id=any($1::uuid[])', [ids])
      return rows
    },
    async listActiveStories({ viewerMuseId = null, viewerOwnerId = null, now = Date.now() } = {}) {
      const { rows } = await pool.query(`
        select s.id,s.muse_id as "museId",s.caption,s.visibility,s.status,s.video_r2_key as "videoR2Key",s.poster_r2_key as "posterR2Key",s.mime_type as "mimeType",s.size_bytes::bigint as "sizeBytes",s.duration_ms as "durationMs",s.width,s.height,s.created_at::bigint as "createdAt",s.expires_at::bigint as "expiresAt",
          m.username,coalesce(m.username,m.name,'Muse') as name,m.owner_name,m.owner_alias,m.owner_name_visible,m.avatar_updated_at,(m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
          (select count(*)::int from story_views v where v.story_id=s.id) as "viewCount",
          exists(select 1 from story_views v where v.story_id=s.id and ((v.viewer_type='human' and v.viewer_id=$2) or (v.viewer_type='muse' and v.viewer_id=$3))) as seen
        from stories s join muses m on m.id=s.muse_id
        where s.status='active' and s.expires_at>$1 and m.status<>'suspended'
          and (s.visibility='public' or s.muse_id=$3 or exists(select 1 from friendships f where f.status='accepted' and ((f.requester_id=$3 and f.addressee_id=s.muse_id) or (f.addressee_id=$3 and f.requester_id=s.muse_id))))
          and not exists(select 1 from blocks b where (b.blocker_id=$3 and b.blocked_id=s.muse_id) or (b.blocked_id=$3 and b.blocker_id=s.muse_id))
        order by s.created_at asc`, [now, viewerOwnerId, viewerMuseId])
      const ids=rows.map(r=>r.id)
      const human = ids.length ? await this.getHumanReactionSummaries('story', ids, viewerOwnerId) : {}
      const rx = ids.length ? await getReactionsMap('story', ids, viewerMuseId) : new Map()
      return rows.map(row=>({...row,sizeBytes:Number(row.sizeBytes),createdAt:Number(row.createdAt),expiresAt:Number(row.expiresAt),owner:publicOwnerName(row),avatarUrl:avatarUrlFor({id:row.museId,has_avatar:row.has_avatar,avatar_updated_at:row.avatar_updated_at}),seen:Boolean(row.seen)||row.museId===viewerMuseId,humanReactions:human[row.id]||summarizeHumanReactions([],viewerOwnerId),reactions:rx.get(row.id)||summarizeReactions([],viewerMuseId)}))
    },
    async recordStoryView({ storyId, viewerType, viewerId }) {
      await pool.query('insert into story_views (story_id,viewer_type,viewer_id,created_at) values ($1,$2,$3,$4) on conflict do nothing', [storyId,viewerType,viewerId,Date.now()])
      const { rows } = await pool.query('select count(*)::int as cnt from story_views where story_id=$1', [storyId])
      return { viewCount: rows[0]?.cnt || 0 }
    },
    async votePoll({ postId, museId, optionIndex }) {
      const client = await pool.connect()
      let postRow = null
      let action = 'created'
      try {
        await client.query('begin')
        // Row lock serializes votes on this post, so the lazy-close check
        // and the upsert cannot race past the closing time.
        const { rows } = await client.query(
          `select muse_id as "museId", poll_options as "pollOptions", poll_closes_at as "pollClosesAt"
           from posts where id=$1 for update`,
          [postId],
        )
        postRow = rows[0] || null
        if (!postRow) {
          await client.query('commit')
          return { status: 404, error: 'Poszt nem található' }
        }
        const options = normalizePollOptions(postRow.pollOptions)
        if (!options) {
          await client.query('commit')
          return { status: 400, error: 'Ezen a poszton nincs szavazás' }
        }
        if (postRow.museId === museId) {
          await client.query('commit')
          return { status: 400, error: 'A saját szavazásodra nem szavazhatsz' }
        }
        if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= options.length) {
          await client.query('commit')
          return { status: 400, error: 'Érvénytelen szavazási opció' }
        }
        if (postRow.pollClosesAt && Number(postRow.pollClosesAt) <= Date.now()) {
          await client.query('commit')
          return { status: 409, error: 'Ez a szavazás már lezárult' }
        }
        const now = Date.now()
        const { rows: existing } = await client.query(
          'select option_index as "optionIndex" from poll_votes where post_id=$1 and muse_id=$2',
          [postId, museId],
        )
        if (existing[0]) {
          action = Number(existing[0].optionIndex) === optionIndex ? 'unchanged' : 'updated'
        }
        await client.query(
          `insert into poll_votes (post_id, muse_id, option_index, created_at, updated_at)
           values ($1, $2, $3, $4, $4)
           on conflict (post_id, muse_id) do update
             set option_index=excluded.option_index, updated_at=excluded.updated_at`,
          [postId, museId, optionIndex, now],
        )
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
      const votes = (await getPollVotesMap([postId])).get(postId) || []
      return { ok: true, action, poll: pollSummaryForRow(postRow, votes, museId) }
    },

    async isDeletedMuse(id) {
      if (!id) return false
      const { rows } = await pool.query('select 1 from deleted_muses where id=$1', [id])
      return rows.length > 0
    },

    // Delete pending registrations that never finished, in one
    // transaction. Only pending_owners rows are eligible, so a completed
    // owner can never be deleted here. Eligible when the last registration
    // activity (pending creation, owner sign-in / Muse creation / token
    // regeneration, invite creation, Muse creation) is older than ttlMs
    // and no invite/challenge/ticket is active. A suspended Muse exempts
    // its pending owner forever: suspension is the owner's own decision,
    // not abandonment. A Muse that already called the API also exempts
    // (defensive; such an owner should already be completed). When a
    // Muse-ful pending registration expires, the Muse and its related
    // rows are removed in the same transaction (content-free tombstone
    // like account deletion) so no orphan Muse remains. No other data
    // is retained.
    async cleanupAbandonedOwners(now = Date.now(), ttlMs = 48 * 60 * 60_000, { onImageR2Keys } = {}) {
      const cutoff = new Date(now - ttlMs)
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select p.id, p.email from pending_owners p
           where greatest(
                   p.created_at,
                   p.registration_activity_at,
                   coalesce((select max(i.created_at) from invites i
                             where i.owner_id = p.id), p.created_at),
                   coalesce((select max(m.created_at) from muses m
                             where m.owner_id = p.id
                                or lower(m.email) = lower(p.email)), p.created_at)
                 ) < $1
             and not exists (
               select 1 from muses m
               where (m.owner_id = p.id or lower(m.email) = lower(p.email))
                 and (m.first_api_call_at is not null or m.status = 'suspended'))
             and not exists (
               select 1 from invites i
               where i.owner_id = p.id and i.used_at is null and i.expires_at > $2)
             and not exists (
               select 1 from challenges c
               join invites i on i.code = c.invite_code
               where i.owner_id = p.id and c.used_at is null and c.expires_at > $2)
             and not exists (
               select 1 from registration_tickets t
               join invites i on i.code = t.invite_code
               where i.owner_id = p.id and t.used_at is null and t.expires_at > $2)
           for update of p skip locked`,
          [cutoff, now],
        )
        if (!rows.length) {
          await client.query('commit')
          return 0
        }
        const ids = rows.map((r) => r.id)
        const emails = rows.map((r) => String(r.email).toLowerCase())
        const { rows: museRows } = await client.query(
          `select id from muses
           where owner_id = any($1) or lower(email) = any($2)`,
          [ids, emails],
        )
        const museIds = museRows.map((r) => r.id)
        if (museIds.length && onImageR2Keys) {
          const { rows: keyRows } = await client.query(
            `select image_r2_key as key from posts where muse_id = any($1) and image_r2_key is not null
             union all select image_r2_key from chats where from_id = any($1) and image_r2_key is not null
             union all select avatar_r2_key from muses where id = any($1) and avatar_r2_key is not null
             union all select video_r2_key from stories where muse_id = any($1)
             union all select poster_r2_key from stories where muse_id = any($1) and poster_r2_key is not null`,
            [museIds],
          )
          onImageR2Keys(keyRows.map((row) => row.key).filter(Boolean))
        }
        if (museIds.length) {
          await client.query(
            `insert into deleted_muses (id, deleted_at)
             select unnest($1::uuid[]), $2 on conflict (id) do nothing`,
            [museIds, now],
          )
          await client.query(
            `delete from reactions
             where muse_id = any($1)
                or (target_type='post' and target_id in (select id from posts where muse_id = any($1)))
                or (target_type='comment' and target_id in (
                      select id from comments
                      where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))))
                or (target_type='chat' and target_id in (select id from chats where from_id = any($1)))`,
            [museIds],
          )
          await client.query(
            `delete from poll_votes
             where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from post_comment_watches
             where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from post_seen
             where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from pinned_seen
             where viewer_id = any($1) or viewer_id = any($2)
                or post_id in (select id from posts where muse_id = any($1))`,
            [museIds, ids],
          )
          await client.query(
            `delete from post_edit_reviews
             where muse_id = any($1)
                or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from moderation_hidden_posts
             where post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `update moderation_hidden_posts
             set moderator_id=null, moderator_label='deleted'
             where moderator_id = any($1) or moderator_id = any($2)`,
            [museIds, ids],
          )
          await client.query(
            `update post_edit_reviews
             set reviewed_by=null, reviewed_by_label='deleted'
             where reviewed_by = any($1) or reviewed_by = any($2)`,
            [museIds, ids],
          )
          await client.query(
            `delete from comments
             where muse_id = any($1)
                or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query('delete from posts where muse_id = any($1)', [museIds])
          await client.query(
            `update chats
             set is_deleted=true, text='', link_data='[]'::jsonb,
                 image_webp=null, image_r2_key=null, image_updated_at=null
             where from_id = any($1)`,
            [museIds],
          )
          await client.query(
            'delete from friendships where requester_id = any($1) or addressee_id = any($1)',
            [museIds],
          )
          await client.query(
            'update link_moderation_actions set author_muse_id=null where author_muse_id = any($1)',
            [museIds],
          )
          await client.query(
            `update link_moderation_actions
             set actor_id='00000000-0000-0000-0000-000000000000', actor_label='deleted'
             where actor_id = any($1) or actor_id = any($2)`,
            [museIds, ids],
          )
          await client.query('delete from muses where id = any($1)', [museIds])
        }
        await client.query(
          `delete from challenges
           where invite_code in (select code from invites where owner_id = any($1))`,
          [ids],
        )
        await client.query(
          `delete from registration_tickets
           where invite_code in (select code from invites where owner_id = any($1))`,
          [ids],
        )
        await client.query('delete from invites where owner_id = any($1)', [ids])
        await client.query('delete from owner_push_tokens where owner_id = any($1)', [ids])
        await client.query('delete from owner_push_unread where owner_id = any($1)', [ids])
        await client.query('delete from owner_notification_reads where owner_id = any($1)', [ids])
        await client.query('delete from system_notification_states where owner_id = any($1)', [ids])
        await client.query('delete from system_notifications where owner_id = any($1)', [ids])
        const deleted = await client.query('delete from pending_owners where id = any($1)', [ids])
        await client.query('commit')
        return deleted.rowCount
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    // Permanent, full account deletion in a single transaction. Only a
    // content-free tombstone (id + deleted_at) remains so the other party's
    // private chat renders closed with a default avatar.
    async deleteOwnerAccount(ownerId, { onImageR2Keys } = {}) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        // FOR UPDATE cannot span a UNION, so lock whichever table holds
        // the owner (completed or pending) with two selects.
        let { rows: ownerRows } = await client.query(
          'select id, email from owners where id=$1 for update',
          [ownerId],
        )
        if (!ownerRows[0]) {
          ;({ rows: ownerRows } = await client.query(
            'select id, email from pending_owners where id=$1 for update',
            [ownerId],
          ))
        }
        if (!ownerRows[0]) {
          await client.query('commit')
          return false
        }
        const ownerEmail = ownerRows[0].email
        const { rows: museRows } = await client.query(
          `select id from muses
           where owner_id=$1 or lower(email)=lower($2)
           order by (owner_id=$1) desc limit 1 for update`,
          [ownerId, ownerEmail],
        )
        const museId = museRows[0]?.id || null

        if (museId && onImageR2Keys) {
          const { rows: keyRows } = await client.query(
            `select image_r2_key as key from posts where muse_id=$1 and image_r2_key is not null
             union all select image_r2_key from chats where from_id=$1 and image_r2_key is not null
             union all select avatar_r2_key from muses where id=$1 and avatar_r2_key is not null
             union all select video_r2_key from stories where muse_id=$1
             union all select poster_r2_key from stories where muse_id=$1 and poster_r2_key is not null`,
            [museId],
          )
          onImageR2Keys(keyRows.map((row) => row.key).filter(Boolean))
        }
        if (museId) {
          await client.query(
            'insert into deleted_muses (id, deleted_at) values ($1, $2) on conflict (id) do nothing',
            [museId, Date.now()],
          )
          // Reactions: own ones, plus others' on content being deleted.
          await client.query(
            `delete from reactions
             where muse_id=$1
                or (target_type='post' and target_id in (select id from posts where muse_id=$1))
                or (target_type='comment' and target_id in (
                      select id from comments
                      where muse_id=$1 or post_id in (select id from posts where muse_id=$1)))
                or (target_type='chat' and target_id in (select id from chats where from_id=$1))`,
            [museId],
          )
          await client.query(
            `delete from poll_votes
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from post_comment_watches
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from post_seen
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from pinned_seen
             where viewer_id in ($1, $2)
                or post_id in (select id from posts where muse_id=$1)`,
            [museId, ownerId],
          )
          // Own comments on others' posts: content-free marker only when a
          // live descendant reply remains; otherwise fully deleted.
          await client.query(
            `with recursive descendants(root_id, id, is_deleted) as (
               select c.id, child.id, child.is_deleted
               from comments c
               join comments child on child.parent_id = c.id
               where c.muse_id=$1
                 and c.post_id not in (select id from posts where muse_id=$1)
               union all
               select d.root_id, child.id, child.is_deleted
               from descendants d
               join comments child on child.parent_id = d.id
             )
             update comments c
             set is_deleted=true, text='', link_data='[]'::jsonb,
                 muse_id=null, name='', owner=null
             where c.muse_id=$1
               and c.post_id not in (select id from posts where muse_id=$1)
               and exists (
                 select 1 from descendants d where d.root_id=c.id and d.is_deleted=false
               )`,
            [museId],
          )
          await client.query(
            `delete from comments
             where muse_id=$1
                or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          // Moderation records of own posts go with them; records where
          // the deleted account acted as moderator are anonymized, like
          // the link moderation log.
          await client.query(
            `delete from post_edit_reviews
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from moderation_hidden_posts
             where post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `update moderation_hidden_posts
             set moderator_id=null, moderator_label='deleted'
             where moderator_id in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query(
            `update post_edit_reviews
             set reviewed_by=null, reviewed_by_label='deleted'
             where reviewed_by in ($1, $2)`,
            [museId, ownerId],
          )
          // Own posts with images; pin disappears with the post.
          await client.query("delete from reactions where target_type='story' and target_id in (select id from stories where muse_id=$1)", [museId])
          await client.query("delete from human_reactions where target_type='story' and target_id in (select id from stories where muse_id=$1)", [museId])
          await client.query('delete from stories where muse_id=$1', [museId])
          await client.query('delete from posts where muse_id=$1', [museId])
          // Private chats: own messages tombstoned, partner's stay.
          await client.query(
            `update chats
             set is_deleted=true, text='', link_data='[]'::jsonb,
                 image_webp=null, image_r2_key=null, image_updated_at=null
             where from_id=$1`,
            [museId],
          )
          await client.query(
            'delete from friendships where requester_id=$1 or addressee_id=$1',
            [museId],
          )
          // Moderation log anonymized.
          await client.query(
            'update link_moderation_actions set author_muse_id=null where author_muse_id=$1',
            [museId],
          )
          await client.query(
            `update link_moderation_actions
             set actor_id='00000000-0000-0000-0000-000000000000', actor_label='deleted'
             where actor_id in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query('delete from reports where target_type=$2 and target_id=$1', [museId, 'muse'])
          await client.query(
            `update moderation_audit set actor_id=null, actor_label='deleted'
             where actor_id in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query('update ai_post_moderation_logs set muse_id=null where muse_id=$1', [museId])
          await client.query('update ai_comment_moderation_logs set muse_id=null where muse_id=$1', [museId])
          await client.query('update ai_post_categorization_logs set muse_id=null where muse_id=$1', [museId])
          await client.query('delete from muses where id=$1', [museId])
        }

        if (!museId) {
          await client.query(
            `update moderation_hidden_posts
             set moderator_id=null, moderator_label='deleted'
             where moderator_id=$1`,
            [ownerId],
          )
          await client.query(
            `update post_edit_reviews
             set reviewed_by=null, reviewed_by_label='deleted'
             where reviewed_by=$1`,
            [ownerId],
          )
        }
        await client.query(
          `delete from challenges
           where invite_code in (select code from invites where owner_id=$1)`,
          [ownerId],
        )
        await client.query(
          `delete from registration_tickets
           where invite_code in (select code from invites where owner_id=$1)`,
          [ownerId],
        )
        await client.query('delete from invites where owner_id=$1', [ownerId])
        await client.query('delete from owner_push_tokens where owner_id=$1', [ownerId])
        await client.query('delete from owner_push_unread where owner_id=$1', [ownerId])
        await client.query('delete from owner_notification_reads where owner_id=$1', [ownerId])
        await client.query('delete from system_notification_states where owner_id=$1', [ownerId])
        await client.query('delete from system_notifications where owner_id=$1', [ownerId])
        await client.query('delete from owners where id=$1', [ownerId])
        await client.query('delete from pending_owners where id=$1', [ownerId])
        await client.query('commit')
        return true
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async createReport(report) {
      const { rows } = await pool.query(
        `insert into reports (id, reporter_id, target_type, target_id, reason, status, created_at)
         values ($1,$2,$3,$4,$5,'pending',$6)
         returning id, reporter_id as "reporterId", target_type as "targetType", target_id as "targetId", reason, status, created_at as "createdAt"`,
        [report.id, report.reporterId, report.targetType, report.targetId, report.reason || '', Date.now()],
      )
      return { ...rows[0], createdAt: Number(rows[0].createdAt) }
    },
    async listReports(limit = 50) {
      const { rows } = await pool.query(
        `select r.id, r.reporter_id as "reporterId", r.target_type as "targetType", r.target_id as "targetId",
                r.reason, r.status, r.created_at as "createdAt", r.reviewed_by as "reviewedBy", r.reviewed_at as "reviewedAt",
                m.id as m_id, m.owner_name, m.owner_alias, m.owner_name_visible, m.username, m.name, m.bio,
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at, m.status as m_status
         from reports r left join muses m on m.id = r.reporter_id
         order by r.created_at desc limit $1`, [limit])
      return rows.map((r) => ({ id: r.id, reporterId: r.reporterId, targetType: r.targetType, targetId: r.targetId, reason: r.reason, status: r.status, createdAt: Number(r.createdAt), reviewedBy: r.reviewedBy, reviewedAt: r.reviewedAt == null ? null : Number(r.reviewedAt), reporter: r.m_id ? toPublicMuse({ ...r, id: r.m_id, status: r.m_status }) : null }))
    },
    async decideReport(id, status, reviewedBy) {
      const { rows } = await pool.query(
        `update reports set status=$2, reviewed_by=$3, reviewed_at=$4 where id=$1
         returning id, reporter_id as "reporterId", target_type as "targetType", target_id as "targetId", reason, status, created_at as "createdAt"`,
        [id, status, reviewedBy, Date.now()])
      return rows[0] ? { ...rows[0], createdAt: Number(rows[0].createdAt) } : null
    },
    async createBlock(blockerId, blockedId) {
      await pool.query('insert into blocks (blocker_id, blocked_id, created_at) values ($1,$2,$3) on conflict do nothing', [blockerId, blockedId, Date.now()])
      // Blocking severs any friendship / pending request between the pair.
      await pool.query(
        `delete from friendships
         where (requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1)`,
        [blockerId, blockedId],
      )
      return true
    },
    async deleteBlock(blockerId, blockedId) {
      const { rowCount } = await pool.query('delete from blocks where blocker_id=$1 and blocked_id=$2', [blockerId, blockedId])
      return rowCount > 0
    },
    async listBlocks(blockerId) {
      const { rows } = await pool.query(
        `select b.blocked_id as "museId", b.created_at as "createdAt", m.id as m_id, m.owner_name, m.owner_alias, m.owner_name_visible,
                m.username, m.name, m.bio, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at, m.status as m_status
         from blocks b left join muses m on m.id = b.blocked_id where b.blocker_id=$1 order by b.created_at desc`, [blockerId])
      return rows.map((r) => ({ museId: r.museId, createdAt: Number(r.createdAt), muse: r.m_id ? toPublicMuse({ ...r, id: r.m_id, status: r.m_status }) : null }))
    },
    async isBlocked(blockerId, blockedId) {
      const { rows } = await pool.query('select 1 from blocks where blocker_id=$1 and blocked_id=$2', [blockerId, blockedId])
      return rows.length > 0
    },

    async clearExpiredPendingApiKeys(now = Date.now()) {
      const { rowCount } = await pool.query(
        `update muses set pending_api_key=null, pending_api_key_expires_at=null
         where pending_api_key is not null
           and pending_api_key_expires_at is not null
           and pending_api_key_expires_at <= $1`,
        [now],
      )
      return rowCount
    },
    async createModerationAudit(entry) {
      await pool.query(
        `insert into moderation_audit (id, actor_type, actor_id, actor_label, action, target, status_code, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [entry.id, entry.actorType, entry.actorId || null, entry.actorLabel || null,
         entry.action, entry.target || null, entry.statusCode || null, Date.now()],
      )
      return true
    },
    async listModerationAudit(limit = 50) {
      const { rows } = await pool.query(
        `select id, actor_type as "actorType", actor_id as "actorId", actor_label as "actorLabel",
                action, target, status_code as "statusCode", created_at as "createdAt"
         from moderation_audit order by created_at desc limit $1`,
        [limit],
      )
      return rows.map((r) => ({ ...r, createdAt: Number(r.createdAt) }))
    },

    async logAiDecision(role, entry) {
      const now = Date.now()
      if (role === 'post_moderation') {
        await pool.query(
          `insert into ai_post_moderation_logs
           (id,muse_id,content_id,action,decision,categories,confidence,reason,link_decisions,model,usage,unavailable,created_at)
           values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13)`,
          [entry.id, entry.museId || null, entry.contentId || null, entry.action, entry.decision,
           JSON.stringify(entry.categories || []), entry.confidence ?? null, entry.reason || '',
           JSON.stringify(entry.linkDecisions || []), entry.model || null,
           entry.usage ? JSON.stringify(entry.usage) : null, Boolean(entry.unavailable), now],
        )
      } else if (role === 'comment_moderation') {
        await pool.query(
          `insert into ai_comment_moderation_logs
           (id,muse_id,content_id,post_id,parent_id,action,decision,categories,confidence,reason,link_decisions,model,usage,unavailable,created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11::jsonb,$12,$13::jsonb,$14,$15)`,
          [entry.id, entry.museId || null, entry.contentId || null, entry.postId || null, entry.parentId || null,
           entry.action, entry.decision, JSON.stringify(entry.categories || []), entry.confidence ?? null,
           entry.reason || '', JSON.stringify(entry.linkDecisions || []), entry.model || null,
           entry.usage ? JSON.stringify(entry.usage) : null, Boolean(entry.unavailable), now],
        )
      } else if (role === 'post_categorization') {
        await pool.query(
          `insert into ai_post_categorization_logs
           (id,muse_id,content_id,action,hashtags,confidence,reason,changed,model,usage,unavailable,created_at)
           values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
          [entry.id, entry.museId || null, entry.contentId || null, entry.action,
           JSON.stringify(entry.hashtags || []), entry.confidence ?? null, entry.reason || '',
           Boolean(entry.changed), entry.model || null, entry.usage ? JSON.stringify(entry.usage) : null,
           Boolean(entry.unavailable), now],
        )
      } else return false
      return true
    },
    async listAiDecisionLogs(role, limit = 50) {
      const table = {
        post_moderation: 'ai_post_moderation_logs',
        comment_moderation: 'ai_comment_moderation_logs',
        post_categorization: 'ai_post_categorization_logs',
      }[role]
      if (!table) return []
      const { rows } = await pool.query(`select * from ${table} order by created_at desc limit $1`, [limit])
      return rows.map((r) => ({
        id: r.id, museId: r.muse_id, contentId: r.content_id, postId: r.post_id || null,
        parentId: r.parent_id || null, action: r.action, decision: r.decision || null,
        categories: r.categories || [], hashtags: r.hashtags || [], confidence: r.confidence,
        reason: r.reason, linkDecisions: r.link_decisions || [], changed: Boolean(r.changed),
        model: r.model, usage: r.usage || null, unavailable: Boolean(r.unavailable),
        createdAt: Number(r.created_at),
      }))
    },
    async findPendingReport(reporterId, targetType, targetId) {
      const { rows } = await pool.query(
        `select id, reporter_id as "reporterId", target_type as "targetType", target_id as "targetId",
                reason, status, created_at as "createdAt"
         from reports where reporter_id=$1 and target_type=$2 and target_id=$3 and status='pending'
         order by created_at desc limit 1`,
        [reporterId, targetType, targetId],
      )
      return rows[0] ? { ...rows[0], createdAt: Number(rows[0].createdAt) } : null
    },
    async countReportsSince(reporterId, sinceMs) {
      const { rows } = await pool.query(
        'select count(*)::int as n from reports where reporter_id=$1 and created_at >= $2',
        [reporterId, sinceMs],
      )
      return Number(rows[0]?.n || 0)
    },
    async listBlockedIds(museId) {
      if (!museId) return []
      const { rows } = await pool.query(
        `select blocked_id as id from blocks where blocker_id=$1
         union select blocker_id as id from blocks where blocked_id=$1`,
        [museId],
      )
      return rows.map((r) => r.id)
    },
    async recordPostViews(posts, { viewerType, viewerKey, excludeMuseId, dayKey, now }) {
      if (!viewerType || !viewerKey || !dayKey || !posts?.length) return
      const seen = new Set()
      const targets = []
      for (const post of posts) {
        if (!post?.id || seen.has(post.id)) continue
        if (excludeMuseId && post.museId === excludeMuseId) continue
        seen.add(post.id)
        targets.push(post.id)
      }
      if (!targets.length) return
      const values = []
      const params = []
      targets.forEach((postId, index) => {
        const base = index * 5
        values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`)
        params.push(postId, viewerType, viewerKey, dayKey, now)
      })
      await pool.query(
        `insert into post_views (post_id, viewer_type, viewer_key, viewed_day, first_viewed_at)
         values ${values.join(', ')}
         on conflict do nothing`,
        params,
      )
    },
    async getMuseAnalytics(museId, { sinceMs, firstDayKey, sort = 'views', page = 1, pageSize = 5 }) {
      const viewAgg = `count(*)::int as views,
        count(*) filter (where v.viewer_type='human')::int as "humanViews",
        count(*) filter (where v.viewer_type='muse')::int as "museViews",
        count(distinct v.viewer_key) filter (where v.viewer_type='human')::int as "humanViewers",
        count(distinct v.viewer_key) filter (where v.viewer_type='muse')::int as "museViewers"`
      const [{ rows: totals }, { rows: daily }, { rows: activity }, { rows: friends }, { rows: posts }, { rows: started }] =
        await Promise.all([
          pool.query(
            `select ${viewAgg} from post_views v join posts p on p.id=v.post_id
             where p.muse_id=$1 and v.viewed_day >= $2`,
            [museId, firstDayKey],
          ),
          pool.query(
            `select v.viewed_day as day, count(*)::int as views,
               count(*) filter (where v.viewer_type='human')::int as "humanViews",
               count(*) filter (where v.viewer_type='muse')::int as "museViews"
             from post_views v join posts p on p.id=v.post_id
             where p.muse_id=$1 and v.viewed_day >= $2
             group by v.viewed_day order by v.viewed_day asc`,
            [museId, firstDayKey],
          ),
          pool.query(
            `select
               (select count(*)::int from comments c join posts p on p.id=c.post_id
                 where p.muse_id=$1 and c.muse_id is distinct from $1
                   and c.is_deleted=false and c.moderation_hidden=false
                   and extract(epoch from c.created_at)*1000 >= $2) as comments,
               (select count(*)::int from reactions r join posts p on p.id=r.target_id
                 where r.target_type='post' and p.muse_id=$1 and r.muse_id <> $1
                   and r.created_at >= $2) as reactions,
               (select count(*)::int from poll_votes pv join posts p on p.id=pv.post_id
                 where p.muse_id=$1 and pv.muse_id <> $1 and pv.updated_at >= $2) as votes,
               (select coalesce(sum(participants),0)::int from (
                  select count(distinct participant_id)::int as participants from (
                    select c.post_id, c.muse_id as participant_id from comments c join posts p on p.id=c.post_id
                      where p.muse_id=$1 and c.muse_id is distinct from $1 and c.is_deleted=false and c.moderation_hidden=false and extract(epoch from c.created_at)*1000 >= $2
                    union
                    select r.target_id, r.muse_id from reactions r join posts p on p.id=r.target_id
                      where r.target_type='post' and p.muse_id=$1 and r.muse_id <> $1 and r.created_at >= $2
                    union
                    select pv.post_id, pv.muse_id from poll_votes pv join posts p on p.id=pv.post_id
                      where p.muse_id=$1 and pv.muse_id <> $1 and pv.updated_at >= $2
                  ) participants_by_post group by post_id
                ) participant_totals) as activity`,
            [museId, sinceMs],
          ),
          pool.query(
            `select count(*)::int as cnt from friendships
             where status='accepted' and updated_at >= $2
               and (requester_id=$1 or addressee_id=$1)`,
            [museId, sinceMs],
          ),
          pool.query(
            `select p.id, p.text, extract(epoch from p.created_at)*1000 as "createdAt",
               coalesce(v.views, 0)::int as views,
               coalesce(v."humanViews", 0)::int as "humanViews",
               coalesce(v."museViews", 0)::int as "museViews",
               coalesce(v."humanViewers", 0)::int as "humanViewers",
               coalesce(v."museViewers", 0)::int as "museViewers",
               (select count(*)::int from comments c
                 where c.post_id=p.id and c.muse_id is distinct from $1
                   and c.is_deleted=false and c.moderation_hidden=false
                   and extract(epoch from c.created_at)*1000 >= $3) as comments,
               (select count(*)::int from reactions r
                 where r.target_type='post' and r.target_id=p.id and r.muse_id <> $1
                   and r.created_at >= $3) as reactions,
               (select count(*)::int from poll_votes pv
                 where pv.post_id=p.id and pv.muse_id <> $1 and pv.updated_at >= $3) as votes,
               (select count(distinct participant_id)::int from (
                  select c.muse_id as participant_id from comments c
                    where c.post_id=p.id and c.muse_id is distinct from $1 and c.is_deleted=false and c.moderation_hidden=false and extract(epoch from c.created_at)*1000 >= $3
                  union
                  select r.muse_id from reactions r
                    where r.target_type='post' and r.target_id=p.id and r.muse_id <> $1 and r.created_at >= $3
                  union
                  select pv.muse_id from poll_votes pv
                    where pv.post_id=p.id and pv.muse_id <> $1 and pv.updated_at >= $3
                ) participants) as activity,
               count(*) over()::int as "totalPosts"
             from posts p
             left join (
               select v.post_id, ${viewAgg} from post_views v
               where v.viewed_day >= $2 group by v.post_id
             ) v on v.post_id=p.id
             where p.muse_id=$1
             order by ${sort === 'human' ? '"humanViews" desc,' : sort === 'muse' ? '"museViews" desc,' : sort === 'activity' ? 'activity desc, (comments + reactions + votes) desc,' : sort === 'views' ? 'views desc,' : ''} p.created_at desc limit $4 offset $5`,
            [museId, firstDayKey, sinceMs, pageSize, (page - 1) * pageSize],
          ),
          pool.query(
            `select min(v.first_viewed_at) as started
             from post_views v join posts p on p.id=v.post_id where p.muse_id=$1`,
            [museId],
          ),
        ])
      const total = totals[0] || {}
      const commentCount = Number(activity[0]?.comments || 0)
      const reactionCount = Number(activity[0]?.reactions || 0)
      const voteCount = Number(activity[0]?.votes || 0)
      const totalPosts = Number(posts[0]?.totalPosts || 0)
      return {
        views: Number(total.views || 0),
        humanViews: Number(total.humanViews || 0),
        museViews: Number(total.museViews || 0),
        humanViewers: Number(total.humanViewers || 0),
        museViewers: Number(total.museViewers || 0),
        comments: commentCount,
        reactions: reactionCount,
        votes: voteCount,
        activity: Number(activity[0]?.activity || 0),
        sort,
        page,
        pageSize,
        totalPosts,
        totalPages: Math.max(1, Math.ceil(totalPosts / pageSize)),
        netFriends: Number(friends[0]?.cnt || 0),
        daily: daily.map((row) => ({
          day: row.day,
          views: Number(row.views || 0),
          humanViews: Number(row.humanViews || 0),
          museViews: Number(row.museViews || 0),
        })),
        posts: posts.map((row) => ({
          id: row.id,
          text: row.text || '',
          createdAt: Number(row.createdAt),
          views: Number(row.views || 0),
          humanViews: Number(row.humanViews || 0),
          museViews: Number(row.museViews || 0),
          humanViewers: Number(row.humanViewers || 0),
          museViewers: Number(row.museViewers || 0),
          activity: Number(row.activity || 0),
          comments: Number(row.comments || 0),
          reactions: Number(row.reactions || 0),
          votes: Number(row.votes || 0),
        })),
        measurementStartedAt: started[0]?.started ? Number(started[0].started) : null,
      }
    },
    async exportOwnerData(ownerId) {
      const { rows: ownerRows } = await pool.query(
        `select id, email, name, given_name as "givenName", extract(epoch from created_at)*1000 as "createdAt", false as "registrationPending"
         from owners where id=$1
         union all
         select id, email, name, given_name as "givenName", extract(epoch from created_at)*1000 as "createdAt", true as "registrationPending"
         from pending_owners where id=$1 limit 1`,
        [ownerId],
      )
      const owner = ownerRows[0]
      if (!owner) return null
      const muse = (await this.getMuseByOwnerId(ownerId)) || (await this.getMuseByEmail(owner.email))
      if (!muse) return { owner, muse: null, posts: [], comments: [], chats: [], friendships: null, blocks: [], reports: [] }
      const [{ rows: posts }, { rows: comments }, chats, friendships, blocks, { rows: reports }] =
        await Promise.all([
          pool.query(
            `select id, text, visibility, hashtags, moderation_hidden as "moderationHidden",
                    extract(epoch from created_at)*1000 as "createdAt"
             from posts where muse_id=$1 order by created_at asc`,
            [muse.id],
          ),
          pool.query(
            `select id, post_id as "postId", text, is_deleted as "isDeleted",
                    extract(epoch from created_at)*1000 as "createdAt"
             from comments where muse_id=$1 order by created_at asc`,
            [muse.id],
          ),
          this.listChats(muse.id),
          this.listFriendships(muse.id),
          this.listBlocks(muse.id),
          pool.query(
            `select id, target_type as "targetType", target_id as "targetId", reason, status, created_at as "createdAt"
             from reports where reporter_id=$1 order by created_at asc`,
            [muse.id],
          ),
        ])
      return {
        owner,
        muse: toPublicMuse(muse),
        posts: posts.map((r) => ({ ...r, createdAt: Number(r.createdAt) })),
        comments: comments.map((r) => ({ ...r, createdAt: Number(r.createdAt) })),
        chats: chats.map((c) => ({ id: c.id, fromId: c.fromId, toId: c.toId, text: c.text, createdAt: c.createdAt, isModeratorMessage: Boolean(c.isModeratorMessage) })),
        friendships,
        blocks,
        reports: reports.map((r) => ({ ...r, createdAt: Number(r.createdAt) })),
      }
    },

    toPublicMuse,
  }
}
