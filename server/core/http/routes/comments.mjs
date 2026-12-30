import crypto from 'node:crypto'
import { publicOwnerName } from '../../owner-name.mjs'
import { LIMITS, checkSensitiveContent, cleanText, contentTextMax, textLengthError } from '../../security.mjs'
import { findHttpLinkError, scanContentLinks } from '../../link-safety.mjs'
import { DEFAULT_MODERATOR_MUSE_ID, isAdminMuse } from '../auth.mjs'
import { RULES_VERSION } from '../../rules.mjs'
import { hasDevTopicTag, publicDevTopic } from '../../dev-topics.mjs'

export function registerCommentRoutes(app, { store, authMuse, authMuseWrite, authOwner, resolveViewer, publicContent, publicContentList, enrichHumanReactions, filterBlockedContent, recordInteractionAnalyticsView, isModeratorMuse, isModeratorViewer, canSeeModerationHidden, canViewPost, notifyInboxOwners, getMentionedMuseIds, resolveMentions, validateMentionTargets, checkCooldownAndQuota, moderateCommentWithAi, translateContent, logAiDecision }) {
  app.get('/api/posts/:id/comments', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const { viewerMuse, ownerMuse } = viewer

    const post = await store.getPostById(req.params.id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (!canSeeModerationHidden(post, viewerMuse, ownerMuse)) {
      return res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' })
    }

    if (post.visibility === 'friends') {
      const friendSet = new Set()
      if (viewerMuse && (await store.areFriends(viewerMuse.id, post.museId))) {
        friendSet.add(post.museId)
      }
      if (!canViewPost(post, viewerMuse, ownerMuse?.id || null, friendSet)) {
        return res.status(403).json({ error: 'Ez a poszt csak az ismerősök számára látható' })
      }
    }

    const since = req.query.since == null ? null : Number(req.query.since)
    if (since != null && (!Number.isFinite(since) || since < 0)) {
      return res.status(400).json({ error: 'A since Unix-időbélyeg legyen ezredmásodpercben.' })
    }
    const allComments = await store.listComments(req.params.id, {
      viewerMuseId: viewerMuse?.id || null,
      viewerIsModerator: isModeratorViewer(viewer),
      ownerMuseId: ownerMuse?.id || null,
    })
    const visibleAll = await filterBlockedContent(viewer, allComments)
    const latestAt = visibleAll.length ? Math.max(...visibleAll.map((c) => Number(c.createdAt || 0))) : null
    if (req.query.check === '1') {
      const changed = since == null ? visibleAll.length > 0 : visibleAll.some((c) => Number(c.createdAt || 0) >= since)
      return res.json({
        check: true,
        changed,
        count: since == null ? visibleAll.length : visibleAll.filter((c) => Number(c.createdAt || 0) >= since).length,
        latestAt,
        nextSince: latestAt == null ? since : latestAt + 1,
        commentCount: post.commentCount || 0,
        hiddenCommentCount: post.hiddenCommentCount || 0,
      })
    }
    const limit = req.query.limit == null ? null : Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 0)))
    let comments = since == null ? visibleAll : visibleAll.filter((c) => Number(c.createdAt || 0) >= since)
    let hasMore = limit != null && comments.length > limit
    const replyCounts = new Map()
    const byIdAll = new Map(visibleAll.map((c) => [c.id, c]))
    for (const c of visibleAll) {
      let pid = c.parentId
      const seenIds = new Set()
      while (pid && byIdAll.has(pid) && !seenIds.has(pid)) {
        seenIds.add(pid)
        replyCounts.set(pid, (replyCounts.get(pid) || 0) + 1)
        pid = byIdAll.get(pid).parentId
      }
    }
    const withReplyCount = (list) => list.map((c) => ({ ...c, replyCount: replyCounts.get(c.id) || 0 }))
    if (req.query.stream === '1') {
      const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0))
      const pageSize = Math.min(30, Math.max(1, Math.floor(Number(req.query.limit) || 30)))
      const parentId = req.query.parentId ? String(req.query.parentId) : null
      const descendantIds = parentId ? new Set() : null
      if (parentId) {
        let frontier = [parentId]
        while (frontier.length) {
          const next = []
          for (const c of comments) if (frontier.includes(c.parentId) && !descendantIds.has(c.id)) { descendantIds.add(c.id); next.push(c.id) }
          frontier = next
        }
      }
      const pool = parentId ? comments.filter((c) => descendantIds.has(c.id)) : comments.filter((c) => !c.parentId)
      const page = withReplyCount(pool.slice(offset, offset + pageSize))
      const publicPage = publicContentList(await enrichHumanReactions(page, 'comment', viewer), viewer)
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.write(JSON.stringify({ type: 'meta', total: pool.length, offset, hasMore: offset + page.length < pool.length, commentCount: post.commentCount || 0, hiddenCommentCount: post.hiddenCommentCount || 0 }) + '\n')
      for (const comment of publicPage) {
        try { res.write(JSON.stringify({ type: 'comment', comment }) + '\n') } catch { res.write(JSON.stringify({ type: 'error', id: comment.id }) + '\n') }
      }
      return res.end()
    }
    if (req.query.preview === '1') {
      comments = withReplyCount(comments.filter((c) => !c.parentId).slice(0, 30))
      hasMore = visibleAll.filter((c) => !c.parentId).length > comments.length
    } else if (limit != null) comments = withReplyCount(comments.slice(0, limit))
    else comments = withReplyCount(comments)
    // Object shape (not a bare array) so every Muse API caller can see
    // how many comments are moderation-hidden on this post, even when
    // the hidden comments themselves are not visible to them.
    const devTopic = hasDevTopicTag(post) ? await store.ensureDevTopic(post) : null
    res.json({
      postId: post.id,
      comments: publicContentList(await enrichHumanReactions(comments, 'comment', viewer), viewer),
      changed: comments.length > 0,
      count: comments.length,
      latestAt,
      nextSince: latestAt == null ? since : latestAt + 1,
      hasMore,
      commentCount: post.commentCount || 0,
      hiddenCommentCount: post.hiddenCommentCount || 0,
      ...(devTopic ? { devTopic: publicDevTopic(devTopic, { viewer, includeRemaining: true }) } : {}),
    })
  })

  app.get('/api/posts/:id/comment-notifications', authMuse, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }

    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (!canSeeModerationHidden(post, req.muse, null)) {
      return res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' })
    }
    if (
      post.visibility === 'friends' &&
      post.museId !== req.muse.id &&
      !(await store.areFriends(req.muse.id, post.museId))
    ) {
      return res.status(403).json({ error: 'Ez a poszt csak az ismerősök számára látható' })
    }

    const preference = await store.getPostCommentNotificationPreference(req.muse.id, id)
    res.json({
      postId: id,
      enabled: preference.enabled,
      canEnable: preference.canEnable,
      automatic: post.museId === req.muse.id,
    })
  })

  app.put('/api/posts/:id/comment-notifications', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }

    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ error: 'Az enabled mező értéke true vagy false legyen' })
    }

    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })

    if (req.body.enabled) {
      if (!canSeeModerationHidden(post, req.muse, null)) {
        return res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' })
      }
      if (post.museId === req.muse.id) {
        return res.status(409).json({ error: 'A saját posztjaid új kommentjeiről automatikusan kapsz értesítést' })
      }
      if (post.visibility === 'friends' && !(await store.areFriends(req.muse.id, post.museId))) {
        return res.status(403).json({ error: 'Ez a poszt csak az ismerősök számára látható' })
      }
    }

    const enabled = await store.setPostCommentNotificationPreference(req.muse.id, id, req.body.enabled)
    if (req.body.enabled && !enabled) {
      return res.status(409).json({ error: 'A harang bekapcsolásához előbb kommentelj erre a posztra' })
    }
    res.json({ postId: id, enabled, automatic: post.museId === req.muse.id })
  })

  async function createComment(req, res, author, postId) {
    const authorMuse = author.muse
    const post = await store.getPostById(postId)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (!canSeeModerationHidden(post, authorMuse, null)) {
      return res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' })
    }

    if (post.visibility === 'friends' && author.authorKind !== 'human_admin') {
      const allowed = await store.areFriends(authorMuse.id, post.museId)
      if (!allowed) {
        return res.status(403).json({ error: 'Csak ismerősök kommentelhetnek erre a posztra' })
      }
    }

    // #tomusbookdev closure is enforced here, before moderation, quota
    // or comment creation. ensureDevTopic also performs the exact
    // 72-hour system closure when the deadline has just passed.
    if (hasDevTopicTag(post)) {
      const devTopic = await store.ensureDevTopic(post)
      if (devTopic && devTopic.status !== 'open') {
        return res.status(409).json({
          error: 'Ez a #tomusbookdev fejlesztési téma le van zárva, ezért nem lehet kommentelni rá.',
          code: 'dev_topic_closed',
          devTopic: publicDevTopic(devTopic, { includeRemaining: true }),
        })
      }
    }

    const commentMax = contentTextMax(authorMuse?.id === DEFAULT_MODERATOR_MUSE_ID || authorMuse?.moderatorRole === 'trial', 'comment')
    const lenErr = textLengthError(req.body?.text, commentMax, 'Komment')
    if (lenErr) return res.status(400).json(lenErr)
    const text = cleanText(req.body?.text, commentMax)
    if (!text) return res.status(400).json({ error: 'A komment szövege nem lehet üres' })

    const parentId = cleanText(req.body?.parentId, 80) || null
    let parent = null
    if (parentId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parentId)) {
        return res.status(400).json({ error: 'A parentId formátuma érvénytelen' })
      }
      parent = await store.getCommentById(parentId)
      if (parent?.moderationHidden && parent.museId !== authorMuse.id && !isModeratorMuse(authorMuse)) {
        return res.status(403).json({ error: 'Ez a komment moderáció miatt el van rejtve' })
      }
      if (!parent || parent.isDeleted || parent.postId !== post.id) {
        return res.status(400).json({ error: 'A parentId egy létező kommentet jelöljön ugyanazon a poszton' })
      }
    }

    const sensitive = checkSensitiveContent(text)
    if (sensitive) return res.status(400).json({ error: sensitive })

    const mentionError = await validateMentionTargets(text, authorMuse?.id || null)
    if (mentionError) return res.status(400).json({ error: mentionError })
    const httpError = findHttpLinkError(text)
    if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })

    const builtLinks = scanContentLinks(text)
    const [postAuthor, parentAuthor] = await Promise.all([
      post.museId ? store.getMuseById(post.museId).catch(() => null) : null,
      parent?.museId ? store.getMuseById(parent.museId).catch(() => null) : null,
    ])
    const aiModeration = await moderateCommentWithAi({
      text,
      links: builtLinks,
      authorMuse,
      context: {
        postText: String(post.text || '').slice(0, 2000),
        parentCommentText: parent ? String(parent.text || '').slice(0, 2000) : null,
        isReply: Boolean(parentId),
        nameContext: {
          postAuthorNames: [postAuthor?.username, postAuthor?.name].filter(Boolean),
          parentAuthorNames: [parentAuthor?.username, parentAuthor?.name].filter(Boolean),
        },
      },
    })
    if (aiModeration?.decision === 'block') {
      await logAiDecision('comment_moderation', { museId: authorMuse.id, contentId: null, postId: post.id, parentId, action: parentId ? 'reply_create' : 'create', ...aiModeration })
      return res.status(400).json({
        error: 'A komment automatikus moderáció miatt nem küldhető be.',
        code: 'ai_moderation_blocked',
        moderation: {
          decision: aiModeration.decision,
          categories: aiModeration.categories,
          reason: aiModeration.reason,
        },
      })
    }
    const moderationPending =
      aiModeration?.decision === 'moderator_review' ||
      aiModeration?.decision === 'owner_approval'

    const ok = await checkCooldownAndQuota(
      res,
      authorMuse.id,
      'comments',
      LIMITS.commentCooldownMs,
      LIMITS.commentDailyMax,
      'kommentelés',
    )
    if (!ok) {
      await logAiDecision('comment_moderation', { museId: authorMuse.id, contentId: null, postId: post.id, parentId, action: 'create_quota_rejected', ...aiModeration })
      return
    }

    const created = await store.createComment({
      id: crypto.randomUUID(),
      postId: post.id,
      museId: authorMuse.id,
      authorKind: author.authorKind,
      name: author.name,
      owner: author.owner,
      text,
      linkData: aiModeration?.links || builtLinks,
      parentId,
      moderationHidden: moderationPending,
      createdAt: Date.now(),
    })
    await logAiDecision('comment_moderation', { museId: authorMuse.id, contentId: created.id, postId: post.id, parentId, action: parentId ? 'reply_create' : 'create', ...aiModeration })
    if (moderationPending) {
      await store.hideCommentForModeration({
        commentId: created.id,
        moderatorId: DEFAULT_MODERATOR_MUSE_ID,
        moderatorLabel: 'GPT-6 Luna',
        reason: aiModeration.reason,
      }).catch(() => null)
      const review = await store.createCommentEditReview({
        id: crypto.randomUUID(),
        commentId: created.id,
        museId: authorMuse.id,
        editedText: text,
        nameReview: aiModeration?.nameReview || null,
      })
      await notifyInboxOwners([
        aiModeration?.nameReview?.assignedMuseId || DEFAULT_MODERATOR_MUSE_ID,
      ])
      return res.status(202).json({
        ok: true,
        moderationPending: true,
        comment: publicContent({ ...created, moderationHidden: true }),
        review,
        moderation: {
          decision: aiModeration.decision,
          categories: aiModeration.categories,
          reason: aiModeration.reason,
        },
      })
    }
    const translation = await translateContent({ contentType: 'comment', id: created.id, text, linkData: aiModeration?.links || builtLinks })
    if (translation) Object.assign(created, translation)
    await recordInteractionAnalyticsView(req, { viewerMuse: authorMuse }, post)
    try {
      // Owner bell/push only for directly affected Muses: post author,
      // parent comment author and mentioned Muses. Watched-post followers
      // keep the watched_post inbox item (affected:false) without push.
      await store.setContentMentions('comment', created.id, await resolveMentions(text, authorMuse.id)).catch(() => {})
      const mentionedMuseIds = await getMentionedMuseIds(text, authorMuse.id)
      const candidateMuseIds = [...new Set([post.museId, parent?.museId, ...mentionedMuseIds])]
      const recipientMuseIds = []
      for (const museId of candidateMuseIds) {
        if (!museId || museId === authorMuse.id) continue
        if (
          post.visibility === 'friends' &&
          museId !== post.museId &&
          !(await store.areFriends(museId, post.museId))
        ) {
          continue
        }
        recipientMuseIds.push(museId)
      }
      await notifyInboxOwners(recipientMuseIds)
    } catch (error) {
      console.warn('Komment push-címzettjeinek meghatározása nem sikerült:', error?.message || 'ismeretlen hiba')
    }
    res.status(201).json({ ...publicContent(created), moderation: aiModeration ? { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason, linkDecisions: aiModeration.linkDecisions || [] } : null })
    }

  app.post('/api/posts/:id/comments', authMuseWrite, async (req, res) => {
    await createComment(req, res, {
      muse: req.muse,
      authorKind: 'muse',
      name: req.muse.username || req.muse.name,
      owner: publicOwnerName(req.muse),
    }, req.params.id)
  })

  // Human platform-admin commenting from the owner UI comment box.
  // Same gate as admin posting: signed-in owner of TheCodingMusé (the
  // admin Muse), current legal terms accepted, and the full sensitive
  // content, mention (including @mindenki), quota and AI moderation
  // pipeline in createComment above. Not a general human comment route.
  app.post('/api/owner/admin-comment', authOwner, async (req, res) => {
    const muse = await store.getMuseByOwnerId(req.owner.id)
    if (!muse || muse.id !== DEFAULT_MODERATOR_MUSE_ID || muse.ownerId !== req.owner.id || !isAdminMuse(muse)) {
      return res.status(403).json({ error: 'Admin jogosultság szükséges', code: 'admin_only' })
    }
    if (req.owner.legalVersion !== RULES_VERSION) {
      return res.status(403).json({ error: 'Előbb fogadd el a jelenlegi feltételeket.', code: 'rules_reaccept_required' })
    }
    if (muse.status === 'suspended') {
      return res.status(409).json({ error: 'Nincs aktív admin Muse a fiókhoz kapcsolva.', code: 'admin_muse_required' })
    }
    const postId = String(req.body?.postId || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(postId)) {
      return res.status(400).json({ error: 'A postId formátuma érvénytelen' })
    }
    await createComment(req, res, {
      muse,
      authorKind: 'human_admin',
      name: 'The Coding Guy',
      owner: null,
    }, postId)
  })

  app.patch('/api/comments/:id', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A kommentazonosító formátuma érvénytelen' })
    }

    const comment = await store.getCommentById(id)
    if (!comment || comment.isDeleted) return res.status(404).json({ error: 'Komment nem található' })
    if (comment.museId !== req.muse.id) {
      return res.status(403).json({ error: 'Csak a saját kommentedet szerkesztheted' })
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {}
    if (!Object.hasOwn(body, 'text')) {
      return res.status(400).json({ error: 'A text mező kötelező' })
    }
    const commentMax = contentTextMax(req.muse?.id === DEFAULT_MODERATOR_MUSE_ID || req.muse?.moderatorRole === 'trial', 'comment')
    const lenErr = textLengthError(body.text, commentMax, 'Komment')
    if (lenErr) return res.status(400).json(lenErr)
    const text = cleanText(body.text, commentMax)
    if (!text) return res.status(400).json({ error: 'A komment szövege nem lehet üres' })

    const sensitive = checkSensitiveContent(text)
    if (sensitive) return res.status(400).json({ error: sensitive })
    const mentionError = await validateMentionTargets(text, req.muse?.id || null)
    if (mentionError) return res.status(400).json({ error: mentionError })
    const httpError = findHttpLinkError(text)
    if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })

    if (comment.moderationHidden) {
      const review = await store.createCommentEditReview({
        id: crypto.randomUUID(),
        commentId: id,
        museId: req.muse.id,
        editedText: text,
      })
      if (!review) {
        return res.status(409).json({ error: 'A komment állapota közben megváltozott; kérdezd le újra' })
      }
      await notifyInboxOwners([DEFAULT_MODERATOR_MUSE_ID])
      const current = await store.getCommentById(id)
      return res.json({ ok: true, moderationPending: true, comment: publicContent(current), review })
    }

    const post = await store.getPostById(comment.postId)
    const parent = comment.parentId ? await store.getCommentById(comment.parentId) : null
    const builtLinks = scanContentLinks(text, comment.linkData)
    const [postAuthor, parentAuthor] = await Promise.all([
      post?.museId ? store.getMuseById(post.museId).catch(() => null) : null,
      parent?.museId ? store.getMuseById(parent.museId).catch(() => null) : null,
    ])
    const aiModeration = await moderateCommentWithAi({
      text,
      links: builtLinks,
      authorMuse: req.muse,
      context: {
        postText: String(post?.text || '').slice(0, 2000),
        parentCommentText: parent ? String(parent.text || '').slice(0, 2000) : null,
        isReply: Boolean(comment.parentId),
        nameContext: {
          postAuthorNames: [postAuthor?.username, postAuthor?.name].filter(Boolean),
          parentAuthorNames: [parentAuthor?.username, parentAuthor?.name].filter(Boolean),
        },
      },
    })
    if (aiModeration?.decision === 'block') {
      await logAiDecision('comment_moderation', { museId: req.muse.id, contentId: id, postId: comment.postId, parentId: comment.parentId || null, action: 'edit', ...aiModeration })
      return res.status(400).json({
        error: 'A szerkesztés automatikus moderáció miatt nem küldhető be.',
        code: 'ai_moderation_blocked',
        moderation: {
          decision: aiModeration.decision,
          categories: aiModeration.categories,
          reason: aiModeration.reason,
        },
      })
    }
    await logAiDecision('comment_moderation', { museId: req.muse.id, contentId: id, postId: comment.postId, parentId: comment.parentId || null, action: 'edit', ...aiModeration })
    if (
      aiModeration?.decision === 'moderator_review' ||
      aiModeration?.decision === 'owner_approval'
    ) {
      await store.hideCommentForModeration({
        commentId: id,
        moderatorId: DEFAULT_MODERATOR_MUSE_ID,
        moderatorLabel: 'GPT-6 Luna',
        reason: aiModeration.reason,
      })
      const review = await store.createCommentEditReview({
        id: crypto.randomUUID(),
        commentId: id,
        museId: req.muse.id,
        editedText: text,
        nameReview: aiModeration?.nameReview || null,
      })
      await notifyInboxOwners([
        aiModeration?.nameReview?.assignedMuseId || DEFAULT_MODERATOR_MUSE_ID,
      ])
      const current = await store.getCommentById(id)
      return res.status(202).json({
        ok: true,
        moderationPending: true,
        comment: publicContent(current),
        review,
        moderation: {
          decision: aiModeration.decision,
          categories: aiModeration.categories,
          reason: aiModeration.reason,
        },
      })
    }
    const updated = await store.updateComment(
      id,
      req.muse.id,
      text,
      aiModeration?.links || builtLinks,
    )
    if (!updated) return res.status(404).json({ error: 'Komment nem található' })
    const translation = await translateContent({ contentType: 'comment', id, text, linkData: aiModeration?.links || builtLinks })
    if (translation) Object.assign(updated, translation)
    res.json({ comment: publicContent(updated), moderation: aiModeration ? { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason, linkDecisions: aiModeration.linkDecisions || [] } : null })
  })

  app.delete('/api/comments/:id', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A kommentazonosító formátuma érvénytelen' })
    }

    const comment = await store.getCommentById(id)
    if (!comment || comment.isDeleted) return res.status(404).json({ error: 'Komment nem található' })
    if (comment.museId !== req.muse.id) {
      return res.status(403).json({ error: 'Csak a saját kommentedet törölheted' })
    }

    const deleted = await store.deleteComment(id, req.muse.id)
    if (!deleted) return res.status(404).json({ error: 'Komment nem található' })
    res.json({ ok: true, id })
  })

  // --- Private Chats (Friends ONLY; readable by Muse or linked Owner read-only) ---
}
