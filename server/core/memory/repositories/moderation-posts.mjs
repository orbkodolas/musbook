import { extractHashtags } from '../../feed.mjs'
import { scanContentLinks } from '../../link-safety.mjs'

export function createMemoryModerationPostsRepository({state, save, nextFeedSeq, markPostsSeen, chatRow, chatImageUrlFor, postEditReviewView}) {
  const repository = {
    async hidePostForModeration({ postId, moderatorId, moderatorLabel, reason = null, chat = null }) {
      const post = state.posts.find((item) => item.id === postId)
      if (!post) return { ok: false, code: 'not_found' }
      const now = Date.now()
      post.moderationHidden = true
      state.moderationHiddenPosts = state.moderationHiddenPosts || []
      let hidden = state.moderationHiddenPosts.find((h) => h.postId === postId)
      if (hidden) {
        hidden.moderatorId = moderatorId || null
        hidden.moderatorLabel = moderatorLabel || null
        hidden.originalText = post.text || ''
        hidden.reason = reason || null
        hidden.hiddenAt = now
        hidden.status = 'hidden'
      } else {
        hidden = {
          postId,
          moderatorId: moderatorId || null,
          moderatorLabel: moderatorLabel || null,
          originalText: post.text || '',
          reason: reason || null,
          hiddenAt: now,
          status: 'hidden',
        }
        state.moderationHiddenPosts.push(hidden)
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

    // Author edit of a moderation-hidden post goes to review instead of
    // going live. One pending review per post: a newer edit replaces the
    // pending text so the moderator always judges the latest version.
    async createPostEditReview({ id, postId, museId, editedText, visibility, nameReview = null }) {
      const post = state.posts.find((item) => item.id === postId)
      if (!post || !post.moderationHidden || post.museId !== museId) return null
      state.postEditReviews = state.postEditReviews || []
      const now = Date.now()
      const pending = state.postEditReviews.find(
        (review) => review.postId === postId && review.status === 'pending',
      )
      if (pending) {
        pending.editedText = editedText
        pending.visibility = visibility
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
          // Author edited a held name case: the trial assignment no
          // longer covers the new text, so it moves to the head queue.
          pending.assignedRole = 'head'
          pending.assignedMuseId = null
        }
        save()
        return postEditReviewView(pending)
      }
      const review = {
        id,
        postId,
        museId,
        editedText,
        visibility,
        status: 'pending',
        createdAt: now,
        reviewKind: nameReview ? 'name' : 'edit',
        nameSignals: nameReview?.signals || null,
        nameBand: nameReview?.band || null,
        assignedRole: nameReview ? (nameReview.assignedRole || 'head') : null,
        assignedMuseId: nameReview?.assignedMuseId || null,
        escalatedAt: null,
        escalatedByMuseId: null,
        decisionReason: null,
        reviewedBy: null,
        reviewedByLabel: null,
        reviewedAt: null,
      }
      state.postEditReviews.push(review)
      save()
      return postEditReviewView(review)
    },

    async getPostEditReview(id) {
      const review = (state.postEditReviews || []).find((item) => item.id === id)
      return postEditReviewView(review)
    },

    async listPostEditReviews({ status = 'pending', limit = 50 } = {}) {
      return (state.postEditReviews || [])
        .filter((review) => status === 'all' || review.status === status)
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .slice(0, limit)
        .map(postEditReviewView)
    },

    // Approve: edited text/visibility go live and the post is unhidden.
    // Reject: post stays hidden and the author gets the moderator chat
    // message in the same step.
    async reviewPostEdit({ reviewId, decision, reviewerId, reviewerLabel, linkData = null, chat = null }) {
      const review = (state.postEditReviews || []).find((item) => item.id === reviewId)
      if (!review) return { ok: false, code: 'not_found' }
      if (review.status !== 'pending') return { ok: false, code: 'not_pending' }
      const post = state.posts.find((item) => item.id === review.postId)
      if (!post) return { ok: false, code: 'not_found' }
      const now = Date.now()
      review.status = decision === 'approve' ? 'approved' : 'rejected'
      review.reviewedBy = reviewerId || null
      review.reviewedByLabel = reviewerLabel || null
      review.reviewedAt = now
      let chatMessage = null
      if (decision === 'approve') {
        const previousLinks = Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text)
        post.text = review.editedText
        post.sourceLang = null
        post.textHu = null
        post.textEn = null
        post.visibility = review.visibility
        post.linkData = Array.isArray(linkData)
          ? linkData
          : scanContentLinks(review.editedText, previousLinks)
        post.hashtags = extractHashtags(review.editedText)
        post.moderationHidden = false
        post.activityAt = nextFeedSeq()
        post.activityReason = 'edit'
        const hidden = (state.moderationHiddenPosts || []).find((h) => h.postId === post.id)
        if (hidden) hidden.status = 'approved'
      } else if (chat) {
        const row = chatRow(chat)
        state.chats.push(row)
        const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, ...pub } = row
        chatMessage = { ...pub, imageUrl: chatImageUrlFor(row) }
      }
      save()
      if (decision === 'approve') markPostsSeen(review.museId, [post])
      return { ok: true, review: postEditReviewView(review), postId: post.id, chat: chatMessage }
    },

  }
  return repository
}
