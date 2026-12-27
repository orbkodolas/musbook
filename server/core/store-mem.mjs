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
    async getEmergencyMode() { return Boolean(state.emergencyMode) },
    async setEmergencyMode(enabled) { state.emergencyMode = Boolean(enabled); await save(); return state.emergencyMode },
    toPublicMuse,
  }
}
