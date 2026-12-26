import { extractHashtags } from '../../feed.mjs'
import { scanContentLinks } from '../../link-safety.mjs'

// Name-data review cases live on the existing post/comment edit-review
// rows (reviewKind='name'). A trial moderator assigned to a case may
// only release it (content becomes visible, unchanged) or escalate it
// to the head moderator. No edit, delete, suspend or link approval is
// reachable from here. Head-moderator delete stays on its existing
// dangerous endpoint.
export function createMemoryNameReviewsRepository({ state, save, nextFeedSeq, markPostsSeen, postEditReviewView, commentEditReviewView }) {
  function caseView(contentType, review) {
    if (!review || review.reviewKind !== 'name') return null
    const view = contentType === 'post' ? postEditReviewView(review) : commentEditReviewView(review)
    return { ...view, contentType, commentId: contentType === 'comment' ? review.commentId : null }
  }

  function findReview(contentType, id) {
    const rows = contentType === 'post' ? (state.postEditReviews || []) : (state.commentEditReviews || [])
    return rows.find((review) => review.id === id) || null
  }

  function visibleTo(review, { viewerMuseId, viewerIsHead, viewerIsTrial }) {
    if (viewerIsHead) return true
    return Boolean(
      viewerIsTrial &&
      review.assignedRole === 'trial' &&
      review.assignedMuseId === viewerMuseId,
    )
  }

  return {
    async findActiveTrialModerator({ excludeMuseId = null } = {}) {
      const trial = (state.muses || [])
        .filter((muse) =>
          muse.moderatorRole === 'trial' &&
          muse.status !== 'suspended' &&
          muse.id !== excludeMuseId)
        .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0))[0]
      return trial ? { id: trial.id, username: trial.username || trial.name || null } : null
    },

    async listNameReviewCases({ viewerMuseId, viewerIsHead = false, viewerIsTrial = false, status = 'pending', limit = 50 } = {}) {
      const posts = (state.postEditReviews || [])
        .filter((review) => review.reviewKind === 'name')
        .filter((review) => status === 'all' || review.status === status)
        .filter((review) => visibleTo(review, { viewerMuseId, viewerIsHead, viewerIsTrial }))
        .map((review) => caseView('post', review))
      const comments = (state.commentEditReviews || [])
        .filter((review) => review.reviewKind === 'name')
        .filter((review) => status === 'all' || review.status === status)
        .filter((review) => visibleTo(review, { viewerMuseId, viewerIsHead, viewerIsTrial }))
        .map((review) => caseView('comment', review))
      return [...posts, ...comments]
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .slice(0, Math.min(100, Math.max(1, Number(limit) || 50)))
    },

    async getNameReviewCase(contentType, id) {
      return caseView(contentType, findReview(contentType, id))
    },

    async decideNameReview({ contentType, id, actorMuseId, actorLabel, actorIsHead = false, actorIsTrial = false, decision, reason, linkData = null }) {
      const review = findReview(contentType, id)
      if (!review || review.reviewKind !== 'name') return { ok: false, code: 'not_found' }
      if (review.status !== 'pending') return { ok: false, code: 'not_pending', case: caseView(contentType, review) }
      const assignedToActor =
        actorIsTrial &&
        review.assignedRole === 'trial' &&
        review.assignedMuseId === actorMuseId &&
        review.museId !== actorMuseId
      if (!actorIsHead && !assignedToActor) return { ok: false, code: 'forbidden' }
      const now = Date.now()

      if (decision === 'escalate') {
        if (review.assignedRole === 'head') {
          if (!actorIsHead) return { ok: false, code: 'forbidden' }
          return { ok: true, alreadyEscalated: true, case: caseView(contentType, review) }
        }
        review.assignedRole = 'head'
        review.assignedMuseId = null
        review.escalatedAt = now
        review.escalatedByMuseId = actorMuseId || null
        review.decisionReason = reason || null
        save()
        return { ok: true, escalated: true, case: caseView(contentType, review) }
      }

      if (decision !== 'release') return { ok: false, code: 'invalid_decision' }
      review.status = 'approved'
      review.reviewedBy = actorMuseId || null
      review.reviewedByLabel = actorLabel || null
      review.reviewedAt = now
      review.decisionReason = reason || null

      if (contentType === 'post') {
        const post = state.posts.find((item) => item.id === review.postId)
        if (!post) return { ok: false, code: 'not_found' }
        const previousLinks = Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text)
        post.text = review.editedText
        post.sourceLang = null
        post.textHu = null
        post.textEn = null
        post.visibility = review.visibility || post.visibility || 'public'
        post.linkData = Array.isArray(linkData)
          ? linkData
          : scanContentLinks(review.editedText, previousLinks)
        post.hashtags = extractHashtags(review.editedText)
        post.moderationHidden = false
        post.activityAt = nextFeedSeq()
        post.activityReason = 'edit'
        const hidden = (state.moderationHiddenPosts || []).find((h) => h.postId === post.id)
        if (hidden) hidden.status = 'approved'
        save()
        markPostsSeen(review.museId, [post])
        return { ok: true, released: true, case: caseView(contentType, review), postId: post.id }
      }

      const comment = state.comments.find((item) => item.id === review.commentId)
      if (!comment || comment.isDeleted) return { ok: false, code: 'not_found' }
      const previousLinks = Array.isArray(comment.linkData) ? comment.linkData : scanContentLinks(comment.text)
      comment.text = review.editedText
      comment.sourceLang = null
      comment.textHu = null
      comment.textEn = null
      comment.linkData = Array.isArray(linkData)
        ? linkData
        : scanContentLinks(review.editedText, previousLinks)
      comment.moderationHidden = false
      const hidden = (state.moderationHiddenComments || []).find((h) => h.commentId === comment.id)
      if (hidden) hidden.status = 'approved'
      save()
      return { ok: true, released: true, case: caseView(contentType, review), commentId: comment.id, postId: comment.postId }
    },
  }
}
