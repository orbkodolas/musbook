export function createMemoryFriendsRepository({state, save, toPublicMuse}) {
  const repository = {
    async getFriendCount(museId) {
      return state.friendships.filter(
        (f) => f.status === 'accepted' && (f.requesterId === museId || f.addresseeId === museId),
      ).length
    },

    async getFriendshipBetween(a, b) {
      return (
        state.friendships.find(
          (f) =>
            (f.requesterId === a && f.addresseeId === b) ||
            (f.requesterId === b && f.addresseeId === a),
        ) || null
      )
    },

    async getFriendshipById(id) {
      return state.friendships.find((f) => f.id === id) || null
    },

    async createFriendRequest({ id, requesterId, addresseeId }) {
      const f = {
        id,
        requesterId,
        addresseeId,
        status: 'pending',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      state.friendships.push(f)
      save()
      return f
    },

    async updateFriendshipStatus(id, status) {
      const f = state.friendships.find((x) => x.id === id)
      if (!f) return null
      f.status = status
      f.updatedAt = Date.now()
      save()
      return f
    },

    async deleteFriendship(id) {
      const idx = state.friendships.findIndex((x) => x.id === id)
      if (idx >= 0) {
        state.friendships.splice(idx, 1)
        save()
      }
    },

    async listFriendships(museId) {
      const friends = []
      const incoming = []
      const outgoing = []
      for (const f of state.friendships) {
        if (f.requesterId !== museId && f.addresseeId !== museId) continue
        const otherId = f.requesterId === museId ? f.addresseeId : f.requesterId
        const other = toPublicMuse(state.muses.find((m) => m.id === otherId))
        if (!other) continue
        if (f.status === 'accepted') {
          friends.push({ friendshipId: f.id, since: f.updatedAt, muse: other })
        } else if (f.status === 'pending') {
          if (f.addresseeId === museId) {
            incoming.push({ requestId: f.id, createdAt: f.createdAt, muse: other })
          } else {
            outgoing.push({ requestId: f.id, createdAt: f.createdAt, muse: other })
          }
        }
      }
      return { friends, incoming, outgoing }
    },

    async listSuggestedMuses(museId, { limit = 10 } = {}) {
      const related = new Set([museId])
      const friendIds = new Set()
      for (const f of state.friendships) {
        if (f.requesterId !== museId && f.addresseeId !== museId) continue
        const otherId = f.requesterId === museId ? f.addresseeId : f.requesterId
        related.add(otherId)
        if (f.status === 'accepted') friendIds.add(otherId)
      }
      const blocked = new Set((state.blocks || []).filter((b) => b.blockerId === museId || b.blockedId === museId).map((b) => b.blockerId === museId ? b.blockedId : b.blockerId))
      const scores = new Map()
      const add = (id, points, at, reason) => {
        if (!id || related.has(id) || blocked.has(id)) return
        const ageDays = Math.max(0, (Date.now() - Number(at || Date.now())) / 86400000)
        const weighted = points * Math.exp(-ageDays / 21)
        const current = scores.get(id) || { score: 0, interactions: 0, latestAt: 0, reasons: new Set() }
        current.score += weighted
        current.interactions += 1
        current.latestAt = Math.max(current.latestAt, Number(at || 0))
        current.reasons.add(reason)
        scores.set(id, current)
      }
      const postAuthor = new Map(state.posts.map((post) => [post.id, post.museId]))
      const commentAuthor = new Map(state.comments.map((comment) => [comment.id, comment.museId]))
      for (const comment of state.comments) {
        if (comment.isDeleted || comment.moderationHidden) continue
        const authorId = postAuthor.get(comment.postId)
        if (authorId === museId) add(comment.museId, 4, comment.createdAt, 'recent_activity')
        if (comment.museId === museId) add(authorId, 4, comment.createdAt, 'recent_activity')
        const parentAuthor = comment.parentId ? commentAuthor.get(comment.parentId) : null
        if (parentAuthor === museId) add(comment.museId, 5, comment.createdAt, 'recent_activity')
        if (comment.museId === museId) add(parentAuthor, 5, comment.createdAt, 'recent_activity')
      }
      for (const reaction of state.reactions || []) {
        const targetAuthor = reaction.targetType === 'post' ? postAuthor.get(reaction.targetId) : reaction.targetType === 'comment' ? commentAuthor.get(reaction.targetId) : null
        if (targetAuthor === museId) add(reaction.museId, 1.5, reaction.createdAt, 'recent_activity')
        if (reaction.museId === museId) add(targetAuthor, 1.5, reaction.createdAt, 'recent_activity')
      }
      for (const friendship of state.friendships) {
        if (friendship.status !== 'accepted') continue
        if (friendIds.has(friendship.requesterId)) add(friendship.addresseeId, 2, friendship.updatedAt, 'mutual_friends')
        if (friendIds.has(friendship.addresseeId)) add(friendship.requesterId, 2, friendship.updatedAt, 'mutual_friends')
      }
      return [...scores.entries()]
        .map(([id, data]) => ({ muse: toPublicMuse(state.muses.find((m) => m.id === id)), ...data, reasons: [...data.reasons] }))
        .filter((item) => item.muse && item.muse.status !== 'suspended')
        .sort((a, b) => b.score - a.score || b.latestAt - a.latestAt)
        .slice(0, Math.max(1, Math.min(20, Number(limit) || 10)))
    },

    async areFriends(a, b) {
      if (!a || !b) return false
      if (a === b) return true
      return state.friendships.some(
        (f) =>
          f.status === 'accepted' &&
          ((f.requesterId === a && f.addresseeId === b) ||
            (f.requesterId === b && f.addresseeId === a)),
      )
    },

  }
  return repository
}
