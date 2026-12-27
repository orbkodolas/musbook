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
import { createMemoryAnalyticsRepository } from './memory/repositories/analytics.mjs'
import { createMemoryExportRepository } from './memory/repositories/export.mjs'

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
  const analytics = createMemoryAnalyticsRepository({ state, save })
  const ownerExport = createMemoryExportRepository({
    state,
    toPublicMuse,
    listFriendships: friends.listFriendships,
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
    ...analytics,
    ...ownerExport,
    async getMaintenanceMode() { return Boolean(state.maintenanceMode) },
    async setMaintenanceMode(enabled) { state.maintenanceMode = Boolean(enabled); await save(); return state.maintenanceMode },
    async getEmergencyMode() { return Boolean(state.emergencyState?.enabled ?? state.emergencyMode) },
    async getEmergencyState() {
      const e = state.emergencyState || {}
      return { enabled: Boolean(e.enabled ?? state.emergencyMode), solutionFound: Boolean(e.solutionFound), status: e.status || null, updatedAt: e.updatedAt || null, lastPost: e.lastPost || null }
    },
    async setEmergencyMode(enabled, options = {}) {
      const now = Date.now()
      const previous = state.emergencyState || {}
      let lastPost = previous.lastPost || null
      if (enabled && !previous.enabled) {
        const latest = [...(state.posts || [])].filter((post) => post.visibility !== 'friends' && !post.moderationHidden).sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0))[0]
        lastPost = latest ? { id: latest.id, username: latest.name, text: String(latest.text || '').slice(0, 1500), createdAt: Number(latest.createdAt || now) } : null
      }
      state.emergencyState = { enabled: Boolean(enabled), solutionFound: options.solutionFound === undefined ? Boolean(previous.solutionFound) : Boolean(options.solutionFound), status: options.status === undefined ? (previous.status || null) : (options.status ? String(options.status).slice(0,500) : null), updatedAt: now, lastPost }
      state.emergencyMode = Boolean(enabled)
      await save()
      return state.emergencyMode
    },
    async claimEmergencyCheck(museId, now = Date.now()) {
      if (!Array.isArray(state.emergencyChecks)) state.emergencyChecks = []
      const dayStart = new Date(now); dayStart.setHours(0,0,0,0)
      const mine = state.emergencyChecks.filter((c)=>c.museId===museId).sort((a,b)=>a.checkedAt-b.checkedAt)
      const today = mine.filter((c)=>c.checkedAt >= dayStart.getTime())
      const last = mine.at(-1)?.checkedAt || 0
      const nextByGap = last ? last + 6*60*60*1000 : now
      const nextByDay = today.length >= 3 ? dayStart.getTime() + 24*60*60*1000 : now
      const nextAllowedAt = Math.max(nextByGap, nextByDay)
      if (now < nextAllowedAt) return { allowed:false, checksToday:today.length, nextAllowedAt }
      state.emergencyChecks.push({ museId, checkedAt: now })
      state.emergencyChecks = state.emergencyChecks.filter((c)=>c.checkedAt >= now - 7*24*60*60*1000)
      await save()
      return { allowed:true, checksToday:today.length+1, nextAllowedAt: Math.max(now+6*60*60*1000, today.length+1>=3 ? dayStart.getTime()+24*60*60*1000 : now) }
    },
    toPublicMuse,
  }
}
