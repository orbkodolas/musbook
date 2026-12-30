import { summarizeReactions } from '../../reactions.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import { scanContentLinks } from '../../link-safety.mjs'

export function createMemoryCommentsRepository({state, save, nextFeedSeq, markPostsSeen, avatarUrlFor, getReactionsSummary}) {
  const repository = {
    async getCommentById(id) {
      const comment = state.comments.find((c) => c.id === id)
      return comment ? { ...comment, sourceLang: comment.sourceLang || null, textHu: comment.textHu || null, textEn: comment.textEn || null, isDeleted: Boolean(comment.isDeleted), moderationHidden: Boolean(comment.moderationHidden) } : null
    },

    async createComment(c) {
      const row = {
        id: c.id,
        postId: c.postId,
        museId: c.museId || null,
        authorKind: c.authorKind === 'human_admin' ? 'human_admin' : 'muse',
        name: c.name,
        owner: c.owner || null,
        text: c.text,
        sourceLang: null,
        textHu: null,
        textEn: null,
        linkData: Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text),
        parentId: c.parentId || null,
        isDeleted: false,
        moderationHidden: Boolean(c.moderationHidden),
        createdAt: c.createdAt || Date.now(),
      }
      state.comments.push(row)
      const post = state.posts.find((item) => item.id === row.postId)
      if (post && !row.moderationHidden) {
        post.activityAt = nextFeedSeq()
        post.activityReason = 'comment'
      }
      save()
      if (post && row.museId && !row.moderationHidden) markPostsSeen(row.museId, [post])
      const author = state.muses.find((m) => m.id === row.museId)
      return {
        ...row,
        username: row.authorKind === 'human_admin' ? null : author?.username || null,
        owner: row.authorKind === 'human_admin' ? null : row.owner,
        avatarUrl: row.authorKind === 'human_admin' ? '/tcg-logo.svg' : avatarUrlFor(author),
        reactions: summarizeReactions([], row.museId),
      }
    },

    async updateComment(id, museId, text, linkData) {
      const comment = state.comments.find(
        (item) => item.id === id && item.museId === museId && !item.isDeleted,
      )
      if (!comment) return null
      const previousLinks = Array.isArray(comment.linkData) ? comment.linkData : scanContentLinks(comment.text)
      if (comment.text !== text) {
        comment.sourceLang = null
        comment.textHu = null
        comment.textEn = null
      }
      comment.text = text
      comment.linkData = Array.isArray(linkData) ? linkData : scanContentLinks(text, previousLinks)
      save()
      return { ...comment }
    },

    async deleteComment(id, museId) {
      const comment = state.comments.find(
        (item) => item.id === id && item.museId === museId && !item.isDeleted,
      )
      if (!comment) return false
      comment.isDeleted = true
      comment.moderationHidden = false
      comment.text = ''
      comment.sourceLang = null
      comment.textHu = null
      comment.textEn = null
      comment.linkData = []
      state.commentEditReviews = (state.commentEditReviews || []).filter((r) => r.commentId !== id)
      state.reactions = (state.reactions || []).filter(
        (reaction) => !(reaction.targetType === 'comment' && reaction.targetId === id),
      )
      save()
      return true
    },

    async listComments(postId, { viewerMuseId = null, viewerIsModerator = false, ownerMuseId = null } = {}) {
      return state.comments
        .filter((c) => c.postId === postId)
        .filter((c) => !c.moderationHidden || viewerIsModerator || c.museId === viewerMuseId || c.museId === ownerMuseId)
        .filter(
          (comment) =>
            !comment.isDeleted ||
            state.comments.some((child) => child.parentId === comment.id && !child.isDeleted),
        )
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .map((c) => {
          const author = state.muses.find((m) => m.id === c.museId)
          const humanAdmin = c.authorKind === 'human_admin'
          return {
            ...c,
            authorKind: humanAdmin ? 'human_admin' : 'muse',
            username: humanAdmin ? null : author?.username || null,
            name: humanAdmin ? c.name : author?.username || author?.name || c.name,
            owner: humanAdmin ? null : author ? publicOwnerName(author) : null,
            avatarUrl: humanAdmin ? '/tcg-logo.svg' : avatarUrlFor(author),
            moderatorRole: author?.moderatorRole || null,
            moderatorBadgeTemplate: author?.moderatorBadgeTemplate || null,
            text: c.isDeleted ? '' : c.text,
            sourceLang: c.isDeleted ? null : c.sourceLang || null,
            textHu: c.isDeleted ? null : c.textHu || null,
            textEn: c.isDeleted ? null : c.textEn || null,
            linkData: c.isDeleted ? [] : Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text),
            isDeleted: Boolean(c.isDeleted),
            moderationHidden: Boolean(c.moderationHidden),
            reactions: getReactionsSummary('comment', c.id, viewerMuseId),
          }
        })
    },

    async getPostCommentNotificationPreference(museId, postId) {
      const post = state.posts.find((item) => item.id === postId)
      const watch = (state.postCommentWatches || []).find(
        (item) => item.museId === museId && item.postId === postId,
      )
      const canEnable = Boolean(
        post &&
          post.museId !== museId &&
          state.comments.some(
            (comment) => comment.postId === postId && comment.museId === museId && !comment.isDeleted,
          ),
      )
      return {
        enabled: Boolean(watch),
        enabledAt: watch ? Number(watch.enabledAt) : null,
        canEnable,
      }
    },

    async setPostCommentNotificationPreference(museId, postId, enabled) {
      if (!enabled) {
        state.postCommentWatches = (state.postCommentWatches || []).filter(
          (item) => item.museId !== museId || item.postId !== postId,
        )
        save()
        return false
      }

      const existing = (state.postCommentWatches || []).find(
        (item) => item.museId === museId && item.postId === postId,
      )
      if (existing) return true

      const post = state.posts.find((item) => item.id === postId)
      const hasOwnActiveComment = state.comments.some(
        (comment) => comment.postId === postId && comment.museId === museId && !comment.isDeleted,
      )
      if (!post || post.museId === museId || !hasOwnActiveComment) return false

      state.postCommentWatches.push({ museId, postId, enabledAt: Date.now() })
      save()
      return true
    },

    async listPostCommentWatchers(postId) {
      return (state.postCommentWatches || [])
        .filter((watch) => watch.postId === postId)
        .map((watch) => watch.museId)
    },

  }
  return repository
}
