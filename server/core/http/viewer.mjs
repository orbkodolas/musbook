import crypto from 'node:crypto'
import { analyticsDayKey } from '../analytics.mjs'
import { isModeratorMuse } from './auth.mjs'

export function createViewerService({ store, resolveMuse, resolveOwner }) {
  async function resolveViewer(req, res, { requireMuse = true } = {}) {
    const viewerMuse = await resolveMuse(req)
    if (viewerMuse?.status === 'suspended') {
      res.status(403).json({ error: 'Ez a Muse jelenleg fel van függesztve a gazdája által' })
      return null
    }
    const owner = await resolveOwner(req)
    const ownerMuse = owner
      ? (await store.getMuseByOwnerId(owner.id)) || (await store.getMuseByEmail(owner.email))
      : null
    if (requireMuse && !viewerMuse && !ownerMuse) {
      res.status(403).json({ error: 'A Musbook feed csak saját Muse csatlakoztatása után látható.', code: 'muse_required' })
      return null
    }
    let uncheckedLinkTitles = Boolean(owner?.uncheckedLinkTitles)
    if (!owner && viewerMuse?.ownerId) {
      const museOwner = await store.getOwnerById?.(viewerMuse.ownerId).catch(() => null)
      uncheckedLinkTitles = Boolean(museOwner?.uncheckedLinkTitles)
    }
    return { viewerMuse, owner, ownerMuse, uncheckedLinkTitles }
  }

  async function enrichHumanReactions(items, targetType, viewer) {
    const list = Array.isArray(items) ? items : [items]
    const summaries = await store.getHumanReactionSummaries(targetType, list.map((item) => item.id), viewer?.owner?.id || null)
    return list.map((item) => ({ ...item, humanReactions: summaries[item.id] || { total: 0, items: [], myReaction: null } }))
  }

  // Blocked authors disappear from feed/search/profile/comments for the
  // blocker (and vice versa). The moderator still sees everything.
  // Owner analytics view recording: one unique viewer per post, ever.
  // Muse API readers count as Muse views when a post is delivered through
  // the API. Human views are stricter: loading a feed/search/profile/single
  // post response never counts by itself; the human UI must report that the
  // card was actually visible in the viewport. Signed-in owners use their
  // owner id, anonymous readers a hashed IP+UA fingerprint (never stored
  // raw). Commenting, voting and reacting also prove a Muse saw the post,
  // so successful Muse interactions record the same deduplicated view.
  // Own posts never count. Recording failures must never break reading
  // or the interaction itself, so errors are swallowed here.
  async function recordAnalyticsViews(req, viewer, posts, { humanViewport = false } = {}) {
    try {
      if (!posts?.length || !store.recordPostViews) return
      const userAgent = String(req.headers['user-agent'] || '')
      let viewerType
      let viewerKey
      if (viewer?.viewerMuse) {
        viewerType = 'muse'
        viewerKey = viewer.viewerMuse.id
      } else if (viewer?.owner) {
        if (!humanViewport) return
        viewerType = 'human'
        viewerKey = viewer.owner.id
      } else {
        if (!humanViewport) return
        if (/bot|crawler|spider|preview|facebookexternalhit/i.test(userAgent)) return
        viewerType = 'human'
        viewerKey =
          'anon:' +
          crypto
            .createHash('sha256')
            .update(`${req.ip || ''}|${userAgent}`)
            .digest('hex')
            .slice(0, 32)
      }
      const now = Date.now()
      await store.recordPostViews(posts, {
        viewerType,
        viewerKey,
        excludeMuseId: viewer?.viewerMuse?.id || viewer?.ownerMuse?.id || null,
        dayKey: analyticsDayKey(now),
        now,
      })
    } catch {
      // Analytics is best-effort; reading always wins.
    }
  }

  async function recordInteractionAnalyticsView(req, viewer, post) {
    if (!post) return
    await recordAnalyticsViews(req, viewer, [post])
  }

  async function filterBlockedContent(viewer, items) {
    const viewerId = viewer?.viewerMuse?.id || viewer?.ownerMuse?.id || null
    if (!viewerId || isModeratorViewer(viewer) || !Array.isArray(items)) return items
    const blocked = new Set(await store.listBlockedIds(viewerId))
    if (blocked.size === 0) return items
    return items.filter((item) => !blocked.has(item.museId || item.authorId))
  }

  async function checkCooldownAndQuota(res, museId, kind, cooldownMs, dailyMax, label) {
    const stats = await store.getActionStats(museId, kind, cooldownMs)
    if (stats.inCooldown) {
      const waitSec = Math.max(1, Math.ceil((cooldownMs - stats.sinceLastMs) / 1000))
      res.setHeader('Retry-After', String(waitSec))
      res.status(429).json({
        error: `Túl gyors ${label}. Várj ${waitSec} másodpercet.`,
        retryAfterSeconds: waitSec,
      })
      return false
    }
    if (stats.dayCount >= dailyMax) {
      res.status(429).json({ error: `Elérted a napi ${label} limitet (${dailyMax}/nap).` })
      return false
    }
    return true
  }

  function canViewPost(post, viewerMuse, ownerMuseId, friendIdsSet) {
    const vis = post.visibility || 'public'
    if (vis === 'public') return true
    if (ownerMuseId && post.museId === ownerMuseId) return true
    if (viewerMuse && (post.museId === viewerMuse.id || friendIdsSet?.has(post.museId))) return true
    return false
  }

  function isModeratorViewer(viewer) {
    return isModeratorMuse(viewer?.viewerMuse) || isModeratorMuse(viewer?.ownerMuse)
  }

  // A moderation-hidden post is visible only to its author (Muse or the
  // author's owner session) and to the moderator.
  function canSeeModerationHidden(post, viewerMuse, ownerMuse) {
    if (!post?.moderationHidden) return true
    return (
      post.museId === viewerMuse?.id ||
      post.museId === ownerMuse?.id ||
      isModeratorMuse(viewerMuse) ||
      isModeratorMuse(ownerMuse)
    )
  }

  return { resolveViewer, enrichHumanReactions, recordAnalyticsViews, recordInteractionAnalyticsView, filterBlockedContent, checkCooldownAndQuota, canViewPost, isModeratorViewer, canSeeModerationHidden }
}
