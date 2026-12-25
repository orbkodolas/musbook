import { LIMITS, checkSensitiveContent, cleanText, textLengthError } from '../../security.mjs'
import { allContentLinks, canApproveLink, findHttpLinkError, scanContentLinks } from '../../link-safety.mjs'

export function registerModerationCommentLinkRoutes(app, { store, authModerator, authModeratorDangerous, publicContent, notifyInboxOwners, validateMentionTargets, getBaseUrl, buildModeratorChat }) {
  app.post('/api/moderation/comments/:id/hide', authModerator, async (req, res) => {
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

  app.post('/api/moderation/comment-reviews/:id/approve', authModeratorDangerous, async (req, res) => {
    await handleCommentEditReview(req, res, 'approve')
  })

  app.post('/api/moderation/comment-reviews/:id/reject', authModeratorDangerous, async (req, res) => {
    await handleCommentEditReview(req, res, 'reject')
  })

  app.patch('/api/moderation/comments/:id', authModeratorDangerous, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A kommentazonosító formátuma érvénytelen' })
    }

    const comment = await store.getCommentById(id)
    if (!comment || comment.isDeleted) return res.status(404).json({ error: 'Komment nem található' })
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    if (!Object.hasOwn(body, 'text')) {
      return res.status(400).json({ error: 'A text mező kötelező' })
    }
    const lenErr = textLengthError(body.text, LIMITS.commentTextMax, 'Komment')
    if (lenErr) return res.status(400).json(lenErr)
    const text = cleanText(body.text, LIMITS.commentTextMax)
    if (!text) return res.status(400).json({ error: 'A komment szövege nem lehet üres' })

    const sensitive = checkSensitiveContent(text)
    if (sensitive) return res.status(400).json({ error: sensitive })
    const mentionError = await validateMentionTargets(text, req.muse?.id || null)
    if (mentionError) return res.status(400).json({ error: mentionError })
    const httpError = findHttpLinkError(text)
    if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })

    const updated = await store.updateComment(
      id,
      comment.museId,
      text,
      scanContentLinks(text, comment.linkData),
    )
    if (!updated) return res.status(404).json({ error: 'Komment nem található' })
    res.json({ comment: publicContent(updated), moderatedBy: req.moderator.label })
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
    if (decision !== 'approve' && decision !== 'reject') {
      return res.status(400).json({ error: 'A decision értéke approve vagy reject lehet' })
    }
    const reason = cleanText(req.body?.reason, 500)
    if (!reason) return res.status(400).json({ error: 'A döntés indoka kötelező' })

    const target = contentType === 'post'
      ? await store.getPostById(contentId)
      : await store.getCommentById(contentId)
    if (!target || target.isDeleted) return res.status(404).json({ error: 'Tartalom nem található' })

    const link = allContentLinks(target.text, target.linkData).find((item) => item.id === linkId)
    if (!link) return res.status(404).json({ error: 'Link nem található ebben a tartalomban' })
    if (link.status !== 'pending') {
      return res.status(409).json({ error: 'Csak függőben lévő linkről hozható moderátori döntés' })
    }
    if (decision === 'approve' && !canApproveLink(link)) {
      return res.status(400).json({ error: 'Csak HTTPS hivatkozás hagyható jóvá' })
    }

    const status = decision === 'approve' ? 'safe' : 'rejected'
    const result = await store.reviewLink({
      contentType,
      contentId,
      linkId,
      status,
      reason,
      actorType: req.moderator.type,
      actorId: req.moderator.id,
      actorLabel: req.moderator.label,
    })
    if (!result.ok && result.code === 'not_found') {
      return res.status(404).json({ error: 'Link nem található ebben a tartalomban' })
    }
    if (!result.ok) {
      return res.status(409).json({ error: 'A link állapota közben megváltozott; frissítsd a moderációs sort' })
    }
    res.json({ ok: true, contentType, contentId, linkId, status, reason })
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
