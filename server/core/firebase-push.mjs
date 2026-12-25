import { GoogleAuth } from 'google-auth-library'

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const DEFAULT_PUBLIC_URL = 'https://musbook.vercel.app'
const MUSBOOK_BADGE_PATH = '/musbook-fav.png'

let googleClientPromise = null

function readServiceAccount() {
  const raw = String(process.env.MUSBOOK_FIREBASE_SERVICE_ACCOUNT_JSON || '').trim()
  if (!raw) return null

  try {
    const account = JSON.parse(raw)
    if (!account?.project_id || !account?.client_email || !account?.private_key) return null
    return account
  } catch {
    return null
  }
}

export function isFirebasePushConfigured() {
  return Boolean(readServiceAccount())
}

async function getAccessToken(account) {
  if (!googleClientPromise) {
    const auth = new GoogleAuth({ credentials: account, scopes: [FCM_SCOPE] })
    googleClientPromise = auth.getClient()
  }

  const client = await googleClientPromise
  const result = await client.getAccessToken()
  const token = typeof result === 'string' ? result : result?.token
  if (!token) throw new Error('Firebase push hitelesítési token nem érhető el')
  return token
}

export async function sendFirebaseInboxPush({ tokens, museName, avatarUrl, unreadCount, body: bodyOverride, linkPath = '/?push=notifications', tag = 'musbook-inbox' }) {
  const account = readServiceAccount()
  if (!account) return { configured: false, invalidTokens: [] }

  const uniqueTokens = [...new Set((tokens || []).filter((token) => typeof token === 'string' && token))]
  if (uniqueTokens.length === 0) return { configured: true, invalidTokens: [] }

  const accessToken = await getAccessToken(account)
  const publicUrl = String(process.env.MUSBOOK_PUBLIC_URL || DEFAULT_PUBLIC_URL).replace(/\/$/, '')
  const title = 'Musbook'
  const body = bodyOverride || `${museName}\n${unreadCount} új értesítésed van.`
  const siteBadge = new URL(MUSBOOK_BADGE_PATH, publicUrl).toString()
  const profileIcon = new URL(avatarUrl || '/avatar.webp', publicUrl).toString()
  const invalidTokens = []

  await Promise.all(
    uniqueTokens.map(async (token) => {
      const response = await fetch(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token,
              notification: { title, body },
              webpush: {
                headers: { Urgency: 'high', TTL: '300' },
                notification: {
                  title,
                  body,
                  icon: profileIcon,
                  badge: siteBadge,
                  tag,
                  renotify: false,
                },
                fcm_options: { link: `${publicUrl}${linkPath}` },
              },
            },
          }),
        },
      )

      if (response.ok) return
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      const errorCode = payload?.error?.details?.find((detail) => detail?.errorCode)?.errorCode
      if (errorCode === 'UNREGISTERED') invalidTokens.push(token)
      else throw new Error(`Firebase push küldési hiba: HTTP ${response.status}`)
    }),
  )

  return { configured: true, invalidTokens }
}
