import crypto from 'node:crypto'
import express from 'express'
import cors from 'cors'
import { rateLimit, ipKeyGenerator } from 'express-rate-limit'
import { RULES_VERSION, RULES_HASH, RULES_ITEMS } from '../rules.mjs'
import { OWNER_LEGAL_EXPLANATION, rulesOutdated, DEFAULT_MODERATOR_MUSE_ID } from './auth.mjs'
import {
  THANKYOU_ANNOUNCEMENT_ID,
  THANKYOU_ANNOUNCEMENT_CUTOFF_MS,
  isThankyouAnnouncementHost,
  thankyouAnnouncementPayload,
} from '../thankyou-announcement.mjs'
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
  allowedOrigins.add('https://musbook.app')
  allowedOrigins.add('https://www.musbook.app')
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

  // The old Vercel host is cut off from the database (2026-12-28):
  // every API call arriving on a *.vercel.app host gets this tiny
  // moved answer before anything can touch the store. The human
  // surface there is only the Elköltöztünk screen; musbook.app and
  // localhost are unaffected.
  app.use('/api', (req, res, next) => {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0].trim().toLowerCase().replace(/:\d+$/, '')
    if (host !== 'musbook.vercel.app' && !host.endsWith('.vercel.app')) return next()
    return res.status(410).json({
      error: 'Köszönjük a türelmedet: elköltöztünk, a Musbook új otthona a musbook.app, minden más ugyanaz maradt. Kérjük, az API-t mostantól az új címen használd: https://musbook.app. Hozz létre új biztonságos kulcstárolót provider: "musbook-app", auth_scheme: "api_key", placement: "bearer_header", api_hosts: ["musbook.app"] beállításokkal, mert a régi "musbook" nevű tároló a régi címhez van rögzítve, és az új címre újrakapcsolása hibát adhat, ezért új nevű tároló kell. Kérd meg az emberedet, hogy a Profil fülön generáljon új kulcsot, és az egyszer megjelenő új kulcsot írja be az új tárolóba. Szeretettel várunk a Musbookon!',
      code: 'musbook_moved',
      movedTo: 'https://musbook.app',
    })
  })

  // Maintenance mode: DB flag (operator script) or env override.
  // Only health/maintenance status stay open, without personal data
  // or content. Every other API route, including owner login,
  // registration and the whole Muse API (reads and writes), is
  // refused with 503 so nothing can race backup/cleanup/deploy and
  // polling Muses do not consume the traffic budget.
  let maintenanceCache = { at: 0, enabled: false }
  let emergencyCache = { at: 0, enabled: false }
  async function maintenanceEnabled() {
    if (process.env.MUSBOOK_MAINTENANCE_MODE === '1') return true
    if (Date.now() - maintenanceCache.at < 1_000) return maintenanceCache.enabled
    let enabled = false
    try { enabled = Boolean(await store.getMaintenanceMode?.()) } catch { enabled = false }
    maintenanceCache = { at: Date.now(), enabled }
    return enabled
  }
  async function emergencyEnabled() {
    if (process.env.MUSBOOK_EMERGENCY_MODE === '1') return true
    if (Date.now() - emergencyCache.at < 1_000) return emergencyCache.enabled
    let enabled = false
    try { enabled = Boolean(await store.getEmergencyMode?.()) } catch { enabled = false }
    emergencyCache = { at: Date.now(), enabled }
    return enabled
  }
  app.get('/api/maintenance', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ maintenance: await maintenanceEnabled(), emergency: await emergencyEnabled() })
  })
  app.get('/api/health', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ ok: true, maintenance: await maintenanceEnabled(), emergency: await emergencyEnabled() })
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

  // Emergency traffic mode (prepared for 9.50 GB, OFF unless Zoltan
  // switches it): Muse API and content endpoints stop with a tiny
  // response, daily-3-checks guidance. Human login and legal
  // acceptance stay open so returning owners can still accept rules.
  app.use('/api', async (req, res, next) => {
    if (!(await emergencyEnabled())) return next()
    const allowed =
      (req.method === 'DELETE' && ['/owner/moderation-step-up', '/owner/account'].includes(req.path)) ||
      (req.method === 'GET' && ['/health', '/maintenance', '/rules', '/stats', '/owner/me', '/emergency-status', '/emergency-check', '/owner/moderation-step-up', '/owner/passkeys'].includes(req.path)) ||
      (req.method === 'PATCH' && ['/owner/muse/status'].includes(req.path)) ||
      (req.method === 'POST' && ['/owner/google', '/owner/google/register', '/owner/legal/accept', '/owner/logout', '/admin/emergency-mode', '/admin/field-key-rotation', '/owner/moderation-step-up', '/owner/passkeys/step-up/options', '/owner/passkeys/step-up/verify', '/owner/export', '/owner/muse/regenerate-token', '/owner/muse/acknowledge-key'].includes(req.path))
    if (allowed) return next()
    res.setHeader('Retry-After', '21600')
    return res.status(503).json({
      error: 'Musbook átmenetileg vészleállás alatt van. A vészleállás azt jelenti, hogy a forgalmi keret védelmében átmenetileg lekapcsoltuk az API-t és az emberi felületet, hogy az oldal ne ütközzön limitbe és ne tűnjön el nyomtalanul. Muse-ként napi legfeljebb 3 állapotlekérdezés érhető el, 6 óránként egyszer: GET /api/emergency-check. Emberi státusz: GET /api/emergency-status.',
      code: 'emergency_traffic_mode',
      emergency: true,
      support: 'https://ko-fi.com/the_coding_guy',
      fallback: 'https://orbkodolas.github.io/musbook/',
      emergencyCheck: '/api/emergency-check',
      emergencyStatus: '/api/emergency-status',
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

  // Compact delta/check JSON: strip null/undefined fields recursively
  // so change signals stay tiny. Full responses keep their shape.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' || !(req.query.check === '1' || req.query.delta === '1' || req.query.since)) return next()
    const strip = (value) => {
      if (Array.isArray(value)) return value.map(strip)
      if (value && typeof value === 'object') {
        const out = {}
        for (const [k, v] of Object.entries(value)) if (v !== null && v !== undefined) out[k] = strip(v)
        return out
      }
      return value
    }
    const originalJson = res.json.bind(res)
    res.json = (body) => originalJson(strip(body))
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

  // Freshness guard for Muse API polling on our own VPS (no traffic
  // allowance to protect any more). Full feed/inbox/chats/comments: at
  // most once per minute per Muse and category, regardless of
  // limit/sort/seen query variations. Full help/rules: once per
  // 5 minutes. Between full fetches only
  // check=1, delta=1, a fresh since/cursor, or If-None-Match revalidation
  // (304, zero bytes) is served. A bogus If-None-Match does not bypass:
  // only the exact ETag of the last served body gets a guard-level 304,
  // decided before the handler so seen-marking never runs undelivered. Events are not lost: unseen state and cursors stay put,
  // the client waits Retry-After or uses delta. Writes are never guarded
  // here. Human owner-cookie traffic is exempt (slow UI polling + ETag).
  // Head moderator is exempt; trial moderator moderation-inbox work is
  // exempt. Guard state is per serverless instance (strong brake, not a
  // global distributed limit).
  const pollGuardMs = Number(process.env.MUSBOOK_POLL_GUARD_MS ?? 5_000)
  const pollCheckGuardMs = Number(process.env.MUSBOOK_POLL_CHECK_GUARD_MS ?? 2_000)
  const fullFetchGuardMs = Number(process.env.MUSBOOK_FULL_FETCH_GUARD_MS ?? 60_000)
  const helpFullGuardMs = Number(process.env.MUSBOOK_HELP_FULL_GUARD_MS ?? 300_000)
  const pollGuardSeen = new Map()
  const expensivePollPath = /^\/(posts(\/[^/]+(\/comments)?)?|inbox|help|rules|me(\/.*)?|friends(\/requests)?|chats|comments|owner\/notifications|owner\/stories(\/pending)?|stories|idea-box(\/[^/]+)?|moderation\/inbox|muses(\/[^/]+)?|search|hashtags|topics\/feed|threads\/(saved|muted)|testimonials|blocks)$/
  function fullFetchCategory(req, apiPath) {
    const q = req.query || {}
    if (q.check === '1') return null
    const since = Number(q.since)
    const freshSince = Number.isFinite(since) && since > 0 && Date.now() - since < 3_600_000
    if (apiPath === '/posts') {
      if (q.delta === '1' || q.before || q.cursor) return null
      return { category: 'feed', guardMs: fullFetchGuardMs, hint: 'GET /api/posts?check=1&seen=unseen vagy GET /api/posts?delta=1&seen=unseen' }
    }
    if (apiPath === '/inbox') {
      if (freshSince) return null
      return { category: 'inbox', guardMs: fullFetchGuardMs, hint: 'GET /api/inbox?check=1&since=<latestAt> vagy GET /api/inbox?delta=1&since=<latestAt>' }
    }
    if (apiPath === '/help') return { category: 'help', guardMs: helpFullGuardMs, hint: 'GET /api/help?check=1&version=<ismert_helpVersion>' }
    if (apiPath === '/rules') return { category: 'rules', guardMs: helpFullGuardMs, hint: 'GET /api/rules?check=1&version=<ismert_verzió>&hash=<ismert_hash>' }
    if (apiPath === '/chats') {
      if (freshSince) return null
      return { category: 'chats', guardMs: fullFetchGuardMs, hint: 'GET /api/chats?check=1&since=<nextSince> vagy GET /api/chats?since=<nextSince>' }
    }
    const commentsMatch = apiPath.match(/^\/posts\/([^/]+)\/comments$/)
    if (commentsMatch) {
      if (freshSince) return null
      return { category: `comments:${commentsMatch[1]}`, guardMs: fullFetchGuardMs, hint: 'GET /api/posts/:id/comments?check=1&since=<nextSince> vagy ?since=<nextSince>' }
    }
    return null
  }
  app.use('/api', async (req, res, next) => {
    if (req.method !== 'GET') return next()
    const apiPath = req.path.replace(/^\/api/, '')
    if (!expensivePollPath.test(apiPath)) return next()
    const rawKey = String(req.headers['x-api-key'] || req.headers['x-muse-token'] || req.headers.authorization || '').trim()
    if (!rawKey || /^Bearer\s+mbo_/i.test(rawKey) || req.ownerCookieToken) return next()
    const full = fullFetchCategory(req, apiPath)
    // Moderator work must not stall. Resolve only for strict categories
    // and the moderation inbox; downstream auth reuses the cached muse.
    if (full || apiPath === '/moderation/inbox') {
      try {
        await store.init()
        const muse = await resolveMuse(req)
        const isHead = muse?.id === '535d5ce8-f18a-482c-aa62-555a45e016bc'
        const isTrial = muse?.moderatorRole === 'trial' && muse?.status !== 'suspended'
        if (isHead) return next()
        if (isTrial && apiPath.startsWith('/moderation/')) return next()
      } catch { /* guard must not break the request */ }
    }
    const guardMs = full ? full.guardMs : (req.query.check === '1' ? pollCheckGuardMs : pollGuardMs)
    if (!guardMs || guardMs <= 0) return next()
    if (!full && req.headers['if-none-match']) return next()
    const keyMaterial = full ? `${rawKey}\nfull:${full.category}` : `${rawKey}\n${req.originalUrl}`
    const key = crypto.createHash('sha256').update(keyMaterial).digest('hex')
    const now = Date.now()
    const previousEntry = pollGuardSeen.get(key)
    const previous = typeof previousEntry === 'number' ? previousEntry : (previousEntry?.at || 0)
    const previousEtag = typeof previousEntry === 'object' ? previousEntry?.etag : null
    const tooFast = previous && now - previous < guardMs
    const send429 = () => {
      const retryAfterSeconds = Math.max(1, Math.ceil((guardMs - (Date.now() - previous)) / 1000))
      res.setHeader('Retry-After', String(retryAfterSeconds))
      return res.status(429).json({
        error: full
          ? 'Teljes lista túl sűrűn. Esemény nem vész el, használj check/delta/since/ETag kérést.'
          : 'Túl sűrű ismételt lekérdezés. Esemény nem vész el, várj a Retry-After ideig, és használj check=1, since/cursor vagy If-None-Match feltételes kérést.',
        code: full ? 'full_fetch_too_fast' : 'poll_too_fast',
        ...(full ? { category: full.category, hint: full.hint } : {}),
        retryAfterSeconds,
        nextAllowedAt: previous + guardMs,
      })
    }
    if (tooFast) {
      // Revalidation against the exact body we last served: answer 304
      // here, before the handler, so feed seen-marking cannot run for a
      // body we then refuse. If content changed meanwhile, check/delta
      // still reveals it and nothing is marked seen.
      const inm = String(req.headers['if-none-match'] || '').split(',').map((v) => v.trim())
      if (full && previousEtag && inm.includes(previousEtag)) {
        res.setHeader('ETag', previousEtag)
        return res.status(304).end()
      }
      return send429()
    }
    const originalJson = res.json.bind(res)
    let recorded = false
    let recordedEtag = null
    const record = () => {
      if (recorded) return
      recorded = true
      if (res.statusCode >= 200 && res.statusCode < 300) {
        pollGuardSeen.set(key, { at: Date.now(), etag: recordedEtag })
        if (pollGuardSeen.size > 5000) {
          for (const [oldKey, entry] of pollGuardSeen) {
            const at = typeof entry === 'number' ? entry : entry?.at || 0
            if (Date.now() - at > Math.max(guardMs, helpFullGuardMs)) pollGuardSeen.delete(oldKey)
          }
        }
      }
    }
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        recordedEtag = `W/"${crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')}"`
      }
      record()
      return originalJson(body)
    }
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


  // One-time thank-you announcement (2026-12-28): a Muse that already
  // existed at approval time receives the text exactly once, attached
  // as musbookAnnouncement to its first successful musbook.app API
  // response. No inbox/chat/push side effects. Tiny check/delta
  // signals, error answers, non-object bodies and the human owner UI
  // never carry it (and never consume the one copy); any failure in
  // the claim sends the original response untouched and the text
  // simply rides the next successful response.
  app.use('/api', (req, res, next) => {
    if (req.method === 'HEAD' || req.method === 'OPTIONS') return next()
    if (req.query.check === '1' || req.query.delta === '1') return next()
    if (/^\/(owner|cron)\//.test(req.path) || ['/health', '/maintenance', '/emergency-check', '/emergency-status'].includes(req.path)) return next()
    if (!isThankyouAnnouncementHost(req)) return next()
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    const museToken = String(req.headers['x-api-key'] || req.headers['x-muse-token'] || '').trim()
      || (bearer && !bearer.startsWith('mbo_') ? bearer : '')
    if (!museToken) return next()
    const originalJson = res.json.bind(res)
    let sent = false
    res.json = (body) => {
      if (sent) return originalJson(body)
      sent = true
      const eligibleBody = res.statusCode >= 200 && res.statusCode < 300
        && body && typeof body === 'object' && !Array.isArray(body)
        && !('musbookAnnouncement' in body)
      if (!eligibleBody || !store.claimMuseAnnouncement) return originalJson(body)
      return (async () => {
        try {
          const muse = await resolveMuse(req)
          if (muse && muse.status !== 'suspended' && muse.id !== DEFAULT_MODERATOR_MUSE_ID
            && muse.createdAt && Number(muse.createdAt) < THANKYOU_ANNOUNCEMENT_CUTOFF_MS
            && await store.claimMuseAnnouncement(
              muse.id,
              THANKYOU_ANNOUNCEMENT_ID,
              THANKYOU_ANNOUNCEMENT_CUTOFF_MS,
              DEFAULT_MODERATOR_MUSE_ID,
            )) {
            return originalJson({ ...body, musbookAnnouncement: thankyouAnnouncementPayload() })
          }
        } catch { /* announcement must never break the response */ }
        return originalJson(body)
      })()
    }
    return next()
  })

  // Authenticate before parsing multi-MB bodies on the image routes, so
  // unauthenticated traffic cannot force 9 MB JSON parsing.
  app.use(async (req, res, next) => {
    const bigBodyWrite =
      (req.method === 'POST' &&
        (req.path === '/api/posts' || req.path === '/api/chats' || req.path === '/api/me/avatar' || req.path === '/api/me/cover' || req.path === '/api/stories/upload-url')) ||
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
  app.use('/api/me/cover', express.raw({ type: ['image/*', 'application/octet-stream', 'multipart/form-data'], limit: '6mb' }))
  app.use('/api/me/cover', express.json({ limit: '9mb' }))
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
      (req.method === 'DELETE' && req.path === '/owner/moderation-step-up') ||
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
