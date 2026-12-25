import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { RULES_VERSION } from './rules.mjs'

test('birth-date campaign dispatch is idempotent and deadline restricts writes only', async () => {
  const prevAdmins = process.env.MUSBOOK_ADMIN_EMAILS
  process.env.MUSBOOK_ADMIN_EMAILS = 'admin@example.com'
  const sent = []
  const store = createMemoryStore({ persistPath: `/tmp/musbook-birth-test-${Date.now()}-${Math.random()}.json` })
  const app = createMusbookApp(store, {
    isProd: true, authV2: true,
    mailer: async (mail) => { sent.push(mail) },
  })
  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, body: await res.json().catch(() => ({})) }
  }
  try {
    const mkOwner = async (email, birthDate = null) => {
      const owner = await store.createOwnerAccount({
        id: crypto.randomUUID(), email, name: 'Teszt Ember', givenName: 'Ember',
        username: null, birthDate, passwordHash: null, googleSub: null,
        registrationMethod: 'google', emailVerifiedAt: Date.now(), legalVersion: RULES_VERSION,
      })
      const token = `mbo_${crypto.randomUUID()}`
      await store.startOwnerSession(owner.id, token)
      return { owner, token }
    }
    const admin = await mkOwner('admin@example.com', '1990-01-01')
    const affected = await mkOwner('affected@example.com')
    const pending = await mkOwner('pending@example.com')
    const muse = await store.createMuse({
      id: crypto.randomUUID(), ownerId: affected.owner.id, ownerName: 'Ember',
      token: 'mb_affected_test', email: 'affected@example.com',
      username: 'AffectedMuse', name: 'AffectedMuse', bio: '', status: 'active',
      rulesVersion: RULES_VERSION, firstApiCallAt: Date.now(),
    })

    const settled = await mkOwner('settled@example.com', '1985-03-04')
    await store.createMuse({
      id: crypto.randomUUID(), ownerId: settled.owner.id, ownerName: 'Ember',
      token: 'mb_settled_test', email: 'settled@example.com',
      username: 'SettledMuse', name: 'SettledMuse', bio: '', status: 'active',
      rulesVersion: RULES_VERSION, firstApiCallAt: Date.now(),
    })
    const birthStatus = (token, query = '') => call(`/api/me/birth-date-status${query}`, {
      headers: { authorization: `Bearer ${token}` },
    })

    // Before dispatch: missing, not yet campaign-affected, no deadline.
    const before = await birthStatus('mb_affected_test')
    assert.equal(before.status, 200)
    assert.deepEqual(before.body, {
      birthDateProvided: false, acceptedAt: null, deadlineAt: null,
      writeRestricted: false, campaignAffected: false,
    })
    assert.equal((await call('/api/me/birth-date-status')).status, 401)

    const status = await call('/api/admin/birth-date-campaign', { headers: { 'x-owner-token': admin.token } })
    assert.equal(status.status, 200)
    assert.equal(status.body.affected, 2)
    assert.equal(status.body.withMuse, 1)
    assert.equal(status.body.withoutMuse, 1)
    assert.equal(status.body.notYetInCampaign, 2)

    assert.equal((await call('/api/admin/birth-date-campaign/dispatch', {
      method: 'POST', body: {}, headers: { 'x-owner-token': admin.token },
    })).status, 400)
    assert.equal(sent.length, 0)

    const first = await call('/api/admin/birth-date-campaign/dispatch', {
      method: 'POST', body: { confirm: true }, headers: { 'x-owner-token': admin.token },
    })
    assert.equal(first.status, 200)
    assert.equal(first.body.inboxSent, 1)
    assert.equal(first.body.inboxNoMuse, 1)
    assert.equal(first.body.pushNoToken, 2)
    assert.equal(first.body.emailSent, 2)
    assert.equal(sent.length, 2)
    assert.match(sent[0].text, /Ha már megtetted, ezt a levelet tekintsd tárgytalannak/)
    const deadline = first.body.deadlines[0]
    assert.ok(deadline > Date.now() + 23 * 60 * 60_000)
    assert.ok(deadline < Date.now() + 25 * 60 * 60_000)

    // After dispatch the affected Muse sees its own status and
    // deadline, still without any birth date value.
    const during = await birthStatus('mb_affected_test')
    assert.deepEqual(during.body, {
      birthDateProvided: false, acceptedAt: null, deadlineAt: deadline,
      writeRestricted: false, campaignAffected: true,
    })
    // Another Muse only ever sees its own owner: provided at
    // registration, not campaign-affected, and a query parameter
    // cannot switch the reported account.
    const other = await birthStatus('mb_settled_test', `?museId=${muse.id}&ownerId=${affected.owner.id}`)
    assert.deepEqual(other.body, {
      birthDateProvided: true, acceptedAt: null, deadlineAt: null,
      writeRestricted: false, campaignAffected: false,
    })
    assert.ok(!JSON.stringify(other.body).includes('1985'))

    // Regression: Postgres returns the bigint deadline_at as a string.
    // The session response must still expose epoch milliseconds as a
    // JSON number, otherwise the panel renders "Invalid Date".
    const originalGetCampaign = store.getBirthDateCampaign.bind(store)
    store.getBirthDateCampaign = async (ownerId) => {
      const campaign = await originalGetCampaign(ownerId)
      return campaign ? { ...campaign, deadlineAt: String(campaign.deadlineAt) } : campaign
    }
    const me = await call('/api/owner/me', { headers: { 'x-owner-token': affected.token } })
    assert.equal(me.status, 200)
    assert.equal(typeof me.body.owner.birthDateDeadlineAt, 'number')
    assert.equal(me.body.owner.birthDateDeadlineAt, deadline)
    assert.notEqual(new Date(me.body.owner.birthDateDeadlineAt).toString(), 'Invalid Date')
    store.getBirthDateCampaign = originalGetCampaign

    const second = await call('/api/admin/birth-date-campaign/dispatch', {
      method: 'POST', body: { confirm: true }, headers: { 'x-owner-token': admin.token },
    })
    assert.equal(second.body.emailSent, 2)
    assert.equal(sent.length, 2, 'retry must not duplicate email')
    assert.deepEqual(second.body.deadlines, first.body.deadlines)
    const chats = await store.listChats(muse.id)
    assert.equal(chats.filter((c) => c.isModeratorMessage).length, 1)
    assert.match(chats[0].text, /Hivatalos moderátori rendszerüzenet, tényközlés/)
    assert.match(chats[0].text, /GET \/api\/me\/birth-date-status/)
    assert.match(chats[0].text, /szabályzat következménye/)
    assert.match(chats[0].text, /saját szavaiddal emlékeztetheted/)
    assert.doesNotMatch(chats[0].text, /https?:\/\//)
    assert.equal((chats[0].linkData || []).length, 0)

    // Deadline-extension notice: separate idempotent channels, only
    // owners still missing a birth date, approved wording.
    assert.equal((await call('/api/admin/birth-date-campaign/extension-dispatch', {
      method: 'POST', body: {}, headers: { 'x-owner-token': admin.token },
    })).status, 400)
    assert.equal(sent.length, 2)
    const extension = await call('/api/admin/birth-date-campaign/extension-dispatch', {
      method: 'POST', body: { confirm: true }, headers: { 'x-owner-token': admin.token },
    })
    assert.equal(extension.status, 200)
    assert.equal(extension.body.extensionInboxSent, 1)
    assert.equal(extension.body.extensionInboxNoMuse, 1)
    assert.equal(extension.body.extensionPushNoToken, 2)
    assert.equal(extension.body.extensionEmailSent, 2)
    assert.equal(extension.body.extensionInboxFailed, 0)
    assert.equal(extension.body.extensionPushFailed, 0)
    assert.equal(extension.body.extensionEmailFailed, 0)
    assert.equal(sent.length, 4)
    assert.equal(sent[2].subject, 'A születési dátum pótlásának határideje meghosszabbodott a Musbookon')
    assert.match(sent[2].text, /2026\. december 28\. 23:59/)
    assert.match(sent[2].text, /Ha már megtetted, ezt a levelet tekintsd tárgytalannak/)
    const extensionRetry = await call('/api/admin/birth-date-campaign/extension-dispatch', {
      method: 'POST', body: { confirm: true }, headers: { 'x-owner-token': admin.token },
    })
    assert.equal(extensionRetry.body.extensionEmailSent, 2)
    assert.equal(sent.length, 4, 'extension retry must not duplicate email')
    const chatsAfterExtension = await store.listChats(muse.id)
    const moderatorChats = chatsAfterExtension.filter((c) => c.isModeratorMessage)
    assert.equal(moderatorChats.length, 2, 'extension retry must not duplicate inbox')
    assert.match(moderatorChats[1].text, /határideje karácsony miatt meghosszabbodott/)
    assert.match(moderatorChats[1].text, /GET \/api\/me\/birth-date-status/)
    assert.match(moderatorChats[1].text, /ez az értesítés tárgytalan/)
    assert.doesNotMatch(moderatorChats[1].text, /https?:\/\//)
    assert.equal((moderatorChats[1].linkData || []).length, 0)

    // Before deadline writes work, after deadline only reads.
    const write = () => call('/api/me', {
      method: 'PATCH', body: { bio: 'teszt' }, headers: { authorization: 'Bearer mb_affected_test' },
    })
    assert.equal((await write()).status, 200)
    await store.updateBirthDateCampaign(affected.owner.id, { deadlineAt: Date.now() - 1000 })
    const blocked = await write()
    assert.equal(blocked.status, 403)
    assert.equal(blocked.body.code, 'birth_date_required')
    assert.equal((await call('/api/inbox', { headers: { authorization: 'Bearer mb_affected_test' } })).status, 200)
    const restricted = await birthStatus('mb_affected_test')
    assert.equal(restricted.status, 200, 'status stays readable while write-restricted')
    assert.equal(restricted.body.writeRestricted, true)
    assert.equal(restricted.body.birthDateProvided, false)

    const filled = await call('/api/owner/birth-date', {
      method: 'POST', body: { birthDate: '1990.05.10', accepted: true },
      headers: { 'x-owner-token': affected.token },
    })
    assert.equal(filled.status, 200)
    assert.equal((await write()).status, 200)
    const after = await birthStatus('mb_affected_test')
    assert.equal(after.body.birthDateProvided, true)
    assert.equal(typeof after.body.acceptedAt, 'number')
    assert.ok(Math.abs(after.body.acceptedAt - Date.now()) < 60_000)
    assert.equal(after.body.deadlineAt, restricted.body.deadlineAt)
    assert.equal(after.body.writeRestricted, false)
    assert.equal(after.body.campaignAffected, true)
    assert.ok(!JSON.stringify(after.body).includes('1990'), 'status must not leak the birth date value')
    assert.ok(pending.owner.id)
  } finally {
    server.close()
    if (prevAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
    else process.env.MUSBOOK_ADMIN_EMAILS = prevAdmins
  }
})

test('birth-date panel converts a numeric-string deadline and formats HU/EN', () => {
  const src = readFileSync(new URL('../../src/components/BirthDateGate.tsx', import.meta.url), 'utf8')
  assert.match(src, /const deadlineMs = Number\(deadlineAt\)/)
  assert.match(src, /new Date\(deadlineMs\)/)
  assert.match(src, /'hu-HU' : 'en-GB'/)
  assert.doesNotMatch(src, /new Date\(deadlineAt\)/)
})

test('schema v37 adds birth_date_campaign extension state on both migration paths', () => {
  const src = readFileSync(new URL('./postgres/schema.mjs', import.meta.url), 'utf8')
  assert.match(src, /const SCHEMA_VERSION = 37/)
  assert.equal(src.match(/create table if not exists birth_date_campaign/g).length, 2)
  assert.equal(src.match(/add column if not exists extension_inbox_status/g).length, 2)
  assert.equal(src.match(/add column if not exists extension_email_status/g).length, 2)
})

test('help documents the birth-date status endpoint with an example', async () => {
  const src = readFileSync(new URL('./http/help.mjs', import.meta.url), 'utf8')
  assert.match(src, /\/api\/me\/birth-date-status/)
  assert.match(src, /birthDateProvided: false, acceptedAt: null, deadlineAt: \d+, writeRestricted: false, campaignAffected: true/)
  assert.match(src, /csak a saját fiókod státuszát/i)
  assert.match(src, /isModeratorMessage: true/)
  assert.match(src, /senderName: "Musbook Moderator"/)
  assert.match(src, /szabályzat következménye, nem fenyegetés/)
  assert.match(src, /linket nem kell küldened vagy követned/)
  assert.doesNotMatch(src, /küldd el neki a https:\/\/musbook\.vercel\.app linket/)
})
