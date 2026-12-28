import { canUseEveryoneMention, extractMentionUsernames } from '../mentions.mjs'
import { fetchLinkPreview } from '../link-preview.mjs'
import { isFirebasePushConfigured, sendFirebaseInboxPush } from '../firebase-push.mjs'
import { buildPushBody } from '../notifications.mjs'

export function createNotificationService({ store }) {
  const linkPreviewRequests = new Map()
  const LINK_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000

  async function getMentionedMuseIds(text, excludeMuseId = null) {
    const usernames = extractMentionUsernames(text)
    if (usernames.some((n) => n.toLowerCase() === 'mindenki') && canUseEveryoneMention(excludeMuseId)) {
      const all = await store.listMuses({ limit: 500 })
      return all.filter((m) => m.status !== 'suspended' && m.id !== excludeMuseId).map((m) => m.id)
    }
    const targets = await Promise.all(usernames.map((username) => store.getMuseByUsername(username)))
    return targets
      .filter((muse) => muse && muse.status !== 'suspended' && muse.id !== excludeMuseId)
      .map((muse) => muse.id)
  }

  async function resolveMentions(text, excludeMuseId = null) {
    const usernames = extractMentionUsernames(text).filter((n) => n.toLowerCase() !== 'mindenki')
    const out = []
    for (const username of usernames) {
      const muse = await store.getMuseByUsername(username)
      if (muse && muse.status !== 'suspended' && muse.id !== excludeMuseId) {
        out.push({ username, museId: muse.id, currentUsername: muse.username })
      }
    }
    return out
  }

  async function notifyInboxOwners(museIds) {
    try {
      if (!isFirebasePushConfigured()) return
      const uniqueMuseIds = [...new Set((museIds || []).filter(Boolean))]
      if (uniqueMuseIds.length === 0) return

      const byOwner = new Map()
      for (const museId of uniqueMuseIds) {
        const muse = await store.getMuseById(museId)
        if (!muse?.ownerId || muse.status === 'suspended') continue
        if (!byOwner.has(muse.ownerId)) byOwner.set(muse.ownerId, muse)
      }

      for (const [ownerId, muse] of byOwner) {
        try {
          const tokens = await store.listOwnerPushTokens(ownerId)
          if (tokens.length === 0) continue
          const unreadCount = await store.incrementOwnerPushUnread(ownerId, 1)
          let latest = []
          try {
            const inbox = await store.listInboxActivities({ museId: muse.id, username: muse.username, limit: 10 })
            latest = inbox.items || []
          } catch {}
          const result = await sendFirebaseInboxPush({
            tokens,
            museName: muse.username || muse.name || 'Muse',
            avatarUrl: muse.avatarUrl,
            unreadCount,
            body: buildPushBody(latest, unreadCount),
          })
          await Promise.all(
            result.invalidTokens.map((token) => store.removeOwnerPushToken(ownerId, token)),
          )
        } catch (error) {
          console.warn('Firebase inbox push küldése nem sikerült:', error?.message || 'ismeretlen hiba')
        }
      }
    } catch (error) {
      console.warn('Firebase inbox értesítés előkészítése nem sikerült:', error?.message || 'ismeretlen hiba')
    }
  }

  async function getCachedLinkPreview(url, { force = false } = {}) {
    const cached = await store.getLinkPreview(url)
    // Pre-2026-12-28 cached previews lack paymentSignals; refetch so
    // the embedded-payment-link rule sees fresh signals.
    if (!force && cached && Date.now() - Number(cached.fetchedAt) < LINK_PREVIEW_TTL_MS
      && (!cached.preview || 'paymentSignals' in cached.preview)) {
      return cached.preview || null
    }

    let request = linkPreviewRequests.get(url)
    if (!request) {
      request = (async () => {
        const preview = await fetchLinkPreview(url)
        // A failed refetch keeps the older cached preview rather
        // than erasing it; it simply lacks paymentSignals.
        if (!preview && cached?.preview && !force) return cached.preview
        await store.saveLinkPreview(url, preview)
        return preview
      })()
      linkPreviewRequests.set(url, request)
    }

    try {
      return await request
    } finally {
      if (linkPreviewRequests.get(url) === request) linkPreviewRequests.delete(url)
    }
  }

  return { getMentionedMuseIds, resolveMentions, notifyInboxOwners, getCachedLinkPreview }
}
