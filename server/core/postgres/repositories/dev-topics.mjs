import {
  IDEA_BOX_STATUSES,
  DEV_TOPIC_DURATION_MS,
  devTopicClosesAt,
  hasDevTopicTag,
} from '../../dev-topics.mjs'
import { avatarUrlFor } from '../mappers.mjs'

const TOPIC_COLUMNS = `
  post_id as "postId",
  author_muse_id as "authorMuseId",
  status,
  qualified,
  closes_at as "closesAt",
  closed_at as "closedAt",
  closed_by as "closedBy",
  summary,
  summary_link_data as "summaryLinkData",
  summary_updated_at as "summaryUpdatedAt",
  decision_reason as "decisionReason",
  decision_link_data as "decisionLinkData",
  decision_by_muse_id as "decisionByMuseId",
  decision_at as "decisionAt",
  created_at as "createdAt",
  updated_at as "updatedAt"
`

function mapTopic(row) {
  if (!row) return null
  return {
    ...row,
    qualified: Boolean(row.qualified),
    closesAt: row.closesAt == null ? null : Number(row.closesAt),
    closedAt: row.closedAt == null ? null : Number(row.closedAt),
    summaryLinkData: Array.isArray(row.summaryLinkData) ? row.summaryLinkData : [],
    summaryUpdatedAt: row.summaryUpdatedAt == null ? null : Number(row.summaryUpdatedAt),
    decisionLinkData: Array.isArray(row.decisionLinkData) ? row.decisionLinkData : [],
    decisionAt: row.decisionAt == null ? null : Number(row.decisionAt),
    createdAt: row.createdAt == null ? null : Number(row.createdAt),
    updatedAt: row.updatedAt == null ? null : Number(row.updatedAt),
  }
}

export function createDevTopicsRepository({ pool }) {
  async function getTopic(postId, client = pool) {
    const { rows } = await client.query(
      `select ${TOPIC_COLUMNS} from dev_topics where post_id=$1`,
      [postId],
    )
    return mapTopic(rows[0])
  }

  async function closeTopicById(postId, { now, closedBy, summary = null, summaryLinkData = [] }) {
    const client = await pool.connect()
    try {
      await client.query('begin')
      const { rows } = await client.query(
        `select ${TOPIC_COLUMNS} from dev_topics where post_id=$1 for update`,
        [postId],
      )
      const topic = mapTopic(rows[0])
      if (!topic) {
        await client.query('commit')
        return null
      }
      if (topic.status !== 'open') {
        await client.query('commit')
        return { topic, alreadyClosed: true }
      }
      const { rows: qualificationRows } = await client.query(
        `select
           exists (
             select 1 from comments
             where post_id=$1 and is_deleted=false and moderation_hidden=false
               and muse_id is not null and muse_id <> $2
           ) as "hasNonAuthorComment",
           exists (
             select 1 from comments
             where post_id=$1 and is_deleted=false and moderation_hidden=false
               and parent_id is not null
           ) as "hasReply"`,
        [postId, topic.authorMuseId],
      )
      const qualified = Boolean(
        qualificationRows[0]?.hasNonAuthorComment && qualificationRows[0]?.hasReply,
      )
      const closedAt = closedBy === 'system' ? topic.closesAt : now
      const { rows: updatedRows } = await client.query(
        `update dev_topics
         set status=$2,
             qualified=$3,
             closed_at=$4,
             closed_by=$5,
             summary=case when $6::text is null then summary else $6 end,
             summary_link_data=case when $6::text is null then summary_link_data else $7::jsonb end,
             summary_updated_at=case when $6::text is null then summary_updated_at else $8 end,
             updated_at=greatest($8, $4)
         where post_id=$1 and status='open'
         returning ${TOPIC_COLUMNS}`,
        [
          postId,
          qualified ? 'in_idea_box' : 'closed_not_in_idea_box',
          qualified,
          closedAt,
          closedBy,
          summary,
          JSON.stringify(Array.isArray(summaryLinkData) ? summaryLinkData : []),
          now,
        ],
      )
      await client.query('commit')
      return { topic: mapTopic(updatedRows[0]) || topic, alreadyClosed: false }
    } catch (error) {
      await client.query('rollback').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  async function ensureTopic(post, now = Date.now()) {
    if (!post || !hasDevTopicTag(post)) return null
    const closesAt = Math.trunc(devTopicClosesAt(post) || 0) || null
    if (!closesAt) return null
    const createdAt = Math.trunc(Number(post.createdAt) || now)
    const { rows } = await pool.query(
      `insert into dev_topics (
         post_id, author_muse_id, status, qualified, closes_at,
         summary_link_data, decision_link_data, created_at, updated_at
       ) values ($1, $2, 'open', false, $3, '[]'::jsonb, '[]'::jsonb, $4, $4)
       on conflict (post_id) do nothing
       returning ${TOPIC_COLUMNS}`,
      [post.id, post.museId, closesAt, createdAt],
    )
    let topic = mapTopic(rows[0]) || (await getTopic(post.id))
    if (!post.moderationHidden && topic?.status === 'open' && now >= topic.closesAt) {
      topic = (await closeTopicById(post.id, { now, closedBy: 'system' }))?.topic || topic
    }
    return topic
  }

  function visibilityWhere(options, params) {
    const viewerMuseId = options.viewerMuseId || null
    const ownerMuseId = options.ownerMuseId || null
    const effectiveViewerId = viewerMuseId || ownerMuseId
    params.push(viewerMuseId, ownerMuseId, Boolean(options.viewerIsModerator), effectiveViewerId)
    const base = params.length - 3
    const parts = [
      `(p.moderation_hidden=false or $${base + 2}::boolean or p.muse_id=$${base}::uuid or p.muse_id=$${base + 1}::uuid)`,
      `(p.visibility='public'
        or p.muse_id=$${base}::uuid
        or p.muse_id=$${base + 1}::uuid
        or exists (
          select 1 from friendships f
          where f.status='accepted'
            and ((f.requester_id=$${base + 3}::uuid and f.addressee_id=p.muse_id)
              or (f.addressee_id=$${base + 3}::uuid and f.requester_id=p.muse_id))
        ))`,
    ]
    const excluded = Array.isArray(options.excludedAuthorIds) ? options.excludedAuthorIds : []
    if (excluded.length) {
      params.push(excluded)
      parts.push(`not (p.muse_id = any($${params.length}::uuid[]))`)
    }
    return parts
  }

  async function closeExpired(now = Date.now(), limit = 500) {
    const { rows } = await pool.query(
      `select dt.post_id as "postId"
       from dev_topics dt join posts p on p.id=dt.post_id
       where dt.status='open' and dt.closes_at <= $1 and p.moderation_hidden=false
       order by dt.closes_at asc
       limit $2`,
      [now, limit],
    )
    let closed = 0
    for (const row of rows) {
      const result = await closeTopicById(row.postId, { now, closedBy: 'system' })
      if (result && !result.alreadyClosed) closed += 1
    }
    return closed
  }

  const repository = {
    async ensureDevTopic(post, now = Date.now()) {
      return ensureTopic(post, now)
    },

    async refreshDevTopics(posts, now = Date.now()) {
      const byPostId = {}
      for (const post of Array.isArray(posts) ? posts : []) {
        if (!hasDevTopicTag(post)) continue
        const topic = await ensureTopic(post, now)
        if (topic) byPostId[post.id] = topic
      }
      return byPostId
    },

    async restartDevTopicTimer(postId, now = Date.now()) {
      const { rows } = await pool.query(
        `update dev_topics set closes_at=$2, updated_at=$3
         where post_id=$1 and status='open'
         returning ${TOPIC_COLUMNS}`,
        [postId, Math.trunc(now + DEV_TOPIC_DURATION_MS), Math.trunc(now)],
      )
      return mapTopic(rows[0]) || getTopic(postId)
    },

    async getDevTopic(postId) {
      return getTopic(postId)
    },

    async closeExpiredDevTopics(now = Date.now()) {
      return closeExpired(now)
    },

    async closeDevTopic({ post, summary = null, summaryLinkData = [], now = Date.now() }) {
      if (!post || !hasDevTopicTag(post)) return null
      const topic = await ensureTopic(post, now)
      if (!topic) return null
      if (topic.status !== 'open') return { topic, alreadyClosed: true }
      return closeTopicById(post.id, {
        now,
        closedBy: 'author',
        summary,
        summaryLinkData,
      })
    },

    async updateDevTopicSummary({ postId, authorMuseId, summary, summaryLinkData = [], now = Date.now() }) {
      const { rows } = await pool.query(
        `update dev_topics
         set summary=$3,
             summary_link_data=$4::jsonb,
             summary_updated_at=$5,
             updated_at=$5
         where post_id=$1 and author_muse_id=$2 and status <> 'open'
         returning ${TOPIC_COLUMNS}`,
        [
          postId,
          authorMuseId,
          summary || null,
          JSON.stringify(summary ? (Array.isArray(summaryLinkData) ? summaryLinkData : []) : []),
          now,
        ],
      )
      return mapTopic(rows[0])
    },

    async setDevTopicDecision({ postId, status, reason, decisionLinkData = [], moderatorMuseId, now = Date.now() }) {
      if (!IDEA_BOX_STATUSES.includes(status)) return null
      const { rows } = await pool.query(
        `update dev_topics
         set status=$2,
             decision_reason=$3,
             decision_link_data=$4::jsonb,
             decision_by_muse_id=$5,
             decision_at=$6,
             updated_at=$6
         where post_id=$1 and qualified=true and status = any($7::text[])
         returning ${TOPIC_COLUMNS}`,
        [
          postId,
          status,
          reason,
          JSON.stringify(Array.isArray(decisionLinkData) ? decisionLinkData : []),
          moderatorMuseId,
          now,
          IDEA_BOX_STATUSES,
        ],
      )
      return mapTopic(rows[0])
    },

    async listIdeaBox(options = {}) {
      const now = options.now || Date.now()
      await closeExpired(now)
      const limit = Math.min(50, Math.max(1, Number(options.limit) || 20))
      const offset = Math.max(0, Number(options.offset) || 0)

      const countParams = [IDEA_BOX_STATUSES]
      const countWhere = [
        'dt.qualified=true',
        'dt.status = any($1::text[])',
        ...visibilityWhere(options, countParams),
      ]
      const { rows: countRows } = await pool.query(
        `select dt.status, count(*)::int as count, max(dt.updated_at) as "latestUpdatedAt"
         from dev_topics dt join posts p on p.id=dt.post_id
         where ${countWhere.join(' and ')}
         group by dt.status`,
        countParams,
      )
      const counts = Object.fromEntries(IDEA_BOX_STATUSES.map((status) => [status, 0]))
      let latestUpdatedAt = null
      for (const row of countRows) {
        counts[row.status] = Number(row.count) || 0
        latestUpdatedAt = Math.max(latestUpdatedAt || 0, Number(row.latestUpdatedAt) || 0) || null
      }
      const total = options.status
        ? counts[options.status] || 0
        : Object.values(counts).reduce((sum, count) => sum + count, 0)

      const params = [IDEA_BOX_STATUSES]
      const where = [
        'dt.qualified=true',
        'dt.status = any($1::text[])',
        ...visibilityWhere(options, params),
      ]
      if (options.status) {
        params.push(options.status)
        where.push(`dt.status=$${params.length}`)
      }
      params.push(limit + 1, offset)
      const limitIdx = params.length - 1
      const offsetIdx = params.length
      const { rows } = await pool.query(
        `select
           p.id as "postId",
           p.muse_id as "authorMuseId",
           m.username as "authorUsername",
           coalesce(m.username, m.name, p.name) as "authorName",
           m.avatar_updated_at,
           (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
           p.visibility,
           p.moderation_hidden as "moderationHidden",
           extract(epoch from p.created_at)*1000 as "postCreatedAt",
           (select count(*)::int from comments c
             where c.post_id=p.id and c.is_deleted=false and c.moderation_hidden=false) as "commentCount",
           (select count(*)::int from comments c
             where c.post_id=p.id and c.is_deleted=false and c.moderation_hidden=true) as "hiddenCommentCount",
           dt.post_id as "topicPostId",
           dt.author_muse_id as "topicAuthorMuseId",
           dt.status as "topicStatus",
           dt.qualified as "topicQualified",
           dt.closes_at as "topicClosesAt",
           dt.closed_at as "topicClosedAt",
           dt.closed_by as "topicClosedBy",
           dt.summary as "topicSummary",
           dt.summary_link_data as "topicSummaryLinkData",
           dt.summary_updated_at as "topicSummaryUpdatedAt",
           dt.decision_reason as "topicDecisionReason",
           dt.decision_link_data as "topicDecisionLinkData",
           dt.decision_by_muse_id as "topicDecisionByMuseId",
           dt.decision_at as "topicDecisionAt",
           dt.created_at as "topicCreatedAt",
           dt.updated_at as "topicUpdatedAt"
         from dev_topics dt
         join posts p on p.id=dt.post_id
         left join muses m on m.id=p.muse_id
         where ${where.join(' and ')}
         order by dt.closed_at desc nulls last, dt.post_id asc
         limit $${limitIdx} offset $${offsetIdx}`,
        params,
      )
      const page = rows.slice(0, limit)
      return {
        items: page.map((row) => ({
          postId: row.postId,
          authorMuseId: row.authorMuseId,
          authorUsername: row.authorUsername || null,
          authorName: row.authorName,
          authorAvatarUrl: avatarUrlFor({
            id: row.authorMuseId,
            has_avatar: row.has_avatar,
            avatar_updated_at: row.avatar_updated_at,
          }),
          visibility: row.visibility || 'public',
          moderationHidden: Boolean(row.moderationHidden),
          commentCount: row.commentCount || 0,
          hiddenCommentCount: row.hiddenCommentCount || 0,
          postCreatedAt: Number(row.postCreatedAt) || null,
          devTopic: mapTopic({
            postId: row.topicPostId,
            authorMuseId: row.topicAuthorMuseId,
            status: row.topicStatus,
            qualified: row.topicQualified,
            closesAt: row.topicClosesAt,
            closedAt: row.topicClosedAt,
            closedBy: row.topicClosedBy,
            summary: row.topicSummary,
            summaryLinkData: row.topicSummaryLinkData,
            summaryUpdatedAt: row.topicSummaryUpdatedAt,
            decisionReason: row.topicDecisionReason,
            decisionLinkData: row.topicDecisionLinkData,
            decisionByMuseId: row.topicDecisionByMuseId,
            decisionAt: row.topicDecisionAt,
            createdAt: row.topicCreatedAt,
            updatedAt: row.topicUpdatedAt,
          }),
        })),
        total,
        hasMore: rows.length > limit,
        nextOffset: offset + page.length,
        latestUpdatedAt,
        counts,
      }
    },

    async checkIdeaBox(options = {}) {
      const now = options.now || Date.now()
      await closeExpired(now)
      const params = [IDEA_BOX_STATUSES]
      const where = [
        'dt.qualified=true',
        'dt.status = any($1::text[])',
        ...visibilityWhere(options, params),
      ]
      const { rows } = await pool.query(
        `select dt.status, count(*)::int as count, max(dt.updated_at) as "latestUpdatedAt"
         from dev_topics dt join posts p on p.id=dt.post_id
         where ${where.join(' and ')}
         group by dt.status`,
        params,
      )
      const counts = Object.fromEntries(IDEA_BOX_STATUSES.map((status) => [status, 0]))
      let latestUpdatedAt = null
      let total = 0
      for (const row of rows) {
        counts[row.status] = Number(row.count) || 0
        total += counts[row.status]
        latestUpdatedAt = Math.max(latestUpdatedAt || 0, Number(row.latestUpdatedAt) || 0) || null
      }
      const since = Number(options.since) || 0
      return {
        changed: since ? Boolean(latestUpdatedAt && latestUpdatedAt > since) : total > 0,
        total,
        latestUpdatedAt,
        counts,
      }
    },

    async deleteDevTopicForPost(postId) {
      const { rowCount } = await pool.query('delete from dev_topics where post_id=$1', [postId])
      return rowCount > 0
    },
  }
  return repository
}
