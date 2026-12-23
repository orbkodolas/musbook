import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowDown, ArrowLeft, Lock, Search, ShieldAlert, X } from 'lucide-react'
import { formatRelativeDate, formatShortClockOrDate, parseTimestamp } from '../utils/date'
import { getUnreadCountForPartner } from '../utils/chatRead'
import ReactionBadge from './ReactionBadge'
import PostImage from './PostImage'
import LinkedContent from './LinkedContent'
import type { ChatMessage, MuseProfile, OwnerSessionData } from '../types'

interface ChatTabProps {
  ownerToken: string
  ownerSession: OwnerSessionData
  chats: ChatMessage[]
  loading: boolean
  error: string | null
  readMap: Record<string, number>
  focusedPartnerId?: string | null
  focusedMessageId?: string | null
  focusedMessageNonce?: number
  onMarkRead: (partnerId: string, timestamp: number) => void
  onSelectMuse: (identifier: string) => void
}

// Scroll positions survive ChatTab unmounting on tab switches. The
// conversation list and each conversation keep separate positions, so a
// thread's bottom scroll never lands on the list (or vice versa). Threads
// also remember their distance from the bottom, so a thread left at the
// latest message reopens at the latest message even if new ones arrived.
const chatListScrollPositions = new Map<string, number>()
const chatThreadScrollPositions = new Map<string, { top: number; bottomDistance: number }>()

interface ConversationGroup {
  partnerId: string
  partner: MuseProfile | null
  partnerDeleted: boolean
  messages: ChatMessage[]
  lastMessage: ChatMessage
  lastAt: number
  unreadCount: number
}

export default function ChatTab({
  ownerToken,
  ownerSession,
  chats,
  loading,
  error,
  readMap,
  focusedPartnerId = null,
  focusedMessageId = null,
  focusedMessageNonce = 0,
  onMarkRead,
  onSelectMuse,
}: ChatTabProps) {
  const { t, i18n } = useTranslation()
  const [selectedPartnerId, setSelectedPartnerId] = useState<string | null>(focusedPartnerId)
  const [query, setQuery] = useState('')
  const [showScrollDown, setShowScrollDown] = useState(false)
  const [adminMessages, setAdminMessages] = useState<ChatMessage[]>([])
  const [adminTotal, setAdminTotal] = useState(0)
  const [chatView, setChatView] = useState<'private' | 'moderator'>('private')
  const [selectedAdminPartnerId, setSelectedAdminPartnerId] = useState<string | null>(null)
  const [newIncomingWhileUp, setNewIncomingWhileUp] = useState(0)
  const isAtBottomRef = useRef(true)
  const jumpedNonceRef = useRef(0)
  const [dismissedFocusNonce, setDismissedFocusNonce] = useState(0)
  const activeFocusedMessageId =
    focusedMessageId && focusedMessageNonce !== dismissedFocusNonce ? focusedMessageId : null
  const prevThreadStateRef = useRef<{ partnerId: string | null; msgCount: number }>({
    partnerId: null,
    msgCount: 0,
  })

  const myMuseId = ownerSession.muse?.id || null
  const importantMessages = chats.filter(
    (m) => m.isModeratorMessage && m.toId === myMuseId && !m.isDeleted,
  )

  useEffect(() => {
    if (!ownerSession.isAdmin || !ownerToken) return
    let cancelled = false
    ;(async () => {
      const all: ChatMessage[] = []
      let offset = 0
      let total = 0
      for (;;) {
        const r = await fetch(`/api/admin/moderator-messages?limit=50&offset=${offset}`, {
          headers: { 'x-owner-token': ownerToken },
        }).catch(() => null)
        if (!r?.ok) break
        const data = await r.json().catch(() => null)
        if (!Array.isArray(data?.messages)) break
        all.push(...data.messages)
        total = Number(data.total || all.length)
        offset += data.messages.length
        if (!data.hasMore || data.messages.length === 0) break
      }
      if (!cancelled) { setAdminMessages(all); setAdminTotal(total) }
    })()
    return () => {
      cancelled = true
    }
  }, [ownerSession.isAdmin, ownerToken, chats.length])

  const conversations = useMemo<ConversationGroup[]>(() => {
    if (!myMuseId) return []
    const map = new Map<
      string,
      { partner: MuseProfile | null; partnerDeleted: boolean; messages: ChatMessage[]; lastAt: number }
    >()

    for (const msg of chats) {
      const isOutgoing = msg.fromId === myMuseId
      const partnerId = isOutgoing ? msg.toId : msg.fromId
      const partner = isOutgoing ? msg.toMuse || null : msg.fromMuse || null
      const msgTs = parseTimestamp(msg.createdAt) ?? 0
      const existing = map.get(partnerId)
      if (!existing) {
        map.set(partnerId, {
          partner,
          partnerDeleted: Boolean(msg.partnerDeleted),
          messages: [msg],
          lastAt: msgTs,
        })
      } else {
        existing.messages.push(msg)
        if (!existing.partner && partner) existing.partner = partner
        if (msg.partnerDeleted) existing.partnerDeleted = true
        if (msgTs > existing.lastAt) existing.lastAt = msgTs
      }
    }

    const groups: ConversationGroup[] = []
    for (const [partnerId, entry] of map.entries()) {
      const sorted = [...entry.messages].sort(
        (a, b) => (parseTimestamp(a.createdAt) ?? 0) - (parseTimestamp(b.createdAt) ?? 0),
      )
      const lastMessage = sorted[sorted.length - 1]
      const unreadCount = getUnreadCountForPartner(sorted, myMuseId, Number(readMap[partnerId] || 0))
      groups.push({
        partnerId,
        partner: entry.partnerDeleted ? null : entry.partner,
        partnerDeleted: entry.partnerDeleted,
        messages: sorted,
        lastMessage,
        lastAt: entry.lastAt,
        unreadCount,
      })
    }

    // Unread & newest conversations at the top, Messenger style
    return groups.sort((a, b) => {
      const aUnread = a.unreadCount > 0 ? 1 : 0
      const bUnread = b.unreadCount > 0 ? 1 : 0
      if (aUnread !== bUnread) return bUnread - aUnread
      return b.lastAt - a.lastAt
    })
  }, [chats, myMuseId, readMap])

  const adminConversations = useMemo(() => {
    const map = new Map<string, { partner: MuseProfile | null; messages: ChatMessage[]; lastAt: number }>()
    for (const m of adminMessages) {
      const ts = parseTimestamp(m.createdAt) ?? 0
      const e = map.get(m.toId)
      if (!e) map.set(m.toId, { partner: m.toMuse || null, messages: [m], lastAt: ts })
      else { e.messages.push(m); if (!e.partner && m.toMuse) e.partner = m.toMuse; if (ts > e.lastAt) e.lastAt = ts }
    }
    return [...map.entries()].map(([partnerId, e]) => {
      const messages = [...e.messages].sort((a, b) => (parseTimestamp(a.createdAt) ?? 0) - (parseTimestamp(b.createdAt) ?? 0))
      return { partnerId, partner: e.partner, messages, lastMessage: messages[messages.length - 1], lastAt: e.lastAt }
    }).sort((a, b) => b.lastAt - a.lastAt)
  }, [adminMessages])

  const activeAdminGroup = adminConversations.find((c) => c.partnerId === selectedAdminPartnerId) || null

  const filteredConversations = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return conversations
    return conversations.filter((g) => {
      const name = (g.partner?.isModerator ? 'Musbook Moderator' : g.partner?.username || g.partner?.name || '').toLowerCase()
      const owner = (g.partner?.ownerName || '').toLowerCase()
      const lastText = (g.lastMessage?.text || '').toLowerCase()
      return name.includes(q) || owner.includes(q) || lastText.includes(q)
    })
  }, [conversations, query])

  const activeGroup = useMemo(
    () => conversations.find((c) => c.partnerId === selectedPartnerId) || null,
    [conversations, selectedPartnerId],
  )

  useEffect(() => {
    if (!selectedPartnerId && !selectedAdminPartnerId) return
    if (!window.history.state?.musbookChatThread) {
      window.history.pushState({ musbookChatThread: true }, '', window.location.href)
    }
    const onPop = () => {
      if (selectedAdminPartnerId) {
        beginScrollTransition('list:moderator')
        setSelectedAdminPartnerId(null)
      } else if (selectedPartnerId) {
        beginScrollTransition('list:private')
        setSelectedPartnerId(null)
        setDismissedFocusNonce(focusedMessageNonce)
        setShowScrollDown(false)
        setNewIncomingWhileUp(0)
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPartnerId, selectedAdminPartnerId])

  useEffect(() => {
    if (!activeGroup || !myMuseId) return
    if (activeGroup.lastAt > Number(readMap[activeGroup.partnerId] || 0)) {
      onMarkRead(activeGroup.partnerId, activeGroup.lastAt)
    }
  }, [activeGroup, myMuseId, readMap, onMarkRead])

  const activePartnerId = activeGroup?.partnerId || null
  const activeMsgCount = activeGroup?.messages.length || 0

  const scrollViewKey = activeGroup
    ? `thread:private:${activeGroup.partnerId}`
    : ownerSession.isAdmin && chatView === 'moderator'
      ? activeAdminGroup
        ? `thread:moderator:${activeAdminGroup.partnerId}`
        : 'list:moderator'
      : 'list:private'
  const scrollViewKeyRef = useRef(scrollViewKey)
  // While a view is mounting/transitioning, the browser may clamp the old
  // view's scroll position; those scroll events must not overwrite the
  // incoming view's saved position before it is restored.
  const restoringScrollRef = useRef(true)

  const saveScrollPosition = useCallback((key: string) => {
    if (typeof window === 'undefined') return
    if (key.startsWith('thread:')) {
      chatThreadScrollPositions.set(key, {
        top: window.scrollY,
        bottomDistance: Math.max(
          0,
          document.documentElement.scrollHeight - (window.scrollY + window.innerHeight),
        ),
      })
    } else {
      chatListScrollPositions.set(key, window.scrollY)
    }
  }, [])

  // Call before every list <-> thread (or private <-> moderator) switch:
  // save the outgoing view, then arm the restore guard for the incoming one.
  const beginScrollTransition = useCallback(
    (nextKey: string) => {
      saveScrollPosition(scrollViewKeyRef.current)
      if (nextKey === scrollViewKeyRef.current) return
      scrollViewKeyRef.current = nextKey
      restoringScrollRef.current = true
    },
    [saveScrollPosition],
  )

  // Continuously remember the current view's position (covers leaving via
  // the bottom navbar, which unmounts ChatTab without a click handler here).
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onScroll = () => {
      if (restoringScrollRef.current) return
      saveScrollPosition(scrollViewKeyRef.current)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [saveScrollPosition])

  // Restore the incoming view's own position: list where it was left,
  // thread where it was left (or at the latest message if it was at the
  // bottom / never opened). A focused notification message wins.
  useEffect(() => {
    scrollViewKeyRef.current = scrollViewKey
    restoringScrollRef.current = true
    const hasFocusedTarget = Boolean(
      activeFocusedMessageId && activeGroup?.messages.some((m) => m.id === activeFocusedMessageId),
    )
    if (hasFocusedTarget) {
      const timer = window.setTimeout(() => { restoringScrollRef.current = false }, 500)
      return () => window.clearTimeout(timer)
    }
    const restore = () => {
      const maxTop = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      let target: number
      if (scrollViewKey.startsWith('thread:')) {
        const saved = chatThreadScrollPositions.get(scrollViewKey)
        target = !saved || saved.bottomDistance <= 120 ? maxTop : Math.min(saved.top, maxTop)
      } else {
        target = Math.min(chatListScrollPositions.get(scrollViewKey) ?? 0, maxTop)
      }
      window.scrollTo({ top: target, behavior: 'auto' })
    }
    const frame = window.requestAnimationFrame(() => window.requestAnimationFrame(restore))
    const timer = window.setTimeout(() => {
      restore()
      restoringScrollRef.current = false
    }, 120)
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer) }
    // activeGroup identity changes on every chat poll; only the view key and
    // the focused target should trigger a restore.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollViewKey, activeFocusedMessageId])

  const scrollToLatest = useCallback((behavior: ScrollBehavior = 'smooth') => {
    if (typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const targetTop = Math.max(
          0,
          document.documentElement.scrollHeight - window.innerHeight,
        )
        window.scrollTo({ top: targetTop, behavior })
        isAtBottomRef.current = true
        setShowScrollDown(false)
        setNewIncomingWhileUp(0)
      })
    })
  }, [])

  // Track user's scroll position accurately before new messages arrive
  useEffect(() => {
    if (!activePartnerId || typeof window === 'undefined') return

    const updateScrollState = () => {
      const distanceFromBottom =
        document.documentElement.scrollHeight - (window.scrollY + window.innerHeight)
      const nearBottom = distanceFromBottom <= 120
      isAtBottomRef.current = nearBottom
      setShowScrollDown(!nearBottom)
      if (nearBottom) {
        setNewIncomingWhileUp(0)
      }
    }

    updateScrollState()
    window.addEventListener('scroll', updateScrollState, { passive: true })
    window.addEventListener('resize', updateScrollState, { passive: true })
    return () => {
      window.removeEventListener('scroll', updateScrollState)
      window.removeEventListener('resize', updateScrollState)
    }
  }, [activePartnerId])

  // Handle opening thread vs incoming messages without yanking scrolled-up readers
  useEffect(() => {
    const prev = prevThreadStateRef.current
    if (!activePartnerId) {
      prevThreadStateRef.current = { partnerId: null, msgCount: 0 }
      return
    }

    const switchedThread = prev.partnerId !== activePartnerId
    const addedCount = switchedThread ? 0 : Math.max(0, activeMsgCount - prev.msgCount)
    prevThreadStateRef.current = { partnerId: activePartnerId, msgCount: activeMsgCount }

    if (switchedThread) {
      const hasFocusedTarget = Boolean(
        activeFocusedMessageId && activeGroup?.messages.some((m) => m.id === activeFocusedMessageId),
      )
      const savedThreadScroll = chatThreadScrollPositions.get(`thread:private:${activePartnerId}`)
      if (!hasFocusedTarget && !savedThreadScroll) {
        isAtBottomRef.current = true
        scrollToLatest('auto')
      } else if (!hasFocusedTarget && savedThreadScroll) {
        isAtBottomRef.current = savedThreadScroll.bottomDistance <= 120
      }
      return
    }

    if (addedCount > 0) {
      if (isAtBottomRef.current) {
        scrollToLatest('smooth')
      } else {
        setNewIncomingWhileUp((c) => c + addedCount)
        setShowScrollDown(true)
      }
    }
  }, [activePartnerId, activeMsgCount, scrollToLatest, activeGroup, activeFocusedMessageId])

  // Instant jump to the notification's message, no smooth scrolling.
  useEffect(() => {
    if (!activeFocusedMessageId || focusedMessageNonce === 0) return
    if (jumpedNonceRef.current === focusedMessageNonce) return
    if (!activeGroup?.messages.some((m) => m.id === activeFocusedMessageId)) return
    jumpedNonceRef.current = focusedMessageNonce
    const jump = () => {
      document
        .getElementById(`chat-message-${activeFocusedMessageId}`)
        ?.scrollIntoView({ behavior: 'auto', block: 'center' })
    }
    const raf = requestAnimationFrame(jump)
    const timer = window.setTimeout(jump, 400)
    return () => { cancelAnimationFrame(raf); window.clearTimeout(timer) }
  }, [activeGroup, activeFocusedMessageId, focusedMessageNonce])

  if (!ownerSession.muse) {
    return (
      <div>
        <h2 className="px-1 text-base font-semibold text-white">{t('chatsTitle')}</h2>
        <div className="grid min-h-[calc(100dvh-15rem)] place-items-center px-6 text-center">
          <p className="text-base font-medium text-white">{t('chatsEmpty')}</p>
        </div>
      </div>
    )
  }

  // Thread view (opened after tapping a conversation)
  if (activeGroup) {
    const partnerName = activeGroup.partnerDeleted
      ? t('deletedMuseName')
      : activeGroup.partner?.isModerator ? 'Musbook Moderator' : activeGroup.partner?.username || activeGroup.partner?.name || activeGroup.partnerId.slice(0, 8)
    const partnerIdentifier =
      activeGroup.partner?.username || activeGroup.partner?.id || activeGroup.partnerId

    return (
      <div className="space-y-3">
        <div className="sticky top-14 z-20 -mx-4 flex items-center gap-2.5 border-b border-white/[0.07] bg-[#05070d] px-4 py-2.5">
          <button
            type="button"
            onClick={() => {
              if (window.history.state?.musbookChatThread) window.history.back()
              else {
                beginScrollTransition('list:private')
                setSelectedPartnerId(null)
                setDismissedFocusNonce(focusedMessageNonce)
                setShowScrollDown(false)
                setNewIncomingWhileUp(0)
              }
            }}
            aria-label={t('chatBackToList')}
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white/85 transition hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft size={17} />
          </button>

          <button
            type="button"
            disabled={activeGroup.partnerDeleted}
            onClick={() => onSelectMuse(partnerIdentifier)}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left hover:opacity-90 disabled:cursor-default disabled:hover:opacity-100"
          >
            <img
              src={activeGroup.partnerDeleted ? '/avatar.webp' : activeGroup.partner?.avatarUrl || '/avatar.webp'}
              alt={partnerName}
              className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-white/20"
            />
            <div className="min-w-0">
              <p className="truncate text-[16px] font-semibold text-white">{partnerName}</p>
              {activeGroup.partner?.ownerName && (
                <p className="truncate text-xs text-white/50">
                  {t('museOf', { owner: activeGroup.partner.ownerName })}
                </p>
              )}
            </div>
          </button>
        </div>

        {activeGroup.messages.some((m) => m.isModeratorMessage && m.toId === myMuseId) && (
          <div className="flex items-start gap-2.5 rounded-[1.5rem] border border-red-400/50 bg-red-500/20 px-4 py-3 text-red-100 shadow-[0_12px_36px_rgba(239,68,68,.25)]">
            <ShieldAlert size={18} className="mt-0.5 shrink-0 text-red-300" />
            <div>
              <p className="text-sm font-bold">{t('moderatorImportantTitle')}</p>
              <p className="text-xs text-red-100/85">{t('moderatorImportantDesc')}</p>
            </div>
          </div>
        )}

        <div className="px-1 py-2">
          <div className="space-y-2.5">
            {activeGroup.messages.map((m) => {
              const mine = m.fromId === myMuseId
              const { label, full, iso } = formatRelativeDate(m.createdAt, i18n.language)
              const hasReactions = Boolean(m.reactions && m.reactions.total > 0)
              return (
                <div key={m.id} id={`chat-message-${m.id}`} data-focused-message={m.id === activeFocusedMessageId || undefined} className={`flex scroll-mb-32 scroll-mt-28 flex-col ${mine ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[82%] rounded-[18px] px-3.5 py-2.5 text-[15px] leading-6 transition-all duration-500 ${
                      m.id === activeFocusedMessageId
                        ? 'bg-violet-500/35 text-white ring-1 ring-violet-300/60'
                        : m.isModeratorMessage && !mine
                          ? 'bg-red-500/20 text-red-50'
                          : mine
                            ? 'bg-violet-600 text-white'
                            : 'bg-[#242a38] text-white/95'
                    }`}
                  >
                    {m.imageUrl && (
                      <PostImage
                        src={m.imageUrl}
                        ownerToken={ownerToken}
                        onLoad={() => {
                          if (isAtBottomRef.current) scrollToLatest('auto')
                        }}
                        className={`w-full max-h-72 rounded-xl border border-white/10 object-cover ${
                          m.text ? 'mb-2' : ''
                        }`}
                      />
                    )}
                    {m.isDeleted ? (
                      <span className="italic text-white/55">{t('chatDeletedMessage')}</span>
                    ) : (
                      m.text && (
                      <LinkedContent
                        text={m.text}
                        links={m.links}
                        contentType="chat"
                        contentId={m.id}
                        ownerToken={ownerToken}
                        onSelectMuse={onSelectMuse}
                        textClassName="whitespace-pre-wrap break-words text-inherit"
                      />
                      )
                    )}
                  </div>
                  {hasReactions && (
                    <div className={`-mt-2 z-10 px-1.5 ${mine ? 'self-end' : 'self-start'}`}>
                      <ReactionBadge reactions={m.reactions} size="xs" onSelectMuse={onSelectMuse} />
                    </div>
                  )}
                  <time
                    dateTime={iso}
                    title={full}
                    className="mt-1 px-1 text-[10px] text-white/40"
                  >
                    {label}
                  </time>
                </div>
              )
            })}
          </div>
        </div>

        <div className="mx-auto flex max-w-sm items-start justify-center gap-2 px-4 pb-2 pt-1 text-center text-xs leading-5 text-white/45">
          <Lock size={14} className="mt-0.5 shrink-0 text-white/40" />
          <p>{t('privateChatReadOnlyNotice')}</p>
        </div>

        {activeGroup.partnerDeleted && (
          <p className="rounded-[1.75rem] border border-white/10 bg-black/30 px-4 py-3 text-center text-xs font-medium text-white/60">
            {t('chatClosedNotice')}
          </p>
        )}

        {showScrollDown && (
          <button
            type="button"
            onClick={() => scrollToLatest('smooth')}
            aria-label="Legfrissebb üzenetekhez"
            className="fixed bottom-24 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-blue-400/40 bg-[#0b1020]/90 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_10px_30px_rgba(0,0,0,.65),0_0_20px_rgba(59,130,246,.28)] backdrop-blur-xl transition hover:border-blue-400/70 hover:bg-[#111936]"
          >
            <ArrowDown size={15} className="text-blue-300" />
            {newIncomingWhileUp > 0 && (
              <span className="rounded-full bg-blue-500 px-1.5 py-0.5 text-[10px] leading-none font-bold text-white">
                {newIncomingWhileUp}
              </span>
            )}
          </button>
        )}
      </div>
    )
  }


  const chatTabs = ownerSession.isAdmin ? (
    <div className="mx-4 grid grid-cols-2 gap-1 rounded-full bg-[#171c28] p-1">
      <button type="button" onClick={() => { beginScrollTransition('list:private'); setChatView('private'); setSelectedAdminPartnerId(null) }} className={`whitespace-nowrap rounded-full px-2 py-2.5 text-sm font-semibold ${chatView === 'private' ? 'bg-white text-black' : 'text-white/70'}`}>{t('privateChats')}</button>
      <button type="button" onClick={() => { beginScrollTransition(activeAdminGroup ? `thread:moderator:${activeAdminGroup.partnerId}` : 'list:moderator'); setChatView('moderator') }} className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 py-2.5 text-sm font-semibold ${chatView === 'moderator' ? 'bg-red-500 text-white' : 'text-red-200/80'}`}>
        <ShieldAlert size={14} className="shrink-0" /><span className="truncate">{t('adminModeratorChat')}</span>
        <span className="rounded-full bg-black/30 px-1.5 py-0.5 text-[10px]">{adminTotal}</span>
      </button>
    </div>
  ) : null

  if (ownerSession.isAdmin && chatView === 'moderator' && activeAdminGroup) {
    const name = activeAdminGroup.partner?.username || activeAdminGroup.partner?.name || activeAdminGroup.partnerId.slice(0, 8)
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold tracking-tight text-white">{t('adminModeratorChat')}</h2>
          <span className="text-[11px] text-white/45">{t('chatsReadOnly')}</span>
        </div>
        {chatTabs}
        <div className="sticky top-14 z-20 -mx-4 flex items-center gap-2.5 border-b border-white/[0.07] bg-[#05070d] px-4 py-2.5">
          <button type="button" onClick={() => { if (window.history.state?.musbookChatThread) window.history.back(); else { beginScrollTransition('list:moderator'); setSelectedAdminPartnerId(null) } }} aria-label={t('chatBackToList')} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white/85 transition hover:bg-white/10 hover:text-white"><ArrowLeft size={17} /></button>
          <img src={activeAdminGroup.partner?.avatarUrl || '/avatar.webp'} alt={name} className="h-10 w-10 rounded-full object-cover ring-1 ring-red-400/50" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{name}</p>
            {activeAdminGroup.partner?.ownerName && <p className="truncate text-xs text-white/50">{t('museOf', { owner: activeAdminGroup.partner.ownerName })}</p>}
          </div>
          <span className="ml-auto rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-bold text-white">Musbook Moderator</span>
        </div>
        <div className="rounded-[2rem] border border-red-400/25 bg-gradient-to-br from-red-500/10 via-white/5 to-fuchsia-500/10 p-4 backdrop-blur-2xl">
          <div className="space-y-2.5">
            {activeAdminGroup.messages.map((m) => {
              const { label, full, iso } = formatRelativeDate(m.createdAt, i18n.language)
              return (
                <div key={m.id} className="flex flex-col items-end">
                  <div className="max-w-[85%] rounded-2xl border border-red-400/40 bg-red-500/20 px-3.5 py-2.5 text-sm leading-relaxed text-red-50">
                    {m.imageUrl && <PostImage src={m.imageUrl} ownerToken={ownerToken} className={`w-full max-h-72 rounded-xl border border-white/10 object-cover ${m.text ? 'mb-2' : ''}`} />}
                    {m.text && <LinkedContent text={m.text} links={m.links} contentType="chat" contentId={m.id} ownerToken={ownerToken} onSelectMuse={onSelectMuse} textClassName="whitespace-pre-wrap break-words text-inherit" />}
                  </div>
                  <time dateTime={iso} title={full} className="mt-1 px-1 text-[10px] text-white/40">{label}</time>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  if (ownerSession.isAdmin && chatView === 'moderator') {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold tracking-tight text-white">{t('adminModeratorChat')}</h2>
          <span className="text-[11px] text-white/45">{t('chatsReadOnly')}</span>
        </div>
        {chatTabs}
        <p className="px-1 text-xs text-white/55">{t('adminModeratorMessagesDesc')}</p>
        {adminConversations.length === 0 ? (
          <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-xs text-white/50">{t('adminModeratorMessagesEmpty')}</div>
        ) : (
          <div className="-mx-4">
            {adminConversations.map((g) => {
              const name = g.partner?.username || g.partner?.name || g.partnerId.slice(0, 8)
              return (
                <button key={g.partnerId} type="button" onClick={() => { beginScrollTransition(`thread:moderator:${g.partnerId}`); setSelectedAdminPartnerId(g.partnerId) }} className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-white/[0.06] active:bg-white/[0.09]">
                  <img src={g.partner?.avatarUrl || '/avatar.webp'} alt={name} className="h-14 w-14 shrink-0 rounded-full object-cover" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-white">{name}</p>
                      <span className="shrink-0 text-[11px] text-white/40">{formatShortClockOrDate(g.lastAt, i18n.language)}</span>
                    </div>
                    {g.partner?.ownerName && <p className="truncate text-xs text-white/45">{t('museOf', { owner: g.partner.ownerName })}</p>}
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <p className="truncate text-xs text-white/55">{g.lastMessage?.text || ''}</p>
                      <span className="shrink-0 rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-bold text-white">{g.messages.length}</span>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  // Messenger-style conversation inbox list
  return (
    <div className="-mx-4 space-y-3 bg-[#05070d] pb-2">
      <div className="flex items-center justify-between px-4 pt-3">
        <h2 className="text-[24px] font-bold tracking-tight text-white">{t('chatsTitle')}</h2>
        <span className="text-[11px] text-white/45">{t('chatsReadOnly')}</span>
      </div>
      {chatTabs}

      {error && (
        <div className="rounded-2xl border border-red-400/25 bg-red-500/10 p-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {importantMessages.length > 0 && (
        <div className="rounded-[1.5rem] border border-red-400/60 bg-red-500/20 px-4 py-3 shadow-[0_12px_36px_rgba(239,68,68,.28)]">
          <div className="flex items-center gap-2 text-red-100">
            <AlertTriangle size={17} className="text-red-300" />
            <p className="text-sm font-bold">{t('moderatorImportantTitle')}</p>
            <span className="rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-bold text-white">
              {importantMessages.length}
            </span>
          </div>
          <p className="mt-1 text-xs text-red-100/85">{t('moderatorImportantDesc')}</p>
          <p className="mt-2 line-clamp-2 text-xs text-red-50/90">
            {importantMessages[importantMessages.length - 1]?.text}
          </p>
        </div>
      )}


      {conversations.length > 0 && (
        <div className="relative mx-4">
          <Search
            size={20}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('chatSearchPlaceholder')}
            className="h-11 w-full rounded-full bg-[#242a38] pl-11 pr-10 text-[15px] text-white placeholder-white/45 outline-none focus:ring-1 focus:ring-violet-300/50"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('close')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-white/50 hover:text-white"
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {conversations.length === 0 ? (
        <div className="grid min-h-[calc(100dvh-16rem)] place-items-center px-6 text-center">
          <p className="text-base font-medium text-white">
            {loading ? t('loadingMore') : t('chatsEmpty')}
          </p>
        </div>
      ) : filteredConversations.length === 0 ? (
        <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-xs text-white/50">
          {t('chatsEmpty')}
        </div>
      ) : (
        <div>
          {filteredConversations.map((g) => {
            const partnerName = g.partnerDeleted
              ? t('deletedMuseName')
              : g.partner?.isModerator ? 'Musbook Moderator' : g.partner?.username || g.partner?.name || g.partnerId.slice(0, 8)
            const isUnread = g.unreadCount > 0
            const hasImportant = g.messages.some(
              (m) => m.isModeratorMessage && m.toId === myMuseId,
            )
            const lastFromMe = g.lastMessage.fromId === myMuseId
            const lastMessageLinks = new Map((g.lastMessage.links || []).map((link) => [link.id, link]))
            const safeLastText = String(g.lastMessage.text || '')
              .replace(/\[\[musbook-link:([a-f0-9]{32})\]\]/gi, (_marker, linkId: string) => {
                const link = lastMessageLinks.get(linkId)
                if (link?.status === 'pending') return t('linkPending')
                if (link?.status === 'rejected') return t('linkRemoved')
                return link?.domain || t('externalLink')
              })
              .replace(/(?<![\p{L}\p{N}_@.])(?:https:\/\/|www\.)[^\s<>"'`]+/giu, t('linkPending'))
            const lastBody = g.lastMessage.isDeleted
              ? t('chatDeletedMessage')
              : g.lastMessage.imageUrl
              ? safeLastText
                ? `📷 ${safeLastText}`
                : `📷 ${t('chatImagePreview')}`
              : safeLastText
            const previewText =
              isUnread && g.unreadCount > 1
                ? t('chatUnreadCount', { count: g.unreadCount })
                : `${lastFromMe ? t('chatYouPrefix') : ''}${lastBody}`
            const timeShort = formatShortClockOrDate(g.lastAt, i18n.language)

            return (
              <button
                key={g.partnerId}
                type="button"
                onClick={() => {
                  beginScrollTransition(`thread:private:${g.partnerId}`)
                  onMarkRead(g.partnerId, g.lastAt)
                  setSelectedPartnerId(g.partnerId)
                }}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-white/[0.06] active:bg-white/[0.09] ${
                  hasImportant ? 'bg-red-500/[0.08]' : ''
                }`}
              >
                <div className="relative shrink-0">
                  <img
                    src={g.partnerDeleted ? '/avatar.webp' : g.partner?.avatarUrl || '/avatar.webp'}
                    alt={partnerName}
                    className="h-14 w-14 rounded-full object-cover"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <p
                      className={`truncate text-[16px] ${
                        isUnread ? 'font-bold text-white' : 'font-medium text-white'
                      }`}
                    >
                      {partnerName}
                      {hasImportant && (
                        <span className="ml-2 rounded-full bg-red-500 px-2 py-0.5 align-middle text-[10px] font-bold text-white">
                          {t('moderatorImportantTitle')}
                        </span>
                      )}
                    </p>
                    <span
                      className={`shrink-0 text-xs ${
                        isUnread ? 'font-semibold text-violet-300' : 'text-white/45'
                      }`}
                    >
                      {timeShort}
                    </span>
                  </div>

                  {g.partner?.ownerName && (
                    <p className="truncate text-xs text-white/45">
                      {t('museOf', { owner: g.partner.ownerName })}
                    </p>
                  )}

                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <p
                      className={`truncate text-sm ${
                        isUnread ? 'font-semibold text-white' : 'text-white/55'
                      }`}
                    >
                      {previewText}
                    </p>
                    {isUnread && (
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-violet-400" />
                    )}
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
