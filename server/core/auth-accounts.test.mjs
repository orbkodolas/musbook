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

test('email registration and every password entry point are closed', async () => {
  const { store, sent, post, close } = await start()
  try {
    const closed = await post('/api/owner/register', REG)
    assert.equal(closed.status, 410)
    assert.equal(closed.body.code, 'google_registration_only')
    assert.equal(await store.getOwnerAccountByEmail(REG.email), null)
    for (const [path, body] of [
      ['/api/owner/login', { email: REG.email, password: REG.password }],
      ['/api/owner/forgot-password', { email: REG.email }],
      ['/api/owner/reset-password', { token: 'mbr_old', password: 'UjJelszo2' }],
      ['/api/owner/verify-email', { token: 'mbv_old' }],
      ['/api/owner/resend-verification', { email: REG.email }],
    ]) {
      const result = await post(path, body)
      assert.equal(result.status, 410, path)
      assert.equal(result.body.code, 'google_only', path)
      assert.equal(result.setCookies.length, 0, path)
    }
    assert.equal(sent.length, 0)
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

test('forgot-password and resend are closed without revealing accounts', async () => {
  const { sent, post, close } = await start()
  try {
    for (const path of ['/api/owner/forgot-password', '/api/owner/resend-verification']) {
      const result = await post(path, { email: 'ismeretlen@example.com' })
      assert.equal(result.status, 410)
      assert.equal(result.body.code, 'google_only')
    }
    assert.equal(sent.length, 0)
  } finally {
    close()
  }
})


test('birth date campaign is closed and never prompts', async () => {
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
    assert.equal((await me(adminToken)).owner.birthDatePromptRequired, false)
    assert.equal((await me(memberToken)).owner.birthDatePromptRequired, false)
    assert.equal((await post('/api/owner/birth-date', { birthDate: '1990.05.10', accepted: true }, authHeaders(memberToken))).status, 410)
    assert.equal((await me(memberToken)).owner.birthDatePromptRequired, false)
  } finally {
    close()
    if (prevAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
    else process.env.MUSBOOK_ADMIN_EMAILS = prevAdmins
    if (prevAll === undefined) delete process.env.MUSBOOK_BIRTH_DATE_PROMPT_ALL
    else process.env.MUSBOOK_BIRTH_DATE_PROMPT_ALL = prevAll
  }
})
