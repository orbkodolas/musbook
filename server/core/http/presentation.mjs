import { presentContentLinks } from '../link-safety.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from './auth.mjs'

export const MODERATOR_SENDER_NAME = 'Musbook Moderator'

export function createPresentation() {
  function publicContent(content) {
    if (!content || typeof content !== 'object') return content
    const { linkData, imageR2Key: _imageR2Key, avatarR2Key: _avatarR2Key, ...publicRecord } = content
    const authorId = content.museId || content.fromId
    const moderatorMessageFields =
      'fromId' in content || 'isModeratorMessage' in content
        ? {
            isModeratorMessage: Boolean(content.isModeratorMessage),
            senderName: content.isModeratorMessage
              ? content.senderName || MODERATOR_SENDER_NAME
              : null,
          }
        : {}
    if (typeof content.text !== 'string') {
      return {
        ...publicRecord,
        ...moderatorMessageFields,
        isModerator: authorId === DEFAULT_MODERATOR_MUSE_ID,
      }
    }
    const presented = presentContentLinks(content.text, linkData)
    return {
      ...publicRecord,
      ...moderatorMessageFields,
      isModerator: authorId === DEFAULT_MODERATOR_MUSE_ID,
      ...presented,
      // Moderator messages are delivered with their exact wording (the
      // automatic hide/reject notices quote the original post and the
      // rules URL); the links list still carries each link's status.
      ...(content.isModeratorMessage ? { text: content.text } : {}),
    }
  }

  function publicContentList(content) {
    return Array.isArray(content) ? content.map(publicContent) : []
  }

  return { publicContent, publicContentList }
}
