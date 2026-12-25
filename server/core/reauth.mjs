import { verifyGoogleToken } from './google-auth.mjs'
import { verifyPasswordDetailed } from './password.mjs'

// Reauthentication for sensitive owner actions (API-key regeneration,
// data export, account deletion). A stolen owner session alone must not
// be enough: the owner proves the account credential again.
//
// - Password account: the current password is checked against the hash.
// - Google-only account: a fresh Google token whose `sub` matches the
//   account's stored Google identity.
// - Account with neither (dev-login owner): allowed only outside
//   production; in production such an account fails closed.

export function reauthMethodFor(account) {
  if (account?.passwordHash) return 'password'
  if (account?.googleSub) return 'google'
  return 'none'
}

function failure(status, code, error, reauthMethod) {
  return { ok: false, status, code, error, reauthMethod }
}

export async function verifyOwnerReauth({
  store,
  owner,
  body,
  isProd,
  verifyGoogleToken: verifyGoogle = verifyGoogleToken,
}) {
  // The session row does not carry the password hash (Postgres), so the
  // credential check always runs against a freshly loaded account, and
  // only when it is the same account the session belongs to.
  const account = owner?.email ? await store.getOwnerAccountByEmail(owner.email) : null
  if (!account || account.id !== owner.id) {
    if (!isProd && !owner?.passwordHash && !owner?.googleSub) {
      return { ok: true, method: 'dev' }
    }
    return failure(
      401,
      'reauth_required',
      'A művelethez újra meg kell erősítened a személyazonosságodat. Jelentkezz be újra, majd próbáld meg ismét.',
      reauthMethodFor(owner),
    )
  }

  const method = reauthMethodFor(account)

  if (method === 'password') {
    const password = String(body?.password || '')
    if (!password) {
      return failure(
        401,
        'reauth_required',
        'A művelethez add meg a jelszavadat újra.',
        method,
      )
    }
    const verdict = await verifyPasswordDetailed(password, account.passwordHash)
    if (!verdict.ok) {
      return failure(401, 'reauth_failed', 'Hibás jelszó, a művelet nem történt meg.', method)
    }
    return { ok: true, method }
  }

  if (method === 'google') {
    const googleToken = String(body?.googleToken || '').trim()
    if (!googleToken) {
      return failure(
        401,
        'reauth_required',
        'A művelethez erősítsd meg újra a Google-fiókodat.',
        method,
      )
    }
    let google
    try {
      google = await verifyGoogle(googleToken)
    } catch {
      google = { ok: false }
    }
    if (!google?.ok || String(google.sub || '') !== String(account.googleSub)) {
      return failure(
        401,
        'reauth_failed',
        'A Google-megerősítés nem sikerült, vagy nem ehhez a fiókhoz tartozik. A művelet nem történt meg.',
        method,
      )
    }
    return { ok: true, method }
  }

  // Neither password nor Google identity: only the dev-login owner,
  // and only outside production.
  if (!isProd) return { ok: true, method: 'dev' }
  return failure(
    403,
    'reauth_unavailable',
    'Ehhez a fiókhoz nincs olyan bejelentkezési mód, amivel a műveletet meg lehetne erősíteni. Jelentkezz be újra, vagy kérj segítséget.',
    method,
  )
}
