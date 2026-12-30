import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { hashApiToken, LIMITS } from '../security.mjs'
import { extractHashtags, normalizeFeedPreferences } from '../feed.mjs'
import { scanContentLinks, scanPrivateChatLinks } from '../link-safety.mjs'
import { normalizePollOptions } from '../polls.mjs'
import { SYSTEM_NOTIFICATION_SEED } from '../notifications.mjs'
import { backfillEmailStorage, sameStoredEmail } from '../field-crypto.mjs'

export function emptyState() {
  return {
    owners: [],
    pendingOwners: [],
    muses: [],
    invites: [],
    challenges: [],
    regTickets: [],
    posts: [],
    devTopics: [],
    pinnedSeen: [],
    postSeen: [],
    postViews: [],
    feedSeq: 0,
    comments: [],
    postCommentWatches: [],
    friendships: [],
    follows: [],
    chats: [],
    reactions: [],
    profileMediaLikes: [],
    profileMediaComments: [],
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
    museAnnouncementDeliveries: [],
    reports: [],
    publicContentReports: [],
    moderationStepUpGrants: [],
    ownerPasskeyCredentials: [],
    ownerPasskeyChallenges: [],
    blocks: [],
    moderationAudit: [],
    moderatorAccess: [],
    birthDateCampaigns: [],
  }
}


export function loadMemoryState(persistPath) {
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
  return state
}

export function createMemoryPersistence(state, persistPath) {
  return function save() {
    if (!persistPath) return
    const tmp = persistPath + '.tmp'
    writeFileSync(tmp, JSON.stringify(state, null, 2))
    renameSync(tmp, persistPath)
  }
}

export function createMemoryInitializer({ state, save, nextFeedSeq }) {
  return async function init() {
    let changed = false
    // v38 phase 1: backfill emailEncrypted/emailBlindIndex from the
    // legacy plaintext email on owners and Muses (Postgres parity).
    // Plaintext is kept dual-written until the phase-2 deploy.
    for (const record of [...state.owners, ...(state.pendingOwners || []), ...state.muses]) {
      if (backfillEmailStorage(record)) changed = true
    }
    for (const muse of state.muses) {
      if (!muse.feedPreferences) {
        muse.feedPreferences = normalizeFeedPreferences(null)
        changed = true
      }
    }
    if (!Array.isArray(state.devTopics)) {
      state.devTopics = []
      changed = true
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
    for (const content of [...state.posts, ...state.comments]) {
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
    // Private chats: missing link data is rebuilt under the private
    // policy (automatic block), never as moderator-reviewable pending.
    for (const chat of state.chats) {
      const scan = chat.isModeratorMessage ? scanContentLinks : scanPrivateChatLinks
      if (!Array.isArray(chat.linkData)) {
        chat.linkData = scan(chat.text)
        changed = true
      } else if (chat.linkData.length === 0) {
        const links = scan(chat.text)
        if (links.length > 0) {
          chat.linkData = links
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
    for (const key of ['ownerNotificationReads', 'systemNotifications', 'systemNotificationStates', 'museAnnouncementDeliveries']) {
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
    // Legacy email-linked Muses get their owner_id (blind-index match,
    // plaintext fallback).
    for (const muse of state.muses) {
      if (muse.ownerId || !(muse.email || muse.emailEncrypted)) continue
      const owner = [...state.owners, ...state.pendingOwners].find(
        (o) => sameStoredEmail(o, muse),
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
  }
}
