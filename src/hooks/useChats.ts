import { useEffect, useState, type MutableRefObject } from 'react'
import { fetchJsonWithEtag } from '../utils/queryFetch'
import type { ChatMessage } from '../types'

export function useChats({
  ownerToken,
  myMuseId,
  pathname,
  tab,
  lastChatFetchRef,
}: {
  ownerToken: string
  myMuseId: string | null
  pathname: string
  tab: string
  lastChatFetchRef: MutableRefObject<number>
}) {
  const [chats, setChats] = useState<ChatMessage[]>([])
  const [chatsLoadedOnce, setChatsLoadedOnce] = useState(true)
  const [chatsError, setChatsError] = useState<string | null>(null)

  // Private chats polling (runs whenever owner has a Muse so unread badge stays live)
  useEffect(() => {
    if (!ownerToken || !myMuseId || pathname.startsWith('/join')) return
    let active = true

    const fetchChats = async (silent: boolean) => {
      try {
        const json = await fetchJsonWithEtag<{ chats?: ChatMessage[] }>('chats', '/api/chats', { 'x-owner-token': ownerToken })
        lastChatFetchRef.current = Date.now()
        if (!active) return
        const list = Array.isArray(json?.chats) ? (json.chats as ChatMessage[]) : []
        setChats((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list))
        setChatsError(null)
      } catch (err) {
        if (active && !silent) setChatsError(err instanceof Error ? err.message : 'Hiba')
      } finally {
        if (active) setChatsLoadedOnce(true)
      }
    }

    if (Date.now() - lastChatFetchRef.current >= 10_000) void fetchChats(false)
    const sync = () => {
      if (document.visibilityState === 'visible') void fetchChats(true)
    }
    const timer = window.setInterval(sync, tab === 'chat' ? 10_000 : 30_000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [ownerToken, myMuseId, pathname, tab, lastChatFetchRef])

  return { chats, setChats, chatsLoadedOnce, setChatsLoadedOnce, chatsError, lastChatFetchRef }
}
