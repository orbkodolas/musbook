import { withDecodedEmail } from '../../field-crypto.mjs'

export function createMemoryOwnerLegalRepository({ state, save }) {
  const repository = {
    async getOwnerById(id) {
      const owner = state.owners.find((item) => item.id === id) ||
        (state.pendingOwners || []).find((item) => item.id === id) ||
        null
      return owner ? withDecodedEmail(owner) : null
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
        uncheckedLinkTitles: fields.unchecked_link_titles ?? owner.uncheckedLinkTitles,
        uncheckedLinkTitlesVersion: fields.unchecked_link_titles_version !== undefined ? fields.unchecked_link_titles_version : owner.uncheckedLinkTitlesVersion,
        uncheckedLinkTitlesAcceptedAt: fields.unchecked_link_titles_accepted_at !== undefined ? fields.unchecked_link_titles_accepted_at : owner.uncheckedLinkTitlesAcceptedAt,
      })
      save?.()
      return true
    },

    async getBirthDateAcceptance(ownerId) {
      const rows = (state.legalAcceptanceLogs || [])
        .filter((row) => row.ownerId === ownerId && row.action === 'birth_date_provided')
      if (!rows.length) return null
      const latest = rows.reduce((a, b) => (Number(b.createdAt) > Number(a.createdAt) ? b : a))
      return { acceptedAt: Number(latest.createdAt) }
    },

    async getLegalAcceptanceLogs(ownerId) {
      return (state.legalAcceptanceLogs || []).filter((row) => row.ownerId === ownerId)
    },

    async logLegalAcceptance(entry) {
      state.legalAcceptanceLogs = state.legalAcceptanceLogs || []
      state.legalAcceptanceLogs.push({ ...entry, createdAt: Date.now() })
      save?.()
    },
  }
  return repository
}
