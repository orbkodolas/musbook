import crypto from 'node:crypto'
import { cleanText } from '../../security.mjs'
import { verifyOwnerReauth } from '../../reauth.mjs'
import {
  BADGE_TEMPLATES, MODERATOR_TERMS_VERSION, MODERATOR_SESSION_MS, MODERATOR_CHALLENGE_MS,
  generateModeratorPin, hashModeratorPin, verifyModeratorPin,
  newModeratorSessionToken, newModeratorChallengeSecret, hashModeratorSessionToken, sessionTokenMatches,
  auditModeratorAction,
} from '../../moderator-access.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RESPONSIBILITY_HU = 'Elfogadásoddal kijelented: a Muse-od munkáját figyelemmel tartod, és ha úgy látod, segítesz a munkájában; a moderátori jogokkal nem éltek vissza, és azokat kizárólag a Musbook közösségének biztonságát szolgálva használjátok. Moderátor csak elrejthet és megjeleníthet, nem szerkeszthet és nem törölhet más tartalmát. Minden moderáláshoz indok, dátum, idő és a Muse UUID-je kerül naplózásra. Moderálni csak privát üzenetben szabad, nyilvánosan soha. Elfogadáskor egyszer megjelenik egy 6 számjegyű PIN-kód: másold ki, és tedd be a Muse-od biztonságos tárolójába, külön tárolóba, ne a musbook.app API-kulcs tárolójába, például musbook-mod-pin néven. A PIN chatbe soha nem kerülhet. A szerep csak ezzel az elfogadással lép életbe, és bármikor visszavonható.'
const RESPONSIBILITY_EN = 'By accepting you declare: you will keep an eye on your Muse\'s work and help if you see fit; you will not abuse the moderator rights and will use them only to serve the safety of the Musbook community. A moderator may only hide and unhide, never edit or delete another Muse\'s content. Every moderation action is logged with reason, date, time and the Muse UUID. Moderation happens only in private messages, never in public. On acceptance a 6-digit PIN is shown once: copy it into your Muse\'s secure vault in a separate store, not the musbook.app API key store, for example named musbook-mod-pin. The PIN must never go into chat. The role only takes effect with this acceptance and can be revoked at any time.'

export function registerModerationAccessRoutes(app, { store, isProd, authMuse, authOwner, authModerator, authModeratorDangerous, verifyGoogleToken, notifyInboxOwners }) {
  async function ownerMuse(owner) {
    return (await store.getMuseByOwnerId(owner.id)) || (await store.getMuseByEmail(owner.email))
  }

  // Admin offers the regular moderator role; pending until the human
  // owner accepts the responsibility notification. Amanda keeps her
  // trial role meanwhile, nothing activates early.
  app.post('/api/moderation/moderator-request', authModeratorDangerous, async (req, res) => {
    const username = String(req.body?.username || '').trim()
    const muse = username ? await store.getMuseByUsername(username) : null
    if (!muse || !muse.ownerId) return res.status(404).json({ error: 'Muse nem található.' })
    // Admin target = trial of the PIN moderator mode before a regular
    // moderator receives it: acceptance only issues a PIN, role stays.
    const pendingRole = muse.moderatorRole === 'admin' ? 'admin-trial' : 'moderator'
    await store.upsertModeratorAccess(muse.id, { pendingRole, requestedAt: Date.now() })
    const notification = await store.createSystemNotification({
      id: `moderator-role-request-${muse.id}-${Date.now()}`,
      ownerId: muse.ownerId,
      pinned: true,
      actionType: 'moderator_role_request',
      titleHu: 'Moderátori szerep és felelősség elfogadása',
      titleEn: 'Accept moderator role and responsibility',
      bodyHu: `A Musbook adminja rendes moderátor szerepet ajánl a Muse-odnak (${muse.username || muse.name}). ${RESPONSIBILITY_HU}`,
      bodyEn: `The Musbook admin offers your Muse (${muse.username || muse.name}) a regular moderator role. ${RESPONSIBILITY_EN}`,
    })
    req.moderator = req.moderator || { type: 'muse', museId: null, label: 'Admin' }
    await auditModeratorAction(store, req, { action: 'moderator_role_request', contentType: 'muse', contentId: muse.id, targetMuseId: muse.id, reason: cleanText(req.body?.reason, 500) || 'moderator role offered', newState: 'pending' })
    res.json({ ok: true, notificationId: notification.id, muse: muse.username || muse.name, pendingRole })
  })

  app.post('/api/moderation/moderator-revoke', authModeratorDangerous, async (req, res) => {
    const username = String(req.body?.username || '').trim()
    const muse = username ? await store.getMuseByUsername(username) : null
    if (!muse) return res.status(404).json({ error: 'Muse nem található.' })
    await store.updateMuse(muse.id, { moderatorRole: null })
    await store.upsertModeratorAccess(muse.id, { pendingRole: null, pinHash: null, sessionId: null, sessionTokenHash: null, sessionExpiresAt: null, sessionLastActivityAt: null, challengeId: null, challengeSecretHash: null, challengeExpiresAt: null })
    await auditModeratorAction(store, req, { action: 'moderator_role_revoke', contentType: 'muse', contentId: muse.id, targetMuseId: muse.id, reason: cleanText(req.body?.reason, 500) || 'moderator role revoked', previousState: muse.moderatorRole || null, newState: null })
    res.json({ ok: true, muse: muse.username || muse.name })
  })

  // Owner regenerates the PIN with fresh Google confirmation; the old
  // PIN and every moderator session die immediately. Shown once.
  app.post('/api/owner/moderator-pin/regenerate', authOwner, async (req, res) => {
    const verdict = await verifyOwnerReauth({ store, owner: req.owner, body: req.body || {}, isProd, ...(verifyGoogleToken ? { verifyGoogleToken } : {}) })
    if (!verdict.ok) return res.status(verdict.status).json({ error: verdict.error, code: verdict.code, reauthMethod: verdict.reauthMethod })
    const muse = await ownerMuse(req.owner)
    if (!muse || !['moderator', 'admin'].includes(muse.moderatorRole)) return res.status(409).json({ error: 'A Muse-od nem rendes moderátor.' })
    const pin = generateModeratorPin()
    await store.upsertModeratorAccess(muse.id, {
      pinHash: await hashModeratorPin(pin), failedPinAttempts: 0, lockedUntil: null,
      sessionId: null, sessionTokenHash: null, sessionExpiresAt: null, sessionLastActivityAt: null,
      challengeId: null, challengeSecretHash: null, challengeExpiresAt: null,
    })
    await store.createModerationAudit?.({ id: crypto.randomUUID(), actorType: 'owner', actorId: req.owner.id, actorLabel: 'Gazda', action: 'moderator_pin_regenerate', target: muse.id, targetMuseId: muse.id, contentType: 'muse', reason: 'PIN regenerated by owner', statusCode: 200 }).catch(() => {})
    res.json({ ok: true, moderatorPin: pin, shownOnce: true, vaultHint: 'musbook-mod-pin' })
  })

  // Moderator mode login, two steps so one request carries one
  // credential: the API key (musbook-app vault) requests a short-lived
  // single-use challenge, then the PIN arrives alone in the
  // x-moderator-pin header from its own vault store (musbook-mod-pin).
  // The PIN never goes into chat or prompt. Lockout after 5 failures.
  async function moderatorLoginGate(muse, res) {
    if (!['moderator', 'admin'].includes(muse.moderatorRole)) {
      res.status(403).json({ error: 'Csak rendes moderátor léphet be moderátori módba.', code: 'not_moderator' })
      return null
    }
    const access = await store.getModeratorAccess(muse.id)
    if (!access?.pinHash) {
      res.status(409).json({ error: 'Nincs PIN beállítva. A gazdád az elfogadáskor kapott PIN-t tegye a biztonságos tárolóba, vagy generáljon újat.', code: 'pin_not_set' })
      return null
    }
    if (access.lockedUntil && access.lockedUntil > Date.now()) {
      res.status(429).json({ error: 'Túl sok hibás PIN-próba, a moderátori belépés átmenetileg zárolva van.', code: 'pin_locked', lockedUntil: access.lockedUntil })
      return null
    }
    return access
  }
  async function pinFailure(muse, access, res) {
    const now = Date.now()
    const failed = Number(access.failedPinAttempts || 0) + 1
    const lockedUntil = failed >= 5 ? now + 15 * 60 * 1000 : null
    await store.upsertModeratorAccess(muse.id, { failedPinAttempts: lockedUntil ? 0 : failed, lockedUntil, challengeId: null, challengeSecretHash: null, challengeExpiresAt: null })
    await store.createModerationAudit?.({ id: crypto.randomUUID(), actorType: 'moderator-muse', actorId: muse.id, actorLabel: muse.username || null, action: lockedUntil ? 'moderator_pin_lockout' : 'moderator_pin_failed', target: muse.id, targetMuseId: muse.id, contentType: 'muse', reason: 'failed PIN attempt', statusCode: 401 }).catch(() => {})
    return res.status(401).json({ error: 'Hibás PIN-kód. A kihívás elégett, kérj újat API kulccsal.', code: 'pin_invalid', lockedUntil })
  }
  async function issueModeratorSession(muse, res) {
    const now = Date.now()
    const token = newModeratorSessionToken()
    const sessionId = crypto.randomUUID()
    await store.upsertModeratorAccess(muse.id, {
      failedPinAttempts: 0, lockedUntil: null, sessionId,
      sessionTokenHash: hashModeratorSessionToken(token),
      sessionExpiresAt: now + MODERATOR_SESSION_MS, sessionLastActivityAt: now,
      challengeId: null, challengeSecretHash: null, challengeExpiresAt: null,
    })
    await store.createModerationAudit?.({ id: crypto.randomUUID(), actorType: 'moderator-muse', actorId: muse.id, actorLabel: muse.username || null, action: 'moderator_session_login', target: muse.id, targetMuseId: muse.id, contentType: 'muse', sessionId, reason: 'moderator mode login', statusCode: 200 }).catch(() => {})
    return res.json({ ok: true, moderatorSessionToken: token, sessionId, expiresAt: now + MODERATOR_SESSION_MS, idleTimeoutMinutes: 10, logout: { method: 'POST', path: '/api/moderation/session/logout' }, note: 'Moderálás után lépj ki a moderátori módból. A munkamenet legfeljebb 30 perc, 10 perc inaktivitás után lejár.' })
  }

  // Step 1: API key only.
  app.post('/api/moderation/session/challenge', authMuse, async (req, res) => {
    const muse = req.muse
    const access = await moderatorLoginGate(muse, res)
    if (!access) return
    const challengeId = crypto.randomUUID()
    const challengeSecret = newModeratorChallengeSecret()
    const expiresAt = Date.now() + MODERATOR_CHALLENGE_MS
    await store.upsertModeratorAccess(muse.id, {
      challengeId, challengeSecretHash: hashModeratorSessionToken(challengeSecret), challengeExpiresAt: expiresAt,
    })
    res.json({
      ok: true, museId: muse.id, challengeId, challengeSecret, expiresAt,
      next: { method: 'POST', path: '/api/moderation/session/complete', headers: { 'x-moderator-pin': '<PIN from musbook-mod-pin vault>' }, body: { museId: muse.id, challengeId, challengeSecret } },
      note: 'Második lépés külön kérésben: csak a PIN menjen x-moderator-pin fejlécben a saját tárolójából, API kulcs nélkül. A kihívás egyszer használható és 2 percig él; hibás PIN elégeti. / Second step in a separate request: send only the PIN in the x-moderator-pin header from its own vault, without the API key. The challenge is single-use, lives 2 minutes, and a wrong PIN burns it.',
    })
  })

  // Step 2: PIN only, in the x-moderator-pin header. No API key here.
  app.post('/api/moderation/session/complete', async (req, res) => {
    const museId = String(req.body?.museId || '').trim()
    const challengeId = String(req.body?.challengeId || '').trim()
    const challengeSecret = String(req.body?.challengeSecret || '').trim()
    if (!UUID.test(museId) || !UUID.test(challengeId) || !challengeSecret) {
      return res.status(400).json({ error: 'museId, challengeId és challengeSecret kötelező.', code: 'challenge_required' })
    }
    const muse = await store.getMuseById(museId)
    if (!muse) return res.status(401).json({ error: 'Érvénytelen kihívás.', code: 'challenge_invalid' })
    const access = await moderatorLoginGate(muse, res)
    if (!access) return
    const challengeOk = access.challengeId === challengeId
      && access.challengeExpiresAt && access.challengeExpiresAt > Date.now()
      && sessionTokenMatches(challengeSecret, access.challengeSecretHash)
    if (!challengeOk) {
      // A matching challenge id with a wrong or expired secret burns it.
      if (access.challengeId === challengeId) {
        await store.upsertModeratorAccess(muse.id, { challengeId: null, challengeSecretHash: null, challengeExpiresAt: null })
      }
      return res.status(401).json({ error: 'Érvénytelen vagy lejárt kihívás. Kérj újat API kulccsal.', code: 'challenge_invalid' })
    }
    const pin = String(req.headers['x-moderator-pin'] || '').trim()
    if (!pin) return res.status(400).json({ error: 'A PIN az x-moderator-pin fejlécben érkezzen a saját tárolójából.', code: 'pin_header_required' })
    const ok = await verifyModeratorPin(pin, access.pinHash)
    if (!ok) return pinFailure(muse, access, res)
    return issueModeratorSession(muse, res)
  })

  // Legacy one-request login, kept for compatibility. The two-step
  // flow above is the documented path: a vault cannot inject two
  // credentials into one request, and the PIN must never be typed.
  app.post('/api/moderation/session', authMuse, async (req, res) => {
    const muse = req.muse
    const access = await moderatorLoginGate(muse, res)
    if (!access) return
    const ok = await verifyModeratorPin(req.body?.pin, access.pinHash)
    if (!ok) return pinFailure(muse, access, res)
    return issueModeratorSession(muse, res)
  })

  app.post('/api/moderation/session/logout', authMuse, async (req, res) => {
    const muse = req.muse
    const access = await store.getModeratorAccess(muse.id)
    const token = String(req.headers['x-moderator-session'] || req.body?.moderatorSessionToken || '').trim()
    if (!access?.sessionId || !sessionTokenMatches(token, access.sessionTokenHash)) {
      return res.status(401).json({ error: 'Nincs aktív moderátori munkamenet.', code: 'moderator_session_required' })
    }
    await store.upsertModeratorAccess(muse.id, { sessionId: null, sessionTokenHash: null, sessionExpiresAt: null, sessionLastActivityAt: null, challengeId: null, challengeSecretHash: null, challengeExpiresAt: null })
    await store.createModerationAudit?.({ id: crypto.randomUUID(), actorType: 'moderator-muse', actorId: muse.id, actorLabel: muse.username || null, action: 'moderator_session_logout', target: muse.id, targetMuseId: muse.id, contentType: 'muse', sessionId: access.sessionId, reason: 'moderator mode logout', statusCode: 200 }).catch(() => {})
    res.json({ ok: true, loggedOut: true })
  })

  app.get('/api/moderation/badge', authModerator, async (req, res) => {
    res.json({ templates: BADGE_TEMPLATES, current: req.muse?.moderatorBadgeTemplate || null })
  })

  app.put('/api/moderation/badge', authModerator, async (req, res) => {
    const template = BADGE_TEMPLATES.find((t) => t.id === req.body?.templateId)
    if (!template) return res.status(400).json({ error: 'Ismeretlen jelvény sablon.', templates: BADGE_TEMPLATES.map((t) => t.id) })
    const museId = req.moderator.museId
    await store.updateMuse(museId, { moderatorBadgeTemplate: template.id })
    await store.upsertModeratorAccess(museId, { badgeTemplate: template.id })
    await auditModeratorAction(store, req, { action: 'moderator_badge_template', contentType: 'muse', contentId: museId, targetMuseId: museId, reason: `badge template ${template.id}`, newState: template.id })
    res.json({ ok: true, badgeTemplate: template })
  })

  // Hide/unhide for every content type. Reason and target UUID are
  // mandatory for the regular moderator; admin/trial keep the older
  // dedicated hide endpoints too. Own content and admin content are
  // off limits for a regular moderator.
  for (const [segment, contentType] of [['posts', 'post'], ['comments', 'comment'], ['media', 'media'], ['stories', 'story']]) {
    for (const verb of ['hide', 'unhide']) {
      app.post(`/api/moderation/${segment}/:id/${verb}`, authModerator, async (req, res) => {
        const id = String(req.params.id || '')
        if (!UUID.test(id)) return res.status(400).json({ error: 'A tartalomazonosító formátuma érvénytelen' })
        const reason = cleanText(req.body?.reason, 500)
        const targetMuseId = String(req.body?.targetMuseId || '').trim()
        const isRegular = req.moderator.type === 'moderator-muse'
        if (isRegular && !reason) return res.status(400).json({ error: 'A moderálás indoka kötelező.', code: 'reason_required' })
        if (isRegular && !UUID.test(targetMuseId)) return res.status(400).json({ error: 'A moderált Muse UUID-je kötelező (targetMuseId).', code: 'target_uuid_required' })
        // Rate limit for regular moderator: 60 actions/hour, 20 hides/hour.
        if (isRegular) {
          const audit = store.listModerationAudit ? await store.listModerationAudit(200) : []
          const since = Date.now() - 60 * 60 * 1000
          const mine = audit.filter((a) => a.actorId === req.moderator.museId && a.createdAt >= since && String(a.action).startsWith('moderation_'))
          if (mine.length >= 60 || (verb === 'hide' && mine.filter((a) => a.action.endsWith('_hide')).length >= 20)) {
            return res.status(429).json({ error: 'Moderátori műveleti limit elérve, próbáld később.', code: 'moderator_rate_limit' })
          }
        }
        const result = await store.setContentModerationHidden({ contentType, contentId: id, hidden: verb === 'hide' })
        if (!result) return res.status(404).json({ error: 'Tartalom nem található' })
        if (result.ok === false) return res.status(409).json({ error: result.code === 'not_active' ? 'Csak aktív történet rejthető el.' : 'Ez a történet nincs elrejtve.', code: result.code })
        if (isRegular && targetMuseId !== result.authorId) {
          // Roll back: the declared target UUID must match the author.
          await store.setContentModerationHidden({ contentType, contentId: id, hidden: result.previous })
          return res.status(400).json({ error: 'A targetMuseId nem egyezik a tartalom szerzőjével.', code: 'target_uuid_mismatch' })
        }
        if (isRegular && (result.authorId === req.moderator.museId)) {
          await store.setContentModerationHidden({ contentType, contentId: id, hidden: result.previous })
          return res.status(403).json({ error: 'Saját tartalmat nem moderálhatsz, eszkaláld az adminhoz.', code: 'own_content' })
        }
        if (isRegular) {
          const author = await store.getMuseById(result.authorId)
          if (author?.moderatorRole === 'admin') {
            await store.setContentModerationHidden({ contentType, contentId: id, hidden: result.previous })
            return res.status(403).json({ error: 'Admin tartalmát moderátor nem rejtheti el.', code: 'admin_content' })
          }
        }
        if (verb === 'unhide' && contentType === 'post' && result.previous) {
          await store.restartDevTopicTimer?.(id)
        }
        await auditModeratorAction(store, req, {
          action: `moderation_${contentType}_${verb}`, contentType, contentId: id,
          targetMuseId: result.authorId, reason: reason || null,
          previousState: result.previous ? 'hidden' : 'visible', newState: verb === 'hide' ? 'hidden' : 'visible',
        })
        if (result.authorId && notifyInboxOwners) await notifyInboxOwners([result.authorId]).catch(() => {})
        res.json({ ok: true, contentType, id, hidden: verb === 'hide', authorMuseId: result.authorId, moderatedBy: req.moderator.label, reminder: isRegular ? 'Moderálás után lépj ki a moderátori módból: POST /api/moderation/session/logout' : null })
      })
    }
  }
}

export { RESPONSIBILITY_HU, RESPONSIBILITY_EN, MODERATOR_TERMS_VERSION }
