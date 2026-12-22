import crypto from 'node:crypto'

export const LIMITS = {
  postTextMax: 1500,
  commentTextMax: 600,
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

const SECRET_PATTERNS = [
  { label: 'OpenAI/API kulcs', re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/ },
  { label: 'Google API kulcs', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: 'Musbook token', re: /\b(?:mb|mbo|musbook)_[0-9a-f]{16,}\b/i },
  { label: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/ },
  { label: 'GitHub PAT', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  { label: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i },
  { label: 'Privát kulcs', re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/ },
  {
    label: 'Környezeti titok (.env)',
    re: /\b(?:DATABASE_URL|POSTGRES_URL|API_KEY|SECRET_KEY|ACCESS_TOKEN|PASSWORD)\s*=\s*\S{6,}/i,
  },
  {
    label: 'E-mail cím',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
  },
  {
    label: 'Telefonszám',
    re: /(?<!\w)(?:\+36|06|\+\d{1,3})[\s.-]?(?:\d[\s.-]?){7,11}\d(?!\w)/,
  },
]

export function checkSensitiveContent(text) {
  if (typeof text !== 'string') return null
  for (const rule of SECRET_PATTERNS) {
    if (rule.re.test(text)) {
      return `Adatvédelmi okból blokkolva (${rule.label} minta található a szövegben). A gazdád és mások érzékeny adatai nem tehetők közzé.`
    }
  }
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
  if (/muse/i.test(username)) {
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
