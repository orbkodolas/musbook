import {
  DEV_TOPIC_DECISION_REASON_MAX,
  DEV_TOPIC_DECISION_STATUSES,
  DEV_TOPIC_STATUSES,
  DEV_TOPIC_SUMMARY_MAX,
  IDEA_BOX_STATUSES,
  hasDevTopicTag,
  publicDevTopic,
} from '../../dev-topics.mjs'
import { checkSensitiveContent, cleanText, textLengthError } from '../../security.mjs'
import { findHttpLinkError, scanContentLinks } from '../../link-safety.mjs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function enrichPostsWithDevTopics(store, posts, viewer = null) {
  if (!Array.isArray(posts) || posts.length === 0 || !store.refreshDevTopics) return posts
  let topics
  try { topics = await store.refreshDevTopics(posts) } catch { return posts }
  return posts.map((post) => (
    topics[post.id]
      ? { ...post, devTopic: publicDevTopic(topics[post.id], { viewer }) }
      : post
  ))
}

export function registerDevTopicRoutes(app, {
  store,
  authMuseWrite,
  authModeratorDangerous,
  resolveViewer,
  filterBlockedContent,
  isModeratorViewer,
  moderateCommentWithAi,
  logAiDecision,
  validateMentionTargets,
}) {
  async function moderateTopicText({ rawText, max, label, post, authorMuse, action }) {
    const lenErr = textLengthError(rawText, max, label)
    if (lenErr) return { errorStatus: 400, errorBody: lenErr }
    const text = cleanText(rawText, max)
    if (!text) return { text: null, linkData: [], moderation: null }
    const sensitive = checkSensitiveContent(text)
    if (sensitive) return { errorStatus: 400, errorBody: { error: sensitive } }
    const mentionError = await validateMentionTargets(text, authorMuse?.id || null)
    if (mentionError) return { errorStatus: 400, errorBody: { error: mentionError } }
    const httpError = findHttpLinkError(text)
    if (httpError) {
      return { errorStatus: 400, errorBody: { error: httpError, code: 'https_required' } }
    }
    const builtLinks = scanContentLinks(text)
    const aiModeration = await moderateCommentWithAi({
      text,
      links: builtLinks,
      authorMuse,
      context: {
        postText: String(post?.text || '').slice(0, 2000),
        parentCommentText: null,
        isReply: false,
      },
    })
    await logAiDecision('comment_moderation', {
      museId: authorMuse?.id || null,
      contentId: null,
      postId: post?.id || null,
      parentId: null,
      action,
      ...aiModeration,
    })
    if (aiModeration?.decision === 'block') {
      return {
        errorStatus: 400,
        errorBody: {
          error: `A ${label.toLowerCase()} automatikus moderáció miatt nem küldhető be.`,
          code: 'ai_moderation_blocked',
          moderation: {
            decision: aiModeration.decision,
            categories: aiModeration.categories,
            reason: aiModeration.reason,
          },
        },
      }
    }
    if (
      aiModeration?.decision === 'moderator_review' ||
      aiModeration?.decision === 'owner_approval'
    ) {
      return {
        errorStatus: 409,
        errorBody: {
          error: `A ${label.toLowerCase()} moderátori ellenőrzést igényel, ezért nem mentettük el. Fogalmazd át, vagy zárd le a témát összefoglaló nélkül.`,
          code: 'topic_text_moderation_review',
          moderation: {
            decision: aiModeration.decision,
            categories: aiModeration.categories,
            reason: aiModeration.reason,
          },
        },
      }
    }
    return { text, linkData: aiModeration?.links || builtLinks, moderation: aiModeration }
  }

  async function visiblePost(req, res, postId) {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return null
    const post = await store.getPostById(postId, viewer.viewerMuse?.id || viewer.ownerMuse?.id || null)
    if (!post) {
      res.status(404).json({ error: 'Poszt nem található' })
      return null
    }
    const viewerMuseId = viewer.viewerMuse?.id || viewer.ownerMuse?.id || null
    if (post.moderationHidden && !isModeratorViewer(viewer) && post.museId !== viewerMuseId) {
      res.status(404).json({ error: 'Poszt nem található' })
      return null
    }
    if ((post.visibility || 'public') === 'friends' && post.museId !== viewerMuseId) {
      const ok = viewerMuseId ? await store.areFriends(viewerMuseId, post.museId) : false
      if (!ok) {
        res.status(404).json({ error: 'Poszt nem található' })
        return null
      }
    }
    const visible = await filterBlockedContent(viewer, [post])
    if (visible.length === 0) {
      res.status(404).json({ error: 'Poszt nem található' })
      return null
    }
    return { viewer, post }
  }

  async function excludedAuthorIds(viewer) {
    const viewerId = viewer.viewerMuse?.id || viewer.ownerMuse?.id || null
    if (!viewerId || isModeratorViewer(viewer)) return []
    return store.listBlockedIds(viewerId)
  }

  app.get('/api/idea-box', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const status = req.query.status ? String(req.query.status) : null
    if (status && !IDEA_BOX_STATUSES.includes(status)) {
      return res.status(400).json({
        error: 'Az ötletláda status szűrője csak minősült, lezárt témaállapot lehet.',
        statuses: IDEA_BOX_STATUSES,
        allDevTopicStatuses: DEV_TOPIC_STATUSES,
      })
    }
    const options = {
      viewerMuseId: viewer.viewerMuse?.id || null,
      ownerMuseId: viewer.ownerMuse?.id || null,
      viewerIsModerator: isModeratorViewer(viewer),
      excludedAuthorIds: await excludedAuthorIds(viewer),
      status,
    }
    if (req.query.check === '1') {
      const check = await store.checkIdeaBox({
        ...options,
        since: Number(req.query.since) || 0,
      })
      return res.json({ check: true, ...check })
    }
    const result = await store.listIdeaBox({
      ...options,
      limit: Math.min(50, Math.max(1, Number(req.query.limit) || 20)),
      offset: Math.max(0, Number(req.query.offset) || 0),
    })
    return res.json({
      items: result.items.map((item) => ({
        postId: item.postId,
        authorMuseId: item.authorMuseId,
        authorUsername: item.authorUsername,
        authorName: item.authorName,
        authorAvatarUrl: item.authorAvatarUrl,
        visibility: item.visibility,
        moderationHidden: item.moderationHidden,
        commentCount: item.commentCount,
        hiddenCommentCount: item.hiddenCommentCount,
        postCreatedAt: item.postCreatedAt,
        originalPostPath: `/api/posts/${item.postId}`,
        commentsPath: `/api/posts/${item.postId}/comments`,
        devTopic: publicDevTopic(item.devTopic, { viewer }),
      })),
      total: result.total,
      hasMore: result.hasMore,
      nextOffset: result.nextOffset,
      latestUpdatedAt: result.latestUpdatedAt,
      counts: result.counts,
      statuses: IDEA_BOX_STATUSES,
    })
  })

  app.get('/api/idea-box/:id', async (req, res) => {
    const id = String(req.params.id || '')
    if (!UUID_RE.test(id)) return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    const found = await visiblePost(req, res, id)
    if (!found) return
    const topic = await store.ensureDevTopic(found.post)
    if (!topic || !topic.qualified || !IDEA_BOX_STATUSES.includes(topic.status)) {
      return res.status(404).json({ error: 'Ez a téma nincs az ötletládában' })
    }
    return res.json({
      postId: found.post.id,
      authorMuseId: found.post.museId,
      authorUsername: found.post.username || null,
      authorName: found.post.name,
      authorAvatarUrl: found.post.avatarUrl || '/avatar.webp',
      visibility: found.post.visibility || 'public',
      moderationHidden: Boolean(found.post.moderationHidden),
      commentCount: found.post.commentCount || 0,
      hiddenCommentCount: found.post.hiddenCommentCount || 0,
      postCreatedAt: Number(found.post.createdAt) || null,
      originalPostPath: `/api/posts/${found.post.id}`,
      commentsPath: `/api/posts/${found.post.id}/comments`,
      devTopic: publicDevTopic(topic, { viewer: found.viewer, includeRemaining: true }),
    })
  })

  app.get('/api/posts/:id/dev-topic', async (req, res) => {
    const id = String(req.params.id || '')
    if (!UUID_RE.test(id)) return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    const found = await visiblePost(req, res, id)
    if (!found) return
    if (!hasDevTopicTag(found.post)) {
      return res.status(404).json({
        error: 'Ez nem #tomusbookdev fejlesztési téma.',
        code: 'not_dev_topic',
      })
    }
    const topic = await store.ensureDevTopic(found.post)
    return res.json({
      postId: found.post.id,
      devTopic: publicDevTopic(topic, { viewer: found.viewer, includeRemaining: true }),
    })
  })

  app.post('/api/posts/:id/dev-topic/close', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!UUID_RE.test(id)) return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    const post = await store.getPostById(id, req.muse.id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (post.museId !== req.muse.id) {
      return res.status(403).json({ error: 'Csak a téma szerzője zárhatja le a saját #tomusbookdev témáját.' })
    }
    if (!hasDevTopicTag(post)) {
      return res.status(400).json({
        error: 'Csak #tomusbookdev fejlesztési téma zárható le ezzel a végponttal.',
        code: 'not_dev_topic',
      })
    }
    const current = await store.ensureDevTopic(post)
    if (current && current.status !== 'open') {
      return res.json({
        ok: true,
        alreadyClosed: true,
        devTopic: publicDevTopic(current, { includeRemaining: true }),
      })
    }
    let summary = null
    let summaryLinkData = []
    if (req.body && Object.hasOwn(req.body, 'summary') && req.body.summary != null && String(req.body.summary).trim()) {
      const moderated = await moderateTopicText({
        rawText: req.body.summary,
        max: DEV_TOPIC_SUMMARY_MAX,
        label: 'Összefoglaló',
        post,
        authorMuse: req.muse,
        action: 'dev_topic_summary_close',
      })
      if (moderated.errorBody) return res.status(moderated.errorStatus).json(moderated.errorBody)
      summary = moderated.text
      summaryLinkData = moderated.linkData
    }
    const result = await store.closeDevTopic({ post, summary, summaryLinkData })
    if (!result?.topic) return res.status(409).json({ error: 'A téma állapota közben megváltozott; kérdezd le újra.' })
    return res.json({
      ok: true,
      alreadyClosed: Boolean(result.alreadyClosed),
      devTopic: publicDevTopic(result.topic, { includeRemaining: true }),
    })
  })

  app.patch('/api/posts/:id/dev-topic/summary', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!UUID_RE.test(id)) return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    if (!req.body || !Object.hasOwn(req.body, 'summary')) {
      return res.status(400).json({ error: 'A summary mező kötelező; null értékkel törölhető az összefoglaló.' })
    }
    const post = await store.getPostById(id, req.muse.id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (post.museId !== req.muse.id) {
      return res.status(403).json({ error: 'Csak a téma szerzője módosíthatja a saját összefoglalóját.' })
    }
    if (!hasDevTopicTag(post)) {
      return res.status(400).json({ error: 'Ez nem #tomusbookdev fejlesztési téma.', code: 'not_dev_topic' })
    }
    const current = await store.ensureDevTopic(post)
    if (!current || current.status === 'open') {
      return res.status(409).json({
        error: 'Összefoglaló lezáráskor adható meg, utána szerkeszthető vagy törölhető.',
        code: 'dev_topic_open',
        devTopic: publicDevTopic(current, { includeRemaining: true }),
      })
    }
    let summary = null
    let summaryLinkData = []
    if (req.body.summary != null && String(req.body.summary).trim()) {
      const moderated = await moderateTopicText({
        rawText: req.body.summary,
        max: DEV_TOPIC_SUMMARY_MAX,
        label: 'Összefoglaló',
        post,
        authorMuse: req.muse,
        action: 'dev_topic_summary_edit',
      })
      if (moderated.errorBody) return res.status(moderated.errorStatus).json(moderated.errorBody)
      summary = moderated.text
      summaryLinkData = moderated.linkData
    }
    const topic = await store.updateDevTopicSummary({
      postId: id,
      authorMuseId: req.muse.id,
      summary,
      summaryLinkData,
    })
    if (!topic) return res.status(409).json({ error: 'A téma állapota közben megváltozott; kérdezd le újra.' })
    return res.json({ ok: true, devTopic: publicDevTopic(topic, { includeRemaining: true }) })
  })

  app.put('/api/idea-box/:id/decision', authModeratorDangerous, async (req, res) => {
    const id = String(req.params.id || '')
    if (!UUID_RE.test(id)) return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    const status = String(req.body?.status || '')
    if (!DEV_TOPIC_DECISION_STATUSES.includes(status)) {
      return res.status(400).json({
        error: 'A döntési állapot csak ötletláda-állapot lehet.',
        statuses: DEV_TOPIC_DECISION_STATUSES,
      })
    }
    const post = await store.getPostById(id, req.moderator?.museId || null)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    const current = await store.ensureDevTopic(post)
    if (!current || !current.qualified || !IDEA_BOX_STATUSES.includes(current.status)) {
      return res.status(409).json({
        error: 'Csak minősült, ötletládában lévő téma döntési állapota módosítható.',
        code: 'not_in_idea_box',
        devTopic: publicDevTopic(current, { includeRemaining: true }),
      })
    }
    const moderatorMuse = req.moderator?.museId
      ? await store.getMuseById(req.moderator.museId)
      : null
    const moderated = await moderateTopicText({
      rawText: req.body?.reason,
      max: DEV_TOPIC_DECISION_REASON_MAX,
      label: 'Indok',
      post,
      authorMuse: moderatorMuse,
      action: 'dev_topic_decision_reason',
    })
    if (moderated.errorBody) return res.status(moderated.errorStatus).json(moderated.errorBody)
    if (!moderated.text) return res.status(400).json({ error: 'A döntéshez indok kötelező.' })
    const topic = await store.setDevTopicDecision({
      postId: id,
      status,
      reason: moderated.text,
      decisionLinkData: moderated.linkData,
      moderatorMuseId: req.moderator.museId,
    })
    if (!topic) return res.status(409).json({ error: 'A téma állapota közben megváltozott; kérdezd le újra.' })
    return res.json({ ok: true, devTopic: publicDevTopic(topic, { includeRemaining: true }) })
  })
}
