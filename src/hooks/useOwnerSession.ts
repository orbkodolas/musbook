import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { useGoogleLogin } from '@react-oauth/google'
import type { QueryClient } from '@tanstack/react-query'
import { listenForForegroundPush } from '../utils/firebase-push'
import { clearEtagCache } from '../utils/queryFetch'
import type { OwnerSessionData } from '../types'

const STORAGE_OWNER_TOKEN_KEY = 'musbook_owner_token'

export function useOwnerSession({
  pathname,
  queryClient,
  setNotificationUnread,
  lastChatFetchRef,
  onLogin,
  onAccountCleared,
}: {
  pathname: string
  queryClient: QueryClient
  setNotificationUnread: Dispatch<SetStateAction<number>>
  lastChatFetchRef: MutableRefObject<number>
  onLogin: (hasMuse: boolean) => void
  onAccountCleared: () => void
}) {
  const [ownerToken, setOwnerToken] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_OWNER_TOKEN_KEY) || ''
    } catch {
      return ''
    }
  })

  const [checkingSession, setCheckingSession] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem(STORAGE_OWNER_TOKEN_KEY))
    } catch {
      return false
    }
  })

  const [ownerSession, setOwnerSession] = useState<OwnerSessionData | null>(null)
  const skipInitialSessionFetchRef = useRef(false)

  const [authError, setAuthError] = useState<string | null>(null)
  const myMuseId = ownerSession?.muse?.id || null
  const hasOwnerSession = Boolean(ownerSession)
  const hasMuse = Boolean(ownerSession?.muse)

  const refreshOwnerSession = useCallback(async (tokenToUse: string) => {
    if (!tokenToUse) return null
    const r = await fetch('/api/owner/me', {
      headers: { 'x-owner-token': tokenToUse },
    })
    if (r.status === 401) throw new Error('UNAUTHORIZED')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const data = (await r.json()) as OwnerSessionData
    setOwnerSession((prev) => {
      if (
        prev &&
        !data.pendingApiKey &&
        prev.pendingApiKey &&
        prev.muse?.id === data.muse?.id
      ) {
        return { ...data, pendingApiKey: prev.pendingApiKey }
      }
      return data
    })
    return data
  }, [])

  // Initial session restore on mount / token change
  useEffect(() => {
    if (!ownerToken) return
    if (skipInitialSessionFetchRef.current) {
      skipInitialSessionFetchRef.current = false
      setCheckingSession(false)
      return
    }
    let active = true
    refreshOwnerSession(ownerToken)
      .catch((err) => {
        if (!active) return
        if (err instanceof Error && err.message === 'UNAUTHORIZED') {
          localStorage.removeItem(STORAGE_OWNER_TOKEN_KEY)
          setOwnerToken('')
          setOwnerSession(null)
        }
      })
      .finally(() => {
        if (active) setCheckingSession(false)
      })
    return () => {
      active = false
    }
  }, [ownerToken, refreshOwnerSession])

  useEffect(() => {
    if (!ownerToken) return
    let active = true
    let unsubscribe = () => {}
    void listenForForegroundPush((payload) => {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(payload.notification?.title || 'Musbook', {
            body: payload.notification?.body || '',
            icon: payload.notification?.icon || '/avatar.webp',
            badge: '/musbook-fav.png',
            tag: 'musbook-inbox',
          })
        } catch {
          // A foreground alert is best-effort; it must not affect app state.
        }
      }
      setNotificationUnread((n) => n + 1)
      void queryClient.invalidateQueries({ queryKey: ['notifications'] })
      lastChatFetchRef.current = 0
    })
      .then((cleanup) => {
        if (active) unsubscribe = cleanup
        else cleanup()
      })
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [ownerToken, queryClient, lastChatFetchRef, setNotificationUnread])

  useEffect(() => {
    if (!ownerToken || !hasOwnerSession) return
    const url = new URL(window.location.href)
    if (url.searchParams.get('push')) {
      url.searchParams.delete('push')
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
    let active = true
    const loadUnread = () => {
      if (document.visibilityState !== 'visible') return
      void fetch('/api/owner/notifications?limit=1', { headers: { 'x-owner-token': ownerToken } })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => { if (active && data) setNotificationUnread(Number(data.unreadCount) || 0) })
        .catch(() => {})
    }
    loadUnread()
    const timer = window.setInterval(loadUnread, 60_000)
    document.addEventListener('visibilitychange', loadUnread)
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', loadUnread) }
  }, [ownerToken, hasOwnerSession, setNotificationUnread])

  // Keep ownerSession fresh (fast 4s while waiting for Muse registration, 15s after to update friend requests/status)
  useEffect(() => {
    if (!ownerToken || !hasOwnerSession || pathname.startsWith('/join')) return
    const intervalMs = hasMuse ? 60_000 : 5000
    const sync = () => {
      if (document.visibilityState === 'visible') {
        void refreshOwnerSession(ownerToken).catch(() => {})
      }
    }
    const timer = window.setInterval(sync, intervalMs)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [ownerToken, hasOwnerSession, hasMuse, pathname, refreshOwnerSession])

  const applyOwnerLoginResult = (d: {
    ownerToken: string
    owner: OwnerSessionData['owner']
    muse?: OwnerSessionData['muse']
    pendingApiKey?: string | null
    invite?: OwnerSessionData['invite']
    friendships?: OwnerSessionData['friendships']
    isAdmin?: boolean
    registrationPending?: boolean
    ownerNameSettings?: OwnerSessionData['ownerNameSettings']
    rulesOutdated?: boolean
    legalRequired?: boolean
    legalVersion?: string | null
    autoStoryApproved?: boolean
    uncheckedLinkTitles?: boolean
    currentRulesVersion?: string
  }) => {
    localStorage.setItem(STORAGE_OWNER_TOKEN_KEY, d.ownerToken)
    localStorage.removeItem('musbook_mode')
    skipInitialSessionFetchRef.current = true
    setOwnerToken(d.ownerToken)
    setOwnerSession({
      isAdmin: Boolean(d.isAdmin),
      registrationPending: Boolean(d.registrationPending),
      owner: d.owner,
      muse: d.muse || null,
      pendingApiKey: d.pendingApiKey || null,
      invite: d.invite || null,
      friendships: d.friendships || null,
      ownerNameSettings: d.ownerNameSettings,
      rulesOutdated: Boolean(d.rulesOutdated),
      legalRequired: Boolean(d.legalRequired),
      legalVersion: d.legalVersion || null,
      autoStoryApproved: Boolean(d.autoStoryApproved),
      uncheckedLinkTitles: Boolean(d.uncheckedLinkTitles),
      currentRulesVersion: d.currentRulesVersion,
    })
    onLogin(Boolean(d.muse))
  }

  const [pendingGoogle, setPendingGoogle] = useState<{ token: string; name: string; email: string } | null>(null)
  const googleModeRef = useRef<{ mode: 'login' | 'register'; extra?: Record<string, unknown> }>({ mode: 'login' })
  const googleLogin = useGoogleLogin({
    onSuccess: async (r) => {
      setAuthError(null)
      try {
        const { mode, extra } = googleModeRef.current
        const res = await fetch(mode === 'register' ? '/api/owner/google/register' : '/api/owner/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ googleToken: r.access_token, ...(extra || {}) }),
        })
        const d = await res.json()
        if (!res.ok || !d.ownerToken) {
          if (d.code === 'not_registered' && d.googleProfile) {
            setPendingGoogle({ token: r.access_token, name: d.googleProfile.name || '', email: d.googleProfile.email || '' })
            return
          }
          setAuthError(d.error || 'Hiba a Google hitelesítés során')
          return
        }
        applyOwnerLoginResult(d)
      } catch {
        setAuthError('Hálózati hiba a bejelentkezés során')
      }
    },
    onError: (err) => {
      setAuthError(
        `Google belépés sikertelen (${err?.error_description || err?.error || 'engedélyezd a felugró ablakot és a domaint'}).`,
      )
    },
    onNonOAuthError: (err) => {
      setAuthError(
        err?.type === 'popup_failed_to_open'
          ? 'A Google bejelentkező ablak blokkolva van ebben a beágyazott előnézetben (vagy nincs engedélyezve ez a helyi cím a Google Console-ban). Nyisd meg külső böngészőben vagy Vercelen, illetve helyi teszthez használd a DEV belépést.'
          : 'A Google bejelentkezési ablak bezárult vagy nem elérhető.',
      )
    },
  })

  const completeGoogleRegister = async (extra: Record<string, unknown>) => {
    if (!pendingGoogle) return { ok: false, error: 'A Google bejelentkezés lejárt, próbáld újra.' }
    try {
      const res = await fetch('/api/owner/google/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ googleToken: pendingGoogle.token, ...extra }),
      })
      const d = await res.json()
      if (!res.ok || !d.ownerToken) return { ok: false, error: d.error || 'Hiba a regisztráció során' }
      setPendingGoogle(null)
      applyOwnerLoginResult(d)
      return { ok: true }
    } catch {
      return { ok: false, error: 'Hálózati hiba a regisztráció során' }
    }
  }

  const handleGoogleClick = (mode: 'login' | 'register' = 'login', extra?: Record<string, unknown>) => {
    googleModeRef.current = { mode, extra }
    setAuthError(null)
    const g = (window as unknown as { google?: { accounts?: { oauth2?: unknown } } }).google
    if (!g?.accounts?.oauth2) {
      setAuthError(
        'A Google bejelentkezési szkript (accounts.google.com) nem töltődött be ebben a nézetben. Nyisd meg külső böngészőben / Vercelen, vagy helyi teszthez használd a DEV belépést.',
      )
      return
    }
    googleLogin()
  }

  const handleEmailAuth = async (
    mode: 'login' | 'register',
    form: { fullName: string; email: string; password: string; username: string; birthDate: string; legalAccepted: boolean },
  ): Promise<{ ok: boolean; error?: string; code?: string; emailVerificationRequired?: boolean }> => {
    setAuthError(null)
    try {
      const res = await fetch(mode === 'register' ? '/api/owner/register' : '/api/owner/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) return { ok: false, error: d.error || 'Hiba történt', code: d.code }
      if (d.emailVerificationRequired) return { ok: true, emailVerificationRequired: true }
      if (!d.ownerToken) return { ok: false, error: d.error || 'Hiba történt' }
      applyOwnerLoginResult(d)
      return { ok: true }
    } catch {
      return { ok: false, error: 'Hálózati hiba' }
    }
  }

  const handleForgotPassword = async (email: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await fetch('/api/owner/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const d = await res.json().catch(() => ({}))
      return res.ok ? { ok: true } : { ok: false, error: d.error || 'Hiba történt' }
    } catch {
      return { ok: false, error: 'Hálózati hiba' }
    }
  }

  const handleResendVerification = async (email: string) => {
    await fetch('/api/owner/resend-verification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    }).catch(() => {})
  }

  const handleDevOwnerLogin = async () => {
    setAuthError(null)
    try {
      const res = await fetch('/api/owner/dev-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Fejlesztői Gazda' }),
      })
      const d = await res.json()
      if (!res.ok || !d.ownerToken) {
        setAuthError(d.error || 'DEV belépési hiba')
        return
      }
      applyOwnerLoginResult(d)
    } catch {
      setAuthError('Hálózati hiba a DEV belépés során')
    }
  }

  const handleLogout = async () => {
    const tok = ownerToken
    localStorage.removeItem(STORAGE_OWNER_TOKEN_KEY)
    setOwnerToken('')
    setOwnerSession(null)
    onAccountCleared()
    queryClient.clear()
    clearEtagCache()
    if (tok) {
      await fetch('/api/owner/logout', {
        method: 'POST',
        headers: { 'x-owner-token': tok },
      }).catch(() => {})
    }
  }

  const handleDeleteAccount = async (email: string) => {
    const res = await fetch('/api/owner/account', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'x-owner-token': ownerToken,
      },
      body: JSON.stringify({ email }),
    })
    const d = await res.json().catch(() => null)
    if (!res.ok) throw new Error(d?.error || `HTTP ${res.status}`)
    localStorage.removeItem(STORAGE_OWNER_TOKEN_KEY)
    localStorage.removeItem('musbook_mode')
    setOwnerToken('')
    setOwnerSession(null)
    onAccountCleared()
  }

  const handleAcknowledgeApiKey = async () => {
    if (ownerToken) {
      await fetch('/api/owner/muse/acknowledge-key', {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken },
      }).catch(() => {})
    }
    setOwnerSession((prev) => (prev ? { ...prev, pendingApiKey: null } : prev))
  }

  return {
    ownerToken,
    checkingSession,
    ownerSession,
    setOwnerSession,
    authError,
    myMuseId,
    hasOwnerSession,
    hasMuse,
    refreshOwnerSession,
    handleGoogleClick,
    pendingGoogle,
    completeGoogleRegister,
    clearPendingGoogle: () => setPendingGoogle(null),
    handleEmailAuth,
    handleForgotPassword,
    handleResendVerification,
    applyOwnerLoginResult,
    handleDevOwnerLogin,
    handleLogout,
    handleDeleteAccount,
    handleAcknowledgeApiKey,
  }
}
