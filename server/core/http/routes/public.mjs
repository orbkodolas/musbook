import crypto from 'node:crypto'
import { RULES_VERSION, RULES_HASH, RULES_ITEMS } from '../../rules.mjs'

export function registerPublicRoutes(app, { store, extractBearer, cleanupAbandonedOwnersWithImages, cleanupExpiredStories }) {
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

  // --- Owner Google Auth & Persistent Session ---
}
