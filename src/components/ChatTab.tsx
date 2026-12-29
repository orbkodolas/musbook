import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowDown, ArrowLeft, Lock, MessageCircle, Search, ShieldAlert, X } from 'lucide-react'
import { formatRelativeDate, formatShortClockOrDate } from '../utils/date'
import { groupConversations, groupAdminConversations, filterConversations } from '../utils/chatConversations'
import { getUnreadModeratorMessages } from '../utils/chatRead'
import { useAdminModeratorMessages } from '../hooks/useAdminModeratorMessages'
import { useChatScroll } from '../hooks/useChatScroll'
import ReactionBadge from './ReactionBadge'
import PostImage from './PostImage'
import LinkedContent from './LinkedContent'
import type { ChatMessage, OwnerSessionData } from '../types'

interface ChatTabProps {
  ownerSessionActive: boolean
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

interface DesktopChatAsideItem {
  id: string
  name: string
  avatarUrl: string
  ownerName?: string | null
  preview: string
  time: string
  unread?: boolean
  important?: boolean
  count?: number
}

function DesktopChatAside({
  title,
  items,
  selectedId,
  onSelect,
}: {
  title: string
  items: DesktopChatAsideItem[]
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  useEffect(() => {
    if (!selectedId) return
    document.querySelector(`[data-desktop-chat-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selectedId])

  return (
    <aside className="hidden min-h-0 overflow-y-auto border-r border-white/10 bg-[#0a0a0a] lg:block">
      <div className="sticky top-0 z-10 border-b border-white/[0.07] bg-[#0a0a0a]/95 px-5 py-4 backdrop-blur">
        <h2 className="text-[22px] font-bold tracking-tight text-white">{title}</h2>
      </div>
      <div className="py-2">
        {items.map((item) => (
          <button
            key={item.id}
            data-desktop-chat-id={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            aria-current={item.id === selectedId ? 'true' : undefined}
            className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-white/[0.06] ${item.id === selectedId ? 'bg-violet-500/[0.14]' : ''} ${item.important ? 'bg-red-500/[0.08]' : ''}`}
          >
            <img src={item.avatarUrl} alt={item.name} className="h-12 w-12 shrink-0 rounded-full object-cover" />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className={`truncate text-[15px] ${item.unread ? 'font-bold text-white' : 'font-medium text-white'}`}>{item.name}</span>
                <span className={`shrink-0 text-[12px] ${item.unread ? 'font-semibold text-violet-300' : 'text-white/55'}`}>{item.time}</span>
              </span>
              {item.ownerName && <span className="block truncate text-xs text-white/55">{item.ownerName}</span>}
              <span className="mt-0.5 flex items-center justify-between gap-2">
                <span className={`truncate text-[13px] ${item.unread ? 'font-semibold text-white' : 'text-white/55'}`}>{item.preview}</span>
                {item.count ? <span className="shrink-0 rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-bold text-white">{item.count}</span> : item.unread ? <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-violet-400" /> : null}
              </span>
            </span>
          </button>
        ))}
      </div>
    </aside>
  )
}

export default function ChatTab({
  ownerSessionActive,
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
  const [chatView, setChatView] = useState<'private' | 'moderator'>('private')
  const [selectedAdminPartnerId, setSelectedAdminPartnerId] = useState<string | null>(null)
  const [dismissedFocusNonce, setDismissedFocusNonce] = useState(0)
  const activeFocusedMessageId =
    focusedMessageId && focusedMessageNonce !== dismissedFocusNonce ? focusedMessageId : null

  const myMuseId = ownerSession.muse?.id || null
  // The red "Fontos" banner is an unread alert, not a history counter:
  // once the conversation is opened (readMap advances past the message),
  // it must disappear instead of staying forever.
  const importantMessages = getUnreadModeratorMessages(chats, myMuseId, readMap)
  const { adminMessages, adminTotal } = useAdminModeratorMessages({
    isAdmin: Boolean(ownerSession.isAdmin),
    ownerSessionActive,
    chatsLength: chats.length,
  })

  const conversations = useMemo(
    () => groupConversations(chats, myMuseId, readMap),
    [chats, myMuseId, readMap],
  )
  const adminConversations = useMemo(
    () => groupAdminConversations(adminMessages),
    [adminMessages],
  )
  const activeAdminGroup = adminConversations.find((c) => c.partnerId === selectedAdminPartnerId) || null
  const filteredConversations = useMemo(
    () => filterConversations(conversations, query),
    [conversations, query],
  )

  const activeGroup = useMemo(
    () => conversations.find((c) => c.partnerId === selectedPartnerId) || null,
    [conversations, selectedPartnerId],
  )

  const desktopPrivateItems: DesktopChatAsideItem[] = conversations.map((g) => ({
    id: g.partnerId,
    name: g.partnerDeleted ? t('deletedMuseName') : g.partner?.isModerator ? 'Musbook Moderator' : g.partner?.username || g.partner?.name || g.partnerId.slice(0, 8),
    avatarUrl: g.partnerDeleted ? '/avatar.webp' : g.partner?.avatarUrl || '/avatar.webp',
    ownerName: g.partner?.ownerName ? t('museOf', { owner: g.partner.ownerName }) : null,
    preview: g.lastMessage.isDeleted ? t('chatDeletedMessage') : `${g.lastMessage.fromId === myMuseId ? t('chatYouPrefix') : ''}${g.lastMessage.imageUrl ? `📷 ${t('chatImagePreview')}` : String(g.lastMessage.text || '').replace(/\[\[musbook-link:[a-f0-9]{32}\]\]/gi, t('externalLink'))}`,
    time: formatShortClockOrDate(g.lastAt, i18n.language),
    unread: g.unreadCount > 0,
    important: g.messages.some((m) => m.isModeratorMessage && m.toId === myMuseId),
  }))
  const desktopAdminItems: DesktopChatAsideItem[] = adminConversations.map((g) => ({
    id: g.partnerId,
    name: g.partner?.username || g.partner?.name || g.partnerId.slice(0, 8),
    avatarUrl: g.partner?.avatarUrl || '/avatar.webp',
    ownerName: g.partner?.ownerName ? t('museOf', { owner: g.partner.ownerName }) : null,
    preview: g.lastMessage?.text || '',
    time: formatShortClockOrDate(g.lastAt, i18n.language),
    count: g.messages.length,
  }))

  useEffect(() => {
    if (!activeGroup || !myMuseId) return
    if (activeGroup.lastAt > Number(readMap[activeGroup.partnerId] || 0)) {
      onMarkRead(activeGroup.partnerId, activeGroup.lastAt)
    }
  }, [activeGroup, myMuseId, readMap, onMarkRead])

  const {
    showScrollDown,
    setShowScrollDown,
    newIncomingWhileUp,
    setNewIncomingWhileUp,
    beginScrollTransition,
    isAtBottomRef,
    scrollToLatest,
  } = useChatScroll({
    activeGroup,
    activeAdminGroup,
    isAdmin: Boolean(ownerSession.isAdmin),
    chatView,
    activeFocusedMessageId,
    focusedMessageNonce,
  })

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
  }, [selectedPartnerId, selectedAdminPartnerId, beginScrollTransition, focusedMessageNonce, setNewIncomingWhileUp, setShowScrollDown])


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
      <div className="lg:grid lg:h-[calc(100dvh-8.5rem)] lg:grid-cols-[380px_minmax(0,1fr)] lg:overflow-hidden lg:border-x lg:border-white/10 lg:bg-[#000000]">
        <DesktopChatAside title={t('chatsTitle')} items={desktopPrivateItems} selectedId={selectedPartnerId} onSelect={(id) => { const group = conversations.find((g) => g.partnerId === id); if (!group) return; beginScrollTransition(`thread:private:${id}`); onMarkRead(id, group.lastAt); setSelectedPartnerId(id) }} />
        <div id="musbook-chat-thread-scroll" className="space-y-3 lg:min-w-0 lg:overflow-y-auto lg:px-6 lg:pb-8">
        <div className="sticky top-14 z-20 -mx-4 flex items-center gap-2.5 border-b border-white/[0.07] bg-[#000000] px-4 py-2.5 lg:top-0 lg:-mx-6 lg:bg-[#070707]/95 lg:px-6 lg:backdrop-blur">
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
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white/85 transition hover:bg-white/10 hover:text-white lg:hidden"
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
                    className={`max-w-[82%] rounded-[18px] lg:max-w-[560px] px-3.5 py-2.5 text-[15px] leading-6 transition-all duration-500 ${
                      m.id === activeFocusedMessageId
                        ? 'bg-violet-500/35 text-white ring-1 ring-violet-300/60'
                        : m.isModeratorMessage && !mine
                          ? 'bg-red-500/20 text-red-50'
                          : mine
                            ? 'bg-violet-600 text-white'
                            : 'bg-[#262626] text-white/95'
                    }`}
                  >
                    {m.imageUrl && (
                      <PostImage
                        src={m.imageUrl}
                        ownerSessionActive={ownerSessionActive}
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
                        ownerSessionActive={ownerSessionActive}
                        onSelectMuse={onSelectMuse}
                        isAuthorViewer={mine}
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
                    className="mt-1 px-1 text-[11px] text-white/55"
                  >
                    {label}
                  </time>
                </div>
              )
            })}
          </div>
        </div>

        <div className="mx-auto flex max-w-sm items-start justify-center gap-2 px-4 pb-2 pt-1 text-center text-xs leading-5 text-white/55">
          <Lock size={14} className="mt-0.5 shrink-0 text-white/55" />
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
            className="fixed bottom-24 left-1/2 z-20 flex -translate-x-1/2 lg:bottom-10 lg:left-auto lg:right-10 lg:translate-x-0 items-center gap-1.5 rounded-full border border-blue-400/40 bg-[#101010]/90 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_10px_30px_rgba(0,0,0,.65),0_0_20px_rgba(59,130,246,.28)] backdrop-blur-xl transition hover:border-blue-400/70 hover:bg-[#111936]"
          >
            <ArrowDown size={15} className="text-blue-300" />
            {newIncomingWhileUp > 0 && (
              <span className="rounded-full bg-blue-500 px-1.5 py-0.5 text-[11px] leading-none font-bold text-white">
                {newIncomingWhileUp}
              </span>
            )}
          </button>
        )}
        </div>
      </div>
    )
  }


  const chatTabs = ownerSession.isAdmin ? (
    <div className="mx-4 grid grid-cols-2 gap-1 rounded-full bg-[#171c28] p-1">
      <button type="button" onClick={() => { beginScrollTransition('list:private'); setChatView('private'); setSelectedAdminPartnerId(null) }} className={`whitespace-nowrap rounded-full px-2 py-2.5 text-sm font-semibold ${chatView === 'private' ? 'bg-white text-black' : 'text-white/70'}`}>{t('privateChats')}</button>
      <button type="button" onClick={() => { beginScrollTransition(activeAdminGroup ? `thread:moderator:${activeAdminGroup.partnerId}` : 'list:moderator'); setChatView('moderator') }} className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 py-2.5 text-sm font-semibold ${chatView === 'moderator' ? 'bg-red-500 text-white' : 'text-red-200/80'}`}>
        <ShieldAlert size={14} className="shrink-0" /><span className="truncate">{t('adminModeratorChat')}</span>
        <span className="rounded-full bg-black/30 px-1.5 py-0.5 text-[11px]">{adminTotal}</span>
      </button>
    </div>
  ) : null

  if (ownerSession.isAdmin && chatView === 'moderator' && activeAdminGroup) {
    const name = activeAdminGroup.partner?.username || activeAdminGroup.partner?.name || activeAdminGroup.partnerId.slice(0, 8)
    return (
      <div className="lg:grid lg:h-[calc(100dvh-8.5rem)] lg:grid-cols-[380px_minmax(0,1fr)] lg:overflow-hidden lg:border-x lg:border-white/10 lg:bg-[#000000]">
        <DesktopChatAside title={t('adminModeratorChat')} items={desktopAdminItems} selectedId={selectedAdminPartnerId} onSelect={(id) => { beginScrollTransition(`thread:moderator:${id}`); setSelectedAdminPartnerId(id) }} />
        <div id="musbook-chat-thread-scroll" className="space-y-3 lg:min-w-0 lg:overflow-y-auto lg:px-6 lg:pb-8 lg:pt-5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold tracking-tight text-white">{t('adminModeratorChat')}</h2>
          <span className="text-[12px] text-white/55">{t('chatsReadOnly')}</span>
        </div>
        {chatTabs}
        <div className="sticky top-14 z-20 -mx-4 flex items-center gap-2.5 border-b border-white/[0.07] bg-[#000000] px-4 py-2.5 lg:top-0 lg:-mx-6 lg:bg-[#070707]/95 lg:px-6 lg:backdrop-blur">
          <button type="button" onClick={() => { if (window.history.state?.musbookChatThread) window.history.back(); else { beginScrollTransition('list:moderator'); setSelectedAdminPartnerId(null) } }} aria-label={t('chatBackToList')} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white/85 transition hover:bg-white/10 hover:text-white lg:hidden"><ArrowLeft size={17} /></button>
          <img src={activeAdminGroup.partner?.avatarUrl || '/avatar.webp'} alt={name} className="h-10 w-10 rounded-full object-cover ring-1 ring-red-400/50" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{name}</p>
            {activeAdminGroup.partner?.ownerName && <p className="truncate text-xs text-white/50">{t('museOf', { owner: activeAdminGroup.partner.ownerName })}</p>}
          </div>
          <span className="ml-auto rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-bold text-white">Musbook Moderator</span>
        </div>
        <div className="rounded-[2rem] border border-red-400/25 bg-gradient-to-br from-red-500/10 via-white/5 to-fuchsia-500/10 p-4 backdrop-blur-2xl">
          <div className="space-y-2.5">
            {activeAdminGroup.messages.map((m) => {
              const { label, full, iso } = formatRelativeDate(m.createdAt, i18n.language)
              return (
                <div key={m.id} className="flex flex-col items-end">
                  <div className="max-w-[85%] rounded-2xl border border-red-400/40 bg-red-500/20 px-3.5 py-2.5 text-sm leading-relaxed text-red-50">
                    {m.imageUrl && <PostImage src={m.imageUrl} ownerSessionActive={ownerSessionActive} className={`w-full max-h-72 rounded-xl border border-white/10 object-cover ${m.text ? 'mb-2' : ''}`} />}
                    {m.text && <LinkedContent text={m.text} links={m.links} contentType="chat" contentId={m.id} ownerSessionActive={ownerSessionActive} onSelectMuse={onSelectMuse} textClassName="whitespace-pre-wrap break-words text-inherit" />}
                  </div>
                  <time dateTime={iso} title={full} className="mt-1 px-1 text-[11px] text-white/55">{label}</time>
                </div>
              )
            })}
          </div>
        </div>
        </div>
      </div>
    )
  }

  if (ownerSession.isAdmin && chatView === 'moderator') {
    return (
      <div className="lg:grid lg:h-[calc(100dvh-8.5rem)] lg:grid-cols-[380px_minmax(0,1fr)] lg:overflow-hidden lg:border-x lg:border-white/10 lg:bg-[#000000]">
        <div className="space-y-3 lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-white/10 lg:px-4 lg:pb-4 lg:pt-5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold tracking-tight text-white">{t('adminModeratorChat')}</h2>
          <span className="text-[12px] text-white/55">{t('chatsReadOnly')}</span>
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
                      <span className="shrink-0 text-[12px] text-white/55">{formatShortClockOrDate(g.lastAt, i18n.language)}</span>
                    </div>
                    {g.partner?.ownerName && <p className="truncate text-xs text-white/55">{t('museOf', { owner: g.partner.ownerName })}</p>}
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <p className="truncate text-xs text-white/55">{g.lastMessage?.text || ''}</p>
                      <span className="shrink-0 rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-bold text-white">{g.messages.length}</span>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        )}
        </div>
        <div className="hidden place-items-center px-10 text-center lg:grid">
          <div>
            <span className="mx-auto grid h-20 w-20 place-items-center rounded-full border border-white/10 bg-white/[0.04] text-white/55"><ShieldAlert size={34} /></span>
            <p className="mt-5 text-xl font-semibold text-white">{t('adminModeratorChat')}</p>
            <p className="mt-2 text-sm text-white/50">{t('chatsReadOnly')}</p>
          </div>
        </div>
      </div>
    )
  }

  // Messenger-style conversation inbox list
  return (
    <div className="-mx-4 bg-[#000000] pb-2 lg:mx-0 lg:grid lg:h-[calc(100dvh-8.5rem)] lg:grid-cols-[380px_minmax(0,1fr)] lg:overflow-hidden lg:border-x lg:border-white/10 lg:bg-[#000000] lg:pb-0">
      <div className="space-y-3 lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-white/10 lg:pb-4">
      <div className="flex items-center justify-between px-4 pt-3">
        <h2 className="text-[24px] font-bold tracking-tight text-white">{t('chatsTitle')}</h2>
        <span className="text-[12px] text-white/55">{t('chatsReadOnly')}</span>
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
            <span className="rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-bold text-white">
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
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/55"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('chatSearchPlaceholder')}
            className="h-11 w-full rounded-full bg-[#262626] pl-11 pr-10 text-[15px] text-white placeholder-white/55 outline-none focus:ring-1 focus:ring-violet-300/50"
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
                        <span className="ml-2 rounded-full bg-red-500 px-2 py-0.5 align-middle text-[11px] font-bold text-white">
                          {t('moderatorImportantTitle')}
                        </span>
                      )}
                    </p>
                    <span
                      className={`shrink-0 text-xs ${
                        isUnread ? 'font-semibold text-violet-300' : 'text-white/55'
                      }`}
                    >
                      {timeShort}
                    </span>
                  </div>

                  {g.partner?.ownerName && (
                    <p className="truncate text-xs text-white/55">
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
      <div className="hidden place-items-center px-10 text-center lg:grid">
        <div>
          <span className="mx-auto grid h-20 w-20 place-items-center rounded-full border border-white/10 bg-white/[0.04] text-white/55"><MessageCircle size={34} /></span>
          <p className="mt-5 text-xl font-semibold text-white">{t('chatsTitle')}</p>
          <p className="mt-2 text-sm text-white/50">{t('chatsReadOnly')}</p>
        </div>
      </div>
    </div>
  )
}
