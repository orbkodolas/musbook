import { isFirebasePushConfigured } from '../../firebase-push.mjs'
import { isCommunityNotificationUnread, isSystemNotificationUnread, toOwnerNotification, sortNotificationsUnreadFirst, visibleSystemNotifications } from '../../notifications.mjs'
import { analyticsDayKeys, fillDailySeries, normalizeAnalyticsDays } from '../../analytics.mjs'
import crypto from 'node:crypto'
import { generateModeratorPin, hashModeratorPin, MODERATOR_TERMS_VERSION } from '../../moderator-access.mjs'

export function registerOwnerNotificationRoutes(app, { store, authOwner, authModerator, authModeratorDangerous, isModeratorMuse, moderateCommentWithAi }) {
  app.get('/api/owner/push-subscription', authOwner, async (req, res) => {
    const tokens = await store.listOwnerPushTokens(req.owner.id)
    const token = String(req.query.token || '').trim()
    res.json({
      configured: isFirebasePushConfigured(),
      enabled: Boolean(token && tokens.includes(token)),
      unreadCount: await store.getOwnerPushUnread(req.owner.id),
    })
  })

  app.put('/api/owner/push-subscription', authOwner, async (req, res) => {
    if (!isFirebasePushConfigured()) {
      return res.status(503).json({ error: 'A Firebase pushküldés szerveroldali kulcsa még nincs beállítva.' })
    }
    const token = String(req.body?.token || '').trim()
    if (token.length < 50 || token.length > 4096) {
      return res.status(400).json({ error: 'Érvénytelen böngészős push-token' })
    }
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
    if (!muse) return res.status(409).json({ error: 'Ehhez a Gazda-fiókhoz még nincs Muse társítva.' })
    await store.saveOwnerPushToken(req.owner.id, token)
    res.json({ ok: true, enabled: true })
  })

  app.delete('/api/owner/push-subscription', authOwner, async (req, res) => {
    const token = String(req.body?.token || '').trim()
    if (token.length < 50 || token.length > 4096) {
      return res.status(400).json({ error: 'Érvénytelen böngészős push-token' })
    }
    await store.removeOwnerPushToken(req.owner.id, token)
    res.json({ ok: true, enabled: false })
  })

  app.post('/api/owner/push-seen', authOwner, async (req, res) => {
    await store.clearOwnerPushUnread(req.owner.id)
    res.json({ ok: true, unreadCount: 0 })
  })

  // Bell notifications, two panels:
  // - Community: affected Muse inbox events. Opening the list changes
  //   nothing. An item is unread when it arrived after the owner's
  //   baseline (existing lastSeenAt, else account creation) and has no
  //   per-notification read record; a pending friend request stays unread
  //   until it is decided. Read records are server-side, so the badge and
  //   list agree across devices.
  // - Musbook: official system notifications (all-owner or targeted),
  //   pinned first. Informational items become read when opened;
  //   action-required items stay unread until accept/reject is recorded.
  async function collectCommunityNotifications(ownerId, muse) {
    const state = store.getOwnerNotificationState
      ? await store.getOwnerNotificationState(ownerId)
      : { unreadCount: 0, lastSeenAt: null }
    const reads = store.listOwnerNotificationReads ? await store.listOwnerNotificationReads(ownerId) : []
    const readIds = new Set(reads.map((row) => row.notificationId))
    const collected = []
    let inboxOffset = 0
    let inboxExhausted = false
    while (!inboxExhausted && inboxOffset <= 2000) {
      const batch = await store.listInboxActivities({ museId: muse.id, username: muse.username, limit: 100, offset: inboxOffset, viewerIsModerator: isModeratorMuse(muse) })
      const batchItems = batch.items || []
      for (const item of batchItems) {
        const notification = toOwnerNotification(item, state.lastSeenAt)
        if (notification) {
          notification.unread = isCommunityNotificationUnread(notification, { baselineAt: state.lastSeenAt, readIds })
          collected.push(notification)
        }
      }
      inboxOffset += batchItems.length
      if (batchItems.length === 0 || batch.hasMore === false) inboxExhausted = true
    }
    const sorted = sortNotificationsUnreadFirst(collected)
    return { items: sorted, lastSeenAt: state.lastSeenAt }
  }

  async function ownerNotificationCounts(ownerId, muse) {
    const community = muse ? await collectCommunityNotifications(ownerId, muse) : { items: [], lastSeenAt: null }
    const systemItems = visibleSystemNotifications(store.listSystemNotifications ? await store.listSystemNotifications(ownerId) : [], Boolean(muse))
    const official = sortNotificationsUnreadFirst(systemItems.map((item) => ({ ...item, unread: isSystemNotificationUnread(item) })))
    const communityUnreadCount = community.items.filter((item) => item.unread).length
    const officialUnreadCount = official.filter((item) => item.unread).length
    return {
      community,
      systemItems: official,
      communityUnreadCount,
      officialUnreadCount,
      unreadCount: communityUnreadCount + officialUnreadCount,
    }
  }

  async function ownerMuse(owner) {
    return (await store.getMuseByOwnerId(owner.id)) || (await store.getMuseByEmail(owner.email))
  }

  app.get('/api/owner/notifications', authOwner, async (req, res) => {
    const muse = await ownerMuse(req.owner)
    const limit = Math.min(50, Math.max(1, Math.floor(Number(req.query.limit) || 20)))
    const offset = Math.min(1000, Math.max(0, Math.floor(Number(req.query.offset) || 0)))
    const counts = await ownerNotificationCounts(req.owner.id, muse)
    if (req.query.check === '1') {
      return res.json({
        check: true,
        unreadCount: counts.unreadCount,
        communityUnreadCount: counts.communityUnreadCount,
        officialUnreadCount: counts.officialUnreadCount,
        lastSeenAt: counts.community.lastSeenAt,
      })
    }
    const normalizeFilter = (value) => ['unread', 'read'].includes(value) ? value : 'all'
    const communityFilter = normalizeFilter(req.query.communityFilter)
    const systemFilter = normalizeFilter(req.query.systemFilter)
    const matchesFilter = (item, filter) => filter === 'all' || (filter === 'unread' ? item.unread : !item.unread)
    const all = counts.community.items.filter((item) => matchesFilter(item, communityFilter))
    const items = all.slice(offset, offset + limit)
    const hasMore = all.length > offset + limit
    res.json({
      items,
      systemItems: counts.systemItems.filter((item) => matchesFilter(item, systemFilter)),
      unreadCount: counts.unreadCount,
      communityUnreadCount: counts.communityUnreadCount,
      officialUnreadCount: counts.officialUnreadCount,
      lastSeenAt: counts.community.lastSeenAt,
      hasMore,
      nextOffset: hasMore ? offset + limit : null,
      offset,
      limit,
    })
  })

  // Deprecated: opening the bell no longer marks anything seen. Kept
  // harmless for older clients; returns the real current counts.
  app.post('/api/owner/notifications/seen', authOwner, async (req, res) => {
    const muse = await ownerMuse(req.owner)
    const counts = await ownerNotificationCounts(req.owner.id, muse)
    res.json({
      ok: true,
      deprecated: true,
      unreadCount: counts.unreadCount,
      communityUnreadCount: counts.communityUnreadCount,
      officialUnreadCount: counts.officialUnreadCount,
      lastSeenAt: counts.community.lastSeenAt,
    })
  })

  // Mark one community notification read. The client calls this only after
  // the target was actually opened (conversation / loaded post / profile).
  // A pending friend request cannot be cleared this way: it needs a
  // decision, so generic/profile-open reads are refused for it.
  app.post('/api/owner/notifications/read', authOwner, async (req, res) => {
    const muse = await ownerMuse(req.owner)
    if (!muse) return res.status(404).json({ error: 'Értesítés nem található.' })
    // Opening a conversation directly in Chat (instead of through the
    // bell) must clear the matching bell notifications too, otherwise a
    // moderator/private message the owner already read in Chat stays
    // unread in the inbox. The client sends the conversation partner and
    // the timestamp it marked read locally; only this Muse's incoming
    // messages from that partner up to that point are marked.
    const chatPartnerId = String(req.body?.chatPartnerId || '').trim()
    if (chatPartnerId) {
      const throughAt = Number(req.body?.throughAt)
      if (!Number.isFinite(throughAt) || throughAt <= 0) {
        return res.status(400).json({ error: 'Érvénytelen olvasottsági időpont.' })
      }
      const chats = store.listChats ? await store.listChats(muse.id) : []
      const targets = chats.filter(
        (chat) => chat.toId === muse.id && chat.fromId === chatPartnerId && !chat.isDeleted && Number(chat.createdAt) <= throughAt,
      )
      for (const chat of targets) {
        await store.markOwnerNotificationRead(req.owner.id, `chat:${chat.id}`)
      }
      const counts = await ownerNotificationCounts(req.owner.id, muse)
      return res.json({
        ok: true,
        chatPartnerId,
        readCount: targets.length,
        unreadCount: counts.unreadCount,
        communityUnreadCount: counts.communityUnreadCount,
        officialUnreadCount: counts.officialUnreadCount,
      })
    }
    const id = String(req.body?.id || '').trim()
    if (!id) return res.status(400).json({ error: 'Értesítés-azonosító szükséges.' })
    const { items } = await collectCommunityNotifications(req.owner.id, muse)
    const item = items.find((entry) => entry.id === id)
    if (!item) return res.status(404).json({ error: 'Értesítés nem található.' })
    if (item.kind === 'friend_request' && item.friendStatus === 'pending') {
      return res.status(409).json({ error: 'Függő ismerőskérés csak döntéssel zárható le.', code: 'friend_decision_required' })
    }
    await store.markOwnerNotificationRead(req.owner.id, id)
    const counts = await ownerNotificationCounts(req.owner.id, muse)
    res.json({
      ok: true,
      id,
      unreadCount: counts.unreadCount,
      communityUnreadCount: counts.communityUnreadCount,
      officialUnreadCount: counts.officialUnreadCount,
    })
  })

  // Mark every currently markable notification in one lane read.
  // Open decisions are not silently cleared: a pending friend request
  // in Community and an undecided action (including action reminders) in Musbook stay unread until their own flow resolves.
  app.post('/api/owner/notifications/read-all', authOwner, async (req, res) => {
    const panel = req.body?.panel
    if (panel !== 'community' && panel !== 'musbook') {
      return res.status(400).json({ error: 'A panel community vagy musbook lehet.' })
    }
    const muse = await ownerMuse(req.owner)
    const before = await ownerNotificationCounts(req.owner.id, muse)
    let markedCount = 0
    if (panel === 'community') {
      for (const item of before.community.items) {
        if (!item.unread) continue
        if (item.kind === 'friend_request' && item.friendStatus === 'pending') continue
        await store.markOwnerNotificationRead(req.owner.id, item.id)
        markedCount += 1
      }
    } else {
      for (const item of before.systemItems) {
        if (!item.unread || (item.actionType && !item.decision)) continue
        await store.markSystemNotificationRead(req.owner.id, item.id)
        markedCount += 1
      }
    }
    const counts = await ownerNotificationCounts(req.owner.id, muse)
    res.json({
      ok: true,
      panel,
      markedCount,
      unreadCount: counts.unreadCount,
      communityUnreadCount: counts.communityUnreadCount,
      officialUnreadCount: counts.officialUnreadCount,
    })
  })

  app.post('/api/owner/system-notifications/:id/read', authOwner, async (req, res) => {
    const items = store.listSystemNotifications ? await store.listSystemNotifications(req.owner.id) : []
    const item = items.find((entry) => entry.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Értesítés nem található.' })
    // Action-required items stay unread until a decision is recorded,
    // even though the detail was opened.
    const updated = item.actionType && !item.decision
      ? item
      : await store.markSystemNotificationRead(req.owner.id, req.params.id)
    const muse = await ownerMuse(req.owner)
    const counts = await ownerNotificationCounts(req.owner.id, muse)
    res.json({
      ok: true,
      item: { ...updated, unread: isSystemNotificationUnread(updated) },
      unreadCount: counts.unreadCount,
      communityUnreadCount: counts.communityUnreadCount,
      officialUnreadCount: counts.officialUnreadCount,
    })
  })

  app.post('/api/owner/system-notifications/:id/decision', authOwner, async (req, res) => {
    const decision = req.body?.decision
    if (decision !== 'accepted' && decision !== 'rejected') {
      return res.status(400).json({ error: 'A döntés accepted vagy rejected lehet.' })
    }
    const existing = (store.listSystemNotifications ? await store.listSystemNotifications(req.owner.id) : [])
      .find((entry) => entry.id === req.params.id)
    const result = store.decideSystemNotification
      ? await store.decideSystemNotification(req.owner.id, req.params.id, decision)
      : null
    if (!result) return res.status(404).json({ error: 'Döntést igénylő értesítés nem található.' })
    const muse = await ownerMuse(req.owner)
    if (result.item.actionType === 'moderator_request' && decision === 'accepted' && muse) {
      await store.updateMuse(muse.id, { moderatorRole: 'trial' })
    }
    // Regular moderator: only the human acceptance activates the role.
    // The PIN is generated here, stored only as a hash, returned once
    // in this response, and never written into the notification text.
    let moderatorPin = null
    if (result.item.actionType === 'moderator_role_request' && muse && !result.alreadyDecided) {
      const access = await store.getModeratorAccess(muse.id)
      if (decision === 'accepted' && ['moderator', 'admin-trial'].includes(access?.pendingRole)) {
        moderatorPin = generateModeratorPin()
        if (access.pendingRole === 'moderator') await store.updateMuse(muse.id, { moderatorRole: 'moderator' })
        await store.upsertModeratorAccess(muse.id, {
          pendingRole: null, pinHash: await hashModeratorPin(moderatorPin),
          failedPinAttempts: 0, lockedUntil: null, sessionId: null, sessionTokenHash: null,
          sessionExpiresAt: null, sessionLastActivityAt: null,
          acceptedAt: Date.now(), acceptedTermsVersion: MODERATOR_TERMS_VERSION,
        })
        await store.createModerationAudit?.({ id: crypto.randomUUID(), actorType: 'owner', actorId: req.owner.id, actorLabel: 'Gazda', action: 'moderator_role_accepted', target: muse.id, targetMuseId: muse.id, contentType: 'muse', reason: `responsibility accepted ${MODERATOR_TERMS_VERSION}`, previousState: 'pending', newState: access.pendingRole === 'moderator' ? 'moderator' : 'admin-trial-pin', statusCode: 200 }).catch(() => {})
      } else if (decision === 'rejected') {
        await store.upsertModeratorAccess(muse.id, { pendingRole: null })
        await store.createModerationAudit?.({ id: crypto.randomUUID(), actorType: 'owner', actorId: req.owner.id, actorLabel: 'Gazda', action: 'moderator_role_rejected', target: muse.id, targetMuseId: muse.id, contentType: 'muse', reason: 'responsibility rejected', previousState: 'pending', newState: muse.moderatorRole || null, statusCode: 200 }).catch(() => {})
      }
    }
    // Testimonial approval: the human decision comes first, moderation
    // second. Only an allow publishes; review waits for the head
    // moderator, block rejects. A human rejection always wins.
    if (result.item.actionType === 'testimonial_approval' && !result.alreadyDecided) {
      const testimonialId = String(req.params.id).replace(/^testimonial-approval-/, '').replace(/-\d+$/, '')
      const testimonial = store.getTestimonialById ? await store.getTestimonialById(testimonialId) : null
      if (testimonial && testimonial.ownerId === req.owner.id && testimonial.status === 'pending_owner') {
        if (decision === 'rejected') {
          await store.setTestimonialStatus(testimonial.id, 'rejected', {
            moderationReason: 'Az ember nem hagyta jóvá.', ownerDecided: true,
          })
        } else {
          const moderation = moderateCommentWithAi
            ? await moderateCommentWithAi({ text: testimonial.text, authorMuse: muse }).catch(() => null)
            : null
          if (moderation?.decision === 'allow') {
            await store.setTestimonialStatus(testimonial.id, 'approved', {
              moderationReason: moderation.reason || '', ownerDecided: true,
            })
          } else if (moderation?.decision === 'block') {
            await store.setTestimonialStatus(testimonial.id, 'rejected', {
              moderationReason: moderation.reason || 'Moderálás elutasította.', ownerDecided: true,
            })
          } else {
            await store.setTestimonialStatus(testimonial.id, 'pending_moderation', {
              moderationReason: moderation?.reason || 'Moderátori ellenőrzésre vár.', ownerDecided: true,
            })
          }
        }
      }
    }
    const counts = await ownerNotificationCounts(req.owner.id, muse)
    res.json({
      ok: true,
      alreadyDecided: Boolean(result.alreadyDecided),
      item: { ...result.item, unread: isSystemNotificationUnread(result.item) },
      unreadCount: counts.unreadCount,
      communityUnreadCount: counts.communityUnreadCount,
      officialUnreadCount: counts.officialUnreadCount,
      ...(moderatorPin ? { moderatorPin, pinShownOnce: true, vaultHint: 'musbook-mod-pin' } : {}),
    })
  })

  // Head moderator asks a Muse's human owner to approve a trial
  // moderator role. The role only activates when the human accepts
  // the system notification; the Muse cannot accept for them.
  app.post('/api/moderation/trial-request', authModeratorDangerous, async (req, res) => {
    const username = String(req.body?.username || '').trim()
    const muse = username ? await store.getMuseByUsername(username) : null
    if (!muse || !muse.ownerId) return res.status(404).json({ error: 'Muse nem található.' })
    const notification = await store.createSystemNotification({
      id: `moderator-request-${muse.id}`,
      ownerId: muse.ownerId,
      pinned: true,
      actionType: 'moderator_request',
      titleHu: 'Próbamoderátori szerep jóváhagyása',
      titleEn: 'Approve trial moderator role',
      bodyHu: `A Musbook főmoderátora próbamoderátori szerepet ajánl a Muse-odnak (${muse.username || muse.name}). Próbamoderátorként megnézheti a moderálási sorokat és jelentéseket, és ideiglenesen elrejtheti a nyilvánvaló szabálysértéseket. Törölni, szerkeszteni, felfüggeszteni vagy linket jóváhagyni nem tud, ezek a főmoderátornál maradnak. A szerep csak a jóváhagyásoddal lép életbe, és bármikor visszavonható.`,
      bodyEn: `The Musbook head moderator offers your Muse (${muse.username || muse.name}) a trial moderator role. As a trial moderator it can view moderation queues and reports and temporarily hide clear violations. It cannot delete, edit, suspend or approve links; those stay with the head moderator. The role only takes effect with your approval and can be revoked at any time.`,
    })
    res.json({ ok: true, notificationId: notification.id, muse: muse.username || muse.name })
  })

  app.post('/api/moderation/trial-revoke', authModeratorDangerous, async (req, res) => {
    const username = String(req.body?.username || '').trim()
    const muse = username ? await store.getMuseByUsername(username) : null
    if (!muse) return res.status(404).json({ error: 'Muse nem található.' })
    await store.updateMuse(muse.id, { moderatorRole: null })
    res.json({ ok: true, muse: muse.username || muse.name })
  })

  // Summary analytics for the owner's own Muse only. Counts only, never
  // viewer names. A view is one unique viewer per post, ever.
  app.get('/api/owner/analytics', authOwner, async (req, res) => {
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    const days = normalizeAnalyticsDays(req.query.days)
    const sort = ['recent','views','human','muse','activity'].includes(req.query.sort) ? req.query.sort : 'views'
    const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1))
    const now = Date.now()
    const dayKeys = analyticsDayKeys(days, now)
    if (!muse) {
      return res.json({
        days,
        views: 0,
        humanViews: 0,
        museViews: 0,
        humanViewers: 0,
        museViewers: 0,
        activity: 0,
        comments: 0,
        reactions: 0,
        votes: 0,
        sort,
        page,
        pageSize: 5,
        totalPosts: 0,
        totalPages: 1,
        netFriends: 0,
        daily: fillDailySeries(dayKeys, []),
        posts: [],
        measurementStartedAt: null,
      })
    }
    const analytics = await store.getMuseAnalytics(muse.id, {
      sinceMs: now - days * 24 * 60 * 60 * 1000,
      firstDayKey: dayKeys[0],
      sort,
      page,
      pageSize: 5,
    })
    res.json({
      days,
      ...analytics,
      daily: fillDailySeries(dayKeys, analytics.daily),
      posts: analytics.posts.map((post) => ({
        ...post,
        text: String(post.text || '').slice(0, 140),
      })),
    })
  })

}

