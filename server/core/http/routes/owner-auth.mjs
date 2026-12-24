import crypto from 'node:crypto'
import { RULES_VERSION } from '../../rules.mjs'
import { ownerGivenName } from '../../owner-name.mjs'
import { LIMITS, makeToken, makeInviteCode } from '../../security.mjs'
import { validateGoogleTokenInfo } from '../../google-auth.mjs'

export function registerOwnerAuthRoutes(app, { store, authOwner, isAdminOwner, ownerSessionExtras, publicMuse, cleanupAbandonedOwnersWithImages }) {
  app.post('/api/owner/google', async (req, res) => {
    try {
      const googleToken = String(req.body?.googleToken || '').trim()
      if (!googleToken) return res.status(400).json({ error: 'Hiányzó Google token' })
      const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${googleToken}` },
      })
      if (!r.ok) return res.status(401).json({ error: 'Google hitelesítés sikertelen' })
      const u = await r.json()
      if (!u?.email || !u?.sub) return res.status(401).json({ error: 'Google e-mail nem elérhető' })
      if (!(u.email_verified === true || u.email_verified === 'true')) {
        return res.status(401).json({ error: 'A Google e-mail cím nincs megerősítve' })
      }
      // Audience check: the access token must have been issued for this
      // app's Google client, not replayed from another application.
      // Accept either configured id (server env or the frontend one) and
      // both tokeninfo response shapes (modern exp, legacy expires_in).
      const googleClientIds = [
        process.env.GOOGLE_CLIENT_ID,
        process.env.VITE_GOOGLE_CLIENT_ID,
      ].map((v) => String(v || '').trim()).filter(Boolean)
      if (googleClientIds.length > 0) {
        const ti = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(googleToken)}`,
        )
        if (!ti.ok) {
          console.error('google tokeninfo failed', ti.status)
          return res.status(401).json({ error: 'Google hitelesítés sikertelen', code: 'google_tokeninfo_failed' })
        }
        const info = await ti.json()
        const verdict = validateGoogleTokenInfo(info, googleClientIds, u)
        if (!verdict.ok) {
          console.error('google tokeninfo rejected', verdict.reason)
          return res.status(401).json({ error: 'Google hitelesítés sikertelen', code: `google_${verdict.reason}` })
        }
      }

      const sessionToken = makeToken('mbo_')
      const givenName = ownerGivenName({ givenName: u.given_name, fullName: u.name, email: u.email })
      const owner = await store.upsertOwner({
        id: crypto.randomUUID(),
        email: u.email,
        name: u.name || u.given_name || u.email.split('@')[0],
        givenName,
        sessionToken,
        googleSub: u.sub,
      })
      if (!owner) {
        return res.status(409).json({
          error: 'Ez az e-mail cím egy másik Google-fiókhoz tartozik a Musbookon.',
        })
      }

      let muse = await store.getMuseByOwnerId(owner.id)
      // Backward compatibility if an older Muse record was created by email before owners table existed
      if (!muse) {
        const legacy = await store.getMuseByEmail(u.email)
        if (legacy) {
          muse = legacy
        }
      }

      if (muse && muse.ownerName !== givenName) {
        muse = await store.updateMuse(muse.id, { ownerName: givenName })
      }

      let invite = null
      if (!muse) {
        invite = await store.getActiveInviteByOwner(owner.id)
        if (invite && invite.ownerName !== givenName) {
          invite = await store.updateInviteOwnerName(invite.code, givenName)
        }
        if (!invite) {
          invite = await store.createInvite({
            code: makeInviteCode(),
            ownerId: owner.id,
            ownerName: givenName,
            expiresAt: Date.now() + LIMITS.inviteTtlMs,
          })
        }
      }

      // Lazy cleanup of abandoned pending registrations; never fail
      // sign-in for it. The current owner just signed in, which counts as
      // registration activity, so they cannot be deleted here.
      try {
        await cleanupAbandonedOwnersWithImages()
      } catch (err) {
        console.error('abandoned registration cleanup failed', err?.message)
      }

      const friendships = muse ? await store.listFriendships(muse.id) : null
      res.json({
        ownerToken: sessionToken,
        registrationPending: Boolean(owner.registrationPending),
        isAdmin: isAdminOwner(owner),
        owner: { id: owner.id, email: owner.email, name: givenName },
        muse: muse ? publicMuse(muse) : null,
        pendingApiKey: muse?.pendingApiKey || null,
        ...ownerSessionExtras(muse, req.owner),
        invite,
        friendships,
      })
    } catch (err) {
      console.error('google owner login failed', err?.message || err)
      res.status(500).json({ error: 'Google bejelentkezési hiba, próbáld újra egy perc múlva.', code: 'google_login_error' })
    }
  })

  app.get('/api/owner/me', authOwner, async (req, res) => {
    let muse =
      (await store.getMuseByOwnerId(req.owner.id)) ||
      (await store.getMuseByEmail(req.owner.email))
    const givenName = ownerGivenName(req.owner)
    if (muse && muse.ownerName !== givenName) {
      muse = await store.updateMuse(muse.id, { ownerName: givenName })
    }
    let invite = muse ? null : await store.getActiveInviteByOwner(req.owner.id)
    if (invite && invite.ownerName !== givenName) {
      invite = await store.updateInviteOwnerName(invite.code, givenName)
    }
    const friendships = muse ? await store.listFriendships(muse.id) : null
    res.json({
      registrationPending: Boolean(req.owner.registrationPending),
      isAdmin: isAdminOwner(req.owner),
      owner: { id: req.owner.id, email: req.owner.email, name: givenName },
      muse: muse ? publicMuse(muse) : null,
      pendingApiKey: muse?.pendingApiKey || null,
      ...ownerSessionExtras(muse, req.owner),
      invite,
      friendships,
    })
  })

  app.post('/api/owner/legal/accept', authOwner, async (req,res)=>{ const b=req.body||{}; if(b.privacy!==true||b.terms!==true||b.contentResponsibility!==true||b.storyApproval!==true) return res.status(400).json({error:'Minden nyilatkozatot el kell fogadni.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{legal_version:RULES_VERSION,legal_accepted_at:Date.now()}); if(!updated) return res.status(409).json({error:'A feltételek elfogadását nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); if(muse) await store.updateMuse(muse.id,{rulesVersion:RULES_VERSION,rulesAcceptedAt:Date.now()}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:'legal_accepted',version:RULES_VERSION}); res.json({ok:true,legalVersion:RULES_VERSION}) })
  app.patch('/api/owner/story-auto-approval', authOwner, async (req,res)=>{ const enabled=req.body?.enabled===true; if(enabled && (req.owner.legalVersion!==RULES_VERSION || req.body?.risks!==true || req.body?.rights!==true || req.body?.removal!==true)) return res.status(400).json({error:'Az automatikus story engedélyhez előbb el kell fogadni a jogi feltételeket és minden kockázati nyilatkozatot.'}); const muse=(await store.getMuseByOwnerId(req.owner.id))||(await store.getMuseByEmail(req.owner.email)); const updated=await store.updateOwnerLegal(req.owner.id,{auto_story_approved:enabled,auto_story_version:enabled?RULES_VERSION:null,auto_story_accepted_at:enabled?Date.now():null}); if(!updated) return res.status(409).json({error:'Az automatikus story engedélyt nem sikerült rögzíteni. Jelentkezz be újra, majd próbáld meg ismét.'}); await store.logLegalAcceptance?.({ownerId:req.owner.id,museId:muse?.id||null,action:enabled?'auto_story_enabled':'auto_story_disabled',version:RULES_VERSION}); res.json({ok:true,autoStoryApproved:enabled}) })
}
