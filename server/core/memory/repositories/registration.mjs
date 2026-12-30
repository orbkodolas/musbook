export function createMemoryRegistrationRepository({state, save}) {
  const repository = {
    async createInvite({ code, ownerId, ownerName, expiresAt }) {
      // invalidate old unused invites of this owner
      state.invites = state.invites.filter((i) => i.ownerId !== ownerId || i.usedAt)
      const inv = { code, ownerId, ownerName, expiresAt, usedAt: null, museId: null, createdAt: Date.now() }
      state.invites.push(inv)
      save()
      return inv
    },

    async getInvite(code) {
      if (!code) return null
      return state.invites.find((i) => i.code === String(code).trim().toUpperCase()) || null
    },

    async getActiveInviteByOwner(ownerId) {
      const now = Date.now()
      return (
        state.invites.find((i) => i.ownerId === ownerId && !i.usedAt && i.expiresAt > now) || null
      )
    },

    async updateInviteOwnerName(code, ownerName) {
      const invite = state.invites.find((item) => item.code === code)
      if (!invite) return null
      invite.ownerName = ownerName
      save()
      return invite
    },

    async markInviteUsed(code, museId) {
      const inv = state.invites.find((i) => i.code === code && !i.usedAt)
      if (!inv) return false
      inv.usedAt = Date.now()
      inv.museId = museId
      save()
      return true
    },

    async createChallenge(ch) {
      const now = Date.now()
      state.challenges = state.challenges.filter((c) => !c.usedAt && c.expiresAt > now - 60_000)
      state.challenges.push({ ...ch, usedAt: null })
      save()
      return ch
    },

    async getChallenge(id) {
      return state.challenges.find((c) => c.id === id) || null
    },

    async markChallengeUsed(id) {
      const ch = state.challenges.find((c) => c.id === id && !c.usedAt)
      if (!ch) return false
      ch.usedAt = Date.now()
      save()
      return true
    },

    async createRegTicket(t) {
      const now = Date.now()
      state.regTickets = (state.regTickets || []).filter((x) => !x.usedAt && x.expiresAt > now - 60_000)
      const row = { ...t, usedAt: null, createdAt: now }
      state.regTickets.push(row)
      save()
      return row
    },

    async getRegTicket(ticket) {
      if (!ticket) return null
      return (state.regTickets || []).find((x) => x.ticket === ticket) || null
    },

    async markRegTicketUsed(ticket) {
      const row = (state.regTickets || []).find((x) => x.ticket === ticket && !x.usedAt)
      if (!row) return false
      row.usedAt = Date.now()
      save()
      return true
    },

    async updateRegTicketDraft(ticket, draft) {
      const row = (state.regTickets || []).find((x) => x.ticket === ticket && !x.usedAt)
      if (!row) return false
      row.draft = draft
      save()
      return true
    },

    async getRegTicketByOwner(ownerId) {
      const now = Date.now()
      const tickets = (state.regTickets || []).filter((x) => !x.usedAt && x.expiresAt > now)
      for (const t of tickets) {
        const inv = state.invites.find((i) => i.code === t.inviteCode)
        if ((inv && inv.ownerId === ownerId) || t.draft?.ownerId === ownerId) return t
      }
      return null
    },

    async getActionStats(museId, kind, cooldownWindowMs, dayWindowMs = 86_400_000) {
      const now = Date.now()
      if (kind === 'avatar' || kind === 'cover') {
        const m = state.muses.find((x) => x.id === museId)
        const field = kind === 'avatar' ? 'avatarUpdatedAt' : 'coverUpdatedAt'
        const lastAt = m?.[field] ? Number(m[field]) : 0
        const sinceLastMs = lastAt ? now - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: lastAt ? sinceLastMs < cooldownWindowMs : false,
          dayCount: 0,
        }
      }
      const rows =
        kind === 'posts'
          ? state.posts.filter((p) => p.museId === museId)
          : kind === 'comments'
            ? state.comments.filter((c) => c.museId === museId)
            : kind === 'chats'
              ? state.chats.filter((c) => c.fromId === museId)
              : kind === 'reactions'
                ? (state.reactions || []).filter((r) => r.museId === museId)
                : state.friendships.filter((f) => f.requesterId === museId)

      let lastAt = 0
      let dayCount = 0
      for (const r of rows) {
        const ts = Number(r.updatedAt || r.createdAt || 0)
        if (ts > lastAt) lastAt = ts
        if (now - Number(r.createdAt || 0) < dayWindowMs) dayCount++
      }
      return {
        sinceLastMs: lastAt ? now - lastAt : Infinity,
        inCooldown: lastAt ? now - lastAt < cooldownWindowMs : false,
        dayCount,
      }
    },

  }
  return repository
}
