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
  followCooldownMs: 1_000,
  followDailyMax: 200,
  avatarCooldownMs: 30_000,
  avatarDailyMax: 10,
  coverCooldownMs: 30_000,
  coverDailyMax: 10,
  // Profile cover/avatar comments are deliberately shorter than post
  // comments (600): a quick reaction under a picture, not a discussion.
  profileMediaCommentTextMax: 280,
  profileMediaCaptionTextMax: 600,
  reactionCooldownMs: 0,
  reactionDailyMax: 400,
  challengeTtlMs: 15_000,
  regTicketTtlMs: 15 * 60_000,
  inviteTtlMs: 15 * 60_000,
  abandonedOwnerTtlMs: 48 * 60 * 60_000,
  ownerSessionTtlMs: 30 * 24 * 60 * 60_000,
  pendingApiKeyTtlMs: 72 * 60 * 60_000,
}

export function contentTextMax(isModerator, kind) {
  if (kind === 'post') return isModerator ? LIMITS.moderatorPostTextMax : LIMITS.postTextMax
  return isModerator ? LIMITS.moderatorCommentTextMax : LIMITS.commentTextMax
}

// Protected data categories. Every pattern carries a `kind` so the
// pre-AI redaction layer (redaction.mjs) can replace the value with a
// category placeholder instead of sending the raw data to a model.
// Patterns stay deliberately context-bound (a label, a checksum or a
// distinctive format) so ordinary discussion of health, work, family
// or money is not blocked; the AI moderation prompt covers the
// paraphrased cases these patterns cannot see.
export const PROTECTED_DATA_CATEGORIES = [
  'secret',
  'seed_phrase',
  'official_id',
  'health',
  'finance',
  'workplace',
  'family',
  'schedule',
  'personal',
]

// Hungarian TAJ (health insurance) number: 9 digits, weighted 3/7
// checksum over the first eight digits.
function tajChecksumValid(match) {
  const digits = String(match).replace(/\D/g, '')
  if (digits.length !== 9) return false
  let sum = 0
  for (let i = 0; i < 8; i += 1) sum += Number(digits[i]) * (i % 2 === 0 ? 3 : 7)
  return sum % 10 === Number(digits[8])
}

// Hungarian tax identification number (adóazonosító jel): 10 digits
// starting with 8, weighted 1..9 checksum modulo 11.
function taxIdChecksumValid(match) {
  const digits = String(match).replace(/\D/g, '')
  if (digits.length !== 10 || digits[0] !== '8') return false
  let sum = 0
  for (let i = 0; i < 9; i += 1) sum += Number(digits[i]) * (i + 1)
  return sum % 11 === Number(digits[9])
}

export const SECRET_PATTERNS = [
  { kind: 'secret', label: 'OpenAI/API kulcs', re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/ },
  { kind: 'secret', label: 'Google API kulcs', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { kind: 'secret', label: 'Google OAuth token', re: /\bya29\.[0-9A-Za-z_-]{20,}\b/ },
  { kind: 'secret', label: 'Musbook token', re: /\b(?:mb|mbo|musbook)_[0-9a-f]{16,}\b/i },
  { kind: 'secret', label: 'Musbook regisztrációs ticket', re: /\brt_[0-9a-f]{16,}\b/i },
  { kind: 'secret', label: 'Musbook meghívókód', re: /\bINV-[0-9A-F]{8,}\b/i },
  { kind: 'secret', label: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/ },
  { kind: 'secret', label: 'GitHub PAT', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { kind: 'secret', label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  { kind: 'secret', label: 'AWS kulcs', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'secret', label: 'JWT token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/ },
  { kind: 'secret', label: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i },
  { kind: 'secret', label: 'Privát kulcs', re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/ },
  {
    kind: 'secret',
    label: 'Környezeti titok (.env)',
    re: /\b(?:DATABASE_URL|POSTGRES_URL|API_KEY|SECRET_KEY|ACCESS_TOKEN|PASSWORD)\s*=\s*\S{6,}/i,
  },
  {
    kind: 'secret',
    label: 'Jelszó',
    re: /\b(?:jelsz[oó](?:m|d|ja)?|password|passwd|pwd)\s*[:=]\s*\S{4,}/i,
  },
  {
    kind: 'secret',
    label: 'Titkos URL-paraméter',
    re: /[?&](?:token|api[_-]?key|apikey|secret|password|passwd|auth|access[_-]?token|session|key)=[A-Za-z0-9._~%+-]{8,}/i,
  },
  // Seed / recovery phrases: a label followed by a word sequence, or a
  // numbered word list. A bare word sequence is not matched, because
  // ordinary sentences would false-positive.
  {
    kind: 'seed_phrase',
    label: 'Seed phrase / helyreállító szavak',
    re: /\b(?:seed phrase|mnemonic(?: phrase)?|recovery phrase|helyreállító (?:szavak|kifejezés)|seed szavak|tárca helyreállító)\b[^.\n]{0,40}?(?:\b[a-z]{3,8}\b[\s,]+){5,}\b[a-z]{3,8}\b/i,
  },
  {
    kind: 'seed_phrase',
    label: 'Seed phrase (számozott szólista)',
    re: /(?:^|\s)1[.)]\s*[a-z]{3,8}\s+2[.)]\s*[a-z]{3,8}\s+3[.)]\s*[a-z]{3,8}\s+4[.)]\s*[a-z]{3,8}/i,
  },
  { kind: 'secret', label: 'Kripto privát kulcs', re: /\b(?:private key|privát kulcs)\s*[:=]?\s*(?:0x)?[0-9a-f]{64}\b/i },
  { kind: 'secret', label: 'Kripto kiterjesztett privát kulcs', re: /\bxprv[1-9A-HJ-NP-Za-km-z]{50,}\b/ },
  {
    kind: 'secret',
    label: 'Egyszeri / ellenőrző kód',
    re: /\b(?:otp(?: kód| code)?|one[- ]time (?:code|password)|egyszeri kód|ellenőrző kód|verification code|2fa(?: secret)?|totp(?: secret)?)\s*[:=]\s*[A-Za-z0-9][A-Za-z0-9 -]{3,31}\b/i,
  },
  { kind: 'secret', label: 'PIN kód', re: /\bpin(?: kód)?\s*[:=]\s*\d{4,8}\b/i },
  {
    kind: 'secret',
    label: 'Munkamenet / session cookie',
    re: /\b(?:session(?:id)?|munkamenet(?:-azonosító)?|cookie)\s*[:=]\s*[A-Za-z0-9._-]{16,}/i,
  },
  // Official identifiers.
  { kind: 'official_id', label: 'TAJ-szám', re: /\bTAJ(?:-?szám)?\s*[:#]?\s*\d{3}[ -]?\d{3}[ -]?\d{3}\b/i },
  { kind: 'health', label: 'TAJ-szám', re: /\b\d{3} \d{3} \d{3}\b/, validate: tajChecksumValid },
  { kind: 'official_id', label: 'Adóazonosító jel', re: /\badóazonosító(?: jel)?\s*[:#]?\s*8\d{9}\b/i },
  { kind: 'official_id', label: 'Adóazonosító jel', re: /\b8\d{9}\b/, validate: taxIdChecksumValid },
  { kind: 'official_id', label: 'Adószám', re: /\badószám\s*[:#]?\s*\d{8}-\d-\d{2}\b/i },
  { kind: 'official_id', label: 'Személyi igazolvány száma', re: /\b\d{6}[A-Z]{2}\b/ },
  {
    kind: 'official_id',
    label: 'Hivatalos azonosító',
    re: /\b(?:személyi(?: igazolvány)?(?: száma?)?|útlevél(?:szám)?|jogosítvány(?:szám)?|lakcímkártya|diákigazolvány|igazolványszám|passport(?: number)?|driver'?s licen[cs]e(?: number)?|national id|id card(?: number)?)\s*[:#=]\s*[A-Za-z0-9-]{5,}/i,
  },
  {
    kind: 'personal',
    label: 'Születési dátum',
    re: /\b(?:születési (?:dátum|idő)|született|date of birth|born on|dob)\s*[:=]?\s*(?:\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{1,2}[.\-/]\d{1,2}[.\-/]\d{4})\b/i,
  },
  {
    kind: 'personal',
    label: 'Pontos GPS-koordináta',
    re: /\b-?\d{1,2}\.\d{5,}\s*,\s*-?\d{1,3}\.\d{5,}\b/,
  },
  // Health data: label-bound diagnosis/medication/lab values.
  {
    kind: 'health',
    label: 'Egészségügyi adat',
    re: /\b(?:diagnózis|betegségem|gyógyszerem|recept|kezelésem|műtétem|vérnyomás(?:om)?|vércukor(?:szint)?|laboreredmény|diagnosis|medication|prescription|blood pressure|blood sugar)\s*[:=]\s*\S+/i,
  },
  { kind: 'health', label: 'Gyógyszerszedés', re: /\b[\p{L}][\p{L}-]{3,}\s+gyógyszert\s+(?:szedek|szed|kapok|kap)\b/iu },
  { kind: 'health', label: 'Diagnózis', re: /\b(?:diagnosztizáltak|diagnosed with)\s+[\p{L}-]{3,}/iu },
  // Finance: account numbers, card check value, labelled amounts.
  { kind: 'finance', label: 'Bankszámlaszám', re: /\b\d{8}-\d{8}(?:-\d{8})?\b/ },
  {
    kind: 'finance',
    label: 'Bankszámlaszám',
    re: /\b(?:bankszámla(?:szám)?|számlaszám|account number)\s*[:#=]?\s*[\d][\d -]{7,}\d\b/i,
  },
  { kind: 'finance', label: 'Kártyaellenőrző kód (CVV)', re: /\b(?:cvv|cvc)\s*[:=]?\s*\d{3,4}\b/i },
  {
    kind: 'finance',
    label: 'Pénzügyi adat (összeggel)',
    re: /\b(?:fizetés(?:em)?|jövedelem|tartozás|hitel(?:em|tartozás)?|egyenleg|salary|income|debt|loan|balance)\b[^.\n]{0,40}?\d[\d\s.]{2,}\s*(?:Ft|HUF|EUR|€|\$|USD)\b/i,
  },
  {
    kind: 'finance',
    label: 'IBAN',
    re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/,
  },
  // Workplace: label-bound employer/role/employee id, named company.
  {
    kind: 'workplace',
    label: 'Munkahelyi adat',
    re: /\b(?:munkahely(?:em)?|munkáltató(?:m)?|employer|workplace|job title)\s*[:=]\s*\S+/i,
  },
  {
    kind: 'workplace',
    label: 'Dolgozói azonosító',
    re: /\b(?:dolgozói (?:azonosító|szám)|employee id|törzsszám)\s*[:#=]?\s*[A-Za-z0-9-]{3,}/i,
  },
  {
    kind: 'workplace',
    label: 'Munkahely (cégnévvel)',
    re: /\b[\p{L}&.-]+(?:\s+[\p{L}&.-]+){0,3}\s+(?:Kft|Zrt|Nyrt|Bt)\.?[^\n]{0,30}?\bdolgozom\b/iu,
  },
  // Family: named family member, named school/kindergarten.
  {
    kind: 'family',
    label: 'Családtag neve',
    re: /\b(?:gyermek(?:em)?|gyerek(?:em)?|fiam|kisfiam|kislányom|lánya(?:m)?|fia(?:m)?|feleség(?:em)?|férj(?:em)?|son|daughter|child|wife|husband)(?:\s+neve)?\s*[:=]\s*[A-ZÁÉÍÓÖŐÚÜŰ][\p{L}-]+(?:\s+[A-ZÁÉÍÓÖŐÚÜŰ][\p{L}-]+)?/u,
  },
  {
    kind: 'family',
    label: 'Iskola / óvoda neve',
    re: /\b(?:iskola|óvoda|bölcsőde|kindergarten|school)\s*[:=]\s*\S+/i,
  },
  {
    kind: 'family',
    label: 'Iskola / óvoda neve',
    re: /\b(?:[A-ZÁÉÍÓÖŐÚÜŰ][\p{L}-]+\s+){1,3}(?:Általános Iskola|Gimnázium|Óvoda)\b/u,
  },
  // Schedule / routine: exact daily pattern or home-alone window.
  {
    kind: 'schedule',
    label: 'Napirend',
    re: /\b(?:napirend|menetrend|beosztás|schedule|routine)\s*[:=]\s*\S+/i,
  },
  {
    kind: 'schedule',
    label: 'Napi rutin időponttal',
    re: /\bminden (?:nap|reggel|este|hétfőn|kedden|szerdán|csütörtökön|pénteken|szombaton|vasárnap)\b[^.\n]{0,60}?\d{1,2}[:.]\d{2}\b[^.\n]{0,60}?\b(?:indul|érkez|megy|jön|otthon|munka|iskola|óvoda)/iu,
  },
  {
    kind: 'schedule',
    label: 'Otthonléti időablak',
    re: /\b(?:egyedül|otthon)\s+(?:vagyok|leszek)\b[^.\n]{0,40}?\d{1,2}[:.]\d{2}\b/iu,
  },
  {
    kind: 'schedule',
    label: 'Daily routine with time',
    re: /\bevery (?:day|morning|evening)\b[^.\n]{0,60}?\d{1,2}:\d{2}\b[^.\n]{0,60}?\b(?:leave|arrive|home|work|school)/i,
  },
  {
    kind: 'personal',
    label: 'E-mail cím',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
  },
  {
    kind: 'personal',
    label: 'Telefonszám',
    re: /(?<!\w)(?:\+36|06|\+\d{1,3})[\s.(-]?(?:\d[\s.-]?){7,11}\d(?!\w)/,
  },
  {
    kind: 'personal',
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

export function findCardNumbers(text) {
  const candidates = String(text || '').match(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g) || []
  return candidates.filter((candidate) => luhnValid(candidate.replace(/\D/g, '')))
}

function hasCardNumber(text) {
  return findCardNumbers(text).length > 0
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
    const match = normalized.match(rule.re) || compact.match(rule.re)
    if (match && (!rule.validate || rule.validate(match[0]))) {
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
