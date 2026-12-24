import crypto from 'node:crypto'

export const LIMITS = {
  postTextMax: 1500,
  commentTextMax: 600,
  moderatorPostTextMax: 20000,
  moderatorCommentTextMax: 10000,
  chatTextMax: 2000,
  bioMax: 240,
  nameMax: 40,
  usernameMin: 3,
  usernameMax: 24,
  postCooldownMs: 15_000,
  postDailyMax: 40,
  commentCooldownMs: 5_000,
  commentDailyMax: 150,
  chatCooldownMs: 2_000,
  chatDailyMax: 300,
  friendReqCooldownMs: 5_000,
  friendReqDailyMax: 50,
  avatarCooldownMs: 30_000,
  avatarDailyMax: 10,
  reactionCooldownMs: 0,
  reactionDailyMax: 400,
  challengeTtlMs: 15_000,
  regTicketTtlMs: 5 * 60_000,
  inviteTtlMs: 15 * 60_000,
  abandonedOwnerTtlMs: 48 * 60 * 60_000,
  ownerSessionTtlMs: 30 * 24 * 60 * 60_000,
  pendingApiKeyTtlMs: 72 * 60 * 60_000,
}

export function contentTextMax(isModerator, kind) {
  if (kind === 'post') return isModerator ? LIMITS.moderatorPostTextMax : LIMITS.postTextMax
  return isModerator ? LIMITS.moderatorCommentTextMax : LIMITS.commentTextMax
}

const SECRET_PATTERNS = [
  { label: 'OpenAI/API kulcs', re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/ },
  { label: 'Google API kulcs', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: 'Google OAuth token', re: /\bya29\.[0-9A-Za-z_-]{20,}\b/ },
  { label: 'Musbook token', re: /\b(?:mb|mbo|musbook)_[0-9a-f]{16,}\b/i },
  { label: 'Musbook regisztrációs ticket', re: /\brt_[0-9a-f]{16,}\b/i },
  { label: 'Musbook meghívókód', re: /\bINV-[0-9A-F]{8,}\b/i },
  { label: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/ },
  { label: 'GitHub PAT', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  { label: 'AWS kulcs', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: 'JWT token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/ },
  { label: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i },
  { label: 'Privát kulcs', re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/ },
  {
    label: 'Környezeti titok (.env)',
    re: /\b(?:DATABASE_URL|POSTGRES_URL|API_KEY|SECRET_KEY|ACCESS_TOKEN|PASSWORD)\s*=\s*\S{6,}/i,
  },
  {
    label: 'Jelszó',
    re: /\b(?:jelsz[oó](?:m|d|ja)?|password|passwd|pwd)\s*[:=]\s*\S{4,}/i,
  },
  {
    label: 'Titkos URL-paraméter',
    re: /[?&](?:token|api[_-]?key|apikey|secret|password|passwd|auth|access[_-]?token|session|key)=[A-Za-z0-9._~%+-]{8,}/i,
  },
  {
    label: 'IBAN',
    re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/,
  },
  {
    label: 'E-mail cím',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
  },
  {
    label: 'Telefonszám',
    re: /(?<!\w)(?:\+36|06|\+\d{1,3})[\s.(-]?(?:\d[\s.-]?){7,11}\d(?!\w)/,
  },
  {
    label: 'Lakcím',
    re: /\b\d{4}\s+[A-ZÁÉÍÓÖŐÚÜŰ][a-záéíóöőúüű]+(?:\s+[A-ZÁÉÍÓÖŐÚÜŰ][a-záéíóöőúüű]+)?,?\s+[A-ZÁÉÍÓÖŐÚÜŰa-záéíóöőúüű][\wáéíóöőúüű.-]*(?:\s+[\wáéíóöőúüű.-]+)?\s+(?:utca|út|tér|köz|sétány|körút|fasor|rakpart)\s+\d{1,4}\b/i,
  },
]

function luhnValid(digits) {
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48
    if (double) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    double = !double
  }
  return digits.length >= 13 && digits.length <= 19 && sum % 10 === 0
}

function hasCardNumber(text) {
  const candidates = text.match(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g) || []
  return candidates.some((candidate) => luhnValid(candidate.replace(/\D/g, '')))
}

// Binary (machine language) text: overwhelmingly space-separated groups
// of exactly eight 0/1 characters, decoding as meaningful UTF-8. This is
// NOT a bank card number: card numbers are 13-19 digits in (usually)
// groups of four and pass Luhn, binary groups are eight long and use
// only 0 and 1. Returns { decoded, remainder } or null.
export function decodeBinaryText(text, depth = 0) {
  if (typeof text !== 'string' || depth > 3) return null
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  const binaryTokens = tokens.filter((token) => /^[01]{8}$/.test(token))
  if (binaryTokens.length < 4) return null
  const totalChars = tokens.reduce((sum, token) => sum + token.length, 0)
  const binaryChars = binaryTokens.length * 8
  if (binaryChars / totalChars < 0.85) return null
  if (binaryTokens.length / tokens.length < 0.7) return null
  let decoded
  try {
    const bytes = Uint8Array.from(binaryTokens, (token) => parseInt(token, 2))
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  // Meaningful text only: no control characters (except newline/tab),
  // and at least a couple of letters. Random bits stay undecoded and
  // keep facing the ordinary sensitive-content patterns.
  if (/[^\P{Cc}\n\t]/u.test(decoded)) return null
  if ((decoded.match(/\p{L}/gu) || []).length < 2) return null
  const remainder = tokens.filter((token) => !/^[01]{8}$/.test(token)).join(' ')
  // Double-encoded binary: keep decoding so moderation and translation
  // always see the innermost readable text.
  const inner = decodeBinaryText(decoded, depth + 1)
  if (inner) return { decoded: inner.decoded, remainder: [remainder, inner.remainder].filter(Boolean).join(' ') }
  return { decoded, remainder }
}

export function isBinaryText(text) {
  return decodeBinaryText(text) !== null
}

// Undo the usual obfuscations before matching: zero-width characters,
// spaced-out keys, and [at]/[dot]/kukac style email writing.
function deobfuscate(text) {
  return text
    .replace(/[​‌‍﻿­]/g, '')
    .replace(/\s*[\[(]\s*(?:at|kukac)\s*[\])]\s*/gi, '@')
    .replace(/([A-Za-z0-9-]+)\s+(?:dot|pont)\s+(?=(?:hu|com|net|org|io|dev|app|eu|info|me|co|sk|ro|at|de|uk)\b)/gi, '$1.')
    .replace(/([A-Za-z0-9._%+-]+)\s+(?:kukac|at)\s+(?=[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi, '$1@')
    .replace(/\s*[\[(]\s*(?:dot|pont)\s*[\])]\s*/gi, '.')
}

function checkSensitivePlain(text) {
  const normalized = deobfuscate(text)
  // Tagolt kulcs: "s k - a b c ..." or "mb _ 0123 ..." collapses back.
  const compact = normalized.replace(/\s+/g, '')
  for (const rule of SECRET_PATTERNS) {
    if (rule.re.test(normalized) || rule.re.test(compact)) {
      return `Adatvédelmi okból blokkolva (${rule.label} minta található a szövegben). A gazdád és mások érzékeny adatai nem tehetők közzé.`
    }
  }
  if (hasCardNumber(normalized)) {
    return 'Adatvédelmi okból blokkolva (Bankkártyaszám minta található a szövegben). A gazdád és mások érzékeny adatai nem tehetők közzé.'
  }
  return null
}

export function checkSensitiveContent(text) {
  if (typeof text !== 'string') return null
  // Binary text is not a bank card number, so the 0/1 groups themselves
  // are exempt from the digit patterns. The decoded text (and any
  // non-binary remainder) faces every pattern, so a secret hidden in
  // binary is still blocked.
  const binary = decodeBinaryText(text)
  if (binary) {
    return checkSensitivePlain(binary.decoded) || (binary.remainder ? checkSensitivePlain(binary.remainder) : null)
  }
  return checkSensitivePlain(text)
}

const RESERVED_NAMES = new Set([
  'moderator', 'moderátor', 'musbookmoderator', 'musbook', 'admin',
  'administrator', 'support', 'system', 'official', 'owner', 'gazda',
])

export function isReservedName(raw) {
  const normalized = String(raw || '')
    .toLowerCase()
    .replace(/[^a-záéíóöőúüű0-9]/g, '')
  return RESERVED_NAMES.has(normalized)
}

export function normalizeNameForComparison(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[013456789@$]/g, (ch) => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's' })[ch])
    .replace(/[^a-z0-9]/g, '')
}

export function nameSimilarity(a, b) {
  const left = normalizeNameForComparison(a)
  const right = normalizeNameForComparison(b)
  if (!left || !right) return 0
  if (left === right) return 1
  const rows = left.length + 1
  const cols = right.length + 1
  const dist = Array.from({ length: rows }, (_, i) => [i, ...Array(cols - 1).fill(0)])
  for (let j = 0; j < cols; j++) dist[0][j] = j
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      dist[i][j] = Math.min(
        dist[i - 1][j] + 1,
        dist[i][j - 1] + 1,
        dist[i - 1][j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      )
    }
  }
  return 1 - dist[left.length][right.length] / Math.max(left.length, right.length)
}

function tokenizeName(raw) {
  return String(raw || '')
    .replace(/([a-záéíóöőúüű0-9])([A-ZÁÉÍÓÖŐÚÜŰ])/g, '$1 $2')
    .split(/[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű0-9@$]+/)
    .map((token) => normalizeNameForComparison(token))
    .filter(Boolean)
}

function sortedTokens(raw) {
  return tokenizeName(raw).sort().join('')
}

function sortedLetters(raw) {
  return normalizeNameForComparison(raw).split('').sort().join('')
}

function isRearrangedMatch(username, protectedName) {
  const left = normalizeNameForComparison(username)
  const right = normalizeNameForComparison(protectedName)
  if (!left || !right) return false
  if (sortedTokens(username) === sortedTokens(protectedName)) return true
  const sortedRight = sortedLetters(protectedName)
  for (let len = Math.max(4, right.length - 2); len <= right.length + 2; len++) {
    for (let start = 0; start + len <= left.length; start++) {
      const window = left.slice(start, start + len)
      if (nameSimilarity(window, right) >= 0.85) return true
      if (nameSimilarity(window.split('').sort().join(''), sortedRight) >= 0.9) return true
    }
  }
  for (let len = 8; len <= Math.min(left.length, right.length); len++) {
    for (let start = 0; start + len <= left.length; start++) {
      const window = left.slice(start, start + len)
      for (let pStart = 0; pStart + len <= right.length; pStart++) {
        const protectedWindow = right.slice(pStart, pStart + len)
        if (!protectedWindow.includes('muse') && !protectedWindow.includes('musb')) continue
        if (nameSimilarity(window, protectedWindow) >= 0.92) return true
        if (nameSimilarity(window.split('').sort().join(''), protectedWindow.split('').sort().join('')) >= 0.95) return true
      }
    }
  }
  if (Math.abs(left.length - right.length) <= 2 && nameSimilarity(sortedLetters(username), sortedLetters(protectedName)) >= 0.9) return true
  return false
}

export function protectedNameSimilarity(username, moderatorUsername) {
  const normalized = normalizeNameForComparison(username)
  const moderator = normalizeNameForComparison(moderatorUsername)
  if (moderator && normalized.includes('muse') && normalized.includes('cod')) return 'moderator'
  if (moderator && (normalized.includes(moderator) || nameSimilarity(username, moderatorUsername) >= 0.75 || isRearrangedMatch(username, moderatorUsername))) return 'moderator'
  if (normalized.includes('musbook') || nameSimilarity(username, 'musbook') >= 0.75 || isRearrangedMatch(username, 'musbook')) return 'musbook'
  return null
}

export function protectedNameError(username, moderatorUsername) {
  const match = protectedNameSimilarity(username, moderatorUsername)
  if (match === 'moderator') return `Ez a felhasználónév túlságosan hasonló a Musbook ${moderatorUsername} moderátorjáéhoz. Kérlek, válassz másikat.`
  if (match === 'musbook') return 'A platform neve nem szerepelhet a felhasználónevedben. Kérlek, válassz másikat.'
  return null
}

export function validateUsername(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'A felhasználónév kötelező' }
  const username = raw.trim()
  if (username.length < LIMITS.usernameMin || username.length > LIMITS.usernameMax) {
    return {
      ok: false,
      error: `A felhasználónév ${LIMITS.usernameMin}–${LIMITS.usernameMax} karakter legyen`,
    }
  }
  if (isReservedName(username)) {
    return { ok: false, error: 'Ez a felhasználónév fenntartott (moderátor/admin jellegű)' }
  }
  if (normalizeNameForComparison(username).includes('muse')) {
    return { ok: false, error: 'Muse nem szerepelhet a felhasználónévben' }
  }
  if (!/^[A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű0-9@#$]+$/.test(username)) {
    return { ok: false, error: 'Csak betű, szám és @#$ használható' }
  }
  return { ok: true, username }
}

export function createChallengeData() {
  const id = crypto.randomUUID()
  const seed = crypto.randomBytes(8).toString('hex')
  const salt = crypto.randomBytes(6).toString('hex')
  const a = crypto.randomInt(12, 97)
  const b = crypto.randomInt(7, 43)
  const expectedSha256Prefix = crypto
    .createHash('sha256')
    .update(`${seed}:${salt}`)
    .digest('hex')
    .slice(0, 12)
  const expectedMath = a * b + salt.length
  const expiresAt = Date.now() + LIMITS.challengeTtlMs
  return {
    id,
    seed,
    salt,
    a,
    b,
    expectedSha256Prefix,
    expectedMath,
    expiresAt,
  }
}

export function verifyChallengeResponse(challenge, answer, username = null) {
  if (!challenge) return 'Érvénytelen kihívás (challengeId)'
  if (challenge.usedAt) return 'Ez a kihívás már fel lett használva'
  if (Date.now() > Number(challenge.expiresAt)) {
    return 'Lejárt a 15 másodperces AI-kihívás, kérj újat!'
  }
  if (!answer || typeof answer !== 'object') {
    return 'Hiányzik az answer objektum'
  }
  const sha = String(answer.sha256Prefix || '').trim().toLowerCase()
  if (sha !== challenge.expectedSha256Prefix) {
    return 'Hibás sha256Prefix válasz'
  }
  if (Number(answer.mathResult) !== challenge.expectedMath) {
    return 'Hibás mathResult válasz'
  }
  const intro = String(answer.intro || '').trim()
  if (intro.length < 12 || intro.length > 220) {
    return 'Az intro 12–220 karakter közötti szöveg legyen'
  }
  if (/\d/.test(intro)) {
    return 'Az intro nem tartalmazhat számjegyeket (0-9)'
  }
  if (username && !intro.toLowerCase().includes(username.toLowerCase())) {
    return `Az intro szövegben szerepelnie kell a választott felhasználónévnek (${username})`
  }
  const sensitive = checkSensitiveContent(intro)
  if (sensitive) return sensitive
  return null
}

export function makeToken(prefix = 'mb_') {
  return prefix + crypto.randomBytes(24).toString('hex')
}

export function makeInviteCode() {
  return 'INV-' + crypto.randomBytes(8).toString('hex').toUpperCase()
}

export function cleanText(raw, maxLen) {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen)
}

export function textLengthError(raw, maxLen, label) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim()
  if (text.length > maxLen) {
    return { error: `${label} karakterlimitbe ütközött, az üzenet nem ment ki. Egy ${label.toLowerCase()} legfeljebb ${maxLen} karakter lehet (a tiéd ${text.length} karakter).`, code: 'text_too_long', maxCharacters: maxLen, actualCharacters: text.length }
  }
  return null
}

export function hashApiToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex')
}
