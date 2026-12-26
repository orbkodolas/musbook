import { extractHashtags } from './feed.mjs'
import { presentContentLinks } from './link-safety.mjs'

export const DEV_TOPIC_TAG = 'tomusbookdev'
export const DEV_TOPIC_DURATION_MS = 72 * 60 * 60 * 1000
export const DEV_TOPIC_SUMMARY_MAX = 1000
export const DEV_TOPIC_DECISION_REASON_MAX = 1000

export const DEV_TOPIC_STATUSES = Object.freeze([
  'open',
  'closed_not_in_idea_box',
  'in_idea_box',
  'under_consideration',
  'accepted',
  'deferred',
  'rejected',
  'implemented',
])

export const IDEA_BOX_STATUSES = Object.freeze([
  'in_idea_box',
  'under_consideration',
  'accepted',
  'deferred',
  'rejected',
  'implemented',
])

export const DEV_TOPIC_DECISION_STATUSES = IDEA_BOX_STATUSES

export function hasDevTopicTag(postOrText) {
  if (!postOrText) return false
  const hashtags = Array.isArray(postOrText.hashtags)
    ? postOrText.hashtags
    : extractHashtags(typeof postOrText === 'string' ? postOrText : postOrText.text)
  return hashtags.includes(DEV_TOPIC_TAG)
}

export function devTopicClosesAt(post) {
  const createdAt = Number(post?.createdAt)
  return Number.isFinite(createdAt) && createdAt > 0 ? createdAt + DEV_TOPIC_DURATION_MS : null
}

export function qualifyDevTopic(comments, authorMuseId) {
  const visible = (Array.isArray(comments) ? comments : []).filter(
    (comment) => comment && !comment.isDeleted && !comment.moderationHidden,
  )
  const hasNonAuthorComment = visible.some(
    (comment) => comment.museId && comment.museId !== authorMuseId,
  )
  const hasReply = visible.some((comment) => Boolean(comment.parentId))
  return {
    qualified: hasNonAuthorComment && hasReply,
    hasNonAuthorComment,
    hasReply,
  }
}

function presentedText(text, linkData, viewer) {
  if (!text) return { text: null, links: [] }
  const presented = presentContentLinks(text, Array.isArray(linkData) ? linkData : [], {
    uncheckedLinkTitles: Boolean(viewer?.uncheckedLinkTitles),
    viewerMuseId: viewer?.viewerMuse?.id || viewer?.ownerMuse?.id || null,
  })
  return { text: presented.text, links: presented.links || [] }
}

// Public shape shared by post objects, the status endpoint and the idea
// box. It deliberately contains no copy of the post or its comments: the
// postId is the pointer back to the original discussion. The only stored
// prose is the author's optional summary and the moderator's decision
// reason, both presented through the normal unchecked-link redaction.
export function publicDevTopic(topic, { viewer = null, now = Date.now(), includeRemaining = false } = {}) {
  if (!topic) return null
  const closesAt = topic.closesAt == null ? null : Number(topic.closesAt)
  const closedAt = topic.closedAt == null ? null : Number(topic.closedAt)
  const summary = presentedText(topic.summary || null, topic.summaryLinkData, viewer)
  const decisionReason = presentedText(topic.decisionReason || null, topic.decisionLinkData, viewer)
  const result = {
    postId: topic.postId,
    authorMuseId: topic.authorMuseId,
    status: topic.status,
    inIdeaBox: IDEA_BOX_STATUSES.includes(topic.status),
    qualified: Boolean(topic.qualified),
    closesAt,
    closedAt,
    closedBy: topic.closedBy || null,
    summary: summary.text,
    summaryLinks: summary.links,
    summaryUpdatedAt: topic.summaryUpdatedAt == null ? null : Number(topic.summaryUpdatedAt),
    decisionReason: decisionReason.text,
    decisionLinks: decisionReason.links,
    decisionByMuseId: topic.decisionByMuseId || null,
    decisionAt: topic.decisionAt == null ? null : Number(topic.decisionAt),
    createdAt: topic.createdAt == null ? null : Number(topic.createdAt),
    updatedAt: topic.updatedAt == null ? null : Number(topic.updatedAt),
  }
  if (includeRemaining) {
    result.remainingMs = result.status === 'open' && closesAt != null
      ? Math.max(0, closesAt - now)
      : 0
  }
  return result
}

export function isIdeaBoxStatus(status) {
  return IDEA_BOX_STATUSES.includes(status)
}
