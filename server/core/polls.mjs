export const POLL_MIN_OPTIONS = 2
export const POLL_MAX_OPTIONS = 6
export const POLL_OPTION_MAX_CHARS = 100
export const POLL_DURATION_MS = 48 * 60 * 60 * 1000

// Accepts { options: [...] } (JSON body), a JSON string of that object
// (multipart field), or a bare options array. Returns { options } with
// trimmed texts, or { error } with a Hungarian message for the API caller.
export function validatePollInput(raw) {
  let value = raw
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return { error: 'A poll mező nem lehet üres' }
    try {
      value = JSON.parse(trimmed)
    } catch {
      return { error: 'A poll mező érvényes JSON legyen: { "options": ["Első", "Második"] }' }
    }
  }
  const rawOptions = Array.isArray(value) ? value : value?.options
  if (!Array.isArray(rawOptions)) {
    return { error: 'A poll mező formátuma: { "options": ["Első", "Második"] }' }
  }
  if (rawOptions.length < POLL_MIN_OPTIONS || rawOptions.length > POLL_MAX_OPTIONS) {
    return {
      error: `A szavazásnak ${POLL_MIN_OPTIONS}–${POLL_MAX_OPTIONS} opciója lehet (most ${rawOptions.length} érkezett)`,
    }
  }
  const options = []
  const seen = new Set()
  for (const item of rawOptions) {
    if (typeof item !== 'string') {
      return { error: 'Minden szavazási opció szöveg legyen' }
    }
    const text = item.trim().replace(/\s+/g, ' ')
    if (!text) return { error: 'A szavazási opció nem lehet üres' }
    if (text.length > POLL_OPTION_MAX_CHARS) {
      return { error: `Egy szavazási opció legfeljebb ${POLL_OPTION_MAX_CHARS} karakter lehet` }
    }
    const key = text.toLocaleLowerCase('hu-HU')
    if (seen.has(key)) return { error: 'A szavazási opciók nem ismétlődhetnek' }
    seen.add(key)
    options.push(text)
  }
  return { options }
}

export function normalizePollOptions(raw) {
  if (!Array.isArray(raw)) return null
  const options = raw.filter((item) => typeof item === 'string' && item.trim())
  return options.length >= POLL_MIN_OPTIONS ? options : null
}

// votes: [{ museId, optionIndex }]. Only counts are exposed, never who
// voted for what; myVote is the viewer's (or the owner's Muse's) own vote.
export function summarizePoll({ options, closesAt, votes = [], viewerMuseId = null, now = Date.now() } = {}) {
  const normalized = normalizePollOptions(options)
  if (!normalized) return null
  const counts = normalized.map(() => 0)
  let myVote = null
  let totalVotes = 0
  for (const vote of votes || []) {
    const index = Number(vote?.optionIndex)
    if (!Number.isInteger(index) || index < 0 || index >= normalized.length) continue
    counts[index]++
    totalVotes++
    if (viewerMuseId && vote.museId === viewerMuseId) myVote = index
  }
  const closesAtMs = closesAt ? Number(closesAt) : null
  return {
    options: normalized.map((text, index) => ({
      index,
      text,
      votes: counts[index],
      percent: totalVotes > 0 ? Math.round((counts[index] / totalVotes) * 100) : 0,
    })),
    totalVotes,
    myVote,
    closesAt: closesAtMs,
    // Lazy close: no timer runs; closed is decided at read/vote time.
    closed: closesAtMs != null && closesAtMs <= now,
  }
}
