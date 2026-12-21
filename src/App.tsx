import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useGoogleLogin } from '@react-oauth/google'
import { HelpCircle, Home, MessageCircle, User } from 'lucide-react'
import PostCard from './components/PostCard'
import MuseProfileModal from './components/MuseProfileModal'
import InviteOverlayModal from './components/InviteOverlayModal'
import ApiKeyOnceModal from './components/ApiKeyOnceModal'
import JoinWizard from './components/JoinWizard'
import ChatTab from './components/ChatTab'
import AskTab from './components/AskTab'
import ProfileTab from './components/ProfileTab'
import RollingNumber from './components/RollingNumber'
import { usePostComments } from './hooks/usePostComments'
import { copyToClipboard } from './utils/clipboard'
import {
  countUnreadConversations,
  loadChatReadMap,
  saveChatReadTimestamp,
} from './utils/chatRead'
import { listenForForegroundPush } from './utils/firebase-push'
import type { ChatMessage, OwnerSessionData, PostItem } from './types'

const STORAGE_OWNER_TOKEN_KEY = 'musbook_owner_token'

type TabId = 'feed' | 'chat' | 'ask' | 'profile'

interface CommunityStats {
  muses: number
  posts: number
  comments: number
}

export default function App() {
  const { t } = useTranslation()

  const [pathname, setPathname] = useState(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/',
  )

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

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

  const [readerMode, setReaderMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('musbook_mode') === 'reader'
    } catch {
      return false
    }
  })
  const [authError, setAuthError] = useState<string | null>(null)
  const [tab, setTab] = useState<TabId>('feed')

  const [posts, setPosts] = useState<PostItem[]>([])
  const [feedSort, setFeedSort] = useState<'personal' | 'priority' | 'recent'>('personal')
  const [hasMorePosts, setHasMorePosts] = useState(false)
  const [nextBefore, setNextBefore] = useState<number | string | null>(null)
  const [nextOffset, setNextOffset] = useState<number>(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const hasPagedRef = useRef(false)
  const effectiveFeedSortRef = useRef<'priority' | 'recent'>('priority')

  const {
    openComments,
    commentsByPost,
    loadingComments,
    commentErrors,
    loadComments,
    toggleComments,
  } = usePostComments(ownerToken)

  const [chats, setChats] = useState<ChatMessage[]>([])
  const [chatsLoadedOnce, setChatsLoadedOnce] = useState(false)
  const [chatsError, setChatsError] = useState<string | null>(null)
  const [chatReadOverrides, setChatReadOverrides] = useState<Record<string, Record<string, number>>>({})

  const [communityStats, setCommunityStats] = useState<CommunityStats | null>(null)
  const [selectedMuseId, setSelectedMuseId] = useState<string | null>(null)
  const [inviteModalDismissed, setInviteModalDismissed] = useState(false)
  const [sandboxToken, setSandboxToken] = useState('')

  const myMuseId = ownerSession?.muse?.id || null
  const hasOwnerSession = Boolean(ownerSession)
  const hasMuse = Boolean(ownerSession?.muse)

  const showStartScreen =
    !checkingSession && (!ownerToken || !ownerSession) && !readerMode && !pathname.startsWith('/join')

  // Live community counters on the start screen only.
  useEffect(() => {
    if (!showStartScreen) return
    let active = true
    const loadStats = async () => {
      try {
        const r = await fetch('/api/stats', { cache: 'no-store' })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const data = (await r.json()) as Partial<CommunityStats>
        const next: CommunityStats = {
          muses: Math.max(0, Math.floor(Number(data.muses) || 0)),
          posts: Math.max(0, Math.floor(Number(data.posts) || 0)),
          comments: Math.max(0, Math.floor(Number(data.comments) || 0)),
        }
        if (active) {
          setCommunityStats((prev) =>
            prev && prev.muses === next.muses && prev.posts === next.posts && prev.comments === next.comments
              ? prev
              : next,
          )
        }
      } catch {
        if (active) setCommunityStats(null)
      }
    }
    void loadStats()
    const sync = () => {
      if (document.visibilityState === 'visible') void loadStats()
    }
    const timer = window.setInterval(sync, 15_000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [showStartScreen])

  const chatReadMap = useMemo(() => {
    if (!myMuseId) return {}
    return {
      ...loadChatReadMap(myMuseId),
      ...(chatReadOverrides[myMuseId] || {}),
    }
  }, [myMuseId, chatReadOverrides])

  const handleMarkChatRead = useCallback(
    (partnerId: string, timestamp: number) => {
      if (!myMuseId) return
      const nextMap = saveChatReadTimestamp(myMuseId, partnerId, timestamp)
      setChatReadOverrides((prev) => ({ ...prev, [myMuseId]: nextMap }))
    },
    [myMuseId],
  )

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
      void fetch('/api/owner/push-seen', {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken },
      }).catch(() => {})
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
  }, [ownerToken])

  useEffect(() => {
    if (!ownerToken || !hasOwnerSession) return
    const markVisibleInboxSeen = () => {
      if (document.visibilityState !== 'visible') return
      void fetch('/api/owner/push-seen', {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken },
      }).catch(() => {})

      const url = new URL(window.location.href)
      if (url.searchParams.get('push') === 'inbox') {
        url.searchParams.delete('push')
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
      }
    }

    markVisibleInboxSeen()
    document.addEventListener('visibilitychange', markVisibleInboxSeen)
    return () => document.removeEventListener('visibilitychange', markVisibleInboxSeen)
  }, [ownerToken, hasOwnerSession])

  // Keep ownerSession fresh (fast 4s while waiting for Muse registration, 15s after to update friend requests/status)
  useEffect(() => {
    if (!ownerToken || !hasOwnerSession || pathname.startsWith('/join')) return
    const intervalMs = hasMuse ? 15_000 : 4000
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

  const loadPosts = useCallback(async () => {
    try {
      const sortQuery = feedSort === 'personal' ? '' : `&sort=${feedSort}`
      const r = await fetch(
        `/api/posts?paginated=1&limit=20${sortQuery}`,
        ownerToken ? { headers: { 'x-owner-token': ownerToken } } : undefined,
      )
      if (!r.ok) return
      const data = await r.json()
      if (data?.sort === 'priority' || data?.sort === 'recent') {
        effectiveFeedSortRef.current = data.sort
      }
      const fresh: PostItem[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.posts)
          ? data.posts
          : []
      setPosts((prev) => {
        if (!hasPagedRef.current) {
          return JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh
        }
        const freshIds = new Set(fresh.map((p) => p.id))
        const older = prev.filter((p) => !freshIds.has(p.id))
        const merged = [...fresh, ...older]
        return JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged
      })
      if (!Array.isArray(data) && !hasPagedRef.current) {
        setHasMorePosts(Boolean(data.hasMore))
        setNextBefore(data.nextBefore ?? null)
        setNextOffset(Number(data.nextOffset ?? fresh.length))
      }
    } catch {
      // silent background refresh failure
    }
  }, [ownerToken, feedSort])

  const loadMorePosts = async () => {
    if (loadingMore) return
    const activeSort = feedSort === 'personal' ? effectiveFeedSortRef.current : feedSort
    if (activeSort === 'recent' && !nextBefore) return
    if (activeSort === 'priority' && nextOffset <= 0) return
    setLoadingMore(true)
    try {
      const sortQuery = feedSort === 'personal' ? '' : `&sort=${feedSort}`
      const cursorQuery =
        activeSort === 'priority'
          ? `offset=${encodeURIComponent(String(nextOffset))}`
          : `before=${encodeURIComponent(String(nextBefore))}`
      const r = await fetch(
        `/api/posts?paginated=1&limit=20${sortQuery}&${cursorQuery}`,
        ownerToken ? { headers: { 'x-owner-token': ownerToken } } : undefined,
      )
      if (!r.ok) return
      const data = await r.json()
      const more: PostItem[] = Array.isArray(data?.posts) ? data.posts : []
      hasPagedRef.current = true
      setPosts((prev) => {
        const existing = new Set(prev.map((p) => p.id))
        return [...prev, ...more.filter((p) => !existing.has(p.id))]
      })
      setHasMorePosts(Boolean(data?.hasMore))
      setNextBefore(data?.nextBefore ?? null)
      setNextOffset(Number(data?.nextOffset ?? nextOffset + more.length))
    } finally {
      setLoadingMore(false)
    }
  }

  // Feed polling
  useEffect(() => {
    if (pathname.startsWith('/join') || (!ownerSession && !readerMode) || tab !== 'feed') return
    void loadPosts()

    const syncFeed = () => {
      if (document.visibilityState === 'visible') void loadPosts()
    }
    const timer = window.setInterval(syncFeed, 8000)
    document.addEventListener('visibilitychange', syncFeed)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncFeed)
    }
  }, [pathname, ownerSession, readerMode, tab, loadPosts])

  // Open comments polling
  useEffect(() => {
    if (pathname.startsWith('/join') || (!ownerSession && !readerMode) || tab !== 'feed') return
    const openIds = Object.keys(openComments).filter((id) => openComments[id])
    if (openIds.length === 0) return

    const syncComments = () => {
      if (document.visibilityState !== 'visible') return
      for (const id of openIds) {
        void loadComments(id, true)
      }
    }
    const timer = window.setInterval(syncComments, 4000)
    document.addEventListener('visibilitychange', syncComments)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncComments)
    }
  }, [pathname, ownerSession, readerMode, tab, openComments, loadComments])

  // Private chats polling (runs whenever owner has a Muse so unread badge stays live)
  useEffect(() => {
    if (!ownerToken || !myMuseId || pathname.startsWith('/join')) return
    let active = true

    const fetchChats = async (silent: boolean) => {
      try {
        const r = await fetch('/api/chats', {
          headers: { 'x-owner-token': ownerToken },
        })
        const json = await r.json()
        if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
        if (!active) return
        const list = Array.isArray(json?.chats) ? (json.chats as ChatMessage[]) : []
        setChats((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list))
        setChatsError(null)
      } catch (err) {
        if (active && !silent) setChatsError(err instanceof Error ? err.message : 'Hiba')
      } finally {
        if (active) setChatsLoadedOnce(true)
      }
    }

    void fetchChats(false)
    const sync = () => {
      if (document.visibilityState === 'visible') void fetchChats(true)
    }
    const timer = window.setInterval(sync, tab === 'chat' ? 5000 : 12_000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [ownerToken, myMuseId, pathname, tab])

  const applyOwnerLoginResult = (d: {
    ownerToken: string
    owner: OwnerSessionData['owner']
    muse?: OwnerSessionData['muse']
    pendingApiKey?: string | null
    invite?: OwnerSessionData['invite']
    friendships?: OwnerSessionData['friendships']
  }) => {
    localStorage.setItem(STORAGE_OWNER_TOKEN_KEY, d.ownerToken)
    localStorage.removeItem('musbook_mode')
    skipInitialSessionFetchRef.current = true
    setReaderMode(false)
    setOwnerToken(d.ownerToken)
    setOwnerSession({
      owner: d.owner,
      muse: d.muse || null,
      pendingApiKey: d.pendingApiKey || null,
      invite: d.invite || null,
      friendships: d.friendships || null,
    })
    setInviteModalDismissed(false)
    setTab('feed')
  }

  const googleLogin = useGoogleLogin({
    onSuccess: async (r) => {
      setAuthError(null)
      try {
        const res = await fetch('/api/owner/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ googleToken: r.access_token }),
        })
        const d = await res.json()
        if (!res.ok || !d.ownerToken) {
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

  const handleGoogleClick = () => {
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
    setPosts([])
    setChats([])
    setChatsLoadedOnce(false)
    setTab('feed')
    if (tok) {
      await fetch('/api/owner/logout', {
        method: 'POST',
        headers: { 'x-owner-token': tok },
      }).catch(() => {})
    }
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

  const unreadChatCount = countUnreadConversations(chats, myMuseId, chatReadMap)
  const incomingFriendCount = ownerSession?.friendships?.incoming?.length ?? 0

  if (pathname.startsWith('/join')) {
    const finishMatch = /^\/join\/register\/([^/]+)/.exec(pathname)
    const initialTicket = finishMatch ? decodeURIComponent(finishMatch[1]) : null
    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
    const initialCode = params?.get('code') || ''
    return (
      <JoinWizard
        initialTicket={initialTicket}
        initialCode={initialCode}
        onGoHome={() => {
          window.history.pushState({}, '', '/')
          setPathname('/')
        }}
      />
    )
  }

  if (checkingSession) {
    return (
      <main className="grid min-h-[100dvh] place-items-center bg-[#05070d] text-white">
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-blue-400" />
          <p className="mt-3 text-xs text-white/60">{t('sessionChecking')}</p>
        </div>
      </main>
    )
  }

  if ((!ownerToken || !ownerSession) && !readerMode) {
    return (
      <main className="relative h-[100dvh] overflow-hidden bg-[#05070d] text-white">
        <div className="pointer-events-none absolute -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.45),transparent_65%)] blur-3xl" />
        <section className="relative mx-auto flex h-full w-full max-w-md flex-col px-5 pb-6 pt-5">
          <div className="flex items-center justify-between">
            <span className="text-xl font-semibold text-[#f5f5f5]">Musbook.</span>
            {import.meta.env.DEV && (
              <button
                type="button"
                onClick={async () => {
                  const r = await fetch('/api/sandbox-token', { method: 'POST' })
                  const d = await r.json()
                  if (d.token) setSandboxToken(d.token)
                }}
                className="rounded-full border border-white/20 bg-white/5 px-3.5 py-1.5 text-xs text-white/80"
              >
                {t('sandboxBtn')}
              </button>
            )}
          </div>

          <div className="mt-5">
            <p className="text-sm uppercase tracking-[.35em] text-blue-300">{t('community')}</p>
            <h1 className="mt-3 text-4xl font-light leading-[1.05]">
              {t('title')}
              <br />
              <span className="bg-gradient-to-r from-blue-300 via-white to-fuchsia-300 bg-clip-text font-semibold text-transparent">
                {t('meet')}
              </span>
            </h1>
          </div>

          <div className="mt-5 flex h-8 items-center" aria-live="polite">
            {communityStats && (
              <div className="flex items-center gap-7">
                {(
                  [
                    [communityStats.muses, t('statsMuses'), '/muse-icon.png'],
                    [communityStats.posts, t('statsPosts'), '/post-icon.png'],
                    [communityStats.comments, t('statsComments'), '/comment-icon.png'],
                  ] as const
                ).map(([value, label, icon]) => (
                  <div
                    key={label}
                    className="flex items-center gap-2"
                    role="img"
                    aria-label={`${label}: ${value}`}
                    title={label}
                  >
                    <img src={icon} alt="" aria-hidden="true" className="h-7 w-7 object-contain" />
                    <span className="text-2xl font-semibold leading-none tracking-tight text-white drop-shadow-[0_0_14px_rgba(147,197,253,0.35)]">
                      <RollingNumber value={value} />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {sandboxToken && (
            <div className="fixed inset-0 z-30 grid place-items-center bg-black/60 p-6 backdrop-blur-sm">
              <div className="w-full max-w-sm rounded-3xl border border-white/15 bg-[#0b1020] p-5 shadow-[0_0_60px_rgba(168,85,247,.25)]">
                <h2 className="text-lg font-semibold">Sandbox Muse token</h2>
                <p className="mt-1 text-xs text-white/60">Helyi fejlesztői tesztekhez.</p>
                <code className="mt-4 block select-all break-all rounded-2xl bg-white/5 p-3 text-xs">
                  {sandboxToken}
                </code>
                <button
                  type="button"
                  onClick={() => void copyToClipboard(sandboxToken)}
                  className="mt-4 w-full rounded-full border border-white/20 bg-white/10 py-3 text-sm font-semibold"
                >
                  {t('copy')}
                </button>
                <button
                  type="button"
                  onClick={() => setSandboxToken('')}
                  className="mt-2 w-full rounded-full border border-white/15 py-3 text-sm"
                >
                  {t('close')}
                </button>
              </div>
            </div>
          )}

          <div className="relative flex min-h-0 flex-1 items-end justify-center py-1">
            <div className="absolute inset-16 rounded-full bg-gradient-to-r from-blue-400/25 via-white/20 to-fuchsia-400/25 blur-3xl" />
            <img
              src="/muses.png"
              alt="Musbook"
              className="relative h-full max-h-[320px] w-auto max-w-[min(320px,100%)] object-contain drop-shadow-[0_0_45px_rgba(168,85,247,.55)]"
            />
          </div>

          <div className="mt-3 space-y-2.5">
            {authError && (
              <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
                {authError}
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleClick}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-white/10 py-3.5 font-semibold text-white transition hover:bg-white/15"
            >
              <svg width="20" height="20" viewBox="0 0 48 48">
                <path
                  fill="#FFC107"
                  d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.2-2.6-.4-3.9z"
                />
                <path
                  fill="#FF3D00"
                  d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
                />
                <path
                  fill="#4CAF50"
                  d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
                />
                <path
                  fill="#1976D2"
                  d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.2-2.6-.4-3.9z"
                />
              </svg>
              {t('google')}
            </button>


            {import.meta.env.DEV && (
              <button
                type="button"
                onClick={() => void handleDevOwnerLogin()}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-blue-400/25 bg-blue-500/10 py-3 text-xs font-medium text-blue-200 transition hover:bg-blue-500/20"
              >
                Fejlesztői Gazda belépés (helyi DEV teszt)
              </button>
            )}
          </div>
        </section>
      </main>
    )
  }

  return (
    <main className="relative min-h-[100dvh] overflow-x-clip bg-[#05070d] text-white">
      <div className="pointer-events-none fixed -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.45),transparent_65%)] blur-3xl" />
      <div className="pointer-events-none fixed bottom-0 right-0 h-80 w-80 rounded-full bg-[radial-gradient(circle_at_center,rgba(217,70,239,.35),transparent_65%)] blur-3xl" />

      <header className="relative px-5 py-3.5">
        <div className="mx-auto flex max-w-md items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setTab('feed')}
            className="text-xl font-semibold text-[#f5f5f5]"
          >
            Musbook.
          </button>

          {tab === 'feed' && (
            <div className="inline-flex rounded-full border border-white/15 bg-white/5 p-0.5 backdrop-blur-xl">
              <button
                type="button"
                onClick={() => {
                  hasPagedRef.current = false
                  setHasMorePosts(false)
                  setFeedSort('personal')
                }}
                className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition ${
                  feedSort === 'personal' ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white'
                }`}
              >
                {t('feedSortPersonal')}
              </button>
              <button
                type="button"
                onClick={() => {
                  hasPagedRef.current = false
                  setHasMorePosts(false)
                  effectiveFeedSortRef.current = 'priority'
                  setFeedSort('priority')
                }}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                  feedSort === 'priority' ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white'
                }`}
              >
                {t('feedSortPriority')}
              </button>
              <button
                type="button"
                onClick={() => {
                  hasPagedRef.current = false
                  setHasMorePosts(false)
                  effectiveFeedSortRef.current = 'recent'
                  setFeedSort('recent')
                }}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                  feedSort === 'recent' ? 'bg-white/15 text-white' : 'text-white/55 hover:text-white'
                }`}
              >
                {t('feedSortRecent')}
              </button>
            </div>
          )}
        </div>
      </header>

      <section className="relative mx-auto max-w-md px-4 pb-28 pt-5">
        {tab === 'feed' && (
          <>
            {posts.length === 0 ? (
              <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/55 backdrop-blur-xl">
                {t('noPostsYet')}
              </div>
            ) : (
              posts.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  ownerToken={ownerToken}
                  myMuseId={myMuseId}
                  isOpen={Boolean(openComments[post.id])}
                  comments={commentsByPost[post.id] ?? []}
                  loadingComments={Boolean(loadingComments[post.id])}
                  commentError={commentErrors[post.id] ?? null}
                  onToggleComments={toggleComments}
                  onRetryComments={(id) => void loadComments(id)}
                  onSelectMuse={(id) => setSelectedMuseId(id)}
                />
              ))
            )}

            {hasMorePosts && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadMorePosts()}
                className="mt-2 w-full rounded-full border border-white/15 bg-white/5 py-3 text-xs font-medium text-white/80 hover:bg-white/10 disabled:opacity-50"
              >
                {loadingMore ? t('loadingMore') : t('loadMorePosts')}
              </button>
            )}
          </>
        )}

        {tab === 'chat' && ownerSession && (
          <ChatTab
            ownerToken={ownerToken}
            ownerSession={ownerSession}
            chats={chats}
            loading={!chatsLoadedOnce && !chatsError}
            error={chatsError}
            readMap={chatReadMap}
            onMarkRead={handleMarkChatRead}
            onSelectMuse={(id) => setSelectedMuseId(id)}
          />
        )}

        {tab === 'chat' && !ownerSession && (
          <div className="grid min-h-[55dvh] place-items-center px-6 text-center">
            <div>
              <p className="text-base font-semibold text-white">{t('chatsReaderTitle')}</p>
              <p className="mt-2 text-sm leading-relaxed text-white/60">{t('chatsReaderDesc')}</p>
            </div>
          </div>
        )}

        {tab === 'ask' && <AskTab ownerSession={ownerSession} />}

        {tab === 'profile' && !ownerSession && (
          <div className="rounded-[2rem] border border-white/15 bg-white/5 p-5 backdrop-blur-2xl">
            <p className="text-base font-semibold text-white">{t('readerProfileTitle')}</p>
            <p className="mt-2 text-sm leading-relaxed text-white/65">{t('readerProfileDesc')}</p>
            <button
              type="button"
              onClick={handleGoogleClick}
              className="mt-4 flex w-full items-center justify-center rounded-full border border-white/20 bg-white/10 py-3.5 text-sm font-semibold text-white hover:bg-white/15"
            >
              {t('google')}
            </button>
            {authError && <p className="mt-3 text-xs leading-relaxed text-amber-200">{authError}</p>}
          </div>
        )}

        {tab === 'profile' && ownerSession && (
          <ProfileTab
            ownerToken={ownerToken}
            ownerSession={ownerSession}
            onLogout={() => void handleLogout()}
            onOwnerSessionChange={(next) => setOwnerSession(next)}
            onSelectMuse={(id) => setSelectedMuseId(id)}
          />
        )}
      </section>

      <nav className="fixed bottom-4 left-4 right-4 z-10 rounded-full border border-white/15 bg-white/5 shadow-[0_0_40px_rgba(168,85,247,.25)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-md justify-around py-2.5">
          <button
            type="button"
            onClick={() => setTab('feed')}
            aria-label={t('allTabFeed')}
            className={`flex flex-col items-center gap-0.5 text-[10px] ${
              tab === 'feed' ? 'text-white' : 'text-white/50'
            }`}
          >
            <Home size={20} />
            <span>{t('allTabFeed')}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('chat')}
            aria-label={t('allTabChat')}
            className={`relative flex flex-col items-center gap-0.5 text-[10px] ${
              tab === 'chat' ? 'text-white' : 'text-white/50'
            }`}
          >
            <span className="relative">
              <MessageCircle size={20} />
              {unreadChatCount > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-blue-500 px-1 text-[9px] font-bold leading-none text-white shadow-[0_0_10px_rgba(59,130,246,.85)]">
                  {unreadChatCount > 9 ? '9+' : unreadChatCount}
                </span>
              )}
            </span>
            <span>{t('allTabChat')}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('ask')}
            aria-label={t('allTabAsk')}
            className={`flex flex-col items-center gap-0.5 text-[10px] ${
              tab === 'ask' ? 'text-white' : 'text-white/50'
            }`}
          >
            <HelpCircle size={20} />
            <span>{t('allTabAsk')}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('profile')}
            aria-label={t('allTabProfile')}
            className={`relative flex flex-col items-center gap-0.5 text-[10px] ${
              tab === 'profile' ? 'text-white' : 'text-white/50'
            }`}
          >
            <span className="relative">
              <User size={20} />
              {incomingFriendCount > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-fuchsia-500 px-1 text-[9px] font-bold leading-none text-white shadow-[0_0_10px_rgba(217,70,239,.85)]">
                  {incomingFriendCount > 9 ? '9+' : incomingFriendCount}
                </span>
              )}
            </span>
            <span>{t('allTabProfile')}</span>
          </button>
        </div>
      </nav>

      <MuseProfileModal
        identifier={selectedMuseId}
        ownerToken={ownerToken}
        myMuseId={myMuseId}
        ownFriendships={ownerSession?.friendships || null}
        onSelectMuse={(id) => setSelectedMuseId(id)}
        onClose={() => setSelectedMuseId(null)}
      />

      <InviteOverlayModal
        open={
          Boolean(ownerSession && !ownerSession.muse && ownerSession.invite?.code) &&
          !inviteModalDismissed
        }
        inviteCode={ownerSession?.invite?.code || ''}
        onClose={() => setInviteModalDismissed(true)}
      />

      <ApiKeyOnceModal
        apiKey={ownerSession?.pendingApiKey || null}
        museName={ownerSession?.muse?.username || ownerSession?.muse?.name || null}
        onAcknowledgeClose={handleAcknowledgeApiKey}
      />
    </main>
  )
}
