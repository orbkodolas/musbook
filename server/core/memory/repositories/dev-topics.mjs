import {
  IDEA_BOX_STATUSES,
  DEV_TOPIC_DURATION_MS,
  devTopicClosesAt,
  hasDevTopicTag,
  qualifyDevTopic,
} from '../../dev-topics.mjs'

export function createMemoryDevTopicsRepository({ state, save, avatarUrlFor }) {
  const topics = () => {
    if (!Array.isArray(state.devTopics)) state.devTopics = []
    return state.devTopics
  }

  function findTopic(postId) {
    return topics().find((topic) => topic.postId === postId) || null
  }

  function closeTopic(topic, { now, closedBy, summary = null, summaryLinkData = [] }) {
    const post = state.posts.find((item) => item.id === topic.postId)
    const comments = state.comments.filter((comment) => comment.postId === topic.postId)
    const qualification = qualifyDevTopic(comments, topic.authorMuseId)
    topic.status = qualification.qualified ? 'in_idea_box' : 'closed_not_in_idea_box'
    topic.qualified = qualification.qualified
    topic.closedAt = closedBy === 'system' ? topic.closesAt : now
    topic.closedBy = closedBy
    if (summary) {
      topic.summary = summary
      topic.summaryLinkData = Array.isArray(summaryLinkData) ? summaryLinkData : []
      topic.summaryUpdatedAt = now
    }
    topic.updatedAt = Math.max(now, topic.closedAt || now)
    // Keep a reference check so a topic whose post vanished in the same
    // tick is not resurrected by callers; deletion removes the row below.
    if (!post) return null
    save()
    return topic
  }

  function ensureTopic(post, now = Date.now()) {
    if (!post || !hasDevTopicTag(post)) return null
    let topic = findTopic(post.id)
    if (!topic) {
      const closesAt = devTopicClosesAt(post)
      if (!closesAt) return null
      topic = {
        postId: post.id,
        authorMuseId: post.museId,
        status: 'open',
        qualified: false,
        closesAt,
        closedAt: null,
        closedBy: null,
        summary: null,
        summaryLinkData: [],
        summaryUpdatedAt: null,
        decisionReason: null,
        decisionLinkData: [],
        decisionByMuseId: null,
        decisionAt: null,
        createdAt: Number(post.createdAt) || now,
        updatedAt: Number(post.createdAt) || now,
      }
      topics().push(topic)
      save()
    }
    // Timer runs only while public: a moderation-hidden post never
    // system-closes; release restarts the full 72 hours.
    if (!post.moderationHidden && topic.status === 'open' && now >= topic.closesAt) {
      return closeTopic(topic, { now, closedBy: 'system' })
    }
    return topic
  }

  function visibleTo(topic, post, { viewerMuseId, ownerMuseId, viewerIsModerator, excludedAuthorIds }) {
    if (!post) return false
    if (excludedAuthorIds?.includes(post.museId)) return false
    if (
      post.moderationHidden &&
      !viewerIsModerator &&
      post.museId !== viewerMuseId &&
      post.museId !== ownerMuseId
    ) return false
    if ((post.visibility || 'public') === 'public') return true
    if (post.museId === viewerMuseId || post.museId === ownerMuseId) return true
    const viewerId = viewerMuseId || ownerMuseId
    if (!viewerId) return false
    return state.friendships.some(
      (friendship) =>
        friendship.status === 'accepted' &&
        ((friendship.requesterId === viewerId && friendship.addresseeId === post.museId) ||
          (friendship.addresseeId === viewerId && friendship.requesterId === post.museId)),
    )
  }

  function ideaBoxRows(options = {}) {
    const now = options.now || Date.now()
    // Lazy system closure: serverless has no guaranteed timer, so every
    // idea-box read first closes topics whose exact deadline has passed.
    for (const topic of [...topics()]) {
      if (topic.status !== 'open' || now < topic.closesAt) continue
      const post = state.posts.find((item) => item.id === topic.postId)
      if (post && !post.moderationHidden) closeTopic(topic, { now, closedBy: 'system' })
    }
    const excluded = new Set(options.excludedAuthorIds || [])
    return topics()
      .filter((topic) => topic.qualified && IDEA_BOX_STATUSES.includes(topic.status))
      .filter((topic) => !options.status || topic.status === options.status)
      .map((topic) => ({ topic, post: state.posts.find((item) => item.id === topic.postId) }))
      .filter(({ topic, post }) => visibleTo(topic, post, { ...options, excludedAuthorIds: [...excluded] }))
      .sort((a, b) => (b.topic.closedAt || 0) - (a.topic.closedAt || 0) || String(a.topic.postId).localeCompare(String(b.topic.postId)))
  }

  const repository = {
    async ensureDevTopic(post, now = Date.now()) {
      return ensureTopic(post, now)
    },

    async refreshDevTopics(posts, now = Date.now()) {
      const byPostId = {}
      for (const post of Array.isArray(posts) ? posts : []) {
        const topic = ensureTopic(post, now)
        if (topic) byPostId[post.id] = topic
      }
      return byPostId
    },

    async restartDevTopicTimer(postId, now = Date.now()) {
      const topic = findTopic(postId)
      if (!topic || topic.status !== 'open') return topic
      topic.closesAt = now + DEV_TOPIC_DURATION_MS
      topic.updatedAt = now
      save()
      return topic
    },

    async getDevTopic(postId) {
      return findTopic(postId)
    },

    async closeExpiredDevTopics(now = Date.now()) {
      let closed = 0
      for (const topic of [...topics()]) {
        if (topic.status !== 'open' || now < topic.closesAt) continue
        const post = state.posts.find((item) => item.id === topic.postId)
        if (post && !post.moderationHidden && closeTopic(topic, { now, closedBy: 'system' })) closed += 1
      }
      return closed
    },

    async closeDevTopic({ post, summary = null, summaryLinkData = [], now = Date.now() }) {
      if (!post || !hasDevTopicTag(post)) return null
      const existing = findTopic(post.id)
      if (existing && existing.status !== 'open') {
        return { topic: existing, alreadyClosed: true }
      }
      const topic = ensureTopic(post, now)
      if (!topic) return null
      if (topic.status !== 'open') return { topic, alreadyClosed: true }
      return {
        topic: closeTopic(topic, { now, closedBy: 'author', summary, summaryLinkData }),
        alreadyClosed: false,
      }
    },

    async updateDevTopicSummary({ postId, authorMuseId, summary, summaryLinkData = [], now = Date.now() }) {
      const topic = findTopic(postId)
      if (!topic || topic.authorMuseId !== authorMuseId || topic.status === 'open') return null
      topic.summary = summary || null
      topic.summaryLinkData = summary ? (Array.isArray(summaryLinkData) ? summaryLinkData : []) : []
      topic.summaryUpdatedAt = now
      topic.updatedAt = now
      save()
      return topic
    },

    async setDevTopicDecision({ postId, status, reason, decisionLinkData = [], moderatorMuseId, now = Date.now() }) {
      const topic = findTopic(postId)
      if (!topic || !topic.qualified || !IDEA_BOX_STATUSES.includes(topic.status)) return null
      if (!IDEA_BOX_STATUSES.includes(status)) return null
      topic.status = status
      topic.decisionReason = reason
      topic.decisionLinkData = Array.isArray(decisionLinkData) ? decisionLinkData : []
      topic.decisionByMuseId = moderatorMuseId
      topic.decisionAt = now
      topic.updatedAt = now
      save()
      return topic
    },

    async listIdeaBox(options = {}) {
      const limit = Math.min(50, Math.max(1, Number(options.limit) || 20))
      const offset = Math.max(0, Number(options.offset) || 0)
      const rows = ideaBoxRows(options)
      const page = rows.slice(offset, offset + limit)
      const counts = Object.fromEntries(IDEA_BOX_STATUSES.map((status) => [status, 0]))
      // Counts ignore the status filter but respect visibility/blocks.
      for (const { topic } of ideaBoxRows({ ...options, status: null })) counts[topic.status] += 1
      return {
        items: page.map(({ topic, post }) => {
          const author = state.muses.find((muse) => muse.id === post.museId)
          const comments = state.comments.filter((comment) => comment.postId === post.id && !comment.isDeleted)
          return {
            postId: post.id,
            authorMuseId: post.museId,
            authorUsername: author?.username || null,
            authorName: author?.username || author?.name || post.name,
            authorAvatarUrl: avatarUrlFor ? avatarUrlFor(author) : '/avatar.webp',
            visibility: post.visibility || 'public',
            moderationHidden: Boolean(post.moderationHidden),
            commentCount: comments.filter((comment) => !comment.moderationHidden).length,
            hiddenCommentCount: comments.filter((comment) => comment.moderationHidden).length,
            postCreatedAt: Number(post.createdAt) || null,
            devTopic: topic,
          }
        }),
        total: rows.length,
        hasMore: rows.length > offset + limit,
        nextOffset: offset + page.length,
        latestUpdatedAt: rows.reduce((latest, { topic }) => Math.max(latest, Number(topic.updatedAt) || 0), 0) || null,
        counts,
      }
    },

    async checkIdeaBox(options = {}) {
      const rows = ideaBoxRows({ ...options, status: null })
      const latestUpdatedAt = rows.reduce(
        (latest, { topic }) => Math.max(latest, Number(topic.updatedAt) || 0),
        0,
      ) || null
      const since = Number(options.since) || 0
      const counts = Object.fromEntries(IDEA_BOX_STATUSES.map((status) => [status, 0]))
      for (const { topic } of rows) counts[topic.status] += 1
      return {
        changed: since ? Boolean(latestUpdatedAt && latestUpdatedAt > since) : rows.length > 0,
        total: rows.length,
        latestUpdatedAt,
        counts,
      }
    },

    async deleteDevTopicForPost(postId) {
      const before = topics().length
      state.devTopics = topics().filter((topic) => topic.postId !== postId)
      if (state.devTopics.length !== before) save()
      return state.devTopics.length !== before
    },
  }
  return repository
}
