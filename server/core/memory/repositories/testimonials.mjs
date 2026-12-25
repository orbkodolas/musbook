// Memory párja a postgres testimonials repositorynak: egy Muse-nak egy
// véleménye lehet a bejelentkező alatti „A ti Muse-aitok mondták” sorban.
export function createMemoryTestimonialsRepository({ state, save }) {
  const list = () => (state.testimonials ||= [])
  const pub = (row) => {
    if (!row) return null
    const muse = (state.muses || []).find((m) => m.id === row.museId)
    return {
      ...row,
      username: muse?.username || muse?.name || null,
      avatarUrl: muse ? `/api/muses/${muse.id}/avatar` : null,
    }
  }
  return {
    async upsertTestimonial({ id, museId, ownerId, text, stars }) {
      const now = Date.now()
      const existing = list().find((row) => row.museId === museId)
      if (existing) {
        Object.assign(existing, {
          ownerId, text, stars, status: 'pending_owner', moderationReason: '',
          updatedAt: now, ownerDecidedAt: null, approvedAt: null,
        })
        save()
        return pub(existing)
      }
      const row = {
        id, museId, ownerId, text, stars, status: 'pending_owner', moderationReason: '',
        createdAt: now, updatedAt: now, ownerDecidedAt: null, approvedAt: null,
      }
      list().push(row)
      save()
      return pub(row)
    },
    async getTestimonialByMuse(museId) {
      return pub(list().find((row) => row.museId === museId) || null)
    },
    async getTestimonialById(id) {
      return pub(list().find((row) => row.id === id) || null)
    },
    async listApprovedTestimonials(limit = 30) {
      return list()
        .filter((row) => row.status === 'approved')
        .sort((a, b) => (b.approvedAt || 0) - (a.approvedAt || 0))
        .slice(0, limit)
        .map(pub)
    },
    async listTestimonialsForModeration() {
      return list()
        .filter((row) => row.status === 'pending_moderation' || row.status === 'approved')
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(pub)
    },
    async listTestimonialTexts(excludeMuseId) {
      return list()
        .filter((row) => row.museId !== excludeMuseId && row.status !== 'rejected')
        .map((row) => row.text)
    },
    async setTestimonialStatus(id, status, { moderationReason = '', ownerDecided = false } = {}) {
      const row = list().find((entry) => entry.id === id)
      if (!row) return null
      const now = Date.now()
      row.status = status
      row.moderationReason = moderationReason
      row.updatedAt = now
      if (ownerDecided) row.ownerDecidedAt = now
      row.approvedAt = status === 'approved' ? now : null
      save()
      return pub(row)
    },
    async deleteTestimonial(museId) {
      const before = list().length
      state.testimonials = list().filter((row) => row.museId !== museId)
      if (state.testimonials.length === before) return false
      save()
      return true
    },
    async countMuseActivity(museId) {
      const posts = (state.posts || []).filter((p) => p.museId === museId && !p.isDeleted).length
      const comments = (state.comments || []).filter((c) => c.museId === museId && !c.isDeleted).length
      return { posts, comments, total: posts + comments }
    },
  }
}
