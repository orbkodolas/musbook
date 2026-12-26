import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword, verifyPassword, validatePassword, parseBirthDate } from './password.mjs'
import { RULES_VERSION } from './rules.mjs'
import crypto from 'node:crypto'

async function start() {
  const sent = []
  const store = createMemoryStore({ persistPath: `/tmp/musbook-auth-test-${Date.now()}-${Math.random()}.json` })
  const app = createMusbookApp(store, {
    isProd: true,
    authV2: true,
    mailer: async (mail) => { sent.push(mail) },
    verifyGoogleToken: async (token) => token === 'google-token-new'
      ? { ok: true, email: 'uj@example.com', sub: 'google-sub-new', name: 'Uj Ember', givenName: 'Uj' }
      : token === 'google-token-noname'
        ? { ok: true, email: 'nevnelkul@example.com', sub: 'google-sub-noname', name: 'Nev Nelkul', givenName: 'Nev' }
        : { ok: false, error: 'Google hitelesítés sikertelen' },
  })
  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const post = async (path, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => ({})), setCookies: res.headers.getSetCookie?.() || [] }
  }
  return { store, sent, post, base, close: () => server.close() }
}

const REG = {
  fullName: 'Teszt Elek',
  email: 'elek@example.com',
  password: 'Jelszo1',
  username: 'elekember',
  birthDate: '1990.05.10',
  legalAccepted: true,
}

test('password hashing and panel validation rules', async () => {
  const hash = await hashPassword('Jelszo1')
  assert.ok(hash.startsWith('scrypt$'))
  assert.equal(await verifyPassword('Jelszo1', hash), true)
  assert.equal(await verifyPassword('rossz', hash), false)
  assert.equal(validatePassword('Jelszo1').ok, true) // 4 of 5, symbol is bonus
  assert.equal(validatePassword('jelszo').ok, false)
  assert.equal(validatePassword('Rovid1!'.slice(0, 5)).ok, false)
  assert.equal(parseBirthDate('2015.01.01').ok, false) // under 18
  assert.equal(parseBirthDate('1990.02.30').ok, false) // not a real date
  assert.equal(parseBirthDate('1990.05.10').birthDate, '1990-05-10')
})

test('email registration closed; legacy password account verification gate, login, reset', async () => {
  const { store, sent, post, close } = await start()
  try {
    const closed = await post('/api/owner/register', REG)
    assert.equal(closed.status, 410)
    assert.equal(closed.body.code, 'google_registration_only')
    assert.equal(await store.getOwnerAccountByEmail(REG.email), null)

    // Legacy account created before email registration closed.
    const owner = await store.createOwnerAccount({
      id: crypto.randomUUID(), email: REG.email, name: REG.fullName, givenName: 'Elek',
      username: REG.username, birthDate: '1990-05-10',
      passwordHash: await hashPassword(REG.password), googleSub: null,
      registrationMethod: 'email', emailVerifiedAt: null, legalVersion: RULES_VERSION,
    })
    const token = `mbv_${crypto.randomBytes(16).toString('hex')}`
    await store.createAuthToken({ id: crypto.randomUUID(), ownerId: owner.id, purpose: 'verify', token, expiresAt: Date.now() + 3600_000 })

    const early = await post('/api/owner/login', { email: REG.email, password: REG.password })
    assert.equal(early.status, 403)
    assert.equal(early.body.code, 'email_not_verified')

    const verified = await post('/api/owner/verify-email', { token })
    assert.equal(verified.status, 200)
    assert.equal(verified.body.ownerToken, undefined)
    assert.ok(verified.setCookies.some((c) => c.startsWith('__Host-musbook_owner=mbo_') && c.includes('HttpOnly')))
    assert.equal(verified.body.owner.username, 'elekember')
    assert.equal((await post('/api/owner/verify-email', { token })).status, 400) // one-time

    assert.equal((await post('/api/owner/login', { email: REG.email, password: 'rossz1A' })).status, 401)
    assert.equal((await post('/api/owner/login', { email: 'nincs@example.com', password: REG.password })).status, 401)
    const login = await post('/api/owner/login', { email: REG.email, password: REG.password })
    assert.equal(login.status, 200)
    assert.ok(login.body.invite?.code)

    await post('/api/owner/forgot-password', { email: REG.email })
    const resetMail = sent.at(-1)
    const resetToken = resetMail.text.match(/reset-password\/(mbr_[0-9a-f]+)/)[1]
    assert.equal((await post('/api/owner/reset-password', { token: resetToken, password: 'UjJelszo2' })).status, 200)
    assert.equal((await post('/api/owner/login', { email: REG.email, password: REG.password })).status, 401)
    assert.equal((await post('/api/owner/login', { email: REG.email, password: 'UjJelszo2' })).status, 200)
  } finally {
    close()
  }
})

test('google registration needs both ticks, stores no name, birth date or password', async () => {
  const { store, post, close } = await start()
  try {
    assert.equal((await post('/api/owner/google/register', { googleToken: 'google-token-new', legalAccepted: true })).status, 400)
    assert.equal((await post('/api/owner/google/register', { googleToken: 'google-token-new', adultDeclared: true })).status, 400)
    assert.equal(await store.getOwnerAccountByEmail('uj@example.com'), null)

    const before = Date.now()
    const reg = await post('/api/owner/google/register', {
      googleToken: 'google-token-new', username: 'ujember', adultDeclared: true, legalAccepted: true,
      fullName: 'Nem Taroljuk', birthDate: '1990.01.01', password: 'NemTaroljuk1',
    })
    assert.equal(reg.status, 200)
    assert.equal(reg.body.owner.username, 'ujember')
    assert.equal(reg.body.owner.adultDeclared, true)
    assert.equal(reg.body.owner.birthDatePromptRequired, false)
    assert.equal(reg.body.owner.birthDateMissing, false)

    const owner = await store.getOwnerAccountByEmail('uj@example.com')
    assert.equal(owner.name, null)
    assert.equal(owner.givenName, null)
    assert.equal(owner.birthDate, null)
    assert.equal(owner.passwordHash, null)
    assert.ok(owner.adultDeclaredAt >= before)
    assert.equal(owner.adultDeclaredVersion, RULES_VERSION)
    assert.equal(owner.legalVersion, RULES_VERSION)
    const logs = (await store.getBirthDateAcceptance(owner.id))
    assert.equal(logs, null)
    const legalLogs = await store.getLegalAcceptanceLogs(owner.id)
    assert.ok(legalLogs.some((l) => l.ownerId === owner.id && l.action === 'adult_declared' && l.version === RULES_VERSION && l.createdAt >= before))
    assert.ok(legalLogs.some((l) => l.ownerId === owner.id && l.action === 'legal_accepted' && l.version === RULES_VERSION))

    // Username is optional.
    const noUsername = await post('/api/owner/google/register', {
      googleToken: 'google-token-noname', adultDeclared: true, legalAccepted: true,
    })
    assert.equal(noUsername.status, 200)
    assert.equal(noUsername.body.owner.username, null)
    assert.equal((await store.getOwnerAccountByEmail('nevnelkul@example.com')).name, null)
  } finally {
    close()
  }
})

test('forgot-password and resend do not reveal unknown emails', async () => {
  const { sent, post, close } = await start()
  try {
    const forgot = await post('/api/owner/forgot-password', { email: 'ismeretlen@example.com' })
    assert.equal(forgot.status, 200)
    assert.equal(forgot.body.message, 'Jelszó visszaállításához szükséges link elküldve. Ha pár percen belül nem érkezik meg, ellenőrizd, helyesen írtad-e be a címedet, és nézd meg a spam mappát is.')
    assert.equal((await post('/api/owner/resend-verification', { email: 'ismeretlen@example.com' })).status, 200)
    assert.equal(sent.length, 0)
  } finally {
    close()
  }
})


test('birth date backfill prompt for every owner missing a birth date', async () => {
  const prevAdmins = process.env.MUSBOOK_ADMIN_EMAILS
  const prevAll = process.env.MUSBOOK_BIRTH_DATE_PROMPT_ALL
  process.env.MUSBOOK_ADMIN_EMAILS = 'admin@example.com'
  delete process.env.MUSBOOK_BIRTH_DATE_PROMPT_ALL
  const { store, post, base, close } = await start()
  try {
    const mkOwner = async (email) => {
      const owner = await store.createOwnerAccount({
        id: `owner-${email}`, email, name: 'Teszt Ember', givenName: 'Ember',
        username: null, birthDate: null, passwordHash: null, googleSub: null,
        registrationMethod: 'google', emailVerifiedAt: Date.now(), legalVersion: null,
      })
      const token = `mbo_test_${email}`
      await store.startOwnerSession(owner.id, token)
      return token
    }
    const adminToken = await mkOwner('admin@example.com')
    const memberToken = await mkOwner('member@example.com')
    // /api/owner/me exchanges the legacy header token for the session
    // cookie (rotating it); continue with the cookie like a browser.
    const cookieJar = new Map()
    const authHeaders = (token) => cookieJar.has(token)
      ? { cookie: cookieJar.get(token) }
      : { 'x-owner-token': token }
    const me = async (token) => {
      const res = await fetch(`${base}/api/owner/me`, { headers: authHeaders(token) })
      const pair = (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0])
        .find((c) => c.includes('musbook_owner=mbo_'))
      if (pair) cookieJar.set(token, pair)
      return res.json()
    }
    assert.equal((await me(adminToken)).owner.birthDatePromptRequired, true)
    assert.equal((await me(memberToken)).owner.birthDatePromptRequired, true)
    // Every affected owner can use the endpoint, acceptance + 18+ required
    assert.equal((await post('/api/owner/birth-date', { birthDate: '1990.05.10', accepted: false }, authHeaders(memberToken))).status, 400)
    assert.equal((await post('/api/owner/birth-date', { birthDate: '1990.05.10', accepted: true }, authHeaders(memberToken))).status, 200)
    assert.equal((await me(memberToken)).owner.birthDatePromptRequired, false)
    assert.equal((await post('/api/owner/birth-date', { birthDate: '1990.05.10', accepted: false }, authHeaders(adminToken))).status, 400)
    assert.equal((await post('/api/owner/birth-date', { birthDate: '2015.01.01', accepted: true }, authHeaders(adminToken))).status, 400)
    assert.equal((await post('/api/owner/birth-date', { birthDate: '1990.05.10', accepted: true }, authHeaders(adminToken))).status, 200)
    assert.equal((await me(adminToken)).owner.birthDatePromptRequired, false)
    assert.equal((await post('/api/owner/birth-date', { birthDate: '1991.01.01', accepted: true }, authHeaders(adminToken))).status, 409)
  } finally {
    close()
    if (prevAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
    else process.env.MUSBOOK_ADMIN_EMAILS = prevAdmins
    if (prevAll === undefined) delete process.env.MUSBOOK_BIRTH_DATE_PROMPT_ALL
    else process.env.MUSBOOK_BIRTH_DATE_PROMPT_ALL = prevAll
  }
})
