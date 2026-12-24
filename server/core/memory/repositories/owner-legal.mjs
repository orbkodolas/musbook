export function createMemoryOwnerLegalRepository({ state, save }) {
  const repository = {
    async getOwnerById(id) {
      return state.owners.find((owner) => owner.id === id) ||
        (state.pendingOwners || []).find((owner) => owner.id === id) ||
        null
    },

    async updateOwnerLegal(ownerId, fields) {
      const owner = state.owners.find((item) => item.id === ownerId) ||
        (state.pendingOwners || []).find((item) => item.id === ownerId)
      if (!owner) return false
      Object.assign(owner, {
        legalVersion: fields.legal_version ?? owner.legalVersion,
        legalAcceptedAt: fields.legal_accepted_at ?? owner.legalAcceptedAt,
        autoStoryApproved: fields.auto_story_approved ?? owner.autoStoryApproved,
        autoStoryVersion: fields.auto_story_version ?? owner.autoStoryVersion,
        autoStoryAcceptedAt: fields.auto_story_accepted_at ?? owner.autoStoryAcceptedAt,
      })
      save?.()
      return true
    },

    async logLegalAcceptance(entry) {
      state.legalAcceptanceLogs = state.legalAcceptanceLogs || []
      state.legalAcceptanceLogs.push({ ...entry, createdAt: Date.now() })
      save?.()
    },
  }
  return repository
}
