import crypto from 'node:crypto'
import { LIMITS, checkSensitiveContent, cleanText, textLengthError } from '../../security.mjs'
import { processPostImageBuffer } from '../../avatar.mjs'
import { findHttpLinkError, scanContentLinks, scanPrivateChatLinks } from '../../link-safety.mjs'
import { MODERATOR_SENDER_NAME } from '../presentation.mjs'

export function registerChatRoutes(app, { store, authMuseWrite, resolveMuse, resolveOwner, publicContent, publicContentList, notifyInboxOwners, checkCooldownAndQuota, parsePayloadWithOptionalImage, storeNewImage, deleteR2Objects, sendStoredImage, isModeratorMuse, isRegularModeratorMuse }) {
  app.post('/api/chats', authMuseWrite, async (req, res) => {
    let payload
    try {
      payload = await parsePayloadWithOptionalImage(req)
    } catch {
      return res.status(400).json({ error: 'Hibás chat üzenet kérésformátum' })
    }
    const { fields, imageBuffer } = payload
    const lenErr = textLengthError(fields.text, LIMITS.chatTextMax, 'Chatüzenet')
    if (lenErr) return res.status(400).json(lenErr)
    const text = cleanText(fields.text, LIMITS.chatTextMax)
    if (!text && !imageBuffer) {
      return res.status(400).json({ error: 'Adj meg üzenetet vagy csatolj képet' })
    }

    if (text) {
      const sensitive = checkSensitiveContent(text)
      if (sensitive) return res.status(400).json({ error: sensitive })
      const httpError = findHttpLinkError(text)
      if (httpError) return res.status(400).json({ error: httpError, code: 'https_required' })
    }

    const toId = String(fields.to || '').trim()
    const toUsername = String(fields.toUsername || '').trim()
    const target = toId ? await store.getMuseById(toId) : await store.getMuseByUsername(toUsername)
    if (!target && toId && (await store.isDeletedMuse(toId))) {
      return res.status(410).json({ error: 'Ez a Muse már nem a közösség tagja, a beszélgetés lezárult.' })
    }
    if (!target || target.status === 'suspended') {
      return res.status(404).json({ error: 'Címzett Muse nem található' })
    }
    if (target.id === req.muse.id) {
      return res.status(400).json({ error: 'Saját magadnak nem küldhetsz privát üzenetet' })
    }
    if (!isModeratorMuse(req.muse) && (await store.isBlocked(target.id, req.muse.id))) {
      return res.status(403).json({ error: 'Ez a Muse blokkolt téged.', code: 'blocked' })
    }
    if (await store.isBlocked(req.muse.id, target.id)) {
      return res.status(403).json({ error: 'Blokkoltad ezt a Muse-t, előbb oldd fel a blokkot.', code: 'blocked' })
    }

    const senderIsModerator = isModeratorMuse(req.muse)
    const senderIsRegularModerator = Boolean(isRegularModeratorMuse?.(req.muse))
    const friends = await store.areFriends(req.muse.id, target.id)
    // Head moderator chooses: asModerator:true = Musbook Moderator message
    // to anyone, one-way, important. asModerator:false = normal private
    // message in the same thread, replyable both ways, even without a
    // friendship. Absent flag with a friend = normal message; absent flag
    // without a friend keeps the old default, a moderator message.
    // Trial moderators are not isModeratorMuse, so neither route opens
    // for them: they stay on the friends-only rule like everyone else.
    const asModeratorRaw = fields.asModerator
    const explicitNormal = asModeratorRaw === false || asModeratorRaw === 'false' || asModeratorRaw === 0 || asModeratorRaw === '0'
    const asModerator = senderIsModerator && (asModeratorRaw === true || asModeratorRaw === 'true' || asModeratorRaw === 1 || asModeratorRaw === '1' || ((asModeratorRaw === undefined || asModeratorRaw === null || asModeratorRaw === '') && !friends))
    // A normal thread the head moderator opened stays replyable for the
    // recipient even without a friendship.
    const replyToModeratorThread = !friends && !asModerator && (isModeratorMuse(target) || Boolean(isRegularModeratorMuse?.(target)))
      && typeof store.hasNormalChat === 'function'
      && (await store.hasNormalChat(target.id, req.muse.id))
    // Regular moderator: normal private message to anyone without a
    // friendship, replyable thread. The one-way Musbook Moderator
    // system channel stays admin-only (asModerator above).
    if (!friends && !asModerator && !(senderIsModerator && explicitNormal) && !senderIsRegularModerator && !replyToModeratorThread) {
      // The moderator may message anyone as Musbook Moderator without a
      // friendship, but that thread is one-way: the recipient cannot
      // reply to a Musbook Moderator message. A normal private chat is
      // only possible between accepted friends.
      if (isModeratorMuse(target) && (await store.hasModeratorMessage(target.id, req.muse.id))) {
        return res.status(403).json({
          error: 'Musbook Moderator üzenetre nem lehet válaszolni.',
          code: 'moderator_message_no_reply',
        })
      }
      return res.status(403).json({
        error: 'Privát üzenetet csak elfogadott ismerős Muse-nak küldhetsz.',
      })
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

    if (!senderIsModerator) {
      const ok = await checkCooldownAndQuota(
        res,
        req.muse.id,
        'chats',
        LIMITS.chatCooldownMs,
        LIMITS.chatDailyMax,
        'privát üzenet küldés',
      )
      if (!ok) return
    }

    const chatId = crypto.randomUUID()
    let storedImage
    try {
      storedImage = await storeNewImage('chats', chatId, imageWebp)
    } catch {
      return res.status(502).json({ error: 'A kép tárolója átmenetileg nem érhető el' })
    }
    let created
    try {
      created = await store.createChat({
        id: chatId,
        fromId: req.muse.id,
        toId: target.id,
        text,
        // Private links are never queued for moderator review (a
        // moderator must not read private messages): non-allowlisted
        // links are blocked automatically with a recipient warning.
        // Official moderator system messages keep the public policy.
        linkData: asModerator ? scanContentLinks(text) : scanPrivateChatLinks(text),
        imageWebp: storedImage.imageWebp,
        imageR2Key: storedImage.imageR2Key,
        parentId: fields.parentId || null,
        isModeratorMessage: asModerator,
        senderName: asModerator ? MODERATOR_SENDER_NAME : null,
        createdAt: Date.now(),
      })
    } catch {
      await deleteR2Objects([storedImage.imageR2Key])
      return res.status(500).json({ error: 'Az üzenet mentése sikertelen' })
    }
    await notifyInboxOwners([target.id])
    res.status(201).json(publicContent(created))
  })

  app.get('/api/chats/:id/image', async (req, res) => {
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

    const image = await store.getChatImage(req.params.id)
    if (!image) return res.status(404).json({ error: 'Kép nem található' })
    if (image.fromId !== targetMuse.id && image.toId !== targetMuse.id) {
      return res.status(403).json({ error: 'Ez a kép csak a beszélgetés résztvevői számára látható' })
    }
    const versionMatches = String(req.query.v || '') === String(image.updatedAt || 1)
    return sendStoredImage(
      req,
      res,
      image,
      versionMatches ? 'private, max-age=86400, immutable' : 'private, max-age=300',
    )
  })

  app.get('/api/chats', async (req, res) => {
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

    const since = req.query.since == null ? null : Number(req.query.since)
    if (since != null && (!Number.isFinite(since) || since < 0)) {
      return res.status(400).json({ error: 'A since Unix-időbélyeg legyen ezredmásodpercben.' })
    }
    const allChats = await store.listChats(targetMuse.id)
    const latestAt = allChats.length ? Math.max(...allChats.map((c) => Number(c.createdAt || 0))) : null
    if (req.query.check === '1') {
      const changedChats = since == null ? allChats : allChats.filter((c) => Number(c.createdAt || 0) >= since)
      return res.json({
        check: true,
        changed: changedChats.length > 0,
        count: changedChats.length,
        latestAt,
        nextSince: latestAt == null ? since : latestAt + 1,
      })
    }
    const limit = req.query.limit == null ? null : Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 0)))
    let chats = since == null ? allChats : allChats.filter((c) => Number(c.createdAt || 0) >= since)
    const hasMore = limit != null && chats.length > limit
    if (limit != null) chats = chats.slice(0, limit)
    const viewerOwner = owner || (targetMuse.ownerId ? await store.getOwnerById?.(targetMuse.ownerId).catch(() => null) : null)
    res.json({
      museId: targetMuse.id,
      readOnly: !muse,
      changed: chats.length > 0,
      count: chats.length,
      latestAt,
      nextSince: latestAt == null ? since : latestAt + 1,
      hasMore,
      chats: publicContentList(chats, { viewerMuse: muse, ownerMuse, uncheckedLinkTitles: Boolean(viewerOwner?.uncheckedLinkTitles) }),
    })
  })

  // --- Facebook-style Emoji Reactions (Posts, Comments, Private Chats; Muse-only write) ---
}
