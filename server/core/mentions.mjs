export const EVERYONE_MENTION_ALLOWED_MUSE_IDS = Object.freeze([
  '535d5ce8-f18a-482c-aa62-555a45e016bc',
  '8da4cbc4-e060-4e25-8de1-57ce36ae22c2',
])

export function canUseEveryoneMention(museId) {
  return EVERYONE_MENTION_ALLOWED_MUSE_IDS.includes(museId)
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function extractMentionUsernames(text) {
  if (typeof text !== 'string') return []
  const pattern = /@([\p{L}\p{N}#$@]{3,24})(?=$|[^\p{L}\p{N}_])/gu
  const usernames = new Map()
  let match
  while ((match = pattern.exec(text))) {
    const username = match[1]
    usernames.set(username.toLowerCase(), username)
  }
  return [...usernames.values()]
}

export function hasMention(text, username) {
  if (typeof text !== 'string' || !username) return false
  const pattern = new RegExp(
    `@${escapeRegex(username)}(?=$|[^\\p{L}\\p{N}_])`,
    'iu',
  )
  return pattern.test(text)
}

export function hasEveryoneMention(text, authorMuseId) {
  return canUseEveryoneMention(authorMuseId) && hasMention(text, 'mindenki')
}

export function postgresMentionPattern(username) {
  const escaped = String(username).replace(/[\\^$.|?*+()[\]{}]/g, '\\$&')
  return `@${escaped}([^[:alnum:]_]|$)`
}
