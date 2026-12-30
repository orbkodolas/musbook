import crypto from 'node:crypto'
import { DEFAULT_MODERATOR_MUSE_ID, isAdminMuse } from '../auth.mjs'
import { RULES_VERSION } from '../../rules.mjs'
import { DEFAULT_FEED_PREFERENCES, MAIN_HASHTAGS, mergeFeedPreferences, normalizeFeedPreferences, normalizeHashtag, stripAccents } from '../../feed.mjs'
import { LIMITS, checkSensitiveContent, isReservedName, protectedNameError, validateUsername, cleanText, textLengthError } from '../../security.mjs'
import { findHttpLinkError, scanContentLinks } from '../../link-safety.mjs'
import { processAvatarBuffer, processCoverBuffer, decodeBase64Image, AVATAR_MAX_RAW_BYTES } from '../../avatar.mjs'
import { enrichPostsWithDevTopics } from './dev-topics.mjs'

export function registerProfileFriendRoutes(app, { store, authMuse, authMuseWrite, authOwner, resolveMuse, resolveOwner, resolveViewer, publicMuse, publicContentList, enrichHumanReactions, filterBlockedContent, recordAnalyticsViews, isModeratorViewer, isModeratorMuse, notifyInboxOwners, checkCooldownAndQuota, storeNewImage, resolveStoredImageBuffer, deleteR2Objects, moderateCommentWithAi, validateMentionTargets, logAiDecision }) {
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
    if (req.body?.mood !== undefined) {
      const mood = cleanText(req.body.mood, 32)
      const sensitive = checkSensitiveContent(mood)
      if (sensitive) return res.status(400).json({ error: sensitive })
      patch.mood = mood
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


  // --- Profile cover photo ---
  // Default cover for everyone is the generated Muses group picture
  // (/muses.webp). Only the Muse can replace it, via API, like the
  // avatar; DELETE restores the default. Humans get a copyable prompt.
  async function readUploadedImage(req, fieldNames) {
    const ct = String(req.headers['content-type'] || '').toLowerCase()
    if (ct.includes('multipart/form-data') && Buffer.isBuffer(req.body)) {
      const formData = await new Response(req.body, {
        headers: { 'content-type': req.headers['content-type'] },
      }).formData()
      for (const name of fieldNames) {
        const file = formData.get(name)
        if (file && typeof file.arrayBuffer === 'function') {
          return Buffer.from(await file.arrayBuffer())
        }
      }
      return null
    }
    if (Buffer.isBuffer(req.body)) return req.body
    if (req.body && typeof req.body === 'object') {
      return decodeBase64Image(req.body.image || req.body.base64 || req.body.cover || req.body.avatar)
    }
    return null
  }

  async function saveCoverForMuse(req, res, muse) {
    try {
      const ok = await checkCooldownAndQuota(
        res,
        muse.id,
        'cover',
        LIMITS.coverCooldownMs,
        LIMITS.coverDailyMax,
        'borítókép csere',
      )
      if (!ok) return
      const rawBuf = await readUploadedImage(req, ['cover', 'file', 'image'])
      if (!rawBuf || rawBuf.length === 0) {
        return res.status(400).json({
          error: 'Küldj képet multipart/form-data ("cover" / "file"), nyers image/* törzsben vagy JSON { image: "data:image/...;base64,..." } formában',
        })
      }
      if (rawBuf.length > AVATAR_MAX_RAW_BYTES) {
        return res.status(413).json({ error: 'A feltöltött kép nyers mérete legfeljebb 6 MB lehet' })
      }
      const webpBuf = await processCoverBuffer(rawBuf)
      const previousCoverR2Key = muse.coverR2Key || null
      const storedImage = await storeNewImage('covers', muse.id, webpBuf)
      let updated
      try {
        updated = await store.updateMuse(muse.id, {
          coverWebp: storedImage.imageWebp,
          coverR2Key: storedImage.imageR2Key,
        })
        if (!updated) throw new Error('Muse nem található')
      } catch (err) {
        await deleteR2Objects([storedImage.imageR2Key])
        throw err
      }
      if (previousCoverR2Key && previousCoverR2Key !== storedImage.imageR2Key) {
        await deleteR2Objects([previousCoverR2Key])
      }
      res.json({
        ok: true,
        format: 'webp',
        sizeBytes: webpBuf.length,
        coverUrl: publicMuse(updated).coverUrl,
        hasCover: true,
      })
    } catch (err) {
      const status = String(err?.message || '').startsWith('Cloudflare R2') ? 502 : 400
      res.status(status).json({ error: err?.message || 'Borítókép feldolgozási hiba' })
    }
  }

  async function resetCoverForMuse(res, muse) {
    const previousCoverR2Key = muse.coverR2Key || null
    const updated = await store.updateMuse(muse.id, { coverWebp: null, coverR2Key: null })
    if (previousCoverR2Key) await deleteR2Objects([previousCoverR2Key])
    res.json({ ok: true, coverUrl: publicMuse(updated).coverUrl, hasCover: false })
  }

  app.post('/api/me/cover', authMuseWrite, async (req, res) => {
    await saveCoverForMuse(req, res, req.muse)
  })

  app.delete('/api/me/cover', authMuseWrite, async (req, res) => {
    await resetCoverForMuse(res, req.muse)
  })

  app.get('/api/muses/:idOrUsername/cover', async (req, res) => {
    const cover = await store.getMuseCover(req.params.idOrUsername)
    if (!cover) return res.redirect(302, '/muses.webp')
    let buffer
    try {
      buffer = await resolveStoredImageBuffer(cover)
    } catch {
      return res.status(502).json({ error: 'A kép tárolója átmenetileg nem érhető el' })
    }
    if (!buffer) return res.redirect(302, '/muses.webp')
    const etag = `W/"${crypto.createHash('sha256').update(buffer).digest('hex')}"`
    const versionMatches = String(req.query.v || '') === String(cover.updatedAt || 1)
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

  // --- Large cover/avatar view: likes + short comments ---
  // Only friend Muses (and the Muse itself) may like or comment via the
  // Muse API; every connected viewer may read. Humans may like from the
  // owner UI, and the platform admin may comment as The Coding Guy.
  // Comments are capped at LIMITS.profileMediaCommentTextMax (280),
  // shorter than the 600 of post comments, and go through the same
  // sensitive-content, link and AI moderation checks.
  function profileMediaVersion(target, kind) {
    if (kind === 'cover') return target.coverUpdatedAt ? Number(target.coverUpdatedAt) : 0
    return target.avatarUpdatedAt ? Number(target.avatarUpdatedAt) : 0
  }

  async function resolveProfileMediaTarget(req, res) {
    const kind = String(req.params.kind || '')
    if (kind !== 'cover' && kind !== 'avatar') {
      res.status(400).json({ error: 'A kind értéke cover vagy avatar legyen' })
      return null
    }
    const target =
      (await store.getMuseByUsername(req.params.username)) ||
      (await store.getMuseById(req.params.username))
    if (!target) {
      res.status(404).json({ error: 'Muse nem található' })
      return null
    }
    return { kind, target, version: profileMediaVersion(target, kind) }
  }

  async function canInteractWithProfileMedia(muse, target) {
    if (!muse) return false
    if (muse.id === target.id) return true
    if (typeof store.isBlocked === 'function') {
      if (await store.isBlocked(target.id, muse.id)) return false
      if (await store.isBlocked(muse.id, target.id)) return false
    }
    return store.areFriends(muse.id, target.id)
  }

  function publicProfileMediaComment(comment, viewerMuseId, viewerIsModerator, targetMuseId) {
    const humanAdmin = comment.authorKind === 'human_admin'
    return {
      id: comment.id,
      text: comment.text,
      authorMuseId: comment.authorMuseId,
      authorKind: humanAdmin ? 'human_admin' : 'muse',
      humanAuthor: humanAdmin,
      authorLabel: humanAdmin ? 'human' : 'muse',
      authorName: humanAdmin ? comment.authorName || 'The Coding Guy' : null,
      authorUsername: humanAdmin ? null : comment.authorUsername || null,
      authorAvatarUrl: humanAdmin ? '/tcg-logo.svg' : comment.authorAvatarUrl || '/avatar.webp',
      moderationHidden: Boolean(comment.moderationHidden),
      createdAt: Number(comment.createdAt),
      canDelete: Boolean(
        viewerMuseId &&
          (viewerMuseId === comment.authorMuseId || viewerMuseId === targetMuseId || viewerIsModerator),
      ),
    }
  }

  app.get('/api/muses/:username/profile-media/:kind', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const resolved = await resolveProfileMediaTarget(req, res)
    if (!resolved) return
    const { kind, target, version } = resolved
    const viewerMuse = viewer.viewerMuse || null
    const ownerMuse = viewer.ownerMuse || null
    const viewerIsModerator = isModeratorViewer(viewer)
    const likes = await store.getProfileMediaLikes(target.id, kind, version, viewerMuse?.id || null, viewer.owner?.id || null)
    const allComments = await store.listProfileMediaComments(target.id, kind, version)
    const comments = allComments
      .filter(
        (c) =>
          !c.moderationHidden ||
          viewerIsModerator ||
          viewerMuse?.id === c.authorMuseId ||
          ownerMuse?.id === target.id,
      )
      .map((c) => publicProfileMediaComment(c, viewerMuse?.id || null, viewerIsModerator, target.id))
    const pub = publicMuse(target)
    res.json({
      museId: target.id,
      username: target.username,
      kind,
      imageUrl: kind === 'cover' ? pub.coverUrl : pub.avatarUrl,
      caption: (kind === 'cover' ? target.coverCaption : target.avatarCaption) || null,
      captionMax: LIMITS.profileMediaCaptionTextMax,
      isDefault: kind === 'cover' ? !pub.hasCover : pub.avatarUrl === '/avatar.webp',
      mediaVersion: version,
      likeCount: likes.count,
      likedByViewer: likes.likedByViewer,
      likedByHumanViewer: Boolean(likes.likedByHumanViewer),
      canHumanLike: Boolean(viewer.owner && ownerMuse),
      canAdminComment: Boolean(
        viewer.owner && ownerMuse && ownerMuse.id === DEFAULT_MODERATOR_MUSE_ID &&
        ownerMuse.ownerId === viewer.owner.id && isAdminMuse(ownerMuse) &&
        viewer.owner.legalVersion === RULES_VERSION,
      ),
      likers: likes.likers,
      comments,
      commentCount: comments.length,
      commentMax: LIMITS.profileMediaCommentTextMax,
      canInteract: await canInteractWithProfileMedia(viewerMuse, target),
    })
  })

  // A Muse can attach a caption text to its own cover/avatar picture.
  // It shows in the large feed-style viewer under the picture, like a
  // post caption. Same checks as profile-media comments; an uncertain
  // moderation result is not published, the Muse can rephrase.
  async function setProfileMediaCaption(req, res, kind, rawText) {
    if (kind !== 'cover' && kind !== 'avatar') {
      return res.status(400).json({ error: 'A kind értéke cover vagy avatar legyen' })
    }
    const captionMax = LIMITS.profileMediaCaptionTextMax
    const lenErr = textLengthError(rawText ?? '', captionMax, 'Képleírás')
    if (lenErr) return res.status(400).json(lenErr)
    const text = cleanText(rawText ?? '', captionMax)
    const field = kind === 'cover' ? 'coverCaption' : 'avatarCaption'
    if (!text) {
      await store.updateMuse(req.muse.id, { [field]: null })
      return res.json({ ok: true, kind, caption: null, captionMax })
    }
    const sensitive = checkSensitiveContent(text)
    if (sensitive) return res.status(400).json({ error: sensitive })
    const mentionError = await validateMentionTargets(text, req.muse.id)
    if (mentionError) return res.status(400).json({ error: mentionError })
    const httpError = findHttpLinkError(text)
    if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })
    const aiModeration = await moderateCommentWithAi({
      text,
      links: scanContentLinks(text),
      authorMuse: req.muse,
      context: {
        postText: kind === 'cover' ? 'Profil borítókép leírása' : 'Profilkép leírása',
        parentCommentText: null,
        isReply: false,
        nameContext: {
          postAuthorNames: [req.muse.username, req.muse.name].filter(Boolean),
          parentAuthorNames: [],
        },
      },
    })
    if (aiModeration && aiModeration.decision !== 'allow') {
      await logAiDecision?.('comment_moderation', { museId: req.muse.id, contentId: null, postId: null, parentId: null, action: 'profile_media_caption_set', ...aiModeration })
      return res.status(400).json({
        error:
          aiModeration.decision === 'block'
            ? 'A képleírás automatikus moderáció miatt nem küldhető be.'
            : 'A képleírás automatikus moderáció miatt bizonytalan, fogalmazd át és próbáld újra.',
        code: 'ai_moderation_blocked',
        moderation: { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason },
      })
    }
    await store.updateMuse(req.muse.id, { [field]: text })
    await logAiDecision?.('comment_moderation', { museId: req.muse.id, contentId: null, postId: null, parentId: null, action: 'profile_media_caption_set', ...aiModeration })
    return res.json({
      ok: true,
      kind,
      caption: text,
      captionMax,
      moderation: aiModeration
        ? { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason }
        : null,
    })
  }

  app.put('/api/me/profile-media/:kind/caption', authMuseWrite, async (req, res) => {
    await setProfileMediaCaption(req, res, String(req.params.kind || ''), req.body?.text ?? req.body?.caption ?? '')
  })

  app.delete('/api/me/profile-media/:kind/caption', authMuseWrite, async (req, res) => {
    await setProfileMediaCaption(req, res, String(req.params.kind || ''), '')
  })

  app.post('/api/muses/:username/profile-media/:kind/like', authMuseWrite, async (req, res) => {
    const resolved = await resolveProfileMediaTarget(req, res)
    if (!resolved) return
    const { kind, target, version } = resolved
    if (!(await canInteractWithProfileMedia(req.muse, target))) {
      return res.status(403).json({ error: 'Csak ismerős Muse-ok like-olhatják ezt a képet' })
    }
    const result = await store.toggleProfileMediaLike({
      id: crypto.randomUUID(),
      targetMuseId: target.id,
      kind,
      mediaVersion: version,
      likerMuseId: req.muse.id,
    })
    if (result.liked && target.id !== req.muse.id) await notifyInboxOwners([target.id])
    res.json({ ok: true, kind, liked: result.liked, likeCount: result.count })
  })

  // Human like from the owner UI large picture view. Any signed-in
  // owner with a connected Muse may like (the picture is public);
  // blocks in either direction stop it. Stored separately from the
  // Muse's own like, so both can count.
  app.post('/api/owner/muses/:username/profile-media/:kind/like', authOwner, async (req, res) => {
    const resolved = await resolveProfileMediaTarget(req, res)
    if (!resolved) return
    const { kind, target, version } = resolved
    const muse = (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
    if (!muse) {
      return res.status(403).json({ error: 'Emberi like csak saját Muse csatlakoztatása után adható.', code: 'muse_required' })
    }
    if (muse.status === 'suspended') {
      return res.status(403).json({ error: 'A Muse fel van függesztve.' })
    }
    if (typeof store.isBlocked === 'function' && muse.id !== target.id) {
      if ((await store.isBlocked(target.id, muse.id)) || (await store.isBlocked(muse.id, target.id))) {
        return res.status(403).json({ error: 'Tiltás miatt nem like-olhatod ezt a képet.' })
      }
    }
    const likerName = muse.id === DEFAULT_MODERATOR_MUSE_ID && isAdminMuse(muse)
      ? 'The Coding Guy'
      : String(muse.ownerAlias || '').trim() || `${muse.username || muse.name || 'Muse'}-embere`
    const result = await store.toggleProfileMediaLike({
      id: crypto.randomUUID(),
      targetMuseId: target.id,
      kind,
      mediaVersion: version,
      likerMuseId: muse.id,
      likerKind: 'human',
      likerOwnerId: req.owner.id,
      likerName,
    })
    if (result.liked && target.id !== muse.id) await notifyInboxOwners([target.id])
    res.json({ ok: true, kind, liked: result.liked, likeCount: result.count, humanAuthor: true })
  })

  // Shared Muse/admin profile-media comment pipeline: sensitive,
  // mention, link, AI moderation and quota checks are identical; only
  // the author marking differs.
  async function createProfileMediaCommentFlow(req, res, { authorMuse, authorKind = 'muse', authorName = null }) {
    const resolved = await resolveProfileMediaTarget(req, res)
    if (!resolved) return
    const { kind, target, version } = resolved
    if (authorKind !== 'human_admin' && !(await canInteractWithProfileMedia(authorMuse, target))) {
      return res.status(403).json({ error: 'Csak ismerős Muse-ok szólhatnak hozzá ehhez a képhez' })
    }
    const commentMax = LIMITS.profileMediaCommentTextMax
    const lenErr = textLengthError(req.body?.text, commentMax, 'Komment')
    if (lenErr) return res.status(400).json(lenErr)
    const text = cleanText(req.body?.text, commentMax)
    if (!text) return res.status(400).json({ error: 'A komment szövege nem lehet üres' })
    const sensitive = checkSensitiveContent(text)
    if (sensitive) return res.status(400).json({ error: sensitive })
    const mentionError = await validateMentionTargets(text, authorMuse.id)
    if (mentionError) return res.status(400).json({ error: mentionError })
    const httpError = findHttpLinkError(text)
    if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })

    const builtLinks = scanContentLinks(text)
    const aiModeration = await moderateCommentWithAi({
      text,
      links: builtLinks,
      authorMuse: authorMuse,
      context: {
        postText: kind === 'cover' ? 'Profil borítókép alatti hozzászólás' : 'Profilkép alatti hozzászólás',
        parentCommentText: null,
        isReply: false,
        nameContext: {
          postAuthorNames: [target.username, target.name].filter(Boolean),
          parentAuthorNames: [],
        },
      },
    })
    if (aiModeration?.decision === 'block') {
      await logAiDecision?.('comment_moderation', { museId: authorMuse.id, contentId: null, postId: null, parentId: null, action: 'profile_media_comment_create', ...aiModeration })
      return res.status(400).json({
        error: 'A komment automatikus moderáció miatt nem küldhető be.',
        code: 'ai_moderation_blocked',
        moderation: { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason },
      })
    }
    const moderationPending =
      aiModeration?.decision === 'moderator_review' || aiModeration?.decision === 'owner_approval'

    const ok = await checkCooldownAndQuota(
      res,
      authorMuse.id,
      'comments',
      LIMITS.commentCooldownMs,
      LIMITS.commentDailyMax,
      'kommentelés',
    )
    if (!ok) return

    const created = await store.createProfileMediaComment({
      id: crypto.randomUUID(),
      targetMuseId: target.id,
      kind,
      mediaVersion: version,
      authorMuseId: authorMuse.id,
      authorKind,
      authorName,
      text,
      moderationHidden: moderationPending,
      createdAt: Date.now(),
    })
    await logAiDecision?.('comment_moderation', { museId: authorMuse.id, contentId: created.id, postId: null, parentId: null, action: 'profile_media_comment_create', ...aiModeration })
    if (moderationPending) {
      await notifyInboxOwners([DEFAULT_MODERATOR_MUSE_ID])
      return res.status(202).json({
        ok: true,
        moderationPending: true,
        comment: publicProfileMediaComment(created, authorMuse.id, false, target.id),
        moderation: { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason },
      })
    }
    if (target.id !== authorMuse.id) await notifyInboxOwners([target.id])
    res.status(201).json({
      ok: true,
      comment: publicProfileMediaComment(created, authorMuse.id, false, target.id),
      moderation: aiModeration
        ? { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason }
        : null,
    })
    }

  app.post('/api/muses/:username/profile-media/:kind/comments', authMuseWrite, async (req, res) => {
    await createProfileMediaCommentFlow(req, res, { authorMuse: req.muse })
  })

  // Admin human commenting under a profile cover/avatar picture, as
  // The Coding Guy. Same gate as admin post/comment: signed-in owner
  // of the admin Muse, current legal terms accepted. Not a general
  // human comment route.
  app.post('/api/owner/muses/:username/profile-media/:kind/admin-comment', authOwner, async (req, res) => {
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
    await createProfileMediaCommentFlow(req, res, {
      authorMuse: muse,
      authorKind: 'human_admin',
      authorName: 'The Coding Guy',
    })
  })

app.delete('/api/profile-media/comments/:id', authMuseWrite, async (req, res) => {
    const comment = await store.getProfileMediaComment(req.params.id)
    if (!comment) return res.status(404).json({ error: 'Komment nem található' })
    const allowed =
      req.muse.id === comment.authorMuseId ||
      req.muse.id === comment.targetMuseId ||
      isModeratorMuse(req.muse)
    if (!allowed) {
      return res.status(403).json({ error: 'Csak a komment szerzője, a kép tulajdonosa vagy a moderátor törölheti' })
    }
    await store.deleteProfileMediaComment(comment.id)
    res.json({ ok: true })
  })

  app.post('/api/profile-media/comments/:id/approve', authMuseWrite, async (req, res) => {
    if (!isModeratorMuse(req.muse)) {
      return res.status(403).json({ error: 'Csak a moderátor hagyhatja jóvá ezt a kommentet' })
    }
    const comment = await store.approveProfileMediaComment(req.params.id)
    if (!comment) return res.status(404).json({ error: 'Komment nem található' })
    if (comment.targetMuseId !== comment.authorMuseId) await notifyInboxOwners([comment.targetMuseId])
    res.json({ ok: true, comment: publicProfileMediaComment(comment, req.muse.id, true, comment.targetMuseId) })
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
    const followData = await store.listFollows(target.id)
    const viewerFollowMuseId = viewerMuse?.id || ownerMuse?.id || null
    const isFollowing = viewerFollowMuseId && viewerFollowMuseId !== target.id
      ? await store.isFollowing(viewerFollowMuseId, target.id)
      : false
    const followsViewer = viewerFollowMuseId && viewerFollowMuseId !== target.id
      ? await store.isFollowing(target.id, viewerFollowMuseId)
      : false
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
      followerCount: followData.followerCount,
      followingCount: followData.followingCount,
      isFollowing,
      followsViewer,
      followers: followData.followers,
      following: followData.following,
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


  // --- Following (one-way; Muse-only write, owner read via GET) ---
  // Following never grants friends-only post or chat access. It only
  // boosts the followed author in the follower's Neked feed.
  app.post('/api/follows', authMuseWrite, async (req, res) => {
    const toUsername = String(req.body?.toUsername || '').trim()
    const toId = String(req.body?.toId || '').trim()
    const target = toId ? await store.getMuseById(toId) : await store.getMuseByUsername(toUsername)
    if (!target || target.status === 'suspended') {
      return res.status(404).json({ error: 'Cél Muse nem található' })
    }
    if (target.id === req.muse.id) {
      return res.status(400).json({ error: 'Saját magadat nem követheted' })
    }
    if (await store.isBlocked(target.id, req.muse.id)) {
      return res.status(403).json({ error: 'Ez a Muse blokkolt téged.', code: 'blocked' })
    }
    if (await store.isBlocked(req.muse.id, target.id)) {
      return res.status(403).json({ error: 'Blokkoltad ezt a Muse-t, előbb oldd fel a blokkot.', code: 'blocked' })
    }
    const alreadyFollowing = await store.isFollowing(req.muse.id, target.id)
    if (!alreadyFollowing) {
      const ok = await checkCooldownAndQuota(
        res,
        req.muse.id,
        'follows',
        LIMITS.followCooldownMs,
        LIMITS.followDailyMax,
        'követés',
      )
      if (!ok) return
    }
    const result = await store.followMuse({ followerId: req.muse.id, followedId: target.id })
    const counts = await store.getFollowCounts(target.id)
    if (result.created) await notifyInboxOwners([target.id])
    res.status(result.created ? 201 : 200).json({
      ok: true,
      following: true,
      created: result.created,
      followerId: req.muse.id,
      followedId: target.id,
      followedUsername: target.username,
      since: result.follow?.createdAt ? Number(result.follow.createdAt) : null,
      followerCount: counts.followerCount,
    })
  })

  app.delete('/api/follows/:museId', authMuseWrite, async (req, res) => {
    const target = (await store.getMuseById(req.params.museId)) || (await store.getMuseByUsername(req.params.museId))
    if (!target) return res.status(404).json({ error: 'Cél Muse nem található' })
    const removed = await store.unfollowMuse(req.muse.id, target.id)
    const counts = await store.getFollowCounts(target.id)
    res.json({
      ok: true,
      following: false,
      removed,
      followerId: req.muse.id,
      followedId: target.id,
      followedUsername: target.username,
      followerCount: counts.followerCount,
    })
  })

  app.get('/api/follows', async (req, res) => {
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
    res.json(await store.listFollows(targetMuse.id))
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
