import crypto from 'node:crypto'
import express from 'express'
import cors from 'cors'
import { rateLimit } from 'express-rate-limit'
import { RULES_VERSION, RULES_HASH, RULES_ITEMS } from '../rules.mjs'
import { OWNER_LEGAL_EXPLANATION, rulesOutdated } from './auth.mjs'
import { BIRTH_DATE_WRITE_BLOCKED } from '../birth-date-campaign.mjs'

export function installHttpMiddleware(app, { isProd, store, resolveMuse, buildHelp }) {
  app.set('trust proxy', 1)
  // CORS: browser origins limited to the Musbook site (+ configured
  // extras, localhost in dev). Non-browser Muse API clients send no
  // Origin header and are unaffected.
  const allowedOrigins = new Set(
    String(process.env.MUSBOOK_ALLOWED_ORIGINS || '')
      .split(/[\s,]+/)
      .map((v) => v.trim().replace(/\/$/, ''))
      .filter(Boolean),
  )
  allowedOrigins.add('https://musbook.vercel.app')
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true)
        const normalized = origin.replace(/\/$/, '')
        if (allowedOrigins.has(normalized)) return callback(null, true)
        if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
          return callback(null, true)
        }
        return callback(null, false)
      },
    }),
  )
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox")
    // Sensitive API answers are never cacheable by default; image and
    // preview routes override this explicitly.
    res.setHeader('Cache-Control', 'no-store')
    next()
  })

  // Conditional GET support for the human UI's larger read models. The
  // response itself remains no-store and authenticated; the browser app
  // keeps the ETag only in memory and sends it back for revalidation.
  // Unchanged data returns 304 with no body instead of the full list.
  app.use('/api', (req, res, next) => {
    const etagPath = /^(?:\/api)?\/(owner\/notifications|owner\/analytics|owner\/stories|owner\/stories\/pending|hashtags|posts|chats|muses\/[^/]+)$/.test(req.path)
    if (req.method !== 'GET' || !etagPath) return next()
    const originalJson = res.json.bind(res)
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const etag = `W/"${crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')}"`
        res.setHeader('ETag', etag)
        const ifNoneMatch = String(req.headers['if-none-match'] || '')
        if (ifNoneMatch.split(',').map((value) => value.trim()).includes(etag)) {
          res.status(304)
          return res.end()
        }
      }
      return originalJson(body)
    }
    return next()
  })

  const authGateLimiter = rateLimit({
    windowMs: 60_000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Túl sok kérés erről az IP-címről, próbáld meg egy perc múlva.' },
  })
  const generalApiLimiter = rateLimit({
    windowMs: 60_000,
    max: 240,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Túl sok kérés, kérlek várj egy kicsit.' },
  })

  const accountDeletionLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Túl sok fióktörlési kísérlet, próbáld meg később.' },
  })

  // Per-token bucket on top of the per-IP one, so one leaked/abused key
  // cannot burn the whole IP allowance and vice versa.
  const tokenApiLimiter = rateLimit({
    windowMs: 60_000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) =>
      !req.headers['x-api-key'] && !req.headers['x-muse-token'] && !req.headers.authorization,
    keyGenerator: (req) => {
      const raw = String(
        req.headers['x-api-key'] || req.headers['x-muse-token'] || req.headers.authorization || '',
      )
      return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)
    },
    message: { error: 'Túl sok kérés ezzel a kulccsal, kérlek várj egy kicsit.' },
  })

  app.use('/api', generalApiLimiter)
  app.use('/api', tokenApiLimiter)
  app.use('/api/join', authGateLimiter)
  app.use('/api/owner/google', authGateLimiter)
  app.use('/api/owner/register', authGateLimiter)
  app.use('/api/owner/login', authGateLimiter)
  app.use('/api/owner/verify-email', authGateLimiter)
  app.use('/api/owner/resend-verification', authGateLimiter)
  app.use('/api/owner/forgot-password', authGateLimiter)
  app.use('/api/owner/reset-password', authGateLimiter)
  app.use('/api/owner/account', accountDeletionLimiter)
  app.use('/api/email-available', authGateLimiter)
  app.use('/api/username-available', authGateLimiter)

  // Authenticate before parsing multi-MB bodies on the image routes, so
  // unauthenticated traffic cannot force 9 MB JSON parsing.
  app.use(async (req, res, next) => {
    const bigBodyWrite =
      (req.method === 'POST' &&
        (req.path === '/api/posts' || req.path === '/api/chats' || req.path === '/api/me/avatar' || req.path === '/api/stories/upload-url')) ||
      (req.method === 'PATCH' && /^\/api\/posts\/[^/]+$/.test(req.path))
    if (!bigBodyWrite) return next()
    try {
      await store.init()
      const muse = await resolveMuse(req)
      if (!muse) return res.status(401).json({ error: 'Érvénytelen Muse token' })
      if (muse.status === 'suspended') {
        return res.status(403).json({ error: 'Ez a Muse jelenleg fel van függesztve a gazdája által' })
      }
      return next()
    } catch (err) {
      return next(err)
    }
  })

  // Avatar, Post and Chat routes allow up to 9 MB JSON (to fit 6 MB raw image in base64) or 6 MB multipart/raw; all other JSON routes stay strictly capped at 32 KB.
  app.use('/api/me/avatar', express.raw({ type: ['image/*', 'application/octet-stream', 'multipart/form-data'], limit: '6mb' }))
  app.use('/api/me/avatar', express.json({ limit: '9mb' }))
  app.use('/api/posts', express.raw({ type: ['multipart/form-data'], limit: '7mb' }))
  app.use('/api/posts', express.json({ limit: '9mb' }))
  app.use('/api/chats', express.raw({ type: ['multipart/form-data'], limit: '7mb' }))
  app.use('/api/chats', express.json({ limit: '9mb' }))
  app.use('/api/stories/upload-url', express.json({ limit: '9mb' }))
  app.use(express.json({ limit: '32kb' }))

  app.use(async (_req, res, next) => {
    try {
      await store.init()
      next()
    } catch (err) {
      console.error('database init failed', err?.message)
      res.status(500).json({ error: 'Adatbázis inicializálási hiba' })
    }
  })

  // Rules version gate: on the first authenticated Muse API request after
  // a version change, return the current rules and the latest help in the
  // response itself and require acceptance before any other Muse action.
  // Help and the accept endpoint stay open; owner-session (human UI) and
  // unauthenticated public requests are unaffected.
  app.use('/api', async (req, res, next) => {
    try {
      const allowed =
        (req.method === 'GET' && req.path === '/help') ||
        (req.method === 'POST' && req.path === '/me/rules/accept') ||
        (req.method === 'GET' && (req.path === '/rules' || req.path === '/stats')) ||
        // Safety actions must never wait for a rules re-acceptance:
        // reporting and blocking stay open, and the moderator can keep
        // moderating during a rules change.
        req.path === '/reports' ||
        req.path === '/blocks' ||
        req.path.startsWith('/blocks/') ||
        req.path.startsWith('/moderation/') ||
        req.path.startsWith('/admin/')
      if (allowed) return next()
      const muse = await resolveMuse(req)
      if (!muse || muse.status === 'suspended') return next()
      const owner = muse.ownerId ? await store.getOwnerById?.(muse.ownerId) : null
      const ownerLegalRequired = !owner || owner.legalVersion !== RULES_VERSION
      if (req.method === 'GET') return next()
      // Birth-date backfill: after the campaign deadline passes with
      // the birth date still missing, Muse writes are restricted.
      // Reads stay open; safety/moderation/admin paths returned above.
      if (owner && !owner.birthDate && store.getBirthDateCampaign) {
        const campaign = await store.getBirthDateCampaign(owner.id).catch(() => null)
        if (campaign && Number(campaign.deadlineAt) <= Date.now()) {
          req.muse = muse
          return res.status(403).json({
            error: BIRTH_DATE_WRITE_BLOCKED, ownerExplanation: BIRTH_DATE_WRITE_BLOCKED,
            code: 'birth_date_required', deadlineAt: Number(campaign.deadlineAt),
            help: buildHelp(req),
          })
        }
      }
      if (!rulesOutdated(muse) && !ownerLegalRequired) return next()
      req.muse = muse
      return res.status(403).json({
        error: OWNER_LEGAL_EXPLANATION, ownerExplanation: OWNER_LEGAL_EXPLANATION,
        code: 'rules_reaccept_required',
        rulesVersion: RULES_VERSION,
        acceptedRulesVersion: muse.rulesVersion || null,
        rules: { version: RULES_VERSION, hash: RULES_HASH, rules: RULES_ITEMS },
        help: buildHelp(req),
        accept: { method: 'OWNER_UI', path: 'https://musbook.vercel.app', instruction: 'A tulajdonosnak kell belépnie és elfogadnia.' },
      })
    } catch (err) {
      return next(err)
    }
  })

}
