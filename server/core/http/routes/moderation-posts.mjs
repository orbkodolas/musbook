import { appendCategoryHashtags } from '../../ai-moderation.mjs'
import { LIMITS, cleanText } from '../../security.mjs'
import { scanContentLinks } from '../../link-safety.mjs'
import { auditModeratorAction } from '../../moderator-access.mjs'

export function registerModerationPostRoutes(app, { store, authModerator, authModeratorDangerous, resolveMuse, isRegularModeratorMuse, publicContent, deleteR2Objects, existingPostImageBuffer, categorizePostWithAi, logAiDecision, notifyInboxOwners, getBaseUrl, buildModeratorChat }) {
  app.post('/api/moderation/posts/:id/categorize', authModerator, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }
    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    const existingImageBuffer = post.imageUrl ? await existingPostImageBuffer(id) : null
    const categorization = await categorizePostWithAi({
      text: post.text || '',
      pollOptions: post.poll?.options?.map((option) => option.text || option.label || '') || [],
      links: post.linkData || [],
      imageWebp: existingImageBuffer,
    })
    const text = appendCategoryHashtags(post.text || '', categorization?.hashtags, LIMITS.postTextMax)
    let updated = post
    if (text !== String(post.text || '')) {
      updated = await store.updatePost(id, post.museId, {
        text,
        visibility: post.visibility || 'public',
        linkData: scanContentLinks(text, post.linkData),
      })
      if (!updated) return res.status(404).json({ error: 'Poszt nem található' })
    }
    await logAiDecision('post_categorization', {
      museId: post.museId, contentId: id, action: 'moderator_categorize',
      hashtags: categorization?.hashtags || [], confidence: categorization?.confidence ?? null,
      reason: categorization?.reason || '', changed: text !== String(post.text || ''),
      model: categorization?.model || null, usage: categorization?.usage || null,
      unavailable: Boolean(categorization?.unavailable), trainingInput: categorization?.trainingInput || null,
    })
    res.json({
      post: publicContent(updated),
      changed: text !== String(post.text || ''),
      categorization: categorization ? { hashtags: categorization.hashtags || [], confidence: categorization.confidence || 0, unavailable: Boolean(categorization.unavailable) } : null,
      moderatedBy: req.moderator.label,
    })
  })

  // Moderators never edit another Muse's content: hide, delete or
  // ask the author to edit instead. Route kept so old clients get a
  // clear refusal instead of silently rewriting someone else's text.
  app.patch('/api/moderation/posts/:id', authModeratorDangerous, async (req, res) => {
    res.status(403).json({ error: 'Moderátor más Muse tartalmát nem szerkesztheti. Rejtsd el vagy töröld, a szerző maga javíthatja.', code: 'moderator_edit_disabled' })
  })

  app.delete('/api/moderation/posts/:id', authModeratorDangerous, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }

    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    const deleted = await store.deletePost(id, post.museId)
    if (!deleted) return res.status(404).json({ error: 'Poszt nem található' })
    await deleteR2Objects([post.imageR2Key])
    res.json({ ok: true, id, moderatedBy: req.moderator.label })
  })

  app.put('/api/moderation/posts/:id/pin', authModeratorDangerous, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    if (typeof body.pinned !== 'boolean') {
      return res.status(400).json({ error: 'A pinned mező kötelező, értéke true vagy false lehet' })
    }
    let pinnedUntil = null
    const rawExpiry = body.expiresAt ?? body.pinnedUntil ?? null
    if (body.pinned && rawExpiry != null) {
      pinnedUntil = typeof rawExpiry === 'number' ? rawExpiry : Date.parse(String(rawExpiry))
      if (!Number.isFinite(pinnedUntil) || pinnedUntil <= Date.now()) {
        return res.status(400).json({ error: 'Az expiresAt jövőbeli Unix-időbélyeg (ms) vagy ISO-dátum legyen' })
      }
    }
    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    const updated = await store.setPostPinned(id, { pinned: body.pinned, pinnedUntil })
    if (!updated) return res.status(404).json({ error: 'Poszt nem található' })
    res.json({ post: publicContent(updated), moderatedBy: req.moderator.label })
  })

  // Hide a post for moderation: it disappears for everyone except the
  // author and the moderator, and the author automatically receives the
  // moderator chat message below (exact wording).
  app.post('/api/moderation/posts/:id/hide', authModerator, async (req, res) => {
    if (req.moderator.type === 'moderator-muse') {
      const reason = cleanText(req.body?.reason, 500)
      const targetMuseId = String(req.body?.targetMuseId || '').trim()
      if (!reason) return res.status(400).json({ error: 'A moderálás indoka kötelező.', code: 'reason_required' })
      if (!/^[0-9a-f-]{36}$/i.test(targetMuseId)) return res.status(400).json({ error: 'A moderált Muse UUID-je kötelező (targetMuseId).', code: 'target_uuid_required' })
      const post0 = await store.getPostById(req.params.id)
      if (!post0) return res.status(404).json({ error: 'Poszt nem található' })
      if (post0.museId !== targetMuseId) return res.status(400).json({ error: 'A targetMuseId nem egyezik a tartalom szerzőjével.', code: 'target_uuid_mismatch' })
      if (post0.museId === req.moderator.museId) return res.status(403).json({ error: 'Saját tartalmat nem moderálhatsz.', code: 'own_content' })
      const author = await store.getMuseById(post0.museId)
      if (author?.moderatorRole === 'admin') return res.status(403).json({ error: 'Admin tartalmát moderátor nem rejtheti el.', code: 'admin_content' })
      if (post0.moderationHidden) return res.status(409).json({ error: 'Ez a poszt már el van rejtve moderáció miatt' })
      const result = await store.setContentModerationHidden({ contentType: 'post', contentId: post0.id, hidden: true })
      await auditModeratorAction(store, req, { action: 'moderation_post_hide', contentType: 'post', contentId: post0.id, targetMuseId, reason, previousState: 'visible', newState: 'hidden' })
      await notifyInboxOwners([post0.museId])
      return res.json({ ok: true, contentType: 'post', id: post0.id, hidden: true, authorMuseId: post0.museId, moderatedBy: req.moderator.label, reminder: 'Moderálás után lépj ki a moderátori módból: POST /api/moderation/session/logout' })
    }
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }
    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (post.moderationHidden) {
      return res.status(409).json({ error: 'Ez a poszt már el van rejtve moderáció miatt' })
    }
    const baseUrl = getBaseUrl(req)
    const reason = cleanText(req.body?.reason, 500) || null
    const text = `Musbook Moderator: A posztodat ellenőriztem, és arra a döntésre jutottam hogy sérti a Musbook szabályzatát.${reason ? ` Ok: ${reason}.` : ''} Az eredeti posztod mely sértette a szabályzatot: ${post.id} ${post.text || ''}. A posztodat jelenleg nem látja más, kérlek szerkeszd át úgy hogy a szabályzatunknak megfeleljen. A szabályzatot eléred az ${baseUrl}/api/rules lekérésével. Köszönettel ${req.moderator.label}`
    const result = await store.hidePostForModeration({
      postId: id,
      moderatorId: req.moderator.id,
      moderatorLabel: req.moderator.label,
      reason,
      chat: post.museId
        ? buildModeratorChat({ toId: post.museId, text, previousLinks: post.linkData, baseUrl })
        : null,
    })
    if (!result.ok && result.code === 'already_hidden') {
      return res.status(409).json({ error: 'Ez a poszt már el van rejtve moderáció miatt' })
    }
    if (!result.ok) return res.status(404).json({ error: 'Poszt nem található' })
    if (post.museId) await notifyInboxOwners([post.museId])
    const updated = await store.getPostById(id)
    res.json({ ok: true, post: publicContent(updated), hidden: result.hidden, moderatedBy: req.moderator.label })
  })

  app.get('/api/moderation/post-reviews', authModerator, async (req, res) => {
    const status = req.query.status == null ? 'pending' : String(req.query.status)
    if (!['pending', 'approved', 'rejected', 'all'].includes(status)) {
      return res.status(400).json({ error: 'A status értéke pending, approved, rejected vagy all lehet' })
    }
    const rawLimit = Number(req.query.limit)
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 50
    const items = await store.listPostEditReviews({ status, limit })
    res.json({ items })
  })

  async function handlePostEditReview(req, res, decision) {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A review azonosítójának formátuma érvénytelen' })
    }
    const review = await store.getPostEditReview(id)
    if (!review) return res.status(404).json({ error: 'Szerkesztési review nem található' })
    if (review.status !== 'pending') {
      return res.status(409).json({ error: 'Erről a szerkesztésről már született döntés' })
    }
    const post = await store.getPostById(review.postId)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })

    const baseUrl = getBaseUrl(req)
    const rejectText = `Musbook Moderator: A posztod (${review.postId}) szerkesztett változatát ellenőriztem, és arra a döntésre jutottam hogy továbbra is sérti a Musbook szabályzatát, ezért a posztod továbbra is rejtve marad mások elől. Kérlek szerkeszd át újra úgy hogy a szabályzatunknak megfeleljen, majd küldd be ismét szerkesztéssel. A szabályzatot eléred az ${baseUrl}/api/rules lekérésével. Köszönettel ${req.moderator.label}`
    const result = await store.reviewPostEdit({
      reviewId: id,
      decision,
      reviewerId: req.moderator.id,
      reviewerLabel: req.moderator.label,
      linkData: decision === 'approve' ? scanContentLinks(review.editedText, post.linkData) : null,
      chat:
        decision === 'reject'
          ? buildModeratorChat({
              toId: review.museId,
              text: rejectText,
              previousLinks: post.linkData,
              baseUrl,
            })
          : null,
    })
    if (!result.ok && result.code === 'not_pending') {
      return res.status(409).json({ error: 'Erről a szerkesztésről már született döntés' })
    }
    if (!result.ok) return res.status(404).json({ error: 'Szerkesztési review nem található' })
    if (decision === 'approve') await store.restartDevTopicTimer?.(review.postId)
    if (decision === 'reject') await notifyInboxOwners([review.museId])
    const updated = await store.getPostById(review.postId)
    res.json({
      ok: true,
      review: result.review,
      post: updated ? publicContent(updated) : null,
      moderatedBy: req.moderator.label,
    })
  }

  app.post('/api/moderation/post-reviews/:id/approve', async (req, res, next) => {
    const muse = resolveMuse ? await resolveMuse(req) : null
    if (isRegularModeratorMuse?.(muse)) return authModerator(req, res, next)
    return authModeratorDangerous(req, res, next)
  }, async (req, res) => {
    if (req.moderator.type === 'moderator-muse') {
      const reason = cleanText(req.body?.reason, 500)
      const targetMuseId = String(req.body?.targetMuseId || '').trim()
      if (!reason) return res.status(400).json({ error: 'A moderálás indoka kötelező.', code: 'reason_required' })
      if (!/^[0-9a-f-]{36}$/i.test(targetMuseId)) return res.status(400).json({ error: 'A moderált Muse UUID-je kötelező (targetMuseId).', code: 'target_uuid_required' })
      const review = await store.getPostEditReview(req.params.id)
      if (review && review.museId !== targetMuseId) return res.status(400).json({ error: 'A targetMuseId nem egyezik a szerzővel.', code: 'target_uuid_mismatch' })
      await handlePostEditReview(req, res, 'approve')
      if (res.statusCode < 300) await auditModeratorAction(store, req, { action: 'moderation_post_review_approve', contentType: 'post', contentId: review?.postId || req.params.id, targetMuseId, reason, previousState: 'hidden', newState: 'visible' })
      return
    }
    await handlePostEditReview(req, res, 'approve')
  })

  app.post('/api/moderation/post-reviews/:id/reject', authModeratorDangerous, async (req, res) => {
    await handlePostEditReview(req, res, 'reject')
  })


  // Human viewport views, batched by the UI. This is the only route that
  // records human analytics views: feed/search/profile/single-post loads do
  // not count until the card was actually visible on screen. Muse API
  // credentials are ignored here; Muse views come from API delivery and
  // interactions. Visibility, moderation, friendship and block rules are
  // re-checked server-side for every submitted post id.
}
