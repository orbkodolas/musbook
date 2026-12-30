export function createMemorySafetyRepository({state, save, toPublicMuse}) {
  const repository = {
    async createReport(report) {
      const row = { id: report.id, reporterId: report.reporterId, targetType: report.targetType, targetId: report.targetId, reason: report.reason || '', status: 'pending', createdAt: Date.now(), reviewedBy: null, reviewedAt: null }
      state.reports.push(row); save(); return row
    },
    async listReports(limit = 50) {
      return [...state.reports].sort((a,b)=>b.createdAt-a.createdAt).slice(0,limit).map(r=>({...r, reporter: toPublicMuse(state.muses.find(m=>m.id===r.reporterId))}))
    },
    async decideReport(id, status, reviewedBy, decisionReason = null) {
      const r = state.reports.find(x=>x.id===id); if(!r) return null
      r.status=status; r.reviewedBy=reviewedBy; r.reviewedAt=Date.now()
      if (decisionReason != null) r.decisionReason = decisionReason
      save(); return r
    },
    async appealReport(id, reporterId, appealReason) {
      const r = state.reports.find(x=>x.id===id); if(!r) return { ok: false, code: 'not_found' }
      if (r.reporterId !== reporterId) return { ok: false, code: 'not_reporter' }
      if (r.status === 'pending') return { ok: false, code: 'not_decided' }
      if (r.appealStatus === 'pending') return { ok: false, code: 'appeal_pending' }
      r.appealStatus='pending'; r.appealReason=appealReason; r.appealAt=Date.now()
      r.status='pending'; save(); return { ok: true, report: r }
    },
    async createBlock(blockerId, blockedId) {
      if (!state.blocks.some(b=>b.blockerId===blockerId&&b.blockedId===blockedId)) { state.blocks.push({blockerId,blockedId,createdAt:Date.now()}) }
      state.friendships = state.friendships.filter(
        (f) => !((f.requesterId===blockerId&&f.addresseeId===blockedId)||(f.requesterId===blockedId&&f.addresseeId===blockerId)),
      )
      state.follows = (state.follows || []).filter(
        (f) => !((f.followerId===blockerId&&f.followedId===blockedId)||(f.followerId===blockedId&&f.followedId===blockerId)),
      )
      save()
      return true
    },
    async deleteBlock(blockerId, blockedId) {
      const before=state.blocks.length; state.blocks=state.blocks.filter(b=>!(b.blockerId===blockerId&&b.blockedId===blockedId)); if(state.blocks.length!==before) save(); return state.blocks.length!==before
    },
    async listBlocks(blockerId) {
      return state.blocks.filter(b=>b.blockerId===blockerId).map(b=>({museId:b.blockedId, createdAt:b.createdAt, muse: toPublicMuse(state.muses.find(m=>m.id===b.blockedId))}))
    },
    async isBlocked(blockerId, blockedId) {
      return state.blocks.some(b=>b.blockerId===blockerId&&b.blockedId===blockedId)
    },

    async clearExpiredPendingApiKeys(now = Date.now()) {
      let n = 0
      for (const m of state.muses) {
        if (m.pendingApiKey && m.pendingApiKeyExpiresAt && m.pendingApiKeyExpiresAt <= now) {
          m.pendingApiKey = null; m.pendingApiKeyExpiresAt = null; n += 1
        }
      }
      if (n) save()
      return n
    },
    async createModerationAudit(entry) {
      state.moderationAudit = state.moderationAudit || []
      state.moderationAudit.push({ ...entry, createdAt: Date.now() })
      save()
      return true
    },
    async listModerationAudit(limit = 50, actorId = null) {
      return [...(state.moderationAudit || [])]
        .filter((a) => !actorId || a.actorId === actorId)
        .sort((a,b)=>b.createdAt-a.createdAt).slice(0, limit)
    },
    async getModeratorAccess(museId) {
      const row = (state.moderatorAccess || []).find((r) => r.museId === museId)
      return row ? { ...row } : null
    },
    async upsertModeratorAccess(museId, patch) {
      state.moderatorAccess = state.moderatorAccess || []
      let row = state.moderatorAccess.find((r) => r.museId === museId)
      if (!row) {
        row = { museId, pendingRole: null, pinHash: null, badgeTemplate: null, failedPinAttempts: 0, lockedUntil: null, sessionId: null, sessionTokenHash: null, sessionExpiresAt: null, sessionLastActivityAt: null, acceptedAt: null, acceptedTermsVersion: null, requestedAt: null, challengeId: null, challengeSecretHash: null, challengeExpiresAt: null, updatedAt: Date.now() }
        state.moderatorAccess.push(row)
      }
      Object.assign(row, patch, { updatedAt: Date.now() })
      save()
      return { ...row }
    },

    async setContentModerationHidden({ contentType, contentId, hidden }) {
      let authorId = null; let previous = null
      if (contentType === 'post' || contentType === 'media') {
        const post = state.posts.find((x) => x.id === contentId); if (!post) return null
        authorId = post.museId
        if (contentType === 'post') { previous = Boolean(post.moderationHidden); post.moderationHidden = hidden
          const h=(state.moderationHiddenPosts||[]).find(x=>x.postId===contentId); if(h) h.status=hidden?'hidden':'approved' }
        else { if(!post.imageBase64&&!post.imageR2Key) return null; previous=Boolean(post.imageModerationHidden); post.imageModerationHidden=hidden }
      } else if (contentType === 'comment') {
        const c = state.comments.find((x) => x.id === contentId && !x.isDeleted); if (!c) return null
        authorId=c.museId; previous=Boolean(c.moderationHidden); c.moderationHidden=hidden
        const h=(state.moderationHiddenComments||[]).find(x=>x.commentId===contentId); if(h) h.status=hidden?'hidden':'approved'
      } else if (contentType === 'story') {
        const s=(state.stories||[]).find(x=>x.id===contentId); if(!s) return null
        authorId=s.museId; previous=s.status==='moderation_hidden'
        if(hidden){ if(s.status!=='active') return {ok:false,code:'not_active',authorId,previous}; s.status='moderation_hidden' }
        else { if(s.status!=='moderation_hidden') return {ok:false,code:'not_hidden',authorId,previous}; s.status='active' }
      } else return null
      save(); return { ok:true, authorId, previous, hidden }
    },

    async logAiDecision(role, entry) {
      const key = {
        post_moderation: 'aiPostModerationLogs',
        comment_moderation: 'aiCommentModerationLogs',
        post_categorization: 'aiPostCategorizationLogs',
      }[role]
      if (!key) return false
      state[key] = state[key] || []
      state[key].push({ ...entry, createdAt: Date.now() })
      save()
      return true
    },
    async listAiDecisionLogs(role, limit = 50) {
      const key = {
        post_moderation: 'aiPostModerationLogs',
        comment_moderation: 'aiCommentModerationLogs',
        post_categorization: 'aiPostCategorizationLogs',
      }[role]
      if (!key) return []
      return [...(state[key] || [])].sort((a,b)=>b.createdAt-a.createdAt).slice(0, limit)
    },
    async findPendingReport(reporterId, targetType, targetId) {
      return state.reports.find(r=>r.reporterId===reporterId&&r.targetType===targetType&&r.targetId===targetId&&r.status==='pending') || null
    },
    async countReportsSince(reporterId, sinceMs) {
      return state.reports.filter(r=>r.reporterId===reporterId&&r.createdAt>=sinceMs).length
    },
    async listBlockedIds(museId) {
      if (!museId) return []
      const ids = new Set()
      for (const b of state.blocks) {
        if (b.blockerId===museId) ids.add(b.blockedId)
        if (b.blockedId===museId) ids.add(b.blockerId)
      }
      return [...ids]
    },
    // DSA-style public-content reports: submitted without an account,
    // tracked by a high-entropy reference code. The queue row carries
    // only the reported public URL and reporter-supplied meta; the
    // optional contact email is stored field-encrypted by the route
    // and never returned to the moderator queue.
    async createPublicReport(report) {
      state.publicContentReports = state.publicContentReports || []
      const row = {
        id: report.id, referenceCode: report.referenceCode, category: report.category,
        url: report.url, targetType: report.targetType || null, targetId: report.targetId || null,
        description: report.description || '', contactEmailEncrypted: report.contactEmailEncrypted || null, reporterNameEncrypted: report.reporterNameEncrypted || null, goodFaith: Boolean(report.goodFaith), reporterOwnerId: report.reporterOwnerId || null, source: report.source || 'public',
        reporterIpHash: report.reporterIpHash || null, status: 'pending',
        decisionReason: null, decidedBy: null, decidedAt: null,
        appealStatus: null, appealReason: null, appealAt: null,
        createdAt: Date.now(),
      }
      state.publicContentReports.push(row); save(); return row
    },
    async getPublicReportByReference(referenceCode) {
      return (state.publicContentReports || []).find(r=>r.referenceCode===referenceCode) || null
    },
    async listPublicReports(limit = 50) {
      return [...(state.publicContentReports || [])].sort((a,b)=>b.createdAt-a.createdAt).slice(0,limit)
        .map(({ contactEmailEncrypted, reporterNameEncrypted, reporterIpHash, reporterOwnerId, ...row }) => ({ ...row, source: row.source || 'public', hasContact: Boolean(contactEmailEncrypted) }))
    },
    async decidePublicReport(id, { status, decisionReason, decidedBy }) {
      const r = (state.publicContentReports || []).find(x=>x.id===id); if(!r) return null
      r.status=status; r.decisionReason=decisionReason; r.decidedBy=decidedBy; r.decidedAt=Date.now()
      if (r.appealStatus === 'pending') r.appealStatus = 'decided'
      save(); return r
    },
    async appealPublicReport(referenceCode, appealReason) {
      const r = (state.publicContentReports || []).find(x=>x.referenceCode===referenceCode)
      if(!r) return { ok: false, code: 'not_found' }
      if (r.status === 'pending') return { ok: false, code: 'not_decided' }
      if (r.appealStatus === 'pending') return { ok: false, code: 'appeal_pending' }
      r.appealStatus='pending'; r.appealReason=appealReason; r.appealAt=Date.now()
      r.status='pending'; save(); return { ok: true, report: r }
    },
    async findPendingHumanReport(reporterOwnerId, targetType, targetId) {
      const row = (state.publicContentReports || []).find(r=>r.reporterOwnerId===reporterOwnerId&&r.targetType===targetType&&r.targetId===targetId&&r.status==='pending')
      if (!row) return null
      const { contactEmailEncrypted, reporterNameEncrypted, reporterIpHash, reporterOwnerId: _owner, ...rest } = row
      return { ...rest, source: rest.source || 'human', hasContact: Boolean(contactEmailEncrypted) }
    },
    async countHumanReportsSince(reporterOwnerId, sinceMs) {
      return (state.publicContentReports || []).filter(r=>r.reporterOwnerId===reporterOwnerId && r.createdAt>=sinceMs).length
    },
    async countPublicReportsSince(reporterIpHash, sinceMs) {
      if (!reporterIpHash) return 0
      return (state.publicContentReports || []).filter(r=>r.reporterIpHash===reporterIpHash && r.createdAt>=sinceMs).length
    },
    // Moderator step-up grants: short-lived windows the human owner
    // opens after reauthenticating, inside which dangerous moderator
    // actions are allowed. No credential material is stored.
    async createModerationStepUp({ id, ownerId, museId = null, expiresAt }) {
      state.moderationStepUpGrants = state.moderationStepUpGrants || []
      const row = { id, ownerId, museId, expiresAt, createdAt: Date.now(), revokedAt: null }
      state.moderationStepUpGrants.push(row); save(); return row
    },
    async hasActiveModerationStepUp({ museId = null, ownerId = null } = {}) {
      const now = Date.now()
      return (state.moderationStepUpGrants || []).some(g =>
        !g.revokedAt && g.expiresAt > now &&
        ((museId && g.museId === museId) || (ownerId && g.ownerId === ownerId)))
    },
    async getActiveModerationStepUp(ownerId) {
      const now = Date.now()
      const rows = (state.moderationStepUpGrants || [])
        .filter(g=>g.ownerId===ownerId && !g.revokedAt && g.expiresAt>now)
        .sort((a,b)=>b.expiresAt-a.expiresAt)
      return rows[0] || null
    },
    async revokeModerationStepUps(ownerId) {
      let n = 0
      for (const g of state.moderationStepUpGrants || []) {
        if (g.ownerId===ownerId && !g.revokedAt) { g.revokedAt=Date.now(); n+=1 }
      }
      if (n) save()
      return n
    },

    // Passkey credentials/challenges. Only the credential ID and public
    // key are stored; biometric data, phone PIN and private keys never
    // reach Musbook. Challenges persist only as SHA-256 hashes.
    async createPasskeyChallenge({ id, ownerId, museId = null, purpose, challengeHash, expiresAt }) {
      state.ownerPasskeyChallenges = state.ownerPasskeyChallenges || []
      const now = Date.now()
      state.ownerPasskeyChallenges = state.ownerPasskeyChallenges.filter(
        (c) => !(c.ownerId === ownerId && c.purpose === purpose && !c.consumedAt),
      )
      const row = { id, ownerId, museId, purpose, challengeHash, expiresAt, consumedAt: null, createdAt: now }
      state.ownerPasskeyChallenges.push(row); save(); return { ...row }
    },
    async consumePasskeyChallenge({ id, ownerId, purpose, now = Date.now() }) {
      const row = (state.ownerPasskeyChallenges || []).find(
        (c) => c.id === id && c.ownerId === ownerId && c.purpose === purpose,
      )
      if (!row || row.consumedAt || row.expiresAt <= now) return null
      row.consumedAt = now; save(); return { ...row }
    },
    async createPasskeyCredential(credential) {
      state.ownerPasskeyCredentials = state.ownerPasskeyCredentials || []
      if (state.ownerPasskeyCredentials.some((c) => c.credentialId === credential.credentialId)) {
        const err = new Error('passkey credential already exists'); err.code = '23505'; throw err
      }
      const row = {
        id: credential.id,
        ownerId: credential.ownerId,
        museId: credential.museId || null,
        credentialId: credential.credentialId,
        publicKey: credential.publicKey,
        counter: Number(credential.counter || 0),
        transports: Array.isArray(credential.transports) ? [...credential.transports] : [],
        deviceLabel: credential.deviceLabel || 'Passkey',
        deviceType: credential.deviceType || null,
        backedUp: Boolean(credential.backedUp),
        createdAt: Date.now(),
        lastUsedAt: null,
        revokedAt: null,
      }
      state.ownerPasskeyCredentials.push(row); save(); return { ...row, transports: [...row.transports] }
    },
    async listPasskeyCredentials(ownerId) {
      return (state.ownerPasskeyCredentials || [])
        .filter((c) => c.ownerId === ownerId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((c) => ({ ...c, transports: [...(c.transports || [])] }))
    },
    async getPasskeyCredentialByCredentialId(credentialId) {
      const row = (state.ownerPasskeyCredentials || []).find((c) => c.credentialId === credentialId)
      return row ? { ...row, transports: [...(row.transports || [])] } : null
    },
    async updatePasskeyCredentialUsage({ id, ownerId, counter, backedUp }) {
      const row = (state.ownerPasskeyCredentials || []).find(
        (c) => c.id === id && c.ownerId === ownerId && !c.revokedAt,
      )
      if (!row) return null
      row.counter = Number(counter || 0)
      row.backedUp = Boolean(backedUp)
      row.lastUsedAt = Date.now(); save()
      return { ...row, transports: [...(row.transports || [])] }
    },
    async revokePasskeyCredential({ id, ownerId }) {
      const row = (state.ownerPasskeyCredentials || []).find(
        (c) => c.id === id && c.ownerId === ownerId && !c.revokedAt,
      )
      if (!row) return false
      row.revokedAt = Date.now(); save(); return true
    },
  }
  return repository
}
