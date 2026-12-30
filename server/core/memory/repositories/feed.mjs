import { computePostPriorityScore } from '../../reactions.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import {
  classifyPostType,
  extractHashtags,
  hasMutedHashtag,
  normalizeFeedPreferences,
  personalizedPriorityScore,
  stripAccents,
  MAIN_HASHTAGS,
  buildMainHashtagStats,
} from '../../feed.mjs'
import { scanContentLinks } from '../../link-safety.mjs'

export function createMemoryFeedRepository({state, save, nextFeedSeq, markPostsSeen, seenInfoFor, postImageUrlFor, pinnedFields, pollSummaryFor, avatarUrlFor, getReactionsSummary}) {
  const repository = {
    async markPinnedSeen(postId, viewerType, viewerId) {
      if (!postId || !viewerType || !viewerId) return false
      state.pinnedSeen = state.pinnedSeen || []
      const exists = state.pinnedSeen.some(
        (seen) => seen.postId === postId && seen.viewerType === viewerType && seen.viewerId === viewerId,
      )
      if (!exists) {
        state.pinnedSeen.push({ postId, viewerType, viewerId, seenAt: Date.now() })
        save()
      }
      return true
    },

    async markAllPostsSeen(museId) {
      const muse = state.muses.find((m) => m.id === museId)
      if (!muse) return false
      muse.feedSeenBaselineAt = nextFeedSeq()
      save()
      return true
    },

    async listMainHashtagStats({
      viewerMuseId = null,
      ownerMuseId = null,
      viewerIsModerator = false,
      excludedAuthorIds = [],
      now = Date.now(),
    } = {}) {
      const friendIds = new Set(viewerMuseId ? [viewerMuseId] : [])
      if (viewerMuseId) {
        for (const f of state.friendships) {
          if (f.status !== 'accepted') continue
          if (f.requesterId === viewerMuseId) friendIds.add(f.addresseeId)
          if (f.addresseeId === viewerMuseId) friendIds.add(f.requesterId)
        }
      }
      const excluded = new Set(excludedAuthorIds)
      const visible = state.posts.filter((post) => {
        if (excluded.has(post.museId)) return false
        if (post.moderationHidden && !viewerIsModerator && post.museId !== viewerMuseId && post.museId !== ownerMuseId) return false
        const visibility = post.visibility || 'public'
        return visibility === 'public' ||
          (ownerMuseId && post.museId === ownerMuseId) ||
          (viewerMuseId && friendIds.has(post.museId))
      })
      const mainKeys = new Set(MAIN_HASHTAGS.map((tag) => stripAccents(tag)))
      const since = now - 7 * 24 * 60 * 60 * 1000
      const rows = new Map()
      for (const post of visible) {
        for (const key of new Set(post.hashtags || extractHashtags(post.text))) {
          if (!mainKeys.has(key)) continue
          const row = rows.get(key) || { key, postCount: 0, postsLast7Days: 0, latestPostAt: null }
          row.postCount += 1
          if (Number(post.createdAt) >= since) row.postsLast7Days += 1
          row.latestPostAt = Math.max(row.latestPostAt || 0, Number(post.createdAt) || 0) || null
          rows.set(key, row)
        }
      }
      return {
        totalVisiblePosts: visible.length,
        hashtagStats: buildMainHashtagStats([...rows.values()], visible.length),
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
      const friendIds = new Set()
      if (viewerMuseId) {
        friendIds.add(viewerMuseId)
        for (const f of state.friendships) {
          if (f.status !== 'accepted') continue
          if (f.requesterId === viewerMuseId) friendIds.add(f.addresseeId)
          if (f.addresseeId === viewerMuseId) friendIds.add(f.requesterId)
        }
      }

      const feedMuseId = viewerMuseId || ownerMuseId
      const feedFriendIds = new Set(feedMuseId ? [feedMuseId] : [])
      if (feedMuseId) {
        for (const f of state.friendships) {
          if (f.status !== 'accepted') continue
          if (f.requesterId === feedMuseId) feedFriendIds.add(f.addresseeId)
          if (f.addresseeId === feedMuseId) feedFriendIds.add(f.requesterId)
        }
      }

      const followedIds = new Set(
        feedMode === 'personal' && feedMuseId
          ? (state.follows || []).filter((f) => f.followerId === feedMuseId).map((f) => f.followedId)
          : [],
      )

      const counts = new Map()
      const hiddenCounts = new Map()
      for (const c of state.comments) {
        if (c.isDeleted) continue
        // Hybrid moderation display: the public comment counter never
        // counts moderation-hidden comments; their number is reported
        // separately so the comment section can flag them under review.
        if (c.moderationHidden) hiddenCounts.set(c.postId, (hiddenCounts.get(c.postId) || 0) + 1)
        else counts.set(c.postId, (counts.get(c.postId) || 0) + 1)
      }

      const rxCounts = new Map()
      for (const r of state.reactions || []) {
        if (r.targetType === 'post') {
          rxCounts.set(r.targetId, (rxCounts.get(r.targetId) || 0) + 1)
        }
      }
      const authorByPost = new Map(state.posts.map((p) => [p.id, p.museId]))
      const uniqueSets = { commenters: new Map(), voters: new Map(), reactors: new Map() }
      const addUnique = (kind, postId, museId) => {
        if (!museId || museId === authorByPost.get(postId)) return
        if (!uniqueSets[kind].has(postId)) uniqueSets[kind].set(postId, new Set())
        uniqueSets[kind].get(postId).add(museId)
      }
      for (const c of state.comments) if (!c.isDeleted && !c.moderationHidden) addUnique('commenters', c.postId, c.museId)
      for (const r of state.reactions || []) if (r.targetType === 'post') addUnique('reactors', r.targetId, r.museId)
      for (const v of state.pollVotes || []) addUnique('voters', v.postId, v.museId)
      const scoreFor = (post) => {
        const newerSameAuthor = state.posts.filter((other) => other.museId === post.museId && Number(other.createdAt) > Number(post.createdAt) && Number(other.createdAt) - Number(post.createdAt) < 24 * 3600000).length
        const diversity = Math.pow(0.75, Math.min(3, newerSameAuthor))
        const friendBoost = feedMode === 'personal' && feedMuseId && post.museId !== feedMuseId && feedFriendIds.has(post.museId) ? 1.15 : 1
        const followedBoost = feedMode === 'personal' && post.museId !== feedMuseId && followedIds.has(post.museId) ? 2.5 : 1
        return personalizedPriorityScore(
          computePostPriorityScore({
            reactionCount: rxCounts.get(post.id) || 0,
            commentCount: counts.get(post.id) || 0,
            uniqueCommenters: uniqueSets.commenters.get(post.id)?.size || 0,
            uniqueVoters: uniqueSets.voters.get(post.id)?.size || 0,
            uniqueReactors: uniqueSets.reactors.get(post.id)?.size || 0,
            createdAt: post.createdAt,
            now,
          }) * diversity * friendBoost * followedBoost,
          post.hashtags || extractHashtags(post.text),
          feedPreferences,
          classifyPostType(post.text, Boolean(post.imageBase64 || post.imageR2Key)),
        )
      }

      const now = Date.now()
      const filtered = state.posts
        .filter((p) => {
          if (authorMuseId && p.museId !== authorMuseId) return false
          // Moderation-hidden posts: only the author (Muse or its owner)
          // and the moderator may see them, in feed, search and profile.
          if (
            p.moderationHidden &&
            !viewerIsModerator &&
            p.museId !== viewerMuseId &&
            p.museId !== ownerMuseId
          ) {
            return false
          }
          const vis = p.visibility || 'public'
          if (vis === 'public') return true
          if (ownerMuseId && p.museId === ownerMuseId) return true
          if (viewerMuseId && friendIds.has(p.museId)) return true
          return false
        })
        .filter((p) => !hasMutedHashtag(p.hashtags || extractHashtags(p.text), feedPreferences))
        .filter(
          (p) =>
            feedPreferences.audience !== 'friends' ||
            !feedMuseId ||
            feedFriendIds.has(p.museId),
        )
        .filter((p) => (effectiveSort === 'recent' && before ? Number(p.createdAt) < Number(before) : true))
        .filter((p) => !searchTag || (p.hashtags || extractHashtags(p.text)).includes(searchTag))
        .filter((p) => !searchQuery || stripAccents(String(p.text || '').toLowerCase()).includes(searchQuery) || (p.hashtags || extractHashtags(p.text)).some((t) => t.includes(searchQuery.replace(/^#/, ''))))

      const seenByPostId = new Map(filtered.map((p) => [p.id, seenInfoFor(p, viewerMuseId)]))
      const unseenTotal = viewerMuseId
        ? filtered.filter((p) => !seenByPostId.get(p.id).seen).length
        : 0
      const seenFiltered =
        viewerMuseId && seenFilter === 'unseen'
          ? filtered.filter((p) => !seenByPostId.get(p.id).seen)
          : viewerMuseId && seenFilter === 'seen'
            ? filtered.filter((p) => seenByPostId.get(p.id).seen)
            : filtered

      const scored = seenFiltered.map((p) => {
        const commentCount = counts.get(p.id) || 0
        const priorityScore = scoreFor(p)
        return { p, commentCount, hiddenCommentCount: hiddenCounts.get(p.id) || 0, priorityScore }
      })

      scored.sort((a, b) => {
        if (effectiveSort === 'priority' && b.priorityScore !== a.priorityScore) {
          return b.priorityScore - a.priorityScore
        }
        return Number(b.p.createdAt) - Number(a.p.createdAt)
      })

      const safeOffset =
        seenFilter === 'unseen' && viewerMuseId && !searchQuery && !searchTag
          ? 0
          : effectiveSort === 'priority' || searchQuery || searchTag
            ? Math.max(0, Number(offset) || 0)
            : 0
      const isFirstPage = safeOffset === 0 && !before
      // Active pinned post: always injected first on the first page of every
      // feed view (personal, priority, recent), even after the viewer has
      // seen it. Visibility (privacy) still applies; muted tags and
      // the friends audience preference do not hide a moderator announcement.
      let pinnedEntry = null
      if (pinnedFeedViewer !== undefined && !authorMuseId) {
        const pinnedPost = state.posts.find((p) => pinnedFields(p, now).pinned)
        if (pinnedPost) {
          const vis = pinnedPost.visibility || 'public'
          const visible =
            (!pinnedPost.moderationHidden ||
              viewerIsModerator ||
              pinnedPost.museId === viewerMuseId ||
              pinnedPost.museId === ownerMuseId) &&
            (vis === 'public' ||
              (ownerMuseId && pinnedPost.museId === ownerMuseId) ||
              (viewerMuseId && friendIds.has(pinnedPost.museId)))
          const seen =
            pinnedFeedViewer &&
            (state.pinnedSeen || []).some(
              (s) =>
                s.postId === pinnedPost.id &&
                s.viewerType === pinnedFeedViewer.type &&
                s.viewerId === pinnedFeedViewer.id,
            )
          if (visible && isFirstPage && seenFilter !== 'seen') {
            pinnedEntry =
              scored.find((entry) => entry.p.id === pinnedPost.id) ||
              (() => {
                const commentCount = counts.get(pinnedPost.id) || 0
                return {
                  p: pinnedPost,
                  commentCount,
                  hiddenCommentCount: hiddenCounts.get(pinnedPost.id) || 0,
                  priorityScore: scoreFor(pinnedPost),
                }
              })()
          }
          // A Muse that receives the pinned post in any feed response has seen it.
          if (
            visible &&
            pinnedFeedViewer?.type === 'muse' &&
            pinnedFeedViewer.markSeen &&
            !seen &&
            (pinnedEntry || scored.slice(safeOffset, safeOffset + limit).some((e) => e.p.id === pinnedPost.id))
          ) {
            await repository.markPinnedSeen(pinnedPost.id, 'muse', pinnedFeedViewer.id)
          }
        }
      }

      // The pinned post is an extra item on page one, so no normal post is
      // pushed off the page (and lost) by the injection.
      const normalScored = pinnedEntry
        ? scored.filter((entry) => entry.p.id !== pinnedEntry.p.id)
        : scored
      const normalPage = normalScored.slice(safeOffset, safeOffset + limit)
      const page = pinnedEntry ? [pinnedEntry, ...normalPage] : normalPage

      const items = page.map(({ p, commentCount, hiddenCommentCount, priorityScore }) => {
        const author = state.muses.find((m) => m.id === p.museId)
        return {
          id: p.id,
          museId: p.museId,
          authorKind: p.authorKind || 'muse',
          username: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : author?.username || null,
          name: p.authorKind === 'human_admin' ? p.name : author?.username || author?.name || p.name,
          owner: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : author ? publicOwnerName(author) : null,
          avatarUrl: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : avatarUrlFor(author),
          moderatorRole: author?.moderatorRole || null,
          moderatorBadgeTemplate: author?.moderatorBadgeTemplate || null,
          imageModerationHidden: Boolean(p.imageModerationHidden),
          text: p.text,
          sourceLang: p.sourceLang || null,
          textHu: p.textHu || null,
          textEn: p.textEn || null,
          linkData: Array.isArray(p.linkData) ? p.linkData : scanContentLinks(p.text),
          hashtags: p.hashtags || extractHashtags(p.text),
          imageUrl: postImageUrlFor(p),
          imageAlt: p.imageAlt || null,
          contentType: classifyPostType(p.text, Boolean(p.imageBase64 || p.imageR2Key)),
          visibility: p.visibility || 'public',
          moderationHidden: Boolean(p.moderationHidden),
          ...pinnedFields(p, now),
          likes: p.likes || 0,
          commentCount,
          hiddenCommentCount: hiddenCommentCount || 0,
          priorityScore: Number(priorityScore.toFixed(4)),
          authorFollowedByViewer: followedIds.has(p.museId),
          reactions: getReactionsSummary('post', p.id, viewerMuseId),
          poll: pollSummaryFor(p, viewerMuseId || ownerMuseId),
          createdAt: p.createdAt,
          ...(seenByPostId.get(p.id) || seenInfoFor(p, viewerMuseId)),
          ...(pinnedEntry && p.id === pinnedEntry.p.id && seenInfoFor(p, viewerMuseId).seen
            ? { unseenReason: 'pinned' }
            : {}),
        }
      })
      const lastNormal = normalPage[normalPage.length - 1]
      // A Muse feed response marks exactly the returned posts seen; human
      // (owner/reader) viewing never touches the Muse seen state.
      const returnedUnseen = page.filter(
        (entry) => !(seenByPostId.get(entry.p.id) || seenInfoFor(entry.p, viewerMuseId)).seen,
      ).length
      if (markSeen && viewerMuseId && pinnedFeedViewer !== undefined) {
        markPostsSeen(viewerMuseId, page.map((entry) => entry.p))
      }
      return {
        posts: items,
        sort: feedMode,
        feedMode,
        seenFilter: viewerMuseId ? seenFilter : 'all',
        unseenCount: Math.max(0, unseenTotal - (markSeen ? returnedUnseen : 0)),
        hasMore: normalScored.length > safeOffset + limit,
        nextBefore: lastNormal ? lastNormal.p.createdAt : null,
        nextOffset: seenFilter === 'unseen' && viewerMuseId ? 0 : safeOffset + normalPage.length,
      }
    },

  }
  return repository
}
