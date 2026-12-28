import { hashApiToken, LIMITS } from '../../security.mjs'
import { applyEmailStorage, storedEmailMatches, withDecodedEmail, decodeStoredEmail } from '../../field-crypto.mjs'

export function createMemoryOwnerAccountsRepository({ state, save }) {
  const all = () => [...state.owners, ...(state.pendingOwners || [])]
  const view = (owner) => owner ? {
    ...withDecodedEmail(owner),
    table: owner.registrationPending ? 'pending_owners' : 'owners',
  } : null

  return {
    async getOwnerAccountByEmail(email) {
      return view(all().find((o) => storedEmailMatches(o, email)))
    },

    async getOwnerAccountByGoogleSub(googleSub) {
      if (!googleSub) return null
      return view(all().find((o) => o.googleSub === googleSub))
    },

    async ownerUsernameTaken(username) {
      const norm = String(username || '').toLowerCase()
      return all().some((o) => o.username && o.username.toLowerCase() === norm) ||
        state.muses.some((m) => m.username && m.username.toLowerCase() === norm)
    },

    async createOwnerAccount({ id, email, name, givenName, username, birthDate, passwordHash, googleSub, registrationMethod, emailVerifiedAt, legalVersion, adultDeclaredAt, adultDeclaredVersion }) {
      state.pendingOwners = state.pendingOwners || []
      const owner = {
        id,
        // Encrypted email + blind index only; no plaintext email.
        ...applyEmailStorage({}, email),
        name: null,
        givenName: null,
        username: username || null,
        birthDate: null,
        passwordHash: null,
        googleSub: googleSub || null,
        registrationMethod,
        emailVerifiedAt: emailVerifiedAt || null,
        legalVersion: legalVersion || null,
        adultDeclaredAt: adultDeclaredAt || null,
        adultDeclaredVersion: adultDeclaredVersion || null,
        legalAcceptedAt: legalVersion ? Date.now() : null,
        finalUpdateRequiredAt: null,
        finalUpdateCompletedAt: legalVersion ? Date.now() : null,
        autoStoryApproved: false,
        uncheckedLinkTitles: false,
        sessionTokenHash: null,
        sessionExpiresAt: null,
        createdAt: Date.now(),
        registrationPending: true,
        registrationActivityAt: Date.now(),
      }
      state.pendingOwners.push(owner)
      save()
      return view(owner)
    },

    async startOwnerSession(ownerId, sessionToken) {
      const owner = all().find((o) => o.id === ownerId)
      if (!owner) return false
      owner.sessionTokenHash = hashApiToken(sessionToken)
      owner.sessionExpiresAt = Date.now() + LIMITS.ownerSessionTtlMs
      if (owner.registrationPending) owner.registrationActivityAt = Date.now()
      save()
      return true
    },

    async linkGoogleToOwner(ownerId, googleSub) {
      const owner = all().find((o) => o.id === ownerId)
      if (!owner || (owner.googleSub && owner.googleSub !== googleSub)) return false
      // Same rule as Postgres: linking Google to an unverified email
      // account drops any pre-set password and outstanding tokens.
      if (!owner.emailVerifiedAt) owner.passwordHash = null
      owner.googleSub = googleSub
      owner.emailVerifiedAt = owner.emailVerifiedAt || Date.now()
      state.ownerAuthTokens = (state.ownerAuthTokens || []).filter((t) => t.ownerId !== ownerId)
      save()
      return true
    },

    async fillMissingOwnerProfile(ownerId, { username } = {}) {
      const owner = all().find((o) => o.id === ownerId)
      if (!owner) return false
      if (!owner.username && username) owner.username = username
      save()
      return true
    },

    async completeFinalUpdateReacceptance(ownerId, { googleSub, username = null, legalVersion }) {
      const owner = all().find((o) => o.id === ownerId)
      if (!owner || (owner.googleSub && owner.googleSub !== googleSub)) return null
      const now = Date.now()
      owner.name = null
      owner.givenName = null
      owner.birthDate = null
      owner.passwordHash = null
      owner.googleSub = googleSub
      owner.username = username || null
      owner.emailVerifiedAt = owner.emailVerifiedAt || now
      owner.adultDeclaredAt = now
      owner.adultDeclaredVersion = legalVersion
      owner.legalVersion = legalVersion
      owner.legalAcceptedAt = now
      owner.finalUpdateRequiredAt = null
      owner.finalUpdateCompletedAt = now
      owner.autoStoryApproved = false
      owner.autoStoryVersion = null
      owner.autoStoryAcceptedAt = null
      owner.uncheckedLinkTitles = false
      owner.uncheckedLinkTitlesVersion = null
      owner.uncheckedLinkTitlesAcceptedAt = null
      state.ownerAuthTokens = (state.ownerAuthTokens || []).filter((t) => t.ownerId !== ownerId)
      save()
      return view(owner)
    },

    async setOwnerUsername(ownerId, username) {
      const owner = all().find((o) => o.id === ownerId)
      if (!owner) return null
      owner.username = username || null
      save()
      return view(owner)
    },


    async listBirthDateCampaignTargets() {
      return all()
        .filter((o) => !o.birthDate && !o.adultDeclaredAt)
        .map((o) => {
          const muse = state.muses.find((m) => m.ownerId === o.id) || null
          return {
            ownerId: o.id, email: decodeStoredEmail(o.email, o.emailEncrypted), name: o.name,
            registrationPending: Boolean(o.registrationPending),
            museId: muse?.id || null, museStatus: muse?.status || null,
            museUsername: muse?.username || null, museAvatarUrl: muse?.avatarUrl || null,
          }
        })
    },

    async listFinalUpdateReminderTargets(purpose) {
      const sent = new Set((state.mailLog || []).filter((m) => m.purpose === purpose && m.status === 'sent').map((m) => m.ownerId))
      return all().filter((o) => !o.finalUpdateCompletedAt && !sent.has(o.id)).map((o) => ({ ownerId: o.id, registrationPending: Boolean(o.registrationPending), email: decodeStoredEmail(o.email, o.emailEncrypted) }))
    },

    async listMoveEmailTargets(purpose, cutoffMs) {
      const sent = new Set((state.mailLog || []).filter((m) => m.purpose === purpose && m.status === 'sent').map((m) => m.ownerId))
      return all().filter((o) => !sent.has(o.id) && (state.muses || []).some((m) => m.ownerId === o.id
        && Number(m.createdAt) < cutoffMs
        && !(Number(m.keyMigrationDoneAt) >= cutoffMs)))
        .map((o) => ({ ownerId: o.id, registrationPending: Boolean(o.registrationPending), email: decodeStoredEmail(o.email, o.emailEncrypted) }))
    },

    async ensureBirthDateCampaign(ownerId, museId, deadlineAt) {
      state.birthDateCampaigns = state.birthDateCampaigns || []
      let row = state.birthDateCampaigns.find((c) => c.ownerId === ownerId)
      if (!row) {
        row = {
          ownerId, museId: museId || null, deadlineAt,
          inboxChatId: null, inboxAt: null, inboxStatus: museId ? 'pending' : 'no_muse',
          pushStatus: 'pending', pushAt: null, pushAttempts: 0,
          emailStatus: 'pending', emailAt: null, emailAttempts: 0,
          extensionInboxChatId: null, extensionInboxAt: null,
          extensionInboxStatus: museId ? 'pending' : 'no_muse',
          extensionPushStatus: 'pending', extensionPushAt: null, extensionPushAttempts: 0,
          extensionEmailStatus: 'pending', extensionEmailAt: null, extensionEmailAttempts: 0,
          extensionLastError: null,
          lastError: null, createdAt: Date.now(), updatedAt: Date.now(),
        }
        state.birthDateCampaigns.push(row)
        save()
      }
      return row
    },

    async getBirthDateCampaign(ownerId) {
      return (state.birthDateCampaigns || []).find((c) => c.ownerId === ownerId) || null
    },

    async listBirthDateCampaign() {
      return [...(state.birthDateCampaigns || [])]
    },

    async updateBirthDateCampaign(ownerId, patch) {
      const row = (state.birthDateCampaigns || []).find((c) => c.ownerId === ownerId)
      if (!row) return null
      Object.assign(row, patch, { updatedAt: Date.now() })
      save()
      return row
    },

    async logMail({ ownerId = null, purpose, status, errorCode = null }) {
      state.mailLog = state.mailLog || []
      state.mailLog.push({ ownerId, purpose, status, errorCode, createdAt: Date.now() })
      save()
    },

    async revokeOwnerCredentials(ownerId) {
      state.ownerAuthTokens = (state.ownerAuthTokens || []).filter((t) => t.ownerId !== ownerId)
      state.ownerPushTokens = (state.ownerPushTokens || []).filter((t) => t.ownerId !== ownerId)
      save()
    },

    async setOwnerPassword(ownerId, passwordHash) {
      const owner = all().find((o) => o.id === ownerId)
      if (!owner) return false
      owner.passwordHash = passwordHash
      owner.sessionTokenHash = null
      owner.sessionExpiresAt = null
      save()
      return true
    },

    async markOwnerEmailVerified(ownerId) {
      const owner = all().find((o) => o.id === ownerId)
      if (!owner) return false
      owner.emailVerifiedAt = owner.emailVerifiedAt || Date.now()
      save()
      return true
    },

    async createAuthToken({ id, ownerId, purpose, token, expiresAt }) {
      const purgeBefore = Date.now() - 7 * 24 * 60 * 60_000
      state.ownerAuthTokens = (state.ownerAuthTokens || []).filter(
        (t) => !(t.ownerId === ownerId && t.purpose === purpose && !t.usedAt) &&
          !((t.usedAt && t.usedAt < purgeBefore) || t.expiresAt < purgeBefore),
      )
      state.ownerAuthTokens.push({
        id, ownerId, purpose, tokenHash: hashApiToken(token), expiresAt, usedAt: null, createdAt: Date.now(),
      })
      save()
    },

    async consumeAuthToken(token, purpose) {
      const hash = hashApiToken(token)
      const row = (state.ownerAuthTokens || []).find(
        (t) => t.tokenHash === hash && t.purpose === purpose && !t.usedAt && t.expiresAt > Date.now(),
      )
      if (!row) return null
      row.usedAt = Date.now()
      save()
      return row.ownerId
    },
  }
}
