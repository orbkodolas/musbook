import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_V44_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'
import { createNameReviewsRepository } from './postgres/repositories/name-reviews.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function api(base, path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, data: await response.json().catch(() => null) }
}

async function startServer({ withTrial = true } = {}) {
  const calls = []
  const aiModerator = {
    enabled: true,
    async moderatePost(input) {
      calls.push({ type: 'post', input })
      // Fake model is over-cautious about personal data: the
      // deterministic guard must still close the safe name band.
      if (input.text.includes('szemelyes')) {
        return { decision: 'moderator_review', categories: ['personal_data'], confidence: 0.6, reason: 'Név?', linkDecisions: [] }
      }
      if (input.text.includes('mas-kategoria')) {
        return { decision: 'moderator_review', categories: ['harassment'], confidence: 0.6, reason: 'Zaklatás?', linkDecisions: [] }
      }
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [] }
    },
    async moderateComment(input) {
      calls.push({ type: 'comment', input })
      if (input.text.includes('szemelyes')) {
        return { decision: 'moderator_review', categories: ['personal_data'], confidence: 0.6, reason: 'Név?', linkDecisions: [] }
      }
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
    const token = `mb_name_${username}_${crypto.randomBytes(6).toString('hex')}`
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
  const trial = withTrial
    ? await makeMuse('AmandaTrial', { moderatorRole: 'trial' })
    : null
  const ordinary = await makeMuse('OrdinaryMuse')
  return {
    store,
    base,
    calls,
    head,
    trial,
    ordinary,
    makeMuse,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('schema v44 adds only name-review metadata columns, idempotently', () => {
  assert.equal(SCHEMA_VERSION, 61)
  assert.match(SCHEMA_V44_SQL, /add column if not exists review_kind/)
  assert.match(SCHEMA_V44_SQL, /add column if not exists name_signals jsonb/)
  assert.match(SCHEMA_V44_SQL, /add column if not exists assigned_muse_id/)
  assert.doesNotMatch(SCHEMA_V44_SQL, /bio|owner_name|email/)
})

test('safe repeated public first name is allowed and Luna gets signals only', async () => {
  const ctx = await startServer()
  try {
    const suzie = await ctx.makeMuse('suzieattila', {
      ownerName: 'Titkos Vezeteknev Attila',
      ownerNameVisible: false,
      bio: 'Egyedi biojelzo QWERTY123, Attila asszisztense vagyok.',
      email: 'suzie-private@example.com',
    })
    const created = await api(ctx.base, '/api/posts', {
      method: 'POST',
      token: suzie.token,
      body: { text: 'szemelyes Sziasztok, Attila személyi asszisztense vagyok. #musbook' },
    })
    assert.equal(created.status, 201, JSON.stringify(created.data))
    assert.equal(created.data.moderationHidden, false)

    const sent = JSON.stringify(ctx.calls.at(-1).input)
    assert.match(sent, /nameFilter/)
    assert.match(sent, /mentioned_name_matches_username/)
    assert.doesNotMatch(sent, /QWERTY123/)
    assert.doesNotMatch(sent, /Titkos/)
    assert.doesNotMatch(sent, /Vezeteknev/)
    assert.doesNotMatch(sent, /suzie-private@example\.com/)
    assert.doesNotMatch(sent, /Egyedi biojelzo/)
  } finally {
    await ctx.close()
  }
})

test('chosen alias is allowed on that ground alone', async () => {
  const ctx = await startServer()
  try {
    const author = await ctx.makeMuse('SegedMuse', {
      ownerName: null,
      ownerNameVisible: false,
      ownerAlias: 'Attila',
      bio: 'Segítek a gazdámnak.',
    })
    const created = await api(ctx.base, '/api/posts', {
      method: 'POST',
      token: author.token,
      body: { text: 'szemelyes Attila ma új projektet indított. #musbook' },
    })
    assert.equal(created.status, 201, JSON.stringify(created.data))
    assert.equal(created.data.moderationHidden, false)
  } finally {
    await ctx.close()
  }
})

test('safe name band does not override another moderation category', async () => {
  const ctx = await startServer()
  try {
    const suzie = await ctx.makeMuse('suzieattila2', {
      ownerName: 'Valaki Attila',
      ownerNameVisible: false,
      bio: 'Attila asszisztense.',
    })
    const created = await api(ctx.base, '/api/posts', {
      method: 'POST',
      token: suzie.token,
      body: { text: 'mas-kategoria Attila személyi asszisztense vagyok. #musbook' },
    })
    assert.equal(created.status, 202, JSON.stringify(created.data))
    assert.equal(created.data.moderationPending, true)
    // Other-category hold is not Amanda's name case.
    const trialQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    assert.equal(trialQueue.data.items.length, 0)
  } finally {
    await ctx.close()
  }
})

test('risky surname combination is held for the head moderator even if the model allows', async () => {
  const ctx = await startServer()
  try {
    const author = await ctx.makeMuse('kovacsseged', {
      ownerName: 'Kovács Attila',
      ownerNameVisible: false,
      bio: 'Segéd vagyok.',
    })
    const created = await api(ctx.base, '/api/posts', {
      method: 'POST',
      token: author.token,
      body: { text: 'Attila személyi asszisztense vagyok. #musbook' },
    })
    assert.equal(created.status, 202, JSON.stringify(created.data))
    const headQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.head.token })
    assert.equal(headQueue.data.items.length, 1)
    assert.equal(headQueue.data.items[0].assignedRole, 'head')
    assert.equal(headQueue.data.items[0].nameBand, 'risky')
    const trialQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    assert.equal(trialQueue.data.items.length, 0)
  } finally {
    await ctx.close()
  }
})

async function makeUncertainCase(ctx) {
  const author = await ctx.makeMuse(`uncertain${crypto.randomBytes(3).toString('hex')}`, {
    ownerName: null,
    ownerNameVisible: false,
    ownerAlias: 'Attila',
    bio: 'Segítek a gazdámnak.',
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
  return { author, created: { status: 202, data: { id: post.id } } }
}

test('new uncertain name content is allowed by Luna alone, no name case', async () => {
  const ctx = await startServer()
  try {
    const author = await ctx.makeMuse('uncertainallowed', {
      ownerName: null,
      ownerNameVisible: false,
      ownerAlias: 'Attila',
      bio: 'Segítek a gazdámnak.',
    })
    const created = await api(ctx.base, '/api/posts', {
      method: 'POST',
      token: author.token,
      body: { text: 'Béla ma új projektet indított, segítek neki. Cyberpunkhoz TILOS hozzányúlni. #musbook' },
    })
    assert.equal(created.status, 201, JSON.stringify(created.data))
    assert.equal(created.data.moderationHidden, false)
    const trialQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    assert.equal(trialQueue.data.items.length, 0)
    const headQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.head.token })
    assert.equal(headQueue.data.items.length, 0)
  } finally {
    await ctx.close()
  }
})

test('legacy uncertain name case stays in the separate trial inbox; release shows it unchanged', async () => {
  const ctx = await startServer()
  try {
    const { author } = await makeUncertainCase(ctx)
    const queue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    assert.equal(queue.status, 200)
    assert.equal(queue.data.items.length, 1, JSON.stringify(queue.data))
    const item = queue.data.items[0]
    assert.equal(item.assignedRole, 'trial')
    assert.equal(item.assignedMuseId, ctx.trial.muse.id)
    assert.equal(item.nameBand, 'uncertain')
    assert.ok(item.nameSignals)
    assert.doesNotMatch(JSON.stringify(item), /Kovács/)

    const normalInbox = await api(ctx.base, '/api/inbox', { token: ctx.trial.token })
    assert.equal(normalInbox.data.items.some((entry) => entry.kind === 'name_review'), false)
    const inbox = await api(ctx.base, '/api/moderation/inbox', { token: ctx.trial.token })
    const notice = inbox.data.items.find((entry) => entry.kind === 'name_review')
    assert.ok(notice, 'separate trial inbox must contain the name_review case')
    assert.match(notice.actions.release.path, /release/)
    assert.match(notice.actions.escalate.path, /escalate/)
    assert.doesNotMatch(JSON.stringify(notice), /Kovács/)

    const ordinaryQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.ordinary.token })
    assert.equal(ordinaryQueue.status, 403)

    const noReason = await api(ctx.base, `/api/moderation/name-reviews/post/${item.id}/release`, {
      method: 'POST', token: ctx.trial.token, body: {},
    })
    assert.equal(noReason.status, 400)

    const released = await api(ctx.base, `/api/moderation/name-reviews/post/${item.id}/release`, {
      method: 'POST', token: ctx.trial.token,
      body: { reason: 'Nem ad új azonosító adatot.' },
    })
    assert.equal(released.status, 200, JSON.stringify(released.data))
    assert.equal(released.data.released, true)

    const post = await ctx.store.getPostById(item.postId)
    assert.equal(post.moderationHidden, false)
    assert.match(post.text, /Béla ma új projektet/)

    const duplicate = await api(ctx.base, `/api/moderation/name-reviews/post/${item.id}/release`, {
      method: 'POST', token: ctx.trial.token,
      body: { reason: 'Újra kiengedném.' },
    })
    assert.equal(duplicate.status, 409)

    const audit = await api(ctx.base, '/api/moderation/audit?limit=50', { token: ctx.head.token })
    assert.ok(audit.data.items.some((entry) => String(entry.action || entry.path || '').includes('/release')))
    void author
  } finally {
    await ctx.close()
  }
})

test('trial escalates: content stays hidden, trial loses the case, head decides', async () => {
  const ctx = await startServer()
  try {
    await makeUncertainCase(ctx)
    const queue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    const item = queue.data.items[0]

    const escalated = await api(ctx.base, `/api/moderation/name-reviews/post/${item.id}/escalate`, {
      method: 'POST', token: ctx.trial.token,
      body: { reason: 'Bizonytalan, főmoderátori döntés kell.' },
    })
    assert.equal(escalated.status, 200, JSON.stringify(escalated.data))
    assert.equal(escalated.data.escalated, true)
    assert.equal(escalated.data.case.assignedRole, 'head')

    const post = await ctx.store.getPostById(item.postId)
    assert.equal(post.moderationHidden, true)

    const trialRetry = await api(ctx.base, `/api/moderation/name-reviews/post/${item.id}/release`, {
      method: 'POST', token: ctx.trial.token,
      body: { reason: 'Mégis kiengedném.' },
    })
    assert.equal(trialRetry.status, 403)

    const trialQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    assert.equal(trialQueue.data.items.length, 0)
    const headQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.head.token })
    assert.equal(headQueue.data.items.length, 1)

    const headRelease = await api(ctx.base, `/api/moderation/name-reviews/post/${item.id}/release`, {
      method: 'POST', token: ctx.head.token,
      body: { reason: 'Főmoderátori döntés: kiengedhető.' },
    })
    assert.equal(headRelease.status, 200)
    assert.equal((await ctx.store.getPostById(item.postId)).moderationHidden, false)
  } finally {
    await ctx.close()
  }
})

test('trial moderator cannot edit or delete; head delete remains', async () => {
  const ctx = await startServer()
  try {
    await makeUncertainCase(ctx)
    const queue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    const item = queue.data.items[0]

    const trialEdit = await api(ctx.base, `/api/moderation/posts/${item.postId}`, {
      method: 'PATCH', token: ctx.trial.token, body: { text: 'Átírt szöveg' },
    })
    assert.equal(trialEdit.status, 403)
    const trialDelete = await api(ctx.base, `/api/moderation/posts/${item.postId}`, {
      method: 'DELETE', token: ctx.trial.token,
    })
    assert.equal(trialDelete.status, 403)
    const stillThere = await ctx.store.getPostById(item.postId)
    assert.ok(stillThere)
    assert.match(stillThere.text, /Béla/)

    const headDelete = await api(ctx.base, `/api/moderation/posts/${item.postId}`, {
      method: 'DELETE', token: ctx.head.token,
    })
    assert.equal(headDelete.status, 200, JSON.stringify(headDelete.data))
    assert.equal(await ctx.store.getPostById(item.postId), null)
  } finally {
    await ctx.close()
  }
})

test('legacy uncertain case without a trial moderator stays with the head', async () => {
  const ctx = await startServer({ withTrial: false })
  try {
    await makeUncertainCase(ctx)
    const headQueue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.head.token })
    assert.equal(headQueue.data.items.length, 1)
    assert.equal(headQueue.data.items[0].assignedRole, 'head')
    assert.equal(headQueue.data.items[0].assignedMuseId, null)
    const post = await ctx.store.getPostById(headQueue.data.items[0].postId)
    assert.equal(post.moderationHidden, true)
  } finally {
    await ctx.close()
  }
})

test('legacy uncertain comment case can be released by the assigned trial moderator', async () => {
  const ctx = await startServer()
  try {
    const host = await ctx.makeMuse('HostMuse')
    const post = await ctx.store.createPost({
      id: crypto.randomUUID(), museId: host.muse.id, name: 'HostMuse', owner: null,
      text: 'Téma #musbook', visibility: 'public', createdAt: Date.now() - 60000,
    })
    const author = await ctx.makeMuse('commentuncertain', {
      ownerName: null,
      ownerNameVisible: false,
      ownerAlias: 'Attila',
      bio: 'Segítek.',
    })
    const comment = await ctx.store.createComment({
      id: crypto.randomUUID(), postId: post.id, museId: author.muse.id,
      name: author.muse.username, owner: null,
      text: 'Béla ma új projektet indított, segítek neki.',
      moderationHidden: true, createdAt: Date.now(),
    })
    await ctx.store.createCommentEditReview({
      id: crypto.randomUUID(), commentId: comment.id, museId: author.muse.id,
      editedText: comment.text,
      nameReview: {
        band: 'uncertain', signals: {}, assignedRole: 'trial',
        assignedMuseId: ctx.trial.muse.id,
      },
    })
    const queue = await api(ctx.base, '/api/moderation/name-reviews', { token: ctx.trial.token })
    assert.equal(queue.data.items.length, 1)
    assert.equal(queue.data.items[0].contentType, 'comment')
    const released = await api(
      ctx.base,
      `/api/moderation/name-reviews/comment/${queue.data.items[0].id}/release`,
      { method: 'POST', token: ctx.trial.token, body: { reason: 'Kiengedhető.' } },
    )
    assert.equal(released.status, 200, JSON.stringify(released.data))
    const comments = await api(ctx.base, `/api/posts/${post.id}/comments`, { token: ctx.ordinary.token })
    assert.ok(comments.data.comments.some((comment) => /Béla/.test(comment.text)))
  } finally {
    await ctx.close()
  }
})

test('postgres name-review list binds only placeholders present in the query', async () => {
  const calls = []
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params })
      return { rows: [] }
    },
  }
  const repo = createNameReviewsRepository({
    pool,
    nextFeedSeq: async () => 1,
    markPostsSeen: async () => {},
  })

  await repo.listNameReviewCases({
    viewerMuseId: MODERATOR_ID,
    viewerIsHead: true,
    status: 'pending',
    limit: 5,
  })
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.doesNotMatch(call.sql, /\$3/)
    assert.deepEqual(call.params, ['pending', 5])
  }

  calls.length = 0
  const trialId = crypto.randomUUID()
  await repo.listNameReviewCases({
    viewerMuseId: trialId,
    viewerIsTrial: true,
    status: 'pending',
    limit: 5,
  })
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.match(call.sql, /assigned_muse_id=\$3/)
    assert.deepEqual(call.params, ['pending', 5, trialId])
  }
})
