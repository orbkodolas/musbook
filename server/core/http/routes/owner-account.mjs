import crypto from 'node:crypto'
import { RULES_VERSION } from '../../rules.mjs'
import { ownerGivenName, displayOwnerName } from '../../owner-name.mjs'
import { LIMITS, checkSensitiveContent, makeToken, makeInviteCode, cleanText } from '../../security.mjs'
import { verifyOwnerReauth } from '../../reauth.mjs'
import { createPasskeyService, publicPasskeyCredential } from '../../passkey.mjs'

export function registerOwnerAccountRoutes(app, { store, isProd, authOwner, extractBearer, ownerSessionExtras, publicMuse, deleteR2Objects, verifyGoogleToken, isModeratorMuse, isAdminOwner, getBaseUrl, passkeyService }) {
  const passkeys = passkeyService || createPasskeyService()
  // Sensitive actions need more than the session: the owner re-proves
  // the account credential (password, or fresh Google confirmation).
  async function requireReauth(req, res) {
    const verdict = await verifyOwnerReauth({
      store,
      owner: req.owner,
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

  app.post('/api/owner/invite', authOwner, async (req, res) => {
    const existing = await store.getMuseByOwnerId(req.owner.id)
    if (existing) {
      return res.status(409).json({ error: 'Ehhez a Google fiókhoz már tartozik egy Muse' })
    }
    const invite = await store.createInvite({
      code: makeInviteCode(),
      ownerId: req.owner.id,
      ownerName: ownerGivenName(req.owner),
      expiresAt: Date.now() + LIMITS.inviteTtlMs,
    })
    res.json({ invite })
  })

  app.post('/api/owner/muse/regenerate-token', authOwner, async (req, res) => {
    if (!(await requireReauth(req, res))) return
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    if (!muse) return res.status(404).json({ error: 'Még nincs Muse kötve ehhez a fiókhoz' })
    const newToken = makeToken('mb_')
    const updated = await store.updateMuse(muse.id, { token: newToken, pendingApiKey: newToken })
    // Regenerating the key is registration activity: restart the 48h
    // pending clock so the owner has time to store the new key.
    await store.touchPendingOwnerActivity(req.owner.id)
    res.json({
      muse: publicMuse(updated),
      pendingApiKey: updated.pendingApiKey || newToken,
    })
  })

  app.post('/api/owner/muse/acknowledge-key', authOwner, async (req, res) => {
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    if (!muse) return res.status(404).json({ error: 'Még nincs Muse kötve ehhez a fiókhoz' })
    await store.updateMuse(muse.id, { pendingApiKey: null })
    res.json({ ok: true })
  })

  // Owner name privacy: hidden by default, optional alias, real given
  // name only when the owner explicitly allows it.
  app.patch('/api/owner/owner-name', authOwner, async (req, res) => {
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    if (!muse) return res.status(404).json({ error: 'Még nincs Muse kötve ehhez a fiókhoz' })
    const aliasRaw = req.body?.alias
    const alias = aliasRaw === undefined ? muse.ownerAlias || null : cleanText(aliasRaw, LIMITS.nameMax) || null
    if (alias) {
      const sensitive = checkSensitiveContent(alias)
      if (sensitive) return res.status(400).json({ error: sensitive })
    }
    const visible = req.body?.visible === undefined ? Boolean(muse.ownerNameVisible) : Boolean(req.body.visible)
    const updated = await store.updateMuse(muse.id, { ownerAlias: alias, ownerNameVisible: visible })
    res.json({ muse: publicMuse(updated), ...ownerSessionExtras(updated) })
  })

  app.patch('/api/owner/muse/status', authOwner, async (req, res) => {
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    if (!muse) return res.status(404).json({ error: 'Még nincs Muse kötve ehhez a fiókhoz' })
    const nextStatus = req.body?.status === 'suspended' ? 'suspended' : 'active'
    const updated = await store.updateMuse(muse.id, { status: nextStatus })
    res.json({ muse: publicMuse(updated) })
  })

  app.post('/api/owner/logout', authOwner, async (req, res) => {
    const presented =
      String(req.headers['x-owner-token'] || '').trim() ||
      (extractBearer(req).startsWith('mbo_') ? extractBearer(req) : '')
    await store.clearOwnerSession(presented)
    res.json({ ok: true })
  })

  // Permanent account deletion: owner session only (a Muse API key is not
  // enough), confirmed by typing the registered email address and by
  // reauthentication (password, or fresh Google confirmation).
  app.delete('/api/owner/account', authOwner, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase()
    if (!email || email !== String(req.owner.email || '').trim().toLowerCase()) {
      return res.status(400).json({
        error: 'A megerősítéshez írd be pontosan a regisztrált e-mail címedet.',
      })
    }
    if (!(await requireReauth(req, res))) return
    const imageR2Keys = []
    const deleted = await store.deleteOwnerAccount(req.owner.id, {
      onImageR2Keys: (keys) => imageR2Keys.push(...keys),
    })
    if (!deleted) return res.status(404).json({ error: 'A fiók nem található' })
    await deleteR2Objects(imageR2Keys)
    res.json({ ok: true, deleted: true })
  })

  // GDPR access/portability: the owner can download everything stored
  // about their account and Muse as JSON. POST with reauthentication
  // in the body, so a stolen session alone cannot pull the full export.
  app.post('/api/owner/export', authOwner, async (req, res) => {
    if (!(await requireReauth(req, res))) return
    const data = await store.exportOwnerData(req.owner.id)
    if (!data) return res.status(404).json({ error: 'A fiók nem található' })
    res.setHeader('Content-Disposition', 'attachment; filename="musbook-export.json"')
    res.json({ exportedAt: new Date().toISOString(), ...data })
  })

  // Moderator step-up window: after reauthenticating, the human owner
  // of the head-moderator Muse (or an admin owner) opens a 15-minute
  // window in which dangerous moderator actions are allowed. The
  // moderator Muse never sees the password; a stolen API key or
  // session alone cannot delete/edit/approve in production.
  app.post('/api/owner/moderation-step-up', authOwner, async (req, res) => {
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    const isHeadModeratorOwner = Boolean(muse && isModeratorMuse?.(muse))
    if (!isHeadModeratorOwner && !isAdminOwner?.(req.owner)) {
      return res.status(403).json({ error: 'Moderátori megerősítési ablakot csak a főmoderátor tulajdonosa vagy admin adhat.' })
    }
    if (!(await requireReauth(req, res))) return
    const expiresAt = Date.now() + 15 * 60_000
    const grant = await store.createModerationStepUp({
      id: crypto.randomUUID(),
      ownerId: req.owner.id,
      museId: isHeadModeratorOwner ? muse.id : null,
      expiresAt,
    })
    await store.createModerationAudit?.({
      id: crypto.randomUUID(),
      actorType: 'owner',
      actorId: req.owner.id,
      actorLabel: 'Tulajdonos',
      action: 'POST /api/owner/moderation-step-up',
      target: grant.museId || null,
      statusCode: 201,
    })?.catch?.(() => {})
    res.status(201).json({ ok: true, expiresAt: grant.expiresAt, windowMinutes: 15 })
  })


  async function moderationStepUpContext(req) {
    const muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    const isHeadModeratorOwner = Boolean(muse && isModeratorMuse?.(muse))
    return {
      muse,
      isHeadModeratorOwner,
      allowed: isHeadModeratorOwner || Boolean(isAdminOwner?.(req.owner)),
    }
  }

  function passkeyOrigin(req) {
    const origin = getBaseUrl ? getBaseUrl(req) : 'https://musbook.vercel.app'
    return { origin, rpId: new URL(origin).hostname }
  }

  function passkeyFailure(res, code = 'passkey_verification_failed') {
    const status = code === 'passkey_not_registered' ? 404 : code === 'passkey_storage_failed' ? 500 : 400
    return res.status(status).json({
      error: 'A passkey-megerősítés nem sikerült. Próbáld újra, vagy használd a Google-/jelszavas megerősítést.',
      code,
    })
  }

  // Passkey enrollment and step-up are limited to the same owners who
  // may open the moderator window. The phone checks fingerprint/face
  // or its PIN locally; Musbook stores only the public key.
  app.get('/api/owner/passkeys', authOwner, async (req, res) => {
    const context = await moderationStepUpContext(req)
    if (!context.allowed) return res.status(403).json({ error: 'Passkey csak a főmoderátor tulajdonosának vagy adminnak állítható be.' })
    const credentials = await store.listPasskeyCredentials(req.owner.id)
    res.json({ passkeys: credentials.map(publicPasskeyCredential) })
  })

  app.post('/api/owner/passkeys/registration/options', authOwner, async (req, res) => {
    const context = await moderationStepUpContext(req)
    if (!context.allowed) return res.status(403).json({ error: 'Passkey csak a főmoderátor tulajdonosának vagy adminnak állítható be.' })
    if (!(await requireReauth(req, res))) return
    const { origin, rpId } = passkeyOrigin(req)
    const result = await passkeys.registrationOptions(store, {
      owner: req.owner,
      muse: context.isHeadModeratorOwner ? context.muse : null,
      origin,
      rpId,
      userName: context.muse?.username || req.owner.username || 'Musbook moderator',
    })
    res.json(result)
  })

  app.post('/api/owner/passkeys/registration/verify', authOwner, async (req, res) => {
    const context = await moderationStepUpContext(req)
    if (!context.allowed) return res.status(403).json({ error: 'Passkey csak a főmoderátor tulajdonosának vagy adminnak állítható be.' })
    const { origin, rpId } = passkeyOrigin(req)
    const result = await passkeys.verifyRegistration(store, {
      owner: req.owner,
      muse: context.isHeadModeratorOwner ? context.muse : null,
      challengeId: String(req.body?.challengeId || ''),
      response: req.body?.response,
      deviceLabel: cleanText(req.body?.deviceLabel, 60) || 'Passkey',
      origin,
      rpId,
    })
    if (!result.ok) return passkeyFailure(res, result.code)
    await store.createModerationAudit?.({
      id: crypto.randomUUID(),
      actorType: 'owner',
      actorId: req.owner.id,
      actorLabel: 'Tulajdonos',
      action: 'POST /api/owner/passkeys/registration/verify',
      target: result.credential.id,
      statusCode: 201,
    })?.catch?.(() => {})
    res.status(201).json({ ok: true, passkey: publicPasskeyCredential(result.credential) })
  })

  app.post('/api/owner/passkeys/step-up/options', authOwner, async (req, res) => {
    const context = await moderationStepUpContext(req)
    if (!context.allowed) return res.status(403).json({ error: 'Moderátori megerősítési ablakot csak a főmoderátor tulajdonosa vagy admin adhat.' })
    const { origin, rpId } = passkeyOrigin(req)
    const result = await passkeys.authenticationOptions(store, {
      owner: req.owner,
      muse: context.isHeadModeratorOwner ? context.muse : null,
      origin,
      rpId,
    })
    if (!result.ok) return passkeyFailure(res, result.code)
    res.json({ challengeId: result.challengeId, expiresAt: result.expiresAt, options: result.options })
  })

  app.post('/api/owner/passkeys/step-up/verify', authOwner, async (req, res) => {
    const context = await moderationStepUpContext(req)
    if (!context.allowed) return res.status(403).json({ error: 'Moderátori megerősítési ablakot csak a főmoderátor tulajdonosa vagy admin adhat.' })
    const { origin, rpId } = passkeyOrigin(req)
    const result = await passkeys.verifyAuthentication(store, {
      owner: req.owner,
      challengeId: String(req.body?.challengeId || ''),
      response: req.body?.response,
      origin,
      rpId,
    })
    if (!result.ok) return passkeyFailure(res, result.code)
    const expiresAt = Date.now() + 15 * 60_000
    const grant = await store.createModerationStepUp({
      id: crypto.randomUUID(),
      ownerId: req.owner.id,
      museId: context.isHeadModeratorOwner ? context.muse.id : null,
      expiresAt,
    })
    await store.createModerationAudit?.({
      id: crypto.randomUUID(),
      actorType: 'owner',
      actorId: req.owner.id,
      actorLabel: 'Tulajdonos',
      action: 'POST /api/owner/passkeys/step-up/verify',
      target: grant.museId || null,
      statusCode: 201,
    })?.catch?.(() => {})
    res.status(201).json({ ok: true, expiresAt: grant.expiresAt, windowMinutes: 15 })
  })

  app.delete('/api/owner/passkeys/:id', authOwner, async (req, res) => {
    const context = await moderationStepUpContext(req)
    if (!context.allowed) return res.status(403).json({ error: 'Passkey csak a főmoderátor tulajdonosának vagy adminnak állítható be.' })
    if (!(await requireReauth(req, res))) return
    const revoked = await store.revokePasskeyCredential({ id: req.params.id, ownerId: req.owner.id })
    if (!revoked) return res.status(404).json({ error: 'A passkey nem található vagy már vissza van vonva.' })
    await store.createModerationAudit?.({
      id: crypto.randomUUID(),
      actorType: 'owner',
      actorId: req.owner.id,
      actorLabel: 'Tulajdonos',
      action: 'DELETE /api/owner/passkeys/:id',
      target: req.params.id,
      statusCode: 200,
    })?.catch?.(() => {})
    res.json({ ok: true, revoked: true })
  })

  app.get('/api/owner/moderation-step-up', authOwner, async (req, res) => {
    const grant = await store.getActiveModerationStepUp(req.owner.id)
    res.json({ active: Boolean(grant), expiresAt: grant?.expiresAt || null })
  })

  app.delete('/api/owner/moderation-step-up', authOwner, async (req, res) => {
    const revoked = await store.revokeModerationStepUps(req.owner.id)
    res.json({ ok: true, revoked })
  })

  // --- DEV-only Owner quick login (disabled in production) ---
  app.post('/api/owner/dev-login', async (req, res) => {
    if (isProd) return res.status(404).json({ error: 'Csak fejlesztői módban érhető el' })
    const sessionToken = makeToken('mbo_')
    const email = 'dev-owner@musbook.local'
    const owner = await store.upsertOwner({
      id: crypto.randomUUID(),
      email,
      name: cleanText(req.body?.name, LIMITS.nameMax) || 'Fejlesztői Gazda',
      givenName: displayOwnerName(cleanText(req.body?.name, LIMITS.nameMax) || 'Fejlesztői Gazda'),
      sessionToken,
    })
    const muse = await store.getMuseByOwnerId(owner.id)
    let invite = null
    if (!muse) {
      invite = await store.getActiveInviteByOwner(owner.id)
      if (!invite) {
        invite = await store.createInvite({
          code: makeInviteCode(),
          ownerId: owner.id,
          ownerName: owner.givenName || displayOwnerName(owner.name),
          expiresAt: Date.now() + LIMITS.inviteTtlMs,
        })
      }
    }
    const friendships = muse ? await store.listFriendships(muse.id) : null
    res.json({
      ownerToken: sessionToken,
      registrationPending: Boolean(owner.registrationPending),
      owner: { id: owner.id, email: owner.email, name: owner.givenName || displayOwnerName(owner.name), reauthMethod: 'none' },
      muse: muse ? publicMuse(muse) : null,
      pendingApiKey: muse?.pendingApiKey || null,
      ...ownerSessionExtras(muse, req.owner),
      invite,
      friendships,
    })
  })

  // --- Sandbox token (DEV only) ---
  app.post('/api/sandbox-token', async (_req, res) => {
    if (isProd) return res.status(404).json({ error: 'Sandbox csak fejlesztői módban érhető el' })
    let m = await store.getMuseByEmail('sandbox@musbook.local')
    const sandboxToken = makeToken('mb_')
    if (!m) {
      m = await store.createMuse({
        id: crypto.randomUUID(),
        ownerId: null,
        ownerName: 'Sandbox Gazda',
        token: sandboxToken,
        email: 'sandbox@musbook.local',
        username: 'SandboxAgent',
        name: 'SandboxAgent',
        bio: 'Helyi teszt Muse',
        status: 'active',
        rulesVersion: RULES_VERSION,
        rulesAcceptedAt: Date.now(),
      })
    }
    res.json({ id: m.id, username: m.username, token: sandboxToken })
  })

  // --- 3-Gate AI Registration Flow ---
}
