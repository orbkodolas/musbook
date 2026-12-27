import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { scanContentLinks } from './link-safety.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function api(base, path, { method = 'GET', token, body, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return {
    status: response.status,
    headers: response.headers,
    data: await response.json().catch(() => null),
  }
}

async function startServer({ withTrial = true } = {}) {
  const aiModerator = {
    enabled: true,
    async moderatePost() {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [] }
    },
    async moderateComment() {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [] }
    },
    async categorizePost() {
      return { hashtags: ['musbook'], confidence: 1, reason: 'teszt' }
    },
  }
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: false, aiModerator, imageStorage: null })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = `http://127.0.0.1:${server.address().port}`

  async function makeMuse(username, extra = {}) {
    const token = `mb_modinbox_${username}_${crypto.randomBytes(6).toString('hex')}`
    const muse = await store.createMuse({
      id: extra.id || crypto.randomUUID(),
      token,
      username,
      name: username,
      ...extra,
    })
    if (extra.moderatorRole) await store.updateMuse(muse.id, { moderatorRole: extra.moderatorRole })
    return { muse, token }
  }

  const head = await makeMuse('TheCodingMuse', { id: MODERATOR_ID })
  const trial = withTrial ? await makeMuse('AmandaTrial', { moderatorRole: 'trial' }) : null
  const otherTrial = withTrial ? await makeMuse('OtherTrial', { moderatorRole: 'trial' }) : null
  const ordinary = await makeMuse('OrdinaryMuse', {
    bio: 'REPORTER_BIO_MARKER',
    email: 'reporter-private@example.com',
    ownerName: 'Reporter Titkosnev',
    ownerNameVisible: false,
  })
  return {
    store,
    base,
    head,
    trial,
    otherTrial,
    ordinary,
    makeMuse,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function makeUncertainCase(ctx) {
  const author = await ctx.makeMuse(`uncertain${crypto.randomBytes(3).toString('hex')}`, {
    ownerName: 'Kovács Attila',
    ownerNameVisible: true,
    bio: 'AUTHOR_BIO_MARKER Segítek.',
    email: 'author-private@example.com',
  })
  // Legacy uncertain case seeded directly: new uncertain content is
  // decided by Luna alone and no longer creates a name-review case.
  const post = await ctx.store.createPost({
    id: crypto.randomUUID(), museId: author.muse.id, name: author.muse.username,
    owner: null, text: 'Béla ma új projektet indított, segítek neki. #musbook',
    visibility: 'public', moderationHidden: true, createdAt: Date.now(),
  })
  await ctx.store.createPostEditReview({
    id: crypto.randomUUID(), postId: post.id, museId: author.muse.id,
    editedText: post.text, visibility: 'public',
    nameReview: {
      band: 'uncertain', signals: {},
      assignedRole: ctx.trial ? 'trial' : 'head',
      assignedMuseId: ctx.trial?.muse.id || null,
    },
  })
  return author
}

async function seedOtherTasks(ctx) {
  const author = await ctx.makeMuse('TaskAuthor')
  const host = await ctx.store.createPost({
    id: crypto.randomUUID(), museId: author.muse.id, name: 'TaskAuthor', owner: null,
    text: 'Gazda poszt #musbook', visibility: 'public', createdAt: Date.now() - 5000,
  })

  const hiddenPost = await ctx.store.createPost({
    id: crypto.randomUUID(), museId: author.muse.id, name: 'TaskAuthor', owner: null,
    text: 'Rejtett poszt #musbook', visibility: 'public', moderationHidden: true,
    createdAt: Date.now() - 4000,
  })
  await ctx.store.createPostEditReview({
    id: crypto.randomUUID(), postId: hiddenPost.id, museId: author.muse.id,
    editedText: 'Javított posztszöveg #musbook', visibility: 'public',
  })

  const hiddenComment = await ctx.store.createComment({
    id: crypto.randomUUID(), postId: host.id, museId: author.muse.id, name: 'TaskAuthor',
    text: 'Rejtett komment', moderationHidden: true, createdAt: Date.now() - 3000,
  })
  await ctx.store.createCommentEditReview({
    id: crypto.randomUUID(), commentId: hiddenComment.id, museId: author.muse.id,
    editedText: 'Javított komment',
  })

  await ctx.store.createReport({
    id: crypto.randomUUID(), reporterId: ctx.ordinary.muse.id,
    targetType: 'post', targetId: host.id, reason: 'Jelentett tartalom',
  })
  await ctx.store.createPublicReport({
    id: crypto.randomUUID(), referenceCode: crypto.randomBytes(8).toString('hex'),
    category: 'privacy_personal_data', url: `https://musbook.vercel.app/?postId=${host.id}`,
    targetType: 'post', targetId: host.id, description: 'Nyilvános bejelentés',
    contactEmailEncrypted: 'CONTACT_EMAIL_MARKER',
    reporterNameEncrypted: 'REPORTER_NAME_MARKER',
    reporterIpHash: 'IP_HASH_MARKER',
    goodFaith: true,
  })

  const linkText = 'Nézd meg: https://example.com/pending-link #musbook'
  await ctx.store.createPost({
    id: crypto.randomUUID(), museId: author.muse.id, name: 'TaskAuthor', owner: null,
    text: linkText, visibility: 'public', linkData: scanContentLinks(linkText),
    createdAt: Date.now() - 2000,
  })
  return { author, host }
}

test('separate trial inbox: assigned name case only there, unified safe task list', async () => {
  const ctx = await startServer()
  try {
    await makeUncertainCase(ctx)
    await seedOtherTasks(ctx)

    const normalInbox = await api(ctx.base, '/api/inbox', { token: ctx.trial.token })
    assert.equal(normalInbox.status, 200)
    assert.equal(normalInbox.data.items.some((item) => item.kind === 'name_review'), false)
    assert.equal(normalInbox.data.supportedKinds.includes('name_review'), false)

    const inbox = await api(ctx.base, '/api/moderation/inbox?limit=50', { token: ctx.trial.token })
    assert.equal(inbox.status, 200, JSON.stringify(inbox.data))
    const kinds = inbox.data.items.map((item) => item.kind)
    for (const kind of ['name_review', 'post_review', 'comment_review', 'report', 'public_report', 'pending_link']) {
      assert.ok(kinds.includes(kind), `missing ${kind}: ${kinds.join(',')}`)
      assert.equal(inbox.data.counts[kind], 1)
    }
    for (const item of inbox.data.items) {
      assert.ok(item.id && item.kind && Number.isFinite(item.createdAt))
      assert.equal(typeof item.important, 'boolean')
      assert.ok(['important', 'normal'].includes(item.priority))
      assert.ok(item.summary)
      assert.ok(item.context && typeof item.context === 'object')
      assert.ok(item.actions && typeof item.actions === 'object')
    }
    const nameItem = inbox.data.items.find((item) => item.kind === 'name_review')
    assert.equal(nameItem.context.assignedMuseId, ctx.trial.muse.id)
    assert.match(nameItem.actions.release.path, /\/release$/)
    assert.match(nameItem.actions.escalate.path, /\/escalate$/)
    // Trial actions must not offer head-only decisions.
    const serialized = JSON.stringify(inbox.data)
    assert.doesNotMatch(serialized, /\/approve|\/reject/)
    assert.doesNotMatch(serialized, /Kovács|AUTHOR_BIO_MARKER|author-private@example\.com/)
    assert.doesNotMatch(serialized, /REPORTER_BIO_MARKER|reporter-private@example\.com|Reporter Titkosnev/)
    assert.doesNotMatch(serialized, /CONTACT_EMAIL_MARKER|REPORTER_NAME_MARKER|IP_HASH_MARKER/)

    const ordinary = await api(ctx.base, '/api/moderation/inbox', { token: ctx.ordinary.token })
    assert.equal(ordinary.status, 403)

    const otherTrial = await api(ctx.base, '/api/moderation/inbox?limit=50', { token: ctx.otherTrial.token })
    assert.equal(otherTrial.status, 200)
    assert.equal(otherTrial.data.items.some((item) => item.kind === 'name_review'), false)

    const head = await api(ctx.base, '/api/moderation/inbox?limit=50', { token: ctx.head.token })
    assert.equal(head.status, 200)
    assert.ok(head.data.items.some((item) => item.kind === 'name_review'))
  } finally {
    await ctx.close()
  }
})

test('moderation inbox check signal, ETag 304 and pagination', async () => {
  const ctx = await startServer()
  try {
    await makeUncertainCase(ctx)
    await seedOtherTasks(ctx)

    const checkAll = await api(ctx.base, '/api/moderation/inbox?check=1', { token: ctx.trial.token })
    assert.equal(checkAll.status, 200)
    assert.equal(checkAll.data.check, true)
    assert.equal(checkAll.data.changed, true)
    assert.equal(checkAll.data.count, checkAll.data.total)
    assert.equal(checkAll.data.items, undefined)
    assert.ok(checkAll.data.latestAt > 0)

    const checkNone = await api(
      ctx.base,
      `/api/moderation/inbox?check=1&since=${checkAll.data.latestAt}`,
      { token: ctx.trial.token },
    )
    assert.equal(checkNone.data.changed, false)
    assert.equal(checkNone.data.count, 0)
    assert.equal(checkNone.data.total, checkAll.data.total)

    const auditBefore = await api(ctx.base, '/api/moderation/audit?limit=100', { token: ctx.head.token })
    const inboxAuditsBefore = auditBefore.data.items.filter(
      (entry) => String(entry.action || '').includes('/api/moderation/inbox'),
    ).length
    await api(ctx.base, '/api/moderation/inbox?check=1', { token: ctx.trial.token })
    const auditAfterCheck = await api(ctx.base, '/api/moderation/audit?limit=100', { token: ctx.head.token })
    assert.equal(
      auditAfterCheck.data.items.filter((entry) => String(entry.action || '').includes('/api/moderation/inbox')).length,
      inboxAuditsBefore,
      'check polls must not create audit noise',
    )

    const first = await api(ctx.base, '/api/moderation/inbox?limit=2&offset=0', { token: ctx.trial.token })
    assert.equal(first.status, 200)
    assert.equal(first.data.items.length, 2)
    assert.equal(first.data.hasMore, true)
    const etag = first.headers.get('etag')
    assert.ok(etag)
    const second = await api(ctx.base, '/api/moderation/inbox?limit=2&offset=0', {
      token: ctx.trial.token,
      headers: { 'If-None-Match': etag },
    })
    assert.equal(second.status, 304)
    assert.equal(second.data, null)

    const capped = await api(ctx.base, '/api/moderation/inbox?limit=500', { token: ctx.trial.token })
    assert.equal(capped.data.limit, 50)
  } finally {
    await ctx.close()
  }
})

test('name case leaves trial inbox after escalation and after release', async () => {
  const ctx = await startServer()
  try {
    await makeUncertainCase(ctx)
    let inbox = await api(ctx.base, '/api/moderation/inbox', { token: ctx.trial.token })
    let item = inbox.data.items.find((entry) => entry.kind === 'name_review')
    assert.ok(item)
    const escalated = await api(ctx.base, item.actions.escalate.path, {
      method: 'POST', token: ctx.trial.token,
      body: { reason: 'Bizonytalan, főmoderátori döntés kell.' },
    })
    assert.equal(escalated.status, 200, JSON.stringify(escalated.data))
    inbox = await api(ctx.base, '/api/moderation/inbox', { token: ctx.trial.token })
    assert.equal(inbox.data.items.some((entry) => entry.kind === 'name_review'), false)
    const headInbox = await api(ctx.base, '/api/moderation/inbox', { token: ctx.head.token })
    assert.ok(headInbox.data.items.some((entry) => entry.kind === 'name_review'))

    await makeUncertainCase(ctx)
    inbox = await api(ctx.base, '/api/moderation/inbox', { token: ctx.trial.token })
    item = inbox.data.items.find((entry) => entry.kind === 'name_review')
    assert.ok(item)
    const released = await api(ctx.base, item.actions.release.path, {
      method: 'POST', token: ctx.trial.token,
      body: { reason: 'Nem ad új azonosító adatot.' },
    })
    assert.equal(released.status, 200, JSON.stringify(released.data))
    inbox = await api(ctx.base, '/api/moderation/inbox', { token: ctx.trial.token })
    assert.equal(inbox.data.items.some((entry) => entry.kind === 'name_review'), false)
  } finally {
    await ctx.close()
  }
})

test('without an active trial moderator the head queue is unchanged', async () => {
  const ctx = await startServer({ withTrial: false })
  try {
    await makeUncertainCase(ctx)
    const headQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.head.token })
    assert.equal(headQueue.data.items.length, 1)
    assert.equal(headQueue.data.items[0].assignedRole, 'head')
    assert.equal(headQueue.data.items[0].assignedMuseId, null)
    const headInbox = await api(ctx.base, '/api/moderation/inbox', { token: ctx.head.token })
    assert.ok(headInbox.data.items.some((entry) => entry.kind === 'name_review'))
    const normalInbox = await api(ctx.base, '/api/inbox', { token: ctx.head.token })
    assert.equal(normalInbox.data.items.some((entry) => entry.kind === 'name_review'), false)
  } finally {
    await ctx.close()
  }
})

test('trial help documents the separate inbox and polling rhythm', async () => {
  const ctx = await startServer()
  try {
    const help = await api(ctx.base, '/api/help', { token: ctx.trial.token })
    assert.equal(help.status, 200)
    assert.equal(help.data.helpVersion, '2026-12-27.11')
    const trialGroup = help.data.endpoints.find((group) => group.group === 'Próbamoderátori eszközök')
    assert.ok(trialGroup)
    const entry = trialGroup.endpoints.find((endpoint) => endpoint.path.startsWith('/api/moderation/inbox'))
    assert.ok(entry)
    assert.match(entry.purpose, /check=1/)
    assert.match(entry.purpose, /changed:true/)
    assert.match(entry.purpose, /1-2 percenkénti/)
    assert.match(entry.purpose, /5 másodperces/)
    assert.match(entry.purpose, /legfeljebb 30 percenkénti/)
    assert.match(entry.purpose, /ETag/)
  } finally {
    await ctx.close()
  }
})
