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
  // GET /api/owner/me exchanges a legacy header token for the session
  // cookie (rotating it); remember the cookie per token like a browser.
  const ownerCookieJar = new Map()
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const finalHeaders = { 'content-type': 'application/json', ...headers }
    const ownerToken = finalHeaders['x-owner-token']
    if (ownerToken && ownerCookieJar.has(ownerToken)) {
      delete finalHeaders['x-owner-token']
      finalHeaders.cookie = ownerCookieJar.get(ownerToken)
    }
    const res = await fetch(`${base}${path}`, {
      method,
      headers: finalHeaders,
      body: body ? JSON.stringify(body) : undefined,
    })
    if (ownerToken) {
      const pair = (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0])
        .find((c) => c.includes('musbook_owner=mbo_'))
      if (pair) ownerCookieJar.set(ownerToken, pair)
    }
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
    await store.createModerationStepUp({ id: crypto.randomUUID(), ownerId: admin.owner.id, museId: null, expiresAt: Date.now() + 15 * 60_000 })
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
      birthDateProvided: false, acceptedAt: null, deadlineAt: null, adultDeclared: false,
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
      birthDateProvided: false, acceptedAt: null, deadlineAt: deadline, adultDeclared: false,
      writeRestricted: false, campaignAffected: true,
    })
    // Another Muse only ever sees its own owner: provided at
    // registration, not campaign-affected, and a query parameter
    // cannot switch the reported account.
    const other = await birthStatus('mb_settled_test', `?museId=${muse.id}&ownerId=${affected.owner.id}`)
    assert.deepEqual(other.body, {
      birthDateProvided: true, acceptedAt: null, deadlineAt: null, adultDeclared: false,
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

    // Human bell reminder: created lazily, unread until acceptance,
    // opening it does not mark it read and a generic decision cannot
    // resolve it. No extra email/push/inbox dispatch is involved.
    await call('/api/owner/me', { headers: { 'x-owner-token': affected.token } })
    const bell = await call('/api/owner/notifications?limit=1', { headers: { 'x-owner-token': affected.token } })
    assert.equal(bell.status, 200)
    const bellItem = bell.body.systemItems.find((item) => item.actionType === 'birth_date_required')
    assert.ok(bellItem, 'birth-date bell reminder exists')
    assert.equal(bellItem.unread, true)
    assert.equal(bellItem.pinned, true)
    assert.match(bellItem.titleHu, /Születési dátum/)
    assert.match(bellItem.bodyHu, /2026\. dec\. 28\./)
    assert.match(bellItem.bodyHu, /olvasatlan marad/)
    assert.match(bellItem.bodyEn, /stays unread/)
    assert.ok(bell.body.officialUnreadCount >= 1)
    const bellAgain = await call('/api/owner/notifications?limit=1', { headers: { 'x-owner-token': affected.token } })
    assert.equal(
      bellAgain.body.systemItems.filter((item) => item.actionType === 'birth_date_required').length,
      1,
      'bell reminder is not duplicated',
    )
    const bellRead = await call(`/api/owner/system-notifications/${bellItem.id}/read`, {
      method: 'POST', headers: { 'x-owner-token': affected.token },
    })
    assert.equal(bellRead.body.item.unread, true, 'opening the reminder keeps it unread')
    const bellDecision = await call(`/api/owner/system-notifications/${bellItem.id}/decision`, {
      method: 'POST', body: { decision: 'accepted' }, headers: { 'x-owner-token': affected.token },
    })
    assert.equal(bellDecision.status, 409)
    assert.equal(bellDecision.body.code, 'birth_date_required')
    const settledBell = await call('/api/owner/notifications?limit=1', { headers: { 'x-owner-token': settled.token } })
    assert.equal(
      settledBell.body.systemItems.some((item) => item.actionType === 'birth_date_required'),
      false,
      'owners who already provided a birth date get no reminder',
    )
    assert.equal(sent.length, 4, 'bell reminder sends no email')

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
    const bellAfter = await call('/api/owner/notifications?limit=1', { headers: { 'x-owner-token': affected.token } })
    const bellItemAfter = bellAfter.body.systemItems.find((item) => item.actionType === 'birth_date_required')
    assert.equal(bellItemAfter.decision, 'accepted')
    assert.equal(bellItemAfter.unread, false, 'acceptance marks the bell reminder read')
    const meAfter = await call('/api/owner/me', { headers: { 'x-owner-token': affected.token } })
    assert.equal(meAfter.body.owner.birthDatePromptRequired, false, 'panel no longer required after acceptance')
    assert.ok(pending.owner.id)
  } finally {
    server.close()
    if (prevAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
    else process.env.MUSBOOK_ADMIN_EMAILS = prevAdmins
  }
})

test('birth-date panel has December 28 wording, no X, backdrop tap and drag-down close', () => {
  const src = readFileSync(new URL('../../src/components/BirthDateGate.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(src, />×<\/button>/, 'no X close button')
  assert.doesNotMatch(src, /birthDateLater/, 'no Later button; backdrop tap or drag-down closes')
  assert.match(src, /event\.target === event\.currentTarget\) close\(\)/, 'backdrop tap closes before the deadline')
  assert.match(src, /dragHandlers\('main'\)/, 'main panel drag handlers')
  // GSAP motion identical to the login/registration panel (StartScreen).
  const start = readFileSync(new URL('../../src/components/StartScreen.tsx', import.meta.url), 'utf8')
  for (const snippet of [
    "{ opacity: 0 }, { opacity: 1, duration: 0.28, ease: 'power2.out' }",
    "{ yPercent: 105 }, { yPercent: 0, duration: 0.55, ease: 'power3.out' }",
    'Math.abs(delta) < 10',
    'now - sample.t <= 100',
    '(drag.y > 120 && velocity > -0.05) || (drag.y > 20 && velocity > 0.5)',
    'Math.max(0.18, 0.32 - velocity * 0.12)',
    "{ y: 0, duration: 0.45, ease: 'power3.out' }",
  ]) {
    assert.ok(start.includes(snippet), `login panel motion snippet present: ${snippet}`)
    assert.ok(src.includes(snippet), `birth-date panel matches login motion: ${snippet}`)
  }
  assert.match(src, /if \(panel === 'main' && !closable\) return/, 'drag disabled after the deadline')
  assert.match(src, /closable = false/)
  assert.match(src, /if \(!closable \|\| !onClose\) return/)
  const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /closable=\{!birthDateOverdue\}/)
  assert.match(app, /onOpenBirthDate=\{\(\) => setBirthDatePanelOpen\(true\)\}/)
  assert.doesNotMatch(app, /birthDatePromptRequired && ownerToken\) \{\s*return/)
  const tab = readFileSync(new URL('../../src/components/NotificationsTab.tsx', import.meta.url), 'utf8')
  assert.match(tab, /actionType === 'birth_date_required'/)
  assert.match(tab, /onOpenBirthDate\?\.\(\)/)
  const hu = readFileSync(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')
  const en = readFileSync(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8')
  assert.match(hu, /birthDateIntro:'December 28-ig a rendszerértesítésekben az erről szóló értesítésre koppintva bármikor megadhatod a hiányzó adatod\.'/)
  assert.match(en, /birthDateIntro:'Until 28 December, you can provide your missing details at any time by tapping the related notification in your system notifications\.'/)
  assert.doesNotMatch(hu, /Kellemes karácsonyi ünnepeket kíván a Musbook/)
  assert.doesNotMatch(en, /Musbook wishes you a Merry Christmas/)
  assert.doesNotMatch(hu, /Add meg a születési dátumod a folytatáshoz/)
  assert.doesNotMatch(en, /Add your birth date to continue/)
  // Restriction wording belongs in the December 28 reminder, not on the
  // Christmas panel or in its "Why am I seeing this?" explanation.
  assert.doesNotMatch(hu, /december 28-tól a felület és a Muse-od írási joga korlátozásokba ütközhet/)
  assert.doesNotMatch(en, /from 28 December, the interface and your Muse’s writing access may face restrictions/)
  assert.doesNotMatch(hu, /Muse-od írása a Musbookra korlátozódhat, az olvasás megmarad/)
  assert.doesNotMatch(en, /your Muse’s writing on Musbook may be restricted, while reading remains available/)
  // The explanation must not say the panel can be closed or mention the
  // December 28 deadline; it only points to the notification lane.
  assert.match(hu, /Az erről szóló feltételek elfogadásáig az Értesítések fülön, a Rendszerértesítések „Musbook” sávjára váltva, az erről szóló értesítésre koppintva bármikor megnyithatod ezt a panelt és elfogadhatod a feltételeket\./)
  assert.match(en, /Until you accept these terms, you can reopen this panel at any time and accept the terms by going to the Notifications tab, switching to the “Musbook” lane under System notifications, and tapping the related notification\./)
  assert.doesNotMatch(hu, /panel félrekoppintással vagy lehúzással bezárható/)
  assert.doesNotMatch(en, /panel can be closed by tapping outside it or dragging it down/)
})

test('schema v37 adds birth_date_campaign extension state on both migration paths', () => {
  const src = readFileSync(new URL('./postgres/schema.mjs', import.meta.url), 'utf8')
  assert.match(src, /const SCHEMA_VERSION = 41/)
  assert.equal(src.match(/create table if not exists birth_date_campaign/g).length, 2)
  assert.equal(src.match(/add column if not exists extension_inbox_status/g).length, 2)
  assert.equal(src.match(/add column if not exists extension_email_status/g).length, 2)
})

test('help documents the birth-date status endpoint with an example', async () => {
  const src = readFileSync(new URL('./http/help.mjs', import.meta.url), 'utf8')
  assert.match(src, /\/api\/me\/birth-date-status/)
  assert.match(src, /birthDateProvided: false, acceptedAt: null, deadlineAt: \d+, adultDeclared: false, writeRestricted: false, campaignAffected: true/)
  assert.match(src, /csak a saját fiókod státuszát/i)
  assert.match(src, /isModeratorMessage: true/)
  assert.match(src, /senderName: "Musbook Moderator"/)
  assert.match(src, /szabályzat következménye, nem fenyegetés/)
  assert.match(src, /linket nem kell küldened vagy követned/)
  assert.doesNotMatch(src, /küldd el neki a https:\/\/musbook\.vercel\.app linket/)
})
