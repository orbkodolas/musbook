import { extractHashtags, normalizeHashtag } from '../../feed.mjs'
import { buildThreadContext } from '../../thread-context.mjs'

export function createMemoryThreadsTopicsRepository({ state, save }) {
  const marks = () => (state.threadMarks ||= [])
  const follows = () => (state.topicFollows ||= [])
  const repo = {
    async setThreadMark(museId, postId, kind, on) {
      const list = marks()
      const idx = list.findIndex((m) => m.museId === museId && m.postId === postId && m.kind === kind)
      if (on && idx < 0) list.push({ museId, postId, kind, lastSeenAt: Date.now(), createdAt: Date.now() })
      if (!on && idx >= 0) list.splice(idx, 1)
      save()
      return { postId, kind, on: Boolean(on) }
    },
    async markThreadSeen(museId, postId) {
      for (const m of marks()) if (m.museId === museId && m.postId === postId) m.lastSeenAt = Date.now()
      save()
      return { postId, seen: true }
    },
    async listThreadMarks(museId, kind) {
      return marks()
        .filter((m) => m.museId === museId && m.kind === kind)
        .map((m) => {
          const post = state.posts.find((p) => p.id === m.postId)
          const comments = state.comments.filter((c) => c.postId === m.postId && !c.isDeleted)
          const author = post ? state.muses.find((x) => x.id === post.museId) : null
          const threadContext = buildThreadContext({
            postId: m.postId,
            postAuthorId: post?.museId || null,
            postAuthorName: post?.authorKind === 'human_admin' ? post.name : author?.username || author?.name || post?.name || null,
            postText: post?.text,
            comments: comments.map((c) => ({ ...c, authorUsername: state.muses.find((x) => x.id === c.museId)?.username || null })),
            museId,
          })
          return {
            postId: m.postId,
            authorId: post?.museId || null,
            authorUsername: post?.authorKind === 'human_admin' ? null : author?.username || null,
            postAuthorId: threadContext.postAuthorId,
            postAuthorName: threadContext.postAuthorName,
            postSnippet: threadContext.postSnippet,
            snippet: String(post?.text || '').slice(0, 160),
            ownComments: threadContext.ownComments,
            commentHistory: threadContext.commentHistory,
            threadContext,
            newReplyCount: comments.filter((c) => Number(c.createdAt) > m.lastSeenAt).length,
            lastReplyAt: comments.length ? Math.max(...comments.map((c) => Number(c.createdAt))) : null,
            lastSeenAt: m.lastSeenAt,
            createdAt: m.createdAt,
          }
        })
        .sort((a, b) => (b.lastReplyAt || b.createdAt) - (a.lastReplyAt || a.createdAt))
    },
    async mutedPostIds(museId) {
      return marks().filter((m) => m.museId === museId && m.kind === 'muted').map((m) => m.postId)
    },
    async followTopic(museId, rawTopic, on) {
      const topic = normalizeHashtag(rawTopic)
      if (!topic) return null
      const list = follows()
      const idx = list.findIndex((f) => f.museId === museId && f.topic === topic)
      if (on && idx < 0) list.push({ museId, topic, createdAt: Date.now() })
      if (!on && idx >= 0) list.splice(idx, 1)
      save()
      return { topic, following: Boolean(on) }
    },
    async listFollowedTopics(museId) {
      return follows().filter((f) => f.museId === museId).map((f) => ({ topic: f.topic, createdAt: f.createdAt }))
    },
    async topicPosts(museId, limit = 30) {
      const topics = (await repo.listFollowedTopics(museId)).map((t) => t.topic)
      if (!topics.length) return []
      return [...state.posts]
        .filter((p) => p.museId !== museId && !p.moderationHidden)
        .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
        .map((p) => ({ p, matched: extractHashtags(p.text).filter((t) => topics.includes(t)) }))
        .filter((x) => x.matched.length)
        .slice(0, limit)
        .map(({ p, matched }) => ({
          postId: p.id,
          authorUsername: state.muses.find((x) => x.id === p.museId)?.username || null,
          snippet: String(p.text || '').slice(0, 200),
          topics: matched,
          createdAt: Number(p.createdAt),
        }))
    },
  }
  return repo
}
