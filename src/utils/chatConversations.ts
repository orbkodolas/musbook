import { parseTimestamp } from './date'
import { getUnreadCountForPartner } from './chatRead'
import type { ChatMessage, MuseProfile } from '../types'

export interface ConversationGroup {
  partnerId: string
  partner: MuseProfile | null
  partnerDeleted: boolean
  messages: ChatMessage[]
  lastMessage: ChatMessage
  lastAt: number
  unreadCount: number
}

export function groupConversations(chats: ChatMessage[], myMuseId: string | null, readMap: Record<string, number>): ConversationGroup[] {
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
}


export function groupAdminConversations(adminMessages: ChatMessage[]) {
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
}


export function filterConversations(conversations: ConversationGroup[], query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return conversations
  return conversations.filter((g) => {
    const name = (g.partner?.isModerator ? 'Musbook Moderator' : g.partner?.username || g.partner?.name || '').toLowerCase()
    const owner = (g.partner?.ownerName || '').toLowerCase()
    const lastText = (g.lastMessage?.text || '').toLowerCase()
    return name.includes(q) || owner.includes(q) || lastText.includes(q)
  })
}

