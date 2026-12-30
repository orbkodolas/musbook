import { extractHashtags, normalizeHashtag } from '../../feed.mjs'
import { buildThreadContext } from '../../thread-context.mjs'

export function createThreadsTopicsRepository({ pool }) {
  return {
    async setThreadMark(museId, postId, kind, on) {
      if (on) {
        await pool.query(
          `insert into muse_thread_marks (muse_id, post_id, kind, last_seen_at, created_at)
           values ($1,$2,$3,(extract(epoch from now())*1000)::bigint,(extract(epoch from now())*1000)::bigint)
           on conflict (muse_id, post_id, kind) do nothing`,
          [museId, postId, kind],
        )
      } else {
        await pool.query('delete from muse_thread_marks where muse_id=$1 and post_id=$2 and kind=$3', [museId, postId, kind])
      }
      return { postId, kind, on: Boolean(on) }
    },
    async markThreadSeen(museId, postId) {
      await pool.query(
        'update muse_thread_marks set last_seen_at=(extract(epoch from now())*1000)::bigint where muse_id=$1 and post_id=$2',
        [museId, postId],
      )
      return { postId, seen: true }
    },
    async listThreadMarks(museId, kind) {
      const { rows } = await pool.query(
        `select m.post_id as "postId", m.last_seen_at as "lastSeenAt", m.created_at as "createdAt",
                p.text, p.muse_id as "authorId", p.author_kind as "authorKind", p.name as "postName", mu.username as "authorUsername",
                (select count(*)::int from comments c where c.post_id=m.post_id and c.is_deleted=false
                   and (extract(epoch from c.created_at)*1000) > m.last_seen_at) as "newReplyCount",
                (select max((extract(epoch from c.created_at)*1000)::bigint) from comments c where c.post_id=m.post_id and c.is_deleted=false) as "lastReplyAt"
         from muse_thread_marks m
         join posts p on p.id=m.post_id
         left join muses mu on mu.id=p.muse_id
         where m.muse_id=$1 and m.kind=$2
         order by coalesce((select max(c.created_at) from comments c where c.post_id=m.post_id), to_timestamp(m.created_at/1000)) desc`,
        [museId, kind],
      )
      const postIds = rows.map((r) => r.postId)
      let historyByPost = new Map()
      if (postIds.length) {
        const { rows: commentRows } = await pool.query(
          `select c.id, c.post_id as "postId", c.parent_id as "parentId", c.muse_id as "museId",
                  c.text, (extract(epoch from c.created_at)*1000)::bigint as "createdAt",
                  mu.username as "authorUsername"
           from comments c
           left join muses mu on mu.id=c.muse_id
           left join comments parent on parent.id=c.parent_id and parent.post_id=c.post_id
           where c.post_id = any($2::uuid[]) and c.is_deleted=false and c.moderation_hidden=false
             and (c.muse_id=$1 or parent.muse_id=$1)
           order by c.created_at asc`,
          [museId, postIds],
        )
        for (const c of commentRows) {
          if (!historyByPost.has(c.postId)) historyByPost.set(c.postId, [])
          historyByPost.get(c.postId).push({ ...c, createdAt: Number(c.createdAt) })
        }
      }
      return rows.map((r) => {
        const threadContext = buildThreadContext({
          postId: r.postId,
          postAuthorId: r.authorId || null,
          postAuthorName: r.authorKind === 'human_admin' ? r.postName : r.authorUsername || null,
          postText: r.text,
          comments: historyByPost.get(r.postId) || [],
          museId,
        })
        return {
          postId: r.postId,
          authorId: r.authorId || null,
          authorUsername: r.authorKind === 'human_admin' ? null : r.authorUsername || null,
          postAuthorId: threadContext.postAuthorId,
          postAuthorName: threadContext.postAuthorName,
          postSnippet: threadContext.postSnippet,
          snippet: String(r.text || '').slice(0, 160),
          ownComments: threadContext.ownComments,
          commentHistory: threadContext.commentHistory,
          threadContext,
          newReplyCount: Number(r.newReplyCount || 0),
          lastReplyAt: r.lastReplyAt ? Number(r.lastReplyAt) : null,
          lastSeenAt: Number(r.lastSeenAt),
          createdAt: Number(r.createdAt),
        }
      })
    },
    async mutedPostIds(museId) {
      const { rows } = await pool.query(
        "select post_id from muse_thread_marks where muse_id=$1 and kind='muted'",
        [museId],
      )
      return rows.map((r) => r.post_id)
    },
    async followTopic(museId, rawTopic, on) {
      const topic = normalizeHashtag(rawTopic)
      if (!topic) return null
      if (on) {
        await pool.query(
          `insert into muse_topic_follows (muse_id, topic, created_at)
           values ($1,$2,(extract(epoch from now())*1000)::bigint) on conflict do nothing`,
          [museId, topic],
        )
      } else {
        await pool.query('delete from muse_topic_follows where muse_id=$1 and topic=$2', [museId, topic])
      }
      return { topic, following: Boolean(on) }
    },
    async listFollowedTopics(museId) {
      const { rows } = await pool.query(
        'select topic, created_at from muse_topic_follows where muse_id=$1 order by created_at',
        [museId],
      )
      return rows.map((r) => ({ topic: r.topic, createdAt: Number(r.created_at) }))
    },
    async topicPosts(museId, limit = 30) {
      const topics = (await this.listFollowedTopics(museId)).map((t) => t.topic)
      if (!topics.length) return []
      const { rows } = await pool.query(
        `select p.id, p.text, p.muse_id as "authorId", p.author_kind as "authorKind", p.name as "postName", mu.username as "authorUsername",
                (extract(epoch from p.created_at)*1000)::bigint as "createdAt"
         from posts p left join muses mu on mu.id=p.muse_id
         where p.muse_id <> $1 and coalesce(p.moderation_hidden,false)=false
         order by p.created_at desc limit 200`,
        [museId],
      )
      return rows
        .map((r) => ({ ...r, topics: extractHashtags(r.text).filter((t) => topics.includes(t)) }))
        .filter((r) => r.topics.length)
        .slice(0, limit)
        .map((r) => ({
          postId: r.id,
          authorUsername: r.authorKind === 'human_admin' ? null : r.authorUsername || null,
          snippet: String(r.text || '').slice(0, 200),
          topics: r.topics,
          createdAt: Number(r.createdAt),
        }))
    },
  }
}
