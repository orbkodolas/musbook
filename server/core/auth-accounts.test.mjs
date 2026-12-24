import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword, verifyPassword, validatePassword, parseBirthDate } from './password.mjs'

async function start() {
  const sent = []
  const store = createMemoryStore({ persistPath: `/tmp/musbook-auth-test-${Date.now()}-${Math.random()}.json` })
  const app = createMusbookApp(store, {
    isProd: true,
    authV2: true,
    mailer: async (mail) => { sent.push(mail) },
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
  return { store, sent, post, close: () => server.close() }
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

test('email registration, verification gate, login, reset', async () => {
  const { sent, post, close } = await start()
  try {
    assert.equal((await post('/api/owner/register', { ...REG, birthDate: '2015.01.01' })).status, 400)
    assert.equal((await post('/api/owner/register', { ...REG, legalAccepted: false })).status, 400)
    assert.equal((await post('/api/owner/register', { ...REG, username: 'musbook' })).status, 400)

    const reg = await post('/api/owner/register', REG)
    assert.equal(reg.status, 201)
    assert.equal(reg.body.emailVerificationRequired, true)
    assert.equal(sent.length, 1)
    assert.match(sent[0].subject, /Erősítsd meg/)
    const token = sent[0].text.match(/verify-email\/(mbv_[0-9a-f]+)/)[1]

    assert.equal((await post('/api/owner/register', REG)).status, 409) // duplicate email
    const early = await post('/api/owner/login', { email: REG.email, password: REG.password })
    assert.equal(early.status, 403)
    assert.equal(early.body.code, 'email_not_verified')

    const verified = await post('/api/owner/verify-email', { token })
    assert.equal(verified.status, 200)
    assert.ok(verified.body.ownerToken?.startsWith('mbo_'))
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

test('forgot-password and resend do not reveal unknown emails', async () => {
  const { sent, post, close } = await start()
  try {
    assert.equal((await post('/api/owner/forgot-password', { email: 'ismeretlen@example.com' })).status, 404)
    assert.equal((await post('/api/owner/resend-verification', { email: 'ismeretlen@example.com' })).status, 200)
    assert.equal(sent.length, 0)
  } finally {
    close()
  }
})
