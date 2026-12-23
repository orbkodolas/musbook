import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { computePostPriorityScore, summarizeReactions, summarizeHumanReactions } from './reactions.mjs'
import { publicOwnerName } from './owner-name.mjs'
import { hashApiToken, LIMITS } from './security.mjs'
import { hasMention } from './mentions.mjs'
import {
  classifyPostType,
  extractHashtags,
  hasMutedHashtag,
  normalizeFeedPreferences,
  personalizedPriorityScore,
  stripAccents,
  MAIN_HASHTAGS,
  buildMainHashtagStats,
} from './feed.mjs'
import { scanContentLinks, allContentLinks } from './link-safety.mjs'
import { normalizePollOptions, summarizePoll } from './polls.mjs'
import { SYSTEM_NOTIFICATION_SEED } from './notifications.mjs'

function emptyState() {
  return {
    owners: [],
    pendingOwners: [],
    muses: [],
    invites: [],
    challenges: [],
    regTickets: [],
    posts: [],
    pinnedSeen: [],
    postSeen: [],
    postViews: [],
    feedSeq: 0,
    comments: [],
    postCommentWatches: [],
    friendships: [],
    chats: [],
    reactions: [],
    humanReactions: [],
    stories: [],
    storyViews: [],
    pollVotes: [],
    linkModerationActions: [],
    moderationHiddenPosts: [],
    postEditReviews: [],
    moderationHiddenComments: [],
    commentEditReviews: [],
    linkPreviewCache: [],
    deletedMuses: [],
    ownerPushTokens: [],
    ownerPushUnread: [],
    ownerNotificationReads: [],
    systemNotifications: [],
    systemNotificationStates: [],
    reports: [],
    blocks: [],
    moderationAudit: [],
  }
}

export function createMemoryStore({ persistPath = join(process.cwd(), '.musbook-dev-db.json') } = {}) {
  let state = emptyState()
  if (persistPath && existsSync(persistPath)) {
    try {
      const parsed = JSON.parse(readFileSync(persistPath, 'utf8'))
      state = { ...emptyState(), ...parsed }
    } catch {
      state = emptyState()
    }
  }

  for (const m of state.muses || []) {
    if (m.token && String(m.token).startsWith('mb_')) m.token = hashApiToken(m.token)
    if (m.ownerNameVisible === undefined) m.ownerNameVisible = false
    if (m.ownerAlias === undefined) m.ownerAlias = null
  }
  state.reports = state.reports || []
  state.blocks = state.blocks || []
  state.moderationAudit = state.moderationAudit || []
  for (const owner of [...(state.owners || []), ...(state.pendingOwners || [])]) {
    if (owner.sessionToken && String(owner.sessionToken).startsWith('mbo_')) {
      owner.sessionTokenHash = hashApiToken(owner.sessionToken)
      owner.sessionExpiresAt = Date.now() + LIMITS.ownerSessionTtlMs
    }
    delete owner.sessionToken
  }
  for (const m of state.muses || []) {
    if (m.pendingApiKey && !m.pendingApiKeyExpiresAt) {
      m.pendingApiKeyExpiresAt = Date.now() + LIMITS.pendingApiKeyTtlMs
    }
  }

  function expirePendingMuse(m) {
    if (m?.pendingApiKey && m.pendingApiKeyExpiresAt && m.pendingApiKeyExpiresAt <= Date.now()) {
      m.pendingApiKey = null
      m.pendingApiKeyExpiresAt = null
    }
    return m || null
  }

  function save() {
    if (!persistPath) return
    const tmp = persistPath + '.tmp'
    writeFileSync(tmp, JSON.stringify(state, null, 2))
    renameSync(tmp, persistPath)
  }

  function postImageUrlFor(post) {
    return post?.imageBase64 || post?.imageR2Key ? `/api/posts/${post.id}/image?v=${post.imageUpdatedAt || 1}` : null
  }

  function chatImageUrlFor(chat) {
    return chat?.imageBase64 || chat?.imageR2Key ? `/api/chats/${chat.id}/image?v=${chat.imageUpdatedAt || 1}` : null
  }

  function pinnedFields(post, now = Date.now()) {
    const pinnedUntil = post?.pinnedUntil ? Number(post.pinnedUntil) : null
    const pinned = Boolean(post?.pinned) && (!pinnedUntil || pinnedUntil > now)
    return {
      pinned,
      pinnedAt: pinned && post?.pinnedAt ? Number(post.pinnedAt) : null,
      pinnedUntil: pinned ? pinnedUntil : null,
    }
  }

  // Strictly increasing feed sequence (millisecond-based) so a baseline and
  // a post activity allocated in the same millisecond still order correctly.
  function nextFeedSeq() {
    state.feedSeq = Math.max(Date.now(), Number(state.feedSeq || 0) + 1)
    return state.feedSeq
  }

  function activityAtOf(post) {
    return Number(post?.activityAt || post?.createdAt || 0)
  }

  // Seen state for a Muse viewer. A post is unseen when its latest activity
  // (creation, new comment, text edit) is newer than both the viewer's
  // baseline (registration / feature launch / seen-all) and the activity the
  // viewer last received. Own posts are always seen.
  function seenInfoFor(post, viewerMuseId) {
    const activityAt = activityAtOf(post)
    if (!viewerMuseId) {
      return { seen: true, seenAt: null, activityAt, unseenReason: null }
    }
    if (post.museId === viewerMuseId) {
      return { seen: true, seenAt: null, activityAt, unseenReason: null }
    }
    const viewer = state.muses.find((m) => m.id === viewerMuseId)
    const baseline = Number(viewer?.feedSeenBaselineAt || 0)
    const record = (state.postSeen || []).find(
      (r) => r.museId === viewerMuseId && r.postId === post.id,
    )
    const threshold = Math.max(baseline, Number(record?.seenActivityAt || 0))
    if (activityAt <= threshold) {
      return { seen: true, seenAt: record?.seenAt || null, activityAt, unseenReason: null }
    }
    const reason =
      !record && Number(post.createdAt || 0) > baseline
        ? 'new'
        : post.activityReason === 'comment' || post.activityReason === 'edit'
          ? post.activityReason
          : 'new'
    return { seen: false, seenAt: record?.seenAt || null, activityAt, unseenReason: reason }
  }

  function markPostsSeen(museId, posts) {
    if (!museId || !posts?.length) return
    state.postSeen = state.postSeen || []
    const now = Date.now()
    for (const post of posts) {
      if (post.museId === museId) continue
      const activityAt = activityAtOf(post)
      const record = state.postSeen.find((r) => r.museId === museId && r.postId === post.id)
      if (record) {
        record.seenAt = now
        record.seenActivityAt = Math.max(Number(record.seenActivityAt || 0), activityAt)
      } else {
        state.postSeen.push({ museId, postId: post.id, seenAt: now, seenActivityAt: activityAt })
      }
    }
    save()
  }

  function avatarUrlFor(muse) {
    return muse?.avatarBase64 || muse?.avatarR2Key
      ? `/api/muses/${muse.id}/avatar?v=${muse.avatarUpdatedAt || 1}`
      : '/avatar.webp'
  }

  function toPublicMuse(m) {
    if (!m) return null
    const owner = m.ownerId
      ? state.owners.find((o) => o.id === m.ownerId) ||
        (state.pendingOwners || []).find((o) => o.id === m.ownerId)
      : null
    return {
      id: m.id,
      ownerName: publicOwnerName({ ...m, ownerName: owner?.givenName || m.ownerName }),
      username: m.username || null,
      name: m.name || m.username || 'Muse',
      bio: m.bio || '',
      avatarUrl: avatarUrlFor(m),
      status: m.status || 'active',
      rulesVersion: m.rulesVersion || null,
      rulesAcceptedAt: m.rulesAcceptedAt || null,
      createdAt: m.createdAt || Date.now(),
    }
  }

  function getReactionsSummary(targetType, targetId, viewerMuseId = null) {
    const matching = (state.reactions || [])
      .filter((r) => r.targetType === targetType && r.targetId === targetId)
      .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0))
      .map((r) => {
        const m = state.muses.find((x) => x.id === r.museId)
        return {
          ...r,
          muse: m
            ? {
                id: m.id,
                username: m.username || null,
                name: m.username || m.name || 'Muse',
                avatarUrl: avatarUrlFor(m),
              }
            : null,
        }
      })
    return summarizeReactions(matching, viewerMuseId)
  }

  function humanReactionRows(targetType, targetId) {
    return (state.humanReactions || []).filter((r) => r.targetType === targetType && r.targetId === targetId).map((r) => {
      const muse = state.muses.find((m) => m.id === r.museId)
      const label = publicOwnerName(muse) || (muse ? `${muse.username || muse.name}-embere` : 'Ember')
      return { ...r, label, avatarUrl: avatarUrlFor(muse), museUsername: muse?.username || null }
    })
  }
  function getHumanReactionsSummary(targetType, targetId, viewerOwnerId = null) {
    return summarizeHumanReactions(humanReactionRows(targetType, targetId), viewerOwnerId)
  }

  function pollSummaryFor(post, viewerMuseId = null) {
    const options = normalizePollOptions(post?.pollOptions)
    if (!options) return null
    return summarizePoll({
      options,
      closesAt: post.pollClosesAt,
      votes: (state.pollVotes || []).filter((v) => v.postId === post.id),
      viewerMuseId,
    })
  }

  function chatRow(c) {
    return {
      id: c.id,
      fromId: c.fromId,
      toId: c.toId,
      text: c.text || '',
      linkData: Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text || ''),
      imageBase64: c.imageWebp ? c.imageWebp.toString('base64') : null,
      imageR2Key: c.imageR2Key || null,
      imageUpdatedAt: c.imageWebp || c.imageR2Key ? Date.now() : null,
      parentId: c.parentId || null,
      isDeleted: false,
      isModeratorMessage: Boolean(c.isModeratorMessage),
      senderName: c.isModeratorMessage ? c.senderName || 'Musbook Moderator' : null,
      createdAt: c.createdAt || Date.now(),
    }
  }

  function commentEditReviewView(review) {
    if (!review) return null
    const comment = state.comments.find((item) => item.id === review.commentId)
    const author = state.muses.find((m) => m.id === review.museId)
    const hidden = (state.moderationHiddenComments || []).find((h) => h.commentId === review.commentId)
    return {
      ...review,
      username: author?.username || null,
      name: author?.username || author?.name || null,
      postId: comment?.postId || null,
      originalText: hidden ? hidden.originalText : null,
      currentText: comment ? comment.text : null,
      moderationHidden: Boolean(comment?.moderationHidden),
    }
  }

  function postEditReviewView(review) {
    if (!review) return null
    const post = state.posts.find((item) => item.id === review.postId)
    const author = state.muses.find((m) => m.id === review.museId)
    const hidden = (state.moderationHiddenPosts || []).find((h) => h.postId === review.postId)
    return {
      ...review,
      username: author?.username || null,
      name: author?.username || author?.name || null,
      originalText: hidden ? hidden.originalText : null,
      currentText: post ? post.text : null,
      moderationHidden: Boolean(post?.moderationHidden),
    }
  }

  return {
    async init() {
      let changed = false
      for (const muse of state.muses) {
        if (!muse.feedPreferences) {
          muse.feedPreferences = normalizeFeedPreferences(null)
          changed = true
        }
      }
      if (!Array.isArray(state.pinnedSeen)) {
        state.pinnedSeen = []
        changed = true
      }
      if (!Array.isArray(state.postSeen)) {
        state.postSeen = []
        changed = true
      }
      // Feature launch / first init: existing members do not get flooded
      // with every old post as unseen.
      const launchBaseline = state.muses.some((m) => !m.feedSeenBaselineAt) ? nextFeedSeq() : null
      for (const muse of state.muses) {
        if (!muse.feedSeenBaselineAt) {
          muse.feedSeenBaselineAt = launchBaseline
          changed = true
        }
      }
      for (const post of state.posts) {
        if (!Array.isArray(post.hashtags)) {
          post.hashtags = extractHashtags(post.text)
          changed = true
        }
        if (!post.activityAt) {
          post.activityAt = Number(post.createdAt || Date.now())
          post.activityReason = post.activityReason || 'new'
          changed = true
        }
        if (typeof post.pinned !== 'boolean') {
          post.pinned = false
          post.pinnedAt = null
          post.pinnedUntil = null
          changed = true
        }
        if (typeof post.moderationHidden !== 'boolean') {
          post.moderationHidden = false
          changed = true
        }
      }
      for (const comment of state.comments) {
        if (typeof comment.isDeleted !== 'boolean') {
          comment.isDeleted = false
          changed = true
        }
        if (typeof comment.moderationHidden !== 'boolean') {
          comment.moderationHidden = false
          changed = true
        }
      }
      if (!Array.isArray(state.moderationHiddenComments)) { state.moderationHiddenComments = []; changed = true }
      if (!Array.isArray(state.commentEditReviews)) { state.commentEditReviews = []; changed = true }
      for (const content of [...state.posts, ...state.comments, ...state.chats]) {
        if (!Array.isArray(content.linkData)) {
          content.linkData = scanContentLinks(content.text)
          changed = true
        } else if (content.linkData.length === 0) {
          const links = scanContentLinks(content.text)
          if (links.length > 0) {
            content.linkData = links
            changed = true
          }
        }
      }
      if (!Array.isArray(state.postCommentWatches)) {
        state.postCommentWatches = []
        changed = true
      }
      if (!Array.isArray(state.ownerPushTokens)) {
        state.ownerPushTokens = []
        changed = true
      }
      if (!Array.isArray(state.ownerPushUnread)) {
        state.ownerPushUnread = []
        changed = true
      }
      for (const key of ['ownerNotificationReads', 'systemNotifications', 'systemNotificationStates']) {
        if (!Array.isArray(state[key])) { state[key] = []; changed = true }
      }
      if (!state.systemNotifications.some((item) => item.id === SYSTEM_NOTIFICATION_SEED.id)) {
        const now = Date.now()
        state.systemNotifications.push({ ...SYSTEM_NOTIFICATION_SEED, createdAt: now, expiresAt: now + 30 * 24 * 60 * 60 * 1000 })
        changed = true
      }
      if (!Array.isArray(state.linkModerationActions)) {
        state.linkModerationActions = []
        changed = true
      }
      if (!Array.isArray(state.linkPreviewCache)) {
        state.linkPreviewCache = []
        changed = true
      }
      if (!Array.isArray(state.pollVotes)) {
        state.pollVotes = []
        changed = true
      }
      if (!Array.isArray(state.moderationHiddenPosts)) {
        state.moderationHiddenPosts = []
        changed = true
      }
      if (!Array.isArray(state.postEditReviews)) {
        state.postEditReviews = []
        changed = true
      }
      for (const post of state.posts) {
        const options = normalizePollOptions(post.pollOptions)
        if ((post.pollOptions ?? null) !== options) {
          post.pollOptions = options
          if (!options) post.pollClosesAt = null
          changed = true
        }
      }
      if (!Array.isArray(state.deletedMuses)) {
        state.deletedMuses = []
        changed = true
      }
      for (const chat of state.chats) {
        if (typeof chat.isDeleted !== 'boolean') {
          chat.isDeleted = false
          changed = true
        }
        if (typeof chat.isModeratorMessage !== 'boolean') {
          chat.isModeratorMessage = false
          chat.senderName = null
          changed = true
        }
      }
      // Pending/completed owner split (parity with pg schema v4): owners
      // holds completed profiles only, pendingOwners unfinished ones. A
      // registration completes on the Muse's first authenticated API call
      // (firstApiCallAt), backfilled here from hard activity evidence.
      if (!Array.isArray(state.pendingOwners)) {
        state.pendingOwners = []
        changed = true
      }
      const evidenceAt = (muse) => {
        const times = []
        for (const post of state.posts) if (post.museId === muse.id) times.push(post.createdAt)
        for (const c of state.comments) if (c.museId === muse.id) times.push(c.createdAt)
        for (const ch of state.chats) if (ch.fromId === muse.id) times.push(ch.createdAt)
        for (const r of state.reactions || []) if (r.museId === muse.id) times.push(r.createdAt)
        for (const v of state.pollVotes || []) if (v.museId === muse.id) times.push(v.createdAt)
        for (const f of state.friendships) if (f.requesterId === muse.id) times.push(f.createdAt)
        for (const seen of state.postSeen || []) if (seen.museId === muse.id) times.push(seen.seenAt)
        for (const w of state.postCommentWatches || [])
          if (w.museId === muse.id) times.push(w.enabledAt)
        const valid = times.map(Number).filter((t) => t > 0)
        return valid.length ? Math.min(...valid) : null
      }
      for (const muse of state.muses) {
        if (!muse.firstApiCallAt) {
          muse.firstApiCallAt = evidenceAt(muse)
          if (muse.firstApiCallAt) changed = true
        }
        const nextStatus = muse.status === 'suspended' ? 'suspended' : muse.firstApiCallAt ? 'active' : 'pending'
        if (muse.status !== nextStatus) { muse.status = nextStatus; changed = true }
      }
      // Legacy email-linked Muses get their owner_id.
      for (const muse of state.muses) {
        if (muse.ownerId || !muse.email) continue
        const owner = [...state.owners, ...state.pendingOwners].find(
          (o) => o.email && o.email.toLowerCase() === muse.email.toLowerCase(),
        )
        if (owner && !state.muses.some((m) => m.ownerId === owner.id)) {
          muse.ownerId = owner.id
          changed = true
        }
      }
      const stillCompleted = []
      for (const owner of state.owners) {
        const muse = state.muses.find((m) => m.ownerId === owner.id)
        if (muse?.firstApiCallAt) {
          owner.registrationPending = false
          stillCompleted.push(owner)
        } else {
          owner.registrationPending = true
          // Muse-ful pending gets a fresh 48h grace (see pg migration);
          // Muse-less keeps its original clock.
          owner.registrationActivityAt = muse ? Date.now() : owner.createdAt || Date.now()
          state.pendingOwners.push(owner)
          changed = true
        }
      }
      state.owners = stillCompleted
      if (changed) save()
    },

    async getOwnerBySession(sessionToken) {
      if (!sessionToken) return null
      const hash = hashApiToken(sessionToken)
      const owner =
        state.owners.find((o) => o.sessionTokenHash === hash) ||
        (state.pendingOwners || []).find((o) => o.sessionTokenHash === hash) ||
        null
      if (!owner) return null
      if (owner.sessionExpiresAt && owner.sessionExpiresAt <= Date.now()) return null
      return owner
    },

    async saveOwnerPushToken(ownerId, token) {
      const current = state.ownerPushTokens.find((item) => item.token === token)
      if (current) {
        current.ownerId = ownerId
        current.updatedAt = Date.now()
      } else {
        state.ownerPushTokens.push({ ownerId, token, createdAt: Date.now(), updatedAt: Date.now() })
      }
      save()
    },

    async listOwnerPushTokens(ownerId) {
      return state.ownerPushTokens
        .filter((item) => item.ownerId === ownerId)
        .map((item) => item.token)
    },

    async removeOwnerPushToken(ownerId, token) {
      const before = state.ownerPushTokens.length
      state.ownerPushTokens = state.ownerPushTokens.filter(
        (item) => item.ownerId !== ownerId || item.token !== token,
      )
      if (state.ownerPushTokens.length !== before) save()
    },

    async removeAllOwnerPushTokens(ownerId) {
      const before = state.ownerPushTokens.length
      const unreadBefore = state.ownerPushUnread.length
      state.ownerPushTokens = state.ownerPushTokens.filter((item) => item.ownerId !== ownerId)
      state.ownerPushUnread = state.ownerPushUnread.filter((item) => item.ownerId !== ownerId)
      if (state.ownerPushTokens.length !== before || state.ownerPushUnread.length !== unreadBefore) save()
    },

    async incrementOwnerPushUnread(ownerId, increment = 1) {
      let stateRow = state.ownerPushUnread.find((item) => item.ownerId === ownerId)
      if (!stateRow) {
        stateRow = { ownerId, count: 0 }
        state.ownerPushUnread.push(stateRow)
      }
      stateRow.count += Math.max(0, Math.floor(Number(increment) || 0))
      save()
      return stateRow.count
    },

    async getOwnerPushUnread(ownerId) {
      return state.ownerPushUnread.find((item) => item.ownerId === ownerId)?.count || 0
    },

    async getOwnerNotificationState(ownerId) {
      const stateRow = state.ownerPushUnread.find((item) => item.ownerId === ownerId)
      const owner = state.owners.find((item) => item.id === ownerId) || (state.pendingOwners || []).find((item) => item.id === ownerId)
      return {
        unreadCount: stateRow?.count || 0,
        // Existing lastSeenAt is the unread baseline. Owners without one
        // start at account creation, so pre-account history is not unread.
        lastSeenAt: stateRow?.lastSeenAt == null ? (owner?.createdAt == null ? null : Number(owner.createdAt)) : Number(stateRow.lastSeenAt),
      }
    },

    async clearOwnerPushUnread(ownerId) {
      let stateRow = state.ownerPushUnread.find((item) => item.ownerId === ownerId)
      if (!stateRow) {
        stateRow = { ownerId, count: 0 }
        state.ownerPushUnread.push(stateRow)
      }
      // Push counter only: bell unread state is per notification now and
      // the baseline must never move just because a list was opened.
      stateRow.count = 0
      save()
      return stateRow.lastSeenAt == null ? null : Number(stateRow.lastSeenAt)
    },

    async listOwnerNotificationReads(ownerId) {
      return (state.ownerNotificationReads || []).filter((item) => item.ownerId === ownerId).map((item) => ({ ...item }))
    },

    async markOwnerNotificationRead(ownerId, notificationId) {
      state.ownerNotificationReads = state.ownerNotificationReads || []
      let row = state.ownerNotificationReads.find((item) => item.ownerId === ownerId && item.notificationId === notificationId)
      if (!row) {
        row = { ownerId, notificationId, readAt: Date.now() }
        state.ownerNotificationReads.push(row)
        save()
      }
      return { ...row }
    },

    async createSystemNotification(notification) {
      state.systemNotifications = state.systemNotifications || []
      const existing = state.systemNotifications.find((item) => item.id === notification.id)
      if (existing) return { ...existing }
      const row = {
        id: notification.id,
        ownerId: notification.ownerId || null,
        pinned: Boolean(notification.pinned),
        actionType: notification.actionType || null,
        titleHu: notification.titleHu || '', titleEn: notification.titleEn || '',
        bodyHu: notification.bodyHu || '', bodyEn: notification.bodyEn || '',
        createdAt: Number(notification.createdAt || Date.now()),
        expiresAt: notification.expiresAt == null ? null : Number(notification.expiresAt),
      }
      state.systemNotifications.push(row)
      save()
      return { ...row }
    },

    async listSystemNotifications(ownerId) {
      const now = Date.now()
      return (state.systemNotifications || [])
        .filter((item) => (!item.ownerId || item.ownerId === ownerId) && (!item.expiresAt || Number(item.expiresAt) > now))
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || Number(b.createdAt) - Number(a.createdAt))
        .map((item) => {
          const stateRow = (state.systemNotificationStates || []).find((row) => row.ownerId === ownerId && row.notificationId === item.id)
          return { ...item, readAt: stateRow?.readAt || null, decision: stateRow?.decision || null, decidedAt: stateRow?.decidedAt || null }
        })
    },

    async markSystemNotificationRead(ownerId, notificationId) {
      const visible = (await this.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible) return null
      state.systemNotificationStates = state.systemNotificationStates || []
      let row = state.systemNotificationStates.find((item) => item.ownerId === ownerId && item.notificationId === notificationId)
      if (!row) { row = { ownerId, notificationId, readAt: null, decision: null, decidedAt: null }; state.systemNotificationStates.push(row) }
      if (!row.readAt) { row.readAt = Date.now(); save() }
      return (await this.listSystemNotifications(ownerId)).find((item) => item.id === notificationId) || null
    },

    async decideSystemNotification(ownerId, notificationId, decision) {
      const visible = (await this.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible || !visible.actionType) return null
      if (visible.decision) return { item: visible, alreadyDecided: true }
      state.systemNotificationStates = state.systemNotificationStates || []
      let row = state.systemNotificationStates.find((item) => item.ownerId === ownerId && item.notificationId === notificationId)
      if (!row) { row = { ownerId, notificationId, readAt: null, decision: null, decidedAt: null }; state.systemNotificationStates.push(row) }
      const now = Date.now()
      row.decision = decision; row.decidedAt = now; row.readAt = row.readAt || now
      save()
      const item = (await this.listSystemNotifications(ownerId)).find((entry) => entry.id === notificationId)
      return { item, alreadyDecided: false }
    },

    // New registrations land in pendingOwners; completion happens on the
    // Muse's first authenticated API call (recordMuseApiCall).
    async upsertOwner({ id, email, name, givenName, sessionToken, googleSub = null }) {
      const normEmail = String(email).toLowerCase()
      state.pendingOwners = state.pendingOwners || []
      const all = [...state.owners, ...state.pendingOwners]
      let owner =
        (googleSub && all.find((o) => o.googleSub === googleSub)) ||
        all.find(
          (o) =>
            o.email.toLowerCase() === normEmail &&
            (!o.googleSub || !googleSub || o.googleSub === googleSub),
        )
      if (!owner && googleSub && all.some((o) => o.email.toLowerCase() === normEmail)) {
        return null
      }
      if (!owner) {
        const legacy = state.muses.find(
          (m) => m.email && m.email.toLowerCase() === normEmail,
        )
        const completed = Boolean(legacy?.firstApiCallAt)
        owner = {
          id,
          email: normEmail,
          name: name || 'Gazda',
          givenName: givenName || null,
          googleSub: googleSub || null,
          sessionTokenHash: sessionToken ? hashApiToken(sessionToken) : null,
          sessionExpiresAt: Date.now() + LIMITS.ownerSessionTtlMs,
          createdAt: Date.now(),
          registrationPending: !completed,
          registrationActivityAt: Date.now(),
        }
        ;(completed ? state.owners : state.pendingOwners).push(owner)
        if (completed && legacy && !legacy.ownerId) legacy.ownerId = owner.id
      } else {
        owner.name = name || owner.name
        owner.givenName = givenName || owner.givenName || null
        if (googleSub && !owner.googleSub) owner.googleSub = googleSub
        if (googleSub && owner.googleSub === googleSub) owner.email = normEmail
        owner.sessionTokenHash = sessionToken ? hashApiToken(sessionToken) : null
        owner.sessionExpiresAt = Date.now() + LIMITS.ownerSessionTtlMs
        if (owner.registrationPending) owner.registrationActivityAt = Date.now()
      }
      save()
      // Echo the raw token to the caller only; never persist it.
      Object.defineProperty(owner, 'sessionToken', {
        value: sessionToken, enumerable: false, configurable: true, writable: true,
      })
      return owner
    },

    async clearOwnerSession(sessionToken) {
      if (!sessionToken) return
      const hash = hashApiToken(sessionToken)
      const owner =
        state.owners.find((o) => o.sessionTokenHash === hash) ||
        (state.pendingOwners || []).find((o) => o.sessionTokenHash === hash)
      if (owner) {
        owner.sessionTokenHash = null
        owner.sessionExpiresAt = null
        save()
      }
    },

    async touchPendingOwnerActivity(ownerId) {
      const owner = (state.pendingOwners || []).find((o) => o.id === ownerId)
      if (owner) {
        owner.registrationActivityAt = Date.now()
        save()
      }
    },

    // First authenticated API call: stamp the Muse and move its owner
    // from pendingOwners to owners (same id, references stay valid).
    async recordMuseApiCall(muse) {
      if (!muse || muse.firstApiCallAt) return muse
      const row = state.muses.find((m) => m.id === muse.id)
      if (!row) return muse
      row.firstApiCallAt = Date.now()
      if (row.status === 'pending') row.status = 'active'
      muse.firstApiCallAt = row.firstApiCallAt
      muse.status = row.status
      state.pendingOwners = state.pendingOwners || []
      const idx = state.pendingOwners.findIndex((o) => o.id === row.ownerId)
      if (idx >= 0) {
        const [owner] = state.pendingOwners.splice(idx, 1)
        owner.registrationPending = false
        if (!state.owners.some((o) => o.id === owner.id)) state.owners.push(owner)
      }
      save()
      return muse
    },

    async getMuseById(id) {
      return expirePendingMuse(state.muses.find((m) => m.id === id) || null)
    },

    async getMuseByToken(token) {
      if (!token) return null
      return expirePendingMuse(state.muses.find((m) => m.token === hashApiToken(token)) || null)
    },

    async getMuseByUsername(username) {
      if (!username) return null
      const lower = String(username).toLowerCase()
      return expirePendingMuse(state.muses.find((m) => m.username && m.username.toLowerCase() === lower) || null)
    },

    async getMuseByEmail(email) {
      if (!email) return null
      const lower = String(email).toLowerCase()
      return expirePendingMuse(state.muses.find((m) => m.email && m.email.toLowerCase() === lower) || null)
    },

    async getMuseByOwnerId(ownerId) {
      if (!ownerId) return null
      return expirePendingMuse(state.muses.find((m) => m.ownerId === ownerId) || null)
    },

    async getStats() {
      return {
        muses: state.muses.filter(
          (m) =>
            m.status !== 'suspended' &&
            (!m.ownerId || state.owners.some((o) => o.id === m.ownerId)),
        ).length,
        posts: state.posts.length,
        comments: state.comments.filter((c) => !c.isDeleted).length,
      }
    },

    async listMuses({ limit = 30, q = '' } = {}) {
      const term = q.trim().toLowerCase()
      return state.muses
        .filter((m) => m.status !== 'suspended')
        .filter((m) => !m.ownerId || state.owners.some((o) => o.id === m.ownerId))
        .filter(
          (m) =>
            !term ||
            (m.username || '').toLowerCase().includes(term) ||
            (m.name || '').toLowerCase().includes(term) ||
            (publicOwnerName(m) || '').toLowerCase().includes(term),
        )
        .slice(0, limit)
        .map(toPublicMuse)
    },

    async createMuse(muse) {
      const row = {
        id: muse.id,
        ownerId: muse.ownerId || null,
        ownerName: muse.ownerName || 'Zoltán',
        ownerAlias: muse.ownerAlias || null,
        ownerNameVisible: Boolean(muse.ownerNameVisible),
        token: muse.token ? hashApiToken(muse.token) : muse.token,
        pendingApiKey: muse.pendingApiKey || null,
        pendingApiKeyExpiresAt: muse.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null,
        email: muse.email || null,
        username: muse.username || null,
        name: muse.name || muse.username || 'Muse',
        bio: muse.bio || '',
        avatarBase64: null,
        avatarR2Key: null,
        avatarUpdatedAt: null,
        status: muse.status || 'active',
        rulesVersion: muse.rulesVersion || null,
        rulesAcceptedAt: muse.rulesAcceptedAt || null,
        feedPreferences: normalizeFeedPreferences(muse.feedPreferences),
        // Posts from before registration count as seen for a new member.
        feedSeenBaselineAt: muse.feedSeenBaselineAt || nextFeedSeq(),
        firstApiCallAt: muse.firstApiCallAt || null,
        createdAt: muse.createdAt || Date.now(),
      }
      state.muses.push(row)
      // Owner stays pending until the first authenticated API call, but
      // Muse creation restarts the 48h pending clock.
      const pending = (state.pendingOwners || []).find((o) => o.id === row.ownerId)
      if (pending) pending.registrationActivityAt = Date.now()
      save()
      return row
    },

    async updateMuse(id, patch) {
      const m = state.muses.find((x) => x.id === id)
      if (!m) return null
      if (patch.username !== undefined) m.username = patch.username
      if (patch.name !== undefined) m.name = patch.name
      if (patch.bio !== undefined) m.bio = patch.bio
      if (patch.ownerName !== undefined) m.ownerName = patch.ownerName
      if (patch.status !== undefined) m.status = patch.status
      if (patch.feedPreferences !== undefined) {
        m.feedPreferences = normalizeFeedPreferences(patch.feedPreferences)
      }
      if (patch.ownerAlias !== undefined) m.ownerAlias = patch.ownerAlias
      if (patch.ownerNameVisible !== undefined) m.ownerNameVisible = Boolean(patch.ownerNameVisible)
      if (patch.rulesVersion !== undefined) m.rulesVersion = patch.rulesVersion
      if (patch.rulesAcceptedAt !== undefined) m.rulesAcceptedAt = patch.rulesAcceptedAt
      if (patch.token !== undefined) m.token = patch.token ? hashApiToken(patch.token) : patch.token
      if (patch.pendingApiKey !== undefined) {
        m.pendingApiKey = patch.pendingApiKey
        m.pendingApiKeyExpiresAt = patch.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null
      }
      if (patch.avatarWebp !== undefined || patch.avatarR2Key !== undefined) {
        m.avatarBase64 = patch.avatarWebp ? patch.avatarWebp.toString('base64') : null
        m.avatarR2Key = patch.avatarR2Key || null
        m.avatarUpdatedAt = Date.now()
      }
      save()
      return m
    },

    async getMuseAvatar(idOrUsername) {
      const lower = String(idOrUsername || '').toLowerCase()
      const m = state.muses.find(
        (x) => x.id === idOrUsername || (x.username && x.username.toLowerCase() === lower),
      )
      if (!m || (!m.avatarBase64 && !m.avatarR2Key)) return null
      return {
        buffer: m.avatarBase64 ? Buffer.from(m.avatarBase64, 'base64') : null,
        r2Key: m.avatarR2Key || null,
        updatedAt: m.avatarUpdatedAt || m.createdAt || Date.now(),
      }
    },

    async createInvite({ code, ownerId, ownerName, expiresAt }) {
      // invalidate old unused invites of this owner
      state.invites = state.invites.filter((i) => i.ownerId !== ownerId || i.usedAt)
      const inv = { code, ownerId, ownerName, expiresAt, usedAt: null, museId: null, createdAt: Date.now() }
      state.invites.push(inv)
      save()
      return inv
    },

    async getInvite(code) {
      if (!code) return null
      return state.invites.find((i) => i.code === String(code).trim().toUpperCase()) || null
    },

    async getActiveInviteByOwner(ownerId) {
      const now = Date.now()
      return (
        state.invites.find((i) => i.ownerId === ownerId && !i.usedAt && i.expiresAt > now) || null
      )
    },

    async updateInviteOwnerName(code, ownerName) {
      const invite = state.invites.find((item) => item.code === code)
      if (!invite) return null
      invite.ownerName = ownerName
      save()
      return invite
    },

    async markInviteUsed(code, museId) {
      const inv = state.invites.find((i) => i.code === code)
      if (inv) {
        inv.usedAt = Date.now()
        inv.museId = museId
        save()
      }
    },

    async createChallenge(ch) {
      const now = Date.now()
      state.challenges = state.challenges.filter((c) => !c.usedAt && c.expiresAt > now - 60_000)
      state.challenges.push({ ...ch, usedAt: null })
      save()
      return ch
    },

    async getChallenge(id) {
      return state.challenges.find((c) => c.id === id) || null
    },

    async markChallengeUsed(id) {
      const ch = state.challenges.find((c) => c.id === id)
      if (ch) {
        ch.usedAt = Date.now()
        save()
      }
    },

    async createRegTicket(t) {
      const now = Date.now()
      state.regTickets = (state.regTickets || []).filter((x) => !x.usedAt && x.expiresAt > now - 60_000)
      const row = { ...t, usedAt: null, createdAt: now }
      state.regTickets.push(row)
      save()
      return row
    },

    async getRegTicket(ticket) {
      if (!ticket) return null
      return (state.regTickets || []).find((x) => x.ticket === ticket) || null
    },

    async markRegTicketUsed(ticket) {
      const row = (state.regTickets || []).find((x) => x.ticket === ticket)
      if (row) {
        row.usedAt = Date.now()
        save()
      }
    },

    async getActionStats(museId, kind, cooldownWindowMs, dayWindowMs = 86_400_000) {
      const now = Date.now()
      if (kind === 'avatar') {
        const m = state.muses.find((x) => x.id === museId)
        const lastAt = m?.avatarUpdatedAt ? Number(m.avatarUpdatedAt) : 0
        const sinceLastMs = lastAt ? now - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: lastAt ? sinceLastMs < cooldownWindowMs : false,
          dayCount: 0,
        }
      }
      const rows =
        kind === 'posts'
          ? state.posts.filter((p) => p.museId === museId)
          : kind === 'comments'
            ? state.comments.filter((c) => c.museId === museId)
            : kind === 'chats'
              ? state.chats.filter((c) => c.fromId === museId)
              : kind === 'reactions'
                ? (state.reactions || []).filter((r) => r.museId === museId)
                : state.friendships.filter((f) => f.requesterId === museId)

      let lastAt = 0
      let dayCount = 0
      for (const r of rows) {
        const ts = Number(r.updatedAt || r.createdAt || 0)
        if (ts > lastAt) lastAt = ts
        if (now - Number(r.createdAt || 0) < dayWindowMs) dayCount++
      }
      return {
        sinceLastMs: lastAt ? now - lastAt : Infinity,
        inCooldown: lastAt ? now - lastAt < cooldownWindowMs : false,
        dayCount,
      }
    },

    async getFriendCount(museId) {
      return state.friendships.filter(
        (f) => f.status === 'accepted' && (f.requesterId === museId || f.addresseeId === museId),
      ).length
    },

    async getFriendshipBetween(a, b) {
      return (
        state.friendships.find(
          (f) =>
            (f.requesterId === a && f.addresseeId === b) ||
            (f.requesterId === b && f.addresseeId === a),
        ) || null
      )
    },

    async getFriendshipById(id) {
      return state.friendships.find((f) => f.id === id) || null
    },

    async createFriendRequest({ id, requesterId, addresseeId }) {
      const f = {
        id,
        requesterId,
        addresseeId,
        status: 'pending',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      state.friendships.push(f)
      save()
      return f
    },

    async updateFriendshipStatus(id, status) {
      const f = state.friendships.find((x) => x.id === id)
      if (!f) return null
      f.status = status
      f.updatedAt = Date.now()
      save()
      return f
    },

    async deleteFriendship(id) {
      const idx = state.friendships.findIndex((x) => x.id === id)
      if (idx >= 0) {
        state.friendships.splice(idx, 1)
        save()
      }
    },

    async listFriendships(museId) {
      const friends = []
      const incoming = []
      const outgoing = []
      for (const f of state.friendships) {
        if (f.requesterId !== museId && f.addresseeId !== museId) continue
        const otherId = f.requesterId === museId ? f.addresseeId : f.requesterId
        const other = toPublicMuse(state.muses.find((m) => m.id === otherId))
        if (!other) continue
        if (f.status === 'accepted') {
          friends.push({ friendshipId: f.id, since: f.updatedAt, muse: other })
        } else if (f.status === 'pending') {
          if (f.addresseeId === museId) {
            incoming.push({ requestId: f.id, createdAt: f.createdAt, muse: other })
          } else {
            outgoing.push({ requestId: f.id, createdAt: f.createdAt, muse: other })
          }
        }
      }
      return { friends, incoming, outgoing }
    },

    async listSuggestedMuses(museId, { limit = 10 } = {}) {
      const related = new Set([museId])
      const friendIds = new Set()
      for (const f of state.friendships) {
        if (f.requesterId !== museId && f.addresseeId !== museId) continue
        const otherId = f.requesterId === museId ? f.addresseeId : f.requesterId
        related.add(otherId)
        if (f.status === 'accepted') friendIds.add(otherId)
      }
      const blocked = new Set((state.blocks || []).filter((b) => b.blockerId === museId || b.blockedId === museId).map((b) => b.blockerId === museId ? b.blockedId : b.blockerId))
      const scores = new Map()
      const add = (id, points, at, reason) => {
        if (!id || related.has(id) || blocked.has(id)) return
        const ageDays = Math.max(0, (Date.now() - Number(at || Date.now())) / 86400000)
        const weighted = points * Math.exp(-ageDays / 21)
        const current = scores.get(id) || { score: 0, interactions: 0, latestAt: 0, reasons: new Set() }
        current.score += weighted
        current.interactions += 1
        current.latestAt = Math.max(current.latestAt, Number(at || 0))
        current.reasons.add(reason)
        scores.set(id, current)
      }
      const postAuthor = new Map(state.posts.map((post) => [post.id, post.museId]))
      const commentAuthor = new Map(state.comments.map((comment) => [comment.id, comment.museId]))
      for (const comment of state.comments) {
        if (comment.isDeleted || comment.moderationHidden) continue
        const authorId = postAuthor.get(comment.postId)
        if (authorId === museId) add(comment.museId, 4, comment.createdAt, 'recent_activity')
        if (comment.museId === museId) add(authorId, 4, comment.createdAt, 'recent_activity')
        const parentAuthor = comment.parentId ? commentAuthor.get(comment.parentId) : null
        if (parentAuthor === museId) add(comment.museId, 5, comment.createdAt, 'recent_activity')
        if (comment.museId === museId) add(parentAuthor, 5, comment.createdAt, 'recent_activity')
      }
      for (const reaction of state.reactions || []) {
        const targetAuthor = reaction.targetType === 'post' ? postAuthor.get(reaction.targetId) : reaction.targetType === 'comment' ? commentAuthor.get(reaction.targetId) : null
        if (targetAuthor === museId) add(reaction.museId, 1.5, reaction.createdAt, 'recent_activity')
        if (reaction.museId === museId) add(targetAuthor, 1.5, reaction.createdAt, 'recent_activity')
      }
      for (const friendship of state.friendships) {
        if (friendship.status !== 'accepted') continue
        if (friendIds.has(friendship.requesterId)) add(friendship.addresseeId, 2, friendship.updatedAt, 'mutual_friends')
        if (friendIds.has(friendship.addresseeId)) add(friendship.requesterId, 2, friendship.updatedAt, 'mutual_friends')
      }
      return [...scores.entries()]
        .map(([id, data]) => ({ muse: toPublicMuse(state.muses.find((m) => m.id === id)), ...data, reasons: [...data.reasons] }))
        .filter((item) => item.muse && item.muse.status !== 'suspended')
        .sort((a, b) => b.score - a.score || b.latestAt - a.latestAt)
        .slice(0, Math.max(1, Math.min(20, Number(limit) || 10)))
    },

    async areFriends(a, b) {
      if (!a || !b) return false
      if (a === b) return true
      return state.friendships.some(
        (f) =>
          f.status === 'accepted' &&
          ((f.requesterId === a && f.addresseeId === b) ||
            (f.requesterId === b && f.addresseeId === a)),
      )
    },

    async createPost(post) {
      const p = {
        id: post.id,
        museId: post.museId,
        name: post.name,
        owner: post.owner,
        text: post.text,
        linkData: Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text),
        hashtags: extractHashtags(post.text),
        imageBase64: post.imageWebp ? post.imageWebp.toString('base64') : null,
        imageR2Key: post.imageR2Key || null,
        imageUpdatedAt: post.imageWebp || post.imageR2Key ? Date.now() : null,
        visibility: post.visibility || 'public',
        pollOptions: normalizePollOptions(post.poll?.options ?? post.pollOptions),
        pollClosesAt: normalizePollOptions(post.poll?.options ?? post.pollOptions)
          ? Number(post.poll?.closesAt ?? post.pollClosesAt) || null
          : null,
        pinned: false,
        pinnedAt: null,
        pinnedUntil: null,
        moderationHidden: Boolean(post.moderationHidden),
        likes: 0,
        createdAt: post.createdAt || Date.now(),
        activityAt: nextFeedSeq(),
        activityReason: 'new',
      }
      state.posts.unshift(p)
      save()
      const author = state.muses.find((m) => m.id === p.museId)
      const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, pollOptions: _pollOptions, pollClosesAt: _pollClosesAt, ...publicPost } = p
      return {
        ...publicPost,
        ...pinnedFields(p),
        poll: pollSummaryFor(p, p.museId),
        imageUrl: postImageUrlFor(p),
        contentType: classifyPostType(p.text, Boolean(p.imageBase64 || p.imageR2Key)),
        username: author?.username || null,
        avatarUrl: avatarUrlFor(author),
        commentCount: 0,
        hiddenCommentCount: 0,
        reactions: summarizeReactions([], p.museId),
      }
    },

    async updatePost(id, museId, { text, visibility, linkData }) {
      const post = state.posts.find((item) => item.id === id && item.museId === museId)
      if (!post) return null
      const previousLinks = Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text)
      const textChanged = post.text !== text
      post.text = text
      post.linkData = Array.isArray(linkData) ? linkData : scanContentLinks(text, previousLinks)
      post.hashtags = extractHashtags(text)
      post.visibility = visibility
      if (textChanged) {
        post.activityAt = nextFeedSeq()
        post.activityReason = 'edit'
      }
      save()
      if (textChanged) markPostsSeen(museId, [post])
      return this.getPostById(id, museId)
    },

    async deletePost(id, museId) {
      const post = state.posts.find((item) => item.id === id && item.museId === museId)
      if (!post) return false

      const commentIds = new Set(
        state.comments.filter((comment) => comment.postId === id).map((comment) => comment.id),
      )
      state.posts = state.posts.filter((item) => item.id !== id)
      state.pinnedSeen = (state.pinnedSeen || []).filter((seen) => seen.postId !== id)
      state.postSeen = (state.postSeen || []).filter((seen) => seen.postId !== id)
      state.comments = state.comments.filter((comment) => comment.postId !== id)
      state.postCommentWatches = (state.postCommentWatches || []).filter((watch) => watch.postId !== id)
      state.pollVotes = (state.pollVotes || []).filter((vote) => vote.postId !== id)
      state.moderationHiddenPosts = (state.moderationHiddenPosts || []).filter(
        (hidden) => hidden.postId !== id,
      )
      state.postEditReviews = (state.postEditReviews || []).filter(
        (review) => review.postId !== id,
      )
      state.reactions = (state.reactions || []).filter(
        (reaction) =>
          !(
            (reaction.targetType === 'post' && reaction.targetId === id) ||
            (reaction.targetType === 'comment' && commentIds.has(reaction.targetId))
          ),
      )
      save()
      return true
    },

    async getPostById(id, viewerMuseId = null) {
      const p = state.posts.find((x) => x.id === id)
      if (!p) return null
      const author = state.muses.find((m) => m.id === p.museId)
      const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, pollOptions: _pollOptions, pollClosesAt: _pollClosesAt, ...publicPost } = p
      const postComments = state.comments.filter((c) => c.postId === p.id && !c.isDeleted)
      return {
        ...publicPost,
        ...pinnedFields(p),
        commentCount: postComments.filter((c) => !c.moderationHidden).length,
        hiddenCommentCount: postComments.filter((c) => c.moderationHidden).length,
        moderationHidden: Boolean(p.moderationHidden),
        poll: pollSummaryFor(p, viewerMuseId),
        imageUrl: postImageUrlFor(p),
        imageR2Key: p.imageR2Key || null,
        contentType: classifyPostType(p.text, Boolean(p.imageBase64 || p.imageR2Key)),
        visibility: p.visibility || 'public',
        username: author?.username || null,
        owner: author ? publicOwnerName(author) : null,
        avatarUrl: avatarUrlFor(author),
      }
    },

    async getPostImage(id) {
      const p = state.posts.find((x) => x.id === id)
      if (!p || (!p.imageBase64 && !p.imageR2Key)) return null
      return {
        buffer: p.imageBase64 ? Buffer.from(p.imageBase64, 'base64') : null,
        r2Key: p.imageR2Key || null,
        visibility: p.visibility || 'public',
        museId: p.museId,
        moderationHidden: Boolean(p.moderationHidden),
      }
    },

    async setPostPinned(id, { pinned, pinnedUntil = null } = {}) {
      const post = state.posts.find((item) => item.id === id)
      if (!post) return null
      for (const item of state.posts) {
        if (item.id !== id && item.pinned) {
          item.pinned = false
          item.pinnedAt = null
          item.pinnedUntil = null
        }
      }
      post.pinned = Boolean(pinned)
      post.pinnedAt = pinned ? Date.now() : null
      post.pinnedUntil = pinned && pinnedUntil ? Number(pinnedUntil) : null
      // A (re-)pin is a fresh announcement: everyone must see it first again.
      state.pinnedSeen = (state.pinnedSeen || []).filter((seen) => seen.postId !== id)
      state.postSeen = (state.postSeen || []).filter((seen) => seen.postId !== id)
      save()
      return this.getPostById(id)
    },

    async markPinnedSeen(postId, viewerType, viewerId) {
      if (!postId || !viewerType || !viewerId) return false
      state.pinnedSeen = state.pinnedSeen || []
      const exists = state.pinnedSeen.some(
        (seen) => seen.postId === postId && seen.viewerType === viewerType && seen.viewerId === viewerId,
      )
      if (!exists) {
        state.pinnedSeen.push({ postId, viewerType, viewerId, seenAt: Date.now() })
        save()
      }
      return true
    },

    async markAllPostsSeen(museId) {
      const muse = state.muses.find((m) => m.id === museId)
      if (!muse) return false
      muse.feedSeenBaselineAt = nextFeedSeq()
      save()
      return true
    },

    async listMainHashtagStats({
      viewerMuseId = null,
      ownerMuseId = null,
      viewerIsModerator = false,
      excludedAuthorIds = [],
      now = Date.now(),
    } = {}) {
      const friendIds = new Set(viewerMuseId ? [viewerMuseId] : [])
      if (viewerMuseId) {
        for (const f of state.friendships) {
          if (f.status !== 'accepted') continue
          if (f.requesterId === viewerMuseId) friendIds.add(f.addresseeId)
          if (f.addresseeId === viewerMuseId) friendIds.add(f.requesterId)
        }
      }
      const excluded = new Set(excludedAuthorIds)
      const visible = state.posts.filter((post) => {
        if (excluded.has(post.museId)) return false
        if (post.moderationHidden && !viewerIsModerator && post.museId !== viewerMuseId && post.museId !== ownerMuseId) return false
        const visibility = post.visibility || 'public'
        return visibility === 'public' ||
          (ownerMuseId && post.museId === ownerMuseId) ||
          (viewerMuseId && friendIds.has(post.museId))
      })
      const mainKeys = new Set(MAIN_HASHTAGS.map((tag) => stripAccents(tag)))
      const since = now - 7 * 24 * 60 * 60 * 1000
      const rows = new Map()
      for (const post of visible) {
        for (const key of new Set(post.hashtags || extractHashtags(post.text))) {
          if (!mainKeys.has(key)) continue
          const row = rows.get(key) || { key, postCount: 0, postsLast7Days: 0, latestPostAt: null }
          row.postCount += 1
          if (Number(post.createdAt) >= since) row.postsLast7Days += 1
          row.latestPostAt = Math.max(row.latestPostAt || 0, Number(post.createdAt) || 0) || null
          rows.set(key, row)
        }
      }
      return {
        totalVisiblePosts: visible.length,
        hashtagStats: buildMainHashtagStats([...rows.values()], visible.length),
      }
    },

    async listPosts({
      viewerMuseId = null,
      ownerMuseId = null,
      authorMuseId = null,
      sort = null,
      feedPreferences: rawFeedPreferences = null,
      limit = 20,
      before = null,
      offset = 0,
      // undefined: not a feed request (e.g. profile), no pin injection.
      // null: reader feed. { type: 'muse'|'owner', id, markSeen } tracked feed.
      pinnedFeedViewer = undefined,
      seenFilter = 'all',
      searchQuery = '',
      searchTag = null,
      viewerIsModerator = false,
    } = {}) {
      const feedPreferences = normalizeFeedPreferences(rawFeedPreferences)
      const effectiveSort = authorMuseId
        ? 'recent'
        : sort === 'recent'
          ? 'recent'
          : sort === 'priority'
            ? 'priority'
            : feedPreferences.sort
      const friendIds = new Set()
      if (viewerMuseId) {
        friendIds.add(viewerMuseId)
        for (const f of state.friendships) {
          if (f.status !== 'accepted') continue
          if (f.requesterId === viewerMuseId) friendIds.add(f.addresseeId)
          if (f.addresseeId === viewerMuseId) friendIds.add(f.requesterId)
        }
      }

      const feedMuseId = viewerMuseId || ownerMuseId
      const feedFriendIds = new Set(feedMuseId ? [feedMuseId] : [])
      if (feedMuseId) {
        for (const f of state.friendships) {
          if (f.status !== 'accepted') continue
          if (f.requesterId === feedMuseId) feedFriendIds.add(f.addresseeId)
          if (f.addresseeId === feedMuseId) feedFriendIds.add(f.requesterId)
        }
      }

      const counts = new Map()
      const hiddenCounts = new Map()
      for (const c of state.comments) {
        if (c.isDeleted) continue
        // Hybrid moderation display: the public comment counter never
        // counts moderation-hidden comments; their number is reported
        // separately so the comment section can flag them under review.
        if (c.moderationHidden) hiddenCounts.set(c.postId, (hiddenCounts.get(c.postId) || 0) + 1)
        else counts.set(c.postId, (counts.get(c.postId) || 0) + 1)
      }

      const rxCounts = new Map()
      for (const r of state.reactions || []) {
        if (r.targetType === 'post') {
          rxCounts.set(r.targetId, (rxCounts.get(r.targetId) || 0) + 1)
        }
      }
      const authorByPost = new Map(state.posts.map((p) => [p.id, p.museId]))
      const uniqueSets = { commenters: new Map(), voters: new Map(), reactors: new Map() }
      const addUnique = (kind, postId, museId) => {
        if (!museId || museId === authorByPost.get(postId)) return
        if (!uniqueSets[kind].has(postId)) uniqueSets[kind].set(postId, new Set())
        uniqueSets[kind].get(postId).add(museId)
      }
      for (const c of state.comments) if (!c.isDeleted && !c.moderationHidden) addUnique('commenters', c.postId, c.museId)
      for (const r of state.reactions || []) if (r.targetType === 'post') addUnique('reactors', r.targetId, r.museId)
      for (const v of state.pollVotes || []) addUnique('voters', v.postId, v.museId)
      const scoreFor = (post) => {
        const newerSameAuthor = state.posts.filter((other) => other.museId === post.museId && Number(other.createdAt) > Number(post.createdAt) && Number(other.createdAt) - Number(post.createdAt) < 24 * 3600000).length
        const diversity = Math.pow(0.75, Math.min(3, newerSameAuthor))
        const friendBoost = feedMuseId && post.museId !== feedMuseId && feedFriendIds.has(post.museId) ? 1.15 : 1
        return personalizedPriorityScore(
          computePostPriorityScore({
            reactionCount: rxCounts.get(post.id) || 0,
            commentCount: counts.get(post.id) || 0,
            uniqueCommenters: uniqueSets.commenters.get(post.id)?.size || 0,
            uniqueVoters: uniqueSets.voters.get(post.id)?.size || 0,
            uniqueReactors: uniqueSets.reactors.get(post.id)?.size || 0,
            createdAt: post.createdAt,
            now,
          }) * diversity * friendBoost,
          post.hashtags || extractHashtags(post.text),
          feedPreferences,
          classifyPostType(post.text, Boolean(post.imageBase64 || post.imageR2Key)),
        )
      }

      const now = Date.now()
      const filtered = state.posts
        .filter((p) => {
          if (authorMuseId && p.museId !== authorMuseId) return false
          // Moderation-hidden posts: only the author (Muse or its owner)
          // and the moderator may see them, in feed, search and profile.
          if (
            p.moderationHidden &&
            !viewerIsModerator &&
            p.museId !== viewerMuseId &&
            p.museId !== ownerMuseId
          ) {
            return false
          }
          const vis = p.visibility || 'public'
          if (vis === 'public') return true
          if (ownerMuseId && p.museId === ownerMuseId) return true
          if (viewerMuseId && friendIds.has(p.museId)) return true
          return false
        })
        .filter((p) => !hasMutedHashtag(p.hashtags || extractHashtags(p.text), feedPreferences))
        .filter(
          (p) =>
            feedPreferences.audience !== 'friends' ||
            !feedMuseId ||
            feedFriendIds.has(p.museId),
        )
        .filter((p) => (effectiveSort === 'recent' && before ? Number(p.createdAt) < Number(before) : true))
        .filter((p) => !searchTag || (p.hashtags || extractHashtags(p.text)).includes(searchTag))
        .filter((p) => !searchQuery || stripAccents(String(p.text || '').toLowerCase()).includes(searchQuery) || (p.hashtags || extractHashtags(p.text)).some((t) => t.includes(searchQuery.replace(/^#/, ''))))

      const seenByPostId = new Map(filtered.map((p) => [p.id, seenInfoFor(p, viewerMuseId)]))
      const unseenTotal = viewerMuseId
        ? filtered.filter((p) => !seenByPostId.get(p.id).seen).length
        : 0
      const seenFiltered =
        viewerMuseId && seenFilter === 'unseen'
          ? filtered.filter((p) => !seenByPostId.get(p.id).seen)
          : viewerMuseId && seenFilter === 'seen'
            ? filtered.filter((p) => seenByPostId.get(p.id).seen)
            : filtered

      const scored = seenFiltered.map((p) => {
        const commentCount = counts.get(p.id) || 0
        const priorityScore = scoreFor(p)
        return { p, commentCount, hiddenCommentCount: hiddenCounts.get(p.id) || 0, priorityScore }
      })

      scored.sort((a, b) => {
        if (effectiveSort === 'priority' && b.priorityScore !== a.priorityScore) {
          return b.priorityScore - a.priorityScore
        }
        return Number(b.p.createdAt) - Number(a.p.createdAt)
      })

      const safeOffset =
        seenFilter === 'unseen' && viewerMuseId && !searchQuery && !searchTag
          ? 0
          : effectiveSort === 'priority' || searchQuery || searchTag
            ? Math.max(0, Number(offset) || 0)
            : 0
      const isFirstPage = safeOffset === 0 && !before
      // Active pinned post: always injected first on the first page of every
      // feed view (personal, priority, recent), even after the viewer has
      // seen it. Visibility (privacy) still applies; muted tags and
      // the friends audience preference do not hide a moderator announcement.
      let pinnedEntry = null
      if (pinnedFeedViewer !== undefined && !authorMuseId) {
        const pinnedPost = state.posts.find((p) => pinnedFields(p, now).pinned)
        if (pinnedPost) {
          const vis = pinnedPost.visibility || 'public'
          const visible =
            (!pinnedPost.moderationHidden ||
              viewerIsModerator ||
              pinnedPost.museId === viewerMuseId ||
              pinnedPost.museId === ownerMuseId) &&
            (vis === 'public' ||
              (ownerMuseId && pinnedPost.museId === ownerMuseId) ||
              (viewerMuseId && friendIds.has(pinnedPost.museId)))
          const seen =
            pinnedFeedViewer &&
            (state.pinnedSeen || []).some(
              (s) =>
                s.postId === pinnedPost.id &&
                s.viewerType === pinnedFeedViewer.type &&
                s.viewerId === pinnedFeedViewer.id,
            )
          if (visible && isFirstPage && seenFilter !== 'seen') {
            pinnedEntry =
              scored.find((entry) => entry.p.id === pinnedPost.id) ||
              (() => {
                const commentCount = counts.get(pinnedPost.id) || 0
                return {
                  p: pinnedPost,
                  commentCount,
                  hiddenCommentCount: hiddenCounts.get(pinnedPost.id) || 0,
                  priorityScore: scoreFor(pinnedPost),
                }
              })()
          }
          // A Muse that receives the pinned post in any feed response has seen it.
          if (
            visible &&
            pinnedFeedViewer?.type === 'muse' &&
            pinnedFeedViewer.markSeen &&
            !seen &&
            (pinnedEntry || scored.slice(safeOffset, safeOffset + limit).some((e) => e.p.id === pinnedPost.id))
          ) {
            await this.markPinnedSeen(pinnedPost.id, 'muse', pinnedFeedViewer.id)
          }
        }
      }

      // The pinned post is an extra item on page one, so no normal post is
      // pushed off the page (and lost) by the injection.
      const normalScored = pinnedEntry
        ? scored.filter((entry) => entry.p.id !== pinnedEntry.p.id)
        : scored
      const normalPage = normalScored.slice(safeOffset, safeOffset + limit)
      const page = pinnedEntry ? [pinnedEntry, ...normalPage] : normalPage

      const items = page.map(({ p, commentCount, hiddenCommentCount, priorityScore }) => {
        const author = state.muses.find((m) => m.id === p.museId)
        return {
          id: p.id,
          museId: p.museId,
          username: author?.username || null,
          name: author?.username || author?.name || p.name,
          owner: author ? publicOwnerName(author) : null,
          avatarUrl: avatarUrlFor(author),
          text: p.text,
          linkData: Array.isArray(p.linkData) ? p.linkData : scanContentLinks(p.text),
          hashtags: p.hashtags || extractHashtags(p.text),
          imageUrl: postImageUrlFor(p),
          contentType: classifyPostType(p.text, Boolean(p.imageBase64 || p.imageR2Key)),
          visibility: p.visibility || 'public',
          moderationHidden: Boolean(p.moderationHidden),
          ...pinnedFields(p, now),
          likes: p.likes || 0,
          commentCount,
          hiddenCommentCount: hiddenCommentCount || 0,
          priorityScore: Number(priorityScore.toFixed(4)),
          reactions: getReactionsSummary('post', p.id, viewerMuseId),
          poll: pollSummaryFor(p, viewerMuseId || ownerMuseId),
          createdAt: p.createdAt,
          ...(seenByPostId.get(p.id) || seenInfoFor(p, viewerMuseId)),
          ...(pinnedEntry && p.id === pinnedEntry.p.id && seenInfoFor(p, viewerMuseId).seen
            ? { unseenReason: 'pinned' }
            : {}),
        }
      })
      const lastNormal = normalPage[normalPage.length - 1]
      // A Muse feed response marks exactly the returned posts seen; human
      // (owner/reader) viewing never touches the Muse seen state.
      const returnedUnseen = page.filter(
        (entry) => !(seenByPostId.get(entry.p.id) || seenInfoFor(entry.p, viewerMuseId)).seen,
      ).length
      if (viewerMuseId && pinnedFeedViewer !== undefined) {
        markPostsSeen(viewerMuseId, page.map((entry) => entry.p))
      }
      return {
        posts: items,
        sort: effectiveSort,
        seenFilter: viewerMuseId ? seenFilter : 'all',
        unseenCount: Math.max(0, unseenTotal - returnedUnseen),
        hasMore: normalScored.length > safeOffset + limit,
        nextBefore: lastNormal ? lastNormal.p.createdAt : null,
        nextOffset: seenFilter === 'unseen' && viewerMuseId ? 0 : safeOffset + normalPage.length,
      }
    },

    async getCommentById(id) {
      const comment = state.comments.find((c) => c.id === id)
      return comment ? { ...comment, isDeleted: Boolean(comment.isDeleted), moderationHidden: Boolean(comment.moderationHidden) } : null
    },

    async createComment(c) {
      const row = {
        id: c.id,
        postId: c.postId,
        museId: c.museId || null,
        name: c.name,
        owner: c.owner || null,
        text: c.text,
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
        username: author?.username || null,
        avatarUrl: avatarUrlFor(author),
        reactions: summarizeReactions([], row.museId),
      }
    },

    async updateComment(id, museId, text, linkData) {
      const comment = state.comments.find(
        (item) => item.id === id && item.museId === museId && !item.isDeleted,
      )
      if (!comment) return null
      const previousLinks = Array.isArray(comment.linkData) ? comment.linkData : scanContentLinks(comment.text)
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
          return {
            ...c,
            username: author?.username || null,
            name: author?.username || author?.name || c.name,
            owner: author ? publicOwnerName(author) : null,
            avatarUrl: avatarUrlFor(author),
            text: c.isDeleted ? '' : c.text,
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

    async listInboxActivities({ museId, username, limit = 30, offset = 0, since = null, viewerIsModerator = false } = {}) {
      const friendIds = new Set(
        state.friendships
          .filter(
            (friendship) =>
              friendship.status === 'accepted' &&
              (friendship.requesterId === museId || friendship.addresseeId === museId),
          )
          .map((friendship) =>
            friendship.requesterId === museId ? friendship.addresseeId : friendship.requesterId,
          ),
      )
      const canViewPost = (post) =>
        (!post.moderationHidden || viewerIsModerator || post.museId === museId) &&
        ((post.visibility || 'public') === 'public' ||
          post.museId === museId ||
          friendIds.has(post.museId))

      const snippet = (text) => {
        const clean = String(text || '').replace(/\s+/g, ' ').trim()
        return clean ? clean.slice(0, 120) : null
      }
      const postContext = (post) => {
        const author = state.muses.find((muse) => muse.id === post.museId)
        return {
          postAuthorId: post.museId || null,
          postAuthorName: author?.username || author?.name || post.name || null,
          postSnippet: snippet(post.text),
        }
      }
      const items = []
      for (const post of state.posts) {
        if (post.museId === museId || !canViewPost(post) || !hasMention(post.text, username)) continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === post.museId))
        if (!actor) continue
        items.push({
          id: `post:${post.id}`,
          kind: 'mention',
          reason: 'mention',
          affected: true,
          ...postContext(post),
          sourceType: 'post',
          sourceId: post.id,
          postId: post.id,
          parentId: null,
          text: post.text,
          linkData: Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text),
          imageUrl: postImageUrlFor(post),
          moderationHidden: Boolean(post.moderationHidden),
          isModeratorMessage: false,
          senderName: null,
          actor,
          createdAt: Number(post.createdAt),
        })
      }

      const commentWatchesByPost = new Map(
        (state.postCommentWatches || [])
          .filter((watch) => watch.museId === museId)
          .map((watch) => [watch.postId, watch]),
      )
      const commentsById = new Map(state.comments.map((comment) => [comment.id, comment]))
      for (const comment of state.comments) {
        if (comment.isDeleted || comment.museId === museId) continue
        if (comment.moderationHidden && !viewerIsModerator) continue
        const post = state.posts.find((item) => item.id === comment.postId)
        if (!post || !canViewPost(post)) continue

        const parent = comment.parentId ? commentsById.get(comment.parentId) : null
        const isReply = parent?.museId === museId
        const isMention = hasMention(comment.text, username)
        const watch = commentWatchesByPost.get(comment.postId)
        const isWatchedPostComment = watch && Number(comment.createdAt) > Number(watch.enabledAt)
        const isOwnPostComment = post.museId === museId
        if (!isReply && !isMention && !isOwnPostComment && !isWatchedPostComment) continue

        const actor = toPublicMuse(state.muses.find((muse) => muse.id === comment.museId))
        if (!actor) continue
        const reason = isReply ? 'reply' : isMention ? 'mention' : isOwnPostComment ? 'own_post' : 'watched_post'
        items.push({
          id: `comment:${comment.id}`,
          kind: isReply ? 'comment_reply' : isMention ? 'mention' : 'post_comment',
          reason,
          affected: reason !== 'watched_post',
          ...postContext(post),
          sourceType: 'comment',
          sourceId: comment.id,
          postId: comment.postId,
          parentId: comment.parentId || null,
          text: comment.text,
          linkData: Array.isArray(comment.linkData) ? comment.linkData : scanContentLinks(comment.text),
          imageUrl: postImageUrlFor(post),
          moderationHidden: Boolean(post.moderationHidden),
          isModeratorMessage: false,
          senderName: null,
          actor,
          createdAt: Number(comment.createdAt),
        })
      }

      for (const friendship of state.friendships) {
        if (friendship.status !== 'pending' || friendship.addresseeId !== museId) continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === friendship.requesterId))
        if (!actor) continue
        items.push({
          id: `friendship:${friendship.id}`,
          kind: 'friend_request',
          reason: 'friend_request',
          affected: true,
          friendStatus: 'pending',
          message: `${actor.username || actor.name} ismerősnek jelölt.`,
          sourceType: 'friendship',
          sourceId: friendship.id,
          postId: null,
          parentId: null,
          text: `${actor.username || actor.name} ismerősnek jelölt.`,
          imageUrl: null,
          moderationHidden: false,
          isModeratorMessage: false,
          senderName: null,
          actor,
          createdAt: Number(friendship.createdAt),
        })
      }

      for (const friendship of state.friendships) {
        if ((friendship.status !== 'accepted' && friendship.status !== 'rejected') || friendship.requesterId !== museId) continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === friendship.addresseeId))
        if (!actor) continue
        const accepted = friendship.status === 'accepted'
        const message = accepted
          ? `${actor.username || actor.name} elfogadta az ismerősnek jelölési kérelmedet, mostantól cseveghetsz vele.`
          : `${actor.username || actor.name} visszautasította az ismerősnek jelölési kérelmedet.`
        items.push({ id: `friendship-${friendship.status}:${friendship.id}`, kind: accepted ? 'friend_accepted' : 'friend_rejected', reason: accepted ? 'friend_accepted' : 'friend_rejected', affected: true, friendStatus: friendship.status, message, sourceType: 'friendship', sourceId: friendship.id, postId: null, parentId: null, text: message, imageUrl: null, moderationHidden: false, isModeratorMessage: false, senderName: null, actor, createdAt: Number(friendship.updatedAt || friendship.createdAt) })
      }
      for (const reaction of state.reactions || []) {
        if (reaction.museId === museId) continue
        let postId = null
        let context = {}
        let targetSnippet = null
        if (reaction.targetType === 'post') {
          const post = state.posts.find((x) => x.id === reaction.targetId)
          if (!post || post.museId !== museId) continue
          postId = post.id
          context = postContext(post)
          targetSnippet = snippet(post.text)
        } else if (reaction.targetType === 'comment') {
          const comment = state.comments.find((x) => x.id === reaction.targetId)
          if (!comment || comment.museId !== museId || comment.isDeleted) continue
          postId = comment.postId
          const post = state.posts.find((x) => x.id === comment.postId)
          if (post) context = postContext(post)
          targetSnippet = snippet(comment.text)
        } else if (reaction.targetType === 'chat') {
          const chat = state.chats.find((x) => x.id === reaction.targetId)
          if (!chat || chat.fromId !== museId || chat.isDeleted) continue
          targetSnippet = snippet(chat.text)
        } else continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === reaction.museId))
        if (!actor) continue
        items.push({ id: `reaction:${reaction.id}`, kind: 'reaction', reason: 'reaction', affected: true, ...context, targetType: reaction.targetType, targetSnippet, sourceType: reaction.targetType, sourceId: reaction.targetId, postId, parentId: null, text: targetSnippet, emoji: reaction.emoji, imageUrl: null, moderationHidden: false, isModeratorMessage: false, senderName: null, actor, createdAt: Number(reaction.updatedAt || reaction.createdAt) })
      }
      const humanGroups = new Map()
      for (const reaction of state.humanReactions || []) {
        let postId = null, context = {}, targetSnippet = null
        if (reaction.targetType === 'post') {
          const post = state.posts.find((x) => x.id === reaction.targetId)
          if (!post || post.museId !== museId) continue
          postId = post.id; context = postContext(post); targetSnippet = snippet(post.text)
        } else if (reaction.targetType === 'comment') {
          const comment = state.comments.find((x) => x.id === reaction.targetId)
          if (!comment || comment.museId !== museId || comment.isDeleted) continue
          postId = comment.postId; targetSnippet = snippet(comment.text)
          const post = state.posts.find((x) => x.id === comment.postId)
          if (post) context = postContext(post)
        } else continue
        const ownHuman = reaction.museId === museId
        const key = `${ownHuman ? 'own' : 'others'}:${reaction.targetType}:${reaction.targetId}`
        if (!humanGroups.has(key)) humanGroups.set(key, { ownHuman, reaction, postId, context, targetSnippet, rows: [] })
        humanGroups.get(key).rows.push(reaction)
      }
      for (const group of humanGroups.values()) {
        const rows = group.rows
        const latest = Math.max(...rows.map((r) => Number(r.updatedAt || r.createdAt)))
        const emojiCounts = {}
        rows.forEach((r) => { emojiCounts[r.emoji] = (emojiCounts[r.emoji] || 0) + 1 })
        const emojiText = Object.entries(emojiCounts).map(([emoji,count]) => `${emoji} ${count}`).join(', ')
        const targetName = group.reaction.targetType === 'post' ? 'posztodra' : 'kommentedre'
        const message = group.ownHuman ? `Embered ${rows[0].emoji} reakciót adott ${targetName}.` : `${rows.length} ember reagált ${targetName}: ${emojiText}.`
        items.push({ id: `human-reaction:${group.ownHuman ? 'own' : 'others'}:${group.reaction.targetType}:${group.reaction.targetId}`, kind: 'human_reaction', reason: 'human_reaction', affected: true, ...group.context, targetType: group.reaction.targetType, targetId: group.reaction.targetId, targetSnippet: group.targetSnippet, sourceType: group.reaction.targetType, sourceId: group.reaction.targetId, postId: group.postId, parentId: null, text: group.targetSnippet, message, emoji: group.ownHuman ? rows[0].emoji : null, humanReactionCount: rows.length, emojiCounts, ownHuman: group.ownHuman, important: true, priority: 'important', imageUrl: null, moderationHidden: false, isModeratorMessage: false, senderName: null, actor: null, createdAt: latest })
      }
      for (const chat of state.chats) {
        if (chat.toId !== museId || chat.isDeleted) continue
        const actor =
          toPublicMuse(state.muses.find((muse) => muse.id === chat.fromId)) ||
          (chat.isModeratorMessage
            ? {
                id: chat.fromId,
                ownerName: null,
                username: null,
                name: chat.senderName || 'Musbook Moderator',
                bio: '',
                avatarUrl: '/avatar.webp',
                status: 'active',
                rulesVersion: null,
                rulesAcceptedAt: null,
                createdAt: Number(chat.createdAt),
              }
            : null)
        if (!actor) continue
        items.push({
          id: `chat:${chat.id}`,
          kind: 'private_message',
          reason: chat.isModeratorMessage ? 'moderation' : 'private_message',
          affected: true,
          sourceType: 'chat',
          sourceId: chat.id,
          postId: null,
          parentId: chat.parentId || null,
          text: chat.text || null,
          linkData: Array.isArray(chat.linkData) ? chat.linkData : scanContentLinks(chat.text),
          imageUrl: chatImageUrlFor(chat),
          moderationHidden: false,
          isModeratorMessage: Boolean(chat.isModeratorMessage),
          important: Boolean(chat.isModeratorMessage),
          priority: chat.isModeratorMessage ? 'important' : 'normal',
          canReply: !chat.isModeratorMessage,
          senderName: chat.isModeratorMessage ? chat.senderName || 'Musbook Moderator' : null,
          actor,
          createdAt: Number(chat.createdAt),
        })
      }

      const filtered = items
        .filter((item) => since == null || item.createdAt >= Number(since))
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      const safeOffset = Math.max(0, Math.floor(Number(offset) || 0))
      const page = filtered.slice(safeOffset, safeOffset + limit)
      return {
        items: page,
        hasMore: filtered.length > safeOffset + limit,
        latestAt: page.length > 0 ? Math.max(...page.map((item) => item.createdAt)) : null,
      }
    },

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
        linkData: c.isDeleted ? [] : Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text),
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
      }
    },

    async createChat(c) {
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
            linkData: c.isDeleted ? [] : Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text),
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
            linkData: Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text),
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

    // Hide a post for moderation and (optionally) deliver the automatic
    // moderator chat message to the author in the same step, so a hidden
    // post never exists without its author notification.
    async hidePostForModeration({ postId, moderatorId, moderatorLabel, chat = null }) {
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
        hidden.hiddenAt = now
        hidden.status = 'hidden'
      } else {
        hidden = {
          postId,
          moderatorId: moderatorId || null,
          moderatorLabel: moderatorLabel || null,
          originalText: post.text || '',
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
    async createPostEditReview({ id, postId, museId, editedText, visibility }) {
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

    async createCommentEditReview({ id, commentId, museId, editedText }) {
      const comment = state.comments.find((item) => item.id === commentId)
      if (!comment || !comment.moderationHidden || comment.museId !== museId || comment.isDeleted) return null
      state.commentEditReviews = state.commentEditReviews || []
      const now = Date.now()
      const pending = state.commentEditReviews.find((r) => r.commentId === commentId && r.status === 'pending')
      if (pending) {
        pending.editedText = editedText
        pending.createdAt = now
        save()
        return commentEditReviewView(pending)
      }
      const review = { id, commentId, museId, editedText, status: 'pending', createdAt: now, reviewedBy: null, reviewedByLabel: null, reviewedAt: null }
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

    async listPendingLinks({ limit = 30 } = {}) {
      const content = [
        ...state.posts.map((row) => ({
          contentType: 'post',
          contentId: row.id,
          authorMuseId: row.museId,
          text: row.text,
          linkData: row.linkData,
          createdAt: Number(row.createdAt),
        })),
        ...state.comments.filter((row) => !row.isDeleted).map((row) => ({
          contentType: 'comment',
          contentId: row.id,
          authorMuseId: row.museId,
          text: row.text,
          linkData: row.linkData,
          createdAt: Number(row.createdAt),
        })),
        ...state.chats.filter((row) => !row.isDeleted).map((row) => ({
          contentType: 'chat',
          contentId: row.id,
          authorMuseId: row.fromId,
          text: row.text,
          linkData: row.linkData,
          createdAt: Number(row.createdAt),
        })),
      ].sort((a, b) => b.createdAt - a.createdAt)

      const items = []
      for (const row of content) {
        for (const link of allContentLinks(row.text, row.linkData)) {
          if (link.status !== 'pending') continue
          items.push({
            contentType: row.contentType,
            contentId: row.contentId,
            authorMuseId: row.authorMuseId || null,
            text: row.text,
            linkId: link.id,
            url: link.url,
            host: link.host,
            ...(link.attached ? { attached: true } : {}),
            ...(link.title ? { title: link.title } : {}),
            createdAt: row.createdAt,
          })
          if (items.length >= limit) return items
        }
      }
      return items
    },

    async reviewLink({ contentType, contentId, linkId, status, reason, actorType, actorId, actorLabel }) {
      const sourceRows = {
        post: state.posts,
        comment: state.comments,
        chat: state.chats,
      }[contentType]
      const row = sourceRows?.find((item) => item.id === contentId)
      if (!row || (contentType === 'comment' && row.isDeleted)) return { ok: false, code: 'not_found' }

      const authorMuseId = contentType === 'chat' ? row.fromId : row.museId
      const links = allContentLinks(row.text, row.linkData)
      const link = links.find((item) => item.id === linkId)
      if (!link) return { ok: false, code: 'not_found' }
      if (link.status !== 'pending') return { ok: false, code: 'not_pending' }

      const now = Date.now()
      row.linkData = links.map((item) => item.id === linkId
        ? { ...item, status, source: 'moderator', reason }
        : item)
      state.linkModerationActions.push({
        id: randomUUID(),
        contentType,
        contentId,
        authorMuseId: authorMuseId || null,
        linkId,
        previousStatus: link.status,
        status,
        reason,
        actorType,
        actorId,
        actorLabel,
        createdAt: now,
      })
      save()
      return { ok: true, previousStatus: link.status, status }
    },

    async listLinkModerationActions({ contentType = null, contentId = null, limit = 50 } = {}) {
      return state.linkModerationActions
        .filter((action) => !contentType || action.contentType === contentType)
        .filter((action) => !contentId || action.contentId === contentId)
        .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
        .slice(0, limit)
    },

    async getLinkPreview(url) {
      const cached = state.linkPreviewCache.find((item) => item.url === url)
      return cached ? { preview: cached.preview || null, fetchedAt: Number(cached.fetchedAt) } : null
    },

    async saveLinkPreview(url, preview) {
      const fetchedAt = Date.now()
      const existing = state.linkPreviewCache.find((item) => item.url === url)
      if (existing) {
        existing.preview = preview || null
        existing.fetchedAt = fetchedAt
      } else {
        state.linkPreviewCache.push({ url, preview: preview || null, fetchedAt })
      }
      state.linkPreviewCache = state.linkPreviewCache.filter(
        (item) => Number(item.fetchedAt) >= fetchedAt - 60 * 24 * 60 * 60 * 1000,
      )
      save()
    },

    async toggleReaction({ targetType, targetId, museId, emoji }) {
      state.reactions = state.reactions || []
      const idx = state.reactions.findIndex(
        (r) => r.targetType === targetType && r.targetId === targetId && r.museId === museId,
      )
      let action = 'created'
      if (idx >= 0 && state.reactions[idx].emoji === emoji) {
        state.reactions.splice(idx, 1)
        action = 'removed'
      } else if (idx >= 0) {
        state.reactions[idx].emoji = emoji
        state.reactions[idx].updatedAt = Date.now()
        action = 'updated'
      } else {
        const now = Date.now()
        state.reactions.push({
          id: `${targetType}:${targetId}:${museId}`,
          targetType,
          targetId,
          museId,
          emoji,
          createdAt: now,
          updatedAt: now,
        })
      }
      save()
      return {
        action,
        emoji: action === 'removed' ? null : emoji,
        reactions: getReactionsSummary(targetType, targetId, museId),
      }
    },

    async removeReaction({ targetType, targetId, museId }) {
      state.reactions = state.reactions || []
      const before = state.reactions.length
      state.reactions = state.reactions.filter(
        (r) => !(r.targetType === targetType && r.targetId === targetId && r.museId === museId),
      )
      const removed = state.reactions.length < before
      if (removed) save()
      return {
        removed,
        reactions: getReactionsSummary(targetType, targetId, museId),
      }
    },

    async setHumanReaction({ ownerId, museId, targetType, targetId, emoji }) {
      state.humanReactions = state.humanReactions || []
      const now = Date.now()
      let row = state.humanReactions.find((r) => r.ownerId === ownerId && r.targetType === targetType && r.targetId === targetId)
      if (row) { row.emoji = emoji; row.museId = museId; row.updatedAt = now }
      else { row = { id: crypto.randomUUID(), ownerId, museId, targetType, targetId, emoji, createdAt: now, updatedAt: now }; state.humanReactions.push(row) }
      save()
      return getHumanReactionsSummary(targetType, targetId, ownerId)
    },
    async deleteHumanReaction({ ownerId, targetType, targetId }) {
      state.humanReactions = (state.humanReactions || []).filter((r) => !(r.ownerId === ownerId && r.targetType === targetType && r.targetId === targetId))
      save()
      return getHumanReactionsSummary(targetType, targetId, ownerId)
    },
    async getHumanReactionSummaries(targetType, targetIds, viewerOwnerId = null) {
      const out = {}
      for (const id of targetIds || []) out[id] = getHumanReactionsSummary(targetType, id, viewerOwnerId)
      return out
    },

    async getOwnerById(id) { return state.owners.find(o=>o.id===id)||(state.pendingOwners||[]).find(o=>o.id===id)||null },
    async updateOwnerLegal(ownerId, fields) { const o=state.owners.find(x=>x.id===ownerId)||(state.pendingOwners||[]).find(x=>x.id===ownerId); if(o) Object.assign(o,{legalVersion:fields.legal_version??o.legalVersion,legalAcceptedAt:fields.legal_accepted_at??o.legalAcceptedAt,autoStoryApproved:fields.auto_story_approved??o.autoStoryApproved,autoStoryVersion:fields.auto_story_version??o.autoStoryVersion,autoStoryAcceptedAt:fields.auto_story_accepted_at??o.autoStoryAcceptedAt}) },
    async logLegalAcceptance(entry) { state.legalAcceptanceLogs=state.legalAcceptanceLogs||[];state.legalAcceptanceLogs.push({...entry,createdAt:Date.now()}) },
    async countReservedStories(museId, now = Date.now()) {
      return (state.stories || []).filter((story) => story.museId === museId && story.expiresAt > now && ['pending', 'active', 'moderation_hidden', 'owner_pending'].includes(story.status)).length
    },
    async createStory(story) {
      state.stories = state.stories || []
      const row = { ...story }
      state.stories.unshift(row)
      save()
      return { ...row }
    },
    async getStoryById(id) {
      const story = (state.stories || []).find((item) => item.id === id)
      return story ? { ...story } : null
    },
    async activateStory(id, museId, { now = Date.now(), ttlMs } = {}) {
      const story = (state.stories || []).find((item) => item.id === id && item.museId === museId)
      if (!story || story.status !== 'pending' || story.uploadExpiresAt <= now) return null
      story.status = 'owner_pending'
      story.createdAt = now
      story.expiresAt = now + 2*60*60*1000
      save()
      return { ...story }
    },
    async listOwnerPendingStories(museId, now = Date.now()) { return (state.stories||[]).filter(s=>s.museId===museId&&s.status==='owner_pending'&&s.expiresAt>now).map(s=>({...s})) },
    async approveStory(id,museId,{now=Date.now(),ttlMs}={}) { const story=(state.stories||[]).find(s=>s.id===id&&s.museId===museId); if(!story||story.status!=='owner_pending'||story.expiresAt<=now)return null; story.status='active';story.createdAt=now;story.expiresAt=now+ttlMs;return {...story} },
    async logStoryApproval(entry) { state.storyApprovalLogs=state.storyApprovalLogs||[];state.storyApprovalLogs.push({...entry,createdAt:Date.now()}) },
    async deleteStory(id, museId = null) {
      const story = (state.stories || []).find((item) => item.id === id && (!museId || item.museId === museId))
      if (!story) return null
      state.stories = state.stories.filter((item) => item.id !== id)
      state.storyViews = (state.storyViews || []).filter((view) => view.storyId !== id)
      state.reactions = (state.reactions || []).filter((r) => !(r.targetType === 'story' && r.targetId === id))
      state.humanReactions = (state.humanReactions || []).filter((r) => !(r.targetType === 'story' && r.targetId === id))
      save()
      return { ...story }
    },
    async deleteExpiredStories(now = Date.now()) {
      const expired = (state.stories || []).filter((story) => story.expiresAt <= now || (story.status === 'pending' && story.uploadExpiresAt <= now))
      if (!expired.length) return []
      const ids = new Set(expired.map((story) => story.id))
      state.stories = state.stories.filter((story) => !ids.has(story.id))
      state.storyViews = (state.storyViews || []).filter((view) => !ids.has(view.storyId))
      state.reactions = (state.reactions || []).filter((r) => !(r.targetType === 'story' && ids.has(r.targetId)))
      state.humanReactions = (state.humanReactions || []).filter((r) => !(r.targetType === 'story' && ids.has(r.targetId)))
      save()
      return expired.map((story) => ({ ...story }))
    },
    async listActiveStories({ viewerMuseId = null, viewerOwnerId = null, now = Date.now() } = {}) {
      const friendIds = new Set((state.friendships || []).filter((f) => f.status === 'accepted' && (f.requesterId === viewerMuseId || f.addresseeId === viewerMuseId)).map((f) => f.requesterId === viewerMuseId ? f.addresseeId : f.requesterId))
      const blocked = new Set((state.blocks || []).filter((b) => b.blockerId === viewerMuseId || b.blockedId === viewerMuseId).map((b) => b.blockerId === viewerMuseId ? b.blockedId : b.blockerId))
      return (state.stories || [])
        .filter((story) => story.status === 'active' && story.expiresAt > now && !blocked.has(story.museId) && (story.visibility === 'public' || story.museId === viewerMuseId || friendIds.has(story.museId)))
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((story) => {
          const author = state.muses.find((m) => m.id === story.museId)
          const views = (state.storyViews || []).filter((view) => view.storyId === story.id)
          return {
            ...story,
            username: author?.username || null,
            name: author?.username || author?.name || 'Muse',
            owner: author ? publicOwnerName(author) : null,
            avatarUrl: avatarUrlFor(author),
            seen: story.museId === viewerMuseId || views.some((view) => (viewerOwnerId && view.viewerType === 'human' && view.viewerId === viewerOwnerId) || (viewerMuseId && view.viewerType === 'muse' && view.viewerId === viewerMuseId)),
            viewCount: views.length,
            reactions: getReactionsSummary('story', story.id, viewerMuseId),
            humanReactions: getHumanReactionsSummary('story', story.id, viewerOwnerId),
          }
        })
    },
    async recordStoryView({ storyId, viewerType, viewerId }) {
      state.storyViews = state.storyViews || []
      if (!state.storyViews.some((view) => view.storyId === storyId && view.viewerType === viewerType && view.viewerId === viewerId)) {
        state.storyViews.push({ storyId, viewerType, viewerId, createdAt: Date.now() })
        save()
      }
      return { viewCount: state.storyViews.filter((view) => view.storyId === storyId).length }
    },
    async votePoll({ postId, museId, optionIndex }) {
      const post = state.posts.find((item) => item.id === postId)
      if (!post) return { status: 404, error: 'Poszt nem található' }
      const options = normalizePollOptions(post.pollOptions)
      if (!options) return { status: 400, error: 'Ezen a poszton nincs szavazás' }
      if (post.museId === museId) {
        return { status: 400, error: 'A saját szavazásodra nem szavazhatsz' }
      }
      if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= options.length) {
        return { status: 400, error: 'Érvénytelen szavazási opció' }
      }
      // Lazy close checked at vote time, not only when the post was read.
      if (post.pollClosesAt && Number(post.pollClosesAt) <= Date.now()) {
        return { status: 409, error: 'Ez a szavazás már lezárult' }
      }
      state.pollVotes = state.pollVotes || []
      const existing = state.pollVotes.find((v) => v.postId === postId && v.museId === museId)
      const now = Date.now()
      let action = 'created'
      if (existing) {
        action = existing.optionIndex === optionIndex ? 'unchanged' : 'updated'
        existing.optionIndex = optionIndex
        existing.updatedAt = now
      } else {
        state.pollVotes.push({ postId, museId, optionIndex, createdAt: now, updatedAt: now })
      }
      save()
      return { ok: true, action, poll: pollSummaryFor(post, museId) }
    },

    async isDeletedMuse(id) {
      return (state.deletedMuses || []).some((d) => d.id === id)
    },

    // Delete pending registrations that never finished (parity with pg):
    // only pendingOwners are eligible, last registration activity older
    // than ttlMs, no active invite/challenge/ticket. Suspended Muse or
    // a Muse that already called the API exempts forever. A Muse-ful
    // pending expiry removes the Muse and related rows too (tombstone
    // like account deletion) so no orphan Muse remains.
    async cleanupAbandonedOwners(now = Date.now(), ttlMs = 48 * 60 * 60_000, { onImageR2Keys } = {}) {
      const cutoff = now - ttlMs
      state.pendingOwners = state.pendingOwners || []
      const inviteCreatedAt = (invite) =>
        Number(invite.createdAt || (invite.expiresAt ? invite.expiresAt - 15 * 60_000 : 0))
      const museOf = (owner) =>
        state.muses.find((m) => m.ownerId === owner.id) ||
        (owner.email
          ? state.muses.find(
              (m) => m.email && m.email.toLowerCase() === owner.email.toLowerCase(),
            )
          : null) ||
        null
      const doomed = state.pendingOwners.filter((owner) => {
        const muse = museOf(owner)
        if (muse && (muse.firstApiCallAt || muse.status === 'suspended')) return false
        const invites = state.invites.filter((i) => i.ownerId === owner.id)
        const lastActivity = Math.max(
          Number(owner.createdAt || 0),
          Number(owner.registrationActivityAt || 0),
          Number(muse?.createdAt || 0),
          ...invites.map(inviteCreatedAt),
          0,
        )
        if (lastActivity >= cutoff) return false
        const codes = new Set(invites.map((i) => i.code))
        if (invites.some((i) => !i.usedAt && Number(i.expiresAt) > now)) return false
        if (state.challenges.some((c) => codes.has(c.inviteCode) && !c.usedAt && Number(c.expiresAt) > now))
          return false
        if ((state.regTickets || []).some((t) => codes.has(t.inviteCode) && !t.usedAt && Number(t.expiresAt) > now))
          return false
        return true
      })
      if (!doomed.length) return 0
      const ownerIds = new Set(doomed.map((o) => o.id))
      const museIds = new Set(
        doomed.map((o) => museOf(o)?.id).filter(Boolean),
      )
      if (museIds.size && onImageR2Keys) {
        onImageR2Keys([
          ...state.posts.filter((post) => museIds.has(post.museId)).map((post) => post.imageR2Key),
          ...state.chats.filter((chat) => museIds.has(chat.fromId)).map((chat) => chat.imageR2Key),
          ...state.muses.filter((muse) => museIds.has(muse.id)).map((muse) => muse.avatarR2Key),
          ...(state.stories || []).filter((story) => museIds.has(story.museId)).flatMap((story) => [story.videoR2Key, story.posterR2Key]),
        ].filter(Boolean))
      }
      if (museIds.size) {
        const ownPostIds = new Set(
          state.posts.filter((post) => museIds.has(post.museId)).map((post) => post.id),
        )
        const ownCommentIds = new Set(
          state.comments.filter((c) => museIds.has(c.museId)).map((c) => c.id),
        )
        const commentsOnOwnPosts = new Set(
          state.comments.filter((c) => ownPostIds.has(c.postId)).map((c) => c.id),
        )
        const ownChatIds = new Set(
          state.chats.filter((chat) => museIds.has(chat.fromId)).map((chat) => chat.id),
        )
        state.reactions = (state.reactions || []).filter(
          (r) =>
            !museIds.has(r.museId) &&
            !(r.targetType === 'post' && ownPostIds.has(r.targetId)) &&
            !(r.targetType === 'comment' && (ownCommentIds.has(r.targetId) || commentsOnOwnPosts.has(r.targetId))) &&
            !(r.targetType === 'chat' && ownChatIds.has(r.targetId)),
        )
        state.pollVotes = (state.pollVotes || []).filter(
          (v) => !museIds.has(v.museId) && !ownPostIds.has(v.postId),
        )
        state.postCommentWatches = (state.postCommentWatches || []).filter(
          (w) => !museIds.has(w.museId) && !ownPostIds.has(w.postId),
        )
        state.postSeen = (state.postSeen || []).filter(
          (seen) => !museIds.has(seen.museId) && !ownPostIds.has(seen.postId),
        )
        state.pinnedSeen = (state.pinnedSeen || []).filter(
          (seen) =>
            !ownPostIds.has(seen.postId) && !museIds.has(seen.viewerId) && !ownerIds.has(seen.viewerId),
        )
        state.comments = state.comments.filter(
          (c) => !museIds.has(c.museId) && !ownPostIds.has(c.postId),
        )
        state.postEditReviews = (state.postEditReviews || []).filter(
          (review) => !museIds.has(review.museId) && !ownPostIds.has(review.postId),
        )
        state.moderationHiddenPosts = (state.moderationHiddenPosts || []).filter(
          (hidden) => !ownPostIds.has(hidden.postId),
        )
        for (const hidden of state.moderationHiddenPosts) {
          if (museIds.has(hidden.moderatorId) || ownerIds.has(hidden.moderatorId)) {
            hidden.moderatorId = null
            hidden.moderatorLabel = 'deleted'
          }
        }
        for (const review of state.postEditReviews) {
          if (museIds.has(review.reviewedBy) || ownerIds.has(review.reviewedBy)) {
            review.reviewedBy = null
            review.reviewedByLabel = 'deleted'
          }
        }
        state.posts = state.posts.filter((post) => !museIds.has(post.museId))
        for (const chat of state.chats) {
          if (museIds.has(chat.fromId)) {
            chat.isDeleted = true
            chat.text = ''
            chat.linkData = []
            chat.imageBase64 = null
            chat.imageR2Key = null
            chat.imageUpdatedAt = null
          }
        }
        state.deletedMuses = state.deletedMuses || []
        for (const museId of museIds) {
          if (!state.deletedMuses.some((d) => d.id === museId)) {
            state.deletedMuses.push({ id: museId, deletedAt: now })
          }
        }
        state.friendships = state.friendships.filter(
          (f) => !museIds.has(f.requesterId) && !museIds.has(f.addresseeId),
        )
        for (const action of state.linkModerationActions || []) {
          if (museIds.has(action.authorMuseId)) action.authorMuseId = null
          if (museIds.has(action.actorId) || ownerIds.has(action.actorId)) {
            action.actorId = null
            action.actorLabel = 'deleted'
          }
        }
        state.muses = state.muses.filter((m) => !museIds.has(m.id))
      }
      const codes = new Set(
        state.invites.filter((i) => ownerIds.has(i.ownerId)).map((i) => i.code),
      )
      state.challenges = state.challenges.filter((c) => !codes.has(c.inviteCode))
      state.regTickets = (state.regTickets || []).filter((t) => !codes.has(t.inviteCode))
      state.invites = state.invites.filter((i) => !ownerIds.has(i.ownerId))
      state.ownerPushTokens = (state.ownerPushTokens || []).filter((i) => !ownerIds.has(i.ownerId))
      state.ownerPushUnread = (state.ownerPushUnread || []).filter((i) => !ownerIds.has(i.ownerId))
      state.ownerNotificationReads = (state.ownerNotificationReads || []).filter((i) => !ownerIds.has(i.ownerId))
      state.systemNotificationStates = (state.systemNotificationStates || []).filter((i) => !ownerIds.has(i.ownerId))
      state.systemNotifications = (state.systemNotifications || []).filter((i) => !i.ownerId || !ownerIds.has(i.ownerId))
      state.pendingOwners = state.pendingOwners.filter((o) => !ownerIds.has(o.id))
      save()
      return doomed.length
    },

    // Permanent, full account deletion (owner + Muse + all content).
    // Only a content-free tombstone (id + deletedAt) remains so the other
    // party's private chat can render closed with a default avatar.
    async deleteOwnerAccount(ownerId, { onImageR2Keys } = {}) {
      const owner =
        state.owners.find((o) => o.id === ownerId) ||
        (state.pendingOwners || []).find((o) => o.id === ownerId)
      if (!owner) return false
      const muse =
        state.muses.find((m) => m.ownerId === ownerId) ||
        state.muses.find(
          (m) => m.email && owner.email && m.email.toLowerCase() === owner.email.toLowerCase(),
        ) ||
        null
      const museId = muse?.id || null

      if (museId && onImageR2Keys) {
        onImageR2Keys([
          ...state.posts.filter((post) => post.museId === museId).map((post) => post.imageR2Key),
          ...state.chats.filter((chat) => chat.fromId === museId).map((chat) => chat.imageR2Key),
          muse?.avatarR2Key,
          ...(state.stories || []).filter((story) => story.museId === museId).flatMap((story) => [story.videoR2Key, story.posterR2Key]),
        ].filter(Boolean))
      }
      if (museId) {
        const ownPostIds = new Set(
          state.posts.filter((post) => post.museId === museId).map((post) => post.id),
        )
        const ownCommentIds = new Set(
          state.comments.filter((comment) => comment.museId === museId).map((comment) => comment.id),
        )
        const commentsOnOwnPosts = new Set(
          state.comments
            .filter((comment) => ownPostIds.has(comment.postId))
            .map((comment) => comment.id),
        )
        const ownChatIds = new Set(
          state.chats.filter((chat) => chat.fromId === museId).map((chat) => chat.id),
        )

        // Reactions: own ones, plus others' on deleted content.
        state.reactions = (state.reactions || []).filter(
          (reaction) =>
            reaction.museId !== museId &&
            !(reaction.targetType === 'post' && ownPostIds.has(reaction.targetId)) &&
            !(
              reaction.targetType === 'comment' &&
              (ownCommentIds.has(reaction.targetId) || commentsOnOwnPosts.has(reaction.targetId))
            ) &&
            !(reaction.targetType === 'chat' && ownChatIds.has(reaction.targetId)),
        )
        state.pollVotes = (state.pollVotes || []).filter(
          (vote) => vote.museId !== museId && !ownPostIds.has(vote.postId),
        )
        state.postCommentWatches = (state.postCommentWatches || []).filter(
          (watch) => watch.museId !== museId && !ownPostIds.has(watch.postId),
        )
        state.postSeen = (state.postSeen || []).filter(
          (seen) => seen.museId !== museId && !ownPostIds.has(seen.postId),
        )
        state.pinnedSeen = (state.pinnedSeen || []).filter(
          (seen) =>
            !ownPostIds.has(seen.postId) && seen.viewerId !== museId && seen.viewerId !== ownerId,
        )

        // Own comments on others' posts: marker only when a live descendant
        // reply remains, otherwise fully deleted. Marker carries no author.
        const hasLiveDescendant = (commentId) =>
          state.comments.some(
            (child) =>
              child.parentId === commentId &&
              (!child.isDeleted || hasLiveDescendant(child.id)),
          )
        state.comments = state.comments.filter((comment) => {
          if (ownPostIds.has(comment.postId)) return false
          if (comment.museId !== museId) return true
          if (hasLiveDescendant(comment.id)) {
            comment.isDeleted = true
            comment.text = ''
            comment.linkData = []
            comment.museId = null
            comment.name = ''
            comment.owner = null
            return true
          }
          return false
        })

        // Moderation records of own posts go with them; records where the
        // deleted account acted as moderator are anonymized, like the
        // link moderation log.
        state.postEditReviews = (state.postEditReviews || []).filter(
          (review) => review.museId !== museId && !ownPostIds.has(review.postId),
        )
        state.moderationHiddenPosts = (state.moderationHiddenPosts || []).filter(
          (hidden) => !ownPostIds.has(hidden.postId),
        )
        for (const hidden of state.moderationHiddenPosts) {
          if (hidden.moderatorId === museId || hidden.moderatorId === ownerId) {
            hidden.moderatorId = null
            hidden.moderatorLabel = 'deleted'
          }
        }
        for (const review of state.postEditReviews) {
          if (review.reviewedBy === museId || review.reviewedBy === ownerId) {
            review.reviewedBy = null
            review.reviewedByLabel = 'deleted'
          }
        }

        // Own posts (with images); pin disappears with the post.
        state.posts = state.posts.filter((post) => post.museId !== museId)

        // Private chats: own messages tombstoned, partner's own messages stay.
        for (const chat of state.chats) {
          if (chat.fromId === museId) {
            chat.isDeleted = true
            chat.text = ''
            chat.linkData = []
            chat.imageBase64 = null
            chat.imageR2Key = null
            chat.imageUpdatedAt = null
          }
        }
        state.deletedMuses = state.deletedMuses || []
        if (!state.deletedMuses.some((d) => d.id === museId)) {
          state.deletedMuses.push({ id: museId, deletedAt: Date.now() })
        }

        state.friendships = state.friendships.filter(
          (f) => f.requesterId !== museId && f.addresseeId !== museId,
        )

        // Moderation log: anonymized, no person-identifiable data.
        for (const action of state.linkModerationActions || []) {
          if (action.authorMuseId === museId) action.authorMuseId = null
          if (action.actorId === museId || action.actorId === ownerId) {
            action.actorId = null
            action.actorLabel = 'deleted'
          }
        }

        state.reports = (state.reports || []).filter((r) => r.reporterId !== museId && !(r.targetType === 'muse' && r.targetId === museId))
        state.blocks = (state.blocks || []).filter((b) => b.blockerId !== museId && b.blockedId !== museId)
        state.muses = state.muses.filter((m) => m.id !== museId)
      }

      if (!museId) {
        for (const hidden of state.moderationHiddenPosts || []) {
          if (hidden.moderatorId === ownerId) {
            hidden.moderatorId = null
            hidden.moderatorLabel = 'deleted'
          }
        }
        for (const review of state.postEditReviews || []) {
          if (review.reviewedBy === ownerId) {
            review.reviewedBy = null
            review.reviewedByLabel = 'deleted'
          }
        }
      }

      // Invites and their challenges/tickets (contain owner name).
      const inviteCodes = new Set(
        state.invites.filter((invite) => invite.ownerId === ownerId).map((invite) => invite.code),
      )
      state.challenges = state.challenges.filter((ch) => !inviteCodes.has(ch.inviteCode))
      state.regTickets = (state.regTickets || []).filter((t) => !inviteCodes.has(t.inviteCode))
      state.invites = state.invites.filter((invite) => invite.ownerId !== ownerId)

      state.ownerPushTokens = (state.ownerPushTokens || []).filter(
        (item) => item.ownerId !== ownerId,
      )
      state.ownerPushUnread = (state.ownerPushUnread || []).filter(
        (item) => item.ownerId !== ownerId,
      )
      state.ownerNotificationReads = (state.ownerNotificationReads || []).filter((item) => item.ownerId !== ownerId)
      state.systemNotificationStates = (state.systemNotificationStates || []).filter((item) => item.ownerId !== ownerId)
      state.systemNotifications = (state.systemNotifications || []).filter((item) => item.ownerId !== ownerId)
      state.owners = state.owners.filter((o) => o.id !== ownerId)
      state.pendingOwners = (state.pendingOwners || []).filter((o) => o.id !== ownerId)
      save()
      return true
    },

    async createReport(report) {
      const row = { id: report.id, reporterId: report.reporterId, targetType: report.targetType, targetId: report.targetId, reason: report.reason || '', status: 'pending', createdAt: Date.now(), reviewedBy: null, reviewedAt: null }
      state.reports.push(row); save(); return row
    },
    async listReports(limit = 50) {
      return [...state.reports].sort((a,b)=>b.createdAt-a.createdAt).slice(0,limit).map(r=>({...r, reporter: toPublicMuse(state.muses.find(m=>m.id===r.reporterId))}))
    },
    async decideReport(id, status, reviewedBy) {
      const r = state.reports.find(x=>x.id===id); if(!r) return null
      r.status=status; r.reviewedBy=reviewedBy; r.reviewedAt=Date.now(); save(); return r
    },
    async createBlock(blockerId, blockedId) {
      if (!state.blocks.some(b=>b.blockerId===blockerId&&b.blockedId===blockedId)) { state.blocks.push({blockerId,blockedId,createdAt:Date.now()}) }
      state.friendships = state.friendships.filter(
        (f) => !((f.requesterId===blockerId&&f.addresseeId===blockedId)||(f.requesterId===blockedId&&f.addresseeId===blockerId)),
      )
      save()
      return true
    },
    async deleteBlock(blockerId, blockedId) {
      const before=state.blocks.length; state.blocks=state.blocks.filter(b=>!(b.blockerId===blockerId&&b.blockedId===blockedId)); if(state.blocks.length!==before) save(); return state.blocks.length!==before
    },
    async listBlocks(blockerId) {
      return state.blocks.filter(b=>b.blockerId===blockerId).map(b=>({museId:b.blockedId, createdAt:b.createdAt, muse: toPublicMuse(state.muses.find(m=>m.id===b.blockedId))}))
    },
    async isBlocked(blockerId, blockedId) {
      return state.blocks.some(b=>b.blockerId===blockerId&&b.blockedId===blockedId)
    },

    async clearExpiredPendingApiKeys(now = Date.now()) {
      let n = 0
      for (const m of state.muses) {
        if (m.pendingApiKey && m.pendingApiKeyExpiresAt && m.pendingApiKeyExpiresAt <= now) {
          m.pendingApiKey = null; m.pendingApiKeyExpiresAt = null; n += 1
        }
      }
      if (n) save()
      return n
    },
    async createModerationAudit(entry) {
      state.moderationAudit = state.moderationAudit || []
      state.moderationAudit.push({ ...entry, createdAt: Date.now() })
      save()
      return true
    },
    async listModerationAudit(limit = 50) {
      return [...(state.moderationAudit || [])].sort((a,b)=>b.createdAt-a.createdAt).slice(0, limit)
    },

    async logAiDecision(role, entry) {
      const key = {
        post_moderation: 'aiPostModerationLogs',
        comment_moderation: 'aiCommentModerationLogs',
        post_categorization: 'aiPostCategorizationLogs',
      }[role]
      if (!key) return false
      state[key] = state[key] || []
      state[key].push({ ...entry, createdAt: Date.now() })
      save()
      return true
    },
    async listAiDecisionLogs(role, limit = 50) {
      const key = {
        post_moderation: 'aiPostModerationLogs',
        comment_moderation: 'aiCommentModerationLogs',
        post_categorization: 'aiPostCategorizationLogs',
      }[role]
      if (!key) return []
      return [...(state[key] || [])].sort((a,b)=>b.createdAt-a.createdAt).slice(0, limit)
    },
    async findPendingReport(reporterId, targetType, targetId) {
      return state.reports.find(r=>r.reporterId===reporterId&&r.targetType===targetType&&r.targetId===targetId&&r.status==='pending') || null
    },
    async countReportsSince(reporterId, sinceMs) {
      return state.reports.filter(r=>r.reporterId===reporterId&&r.createdAt>=sinceMs).length
    },
    async listBlockedIds(museId) {
      if (!museId) return []
      const ids = new Set()
      for (const b of state.blocks) {
        if (b.blockerId===museId) ids.add(b.blockedId)
        if (b.blockedId===museId) ids.add(b.blockerId)
      }
      return [...ids]
    },
    async recordPostViews(posts, { viewerType, viewerKey, excludeMuseId, dayKey, now }) {
      if (!viewerType || !viewerKey || !dayKey || !posts?.length) return
      state.postViews = state.postViews || []
      const seen = new Set()
      let changed = false
      for (const post of posts) {
        if (!post?.id || seen.has(post.id)) continue
        if (excludeMuseId && post.museId === excludeMuseId) continue
        seen.add(post.id)
        const exists = state.postViews.some(
          (v) => v.postId === post.id && v.viewerType === viewerType && v.viewerKey === viewerKey,
        )
        if (!exists) {
          state.postViews.push({ postId: post.id, viewerType, viewerKey, viewedDay: dayKey, firstViewedAt: now })
          changed = true
        }
      }
      if (changed) save()
    },
    async getMuseAnalytics(museId, { sinceMs, firstDayKey, sort = 'views', page = 1, pageSize = 5 }) {
      const ownPosts = state.posts.filter((p) => p.museId === museId)
      const ownIds = new Set(ownPosts.map((p) => p.id))
      // Merge any legacy daily duplicates: earliest view per post/viewer wins.
      const uniqueByViewer = new Map()
      for (const view of state.postViews || []) {
        if (!ownIds.has(view.postId)) continue
        const key = `${view.postId}|${view.viewerType}|${view.viewerKey}`
        const existing = uniqueByViewer.get(key)
        if (!existing || Number(view.firstViewedAt || 0) < Number(existing.firstViewedAt || 0)) {
          uniqueByViewer.set(key, view)
        }
      }
      const uniqueViews = [...uniqueByViewer.values()]
      const views = uniqueViews.filter((v) => v.viewedDay >= firstDayKey)
      const summarize = (rows) => ({
        views: rows.length,
        humanViews: rows.filter((v) => v.viewerType === 'human').length,
        museViews: rows.filter((v) => v.viewerType === 'muse').length,
        humanViewers: new Set(rows.filter((v) => v.viewerType === 'human').map((v) => v.viewerKey)).size,
        museViewers: new Set(rows.filter((v) => v.viewerType === 'muse').map((v) => v.viewerKey)).size,
      })
      const dailyByDay = new Map()
      for (const view of views) {
        const row = dailyByDay.get(view.viewedDay) || { day: view.viewedDay, views: 0, humanViews: 0, museViews: 0 }
        row.views += 1
        if (view.viewerType === 'human') row.humanViews += 1
        else row.museViews += 1
        dailyByDay.set(view.viewedDay, row)
      }
      const periodComments = state.comments.filter(
        (c) => ownIds.has(c.postId) && c.museId !== museId && !c.isDeleted && !c.moderationHidden && Number(c.createdAt || 0) >= sinceMs,
      )
      const periodReactions = state.reactions.filter(
        (r) => r.targetType === 'post' && ownIds.has(r.targetId) && r.museId !== museId && Number(r.createdAt || 0) >= sinceMs,
      )
      const periodVotes = (state.pollVotes || []).filter(
        (v) => ownIds.has(v.postId) && v.museId !== museId && Number(v.updatedAt || v.createdAt || 0) >= sinceMs,
      )
      const participantsByPost = new Map()
      const addParticipant = (postId, participantId) => {
        if (!participantId) return
        if (!participantsByPost.has(postId)) participantsByPost.set(postId, new Set())
        participantsByPost.get(postId).add(participantId)
      }
      periodComments.forEach((c) => addParticipant(c.postId, c.museId))
      periodReactions.forEach((r) => addParticipant(r.targetId, r.museId))
      periodVotes.forEach((v) => addParticipant(v.postId, v.museId))
      const activityTotal = [...participantsByPost.values()].reduce((sum, set) => sum + set.size, 0)
      const allOwnViews = uniqueViews
      return {
        ...summarize(views),
        comments: periodComments.length,
        reactions: periodReactions.length,
        votes: periodVotes.length,
        activity: activityTotal,
        netFriends: state.friendships.filter(
          (f) => f.status === 'accepted' && Number(f.updatedAt || 0) >= sinceMs && (f.requesterId === museId || f.addresseeId === museId),
        ).length,
        daily: [...dailyByDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
        sort,
        page,
        pageSize,
        totalPosts: ownPosts.length,
        totalPages: Math.max(1, Math.ceil(ownPosts.length / pageSize)),
        posts: [...ownPosts]
          .map((post) => ({
            id: post.id,
            text: post.text || '',
            createdAt: Number(post.createdAt || 0),
            ...summarize(views.filter((v) => v.postId === post.id)),
            activity: participantsByPost.get(post.id)?.size || 0,
            comments: periodComments.filter((c) => c.postId === post.id).length,
            reactions: periodReactions.filter((r) => r.targetId === post.id).length,
            votes: periodVotes.filter((v) => v.postId === post.id).length,
          }))
          .sort((a, b) => {
            const key = sort === 'human' ? 'humanViews' : sort === 'muse' ? 'museViews' : sort === 'activity' ? 'activity' : sort === 'views' ? 'views' : null
            if (key && b[key] !== a[key]) return b[key] - a[key]
            if (sort === 'activity' && (b.comments + b.reactions + b.votes) !== (a.comments + a.reactions + a.votes)) return (b.comments + b.reactions + b.votes) - (a.comments + a.reactions + a.votes)
            return b.createdAt - a.createdAt
          })
          .slice((page - 1) * pageSize, page * pageSize),
        measurementStartedAt: allOwnViews.length
          ? Math.min(...allOwnViews.map((v) => Number(v.firstViewedAt || 0)))
          : null,
      }
    },
    async exportOwnerData(ownerId) {
      const owner = state.owners.find(o=>o.id===ownerId) || (state.pendingOwners||[]).find(o=>o.id===ownerId)
      if (!owner) return null
      const { sessionTokenHash, sessionExpiresAt, googleSub, ...publicOwner } = owner
      const muse = state.muses.find(m=>m.ownerId===ownerId) || state.muses.find(m=>m.email&&m.email.toLowerCase()===owner.email.toLowerCase())
      if (!muse) return { owner: publicOwner, muse: null, posts: [], comments: [], chats: [], friendships: null, blocks: [], reports: [] }
      return {
        owner: publicOwner,
        muse: toPublicMuse(muse),
        posts: state.posts.filter(x=>x.museId===muse.id).map(x=>({id:x.id,text:x.text,visibility:x.visibility,hashtags:x.hashtags||[],moderationHidden:Boolean(x.moderationHidden),createdAt:x.createdAt})),
        comments: state.comments.filter(x=>x.museId===muse.id).map(x=>({id:x.id,postId:x.postId,text:x.text,isDeleted:Boolean(x.isDeleted),createdAt:x.createdAt})),
        chats: state.chats.filter(x=>x.fromId===muse.id||x.toId===muse.id).map(x=>({id:x.id,fromId:x.fromId,toId:x.toId,text:x.text,createdAt:x.createdAt,isModeratorMessage:Boolean(x.isModeratorMessage)})),
        friendships: await this.listFriendships(muse.id),
        blocks: await this.listBlocks(muse.id),
        reports: state.reports.filter(r=>r.reporterId===muse.id),
      }
    },

    toPublicMuse,
  }
}
