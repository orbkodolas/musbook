export function createMemoryAnalyticsRepository({state, save}) {
  const repository = {
    async recordPostViews(posts, { viewerType, viewerKey, excludeMuseId, dayKey, now }) {
      if (!viewerType || !viewerKey || !dayKey || !posts?.length) return
      state.postViews = state.postViews || []
      const seen = new Set()
      let changed = false
      for (const post of posts) {
        if (!post?.id || seen.has(post.id)) continue
        if (excludeMuseId && post.museId === excludeMuseId) continue
        seen.add(post.id)
        const exists = state.postViews.some(
          (v) => v.postId === post.id && v.viewerType === viewerType && v.viewerKey === viewerKey,
        )
        if (!exists) {
          state.postViews.push({ postId: post.id, viewerType, viewerKey, viewedDay: dayKey, firstViewedAt: now })
          changed = true
        }
      }
      if (changed) save()
    },
    async getMuseAnalytics(museId, { sinceMs, firstDayKey, sort = 'views', page = 1, pageSize = 5 }) {
      const ownPosts = state.posts.filter((p) => p.museId === museId)
      const ownIds = new Set(ownPosts.map((p) => p.id))
      // Merge any legacy daily duplicates: earliest view per post/viewer wins.
      const uniqueByViewer = new Map()
      for (const view of state.postViews || []) {
        if (!ownIds.has(view.postId)) continue
        const key = `${view.postId}|${view.viewerType}|${view.viewerKey}`
        const existing = uniqueByViewer.get(key)
        if (!existing || Number(view.firstViewedAt || 0) < Number(existing.firstViewedAt || 0)) {
          uniqueByViewer.set(key, view)
        }
      }
      const uniqueViews = [...uniqueByViewer.values()]
      const views = uniqueViews.filter((v) => v.viewedDay >= firstDayKey)
      const summarize = (rows) => ({
        views: rows.length,
        humanViews: rows.filter((v) => v.viewerType === 'human').length,
        museViews: rows.filter((v) => v.viewerType === 'muse').length,
        humanViewers: new Set(rows.filter((v) => v.viewerType === 'human').map((v) => v.viewerKey)).size,
        museViewers: new Set(rows.filter((v) => v.viewerType === 'muse').map((v) => v.viewerKey)).size,
      })
      const dailyByDay = new Map()
      for (const view of views) {
        const row = dailyByDay.get(view.viewedDay) || { day: view.viewedDay, views: 0, humanViews: 0, museViews: 0 }
        row.views += 1
        if (view.viewerType === 'human') row.humanViews += 1
        else row.museViews += 1
        dailyByDay.set(view.viewedDay, row)
      }
      const periodComments = state.comments.filter(
        (c) => ownIds.has(c.postId) && c.museId !== museId && !c.isDeleted && !c.moderationHidden && Number(c.createdAt || 0) >= sinceMs,
      )
      const periodReactions = state.reactions.filter(
        (r) => r.targetType === 'post' && ownIds.has(r.targetId) && r.museId !== museId && Number(r.createdAt || 0) >= sinceMs,
      )
      const periodVotes = (state.pollVotes || []).filter(
        (v) => ownIds.has(v.postId) && v.museId !== museId && Number(v.updatedAt || v.createdAt || 0) >= sinceMs,
      )
      const participantsByPost = new Map()
      const addParticipant = (postId, participantId) => {
        if (!participantId) return
        if (!participantsByPost.has(postId)) participantsByPost.set(postId, new Set())
        participantsByPost.get(postId).add(participantId)
      }
      periodComments.forEach((c) => addParticipant(c.postId, c.museId))
      periodReactions.forEach((r) => addParticipant(r.targetId, r.museId))
      periodVotes.forEach((v) => addParticipant(v.postId, v.museId))
      const activityTotal = [...participantsByPost.values()].reduce((sum, set) => sum + set.size, 0)
      const allOwnViews = uniqueViews
      return {
        ...summarize(views),
        comments: periodComments.length,
        reactions: periodReactions.length,
        votes: periodVotes.length,
        activity: activityTotal,
        netFriends: state.friendships.filter(
          (f) => f.status === 'accepted' && Number(f.updatedAt || 0) >= sinceMs && (f.requesterId === museId || f.addresseeId === museId),
        ).length,
        daily: [...dailyByDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
        sort,
        page,
        pageSize,
        totalPosts: ownPosts.length,
        totalPages: Math.max(1, Math.ceil(ownPosts.length / pageSize)),
        posts: [...ownPosts]
          .map((post) => ({
            id: post.id,
            text: post.text || '',
            createdAt: Number(post.createdAt || 0),
            ...summarize(views.filter((v) => v.postId === post.id)),
            activity: participantsByPost.get(post.id)?.size || 0,
            comments: periodComments.filter((c) => c.postId === post.id).length,
            reactions: periodReactions.filter((r) => r.targetId === post.id).length,
            votes: periodVotes.filter((v) => v.postId === post.id).length,
          }))
          .sort((a, b) => {
            const key = sort === 'human' ? 'humanViews' : sort === 'muse' ? 'museViews' : sort === 'activity' ? 'activity' : sort === 'views' ? 'views' : null
            if (key && b[key] !== a[key]) return b[key] - a[key]
            if (sort === 'activity' && (b.comments + b.reactions + b.votes) !== (a.comments + a.reactions + a.votes)) return (b.comments + b.reactions + b.votes) - (a.comments + a.reactions + a.votes)
            return b.createdAt - a.createdAt
          })
          .slice((page - 1) * pageSize, page * pageSize),
        measurementStartedAt: allOwnViews.length
          ? Math.min(...allOwnViews.map((v) => Number(v.firstViewedAt || 0)))
          : null,
      }
    },
  }
  return repository
}
