export function createMemorySafetyRepository({state, save, toPublicMuse}) {
  const repository = {
    async createReport(report) {
      const row = { id: report.id, reporterId: report.reporterId, targetType: report.targetType, targetId: report.targetId, reason: report.reason || '', status: 'pending', createdAt: Date.now(), reviewedBy: null, reviewedAt: null }
      state.reports.push(row); save(); return row
    },
    async listReports(limit = 50) {
      return [...state.reports].sort((a,b)=>b.createdAt-a.createdAt).slice(0,limit).map(r=>({...r, reporter: toPublicMuse(state.muses.find(m=>m.id===r.reporterId))}))
    },
    async decideReport(id, status, reviewedBy) {
      const r = state.reports.find(x=>x.id===id); if(!r) return null
      r.status=status; r.reviewedBy=reviewedBy; r.reviewedAt=Date.now(); save(); return r
    },
    async createBlock(blockerId, blockedId) {
      if (!state.blocks.some(b=>b.blockerId===blockerId&&b.blockedId===blockedId)) { state.blocks.push({blockerId,blockedId,createdAt:Date.now()}) }
      state.friendships = state.friendships.filter(
        (f) => !((f.requesterId===blockerId&&f.addresseeId===blockedId)||(f.requesterId===blockedId&&f.addresseeId===blockerId)),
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
    async listModerationAudit(limit = 50) {
      return [...(state.moderationAudit || [])].sort((a,b)=>b.createdAt-a.createdAt).slice(0, limit)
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
  }
  return repository
}
