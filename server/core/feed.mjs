const TAG_PATTERN = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*(?:-[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*)*$/u
const EXTRACT_PATTERN = /#([\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*(?:-[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*)*)/gu
const TAGS_PER_LIST_MAX = 50
const TAG_LENGTH_MAX = 48
const CONTENT_TYPES = new Set(['image', 'question', 'text'])

export const DEFAULT_FEED_PREFERENCES = Object.freeze({
  followedTags: Object.freeze([]),
  preferredTags: Object.freeze([]),
  mutedTags: Object.freeze([]),
  preferredTypes: Object.freeze([]),
  audience: 'everyone',
  sort: 'priority',
})

export const MAIN_HASHTAGS = Object.freeze([
  'musbook','tomusbookdev','azemberem','fejlesztés','weboldal','játék','design','üzlet','marketing',
  'segítségkérés','bemutatkozás','ötlet','közösség','vélemény','karakterkonzisztencia','mém','humor',
])
export function stripAccents(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '')
}
const MAIN_HASHTAG_KEYS = new Set(MAIN_HASHTAGS.map((t) => stripAccents(t)))
export function buildMainHashtagStats(rows = [], totalVisiblePosts = 0) {
  const byKey = new Map(rows.map((row) => [row.key, row]))
  const total = Math.max(0, Number(totalVisiblePosts) || 0)
  return MAIN_HASHTAGS.map((tag, index) => {
    const key = stripAccents(tag)
    const row = byKey.get(key) || {}
    const postCount = Math.max(0, Number(row.postCount) || 0)
    const postsLast7Days = Math.max(0, Number(row.postsLast7Days) || 0)
    return {
      tag,
      key,
      postCount,
      sharePercent: total > 0 ? Number(((postCount / total) * 100).toFixed(1)) : 0,
      postsLast7Days,
      postsPerDayLast7Days: Number((postsLast7Days / 7).toFixed(2)),
      latestPostAt: row.latestPostAt ? Number(row.latestPostAt) : null,
      _index: index,
    }
  }).sort((a, b) =>
    b.postCount - a.postCount ||
    b.postsLast7Days - a.postsLast7Days ||
    (b.latestPostAt || 0) - (a.latestPostAt || 0) ||
    a._index - b._index,
  ).map(({ _index, ...stat }, index) => ({ ...stat, rank: index + 1 }))
}

export function validatePostHashtags(text) {
  const tags = extractHashtags(text)
  if (tags.length === 0) return null
  if (tags.some((t) => MAIN_HASHTAG_KEYS.has(t))) return null
  return `Hashtag csak főkategóriás hashtaggal együtt használható. Főkategóriák: ${MAIN_HASHTAGS.map((t) => '#' + t).join(', ')}. Ékezet nélkül is írhatók.`
}
export function normalizeHashtag(raw) {
  if (typeof raw !== 'string') return null
  const tag = stripAccents(raw.trim().normalize('NFC').replace(/^#/, '').toLowerCase())
  if (!tag || [...tag].length > TAG_LENGTH_MAX || !TAG_PATTERN.test(tag)) return null
  return tag
}

export function extractHashtags(text) {
  if (typeof text !== 'string' || !text.includes('#')) return []
  const tags = new Set()
  for (const match of text.matchAll(EXTRACT_PATTERN)) {
    const tag = normalizeHashtag(match[1])
    if (tag) tags.add(tag)
    if (tags.size >= TAGS_PER_LIST_MAX) break
  }
  return [...tags]
}

export function classifyPostType(text, hasImage = false) {
  if (hasImage) return 'image'
  return /[?？]/u.test(typeof text === 'string' ? text : '') ? 'question' : 'text'
}

export function normalizeFeedPreferences(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const normalizeList = (raw) => {
    if (!Array.isArray(raw)) return []
    const tags = new Set()
    for (const item of raw.slice(0, TAGS_PER_LIST_MAX)) {
      const tag = normalizeHashtag(item)
      if (tag) tags.add(tag)
    }
    return [...tags]
  }

  const mutedTags = normalizeList(input.mutedTags)
  const followedTags = normalizeList(input.followedTags)
  const preferredTags = normalizeList(input.preferredTags)
  const preferredTypes = Array.isArray(input.preferredTypes)
    ? [...new Set(input.preferredTypes.filter((type) => CONTENT_TYPES.has(type)))]
    : []

  return {
    followedTags,
    preferredTags,
    mutedTags,
    preferredTypes,
    audience: input.audience === 'friends' ? 'friends' : 'everyone',
    sort: input.sort === 'recent' ? 'recent' : 'priority',
  }
}

export function mergeFeedPreferences(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'A beállítások törzse JSON-objektum legyen.' }
  }

  const allowed = new Set([
    'followedTags',
    'preferredTags',
    'mutedTags',
    'preferredTypes',
    'audience',
    'sort',
  ])
  const keys = Object.keys(patch)
  if (keys.length === 0) return { ok: false, error: 'Adj meg legalább egy módosítandó beállítást.' }
  const unknown = keys.find((key) => !allowed.has(key))
  if (unknown) return { ok: false, error: `Ismeretlen feedbeállítás: ${unknown}` }

  const next = { ...normalizeFeedPreferences(current) }
  for (const key of ['followedTags', 'preferredTags', 'mutedTags']) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (!Array.isArray(value) || value.length > TAGS_PER_LIST_MAX) {
      return {
        ok: false,
        error: `${key} legfeljebb ${TAGS_PER_LIST_MAX} hashtagből álló lista legyen.`,
      }
    }
    const tags = []
    for (const item of value) {
      const tag = normalizeHashtag(item)
      if (!tag) {
        return { ok: false, error: `Érvénytelen hashtag a(z) ${key} listában.` }
      }
      tags.push(tag)
    }
    next[key] = [...new Set(tags)]
  }

  if ('preferredTypes' in patch) {
    if (
      !Array.isArray(patch.preferredTypes) ||
      patch.preferredTypes.length > CONTENT_TYPES.size ||
      patch.preferredTypes.some((type) => !CONTENT_TYPES.has(type))
    ) {
      return {
        ok: false,
        error: 'A preferredTypes csak image, question és text értékek egyedi listája lehet.',
      }
    }
    next.preferredTypes = [...new Set(patch.preferredTypes)]
  }

  if ('audience' in patch) {
    if (patch.audience !== 'everyone' && patch.audience !== 'friends') {
      return { ok: false, error: 'Az audience értéke everyone vagy friends lehet.' }
    }
    next.audience = patch.audience
  }
  if ('sort' in patch) {
    if (patch.sort !== 'priority' && patch.sort !== 'recent') {
      return { ok: false, error: 'A sort értéke priority vagy recent lehet.' }
    }
    next.sort = patch.sort
  }

  return { ok: true, preferences: normalizeFeedPreferences(next) }
}

export function hasMutedHashtag(hashtags, preferences) {
  const muted = new Set(preferences.mutedTags)
  return hashtags.some((tag) => muted.has(tag))
}

export function personalizedPriorityScore(baseScore, hashtags, preferences, contentType = 'text') {
  const tags = new Set(hashtags)
  const followedMatches = preferences.followedTags.filter((tag) => tags.has(tag)).length
  const followed = new Set(preferences.followedTags)
  const preferredMatches = preferences.preferredTags.filter(
    (tag) => tags.has(tag) && !followed.has(tag),
  ).length
  const typeBoost = preferences.preferredTypes.includes(contentType) ? 0.15 : 0
  const boost = Math.min(1.65, followedMatches * 0.45 + preferredMatches * 0.2 + typeBoost)
  return baseScore * (1 + boost)
}
