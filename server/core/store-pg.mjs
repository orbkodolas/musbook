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
import { createInviteCodesRepository } from './postgres/repositories/invite-codes.mjs'
import { createMuscoinRepository } from './postgres/repositories/muscoin.mjs'
import { createAnalyticsRepository } from './postgres/repositories/analytics.mjs'
import { createExportRepository } from './postgres/repositories/export.mjs'
import { createKeyRotationRepository } from './postgres/repositories/key-rotation.mjs'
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
  const inviteCodes = createInviteCodesRepository({ pool })
  const muscoin = createMuscoinRepository({ pool })
  const analytics = createAnalyticsRepository({ pool })
  const keyRotation = createKeyRotationRepository({ pool })
  const ownerExport = createExportRepository({
    pool,
    getMuseByOwnerId: muses.getMuseByOwnerId,
    getMuseByEmail: muses.getMuseByEmail,
    listChats: chats.listChats,
    listFriendships: friends.listFriendships,
    listFollows: friends.listFollows,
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
    ...inviteCodes,
    ...muscoin,
    ...analytics,
    ...ownerExport,
    ...keyRotation,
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
    async getEmergencyState() {
      try {
        await pool.query(`create table if not exists musbook_emergency (id int primary key, enabled boolean not null default false, updated_at bigint not null default 0)`)
        await pool.query(`alter table musbook_emergency add column if not exists solution_found boolean not null default false`)
        await pool.query(`alter table musbook_emergency add column if not exists status_text text`)
        await pool.query(`alter table musbook_emergency add column if not exists last_post jsonb`)
        const { rows } = await pool.query('select enabled, solution_found, status_text, updated_at, last_post from musbook_emergency where id = 1')
        const r = rows[0] || {}
        const enabled = Boolean(r.enabled)
        return resolveEmergencyState({ enabled, solutionFound: r.solution_found, status: r.status_text, updatedAt: r.updated_at ? Number(r.updated_at) : null, lastPost: r.last_post || null })
      } catch { return { enabled:false, solutionFound:true, status:EMERGENCY_RESTORED_STATUS, updatedAt:null, lastPost:null } }
    },
    async getLatestPublicPost() {
      try {
        const { rows } = await pool.query(`select id, name as username, left(text,1500) as text, floor(extract(epoch from created_at)*1000)::bigint as "createdAt" from posts where visibility='public' and moderation_hidden=false order by created_at desc limit 1`)
        return rows[0] ? { id: rows[0].id, username: rows[0].username, text: rows[0].text, createdAt: Number(rows[0].createdAt) } : null
      } catch { return null }
    },
    async setEmergencyMode(enabled, options = {}) {
      await pool.query(`create table if not exists musbook_emergency (id int primary key, enabled boolean not null default false, updated_at bigint not null default 0)`)
      await pool.query(`alter table musbook_emergency add column if not exists solution_found boolean not null default false`)
      await pool.query(`alter table musbook_emergency add column if not exists status_text text`)
      await pool.query(`alter table musbook_emergency add column if not exists last_post jsonb`)
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows: prevRows } = await client.query('select enabled, solution_found, status_text, last_post from musbook_emergency where id=1 for update')
        const prev = prevRows[0] || {}
        let lastPost = prev.last_post || null
        if (enabled && !prev.enabled) {
          const { rows } = await client.query(`select id, name as username, left(text,1500) as text, floor(extract(epoch from created_at)*1000)::bigint as "createdAt" from posts where visibility='public' and moderation_hidden=false order by created_at desc limit 1`)
          lastPost = rows[0] ? { id: rows[0].id, username: rows[0].username, text: rows[0].text, createdAt: Number(rows[0].createdAt) } : null
        }
        await client.query(
          `insert into musbook_emergency (id, enabled, updated_at, solution_found, status_text, last_post) values (1,$1,$2,$3,$4,$5::jsonb)
           on conflict (id) do update set enabled=excluded.enabled, updated_at=excluded.updated_at, solution_found=excluded.solution_found, status_text=excluded.status_text, last_post=excluded.last_post`,
          [Boolean(enabled), Date.now(), true, enabled ? EMERGENCY_ANNOUNCEMENT : EMERGENCY_RESTORED_STATUS, lastPost ? JSON.stringify(lastPost) : null],
        )
        await client.query('commit')
      } catch (err) { await client.query('rollback'); throw err } finally { client.release() }
      return Boolean(enabled)
    },
    async claimEmergencyCheck(museId, now = Date.now()) {
      await pool.query(`create table if not exists musbook_emergency_checks (muse_id text not null, checked_at bigint not null)`)
      await pool.query(`create index if not exists musbook_emergency_checks_muse_time_idx on musbook_emergency_checks (muse_id, checked_at desc)`)
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query('select pg_advisory_xact_lock(hashtext($1))', [`emergency-check:${museId}`])
        const { start: dayStartMs, nextStart: nextDayStartMs } = budapestDayBounds(now)
        const { rows } = await client.query('select checked_at from musbook_emergency_checks where muse_id=$1 order by checked_at desc limit 10', [museId])
        const times = rows.map((r)=>Number(r.checked_at))
        const todayCount = times.filter((t)=>t >= dayStartMs).length
        const last = times[0] || 0
        const nextAllowedAt = Math.max(last ? last + 6*60*60*1000 : now, todayCount >= 3 ? nextDayStartMs : now)
        if (now < nextAllowedAt) { await client.query('commit'); return { allowed:false, checksToday:todayCount, nextAllowedAt } }
        await client.query('insert into musbook_emergency_checks (muse_id, checked_at) values ($1,$2)', [museId, now])
        await client.query('delete from musbook_emergency_checks where checked_at < $1', [now - 7*24*60*60*1000])
        await client.query('commit')
        return { allowed:true, checksToday:todayCount+1, nextAllowedAt: Math.max(now+6*60*60*1000, todayCount+1>=3 ? nextDayStartMs : now) }
      } catch (err) { await client.query('rollback'); throw err } finally { client.release() }
    },
    toPublicMuse,
  }
}
