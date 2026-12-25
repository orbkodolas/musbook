import { useEffect, useState } from 'react'
import type { ChatMessage } from '../types'

export function useAdminModeratorMessages({
  isAdmin,
  ownerSessionActive,
  chatsLength,
}: {
  isAdmin: boolean
  ownerSessionActive: boolean
  chatsLength: number
}) {
  const [adminMessages, setAdminMessages] = useState<ChatMessage[]>([])
  const [adminTotal, setAdminTotal] = useState(0)

  useEffect(() => {
    if (!isAdmin || !ownerSessionActive) return
    let cancelled = false
    ;(async () => {
      const all: ChatMessage[] = []
      let offset = 0
      let total = 0
      for (;;) {
        const r = await fetch(`/api/admin/moderator-messages?limit=50&offset=${offset}`, {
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
  }, [isAdmin, ownerSessionActive, chatsLength])

  return { adminMessages, adminTotal }
}
