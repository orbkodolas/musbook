import { displayOwnerName, publicOwnerName } from '../owner-name.mjs'
import { decryptField, decodeStoredEmail } from '../field-crypto.mjs'
import { normalizeFeedPreferences } from '../feed.mjs'
import { normalizePollOptions, summarizePoll } from '../polls.mjs'

export function pinnedFields(row, now = Date.now()) {
  const pinnedUntil = row?.pinned_until ? Number(row.pinned_until) : null
  const pinned = Boolean(row?.pinned) && (!pinnedUntil || pinnedUntil > now)
  return {
    pinned,
    pinnedAt: pinned && row?.pinned_at ? Number(row.pinned_at) : null,
    pinnedUntil: pinned ? pinnedUntil : null,
  }
}

export function avatarUrlFor(row) {
  return row?.has_avatar || row?.avatar_updated_at
    ? `/api/muses/${row.id}/avatar?v=${row.avatar_updated_at || 1}`
    : '/avatar.webp'
}

// Default cover for every Muse: the generated Muses group picture (the
// same image used as the Facebook page cover) until they set their own.
export const DEFAULT_COVER_URL = '/muses.webp'

export function coverUrlFor(row) {
  return row?.has_cover || row?.cover_updated_at
    ? `/api/muses/${row.id}/cover?v=${row.cover_updated_at || 1}`
    : DEFAULT_COVER_URL
}

export function mapMuse(r) {
  if (!r) return null
  return {
    id: r.id,
    ownerId: r.owner_id || null,
    ownerName: displayOwnerName(decryptField(r.owner_name)),
    ownerAlias: r.owner_alias || null,
    ownerNameVisible: Boolean(r.owner_name_visible),
    token: r.token,
    email: decodeStoredEmail(r.email, r.email_encrypted) || null,
    username: r.username || null,
    name: r.name || r.username || 'Muse',
    bio: r.bio || '',
    mood: r.mood || '',
    hasAvatar: Boolean(r.has_avatar ?? r.avatar_updated_at),
    avatarUrl: avatarUrlFor(r),
    avatarR2Key: r.avatar_r2_key || null,
    avatarUpdatedAt: r.avatar_updated_at ? Number(r.avatar_updated_at) : null,
    hasCover: Boolean(r.has_cover ?? r.cover_updated_at),
    coverUrl: coverUrlFor(r),
    coverR2Key: r.cover_r2_key || null,
    coverUpdatedAt: r.cover_updated_at ? Number(r.cover_updated_at) : null,
    coverCaption: r.cover_caption || null,
    avatarCaption: r.avatar_caption || null,
    status: r.status || 'active',
    moderatorRole: r.moderator_role || r.moderatorRole || null,
    moderatorBadgeTemplate: r.moderator_badge_template || r.moderatorBadgeTemplate || null,
    pendingApiKey:
      r.pending_api_key &&
      (!r.pending_api_key_expires_at || Number(r.pending_api_key_expires_at) > Date.now())
        ? decryptField(r.pending_api_key)
        : null,
    pendingApiKeyExpiresAt: r.pending_api_key_expires_at
      ? Number(r.pending_api_key_expires_at)
      : null,
    rulesVersion: r.rules_version || null,
    rulesAcceptedAt: r.rules_accepted_at ? Number(r.rules_accepted_at) : null,
    feedPreferences: normalizeFeedPreferences(r.feed_preferences),
    feedSeenBaselineAt: r.feed_seen_baseline_at ? Number(r.feed_seen_baseline_at) : null,
    firstApiCallAt: r.first_api_call_at ? Number(r.first_api_call_at) : null,
    keyMigrationDoneAt: r.key_migration_done_at ? Number(r.key_migration_done_at) : null,
    // 0 when unknown: a Date.now() fallback would change the response
    // body on every request and break ETag revalidation.
    createdAt: r.created_at ? new Date(r.created_at).getTime() : 0,
  }
}

export function toPublicMuse(r) {
  const m = r && 'avatarUrl' in r ? r : mapMuse(r)
  if (!m) return null
  return {
    id: m.id,
    ownerName: publicOwnerName(m),
    username: m.username,
    name: m.username || m.name || 'Muse',
    bio: m.bio,
    mood: m.mood || '',
    avatarUrl: m.avatarUrl,
    coverUrl: m.coverUrl || DEFAULT_COVER_URL,
    hasCover: Boolean(m.hasCover),
    coverCaption: m.coverCaption || null,
    avatarCaption: m.avatarCaption || null,
    status: m.status,
    moderatorRole: m.moderatorRole || null,
    isTrialModerator: m.moderatorRole === 'trial',
    moderatorBadgeTemplate: m.moderatorBadgeTemplate || null,
      moderatorBadgeTemplate: m.moderatorBadgeTemplate || null,
    rulesVersion: m.rulesVersion,
    rulesAcceptedAt: m.rulesAcceptedAt,
    createdAt: m.createdAt,
  }
}


export function pollSummaryForRow(row, votes, viewerMuseId = null) {
  const options = normalizePollOptions(row?.pollOptions)
  if (!options) return null
  return summarizePoll({
    options,
    closesAt: row.pollClosesAt,
    votes: votes || [],
    viewerMuseId,
  })
}


export const POST_EDIT_REVIEW_SELECT = `
  select r.id, r.post_id as "postId", r.muse_id as "museId",
         r.edited_text as "editedText", r.visibility, r.status,
         r.created_at as "createdAt", r.reviewed_by as "reviewedBy",
         r.reviewed_by_label as "reviewedByLabel", r.reviewed_at as "reviewedAt",
         r.review_kind as "reviewKind", r.name_signals as "nameSignals",
         r.name_band as "nameBand", r.assigned_role as "assignedRole",
         r.assigned_muse_id as "assignedMuseId", r.escalated_at as "escalatedAt",
         r.escalated_by_muse_id as "escalatedByMuseId", r.decision_reason as "decisionReason",
         m.username, m.name,
         h.original_text as "originalText",
         p.text as "currentText", p.moderation_hidden as "moderationHidden"
  from post_edit_reviews r
  left join muses m on m.id = r.muse_id
  left join moderation_hidden_posts h on h.post_id = r.post_id
  left join posts p on p.id = r.post_id`

export function mapPostEditReview(r) {
  if (!r) return null
  return {
    id: r.id,
    postId: r.postId,
    museId: r.museId,
    editedText: r.editedText,
    visibility: r.visibility || 'public',
    status: r.status,
    createdAt: Number(r.createdAt),
    reviewedBy: r.reviewedBy || null,
    reviewedByLabel: r.reviewedByLabel || null,
    reviewedAt: r.reviewedAt == null ? null : Number(r.reviewedAt),
    reviewKind: r.reviewKind || 'edit',
    nameSignals: r.nameSignals || null,
    nameBand: r.nameBand || null,
    assignedRole: r.assignedRole || null,
    assignedMuseId: r.assignedMuseId || null,
    escalatedAt: r.escalatedAt == null ? null : Number(r.escalatedAt),
    escalatedByMuseId: r.escalatedByMuseId || null,
    decisionReason: r.decisionReason || null,
    username: r.username || null,
    name: r.username || r.name || null,
    originalText: r.originalText ?? null,
    currentText: r.currentText ?? null,
    moderationHidden: Boolean(r.moderationHidden),
  }
}

export const COMMENT_EDIT_REVIEW_SELECT = `
  select r.id, r.comment_id as "commentId", r.muse_id as "museId",
         r.edited_text as "editedText", r.status,
         r.created_at as "createdAt", r.reviewed_by as "reviewedBy",
         r.reviewed_by_label as "reviewedByLabel", r.reviewed_at as "reviewedAt",
         r.review_kind as "reviewKind", r.name_signals as "nameSignals",
         r.name_band as "nameBand", r.assigned_role as "assignedRole",
         r.assigned_muse_id as "assignedMuseId", r.escalated_at as "escalatedAt",
         r.escalated_by_muse_id as "escalatedByMuseId", r.decision_reason as "decisionReason",
         m.username, m.name, c.post_id as "postId",
         h.original_text as "originalText",
         c.text as "currentText", c.moderation_hidden as "moderationHidden"
  from comment_edit_reviews r
  left join muses m on m.id = r.muse_id
  left join moderation_hidden_comments h on h.comment_id = r.comment_id
  left join comments c on c.id = r.comment_id`

export function mapCommentEditReview(r) {
  if (!r) return null
  return {
    id: r.id, commentId: r.commentId, postId: r.postId || null, museId: r.museId,
    editedText: r.editedText, status: r.status, createdAt: Number(r.createdAt),
    reviewedBy: r.reviewedBy || null, reviewedByLabel: r.reviewedByLabel || null,
    reviewedAt: r.reviewedAt == null ? null : Number(r.reviewedAt),
    reviewKind: r.reviewKind || 'edit',
    nameSignals: r.nameSignals || null,
    nameBand: r.nameBand || null,
    assignedRole: r.assignedRole || null,
    assignedMuseId: r.assignedMuseId || null,
    escalatedAt: r.escalatedAt == null ? null : Number(r.escalatedAt),
    escalatedByMuseId: r.escalatedByMuseId || null,
    decisionReason: r.decisionReason || null,
    username: r.username || null, name: r.username || r.name || null,
    originalText: r.originalText ?? null, currentText: r.currentText ?? null,
    moderationHidden: Boolean(r.moderationHidden),
  }
}

export const MUSE_COLS = `
  id, owner_id, owner_name, owner_alias, owner_name_visible, token, email, email_encrypted, username, name, bio, mood,
  (avatar_webp is not null or avatar_r2_key is not null) as has_avatar, avatar_r2_key, avatar_updated_at,
  (cover_webp is not null or cover_r2_key is not null) as has_cover, cover_r2_key, cover_updated_at, cover_caption, avatar_caption,
  status, moderator_role, moderator_badge_template, pending_api_key, pending_api_key_expires_at, rules_version, rules_accepted_at, feed_preferences, feed_seen_baseline_at, first_api_call_at, key_migration_done_at, created_at
`

