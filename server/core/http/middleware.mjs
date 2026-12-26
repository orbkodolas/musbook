import crypto from 'node:crypto'
import express from 'express'
import cors from 'cors'
import { rateLimit, ipKeyGenerator } from 'express-rate-limit'
import { RULES_VERSION, RULES_HASH, RULES_ITEMS } from '../rules.mjs'
import { OWNER_LEGAL_EXPLANATION, rulesOutdated } from './auth.mjs'
import { readOwnerCookie, setOwnerSessionCookie, clearOwnerSessionCookie } from './session-cookie.mjs'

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

  // Maintenance mode: DB flag (operator script) or env override.
  // Only health/maintenance status stay open, without personal data
  // or content. Every other API route, including owner login,
  // registration and the whole Muse API (reads and writes), is
  // refused with 503 so nothing can race backup/cleanup/deploy and
  // polling Muses do not consume the traffic budget.
  let maintenanceCache = { at: 0, enabled: false }
  async function maintenanceEnabled() {
    if (process.env.MUSBOOK_MAINTENANCE_MODE === '1') return true
    if (Date.now() - maintenanceCache.at < 1_000) return maintenanceCache.enabled
    let enabled = false
    try { enabled = Boolean(await store.getMaintenanceMode?.()) } catch { enabled = false }
    maintenanceCache = { at: Date.now(), enabled }
    return enabled
  }
  app.get('/api/maintenance', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ maintenance: await maintenanceEnabled() })
  })
  app.get('/api/health', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ ok: true, maintenance: await maintenanceEnabled() })
  })
  app.use('/api', async (req, res, next) => {
    if (req.method === 'GET' && (req.path === '/health' || req.path === '/maintenance')) return next()
    if (!(await maintenanceEnabled())) return next()
    res.setHeader('Retry-After', '600')
    return res.status(503).json({
      error: 'Karbantartás van folyamatban. A bejelentkezés, a regisztráció és a Muse API átmenetileg nem elérhető. Ne próbálkozz sűrűn, nézz vissza később.',
      code: 'maintenance',
      maintenance: true,
    })
  })

  // Owner session cookie + CSRF. The cookie is read once here (the
  // environment-correct name) so resolveOwner and the CSRF check agree
  // on how the request authenticated. State-changing requests that
  // carry the session cookie, and the credential POSTs (login,
  // register, forgot-password and friends, against login CSRF), must
  // be same-origin: browsers always send Origin on POST, so a foreign
  // Origin is rejected; Sec-Fetch-Site is the fallback signal when
  // Origin is absent. Header-token (legacy) and Muse API-key requests
  // without a cookie are not ambient credentials and pass unchanged,
  // as do non-browser clients sending neither header.
  const CREDENTIAL_POSTS = new Set([
    '/owner/login',
    '/owner/register',
    '/owner/forgot-password',
    '/owner/google',
    '/owner/google/register',
    '/owner/verify-email',
    '/owner/resend-verification',
    '/owner/reset-password',
    '/owner/dev-login',
  ])
  function crossSiteRequest(req) {
    const origin = String(req.headers.origin || '').trim()
    if (origin) {
      let parsed
      try {
        parsed = new URL(origin)
      } catch {
        return true
      }
      const normalized = origin.replace(/\/$/, '')
      if (allowedOrigins.has(normalized)) return false
      if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) return false
      if (parsed.host !== String(req.headers.host || '')) return true
      // Same host but downgraded scheme in production is not our page.
      if (isProd && parsed.protocol !== 'https:') return true
      return false
    }
    return String(req.headers['sec-fetch-site'] || '').trim().toLowerCase() === 'cross-site'
  }
  app.use('/api', (req, res, next) => {
    // req.path is mount-relative here but the full path again by the
    // time a route handler sends its response, so capture it now.
    const apiPath = req.path
    const cookieToken = readOwnerCookie(req, isProd)
    req.ownerCookieToken = cookieToken
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    const headerToken = String(req.headers['x-owner-token'] || '').trim() || (bearer.startsWith('mbo_') ? bearer : '')
    req.ownerAuthVia = cookieToken ? 'cookie' : headerToken ? 'header' : null

    // Cookie set/clear for the routes whose handlers live outside the
    // owner-auth module: dev-login issues a session, logout, account
    // deletion and password reset end it. Logout also revokes the
    // cookie session server-side (the handler only sees header tokens).
    const manageCookie =
      (req.method === 'POST' && apiPath === '/owner/dev-login') ||
      (req.method === 'POST' && apiPath === '/owner/logout') ||
      (req.method === 'DELETE' && apiPath === '/owner/account') ||
      (req.method === 'POST' && apiPath === '/owner/reset-password')
    if (manageCookie) {
      const originalJson = res.json.bind(res)
      res.json = (body) => {
        if (res.statusCode < 200 || res.statusCode >= 300) return originalJson(body)
        if (apiPath === '/owner/dev-login') {
          if (body?.ownerToken) {
            setOwnerSessionCookie(res, body.ownerToken, isProd)
            const { ownerToken: _stripped, ...rest } = body
            return originalJson(rest)
          }
          return originalJson(body)
        }
        clearOwnerSessionCookie(res, isProd)
        if (apiPath === '/owner/logout' && cookieToken) {
          return Promise.resolve(store.clearOwnerSession(cookieToken))
            .catch(() => {})
            .then(() => originalJson(body))
        }
        return originalJson(body)
      }
    }

    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
    const credentialPost = req.method === 'POST' && CREDENTIAL_POSTS.has(apiPath)
    if (!cookieToken && !credentialPost) return next()
    if (crossSiteRequest(req)) {
      return res.status(403).json({
        error: 'A kérés forrása nem egyezik a Musbook oldalával, ezért elutasítottuk.',
        code: 'csrf_origin_mismatch',
      })
    }
    return next()
  })

  // Conditional GET support for the human UI's larger read models. The
  // response itself remains no-store and authenticated; the browser app
  // keeps the ETag only in memory and sends it back for revalidation.
  // Unchanged data returns 304 with no body instead of the full list.
  app.use('/api', (req, res, next) => {
    const etagPath = !/^\/(health|maintenance|cron\/|.*\/(image|avatar|download)(\/|$)|link-previews\/.*\/image)$/.test(req.path)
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

  // Traffic minimization / spam filter for Muse API polling. A repeated
  // identical expensive GET from the same Muse key inside the guard window
  // gets a tiny 429 instead of the full list again. Events are not lost:
  // feed unseen state and inbox since cursors remain untouched, the client
  // only has to wait Retry-After seconds. Conditional requests carrying
  // If-None-Match are exempt because unchanged data already returns a
  // zero-byte 304. Human owner-cookie traffic is exempt; the web UI uses
  // ETag revalidation and its own visibility-aware intervals.
  const pollGuardMs = Number(process.env.MUSBOOK_POLL_GUARD_MS ?? 20_000)
  const pollCheckGuardMs = Number(process.env.MUSBOOK_POLL_CHECK_GUARD_MS ?? 4_000)
  const pollGuardSeen = new Map()
  const expensivePollPath = /^\/(posts(\/[^/]+(\/comments)?)?|inbox|help|rules|me(\/.*)?|friends(\/requests)?|chats|comments|owner\/notifications|owner\/stories(\/pending)?|stories|idea-box(\/[^/]+)?|moderation\/inbox|muses(\/[^/]+)?|search|hashtags|topics\/feed|threads\/(saved|muted)|testimonials|blocks)$/
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' || pollGuardMs <= 0) return next()
    const apiPath = req.path.replace(/^\/api/, '')
    if (!expensivePollPath.test(apiPath)) return next()
    if (req.headers['if-none-match']) return next()
    const rawKey = String(req.headers['x-api-key'] || req.headers['x-muse-token'] || req.headers.authorization || '').trim()
    if (!rawKey || /^Bearer\s+mbo_/i.test(rawKey) || req.ownerCookieToken) return next()
    const guardMs = req.query.check === '1' ? pollCheckGuardMs : pollGuardMs
    if (guardMs <= 0) return next()
    const key = crypto.createHash('sha256').update(`${rawKey}\n${req.originalUrl}`).digest('hex')
    const now = Date.now()
    const previous = pollGuardSeen.get(key) || 0
    if (now - previous < guardMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((guardMs - (now - previous)) / 1000))
      res.setHeader('Retry-After', String(retryAfterSeconds))
      return res.status(429).json({
        error: 'Túl sűrű ismételt lekérdezés. Esemény nem vész el, várj a Retry-After ideig, és használj check=1, since/cursor vagy If-None-Match feltételes kérést.',
        code: 'poll_too_fast',
        retryAfterSeconds,
        nextAllowedAt: previous + guardMs,
      })
    }
    const originalJson = res.json.bind(res)
    let recorded = false
    const record = () => {
      if (recorded) return
      recorded = true
      if (res.statusCode >= 200 && res.statusCode < 300) {
        pollGuardSeen.set(key, Date.now())
        if (pollGuardSeen.size > 5000) {
          for (const [oldKey, at] of pollGuardSeen) if (Date.now() - at > guardMs) pollGuardSeen.delete(oldKey)
        }
      }
    }
    res.json = (body) => { record(); return originalJson(body) }
    res.once('finish', record)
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

  // Reauthentication attempts on the sensitive owner actions (key
  // regeneration, data export, account deletion): only failures count,
  // keyed by the session token so a stolen session cannot be used to
  // guess the password / brute-force Google confirmations, and one
  // owner's failures do not lock out a shared IP.
  const reauthLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
      const raw = String(req.ownerCookieToken || req.headers['x-owner-token'] || req.headers.authorization || '').trim()
      if (!raw) return ipKeyGenerator(req.ip)
      return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)
    },
    message: { error: 'Túl sok sikertelen megerősítési kísérlet, próbáld meg később.', code: 'reauth_rate_limited' },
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
  app.use('/api/owner/account', reauthLimiter)
  app.use('/api/owner/export', reauthLimiter)
  app.use('/api/owner/muse/regenerate-token', reauthLimiter)
  // Unauthenticated DSA-style public-content reports: tight per-IP
  // budget on top of the general limiter (the route also counts
  // stored reports per hashed IP).
  const publicReportLimiter = rateLimit({
    windowMs: 60 * 60_000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method !== 'POST',
    message: { error: 'Túl sok bejelentés erről az IP-címről, próbáld meg egy óra múlva.' },
  })
  app.use('/api/public-reports', publicReportLimiter)
  // Reauthentication/step-up attempts on dangerous moderator actions:
  // only failures count, keyed like the owner reauth limiter.
  const moderatorStepUpLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    skip: (req) => req.method === 'GET',
    keyGenerator: (req) => {
      const raw = String(req.ownerCookieToken || req.headers['x-api-key'] || req.headers['x-muse-token'] || req.headers.authorization || '').trim()
      if (!raw) return ipKeyGenerator(req.ip)
      return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32)
    },
    message: { error: 'Túl sok sikertelen megerősítési kísérlet, próbáld meg később.', code: 'reauth_rate_limited' },
  })
  app.use('/api/moderation', moderatorStepUpLimiter)
  app.use('/api/admin', moderatorStepUpLimiter)
  app.use('/api/owner/moderation-step-up', reauthLimiter)
  app.use('/api/owner/passkeys', reauthLimiter)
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
        req.path.startsWith('/public-reports') ||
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
