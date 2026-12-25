// Verify a fresh Google OAuth access token against Google's userinfo
// (and tokeninfo audience, when a client id is configured). Shared by
// owner login/registration and by reauthentication of sensitive owner
// actions, so both paths apply exactly the same checks.
export async function verifyGoogleToken(googleTokenRaw, fetchImpl = fetch) {
  const googleToken = String(googleTokenRaw || '').trim()
  if (!googleToken) return { ok: false, error: 'Hiányzó Google token' }
  const r = await fetchImpl('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${googleToken}` },
  })
  if (!r.ok) return { ok: false, error: 'Google hitelesítés sikertelen' }
  const u = await r.json()
  if (!u?.email || !u?.sub) return { ok: false, error: 'Google e-mail nem elérhető' }
  if (!(u.email_verified === true || u.email_verified === 'true')) {
    return { ok: false, error: 'A Google e-mail cím nincs megerősítve' }
  }
  const googleClientIds = [process.env.GOOGLE_CLIENT_ID, process.env.VITE_GOOGLE_CLIENT_ID]
    .map((v) => String(v || '').trim()).filter(Boolean)
  if (googleClientIds.length > 0) {
    const ti = await fetchImpl('https://oauth2.googleapis.com/tokeninfo', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: googleToken }),
    })
    if (!ti.ok) return { ok: false, error: 'Google hitelesítés sikertelen' }
    const verdict = validateGoogleTokenInfo(await ti.json(), googleClientIds, u)
    if (!verdict.ok) return { ok: false, error: 'Google hitelesítés sikertelen' }
  }
  return { ok: true, email: String(u.email).toLowerCase(), sub: u.sub, name: u.name, givenName: u.given_name }
}

// Validation of Google's tokeninfo response for an OAuth access token.
//
// The modern oauth2.googleapis.com/tokeninfo response uses JWT-style
// fields: aud, azp, exp (unix seconds), sub. The legacy v2 response used
// audience, issued_to, expires_in (seconds left), user_id. Accept both
// shapes; requiring only the legacy expires_in field rejects every real
// login, which is exactly the bug this module guards against.
export function validateGoogleTokenInfo(info, clientIds, user, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!info || typeof info !== 'object') return { ok: false, reason: 'no_tokeninfo' }
  const ids = (Array.isArray(clientIds) ? clientIds : [clientIds])
    .map((v) => String(v || '').trim())
    .filter(Boolean)
  if (ids.length === 0) return { ok: true, reason: 'no_client_id_configured' }

  const audiences = [info.aud, info.azp, info.audience, info.issued_to]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
  if (audiences.length === 0) return { ok: false, reason: 'no_audience' }
  if (!audiences.some((aud) => ids.includes(aud))) return { ok: false, reason: 'audience_mismatch' }

  const exp = Number(info.exp || 0)
  const expiresIn = Number(info.expires_in || 0)
  const notExpired = (exp > 0 && exp > nowSeconds) || expiresIn > 0
  if (!notExpired) return { ok: false, reason: 'expired' }

  const tokenSub = String(info.sub || info.user_id || '').trim()
  if (tokenSub && user?.sub && tokenSub !== String(user.sub)) {
    return { ok: false, reason: 'sub_mismatch' }
  }
  const tokenEmail = String(info.email || '').trim().toLowerCase()
  if (tokenEmail && user?.email && tokenEmail !== String(user.email).trim().toLowerCase()) {
    return { ok: false, reason: 'email_mismatch' }
  }
  return { ok: true, reason: 'ok' }
}
