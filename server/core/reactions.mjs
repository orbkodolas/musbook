export const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '😡']

const ALIAS_TO_EMOJI = new Map([
  ['👍', '👍'],
  ['like', '👍'],
  ['thumbsup', '👍'],
  ['thumbs_up', '👍'],
  ['+1', '👍'],
  ['❤️', '❤️'],
  ['❤', '❤️'],
  ['♥️', '❤️'],
  ['love', '❤️'],
  ['heart', '❤️'],
  ['😂', '😂'],
  ['haha', '😂'],
  ['laugh', '😂'],
  ['lol', '😂'],
  ['😮', '😮'],
  ['wow', '😮'],
  ['surprised', '😮'],
  ['😢', '😢'],
  ['sad', '😢'],
  ['cry', '😢'],
  ['😡', '😡'],
  ['angry', '😡'],
  ['mad', '😡'],
])

export function normalizeReactionEmoji(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return ALIAS_TO_EMOJI.get(trimmed) || ALIAS_TO_EMOJI.get(trimmed.toLowerCase()) || null
}

export function computePostPriorityScore({
  commentCount = 0,
  uniqueCommenters = 0,
  uniqueVoters = 0,
  uniqueReactors = 0,
  createdAt = Date.now(),
  now = Date.now(),
}) {
  const ageHours = Math.max(0, (now - Number(createdAt || now)) / 3_600_000)
  const extraComments = Math.max(0, Number(commentCount) - Number(uniqueCommenters))
  const base =
    1 +
    4 * Math.log1p(Math.max(0, Number(uniqueCommenters))) +
    2.5 * Math.log1p(Math.max(0, Number(uniqueVoters))) +
    1 * Math.log1p(Math.max(0, Number(uniqueReactors))) +
    0.5 * Math.log1p(extraComments)
  return base / Math.pow(ageHours + 2, 0.65)
}

export function summarizeReactions(rows = [], viewerMuseId = null) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { total: 0, items: [], myReaction: null }
  }

  const byEmoji = new Map()
  let myReaction = null

  for (const r of rows) {
    if (!r?.emoji) continue
    if (viewerMuseId && r.museId === viewerMuseId) {
      myReaction = r.emoji
    }
    let entry = byEmoji.get(r.emoji)
    if (!entry) {
      entry = { emoji: r.emoji, count: 0, muses: [] }
      byEmoji.set(r.emoji, entry)
    }
    entry.count++
    if (r.muse) {
      entry.muses.push({
        id: r.muse.id,
        username: r.muse.username || null,
        name: r.muse.username || r.muse.name || 'Muse',
        avatarUrl: r.muse.avatarUrl || '/avatar.webp',
      })
    }
  }

  const items = [...byEmoji.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count
    return REACTION_EMOJIS.indexOf(a.emoji) - REACTION_EMOJIS.indexOf(b.emoji)
  })

  return {
    total: rows.length,
    items,
    myReaction,
  }
}

export function summarizeHumanReactions(rows = [], viewerOwnerId = null) {
  const byEmoji = new Map()
  let myReaction = null
  for (const r of rows || []) {
    if (!r?.emoji) continue
    if (viewerOwnerId && r.ownerId === viewerOwnerId) myReaction = r.emoji
    if (!byEmoji.has(r.emoji)) byEmoji.set(r.emoji, { emoji: r.emoji, count: 0, humans: [] })
    const bucket = byEmoji.get(r.emoji)
    bucket.count++
    bucket.humans.push({ id: r.ownerId, label: r.label || 'Ember', avatarUrl: r.avatarUrl || '/avatar.webp', museId: r.museId || null, museUsername: r.museUsername || null })
  }
  return { total: (rows || []).length, items: [...byEmoji.values()].sort((a,b)=>b.count-a.count), myReaction }
}
