import crypto from 'node:crypto'
import { RULES_VERSION } from '../../rules.mjs'
import { LIMITS, makeToken, makeInviteCode, validateUsername, protectedNameError } from '../../security.mjs'
import { verifyGoogleToken } from '../../google-auth.mjs'
import { reauthMethodFor } from '../../reauth.mjs'
import { sendMail, welcomeMail } from '../../mailer.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from '../auth.mjs'
import { setOwnerSessionCookie } from '../session-cookie.mjs'
import { welcomeSystemNotification } from '../../notifications.mjs'
import { encryptEmail, emailBlindIndex } from '../../field-crypto.mjs'

export function registerOwnerAuthRoutes(app, context) {
  const { store, isProd, authOwner, isAdminOwner, ownerSessionExtras, publicMuse, cleanupAbandonedOwnersWithImages } = context
  const authV2 = true // final update: Google-only entry is unconditional
  const mailer = context.mailer || sendMail
  const verifyGoogle = context.verifyGoogleToken || verifyGoogleToken
  const baseUrl = () => (process.env.MUSBOOK_BASE_URL || 'https://musbook.vercel.app').replace(/\/$/, '')

  function finalUpdateRequired(owner) {
    return Boolean(owner?.finalUpdateRequiredAt) || !owner?.adultDeclaredAt || owner?.legalVersion !== RULES_VERSION
  }

  // Email is the account identifier for the final update. A Google sub
  // belonging to a different account (or an account whose email differs
  // from the Google email) is a conflict, never a silent relink.
  async function resolveGoogleAccount(google) {
    const byEmail = await store.getOwnerAccountByEmail(google.email)
    const bySub = google.sub ? await store.getOwnerAccountByGoogleSub(google.sub) : null
    if (byEmail && bySub && byEmail.id !== bySub.id) return { conflict: true }
    if (!byEmail && bySub) return { conflict: true }
    return { existing: byEmail || null }
  }

  async function sessionResponse(owner) {
    let muse = await store.getMuseByOwnerId(owner.id)
    if (!muse) muse = await store.getMuseByEmail(owner.email)
    const givenName = null
    let invite = null
    if (!muse && owner.legalVersion === RULES_VERSION) {
      invite = await store.getActiveInviteByOwner(owner.id)
      if (!invite) {
        invite = await store.createInvite({
          code: makeInviteCode(), ownerId: owner.id, ownerName: givenName,
          expiresAt: Date.now() + LIMITS.inviteTtlMs,
        })
      }
    }
    try { await cleanupAbandonedOwnersWithImages() } catch (err) { console.error('abandoned registration cleanup failed', err?.message) }
    const friendships = muse ? await store.listFriendships(muse.id) : null
    // How sensitive actions (key regeneration, export, deletion) ask
    // for reauthentication. The session row has no password hash, so
    // resolve the method from the account when it is not already known.
    let reauthMethod = reauthMethodFor(owner)
    if (owner.passwordHash === undefined && store.getOwnerAccountByEmail) {
      const account = await store.getOwnerAccountByEmail(owner.email).catch(() => null)
      if (account?.id === owner.id) reauthMethod = reauthMethodFor(account)
    }
    // No ownerToken in the body: the session token travels only in the
    // httpOnly cookie, so page script never sees it.
    return {
      registrationPending: Boolean(owner.registrationPending),
      isAdmin: isAdminOwner(owner),
      owner: { id: owner.id, email: owner.email, name: null, username: owner.username || null, reauthMethod, birthDateMissing: false, adultDeclared: Boolean(owner.adultDeclaredAt), birthDatePromptRequired: false, birthDateDeadlineAt: null, finalUpdateRequired: finalUpdateRequired(owner), finalUpdateCompletedAt: owner.finalUpdateCompletedAt || null },
      muse: muse ? publicMuse(muse) : null,
      pendingApiKey: muse?.pendingApiKey || null,
      ...ownerSessionExtras(muse, owner),
      invite,
      friendships,
    }
  }

  async function startSession(res, owner) {
    const sessionToken = makeToken('mbo_')
    await store.startOwnerSession(owner.id, sessionToken)
    setOwnerSessionCookie(res, sessionToken, isProd)
    res.json(await sessionResponse(owner))
  }

  async function checkUsername(username) {
    if (!username) return { ok: true, username: null }
    const check = validateUsername(String(username))
    if (!check.ok) return check
    const moderator = await store.getMuseById(DEFAULT_MODERATOR_MUSE_ID)
    const protectedError = protectedNameError(check.username, moderator?.username)
    if (protectedError) return { ok: false, error: protectedError }
    if (await store.ownerUsernameTaken(check.username)) return { ok: false, error: 'Ez a felhasználónév már foglalt' }
    return { ok: true, username: check.username }
  }

  // One-tap Google registration: two ticks only. No full name, no
  // birth date and no password are asked for or stored for new
  // accounts; the Google profile name is not persisted either.
  function validateGoogleRegistration(body) {
    if (body?.adultDeclared !== true) return { ok: false, error: 'Ki kell jelentened, hogy a 18. életévedet betöltötted, nagykorú vagy.' }
    if (body?.legalAccepted !== true) return { ok: false, error: 'El kell fogadnod az ÁSZF-t és az adatkezelési tájékoztatót' }
    return { ok: true }
  }

  // Every transactional mail attempt is logged (purpose + outcome only,
  // never address or token) so delivery failures are visible afterwards.
  async function sendLoggedMail(owner, purpose, mail) {
    try {
      await mailer({ to: owner.email, ...mail })
      await store.logMail?.({ ownerId: owner.id, purpose, status: 'sent' })
    } catch (err) {
      await store.logMail?.({ ownerId: owner.id, purpose, status: 'failed', errorCode: String(err?.message || 'mail_error').slice(0, 80) })
      throw err
    }
  }

  if (authV2) {
    // Email+password registration is closed for new accounts: new
    // owners register with Google and two ticks only. Existing
    // password entry points are closed below.
    app.post('/api/owner/register', async (req, res) => {
      return res.status(410).json({ error: 'Új Musbook fiók csak Google-fiókkal hozható létre. Jelentkezz be Google-fiókkal, vagy regisztrálj a két pipa bejelölésével.', code: 'google_registration_only' })
    })

    const googleOnly = (_req, res) => res.status(410).json({
      error: 'A Musbookba már csak Google-hitelesítéssel lehet belépni, ugyanazzal az e-mail címmel, amellyel a fiók regisztrált.',
      code: 'google_only',
    })
    app.post('/api/owner/verify-email', googleOnly)
    app.post('/api/owner/resend-verification', googleOnly)
    app.post('/api/owner/login', googleOnly)
    app.post('/api/owner/forgot-password', googleOnly)
    app.post('/api/owner/reset-password', googleOnly)

    app.post('/api/owner/google/register', async (req, res) => {
      try {
        const google = await verifyGoogle(req.body?.googleToken)
        if (!google.ok) return res.status(401).json({ error: google.error })
        const valid = validateGoogleRegistration(req.body)
        if (!valid.ok) return res.status(400).json({ error: valid.error })
        const { existing, conflict } = await resolveGoogleAccount(google)
        if (conflict) return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.', code: 'google_account_conflict' })
        const requestedUsername = String(req.body?.username || '').trim()
        const username = existing?.username && requestedUsername.toLowerCase() === existing.username.toLowerCase()
          ? { ok: true, username: existing.username }
          : await checkUsername(req.body?.username)
        if (!username.ok) return res.status(400).json({ error: username.error })
        if (existing) {
          if (existing.googleSub && existing.googleSub !== google.sub) {
            return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.' })
          }
          if (existing.finalUpdateCompletedAt && !finalUpdateRequired(existing)) {
            const muse = await store.getMuseByOwnerId(existing.id)
            if (muse && muse.rulesVersion !== RULES_VERSION) {
              await store.updateMuse(muse.id, { rulesVersion: RULES_VERSION, rulesAcceptedAt: Date.now(), ownerName: null, ownerNameVisible: false })
            }
            return startSession(res, existing)
          }
          const completed = await store.completeFinalUpdateReacceptance(existing.id, {
            googleSub: google.sub,
            username: username.username,
            legalVersion: RULES_VERSION,
          })
          if (!completed) return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.' })
          const muse = await store.getMuseByOwnerId(completed.id)
          if (muse) await store.updateMuse(muse.id, { rulesVersion: RULES_VERSION, rulesAcceptedAt: Date.now(), ownerName: null, ownerNameVisible: false })
          await store.logLegalAcceptance?.({ ownerId: completed.id, museId: muse?.id || null, action: 'adult_declared', version: RULES_VERSION }).catch(() => {})
          await store.logLegalAcceptance?.({ ownerId: completed.id, museId: muse?.id || null, action: 'legal_accepted', version: RULES_VERSION }).catch(() => {})
          return startSession(res, completed)
        }
        const declaredAt = Date.now()
        const owner = await store.createOwnerAccount({
          id: crypto.randomUUID(),
          email: google.email,
          name: null,
          givenName: null,
          username: username.username,
          birthDate: null,
          passwordHash: null,
          googleSub: google.sub,
          registrationMethod: 'google',
          emailVerifiedAt: declaredAt,
          legalVersion: RULES_VERSION,
          adultDeclaredAt: declaredAt,
          adultDeclaredVersion: RULES_VERSION,
        })
        await store.logLegalAcceptance?.({ ownerId: owner.id, museId: null, action: 'adult_declared', version: RULES_VERSION })
        await store.logLegalAcceptance?.({ ownerId: owner.id, museId: null, action: 'legal_accepted', version: RULES_VERSION })
        if (store.createSystemNotification) await store.createSystemNotification(welcomeSystemNotification(owner.id))
        try { await sendLoggedMail(owner, 'welcome', welcomeMail({ name: owner.username || '' })) } catch { /* best effort */ }
        return startSession(res, owner)
      } catch (err) {
        console.error('google register failed', err?.message)
        res.status(500).json({ error: 'Google regisztrációs hiba, próbáld újra egy perc múlva.' })
      }
    })
  }


  app.post('/api/owner/google', async (req, res) => {
    try {
      const google = await verifyGoogle(req.body?.googleToken)
      if (!google.ok) return res.status(401).json({ error: google.error })

      {
        // Google login only accepts an already registered account; it
        // never creates one (agreed 2026-12-24). Existing owners from
        // before the panel keep working unchanged.
        const { existing, conflict } = await resolveGoogleAccount(google)
        if (conflict) return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.', code: 'google_account_conflict' })
        if (!existing) {
          return res.status(404).json({ error: 'Ezzel a Google-fiókkal még nincs Musbook fiókod.', code: 'not_registered', googleProfile: { name: google.name || '', email: google.email } })
        }
        if (existing.googleSub && existing.googleSub !== google.sub) {
          return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.' })
        }
        if (finalUpdateRequired(existing)) {
          return res.status(409).json({
            error: 'A véglegesítő frissítés után újra el kell fogadnod a feltételeket.',
            code: 'final_update_reacceptance_required',
            googleProfile: { name: '', email: google.email },
          })
        }
        if (!existing.googleSub) await store.linkGoogleToOwner(existing.id, google.sub)
        return startSession(res, existing)
      }

    } catch (err) {
      console.error('google owner login failed', err?.message || err)
      res.status(500).json({ error: 'Google bejelentkezési hiba, próbáld újra egy perc múlva.', code: 'google_login_error' })
    }
  })


  app.post('/api/owner/invite-codes', authOwner, async (req, res) => {
    const inviteCode = String(req.body?.code || '').trim().toUpperCase()
    if (!/^[A-Z0-9]{6}$/.test(inviteCode)) return res.status(400).json({ error: 'A kódnak 6 betűből vagy számból kell állnia.' })
    const muse = (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
    const saved = await store.createInviteCode({ id: crypto.randomUUID(), emailEncrypted: encryptEmail(req.owner.email), emailBlindIndex: emailBlindIndex(req.owner.email), museName: muse?.name || null, inviteCode })
    if (!saved) return res.status(409).json({ error: 'Erről a fiókról már érkezett kód.' })
    res.status(201).json({ ok: true, submittedAt: saved.submittedAt })
  })

  app.get('/api/owner/muscoin', authOwner, async (req, res) => {
    const muse = await store.getMuseByOwnerId(req.owner.id)
    if (!muse || muse.id !== '535d5ce8-f18a-482c-aa62-555a45e016bc') return res.status(403).json({ error: 'Muscoin teszt csak admin fiókban érhető el.', code: 'muscoin_admin_only' })
    res.json(await store.getMuscoinWallet(req.owner.id))
  })

  app.get('/api/owner/me', authOwner, async (req, res) => {
    if (req.ownerAuthVia === 'header') {
      // One-time legacy exchange: a pre-cookie header token is rotated
      // into the httpOnly cookie and the old token stops working
      // (startOwnerSession replaces the single stored session hash).
      const sessionToken = makeToken('mbo_')
      await store.startOwnerSession(req.owner.id, sessionToken)
      setOwnerSessionCookie(res, sessionToken, isProd)
    }
    res.json(await sessionResponse(req.owner))
  })


  app.patch('/api/owner/username', authOwner, async (req, res) => {
    const requested = String(req.body?.username || '').trim()
    if (!requested) {
      const updated = await store.setOwnerUsername(req.owner.id, null)
      return res.json({ ok: true, username: updated?.username || null })
    }
    if (req.owner.username && requested.toLowerCase() === req.owner.username.toLowerCase()) {
      return res.json({ ok: true, username: req.owner.username })
    }
    const username = await checkUsername(requested)
    if (!username.ok) return res.status(400).json({ error: username.error })
    const updated = await store.setOwnerUsername(req.owner.id, username.username)
    if (!updated) return res.status(404).json({ error: 'Fiók nem található.' })
    return res.json({ ok: true, username: updated.username || null })
  })

  app.post('/api/owner/birth-date', authOwner, async (_req, res) => {
    return res.status(410).json({ error: 'Születési dátumot már nem kérünk és nem tárolunk.', code: 'birth_date_removed' })
  })

  app.post('/api/owner/legal/accept', authOwner, async (req,res)=>{ if(req.owner.finalUpdateRequiredAt || !req.owner.adultDeclaredAt) return res.status(403).json({error:'A véglegesítő frissítés után ugyanazzal az e-mail címmel Google-fiókkal kell belépned, és ott kell bepipálnod a 18+ nyilatkozatot és a feltételek elfogadását.',code:'final_update_reacceptance_required'}); const b=req.body||{}; if(b.privacy!==true||b.terms!==true||b.contentResponsibility!==true||b.storyApproval!==true) return res.status(400).json({error:'Minden nyilatkozatot el kell fogadni.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{legal_version:RULES_VERSION,legal_accepted_at:Date.now()}); if(!updated) return res.status(409).json({error:'A feltételek elfogadását nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); if(muse) await store.updateMuse(muse.id,{rulesVersion:RULES_VERSION,rulesAcceptedAt:Date.now()}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:'legal_accepted',version:RULES_VERSION}); res.json({ok:true,legalVersion:RULES_VERSION}) })
  app.patch('/api/owner/story-auto-approval', authOwner, async (req,res)=>{ const enabled=req.body?.enabled===true; if(enabled && (req.owner.legalVersion!==RULES_VERSION || req.body?.risks!==true || req.body?.rights!==true || req.body?.removal!==true)) return res.status(400).json({error:'Az automatikus story engedélyhez előbb el kell fogadni a jogi feltételeket és minden kockázati nyilatkozatot.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{auto_story_approved:enabled,auto_story_version:enabled?RULES_VERSION:null,auto_story_accepted_at:enabled?Date.now():null}); if(!updated) return res.status(409).json({error:'Az automatikus story engedélyt nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:enabled?'auto_story_enabled':'auto_story_disabled',version:RULES_VERSION}); res.json({ok:true,autoStoryApproved:enabled}) })
  app.patch('/api/owner/unchecked-link-titles', authOwner, async (req,res)=>{ const enabled=req.body?.enabled===true; if(enabled && (req.owner.legalVersion!==RULES_VERSION || req.body?.risks!==true)) return res.status(400).json({error:'Az ellenőrzésre váró linkek címének olvasásához előbb el kell fogadni a szabályzat ezen pontját és tudomásul kell venni a kockázatokat: adathalászat, prompt injection, token- és adatlopás. A cím szövegként is támadási felület lehet.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{unchecked_link_titles:enabled,unchecked_link_titles_version:enabled?RULES_VERSION:null,unchecked_link_titles_accepted_at:enabled?Date.now():null}); if(!updated) return res.status(409).json({error:'A beállítást nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:enabled?'unchecked_link_titles_enabled':'unchecked_link_titles_disabled',version:RULES_VERSION}); res.json({ok:true,uncheckedLinkTitles:enabled}) })
}

