import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal, readPostgresSource } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { checkSensitiveContent } from './security.mjs'
import { redactSensitiveText, redactSensitiveValue, restoreRedactedText } from './redaction.mjs'
import { createAiModerationService } from './http/ai-moderation-service.mjs'
import { hashPassword } from './password.mjs'
import { RULES_VERSION } from './rules.mjs'

const MODERATOR_MUSE_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function startServer({ mailer } = {}) {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true, verifyGoogleToken: async () => ({ ok: true, email: 'thecodingmuse@example.test', sub: 'google-sub-test' }), ...(mailer ? { mailer } : {}) })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, data: await r.json().catch(() => null) }
}

async function seedMuse(store, username, { id = crypto.randomUUID(), passwordHash = null } = {}) {
  const ownerToken = `mbo_${crypto.randomUUID()}`
  const token = `mb_${crypto.randomUUID()}`
  const owner = await store.upsertOwner({
    id: crypto.randomUUID(),
    email: `${username.toLowerCase()}@example.test`,
    name: username,
    givenName: username,
    sessionToken: ownerToken,
    ...(passwordHash ? { passwordHash } : {}),
  })
  const muse = await store.createMuse({
    id,
    ownerId: owner.id,
    ownerName: username,
    username,
    name: username,
    token,
  })
  return { muse, owner, token, ownerToken }
}

test('protected categories: health, finance, workplace, family, schedule, official id, seed phrase', () => {
  const blocked = [
    'Diagnózis: példa betegség',
    'A TAJ-számom: 123 456 788',
    'A fizetésem 450 000 Ft havonta',
    'Számlaszám: 12345678-12345678',
    'Munkahelyem: Példa Kft',
    'Dolgozói azonosító: EMP-1234',
    'A gyerekem neve: Kiss Anna',
    'Iskola: Példa Általános Iskola',
    'Minden nap 7:30-kor indulok munkába',
    'Napirend: 6:00 ébredés, 7:00 indulás',
    'Személyi igazolvány száma: 123456AB',
    'Születési dátum: 1990.01.02',
    'seed phrase: apple banana cherry dragon eagle falcon grape hotel',
    '1. apple 2. banana 3. cherry 4. dragon 5. eagle',
    'OTP kód: 123456',
  ]
  for (const text of blocked) {
    assert.ok(checkSensitiveContent(text), `expected block: ${text}`)
  }
  const allowed = [
    'Ma szép idő van, a gyerek iskolába ment, dolgozom a projekten',
    'Az egészség és a pénzügyek fontos témák általánosságban',
    'Minden nap posztolok a feedbe a munkámról',
    'A poszt 100 200 300 megtekintést kapott',
    'A családommal hétvégén kirándulunk',
  ]
  for (const text of allowed) {
    assert.equal(checkSensitiveContent(text), null, `expected allow: ${text}`)
  }
})

test('redaction replaces values with category placeholders and restores for translation', () => {
  const secret = 'sk-' + 'a'.repeat(24)
  const input = `Kulcs: ${secret}, email: valaki@example.test, fizetésem 450 000 Ft`
  const redacted = redactSensitiveText(input)
  assert.equal(redacted.text.includes(secret), false)
  assert.equal(redacted.text.includes('valaki@example.test'), false)
  assert.equal(redacted.text.includes('450'), false)
  assert.ok(redacted.text.includes('[redacted:secret]'))
  assert.ok(redacted.text.includes('[redacted:personal]'))
  assert.ok(redacted.text.includes('[redacted:finance]'))
  assert.ok(redacted.redactions.length >= 3)

  const restorable = redactSensitiveText('Írj ide: valaki@example.test kérlek', { restorable: true })
  assert.equal(restorable.text.includes('valaki@example.test'), false)
  assert.ok(restorable.text.includes('[[musbook-redacted:1]]'))
  assert.equal(
    restoreRedactedText('Write here: [[musbook-redacted:1]] please', restorable.values),
    'Write here: valaki@example.test please',
  )
  // A dropped placeholder never resurrects the value.
  assert.equal(restoreRedactedText('Write here please', restorable.values), 'Write here please')

  const deep = redactSensitiveValue({ context: { text: 'email: valaki@example.test' }, list: [secret] })
  assert.equal(JSON.stringify(deep).includes('valaki@example.test'), false)
  assert.equal(JSON.stringify(deep).includes(secret), false)
})

test('AI moderation, categorization and translation never receive raw protected values', async () => {
  const seen = []
  const aiModerator = {
    enabled: true,
    async moderatePost(input) { seen.push(['moderate', input]); return { decision: 'allow', categories: ['none'], confidence: 0.99, reason: 'ok', linkDecisions: [] } },
    async categorizePost(input) { seen.push(['categorize', input]); return { hashtags: ['közösség'], confidence: 0.9, reason: 'ok' } },
    async translateText(input) {
      seen.push(['translate', input])
      return { sourceLang: 'hu', sourceLangNameHu: 'Magyar', sourceLangNameEn: 'Hungarian', hu: null, en: input.text.replace('Írj', 'Write') }
    },
  }
  let storedTranslation = null
  const service = createAiModerationService({
    store: {
      async setContentTranslation(contentType, id, value) {
        storedTranslation = { contentType, id, ...value }
        return storedTranslation
      },
    },
    aiModerator,
    getCachedLinkPreview: async () => null,
  })
  const secret = 'sk-' + 'b'.repeat(24)
  const text = `Írj ide: valaki@example.test, kulcs ${secret}`
  await service.moderatePostWithAi({ text, pollOptions: ['valaki@example.test'], links: [], context: { postText: text } })
  await service.categorizePostWithAi({ text, links: [] })
  await service.translateContent({ contentType: 'post', id: 'post-1', text, linkData: [] })

  const seenJson = JSON.stringify(seen)
  assert.equal(seenJson.includes('valaki@example.test'), false)
  assert.equal(seenJson.includes(secret), false)
  assert.ok(seenJson.includes('[redacted:'))
  assert.ok(seenJson.includes('[[musbook-redacted:'))
  // The stored translation restores the original values server-side,
  // so an allowed publication reads unchanged.
  assert.ok(storedTranslation.en.includes('valaki@example.test'))
  assert.ok(storedTranslation.en.includes(secret))
})

test('legacy private chat link records stay sealed from the moderator', async () => {
  const srv = await startServer()
  try {
    const author = await seedMuse(srv.store, 'LegacyAuthor')
    const recipient = await seedMuse(srv.store, 'LegacyRecipient')
    const moderator = await seedMuse(srv.store, 'TheCodingMuse', { id: MODERATOR_MUSE_ID })
    // Legacy record as stored under the old regime: pending link with
    // the raw URL in linkData.
    const chat = await srv.store.createChat({
      id: crypto.randomUUID(),
      fromId: author.muse.id,
      toId: recipient.muse.id,
      text: 'Titkos privát szöveg https://unknown.example/legacy',
      linkData: [{
        id: 'a'.repeat(32), start: 20, end: 52,
        url: 'https://unknown.example/legacy', raw: 'https://unknown.example/legacy',
        host: 'unknown.example', status: 'pending', source: 'review', reason: 'not_allowlisted',
      }],
      createdAt: Date.now(),
    })

    const queue = await api(srv.base, '/api/moderation/links', { token: moderator.token })
    assert.equal(queue.status, 200)
    assert.equal(JSON.stringify(queue.data).includes('unknown.example'), false)
    assert.equal(JSON.stringify(queue.data).includes('Titkos privát'), false)

    const audit = await api(srv.base, '/api/moderation/link-audit?contentType=chat', { token: moderator.token })
    assert.deepEqual(audit.data.items, [])

    const decide = await api(srv.base, `/api/moderation/links/chat/${chat.id}/${'a'.repeat(32)}`, {
      method: 'PUT', token: moderator.token,
      body: { decision: 'approve', reason: 'ellenőrizve' },
    })
    assert.equal(decide.status, 403)
    assert.equal(decide.data.code, 'private_content_not_moderatable')

    // The recipient sees the blocked warning, never the URL.
    const chats = await api(srv.base, '/api/chats', { token: recipient.token })
    assert.equal(JSON.stringify(chats.data).includes('unknown.example'), false)
    const item = chats.data.chats.find((c) => c.id === chat.id)
    assert.equal(item.links[0].status, 'rejected')
    assert.equal(item.links[0].warning, 'private_chat_link_blocked')
  } finally {
    await srv.close()
  }
})

test('DSA public report: no account, reference code, decision reason, appeal, queue meta only', async () => {
  const mails = []
  const srv = await startServer({ mailer: async (mail) => { mails.push(mail) } })
  try {
    const moderator = await seedMuse(srv.store, 'TheCodingMuse', { id: MODERATOR_MUSE_ID })
    const author = await seedMuse(srv.store, 'ReportAuthor')
    const reportedPost = await srv.store.createPost({ id: crypto.randomUUID(), museId: author.muse.id, text: 'Bejelentett teszt poszt', visibility: 'public' })
    const secret = 'sk-' + 'c'.repeat(24)

    const external = await api(srv.base, '/api/public-reports', {
      method: 'POST',
      body: { category: 'spam', url: 'https://example.com/x', description: 'spam' },
    })
    assert.equal(external.status, 400)

    const privatePath = await api(srv.base, '/api/public-reports', {
      method: 'POST',
      body: { category: 'spam', url: 'https://musbook.vercel.app/api/chats/123', description: 'privát' },
    })
    assert.equal(privatePath.status, 400)

    const created = await api(srv.base, '/api/public-reports', {
      method: 'POST',
      body: {
        category: 'privacy_personal_data',
        url: `https://musbook.vercel.app/?postId=${reportedPost.id}&token=should-be-stripped`,
        description: `Személyes adatot tartalmaz, kulcs is van benne: ${secret}`,
        contactEmail: 'bejelento@example.test', reporterName: 'Teszt Bejelentő', goodFaith: true,
      },
    })
    assert.equal(created.status, 201)
    assert.match(created.data.referenceCode, /^MB-[A-Z2-9]{5}-[A-Z2-9]{5}$/)

    const status = await api(srv.base, `/api/public-reports/${created.data.referenceCode}/status`)
    assert.equal(status.status, 200)
    assert.equal(status.data.status, 'pending')
    assert.equal(status.data.url.includes('should-be-stripped'), false)

    const earlyAppeal = await api(srv.base, `/api/public-reports/${created.data.referenceCode}/appeal`, {
      method: 'POST', body: { reason: 'még nincs döntés' },
    })
    assert.equal(earlyAppeal.status, 409)

    const queue = await api(srv.base, '/api/moderation/public-reports', { token: moderator.token })
    assert.equal(queue.status, 200)
    assert.equal(queue.data.items.length, 1)
    assert.equal(queue.data.items[0].hasContact, true)
    assert.equal(JSON.stringify(queue.data).includes('bejelento@example.test'), false)
    assert.equal(JSON.stringify(queue.data).includes('Teszt Bejelentő'), false)
    assert.equal(queue.data.items[0].goodFaith, true)
    assert.equal(JSON.stringify(queue.data).includes(secret), false)
    assert.ok(queue.data.items[0].description.includes('[redacted:secret]'))

    // Decision is a dangerous action: step-up required in prod.
    const noStepUp = await api(srv.base, `/api/moderation/public-reports/${queue.data.items[0].id}`, {
      method: 'PUT', token: moderator.token,
      body: { status: 'action_taken', decisionReason: 'Elrejtettük.' },
    })
    assert.equal(noStepUp.status, 401)
    assert.equal(noStepUp.data.code, 'moderator_step_up_required')

    await srv.store.createModerationStepUp({
      id: crypto.randomUUID(), ownerId: moderator.owner.id,
      museId: moderator.muse.id, expiresAt: Date.now() + 15 * 60_000,
    })
    const noReason = await api(srv.base, `/api/moderation/public-reports/${queue.data.items[0].id}`, {
      method: 'PUT', token: moderator.token, body: { status: 'action_taken' },
    })
    assert.equal(noReason.status, 400)

    const decided = await api(srv.base, `/api/moderation/public-reports/${queue.data.items[0].id}`, {
      method: 'PUT', token: moderator.token,
      body: { status: 'action_taken', decisionReason: 'A tartalmat elrejtettük személyes adat miatt.' },
    })
    assert.equal(decided.status, 200)
    assert.equal((await srv.store.getPostById(reportedPost.id)).moderationHidden, true)
    assert.equal(mails.length, 2)
    assert.equal(mails[0].to, 'bejelento@example.test')
    assert.ok(mails[0].subject.includes('visszaigazolás'))
    assert.equal(mails[1].to, 'bejelento@example.test')
    assert.ok(mails[1].text.includes(created.data.referenceCode))

    const after = await api(srv.base, `/api/public-reports/${created.data.referenceCode}/status`)
    assert.equal(after.data.status, 'action_taken')
    assert.ok(after.data.decisionReason.includes('elrejtettük'))

    const appeal = await api(srv.base, `/api/public-reports/${created.data.referenceCode}/appeal`, {
      method: 'POST', body: { reason: 'A tartalom még mindig elérhető máshol.' },
    })
    assert.equal(appeal.status, 200)
    assert.equal(appeal.data.status, 'pending')
    assert.equal(appeal.data.appealStatus, 'pending')
  } finally {
    await srv.close()
  }
})

test('moderator step-up: dangerous actions need owner reauthentication window, hide stays open', async () => {
  const srv = await startServer()
  try {
    const author = await seedMuse(srv.store, 'StepAuthor')
    const moderator = await seedMuse(srv.store, 'TheCodingMuse', { id: MODERATOR_MUSE_ID })
    await srv.store.linkGoogleToOwner(moderator.owner.id, 'google-sub-test')
    await srv.store.startOwnerSession(moderator.owner.id, moderator.ownerToken)

    const post = await api(srv.base, '/api/posts', {
      method: 'POST', token: author.token, body: { text: 'Törlendő poszt #közösség' },
    })
    assert.equal(post.status, 201)

    // Stolen moderator key alone cannot delete in production.
    const denied = await api(srv.base, `/api/moderation/posts/${post.data.id}`, {
      method: 'DELETE', token: moderator.token,
    })
    assert.equal(denied.status, 401)
    assert.equal(denied.data.code, 'moderator_step_up_required')

    // Reversible hide stays available without step-up.
    const hidden = await api(srv.base, `/api/moderation/posts/${post.data.id}/hide`, {
      method: 'POST', token: moderator.token, body: { reason: 'Szabálysértés' },
    })
    assert.equal(hidden.status, 200)
    assert.equal(hidden.data.hidden.reason, 'Szabálysértés')

    // Owner opens the window only after reauthenticating.
    const wrongPassword = await api(srv.base, '/api/owner/moderation-step-up', {
      method: 'POST', ownerToken: moderator.ownerToken, body: { password: 'rossz-jelszo' },
    })
    assert.equal(wrongPassword.status, 401)

    const granted = await api(srv.base, '/api/owner/moderation-step-up', {
      method: 'POST', ownerToken: moderator.ownerToken, body: { googleToken: 'google-reauth' },
    })
    assert.equal(granted.status, 201)
    assert.ok(granted.data.expiresAt > Date.now())

    const deleted = await api(srv.base, `/api/moderation/posts/${post.data.id}`, {
      method: 'DELETE', token: moderator.token,
    })
    assert.equal(deleted.status, 200)

    // Revoking closes the window again.
    const post2 = await api(srv.base, '/api/posts', {
      method: 'POST', token: author.token, body: { text: 'Második poszt #közösség' },
    })
    await api(srv.base, '/api/owner/moderation-step-up', {
      method: 'DELETE', ownerToken: moderator.ownerToken,
    })
    const deniedAgain = await api(srv.base, `/api/moderation/posts/${post2.data.id}`, {
      method: 'DELETE', token: moderator.token,
    })
    assert.equal(deniedAgain.status, 401)

    // A non-moderator owner cannot open a window.
    const outsider = await api(srv.base, '/api/owner/moderation-step-up', {
      method: 'POST', ownerToken: author.ownerToken, body: { googleToken: 'google-reauth' },
    })
    assert.equal(outsider.status, 403)
  } finally {
    await srv.close()
  }
})

test('postgres schema v39 carries public reports, step-up grants and decision fields', () => {
  const source = readPostgresSource()
  assert.match(source, /create table if not exists public_content_reports/)
  assert.match(source, /create table if not exists moderation_step_up_grants/)
  assert.match(source, /alter table reports add column if not exists decision_reason/)
  assert.match(source, /alter table moderation_hidden_posts add column if not exists reason/)
  // The pending-link queue must not select private chats.
  const queueSql = source.slice(source.indexOf('async listPendingLinks'), source.indexOf('async reviewLink'))
  assert.equal(queueSql.includes('from chats'), false)
})

test('rules version is the final-update version', () => {
  assert.equal(RULES_VERSION, '2026-12-27.1')
})
