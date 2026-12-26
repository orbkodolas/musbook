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

test('forgot-password is closed identically for unknown, password and Google-only emails', async () => {
  const ctx = await start()
  try {
    await seedAccounts(ctx)
    const unknown = await ctx.post('/api/owner/forgot-password', { email: UNKNOWN_EMAIL })
    const googleOnly = await ctx.post('/api/owner/forgot-password', { email: GOOGLE_ONLY_EMAIL })
    const passwordUser = await ctx.post('/api/owner/forgot-password', { email: PASSWORD_USER.email })
    assert.equal(unknown.status, 410)
    assert.equal(unknown.body.code, 'google_only')
    assert.deepEqual(googleOnly, unknown)
    assert.deepEqual(passwordUser, unknown)
    assert.equal(ctx.sent.length, 0)
    for (const path of ['/api/owner/login', '/api/owner/reset-password', '/api/owner/verify-email', '/api/owner/resend-verification']) {
      const result = await ctx.post(path, { email: PASSWORD_USER.email, password: 'x', token: 'x' })
      assert.equal(result.status, 410, path)
      assert.equal(result.body.code, 'google_only', path)
    }
    assert.equal(ctx.sent.length, 0)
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

test('forgot-password closure does not reveal the account or send mail', async () => {
  const ctx = await start(async () => { throw new Error('smtp down') })
  try {
    await seedAccounts(ctx)
    const known = await ctx.post('/api/owner/forgot-password', { email: PASSWORD_USER.email })
    const unknown = await ctx.post('/api/owner/forgot-password', { email: UNKNOWN_EMAIL })
    assert.equal(known.status, 410)
    assert.deepEqual(known, unknown)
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

test('frontend has no password or email-availability surface', async () => {
  const startScreen = await readFile(new URL('../../src/components/StartScreen.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(startScreen, /email-available|authEmailStatus|authResetConditional|authVerifyConditional|handleForgotPassword|Sign in with password|Bejelentkezés jelszóval/)
  assert.match(startScreen, /Újraelfogadás/)
  assert.match(startScreen, /Accept and sign in/)
  const hu = await readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')
  const en = await readFile(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8')
  for (const key of ['authForgotPassword', 'authForgotNeedEmail', 'authResetConditional', 'authVerifyConditional']) {
    assert.doesNotMatch(hu, new RegExp(`${key}:`))
    assert.doesNotMatch(en, new RegExp(`${key}:`))
  }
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

test('Google registration and reacceptance panel replaces password panel', async () => {
  const app = await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8')
  const start = await readFile(new URL('../../src/components/StartScreen.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /AuthTokenPage|passwordToken|reset-password|verify-email/)
  assert.doesNotMatch(start, /PasswordStrengthMeter|Mentés és bejelentkezés|Save and sign in|authPanel === 'password'/)
  assert.match(start, /const \[authPanel, setAuthPanel\] = useState<null \| 'register'>\(null\)/)
  assert.match(start, /const switchAuthPanel = \(next: 'register'\) => \{ clearAuthFeedback\(\); clearPendingGoogle\(\); setAuthPanel\(next\) \}/)
  assert.match(start, /const closeAuthPanel = \(\) => \{ clearAuthFeedback\(\); clearPendingGoogle\(\); setAuthPanel\(null\) \}/)
  assert.match(start, /onClick=\{\(\) => \{ closeAuthPanel\(\); handleGoogleClick\('login'\) \}\}/)
  assert.match(start, /pendingGoogle\?\.existing \? \(isHu \? 'Újraelfogadás' : 'Accept again'\)/)
  assert.match(start, /adultDeclared: authAdultDeclared/)
  assert.match(start, /legalAccepted: authLegalAccepted/)
  assert.match(start, /Elfogadom és belépek/)
  assert.match(start, /Accept and sign in/)
})
