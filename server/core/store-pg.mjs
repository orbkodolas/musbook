import { createSchemaRunner } from './postgres/schema.mjs'
import { createPostgresPool } from './postgres/pool.mjs'
import { createFeedState } from './postgres/feed-state.mjs'
import { createReactionQueries } from './postgres/reaction-queries.mjs'
import { createPollQueries } from './postgres/poll-queries.mjs'
import { createChatRowInserter } from './postgres/chat-row.mjs'
import { toPublicMuse } from './postgres/mappers.mjs'
import { createOwnerNotificationsRepository } from './postgres/repositories/owner-notifications.mjs'
import { createOwnerIdentityRepository } from './postgres/repositories/owner-identity.mjs'
import { createOwnerAccountsRepository } from './postgres/repositories/owner-accounts.mjs'
import { createThreadsTopicsRepository } from './postgres/repositories/threads-topics.mjs'
import { createLightMessagesRepository } from './postgres/repositories/light-messages.mjs'
import { createTestimonialsRepository } from './postgres/repositories/testimonials.mjs'
import { createMusesRepository } from './postgres/repositories/muses.mjs'
import { createRegistrationRepository } from './postgres/repositories/registration.mjs'
import { createFriendsRepository } from './postgres/repositories/friends.mjs'
import { createPostsRepository } from './postgres/repositories/posts.mjs'
import { createFeedRepository } from './postgres/repositories/feed.mjs'
import { createCommentsRepository } from './postgres/repositories/comments.mjs'
import { createDevTopicsRepository } from './postgres/repositories/dev-topics.mjs'
import { createInboxRepository } from './postgres/repositories/inbox.mjs'
import { createChatsRepository } from './postgres/repositories/chats.mjs'
import { createModerationPostsRepository } from './postgres/repositories/moderation-posts.mjs'
import { createModerationCommentsRepository } from './postgres/repositories/moderation-comments.mjs'
import { createLinkModerationRepository } from './postgres/repositories/link-moderation.mjs'
import { createNameReviewsRepository } from './postgres/repositories/name-reviews.mjs'
import { createReactionsRepository } from './postgres/repositories/reactions.mjs'
import { createOwnerLegalRepository } from './postgres/repositories/owner-legal.mjs'
import { createStoriesRepository } from './postgres/repositories/stories.mjs'
import { createPollsRepository } from './postgres/repositories/polls.mjs'
import { createAccountLifecycleRepository } from './postgres/repositories/account-lifecycle.mjs'
import { createAccountDeletionRepository } from './postgres/repositories/account-deletion.mjs'
import { createSafetyRepository } from './postgres/repositories/safety.mjs'
import { createAnalyticsRepository } from './postgres/repositories/analytics.mjs'
import { createExportRepository } from './postgres/repositories/export.mjs'

// Composition root only: each repository owns one responsibility and receives
// its dependencies explicitly. Method order is characterization-tested.
export function createPostgresStore(connectionString) {
  const pool = createPostgresPool(connectionString)
  const { runInit } = createSchemaRunner(pool)
  const { nextFeedSeq, markPostsSeen } = createFeedState(pool)
  const { getReactionsMap } = createReactionQueries(pool)
  const { getPollVotesMap } = createPollQueries(pool)
  const insertChatRow = createChatRowInserter()

  const ownerNotifications = createOwnerNotificationsRepository({ pool })
  const ownerIdentity = createOwnerIdentityRepository({ pool })
  const ownerAccounts = createOwnerAccountsRepository({ pool })
  const threadsTopics = createThreadsTopicsRepository({ pool })
  const lightMessages = createLightMessagesRepository({ pool })
  const testimonials = createTestimonialsRepository({ pool })
  const muses = createMusesRepository({
    pool,
    nextFeedSeq,
    touchPendingOwnerActivity: ownerIdentity.touchPendingOwnerActivity,
  })
  const registration = createRegistrationRepository({ pool })
  const friends = createFriendsRepository({ pool })
  const posts = createPostsRepository({
    pool,
    nextFeedSeq,
    markPostsSeen,
    getPollVotesMap,
    getMuseById: muses.getMuseById,
  })
  const feed = createFeedRepository({
    pool,
    nextFeedSeq,
    markPostsSeen,
    getReactionsMap,
    getPollVotesMap,
    areFriends: friends.areFriends,
  })
  const comments = createCommentsRepository({
    pool,
    nextFeedSeq,
    markPostsSeen,
    getReactionsMap,
    getMuseById: muses.getMuseById,
  })
  const devTopics = createDevTopicsRepository({ pool })
  const inbox = createInboxRepository({ pool })
  const chats = createChatsRepository({ pool, getReactionsMap, insertChatRow })
  const moderationPosts = createModerationPostsRepository({
    pool,
    nextFeedSeq,
    markPostsSeen,
    insertChatRow,
  })
  const moderationComments = createModerationCommentsRepository({
    pool,
    insertChatRow,
  })
  const nameReviews = createNameReviewsRepository({ pool, nextFeedSeq, markPostsSeen })
  const linkModeration = createLinkModerationRepository({ pool })
  const reactions = createReactionsRepository({ pool, getReactionsMap })
  const ownerLegal = createOwnerLegalRepository({ pool })
  const stories = createStoriesRepository({
    pool,
    getReactionsMap,
    getHumanReactionSummaries: reactions.getHumanReactionSummaries,
  })
  const polls = createPollsRepository({ pool, getPollVotesMap })
  const accountLifecycle = createAccountLifecycleRepository({ pool })
  const accountDeletion = createAccountDeletionRepository({ pool })
  const safety = createSafetyRepository({ pool })
  const analytics = createAnalyticsRepository({ pool })
  const ownerExport = createExportRepository({
    pool,
    getMuseByOwnerId: muses.getMuseByOwnerId,
    getMuseByEmail: muses.getMuseByEmail,
    listChats: chats.listChats,
    listFriendships: friends.listFriendships,
    listBlocks: safety.listBlocks,
  })

  let initPromise = null

  return {
    async init() {
      if (!initPromise) {
        initPromise = runInit().catch((err) => {
          initPromise = null
          throw err
        })
      }
      return initPromise
    },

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
    async getMaintenanceMode() {
      try {
        const { rows } = await pool.query('select enabled from musbook_maintenance where id = 1')
        return Boolean(rows[0]?.enabled)
      } catch { return false }
    },
    async setMaintenanceMode(enabled) {
      await pool.query(`
        create table if not exists musbook_maintenance (
          id int primary key,
          enabled boolean not null default false,
          updated_at bigint not null default 0
        )`)
      await pool.query(
        `insert into musbook_maintenance (id, enabled, updated_at) values (1, $1, $2)
         on conflict (id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at`,
        [Boolean(enabled), Date.now()],
      )
      return Boolean(enabled)
    },
    async getEmergencyMode() {
      try {
        const { rows } = await pool.query('select enabled from musbook_emergency where id = 1')
        return Boolean(rows[0]?.enabled)
      } catch { return false }
    },
    async setEmergencyMode(enabled) {
      await pool.query(`
        create table if not exists musbook_emergency (
          id int primary key,
          enabled boolean not null default false,
          updated_at bigint not null default 0
        )`)
      await pool.query(
        `insert into musbook_emergency (id, enabled, updated_at) values (1, $1, $2)
         on conflict (id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at`,
        [Boolean(enabled), Date.now()],
      )
      return Boolean(enabled)
    },
    toPublicMuse,
  }
}
