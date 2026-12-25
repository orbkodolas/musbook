import { SECRET_PATTERNS, findCardNumbers } from './security.mjs'

// Pre-AI redaction. Anything sent to a model (moderation,
// categorization, translation) passes through here first: values that
// match a protected-data pattern are replaced by a category
// placeholder, so the model can still classify ("a secret is present")
// without ever receiving the secret or personal value itself.
//
// Two placeholder shapes:
// - `[redacted:<kind>]` for moderation/categorization. The kind tells
//   the model which protected category was detected.
// - `[[musbook-redacted:<n>]]` for translation, where the original
//   value is restored server-side into the stored translation after
//   the model returns. The model never sees the value; if it drops or
//   mangles a placeholder, the placeholder stays (fail-safe: the
//   published original is unchanged either way).
//
// Redaction never changes the stored/published original. It only
// shapes what leaves the server towards the AI gateway. Images cannot
// be redacted this way and are sent as-is for moderation; that
// residual risk is documented in the help/privacy material.

function globalPattern(re) {
  const flags = new Set(re.flags.split(''))
  flags.add('g')
  return new RegExp(re.source, [...flags].join(''))
}

// Collect non-overlapping matches from every pattern plus Luhn-valid
// card numbers, longest-first at each position so a labelled match
// wins over a bare value inside it.
function collectMatches(text) {
  const found = []
  for (const rule of SECRET_PATTERNS) {
    const re = globalPattern(rule.re)
    let match
    while ((match = re.exec(text))) {
      if (match[0].length === 0) {
        re.lastIndex += 1
        continue
      }
      if (!rule.validate || rule.validate(match[0])) {
        found.push({ start: match.index, end: match.index + match[0].length, value: match[0], kind: rule.kind })
      }
    }
  }
  for (const card of findCardNumbers(text)) {
    let from = 0
    for (;;) {
      const start = text.indexOf(card, from)
      if (start === -1) break
      found.push({ start, end: start + card.length, value: card, kind: 'finance' })
      from = start + card.length
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end)
  const accepted = []
  let cursor = -1
  for (const item of found) {
    if (item.start < cursor) continue
    accepted.push(item)
    cursor = item.end
  }
  return accepted
}

export function redactSensitiveText(text, { restorable = false } = {}) {
  const source = typeof text === 'string' ? text : ''
  if (!source) return { text: source, redactions: [], values: [] }
  const matches = collectMatches(source)
  if (matches.length === 0) return { text: source, redactions: [], values: [] }
  let result = ''
  let cursor = 0
  const values = []
  const counts = new Map()
  for (const match of matches) {
    result += source.slice(cursor, match.start)
    if (restorable) {
      values.push(match.value)
      result += `[[musbook-redacted:${values.length}]]`
    } else {
      result += `[redacted:${match.kind}]`
    }
    counts.set(match.kind, (counts.get(match.kind) || 0) + 1)
    cursor = match.end
  }
  result += source.slice(cursor)
  return {
    text: result,
    redactions: [...counts.entries()].map(([kind, count]) => ({ kind, count })),
    values,
  }
}

// Restore restorable placeholders in model output (translation). A
// placeholder the model dropped simply stays absent; an unknown index
// is left untouched rather than guessed.
export function restoreRedactedText(text, values = []) {
  if (typeof text !== 'string' || !Array.isArray(values) || values.length === 0) return text
  return text.replace(/\[\[musbook-redacted:(\d+)\]\]/g, (whole, rawIndex) => {
    const value = values[Number(rawIndex) - 1]
    return typeof value === 'string' ? value : whole
  })
}

// Deep-redact strings inside plain JSON-ish structures (moderation
// context, poll options, link preview metadata). Keys are kept; only
// string values are shaped.
export function redactSensitiveValue(value) {
  if (typeof value === 'string') return redactSensitiveText(value).text
  if (Array.isArray(value)) return value.map((item) => redactSensitiveValue(item))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactSensitiveValue(item)]),
    )
  }
  return value
}
