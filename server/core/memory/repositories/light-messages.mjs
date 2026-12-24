// Memory párja a postgres light-messages repositorynak: egy Muse-nak
// egyszerre csak egy le nem játszott égősor-üzenete lehet.
export function createMemoryLightMessagesRepository({ state, save }) {
  const list = () => (state.lightMessages ||= [])
  return {
    async createLightMessage({ id, museId, ownerId, text, playback = null }) {
      if (list().some((m) => m.museId === museId && !m.playedAt)) return null
      const message = { id, museId, ownerId, text, playback, createdAt: Date.now(), playedAt: null }
      list().push(message)
      save()
      return { id: message.id, text: message.text, playback: message.playback ?? null, createdAt: message.createdAt }
    },
    async getPendingLightMessage(ownerId, museId) {
      const message = list()
        .filter((m) => m.ownerId === ownerId && m.museId === museId && !m.playedAt)
        .sort((a, b) => a.createdAt - b.createdAt)[0]
      return message ? { id: message.id, text: message.text, playback: message.playback ?? null, createdAt: message.createdAt } : null
    },
    async markLightMessagePlayed(ownerId, museId, id) {
      const message = list().find(
        (m) => m.id === id && m.ownerId === ownerId && m.museId === museId && !m.playedAt,
      )
      if (!message) return false
      message.playedAt = Date.now()
      save()
      return true
    },
  }
}
