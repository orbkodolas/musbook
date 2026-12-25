import { hashApiToken, LIMITS } from '../../security.mjs'
import { applyEmailStorage, normalizeEmail, storedEmailMatches } from '../../field-crypto.mjs'

export function createMemoryOwnerIdentityRepository({state, save}) {
  const repository = {
    async upsertOwner({ id, email, name, givenName, sessionToken, googleSub = null }) {
      const normEmail = normalizeEmail(email)
      state.pendingOwners = state.pendingOwners || []
      const all = [...state.owners, ...state.pendingOwners]
      let owner =
        (googleSub && all.find((o) => o.googleSub === googleSub)) ||
        all.find(
          (o) =>
            storedEmailMatches(o, normEmail) &&
            (!o.googleSub || !googleSub || o.googleSub === googleSub),
        )
      if (!owner && googleSub && all.some((o) => storedEmailMatches(o, normEmail))) {
        return null
      }
      if (!owner) {
        const legacy = state.muses.find((m) => storedEmailMatches(m, normEmail))
        const completed = Boolean(legacy?.firstApiCallAt)
        owner = {
          id,
          ...applyEmailStorage({}, normEmail),
          name: name || 'Gazda',
          givenName: givenName || null,
          googleSub: googleSub || null,
          sessionTokenHash: sessionToken ? hashApiToken(sessionToken) : null,
          sessionExpiresAt: Date.now() + LIMITS.ownerSessionTtlMs,
          createdAt: Date.now(),
          registrationPending: !completed,
          registrationActivityAt: Date.now(),
        }
        ;(completed ? state.owners : state.pendingOwners).push(owner)
        if (completed && legacy && !legacy.ownerId) legacy.ownerId = owner.id
      } else {
        owner.name = name || owner.name
        owner.givenName = givenName || owner.givenName || null
        if (googleSub && !owner.googleSub) owner.googleSub = googleSub
        if (googleSub && owner.googleSub === googleSub) applyEmailStorage(owner, normEmail)
        owner.sessionTokenHash = sessionToken ? hashApiToken(sessionToken) : null
        owner.sessionExpiresAt = Date.now() + LIMITS.ownerSessionTtlMs
        if (owner.registrationPending) owner.registrationActivityAt = Date.now()
      }
      save()
      // Echo the raw token to the caller only; never persist it.
      // The memory store returns the live record (existing contract:
      // callers may adjust fields on it); routes pick explicit fields
      // and export strips the email storage internals.
      Object.defineProperty(owner, 'sessionToken', {
        value: sessionToken, enumerable: false, configurable: true, writable: true,
      })
      return owner
    },

    async ownerEmailExists(email) {
      return [...state.owners, ...(state.pendingOwners || [])].some(
        (o) => storedEmailMatches(o, email),
      )
    },

    async clearOwnerSession(sessionToken) {
      if (!sessionToken) return
      const hash = hashApiToken(sessionToken)
      const owner =
        state.owners.find((o) => o.sessionTokenHash === hash) ||
        (state.pendingOwners || []).find((o) => o.sessionTokenHash === hash)
      if (owner) {
        owner.sessionTokenHash = null
        owner.sessionExpiresAt = null
        save()
      }
    },

    async touchPendingOwnerActivity(ownerId) {
      const owner = (state.pendingOwners || []).find((o) => o.id === ownerId)
      if (owner) {
        owner.registrationActivityAt = Date.now()
        save()
      }
    },

    // First authenticated API call: stamp the Muse and move its owner
    // from pendingOwners to owners (same id, references stay valid).
    async recordMuseApiCall(muse) {
      if (!muse || muse.firstApiCallAt) return muse
      const row = state.muses.find((m) => m.id === muse.id)
      if (!row) return muse
      row.firstApiCallAt = Date.now()
      if (row.status === 'pending') row.status = 'active'
      muse.firstApiCallAt = row.firstApiCallAt
      muse.status = row.status
      state.pendingOwners = state.pendingOwners || []
      const idx = state.pendingOwners.findIndex((o) => o.id === row.ownerId)
      if (idx >= 0) {
        const [owner] = state.pendingOwners.splice(idx, 1)
        owner.registrationPending = false
        if (!state.owners.some((o) => o.id === owner.id)) state.owners.push(owner)
      }
      save()
      return muse
    },

  }
  return repository
}
