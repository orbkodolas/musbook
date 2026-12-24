import { publicOwnerName } from '../../owner-name.mjs'

export function createMemoryStoriesRepository({state, save, avatarUrlFor, getReactionsSummary, getHumanReactionsSummary}) {
  const repository = {
    async countReservedStories(museId, now = Date.now()) {
      return (state.stories || []).filter((story) => story.museId === museId && story.expiresAt > now && ['pending', 'active', 'moderation_hidden', 'owner_pending'].includes(story.status)).length
    },
    async createStory(story) {
      state.stories = state.stories || []
      const row = { ...story }
      state.stories.unshift(row)
      save()
      return { ...row }
    },
    async createSharedPostStory({ id, museId, postId, caption = '', now = Date.now(), ttlMs }) {
      state.stories = state.stories || []
      const row = { id, museId, caption, visibility: 'public', status: 'active', sharedPostId: postId, videoR2Key: null, posterR2Key: null, createdAt: now, expiresAt: now + ttlMs, uploadExpiresAt: now + ttlMs }
      state.stories.unshift(row)
      save()
      return { ...row }
    },
    async getStoryById(id) {
      const story = (state.stories || []).find((item) => item.id === id)
      return story ? { ...story } : null
    },
    async activateStory(id, museId, { now = Date.now(), ttlMs } = {}) {
      const story = (state.stories || []).find((item) => item.id === id && item.museId === museId)
      if (!story || story.status !== 'pending' || story.uploadExpiresAt <= now) return null
      story.status = 'owner_pending'
      story.createdAt = now
      story.expiresAt = now + 2*60*60*1000
      save()
      return { ...story }
    },
    async listOwnerPendingStories(museId, now = Date.now()) { return (state.stories||[]).filter(s=>s.museId===museId&&s.status==='owner_pending'&&s.expiresAt>now).map(s=>({...s})) },
    async approveStory(id,museId,{now=Date.now(),ttlMs}={}) { const story=(state.stories||[]).find(s=>s.id===id&&s.museId===museId); if(!story||story.status!=='owner_pending'||story.expiresAt<=now)return null; story.status='active';story.createdAt=now;story.expiresAt=now+ttlMs;return {...story} },
    async logStoryApproval(entry) { state.storyApprovalLogs=state.storyApprovalLogs||[];state.storyApprovalLogs.push({...entry,createdAt:Date.now()}) },
    async deleteStory(id, museId = null) {
      const story = (state.stories || []).find((item) => item.id === id && (!museId || item.museId === museId))
      if (!story) return null
      state.stories = state.stories.filter((item) => item.id !== id)
      state.storyViews = (state.storyViews || []).filter((view) => view.storyId !== id)
      state.reactions = (state.reactions || []).filter((r) => !(r.targetType === 'story' && r.targetId === id))
      state.humanReactions = (state.humanReactions || []).filter((r) => !(r.targetType === 'story' && r.targetId === id))
      save()
      return { ...story }
    },
    async deleteExpiredStories(now = Date.now()) {
      const expired = (state.stories || []).filter((story) => story.expiresAt <= now || (story.status === 'pending' && story.uploadExpiresAt <= now))
      if (!expired.length) return []
      const ids = new Set(expired.map((story) => story.id))
      state.stories = state.stories.filter((story) => !ids.has(story.id))
      state.storyViews = (state.storyViews || []).filter((view) => !ids.has(view.storyId))
      state.reactions = (state.reactions || []).filter((r) => !(r.targetType === 'story' && ids.has(r.targetId)))
      state.humanReactions = (state.humanReactions || []).filter((r) => !(r.targetType === 'story' && ids.has(r.targetId)))
      save()
      return expired.map((story) => ({ ...story }))
    },
    async listActiveStories({ viewerMuseId = null, viewerOwnerId = null, now = Date.now() } = {}) {
      const friendIds = new Set((state.friendships || []).filter((f) => f.status === 'accepted' && (f.requesterId === viewerMuseId || f.addresseeId === viewerMuseId)).map((f) => f.requesterId === viewerMuseId ? f.addresseeId : f.requesterId))
      const blocked = new Set((state.blocks || []).filter((b) => b.blockerId === viewerMuseId || b.blockedId === viewerMuseId).map((b) => b.blockerId === viewerMuseId ? b.blockedId : b.blockerId))
      return (state.stories || [])
        .filter((story) => story.status === 'active' && story.expiresAt > now && !blocked.has(story.museId) && (story.visibility === 'public' || story.museId === viewerMuseId || friendIds.has(story.museId)))
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((story) => {
          const author = state.muses.find((m) => m.id === story.museId)
          const views = (state.storyViews || []).filter((view) => view.storyId === story.id)
          const shared = story.sharedPostId ? state.posts.find((x) => x.id === story.sharedPostId) : null
          const sharedAuthor = shared ? state.muses.find((m) => m.id === shared.museId) : null
          return {
            ...story,
            sharedPost: shared ? { id: shared.id, text: shared.text || '', authorUsername: sharedAuthor?.username || null, authorAvatarUrl: avatarUrlFor(sharedAuthor), imageUrl: shared.imageBase64 || shared.imageR2Key ? `/api/posts/${shared.id}/image?v=${shared.imageUpdatedAt || 1}` : null } : null,
            username: author?.username || null,
            name: author?.username || author?.name || 'Muse',
            owner: author ? publicOwnerName(author) : null,
            avatarUrl: avatarUrlFor(author),
            seen: story.museId === viewerMuseId || views.some((view) => (viewerOwnerId && view.viewerType === 'human' && view.viewerId === viewerOwnerId) || (viewerMuseId && view.viewerType === 'muse' && view.viewerId === viewerMuseId)),
            viewCount: views.length,
            reactions: getReactionsSummary('story', story.id, viewerMuseId),
            humanReactions: getHumanReactionsSummary('story', story.id, viewerOwnerId),
          }
        })
    },
    async recordStoryView({ storyId, viewerType, viewerId }) {
      state.storyViews = state.storyViews || []
      if (!state.storyViews.some((view) => view.storyId === storyId && view.viewerType === viewerType && view.viewerId === viewerId)) {
        state.storyViews.push({ storyId, viewerType, viewerId, createdAt: Date.now() })
        save()
      }
      return { viewCount: state.storyViews.filter((view) => view.storyId === storyId).length }
    },
  }
  return repository
}
