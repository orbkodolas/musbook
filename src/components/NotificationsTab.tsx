import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import gsap from 'gsap'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { fetchJsonWithEtag } from '../utils/queryFetch'
import { useTranslation } from 'react-i18next'
import { Check, CheckCheck, Heart, ListFilter, MessageCircle, Pin, Reply, ShieldAlert, UserPlus, X } from 'lucide-react'
import BottomSheet from './BottomSheet'

export interface OwnerNotification {
  id: string
  category: 'comment' | 'reply' | 'reaction' | 'friend' | 'private' | 'moderation'
  kind?: string | null
  reason?: string | null
  affected?: boolean
  friendStatus?: 'pending' | 'accepted' | 'rejected' | null
  message?: string | null
  postAuthorId?: string | null
  postAuthorName?: string | null
  postSnippet?: string | null
  targetType?: string | null
  mediaKind?: string | null
  humanAuthor?: boolean
  targetSnippet?: string | null
  actor: { id: string | null; username: string | null; name: string | null; avatarUrl: string | null } | null
  senderName: string | null
  text: string | null
  emoji: string | null
  postId: string | null
  sourceType: string | null
  sourceId: string | null
  important: boolean
  unread?: boolean
  createdAt: number
}

export interface SystemNotification {
  id: string
  ownerId: string | null
  pinned: boolean
  actionType: string | null
  titleHu: string
  titleEn: string
  bodyHu: string
  bodyEn: string
  createdAt: number
  expiresAt: number | null
  readAt: number | null
  decision: 'accepted' | 'rejected' | null
  decidedAt: number | null
  unread?: boolean
}

const ICONS = {
  comment: MessageCircle,
  reply: Reply,
  reaction: Heart,
  friend: UserPlus,
  private: MessageCircle,
  moderation: ShieldAlert,
}

type Panel = 'community' | 'musbook'
type NotificationFilter = 'all' | 'unread' | 'read'

export default function NotificationsTab({
  myMuseId = null,
  onOpen,
  onUnreadCount,
}: {
  myMuseId?: string | null
  // Resolves true only when the target was actually opened and the
  // notification was marked read server-side.
  onOpen: (item: OwnerNotification) => Promise<boolean | void> | boolean | void
  onUnreadCount?: (count: number) => void
}) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [panel, setPanel] = useState<Panel>('community')
  const [communityFilter, setCommunityFilter] = useState<NotificationFilter>('all')
  const [systemFilter, setSystemFilter] = useState<NotificationFilter>('all')
  const [markingAll, setMarkingAll] = useState(false)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [selectedSystem, setSelectedSystem] = useState<SystemNotification | null>(null)
  const [deciding, setDeciding] = useState(false)
  const [moderatorPin, setModeratorPin] = useState<string | null>(null)
  const [pinCopied, setPinCopied] = useState(false)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)

  interface NotificationPage {
    items: OwnerNotification[]
    systemItems: SystemNotification[]
    nextOffset: number | null
    communityUnreadCount: number
    officialUnreadCount: number
    unreadCount: number
  }

  const query = useInfiniteQuery({
    queryKey: ['notifications', communityFilter, systemFilter],
    initialPageParam: 0,
    staleTime: 15_000,
    queryFn: ({ pageParam }) => fetchJsonWithEtag<NotificationPage>(
      `notifications:${pageParam}`,
      `/api/owner/notifications?limit=20&offset=${pageParam}&communityFilter=${communityFilter}&systemFilter=${systemFilter}`,
      {},
    ),
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
  })
  const pages = query.data?.pages || []
  const items = useMemo(() => {
    if (!query.data) return null
    const seen = new Set<string>()
    return (query.data.pages || []).flatMap((page) => page.items || []).filter((item) => {
      if (seen.has(item.id)) return false
      seen.add(item.id)
      return true
    }).sort((a, b) => Number(Boolean(b.unread)) - Number(Boolean(a.unread)) || b.createdAt - a.createdAt)
  }, [query.data])
  const latestPage = pages[pages.length - 1]
  const systemItems = useMemo(() => [...(latestPage?.systemItems || [])].filter((item) => item.actionType !== 'birth_date_required').sort((a, b) => Number(Boolean(b.unread)) - Number(Boolean(a.unread)) || b.createdAt - a.createdAt), [latestPage])
  const communityUnread = latestPage?.communityUnreadCount || 0
  const officialUnread = latestPage?.officialUnreadCount || 0
  const error = query.isError && !query.data
  const loadingMore = query.isFetchingNextPage

  useEffect(() => {
    if (typeof latestPage?.unreadCount === 'number') onUnreadCount?.(latestPage.unreadCount)
  }, [latestPage?.unreadCount, onUnreadCount])

  const updateCachedPage = useCallback((update: (page: NotificationPage) => NotificationPage) => {
    queryClient.setQueriesData({ queryKey: ['notifications'] }, (old: { pages: NotificationPage[]; pageParams: number[] } | undefined) => {
      if (!old) return old
      return { ...old, pages: old.pages.map(update) }
    })
  }, [queryClient])

  const applyCounts = useCallback((data: Record<string, unknown>) => {
    if (typeof data.unreadCount === 'number') onUnreadCount?.(data.unreadCount)
    updateCachedPage((page) => ({
      ...page,
      communityUnreadCount: typeof data.communityUnreadCount === 'number' ? data.communityUnreadCount : page.communityUnreadCount,
      officialUnreadCount: typeof data.officialUnreadCount === 'number' ? data.officialUnreadCount : page.officialUnreadCount,
      unreadCount: typeof data.unreadCount === 'number' ? data.unreadCount : page.unreadCount,
    }))
  }, [onUnreadCount, updateCachedPage])

  const loadMore = () => {
    if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage()
  }

  const openCommunity = async (item: OwnerNotification) => {
    if (openingId != null) return
    setOpeningId(item.id)
    try {
      const opened = await onOpen(item)
      if (opened === true && item.unread) {
        updateCachedPage((page) => ({
          ...page,
          items: page.items.map((entry) => (entry.id === item.id ? { ...entry, unread: false } : entry)),
          communityUnreadCount: Math.max(0, page.communityUnreadCount - 1),
          unreadCount: Math.max(0, page.unreadCount - 1),
        }))
      }
    } finally {
      setOpeningId(null)
    }
  }

  const openSystem = (item: SystemNotification) => {
    setModeratorPin(null)
    setSelectedSystem(item)
    // Informational items become read on open. Action-required items stay
    // unread until a decision, which the server also enforces.
    void fetch(`/api/owner/system-notifications/${encodeURIComponent(item.id)}/read`, {
      method: 'POST',
    })
      .then(async (r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.item) return
        updateCachedPage((page) => ({ ...page, systemItems: page.systemItems.map((entry) => (entry.id === item.id ? data.item : entry)) }))
        setSelectedSystem((prev) => (prev?.id === item.id ? data.item : prev))
        applyCounts(data)
      })
      .catch(() => {})
  }

  const decideSystem = async (decision: 'accepted' | 'rejected') => {
    if (!selectedSystem || deciding) return
    setDeciding(true)
    try {
      const r = await fetch(`/api/owner/system-notifications/${encodeURIComponent(selectedSystem.id)}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      })
      const data = r.ok ? await r.json().catch(() => null) : null
      if (data?.item) {
        updateCachedPage((page) => ({ ...page, systemItems: page.systemItems.map((entry) => (entry.id === selectedSystem.id ? data.item : entry)) }))
        setSelectedSystem(data.item)
        applyCounts(data)
      }
      if (typeof data?.moderatorPin === 'string') { setModeratorPin(data.moderatorPin); setPinCopied(false) }
    } finally {
      setDeciding(false)
    }
  }

  const activeFilter = panel === 'community' ? communityFilter : systemFilter
  const filterBtnRefs = useRef<Array<HTMLButtonElement | null>>([])
  const filterIndicatorRef = useRef<HTMLSpanElement | null>(null)
  useLayoutEffect(() => {
    const idx = panel === 'musbook' ? 1 : 0
    const btn = filterBtnRefs.current[idx]
    const ind = filterIndicatorRef.current
    if (!btn || !ind) return
    gsap.to(ind, { x: btn.offsetLeft - 4, width: btn.offsetWidth, duration: 0.32, ease: 'power3.out', overwrite: 'auto' })
  }, [panel, communityUnread, officialUnread])
  const setActiveFilter = (filter: NotificationFilter) => {
    if (panel === 'community') setCommunityFilter(filter)
    else setSystemFilter(filter)
  }
  const canMarkAll = panel === 'community'
    ? communityUnread > 0
    : systemItems.some((item) => item.unread && !(item.actionType && !item.decision))

  const markAllRead = async () => {
    if (markingAll || !canMarkAll) return
    setMarkingAll(true)
    try {
      const r = await fetch('/api/owner/notifications/read-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ panel }),
      })
      const data = r.ok ? await r.json().catch(() => null) : null
      if (data) {
        applyCounts(data)
        await queryClient.invalidateQueries({ queryKey: ['notifications'] })
      }
    } finally {
      setMarkingAll(false)
    }
  }

  const isHu = i18n.language?.startsWith('hu')
  const systemTitle = (item: SystemNotification) => (isHu ? item.titleHu || item.titleEn : item.titleEn || item.titleHu)
  const systemBody = (item: SystemNotification) => (isHu ? item.bodyHu || item.bodyEn : item.bodyEn || item.bodyHu)
  const formatDate = (value: number) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })


  return (
    <div className="-mx-4 pb-32 lg:mx-0 lg:border-x lg:border-white/10 lg:pb-28">
      <h2 className="px-4 pb-1 pt-3 text-[20px] font-bold text-white lg:px-6 lg:pt-5 lg:text-[26px]">{t('notificationsTitle')}</h2>


      {error ? (
        <div className="px-4 py-10 text-center text-sm text-white/60">{t('notificationsLoadError')}</div>
      ) : !items ? (
        <div aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((item) => (
            <div key={item} className="flex items-start gap-3 border-b border-white/[0.07] bg-[#0e0e0e] px-4 py-3.5">
              <div className="skeleton-shimmer h-11 w-11 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-2 pt-0.5">
                <div className="skeleton-shimmer h-3.5 w-11/12 rounded-full" />
                <div className="skeleton-shimmer h-3.5 w-3/5 rounded-full" />
                <div className="skeleton-shimmer h-3 w-24 rounded-full" />
              </div>
              <div className="skeleton-shimmer mt-1 h-4 w-4 shrink-0 rounded-full" />
            </div>
          ))}
        </div>
      ) : panel === 'community' ? (
        items.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-white/60">{communityFilter === 'unread' ? t('notificationsNoUnread') : communityFilter === 'read' ? t('notificationsNoRead') : t('notificationsEmpty')}</div>
        ) : (
          <div className="content-fade-in">
            {items.map((item) => {
              const Icon = ICONS[item.category]
              const actorName = item.actor?.username || item.actor?.name || item.senderName || 'Musbook'
              const where = item.reason === 'own_post' || (myMuseId && item.postAuthorId === myMuseId)
                ? t('notification_where_own_post')
                : item.postAuthorName
                  ? t('notification_where_other_post', { name: item.postAuthorName })
                  : ''
              const phrase =
                item.kind === 'profile_media_like' || item.kind === 'profile_media_comment'
                  ? t(`notification_${item.kind}_${item.mediaKind === 'cover' ? 'cover' : 'avatar'}`)
                  : item.category === 'friend' && item.kind
                  ? t(`notification_${item.kind}`)
                  : item.category === 'reply'
                    ? t('notification_reply_detail', { where })
                    : item.category === 'comment' && item.kind === 'mention'
                      ? item.sourceType === 'post'
                        ? t('notification_mention_post')
                        : t('notification_mention_comment', { where })
                      : item.category === 'comment'
                        ? item.reason === 'own_post'
                          ? t('notification_comment_own_post')
                          : `${t('notification_comment')}${where}`
                        : item.category === 'reaction'
                          ? item.targetType === 'comment' || item.sourceType === 'comment'
                            ? t('notification_reaction_comment', { where })
                            : item.targetType === 'chat' || item.sourceType === 'chat'
                              ? t('notification_reaction_chat')
                              : t('notification_reaction_post')
                          : t(`notification_${item.category}`)
              const rawQuote = item.category !== 'friend' ? item.text : null
              const quote = rawQuote && rawQuote.length > 90 ? `${rawQuote.slice(0, 89)}…` : rawQuote
              const showPostContext = Boolean(
                item.postSnippet && quote && !item.postSnippet.startsWith(quote.slice(0, 40)) &&
                (item.category === 'reply' || item.category === 'comment' || item.category === 'reaction'),
              )
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={openingId != null}
                  onClick={() => void openCommunity(item)}
                  className={`flex w-full items-start gap-3 border-b border-white/[0.07] px-4 py-3.5 text-left transition hover:bg-white/[0.04] disabled:opacity-60 ${item.unread ? (item.important ? 'bg-red-500/[0.07]' : 'bg-white/[0.05]') : 'bg-[#0e0e0e] opacity-[0.58] hover:opacity-85'}`}
                >
                  {item.actor?.avatarUrl ? (
                    <img src={item.actor.avatarUrl} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" />
                  ) : (
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/10"><Icon size={19} /></span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] leading-snug text-white">
                      <strong>{actorName}</strong> {phrase}{item.emoji ? ` ${item.emoji}` : ''}
                    </span>
                    {quote && <span className="mt-0.5 block text-[13px] leading-relaxed text-white/65 line-clamp-2">„{quote}”</span>}
                    {showPostContext && <span className="mt-0.5 block truncate text-[12px] text-white/55">{t('notification_post_context', { snippet: item.postSnippet })}</span>}
                    <span className="mt-0.5 block text-[12px] text-white/55">{formatDate(item.createdAt)}</span>
                  </span>
                  <span className="mt-1 flex shrink-0 flex-col items-center gap-1.5">
                    {openingId === item.id
                      ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-white" aria-label={t('loadingMore')} />
                      : <Icon size={16} className="text-white/55" />}
                    {item.unread && <span aria-label={t('notificationsUnread')} title={t('notificationsUnread')} className="h-2.5 w-2.5 rounded-full bg-white" />}
                  </span>
                </button>
              )
            })}
            {query.hasNextPage && (
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full border-b border-white/[0.07] bg-[#0e0e0e] px-4 py-3.5 text-center text-sm text-white/70 transition hover:bg-white/[0.04] disabled:opacity-50"
              >
                {loadingMore ? '…' : t('notificationsLoadMore')}
              </button>
            )}
          </div>
        )
      ) : systemItems.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-white/60">{systemFilter === 'unread' ? t('notificationsNoUnread') : systemFilter === 'read' ? t('notificationsNoRead') : t('notificationsMusbookEmpty')}</div>
      ) : (
        <div className="content-fade-in">
          {systemItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => openSystem(item)}
              className={`flex w-full items-start gap-3 border-b border-white/[0.07] px-4 py-3.5 text-left transition hover:bg-white/[0.04] ${item.unread ? 'bg-white/[0.05]' : 'bg-[#0e0e0e] opacity-[0.58] hover:opacity-85'}`}
            >
              <img src="/musbook-fav.png" alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[15px] font-semibold leading-snug text-white">
                  {item.pinned && <Pin size={14} className="shrink-0 text-white/75" aria-label={t('notificationsPinned')} />}
                  <span className="min-w-0">{systemTitle(item)}</span>
                </span>
                <span className="mt-0.5 block text-[13px] leading-relaxed text-white/65 line-clamp-2">{systemBody(item)}</span>
                {item.actionType && !item.decision && (
                  <span className="mt-1 block text-[12px] font-semibold text-amber-300">
                    {t('notificationsDecisionNeeded')}
                  </span>
                )}
                {item.decision && (
                  <span className="mt-1 block text-[12px] text-white/55">
                    {item.decision === 'accepted' ? t('notificationsDecisionAccepted') : t('notificationsDecisionRejected')}
                  </span>
                )}
                <span className="mt-0.5 block text-[12px] text-white/55">{formatDate(item.createdAt)}</span>
              </span>
              {item.unread && <span aria-label={t('notificationsUnread')} title={t('notificationsUnread')} className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-white" />}
            </button>
          ))}
        </div>
      )}


      {/* Floating filter capsule above the bottom navbar (mobile) /
          above the page bottom (desktop). */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(5.6rem+env(safe-area-inset-bottom))] z-20 flex justify-center px-4 lg:bottom-6">
        <div
          className="pointer-events-auto relative flex items-center gap-0.5 rounded-full border border-white/15 bg-[#101010]/90 p-1 shadow-[0_12px_36px_rgba(0,0,0,.55)] backdrop-blur-md"
          role="group"
          aria-label={t('notificationsTitle')}
        >
          <button type="button" onClick={() => setFilterMenuOpen((v) => !v)} aria-expanded={filterMenuOpen} aria-label={t('notificationsFilterAll')} className={`relative z-10 grid h-10 w-10 shrink-0 place-items-center rounded-full transition ${activeFilter !== 'all' || filterMenuOpen ? 'bg-white/12 text-white' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}><ListFilter size={18} aria-hidden="true" /></button><span className="relative z-10 mx-0.5 h-6 w-px shrink-0 bg-white/12" aria-hidden="true" />
          <span ref={filterIndicatorRef} aria-hidden="true" className="absolute bottom-1 left-1 top-1 rounded-full bg-white" style={{ width: 96 }} />
          {([['community', t('notificationsCommunityTab')], ['musbook', t('notificationsMusbookTab')]] as const).map(([value, label], filterIndex) => (
            <button
              key={value}
              type="button"
              ref={(el) => { filterBtnRefs.current[filterIndex] = el }}
              onClick={() => setPanel(value)}
              aria-pressed={panel === value}
              className={`relative z-10 min-h-10 shrink-0 rounded-full px-4 text-[13px] font-semibold transition-colors duration-300 ${panel === value ? 'text-black' : 'text-white/60 hover:text-white'}`}
            >
              <span className="relative">{label}{((value === 'community' ? communityUnread : officialUnread) > 0) && <span className={`absolute -right-2.5 -top-3.5 inline-grid min-w-4 place-items-center rounded-full px-1 text-[11px] font-bold leading-4 ${panel === value ? 'bg-black text-white' : 'bg-white text-black'}`}>{(value === 'community' ? communityUnread : officialUnread) > 9 ? '9+' : (value === 'community' ? communityUnread : officialUnread)}</span>}</span>
            </button>
          ))}
          <span className="relative z-10 mx-0.5 h-6 w-px shrink-0 bg-white/12" aria-hidden="true" />
          <button
            type="button"
            onClick={() => void markAllRead()}
            disabled={!canMarkAll || markingAll}
            aria-label={t('notificationsMarkAllRead')}
            title={t('notificationsMarkAllRead')}
            className="grid h-10 w-10 place-items-center rounded-full text-white/75 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:text-white/25 disabled:hover:bg-transparent"
          >
            <CheckCheck size={18} aria-hidden="true" />
          </button>
        </div>
        {filterMenuOpen && (
          <div className="pointer-events-auto absolute bottom-[calc(100%+0.6rem)] left-1/2 w-48 -translate-x-1/2 rounded-3xl border border-white/12 bg-[#101010]/95 p-1.5 shadow-[0_18px_50px_rgba(0,0,0,.6)] backdrop-blur-xl">
            {(['all', 'unread', 'read'] as NotificationFilter[]).map((filter) => (
              <button key={filter} type="button" onClick={() => { setActiveFilter(filter); setFilterMenuOpen(false) }} className={`flex w-full items-center justify-between rounded-full px-4 py-2.5 text-left text-sm font-semibold transition ${activeFilter === filter ? 'bg-white text-black' : 'text-white/75 hover:bg-white/[0.07] hover:text-white'}`}>
                <span>{filter === 'all' ? t('notificationsFilterAll') : filter === 'unread' ? t('notificationsFilterUnread') : t('notificationsFilterRead')}</span>
                {activeFilter === filter && <Check size={16} aria-hidden="true" />}
              </button>
            ))}
          </div>
        )}
      </div>

      {selectedSystem && (
        <BottomSheet fitContent ariaLabel={systemTitle(selectedSystem)} onClose={() => setSelectedSystem(null)} panelClassName="bg-[#101010] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4">
          {(closeSystem) => (
            <>
            <div className="flex items-start gap-3">
              <img src="/musbook-fav.png" alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" />
              <div className="min-w-0 flex-1">
                <h3 className="text-[18px] font-bold leading-snug text-white">{systemTitle(selectedSystem)}</h3>
                <p className="mt-0.5 text-[12px] text-white/55">
                  {selectedSystem.pinned ? `${t('notificationsPinned')} · ` : ''}{formatDate(selectedSystem.createdAt)}
                </p>
              </div>
              <button type="button" aria-label={t('close')} onClick={closeSystem} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/60 transition hover:bg-white/10 hover:text-white">
                <X size={19} />
              </button>
            </div>
            <p className="mt-4 whitespace-pre-wrap text-[15px] leading-relaxed text-white/85">{systemBody(selectedSystem)}</p>
            {selectedSystem.actionType && !selectedSystem.decision ? (
              <div className="mt-6 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={deciding}
                  onClick={() => void decideSystem('rejected')}
                  className="rounded-full border border-white/20 bg-white/[0.06] py-3 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
                >
                  {t('notificationsReject')}
                </button>
                <button
                  type="button"
                  disabled={deciding}
                  onClick={() => void decideSystem('accepted')}
                  className="rounded-full bg-white py-3 text-sm font-semibold text-black transition hover:bg-white/85 disabled:opacity-50"
                >
                  {t('notificationsAccept')}
                </button>
              </div>
            ) : moderatorPin ? (
              <div className="mt-6 rounded-2xl border border-white/15 bg-white/[0.05] px-4 py-4 text-center">
                <p className="text-sm font-semibold text-white">{t('moderatorPinTitle')}</p>
                <p className="mt-2 font-mono text-3xl font-bold tracking-[0.3em] text-white">{moderatorPin}</p>
                <p className="mt-2 text-[13px] leading-relaxed text-white/70">{t('moderatorPinHint')}</p>
                <button type="button" onClick={() => { void navigator.clipboard?.writeText(moderatorPin).then(() => setPinCopied(true)).catch(() => {}) }} className="mt-3 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black transition hover:bg-white/85">
                  {pinCopied ? t('moderatorPinCopied') : t('moderatorPinCopy')}
                </button>
              </div>
            ) : selectedSystem.decision ? (
              <p className="mt-6 rounded-2xl bg-white/[0.06] px-4 py-3 text-center text-sm text-white/65">
                {selectedSystem.decision === 'accepted' ? t('notificationsDecisionAccepted') : t('notificationsDecisionRejected')}
              </p>
            ) : null}
            </>
          )}
        </BottomSheet>
      )}
    </div>
  )
}
