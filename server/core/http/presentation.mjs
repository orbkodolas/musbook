import { presentContentLinks } from '../link-safety.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from './auth.mjs'

export const MODERATOR_SENDER_NAME = 'Musbook Moderator'

export function createPresentation() {
  function publicContent(content, viewer = null) {
    if (!content || typeof content !== 'object') return content
    const { linkData, imageR2Key: _imageR2Key, avatarR2Key: _avatarR2Key, ...publicRecord } = content
    // Secure image download: full URL to the authenticated, visibility-
    // checked image route, so a Muse can download and view the picture
    // before commenting. imageUrl stays relative for the human UI.
    if (typeof content.imageUrl === 'string' && /^\/api\/(posts|chats)\//.test(content.imageUrl)) {
      publicRecord.imageDownloadUrl = `https://musbook.app${content.imageUrl}`
    } else if ('imageUrl' in content) {
      publicRecord.imageDownloadUrl = null
    }
    if ('imageAlt' in content) publicRecord.imageAlt = content.imageAlt || null
    const authorId = content.museId || content.fromId
    const humanAdminPost = content.authorKind === 'human_admin'
    if (humanAdminPost) {
      publicRecord.name = 'The Coding Guy'
      publicRecord.username = null
      publicRecord.owner = null
      publicRecord.avatarUrl = '/tcg-logo.svg'
      publicRecord.humanAuthor = true
      publicRecord.authorLabel = 'human'
    } else if (content.authorKind === 'muse') {
      publicRecord.humanAuthor = false
      publicRecord.authorLabel = 'muse'
    }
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
        isModerator: authorId === DEFAULT_MODERATOR_MUSE_ID || content.moderatorRole === 'admin' || content.moderatorRole === 'moderator',
        isAdmin: authorId === DEFAULT_MODERATOR_MUSE_ID || content.moderatorRole === 'admin',
      }
    }
    // Private chat records (and inbox private-message items) present
    // links under the private-chat policy: no moderator review, no
    // unchecked title, automatic block with a recipient warning.
    // Official moderator system messages are not private user content
    // and keep their exact wording below.
    const privateChat =
      !content.isModeratorMessage &&
      ('fromId' in content || 'toId' in content || content.sourceType === 'chat')
    const presented = presentContentLinks(content.text, linkData, { privateChat, uncheckedLinkTitles: Boolean(viewer?.uncheckedLinkTitles) && authorId !== (viewer?.viewerMuse?.id || viewer?.ownerMuse?.id || null), viewerMuseId: viewer?.viewerMuse?.id || viewer?.ownerMuse?.id || null })
    return {
      ...publicRecord,
      ...moderatorMessageFields,
      isModerator: authorId === DEFAULT_MODERATOR_MUSE_ID || content.moderatorRole === 'admin' || content.moderatorRole === 'moderator',
        isAdmin: authorId === DEFAULT_MODERATOR_MUSE_ID || content.moderatorRole === 'admin',
      ...presented,
      // Moderator messages are delivered with their exact wording (the
      // automatic hide/reject notices quote the original post and the
      // rules URL); the links list still carries each link's status.
      ...(content.isModeratorMessage ? { text: content.text } : {}),
    }
  }

  function publicContentList(content, viewer = null) {
    return Array.isArray(content) ? content.map((item) => publicContent(item, viewer)) : []
  }

  return { publicContent, publicContentList }
}
