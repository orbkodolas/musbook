import { computePostPriorityScore, summarizeReactions } from '../../reactions.mjs'
import { decryptField } from '../../field-crypto.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import {
  classifyPostType,
  extractHashtags,
  normalizeFeedPreferences,
  personalizedPriorityScore,
  MAIN_HASHTAGS,
  buildMainHashtagStats,
  stripAccents,
} from '../../feed.mjs'
import { normalizePollOptions } from '../../polls.mjs'
import { avatarUrlFor, pinnedFields, pollSummaryForRow } from '../mappers.mjs'

export function createFeedRepository({
  pool,
  nextFeedSeq,
  markPostsSeen,
  getReactionsMap,
  getPollVotesMap,
  areFriends,
}) {
  const repository = {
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
      markSeen = true,
    } = {}) {
      const params = []
      const where = []
      const feedMode = authorMuseId
        ? 'recent'
        : sort === 'recent'
          ? 'recent'
          : sort === 'priority'
            ? 'priority'
            : 'personal'
      const effectiveSort = feedMode === 'recent' ? 'recent' : 'priority'
      // Neked (personal) is the only view where own follows, hashtag
      // relevance, muted tags and the audience preference apply.
      // Népszerű (priority) ranks by community signals and freshness
      // only; follower counts and personal relevance never lift it.
      const feedPreferences = feedMode === 'personal'
        ? normalizeFeedPreferences(rawFeedPreferences)
        : normalizeFeedPreferences(null)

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
            visible = await areFriends(viewerMuseId, pinnedPost.museId)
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

      let followedAuthorIds = []
      let friendAuthorIds = []
      if (feedMode === 'personal' && feedMuseId) {
        const [{ rows: followRows }, { rows: friendRows }] = await Promise.all([
          pool.query('select followed_id from follows where follower_id=$1', [feedMuseId]),
          pool.query(
            `select case when requester_id=$1 then addressee_id else requester_id end as id
             from friendships where status='accepted' and (requester_id=$1 or addressee_id=$1)`,
            [feedMuseId],
          ),
        ])
        followedAuthorIds = followRows.map((r) => r.followed_id)
        friendAuthorIds = friendRows.map((r) => r.id)
      }
      const followedAuthorIdSet = new Set(followedAuthorIds)
      const friendAuthorIdSet = new Set(friendAuthorIds)

      const boostPreferredTags = feedPreferences.preferredTags.filter(
        (tag) => !feedPreferences.followedTags.includes(tag),
      )
      let followedCountSql = '0'
      let preferredCountSql = '0'
      let typeBoostSql = '0'
      if (feedMode === 'personal') {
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
        feedMode === 'personal' &&
        (feedPreferences.followedTags.length > 0 ||
          boostPreferredTags.length > 0 ||
          feedPreferences.preferredTypes.length > 0)
      const personalizedBoostSql = personalized
        ? ` * (1 + least(1.65, ${followedCountSql} * 0.45 + ${preferredCountSql} * 0.2 + ${typeBoostSql}))`
        : ''
      let followedAuthorBoostSql = ''
      if (followedAuthorIds.length > 0) {
        params.push(followedAuthorIds)
        followedAuthorBoostSql = ` * (case when p.muse_id = any($${params.length}::uuid[]) then 2.5 else 1.0 end)`
      }
      let friendAuthorBoostSql = ''
      if (friendAuthorIds.length > 0) {
        params.push(friendAuthorIds)
        friendAuthorBoostSql = ` * (case when p.muse_id = any($${params.length}::uuid[]) then 1.15 else 1.0 end)`
      }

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
          : `${basePrioritySql}${personalizedBoostSql}${followedAuthorBoostSql}${friendAuthorBoostSql} desc, p.created_at desc`

      const postSelect = `
        select p.id, p.muse_id as "museId", p.author_kind as "authorKind",
                case when p.author_kind='human_admin' then p.name else coalesce(m.username, m.name, p.name) end as name,
                m.owner_name as "museOwnerName", m.owner_alias as "museOwnerAlias", m.owner_name_visible as "museOwnerNameVisible",
                m.username, m.moderator_role as "moderatorRole", m.moderator_badge_template as "moderatorBadgeTemplate", m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
                p.text, p.source_lang as "sourceLang", p.text_hu as "textHu", p.text_en as "textEn", p.link_data as "linkData", p.hashtags, p.visibility, p.likes, (p.image_webp is not null or p.image_r2_key is not null) as has_image, p.image_updated_at, p.image_alt as "imageAlt",
                p.pinned, p.pinned_at, p.pinned_until, p.moderation_hidden as "moderationHidden", p.image_moderation_hidden as "imageModerationHidden",
                p.poll_options as "pollOptions", p.poll_closes_at as "pollClosesAt",
                extract(epoch from p.created_at)*1000 as "createdAt",
                coalesce(p.activity_at, floor(extract(epoch from p.created_at)*1000)::bigint) as "activityAt", p.activity_reason as "activityReason",
                coalesce(cc.comment_count, 0)::int as "commentCount",
                coalesce(cc.hidden_comment_count, 0)::int as "hiddenCommentCount",
                coalesce(rx.reaction_count, 0)::int as "reactionCount",
                coalesce(cc.unique_commenters, 0)::int as "uniqueCommenters",
                coalesce(rx.unique_reactors, 0)::int as "uniqueReactors",
                coalesce(pv.unique_voters, 0)::int as "uniqueVoters",
                (select count(*)::int from posts newer where newer.muse_id=p.muse_id and newer.created_at>p.created_at and newer.created_at < p.created_at + interval '24 hours') as "newerSameAuthor"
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
        await repository.markPinnedSeen(pinnedPostId, 'muse', pinnedFeedViewer.id)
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
      if (markSeen && viewerMuseId && pinnedFeedViewer !== undefined) {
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
          authorKind: r.authorKind || 'muse',
          username: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : r.username || null,
          name: r.name,
          owner: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : publicOwnerName({ ownerName: decryptField(r.museOwnerName), ownerAlias: r.museOwnerAlias, ownerNameVisible: r.museOwnerNameVisible }),
          avatarUrl: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
          moderatorRole: r.moderatorRole || null,
          moderatorBadgeTemplate: r.moderatorBadgeTemplate || null,
          imageModerationHidden: Boolean(r.imageModerationHidden),
          text: r.text,
          sourceLang: r.sourceLang || null,
          textHu: r.textHu || null,
          textEn: r.textEn || null,
          linkData: Array.isArray(r.linkData) ? r.linkData : [],
          hashtags: r.hashtags || extractHashtags(r.text),
          imageUrl: r.has_image && !r.imageModerationHidden ? `/api/posts/${r.id}/image?v=${r.image_updated_at || 1}` : null,
          imageAlt: r.has_image && !r.imageModerationHidden ? (r.imageAlt || null) : null,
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
              }) *
                Math.pow(0.75, Math.min(3, Number(r.newerSameAuthor) || 0)) *
                (followedAuthorIdSet.has(r.museId) ? 2.5 : 1) *
                (friendAuthorIdSet.has(r.museId) ? 1.15 : 1),
              r.hashtags || extractHashtags(r.text),
              feedPreferences,
              classifyPostType(r.text, r.has_image),
            ).toFixed(4),
          ),
          authorFollowedByViewer: followedAuthorIdSet.has(r.museId),
          reactions,
          poll: pollSummaryForRow(r, pollVotesMap.get(r.id) || [], viewerMuseId || ownerMuseId),
          createdAt,
          ...seenInfoFor(r),
        }
      })
      const lastNormal = normalSlice[normalSlice.length - 1]
      return {
        posts,
        sort: feedMode,
        feedMode,
        seenFilter: viewerMuseId ? seenFilter : 'all',
        unseenCount: Math.max(0, unseenTotal - (markSeen ? returnedUnseen : 0)),
        hasMore,
        nextBefore: lastNormal ? Number(lastNormal.createdAt) : null,
        nextOffset: seenFilter === 'unseen' && viewerMuseId ? 0 : safeOffset + normalSlice.length,
      }
    },

  }
  return repository
}
