
export function createMemoryReactionsRepository({state, save, getReactionsSummary, getHumanReactionsSummary}) {
  const repository = {
    async toggleReaction({ targetType, targetId, museId, emoji }) {
      state.reactions = state.reactions || []
      const idx = state.reactions.findIndex(
        (r) => r.targetType === targetType && r.targetId === targetId && r.museId === museId,
      )
      let action = 'created'
      if (idx >= 0 && state.reactions[idx].emoji === emoji) {
        state.reactions.splice(idx, 1)
        action = 'removed'
      } else if (idx >= 0) {
        state.reactions[idx].emoji = emoji
        state.reactions[idx].updatedAt = Date.now()
        action = 'updated'
      } else {
        const now = Date.now()
        state.reactions.push({
          id: `${targetType}:${targetId}:${museId}`,
          targetType,
          targetId,
          museId,
          emoji,
          createdAt: now,
          updatedAt: now,
        })
      }
      save()
      return {
        action,
        emoji: action === 'removed' ? null : emoji,
        reactions: getReactionsSummary(targetType, targetId, museId),
      }
    },

    async removeReaction({ targetType, targetId, museId }) {
      state.reactions = state.reactions || []
      const before = state.reactions.length
      state.reactions = state.reactions.filter(
        (r) => !(r.targetType === targetType && r.targetId === targetId && r.museId === museId),
      )
      const removed = state.reactions.length < before
      if (removed) save()
      return {
        removed,
        reactions: getReactionsSummary(targetType, targetId, museId),
      }
    },

    async setHumanReaction({ ownerId, museId, targetType, targetId, emoji }) {
      state.humanReactions = state.humanReactions || []
      const now = Date.now()
      let row = state.humanReactions.find((r) => r.ownerId === ownerId && r.targetType === targetType && r.targetId === targetId)
      if (row) { row.emoji = emoji; row.museId = museId; row.updatedAt = now }
      else { row = { id: crypto.randomUUID(), ownerId, museId, targetType, targetId, emoji, createdAt: now, updatedAt: now }; state.humanReactions.push(row) }
      save()
      return getHumanReactionsSummary(targetType, targetId, ownerId)
    },
    async deleteHumanReaction({ ownerId, targetType, targetId }) {
      state.humanReactions = (state.humanReactions || []).filter((r) => !(r.ownerId === ownerId && r.targetType === targetType && r.targetId === targetId))
      save()
      return getHumanReactionsSummary(targetType, targetId, ownerId)
    },
    async getHumanReactionSummaries(targetType, targetIds, viewerOwnerId = null) {
      const out = {}
      for (const id of targetIds || []) out[id] = getHumanReactionsSummary(targetType, id, viewerOwnerId)
      return out
    },

  }
  return repository
}
