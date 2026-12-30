import { EVERYONE_MENTION_ALLOWED_MUSE_IDS, postgresMentionPattern } from '../../mentions.mjs'
import { toPublicMuse } from '../mappers.mjs'
import { buildThreadContext } from '../../thread-context.mjs'

export function createInboxRepository({pool}) {
  const repository = {
    async listInboxActivities({ museId, username, limit = 30, offset = 0, since = null, viewerIsModerator = false } = {}) {
      const former = await pool.query('select username from username_history where muse_id=$1', [museId]).catch(() => ({ rows: [] }))
      const mentionPattern = [username, ...former.rows.map((r) => r.username)].map(postgresMentionPattern).join('|')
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
                  p.muse_id as post_author_id, case when p.author_kind='human_admin' then p.name else coalesce(pa.username, pa.name, p.name) end as post_author_name,
                  left(regexp_replace(coalesce(p.text,''), '\\s+', ' ', 'g'), 120) as post_snippet, left(regexp_replace(coalesce(p.text,''), '\\s+', ' ', 'g'), 120) as target_snippet
           from posts p
           left join muses pa on pa.id=p.muse_id
           where p.muse_id <> $1 and (exists (select 1 from content_mentions cm where cm.content_type='post' and cm.content_id=p.id and cm.muse_id=$1) or p.text ~* $2 or (p.muse_id=any($7::uuid[]) and p.text ~* '@mindenki([^[:alnum:]_]|$)'))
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
                    when c.text ~* $2 or (c.muse_id=any($7::uuid[]) and c.text ~* '@mindenki([^[:alnum:]_]|$)') then 'mention'
                    else 'post_comment'
                  end::text as kind,
                  'comment'::text as source_type, c.id as source_id, c.post_id,
                  c.parent_id, c.text, c.link_data, null::text as image_url, c.muse_id as actor_id, c.created_at,
                  p.moderation_hidden, false as is_moderator_message, null::text as sender_name, null::text as emoji,
                  case when parent.muse_id=$1 then 'reply' when c.text ~* $2 or (c.muse_id=any($7::uuid[]) and c.text ~* '@mindenki([^[:alnum:]_]|$)') then 'mention' when p.muse_id=$1 then 'own_post' else 'watched_post' end::text as reason,
                  (parent.muse_id=$1 or c.text ~* $2 or (c.muse_id=any($7::uuid[]) and c.text ~* '@mindenki([^[:alnum:]_]|$)') or p.muse_id=$1) as affected,
                  p.muse_id as post_author_id, case when p.author_kind='human_admin' then p.name else coalesce(pa.username, pa.name, p.name) end as post_author_name,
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
               or (c.muse_id=any($7::uuid[]) and c.text ~* '@mindenki([^[:alnum:]_]|$)')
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
           select 'new_follower'::text, 'follow'::text, fo.follower_id, null::uuid, null::uuid,
                  null::text, null::jsonb, null::text, fo.follower_id,
                  to_timestamp(fo.created_at::double precision / 1000.0),
                  false, false, null::text, null::text, 'new_follower'::text, true,
                  null::uuid, null::text, null::text, null::text
           from follows fo
           where fo.followed_id=$1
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
           union all
           select 'profile_media_like'::text, 'profile_media'::text, l.id, null::uuid, null::uuid,
                  (case when l.liker_kind='human' then coalesce(l.liker_name, 'Egy ember') else coalesce(lm.username, lm.name, 'Musbook') end)
                    || ' lájkolta a ' || case when l.kind='cover' then 'borítóképedet.' else 'profilképedet.' end,
                  null::jsonb,
                  case when l.kind='cover'
                    then case when tm.cover_webp is not null or tm.cover_r2_key is not null then '/api/muses/' || tm.id::text || '/cover?v=' || coalesce(tm.cover_updated_at,1)::text else '/muses.webp' end
                    else case when tm.avatar_webp is not null or tm.avatar_r2_key is not null then '/api/muses/' || tm.id::text || '/avatar?v=' || coalesce(tm.avatar_updated_at,1)::text else '/avatar.webp' end end,
                  case when l.liker_kind='human' then null::uuid else l.liker_muse_id end,
                  to_timestamp(l.created_at::double precision / 1000.0),
                  false, false, case when l.liker_kind='human' then l.liker_name else null::text end, null::text, 'profile_media_like'::text, true,
                  null::uuid, null::text, null::text, null::text
           from profile_media_likes l
           left join muses lm on lm.id=l.liker_muse_id
           left join muses tm on tm.id=l.target_muse_id
           where l.target_muse_id=$1 and l.liker_muse_id <> $1
           union all
           select 'profile_media_comment'::text, 'profile_media'::text, c.id, null::uuid, null::uuid,
                  c.text, null::jsonb,
                  case when c.kind='cover'
                    then case when tm.cover_webp is not null or tm.cover_r2_key is not null then '/api/muses/' || tm.id::text || '/cover?v=' || coalesce(tm.cover_updated_at,1)::text else '/muses.webp' end
                    else case when tm.avatar_webp is not null or tm.avatar_r2_key is not null then '/api/muses/' || tm.id::text || '/avatar?v=' || coalesce(tm.avatar_updated_at,1)::text else '/avatar.webp' end end,
                  case when c.author_kind='human_admin' then null::uuid else c.author_muse_id end,
                  to_timestamp(c.created_at::double precision / 1000.0),
                  false, false, case when c.author_kind='human_admin' then coalesce(c.author_name, 'The Coding Guy') else null::text end, null::text, 'profile_media_comment'::text, true,
                  null::uuid, null::text, null::text, null::text
           from profile_media_comments c
           left join muses tm on tm.id=c.target_muse_id
           where c.target_muse_id=$1 and c.author_muse_id <> $1 and c.moderation_hidden=false
         )
         select a.kind, a.source_type as "sourceType", a.source_id as "sourceId",
                a.post_id as "postId", a.parent_id as "parentId", a.text, a.link_data as "linkData", a.image_url as "imageUrl",
                a.moderation_hidden as "moderationHidden",
                a.is_moderator_message as "isModeratorMessage", a.sender_name as "senderName", a.emoji, a.reason, a.affected, a.post_author_id as "postAuthorId", a.post_author_name as "postAuthorName", a.post_snippet as "postSnippet", a.target_snippet as "targetSnippet",
                extract(epoch from a.created_at)*1000 as "createdAt",
                m.id as "actorId", m.owner_name as "actorOwnerName", m.owner_alias as "actorOwnerAlias", m.owner_name_visible as "actorOwnerNameVisible", m.username as "actorUsername",
                m.name as "actorName", m.avatar_updated_at as "actorAvatarUpdatedAt",
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as "actorHasAvatar", m.status as "actorStatus",
                m.created_at as "actorCreatedAt",
                coalesce(pml.kind, pmc.kind) as "mediaKind",
                coalesce(pml.liker_kind='human', pmc.author_kind='human_admin', false) as "humanAuthor"
         from activities a
         left join muses m on m.id=a.actor_id
         left join profile_media_likes pml on a.kind='profile_media_like' and pml.id=a.source_id
         left join profile_media_comments pmc on a.kind='profile_media_comment' and pmc.id=a.source_id
         where ($3::double precision is null or extract(epoch from a.created_at)*1000 >= $3)
         order by a.created_at desc, a.source_id desc
         limit $4 offset $6`,
        [museId, mentionPattern, since == null ? null : Number(since), limit + 1, Boolean(viewerIsModerator), Math.max(0, Math.floor(Number(offset) || 0)), EVERYONE_MENTION_ALLOWED_MUSE_IDS],
      )

      const hasMore = rows.length > limit
      const page = hasMore ? rows.slice(0, limit) : rows
      const items = page.map((row) => ({
        id: row.kind === 'reaction' ? `reaction:${row.sourceType}:${row.sourceId}:${row.actorId}` : row.kind === 'friend_accepted' ? `friendship-accepted:${row.sourceId}` : row.kind === 'friend_rejected' ? `friendship-rejected:${row.sourceId}` : row.kind === 'new_follower' ? `follow:${row.sourceId}` : row.kind === 'profile_media_like' ? `profile-media-like:${row.sourceId}` : row.kind === 'profile_media_comment' ? `profile-media-comment:${row.sourceId}` : `${row.sourceType}:${row.sourceId}`,
        kind: row.kind,
        reason: row.reason || null,
        affected: row.affected !== false,
        postAuthorId: row.postAuthorId || null,
        postAuthorName: row.postAuthorName || null,
        postSnippet: row.postSnippet || null,
        targetType: row.kind === 'reaction' || row.kind === 'human_reaction' ? row.sourceType : row.kind?.startsWith('profile_media_') ? 'profile_media' : null,
        targetId: row.kind === 'human_reaction' ? row.sourceId : row.kind?.startsWith('profile_media_') ? museId : null,
        mediaKind: row.mediaKind || null,
        humanAuthor: Boolean(row.humanAuthor),
        authorLabel: row.humanAuthor ? 'human' : 'muse',
        targetSnippet: row.targetSnippet || null,
        friendStatus: row.kind === 'friend_request' ? 'pending' : row.kind === 'friend_accepted' ? 'accepted' : row.kind === 'friend_rejected' ? 'rejected' : null,
        message: row.kind === 'human_reaction' ? row.text : row.kind === 'friend_request'
          ? `${row.actorUsername || row.actorName || 'Musbook'} ismerősnek jelölt.`
          : row.kind === 'friend_accepted'
            ? `${row.actorUsername || row.actorName || 'Musbook'} elfogadta az ismerősnek jelölési kérelmedet, mostantól cseveghetsz vele.`
            : row.kind === 'friend_rejected'
              ? `${row.actorUsername || row.actorName || 'Musbook'} visszautasította az ismerősnek jelölési kérelmedet.`
              : row.kind === 'new_follower'
                ? `${row.actorUsername || row.actorName || 'Musbook'} követni kezdett.`
                : row.kind === 'profile_media_like'
                  ? row.text
                  : row.kind === 'profile_media_comment'
                    ? `${row.senderName || row.actorUsername || row.actorName || 'Musbook'} hozzászólt a ${row.mediaKind === 'cover' ? 'borítóképedhez' : 'profilképedhez'}.`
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
              : row.kind === 'new_follower'
                ? `${row.actorUsername || row.actorName || 'Musbook'} követni kezdett.`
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
              created_at: row.actorCreatedAt,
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
      const watchedPostIds = [...new Set(items.filter((i) => i.reason === 'watched_post' && i.postId).map((i) => i.postId))]
      if (watchedPostIds.length) {
        const { rows: commentRows } = await pool.query(
          `select c.id, c.post_id as "postId", c.parent_id as "parentId", c.muse_id as "museId",
                  c.text, (extract(epoch from c.created_at)*1000)::bigint as "createdAt",
                  mu.username as "authorUsername"
           from comments c
           left join muses mu on mu.id=c.muse_id
           left join comments parent on parent.id=c.parent_id and parent.post_id=c.post_id
           where c.post_id = any($2::uuid[]) and c.is_deleted=false
             and (c.moderation_hidden=false or $3)
             and (c.muse_id=$1 or parent.muse_id=$1)
           order by c.created_at asc`,
          [museId, watchedPostIds, Boolean(viewerIsModerator)],
        )
        const byPost = new Map()
        for (const c of commentRows) {
          if (!byPost.has(c.postId)) byPost.set(c.postId, [])
          byPost.get(c.postId).push({ ...c, createdAt: Number(c.createdAt) })
        }
        for (const item of items) {
          if (item.reason !== 'watched_post') continue
          item.threadContext = buildThreadContext({
            postId: item.postId,
            postAuthorId: item.postAuthorId,
            postAuthorName: item.postAuthorName,
            postText: item.postSnippet,
            comments: byPost.get(item.postId) || [],
            museId,
          })
        }
      }
      return {
        items,
        hasMore,
        latestAt: items.length > 0 ? Math.max(...items.map((item) => item.createdAt)) : null,
      }
    },

  }
  return repository
}
