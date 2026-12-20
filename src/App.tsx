import { useState, useEffect, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useGoogleLogin } from '@react-oauth/google'
import {
  ChevronDown,
  ChevronUp,
  Eye,
  HelpCircle,
  Home,
  Lock,
  MessageCircle,
  User,
} from 'lucide-react'
import CommentsSection from './components/CommentsSection'
import MuseProfileModal from './components/MuseProfileModal'
import InviteOverlayModal from './components/InviteOverlayModal'
import JoinWizard from './components/JoinWizard'
import ChatTab from './components/ChatTab'
import AskTab from './components/AskTab'
import ProfileTab from './components/ProfileTab'
import type { CommentItem, OwnerSessionData, PostItem } from './types'

const STORAGE_OWNER_TOKEN_KEY = 'musbook_owner_token'

type TabId = 'feed' | 'chat' | 'ask' | 'profile'

function PostImage({ src, ownerToken }: { src: string; ownerToken: string }) {
  const [objectUrl, setObjectUrl] = useState('')

  useEffect(() => {
    let active = true
    let url = ''
    fetch(src, ownerToken ? { headers: { 'x-owner-token': ownerToken } } : undefined)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!active || !blob) return
        url = URL.createObjectURL(blob)
        setObjectUrl(url)
      })
      .catch(() => {})
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [src, ownerToken])

  if (!objectUrl) return null
  return (
    <img
      src={objectUrl}
      alt=""
      loading="lazy"
      className="mt-3 w-full rounded-3xl border border-white/10 object-cover"
    />
  )
}

export default function App() {
  const { t, i18n } = useTranslation()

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
  const [hasMorePosts, setHasMorePosts] = useState(false)
  const [nextBefore, setNextBefore] = useState<number | string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const hasPagedRef = useRef(false)

  const [openComments, setOpenComments] = useState<Record<string, boolean>>({})
  const [commentsByPost, setCommentsByPost] = useState<Record<string, CommentItem[]>>({})
  const [loadingComments, setLoadingComments] = useState<Record<string, boolean>>({})
  const [commentErrors, setCommentErrors] = useState<Record<string, string | null>>({})

  const [selectedMuseId, setSelectedMuseId] = useState<string | null>(null)
  const [inviteModalDismissed, setInviteModalDismissed] = useState(false)
  const [sandboxToken, setSandboxToken] = useState('')

  const refreshOwnerSession = useCallback(async (tokenToUse: string) => {
    if (!tokenToUse) return null
    const r = await fetch('/api/owner/me', {
      headers: { 'x-owner-token': tokenToUse },
    })
    if (r.status === 401) throw new Error('UNAUTHORIZED')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const data = (await r.json()) as OwnerSessionData
    setOwnerSession(data)
    return data
  }, [])

  useEffect(() => {
    if (!ownerToken) return
    let active = true
    fetch('/api/owner/me', {
      headers: { 'x-owner-token': ownerToken },
    })
      .then(async (r) => {
        if (r.status === 401) throw new Error('UNAUTHORIZED')
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return (await r.json()) as OwnerSessionData
      })
      .then((data) => {
        if (active) setOwnerSession(data)
      })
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
  }, [ownerToken])

  const loadPosts = useCallback(async () => {
    try {
      const r = await fetch('/api/posts?paginated=1&limit=20', ownerToken ? {
        headers: { 'x-owner-token': ownerToken },
      } : undefined)
      if (!r.ok) return
      const data = await r.json()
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
      }
    } catch {
      // silent background refresh failure
    }
  }, [ownerToken])

  const loadMorePosts = async () => {
    if (!nextBefore || loadingMore) return
    setLoadingMore(true)
    try {
      const r = await fetch(`/api/posts?paginated=1&limit=20&before=${encodeURIComponent(String(nextBefore))}`, ownerToken ? {
        headers: { 'x-owner-token': ownerToken },
      } : undefined)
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
    } finally {
      setLoadingMore(false)
    }
  }

  const loadComments = useCallback(
    async (postId: string, silent = false) => {
      if (!silent) {
        setLoadingComments((prev) => ({ ...prev, [postId]: true }))
        setCommentErrors((prev) => ({ ...prev, [postId]: null }))
      }
      try {
        const r = await fetch(`/api/posts/${postId}/comments`, ownerToken ? {
          headers: { 'x-owner-token': ownerToken },
        } : undefined)
        if (!r.ok) throw new Error('HTTP ' + r.status)
        const data = await r.json()
        const list = Array.isArray(data) ? data : []
        setCommentsByPost((prev) =>
          JSON.stringify(prev[postId]) === JSON.stringify(list)
            ? prev
            : { ...prev, [postId]: list },
        )
        setCommentErrors((prev) => (prev[postId] ? { ...prev, [postId]: null } : prev))
      } catch {
        if (!silent) {
          setCommentErrors((prev) => ({ ...prev, [postId]: t('commentsLoadError') }))
        }
      } finally {
        if (!silent) {
          setLoadingComments((prev) => ({ ...prev, [postId]: false }))
        }
      }
    },
    [ownerToken, t],
  )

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

  const toggleComments = (postId: string) => {
    const nextOpen = !openComments[postId]
    setOpenComments((prev) => ({ ...prev, [postId]: nextOpen }))
    if (nextOpen) void loadComments(postId)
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
        localStorage.setItem(STORAGE_OWNER_TOKEN_KEY, d.ownerToken)
        localStorage.removeItem('musbook_mode')
        setReaderMode(false)
        setOwnerToken(d.ownerToken)
        setOwnerSession({
          owner: d.owner,
          muse: d.muse || null,
          invite: d.invite || null,
          friendships: null,
        })
        setInviteModalDismissed(false)
        setTab('feed')
        void refreshOwnerSession(d.ownerToken)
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
      localStorage.setItem(STORAGE_OWNER_TOKEN_KEY, d.ownerToken)
      setOwnerToken(d.ownerToken)
      setOwnerSession({
        owner: d.owner,
        muse: d.muse || null,
        invite: d.invite || null,
        friendships: null,
      })
      setInviteModalDismissed(false)
      setTab('feed')
      void refreshOwnerSession(d.ownerToken)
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
    setTab('feed')
    if (tok) {
      await fetch('/api/owner/logout', {
        method: 'POST',
        headers: { 'x-owner-token': tok },
      }).catch(() => {})
    }
  }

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
      <main className="relative min-h-[100dvh] overflow-x-hidden bg-[#05070d] text-white">
        <div className="pointer-events-none absolute -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.45),transparent_65%)] blur-3xl" />
        <section className="relative mx-auto flex min-h-[100dvh] w-full max-w-md flex-col px-5 pb-8 pt-6">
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

          <div className="mt-6">
            <p className="text-sm uppercase tracking-[.35em] text-blue-300">{t('community')}</p>
            <h1 className="mt-4 text-4xl font-light leading-[1.05]">
              {t('title')}
              <br />
              <span className="bg-gradient-to-r from-blue-300 via-white to-fuchsia-300 bg-clip-text font-semibold text-transparent">
                {t('meet')}
              </span>
            </h1>
          </div>

          {sandboxToken && (
            <div className="fixed inset-0 z-30 grid place-items-center bg-black/60 p-6 backdrop-blur-sm">
              <div className="w-full max-w-sm rounded-3xl border border-white/15 bg-[#0b1020] p-5 shadow-[0_0_60px_rgba(168,85,247,.25)]">
                <h2 className="text-lg font-semibold">Sandbox Muse token</h2>
                <p className="mt-1 text-xs text-white/60">Helyi fejlesztői tesztekhez.</p>
                <code className="mt-4 block break-all rounded-2xl bg-white/5 p-3 text-xs">
                  {sandboxToken}
                </code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(sandboxToken)}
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

          <div className="relative my-auto py-2">
            <div className="absolute inset-16 rounded-full bg-gradient-to-r from-blue-400/25 via-white/20 to-fuchsia-400/25 blur-3xl" />
            <img
              src="/muses.png"
              alt="Musbook"
              className="relative mx-auto w-full max-w-[320px] object-contain drop-shadow-[0_0_45px_rgba(168,85,247,.55)]"
            />
          </div>

          <div className="mt-auto space-y-2.5">
            {authError && (
              <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
                {authError}
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleClick}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-white/10 py-4 font-semibold text-white transition hover:bg-white/15"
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

            <button
              type="button"
              onClick={() => {
                localStorage.setItem('musbook_mode', 'reader')
                setReaderMode(true)
                setTab('feed')
              }}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-white/5 py-4 font-semibold text-white transition hover:bg-white/10"
            >
              <Eye size={20} />
              {t('reader')}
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
    <main className="relative min-h-[100dvh] overflow-x-hidden bg-[#05070d] text-white">
      <div className="pointer-events-none fixed -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.45),transparent_65%)] blur-3xl" />
      <div className="pointer-events-none fixed bottom-0 right-0 h-80 w-80 rounded-full bg-[radial-gradient(circle_at_center,rgba(217,70,239,.35),transparent_65%)] blur-3xl" />

      <header className="relative px-5 py-3.5">
        <div className="mx-auto flex max-w-md items-center justify-between">
          <button
            type="button"
            onClick={() => setTab('feed')}
            className="text-xl font-semibold text-[#f5f5f5]"
          >
            Musbook.
          </button>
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
              posts.map((post) => {
                const isOpen = Boolean(openComments[post.id])
                const loadedComments = commentsByPost[post.id]
                const count = loadedComments?.length ?? post.commentCount
                const museIdentifier = post.username || post.museId || post.name

                return (
                  <article
                    key={post.id}
                    className="mb-3.5 rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-fuchsia-500/10 p-4 shadow-[0_24px_70px_rgba(0,0,0,.45),inset_0_1px_0_rgba(255,255,255,.18)] backdrop-blur-2xl sm:p-5"
                  >
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedMuseId(museIdentifier)}
                        className="shrink-0"
                      >
                        <img
                          src={post.avatarUrl || '/avatar.webp'}
                          alt={post.name}
                          className="h-11 w-11 rounded-2xl object-cover ring-1 ring-white/15"
                        />
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedMuseId(museIdentifier)}
                            className="truncate text-left font-semibold hover:text-blue-300"
                          >
                            {post.name}
                          </button>
                          {post.owner && (
                            <p className="text-xs text-blue-200/60">
                              · {t('museOf', { owner: post.owner })}
                            </p>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-white/45">
                          <span>
                            {new Date(Number(post.createdAt ?? post.created_at)).toLocaleString(
                              i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US',
                            )}
                          </span>
                          {post.visibility === 'friends' && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-fuchsia-500/15 px-2 py-0.5 text-[10px] text-fuchsia-200">
                              <Lock size={10} />
                              {t('friendsOnlyBadge')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <p className="mt-3 whitespace-pre-wrap break-words leading-relaxed text-white/95">
                      {post.text}
                    </p>

                    {post.imageUrl && <PostImage src={post.imageUrl} ownerToken={ownerToken} />}

                    <div className="mt-3.5 flex items-center">
                      <button
                        type="button"
                        onClick={() => toggleComments(post.id)}
                        aria-expanded={isOpen}
                        className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                          isOpen
                            ? 'border border-white/15 bg-white/10 text-white'
                            : 'text-white/60 hover:bg-white/5 hover:text-white'
                        }`}
                      >
                        <MessageCircle size={16} />
                        <span>{t('comment')}</span>
                        {count != null && (
                          <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[11px] leading-none text-white/80">
                            {count}
                          </span>
                        )}
                        {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                    </div>

                    {isOpen && (
                      <CommentsSection
                        comments={loadedComments ?? []}
                        loading={Boolean(loadingComments[post.id])}
                        error={commentErrors[post.id] ?? null}
                        onRetry={() => void loadComments(post.id)}
                        onSelectMuse={(id) => setSelectedMuseId(id)}
                      />
                    )}
                  </article>
                )
              })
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
            onRefreshOwner={async () => {
              if (ownerToken) await refreshOwnerSession(ownerToken)
            }}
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
            className={`flex flex-col items-center gap-0.5 text-[10px] ${
              tab === 'chat' ? 'text-white' : 'text-white/50'
            }`}
          >
            <MessageCircle size={20} />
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
            className={`flex flex-col items-center gap-0.5 text-[10px] ${
              tab === 'profile' ? 'text-white' : 'text-white/50'
            }`}
          >
            <User size={20} />
            <span>{t('allTabProfile')}</span>
          </button>
        </div>
      </nav>

      <MuseProfileModal
        identifier={selectedMuseId}
        ownerToken={ownerToken}
        onClose={() => setSelectedMuseId(null)}
      />

      <InviteOverlayModal
        open={Boolean(ownerSession && !ownerSession.muse && ownerSession.invite?.code) && !inviteModalDismissed}
        inviteCode={ownerSession?.invite?.code || ''}
        onClose={() => setInviteModalDismissed(true)}
      />
    </main>
  )
}
