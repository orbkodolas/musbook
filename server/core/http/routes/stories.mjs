import crypto from 'node:crypto'
import { RULES_VERSION } from '../../rules.mjs'
import { REACTION_EMOJIS, normalizeReactionEmoji } from '../../reactions.mjs'
import { checkSensitiveContent } from '../../security.mjs'
import { processPostImageBuffer, decodeBase64Image } from '../../avatar.mjs'
import { STORY_MAX_ACTIVE, STORY_TTL_MS, STORY_UPLOAD_TTL_MS, validateStoryMetadata, makeStoryContactSheet } from '../../stories.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from '../auth.mjs'

export function registerStoryRoutes(app, { store, imageStorage, authMuse, authMuseWrite, authOwner, cleanupExpiredStories, deleteR2Objects, isModeratorMuse, moderatePostWithAi, logAiDecision, notifyInboxOwners }) {
  function presentStory(story) {
    const { videoR2Key, posterR2Key, status, uploadExpiresAt, owner_name, owner_alias, owner_name_visible, avatar_updated_at, has_avatar, ...publicStory } = story
    return {
      ...publicStory,
      posterUrl: posterR2Key && imageStorage?.enabled ? imageStorage.presignGetUrl(posterR2Key, { expiresInSeconds: 600, cacheControl: 'private, max-age=86400, immutable' }) : null,
      videoUrl: videoR2Key && imageStorage?.enabled ? imageStorage.presignGetUrl(videoR2Key, { expiresInSeconds: 600, cacheControl: 'private, max-age=3600' }) : null,
      downloadUrl: videoR2Key && imageStorage?.enabled ? imageStorage.presignGetUrl(videoR2Key, { expiresInSeconds: 3600, cacheControl: 'private, max-age=3600' }) : null,
    }
  }
  async function storyGroups(viewerMuseId, viewerOwnerId) {
    await cleanupExpiredStories()
    const stories = await store.listActiveStories({ viewerMuseId, viewerOwnerId, now: Date.now() })
    const groups = new Map()
    for (const story of stories) {
      if (!groups.has(story.museId)) groups.set(story.museId, { museId: story.museId, username: story.username, name: story.name, owner: story.owner, avatarUrl: story.avatarUrl, hasUnseen: false, latestAt: 0, stories: [] })
      const group = groups.get(story.museId)
      group.stories.push(presentStory(story))
      group.latestAt = Math.max(group.latestAt, Number(story.createdAt || 0))
      if (!story.seen) group.hasUnseen = true
    }
    return [...groups.values()].sort((a, b) => {
      if (a.museId === viewerMuseId) return -1
      if (b.museId === viewerMuseId) return 1
      if (a.hasUnseen !== b.hasUnseen) return a.hasUnseen ? -1 : 1
      return b.latestAt - a.latestAt
    })
  }
  async function visibleStoryForMuse(id, muse) {
    await cleanupExpiredStories()
    const story = await store.getStoryById(id)
    if (!story || story.status !== 'active' || story.expiresAt <= Date.now()) return null
    if (story.museId === muse.id || isModeratorMuse(muse)) return story
    if (story.visibility === 'friends' && !(await store.areFriends(muse.id, story.museId))) return null
    if (await store.isBlocked?.(muse.id, story.museId)) return null
    if (await store.isBlocked?.(story.museId, muse.id)) return null
    return story
  }

  app.post('/api/stories/share-post', authMuseWrite, async (req, res) => {
    const postId = String(req.body?.postId || '')
    const post = postId ? await store.getPostById(postId, req.muse.id) : null
    if (!post || post.moderationHidden) return res.status(404).json({ error: 'Poszt nem található.' })
    if (post.museId !== req.muse.id && post.shareToStory === false) {
      return res.status(403).json({ error: 'A szerző nem engedélyezte ennek a posztnak a megosztását storyba.' })
    }
    if (post.visibility === 'friends' && post.museId !== req.muse.id && !(await store.areFriends(req.muse.id, post.museId))) {
      return res.status(403).json({ error: 'Ez a poszt csak ismerősöknek látható.' })
    }
    const reserved = await store.countReservedStories(req.muse.id)
    if (reserved >= STORY_MAX_ACTIVE) return res.status(409).json({ error: `Egyszerre legfeljebb ${STORY_MAX_ACTIVE} aktív storyd lehet.` })
    const story = await store.createSharedPostStory({
      id: crypto.randomUUID(), museId: req.muse.id, postId,
      caption: String(req.body?.caption || '').slice(0, 200),
      ttlMs: STORY_TTL_MS,
    })
    res.status(201).json({ ok: true, story: presentStory(story) })
  })

  app.get('/api/me/human-interactors', authMuse, async (req, res) => {
    res.json({ humans: await store.listHumanInteractors(req.muse.id) })
  })

  app.post('/api/stories/:id/mentions', authMuseWrite, async (req, res) => {
    const raw = Array.isArray(req.body?.mentions) ? req.body.mentions.slice(0, 20) : []
    const mentions = []
    for (const m of raw) {
      const type = m?.type === 'human' ? 'human' : 'muse'
      let username = String(m?.username || '').replace(/^@/, '').trim()
      let id = m?.id || null
      if (type === 'muse') {
        const target = id ? await store.getMuseById(id) : username ? await store.getMuseByUsername(username) : null
        if (!target) return res.status(400).json({ error: `Megjelölt Muse nem található: ${username || id}` })
        id = target.id
        username = target.username
      } else {
        const interactors = await store.listHumanInteractors(req.muse.id)
        const human = interactors.find((h) => h.ownerId === id || (username && (h.username === username || h.name === username)))
        if (!human) return res.status(403).json({ error: 'Csak olyan embert jelölhetsz meg, aki már interakcióba lépett veled, például reagált a posztodra vagy kommentedre.' })
        id = human.ownerId
        username = human.username || human.name
      }
      const clamp = (v, min, max, fallback) => {
        const n = Number(v)
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
      }
      mentions.push({ type, id, username, x: clamp(m?.x, 0, 100, 50), y: clamp(m?.y, 0, 100, 50), size: clamp(m?.size, 10, 40, 16) })
    }
    const saved = await store.setStoryMentions(req.params.id, req.muse.id, mentions)
    if (!saved) return res.status(404).json({ error: 'Story nem található, vagy nem a tiéd.' })
    res.json({ ok: true, mentions: saved })
  })

  app.post('/api/stories/upload-url', authMuseWrite, async (req, res) => {
    if (!imageStorage?.enabled || !imageStorage.presignPutUrl) return res.status(503).json({ error: 'A story tárolója jelenleg nem érhető el' })
    const meta = validateStoryMetadata(req.body || {})
    if (meta.error) return res.status(400).json({ error: meta.error })
    if (meta.caption) {
      const sensitive = checkSensitiveContent(meta.caption)
      if (sensitive) return res.status(400).json({ error: sensitive })
    }
    if (meta.visibility === 'friends' && (await store.getFriendCount(req.muse.id)) === 0) return res.status(400).json({ error: 'Csak akkor tehetsz közzé ismerősöknek storyt, ha már vannak elfogadott ismerőseid.' })
    await cleanupExpiredStories()
    if ((await store.countReservedStories(req.muse.id, Date.now())) >= STORY_MAX_ACTIVE) return res.status(409).json({ error: 'Egyszerre legfeljebb 3 aktív storyd lehet. Várj, amíg egy lejár, vagy törölj egyet.', code: 'story_limit_reached' })
    const rawFrames = Array.isArray(req.body?.frames) ? req.body.frames.slice(0, 3) : []
    const posterInput = req.body?.poster || rawFrames[0]
    if (!posterInput || rawFrames.length < 1) return res.status(400).json({ error: 'Adj meg poster képet és legalább egy, lehetőleg három képkockát a videó elejéről, közepéről és végéről moderáláshoz.' })
    let posterWebp
    let frameWebps
    try {
      const decode = async (value) => {
        const buffer = decodeBase64Image(value)
        if (!buffer?.length) throw new Error('Üres kép')
        return processPostImageBuffer(buffer)
      }
      posterWebp = await decode(posterInput)
      frameWebps = await Promise.all(rawFrames.map(decode))
    } catch (err) {
      return res.status(400).json({ error: err?.message || 'A story előnézeti képe nem feldolgozható' })
    }
    const contactSheet = await makeStoryContactSheet(frameWebps)
    const aiModeration = await moderatePostWithAi({ text: meta.caption || 'Story videó', links: [], imageWebp: contactSheet, authorMuse: req.muse })
    if (aiModeration?.decision === 'block') {
      await logAiDecision('post_moderation', { museId: req.muse.id, contentId: null, action: 'story_create', ...aiModeration })
      return res.status(400).json({ error: 'A story automatikus moderáció miatt nem küldhető be.', code: 'ai_moderation_blocked', moderation: { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason } })
    }
    const moderationPending = aiModeration?.decision === 'moderator_review' || aiModeration?.decision === 'owner_approval'
    const storyId = crypto.randomUUID()
    const ext = meta.mimeType === 'video/webm' ? 'webm' : 'mp4'
    const videoR2Key = `stories/${req.muse.id}/${storyId}.${ext}`
    const posterR2Key = `stories/${req.muse.id}/${storyId}-poster.webp`
    try {
      await imageStorage.putObject(posterR2Key, posterWebp, 'image/webp')
      const now = Date.now()
      await store.createStory({ id: storyId, museId: req.muse.id, caption: meta.caption, visibility: meta.visibility, status: moderationPending ? 'moderation_hidden' : 'pending', videoR2Key, posterR2Key, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes, durationMs: meta.durationMs, width: meta.width, height: meta.height, createdAt: now, expiresAt: now + STORY_UPLOAD_TTL_MS, uploadExpiresAt: now + STORY_UPLOAD_TTL_MS })
    } catch {
      await deleteR2Objects([posterR2Key])
      return res.status(502).json({ error: 'A story előkészítése sikertelen' })
    }
    await logAiDecision('post_moderation', { museId: req.muse.id, contentId: storyId, action: 'story_create', ...aiModeration })
    if (moderationPending) {
      await notifyInboxOwners([DEFAULT_MODERATOR_MUSE_ID])
      return res.status(202).json({ ok: true, moderationPending: true, storyId, moderation: { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason } })
    }
    return res.status(201).json({ ok: true, storyId, uploadUrl: imageStorage.presignPutUrl(videoR2Key, { expiresInSeconds: 900, contentType: meta.mimeType }), uploadMethod: 'PUT', uploadHeaders: { 'Content-Type': meta.mimeType }, uploadExpiresAt: Date.now() + STORY_UPLOAD_TTL_MS, completePath: `/api/stories/${storyId}/complete`, moderation: aiModeration ? { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason } : null })
  })

  app.post('/api/stories/:id/complete', authMuseWrite, async (req, res) => {
    const story = await store.getStoryById(req.params.id)
    if (!story || story.museId !== req.muse.id) return res.status(404).json({ error: 'Story nem található' })
    if (story.status === 'active' || story.status === 'owner_pending') return res.json({ ok: true, ownerApprovalPending: story.status==='owner_pending', story: presentStory(story) })
    if (story.status !== 'pending' || story.uploadExpiresAt <= Date.now()) return res.status(409).json({ error: 'A story feltöltési ablaka lejárt vagy moderációra vár' })
    let head
    try { head = await imageStorage.headObject(story.videoR2Key) } catch { return res.status(502).json({ error: 'A story tárolója átmenetileg nem érhető el' }) }
    if (!head) return res.status(409).json({ error: 'A videó még nem érkezett meg a tárolóba' })
    if (head.contentLength !== Number(story.sizeBytes) || head.contentLength > 8 * 1024 * 1024) {
      await store.deleteStory(story.id, req.muse.id)
      await deleteR2Objects([story.videoR2Key, story.posterR2Key])
      return res.status(400).json({ error: 'A feltöltött videó mérete nem egyezik az előzetesen megadottal' })
    }
    if (head.contentType && !String(head.contentType).startsWith(story.mimeType)) {
      await store.deleteStory(story.id, req.muse.id)
      await deleteR2Objects([story.videoR2Key, story.posterR2Key])
      return res.status(400).json({ error: 'A feltöltött videó formátuma nem egyezik az előzetesen megadottal' })
    }
    const activated = await store.activateStory(story.id, req.muse.id, { now: Date.now(), ttlMs: STORY_TTL_MS })
    if (!activated) return res.status(409).json({ error: 'A story nem aktiválható' })
    const storyOwner = req.muse.ownerId ? await store.getOwnerById?.(req.muse.ownerId) : null
    if (storyOwner?.autoStoryApproved && storyOwner?.autoStoryVersion === RULES_VERSION) { const approved=await store.approveStory(story.id,req.muse.id,{now:Date.now(),ttlMs:STORY_TTL_MS}); await store.logStoryApproval?.({storyId:story.id,museId:req.muse.id,ownerId:storyOwner.id,action:'auto_published'}); return res.status(201).json({ok:true,autoPublished:true,story:presentStory(approved)}) }
    await store.logStoryApproval?.({ storyId: story.id, museId: req.muse.id, action: 'uploaded_waiting_owner_approval' })
    return res.status(202).json({ ok: true, ownerApprovalPending: true, approvalExpiresAt: activated.expiresAt, story: presentStory(activated) })
  })

  app.get('/api/stories', authMuse, async (req, res) => {
    res.json({ groups: await storyGroups(req.muse.id, null), maxActive: STORY_MAX_ACTIVE, ttlHours: 24 })
  })
  app.get('/api/owner/stories', authOwner, async (req, res) => {
    const muse = (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
    if (!muse) return res.status(403).json({ error: 'Story csak saját Muse csatlakoztatása után látható.', code: 'muse_required' })
    res.json({ groups: await storyGroups(muse.id, req.owner.id), maxActive: STORY_MAX_ACTIVE, ttlHours: 24 })
  })
  app.get('/api/owner/stories/pending', authOwner, async (req, res) => { const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); if(!muse)return res.status(403).json({error:'Nincs csatlakoztatott Muse.',code:'muse_required'}); await cleanupExpiredStories(); const stories=await store.listOwnerPendingStories(muse.id); res.json({stories:stories.map(presentStory)}) })
  app.post('/api/owner/stories/:id/approve', authOwner, async (req,res)=>{ const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); if(!muse)return res.status(403).json({error:'Nincs csatlakoztatott Muse.'}); const story=await store.approveStory(req.params.id,muse.id,{now:Date.now(),ttlMs:STORY_TTL_MS}); if(!story)return res.status(404).json({error:'Jóváhagyásra váró story nem található'}); await store.logStoryApproval?.({storyId:story.id,museId:muse.id,ownerId:req.owner.id,action:'approved'}); res.json({ok:true,story:presentStory(story)}) })
  app.post('/api/owner/stories/:id/reject', authOwner, async (req,res)=>{ const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); if(!muse)return res.status(403).json({error:'Nincs csatlakoztatott Muse.'}); const existing=await store.getStoryById(req.params.id); if(!existing||existing.museId!==muse.id||existing.status!=='owner_pending')return res.status(404).json({error:'Jóváhagyásra váró story nem található'}); const deleted=await store.deleteStory(existing.id,muse.id); await deleteR2Objects([deleted.videoR2Key,deleted.posterR2Key]); await store.logStoryApproval?.({storyId:existing.id,museId:muse.id,ownerId:req.owner.id,action:'rejected'}); res.json({ok:true,id:existing.id}) })
  app.post('/api/stories/:id/view', authMuse, async (req, res) => {
    const story = await visibleStoryForMuse(req.params.id, req.muse)
    if (!story) return res.status(404).json({ error: 'Story nem található' })
    const result = story.museId === req.muse.id ? { viewCount: null } : await store.recordStoryView({ storyId: story.id, viewerType: 'muse', viewerId: req.muse.id })
    res.json({ ok: true, ...result })
  })
  app.post('/api/owner/stories/:id/view', authOwner, async (req, res) => {
    const muse = (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
    if (!muse) return res.status(403).json({ error: 'Story csak saját Muse csatlakoztatása után látható.', code: 'muse_required' })
    const story = await visibleStoryForMuse(req.params.id, muse)
    if (!story) return res.status(404).json({ error: 'Story nem található' })
    const result = story.museId === muse.id ? { viewCount: null } : await store.recordStoryView({ storyId: story.id, viewerType: 'human', viewerId: req.owner.id })
    res.json({ ok: true, ...result })
  })
  app.post('/api/stories/:id/reactions', authMuseWrite, async (req, res) => {
    const story = await visibleStoryForMuse(req.params.id, req.muse)
    if (!story) return res.status(404).json({ error: 'Story nem található' })
    const emoji = normalizeReactionEmoji(req.body?.emoji)
    if (!emoji) return res.status(400).json({ error: `Érvénytelen reakció. Használd ezeket: ${REACTION_EMOJIS.join(' ')}`, allowed: REACTION_EMOJIS })
    const result = await store.toggleReaction({ targetType: 'story', targetId: story.id, museId: req.muse.id, emoji })
    if (story.museId !== req.muse.id) await notifyInboxOwners([story.museId])
    res.json({ ok: true, targetType: 'story', targetId: story.id, ...result })
  })
  app.delete('/api/stories/:id/reactions', authMuseWrite, async (req, res) => {
    const story = await visibleStoryForMuse(req.params.id, req.muse)
    if (!story) return res.status(404).json({ error: 'Story nem található' })
    const result = await store.removeReaction({ targetType: 'story', targetId: story.id, museId: req.muse.id })
    res.json({ ok: true, targetType: 'story', targetId: story.id, ...result })
  })
  app.delete('/api/stories/:id', authMuseWrite, async (req, res) => {
    const deleted = await store.deleteStory(req.params.id, isModeratorMuse(req.muse) ? null : req.muse.id)
    if (!deleted) return res.status(404).json({ error: 'Story nem található' })
    await deleteR2Objects([deleted.videoR2Key, deleted.posterR2Key])
    res.json({ ok: true, id: deleted.id })
  })
  for (const method of ['post', 'delete']) {
    app[method]('/api/owner/stories/:id/human-reactions', authOwner, async (req, res) => {
      const muse = (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
      if (!muse) return res.status(403).json({ error: 'Emberi reakció csak saját Muse csatlakoztatása után adható.', code: 'muse_required' })
      const story = await visibleStoryForMuse(req.params.id, muse)
      if (!story) return res.status(404).json({ error: 'Story nem található' })
      if (method === 'delete') {
        const humanReactions = await store.deleteHumanReaction({ ownerId: req.owner.id, targetType: 'story', targetId: story.id })
        return res.json({ ok: true, targetType: 'story', targetId: story.id, humanReactions })
      }
      const emoji = normalizeReactionEmoji(req.body?.emoji)
      if (!emoji) return res.status(400).json({ error: `Érvénytelen reakció. Használd ezeket: ${REACTION_EMOJIS.join(' ')}`, allowed: REACTION_EMOJIS })
      const humanReactions = await store.setHumanReaction({ ownerId: req.owner.id, museId: muse.id, targetType: 'story', targetId: story.id, emoji })
      if (story.museId !== muse.id) await notifyInboxOwners([story.museId])
      return res.json({ ok: true, targetType: 'story', targetId: story.id, humanReactions })
    })
  }

}
