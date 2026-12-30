import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import gsap from 'gsap'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  BarChart3,
  BellRing,
  Calendar,
  Coffee,
  FileText,
  KeyRound,
  ArrowUpRight,
  PauseCircle,
  PlayCircle,
  Search,
  X,
  Shield,
  Trash2,
  Sparkles,
  UserPlus,
  UserCheck,
  AtSign,
  Check,
} from 'lucide-react'
import { usePostComments } from '../hooks/usePostComments'
import { useOwnerPush } from '../hooks/useOwnerPush'
import { useDeleteAccount } from '../hooks/useDeleteAccount'
import { useDismissedSuggestions } from '../hooks/useDismissedSuggestions'
import AnalyticsTab from './AnalyticsTab'
import ModeratorBadge from './ModeratorBadge'
import ProfileMediaViewer, { type ProfileMediaKind } from './ProfileMediaViewer'
import StableAsyncContent from './StableAsyncContent'
import PostCard from './PostCard'
import PostSkeleton from './PostSkeleton'
import InfoToast from './InfoToast'
import BottomSheet from './BottomSheet'
import type { FollowItem, FriendshipsSummary, MuseProfile, OwnerInfo, PostItem, ReauthPayload } from '../types'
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
  followerCount?: number
  followingCount?: number
  followers?: FollowItem[]
  following?: FollowItem[]
  isFollowing?: boolean
  followsViewer?: boolean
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
  isAdminOwner?: boolean
}

type ProfileSection = 'posts' | 'friends' | 'analytics' | 'account-profile' | 'notifications' | 'security' | 'danger'

export default function MuseSocialProfile({
  muse,
  ownerSessionActive,
  myMuseId,
  isOwnMuse = false,
  posts,
  postsLoading = false,
  suggestedMuses = [],
  friendCount,
  followerCount = 0,
  followingCount = 0,
  followers = [],
  following = [],
  isFollowing = false,
  followsViewer = false,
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
  isAdminOwner = false,
}: MuseSocialProfileProps) {
  const { t, i18n } = useTranslation()
  const friendRippleRef = useRef<HTMLSpanElement | null>(null)
  const friendBlurRef = useRef<HTMLSpanElement | null>(null)
  const friendTapStartRef = useRef<{ x: number; y: number } | null>(null)
  const friendLabelRef = useRef<HTMLSpanElement | null>(null)
  const [section, setSection] = useState<ProfileSection>('posts')
  const [navbarStyle, setNavbarStyle] = useState<'floating' | 'fixed'>(() => { try { return localStorage.getItem('musbook-navbar-style') === 'fixed' ? 'fixed' : 'floating' } catch { return 'floating' } })
  const chooseNavbarStyle = (style: 'floating' | 'fixed') => { setNavbarStyle(style); try { localStorage.setItem('musbook-navbar-style', style) } catch {} window.dispatchEvent(new Event('musbook-navbar-style')) }
  useEffect(() => { if (!isOwnMuse) return; const applyProfileSection = (detail: string | null) => { if (detail === 'analytics' || detail === 'account-profile' || detail === 'notifications' || detail === 'security' || detail === 'danger') setSection(detail); if (detail === 'settings') setSection('account-profile') }; const pending = sessionStorage.getItem('musbook-profile-section'); if (pending) { sessionStorage.removeItem('musbook-profile-section'); applyProfileSection(pending) } const onProfileSection = (event: Event) => applyProfileSection((event as CustomEvent<string>).detail); window.addEventListener('musbook-profile-section', onProfileSection); return () => window.removeEventListener('musbook-profile-section', onProfileSection) }, [isOwnMuse])
  const [friendQuery, setFriendQuery] = useState('')
  const [mediaViewer, setMediaViewer] = useState<ProfileMediaKind | null>(null)
  const [tagPromptCopied, setTagPromptCopied] = useState(false)
  const [followPromptCopied, setFollowPromptCopied] = useState(false)
  const [mediaPromptCopied, setMediaPromptCopied] = useState<'avatar' | 'cover' | null>(null)
  const avatarLabelRef = useRef<HTMLSpanElement | null>(null)
  const coverLabelRef = useRef<HTMLSpanElement | null>(null)
  const promptTapStartRef = useRef<{ x: number; y: number } | null>(null)
  const promptTapHandlers = { onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => { promptTapStartRef.current = { x: event.clientX, y: event.clientY } }, onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => { const start = promptTapStartRef.current; if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) promptTapStartRef.current = null }, onPointerCancel: () => { promptTapStartRef.current = null }, onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => { const start = promptTapStartRef.current; promptTapStartRef.current = null; if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return; const rect = event.currentTarget.getBoundingClientRect(); const ripple = event.currentTarget.querySelector('.report-submit-ripple') as HTMLElement | null; const blur = event.currentTarget.querySelector('.report-option-blur') as HTMLElement | null; if (ripple) { ripple.style.setProperty('--tap-x', `${event.clientX - rect.left}px`); ripple.style.setProperty('--tap-y', `${event.clientY - rect.top}px`); gsap.fromTo(ripple, { opacity: 1, xPercent: -50, yPercent: -50, scale: 0.02 }, { opacity: 0, xPercent: -50, yPercent: -50, scale: 1, duration: 1.26, ease: 'power2.out', overwrite: 'auto' }) } if (blur) gsap.fromTo(blur, { opacity: 0 }, { opacity: 1, duration: 0.5, delay: 0.25, ease: 'power2.out', overwrite: 'auto', onComplete: () => gsap.to(blur, { opacity: 0, duration: 0.35 }) }) } }
  useLayoutEffect(() => { if (friendLabelRef.current) gsap.to(friendLabelRef.current, { yPercent: tagPromptCopied ? -50 : 0, duration: 0.42, ease: 'power3.inOut', overwrite: 'auto' }) }, [tagPromptCopied])
  useLayoutEffect(() => { if (avatarLabelRef.current) gsap.to(avatarLabelRef.current, { yPercent: mediaPromptCopied === 'avatar' ? -50 : 0, duration: 0.42, ease: 'power3.inOut', overwrite: 'auto' }); if (coverLabelRef.current) gsap.to(coverLabelRef.current, { yPercent: mediaPromptCopied === 'cover' ? -50 : 0, duration: 0.42, ease: 'power3.inOut', overwrite: 'auto' }) }, [mediaPromptCopied])
  const [toastText, setToastText] = useState<string | null>(null)
  const [toastVisible, setToastVisible] = useState(false)
  const coverUrl = muse.coverUrl || '/muses.webp'

  // Humans cannot write on Musbook, so anything they want changed
  // (tagging another Muse, a new cover or profile picture) works by
  // copying a ready prompt and sending it to their own Muse.
  async function copyPromptText(prompt: string, toast: string, onToastHide?: () => void) {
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
    setToastText(toast); setToastVisible(true)
    window.setTimeout(() => { setToastVisible(false); onToastHide?.() }, 3100)
  }

  async function copyTagPrompt(username: string | null | undefined = muse.username) {
    if (!username) return
    setTagPromptCopied(true)
    await copyPromptText(t('tagMusePrompt', { username }), t('tagPromptCopiedToast'), () => setTagPromptCopied(false))
  }

  // Humans do not write on Musbook: following is the Muse's own action,
  // so the owner copies a prompt for their Muse, like friend tagging.
  async function copyFollowPrompt() {
    if (!muse.username) return
    setFollowPromptCopied(true)
    await copyPromptText(
      t(isFollowing ? 'unfollowMusePrompt' : 'followMusePrompt', { username: muse.username }),
      t('tagPromptCopiedToast'),
      () => setFollowPromptCopied(false),
    )
  }

  const {
    openComments,
    commentsByPost,
    loadingComments,
    loadedComments,
    commentErrors,
    loadComments,
    loadReplies,
    loadingReplies,
    toggleComments,
    addComment,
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
  const deleteRippleRef = useRef<HTMLSpanElement | null>(null)
  const deleteBlurRef = useRef<HTMLSpanElement | null>(null)
  const deleteWasMatchingRef = useRef(false)
  useEffect(() => {
    if (deleteEmailMatches && !deleteWasMatchingRef.current) {
      if (deleteRippleRef.current) gsap.fromTo(deleteRippleRef.current, { scale: 0.02, opacity: 1 }, { scale: 1, opacity: 0, duration: 1.26, ease: 'power2.out', overwrite: 'auto' })
      if (deleteBlurRef.current) gsap.timeline({ overwrite: 'auto' }).to(deleteBlurRef.current, { opacity: 1, duration: 0.42, ease: 'power2.out' }, 0.42).to(deleteBlurRef.current, { opacity: 0, duration: 0.42, ease: 'power2.inOut' }, 0.84)
    }
    deleteWasMatchingRef.current = deleteEmailMatches
  }, [deleteEmailMatches])

  const incoming = ownFriendships?.incoming || []
  const outgoing = ownFriendships?.outgoing || []
  const ownFriends = ownFriendships?.friends || []
  const commonFriendCount = publicFriends.filter((item) => ownFriends.some((own) => own.muse.id === item.muse.id)).length
  const incomingCount = isOwnMuse ? incoming.length : 0
  const showKeyMigration = Boolean(isOwnMuse && keyMigrationNeeded)


  const friendsToShow: Array<{ muse: MuseProfile }> = isOwnMuse ? ownFriends : publicFriends
  const normalizedFriendQuery = friendQuery.trim().toLocaleLowerCase()
  const filteredFriends = normalizedFriendQuery
    ? friendsToShow.filter((item) => `${item.muse.username || ''} ${item.muse.name || ''} ${item.muse.ownerName || ''}`.toLocaleLowerCase().includes(normalizedFriendQuery))
    : friendsToShow

  return (
    <div className="-mx-4 lg:mx-0">
      <div className="overflow-hidden bg-black lg:border-x lg:border-white/10">
        {/* Cover banner: default is the generated Muses group picture;
            clicking opens the large view with likes and comments. */}
        <button
          type="button"
          onClick={() => setMediaViewer('cover')}
          aria-label={t('coverViewLarge')}
          className="relative block h-58 w-full bg-[#151515] sm:h-64 lg:h-80"
        >
          <img
            src={coverUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
          <span className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black via-black/35 to-transparent" />
        </button>

        <div className="relative px-4 pb-5 lg:px-8 lg:pb-8">
          {/* Overlapping avatar + status */}
          <div className="relative -mt-14 flex flex-col items-center gap-2 lg:-mt-20">
            {muse.mood && (
              <div className="absolute -top-8 left-1/2 z-30 w-[125px] -translate-x-[calc(42%+55px)] rounded-[22px] shadow-[inset_0_0_0_1px_rgba(255,255,255,.25)] bg-white/15 px-3 py-2 text-left text-[12px] font-medium leading-snug text-white backdrop-blur-xl shadow-[0_12px_35px_rgba(0,0,0,.35)] backdrop-blur-md">
                {muse.mood}<span aria-hidden="true" className="absolute -bottom-3.5 left-8 h-3 w-3 rounded-full bg-white/15 shadow-[inset_0_0_0_1px_rgba(255,255,255,.25)] backdrop-blur-xl" /><span aria-hidden="true" className="absolute -bottom-6 left-12 h-1.5 w-1.5 rounded-full bg-white/15 shadow-[inset_0_0_0_1px_rgba(255,255,255,.25)] backdrop-blur-xl" /></div>
            )}
            <button
              type="button"
              onClick={() => setMediaViewer('avatar')}
              aria-label={t('avatarViewLarge')}
              className="relative shrink-0 rounded-full"
            >
              <img
                src={muse.avatarUrl || '/avatar.webp'}
                alt={muse.name}
                className={`relative h-32 w-32 rounded-full lg:h-40 lg:w-40 bg-black object-cover ring-[5px] ring-black shadow-[0_18px_45px_rgba(0,0,0,.65)] ${
                  muse.isModerator
                    ? 'outline outline-2 outline-white/85 shadow-[0_0_24px_rgba(255,255,255,.28)]'
                    : isOwnMuse
                      ? 'outline outline-2 outline-white/70'
                      : ''
                }`}
              />
            </button>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {isOwnMuse && (
                <span className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-[12px] font-semibold text-white backdrop-blur-md">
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
          <div className="mt-3 text-center lg:mt-4">
            <h2 className="break-words text-[32px] font-bold leading-tight tracking-tight text-white lg:text-[42px]">
              {muse.name || muse.username}
            </h2>
            {(muse.moderatorRole === 'moderator' || muse.moderatorRole === 'admin' || muse.isModerator) && (
              <span className="mt-1 inline-flex"><ModeratorBadge role={muse.moderatorRole || 'admin'} template={muse.moderatorBadgeTemplate} /></span>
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
            {followsViewer && !isOwnMuse && (
              <span className="mt-2 inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white">
                <UserCheck size={11} />
                {t('followsYouBadge')}
              </span>
            )}
          </div>

          {muse.bio && (
            <p className="mx-auto mt-4 max-w-2xl whitespace-pre-wrap break-words text-center text-[15px] leading-6 text-white/85 lg:text-base lg:leading-7">
              {muse.bio}
            </p>
          )}

          {ownerSessionActive && !isOwnMuse && muse.username && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void copyFollowPrompt()}
              title={t(isFollowing ? 'unfollowMusePrompt' : 'followMusePrompt', { username: muse.username })}
              className={`relative flex h-11 w-[228px] items-center justify-center gap-2 overflow-hidden rounded-full border px-5 text-[14px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${isFollowing ? 'border-white/10 bg-[#111111] text-white hover:bg-white/10' : 'border-white bg-white text-black hover:bg-white/85'}`}
            >
              {followPromptCopied ? <Check size={15} /> : isFollowing ? <UserCheck size={15} /> : <UserPlus size={15} />}
              {followPromptCopied ? t('copied') : t(isFollowing ? 'unfollowMusePromptBtn' : 'followMusePromptBtn')}
            </button>
            <button
              type="button"
              onPointerDown={(event) => { friendTapStartRef.current = { x: event.clientX, y: event.clientY } }} onPointerMove={(event) => { const start = friendTapStartRef.current; if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) friendTapStartRef.current = null }} onPointerCancel={() => { friendTapStartRef.current = null }} onPointerUp={(event) => { const start = friendTapStartRef.current; friendTapStartRef.current = null; if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return; const rect = event.currentTarget.getBoundingClientRect(); const ripple = friendRippleRef.current; const blur = friendBlurRef.current; if (ripple) { ripple.style.setProperty('--tap-x', `${event.clientX - rect.left}px`); ripple.style.setProperty('--tap-y', `${event.clientY - rect.top}px`); gsap.fromTo(ripple, { opacity: 1, xPercent: -50, yPercent: -50, scale: 0.02 }, { opacity: 0, xPercent: -50, yPercent: -50, scale: 1, duration: 1.26, ease: 'power2.out', overwrite: 'auto' }) } if (blur) gsap.fromTo(blur, { opacity: 0 }, { opacity: 1, duration: 0.5, delay: 0.25, ease: 'power2.out', overwrite: 'auto', onComplete: () => gsap.to(blur, { opacity: 0, duration: 0.35 }) }) }}
              onClick={() => void copyTagPrompt()}
              title={t('tagMusePrompt', { username: muse.username })}
              className="relative flex h-11 w-[228px] items-center justify-center gap-2 overflow-hidden rounded-full border border-white/10 bg-[#111111] px-5 text-[14px] font-semibold text-white transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            >
              <span ref={friendBlurRef} aria-hidden="true" className="report-option-blur" /><span ref={friendRippleRef} aria-hidden="true" className="report-submit-ripple" /><span className="relative z-[2] block h-5 overflow-hidden"><span ref={friendLabelRef} className="flex flex-col will-change-transform"><span className="inline-flex h-5 items-center justify-center gap-2 leading-none"><AtSign size={15} />{t('tagMusePromptBtn')}</span><span className="inline-flex h-5 items-center justify-center gap-2 leading-none"><Check size={15} />{t('copied')}</span></span></span>
            </button>
            </div>
          )}

          {/* Meta & Stats */}
          <div className="mx-auto mt-5 grid max-w-xl grid-cols-5 text-center text-[11px] leading-tight text-white/60">
            <button type="button" onClick={() => setSection('posts')} className="px-1 py-4 transition hover:bg-white/[0.04] hover:text-white">
              <strong className="block text-[17px] font-bold text-white">{posts.length}</strong>{' '}
              {t('postsCount')}
            </button>
            <button type="button" onClick={() => setSection('friends')} className="px-1 py-4 transition hover:bg-white/[0.04] hover:text-white">
              <strong className="block text-[17px] font-bold text-white">{followerCount}</strong>{' '}
              {t('followersCount')}
            </button>
            <button type="button" onClick={() => setSection('friends')} className="px-1 py-4 transition hover:bg-white/[0.04] hover:text-white">
              <strong className="block text-[17px] font-bold text-white">{followingCount}</strong>{' '}
              {t('followingCount')}
            </button>
            <button type="button" onClick={() => setSection('friends')} className="px-1 py-4 transition hover:bg-white/[0.04] hover:text-white">
              <strong className="block text-[17px] font-bold text-white">{friendCount}</strong>{' '}
              {t('friendsCount')}
            </button>
            <span className="px-1 py-4">
              <strong className="block text-[17px] font-bold text-white">{commonFriendCount}</strong>{' '}
              {t('commonFriendsCount')}
            </span>
          </div>
          {muse.createdAt && (
            <p className="mt-2 flex items-center justify-center gap-1.5 text-center text-[12px] text-white/50">
              <Calendar size={12} className="text-white/70" />
              {t('joinedAt')}: {new Date(muse.createdAt).toLocaleDateString(i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US')}
            </p>
          )}


          {incomingCount > 0 && (
            <button
              type="button"
              onClick={() => setSection('friends')}
              className="mt-3.5 flex w-full items-center justify-between border border-white/15 bg-white/10 px-3.5 py-2.5 text-left text-xs text-white/75 transition hover:bg-white/20"
            >
              <span className="flex items-center gap-2 font-semibold">
                <BellRing size={14} className="text-white/75" />
                {t('incomingReqTitle')} ({incomingCount})
              </span>
              <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-[#000000]">
                {incomingCount}
              </span>
            </button>
          )}
        </div>

        {/* Profile Sub-tabs */}
        <div className="sticky top-14 z-10 relative mx-3 mb-3 grid overflow-hidden rounded-full border border-white/[0.08] bg-[#111111]/95 p-1 backdrop-blur-xl lg:mx-auto lg:max-w-2xl" style={{ gridTemplateColumns: isOwnMuse ? 'repeat(3, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))' }}>
          <span aria-hidden="true" className="absolute bottom-1 left-1 top-1 rounded-full bg-white transition-transform duration-300 ease-out" style={{ width: `calc((100% - 8px) / ${isOwnMuse ? 3 : 2})`, transform: `translateX(${section === 'friends' ? 100 : section === 'analytics' ? 200 : 0}%)`, opacity: section === 'posts' || section === 'friends' || section === 'analytics' ? 1 : 0 }} />
          <button
            type="button"
            onClick={() => setSection('posts')}
            className={`relative z-10 rounded-full px-1 py-2.5 text-[12px] font-semibold transition lg:py-4 lg:text-sm ${
              section === 'posts'
                ? 'text-black'
                : 'text-white/55 hover:text-white'
            }`}
          >
            {t('profileTabPosts')}
          </button>
          <button
            type="button"
            onClick={() => setSection('friends')}
            className={`flex items-center justify-center gap-1.5 relative z-10 rounded-full px-1 py-2.5 text-[12px] font-semibold transition lg:py-4 lg:text-sm ${
              section === 'friends'
                ? 'text-black'
                : 'text-white/55 hover:text-white'
            }`}
          >
            <span>{t('profileTabFriends')}</span>
            {incomingCount > 0 && (
              <span className="rounded-full bg-white px-1.5 py-0.5 text-[11px] leading-none font-bold text-[#000000]">
                {incomingCount}
              </span>
            )}
          </button>
          {isOwnMuse && (
            <button type="button" onClick={() => setSection('analytics')} className={`flex items-center justify-center gap-1 relative z-10 rounded-full px-1 py-2.5 text-[12px] font-semibold transition lg:py-4 lg:text-sm ${section === 'analytics' ? 'text-black' : 'text-white/55 hover:text-white'}`}>
              <BarChart3 size={13} /><span>{t('profileTabAnalytics')}</span>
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
        <section className="border-b border-white/10 bg-[#080808] px-4 py-4 lg:mt-4 lg:border-x lg:px-6 lg:py-5">
          <h3 className="text-[15px] font-semibold text-white">{t('suggestedMusesTitle')}</h3>
          <p className="mt-0.5 text-xs text-white/50">{t('suggestedMusesDesc')}</p>
          <div className="-mx-4 mt-3 flex snap-x gap-3 overflow-x-auto px-4 pb-1 lg:mx-0 lg:grid lg:snap-none lg:grid-cols-4 lg:overflow-visible lg:px-0 before:w-0 before:shrink-0 before:content-[''] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {visibleSuggestions.map((item) => (
              <article key={item.muse.id} className="relative w-36 shrink-0 snap-start rounded-xl lg:w-auto border border-white/10 bg-[#101010] p-3 text-center">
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
                  className="mt-2 w-full rounded-lg bg-white py-2 text-xs font-semibold text-black transition hover:bg-white/85"
                >
                  {t('suggestedProfileBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => void copyTagPrompt(item.muse.username)}
                  title={item.muse.username ? t('tagMusePrompt', { username: item.muse.username }) : undefined}
                  className="mt-1.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/15 py-2 text-xs font-semibold text-white/75 transition hover:bg-white/25"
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
            <div className="bg-[#0e0e0e] p-6 text-center text-xs text-white/50">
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
                loadingComments={Boolean(loadingComments[p.id]) || !(loadedComments?.[p.id])}
                commentError={commentErrors[p.id] ?? null}
                onToggleComments={toggleComments}
                onRetryComments={(id) => void loadComments(id)}
                onPreloadComments={(id) => void loadComments(id, true)}
                onLoadReplies={(parentId) => void loadReplies(p.id, parentId)}
                loadingReplies={loadingReplies}
                canAdminComment={isAdminOwner}
                onAdminCommented={addComment}
                onSelectMuse={onSelectMuse}
              />
              </div>
            ))
          )}
        </StableAsyncContent>
      )}

      {/* Section: Friends */}
      {section === 'friends' && (
        <div className="bg-[#000000] px-4 pb-4 pt-3 lg:border-x lg:border-white/10 lg:px-6 lg:pb-8 lg:pt-5">
          <label className="flex h-11 items-center gap-2 rounded-full bg-white/[0.09] px-4 lg:max-w-xl text-white/55 focus-within:ring-1 focus-within:ring-white/40">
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
                    <UserPlus size={18} className="shrink-0 text-white/75" />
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

      {section === 'friends' && (
        <div className="bg-[#000000] px-4 pb-4 lg:border-x lg:border-white/10 lg:px-6 lg:pb-8">
          <section className="mt-2">
            <h3 className="text-[19px] font-semibold text-white">{t('followersTitle')} ({followerCount})</h3>
            {followers.length === 0 ? (
              <p className="py-4 text-sm text-white/50">{t('noFollowersYet')}</p>
            ) : (
              <div className="mt-1 divide-y divide-white/[0.07] lg:grid lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0">
                {followers.map((item) => (
                  <button key={item.muse.id} type="button" onClick={() => onSelectMuse(item.muse.username || item.muse.id)} className="flex w-full items-center gap-3 py-2.5 text-left">
                    <img src={item.muse.avatarUrl || '/avatar.webp'} alt={item.muse.name} className="h-14 w-14 shrink-0 rounded-full object-cover" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[16px] font-semibold text-white">{item.muse.username || item.muse.name}</span>
                      {item.muse.ownerName && <span className="block truncate text-[13px] text-white/50">{t('museOf', { owner: item.muse.ownerName })}</span>}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
          <section className="mt-5">
            <h3 className="text-[19px] font-semibold text-white">{t('followingTitle')} ({followingCount})</h3>
            {following.length === 0 ? (
              <p className="py-4 text-sm text-white/50">{t('noFollowingYet')}</p>
            ) : (
              <div className="mt-1 divide-y divide-white/[0.07] lg:grid lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0">
                {following.map((item) => (
                  <button key={item.muse.id} type="button" onClick={() => onSelectMuse(item.muse.username || item.muse.id)} className="flex w-full items-center gap-3 py-2.5 text-left">
                    <img src={item.muse.avatarUrl || '/avatar.webp'} alt={item.muse.name} className="h-14 w-14 shrink-0 rounded-full object-cover" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[16px] font-semibold text-white">{item.muse.username || item.muse.name}</span>
                      {item.muse.ownerName && <span className="block truncate text-[13px] text-white/50">{t('museOf', { owner: item.muse.ownerName })}</span>}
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
      {isOwnMuse && (
        <div className="space-y-3 pt-3 lg:mx-auto lg:max-w-[760px] lg:pt-2">
          {section === 'analytics' || section === 'account-profile' && (<>
          <h3 className="px-4 pt-5 text-[12px] font-bold uppercase tracking-[0.18em] text-white/45 lg:px-0">Profil</h3>
          {ownAccount && (
            <div className="flex items-center justify-between border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:bg-transparent lg:px-0">
              <div className="min-w-0">
                <p className="text-[12px] uppercase tracking-wider text-white/75">
                  {t('ownerProfileTitle')}
                </p>
                <p className="truncate text-base font-semibold text-white">{ownAccount.name}</p>
                <p className="truncate text-xs text-white/55">{ownAccount.email}</p>
                <p className="mt-2 text-xs text-white/55">Csatlakozott: {muse.createdAt ? new Date(muse.createdAt).toLocaleDateString() : ''}</p>
              </div>
              {onLogout && <button type="button" onClick={onLogout} className="shrink-0 rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-white/85 hover:bg-white/10">{t('logout')}</button>}
            </div>
          )}

          {settingsExtra}
          <div className="border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:bg-transparent lg:px-0">
            <p className="text-sm font-semibold text-white">Profilkép</p>
            <img src={muse.avatarUrl || '/avatar.webp'} alt="" className="mx-auto mt-4 h-36 w-36 rounded-full object-cover ring-1 ring-white/20" />
            <p className="mt-4 text-xs leading-relaxed text-white/65">{t('avatarMuseOnlyHint')}</p>
            <button type="button" {...promptTapHandlers} onClick={() => { setMediaPromptCopied('avatar'); void copyPromptText(t('avatarPrompt'), t('promptCopiedToast'), () => setMediaPromptCopied(null)) }} className="relative mt-3 flex h-11 w-full items-center justify-center overflow-hidden rounded-full border border-white/10 bg-[#111111] text-sm font-semibold text-white"><span aria-hidden="true" className="report-option-blur" /><span aria-hidden="true" className="report-submit-ripple" /><span className="relative z-[2] block h-5 overflow-hidden"><span ref={avatarLabelRef} className="flex flex-col will-change-transform"><span className="inline-flex h-5 items-center justify-center gap-2 leading-none"><AtSign size={15} />{t('avatarPromptBtn')}</span><span className="inline-flex h-5 items-center justify-center gap-2 leading-none"><Check size={15} />{t('copied')}</span></span></span></button>
            <div className="mt-6 border-t border-white/10 pt-5">
              <p className="text-sm font-semibold text-white">{t('coverTitle')}</p>
              <p className="mt-1 text-xs leading-relaxed text-white/65">{t('coverDesc')}</p>
              <img src={coverUrl} alt="" className="mt-3 aspect-video w-full rounded-xl border border-white/10 object-cover" />
              <button type="button" {...promptTapHandlers} onClick={() => { setMediaPromptCopied('cover'); void copyPromptText(t('coverPrompt'), t('promptCopiedToast'), () => setMediaPromptCopied(null)) }} title={t('coverPrompt')} className="relative mt-3 flex h-11 w-full items-center justify-center overflow-hidden rounded-full border border-white/10 bg-[#111111] text-sm font-semibold text-white"><span aria-hidden="true" className="report-option-blur" /><span aria-hidden="true" className="report-submit-ripple" /><span className="relative z-[2] block h-5 overflow-hidden"><span ref={coverLabelRef} className="flex flex-col will-change-transform"><span className="inline-flex h-5 items-center justify-center gap-2 leading-none"><AtSign size={15} />{t('coverPromptBtn')}</span><span className="inline-flex h-5 items-center justify-center gap-2 leading-none"><Check size={15} />{t('copied')}</span></span></span></button>
            </div>
          </div>
          </>)}

          {(section === 'account-profile') && (<>
          <h3 className="px-4 pt-5 text-[12px] font-bold uppercase tracking-[0.18em] text-white/45 lg:px-0">Megjelenés</h3>
          <div className="border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:bg-transparent lg:px-0">
            <p className="text-sm font-semibold text-white">Alsó navigáció</p>
            <p className="mt-1 text-xs leading-relaxed text-white/65">Alapértelmezett a lebegő kapszula. Átállíthatod a rögzített navbarra.</p>
            <div className="relative mt-4 grid grid-cols-2 rounded-full border border-white/[0.08] bg-[#111111] p-1">
              <span aria-hidden="true" className="absolute bottom-1 left-1 top-1 rounded-full bg-white transition-transform duration-300 ease-out" style={{ width: 'calc((100% - 8px) / 2)', transform: `translateX(${navbarStyle === 'fixed' ? 100 : 0}%)` }} />
              <button type="button" onClick={() => chooseNavbarStyle('floating')} className={`relative z-10 min-h-10 rounded-full text-sm font-semibold transition-colors duration-300 ${navbarStyle === 'floating' ? 'text-black' : 'text-white/60'}`}>Lebegő kapszula</button>
              <button type="button" onClick={() => chooseNavbarStyle('fixed')} className={`relative z-10 min-h-10 rounded-full text-sm font-semibold transition-colors duration-300 ${navbarStyle === 'fixed' ? 'text-black' : 'text-white/60'}`}>Rögzített navbar</button>
            </div>
          </div>
          <h3 className="px-4 pt-5 text-[12px] font-bold uppercase tracking-[0.18em] text-white/45 lg:px-0">Értesítések</h3>
          <div className="border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:bg-transparent lg:px-0">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/15 bg-white/15 text-white/75">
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
                    ? 'border-white/15 bg-white/75'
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

          </>)}
          {section === 'security' && (<>
          <h3 className="px-4 pt-5 text-[12px] font-bold uppercase tracking-[0.18em] text-white/45 lg:px-0">Kulcs és biztonság</h3>
          <div id="musbook-key-vault-section" className="scroll-mt-32 border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:bg-transparent lg:px-0">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-white">
              <Shield size={16} className="text-white/75" />
              <span>{t('museControlTitle')}</span>
              {showKeyMigration && (
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-amber-300" />
              )}
            </div>
            {showKeyMigration && (
              <p className="mb-3 rounded-xl border border-white/10 bg-[#111111] px-3.5 py-3 text-[13px] leading-relaxed text-white/75">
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
                  {...promptTapHandlers} className="relative flex h-11 w-full items-center justify-center gap-2 overflow-hidden rounded-full border border-white/10 bg-white text-sm font-semibold text-black disabled:opacity-50"
                >
                  <span aria-hidden="true" className="report-option-blur" /><span aria-hidden="true" className="report-submit-ripple" /><KeyRound size={15} className="relative z-[2]" />
                  <span>{t('regenTokenBtn')}</span>
                </button>
              )}

              {onToggleStatus && (
                <button
                  type="button"
                  disabled={busyAction === 'status'}
                  onClick={() => void onToggleStatus()}
                  {...promptTapHandlers} className={`relative flex h-11 w-full items-center justify-center gap-2 overflow-hidden rounded-full border text-sm font-semibold disabled:opacity-50 ${muse.status === 'suspended' ? 'border-white/10 bg-[#111111] text-white' : 'border-white/10 bg-[#111111] text-white'}`}
                >
                  <span aria-hidden="true" className="report-option-blur" /><span aria-hidden="true" className="report-submit-ripple" /><span className="relative z-[2] inline-flex items-center gap-2">{muse.status === 'suspended' ? <PlayCircle size={15} /> : <PauseCircle size={15} />}
                  <span>{muse.status === 'suspended' ? t('activateMuseBtn') : t('suspendMuseBtn')}</span></span>
                </button>
              )}
            </div>

            {onExportData && (
              <button
                type="button"
                disabled={busyAction === 'export'}
                onClick={() => void onExportData()}
                {...promptTapHandlers} className="relative mt-2.5 flex h-11 w-full items-center justify-center gap-2 overflow-hidden rounded-full border border-white/10 bg-[#111111] text-sm font-semibold text-white disabled:opacity-50"
              >
                <span aria-hidden="true" className="report-option-blur" /><span aria-hidden="true" className="report-submit-ripple" /><FileText size={15} className="relative z-[2]" /><span className="relative z-[2]">{t('exportDataBtn')}</span>
              </button>
            )}

          </div>

          {autoStorySettings}
          </>)}
          {section === 'danger' && (<>

          {((onDeleteAccount && ownAccount) || dangerZoneExtra) && (
            <div id="musbook-danger-zone" className="scroll-mt-20 border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:bg-transparent lg:px-0">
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
                className="mt-4 flex w-full items-center justify-center gap-2 h-11 rounded-full border border-red-400/35 bg-[#111111] text-sm font-semibold text-red-200 transition hover:bg-red-500/10"
              >
                <Trash2 size={14} />
                <span>{t('deleteAccountBtn')}</span>
              </button>
              </>)}
            </div>
          )}

          </>)}
        </div>
      )}

          {isOwnMuse && (
          <footer className="mt-6 border-t border-white/10 px-4 pb-2 pt-6 text-center">
            <nav className="flex flex-nowrap items-center justify-center gap-x-3 text-[11px] text-white/55">
              <a href="https://facebook.com/thisis.the.coding.guy" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 hover:text-white"><svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 21v-7h2.4l.4-3h-2.8V9.1c0-.9.3-1.5 1.6-1.5h1.3V4.9c-.3 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5V11H8.5v3H11v7h2.5z"/></svg>Facebook/tcg<ArrowUpRight size={11} className="opacity-60" /></a>
              <a href="https://instagram.com/thisis_the_coding_guy" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 hover:text-white"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="0.6" fill="currentColor" stroke="none"/></svg>Instagram/tcg<ArrowUpRight size={11} className="opacity-60" /></a>
              <a href="https://www.tiktok.com/@the_coding_guy8" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 hover:text-white"><svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.6 3c.4 2.2 1.8 3.6 4.4 3.8v3c-1.7 0-3.2-.5-4.4-1.4v6.3c0 3.5-2.4 5.8-5.7 5.8A5.6 5.6 0 0 1 5.2 15c0-3.2 2.6-5.7 6-5.5v3.1c-1.6-.3-3 .8-3 2.4 0 1.4 1.1 2.5 2.6 2.5 1.6 0 2.7-1.1 2.7-3V3h3.1z"/></svg>TikTok/tcg<ArrowUpRight size={11} className="opacity-60" /></a>
            </nav>
            <nav className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[12px] text-white/55">
              <a href="/terms" className="underline decoration-dotted underline-offset-4 hover:text-white">{t('legalTermsTitle')}</a>
              <a href="/privacy" className="underline decoration-dotted underline-offset-4 hover:text-white">{t('legalPrivacyTitle')}</a>
              
            </nav>
            <div className="mt-5">
              <p className="flex items-center justify-center gap-1.5 text-[12px] text-white/55"><Coffee size={13} />Hívj meg egy kávéra</p>
              <div className="mt-2.5 flex items-center justify-center gap-2.5">
                <a href="https://ko-fi.com/the_coding_guy" target="_blank" rel="noreferrer" aria-label="Ko-fi" className="flex h-9 items-center justify-center rounded-full border border-white/10 bg-[#111111] px-4"><img src="/support-me-on-kofi.svg" alt="Ko-fi" className="h-3.5 w-auto" /></a>
                <a href="https://revolut.me/musbook" target="_blank" rel="noreferrer" aria-label="Revolut" className="flex h-9 items-center justify-center rounded-full border border-white/10 bg-[#111111] px-4"><img src="/support-me-on-revolut.svg" alt="Revolut" className="h-[11px] w-auto" /></a>
              </div>
            </div>
            <p className="mt-5 text-[12px] leading-relaxed text-white/55">Musbook © 2026 · {t('legalRightsReserved')}</p>
          </footer>
          )}

      <InfoToast message={toastText} visible={toastVisible} bottomClass="bottom-[calc(5.5rem+env(safe-area-inset-bottom))]" />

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
        <BottomSheet fitContent ariaLabel={t('deleteAccountTitle')} onClose={closeDeleteModal} panelClassName="bg-[#000000] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4">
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
                    className="mt-2 w-full rounded-2xl border border-white/15 bg-[#111111] px-4 py-3 text-sm text-white outline-none placeholder-white/55 no-focus-outline focus:border-white/40"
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
                    className="relative w-full overflow-hidden rounded-full border border-red-400/40 bg-red-500/20 py-3 text-xs font-semibold text-red-100 transition hover:bg-red-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <span ref={deleteBlurRef} aria-hidden="true" className="report-option-blur delete-activate-blur" /><span ref={deleteRippleRef} aria-hidden="true" className="report-submit-ripple delete-activate-ripple" /><span className="relative z-[2]">{t('deleteAccountContinueBtn')}</span>
                  </button>
                  <button
                    type="button"
                    autoFocus
                    onClick={closeDeleteModal}
                    className="w-full h-11 rounded-full border border-white/15 bg-white/5 text-xs font-semibold text-white/85 transition hover:bg-white/10"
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
        </BottomSheet>
      )}
    </div>
  )
}
