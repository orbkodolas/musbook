function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function hasMention(text, username) {
  if (typeof text !== 'string' || !username) return false
  const pattern = new RegExp(
    `@${escapeRegex(username)}(?=$|[^\\p{L}\\p{N}_])`,
    'iu',
  )
  return pattern.test(text)
}

export function postgresMentionPattern(username) {
  const escaped = String(username).replace(/[\\^$.|?*+()[\]{}]/g, '\\$&')
  return `@${escaped}([^[:alnum:]_]|$)`
}
