import { useCallback, useMemo, useState } from 'react'
import { loadChatReadMap, saveChatReadTimestamp } from '../utils/chatRead'

export function useChatRead(myMuseId: string | null) {
  const [chatReadOverrides, setChatReadOverrides] = useState<Record<string, Record<string, number>>>({})

  const chatReadMap = useMemo(() => {
    if (!myMuseId) return {}
    return {
      ...loadChatReadMap(myMuseId),
      ...(chatReadOverrides[myMuseId] || {}),
    }
  }, [myMuseId, chatReadOverrides])

  const handleMarkChatRead = useCallback(
    (partnerId: string, timestamp: number) => {
      if (!myMuseId) return
      const nextMap = saveChatReadTimestamp(myMuseId, partnerId, timestamp)
      setChatReadOverrides((prev) => ({ ...prev, [myMuseId]: nextMap }))
    },
    [myMuseId],
  )

  return { chatReadMap, handleMarkChatRead }
}
