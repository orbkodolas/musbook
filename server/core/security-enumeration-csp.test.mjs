import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword } from './password.mjs'
import { passwordResetMail, passwordSetupMail } from './mailer.mjs'

// Regression tests for the 2026-12-25 security hardening, part A:
// 1) Account enumeration via forgot-password / email-available /
//    duplicate registration must not reveal whether an email has an
//    account, nor whether that account is Google-only.
// 2) vercel.json must carry a full Content-Security-Policy for the
//    frontend (the API already sets its own in middleware.mjs).

const PASSWORD_USER = {
  fullName: 'Teszt Elek',
  email: 'elek@example.com',
  password: 'Jelszo1!',
  username: 'elekember',
  birthDate: '1990.05.10',
  legalAccepted: true,
}
const GOOGLE_ONLY_EMAIL = 'googleonly@example.com'
const UNKNOWN_EMAIL = 'ismeretlen@example.com'

async function start(mailer) {
  const sent = []
  const store = createMemoryStore({ persistPath: `/tmp/musbook-enumeration-test-${Date.now()}-${Math.random()}.json` })
  const app = createMusbookApp(store, {
    isProd: true,
    authV2: true,
    mailer: mailer || (async (mail) => { sent.push(mail) }),
  })
  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => ({})) }
  }
  const get = async (path) => {
    const res = await fetch(`${base}${path}`)
    return { status: res.status, body: await res.json().catch(() => ({})) }
  }
  return { store, sent, post, get, close: () => server.close() }
}

async function seedAccounts({ store }) {
  await store.createOwnerAccount({
    id: 'password-owner', email: PASSWORD_USER.email, name: PASSWORD_USER.fullName, givenName: 'Elek',
    username: PASSWORD_USER.username, birthDate: '1990-05-10',
    passwordHash: await hashPassword(PASSWORD_USER.password), googleSub: null,
    registrationMethod: 'email', emailVerifiedAt: Date.now(), legalVersion: null,
  })
  await store.createOwnerAccount({
    id: 'google-only-owner',
    email: GOOGLE_ONLY_EMAIL,
    name: 'Google Ember',
    givenName: 'Ember',
    username: 'googleember',
    birthDate: '1990-05-10',
    passwordHash: null,
    googleSub: 'google-sub-enumeration-test',
    registrationMethod: 'google',
    emailVerifiedAt: Date.now(),
    legalVersion: null,
  })
}

test('forgot-password answers identically for unknown, password and Google-only emails', async () => {
  const ctx = await start()
  try {
    await seedAccounts(ctx)
    const mailsBefore = ctx.sent.length

    const unknown = await ctx.post('/api/owner/forgot-password', { email: UNKNOWN_EMAIL })
    const googleOnly = await ctx.post('/api/owner/forgot-password', { email: GOOGLE_ONLY_EMAIL })
    const passwordUser = await ctx.post('/api/owner/forgot-password', { email: PASSWORD_USER.email })

    assert.equal(unknown.status, 200)
    assert.deepEqual(googleOnly, unknown)
    assert.deepEqual(passwordUser, unknown)
    // Neutral wording, no existence-confirming codes or errors.
    assert.equal(unknown.body.message, 'Jelszó visszaállításához szükséges link elküldve. Ha pár percen belül nem érkezik meg, ellenőrizd, helyesen írtad-e be a címedet, és nézd meg a spam mappát is.')
    assert.equal(unknown.body.code, undefined)
    assert.equal(unknown.body.error, undefined)

    // The mailbox owner learns the truth: the Google-only account
    // gets a password-setup letter, the password account a reset
    // letter. Unknown addresses get nothing.
    const resetMails = ctx.sent.slice(mailsBefore)
    assert.equal(resetMails.length, 2)
    assert.equal(resetMails[0].to, GOOGLE_ONLY_EMAIL)
    assert.equal(resetMails[0].subject, 'Musbook jelszó beállítása')
    assert.match(resetMails[0].text, /Google hitelesítéssel regisztráltál a Musbookra, és nem adtál meg jelszót\. Ha szeretnél beállítani jelszót a fiókodhoz, azt itt teheted meg: https:\/\/musbook\.vercel\.app\/reset-password\/mbr_/)
    assert.doesNotMatch(`${resetMails[0].subject} ${resetMails[0].text} ${resetMails[0].html}`, /This account|click here|Set your|All rights reserved/)
    assert.match(resetMails[0].html, /<html lang="hu">/)
    assert.match(resetMails[0].html, /Google hitelesítéssel regisztráltál a Musbookra, és nem adtál meg jelszót\. Ha szeretnél beállítani jelszót a fiókodhoz, azt az alábbi gombon teheted meg\./)
    assert.match(resetMails[0].html, /<a href="https:\/\/musbook\.vercel\.app\/reset-password\/mbr_[0-9a-f]+"[^>]*>Jelszó beállítása<\/a>/)
    assert.equal(resetMails[1].to, PASSWORD_USER.email)
    assert.equal(resetMails[1].subject, 'Musbook jelszó visszaállítása')
    assert.match(resetMails[1].html, /Új jelszó beállítása/)
    assert.doesNotMatch(`${resetMails[1].subject} ${resetMails[1].text} ${resetMails[1].html}`, /Reset your|Set a new password|All rights reserved/)
    assert.match(resetMails[1].text, /reset-password\/mbr_/)
    assert.doesNotMatch(resetMails[1].text, /Google hitelesítéssel/)

    // The setup token sets a first password exactly once, then
    // password login works for the formerly Google-only account.
    const setupToken = resetMails[0].text.match(/reset-password\/(mbr_[0-9a-f]+)/)[1]
    assert.equal((await ctx.post('/api/owner/reset-password', { token: setupToken, password: 'UjJelszo2' })).status, 200)
    assert.equal((await ctx.post('/api/owner/reset-password', { token: setupToken, password: 'MasikJelszo3' })).status, 400)
    assert.equal((await ctx.post('/api/owner/login', { email: GOOGLE_ONLY_EMAIL, password: 'UjJelszo2' })).status, 200)

    const englishMailsBefore = ctx.sent.length
    const englishUnknown = await ctx.post('/api/owner/forgot-password', { email: UNKNOWN_EMAIL, language: 'en' })
    const englishPassword = await ctx.post('/api/owner/forgot-password', { email: PASSWORD_USER.email, language: 'en-US' })
    assert.deepEqual(englishPassword, englishUnknown)
    const englishMails = ctx.sent.slice(englishMailsBefore)
    assert.equal(englishMails.length, 1)
    assert.equal(englishMails[0].subject, 'Reset your Musbook password')
    assert.match(englishMails[0].html, /<html lang="en">/)
    assert.match(englishMails[0].html, /Set a new password/)
    assert.match(englishMails[0].html, /All rights reserved/)
    assert.doesNotMatch(`${englishMails[0].subject} ${englishMails[0].text} ${englishMails[0].html}`, /Jelszó|Szia|Minden jog fenntartva|Ha a gomb/)
  } finally {
    ctx.close()
  }
})

test('password setup and reset mails use one consistent language', () => {
  const link = 'https://musbook.vercel.app/reset-password/example'
  const setupEn = passwordSetupMail({ name: 'Ember', link, language: 'en-GB' })
  assert.equal(setupEn.subject, 'Set your Musbook password')
  assert.match(setupEn.html, /<html lang="en">/)
  assert.match(setupEn.html, /You registered for Musbook using Google authentication and did not set a password\. If you would like to set a password for your account, you can do so with the button below\./)
  assert.match(setupEn.html, />Set password<\/a>/)
  assert.match(setupEn.html, /If the button does not work/)
  assert.doesNotMatch(`${setupEn.subject} ${setupEn.text} ${setupEn.html}`, /Google hitelesítéssel|Jelszó beállítása|Minden jog fenntartva|Ha a gomb/)

  const setupHu = passwordSetupMail({ name: 'Ember', link, language: 'hu-HU' })
  assert.equal(setupHu.subject, 'Musbook jelszó beállítása')
  assert.match(setupHu.html, /<html lang="hu">/)
  assert.match(setupHu.html, /Google hitelesítéssel regisztráltál a Musbookra, és nem adtál meg jelszót/)
  assert.match(setupHu.html, />Jelszó beállítása<\/a>/)
  assert.doesNotMatch(`${setupHu.subject} ${setupHu.text} ${setupHu.html}`, /You registered|Set password|All rights reserved|If the button/)

  const resetEn = passwordResetMail({ name: 'Ember', link, language: 'en' })
  assert.equal(resetEn.subject, 'Reset your Musbook password')
  assert.match(resetEn.html, />Set a new password<\/a>/)
  assert.doesNotMatch(`${resetEn.subject} ${resetEn.text} ${resetEn.html}`, /Jelszó|Szia|Minden jog fenntartva/)
})

test('forgot-password mail failure does not reveal the account either', async () => {
  const ctx = await start(async () => { throw new Error('smtp down') })
  try {
    await ctx.store.createOwnerAccount({
      id: 'mail-failure-owner',
      email: PASSWORD_USER.email,
      name: 'Teszt Elek',
      givenName: 'Elek',
      username: 'elekember',
      birthDate: '1990-05-10',
      passwordHash: await hashPassword(PASSWORD_USER.password),
      googleSub: null,
      registrationMethod: 'email',
      emailVerifiedAt: Date.now(),
      legalVersion: null,
    })
    const known = await ctx.post('/api/owner/forgot-password', { email: PASSWORD_USER.email })
    const unknown = await ctx.post('/api/owner/forgot-password', { email: UNKNOWN_EMAIL })
    assert.equal(known.status, 200)
    assert.deepEqual(known, unknown)
    // Same for a passwordless account whose setup letter fails.
    await ctx.store.createOwnerAccount({
      id: 'mail-failure-google-owner',
      email: GOOGLE_ONLY_EMAIL,
      name: 'Google Ember',
      givenName: 'Ember',
      username: 'googleember',
      birthDate: '1990-05-10',
      passwordHash: null,
      googleSub: 'google-sub-mail-failure',
      registrationMethod: 'google',
      emailVerifiedAt: Date.now(),
      legalVersion: null,
    })
    assert.deepEqual(await ctx.post('/api/owner/forgot-password', { email: GOOGLE_ONLY_EMAIL }), unknown)
  } finally {
    ctx.close()
  }
})

test('email-available is neutral: identical for unknown, registered and Google-only emails', async () => {
  const ctx = await start()
  try {
    await seedAccounts(ctx)
    const unknown = await ctx.get(`/api/email-available?email=${encodeURIComponent(UNKNOWN_EMAIL)}`)
    const registered = await ctx.get(`/api/email-available?email=${encodeURIComponent(PASSWORD_USER.email)}`)
    const googleOnly = await ctx.get(`/api/email-available?email=${encodeURIComponent(GOOGLE_ONLY_EMAIL)}`)
    assert.deepEqual(registered, unknown)
    assert.deepEqual(googleOnly, unknown)
    assert.deepEqual(unknown.body, { valid: true })
    assert.equal('available' in unknown.body, false)

    // Format feedback about the caller's own input is not enumeration.
    const malformed = await ctx.get('/api/email-available?email=nem-email')
    assert.equal(malformed.body.valid, false)
  } finally {
    ctx.close()
  }
})

test('closed email registration answers identically, never an email-taken reveal', async () => {
  const ctx = await start()
  try {
    await seedAccounts(ctx)
    for (const email of [PASSWORD_USER.email, GOOGLE_ONLY_EMAIL]) {
      const duplicate = await ctx.post('/api/owner/register', {
        ...PASSWORD_USER,
        email,
        username: 'masikember',
      })
      assert.equal(duplicate.status, 410)
      assert.equal(duplicate.body.code, 'google_registration_only')
      assert.doesNotMatch(duplicate.body.error, /már regisztrálva|már foglalt|email_taken/)
    }
  } finally {
    ctx.close()
  }
})

test('frontend no longer probes email availability and uses neutral HU/EN reset texts', async () => {
  const startScreen = await readFile(new URL('../../src/components/StartScreen.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(startScreen, /email-available/)
  assert.doesNotMatch(startScreen, /authEmailStatus/)
  assert.doesNotMatch(startScreen, /már regisztrálva van/)
  assert.doesNotMatch(startScreen, /jelszavas Musbook fiók|Google-lel regisztráltál/)
  assert.match(startScreen, /authResetConditional/)
  assert.match(startScreen, /authVerifyConditional/)

  const hu = await readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')
  const en = await readFile(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8')
  for (const key of ['authForgotPassword', 'authForgotNeedEmail', 'authResetConditional', 'authVerifyConditional']) {
    assert.match(hu, new RegExp(`${key}:`))
    assert.match(en, new RegExp(`${key}:`))
  }
  assert.match(hu, /authResetConditional: 'Jelszó visszaállításához szükséges link elküldve a\(z\) \{\{email\}\} címre\. Ha pár percen belül nem érkezik meg, ellenőrizd, helyesen írtad-e be a címedet, és nézd meg a spam mappát is\.'/)
  assert.match(en, /authResetConditional: 'The link needed to reset your password has been sent to \{\{email\}\}\. If it does not arrive within a few minutes, check that you entered your address correctly and look in your spam folder\.'/)
})

function parseCsp(value) {
  const directives = new Map()
  for (const part of value.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean)
    if (name) directives.set(name, sources)
  }
  return directives
}

test('vercel.json carries a full CSP matched to what the frontend actually loads', async () => {
  const vercel = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'))
  const pageBlock = vercel.headers.find((block) => block.source.includes('(?!api/'))
  assert.ok(pageBlock, 'page header block exists')
  // The Firebase service worker is excluded from the page CSP and
  // gets its own block below: it is the only context that may load
  // scripts from www.gstatic.com.
  assert.match(pageBlock.source, /firebase-messaging-sw/)
  const cspHeader = pageBlock.headers.find((header) => header.key === 'Content-Security-Policy')
  assert.ok(cspHeader, 'frontend CSP header exists')
  const csp = parseCsp(cspHeader.value)

  assert.deepEqual(csp.get('default-src'), ["'self'"])
  assert.deepEqual(csp.get('object-src'), ["'none'"])
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"])
  assert.deepEqual(csp.get('base-uri'), ["'self'"])
  assert.deepEqual(csp.get('form-action'), ["'self'"])
  assert.deepEqual(csp.get('manifest-src'), ["'self'"])

  // Google Identity Services (@react-oauth/google) loads its client
  // from accounts.google.com. www.gstatic.com is deliberately not
  // allowed on the page: only the Firebase messaging service worker
  // importScripts() from there, under its own CSP block.
  // No 'unsafe-inline'/'unsafe-eval': the only inline script in
  // index.html is an application/ld+json data block, which is not
  // executable and is not blocked by script-src.
  assert.deepEqual(csp.get('script-src'), ["'self'", 'https://accounts.google.com'])
  assert.deepEqual(csp.get('frame-src'), ['https://accounts.google.com'])

  // 'unsafe-inline' styles are required: React style={{}} attributes
  // and GSAP write inline styles across the UI, index.html has an
  // inline <style> for the pre-CSS background, and Google Identity
  // Services injects a style element. The Google Fonts stylesheet is
  // @import-ed from src/index.css; font files come from gstatic.
  assert.ok(csp.get('style-src').includes("'unsafe-inline'"))
  assert.ok(csp.get('style-src').includes('https://fonts.googleapis.com'))
  assert.ok(csp.get('style-src').includes('https://accounts.google.com'))
  assert.deepEqual(csp.get('font-src'), ["'self'", 'https://fonts.gstatic.com'])

  // Images: external https URLs, data: artwork, blob: object URLs
  // from fetched previews. Media: presigned https story videos and
  // blob: object URLs.
  for (const source of ["'self'", 'https:', 'data:', 'blob:']) {
    assert.ok(csp.get('img-src').includes(source), `img-src ${source}`)
  }
  for (const source of ["'self'", 'https:', 'blob:']) {
    assert.ok(csp.get('media-src').includes(source), `media-src ${source}`)
  }

  // Firebase Cloud Messaging web SDK endpoints, verified against the
  // installed @firebase/messaging and @firebase/installations
  // bundles; accounts.google.com for Google sign-in. Everything else
  // the app fetches is same-origin /api.
  for (const source of [
    "'self'",
    'https://accounts.google.com',
    'https://fcmregistrations.googleapis.com',
    'https://firebaseinstallations.googleapis.com',
  ]) {
    assert.ok(csp.get('connect-src').includes(source), `connect-src ${source}`)
  }
  assert.ok(!csp.get('connect-src').includes('https:'), 'connect-src must not be wide open')

  assert.deepEqual(csp.get('worker-src'), ["'self'", 'blob:'])
  assert.ok(csp.has('upgrade-insecure-requests'))

  const swBlock = vercel.headers.find((block) => block.source === '/firebase-messaging-sw.js')
  assert.ok(swBlock, 'service worker header block exists')
  const swCsp = parseCsp(swBlock.headers.find((header) => header.key === 'Content-Security-Policy').value)
  assert.deepEqual(swCsp.get('default-src'), ["'self'"])
  assert.deepEqual(swCsp.get('script-src'), ["'self'", 'https://www.gstatic.com'])
  assert.deepEqual(swCsp.get('object-src'), ["'none'"])
})

test('CSP allowances stay tied to real frontend loads', async () => {
  const indexHtml = await readFile(new URL('../../index.html', import.meta.url), 'utf8')
  // The ld+json data block is why script-src needs no 'unsafe-inline'.
  assert.match(indexHtml, /<script type="application\/ld\+json">/)
  assert.doesNotMatch(indexHtml, /<script(?![^>]*type="application\/ld\+json")(?![^>]*src=)[^>]*>/)

  const indexCss = await readFile(new URL('../../src/index.css', import.meta.url), 'utf8')
  assert.match(indexCss, /fonts\.googleapis\.com/)

  const serviceWorker = await readFile(new URL('../../public/firebase-messaging-sw.js', import.meta.url), 'utf8')
  assert.match(serviceWorker, /importScripts\('https:\/\/www\.gstatic\.com\/firebasejs\//)
})

test('password link opens login-screen panel with save and sign in button', async () => {
  const { readFile } = await import('node:fs/promises')
  const app = await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8')
  const start = await readFile(new URL('../../src/components/StartScreen.tsx', import.meta.url), 'utf8')
  assert.match(app, /passwordToken=\{passwordToken\}/)
  assert.match(start, /passwordToken \? 'password' : null/)
  assert.match(start, /Mentés és bejelentkezés/)
  assert.match(start, /Save and sign in/)
  assert.match(start, /yPercent: 105/)
  assert.match(start, /authPanel === 'password' \? 'h-auto max-h-\[100dvh\]'/)
  assert.match(start, /Jelszópanel bezárása/)
  assert.match(start, /Close password panel/)
  assert.match(start, /onPointerDown=\{authPanel === 'password' \? undefined : onPanelPointerDown\}/)
  assert.match(start, /if \(authPanel !== 'password'\) closeAuthPanel\(\)/)
  assert.doesNotMatch(start, /Musbook megnyitása/)
  assert.match(start, /function PasswordStrengthMeter/)
  assert.match(start, /<PasswordStrengthMeter password=\{newPassword\} strength=\{newPasswordStrength\} valid=\{newPasswordValid\} visible=\{newPasswordFocused \|\| newPassword\.length > 0\} isHu=\{isHu\} \/>/)
  assert.match(start, /label: isHu \? 'szimbólum' : 'symbol'/)
  assert.doesNotMatch(start, /szám, jel\./)
  // Regression: saving the password (or closing the panel, or signing
  // in from it) must clear App's reset-token pathname state via
  // navigateTo('/'); replaceState alone left a successful login
  // stuck on the login panel with no error.
  assert.match(start, /navigateTo\('\/'\)\n      if \(panel\) gsap\.to\(panel, \{ y: panel\.offsetHeight/)
  assert.match(start, /else navigateTo\('\/'\)/)
  assert.match(start, /onComplete: \(\) => \{ setAuthPanel\(null\); navigateTo\('\/'\) \}/)
  // Same pattern on the verify-email branch: a successful verification
  // creates a session, so it must also clear the token pathname state
  // instead of leaving the AuthTokenPage mounted until manual navigation.
  assert.match(app, /onLoginResult=\{\(data\) => \{ applyOwnerLoginResult\(data\); navigateTo\('\/'\) \}\}/)
  // Regression: after Google authentication the registration panel
  // must not show another "Continue with Google" button, and a stale
  // Google popup error must not survive a panel switch into the
  // registration panel as if registration itself were broken.
  assert.match(start, /const switchAuthPanel = \(next: 'register' \| 'legacy'\) => \{ clearAuthFeedback\(\); clearPendingGoogle\(\); setAuthPanel\(next\) \}/)
  assert.match(start, /const closeAuthPanel = \(\) => \{ clearAuthFeedback\(\); clearPendingGoogle\(\); setAuthPanel\(null\) \}/)
  assert.match(start, /onClick=\{\(\) => \{ closeAuthPanel\(\); handleGoogleClick\('login'\) \}\}/)
  assert.match(start, /\{authPanel === 'register' && !pendingGoogle && \(<>/)
  assert.match(start, /adultDeclared: authAdultDeclared/)
  // Existing password accounts must not be locked out by the
  // Google-only start screen: a discreet legacy path stays.
  assert.match(start, /Régi jelszavas fiókod van\?/)
  assert.match(start, /authPanel === 'legacy' \? 'login' : authPanel/)
  assert.match(start, /Elfelejtettem a jelszavam/)
  assert.doesNotMatch(start, /Folytatás Facebookkal/)
  assert.match(start, /Folytatás Google-fiókkal/)
  assert.match(start, /Continue with Google/)
  assert.doesNotMatch(start, /Folytatás Google-lel/)
  // Closing the Google window without signing in is a deliberate
  // step back, not an error: popup_closed stays silent, only real
  // technical failures show a message.
  const session = await readFile(new URL('../../src/hooks/useOwnerSession.ts', import.meta.url), 'utf8')
  assert.match(session, /if \(err\?\.type === 'popup_closed'\) return/)
  assert.match(session, /popup_failed_to_open/)
})

