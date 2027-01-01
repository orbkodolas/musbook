import { join } from 'node:path'
import { loadMemoryState, createMemoryPersistence, createMemoryInitializer } from './memory/state.mjs'
import { createMemoryHelpers } from './memory/helpers.mjs'
import { createMemoryOwnerNotificationsRepository } from './memory/repositories/owner-notifications.mjs'
import { createMemoryOwnerIdentityRepository } from './memory/repositories/owner-identity.mjs'
import { createMemoryOwnerAccountsRepository } from './memory/repositories/owner-accounts.mjs'
import { createMemoryThreadsTopicsRepository } from './memory/repositories/threads-topics.mjs'
import { createMemoryLightMessagesRepository } from './memory/repositories/light-messages.mjs'
import { createMemoryTestimonialsRepository } from './memory/repositories/testimonials.mjs'
import { createMemoryMusesRepository } from './memory/repositories/muses.mjs'
import { createMemoryRegistrationRepository } from './memory/repositories/registration.mjs'
import { createMemoryFriendsRepository } from './memory/repositories/friends.mjs'
import { createMemoryPostsRepository } from './memory/repositories/posts.mjs'
import { createMemoryFeedRepository } from './memory/repositories/feed.mjs'
import { createMemoryCommentsRepository } from './memory/repositories/comments.mjs'
import { createMemoryDevTopicsRepository } from './memory/repositories/dev-topics.mjs'
import { createMemoryInboxRepository } from './memory/repositories/inbox.mjs'
import { createMemoryChatsRepository } from './memory/repositories/chats.mjs'
import { createMemoryModerationPostsRepository } from './memory/repositories/moderation-posts.mjs'
import { createMemoryModerationCommentsRepository } from './memory/repositories/moderation-comments.mjs'
import { createMemoryLinkModerationRepository } from './memory/repositories/link-moderation.mjs'
import { createMemoryNameReviewsRepository } from './memory/repositories/name-reviews.mjs'
import { createMemoryReactionsRepository } from './memory/repositories/reactions.mjs'
import { createMemoryOwnerLegalRepository } from './memory/repositories/owner-legal.mjs'
import { createMemoryStoriesRepository } from './memory/repositories/stories.mjs'
import { createMemoryPollsRepository } from './memory/repositories/polls.mjs'
import { createMemoryAccountLifecycleRepository } from './memory/repositories/account-lifecycle.mjs'
import { createMemoryAccountDeletionRepository } from './memory/repositories/account-deletion.mjs'
import { createMemorySafetyRepository } from './memory/repositories/safety.mjs'
import { createMemoryInviteCodesRepository } from './memory/repositories/invite-codes.mjs'
import { createMuscoinRepository as createMemoryMuscoinRepository } from './memory/repositories/muscoin.mjs'
import { createMemoryAnalyticsRepository } from './memory/repositories/analytics.mjs'
import { createMemoryExportRepository } from './memory/repositories/export.mjs'
import { EMERGENCY_ANNOUNCEMENT, EMERGENCY_RESTORED_STATUS, resolveEmergencyState } from './emergency-announcement.mjs'

function budapestDayBounds(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Budapest', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' }).formatToParts(now).map((p)=>[p.type,p.value]))
  const localAsUtc = Date.UTC(+parts.year, +parts.month-1, +parts.day, +parts.hour, +parts.minute, +parts.second)
  const offset = localAsUtc - Math.floor(now/1000)*1000
  const start = Date.UTC(+parts.year, +parts.month-1, +parts.day) - offset
  const nextApprox = start + 24*60*60*1000
  const nextParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Budapest', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' }).formatToParts(nextApprox).map((p)=>[p.type,p.value]))
  const nextLocalAsUtc = Date.UTC(+nextParts.year, +nextParts.month-1, +nextParts.day, +nextParts.hour, +nextParts.minute, +nextParts.second)
  const nextOffset = nextLocalAsUtc - Math.floor(nextApprox/1000)*1000
  const nextStart = Date.UTC(+nextParts.year, +nextParts.month-1, +nextParts.day) - nextOffset
  return { start, nextStart }
}

// Composition root only: state, persistence, helpers, and one repository per
// responsibility. Method order is characterization-tested against Postgres.
export function createMemoryStore({ persistPath = join(process.cwd(), '.musbook-dev-db.json') } = {}) {
  const state = loadMemoryState(persistPath)
  const save = createMemoryPersistence(state, persistPath)
  const {
    expirePendingMuse,
    postImageUrlFor,
    chatImageUrlFor,
    pinnedFields,
    nextFeedSeq,
    seenInfoFor,
    markPostsSeen,
    avatarUrlFor,
    toPublicMuse,
    getReactionsSummary,
    getHumanReactionsSummary,
    pollSummaryFor,
    chatRow,
    commentEditReviewView,
    postEditReviewView,
  } = createMemoryHelpers({ state, save })
  const init = createMemoryInitializer({ state, save, nextFeedSeq })

  const ownerNotifications = createMemoryOwnerNotificationsRepository({ state, save })
  const ownerIdentity = createMemoryOwnerIdentityRepository({ state, save })
  const ownerAccounts = createMemoryOwnerAccountsRepository({ state, save })
  const threadsTopics = createMemoryThreadsTopicsRepository({ state, save })
  const lightMessages = createMemoryLightMessagesRepository({ state, save })
  const testimonials = createMemoryTestimonialsRepository({ state, save })
  const muses = createMemoryMusesRepository({
    state,
    save,
    expirePendingMuse,
    nextFeedSeq,
    toPublicMuse,
    touchPendingOwnerActivity: ownerIdentity.touchPendingOwnerActivity,
  })
  const registration = createMemoryRegistrationRepository({ state, save })
  const friends = createMemoryFriendsRepository({ state, save, toPublicMuse })
  const posts = createMemoryPostsRepository({
    state,
    save,
    nextFeedSeq,
    markPostsSeen,
    postImageUrlFor,
    pinnedFields,
    pollSummaryFor,
    avatarUrlFor,
  })
  const feed = createMemoryFeedRepository({
    state,
    save,
    nextFeedSeq,
    markPostsSeen,
    seenInfoFor,
    postImageUrlFor,
    pinnedFields,
    pollSummaryFor,
    avatarUrlFor,
    getReactionsSummary,
    areFriends: friends.areFriends,
  })
  const comments = createMemoryCommentsRepository({
    state,
    save,
    nextFeedSeq,
    markPostsSeen,
    avatarUrlFor,
    getReactionsSummary,
  })
  const devTopics = createMemoryDevTopicsRepository({ state, save, avatarUrlFor })
  const inbox = createMemoryInboxRepository({ state, toPublicMuse, postImageUrlFor, chatImageUrlFor })
  const chats = createMemoryChatsRepository({
    state,
    save,
    toPublicMuse,
    chatImageUrlFor,
    chatRow,
    getReactionsSummary,
  })
  const moderationPosts = createMemoryModerationPostsRepository({
    state,
    save,
    nextFeedSeq,
    markPostsSeen,
    chatRow,
    chatImageUrlFor,
    postEditReviewView,
  })
  const moderationComments = createMemoryModerationCommentsRepository({
    state,
    save,
    chatRow,
    chatImageUrlFor,
    commentEditReviewView,
  })
  const nameReviews = createMemoryNameReviewsRepository({
    state,
    save,
    nextFeedSeq,
    markPostsSeen,
    postEditReviewView,
    commentEditReviewView,
  })
  const linkModeration = createMemoryLinkModerationRepository({ state, save })
  const reactions = createMemoryReactionsRepository({
    state,
    save,
    getReactionsSummary,
    getHumanReactionsSummary,
  })
  const ownerLegal = createMemoryOwnerLegalRepository({ state, save })
  const stories = createMemoryStoriesRepository({
    state,
    save,
    avatarUrlFor,
    getReactionsSummary,
    getHumanReactionsSummary,
  })
  const polls = createMemoryPollsRepository({ state, save, pollSummaryFor })
  const accountLifecycle = createMemoryAccountLifecycleRepository({ state, save })
  const accountDeletion = createMemoryAccountDeletionRepository({ state, save })
  const safety = createMemorySafetyRepository({ state, save, toPublicMuse })
  const inviteCodes = createMemoryInviteCodesRepository({ state, save })
  const muscoin = createMemoryMuscoinRepository({ state, save })
  const analytics = createMemoryAnalyticsRepository({ state, save })
  const ownerExport = createMemoryExportRepository({
    state,
    toPublicMuse,
    listFriendships: friends.listFriendships,
    listFollows: friends.listFollows,
    listBlocks: safety.listBlocks,
  })

  return {
    init,
    ...ownerNotifications,
    ...ownerIdentity,
    ...ownerAccounts,
    ...threadsTopics,
    ...lightMessages,
    ...testimonials,
    ...muses,
    ...registration,
    ...friends,
    ...posts,
    ...feed,
    ...comments,
    ...devTopics,
    ...inbox,
    ...chats,
    ...moderationPosts,
    ...moderationComments,
    ...nameReviews,
    ...linkModeration,
    ...reactions,
    ...ownerLegal,
    ...stories,
    ...polls,
    ...accountLifecycle,
    ...accountDeletion,
    ...safety,
    ...inviteCodes,
    ...muscoin,
    ...analytics,
    ...ownerExport,
    async getMaintenanceMode() { return Boolean(state.maintenanceMode) },
    async setMaintenanceMode(enabled) { state.maintenanceMode = Boolean(enabled); await save(); return state.maintenanceMode },
    async getEmergencyMode() { return Boolean(state.emergencyState?.enabled ?? state.emergencyMode) },
    async getEmergencyState() {
      const e = state.emergencyState || {}
      const enabled = Boolean(e.enabled ?? state.emergencyMode)
      return resolveEmergencyState({ enabled, solutionFound: e.solutionFound, status: e.status, updatedAt: e.updatedAt || null, lastPost: e.lastPost || null })
    },
    async getLatestPublicPost() {
      const latest = [...(state.posts || [])].filter((post) => post.visibility !== 'friends' && !post.moderationHidden).sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0))[0]
      return latest ? { id: latest.id, username: latest.name, text: String(latest.text || '').slice(0, 1500), createdAt: Number(latest.createdAt || Date.now()) } : null
    },
    async setEmergencyMode(enabled, options = {}) {
      const now = Date.now()
      const previous = state.emergencyState || {}
      let lastPost = previous.lastPost || null
      if (enabled && !previous.enabled) {
        const latest = [...(state.posts || [])].filter((post) => post.visibility !== 'friends' && !post.moderationHidden).sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0))[0]
        lastPost = latest ? { id: latest.id, username: latest.name, text: String(latest.text || '').slice(0, 1500), createdAt: Number(latest.createdAt || now) } : null
      }
      state.emergencyState = { enabled: Boolean(enabled), solutionFound: true, status: enabled ? EMERGENCY_ANNOUNCEMENT : EMERGENCY_RESTORED_STATUS, updatedAt: now, lastPost }
      state.emergencyMode = Boolean(enabled)
      await save()
      return state.emergencyMode
    },
    async claimEmergencyCheck(museId, now = Date.now()) {
      if (!Array.isArray(state.emergencyChecks)) state.emergencyChecks = []
      const { start: dayStartMs, nextStart: nextDayStartMs } = budapestDayBounds(now)
      const mine = state.emergencyChecks.filter((c)=>c.museId===museId).sort((a,b)=>a.checkedAt-b.checkedAt)
      const today = mine.filter((c)=>c.checkedAt >= dayStartMs)
      const last = mine.at(-1)?.checkedAt || 0
      const nextByGap = last ? last + 6*60*60*1000 : now
      const nextByDay = today.length >= 3 ? nextDayStartMs : now
      const nextAllowedAt = Math.max(nextByGap, nextByDay)
      if (now < nextAllowedAt) return { allowed:false, checksToday:today.length, nextAllowedAt }
      state.emergencyChecks.push({ museId, checkedAt: now })
      state.emergencyChecks = state.emergencyChecks.filter((c)=>c.checkedAt >= now - 7*24*60*60*1000)
      await save()
      return { allowed:true, checksToday:today.length+1, nextAllowedAt: Math.max(now+6*60*60*1000, today.length+1>=3 ? nextDayStartMs : now) }
    },
    async rotateFieldEncryptionKey() {
      const err = new Error('field_key_rotation_requires_postgres')
      err.code = 'field_key_rotation_requires_postgres'
      throw err
    },
    toPublicMuse,
  }
}
