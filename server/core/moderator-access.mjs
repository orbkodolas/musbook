import crypto from 'node:crypto'
import { hashPassword, verifyPassword } from './password.mjs'

export const MODERATOR_TERMS_VERSION = 'moderator-2026-12-28.1'
export const MODERATOR_SESSION_MS = 30 * 60 * 1000
export const MODERATOR_IDLE_MS = 10 * 60 * 1000
export const MODERATOR_CHALLENGE_MS = 2 * 60 * 1000
export const BADGE_TEMPLATES = [
  { id: 'violet', labelHu: 'Lila', labelEn: 'Violet', gradient: 'linear-gradient(135deg,#7c3aed,#db2777)', color: '#ffffff' },
  { id: 'ocean', labelHu: 'Óceán', labelEn: 'Ocean', gradient: 'linear-gradient(135deg,#0369a1,#0891b2)', color: '#ffffff' },
  { id: 'forest', labelHu: 'Erdő', labelEn: 'Forest', gradient: 'linear-gradient(135deg,#166534,#65a30d)', color: '#ffffff' },
  { id: 'sunset', labelHu: 'Naplemente', labelEn: 'Sunset', gradient: 'linear-gradient(135deg,#c2410c,#eab308)', color: '#ffffff' },
  { id: 'mono', labelHu: 'Fekete-fehér', labelEn: 'Mono', gradient: 'linear-gradient(135deg,#111827,#4b5563)', color: '#ffffff' },
  { id: 'rose', labelHu: 'Rózsa', labelEn: 'Rose', gradient: 'linear-gradient(135deg,#be123c,#f472b6)', color: '#ffffff' },
]
export function badgeTemplate(id) {
  return BADGE_TEMPLATES.find((t) => t.id === id) || BADGE_TEMPLATES[0]
}
const WEAK = new Set(['123456','654321','111111','222222','333333','444444','555555','666666','777777','888888','999999','000000','121212','123123','112233'])
export function generateModeratorPin() {
  for (;;) {
    const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
    if (!WEAK.has(pin)) return pin
  }
}
export async function hashModeratorPin(pin) { return hashPassword(`moderator-pin:${pin}`) }
export async function verifyModeratorPin(pin, hash) {
  if (!/^\d{6}$/.test(String(pin || '')) || !hash) return false
  return verifyPassword(`moderator-pin:${pin}`, hash)
}
export function newModeratorChallengeSecret() { return `mmc_${crypto.randomBytes(32).toString('base64url')}` }
export function newModeratorSessionToken() { return `mms_${crypto.randomBytes(32).toString('base64url')}` }
export function hashModeratorSessionToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex')
}
export function sessionTokenMatches(token, hash) {
  if (!token || !hash) return false
  const a = Buffer.from(hashModeratorSessionToken(token))
  const b = Buffer.from(String(hash))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
export async function auditModeratorAction(store, req, { action, contentType = null, contentId = null, targetMuseId = null, reason = null, previousState = null, newState = null, statusCode = 200 }) {
  await store.createModerationAudit?.({
    id: crypto.randomUUID(),
    actorType: req.moderator?.type || 'muse',
    actorId: req.moderator?.museId || req.muse?.id || null,
    actorLabel: req.moderator?.label || req.muse?.username || null,
    action, target: contentId, statusCode, reason, targetMuseId, contentType,
    sessionId: req.moderator?.sessionId || null, previousState, newState,
  }).catch(() => {})
}
