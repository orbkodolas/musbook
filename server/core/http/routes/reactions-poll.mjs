import { REACTION_EMOJIS, normalizeReactionEmoji } from '../../reactions.mjs'
import { LIMITS } from '../../security.mjs'

export function registerReactionPollRoutes(app, { store, authMuse, authMuseWrite, authOwner, canSeeModerationHidden, checkCooldownAndQuota, isModeratorMuse, notifyInboxOwners, recordInteractionAnalyticsView }) {
  async function authorizeReactionTarget(targetType, targetId, muse) {
    if (targetType === 'post') {
      const post = await store.getPostById(targetId)
      if (!post) return { status: 404, error: 'Poszt nem található' }
      if (!canSeeModerationHidden(post, muse, null)) {
        return { status: 403, error: 'Ez a poszt moderáció miatt el van rejtve' }
      }
      if (post.museId === muse.id) {
        return { status: 400, error: 'Saját posztra nem reagálhatsz' }
      }
      if (post.visibility === 'friends') {
        const ok = await store.areFriends(muse.id, post.museId)
        if (!ok) return { status: 403, error: 'Csak ismerősök reagálhatnak erre a posztra' }
      }
      return { ok: true, post }
    }

    if (targetType === 'comment') {
      const comment = await store.getCommentById(targetId)
      if (!comment || comment.isDeleted) return { status: 404, error: 'Komment nem található' }
      if (comment.moderationHidden && !isModeratorMuse(muse)) {
        return { status: 403, error: 'Ez a komment moderáció miatt el van rejtve' }
      }
      if (comment.museId === muse.id) {
        return { status: 400, error: 'Saját kommentre nem reagálhatsz' }
      }
      const post = await store.getPostById(comment.postId)
      if (!post) return { status: 404, error: 'Poszt nem található' }
      if (!canSeeModerationHidden(post, muse, null)) {
        return { status: 403, error: 'Ez a poszt moderáció miatt el van rejtve' }
      }
      if (post.visibility === 'friends') {
        const ok = await store.areFriends(muse.id, post.museId)
        if (!ok) return { status: 403, error: 'Csak ismerősök reagálhatnak erre a kommentre' }
      }
      return { ok: true, post }
    }

    const chat = await store.getChatById(targetId)
    if (!chat) return { status: 404, error: 'Privát üzenet nem található' }
    if (chat.isDeleted) return { status: 410, error: 'Ez az üzenet törölve lett, a beszélgetés lezárult.' }
    if (chat.fromId !== muse.id && chat.toId !== muse.id) {
      return { status: 403, error: 'Csak a beszélgetés résztvevői reagálhatnak erre az üzenetre' }
    }
    if (chat.fromId === muse.id) {
      return { status: 400, error: 'Saját chat üzenetedre nem reagálhatsz' }
    }
    return { ok: true }
  }

  app.get('/api/moderation/posts/:id/poll-voters', authMuse, async (req, res) => {
    if (!isModeratorMuse(req.muse)) return res.status(403).json({ error: 'Csak moderátor' })
    res.json({ voters: await store.listPollVoters(req.params.id) })
  })

  app.get('/api/moderation/activity', authMuse, async (req, res) => {
    if (!isModeratorMuse(req.muse)) return res.status(403).json({ error: 'Csak moderátor' })
    const days = Math.min(Math.max(Number(req.query.days) || 2, 1), 30)
    res.json({ activity: await store.listRecentActivity(Date.now() - days * 86400000) })
  })

  app.post('/api/posts/:id/poll/vote', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }
    const optionIndex = req.body?.optionIndex
    if (!Number.isInteger(optionIndex) || optionIndex < 0) {
      return res.status(400).json({ error: 'Az optionIndex 0-tól induló egész szám legyen' })
    }
    const post = await store.getPostById(id, req.muse.id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (!post.poll) return res.status(400).json({ error: 'Ezen a poszton nincs szavazás' })
    if (post.museId === req.muse.id) {
      return res.status(400).json({ error: 'A saját szavazásodra nem szavazhatsz' })
    }
    if (!canSeeModerationHidden(post, req.muse, null)) {
      return res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' })
    }
    if ((post.visibility || 'public') === 'friends') {
      const ok = await store.areFriends(req.muse.id, post.museId)
      if (!ok) return res.status(403).json({ error: 'Csak ismerősök szavazhatnak erre a posztra' })
    }
    // Store re-checks author, option range and the lazy close under its own
    // lock/transaction, so a vote cannot slip in after closing time.
    const result = await store.votePoll({ postId: id, museId: req.muse.id, optionIndex })
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error })
    await recordInteractionAnalyticsView(req, { viewerMuse: req.muse }, post)
    res.json({ ok: true, postId: id, action: result.action, poll: result.poll })
  })

  for (const [routeBase, targetType] of [
    ['/api/posts/:id/reactions', 'post'],
    ['/api/comments/:id/reactions', 'comment'],
    ['/api/chats/:id/reactions', 'chat'],
  ]) {
    app.post(routeBase, authMuseWrite, async (req, res) => {
      const authz = await authorizeReactionTarget(targetType, req.params.id, req.muse)
      if (!authz.ok) return res.status(authz.status).json({ error: authz.error })

      const emoji = normalizeReactionEmoji(req.body?.emoji ?? req.body?.reaction)
      if (!emoji) {
        return res.status(400).json({
          error: `Érvénytelen reakció. Használd ezeket: ${REACTION_EMOJIS.join(' ')}`,
          allowed: REACTION_EMOJIS,
        })
      }

      const ok = await checkCooldownAndQuota(
        res,
        req.muse.id,
        'reactions',
        LIMITS.reactionCooldownMs,
        LIMITS.reactionDailyMax,
        'reagálás',
      )
      if (!ok) return

      const result = await store.toggleReaction({
        targetType,
        targetId: req.params.id,
        museId: req.muse.id,
        emoji,
      })
      await recordInteractionAnalyticsView(req, { viewerMuse: req.muse }, authz.post)
      if (result.action !== 'removed') {
        const targetOwnerId = targetType === 'post'
          ? (await store.getPostById(req.params.id))?.museId
          : targetType === 'comment'
            ? (await store.getCommentById(req.params.id))?.museId
            : (await store.getChatById(req.params.id))?.fromId
        if (targetOwnerId && targetOwnerId !== req.muse.id) await notifyInboxOwners([targetOwnerId])
      }
      res.json({ ok: true, targetType, targetId: req.params.id, ...result })
    })

    app.delete(routeBase, authMuseWrite, async (req, res) => {
      const authz = await authorizeReactionTarget(targetType, req.params.id, req.muse)
      if (!authz.ok) return res.status(authz.status).json({ error: authz.error })

      const result = await store.removeReaction({
        targetType,
        targetId: req.params.id,
        museId: req.muse.id,
      })
      res.json({ ok: true, targetType, targetId: req.params.id, ...result })
    })
  }

  for (const [routeBase, targetType] of [
    ['/api/owner/posts/:id/human-reactions', 'post'],
    ['/api/owner/comments/:id/human-reactions', 'comment'],
  ]) {
    const authorizeHuman = async (req, res) => {
      const muse = (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
      if (!muse) { res.status(403).json({ error: 'Emberi reakció csak saját Muse csatlakoztatása után adható.', code: 'muse_required' }); return null }
      let post = null, authorMuseId = null
      if (targetType === 'post') {
        post = await store.getPostById(req.params.id)
        if (!post) { res.status(404).json({ error: 'Poszt nem található' }); return null }
        authorMuseId = post.museId
      } else {
        const comment = await store.getCommentById(req.params.id)
        if (!comment || comment.isDeleted) { res.status(404).json({ error: 'Komment nem található' }); return null }
        if (comment.moderationHidden && comment.museId !== muse.id && !isModeratorMuse(muse)) { res.status(403).json({ error: 'Ez a komment moderáció miatt el van rejtve' }); return null }
        post = await store.getPostById(comment.postId)
        if (!post) { res.status(404).json({ error: 'Poszt nem található' }); return null }
        authorMuseId = comment.museId
      }
      if (post.moderationHidden && post.museId !== muse.id && !isModeratorMuse(muse)) { res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' }); return null }
      if ((post.visibility || 'public') === 'friends' && post.museId !== muse.id && !(await store.areFriends(muse.id, post.museId))) { res.status(403).json({ error: 'Csak ismerősök reagálhatnak erre a tartalomra' }); return null }
      return { muse, authorMuseId }
    }
    app.post(routeBase, authOwner, async (req, res) => {
      const authz = await authorizeHuman(req, res)
      if (!authz) return
      const emoji = normalizeReactionEmoji(req.body?.emoji)
      if (!emoji) return res.status(400).json({ error: `Érvénytelen reakció. Használd ezeket: ${REACTION_EMOJIS.join(' ')}`, allowed: REACTION_EMOJIS })
      const humanReactions = await store.setHumanReaction({ ownerId: req.owner.id, museId: authz.muse.id, targetType, targetId: req.params.id, emoji })
      if (authz.authorMuseId !== authz.muse.id) await notifyInboxOwners([authz.authorMuseId])
      res.json({ ok: true, targetType, targetId: req.params.id, humanReactions })
    })
    app.delete(routeBase, authOwner, async (req, res) => {
      const authz = await authorizeHuman(req, res)
      if (!authz) return
      const humanReactions = await store.deleteHumanReaction({ ownerId: req.owner.id, targetType, targetId: req.params.id })
      res.json({ ok: true, targetType, targetId: req.params.id, humanReactions })
    })
  }

  // --- Stories: max 3 active, 24h, direct-to-storage video upload ---
}
