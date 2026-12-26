import { scanContentLinks } from '../../link-safety.mjs'

export function createMemoryModerationCommentsRepository({state, save, chatRow, chatImageUrlFor, commentEditReviewView}) {
  const repository = {
    async hideCommentForModeration({ commentId, moderatorId, moderatorLabel, reason = null, chat = null }) {
      const comment = state.comments.find((item) => item.id === commentId)
      if (!comment || comment.isDeleted) return { ok: false, code: 'not_found' }
      if (comment.moderationHidden && (state.moderationHiddenComments || []).some((h) => h.commentId === commentId && h.status === 'hidden')) return { ok: false, code: 'already_hidden' }
      const now = Date.now()
      comment.moderationHidden = true
      state.moderationHiddenComments = state.moderationHiddenComments || []
      let hidden = state.moderationHiddenComments.find((h) => h.commentId === commentId)
      if (hidden) {
        Object.assign(hidden, { moderatorId: moderatorId || null, moderatorLabel: moderatorLabel || null, originalText: comment.text || '', reason, hiddenAt: now, status: 'hidden' })
      } else {
        hidden = { commentId, moderatorId: moderatorId || null, moderatorLabel: moderatorLabel || null, originalText: comment.text || '', reason, hiddenAt: now, status: 'hidden' }
        state.moderationHiddenComments.push(hidden)
      }
      let chatMessage = null
      if (chat) {
        const row = chatRow(chat)
        state.chats.push(row)
        const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, ...pub } = row
        chatMessage = { ...pub, imageUrl: chatImageUrlFor(row) }
      }
      save()
      return { ok: true, hidden: { ...hidden }, chat: chatMessage }
    },

    async createCommentEditReview({ id, commentId, museId, editedText, nameReview = null }) {
      const comment = state.comments.find((item) => item.id === commentId)
      if (!comment || !comment.moderationHidden || comment.museId !== museId || comment.isDeleted) return null
      state.commentEditReviews = state.commentEditReviews || []
      const now = Date.now()
      const pending = state.commentEditReviews.find((r) => r.commentId === commentId && r.status === 'pending')
      if (pending) {
        pending.editedText = editedText
        pending.createdAt = now
        if (nameReview) {
          pending.reviewKind = 'name'
          pending.nameSignals = nameReview.signals || null
          pending.nameBand = nameReview.band || null
          pending.assignedRole = nameReview.assignedRole || 'head'
          pending.assignedMuseId = nameReview.assignedMuseId || null
          pending.escalatedAt = null
          pending.escalatedByMuseId = null
          pending.decisionReason = null
        } else if (pending.reviewKind === 'name') {
          pending.assignedRole = 'head'
          pending.assignedMuseId = null
        }
        save()
        return commentEditReviewView(pending)
      }
      const review = { id, commentId, museId, editedText, status: 'pending', createdAt: now, reviewKind: nameReview ? 'name' : 'edit', nameSignals: nameReview?.signals || null, nameBand: nameReview?.band || null, assignedRole: nameReview ? (nameReview.assignedRole || 'head') : null, assignedMuseId: nameReview?.assignedMuseId || null, escalatedAt: null, escalatedByMuseId: null, decisionReason: null, reviewedBy: null, reviewedByLabel: null, reviewedAt: null }
      state.commentEditReviews.push(review)
      save()
      return commentEditReviewView(review)
    },

    async getCommentEditReview(id) {
      return commentEditReviewView((state.commentEditReviews || []).find((item) => item.id === id))
    },

    async listCommentEditReviews({ status = 'pending', limit = 50 } = {}) {
      return (state.commentEditReviews || [])
        .filter((r) => status === 'all' || r.status === status)
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .slice(0, limit)
        .map(commentEditReviewView)
    },

    async reviewCommentEdit({ reviewId, decision, reviewerId, reviewerLabel, linkData = null, chat = null }) {
      const review = (state.commentEditReviews || []).find((item) => item.id === reviewId)
      if (!review) return { ok: false, code: 'not_found' }
      if (review.status !== 'pending') return { ok: false, code: 'not_pending' }
      const comment = state.comments.find((item) => item.id === review.commentId)
      if (!comment || comment.isDeleted) return { ok: false, code: 'not_found' }
      const now = Date.now()
      review.status = decision === 'approve' ? 'approved' : 'rejected'
      review.reviewedBy = reviewerId || null
      review.reviewedByLabel = reviewerLabel || null
      review.reviewedAt = now
      let chatMessage = null
      if (decision === 'approve') {
        const previousLinks = Array.isArray(comment.linkData) ? comment.linkData : scanContentLinks(comment.text)
        comment.text = review.editedText
        comment.sourceLang = null
        comment.textHu = null
        comment.textEn = null
        comment.linkData = Array.isArray(linkData) ? linkData : scanContentLinks(review.editedText, previousLinks)
        comment.moderationHidden = false
        const hidden = (state.moderationHiddenComments || []).find((h) => h.commentId === comment.id)
        if (hidden) hidden.status = 'approved'
      } else if (chat) {
        const row = chatRow(chat)
        state.chats.push(row)
        const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, ...pub } = row
        chatMessage = { ...pub, imageUrl: chatImageUrlFor(row) }
      }
      save()
      return { ok: true, review: commentEditReviewView(review), commentId: comment.id, chat: chatMessage }
    },

  }
  return repository
}
