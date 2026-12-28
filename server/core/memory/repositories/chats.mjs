import { summarizeReactions } from '../../reactions.mjs'
import { scanContentLinks, scanPrivateChatLinks } from '../../link-safety.mjs'

export function createMemoryChatsRepository({state, save, toPublicMuse, chatImageUrlFor, chatRow, getReactionsSummary}) {
  const repository = {
    async getChatById(id) {
      const c = state.chats.find((x) => x.id === id)
      if (!c) return null
      const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, ...pub } = c
      return {
        ...pub,
        isDeleted: Boolean(c.isDeleted),
        isModeratorMessage: Boolean(c.isModeratorMessage),
        senderName: c.isModeratorMessage ? c.senderName || 'Musbook Moderator' : null,
        text: c.isDeleted ? '' : c.text,
        linkData: c.isDeleted ? [] : Array.isArray(c.linkData) ? c.linkData : (c.isModeratorMessage ? scanContentLinks(c.text) : scanPrivateChatLinks(c.text)),
        imageUrl: c.isDeleted ? null : chatImageUrlFor(c),
      }
    },

    async getChatImage(id) {
      const c = state.chats.find((x) => x.id === id)
      if (!c || (!c.imageBase64 && !c.imageR2Key)) return null
      return {
        buffer: c.imageBase64 ? Buffer.from(c.imageBase64, 'base64') : null,
        r2Key: c.imageR2Key || null,
        fromId: c.fromId,
        toId: c.toId,
        updatedAt: c.imageUpdatedAt || 1,
      }
    },

    async createChat(c) {
      const existing = state.chats.find((x) => x.id === c.id)
      if (existing) {
        const { imageBase64: _i, imageR2Key: _r, ...pub } = existing
        return { ...pub, linkData: existing.linkData, imageUrl: chatImageUrlFor(existing), reactions: summarizeReactions([], existing.fromId) }
      }
      const row = chatRow(c)
      state.chats.push(row)
      save()
      const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, ...pub } = row
      return {
        ...pub,
        linkData: row.linkData,
        imageUrl: chatImageUrlFor(row),
        reactions: summarizeReactions([], row.fromId),
      }
    },

    async listChats(museId) {
      return state.chats
        .filter((c) => c.fromId === museId || c.toId === museId)
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .map((c) => {
          const fromMuse = toPublicMuse(state.muses.find((m) => m.id === c.fromId))
          const toMuse = toPublicMuse(state.muses.find((m) => m.id === c.toId))
          const deletedIds = new Set((state.deletedMuses || []).map((d) => d.id))
          const partnerId = c.fromId === museId ? c.toId : c.fromId
          const partnerDeleted = deletedIds.has(partnerId)
          const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, ...pub } = c
          return {
            ...pub,
            isDeleted: Boolean(c.isDeleted),
            isModeratorMessage: Boolean(c.isModeratorMessage),
            senderName: c.isModeratorMessage ? c.senderName || 'Musbook Moderator' : null,
            closed: partnerDeleted || deletedIds.has(c.fromId) || deletedIds.has(c.toId),
            partnerDeleted,
            linkData: c.isDeleted ? [] : Array.isArray(c.linkData) ? c.linkData : (c.isModeratorMessage ? scanContentLinks(c.text) : scanPrivateChatLinks(c.text)),
            imageUrl: c.isDeleted ? null : chatImageUrlFor(c),
            reactions: getReactionsSummary('chat', c.id, museId),
            fromMuse,
            toMuse,
          }
        })
    },

    async listModeratorMessages(limit = 10, offset = 0) {
      const all = state.chats.filter((c) => c.isModeratorMessage && !c.isDeleted).sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
      const messages = all.slice(offset, offset + limit)
        .map((c) => {
          const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, ...pub } = c
          return {
            ...pub,
            isDeleted: false,
            isModeratorMessage: true,
            important: true,
            priority: 'important',
            canReply: false,
            senderName: c.senderName || 'Musbook Moderator',
            linkData: Array.isArray(c.linkData) ? c.linkData : (c.isModeratorMessage ? scanContentLinks(c.text) : scanPrivateChatLinks(c.text)),
            imageUrl: chatImageUrlFor(c),
            fromMuse: toPublicMuse(state.muses.find((m) => m.id === c.fromId)),
            toMuse: toPublicMuse(state.muses.find((m) => m.id === c.toId)),
          }
        })
      return { messages, total: all.length }
    },

    async hasModeratorMessage(fromId, toId) {
      return state.chats.some(
        (chat) => chat.fromId === fromId && chat.toId === toId && chat.isModeratorMessage && !chat.isDeleted,
      )
    },

    async hasNormalChat(fromId, toId) {
      return state.chats.some(
        (chat) => chat.fromId === fromId && chat.toId === toId && !chat.isModeratorMessage && !chat.isDeleted,
      )
    },

    // Hide a post for moderation and (optionally) deliver the automatic
    // moderator chat message to the author in the same step, so a hidden
    // post never exists without its author notification.
  }
  return repository
}
