import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Heart, MessageCircle, Reply, ShieldAlert, UserPlus } from 'lucide-react'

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

const ICONS = {
  comment: MessageCircle,
  reply: Reply,
  reaction: Heart,
  friend: UserPlus,
  private: MessageCircle,
  moderation: ShieldAlert,
}

export default function NotificationsTab({
  ownerToken,
  myMuseId = null,
  onOpen,
  onSeen,
}: {
  ownerToken: string
  myMuseId?: string | null
  onOpen: (item: OwnerNotification) => Promise<void> | void
  onSeen: () => void
}) {
  const { t } = useTranslation()
  const [items, setItems] = useState<OwnerNotification[] | null>(null)
  const [error, setError] = useState(false)
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [openingId, setOpeningId] = useState<string | null>(null)
  // lastSeenAt from the first page: keeps unread markers stable while
  // paging, even though opening the bell already marked everything seen.
  const [seenBefore, setSeenBefore] = useState<number | null>(null)

  useEffect(() => {
    let active = true
    fetch('/api/owner/notifications?limit=20&offset=0', { headers: { 'x-owner-token': ownerToken } })
      .then(async (r) => {
        if (!r.ok) throw new Error('load')
        return r.json()
      })
      .then((data) => {
        if (!active) return
        setItems(Array.isArray(data.items) ? data.items : [])
        setNextOffset(typeof data.nextOffset === 'number' ? data.nextOffset : null)
        setSeenBefore(typeof data.lastSeenAt === 'number' ? data.lastSeenAt : null)
        void fetch('/api/owner/notifications/seen', {
          method: 'POST',
          headers: { 'x-owner-token': ownerToken },
        }).then(onSeen).catch(() => {})
      })
      .catch(() => active && setError(true))
    return () => { active = false }
  }, [ownerToken, onSeen])

  const loadMore = () => {
    if (nextOffset == null || loadingMore) return
    setLoadingMore(true)
    const seenParam = seenBefore ? `&seenBefore=${seenBefore}` : ''
    fetch(`/api/owner/notifications?limit=20&offset=${nextOffset}${seenParam}`, { headers: { 'x-owner-token': ownerToken } })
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
        setNextOffset(typeof data.nextOffset === 'number' ? data.nextOffset : null)
      })
      .catch(() => setError(true))
      .finally(() => setLoadingMore(false))
  }

  if (error) return <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/60">{t('notificationsLoadError')}</div>
  if (!items) return <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/60">…</div>
  if (items.length === 0) return <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/60">{t('notificationsEmpty')}</div>

  return (
    <div className="space-y-2">
      <h2 className="px-1 pb-1 text-base font-semibold text-white">{t('notificationsTitle')}</h2>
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
            onClick={() => { setOpeningId(item.id); void Promise.resolve(onOpen(item)).finally(() => setOpeningId(null)) }}
            className={`flex w-full items-start gap-3 rounded-3xl border p-3.5 text-left backdrop-blur-xl transition hover:bg-white/10 disabled:opacity-60 ${item.important ? 'border-red-400/40 bg-red-500/10' : item.unread ? 'border-blue-400/40 bg-blue-500/10' : 'border-white/15 bg-white/5'}`}
          >
            {item.actor?.avatarUrl ? (
              <img src={item.actor.avatarUrl} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
            ) : (
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10"><Icon size={18} /></span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-white">
                <strong>{actorName}</strong> {phrase}{item.emoji ? ` ${item.emoji}` : ''}
              </span>
              {quote && <span className="mt-0.5 block text-xs leading-relaxed text-white/65 line-clamp-2">„{quote}”</span>}
              {showPostContext && <span className="mt-0.5 block truncate text-[11px] text-white/40">{t('notification_post_context', { snippet: item.postSnippet })}</span>}
              <span className="mt-0.5 block text-[11px] text-white/40">
                {new Date(item.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </span>
            </span>
            <span className="mt-1 flex shrink-0 flex-col items-center gap-1.5">
              {openingId === item.id ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-blue-400" aria-label={t('loadingMore')} /> : <Icon size={16} className="text-white/40" />}
              {item.unread && <span aria-label={t('notificationsUnread')} title={t('notificationsUnread')} className="h-2.5 w-2.5 rounded-full bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.9)]" />}
            </span>
          </button>
        )
      })}
      {nextOffset != null && (
        <button
          type="button"
          onClick={loadMore}
          disabled={loadingMore}
          className="w-full rounded-3xl border border-white/15 bg-white/5 p-3.5 text-center text-sm text-white/70 backdrop-blur-xl transition hover:bg-white/10 disabled:opacity-50"
        >
          {loadingMore ? '…' : t('notificationsLoadMore')}
        </button>
      )}
    </div>
  )
}
