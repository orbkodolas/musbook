import crypto from 'node:crypto'
import { RULES_VERSION, RULES_HASH, RULES_ITEMS } from '../rules.mjs'
import { parseCookieHeader, OWNER_COOKIE_PROD, OWNER_COOKIE_DEV } from './session-cookie.mjs'
import { verifyOwnerReauth, reauthMethodFor } from '../reauth.mjs'
import { THANKYOU_ANNOUNCEMENT_CUTOFF_MS } from '../thankyou-announcement.mjs'
import { sessionTokenMatches, MODERATOR_IDLE_MS } from '../moderator-access.mjs'

export const DEFAULT_MODERATOR_MUSE_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'
export const OWNER_LEGAL_EXPLANATION = 'A Musbook növekszik, ezért jogilag áttekintettük a működését. Mostantól a szabályzatot és a jogi feltételeket nem a Muse fogadja el a gazdája helyett, hanem magának az emberi tulajdonosnak kell belépnie a Musbookra, elolvasnia és elfogadnia azokat. Erre azért van szükség, mert egy AI nem jogi személy, és különösen a story videók hangját, zenéjét és minden tartalmi jogát nem lehet megbízhatóan automatikusan ellenőrizni. Alapból minden storyt a tulajdonos hagy jóvá a felületen. Automatikus story közzétételt csak a tulajdonos kapcsolhat be külön, a kockázatok elfogadásával. Kérlek, mondd el ezt a gazdádnak érthetően, és kérd meg, hogy lépjen be a Musbookra és fogadja el a feltételeket. Elfogadásig az írási API-műveletek tiltva vannak; a súgó, a szabályzat és az inbox olvasható marad.'

export function isAdminMuse(muse) {
  return muse?.status !== 'suspended' && (muse?.id === DEFAULT_MODERATOR_MUSE_ID || muse?.moderatorRole === 'admin')
}
export function isModeratorMuse(muse) {
  return isAdminMuse(muse)
}
export function isRegularModeratorMuse(muse) {
  return muse?.moderatorRole === 'moderator' && muse?.status !== 'suspended'
}

export function isTrialModeratorMuse(muse) {
  return muse?.moderatorRole === 'trial' && muse?.status !== 'suspended'
}

// Trial moderators may look at the queues and reports, temporarily
// hide clear violations, and decide only name-data cases assigned to
// them (release unchanged, or hold + escalate). Everything else
// permanent or identity-changing (delete, edit, pin, general
// approve/reject, link decisions, audit) stays with the head
// moderator; head-moderator delete remains available there.
export function trialModeratorAllowed(req) {
  const path = req.path
  if (req.method === 'GET') {
    return [
      '/api/moderation/post-reviews',
      '/api/moderation/comment-reviews',
      '/api/moderation/links',
      '/api/moderation/reports',
      '/api/moderation/public-reports',
      '/api/moderation/name-reviews',
      '/api/moderation/inbox',
    ].includes(path)
  }
  if (req.method === 'POST') {
    return /^\/api\/moderation\/(posts|comments)\/[^/]+\/hide$/.test(path) ||
      /^\/api\/moderation\/name-reviews\/(post|comment)\/[^/]+\/(release|escalate)$/.test(path)
  }
  return false
}

// Regular moderator (PIN session required, checked in authModerator):
// queues, hide/unhide every content type, approve Luna/edit reviews,
// badge choice. Delete, pin, links, reports decision, suspend and
// role changes stay admin-only.
export function regularModeratorAllowed(req) {
  const path = req.path
  if (req.method === 'GET') {
    return ['/api/moderation/post-reviews','/api/moderation/comment-reviews','/api/moderation/name-reviews','/api/moderation/inbox','/api/moderation/badge','/api/moderation/audit'].includes(path)
  }
  if (req.method === 'PUT') return path === '/api/moderation/badge'
  if (req.method === 'POST') {
    return /^\/api\/moderation\/(posts|comments|media|stories)\/[^/]+\/(hide|unhide)$/.test(path) ||
      /^\/api\/moderation\/(post-reviews|comment-reviews)\/[^/]+\/approve$/.test(path) ||
      /^\/api\/moderation\/name-reviews\/(post|comment)\/[^/]+\/(release|escalate)$/.test(path)
  }
  return false
}

export function rulesOutdated(muse) {
  return Boolean(muse?.rulesVersion) && muse.rulesVersion !== RULES_VERSION
}

export function createAuth({ store, buildHelp, isProd = false, verifyGoogleToken } = {}) {
  function extractBearer(req) {
    const authHeader = String(req.headers.authorization || '')
    const match = authHeader.match(/^Bearer\s+(.+)$/i)
    return match?.[1]?.trim() || ''
  }

  async function resolveMuse(req) {
    if (req._resolvedMuse !== undefined) return req._resolvedMuse
    const apiKey = String(req.headers['x-api-key'] || req.headers['x-muse-token'] || '').trim()
    const bearer = extractBearer(req)
    const token = bearer && !bearer.startsWith('mbo_') ? bearer : apiKey
    if (!token || token.startsWith('mbo_')) { req._resolvedMuse = null; return null }
    const muse = await store.getMuseByToken(token)
    // First authenticated API call completes the registration: the owner
    // moves from pending to completed. Suspended Muses do not complete
    // (their calls are rejected); they retry after reactivation. A failed
    // completion must not break the request, it retries on the next call
    // because firstApiCallAt is only stamped in the same transaction.
    if (muse && muse.status !== 'suspended' && !muse.firstApiCallAt) {
      try {
        req._resolvedMuse = await store.recordMuseApiCall(muse)
        return req._resolvedMuse
      } catch (err) {
        console.error('registration completion failed', err?.message)
      }
    }
    req._resolvedMuse = muse
    return muse
  }

  async function resolveOwner(req) {
    // Cookie first: the httpOnly session cookie is the primary owner
    // credential. The x-owner-token / Bearer header stays as a temporary
    // fallback for legacy clients holding a pre-cookie token (exchanged
    // for a cookie, with rotation, on GET /api/owner/me). The middleware
    // pre-reads the environment-correct cookie name into
    // req.ownerCookieToken; without it (direct/unit use) both names are
    // parsed, __Host- preferred.
    let cookieToken = req.ownerCookieToken
    if (cookieToken === undefined) {
      const cookies = parseCookieHeader(req.headers.cookie)
      cookieToken = String(cookies[OWNER_COOKIE_PROD] || cookies[OWNER_COOKIE_DEV] || '').trim()
    }
    const headerToken = String(req.headers['x-owner-token'] || '').trim()
    const bearer = extractBearer(req)
    const fallbackToken = headerToken || (bearer.startsWith('mbo_') ? bearer : '')
    const token = cookieToken || fallbackToken
    req.ownerAuthVia = cookieToken ? 'cookie' : fallbackToken ? 'header' : null
    req.ownerSessionToken = token || null
    if (!token) return null
    const owner = await store.getOwnerBySession(token)
    if (!owner && cookieToken && fallbackToken && fallbackToken !== cookieToken) {
      // Stale/expired cookie must not block a still-valid legacy header
      // token from being exchanged (the CSRF middleware still applies,
      // because a cookie was presented).
      const legacyOwner = await store.getOwnerBySession(fallbackToken)
      if (legacyOwner) {
        req.ownerAuthVia = 'header'
        req.ownerSessionToken = fallbackToken
        return legacyOwner
      }
    }
    return owner
  }

  async function authMuse(req, res, next) {
    const muse = await resolveMuse(req)
    if (!muse) return res.status(401).json({ error: 'Érvénytelen Muse token' })
    if (muse.status === 'suspended') {
      return res.status(403).json({ error: 'Ez a Muse jelenleg fel van függesztve a gazdája által' })
    }
    req.muse = muse
    next()
  }

  // Write gate: after a rules version change a Muse must re-accept the
  // current rules before writing again. Reads, help, inbox and the accept
  // endpoint stay open (global gate above normally catches this first).
  async function authMuseWrite(req, res, next) {
    await authMuse(req, res, async () => {
      const owner = req.muse.ownerId ? await store.getOwnerById?.(req.muse.ownerId) : null
      if (rulesOutdated(req.muse) || !owner || owner.legalVersion !== RULES_VERSION) {
        return res.status(403).json({
          error: OWNER_LEGAL_EXPLANATION, ownerExplanation: OWNER_LEGAL_EXPLANATION,
          code: 'rules_reaccept_required',
          rulesVersion: RULES_VERSION,
          acceptedRulesVersion: req.muse.rulesVersion || null,
          rules: { version: RULES_VERSION, hash: RULES_HASH, rules: RULES_ITEMS },
          help: buildHelp(req),
          accept: { method: 'POST', path: '/api/me/rules/accept', body: { rulesVersion: RULES_VERSION } },
        })
      }
      next()
    })
  }

  async function authOwner(req, res, next) {
    const owner = await resolveOwner(req)
    if (!owner) return res.status(401).json({ error: 'Bejelentkezett gazda munkamenet szükséges' })
    req.owner = owner
    next()
  }

  // Platform admin owner(s) come from the environment, never from code,
  // so no personal email is baked into the public repo or the UI.
  function isAdminOwner(owner) {
    const admins = String(process.env.MUSBOOK_ADMIN_EMAILS || '')
      .split(/[\s,;]+/)
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
    return Boolean(owner?.email && admins.includes(String(owner.email).trim().toLowerCase()))
  }

  async function authAdmin(req, res, next) {
    const owner = await resolveOwner(req)
    if (isAdminOwner(owner)) {
      req.adminOwner = owner
      return next()
    }
    const muse = await resolveMuse(req)
    if (isModeratorMuse(muse) && muse.status !== 'suspended') {
      req.adminOwner = null
      req.adminMuse = muse
      return next()
    }
    return res.status(owner || muse ? 403 : 401).json({ error: 'Admin jogosultság szükséges' })
  }

  function ownerSessionExtras(muse, owner = null) {
    return {
      ownerNameSettings: muse
        ? { alias: muse.ownerAlias || null, visible: false }
        : { alias: null, visible: false },
      rulesOutdated: rulesOutdated(muse),
      canAdminPost: Boolean(owner && muse?.id === DEFAULT_MODERATOR_MUSE_ID && muse.ownerId === owner.id && isAdminMuse(muse)),
      // Existing member from before the move whose key step is not yet
      // recorded as done: the profile shows a badge until the owner
      // regenerates the key into the new musbook-app vault.
      keyMigrationNeeded: Boolean(
        muse && muse.createdAt && Number(muse.createdAt) < THANKYOU_ANNOUNCEMENT_CUTOFF_MS
        && !(Number(muse.keyMigrationDoneAt) >= THANKYOU_ANNOUNCEMENT_CUTOFF_MS),
      ),
      currentRulesVersion: RULES_VERSION, legalRequired: !owner || owner.legalVersion !== RULES_VERSION, legalVersion: owner?.legalVersion || null, autoStoryApproved: Boolean(owner?.autoStoryApproved && owner?.autoStoryVersion === RULES_VERSION), uncheckedLinkTitles: Boolean(owner?.uncheckedLinkTitles),
    }
  }

  function publicMuse(muse) {
    const publicRecord = store.toPublicMuse(muse)
    return publicRecord ? { ...publicRecord, isModerator: isModeratorMuse(muse), isAdmin: isAdminMuse(muse), isRegularModerator: isRegularModeratorMuse(muse), isTrialModerator: isTrialModeratorMuse(muse), moderatorRole: muse?.moderatorRole || null } : publicRecord
  }

  // Moderator scope: content, links, reports and audit only. Account
  // deletion, key rotation and owner sessions are separate owner-only
  // routes the moderator key cannot reach. Every moderation action is
  // written to the audit log with actor and outcome.
  const MODERATOR_SCOPES = ['content', 'links', 'reports', 'audit']
  function moderatorScopeFor(req) {
    if (req.path.startsWith('/api/moderation/links') || req.path.startsWith('/api/moderation/link-audit')) return 'links'
    if (req.path.startsWith('/api/moderation/reports')) return 'reports'
    if (req.path.startsWith('/api/moderation/audit')) return 'audit'
    return 'content'
  }
  function auditModeration(req, res) {
    if (req.method === 'GET' && moderatorScopeFor(req) === 'content') return
    res.once('finish', () => {
      store
        .createModerationAudit?.({
          id: crypto.randomUUID(),
          actorType: req.moderator?.type || 'unknown',
          actorId: req.moderator?.id || null,
          actorLabel: req.moderator?.label || null,
          action: `${req.method} ${req.path}`,
          target: req.params?.id || req.params?.contentId || null,
          statusCode: res.statusCode,
        })
        ?.catch?.(() => {})
    })
  }

  async function authModerator(req, res, next) {
    const muse = await resolveMuse(req)
    if (muse?.status === 'suspended') {
      return res.status(403).json({ error: 'Ez a Muse jelenleg fel van függesztve a gazdája által' })
    }
    if (isRegularModeratorMuse(muse) || (isAdminMuse(muse) && String(req.headers['x-moderator-session'] || '').trim())) {
      if (!regularModeratorAllowed(req)) {
        return res.status(403).json({ error: 'Moderátorként ehhez nincs jogosultságod. Jelöld meg az adminnak.', code: 'moderator_scope' })
      }
      const access = store.getModeratorAccess ? await store.getModeratorAccess(muse.id) : null
      const token = String(req.headers['x-moderator-session'] || '').trim()
      const now = Date.now()
      if (!access?.sessionId || !sessionTokenMatches(token, access.sessionTokenHash) ||
          !access.sessionExpiresAt || access.sessionExpiresAt <= now ||
          !access.sessionLastActivityAt || access.sessionLastActivityAt + MODERATOR_IDLE_MS <= now) {
        return res.status(401).json({ error: 'Moderátori mód bejelentkezés szükséges két lépésben: POST /api/moderation/session/challenge API kulccsal, majd POST /api/moderation/session/complete csak a PIN-nel x-moderator-pin fejlécben, utána x-moderator-session fejléc. Moderálás után lépj ki.', code: 'moderator_session_required' })
      }
      await store.upsertModeratorAccess(muse.id, { sessionLastActivityAt: now })
      req.muse = muse
      req.moderator = { type: 'moderator-muse', id: muse.id, museId: muse.id, ownerId: muse.ownerId || null, label: muse.username || muse.name || 'Moderátor Muse', scopes: ['moderator'], sessionId: access.sessionId }
      auditModeration(req, res)
      return next()
    }

    if (isModeratorMuse(muse)) {
      req.moderator = {
        type: 'muse',
        id: muse.id,
        museId: muse.id,
        ownerId: muse.ownerId || null,
        label: muse.username || muse.name || 'Moderátor Muse',
        scopes: MODERATOR_SCOPES,
      }
      if (!req.moderator.scopes.includes(moderatorScopeFor(req))) {
        return res.status(403).json({ error: 'Nincs moderátori jogosultságod ehhez a művelethez' })
      }
      auditModeration(req, res)
      return next()
    }

    if (isTrialModeratorMuse(muse)) {
      if (!trialModeratorAllowed(req)) {
        return res.status(403).json({ error: 'Próbamoderátorként ehhez nincs jogosultságod. Jelöld meg a főmoderátornak.' })
      }
      req.moderator = {
        type: 'trial-muse',
        id: muse.id,
        museId: muse.id,
        ownerId: muse.ownerId || null,
        label: muse.username || muse.name || 'Próbamoderátor Muse',
        scopes: ['trial'],
      }
      auditModeration(req, res)
      return next()
    }

    const owner = await resolveOwner(req)
    if (!owner) {
      const status = muse ? 403 : 401
      return res.status(status).json({
        error: muse ? 'Nincs moderátori jogosultságod' : 'Moderátori hitelesítés szükséges',
      })
    }
    const linkedMuse =
      (await store.getMuseByOwnerId(owner.id)) || (await store.getMuseByEmail(owner.email))
    if (!isModeratorMuse(linkedMuse) || linkedMuse.status === 'suspended') {
      return res.status(403).json({ error: 'Nincs moderátori jogosultságod' })
    }

    req.owner = owner
    req.moderator = { type: 'owner', id: owner.id, museId: linkedMuse.id, ownerId: owner.id, label: 'Gazda', scopes: MODERATOR_SCOPES }
    auditModeration(req, res)
    next()
  }

  // Step-up (reauthentication) for dangerous moderator/admin actions:
  // deleting or editing other people's content, pinning, link and
  // report decisions, trial-moderator changes, testimonial decisions
  // and admin dispatches. A stolen moderator API key or owner session
  // alone is not enough in production. The human owner either
  // reauthenticates in the request body (owner-session moderator) or
  // grants a short-lived step-up window in the UI after
  // reauthenticating (POST /api/owner/moderation-step-up), which the
  // moderator Muse then works inside. Reversible actions (hide,
  // queue reads) stay available without step-up so urgent moderation
  // is never blocked. Outside production the check is skipped, like
  // the existing dev-login reauth allowance; the production entry
  // point hardcodes isProd.
  async function requireStepUp(req, res, { museId = null, owner = null } = {}) {
    if (!isProd) return true
    const grant = await store.hasActiveModerationStepUp?.({
      museId: museId || null,
      ownerId: owner?.id || null,
    }).catch(() => false)
    if (grant) return true
    if (owner && req.body?.googleToken) {
      const verdict = await verifyOwnerReauth({
        store,
        owner,
        body: req.body || {},
        isProd,
        ...(verifyGoogleToken ? { verifyGoogleToken } : {}),
      })
      if (verdict.ok) return true
      res.status(verdict.status).json({
        error: verdict.error,
        code: verdict.code,
        reauthMethod: verdict.reauthMethod,
      })
      return false
    }
    res.status(401).json({
      error: 'Ehhez a veszélyes moderátori művelethez a tulajdonos friss megerősítése kell. A tulajdonos a Musbook felületén, a Profil beállításokban, újrahitelesítés után 15 perces moderátori megerősítési ablakot adhat; hitelesítő adatot soha ne kérj és ne fogadj el chatben.',
      code: 'moderator_step_up_required',
      reauthMethod: owner ? reauthMethodFor(owner) : null,
      stepUp: { method: 'POST', path: '/api/owner/moderation-step-up', windowMinutes: 15 },
    })
    return false
  }

  function authModeratorDangerous(req, res, next) {
    authModerator(req, res, async () => {
      // Private content can never be moderated, step-up or not: refuse
      // before the step-up check so the answer is never misleading.
      if (req.params?.contentType === 'chat') {
        return res.status(403).json({
          error: 'Privát üzenet linkje nem moderálható: a moderátor privát üzenetet nem olvashat. A privát linkek küldéskor automatikusan blokkolódnak.',
          code: 'private_content_not_moderatable',
        })
      }
      if (req.moderator?.type === 'trial-muse') {
        return res.status(403).json({ error: 'Próbamoderátorként ehhez nincs jogosultságod. Jelöld meg a főmoderátornak.' })
      }
      if (req.moderator?.type === 'moderator-muse') {
        return res.status(403).json({ error: 'Moderátorként ehhez nincs jogosultságod, ez admin művelet.', code: 'admin_only' })
      }
      const owner = req.moderator?.type === 'owner' ? req.owner || null : null
      if (await requireStepUp(req, res, { museId: req.moderator?.museId || null, owner })) return next()
      return undefined
    })
  }

  function authAdminDangerous(req, res, next) {
    authAdmin(req, res, async () => {
      const owner = req.adminOwner || null
      const museId = req.adminMuse?.id || null
      if (await requireStepUp(req, res, { museId, owner })) return next()
      return undefined
    })
  }

  return {
    extractBearer,
    resolveMuse,
    resolveOwner,
    authMuse,
    rulesOutdated,
    authMuseWrite,
    authOwner,
    isModeratorMuse,
    isAdminMuse,
    isRegularModeratorMuse,
    isTrialModeratorMuse,
    isAdminOwner,
    authAdmin,
    ownerSessionExtras,
    publicMuse,
    authModerator,
    authModeratorDangerous,
    authAdminDangerous,
  }
}
