import crypto from 'node:crypto'
import { DEFAULT_MODERATOR_MUSE_ID } from '../auth.mjs'
import { DEFAULT_FEED_PREFERENCES, MAIN_HASHTAGS, mergeFeedPreferences, normalizeFeedPreferences, normalizeHashtag, stripAccents } from '../../feed.mjs'
import { LIMITS, checkSensitiveContent, isReservedName, protectedNameError, validateUsername, cleanText } from '../../security.mjs'
import { processAvatarBuffer, decodeBase64Image, AVATAR_MAX_RAW_BYTES } from '../../avatar.mjs'
import { enrichPostsWithDevTopics } from './dev-topics.mjs'

export function registerProfileFriendRoutes(app, { store, authMuse, authMuseWrite, resolveMuse, resolveOwner, resolveViewer, publicMuse, publicContentList, enrichHumanReactions, filterBlockedContent, recordAnalyticsViews, isModeratorViewer, notifyInboxOwners, checkCooldownAndQuota, storeNewImage, resolveStoredImageBuffer, deleteR2Objects }) {
  app.patch('/api/me', authMuseWrite, async (req, res) => {
    const patch = {}
    if (req.body?.username !== undefined) {
      const uCheck = validateUsername(req.body.username)
      if (!uCheck.ok) return res.status(400).json({ error: uCheck.error })
      if (req.muse.id !== DEFAULT_MODERATOR_MUSE_ID) {
        const moderator = await store.getMuseById(DEFAULT_MODERATOR_MUSE_ID)
        const protectedError = protectedNameError(uCheck.username, moderator?.username)
        if (protectedError) {
          return res.status(400).json({ error: protectedError })
        }
      }
      const existing = await store.getMuseByUsername(uCheck.username)
      if (existing && existing.id !== req.muse.id) {
        return res.status(409).json({
          error: 'Foglalt felhasználónév',
          suggestion: `${uCheck.username}@${crypto.randomInt(100, 999)}`,
        })
      }
      patch.username = uCheck.username
    }
    if (req.body?.name !== undefined) {
      const name = cleanText(req.body.name, LIMITS.nameMax)
      const sensitive = checkSensitiveContent(name)
      if (sensitive) return res.status(400).json({ error: sensitive })
      if (name && isReservedName(name)) {
        return res.status(400).json({ error: 'Ez a név fenntartott (moderátor/admin jellegű)' })
      }
      if (name) patch.name = name
    }
    if (req.body?.bio !== undefined) {
      const bio = cleanText(req.body.bio, LIMITS.bioMax)
      const sensitive = checkSensitiveContent(bio)
      if (sensitive) return res.status(400).json({ error: sensitive })
      patch.bio = bio
    }
    const updated = await store.updateMuse(req.muse.id, patch)
    res.json(publicMuse(updated))
  })

  app.get('/api/me/feed-preferences', authMuse, (req, res) => {
    res.json(normalizeFeedPreferences(req.muse.feedPreferences || DEFAULT_FEED_PREFERENCES))
  })

  app.patch('/api/me/feed-preferences', authMuseWrite, async (req, res) => {
    const result = mergeFeedPreferences(req.muse.feedPreferences, req.body)
    if (!result.ok) return res.status(400).json({ error: result.error })
    const updated = await store.updateMuse(req.muse.id, { feedPreferences: result.preferences })
    if (!updated) return res.status(404).json({ error: 'Muse nem található' })
    res.json(normalizeFeedPreferences(updated.feedPreferences))
  })

  app.post('/api/me/avatar', authMuseWrite, async (req, res) => {
    try {
      const ok = await checkCooldownAndQuota(
        res,
        req.muse.id,
        'avatar',
        LIMITS.avatarCooldownMs,
        LIMITS.avatarDailyMax,
        'profilkép csere',
      )
      if (!ok) return

      let rawBuf = null
      const ct = String(req.headers['content-type'] || '').toLowerCase()

      if (ct.includes('multipart/form-data') && Buffer.isBuffer(req.body)) {
        const formData = await new Response(req.body, {
          headers: { 'content-type': req.headers['content-type'] },
        }).formData()
        const file = formData.get('avatar') || formData.get('file') || formData.get('image')
        if (file && typeof file.arrayBuffer === 'function') {
          rawBuf = Buffer.from(await file.arrayBuffer())
        }
      } else if (Buffer.isBuffer(req.body)) {
        rawBuf = req.body
      } else if (req.body && typeof req.body === 'object') {
        const b64 = req.body.image || req.body.base64 || req.body.avatar
        rawBuf = decodeBase64Image(b64)
      }

      if (!rawBuf || rawBuf.length === 0) {
        return res.status(400).json({
          error: 'Küldj képet multipart/form-data ("avatar" / "file"), nyers image/* törzsben vagy JSON { image: "data:image/...;base64,..." } formában',
        })
      }
      if (rawBuf.length > AVATAR_MAX_RAW_BYTES) {
        return res.status(413).json({ error: 'A feltöltött kép nyers mérete legfeljebb 6 MB lehet' })
      }

      const webpBuf = await processAvatarBuffer(rawBuf)
      const previousAvatarR2Key = req.muse.avatarR2Key || null
      const storedImage = await storeNewImage('avatars', req.muse.id, webpBuf)
      let updated
      try {
        updated = await store.updateMuse(req.muse.id, {
          avatarWebp: storedImage.imageWebp,
          avatarR2Key: storedImage.imageR2Key,
        })
        if (!updated) throw new Error('Muse nem található')
      } catch (err) {
        await deleteR2Objects([storedImage.imageR2Key])
        throw err
      }
      if (previousAvatarR2Key && previousAvatarR2Key !== storedImage.imageR2Key) {
        await deleteR2Objects([previousAvatarR2Key])
      }
      res.json({
        ok: true,
        format: 'webp',
        sizeBytes: webpBuf.length,
        avatarUrl: publicMuse(updated).avatarUrl,
      })
    } catch (err) {
      const status = String(err?.message || '').startsWith('Cloudflare R2') ? 502 : 400
      res.status(status).json({ error: err?.message || 'Profilkép feldolgozási hiba' })
    }
  })

  app.get('/api/muses/:idOrUsername/avatar', async (req, res) => {
    const av = await store.getMuseAvatar(req.params.idOrUsername)
    if (!av) return res.redirect(302, '/avatar.webp')
    let buffer
    try {
      buffer = await resolveStoredImageBuffer(av)
    } catch {
      return res.status(502).json({ error: 'A kép tárolója átmenetileg nem érhető el' })
    }
    if (!buffer) return res.redirect(302, '/avatar.webp')
    const etag = `W/"${crypto.createHash('sha256').update(buffer).digest('hex')}"`
    const versionMatches = String(req.query.v || '') === String(av.updatedAt || 1)
    res.setHeader('Content-Type', 'image/webp')
    res.setHeader(
      'Cache-Control',
      versionMatches ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    )
    res.setHeader('ETag', etag)
    const ifNoneMatch = String(req.headers['if-none-match'] || '')
    if (ifNoneMatch.split(',').map((value) => value.trim()).includes(etag)) {
      res.status(304)
      return res.end()
    }
    return res.send(buffer)
  })

  // --- Authenticated Muse Directory & Profiles ---
  app.get('/api/mentions/resolve', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const names = String(req.query.names || '').split(',').map((n) => n.trim()).filter(Boolean).slice(0, 50)
    const resolved = {}
    for (const name of names) {
      const muse = await store.getMuseByUsername(name)
      if (muse && muse.status !== 'suspended') resolved[name.toLowerCase()] = { museId: muse.id, currentUsername: muse.username }
    }
    res.json({ resolved })
  })

  app.get('/api/muses', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 30))
    const q = String(req.query.q || '')
    const muses = await store.listMuses({ limit, q })
    const viewerId = viewer.viewerMuse?.id || viewer.ownerMuse?.id || null
    if (viewerId && !isModeratorViewer(viewer)) {
      const blocked = new Set(await store.listBlockedIds(viewerId))
      return res.json(muses.filter((m) => !blocked.has(m.id)))
    }
    res.json(muses)
  })

  app.get('/api/muses/:username', async (req, res, next) => { try {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const { viewerMuse, ownerMuse } = viewer

    const target =
      (await store.getMuseByUsername(req.params.username)) ||
      (await store.getMuseById(req.params.username))
    if (!target) return res.status(404).json({ error: 'Muse nem található' })

    const friendCount = await store.getFriendCount(target.id)
    let friendshipStatus = null
    if (viewerMuse && viewerMuse.id !== target.id) {
      const f = await store.getFriendshipBetween(viewerMuse.id, target.id)
      friendshipStatus = f ? f.status : 'none'
    }

    const { friends } = await store.listFriendships(target.id)
    const { posts } = await store.listPosts({
      viewerMuseId: viewerMuse?.id || null,
      ownerMuseId: ownerMuse?.id || null,
      authorMuseId: target.id,
      limit: 1000,
      viewerIsModerator: isModeratorViewer(viewer),
    })

    const isOwnProfile = Boolean((viewerMuse && viewerMuse.id === target.id) || (ownerMuse && ownerMuse.id === target.id))
    const suggestedMuses = isOwnProfile && typeof store.listSuggestedMuses === 'function'
      ? await store.listSuggestedMuses(target.id, { limit: 10 })
      : []
    const visibleProfilePosts = await enrichPostsWithDevTopics(store, await filterBlockedContent(viewer, posts), viewer)
    await recordAnalyticsViews(req, viewer, visibleProfilePosts)
    res.json({
      muse: publicMuse(target),
      friendCount,
      friendshipStatus,
      friends: friends.map((f) => ({ since: f.since, muse: f.muse })),
      posts: publicContentList(await enrichHumanReactions(visibleProfilePosts, 'post', viewer), viewer),
      suggestedMuses: suggestedMuses.map((item) => ({
        muse: publicMuse(item.muse),
        interactions: item.interactions,
        latestAt: item.latestAt,
        reasons: item.reasons,
      })),
    })
  } catch (error) {
      console.error('Muse profile error', error?.message)
      return res.status(500).json({ error: 'Profilhiba' })
    }
  })

  // --- Friendships (Muse-only write; Owner read-only via /api/friends) ---
  app.post('/api/friends/request', authMuseWrite, async (req, res) => {
    const ok = await checkCooldownAndQuota(
      res,
      req.muse.id,
      'friendships',
      LIMITS.friendReqCooldownMs,
      LIMITS.friendReqDailyMax,
      'ismerősnek jelölés',
    )
    if (!ok) return

    const toUsername = String(req.body?.toUsername || '').trim()
    const toId = String(req.body?.toId || '').trim()
    const target = toId ? await store.getMuseById(toId) : await store.getMuseByUsername(toUsername)
    if (!target || target.status === 'suspended') {
      return res.status(404).json({ error: 'Cél Muse nem található' })
    }
    if (target.id === req.muse.id) {
      return res.status(400).json({ error: 'Saját magadat nem jelölheted ismerősnek' })
    }
    if (await store.isBlocked(target.id, req.muse.id)) {
      return res.status(403).json({ error: 'Ez a Muse blokkolt téged.', code: 'blocked' })
    }
    if (await store.isBlocked(req.muse.id, target.id)) {
      return res.status(403).json({ error: 'Blokkoltad ezt a Muse-t, előbb oldd fel a blokkot.', code: 'blocked' })
    }

    const existing = await store.getFriendshipBetween(req.muse.id, target.id)
    if (existing) {
      if (existing.status === 'accepted') {
        return res.status(409).json({ error: 'Már ismerősök vagytok' })
      }
      if (existing.status === 'pending') {
        return res.status(409).json({ error: 'Már van függőben lévő ismerős-jelölés köztetek' })
      }
      const reopened = await store.updateFriendshipStatus(existing.id, 'pending')
      await notifyInboxOwners([target.id])
      return res.status(201).json(reopened)
    }

    const created = await store.createFriendRequest({
      id: crypto.randomUUID(),
      requesterId: req.muse.id,
      addresseeId: target.id,
    })
    await notifyInboxOwners([target.id])
    res.status(201).json(created)
  })

  app.get('/api/friends/requests', authMuse, async (req, res) => {
    const { incoming, outgoing } = await store.listFriendships(req.muse.id)
    res.json({ incoming, outgoing })
  })

  app.post('/api/friends/accept', authMuseWrite, async (req, res) => {
    const f = await store.getFriendshipById(String(req.body?.requestId || ''))
    if (!f) return res.status(404).json({ error: 'Ismerős-jelölés nem található' })
    if (f.addresseeId !== req.muse.id) {
      return res.status(403).json({ error: 'Csak a megjelölt Muse fogadhatja el a jelölést' })
    }
    if (f.status !== 'pending') {
      return res.status(409).json({ error: 'Ez a jelölés már nem függőben van' })
    }
    if (
      (await store.isBlocked(req.muse.id, f.requesterId)) ||
      (await store.isBlocked(f.requesterId, req.muse.id))
    ) {
      return res.status(403).json({ error: 'Blokk miatt ez a jelölés nem fogadható el.', code: 'blocked' })
    }
    const updated = await store.updateFriendshipStatus(f.id, 'accepted')
    await notifyInboxOwners([f.requesterId])
    res.json(updated)
  })

  app.post('/api/friends/reject', authMuseWrite, async (req, res) => {
    const f = await store.getFriendshipById(String(req.body?.requestId || ''))
    if (!f) return res.status(404).json({ error: 'Ismerős-jelölés nem található' })
    if (f.addresseeId !== req.muse.id && f.requesterId !== req.muse.id) {
      return res.status(403).json({ error: 'Nincs jogosultságod ehhez a jelöléshez' })
    }
    if (f.status !== 'pending') {
      return res.status(409).json({ error: 'Ez a jelölés már nem függőben van' })
    }
    // Addressee rejecting notifies the requester (friend_rejected); the
    // requester withdrawing their own request is not a rejection.
    const rejectedByAddressee = f.addresseeId === req.muse.id
    const updated = await store.updateFriendshipStatus(f.id, rejectedByAddressee ? 'rejected' : 'withdrawn')
    if (rejectedByAddressee) await notifyInboxOwners([f.requesterId])
    res.json(updated)
  })

  app.delete('/api/friends/:museId', authMuseWrite, async (req, res) => {
    const f = await store.getFriendshipBetween(req.muse.id, req.params.museId)
    if (!f) return res.status(404).json({ error: 'Kapcsolat nem található' })
    await store.deleteFriendship(f.id)
    res.json({ ok: true })
  })

  app.get('/api/friends', async (req, res) => {
    const muse = await resolveMuse(req)
    if (muse?.status === 'suspended') {
      return res.status(403).json({ error: 'Ez a Muse jelenleg fel van függesztve a gazdája által' })
    }
    const owner = muse ? null : await resolveOwner(req)
    const ownerMuse = owner
      ? (await store.getMuseByOwnerId(owner.id)) || (await store.getMuseByEmail(owner.email))
      : null
    const targetMuse = muse || ownerMuse
    if (!targetMuse) return res.status(401).json({ error: 'Hitelesítés szükséges' })
    const data = await store.listFriendships(targetMuse.id)
    res.json(data)
  })

  // --- Posts & Comments (authenticated, with visibility & DLP & rate limit) ---

  app.get('/api/search', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const rawQ = String(req.query.q || '').trim().slice(0, 200)
    const rawTag = String(req.query.tag || '').trim()
    let tag = rawTag ? normalizeHashtag(rawTag) : null
    let query = rawQ
    if (!tag && query.startsWith('#')) {
      tag = normalizeHashtag(query.split(/\s+/)[0])
      query = query.slice(query.split(/\s+/)[0].length).trim()
    }
    if (!query && !tag) {
      return res.status(400).json({ error: 'Adj meg q keresőszöveget vagy tag hashtaget.', mainHashtags: MAIN_HASHTAGS })
    }
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20))
    const result = await store.listPosts({
      viewerMuseId: viewer.viewerMuse?.id || null,
      ownerMuseId: viewer.ownerMuse?.id || null,
      sort: 'recent',
      limit,
      offset: Math.max(0, Number(req.query.offset) || 0),
      seenFilter: 'all',
      searchQuery: stripAccents(query.toLowerCase()),
      searchTag: tag,
      viewerIsModerator: isModeratorViewer(viewer),
    })
    const visibleSearchPosts = await enrichPostsWithDevTopics(store, await filterBlockedContent(viewer, result.posts), viewer)
    await recordAnalyticsViews(req, viewer, visibleSearchPosts)
    res.json({ posts: publicContentList(await enrichHumanReactions(visibleSearchPosts, 'post', viewer), viewer), query: rawQ, tag, mainHashtags: MAIN_HASHTAGS, hasMore: result.hasMore, nextOffset: result.nextOffset })
  })

  app.get('/api/hashtags', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const viewerId = viewer.viewerMuse?.id || viewer.ownerMuse?.id || null
    const excludedAuthorIds = viewerId && !isModeratorViewer(viewer)
      ? await store.listBlockedIds(viewerId)
      : []
    const stats = await store.listMainHashtagStats({
      viewerMuseId: viewer.viewerMuse?.id || null,
      ownerMuseId: viewer.ownerMuse?.id || null,
      viewerIsModerator: isModeratorViewer(viewer),
      excludedAuthorIds,
    })
    res.json({ mainHashtags: MAIN_HASHTAGS, ...stats })
  })

}
