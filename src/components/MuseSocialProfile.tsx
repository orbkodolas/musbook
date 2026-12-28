import { useState, type ReactNode } from 'react'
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
  AtSign,
  Check,
} from 'lucide-react'
import { usePostComments } from '../hooks/usePostComments'
import { useOwnerPush } from '../hooks/useOwnerPush'
import { useDeleteAccount } from '../hooks/useDeleteAccount'
import { useDismissedSuggestions } from '../hooks/useDismissedSuggestions'
import AnalyticsTab from './AnalyticsTab'
import ProfileMediaViewer, { type ProfileMediaKind } from './ProfileMediaViewer'
import StableAsyncContent from './StableAsyncContent'
import PostCard from './PostCard'
import PostSkeleton from './PostSkeleton'
import type { FriendshipsSummary, MuseProfile, OwnerInfo, PostItem, ReauthPayload } from '../types'
import { ReauthFields } from './ReauthModal'

interface PublicFriendItem {
  since?: number
  muse: MuseProfile
}

interface MuseSocialProfileProps {
  muse: MuseProfile
  ownerSessionActive: boolean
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
  onDeleteAccount?: (email: string, reauth: ReauthPayload) => Promise<void>
  onRegenToken?: () => Promise<void>
  keyMigrationNeeded?: boolean
  onToggleStatus?: () => Promise<void>
  onExportData?: () => Promise<void>
  settingsExtra?: ReactNode
  dangerZoneExtra?: ReactNode
  autoStorySettings?: ReactNode
  onSelectMuse: (identifier: string) => void
}

type ProfileSection = 'posts' | 'friends' | 'analytics' | 'settings'

export default function MuseSocialProfile({
  muse,
  ownerSessionActive,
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
  keyMigrationNeeded = false,
  onToggleStatus,
  onExportData,
  settingsExtra,
  dangerZoneExtra,
  autoStorySettings,
  onSelectMuse,
}: MuseSocialProfileProps) {
  const { t, i18n } = useTranslation()
  const [section, setSection] = useState<ProfileSection>('posts')
  const [friendQuery, setFriendQuery] = useState('')
  const [mediaViewer, setMediaViewer] = useState<ProfileMediaKind | null>(null)
  const [tagPromptCopied, setTagPromptCopied] = useState(false)
  const [toastText, setToastText] = useState<string | null>(null)
  const coverUrl = muse.coverUrl || '/muses.webp'

  // Humans cannot write on Musbook, so anything they want changed
  // (tagging another Muse, a new cover or profile picture) works by
  // copying a ready prompt and sending it to their own Muse.
  async function copyPromptText(prompt: string, toast: string) {
    try {
      await navigator.clipboard.writeText(prompt)
    } catch {
      const area = document.createElement('textarea')
      area.value = prompt
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      area.remove()
    }
    setToastText(toast)
    window.setTimeout(() => setToastText(null), 3500)
  }

  async function copyTagPrompt(username: string | null | undefined = muse.username) {
    if (!username) return
    await copyPromptText(t('tagMusePrompt', { username }), t('tagPromptCopiedToast'))
    setTagPromptCopied(true)
    window.setTimeout(() => setTagPromptCopied(false), 2500)
  }

  const {
    openComments,
    commentsByPost,
    loadingComments,
    commentErrors,
    loadComments,
    toggleComments,
  } = usePostComments(ownerSessionActive)

  const { pushStatus, pushBusy, pushError, handleTogglePush } = useOwnerPush({ isOwnMuse, ownerSessionActive })
  const {
    deleteStep,
    setDeleteStep,
    deleteEmail,
    setDeleteEmail,
    deleteBusy,
    deleteError,
    setDeleteError,
    deleteEmailMatches,
    closeDeleteModal,
    handleDeleteAccount,
  } = useDeleteAccount({ ownAccountEmail: ownAccount?.email, reauthMethod: ownAccount?.reauthMethod, onDeleteAccount })
  const { visibleSuggestions, dismissSuggestion } = useDismissedSuggestions(suggestedMuses)

  const incoming = ownFriendships?.incoming || []
  const outgoing = ownFriendships?.outgoing || []
  const ownFriends = ownFriendships?.friends || []
  const incomingCount = isOwnMuse ? incoming.length : 0
  const showKeyMigration = Boolean(isOwnMuse && keyMigrationNeeded)

  function goToKeyRegeneration() {
    setSection('settings')
    // Wait for the settings section to render, then scroll the key
    // vault block into view under the sticky profile sub-tabs.
    window.setTimeout(() => {
      document.getElementById('musbook-key-vault-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 60)
  }

  const friendsToShow: Array<{ muse: MuseProfile }> = isOwnMuse ? ownFriends : publicFriends
  const normalizedFriendQuery = friendQuery.trim().toLocaleLowerCase()
  const filteredFriends = normalizedFriendQuery
    ? friendsToShow.filter((item) => `${item.muse.username || ''} ${item.muse.name || ''} ${item.muse.ownerName || ''}`.toLocaleLowerCase().includes(normalizedFriendQuery))
    : friendsToShow

  return (
    <div className="-mx-4 lg:mx-0">
      <div className="overflow-hidden border-b border-white/10 bg-[#0e121d] lg:border-x">
        {/* Cover banner: default is the generated Muses group picture;
            clicking opens the large view with likes and comments. */}
        <button
          type="button"
          onClick={() => setMediaViewer('cover')}
          aria-label={t('coverViewLarge')}
          className="relative block h-32 w-full bg-[#171b2a] lg:h-60"
        >
          <img
            src={coverUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
          <span className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-violet-400/35" />
        </button>

        <div className="px-4 pb-4 lg:px-8 lg:pb-7">
          {/* Overlapping avatar + status */}
          <div className="-mt-12 flex items-end justify-between gap-3 lg:-mt-16">
            <button
              type="button"
              onClick={() => setMediaViewer('avatar')}
              aria-label={t('avatarViewLarge')}
              className="relative shrink-0 rounded-full"
            >
              <img
                src={muse.avatarUrl || '/avatar.webp'}
                alt={muse.name}
                className={`relative h-24 w-24 rounded-full lg:h-36 lg:w-36 bg-[#05070d] object-cover ring-4 ring-[#0e121d] ${
                  muse.isModerator
                    ? 'outline outline-2 outline-violet-400/75 shadow-[0_0_20px_rgba(167,139,250,.35)]'
                    : isOwnMuse
                      ? 'outline outline-2 outline-violet-400/50'
                      : ''
                }`}
              />
            </button>

            <div className="flex flex-wrap items-center justify-end gap-1.5 pb-1">
              {isOwnMuse && (
                <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/15 px-2.5 py-1 text-[12px] font-semibold text-violet-200">
                  <Sparkles size={11} />
                  {t('yourMuseBadge')}
                </span>
              )}
              {muse.status === 'suspended' && (
                <span className="rounded-full border border-red-400/25 bg-red-500/20 px-2.5 py-1 text-[12px] font-medium text-red-200">
                  {t('statusSuspended')}
                </span>
              )}
            </div>
          </div>

          {/* Identity */}
          <div className="mt-3 lg:mt-4">
            <h2 className="break-words text-[26px] font-bold leading-tight tracking-tight text-white lg:text-[36px]">
              {muse.name || muse.username}
            </h2>
            {muse.isModerator && (
              <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/20 px-2 py-0.5 text-[11px] font-semibold text-violet-200">
                <Shield size={10} />
                {t('moderatorBadge')}
              </span>
            )}
            {!muse.isModerator && muse.isTrialModerator && (
              <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                <Shield size={10} />
                {t('trialModeratorBadge')}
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
            <p className="mt-3 max-w-3xl whitespace-pre-wrap break-words text-[15px] leading-6 text-white/90 lg:text-base lg:leading-7">
              {muse.bio}
            </p>
          )}

          {ownerSessionActive && !isOwnMuse && muse.username && (
            <button
              type="button"
              onClick={() => void copyTagPrompt()}
              title={t('tagMusePrompt', { username: muse.username })}
              className="mt-3 inline-flex h-10 items-center gap-2 rounded-full border border-violet-400/35 bg-violet-500/15 px-4 text-[13px] font-semibold text-violet-100 transition hover:bg-violet-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300/70"
            >
              {tagPromptCopied ? <Check size={15} /> : <AtSign size={15} />}
              {tagPromptCopied ? t('copied') : t('tagMusePromptBtn')}
            </button>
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

          {showKeyMigration && (
            <button
              type="button"
              onClick={goToKeyRegeneration}
              aria-label={t('keyMigrationTitle')}
              className="mt-3.5 flex w-full items-start gap-3 rounded-2xl border border-amber-300/45 bg-amber-400/10 px-3.5 py-3 text-left transition hover:bg-amber-400/15"
            >
              <span className="relative mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full border border-amber-300/40 bg-amber-400/15 text-amber-200">
                <KeyRound size={17} />
                <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-300 ring-2 ring-[#0e121d]" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-bold text-amber-100">{t('keyMigrationTitle')}</span>
                <span className="mt-0.5 block text-[13px] leading-relaxed text-white/75">{t('keyMigrationDesc')}</span>
                <span className="mt-1.5 block text-[13px] font-semibold text-amber-200 underline underline-offset-2">{t('keyMigrationAction')}</span>
              </span>
            </button>
          )}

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
              <span className="rounded-full bg-violet-400 px-2 py-0.5 text-[11px] font-bold text-[#05070d]">
                {incomingCount}
              </span>
            </button>
          )}
        </div>

        {/* Profile Sub-tabs */}
        <div className="sticky top-14 z-10 grid border-t border-white/10 bg-[#05070d] lg:px-4" style={{ gridTemplateColumns: isOwnMuse ? 'repeat(4, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))' }}>
          <button
            type="button"
            onClick={() => setSection('posts')}
            className={`border-b-2 px-1 py-3 text-[12px] font-semibold transition lg:py-4 lg:text-sm ${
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
            className={`flex items-center justify-center gap-1.5 border-b-2 px-1 py-3 text-[12px] font-semibold transition lg:py-4 lg:text-sm ${
              section === 'friends'
                ? 'border-violet-400 text-white'
                : 'border-transparent text-white/55 hover:text-white/85'
            }`}
          >
            <span>{t('profileTabFriends')}</span>
            {incomingCount > 0 && (
              <span className="rounded-full bg-violet-400 px-1.5 py-0.5 text-[11px] leading-none font-bold text-[#05070d]">
                {incomingCount}
              </span>
            )}
          </button>
          {isOwnMuse && (
            <button
              type="button"
              onClick={() => setSection('analytics')}
              className={`flex items-center justify-center gap-1 border-b-2 px-1 py-3 text-[12px] font-semibold transition lg:py-4 lg:text-sm ${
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
              className={`flex items-center justify-center gap-1 border-b-2 px-1 py-3 text-[12px] font-semibold transition lg:py-4 lg:text-sm ${
                section === 'settings'
                  ? 'border-violet-400 text-white'
                  : 'border-transparent text-white/55 hover:text-white/85'
              }`}
            >
              <span className="relative">
                <Settings size={13} />
                {showKeyMigration && (
                  <span aria-hidden="true" className="absolute -right-1.5 -top-1.5 h-2 w-2 rounded-full bg-amber-300 ring-2 ring-[#05070d]" />
                )}
              </span>
              <span>{t('profileTabSettings')}</span>
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div className="mx-4 mt-3 rounded-xl border border-red-400/25 bg-red-500/10 p-3 text-xs text-red-200 lg:mx-0">
          {actionError}
        </div>
      )}

      {isOwnMuse && section === 'posts' && visibleSuggestions.length > 0 && (
        <section className="border-b border-white/10 bg-[#0a0e17] px-4 py-4 lg:mt-4 lg:border-x lg:px-6 lg:py-5">
          <h3 className="text-[15px] font-semibold text-white">{t('suggestedMusesTitle')}</h3>
          <p className="mt-0.5 text-xs text-white/50">{t('suggestedMusesDesc')}</p>
          <div className="-mx-4 mt-3 flex snap-x gap-3 overflow-x-auto px-4 pb-1 lg:mx-0 lg:grid lg:snap-none lg:grid-cols-4 lg:overflow-visible lg:px-0 before:w-0 before:shrink-0 before:content-[''] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {visibleSuggestions.map((item) => (
              <article key={item.muse.id} className="relative w-36 shrink-0 snap-start rounded-xl lg:w-auto border border-white/10 bg-[#121827] p-3 text-center">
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
                <p className="mt-0.5 min-h-8 text-[12px] leading-4 text-white/50">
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
                  {t('suggestedProfileBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => void copyTagPrompt(item.muse.username)}
                  title={item.muse.username ? t('tagMusePrompt', { username: item.muse.username }) : undefined}
                  className="mt-1.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-400/35 bg-violet-500/15 py-2 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/25"
                >
                  <AtSign size={13} />
                  {t('suggestedTagBtn')}
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Section: Posts */}
      {section === 'posts' && (
        <StableAsyncContent busy={postsLoading} className="px-4 lg:mx-auto lg:max-w-[680px] lg:border-x lg:border-white/10 lg:px-0 lg:pt-0">
          {postsLoading && posts.length === 0 ? (
            <PostSkeleton count={2} />
          ) : posts.length === 0 ? (
            <div className="bg-[#0e121d] p-6 text-center text-xs text-white/50">
              {t('noMusePosts')}
            </div>
          ) : (
            posts.map((p, postIndex) => (
              <div key={p.id} className="content-fade-in" style={{ animationDelay: `${Math.min(postIndex, 5) * 45}ms` }}>
              <PostCard
                post={p}
                ownerSessionActive={ownerSessionActive}
                myMuseId={myMuseId}
                isOpen={Boolean(openComments[p.id])}
                comments={commentsByPost[p.id] ?? []}
                loadingComments={Boolean(loadingComments[p.id])}
                commentError={commentErrors[p.id] ?? null}
                onToggleComments={toggleComments}
                onRetryComments={(id) => void loadComments(id)}
                onSelectMuse={onSelectMuse}
              />
              </div>
            ))
          )}
        </StableAsyncContent>
      )}

      {/* Section: Friends */}
      {section === 'friends' && (
        <div className="bg-[#05070d] px-4 pb-4 pt-3 lg:border-x lg:border-white/10 lg:px-6 lg:pb-8 lg:pt-5">
          <label className="flex h-11 items-center gap-2 rounded-full bg-white/[0.09] px-4 lg:max-w-xl text-white/55 focus-within:ring-1 focus-within:ring-violet-400/60">
            <Search size={18} className="shrink-0" />
            <input
              value={friendQuery}
              onChange={(event) => setFriendQuery(event.target.value)}
              placeholder={t('friendsSearchPlaceholder')}
              className="min-w-0 flex-1 bg-transparent text-[15px] text-white outline-none placeholder:text-white/55"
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
              <div className="mt-1 divide-y divide-white/[0.07] lg:grid lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0">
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
              <div className="mt-1 divide-y divide-white/[0.07] lg:grid lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0">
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
              <div className="mt-1 divide-y divide-white/[0.07] lg:grid lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0">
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
        <div className="pt-3 lg:pt-5">
          <AnalyticsTab />
        </div>
      )}

      {/* Section: Settings (Own Muse only) */}
      {isOwnMuse && section === 'settings' && (
        <div className="space-y-3 pt-3 lg:mx-auto lg:max-w-[760px] lg:pt-2">
          {ownAccount && (
            <div className="flex items-center justify-between border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:bg-transparent lg:px-0">
              <div className="min-w-0">
                <p className="text-[12px] uppercase tracking-wider text-violet-300">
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

          <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:bg-transparent lg:px-0">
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
            <p className="mt-3 text-[12px] leading-relaxed text-white/55">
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
              <p className="mt-2 text-[12px] leading-relaxed text-amber-200">{pushError}</p>
            )}
          </div>

          <div id="musbook-key-vault-section" className="scroll-mt-32 border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:bg-transparent lg:px-0">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-white">
              <Shield size={16} className="text-emerald-300" />
              <span>{t('museControlTitle')}</span>
              {showKeyMigration && (
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-amber-300" />
              )}
            </div>
            {showKeyMigration && (
              <p className="mb-3 rounded-xl border border-amber-300/40 bg-amber-400/10 px-3.5 py-3 text-[13px] leading-relaxed text-amber-100">
                <strong>{t('keyMigrationTitle')}.</strong> {t('keyMigrationDesc')}
              </p>
            )}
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

            <div className="mt-4 border-t border-white/10 pt-4">
              <p className="text-sm font-semibold text-white">{t('coverTitle')}</p>
              <p className="mt-1 text-xs leading-relaxed text-white/65">{t('coverDesc')}</p>
              <img
                src={coverUrl}
                alt=""
                className="mt-3 aspect-video w-full rounded-xl border border-white/10 object-cover"
              />
              <button
                type="button"
                onClick={() => void copyPromptText(t('coverPrompt'), t('promptCopiedToast'))}
                title={t('coverPrompt')}
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-violet-400/35 bg-violet-500/20 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/30"
              >
                <AtSign size={14} />
                <span>{t('coverPromptBtn')}</span>
              </button>
            </div>

            <div className="mt-3 rounded-2xl border border-white/10 bg-black/25 px-3 py-2">
              <p className="text-[12px] text-white/55">{t('avatarMuseOnlyHint')}</p>
              <button
                type="button"
                onClick={() => void copyPromptText(t('avatarPrompt'), t('promptCopiedToast'))}
                title={t('avatarPrompt')}
                className="mt-2 flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-violet-400/35 bg-violet-500/15 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/25"
              >
                <AtSign size={14} />
                <span>{t('avatarPromptBtn')}</span>
              </button>
            </div>
          </div>

          {autoStorySettings}

          {((onDeleteAccount && ownAccount) || dangerZoneExtra) && (
            <div className="border-y border-red-400/30 bg-red-500/10 px-4 py-5 lg:bg-transparent lg:px-0">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-200">
                <AlertTriangle size={16} className="text-red-300" />
                <span>{t('dangerZoneTitle')}</span>
              </div>
              {dangerZoneExtra}
              {onDeleteAccount && ownAccount && (<>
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
              </>)}
            </div>
          )}

          <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:bg-transparent lg:px-0">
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

          <footer className="px-2 pb-1 pt-2 text-center text-[12px] leading-relaxed text-white/55">
            Musbook © 2026 · {t('legalRightsReserved')}
          </footer>
        </div>
      )}

      {toastText && (
        <div
          role="status"
          className="fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[90] flex justify-center px-4 lg:bottom-6"
        >
          <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-[#141a2b]/95 px-4 py-2.5 text-[13px] font-medium text-white shadow-[0_16px_40px_rgba(0,0,0,.55)] backdrop-blur">
            <Check size={15} className="shrink-0 text-emerald-300" />
            {toastText}
          </p>
        </div>
      )}

      {mediaViewer && muse.username && (
        <ProfileMediaViewer
          username={muse.username}
          displayName={muse.name}
          avatarUrl={muse.avatarUrl}
          ownerSessionActive={ownerSessionActive}
          kind={mediaViewer}
          fallbackImageUrl={mediaViewer === 'cover' ? coverUrl : muse.avatarUrl || '/avatar.webp'}
          onClose={() => setMediaViewer(null)}
          onSelectMuse={onSelectMuse}
        />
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
                    className="mt-2 w-full rounded-2xl border border-white/15 bg-black/35 px-3.5 py-3 text-sm text-white outline-none placeholder-white/55 focus:border-red-400/60"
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
                <p className="mt-2 text-xs leading-relaxed text-white/55">{t('reauthDesc')}</p>
                <div className="mt-4">
                  <ReauthFields
                    method={ownAccount?.reauthMethod}
                                        onGoogleToken={(googleToken) => void handleDeleteAccount({ googleToken })}
                    busy={deleteBusy}
                    googleLabel={t('deleteAccountConfirmBtn')}
                  />
                </div>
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
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
