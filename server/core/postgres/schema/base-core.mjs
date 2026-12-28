// Base tables for a fresh database (owners, muses, posts, comments,
// chats, stories and the rest of the pre-v14 shape), followed in
// runMigrations by content backfills, the owner split, base upgrades
// and then every versioned step. One query, as before the split.
export const BASE_CORE_SQL = `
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
    `

export async function runBaseCore(pool) {
  await pool.query(BASE_CORE_SQL)
}
