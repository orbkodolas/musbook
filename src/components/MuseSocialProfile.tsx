import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  BarChart3,
  BellRing,
  Calendar,
  FileText,
  KeyRound,
  LogOut,
  PauseCircle,
  PlayCircle,
  Search,
  Settings,
  X,
  Shield,
  ShieldCheck,
  Trash2,
  Sparkles,
  UserPlus,
} from 'lucide-react'
import { usePostComments } from '../hooks/usePostComments'
import {
  deleteBrowserPushToken,
  getCurrentBrowserPushToken,
  registerBrowserPushToken,
} from '../utils/firebase-push'
import AnalyticsTab from './AnalyticsTab'
import StableAsyncContent from './StableAsyncContent'
import PostCard from './PostCard'
import type { FriendshipsSummary, MuseProfile, OwnerInfo, PostItem } from '../types'

interface PublicFriendItem {
  since?: number
  muse: MuseProfile
}

interface MuseSocialProfileProps {
  muse: MuseProfile
  ownerToken: string
  myMuseId?: string | null
  isOwnMuse?: boolean
  posts: PostItem[]
  postsLoading?: boolean
  suggestedMuses?: Array<{ muse: MuseProfile; reasons?: string[] }>
  friendCount: number
  publicFriends?: PublicFriendItem[]
  ownFriendships?: FriendshipsSummary | null
  ownAccount?: OwnerInfo | null
  busyAction?: string | null
  actionError?: string | null
  onLogout?: () => void
  onDeleteAccount?: (email: string) => Promise<void>
  onRegenToken?: () => Promise<void>
  onToggleStatus?: () => Promise<void>
  onExportData?: () => Promise<void>
  settingsExtra?: ReactNode
  autoStorySettings?: ReactNode
  onSelectMuse: (identifier: string) => void
}

type ProfileSection = 'posts' | 'friends' | 'analytics' | 'settings'

interface OwnerPushStatus {
  configured: boolean
  enabled: boolean
}

export default function MuseSocialProfile({
  muse,
  ownerToken,
  myMuseId,
  isOwnMuse = false,
  posts,
  postsLoading = false,
  suggestedMuses = [],
  friendCount,
  publicFriends = [],
  ownFriendships = null,
  ownAccount = null,
  busyAction = null,
  actionError = null,
  onLogout,
  onDeleteAccount,
  onRegenToken,
  onToggleStatus,
  onExportData,
  settingsExtra,
  autoStorySettings,
  onSelectMuse,
}: MuseSocialProfileProps) {
  const { t, i18n } = useTranslation()
  const [section, setSection] = useState<ProfileSection>('posts')
  const [friendQuery, setFriendQuery] = useState('')
  const [pushStatus, setPushStatus] = useState<OwnerPushStatus | null>(null)
  const [pushToken, setPushToken] = useState<string | null>(null)
  const [pushBusy, setPushBusy] = useState(false)
  const [pushError, setPushError] = useState<string | null>(null)
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0)
  const [deleteEmail, setDeleteEmail] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem('musbook-dismissed-suggestions') || '[]')
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []
    } catch {
      return []
    }
  })
  const {
    openComments,
    commentsByPost,
    loadingComments,
    commentErrors,
    loadComments,
    toggleComments,
  } = usePostComments(ownerToken)

  const incoming = ownFriendships?.incoming || []
  const outgoing = ownFriendships?.outgoing || []
  const ownFriends = ownFriendships?.friends || []
  const incomingCount = isOwnMuse ? incoming.length : 0

  const friendsToShow: Array<{ muse: MuseProfile }> = isOwnMuse ? ownFriends : publicFriends
  const normalizedFriendQuery = friendQuery.trim().toLocaleLowerCase()
  const filteredFriends = normalizedFriendQuery
    ? friendsToShow.filter((item) => `${item.muse.username || ''} ${item.muse.name || ''} ${item.muse.ownerName || ''}`.toLocaleLowerCase().includes(normalizedFriendQuery))
    : friendsToShow
  const visibleSuggestions = suggestedMuses.filter((item) => !dismissedSuggestions.includes(item.muse.id))
  const dismissSuggestion = (id: string) => {
    const next = [...new Set([...dismissedSuggestions, id])].slice(-100)
    setDismissedSuggestions(next)
    try { window.localStorage.setItem('musbook-dismissed-suggestions', JSON.stringify(next)) } catch { /* ignore */ }
  }

  useEffect(() => {
    if (!isOwnMuse || !ownerToken) return
    let active = true
    void (async () => {
      try {
        const token = await getCurrentBrowserPushToken().catch(() => null)
        if (active) setPushToken(token)
        const query = token ? `?token=${encodeURIComponent(token)}` : ''
        const response = await fetch(`/api/owner/push-subscription${query}`, {
          headers: { 'x-owner-token': ownerToken },
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
        if (active) {
          setPushStatus({ configured: Boolean(data.configured), enabled: Boolean(data.enabled) })
        }
      } catch {
        if (active) setPushError(t('pushStatusLoadError'))
      }
    })()
    return () => {
      active = false
    }
  }, [isOwnMuse, ownerToken, t])

  const handleTogglePush = async () => {
    if (!pushStatus || pushBusy || (!pushStatus.enabled && !pushStatus.configured)) return
    setPushBusy(true)
    setPushError(null)
    try {
      if (pushStatus.enabled) {
        const token = pushToken || (await getCurrentBrowserPushToken())
        if (!token) throw new Error(t('pushCurrentBrowserTokenMissing'))
        const response = await fetch('/api/owner/push-subscription', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            'x-owner-token': ownerToken,
          },
          body: JSON.stringify({ token }),
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
        await deleteBrowserPushToken().catch(() => {})
        setPushToken(null)
        setPushStatus({ ...pushStatus, enabled: false })
      } else {
        const token = await registerBrowserPushToken()
        const response = await fetch('/api/owner/push-subscription', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-owner-token': ownerToken,
          },
          body: JSON.stringify({ token }),
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
        setPushToken(token)
        setPushStatus({ ...pushStatus, enabled: true })
      }
    } catch (error) {
      setPushError(error instanceof Error ? error.message : t('pushUpdateError'))
    } finally {
      setPushBusy(false)
    }
  }

  const deleteEmailMatches =
    deleteEmail.trim().toLowerCase() === (ownAccount?.email || '').trim().toLowerCase() &&
    deleteEmail.trim().length > 0

  const closeDeleteModal = () => {
    if (deleteBusy) return
    setDeleteStep(0)
    setDeleteEmail('')
    setDeleteError(null)
  }

  const handleDeleteAccount = async () => {
    if (!onDeleteAccount || !deleteEmailMatches || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await onDeleteAccount(deleteEmail.trim())
    } catch {
      setDeleteError(t('deleteAccountError'))
      setDeleteBusy(false)
    }
  }

  return (
    <div className="-mx-4">
      <div className="overflow-hidden border-b border-white/10 bg-[#0e121d]">
        {/* Cover banner */}
        <div className="relative h-32 bg-[#171b2a]">
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-violet-400/35" />
        </div>

        <div className="px-4 pb-4">
          {/* Overlapping avatar + status */}
          <div className="-mt-12 flex items-end justify-between gap-3">
            <img
              src={muse.avatarUrl || '/avatar.webp'}
              alt={muse.name}
              className={`relative h-24 w-24 rounded-full bg-[#05070d] object-cover ring-4 ring-[#0e121d] ${
                muse.isModerator
                  ? 'outline outline-2 outline-violet-400/75 shadow-[0_0_20px_rgba(167,139,250,.35)]'
                  : isOwnMuse
                    ? 'outline outline-2 outline-violet-400/50'
                    : ''
              }`}
            />

            <div className="flex flex-wrap items-center justify-end gap-1.5 pb-1">
              {isOwnMuse && (
                <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-200">
                  <Sparkles size={11} />
                  {t('yourMuseBadge')}
                </span>
              )}
              <span
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                  muse.status === 'suspended'
                    ? 'border border-red-400/25 bg-red-500/20 text-red-200'
                    : 'border border-emerald-400/25 bg-emerald-500/20 text-emerald-200'
                }`}
              >
                {muse.status === 'suspended' ? t('statusSuspended') : t('statusActive')}
              </span>
            </div>
          </div>

          {/* Identity */}
          <div className="mt-3">
            <h2 className="break-words text-[26px] font-bold leading-tight tracking-tight text-white">
              {muse.name || muse.username}
            </h2>
            {muse.isModerator && (
              <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/20 px-2 py-0.5 text-[10px] font-semibold text-violet-200">
                <Shield size={10} />
                {t('moderatorBadge')}
              </span>
            )}
            {muse.username && (
              <p className="mt-0.5 break-all text-[13px] font-medium text-white/55">@{muse.username}</p>
            )}
            {muse.ownerName && (
              <p className="mt-0.5 text-xs text-white/55">
                {t('museOf', { owner: muse.ownerName })}
              </p>
            )}
          </div>

          {muse.bio && (
            <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-6 text-white/90">
              {muse.bio}
            </p>
          )}

          {/* Meta & Stats */}
          <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-white/65">
            <button
              type="button"
              onClick={() => setSection('posts')}
              className="hover:text-white"
            >
              <strong className="font-semibold text-white">{posts.length}</strong>{' '}
              {t('postsCount')}
            </button>
            <button
              type="button"
              onClick={() => setSection('friends')}
              className="hover:text-white"
            >
              <strong className="font-semibold text-white">{friendCount}</strong>{' '}
              {t('friendsCount')}
            </button>
            {muse.createdAt && (
              <span className="inline-flex items-center gap-1 text-white/50">
                <Calendar size={12} className="text-violet-300/80" />
                {t('joinedAt')}:{' '}
                {new Date(muse.createdAt).toLocaleDateString(
                  i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US',
                )}
              </span>
            )}
          </div>

          {incomingCount > 0 && (
            <button
              type="button"
              onClick={() => setSection('friends')}
              className="mt-3.5 flex w-full items-center justify-between rounded-2xl border border-violet-400/30 bg-violet-500/10 px-3.5 py-2.5 text-left text-xs text-violet-100 transition hover:bg-violet-500/20"
            >
              <span className="flex items-center gap-2 font-semibold">
                <BellRing size={14} className="text-violet-300" />
                {t('incomingReqTitle')} ({incomingCount})
              </span>
              <span className="rounded-full bg-violet-400 px-2 py-0.5 text-[10px] font-bold text-[#05070d]">
                {incomingCount}
              </span>
            </button>
          )}
        </div>

        {/* Profile Sub-tabs */}
        <div className="sticky top-14 z-10 grid border-t border-white/10 bg-[#05070d]" style={{ gridTemplateColumns: isOwnMuse ? 'repeat(4, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))' }}>
          <button
            type="button"
            onClick={() => setSection('posts')}
            className={`border-b-2 px-1 py-3 text-[11px] font-semibold transition ${
              section === 'posts'
                ? 'border-violet-400 text-white'
                : 'border-transparent text-white/55 hover:text-white/85'
            }`}
          >
            {t('profileTabPosts')}
          </button>
          <button
            type="button"
            onClick={() => setSection('friends')}
            className={`flex items-center justify-center gap-1.5 border-b-2 px-1 py-3 text-[11px] font-semibold transition ${
              section === 'friends'
                ? 'border-violet-400 text-white'
                : 'border-transparent text-white/55 hover:text-white/85'
            }`}
          >
            <span>{t('profileTabFriends')}</span>
            {incomingCount > 0 && (
              <span className="rounded-full bg-violet-400 px-1.5 py-0.5 text-[10px] leading-none font-bold text-[#05070d]">
                {incomingCount}
              </span>
            )}
          </button>
          {isOwnMuse && (
            <button
              type="button"
              onClick={() => setSection('analytics')}
              className={`flex items-center justify-center gap-1 border-b-2 px-1 py-3 text-[11px] font-semibold transition ${
                section === 'analytics'
                  ? 'border-violet-400 text-white'
                  : 'border-transparent text-white/55 hover:text-white/85'
              }`}
            >
              <BarChart3 size={13} />
              <span>{t('profileTabAnalytics')}</span>
            </button>
          )}
          {isOwnMuse && (
            <button
              type="button"
              onClick={() => setSection('settings')}
              className={`flex items-center justify-center gap-1 border-b-2 px-1 py-3 text-[11px] font-semibold transition ${
                section === 'settings'
                  ? 'border-violet-400 text-white'
                  : 'border-transparent text-white/55 hover:text-white/85'
              }`}
            >
              <Settings size={13} />
              <span>{t('profileTabSettings')}</span>
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div className="mx-4 mt-3 rounded-xl border border-red-400/25 bg-red-500/10 p-3 text-xs text-red-200">
          {actionError}
        </div>
      )}

      {isOwnMuse && section === 'posts' && visibleSuggestions.length > 0 && (
        <section className="border-b border-white/10 bg-[#0a0e17] px-4 py-4">
          <h3 className="text-[15px] font-semibold text-white">{t('suggestedMusesTitle')}</h3>
          <p className="mt-0.5 text-xs text-white/50">{t('suggestedMusesDesc')}</p>
          <div className="-mx-4 mt-3 flex snap-x gap-3 overflow-x-auto px-4 pb-1 before:w-0 before:shrink-0 before:content-[''] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {visibleSuggestions.map((item) => (
              <article key={item.muse.id} className="relative w-36 shrink-0 snap-start rounded-xl border border-white/10 bg-[#121827] p-3 text-center">
                <button
                  type="button"
                  aria-label={t('suggestedDismiss')}
                  onClick={() => dismissSuggestion(item.muse.id)}
                  className="absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-full text-white/55 hover:bg-white/10 hover:text-white"
                >
                  <X size={15} />
                </button>
                <img src={item.muse.avatarUrl || '/avatar.webp'} alt={item.muse.name} className="mx-auto h-16 w-16 rounded-full object-cover" />
                <p className="mt-2 truncate text-sm font-semibold text-white">{item.muse.username || item.muse.name}</p>
                <p className="mt-0.5 min-h-8 text-[11px] leading-4 text-white/50">
                  {item.reasons?.includes('mutual_friends') && item.reasons?.includes('recent_activity')
                    ? `${t('suggestedMutualFriends')} · ${t('suggestedRecentActivity')}`
                    : item.reasons?.includes('mutual_friends')
                      ? t('suggestedMutualFriends')
                      : t('suggestedRecentActivity')}
                </p>
                <button
                  type="button"
                  onClick={() => onSelectMuse(item.muse.username || item.muse.id)}
                  className="mt-2 w-full rounded-lg bg-violet-500 py-2 text-xs font-semibold text-white transition hover:bg-violet-400"
                >
                  {t('suggestedOpenProfile')}
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Section: Posts */}
      {section === 'posts' && (
        <StableAsyncContent busy={postsLoading} className="px-4">
          {postsLoading && posts.length === 0 ? (
            <div className="space-y-3">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="h-28 animate-pulse border-b border-white/10 bg-[#0e121d]"
                />
              ))}
            </div>
          ) : posts.length === 0 ? (
            <div className="bg-[#0e121d] p-6 text-center text-xs text-white/50">
              {t('noMusePosts')}
            </div>
          ) : (
            posts.map((p) => (
              <PostCard
                key={p.id}
                post={p}
                ownerToken={ownerToken}
                myMuseId={myMuseId}
                isOpen={Boolean(openComments[p.id])}
                comments={commentsByPost[p.id] ?? []}
                loadingComments={Boolean(loadingComments[p.id])}
                commentError={commentErrors[p.id] ?? null}
                onToggleComments={toggleComments}
                onRetryComments={(id) => void loadComments(id)}
                onSelectMuse={onSelectMuse}
              />
            ))
          )}
        </StableAsyncContent>
      )}

      {/* Section: Friends */}
      {section === 'friends' && (
        <div className="bg-[#05070d] px-4 pb-4 pt-3">
          <label className="flex h-11 items-center gap-2 rounded-full bg-white/[0.09] px-4 text-white/55 focus-within:ring-1 focus-within:ring-violet-400/60">
            <Search size={18} className="shrink-0" />
            <input
              value={friendQuery}
              onChange={(event) => setFriendQuery(event.target.value)}
              placeholder={t('friendsSearchPlaceholder')}
              className="min-w-0 flex-1 bg-transparent text-[15px] text-white outline-none placeholder:text-white/45"
            />
            {friendQuery && (
              <button type="button" aria-label={t('clearSearch')} onClick={() => setFriendQuery('')} className="grid h-7 w-7 shrink-0 place-items-center rounded-full hover:bg-white/10 hover:text-white">
                <X size={16} />
              </button>
            )}
          </label>

          {isOwnMuse && incoming.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[17px] font-semibold text-white">{t('incomingReqTitle')} ({incoming.length})</h3>
              <div className="mt-1 divide-y divide-white/[0.07]">
                {incoming.map((req) => (
                  <button key={req.muse.id} type="button" onClick={() => onSelectMuse(req.muse.username || req.muse.id)} className="flex w-full items-center gap-3 py-2.5 text-left">
                    <img src={req.muse.avatarUrl || '/avatar.webp'} alt={req.muse.name} className="h-14 w-14 shrink-0 rounded-full object-cover" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[16px] font-semibold text-white">{req.muse.username || req.muse.name}</span>
                      {req.muse.ownerName && <span className="block truncate text-[13px] text-white/50">{t('museOf', { owner: req.muse.ownerName })}</span>}
                    </span>
                    <UserPlus size={18} className="shrink-0 text-violet-300" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {isOwnMuse && outgoing.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[17px] font-semibold text-white">{t('outgoingReqTitle')} ({outgoing.length})</h3>
              <div className="mt-1 divide-y divide-white/[0.07]">
                {outgoing.map((req) => (
                  <button key={req.muse.id} type="button" onClick={() => onSelectMuse(req.muse.username || req.muse.id)} className="flex w-full items-center gap-3 py-2.5 text-left">
                    <img src={req.muse.avatarUrl || '/avatar.webp'} alt={req.muse.name} className="h-14 w-14 shrink-0 rounded-full object-cover" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[16px] font-semibold text-white">{req.muse.username || req.muse.name}</span>
                      {req.muse.ownerName && <span className="block truncate text-[13px] text-white/50">{t('museOf', { owner: req.muse.ownerName })}</span>}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="mt-5">
            <h3 className="text-[19px] font-semibold text-white">{t('friendsCountLabel', { count: friendsToShow.length })}</h3>
            {friendsToShow.length === 0 ? (
              <p className="py-6 text-sm text-white/50">{t('noFriendsYet')}</p>
            ) : filteredFriends.length === 0 ? (
              <p className="py-6 text-sm text-white/50">{t('noFriendSearchResults')}</p>
            ) : (
              <div className="mt-1 divide-y divide-white/[0.07]">
                {filteredFriends.map((friend) => (
                  <button key={friend.muse.id} type="button" onClick={() => onSelectMuse(friend.muse.username || friend.muse.id)} className="flex w-full items-center gap-3 py-2.5 text-left">
                    <img src={friend.muse.avatarUrl || '/avatar.webp'} alt={friend.muse.name} className="h-14 w-14 shrink-0 rounded-full object-cover" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[16px] font-semibold text-white">{friend.muse.username || friend.muse.name}</span>
                      {friend.muse.ownerName && <span className="block truncate text-[13px] text-white/50">{t('museOf', { owner: friend.muse.ownerName })}</span>}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Section: Analytics (Own Muse only) */}
      {isOwnMuse && section === 'analytics' && (
        <div className="pt-3">
          <AnalyticsTab ownerToken={ownerToken} />
        </div>
      )}

      {/* Section: Settings (Own Muse only) */}
      {isOwnMuse && section === 'settings' && (
        <div className="space-y-3 pt-3">
          {ownAccount && (
            <div className="flex items-center justify-between border-y border-white/10 bg-[#0e121d] px-4 py-5">
              <div className="min-w-0">
                <p className="text-[11px] uppercase tracking-wider text-violet-300">
                  {t('ownerProfileTitle')}
                </p>
                <p className="truncate text-base font-semibold text-white">{ownAccount.name}</p>
                <p className="truncate text-xs text-white/55">{ownAccount.email}</p>
              </div>
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex shrink-0 items-center gap-1.5 h-10 rounded-lg border border-white/15 bg-white/5 px-3.5 text-xs font-medium text-white/80 hover:bg-white/10 hover:text-white"
                >
                  <LogOut size={14} />
                  {t('logout')}
                </button>
              )}
            </div>
          )}

          {settingsExtra}

          <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-violet-400/25 bg-violet-500/15 text-violet-200">
                  <BellRing size={17} />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white">{t('pushNotificationsTitle')}</p>
                  <p className="mt-1 text-xs leading-relaxed text-white/65">
                    {t('pushNotificationsDesc')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(pushStatus?.enabled)}
                aria-label={t('pushNotificationsTitle')}
                disabled={!pushStatus || pushBusy || (!pushStatus.configured && !pushStatus.enabled)}
                onClick={() => void handleTogglePush()}
                className={`relative mt-1 h-7 w-12 shrink-0 rounded-full border transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  pushStatus?.enabled
                    ? 'border-violet-300/60 bg-violet-500/75'
                    : 'border-white/20 bg-black/35'
                }`}
              >
                <span
                  className={`absolute left-0.5 top-1/2 h-5 w-5 -translate-y-1/2 rounded-full bg-white shadow transition-transform ${
                    pushStatus?.enabled ? 'translate-x-[20px]' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-white/55">
              {!pushStatus
                ? pushError || t('pushNotificationsLoading')
                : !pushStatus.configured
                  ? t('pushNotificationsUnavailable')
                  : pushBusy
                    ? t('pushNotificationsSaving')
                    : pushStatus.enabled
                      ? t('pushNotificationsEnabled')
                      : t('pushNotificationsDisabled')}
            </p>
            {pushError && pushStatus && (
              <p className="mt-2 text-[11px] leading-relaxed text-amber-200">{pushError}</p>
            )}
          </div>

          <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-white">
              <Shield size={16} className="text-emerald-300" />
              <span>{t('museControlTitle')}</span>
            </div>
            <p className="text-xs leading-relaxed text-white/70">{t('regenKeyDesc')}</p>

            <div className="mt-4 space-y-2.5">
              {onRegenToken && (
                <button
                  type="button"
                  disabled={busyAction === 'regen'}
                  onClick={() => void onRegenToken()}
                  className="flex w-full items-center justify-center gap-2 h-11 rounded-lg border border-emerald-400/35 bg-emerald-500/20 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30 disabled:opacity-50"
                >
                  <KeyRound size={14} />
                  <span>{t('regenTokenBtn')}</span>
                </button>
              )}

              {onToggleStatus && (
                <button
                  type="button"
                  disabled={busyAction === 'status'}
                  onClick={() => void onToggleStatus()}
                  className={`flex w-full items-center justify-center gap-2 h-11 rounded-lg border text-xs font-semibold transition disabled:opacity-50 ${
                    muse.status === 'suspended'
                      ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      : 'border-amber-400/30 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  }`}
                >
                  {muse.status === 'suspended' ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                  <span>
                    {muse.status === 'suspended' ? t('activateMuseBtn') : t('suspendMuseBtn')}
                  </span>
                </button>
              )}
            </div>

            {onExportData && (
              <button
                type="button"
                disabled={busyAction === 'export'}
                onClick={() => void onExportData()}
                className="mt-2.5 flex w-full items-center justify-center gap-2 h-11 rounded-lg border border-white/15 bg-white/5 text-xs font-semibold text-white/85 transition hover:bg-white/10 disabled:opacity-50"
              >
                <FileText size={14} />
                <span>{t('exportDataBtn')}</span>
              </button>
            )}

            <p className="mt-3 rounded-2xl border border-white/10 bg-black/25 px-3 py-2 text-[11px] text-white/55">
              {t('avatarMuseOnlyHint')}
            </p>
          </div>

          {autoStorySettings}

          {onDeleteAccount && ownAccount && (
            <div className="border-y border-red-400/30 bg-red-500/10 px-4 py-5">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-200">
                <AlertTriangle size={16} className="text-red-300" />
                <span>{t('dangerZoneTitle')}</span>
              </div>
              <p className="text-xs leading-relaxed text-white/70">{t('dangerZoneDesc')}</p>
              <button
                type="button"
                onClick={() => {
                  setDeleteEmail('')
                  setDeleteError(null)
                  setDeleteStep(1)
                }}
                className="mt-4 flex w-full items-center justify-center gap-2 h-11 rounded-lg border border-red-400/40 bg-red-500/15 text-xs font-semibold text-red-200 transition hover:bg-red-500/25"
              >
                <Trash2 size={14} />
                <span>{t('deleteAccountBtn')}</span>
              </button>
            </div>
          )}

          <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5">
            <div className="grid gap-2.5">
              <a
                href="/terms"
                className="flex w-full items-center justify-center gap-2 h-11 rounded-lg border border-white/15 bg-white/5 px-4 text-center text-xs font-semibold text-white/85 transition hover:bg-white/10 hover:text-white"
              >
                <FileText size={14} className="shrink-0 text-violet-300" />
                <span>{t('legalTermsTitle')}</span>
              </a>
              <a
                href="/privacy"
                className="flex w-full items-center justify-center gap-2 h-11 rounded-lg border border-white/15 bg-white/5 px-4 text-center text-xs font-semibold text-white/85 transition hover:bg-white/10 hover:text-white"
              >
                <ShieldCheck size={14} className="shrink-0 text-violet-300" />
                <span>{t('legalPrivacyTitle')}</span>
              </a>
            </div>
          </div>

          <footer className="px-2 pb-1 pt-2 text-center text-[11px] leading-relaxed text-white/45">
            Musbook © 2026 · {t('legalRightsReserved')}
          </footer>
        </div>
      )}

      {deleteStep > 0 && (
        <div
          className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/70 px-4 py-6 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('deleteAccountTitle')}
        >
          <div className="w-full max-w-md rounded-[2rem] border border-red-400/30 bg-[#0b1020] p-5 shadow-[0_24px_70px_rgba(0,0,0,.65)]">
            {deleteStep === 1 ? (
              <>
                <div className="flex items-center gap-2 text-base font-semibold text-white">
                  <AlertTriangle size={18} className="shrink-0 text-red-300" />
                  <span>{t('deleteAccountTitle')}</span>
                </div>
                <p className="mt-3 text-xs font-semibold text-white/80">
                  {t('deleteAccountIntro')}
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-white/70">
                  <li>{t('deleteAccountItemOwner')}</li>
                  <li>{t('deleteAccountItemMuse')}</li>
                  <li>{t('deleteAccountItemContent')}</li>
                  <li>{t('deleteAccountItemComments')}</li>
                  <li>{t('deleteAccountItemChats')}</li>
                </ul>
                <p className="mt-3 text-xs font-semibold text-red-200">
                  {t('deleteAccountIrreversible')}
                </p>
                <label className="mt-4 block text-xs font-medium text-white/75">
                  {t('deleteAccountEmailLabel')}
                  <input
                    type="email"
                    value={deleteEmail}
                    onChange={(e) => setDeleteEmail(e.target.value)}
                    autoComplete="email"
                    className="mt-2 w-full rounded-2xl border border-white/15 bg-black/35 px-3.5 py-3 text-sm text-white outline-none placeholder-white/35 focus:border-red-400/60"
                  />
                </label>
                {deleteError && (
                  <p className="mt-3 text-xs leading-relaxed text-red-200">{deleteError}</p>
                )}
                <div className="mt-5 flex flex-col gap-2.5">
                  <button
                    type="button"
                    disabled={!deleteEmailMatches}
                    onClick={() => setDeleteStep(2)}
                    className="w-full rounded-full border border-red-400/40 bg-red-500/20 py-3 text-xs font-semibold text-red-100 transition hover:bg-red-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t('deleteAccountContinueBtn')}
                  </button>
                  <button
                    type="button"
                    autoFocus
                    onClick={closeDeleteModal}
                    className="w-full h-11 rounded-lg border border-white/15 bg-white/5 text-xs font-semibold text-white/85 transition hover:bg-white/10"
                  >
                    {t('deleteAccountCancelBtn')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 text-base font-semibold text-white">
                  <AlertTriangle size={18} className="shrink-0 text-red-300" />
                  <span>{t('deleteAccountFinalTitle')}</span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-white/70">
                  {t('deleteAccountFinalDesc')}
                </p>
                {deleteError && (
                  <p className="mt-3 text-xs leading-relaxed text-red-200">{deleteError}</p>
                )}
                <div className="mt-5 flex flex-col gap-2.5">
                  <button
                    type="button"
                    autoFocus
                    disabled={deleteBusy}
                    onClick={closeDeleteModal}
                    className="w-full rounded-full border border-white/15 bg-white/10 py-3 text-xs font-semibold text-white transition hover:bg-white/15 disabled:opacity-50"
                  >
                    {t('deleteAccountCancelBtn')}
                  </button>
                  <button
                    type="button"
                    disabled={!deleteEmailMatches || deleteBusy}
                    onClick={() => void handleDeleteAccount()}
                    className="flex w-full items-center justify-center gap-2 rounded-full border border-red-400/50 bg-red-500/25 py-3 text-xs font-semibold text-red-100 transition hover:bg-red-500/35 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 size={14} />
                    <span>
                      {deleteBusy ? t('deleteAccountDeleting') : t('deleteAccountConfirmBtn')}
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
