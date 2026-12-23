import { useCallback, useEffect, useRef, useState } from 'react'
import gsap from 'gsap'
import { useTranslation } from 'react-i18next'
import { Bell, Heart, MessageCircle, Pin, Reply, ShieldAlert, UserPlus, X } from 'lucide-react'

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

export default function NotificationsTab({
  ownerToken,
  myMuseId = null,
  onOpen,
  onUnreadCount,
}: {
  ownerToken: string
  myMuseId?: string | null
  // Resolves true only when the target was actually opened and the
  // notification was marked read server-side.
  onOpen: (item: OwnerNotification) => Promise<boolean | void> | boolean | void
  onUnreadCount?: (count: number) => void
}) {
  const { t, i18n } = useTranslation()
  const [panel, setPanel] = useState<Panel>('community')
  const [items, setItems] = useState<OwnerNotification[] | null>(null)
  const [systemItems, setSystemItems] = useState<SystemNotification[]>([])
  const [communityUnread, setCommunityUnread] = useState(0)
  const [officialUnread, setOfficialUnread] = useState(0)
  const [error, setError] = useState(false)
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [selectedSystem, setSelectedSystem] = useState<SystemNotification | null>(null)
  const [deciding, setDeciding] = useState(false)
  const systemBackdropRef = useRef<HTMLButtonElement | null>(null)
  const systemPanelRef = useRef<HTMLDivElement | null>(null)

  const applyCounts = useCallback((data: Record<string, unknown>) => {
    if (typeof data.communityUnreadCount === 'number') setCommunityUnread(data.communityUnreadCount)
    if (typeof data.officialUnreadCount === 'number') setOfficialUnread(data.officialUnreadCount)
    if (typeof data.unreadCount === 'number') onUnreadCount?.(data.unreadCount)
  }, [onUnreadCount])

  useEffect(() => {
    let active = true
    // Opening the list deliberately marks nothing read.
    fetch('/api/owner/notifications?limit=20&offset=0', { headers: { 'x-owner-token': ownerToken } })
      .then(async (r) => {
        if (!r.ok) throw new Error('load')
        return r.json()
      })
      .then((data) => {
        if (!active) return
        setItems(Array.isArray(data.items) ? data.items : [])
        setSystemItems(Array.isArray(data.systemItems) ? data.systemItems : [])
        setNextOffset(typeof data.nextOffset === 'number' ? data.nextOffset : null)
        applyCounts(data)
      })
      .catch(() => active && setError(true))
    return () => { active = false }
  }, [ownerToken, applyCounts])

  const loadMore = () => {
    if (nextOffset == null || loadingMore) return
    setLoadingMore(true)
    fetch(`/api/owner/notifications?limit=20&offset=${nextOffset}`, { headers: { 'x-owner-token': ownerToken } })
      .then(async (r) => {
        if (!r.ok) throw new Error('load')
        return r.json()
      })
      .then((data) => {
        const page: OwnerNotification[] = Array.isArray(data.items) ? data.items : []
        setItems((prev) => {
          const known = new Set((prev || []).map((item) => item.id))
          return [...(prev || []), ...page.filter((item) => !known.has(item.id))]
        })
        if (Array.isArray(data.systemItems)) setSystemItems(data.systemItems)
        setNextOffset(typeof data.nextOffset === 'number' ? data.nextOffset : null)
        applyCounts(data)
      })
      .catch(() => setError(true))
      .finally(() => setLoadingMore(false))
  }

  const openCommunity = async (item: OwnerNotification) => {
    if (openingId != null) return
    setOpeningId(item.id)
    try {
      const opened = await onOpen(item)
      if (opened === true && item.unread) {
        setItems((prev) => (prev || []).map((entry) => (entry.id === item.id ? { ...entry, unread: false } : entry)))
        setCommunityUnread((count) => Math.max(0, count - 1))
      }
    } finally {
      setOpeningId(null)
    }
  }

  const openSystem = (item: SystemNotification) => {
    setSelectedSystem(item)
    // Informational items become read on open. Action-required items stay
    // unread until a decision, which the server also enforces.
    void fetch(`/api/owner/system-notifications/${encodeURIComponent(item.id)}/read`, {
      method: 'POST',
      headers: { 'x-owner-token': ownerToken },
    })
      .then(async (r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.item) return
        setSystemItems((prev) => prev.map((entry) => (entry.id === item.id ? data.item : entry)))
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
        headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      })
      const data = r.ok ? await r.json().catch(() => null) : null
      if (data?.item) {
        setSystemItems((prev) => prev.map((entry) => (entry.id === selectedSystem.id ? data.item : entry)))
        setSelectedSystem(data.item)
        applyCounts(data)
      }
    } finally {
      setDeciding(false)
    }
  }

  useEffect(() => {
    if (!selectedSystem) return
    const backdrop = systemBackdropRef.current
    const panel = systemPanelRef.current
    if (backdrop) gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.28, ease: 'power2.out', overwrite: 'auto' })
    if (panel) gsap.fromTo(panel, { yPercent: 105, force3D: true }, { yPercent: 0, force3D: true, duration: 0.55, ease: 'power3.out', overwrite: 'auto', clearProps: 'transform,willChange' })
  }, [selectedSystem?.id])

  const closeSystem = () => {
    const backdrop = systemBackdropRef.current
    const panel = systemPanelRef.current
    if (!panel) { setSelectedSystem(null); return }
    if (backdrop) gsap.to(backdrop, { opacity: 0, duration: 0.25, ease: 'power2.in', overwrite: 'auto' })
    gsap.to(panel, { yPercent: 105, force3D: true, duration: 0.38, ease: 'power3.in', overwrite: 'auto', onComplete: () => setSelectedSystem(null) })
  }

  const isHu = i18n.language?.startsWith('hu')
  const systemTitle = (item: SystemNotification) => (isHu ? item.titleHu || item.titleEn : item.titleEn || item.titleHu)
  const systemBody = (item: SystemNotification) => (isHu ? item.bodyHu || item.bodyEn : item.bodyEn || item.bodyHu)
  const formatDate = (value: number) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  const panelButton = (value: Panel, label: string, count: number) => (
    <button
      type="button"
      onClick={() => setPanel(value)}
      aria-pressed={panel === value}
      className={`flex min-h-12 flex-1 items-center justify-center px-3 py-3 text-[15px] font-semibold transition ${panel === value ? 'bg-[#171d2b] text-white' : 'bg-[#0e121d] text-white/50 hover:text-white/80'}`}
    >
      <span className="inline-flex items-center gap-1.5">
        {label}
        {count > 0 && (
          <span className="grid min-w-5 place-items-center rounded-full bg-violet-500 px-1 text-[11px] font-bold leading-5 text-white">
            {count > 9 ? '9+' : count}
          </span>
        )}
      </span>
    </button>
  )

  return (
    <div className="-mx-4">
      <h2 className="px-4 pb-1 pt-3 text-[20px] font-bold text-white">{t('notificationsTitle')}</h2>
      <div className="mt-2 flex w-full border-y border-white/10" role="tablist" aria-label={t('notificationsTitle')}>
        {panelButton('community', t('notificationsCommunityTab'), communityUnread)}
        {panelButton('musbook', t('notificationsMusbookTab'), officialUnread)}
      </div>

      {error ? (
        <div className="px-4 py-10 text-center text-sm text-white/60">{t('notificationsLoadError')}</div>
      ) : !items ? (
        <div className="px-4 py-10 text-center text-sm text-white/60">…</div>
      ) : panel === 'community' ? (
        items.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-white/60">{t('notificationsEmpty')}</div>
        ) : (
          <div>
            {items.map((item) => {
              const Icon = ICONS[item.category]
              const actorName = item.actor?.username || item.actor?.name || item.senderName || 'Musbook'
              const where = item.reason === 'own_post' || (myMuseId && item.postAuthorId === myMuseId)
                ? t('notification_where_own_post')
                : item.postAuthorName
                  ? t('notification_where_other_post', { name: item.postAuthorName })
                  : ''
              const phrase =
                item.category === 'friend' && item.kind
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
                  className={`flex w-full items-start gap-3 border-b border-white/[0.07] px-4 py-3.5 text-left transition hover:bg-white/[0.04] disabled:opacity-60 ${item.important ? 'bg-red-500/[0.07]' : item.unread ? 'bg-violet-500/[0.08]' : 'bg-[#0e121d]'}`}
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
                    {showPostContext && <span className="mt-0.5 block truncate text-[12px] text-white/40">{t('notification_post_context', { snippet: item.postSnippet })}</span>}
                    <span className="mt-0.5 block text-[12px] text-white/40">{formatDate(item.createdAt)}</span>
                  </span>
                  <span className="mt-1 flex shrink-0 flex-col items-center gap-1.5">
                    {openingId === item.id
                      ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-violet-400" aria-label={t('loadingMore')} />
                      : <Icon size={16} className="text-white/40" />}
                    {item.unread && <span aria-label={t('notificationsUnread')} title={t('notificationsUnread')} className="h-2.5 w-2.5 rounded-full bg-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.9)]" />}
                  </span>
                </button>
              )
            })}
            {nextOffset != null && (
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full border-b border-white/[0.07] bg-[#0e121d] px-4 py-3.5 text-center text-sm text-white/70 transition hover:bg-white/[0.04] disabled:opacity-50"
              >
                {loadingMore ? '…' : t('notificationsLoadMore')}
              </button>
            )}
          </div>
        )
      ) : systemItems.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-white/60">{t('notificationsMusbookEmpty')}</div>
      ) : (
        <div>
          {systemItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => openSystem(item)}
              className={`flex w-full items-start gap-3 border-b border-white/[0.07] px-4 py-3.5 text-left transition hover:bg-white/[0.04] ${item.unread ? 'bg-violet-500/[0.08]' : 'bg-[#0e121d]'}`}
            >
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-violet-500/20 text-violet-200">
                <Bell size={19} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[15px] font-semibold leading-snug text-white">
                  {item.pinned && <Pin size={14} className="shrink-0 text-violet-300" aria-label={t('notificationsPinned')} />}
                  <span className="min-w-0">{systemTitle(item)}</span>
                </span>
                <span className="mt-0.5 block text-[13px] leading-relaxed text-white/65 line-clamp-2">{systemBody(item)}</span>
                {item.actionType && !item.decision && (
                  <span className="mt-1 block text-[12px] font-semibold text-amber-300">{t('notificationsDecisionNeeded')}</span>
                )}
                {item.decision && (
                  <span className="mt-1 block text-[12px] text-white/45">
                    {item.decision === 'accepted' ? t('notificationsDecisionAccepted') : t('notificationsDecisionRejected')}
                  </span>
                )}
                <span className="mt-0.5 block text-[12px] text-white/40">{formatDate(item.createdAt)}</span>
              </span>
              {item.unread && <span aria-label={t('notificationsUnread')} title={t('notificationsUnread')} className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.9)]" />}
            </button>
          ))}
        </div>
      )}

      {selectedSystem && (
        <div className="fixed inset-0 z-[70] grid place-items-end sm:place-items-center" role="dialog" aria-modal="true" aria-label={systemTitle(selectedSystem)}>
          <button ref={systemBackdropRef} type="button" aria-label={t('close')} className="absolute inset-0 cursor-default bg-black/70" onClick={closeSystem} />
          <div ref={systemPanelRef} className="relative max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border-t border-white/10 bg-[#101827] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4 shadow-[0_-12px_32px_rgba(0,0,0,0.35)] [backface-visibility:hidden] [will-change:transform] sm:rounded-3xl sm:border">
            <div className="flex items-start gap-3">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-violet-500/20 text-violet-200"><Bell size={19} /></span>
              <div className="min-w-0 flex-1">
                <h3 className="text-[18px] font-bold leading-snug text-white">{systemTitle(selectedSystem)}</h3>
                <p className="mt-0.5 text-[12px] text-white/40">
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
                  className="rounded-full bg-violet-500 py-3 text-sm font-semibold text-white transition hover:bg-violet-400 disabled:opacity-50"
                >
                  {t('notificationsAccept')}
                </button>
              </div>
            ) : selectedSystem.decision ? (
              <p className="mt-6 rounded-2xl bg-white/[0.06] px-4 py-3 text-center text-sm text-white/65">
                {selectedSystem.decision === 'accepted' ? t('notificationsDecisionAccepted') : t('notificationsDecisionRejected')}
              </p>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
