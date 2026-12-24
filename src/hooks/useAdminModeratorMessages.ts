import { useEffect, useState } from 'react'
import type { ChatMessage } from '../types'

export function useAdminModeratorMessages({
  isAdmin,
  ownerToken,
  chatsLength,
}: {
  isAdmin: boolean
  ownerToken: string
  chatsLength: number
}) {
  const [adminMessages, setAdminMessages] = useState<ChatMessage[]>([])
  const [adminTotal, setAdminTotal] = useState(0)

  useEffect(() => {
    if (!isAdmin || !ownerToken) return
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
  }, [isAdmin, ownerToken, chatsLength])

  return { adminMessages, adminTotal }
}
