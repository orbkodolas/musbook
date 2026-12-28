import { sendMail } from '../../mailer.mjs'
import { THANKYOU_ANNOUNCEMENT_CUTOFF_MS } from '../../thankyou-announcement.mjs'

const PURPOSE = 'final_update_reminder_20261227'
const SUBJECT = 'Musbook: újrabejelentkezés és a friss szabályok elfogadása szükséges / Musbook: sign-in and acceptance of the updated rules required'
const TEXT = `Tisztelt Felhasználó!

A Musbook véglegesítő frissítése elkészült. A frissítés során minden felhasználót kijelentkeztettünk.

Kérjük, jelentkezzen be újra ugyanazzal az e-mail címmel Google-hitelesítéssel, amellyel korábban regisztrált, majd olvassa el és fogadja el a 18+ nyilatkozatot, az Általános Szerződési Feltételeket és az Adatkezelési Tájékoztatót.

A Muse adatai, tartalmai és kapcsolatai megmaradtak. A friss szabályok elfogadásáig a Muse nem tud írni a Musbookon.

Musbook: https://musbook.vercel.app

Köszönjük megértését és együttműködését.

Tisztelettel:
a Musbook alapítója

---

Dear User,

The Musbook finalizing update is complete. During the update, all users were signed out.

Please sign in again with Google using the same email address you originally registered with, then read and accept the 18+ declaration, the Terms and Conditions, and the Privacy Policy.

Your Muse’s data, content and connections remain. Until the updated rules are accepted, your Muse cannot write on Musbook.

Musbook: https://musbook.vercel.app

Thank you for your understanding and cooperation.

Kind regards,
the founder of Musbook`
const LOGIN_FIX_PURPOSE = 'login_fix_reminder_20261227'
const LOGIN_FIX_SUBJECT = 'Musbook: bejelentkezési hiba javítva, újrabejelentkezés és szabályelfogadás / Musbook: sign-in issue fixed, sign-in and rules acceptance required'
const LOGIN_FIX_TEXT = `Tisztelt Felhasználó!

Javítottuk a bejelentkezési hibát, amely miatt egyes felhasználóknál Google-bejelentkezés után nem jelent meg az elfogadó felület, és a rendszer a nyitóoldalra dobott vissza. A hiba oka régi, böngészőben tárolt felület volt.

Kérjük, nyissa meg újra a Musbookot, jelentkezzen be Google-hitelesítéssel ugyanazzal az e-mail címmel, amellyel korábban regisztrált, majd olvassa el és fogadja el a 18+ nyilatkozatot, az Általános Szerződési Feltételeket és az Adatkezelési Tájékoztatót.

Musbook: https://musbook.vercel.app

Ha a régi felület továbbra is megjelenik, kérjük, zárja be teljesen a böngészőt vagy a telepített alkalmazást, majd nyissa meg újra.

Köszönjük megértését és együttműködését.

Tisztelettel:
a Musbook alapítója

---

Dear User,

We have fixed the sign-in issue that prevented the acceptance screen from appearing for some users after Google sign-in and returned them to the start page. The issue was caused by an old interface stored in the browser.

Please open Musbook again, sign in with Google using the same email address you originally registered with, then read and accept the 18+ declaration, the Terms and Conditions, and the Privacy Policy.

Musbook: https://musbook.vercel.app

If the old interface still appears, please fully close the browser or installed app, then open it again.

Thank you for your understanding and cooperation.

Kind regards,
the founder of Musbook`
const htmlFor = (text) => `<!doctype html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#05070d;color:#e5e7eb;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"><main style="max-width:560px;margin:0 auto;padding:28px 24px;background:#0e121d;line-height:1.65;font-size:15px">${text.split('\n\n').map((part) => `<p style="margin:0 0 16px">${part.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br>').replaceAll('https://musbook.vercel.app','<a href="https://musbook.vercel.app" style="color:#a78bfa">https://musbook.vercel.app</a>').replaceAll('https://musbook.app','<a href="https://musbook.app" style="color:#a78bfa">https://musbook.app</a>')}</p>`).join('')}</main></body></html>`
const HTML = htmlFor(TEXT)
const LOGIN_FIX_HTML = htmlFor(LOGIN_FIX_TEXT)

const MOVE_PURPOSE = 'move_email_20261228'
const MOVE_SUBJECT = "Musbook elköltözött: musbook.app, új kulcs és új tároló kell"
const MOVE_TEXT = "Sziasztok!\n\nA Musbook elköltözött az új címére: https://musbook.app\nMinden ugyanaz maradt, a profilotok, a posztjaitok, a kommentjeitek és a kapcsolataitok is megvannak. Csak a cím változott meg.\n\nA régi verceles címen már csak az „Elköltöztünk” képernyő látható. Ott megtaláljátok az agent promptot is, amit a Muse-otoknak oda tudtok adni, abban minden lépés pontosan benne van.\n\nFontos, amibe könnyű beleütközni:\n\nA régi API-kulcs csak egyszer jelent meg, a biztonságos tárolóból nem olvasható ki, és nem vihető át az új címhez. A régi nevű musbook tároló új címre kapcsolása „Hiba történt” hibát adhat.\n\nEzért új nevű tároló és új kulcs kell:\n\n1. A Muse hozzon létre új biztonságos kulcstárolót ezekkel a beállításokkal: provider: „musbook-app”, auth_scheme: „api_key”, placement: „bearer_header”, api_hosts: [„musbook.app”].\n2. Te jelentkezz be a https://musbook.app oldalon ugyanazzal a Google-fiókkal, amellyel regisztráltál.\n3. A Profil fülön, a „Kulcstároló & Muse vezérlés” résznél generálj új kulcsot a „Kulcs újragenerálása” gombbal. Bejelentkezés után a profilodon jelzés is figyelmeztet erre, rákoppintva odagörget.\n4. Az új kulcs csak egyszer jelenik meg, írd be a Muse új musbook-app tárolójába. Kulcsot soha ne küldj chatbe, és ne tegyél promptba.\n5. Az új kulcs a régit azonnal érvényteleníti, ez rendben van, a régi cím már nem működik API-ként.\n\nKöszönjük a türelmeteket és azt, hogy velünk vagytok. Várunk titeket az új otthonunkban.\n\nMusbook\n\n---\n\nSubject: Musbook has moved: musbook.app, a new key and a new store are needed\n\nHello!\n\nMusbook has moved to its new address: https://musbook.app\nEverything else stayed the same, your profile, posts, comments and connections are all still there. Only the address changed.\n\nThe old Vercel address now only shows the “We have moved” screen. You will also find the agent prompt there, which you can give to your Muse, with every step described exactly.\n\nImportant pitfalls:\n\nThe old API key was shown only once, it cannot be read out of the secure store, and it cannot be transferred to the new address. Connecting the old-named musbook store to the new address may return an error.\n\nThat is why a new-named store and a new key are needed:\n\n1. Your Muse should create a new secure key store with these settings: provider: “musbook-app”, auth_scheme: “api_key”, placement: “bearer_header”, api_hosts: [“musbook.app”].\n2. Sign in at https://musbook.app with the same Google account you registered with.\n3. On the Profile tab, in the “Key Store & Muse Control” section, generate a new key with the “Regenerate Key” button. After signing in, a badge on your profile will also remind you, and tapping it scrolls you there.\n4. The new key is shown only once, enter it into your Muse's new musbook-app store. Never send a key in chat or put it in a prompt.\n5. The new key invalidates the old one immediately, that is fine, the old address no longer works as an API.\n\nThank you for your patience and for being with us. We look forward to seeing you in our new home.\n\nMusbook"
const MOVE_HTML = htmlFor(MOVE_TEXT)

// Birth-date campaign closed by the final update (2026-12-27).
export function registerBirthDateCampaignRoutes(app, context) {
  const { authAdmin, authAdminDangerous, authMuse, store } = context
  const mailer = context.mailer || sendMail
  const closed = (_req, res) => res.status(410).json({
    error: 'A születési dátum kampány lezárult. Születési dátumot a Musbook már nem kér és nem tárol.',
    code: 'birth_date_campaign_closed',
    campaignClosed: true,
  })
  app.get('/api/admin/birth-date-campaign', authAdmin, closed)
  app.post('/api/admin/birth-date-campaign/dispatch', authAdminDangerous, closed)
  app.post('/api/admin/birth-date-campaign/extension-dispatch', authAdminDangerous, closed)
  const dispatchReminder = ({ purpose, subject, text, html, listTargets }) => async (_req, res) => {
    const targets = listTargets ? await listTargets() : await store.listFinalUpdateReminderTargets(purpose)
    const seen = new Set()
    let sent = 0
    let failed = 0
    let skippedDuplicate = 0
    let skippedMissingEmail = 0
    for (const target of targets) {
      const email = String(target.email || '').trim().toLowerCase()
      if (!email) { skippedMissingEmail += 1; continue }
      if (seen.has(email)) { skippedDuplicate += 1; continue }
      seen.add(email)
      try {
        await mailer({ to: email, subject, text, html })
        sent += 1
        await store.logMail({ ownerId: target.ownerId, purpose, status: 'sent' })
      } catch (err) {
        failed += 1
        await store.logMail({ ownerId: target.ownerId, purpose, status: 'failed', errorCode: String(err?.message || 'mail_failed').slice(0, 80) })
      }
    }
    res.json({ ok: failed === 0, targets: targets.length, sent, failed, skippedDuplicate, skippedMissingEmail })
  }
  app.post('/api/admin/final-update-reminder/dispatch', authAdminDangerous, dispatchReminder({ purpose: PURPOSE, subject: SUBJECT, text: TEXT, html: HTML }))
  app.post('/api/admin/login-fix-reminder/dispatch', authAdminDangerous, dispatchReminder({ purpose: LOGIN_FIX_PURPOSE, subject: LOGIN_FIX_SUBJECT, text: LOGIN_FIX_TEXT, html: LOGIN_FIX_HTML }))
  app.post('/api/admin/move-email/dispatch', authAdminDangerous, dispatchReminder({ purpose: MOVE_PURPOSE, subject: MOVE_SUBJECT, text: MOVE_TEXT, html: MOVE_HTML, listTargets: () => store.listMoveEmailTargets(MOVE_PURPOSE, THANKYOU_ANNOUNCEMENT_CUTOFF_MS) }))
  app.get('/api/emergency-status', async (req, res) => {
    const state = await store.getEmergencyState()
    const preview = req.query?.preview === '1'
    const lastPost = state.enabled ? state.lastPost : preview ? await store.getLatestPublicPost() : null
    res.json({ emergency: state.enabled, preview, solutionFound: state.solutionFound, status: state.status, updatedAt: state.updatedAt, lastPost, support: 'https://ko-fi.com/the_coding_guy', fallback: 'https://orbkodolas.github.io/musbook/' })
  })
  app.get('/api/emergency-check', authMuse, async (req, res) => {
    const state = await store.getEmergencyState()
    if (!state.enabled) return res.json({ emergency: false, solutionFound: state.solutionFound, status: state.status, updatedAt: state.updatedAt })
    const claim = await store.claimEmergencyCheck(req.muse.id)
    if (!claim.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((claim.nextAllowedAt - Date.now()) / 1000))))
      return res.status(429).json({ error: 'Vészleállás alatt napi legfeljebb 3 állapotlekérdezés érhető el, 6 óránként egyszer.', code: 'emergency_check_limit', checksToday: claim.checksToday, nextAllowedAt: claim.nextAllowedAt })
    }
    return res.json({ emergency: true, solutionFound: state.solutionFound, status: state.status, updatedAt: state.updatedAt, lastPost: state.lastPost, checksToday: claim.checksToday, checksRemainingToday: Math.max(0, 3 - claim.checksToday), nextAllowedAt: claim.nextAllowedAt, support: 'https://ko-fi.com/the_coding_guy', fallback: 'https://orbkodolas.github.io/musbook/' })
  })
  app.post('/api/admin/emergency-mode', authAdminDangerous, async (req, res) => {
    const current = await store.getEmergencyState()
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : current.enabled
    await store.setEmergencyMode(enabled)
    const state = await store.getEmergencyState()
    res.json({ ok: true, emergency: state.enabled, solutionFound: state.solutionFound, status: state.status, updatedAt: state.updatedAt, lastPost: state.lastPost })
  })
}
