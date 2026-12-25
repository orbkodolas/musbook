import crypto from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(crypto.scrypt)
// OWASP-recommended scrypt work factors; per-password random salt.
// Optional server pepper (MUSBOOK_PASSWORD_PEPPER) is mixed in before
// hashing so a database leak alone cannot be brute-forced offline.
const PARAMS = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 128 * 1024 * 1024 }

function peppered(password) {
  const pepper = process.env.MUSBOOK_PASSWORD_PEPPER || ''
  return pepper ? `${pepper}\n${password}` : password
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const derived = await scrypt(peppered(password), salt, PARAMS.keylen, PARAMS)
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), Buffer.from(derived).toString('base64')].join('$')
}

async function verifyAgainst(password, stored) {
  const [scheme, n, r, p, saltB64, hashB64] = String(stored || '').split('$')
  if (scheme !== 'scrypt') return false
  const expected = Buffer.from(hashB64, 'base64')
  if (!expected.length) return false
  const derived = Buffer.from(await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: PARAMS.maxmem,
  }))
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected)
}

// Hashes created before the pepper was configured must keep working:
// try the peppered form first, then the legacy unpeppered form, and
// report `legacy` so the caller can transparently rehash on login.
export async function verifyPasswordDetailed(password, stored) {
  try {
    if (await verifyAgainst(peppered(password), stored)) return { ok: true, legacy: false }
    if (process.env.MUSBOOK_PASSWORD_PEPPER && await verifyAgainst(password, stored)) {
      return { ok: true, legacy: true }
    }
    return { ok: false, legacy: false }
  } catch {
    return { ok: false, legacy: false }
  }
}

export async function verifyPassword(password, stored) {
  return (await verifyPasswordDetailed(password, stored)).ok
}

// Panel rule (2026-12-24): 6-24 chars, five requirements, any four pass,
// the fifth is a bonus.
export function validatePassword(password) {
  const pw = String(password || '')
  if (pw.length < 6 || pw.length > 24) return { ok: false, error: 'A jelszó 6–24 karakter legyen' }
  const checks = [
    pw.length >= 6,
    /\p{Ll}/u.test(pw),
    /\p{Lu}/u.test(pw),
    /\d/.test(pw),
    /[^\p{L}\d]/u.test(pw),
  ]
  if (checks.filter(Boolean).length < 4) {
    return { ok: false, error: 'A jelszónak legalább négyet teljesítenie kell: hossz, kisbetű, nagybetű, szám, jel' }
  }
  return { ok: true }
}

export function validateFullName(raw) {
  const name = String(raw || '').trim().replace(/\s+/g, ' ')
  if (name.length < 5 || name.length > 80) return { ok: false, error: 'Add meg a teljes neved' }
  if (!/^[\p{L}][\p{L}\s'-]*[\p{L}]$/u.test(name)) return { ok: false, error: 'A név csak betűket tartalmazhat' }
  const parts = name.split(/[\s-]+/).filter(Boolean)
  if (parts.length < 2 || parts.some((part) => part.length < 2)) {
    return { ok: false, error: 'Add meg a vezeték- és keresztneved is' }
  }
  if ((name.match(/\p{Lu}/gu) || []).length < 2) return { ok: false, error: 'A neved nagybetűvel kezdődjön' }
  return { ok: true, name }
}

// Accepts éééé.hh.nn (panel) or éééé-hh-nn. Minimum age 18 (2026-12-24).
export function parseBirthDate(raw, now = new Date()) {
  const match = String(raw || '').trim().match(/^(\d{4})[.-](\d{2})[.-](\d{2})\.?$/)
  if (!match) return { ok: false, error: 'A születési dátum éééé.hh.nn formában kell' }
  const [, y, m, d] = match.map(Number)
  const birth = new Date(Date.UTC(y, m - 1, d))
  if (birth.getUTCFullYear() !== y || birth.getUTCMonth() !== m - 1 || birth.getUTCDate() !== d) {
    return { ok: false, error: 'Érvénytelen születési dátum' }
  }
  let age = now.getUTCFullYear() - y
  if (now.getUTCMonth() < m - 1 || (now.getUTCMonth() === m - 1 && now.getUTCDate() < d)) age -= 1
  if (age < 18) return { ok: false, error: 'A Musbookot csak 18 éven felüliek használhatják.' }
  if (age > 120) return { ok: false, error: 'Érvénytelen születési dátum' }
  return { ok: true, birthDate: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
}

export function validateEmail(raw) {
  const email = String(raw || '').trim().toLowerCase()
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { ok: false, error: 'Érvénytelen e-mail cím' }
  }
  return { ok: true, email }
}
