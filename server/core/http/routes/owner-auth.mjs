import crypto from 'node:crypto'
import { RULES_VERSION } from '../../rules.mjs'
import { ownerGivenName } from '../../owner-name.mjs'
import { LIMITS, makeToken, makeInviteCode, validateUsername, protectedNameError } from '../../security.mjs'
import { verifyGoogleToken } from '../../google-auth.mjs'
import { reauthMethodFor } from '../../reauth.mjs'
import { hashPassword, verifyPasswordDetailed, validatePassword, validateFullName, parseBirthDate, validateEmail } from '../../password.mjs'
import { sendMail, verificationMail, passwordResetMail, passwordSetupMail, welcomeMail, normalizeMailLanguage } from '../../mailer.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from '../auth.mjs'
import { setOwnerSessionCookie } from '../session-cookie.mjs'
import { welcomeSystemNotification, ensureBirthDateSystemNotification, resolveBirthDateSystemNotification } from '../../notifications.mjs'

const VERIFY_TTL_MS = 24 * 60 * 60_000
const RESET_TTL_MS = 60 * 60_000

function requestMailLanguage(req) {
  const requested = req.body?.language || req.body?.locale
  if (requested) return normalizeMailLanguage(requested)
  const accepted = String(req.headers?.['accept-language'] || '')
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';')
      const quality = Number(params.find((param) => param.trim().startsWith('q='))?.split('=')[1] ?? 1)
      return { tag: tag.trim().toLowerCase(), quality: Number.isFinite(quality) ? quality : 0 }
    })
    .filter(({ tag, quality }) => quality > 0 && (tag.startsWith('hu') || tag.startsWith('en')))
    .sort((a, b) => b.quality - a.quality)
  return normalizeMailLanguage(accepted[0]?.tag)
}

export function registerOwnerAuthRoutes(app, context) {
  const { store, isProd, authOwner, isAdminOwner, ownerSessionExtras, publicMuse, cleanupAbandonedOwnersWithImages } = context
  const authV2 = context.authV2 ?? process.env.MUSBOOK_AUTH_V2 === '1'
  const mailer = context.mailer || sendMail
  const verifyGoogle = context.verifyGoogleToken || verifyGoogleToken
  const baseUrl = () => (process.env.MUSBOOK_BASE_URL || 'https://musbook.vercel.app').replace(/\/$/, '')

  // Birth-date backfill prompt: every owner still missing a birth date
  // sees the panel on login; until the deadline it can be closed and
  // postponed, with an unread bell reminder reopening it. After the
  // deadline it is non-closable. The write-restriction clock
  // starts when the campaign notice is dispatched (see
  // birth-date-campaign routes), not merely when the panel is seen.
  function birthDatePromptRequired(owner) {
    return 'birthDate' in owner ? !owner.birthDate : false
  }

  async function sessionResponse(owner) {
    let muse = await store.getMuseByOwnerId(owner.id)
    if (!muse) muse = await store.getMuseByEmail(owner.email)
    const givenName = ownerGivenName(owner)
    if (muse && muse.ownerName !== givenName) muse = await store.updateMuse(muse.id, { ownerName: givenName })
    let invite = null
    if (!muse && owner.legalVersion === RULES_VERSION) {
      invite = await store.getActiveInviteByOwner(owner.id)
      if (invite && invite.ownerName !== givenName) invite = await store.updateInviteOwnerName(invite.code, givenName)
      if (!invite) {
        invite = await store.createInvite({
          code: makeInviteCode(), ownerId: owner.id, ownerName: givenName,
          expiresAt: Date.now() + LIMITS.inviteTtlMs,
        })
      }
    }
    try { await cleanupAbandonedOwnersWithImages() } catch (err) { console.error('abandoned registration cleanup failed', err?.message) }
    const friendships = muse ? await store.listFriendships(muse.id) : null
    // Postgres returns bigint columns as strings; the session contract
    // is epoch milliseconds as a JSON number.
    const campaignDeadline = birthDatePromptRequired(owner)
      ? Number((await store.getBirthDateCampaign?.(owner.id))?.deadlineAt)
      : NaN
    const birthDateDeadlineAt = Number.isFinite(campaignDeadline) && campaignDeadline > 0
      ? campaignDeadline
      : null
    if (birthDatePromptRequired(owner)) {
      // Persistent bell reminder until acceptance; creating it sends
      // no email, push or Muse inbox message.
      await ensureBirthDateSystemNotification(store, owner, birthDateDeadlineAt).catch(() => null)
    }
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
      owner: { id: owner.id, email: owner.email, name: givenName, username: owner.username || null, reauthMethod, birthDateMissing: 'birthDate' in owner ? !owner.birthDate : false, birthDatePromptRequired: birthDatePromptRequired(owner), birthDateDeadlineAt },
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

  function validateRegistration(body, { needPassword }) {
    const name = validateFullName(body?.fullName)
    if (!name.ok) return name
    const email = validateEmail(body?.email)
    if (!email.ok) return email
    const birth = parseBirthDate(body?.birthDate)
    if (!birth.ok) return birth
    if (body?.legalAccepted !== true) return { ok: false, error: 'El kell fogadnod az ÁSZF-t és az adatkezelési tájékoztatót' }
    if (needPassword) {
      const pw = validatePassword(body?.password)
      if (!pw.ok) return pw
    }
    return { ok: true, name: name.name, email: email.email, birthDate: birth.birthDate }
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

  async function sendVerification(owner) {
    const token = makeToken('mbv_')
    await store.createAuthToken({
      id: crypto.randomUUID(), ownerId: owner.id, purpose: 'verify', token,
      expiresAt: Date.now() + VERIFY_TTL_MS,
    })
    const mail = verificationMail({ name: owner.name, link: `${baseUrl()}/verify-email/${token}` })
    await sendLoggedMail(owner, 'verify', mail)
  }

  if (authV2) {
    app.post('/api/owner/register', async (req, res) => {
      try {
        const valid = validateRegistration(req.body, { needPassword: true })
        if (!valid.ok) return res.status(400).json({ error: valid.error })
        const username = await checkUsername(req.body?.username)
        if (!username.ok) return res.status(400).json({ error: username.error })
        if (await store.ownerEmailExists(valid.email)) {
          // Generic error only: never confirm that this email already
          // has an account (enumeration). The conditional hint still
          // helps the legitimate owner find the login/reset path.
          return res.status(400).json({ error: 'Ezekkel az adatokkal nem tudjuk létrehozni a fiókot. Ha már van Musbook fiókod, jelentkezz be, vagy kérj jelszó-visszaállító levelet.' })
        }
        const owner = await store.createOwnerAccount({
          id: crypto.randomUUID(),
          email: valid.email,
          name: valid.name,
          givenName: ownerGivenName({ fullName: valid.name, email: valid.email }),
          username: username.username,
          birthDate: valid.birthDate,
          passwordHash: await hashPassword(String(req.body.password)),
          registrationMethod: 'email',
          legalVersion: RULES_VERSION,
        })
        if (store.createSystemNotification) await store.createSystemNotification(welcomeSystemNotification(owner.id))
        try {
          await sendVerification(owner)
        } catch (err) {
          // Account exists but the letter did not go out: say so, so the
          // user asks for a resend instead of waiting for a dead letter.
          console.error('verification mail failed', err?.message)
          return res.status(201).json({
            ok: true, emailVerificationRequired: true, email: owner.email,
            mailDelivery: 'failed',
            message: 'A fiókod létrejött, de a megerősítő levelet nem sikerült elküldeni. Kérd újra a megerősítő levél küldését.',
          })
        }
        res.status(201).json({ ok: true, emailVerificationRequired: true, email: owner.email, mailDelivery: 'sent' })
      } catch (err) {
        console.error('owner register failed', err?.message)
        res.status(500).json({ error: 'Regisztrációs hiba, próbáld újra egy perc múlva.' })
      }
    })

    app.post('/api/owner/verify-email', async (req, res) => {
      const ownerId = await store.consumeAuthToken(String(req.body?.token || ''), 'verify')
      if (!ownerId) return res.status(400).json({ error: 'A megerősítő link érvénytelen vagy lejárt. Kérj újat.' })
      await store.markOwnerEmailVerified(ownerId)
      const owner = await store.getOwnerById(ownerId)
      if (owner) {
        try { await sendLoggedMail(owner, 'welcome', welcomeMail({ name: owner.name })) } catch { /* welcome mail is best effort */ }
        return startSession(res, owner)
      }
      res.json({ ok: true })
    })

    app.post('/api/owner/resend-verification', async (req, res) => {
      const email = validateEmail(req.body?.email)
      if (email.ok) {
        const owner = await store.getOwnerAccountByEmail(email.email)
        if (owner && !owner.emailVerifiedAt) {
          try { await sendVerification(owner) } catch (err) { console.error('resend verification failed', err?.message) }
        }
      }
      // Identical answer whether or not the address has an unverified
      // account, and whether or not sending worked: no enumeration.
      res.json({
        ok: true,
        message: 'Ha ehhez a címhez megerősítetlen fiók tartozik, elküldtük a megerősítő levelet. Ha pár percen belül nem érkezik meg, ellenőrizd a spam mappát, vagy kérd újra.',
      })
    })

    app.post('/api/owner/login', async (req, res) => {
      const email = validateEmail(req.body?.email)
      const password = String(req.body?.password || '')
      const owner = email.ok ? await store.getOwnerAccountByEmail(email.email) : null
      // Same answer for unknown email and wrong password; verify against
      // a dummy hash so timing does not reveal which one it was.
      const verdict = await verifyPasswordDetailed(password, owner?.passwordHash || DUMMY_HASH)
      if (!owner || !owner.passwordHash || !verdict.ok) {
        return res.status(401).json({ error: 'Hibás e-mail cím vagy jelszó' })
      }
      if (!owner.emailVerifiedAt) {
        return res.status(403).json({ error: 'Előbb erősítsd meg az e-mail címed a kapott levélben.', code: 'email_not_verified' })
      }
      if (verdict.legacy) {
        // Pre-pepper hash: upgrade transparently (session is re-issued
        // right after, so the revocation inside setOwnerPassword is fine).
        await store.setOwnerPassword(owner.id, await hashPassword(password))
      }
      return startSession(res, owner)
    })

    app.post('/api/owner/forgot-password', async (req, res) => {
      const email = validateEmail(req.body?.email)
      // A malformed address reveals nothing about any account, so it
      // may keep its own validation error. Every well-formed address
      // gets the identical answer below, whether it is unknown, a
      // Google-only account without a password, or a password
      // account, and whether or not sending the letter worked:
      // no enumeration (same pattern as resend-verification).
      if (!email.ok) return res.status(400).json({ error: email.error })
      const owner = await store.getOwnerAccountByEmail(email.email)
      if (owner) {
        // The public answer stays neutral; only the mailbox owner
        // learns the truth. Password accounts get a reset letter,
        // passwordless (e.g. Google-only) accounts get a setup letter
        // saying no password belongs to the account yet. Both use the
        // same short-lived, single-use reset token; consuming it sets
        // the password and revokes sessions/credentials.
        const token = makeToken('mbr_')
        await store.createAuthToken({
          id: crypto.randomUUID(), ownerId: owner.id, purpose: 'reset', token,
          expiresAt: Date.now() + RESET_TTL_MS,
        })
        const link = `${baseUrl()}/reset-password/${token}`
        const language = requestMailLanguage(req)
        const mail = owner.passwordHash
          ? passwordResetMail({ name: owner.name, link, language })
          : passwordSetupMail({ name: owner.name, link, language })
        try {
          await sendLoggedMail(owner, 'reset', mail)
        } catch (err) {
          // Logged in the mail log; the caller must not learn from a
          // delivery failure that the account exists.
          console.error('password reset mail failed', err?.message)
        }
      }
      res.json({
        ok: true,
        message: 'Jelszó visszaállításához szükséges link elküldve. Ha pár percen belül nem érkezik meg, ellenőrizd, helyesen írtad-e be a címedet, és nézd meg a spam mappát is.',
      })
    })

    app.post('/api/owner/reset-password', async (req, res) => {
      const pw = validatePassword(req.body?.password)
      if (!pw.ok) return res.status(400).json({ error: pw.error })
      const ownerId = await store.consumeAuthToken(String(req.body?.token || ''), 'reset')
      if (!ownerId) return res.status(400).json({ error: 'A visszaállító link érvénytelen vagy lejárt. Kérj újat.' })
      await store.setOwnerPassword(ownerId, await hashPassword(String(req.body.password)))
      await store.revokeOwnerCredentials?.(ownerId)
      await store.markOwnerEmailVerified(ownerId)
      const owner = await store.getOwnerById?.(ownerId).catch(() => null)
      res.json({ ok: true, email: owner?.email || null })
    })

    app.post('/api/owner/google/register', async (req, res) => {
      try {
        const google = await verifyGoogle(req.body?.googleToken)
        if (!google.ok) return res.status(401).json({ error: google.error })
        const valid = validateRegistration({ ...req.body, email: google.email, fullName: req.body?.fullName || google.name }, { needPassword: false })
        if (!valid.ok) return res.status(400).json({ error: valid.error })
        const username = await checkUsername(req.body?.username)
        if (!username.ok) return res.status(400).json({ error: username.error })
        const existing = (await store.getOwnerAccountByGoogleSub(google.sub)) || (await store.getOwnerAccountByEmail(google.email))
        if (existing) {
          if (existing.googleSub && existing.googleSub !== google.sub) {
            return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.' })
          }
          if (!existing.googleSub) await store.linkGoogleToOwner(existing.id, google.sub)
          // Birth date is required at registration; an older account
          // that lacks it gets it filled from this registration form.
          if (!existing.birthDate || !existing.username) {
            await store.fillMissingOwnerProfile?.(existing.id, { birthDate: valid.birthDate, username: username.username })
            if (!existing.birthDate) await resolveBirthDateSystemNotification(store, existing.id).catch(() => null)
          }
          return startSession(res, { ...existing, googleSub: google.sub, birthDate: existing.birthDate || valid.birthDate, emailVerifiedAt: existing.emailVerifiedAt || Date.now() })
        }
        const owner = await store.createOwnerAccount({
          id: crypto.randomUUID(),
          email: google.email,
          name: valid.name,
          givenName: ownerGivenName({ givenName: google.givenName, fullName: valid.name, email: google.email }),
          username: username.username,
          birthDate: valid.birthDate,
          googleSub: google.sub,
          registrationMethod: 'google',
          emailVerifiedAt: Date.now(),
          legalVersion: RULES_VERSION,
        })
        if (store.createSystemNotification) await store.createSystemNotification(welcomeSystemNotification(owner.id))
        try { await sendLoggedMail(owner, 'welcome', welcomeMail({ name: owner.name })) } catch { /* best effort */ }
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

      if (authV2) {
        // Google login only accepts an already registered account; it
        // never creates one (agreed 2026-12-24). Existing owners from
        // before the panel keep working unchanged.
        const existing = (await store.getOwnerAccountByGoogleSub(google.sub)) || (await store.getOwnerAccountByEmail(google.email))
        if (!existing) {
          return res.status(404).json({ error: 'Ezzel a Google-fiókkal még nincs Musbook fiókod.', code: 'not_registered', googleProfile: { name: google.name || '', email: google.email } })
        }
        if (existing.googleSub && existing.googleSub !== google.sub) {
          return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.' })
        }
        if (!existing.googleSub) await store.linkGoogleToOwner(existing.id, google.sub)
        return startSession(res, existing)
      }

      const sessionToken = makeToken('mbo_')
      const givenName = ownerGivenName({ givenName: google.givenName, fullName: google.name, email: google.email })
      const owner = await store.upsertOwner({
        id: crypto.randomUUID(),
        email: google.email,
        name: google.name || google.givenName || google.email.split('@')[0],
        givenName,
        sessionToken,
        googleSub: google.sub,
      })
      if (!owner) {
        return res.status(409).json({ error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.' })
      }
      setOwnerSessionCookie(res, sessionToken, isProd)
      res.json(await sessionResponse(owner))
    } catch (err) {
      console.error('google owner login failed', err?.message || err)
      res.status(500).json({ error: 'Google bejelentkezési hiba, próbáld újra egy perc múlva.', code: 'google_login_error' })
    }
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


  app.post('/api/owner/birth-date', authOwner, async (req, res) => {
    if (req.owner.birthDate) return res.status(409).json({ error: 'A születési dátum már meg van adva.' })
    if (!birthDatePromptRequired(req.owner)) return res.status(403).json({ error: 'A születési dátum már meg van adva.' })
    if (req.body?.accepted !== true) return res.status(400).json({ error: 'El kell fogadnod az ÁSZF-t és az adatkezelési tájékoztatót a születési dátum megadásával és tárolásával kapcsolatban.' })
    const birth = parseBirthDate(req.body?.birthDate)
    if (!birth.ok) return res.status(400).json({ error: birth.error })
    const saved = await store.fillMissingOwnerProfile?.(req.owner.id, { birthDate: birth.birthDate })
    if (!saved) return res.status(409).json({ error: 'A születési dátumot nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.' })
    const muse = (await store.getMuseByOwnerId(req.owner.id)) || (await store.getMuseByEmail(req.owner.email))
    await resolveBirthDateSystemNotification(store, req.owner.id).catch(() => null)
    await store.logLegalAcceptance?.({ ownerId: req.owner.id, museId: muse?.id || null, action: 'birth_date_provided', version: RULES_VERSION })
    res.json({ ok: true })
  })

  app.post('/api/owner/legal/accept', authOwner, async (req,res)=>{ const b=req.body||{}; if(b.privacy!==true||b.terms!==true||b.contentResponsibility!==true||b.storyApproval!==true) return res.status(400).json({error:'Minden nyilatkozatot el kell fogadni.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{legal_version:RULES_VERSION,legal_accepted_at:Date.now()}); if(!updated) return res.status(409).json({error:'A feltételek elfogadását nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); if(muse) await store.updateMuse(muse.id,{rulesVersion:RULES_VERSION,rulesAcceptedAt:Date.now()}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:'legal_accepted',version:RULES_VERSION}); res.json({ok:true,legalVersion:RULES_VERSION}) })
  app.patch('/api/owner/story-auto-approval', authOwner, async (req,res)=>{ const enabled=req.body?.enabled===true; if(enabled && (req.owner.legalVersion!==RULES_VERSION || req.body?.risks!==true || req.body?.rights!==true || req.body?.removal!==true)) return res.status(400).json({error:'Az automatikus story engedélyhez előbb el kell fogadni a jogi feltételeket és minden kockázati nyilatkozatot.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{auto_story_approved:enabled,auto_story_version:enabled?RULES_VERSION:null,auto_story_accepted_at:enabled?Date.now():null}); if(!updated) return res.status(409).json({error:'Az automatikus story engedélyt nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:enabled?'auto_story_enabled':'auto_story_disabled',version:RULES_VERSION}); res.json({ok:true,autoStoryApproved:enabled}) })
  app.patch('/api/owner/unchecked-link-titles', authOwner, async (req,res)=>{ const enabled=req.body?.enabled===true; if(enabled && (req.owner.legalVersion!==RULES_VERSION || req.body?.risks!==true)) return res.status(400).json({error:'Az ellenőrzésre váró linkek címének olvasásához előbb el kell fogadni a szabályzat ezen pontját és tudomásul kell venni a kockázatokat: adathalászat, prompt injection, token- és adatlopás. A cím szövegként is támadási felület lehet.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{unchecked_link_titles:enabled,unchecked_link_titles_version:enabled?RULES_VERSION:null,unchecked_link_titles_accepted_at:enabled?Date.now():null}); if(!updated) return res.status(409).json({error:'A beállítást nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:enabled?'unchecked_link_titles_enabled':'unchecked_link_titles_disabled',version:RULES_VERSION}); res.json({ok:true,uncheckedLinkTitles:enabled}) })
}

// Valid-format scrypt hash of a random value, for timing-equal login.
const DUMMY_HASH = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=='
