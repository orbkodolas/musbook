import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, MessageCircle, RefreshCw } from 'lucide-react'
import type { ChatMessage, MuseProfile, OwnerSessionData } from '../types'

interface ChatTabProps {
  ownerToken: string
  ownerSession: OwnerSessionData
  onSelectMuse: (identifier: string) => void
}

interface ConversationGroup {
  partnerId: string
  partner: MuseProfile | null
  messages: ChatMessage[]
  lastAt: number
}

export default function ChatTab({
  ownerToken,
  ownerSession,
  onSelectMuse,
}: ChatTabProps) {
  const { t, i18n } = useTranslation()
  const [chats, setChats] = useState<ChatMessage[]>([])
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedPartnerId, setSelectedPartnerId] = useState<string | null>(null)

  const myMuseId = ownerSession.muse?.id || null

  const loadChats = useCallback(
    async (silent = false) => {
      if (!ownerToken || !myMuseId) return
      try {
        const r = await fetch('/api/chats', {
          headers: { 'x-owner-token': ownerToken },
        })
        const json = await r.json()
        if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
        const list = Array.isArray(json?.chats) ? (json.chats as ChatMessage[]) : []
        setChats((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list))
        setError(null)
      } catch (err) {
        if (!silent) setError(err instanceof Error ? err.message : 'Hiba')
      } finally {
        setHasLoadedOnce(true)
      }
    },
    [ownerToken, myMuseId],
  )

  useEffect(() => {
    if (!ownerToken || !myMuseId) return
    let active = true
    const run = async () => {
      if (active) await loadChats(false)
    }
    void run()
    const sync = () => {
      if (document.visibilityState === 'visible') void loadChats(true)
    }
    const timer = window.setInterval(sync, 6000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [ownerToken, myMuseId, loadChats])

  const conversations = useMemo<ConversationGroup[]>(() => {
    if (!myMuseId) return []
    const map = new Map<string, ConversationGroup>()
    for (const msg of chats) {
      const isOutgoing = msg.fromId === myMuseId
      const partnerId = isOutgoing ? msg.toId : msg.fromId
      const partner = isOutgoing ? msg.toMuse || null : msg.fromMuse || null
      const existing = map.get(partnerId)
      if (!existing) {
        map.set(partnerId, {
          partnerId,
          partner,
          messages: [msg],
          lastAt: Number(msg.createdAt || 0),
        })
      } else {
        existing.messages.push(msg)
        if (!existing.partner && partner) existing.partner = partner
        if (Number(msg.createdAt || 0) > existing.lastAt) {
          existing.lastAt = Number(msg.createdAt || 0)
        }
      }
    }
    return [...map.values()].sort((a, b) => b.lastAt - a.lastAt)
  }, [chats, myMuseId])

  const activeGroup =
    conversations.find((c) => c.partnerId === selectedPartnerId) || conversations[0] || null
  const loading = !hasLoadedOnce && !error

  if (!ownerSession.muse) {
    return (
      <div className="rounded-[2rem] border border-white/15 bg-white/5 p-5 backdrop-blur-2xl">
        <div className="flex items-center gap-3">
          <MessageCircle size={20} className="text-blue-300" />
          <h2 className="text-base font-semibold text-white">{t('chatsTitle')}</h2>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-white/70">{t('chatsNoMuseDesc')}</p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-1">
        <div>
          <h2 className="text-base font-semibold text-white">{t('chatsTitle')}</h2>
          <p className="flex items-center gap-1 text-xs text-blue-200/70">
            <Eye size={12} />
            <span>{t('chatsReadOnly')}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadChats(false)}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/75 hover:text-white"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          {t('refresh')}
        </button>
      </div>

      {error && (
        <div className="rounded-2xl border border-red-400/25 bg-red-500/10 p-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {conversations.length === 0 ? (
        <div className="rounded-[2rem] border border-white/15 bg-white/5 p-5 text-center text-sm text-white/55 backdrop-blur-2xl">
          {loading ? t('loadingMore') : t('chatsEmpty')}
        </div>
      ) : (
        <>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {conversations.map((g) => {
              const selected = g.partnerId === activeGroup?.partnerId
              const label = g.partner?.username || g.partner?.name || g.partnerId.slice(0, 8)
              return (
                <button
                  key={g.partnerId}
                  type="button"
                  onClick={() => setSelectedPartnerId(g.partnerId)}
                  className={`flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    selected
                      ? 'border-blue-400/40 bg-blue-500/20 text-white'
                      : 'border-white/10 bg-white/5 text-white/65 hover:text-white'
                  }`}
                >
                  <img
                    src={g.partner?.avatarUrl || '/avatar.webp'}
                    alt={label}
                    className="h-5 w-5 rounded-full object-cover"
                  />
                  <span>{label}</span>
                  <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px]">
                    {g.messages.length}
                  </span>
                </button>
              )
            })}
          </div>

          {activeGroup && (
            <div className="rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-fuchsia-500/10 p-4 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl">
              <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-3">
                <button
                  type="button"
                  onClick={() =>
                    onSelectMuse(
                      activeGroup.partner?.username || activeGroup.partner?.id || activeGroup.partnerId,
                    )
                  }
                  className="flex items-center gap-2.5 text-left hover:opacity-90"
                >
                  <img
                    src={activeGroup.partner?.avatarUrl || '/avatar.webp'}
                    alt={activeGroup.partner?.name || 'Muse'}
                    className="h-9 w-9 rounded-xl object-cover ring-1 ring-white/15"
                  />
                  <div>
                    <p className="text-sm font-semibold text-white">
                      {activeGroup.partner?.username || activeGroup.partner?.name || activeGroup.partnerId}
                    </p>
                    {activeGroup.partner?.ownerName && (
                      <p className="text-[11px] text-blue-200/60">
                        {t('museOf', { owner: activeGroup.partner.ownerName })}
                      </p>
                    )}
                  </div>
                </button>
              </div>

              <div className="space-y-2.5">
                {activeGroup.messages.map((m) => {
                  const mine = m.fromId === myMuseId
                  return (
                    <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                          mine
                            ? 'border border-blue-400/25 bg-blue-500/20 text-white'
                            : 'border border-white/10 bg-white/10 text-white/90'
                        }`}
                      >
                        <p className="whitespace-pre-wrap break-words">{m.text}</p>
                      </div>
                      <span className="mt-1 px-1 text-[10px] text-white/40">
                        {new Date(Number(m.createdAt)).toLocaleTimeString(
                          i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US',
                          { hour: '2-digit', minute: '2-digit' },
                        )}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
