import { sendMail } from '../../mailer.mjs'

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
const htmlFor = (text) => `<!doctype html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#05070d;color:#e5e7eb;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"><main style="max-width:560px;margin:0 auto;padding:28px 24px;background:#0e121d;line-height:1.65;font-size:15px">${text.split('\n\n').map((part) => `<p style="margin:0 0 16px">${part.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br>').replaceAll('https://musbook.vercel.app','<a href="https://musbook.vercel.app" style="color:#a78bfa">https://musbook.vercel.app</a>')}</p>`).join('')}</main></body></html>`
const HTML = htmlFor(TEXT)
const LOGIN_FIX_HTML = htmlFor(LOGIN_FIX_TEXT)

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
  const dispatchReminder = ({ purpose, subject, text, html }) => async (_req, res) => {
    const targets = await store.listFinalUpdateReminderTargets(purpose)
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
