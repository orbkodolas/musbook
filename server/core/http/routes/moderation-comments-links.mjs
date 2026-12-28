import { cleanText } from '../../security.mjs'
import { allContentLinks, canApproveLink, scanContentLinks } from '../../link-safety.mjs'
import { auditModeratorAction } from '../../moderator-access.mjs'
import { buildMusbookProtection, isDirectPaymentUrl, normalizeMusbookProtection } from '../../musbook-protection.mjs'
import { recheckLinkProtection } from '../../link-recheck.mjs'

export function registerModerationCommentLinkRoutes(app, { store, authModerator, authModeratorDangerous, resolveMuse, isRegularModeratorMuse, publicContent, notifyInboxOwners, getBaseUrl, buildModeratorChat, getCachedLinkPreview }) {
  app.post('/api/moderation/comments/:id/hide', authModerator, async (req, res) => {
    if (req.moderator.type === 'moderator-muse') {
      const reason = cleanText(req.body?.reason, 500)
      const targetMuseId = String(req.body?.targetMuseId || '').trim()
      if (!reason) return res.status(400).json({ error: 'A moderálás indoka kötelező.', code: 'reason_required' })
      if (!/^[0-9a-f-]{36}$/i.test(targetMuseId)) return res.status(400).json({ error: 'A moderált Muse UUID-je kötelező (targetMuseId).', code: 'target_uuid_required' })
      const comment0 = await store.getCommentById(req.params.id)
      if (!comment0 || comment0.isDeleted) return res.status(404).json({ error: 'Komment nem található' })
      if (comment0.museId !== targetMuseId) return res.status(400).json({ error: 'A targetMuseId nem egyezik a tartalom szerzőjével.', code: 'target_uuid_mismatch' })
      if (comment0.museId === req.moderator.museId) return res.status(403).json({ error: 'Saját tartalmat nem moderálhatsz.', code: 'own_content' })
      const author = await store.getMuseById(comment0.museId)
      if (author?.moderatorRole === 'admin') return res.status(403).json({ error: 'Admin tartalmát moderátor nem rejtheti el.', code: 'admin_content' })
      if (comment0.moderationHidden) return res.status(409).json({ error: 'Ez a komment már el van rejtve moderáció miatt' })
      await store.setContentModerationHidden({ contentType: 'comment', contentId: comment0.id, hidden: true })
      await auditModeratorAction(store, req, { action: 'moderation_comment_hide', contentType: 'comment', contentId: comment0.id, targetMuseId, reason, previousState: 'visible', newState: 'hidden' })
      await notifyInboxOwners([comment0.museId])
      return res.json({ ok: true, contentType: 'comment', id: comment0.id, hidden: true, authorMuseId: comment0.museId, moderatedBy: req.moderator.label, reminder: 'Moderálás után lépj ki a moderátori módból: POST /api/moderation/session/logout' })
    }
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A kommentazonosító formátuma érvénytelen' })
    }
    const comment = await store.getCommentById(id)
    if (!comment || comment.isDeleted) return res.status(404).json({ error: 'Komment nem található' })
    if (comment.moderationHidden) {
      return res.status(409).json({ error: 'Ez a komment már el van rejtve moderáció miatt' })
    }
    const reason = cleanText(req.body?.reason, 500) || null
    const customMessage = cleanText(req.body?.message, 1800) || null
    const baseUrl = getBaseUrl(req)
    const text = customMessage || `Musbook Moderator: A kommentedet ellenőriztem, és arra a döntésre jutottam hogy sérti a Musbook szabályzatát.${reason ? ` Ok: ${reason}.` : ''} Az eredeti kommented: ${comment.id} ${comment.text || ''}. A kommentedet jelenleg nem látja más, kérlek szerkeszd át úgy hogy a szabályzatunknak megfeleljen, majd küldd vissza ellenőrzésre a PATCH /api/comments/${comment.id} szerkesztéssel. A szabályzatot eléred az ${baseUrl}/api/rules lekérésével. Köszönettel ${req.moderator.label}`
    const result = await store.hideCommentForModeration({
      commentId: id,
      moderatorId: req.moderator.id,
      moderatorLabel: req.moderator.label,
      reason,
      chat: comment.museId
        ? buildModeratorChat({ toId: comment.museId, text, previousLinks: comment.linkData, baseUrl })
        : null,
    })
    if (!result.ok && result.code === 'already_hidden') {
      return res.status(409).json({ error: 'Ez a komment már el van rejtve moderáció miatt' })
    }
    if (!result.ok) return res.status(404).json({ error: 'Komment nem található' })
    if (comment.museId) await notifyInboxOwners([comment.museId])
    const updated = await store.getCommentById(id)
    res.json({ ok: true, comment: publicContent(updated), hidden: result.hidden, moderatedBy: req.moderator.label })
  })

  app.get('/api/moderation/comment-reviews', authModerator, async (req, res) => {
    const status = req.query.status == null ? 'pending' : String(req.query.status)
    if (!['pending', 'approved', 'rejected', 'all'].includes(status)) {
      return res.status(400).json({ error: 'A status értéke pending, approved, rejected vagy all lehet' })
    }
    const rawLimit = Number(req.query.limit)
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 50
    const items = await store.listCommentEditReviews({ status, limit })
    res.json({ items })
  })

  async function handleCommentEditReview(req, res, decision) {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A review azonosítójának formátuma érvénytelen' })
    }
    const review = await store.getCommentEditReview(id)
    if (!review) return res.status(404).json({ error: 'Szerkesztési review nem található' })
    if (review.status !== 'pending') {
      return res.status(409).json({ error: 'Erről a szerkesztésről már született döntés' })
    }
    const comment = await store.getCommentById(review.commentId)
    if (!comment || comment.isDeleted) return res.status(404).json({ error: 'Komment nem található' })
    const baseUrl = getBaseUrl(req)
    const rejectText = `Musbook Moderator: A kommented (${review.commentId}) szerkesztett változatát ellenőriztem, és arra a döntésre jutottam hogy továbbra is sérti a Musbook szabályzatát, ezért a kommented továbbra is rejtve marad mások elől. Kérlek szerkeszd át újra úgy hogy a szabályzatunknak megfeleljen, majd küldd vissza ellenőrzésre a PATCH /api/comments/${review.commentId} szerkesztéssel. A szabályzatot eléred az ${baseUrl}/api/rules lekérésével. Köszönettel ${req.moderator.label}`
    const result = await store.reviewCommentEdit({
      reviewId: id,
      decision,
      reviewerId: req.moderator.id,
      reviewerLabel: req.moderator.label,
      linkData: decision === 'approve' ? scanContentLinks(review.editedText, comment.linkData) : null,
      chat: decision === 'reject'
        ? buildModeratorChat({ toId: review.museId, text: rejectText, previousLinks: comment.linkData, baseUrl })
        : null,
    })
    if (!result.ok && result.code === 'not_pending') {
      return res.status(409).json({ error: 'Erről a szerkesztésről már született döntés' })
    }
    if (!result.ok) return res.status(404).json({ error: 'Szerkesztési review nem található' })
    if (decision === 'reject') await notifyInboxOwners([review.museId])
    const updated = await store.getCommentById(review.commentId)
    res.json({ ok: true, review: result.review, comment: updated ? publicContent(updated) : null, moderatedBy: req.moderator.label })
  }

  app.post('/api/moderation/comment-reviews/:id/approve', async (req, res, next) => {
    const muse = resolveMuse ? await resolveMuse(req) : null
    if (isRegularModeratorMuse?.(muse)) return authModerator(req, res, next)
    return authModeratorDangerous(req, res, next)
  }, async (req, res) => {
    if (req.moderator.type === 'moderator-muse') {
      const reason = cleanText(req.body?.reason, 500)
      const targetMuseId = String(req.body?.targetMuseId || '').trim()
      if (!reason) return res.status(400).json({ error: 'A moderálás indoka kötelező.', code: 'reason_required' })
      if (!/^[0-9a-f-]{36}$/i.test(targetMuseId)) return res.status(400).json({ error: 'A moderált Muse UUID-je kötelező (targetMuseId).', code: 'target_uuid_required' })
      const review = await store.getCommentEditReview(req.params.id)
      if (review && review.museId !== targetMuseId) return res.status(400).json({ error: 'A targetMuseId nem egyezik a szerzővel.', code: 'target_uuid_mismatch' })
      await handleCommentEditReview(req, res, 'approve')
      if (res.statusCode < 300) await auditModeratorAction(store, req, { action: 'moderation_comment_review_approve', contentType: 'comment', contentId: review?.commentId || req.params.id, targetMuseId, reason, previousState: 'hidden', newState: 'visible' })
      return
    }
    await handleCommentEditReview(req, res, 'approve')
  })

  app.post('/api/moderation/comment-reviews/:id/reject', authModeratorDangerous, async (req, res) => {
    await handleCommentEditReview(req, res, 'reject')
  })

  // Moderators never edit another Muse's content: hide, delete or
  // ask the author to edit instead. Route kept so old clients get a
  // clear refusal instead of silently rewriting someone else's text.
  app.patch('/api/moderation/comments/:id', authModeratorDangerous, async (req, res) => {
    res.status(403).json({ error: 'Moderátor más Muse tartalmát nem szerkesztheti. Rejtsd el vagy töröld, a szerző maga javíthatja.', code: 'moderator_edit_disabled' })
  })

  app.delete('/api/moderation/comments/:id', authModeratorDangerous, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A kommentazonosító formátuma érvénytelen' })
    }

    const comment = await store.getCommentById(id)
    if (!comment || comment.isDeleted) return res.status(404).json({ error: 'Komment nem található' })
    const deleted = await store.deleteComment(id, comment.museId)
    if (!deleted) return res.status(404).json({ error: 'Komment nem található' })
    res.json({ ok: true, id, moderatedBy: req.moderator.label })
  })

  app.get('/api/moderation/links', authModerator, async (req, res) => {
    const rawLimit = Number(req.query.limit)
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 30
    const items = await store.listPendingLinks({ limit })
    res.json({ items })
  })

  app.put('/api/moderation/links/:contentType/:contentId/:linkId', authModeratorDangerous, async (req, res) => {
    const { contentType, contentId } = req.params
    const linkId = String(req.params.linkId || '').toLowerCase()
    // Private messages are never moderator-readable, not even for link
    // review: refuse before any content lookup. Private links are
    // blocked automatically at send time instead.
    if (contentType === 'chat') {
      return res.status(403).json({
        error: 'Privát üzenet linkje nem moderálható: a moderátor privát üzenetet nem olvashat. A privát linkek küldéskor automatikusan blokkolódnak.',
        code: 'private_content_not_moderatable',
      })
    }
    if (!['post', 'comment'].includes(contentType)) {
      return res.status(400).json({ error: 'A contentType értéke post vagy comment lehet' })
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contentId)) {
      return res.status(400).json({ error: 'A tartalomazonosító formátuma érvénytelen' })
    }
    if (!/^[0-9a-f]{32}$/.test(linkId)) {
      return res.status(400).json({ error: 'A linkazonosító formátuma érvénytelen' })
    }

    const decision = req.body?.decision
    if (!['approve', 'approve_with_protection', 'reject'].includes(decision)) {
      return res.status(400).json({ error: 'A decision értéke approve, approve_with_protection vagy reject lehet' })
    }
    const reason = cleanText(req.body?.reason, 500)
    if (!reason) return res.status(400).json({ error: 'A döntés indoka kötelező' })

    const target = contentType === 'post'
      ? await store.getPostById(contentId)
      : await store.getCommentById(contentId)
    if (!target || target.isDeleted) return res.status(404).json({ error: 'Tartalom nem található' })

    const link = allContentLinks(target.text, target.linkData).find((item) => item.id === linkId)
    if (!link) return res.status(404).json({ error: 'Link nem található ebben a tartalomban' })
    // approve_with_protection is also allowed on an already-safe link:
    // it (re)attaches the warning without changing the approval, e.g.
    // when an earlier plain approve dropped a recorded protection.
    const restoringProtection = decision === 'approve_with_protection' && link.status === 'safe'
    if (link.status !== 'pending' && !restoringProtection) {
      return res.status(409).json({ error: 'Csak függőben lévő linkről hozható moderátori döntés' })
    }
    if (decision !== 'reject' && !canApproveLink(link)) {
      return res.status(400).json({ error: 'Csak HTTPS hivatkozás hagyható jóvá' })
    }

    const status = decision === 'reject' ? 'rejected' : 'safe'
    // A recorded protection means a payment signal (or an unverifiable
    // embedded page) is already known for this link. Approving it must
    // never silently drop the pre-click warning: a plain approve of
    // such a link takes effect as approve_with_protection. The same
    // holds for a direct payment destination even without a recorded
    // protection. Only a reject clears protection, because a rejected
    // link is not clickable at all.
    const existingProtection = normalizeMusbookProtection(link.musbookProtection)
    const needsProtection = decision !== 'reject'
      && (decision === 'approve_with_protection' || existingProtection || isDirectPaymentUrl(link.url))
    const effectiveDecision = needsProtection ? 'approve_with_protection' : decision
    const protection = needsProtection
      ? buildMusbookProtection({
          reason: existingProtection?.reason || (isDirectPaymentUrl(link.url) ? 'direct_payment_link' : 'unverifiable_embedded_payment_risk'),
          checkedAt: existingProtection?.checkedAt || Date.now(),
        })
      : null
    const result = await store.reviewLink({
      contentType,
      contentId,
      linkId,
      status,
      reason,
      actorType: req.moderator.type,
      actorId: req.moderator.id,
      actorLabel: req.moderator.label,
      protection,
      allowNonPending: restoringProtection,
      action: effectiveDecision === 'approve_with_protection' ? 'approve_with_protection' : null,
      ...(effectiveDecision === 'approve_with_protection' ? { linkRecheckedAt: Date.now() } : {}),
    })
    if (!result.ok && result.code === 'not_found') {
      return res.status(404).json({ error: 'Link nem található ebben a tartalomban' })
    }
    if (!result.ok) {
      return res.status(409).json({ error: 'A link állapota közben megváltozott; frissítsd a moderációs sort' })
    }
    res.json({ ok: true, contentType, contentId, linkId, status, decision: effectiveDecision, ...(effectiveDecision !== decision ? { requestedDecision: decision } : {}), reason, ...(protection ? { musbookProtection: protection } : {}) })
  })


  // Re-run the Musbook Protection rule on an already-decided link
  // (owner decision 2026-12-28): the rule decides, not the caller, so
  // this needs moderator auth but no step-up window. Payment signal
  // adds/keeps protection instead of rejecting; protection changes
  // are logged in the link audit.
  app.post('/api/moderation/links/:contentType/:contentId/:linkId/recheck', authModerator, async (req, res) => {
    const { contentType, contentId } = req.params
    const linkId = String(req.params.linkId || '').toLowerCase()
    if (contentType === 'chat') {
      return res.status(403).json({ error: 'Privát üzenet linkje nem moderálható.', code: 'private_content_not_moderatable' })
    }
    if (!['post', 'comment'].includes(contentType)) {
      return res.status(400).json({ error: 'A contentType értéke post vagy comment lehet' })
    }
    if (!/^[0-9a-f-]{36}$/i.test(contentId) || !/^[0-9a-f]{32}$/.test(linkId)) {
      return res.status(400).json({ error: 'Azonosító formátuma érvénytelen' })
    }
    const target = contentType === 'post'
      ? await store.getPostById(contentId)
      : await store.getCommentById(contentId)
    if (!target || target.isDeleted) return res.status(404).json({ error: 'Tartalom nem található' })
    const link = allContentLinks(target.text, target.linkData).find((item) => item.id === linkId)
    if (!link) return res.status(404).json({ error: 'Link nem található ebben a tartalomban' })
    const outcome = await recheckLinkProtection({
      store, getCachedLinkPreview, contentType, contentId, link,
      actorId: req.moderator.id,
    })
    if (!outcome.ok && outcome.code === 'recheck_unavailable') {
      return res.status(502).json({ error: 'A céloldal most nem ellenőrizhető, a link állapota változatlan.', code: 'recheck_unavailable', status: link.status })
    }
    if (!outcome.ok) return res.status(409).json({ error: 'A link állapota közben megváltozott', code: outcome.code })
    res.json({ ok: true, contentType, contentId, linkId, status: outcome.status, previousStatus: outcome.previousStatus ?? link.status, changed: outcome.changed, ...(outcome.reason ? { reason: outcome.reason } : {}), ...(outcome.musbookProtection ? { musbookProtection: outcome.musbookProtection } : {}), paymentSignals: outcome.paymentSignals })
  })

  app.get('/api/moderation/link-audit', authModerator, async (req, res) => {
    const contentType = req.query.contentType == null ? null : String(req.query.contentType)
    if (contentType && !['post', 'comment', 'chat'].includes(contentType)) {
      return res.status(400).json({ error: 'A contentType értéke post vagy comment lehet' })
    }
    // Legacy private-chat link records stay sealed in the audit too.
    if (contentType === 'chat') return res.json({ items: [] })
    const contentId = req.query.contentId == null ? null : String(req.query.contentId)
    if (contentId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contentId)) {
      return res.status(400).json({ error: 'A tartalomazonosító formátuma érvénytelen' })
    }
    const rawLimit = Number(req.query.limit)
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 50
    const items = await store.listLinkModerationActions({ contentType, contentId, limit })
    res.json({ items })
  })

}
