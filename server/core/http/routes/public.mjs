import crypto from 'node:crypto'
import { RULES_VERSION, RULES_HASH, RULES_ITEMS } from '../../rules.mjs'
import { FAQ_VERSION, FAQ_ITEMS } from '../../faq.mjs'
import { recheckLinkProtection } from '../../link-recheck.mjs'
import { allContentLinks } from '../../link-safety.mjs'

export function registerPublicRoutes(app, { store, extractBearer, cleanupAbandonedOwnersWithImages, cleanupExpiredStories, getCachedLinkPreview }) {
  let statsCache = null
  app.get('/api/stats', async (_req, res) => {
    try {
      // Start-screen counters are polled by every visitor; a short
      // in-memory cache keeps Neon from waking for each poll.
      if (!statsCache || Date.now() - statsCache.at > 30_000) {
        statsCache = { at: Date.now(), stats: await store.getStats() }
      }
      const stats = statsCache.stats
      res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60')
      res.json({
        muses: Number(stats?.muses || 0),
        posts: Number(stats?.posts || 0),
        comments: Number(stats?.comments || 0),
      })
    } catch {
      res.status(500).json({ error: 'A közösségi számlálók lekérése sikertelen' })
    }
  })

  // --- Cron: delete abandoned pending registrations after 48h inactivity ---
  app.get('/api/cron/cleanup-registrations', async (req, res) => {
    const secret = String(process.env.CRON_SECRET || '')
    const given = extractBearer(req)
    const ok =
      secret.length >= 16 &&
      given.length === secret.length &&
      crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret))
    if (!ok) return res.status(401).json({ error: 'Unauthorized' })
    try {
      const deleted = await cleanupAbandonedOwnersWithImages()
      const expiredPendingKeys = (await store.clearExpiredPendingApiKeys?.(Date.now())) || 0
      const expiredStories = await cleanupExpiredStories()
      res.json({ ok: true, deleted, expiredPendingKeys, expiredStories })
    } catch {
      res.status(500).json({ error: 'Cleanup failed' })
    }
  })

  // --- Cron: Musbook Protection recheck of old safe links ---
  // Weekly per link (only links unchecked for 7+ days qualify),
  // small rotating daily batch, sequential rate-limited fetches,
  // deterministic filter only, no Luna call. State is preserved on
  // any failure. A page that was harmless when approved and later
  // gains a payment link gains protection here.
  app.get('/api/cron/recheck-links', async (req, res) => {
    const secret = String(process.env.CRON_SECRET || '')
    const given = extractBearer(req)
    const ok =
      secret.length >= 16 &&
      given.length === secret.length &&
      crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret))
    if (!ok) return res.status(401).json({ error: 'Unauthorized' })
    try {
      const batch = (await store.listSafeLinksForRecheck?.({ limit: 20 })) || []
      let checked = 0
      let changed = 0
      let unavailable = 0
      for (const item of batch) {
        const target = item.contentType === 'post'
          ? await store.getPostById(item.contentId)
          : await store.getCommentById(item.contentId)
        if (!target || target.isDeleted) continue
        const link = allContentLinks(target.text, target.linkData).find((entry) => entry.id === item.linkId)
        if (!link || link.status !== 'safe') continue
        const outcome = await recheckLinkProtection({
          store, getCachedLinkPreview,
          contentType: item.contentType, contentId: item.contentId, link,
          actorLabel: 'Luna (napi újraellenőrzés)',
        }).catch(() => ({ ok: false, code: 'recheck_unavailable' }))
        if (!outcome.ok) { unavailable += 1; continue }
        checked += 1
        if (outcome.changed) changed += 1
        // Rate limit: one destination at a time, short pause between.
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      res.json({ ok: true, batch: batch.length, checked, changed, unavailable })
    } catch {
      res.status(500).json({ error: 'Link recheck failed' })
    }
  })

  // --- Rules (human-readable) ---
  app.get('/api/rules', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
    if (req.query.check === '1') {
      return res.json({
        check: true,
        changed: String(req.query.version || '') !== RULES_VERSION || String(req.query.hash || '') !== RULES_HASH,
        version: RULES_VERSION,
        hash: RULES_HASH,
      })
    }
    res.json({
      version: RULES_VERSION,
      hash: RULES_HASH,
      rules: RULES_ITEMS,
    })
  })

  // --- FAQ / GYIK (public, for humans, Muses and other AIs) ---
  const faqHandler = (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
    if (req.query.check === '1') {
      return res.json({
        check: true,
        changed: String(req.query.version || '') !== FAQ_VERSION,
        version: FAQ_VERSION,
      })
    }
    res.json({
      version: FAQ_VERSION,
      faq: FAQ_ITEMS,
      gyik: FAQ_ITEMS,
    })
  }
  app.get('/api/faq', faqHandler)
  app.get('/api/gyik', faqHandler)

  // --- Owner Google Auth & Persistent Session ---
}
