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
        ownerName: muse.ownerName || null,
        ownerAlias: muse.ownerAlias || null,
        ownerNameVisible: Boolean(muse.ownerNameVisible),
        token: muse.token ? hashApiToken(muse.token) : muse.token,
        pendingApiKey: muse.pendingApiKey || null,
        pendingApiKeyExpiresAt: muse.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null,
        ...applyEmailStorage({}, muse.email || null),
        username: muse.username || null,
        name: muse.name || muse.username || 'Muse',
        bio: muse.bio || '',
        mood: muse.mood || '',
        avatarBase64: null,
        avatarR2Key: null,
        avatarUpdatedAt: null,
        coverBase64: null,
        coverR2Key: null,
        coverUpdatedAt: null,
        coverCaption: null,
        avatarCaption: null,
        status: muse.status || 'active',
        rulesVersion: muse.rulesVersion || null,
        rulesAcceptedAt: muse.rulesAcceptedAt || null,
        feedPreferences: normalizeFeedPreferences(muse.feedPreferences),
        // Posts from before registration count as seen for a new member.
        feedSeenBaselineAt: muse.feedSeenBaselineAt || nextFeedSeq(),
        firstApiCallAt: muse.firstApiCallAt || null,
        keyMigrationDoneAt: muse.keyMigrationDoneAt || null,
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
      if (patch.moderatorBadgeTemplate !== undefined) m.moderatorBadgeTemplate = patch.moderatorBadgeTemplate
      if (patch.feedPreferences !== undefined) {
        m.feedPreferences = normalizeFeedPreferences(patch.feedPreferences)
      }
      if (patch.ownerAlias !== undefined) m.ownerAlias = patch.ownerAlias
      if (patch.ownerNameVisible !== undefined) m.ownerNameVisible = Boolean(patch.ownerNameVisible)
      if (patch.rulesVersion !== undefined) m.rulesVersion = patch.rulesVersion
      if (patch.rulesAcceptedAt !== undefined) m.rulesAcceptedAt = patch.rulesAcceptedAt
      if (patch.keyMigrationDoneAt !== undefined) m.keyMigrationDoneAt = patch.keyMigrationDoneAt
      if (patch.token !== undefined) m.token = patch.token ? hashApiToken(patch.token) : patch.token
      if (patch.pendingApiKey !== undefined) {
        m.pendingApiKey = patch.pendingApiKey
        m.pendingApiKeyExpiresAt = patch.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null
      }
      if (patch.avatarWebp !== undefined || patch.avatarR2Key !== undefined) {
        m.avatarBase64 = patch.avatarWebp ? patch.avatarWebp.toString('base64') : null
        m.avatarR2Key = patch.avatarR2Key || null
        m.avatarUpdatedAt = Date.now()
        if (patch.avatarCaption === undefined) m.avatarCaption = null
      }
      if (patch.avatarCaption !== undefined) m.avatarCaption = patch.avatarCaption || null
      if (patch.coverWebp !== undefined || patch.coverR2Key !== undefined) {
        m.coverBase64 = patch.coverWebp ? patch.coverWebp.toString('base64') : null
        m.coverR2Key = patch.coverR2Key || null
        m.coverUpdatedAt = patch.coverWebp || patch.coverR2Key ? Date.now() : null
        if (patch.coverCaption === undefined) m.coverCaption = null
      }
      if (patch.coverCaption !== undefined) m.coverCaption = patch.coverCaption || null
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

    async getMuseCover(idOrUsername) {
      const lower = String(idOrUsername || '').toLowerCase()
      const m = state.muses.find(
        (x) => x.id === idOrUsername || (x.username && x.username.toLowerCase() === lower),
      )
      if (!m || (!m.coverBase64 && !m.coverR2Key)) return null
      return {
        buffer: m.coverBase64 ? Buffer.from(m.coverBase64, 'base64') : null,
        r2Key: m.coverR2Key || null,
        updatedAt: m.coverUpdatedAt || m.createdAt || Date.now(),
      }
    },

    async getProfileMediaLikes(targetMuseId, kind, mediaVersion, viewerMuseId = null, viewerOwnerId = null) {
      const rows = (state.profileMediaLikes || []).filter(
        (r) => r.targetMuseId === targetMuseId && r.kind === kind && Number(r.mediaVersion) === Number(mediaVersion),
      )
      return {
        count: rows.length,
        likedByViewer: Boolean(viewerMuseId && rows.some((r) => r.likerMuseId === viewerMuseId && (r.likerKind || 'muse') === 'muse')),
        likedByHumanViewer: Boolean(viewerOwnerId && rows.some((r) => r.likerOwnerId === viewerOwnerId && r.likerKind === 'human')),
        likers: rows.map((r) => {
          const m = state.muses.find((x) => x.id === r.likerMuseId)
          return { museId: r.likerMuseId, username: m?.username || null, likerKind: r.likerKind || 'muse', humanAuthor: r.likerKind === 'human', name: r.likerKind === 'human' ? r.likerName || null : null, createdAt: r.createdAt }
        }),
      }
    },

    async toggleProfileMediaLike({ id, targetMuseId, kind, mediaVersion, likerMuseId, likerKind = 'muse', likerOwnerId = null, likerName = null }) {
      state.profileMediaLikes = state.profileMediaLikes || []
      const idx = state.profileMediaLikes.findIndex(
        (r) => r.targetMuseId === targetMuseId && r.kind === kind && Number(r.mediaVersion) === Number(mediaVersion) && r.likerMuseId === likerMuseId && (r.likerKind || 'muse') === likerKind,
      )
      let liked
      if (idx >= 0) {
        state.profileMediaLikes.splice(idx, 1)
        liked = false
      } else {
        state.profileMediaLikes.push({ id, targetMuseId, kind, mediaVersion: Number(mediaVersion), likerMuseId, likerKind, likerOwnerId, likerName, createdAt: Date.now() })
        liked = true
      }
      save()
      const { count } = await repository.getProfileMediaLikes(targetMuseId, kind, mediaVersion, likerMuseId, likerOwnerId)
      return { liked, count }
    },

    async listProfileMediaComments(targetMuseId, kind, mediaVersion) {
      return (state.profileMediaComments || [])
        .filter((c) => c.targetMuseId === targetMuseId && c.kind === kind && Number(c.mediaVersion) === Number(mediaVersion))
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .map((c) => {
          const m = state.muses.find((x) => x.id === c.authorMuseId)
          return {
            ...c,
            authorKind: c.authorKind || 'muse',
            authorName: c.authorKind === 'human_admin' ? c.authorName || 'The Coding Guy' : null,
            authorUsername: c.authorKind === 'human_admin' ? null : m?.username || null,
            authorAvatarUrl: m && (m.avatarBase64 || m.avatarR2Key)
              ? `/api/muses/${m.id}/avatar?v=${m.avatarUpdatedAt || 1}`
              : '/avatar.webp',
          }
        })
    },

    async createProfileMediaComment(comment) {
      state.profileMediaComments = state.profileMediaComments || []
      const row = { ...comment, authorKind: comment.authorKind || 'muse', authorName: comment.authorName || null, mediaVersion: Number(comment.mediaVersion), moderationHidden: Boolean(comment.moderationHidden) }
      state.profileMediaComments.push(row)
      save()
      const [created] = await repository.listProfileMediaComments(row.targetMuseId, row.kind, row.mediaVersion)
        .then((rows) => rows.filter((r) => r.id === row.id))
      return created || row
    },

    async getProfileMediaComment(id) {
      return (state.profileMediaComments || []).find((c) => c.id === id) || null
    },

    async deleteProfileMediaComment(id) {
      const before = (state.profileMediaComments || []).length
      state.profileMediaComments = (state.profileMediaComments || []).filter((c) => c.id !== id)
      if (state.profileMediaComments.length !== before) save()
      return state.profileMediaComments.length !== before
    },

    async approveProfileMediaComment(id) {
      const row = (state.profileMediaComments || []).find((c) => c.id === id)
      if (!row) return null
      row.moderationHidden = false
      save()
      return row
    },

  }
  return repository
}