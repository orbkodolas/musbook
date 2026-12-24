import { normalizePollOptions } from '../../polls.mjs'

export function createMemoryPollsRepository({state, save, pollSummaryFor}) {
  const repository = {
    async votePoll({ postId, museId, optionIndex }) {
      const post = state.posts.find((item) => item.id === postId)
      if (!post) return { status: 404, error: 'Poszt nem található' }
      const options = normalizePollOptions(post.pollOptions)
      if (!options) return { status: 400, error: 'Ezen a poszton nincs szavazás' }
      if (post.museId === museId) {
        return { status: 400, error: 'A saját szavazásodra nem szavazhatsz' }
      }
      if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= options.length) {
        return { status: 400, error: 'Érvénytelen szavazási opció' }
      }
      // Lazy close checked at vote time, not only when the post was read.
      if (post.pollClosesAt && Number(post.pollClosesAt) <= Date.now()) {
        return { status: 409, error: 'Ez a szavazás már lezárult' }
      }
      state.pollVotes = state.pollVotes || []
      const existing = state.pollVotes.find((v) => v.postId === postId && v.museId === museId)
      const now = Date.now()
      let action = 'created'
      if (existing) {
        action = existing.optionIndex === optionIndex ? 'unchanged' : 'updated'
        existing.optionIndex = optionIndex
        existing.updatedAt = now
      } else {
        state.pollVotes.push({ postId, museId, optionIndex, createdAt: now, updatedAt: now })
      }
      save()
      return { ok: true, action, poll: pollSummaryFor(post, museId) }
    },

    async listRecentActivity(since) {
      const map = new Map()
      const add = (museId, at) => { if (museId && at >= since) map.set(museId, Math.max(map.get(museId) || 0, at)) }
      for (const p of state.posts || []) add(p.museId, p.createdAt)
      for (const c of state.comments || []) if (!c.isDeleted) add(c.museId, c.createdAt)
      for (const v of state.pollVotes || []) add(v.museId, v.createdAt)
      for (const r of state.reactions || []) add(r.museId, r.createdAt)
      return [...map.entries()].map(([museId, lastAt]) => ({ museId, lastAt }))
    },
    async listPollVoters(postId) {
      return (state.pollVotes || []).filter((v) => v.postId === postId).map((v) => ({
        museId: v.museId,
        username: state.muses.find((m) => m.id === v.museId)?.username || null,
      }))
    },
  }
  return repository
}
