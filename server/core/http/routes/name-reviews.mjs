import { cleanText } from '../../security.mjs'
import { scanContentLinks } from '../../link-safety.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from '../auth.mjs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Narrow name-data review queue. A trial moderator assigned to a case
// may only release the held post/comment unchanged, or keep it held
// and escalate it to the head moderator, with a reason. There is no
// edit, delete, suspend or link-approval action here; head-moderator
// delete remains on DELETE /api/moderation/posts|comments/:id.
export function registerNameReviewRoutes(app, { store, authModerator, notifyInboxOwners }) {
  function presentCase(item) {
    if (!item) return null
    const {
      originalText: _originalText,
      ...rest
    } = item
    return {
      ...rest,
      decisions: item.status === 'pending'
        ? {
            release: {
              method: 'POST',
              path: `/api/moderation/name-reviews/${item.contentType}/${item.id}/release`,
              body: { reason: 'A névhasználat nem ad új azonosító adatot.' },
            },
            escalate: {
              method: 'POST',
              path: `/api/moderation/name-reviews/${item.contentType}/${item.id}/escalate`,
              body: { reason: 'Bizonytalan, főmoderátori döntés kell.' },
            },
          }
        : null,
    }
  }

  function actor(req) {
    return {
      actorMuseId: req.moderator?.museId || req.moderator?.id || null,
      actorLabel: req.moderator?.label || null,
      actorIsHead: req.moderator?.type === 'muse' || req.moderator?.type === 'owner',
      actorIsTrial: req.moderator?.type === 'trial-muse' || req.moderator?.type === 'moderator-muse',
    }
  }

  app.get('/api/moderation/name-reviews', authModerator, async (req, res) => {
    const status = req.query.status == null ? 'pending' : String(req.query.status)
    if (!['pending', 'approved', 'rejected', 'all'].includes(status)) {
      return res.status(400).json({ error: 'A status értéke pending, approved, rejected vagy all lehet' })
    }
    const rawLimit = Number(req.query.limit)
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 50
    const { actorMuseId, actorIsHead, actorIsTrial } = actor(req)
    const items = await store.listNameReviewCases({
      viewerMuseId: actorMuseId,
      viewerIsHead: actorIsHead,
      viewerIsTrial: actorIsTrial,
      status,
      limit,
    })
    res.json({ items: items.map(presentCase) })
  })

  async function handleDecision(req, res, decision) {
    const contentType = String(req.params.contentType || '')
    const id = String(req.params.id || '')
    if (!['post', 'comment'].includes(contentType)) {
      return res.status(400).json({ error: 'A contentType értéke post vagy comment lehet' })
    }
    if (!UUID_RE.test(id)) {
      return res.status(400).json({ error: 'Az esetazonosító formátuma érvénytelen' })
    }
    const reason = cleanText(req.body?.reason, 500)
    if (!reason || reason.length < 3) {
      return res.status(400).json({ error: 'A döntés indoka kötelező (reason).' })
    }
    const existing = await store.getNameReviewCase(contentType, id)
    if (!existing) return res.status(404).json({ error: 'Névadat-eset nem található' })

    let linkData = null
    if (decision === 'release') {
      const target = contentType === 'post'
        ? await store.getPostById(existing.postId)
        : await store.getCommentById(existing.commentId)
      if (!target) return res.status(404).json({ error: 'Tartalom nem található' })
      // Links keep their existing status: releasing a name case never
      // approves a pending link.
      linkData = scanContentLinks(existing.editedText, target.linkData)
    }

    const result = await store.decideNameReview({
      contentType,
      id,
      ...actor(req),
      decision,
      reason,
      linkData,
    })
    if (!result.ok && result.code === 'forbidden') {
      return res.status(403).json({
        error: 'Ez a névadat-eset nem hozzád van rendelve, vagy már eszkalálva lett a főmoderátorhoz.',
        code: 'name_review_forbidden',
      })
    }
    if (!result.ok && result.code === 'not_pending') {
      return res.status(409).json({
        error: 'Erről a névadat-esetről már született döntés.',
        code: 'name_review_already_decided',
        case: presentCase(result.case),
      })
    }
    if (!result.ok) return res.status(404).json({ error: 'Névadat-eset nem található' })

    if (result.escalated) {
      await notifyInboxOwners([DEFAULT_MODERATOR_MUSE_ID])
    }
    if (result.released && contentType === 'post') {
      await store.restartDevTopicTimer?.(existing.postId)
    }
    if (result.released) {
      await notifyInboxOwners([
        existing.museId,
        ...(actor(req).actorIsTrial ? [DEFAULT_MODERATOR_MUSE_ID] : []),
      ])
    }
    res.json({
      ok: true,
      released: Boolean(result.released),
      escalated: Boolean(result.escalated),
      alreadyEscalated: Boolean(result.alreadyEscalated),
      case: presentCase(result.case),
      moderatedBy: req.moderator.label,
    })
  }

  app.post('/api/moderation/name-reviews/:contentType/:id/release', authModerator, async (req, res) => {
    await handleDecision(req, res, 'release')
  })

  app.post('/api/moderation/name-reviews/:contentType/:id/escalate', authModerator, async (req, res) => {
    await handleDecision(req, res, 'escalate')
  })
}
