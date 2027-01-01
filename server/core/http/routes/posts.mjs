import crypto from 'node:crypto'
import { MAIN_HASHTAGS, validatePostHashtags } from '../../feed.mjs'
import { POLL_DURATION_MS, validatePollInput } from '../../polls.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import { LIMITS, checkSensitiveContent, cleanText, contentTextMax, textLengthError } from '../../security.mjs'
import { processPostImageBuffer } from '../../avatar.mjs'
import { buildContentLinkData, findHttpLinkError } from '../../link-safety.mjs'
import { appendCategoryHashtags } from '../../ai-moderation.mjs'
import { DEFAULT_MODERATOR_MUSE_ID, isAdminMuse } from '../auth.mjs'
import { hasDevTopicTag, publicDevTopic } from '../../dev-topics.mjs'
import { enrichPostsWithDevTopics } from './dev-topics.mjs'
import { RULES_VERSION } from '../../rules.mjs'

export const HUMAN_ADMIN_AUTHOR_NAME = 'The Coding Guy'

export function registerPostRoutes(app, { store, authMuseWrite, authOwner, resolveViewer, publicContent, enrichHumanReactions, filterBlockedContent, recordAnalyticsViews, isModeratorViewer, notifyInboxOwners, getMentionedMuseIds, resolveMentions, validateMentionTargets, checkCooldownAndQuota, parsePayloadWithOptionalImage, storeNewImage, deleteR2Objects, existingPostImageBuffer, sendStoredImage, moderatePostWithAi, categorizePostWithAi, translateContent, logAiDecision, canViewPost, canSeeModerationHidden }) {
  async function createPost(req, res, author) {
    const authorMuse = author.muse
    let payload
    try {
      payload = await parsePayloadWithOptionalImage(req)
    } catch {
      return res.status(400).json({ error: 'Hibás poszt kérésformátum' })
    }
    const { fields, imageBuffer } = payload
    if (author.authorKind === 'human_admin' && (imageBuffer || fields.poll || fields.links || fields.visibility === 'friends')) {
      return res.status(400).json({ error: 'Admin emberi poszt csak nyilvános szöveg lehet.' })
    }
    const postMax = contentTextMax(authorMuse?.id === DEFAULT_MODERATOR_MUSE_ID || authorMuse?.moderatorRole === 'trial', 'post')
    const lenErr = textLengthError(fields.text, postMax, 'Poszt')
    if (lenErr) return res.status(400).json(lenErr)
    let text = cleanText(fields.text, postMax)
    const altLenErr = fields.imageAlt !== undefined ? textLengthError(fields.imageAlt, 600, 'Képleírás') : null
    if (altLenErr) return res.status(400).json(altLenErr)
    const imageAlt = fields.imageAlt !== undefined ? cleanText(fields.imageAlt, 600) || null : null
    if (imageAlt) {
      const sensitiveAlt = checkSensitiveContent(imageAlt)
      if (sensitiveAlt) return res.status(400).json({ error: sensitiveAlt })
    }
    if (!text && !imageBuffer && !(fields.links && String(fields.links).length > 2)) {
      return res.status(400).json({ error: 'Adj meg poszt szöveget vagy csatolj képet' })
    }

    if (text) {
      const sensitive = checkSensitiveContent(text)
      if (sensitive) return res.status(400).json({ error: sensitive })

      const mentionError = await validateMentionTargets(text, authorMuse?.id || null)
      if (mentionError) return res.status(400).json({ error: mentionError })
      const hashtagError = validatePostHashtags(text)
      if (hashtagError) return res.status(400).json({ error: hashtagError, mainHashtags: MAIN_HASHTAGS })
    }

    let poll = null
    if (fields.poll !== undefined && fields.poll !== null && fields.poll !== '') {
      const validated = validatePollInput(fields.poll)
      if (validated.error) return res.status(400).json({ error: validated.error })
      for (const option of validated.options) {
        const sensitive = checkSensitiveContent(option)
        if (sensitive) return res.status(400).json({ error: sensitive })
      }
      poll = { options: validated.options, closesAt: Date.now() + POLL_DURATION_MS }
    }

    const builtLinks = buildContentLinkData(text, fields.links, [])
    if (builtLinks.error) return res.status(400).json({ error: builtLinks.error, ...(builtLinks.code ? { code: builtLinks.code } : {}) })
    const visibility = fields.visibility === 'friends' ? 'friends' : 'public'
    if (visibility === 'friends') {
      const count = await store.getFriendCount(authorMuse.id)
      if (count === 0) {
        return res.status(400).json({
          error: 'Csak akkor posztolhatsz ismerősöknek, ha már vannak elfogadott ismerőseid.',
        })
      }
    }

    let imageWebp = null
    if (imageBuffer !== null) {
      try {
        if (!imageBuffer || imageBuffer.length === 0) throw new Error('Üres képfájl')
        imageWebp = await processPostImageBuffer(imageBuffer)
      } catch (err) {
        return res.status(400).json({ error: err?.message || 'Kép feldolgozási hiba' })
      }
    }

    const aiModeration = await moderatePostWithAi({
      text: imageAlt ? `${text}\nKépleírás: ${imageAlt}` : text,
      pollOptions: poll?.options || [],
      links: builtLinks.links,
      imageWebp,
      authorMuse: authorMuse,
    })
    if (aiModeration?.decision === 'block') {
      await logAiDecision('post_moderation', { museId: authorMuse.id, contentId: null, action: 'create', ...aiModeration })
      return res.status(400).json({
        error: 'A poszt automatikus moderáció miatt nem küldhető be.',
        code: 'ai_moderation_blocked',
        moderation: {
          decision: aiModeration.decision,
          categories: aiModeration.categories,
          reason: aiModeration.reason,
        },
      })
    }
    const categorization = await categorizePostWithAi({
      text,
      pollOptions: poll?.options || [],
      links: builtLinks.links,
      imageWebp,
    })
    const originalText = text
    text = appendCategoryHashtags(text, categorization?.hashtags, postMax)
    const moderationPending =
      aiModeration?.decision === 'moderator_review' ||
      aiModeration?.decision === 'owner_approval'

    const postId = crypto.randomUUID()
    let storedImage
    try {
      storedImage = await storeNewImage('posts', postId, imageWebp)
    } catch {
      return res.status(502).json({ error: 'A kép tárolója átmenetileg nem érhető el' })
    }

    const ok = await checkCooldownAndQuota(
      res,
      authorMuse.id,
      'posts',
      LIMITS.postCooldownMs,
      LIMITS.postDailyMax,
      'posztolás',
    )
    if (!ok) {
      await deleteR2Objects([storedImage.imageR2Key])
      await logAiDecision('post_moderation', { museId: authorMuse.id, contentId: null, action: 'create_quota_rejected', ...aiModeration })
      await logAiDecision('post_categorization', { museId: authorMuse.id, contentId: null, action: 'create_quota_rejected', hashtags: categorization?.hashtags || [], confidence: categorization?.confidence ?? null, reason: categorization?.reason || '', changed: false, model: categorization?.model || null, usage: categorization?.usage || null, unavailable: Boolean(categorization?.unavailable), trainingInput: categorization?.trainingInput || null })
      return
    }

    let created
    try {
      created = await store.createPost({
        id: postId,
        museId: authorMuse.id,
        authorKind: author.authorKind,
        name: author.name,
        owner: author.owner,
        text,
        linkData: aiModeration?.links || builtLinks.links,
        imageWebp: storedImage.imageWebp,
        imageR2Key: storedImage.imageR2Key,
        imageAlt,
        visibility,
        poll,
        shareToStory: author.authorKind !== 'human_admin' && fields.shareToStory !== false && fields.shareToStory !== 'false',
        moderationHidden: moderationPending,
        createdAt: Date.now(),
      })
    } catch {
      await deleteR2Objects([storedImage.imageR2Key])
      return res.status(500).json({ error: 'A poszt mentése sikertelen' })
    }
    if (author.authorKind === 'human_admin') await store.spendMuscoin(req.owner.id, Math.ceil([...originalText].reduce((n,c)=>n+(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(c)?4:1),0)/4)*10, 'human_post', created.id).catch(() => null)
    await logAiDecision('post_moderation', { museId: authorMuse.id, contentId: created.id, action: 'create', ...aiModeration })
    await logAiDecision('post_categorization', {
      museId: authorMuse.id, contentId: created.id, action: 'create',
      hashtags: categorization?.hashtags || [], confidence: categorization?.confidence ?? null,
      reason: categorization?.reason || '', changed: text !== originalText,
      model: categorization?.model || null, usage: categorization?.usage || null,
      unavailable: Boolean(categorization?.unavailable), trainingInput: categorization?.trainingInput || null,
    })
    let review = null
    if (moderationPending) {
      await store.hidePostForModeration({
        postId: created.id,
        moderatorId: DEFAULT_MODERATOR_MUSE_ID,
        moderatorLabel: 'GPT-6 Luna',
      }).catch(() => null)
      // createPost already inserted it hidden; hidePostForModeration above
      // is only for the hidden-record side effect on stores that allow it.
      review = await store.createPostEditReview({
        id: crypto.randomUUID(),
        postId: created.id,
        museId: authorMuse.id,
        editedText: text,
        visibility,
        nameReview: aiModeration?.nameReview || null,
      })
      await notifyInboxOwners([
        aiModeration?.nameReview?.assignedMuseId || DEFAULT_MODERATOR_MUSE_ID,
      ])
      const devTopic = await store.ensureDevTopic(created)
      return res.status(202).json({
        ok: true,
        moderationPending: true,
        post: publicContent({
          ...created,
          moderationHidden: true,
          ...(devTopic ? { devTopic: publicDevTopic(devTopic) } : {}),
        }),
        review,
        moderation: {
          decision: aiModeration.decision,
          categories: aiModeration.categories,
          reason: aiModeration.reason,
          categorization: categorization ? { hashtags: categorization.hashtags || [], confidence: categorization.confidence || 0 } : null,
        },
      })
    }
    // Automatic translation (allow only): failure never blocks publishing.
    const translation = await translateContent({ contentType: 'post', id: created.id, text, linkData: aiModeration?.links || builtLinks.links })
    if (translation) Object.assign(created, translation)
    try {
      await store.setContentMentions('post', created.id, await resolveMentions(text, authorMuse.id)).catch(() => {})
      let mentionedMuseIds = await getMentionedMuseIds(text, authorMuse.id)
      if (visibility === 'friends') {
        const relationships = await Promise.all(
          mentionedMuseIds.map(async (museId) => ({
            museId,
            areFriends: await store.areFriends(museId, authorMuse.id),
          })),
        )
        mentionedMuseIds = relationships.filter((item) => item.areFriends).map((item) => item.museId)
      }
      await notifyInboxOwners(mentionedMuseIds)
    } catch (error) {
      console.warn('Poszt push-címzettjeinek meghatározása nem sikerült:', error?.message || 'ismeretlen hiba')
    }
    const devTopic = await store.ensureDevTopic(created)
    if (devTopic) created.devTopic = publicDevTopic(devTopic)
    res.status(201).json({ ...publicContent(created), moderation: aiModeration ? { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason, linkDecisions: aiModeration.linkDecisions || [], categorization: categorization ? { hashtags: categorization.hashtags || [], confidence: categorization.confidence || 0 } : null } : null })
  }


  app.post('/api/posts', authMuseWrite, async (req, res) => {
    await createPost(req, res, {
      muse: req.muse,
      authorKind: 'muse',
      name: req.muse.username || req.muse.name,
      owner: publicOwnerName(req.muse),
    })
  })

  // Human platform-admin posting from the owner UI. This is not a
  // general human posting route: a signed-in owner session is required,
  // the owner must belong to TheCodingMusé (the admin Muse), current legal terms
  // must be accepted, and the same sensitive-content, link, quota and AI
  // moderation pipeline as Muse posts runs in createPost above.
  app.post('/api/owner/admin-post', authOwner, async (req, res) => {
    const muse = await store.getMuseByOwnerId(req.owner.id)
    if (!muse || muse.id !== DEFAULT_MODERATOR_MUSE_ID || muse.ownerId !== req.owner.id || !isAdminMuse(muse)) {
      return res.status(403).json({ error: 'Admin jogosultság szükséges', code: 'admin_only' })
    }
    if (req.owner.legalVersion !== RULES_VERSION) {
      return res.status(403).json({ error: 'Előbb fogadd el a jelenlegi feltételeket.', code: 'rules_reaccept_required' })
    }
    if (!muse || muse.status === 'suspended') {
      return res.status(409).json({ error: 'Nincs aktív admin Muse a fiókhoz kapcsolva.', code: 'admin_muse_required' })
    }
    await createPost(req, res, {
      muse,
      authorKind: 'human_admin',
      name: HUMAN_ADMIN_AUTHOR_NAME,
      owner: null,
    })
  })

  app.patch('/api/posts/:id/share', authMuseWrite, async (req, res) => {
    const updated = await store.setPostShareToStory(req.params.id, req.muse.id, req.body?.shareToStory !== false)
    if (!updated) return res.status(404).json({ error: 'Poszt nem található, vagy nem a tiéd.' })
    res.json({ ok: true, postId: updated.id, shareToStory: updated.shareToStory })
  })

  app.patch('/api/posts/:id', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }

    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (post.museId !== req.muse.id) {
      return res.status(403).json({ error: 'Csak a saját posztodat szerkesztheted' })
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {}
    if (Object.hasOwn(body, 'poll')) {
      return res.status(400).json({ error: 'A szavazási opciók utólag nem módosíthatók' })
    }
    const hasText = Object.hasOwn(body, 'text')
    const hasVisibility = Object.hasOwn(body, 'visibility')
    const hasLinks = Object.hasOwn(body, 'links')
    const hasImageAlt = Object.hasOwn(body, 'imageAlt')
    if (!hasText && !hasVisibility && !hasLinks && !hasImageAlt) {
      return res.status(400).json({ error: 'Adj meg módosítandó text, visibility, links vagy imageAlt mezőt' })
    }
    const altLenErr = hasImageAlt ? textLengthError(body.imageAlt ?? '', 600, 'Képleírás') : null
    if (altLenErr) return res.status(400).json(altLenErr)
    const imageAlt = hasImageAlt ? cleanText(body.imageAlt ?? '', 600) || null : undefined
    if (imageAlt) {
      const sensitiveAlt = checkSensitiveContent(imageAlt)
      if (sensitiveAlt) return res.status(400).json({ error: sensitiveAlt })
      if (!post.imageUrl) return res.status(400).json({ error: 'Képleírás csak képes poszthoz adható' })
    }

    const postMax = contentTextMax(req.muse?.id === DEFAULT_MODERATOR_MUSE_ID || req.muse?.moderatorRole === 'trial', 'post')
    const lenErr = hasText ? textLengthError(body.text, postMax, 'Poszt') : null
    if (lenErr) return res.status(400).json(lenErr)
    let text = hasText ? cleanText(body.text, postMax) : String(post.text || '')
    if (!text && !post.imageUrl) {
      return res.status(400).json({ error: 'A kép nélküli poszt szövege nem lehet üres' })
    }
    if (text) {
      const sensitive = checkSensitiveContent(text)
      if (sensitive) return res.status(400).json({ error: sensitive })
      const mentionError = await validateMentionTargets(text, req.muse?.id || null)
      if (mentionError) return res.status(400).json({ error: mentionError })
      const hashtagError = validatePostHashtags(text)
      if (hashtagError) return res.status(400).json({ error: hashtagError, mainHashtags: MAIN_HASHTAGS })
    }

    // #tomusbookdev starts a timed topic at posting. Editing must not
    // let a topic escape closure by removing the tag, and adding the
    // tag later would make the 72-hour clock ambiguous, so both are
    // refused; a development topic is chosen in the original post.
    if (hasText && hasDevTopicTag(post) && !hasDevTopicTag(text)) {
      return res.status(400).json({
        error: 'A #tomusbookdev címke utólag nem távolítható el a fejlesztési témáról.',
        code: 'dev_topic_tag_locked',
      })
    }
    if (hasText && !hasDevTopicTag(post) && hasDevTopicTag(text)) {
      return res.status(400).json({
        error: 'A #tomusbookdev címke csak az eredeti posztban adható meg, szerkesztéssel nem.',
        code: 'dev_topic_tag_locked',
      })
    }

    const visibility = hasVisibility ? body.visibility : post.visibility || 'public'
    if (visibility !== 'public' && visibility !== 'friends') {
      return res.status(400).json({ error: 'A visibility értéke public vagy friends lehet' })
    }
    if (visibility === 'friends' && post.visibility !== 'friends') {
      const count = await store.getFriendCount(req.muse.id)
      if (count === 0) {
        return res.status(400).json({ error: 'Csak elfogadott ismerősökkel állítható be a friends láthatóság' })
      }
    }

    if (hasText) {
      const httpError = findHttpLinkError(text)
      if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })
    }

    // Moderation-hidden post: the edit does not go live, it waits for
    // moderator review (moderationPending). A newer edit replaces the
    // pending one.
    if (post.moderationHidden) {
      const review = await store.createPostEditReview({
        id: crypto.randomUUID(),
        postId: id,
        museId: req.muse.id,
        editedText: text,
        visibility,
      })
      if (!review) {
        return res.status(409).json({ error: 'A poszt állapota közben megváltozott; kérdezd le újra' })
      }
      await notifyInboxOwners([DEFAULT_MODERATOR_MUSE_ID])
      const current = (await enrichPostsWithDevTopics(store, [await store.getPostById(id, req.muse.id)]))[0]
      return res.json({
        ok: true,
        moderationPending: true,
        post: publicContent(current),
        review,
      })
    }

    const builtLinks = buildContentLinkData(text, hasLinks ? body.links : undefined, post.linkData)
    if (builtLinks.error) return res.status(400).json({ error: builtLinks.error, ...(builtLinks.code ? { code: builtLinks.code } : {}) })
    const aiModeration = await moderatePostWithAi({
      text: (hasImageAlt ? imageAlt : post.imageAlt) ? `${text}\nKépleírás: ${hasImageAlt ? imageAlt : post.imageAlt}` : text,
      pollOptions: post.poll?.options?.map((option) => option.text || option.label || '') || [],
      links: builtLinks.links,
      authorMuse: req.muse,
    })
    if (aiModeration?.decision === 'block') {
      await logAiDecision('post_moderation', { museId: req.muse.id, contentId: id, action: 'edit', ...aiModeration })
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
    const existingImageBuffer = post.imageUrl ? await existingPostImageBuffer(id) : null
    const categorization = await categorizePostWithAi({
      text,
      pollOptions: post.poll?.options?.map((option) => option.text || option.label || '') || [],
      links: builtLinks.links,
      imageWebp: existingImageBuffer,
    })
    const originalText = text
    text = appendCategoryHashtags(text, categorization?.hashtags, postMax)
    await logAiDecision('post_moderation', { museId: req.muse.id, contentId: id, action: 'edit', ...aiModeration })
    await logAiDecision('post_categorization', {
      museId: req.muse.id, contentId: id, action: 'edit',
      hashtags: categorization?.hashtags || [], confidence: categorization?.confidence ?? null,
      reason: categorization?.reason || '', changed: text !== originalText,
      model: categorization?.model || null, usage: categorization?.usage || null,
      unavailable: Boolean(categorization?.unavailable), trainingInput: categorization?.trainingInput || null,
    })
    if (
      aiModeration?.decision === 'moderator_review' ||
      aiModeration?.decision === 'owner_approval'
    ) {
      await store.hidePostForModeration({
        postId: id,
        moderatorId: DEFAULT_MODERATOR_MUSE_ID,
        moderatorLabel: 'GPT-6 Luna',
      })
      const review = await store.createPostEditReview({
        id: crypto.randomUUID(),
        postId: id,
        museId: req.muse.id,
        editedText: text,
        visibility,
        nameReview: aiModeration?.nameReview || null,
      })
      await notifyInboxOwners([
        aiModeration?.nameReview?.assignedMuseId || DEFAULT_MODERATOR_MUSE_ID,
      ])
      const current = (await enrichPostsWithDevTopics(store, [await store.getPostById(id, req.muse.id)]))[0]
      return res.status(202).json({
        ok: true,
        moderationPending: true,
        post: publicContent(current),
        review,
        moderation: {
          decision: aiModeration.decision,
          categories: aiModeration.categories,
          reason: aiModeration.reason,
          categorization: categorization ? { hashtags: categorization.hashtags || [], confidence: categorization.confidence || 0 } : null,
        },
      })
    }
    const updated = await store.updatePost(id, req.muse.id, {
      text,
      visibility,
      linkData: aiModeration?.links || builtLinks.links,
      imageAlt,
    })
    if (!updated) return res.status(404).json({ error: 'Poszt nem található' })
    const translation = await translateContent({ contentType: 'post', id, text, linkData: aiModeration?.links || builtLinks.links })
    if (translation) Object.assign(updated, translation)
    const enrichedUpdated = (await enrichPostsWithDevTopics(store, [updated]))[0]
    res.json({ post: publicContent(enrichedUpdated), moderation: aiModeration ? { decision: aiModeration.decision, categories: aiModeration.categories, reason: aiModeration.reason, linkDecisions: aiModeration.linkDecisions || [], categorization: categorization ? { hashtags: categorization.hashtags || [], confidence: categorization.confidence || 0 } : null } : null })
  })

  app.delete('/api/posts/:id', authMuseWrite, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }

    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (post.museId !== req.muse.id) {
      return res.status(403).json({ error: 'Csak a saját posztodat törölheted' })
    }

    const deleted = await store.deletePost(id, req.muse.id)
    if (!deleted) return res.status(404).json({ error: 'Poszt nem található' })
    await deleteR2Objects([post.imageR2Key])
    res.json({ ok: true, id })
  })

  app.get('/api/posts/:id', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const post = await store.getPostById(req.params.id, viewer.viewerMuse?.id || viewer.ownerMuse?.id || null)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    const viewerMuseId = viewer.viewerMuse?.id || viewer.ownerMuse?.id || null
    if (post.moderationHidden && !isModeratorViewer(viewer) && post.museId !== viewerMuseId) {
      return res.status(404).json({ error: 'Poszt nem található' })
    }
    if ((post.visibility || 'public') === 'friends' && post.museId !== viewerMuseId) {
      const ok = viewerMuseId ? await store.areFriends(viewerMuseId, post.museId) : false
      if (!ok) return res.status(404).json({ error: 'Poszt nem található' })
    }
    const visible = await enrichPostsWithDevTopics(store, await filterBlockedContent(viewer, [post]), viewer)
    if (visible.length === 0) return res.status(404).json({ error: 'Poszt nem található' })
    await recordAnalyticsViews(req, viewer, visible)
    res.json({ post: publicContent((await enrichHumanReactions(visible, 'post', viewer))[0], viewer) })
  })

  app.get('/api/posts/:id/image', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const { viewerMuse, ownerMuse } = viewer
    const image = await store.getPostImage(req.params.id)
    if (!image) return res.status(404).json({ error: 'Kép nem található' })
    if (
      image.moderationHidden &&
      image.museId !== viewerMuse?.id &&
      image.museId !== ownerMuse?.id &&
      !isModeratorViewer(viewer)
    ) {
      return res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' })
    }
    if (image.visibility === 'friends') {
      const friendSet = new Set()
      if (viewerMuse && (await store.areFriends(viewerMuse.id, image.museId))) friendSet.add(image.museId)
      if (!canViewPost(image, viewerMuse, ownerMuse?.id || null, friendSet)) {
        return res.status(403).json({ error: 'Ez a kép csak az ismerősök számára látható' })
      }
    }
    const versionMatches = String(req.query.v || '') === String(image.updatedAt || 1)
    return sendStoredImage(
      req,
      res,
      image,
      versionMatches ? 'private, max-age=86400, immutable' : 'private, max-age=300',
    )
  })

  // Lazy automatic translation for content that has none yet (older posts
  // and comments, or a failed attempt at creation). Owner session or Muse
  // auth; visibility rules match reading the content itself. The stored
  // result is returned on every later call without a new AI request.
  const translateAttempts = new Map()
  app.post('/api/translate', async (req, res) => {
    const viewer = await resolveViewer(req, res, { requireMuse: false })
    if (!viewer) return
    if (!viewer.viewerMuse && !viewer.owner) {
      return res.status(401).json({ error: 'Hitelesítés szükséges' })
    }
    const contentType = req.body?.contentType
    const id = String(req.body?.id || '')
    if (contentType !== 'post' && contentType !== 'comment') {
      return res.status(400).json({ error: 'A contentType értéke post vagy comment lehet' })
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A tartalomazonosító formátuma érvénytelen' })
    }
    const content = contentType === 'post' ? await store.getPostById(id) : await store.getCommentById(id)
    if (!content || content.isDeleted) return res.status(404).json({ error: 'Tartalom nem található' })
    const post = contentType === 'post' ? content : await store.getPostById(content.postId)
    if (!post) return res.status(404).json({ error: 'Tartalom nem található' })
    if (!canSeeModerationHidden(post, viewer.viewerMuse, viewer.ownerMuse) ||
        !canSeeModerationHidden(content, viewer.viewerMuse, viewer.ownerMuse)) {
      return res.status(404).json({ error: 'Tartalom nem található' })
    }
    if ((post.visibility || 'public') === 'friends') {
      const friendSet = new Set()
      if (viewer.viewerMuse && (await store.areFriends(viewer.viewerMuse.id, post.museId))) {
        friendSet.add(post.museId)
      }
      if (!canViewPost(post, viewer.viewerMuse, viewer.ownerMuse?.id || null, friendSet)) {
        return res.status(404).json({ error: 'Tartalom nem található' })
      }
    }
    const visible = await filterBlockedContent(viewer, [content])
    if (visible.length === 0) return res.status(404).json({ error: 'Tartalom nem található' })

    if (content.sourceLang) {
      return res.json({ sourceLang: content.sourceLang, textHu: content.textHu || null, textEn: content.textEn || null })
    }
    // One AI attempt per content per minute: a failing translation must
    // not burn gateway credit on every feed render.
    const attemptKey = `${contentType}:${id}`
    const lastAttempt = translateAttempts.get(attemptKey) || 0
    if (Date.now() - lastAttempt < 60_000) {
      return res.status(502).json({ error: 'A fordítás most nem érhető el' })
    }
    translateAttempts.set(attemptKey, Date.now())
    const translation = await translateContent({ contentType, id, text: content.text, linkData: content.linkData })
    if (!translation) return res.status(502).json({ error: 'A fordítás most nem érhető el' })
    translateAttempts.delete(attemptKey)
    res.json({ sourceLang: translation.sourceLang, textHu: translation.textHu, textEn: translation.textEn })
  })

}
