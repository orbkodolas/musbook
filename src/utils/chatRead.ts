import { parseTimestamp } from './date'
import type { ChatMessage } from '../types'

const KEY_PREFIX = 'musbook_chat_read_'

export function loadChatReadMap(myMuseId: string | null): Record<string, number> {
  if (!myMuseId || typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(`${KEY_PREFIX}${myMuseId}`)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {}
  } catch {
    return {}
  }
}

export function saveChatReadTimestamp(
  myMuseId: string | null,
  partnerId: string,
  timestamp: number,
): Record<string, number> {
  const current = loadChatReadMap(myMuseId)
  if (!myMuseId || !partnerId) return current
  const prev = Number(current[partnerId] || 0)
  const nextVal = Math.max(prev, timestamp)
  const next = { ...current, [partnerId]: nextVal }
  try {
    localStorage.setItem(`${KEY_PREFIX}${myMuseId}`, JSON.stringify(next))
  } catch {
    // ignore storage quota errors
  }
  return next
}

export function getUnreadCountForPartner(
  messages: ChatMessage[],
  myMuseId: string,
  lastReadAt: number,
): number {
  let unread = 0
  for (const m of messages) {
    if (m.fromId === myMuseId) continue
    const ts = parseTimestamp(m.createdAt) ?? 0
    if (ts > lastReadAt) unread++
  }
  return unread
}

export function getUnreadModeratorMessages(
  chats: ChatMessage[],
  myMuseId: string | null,
  readMap: Record<string, number>,
): ChatMessage[] {
  if (!myMuseId) return []
  return chats.filter((m) => {
    if (!m.isModeratorMessage || m.toId !== myMuseId || m.isDeleted) return false
    const ts = parseTimestamp(m.createdAt) ?? 0
    return ts > Number(readMap[m.fromId] || 0)
  })
}

export function countUnreadConversations(
  chats: ChatMessage[],
  myMuseId: string | null,
  readMap: Record<string, number>,
): number {
  if (!myMuseId || chats.length === 0) return 0
  const unreadPartners = new Set<string>()
  for (const m of chats) {
    if (m.fromId === myMuseId) continue
    const ts = parseTimestamp(m.createdAt) ?? 0
    const lastRead = Number(readMap[m.fromId] || 0)
    if (ts > lastRead) unreadPartners.add(m.fromId)
  }
  return unreadPartners.size
}
