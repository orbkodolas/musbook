// Owner session cookie: the human UI session lives in an httpOnly
// cookie, never in localStorage, so page script cannot read or exfiltrate
// it. Production uses the __Host- prefix (Secure, Path=/, no Domain: a
// subdomain cannot plant or overwrite it). Local development over plain
// http cannot use __Host-/Secure, so it falls back to a plain name
// without Secure; every other attribute stays identical.
export const OWNER_COOKIE_PROD = '__Host-musbook_owner'
export const OWNER_COOKIE_DEV = 'musbook_owner'
// Matches LIMITS.ownerSessionTtlMs (30 days) in security.mjs.
export const OWNER_COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60

export function ownerCookieName(isProd) {
  return isProd ? OWNER_COOKIE_PROD : OWNER_COOKIE_DEV
}

export function parseCookieHeader(header) {
  const cookies = {}
  for (const part of String(header || '').split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    if (!name || name in cookies) continue
    const raw = part.slice(eq + 1).trim()
    try {
      cookies[name] = decodeURIComponent(raw)
    } catch {
      cookies[name] = raw
    }
  }
  return cookies
}

// Only the name matching this environment is honoured: in production a
// plain musbook_owner cookie (plantable by a subdomain) is ignored, and
// in development a stray __Host- cookie is ignored.
export function readOwnerCookie(req, isProd) {
  const cookies = parseCookieHeader(req.headers?.cookie)
  return String(cookies[ownerCookieName(isProd)] || '').trim()
}

function serializeOwnerCookie(name, value, { isProd, clear = false }) {
  const parts = [
    `${name}=${clear ? '' : encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${clear ? 0 : OWNER_COOKIE_MAX_AGE_S}`,
  ]
  if (isProd) parts.push('Secure')
  return parts.join('; ')
}

export function setOwnerSessionCookie(res, token, isProd) {
  res.append('Set-Cookie', serializeOwnerCookie(ownerCookieName(isProd), token, { isProd }))
}

export function clearOwnerSessionCookie(res, isProd) {
  // Clear both names so a cookie left over from the other environment
  // (or planted under the plain name) cannot linger.
  res.append('Set-Cookie', serializeOwnerCookie(OWNER_COOKIE_PROD, '', { isProd: true, clear: true }))
  res.append('Set-Cookie', serializeOwnerCookie(OWNER_COOKIE_DEV, '', { isProd, clear: true }))
}
