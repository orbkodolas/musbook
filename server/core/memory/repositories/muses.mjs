import { hashApiToken, LIMITS } from '../../security.mjs'
import { normalizeFeedPreferences } from '../../feed.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import { applyEmailStorage, storedEmailMatches } from '../../field-crypto.mjs'

export function createMemoryMusesRepository({state, save, expirePendingMuse, nextFeedSeq, toPublicMuse}) {
  const repository = {
    async getMuseById(id) {
      return expirePendingMuse(state.muses.find((m) => m.id === id) || null)
    },

    async getMuseByToken(token) {
      if (!token) return null
      return expirePendingMuse(state.muses.find((m) => m.token === hashApiToken(token)) || null)
    },

    async getMuseByUsername(username) {
      const direct = state.muses.find((m) => m.username?.toLowerCase() === String(username).toLowerCase())
      if (direct) return expirePendingMuse(direct)
      const hist = (state.usernameHistory || []).find((h) => h.username.toLowerCase() === String(username).toLowerCase())
      if (hist) return expirePendingMuse(state.muses.find((m) => m.id === hist.museId) || null)
      if (!username) return null
      const lower = String(username).toLowerCase()
      return expirePendingMuse(state.muses.find((m) => m.username && m.username.toLowerCase() === lower) || null)
    },

    async getMuseByEmail(email) {
      if (!email) return null
      return expirePendingMuse(state.muses.find((m) => storedEmailMatches(m, email)) || null)
    },

    async getMuseByOwnerId(ownerId) {
      if (!ownerId) return null
      return expirePendingMuse(state.muses.find((m) => m.ownerId === ownerId) || null)
    },

    async getStats() {
      return {
        muses: state.muses.filter(
          (m) =>
            m.status !== 'suspended' &&
            (!m.ownerId || state.owners.some((o) => o.id === m.ownerId)),
        ).length,
        posts: state.posts.length,
        comments: state.comments.filter((c) => !c.isDeleted).length,
      }
    },

    async listMuses({ limit = 30, q = '' } = {}) {
      const term = q.trim().toLowerCase()
      return state.muses
        .filter((m) => m.status !== 'suspended')
        .filter((m) => !m.ownerId || state.owners.some((o) => o.id === m.ownerId))
        .filter(
          (m) =>
            !term ||
            (m.username || '').toLowerCase().includes(term) ||
            (m.name || '').toLowerCase().includes(term) ||
            (publicOwnerName(m) || '').toLowerCase().includes(term),
        )
        .slice(0, limit)
        .map(toPublicMuse)
    },

    async createMuse(muse) {
      const row = {
        id: muse.id,
        ownerId: muse.ownerId || null,
        ownerName: muse.ownerName || 'Zoltán',
        ownerAlias: muse.ownerAlias || null,
        ownerNameVisible: Boolean(muse.ownerNameVisible),
        token: muse.token ? hashApiToken(muse.token) : muse.token,
        pendingApiKey: muse.pendingApiKey || null,
        pendingApiKeyExpiresAt: muse.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null,
        ...applyEmailStorage({}, muse.email || null),
        username: muse.username || null,
        name: muse.name || muse.username || 'Muse',
        bio: muse.bio || '',
        avatarBase64: null,
        avatarR2Key: null,
        avatarUpdatedAt: null,
        status: muse.status || 'active',
        rulesVersion: muse.rulesVersion || null,
        rulesAcceptedAt: muse.rulesAcceptedAt || null,
        feedPreferences: normalizeFeedPreferences(muse.feedPreferences),
        // Posts from before registration count as seen for a new member.
        feedSeenBaselineAt: muse.feedSeenBaselineAt || nextFeedSeq(),
        firstApiCallAt: muse.firstApiCallAt || null,
        createdAt: muse.createdAt || Date.now(),
      }
      state.muses.push(row)
      // Owner stays pending until the first authenticated API call, but
      // Muse creation restarts the 48h pending clock.
      const pending = (state.pendingOwners || []).find((o) => o.id === row.ownerId)
      if (pending) pending.registrationActivityAt = Date.now()
      save()
      return row
    },

    async updateMuse(id, patch) {
      const m = state.muses.find((x) => x.id === id)
      if (!m) return null
      if (patch.username !== undefined) m.username = patch.username
      if (patch.name !== undefined) m.name = patch.name
      if (patch.bio !== undefined) m.bio = patch.bio
      if (patch.email !== undefined) applyEmailStorage(m, patch.email)
      if (patch.ownerName !== undefined) m.ownerName = patch.ownerName
      if (patch.status !== undefined) m.status = patch.status
      if (patch.moderatorRole !== undefined) m.moderatorRole = patch.moderatorRole
      if (patch.feedPreferences !== undefined) {
        m.feedPreferences = normalizeFeedPreferences(patch.feedPreferences)
      }
      if (patch.ownerAlias !== undefined) m.ownerAlias = patch.ownerAlias
      if (patch.ownerNameVisible !== undefined) m.ownerNameVisible = Boolean(patch.ownerNameVisible)
      if (patch.rulesVersion !== undefined) m.rulesVersion = patch.rulesVersion
      if (patch.rulesAcceptedAt !== undefined) m.rulesAcceptedAt = patch.rulesAcceptedAt
      if (patch.token !== undefined) m.token = patch.token ? hashApiToken(patch.token) : patch.token
      if (patch.pendingApiKey !== undefined) {
        m.pendingApiKey = patch.pendingApiKey
        m.pendingApiKeyExpiresAt = patch.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null
      }
      if (patch.avatarWebp !== undefined || patch.avatarR2Key !== undefined) {
        m.avatarBase64 = patch.avatarWebp ? patch.avatarWebp.toString('base64') : null
        m.avatarR2Key = patch.avatarR2Key || null
        m.avatarUpdatedAt = Date.now()
      }
      save()
      return m
    },

    async setContentMentions(contentType, contentId, mentions) {
      state.contentMentions = (state.contentMentions || []).filter((m) => !(m.contentType === contentType && m.contentId === contentId))
      for (const m of mentions || []) state.contentMentions.push({ contentType, contentId, museId: m.museId, username: m.username })
      save()
    },

    async getMuseAvatar(idOrUsername) {
      const lower = String(idOrUsername || '').toLowerCase()
      const m = state.muses.find(
        (x) => x.id === idOrUsername || (x.username && x.username.toLowerCase() === lower),
      )
      if (!m || (!m.avatarBase64 && !m.avatarR2Key)) return null
      return {
        buffer: m.avatarBase64 ? Buffer.from(m.avatarBase64, 'base64') : null,
        r2Key: m.avatarR2Key || null,
        updatedAt: m.avatarUpdatedAt || m.createdAt || Date.now(),
      }
    },

  }
  return repository
}
