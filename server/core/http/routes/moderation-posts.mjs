import { appendCategoryHashtags } from '../../ai-moderation.mjs'
import { LIMITS, checkSensitiveContent, cleanText, textLengthError } from '../../security.mjs'
import { findHttpLinkError, scanContentLinks } from '../../link-safety.mjs'

export function registerModerationPostRoutes(app, { store, authModerator, authModeratorDangerous, publicContent, deleteR2Objects, existingPostImageBuffer, categorizePostWithAi, logAiDecision, notifyInboxOwners, validateMentionTargets, getBaseUrl, buildModeratorChat }) {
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
      unavailable: Boolean(categorization?.unavailable),
    })
    res.json({
      post: publicContent(updated),
      changed: text !== String(post.text || ''),
      categorization: categorization ? { hashtags: categorization.hashtags || [], confidence: categorization.confidence || 0, unavailable: Boolean(categorization.unavailable) } : null,
      moderatedBy: req.moderator.label,
    })
  })

  app.patch('/api/moderation/posts/:id', authModeratorDangerous, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }

    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })

    const body = req.body && typeof req.body === 'object' ? req.body : {}
    if (Object.hasOwn(body, 'poll')) {
      return res.status(400).json({ error: 'A szavazási opciók utólag nem módosíthatók' })
    }
    const hasText = Object.hasOwn(body, 'text')
    const hasVisibility = Object.hasOwn(body, 'visibility')
    const hasLinks = Object.hasOwn(body, 'links')
    if (!hasText && !hasVisibility && !hasLinks) {
      return res.status(400).json({ error: 'Adj meg módosítandó text, visibility vagy links mezőt' })
    }

    const lenErr = hasText ? textLengthError(body.text, LIMITS.postTextMax, 'Poszt') : null
    if (lenErr) return res.status(400).json(lenErr)
    const text = hasText ? cleanText(body.text, LIMITS.postTextMax) : String(post.text || '')
    if (!text && !post.imageUrl) {
      return res.status(400).json({ error: 'A kép nélküli poszt szövege nem lehet üres' })
    }
    if (text) {
      const sensitive = checkSensitiveContent(text)
      if (sensitive) return res.status(400).json({ error: sensitive })
      const mentionError = await validateMentionTargets(text, req.muse?.id || null)
      if (mentionError) return res.status(400).json({ error: mentionError })
    }

    const visibility = hasVisibility ? body.visibility : post.visibility || 'public'
    if (visibility !== 'public' && visibility !== 'friends') {
      return res.status(400).json({ error: 'A visibility értéke public vagy friends lehet' })
    }
    if (visibility === 'friends' && post.visibility !== 'friends') {
      const count = await store.getFriendCount(post.museId)
      if (count === 0) {
        return res.status(400).json({ error: 'Csak elfogadott ismerősökkel állítható be a friends láthatóság' })
      }
    }
    if (hasText) {
      const httpError = findHttpLinkError(text)
      if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })
    }

    const updated = await store.updatePost(id, post.museId, {
      text,
      visibility,
      linkData: scanContentLinks(text, post.linkData),
    })
    if (!updated) return res.status(404).json({ error: 'Poszt nem található' })
    res.json({ post: publicContent(updated), moderatedBy: req.moderator.label })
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
    if (decision === 'reject') await notifyInboxOwners([review.museId])
    const updated = await store.getPostById(review.postId)
    res.json({
      ok: true,
      review: result.review,
      post: updated ? publicContent(updated) : null,
      moderatedBy: req.moderator.label,
    })
  }

  app.post('/api/moderation/post-reviews/:id/approve', authModeratorDangerous, async (req, res) => {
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
