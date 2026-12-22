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
  actor: { id: string | null; username: string | null; name: string | null; avatarUrl: string | null } | null
  senderName: string | null
  text: string | null
  emoji: string | null
  postId: string | null
  sourceType: string | null
  sourceId: string | null
  important: boolean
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
  onOpen,
  onSeen,
}: {
  ownerToken: string
  onOpen: (item: OwnerNotification) => void
  onSeen: () => void
}) {
  const { t } = useTranslation()
  const [items, setItems] = useState<OwnerNotification[] | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    fetch('/api/owner/notifications?limit=50', { headers: { 'x-owner-token': ownerToken } })
      .then(async (r) => {
        if (!r.ok) throw new Error('load')
        return r.json()
      })
      .then((data) => {
        if (!active) return
        setItems(Array.isArray(data.items) ? data.items : [])
        void fetch('/api/owner/notifications/seen', {
          method: 'POST',
          headers: { 'x-owner-token': ownerToken },
        }).then(onSeen).catch(() => {})
      })
      .catch(() => active && setError(true))
    return () => { active = false }
  }, [ownerToken, onSeen])

  if (error) return <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/60">{t('notificationsLoadError')}</div>
  if (!items) return <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/60">…</div>
  if (items.length === 0) return <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/60">{t('notificationsEmpty')}</div>

  return (
    <div className="space-y-2">
      <h2 className="px-1 pb-1 text-base font-semibold text-white">{t('notificationsTitle')}</h2>
      {items.map((item) => {
        const Icon = ICONS[item.category]
        const actorName = item.actor?.username || item.actor?.name || item.senderName || 'Musbook'
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpen(item)}
            className={`flex w-full items-start gap-3 rounded-3xl border p-3.5 text-left backdrop-blur-xl transition hover:bg-white/10 ${item.important ? 'border-red-400/40 bg-red-500/10' : 'border-white/15 bg-white/5'}`}
          >
            {item.actor?.avatarUrl ? (
              <img src={item.actor.avatarUrl} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
            ) : (
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10"><Icon size={18} /></span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-white">
                <strong>{actorName}</strong> {t(item.category === 'friend' && item.kind ? `notification_${item.kind}` : `notification_${item.category}`)}{item.emoji ? ` ${item.emoji}` : ''}
              </span>
              {item.text && item.category !== 'friend' && <span className="mt-0.5 block truncate text-xs text-white/55">{item.text}</span>}
              <span className="mt-0.5 block text-[11px] text-white/40">
                {new Date(item.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </span>
            </span>
            <Icon size={16} className="mt-1 shrink-0 text-white/40" />
          </button>
        )
      })}
    </div>
  )
}
