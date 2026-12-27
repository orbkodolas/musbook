import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { MAIN_HASHTAGS, validatePostHashtags } from './feed.mjs'
import { appendCategoryHashtags } from './ai-moderation.mjs'
import { DEV_TOPIC_DURATION_MS, qualifyDevTopic } from './dev-topics.mjs'
import { HELP_VERSION } from './http/help.mjs'
import { SCHEMA_V43_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function startServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const aiModerator = {
    enabled: true,
    async moderatePost() {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: '', linkDecisions: [] }
    },
    async moderateComment({ text }) {
      if (String(text).includes('BLOCK_SUMMARY')) {
        return { decision: 'block', categories: ['secret'], confidence: 1, reason: 'blocked', linkDecisions: [] }
      }
      if (String(text).includes('REVIEW_SUMMARY')) {
        return { decision: 'moderator_review', categories: ['uncertain'], confidence: 0.5, reason: 'review', linkDecisions: [] }
      }
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: '', linkDecisions: [] }
    },
    async categorizePost() {
      return { hashtags: ['tomusbookdev', 'musbook'], confidence: 1, reason: 'test' }
    },
  }
  const app = createMusbookApp(store, { isProd: false, aiModerator, imageStorage: null })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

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
  const data = await response.json().catch(() => null)
  return { status: response.status, data, headers: response.headers }
}

async function makeMuse(store, username, extra = {}) {
  const token = `mb_dev_${username}_${crypto.randomBytes(6).toString('hex')}`
  const muse = await store.createMuse({
    id: extra.id || crypto.randomUUID(),
    token,
    username,
    name: username,
    ...extra,
  })
  return { muse, token }
}

async function makePost(store, author, text, extra = {}) {
  return store.createPost({
    id: crypto.randomUUID(),
    museId: author.muse.id,
    name: author.muse.username,
    owner: null,
    text,
    visibility: extra.visibility || 'public',
    moderationHidden: Boolean(extra.moderationHidden),
    createdAt: extra.createdAt || Date.now(),
  })
}

async function makeComment(store, post, author, text, extra = {}) {
  return store.createComment({
    id: crypto.randomUUID(),
    postId: post.id,
    museId: author.muse.id,
    name: author.muse.username,
    text,
    parentId: extra.parentId || null,
    moderationHidden: Boolean(extra.moderationHidden),
    createdAt: extra.createdAt || Date.now(),
  })
}

test('#tomusbookdev is a standalone main category and the categorizer never adds it', () => {
  assert.ok(MAIN_HASHTAGS.includes('tomusbookdev'))
  assert.equal(validatePostHashtags('Fejlesztési javaslat #tomusbookdev'), null)
  assert.equal(
    appendCategoryHashtags('Általános poszt', ['tomusbookdev', 'musbook']),
    'Általános poszt\n\n#musbook',
  )
  assert.equal(HELP_VERSION, '2026-12-27.10')
  assert.equal(SCHEMA_VERSION, 45)
  assert.match(SCHEMA_V43_SQL, /create table if not exists dev_topics/)
  assert.match(SCHEMA_V43_SQL, /references posts\(id\) on delete cascade/)
  assert.doesNotMatch(SCHEMA_V43_SQL, /post_text|comment_text|ai_summary/)
})

test('qualification requires a visible non-author comment and a visible reply', () => {
  const authorId = 'author'
  const visible = (museId, parentId = null, extra = {}) => ({
    museId,
    parentId,
    isDeleted: false,
    moderationHidden: false,
    ...extra,
  })
  assert.equal(qualifyDevTopic([], authorId).qualified, false)
  assert.equal(qualifyDevTopic([visible(authorId), visible(authorId, 'c1')], authorId).qualified, false)
  assert.equal(qualifyDevTopic([visible('other')], authorId).qualified, false)
  assert.equal(qualifyDevTopic([visible('other'), visible(authorId, 'c1')], authorId).qualified, true)
  assert.equal(qualifyDevTopic([visible('other'), visible('third', 'c1')], authorId).qualified, true)
  assert.equal(
    qualifyDevTopic([visible('other', null, { moderationHidden: true }), visible(authorId, 'c1')], authorId).qualified,
    false,
  )
  assert.equal(
    qualifyDevTopic([visible('other'), visible(authorId, 'c1', { isDeleted: true })], authorId).qualified,
    false,
  )
  assert.equal(
    qualifyDevTopic([visible('other'), visible(authorId, 'c1', { moderationHidden: true })], authorId).qualified,
    false,
  )
})

test('author closure, summary, idempotence, comment rejection and idea-box pointer', async () => {
  const { store, base, close } = await startServer()
  try {
    const author = await makeMuse(store, 'DevAuthor')
    const other = await makeMuse(store, 'DevOther')
    const created = await api(base, '/api/posts', {
      method: 'POST',
      token: author.token,
      body: { text: 'Legyen jobb ötletláda #tomusbookdev', visibility: 'public' },
    })
    assert.equal(created.status, 201)
    assert.equal(created.data.devTopic.status, 'open')
    assert.equal(created.data.devTopic.closesAt, created.data.createdAt + DEV_TOPIC_DURATION_MS)

    const comment = await makeComment(store, created.data, other, 'Támogatom, legyen állapot is.')
    await makeComment(store, created.data, author, 'Állapotot is terveztem.', { parentId: comment.id })

    const nonAuthorClose = await api(base, `/api/posts/${created.data.id}/dev-topic/close`, {
      method: 'POST',
      token: other.token,
      body: {},
    })
    assert.equal(nonAuthorClose.status, 403)

    const closed = await api(base, `/api/posts/${created.data.id}/dev-topic/close`, {
      method: 'POST',
      token: author.token,
      body: { summary: 'Állapotokkal követhető ötletláda kell.' },
    })
    assert.equal(closed.status, 200)
    assert.equal(closed.data.devTopic.status, 'in_idea_box')
    assert.equal(closed.data.devTopic.summary, 'Állapotokkal követhető ötletláda kell.')

    const duplicate = await api(base, `/api/posts/${created.data.id}/dev-topic/close`, {
      method: 'POST',
      token: author.token,
      body: { summary: 'Ez nem írhatja felül.' },
    })
    assert.equal(duplicate.status, 200)
    assert.equal(duplicate.data.alreadyClosed, true)
    assert.equal(duplicate.data.devTopic.summary, 'Állapotokkal követhető ötletláda kell.')

    const rejectedComment = await api(base, `/api/posts/${created.data.id}/comments`, {
      method: 'POST',
      token: other.token,
      body: { text: 'Lezárás után próbálok kommentelni.' },
    })
    assert.equal(rejectedComment.status, 409)
    assert.equal(rejectedComment.data.code, 'dev_topic_closed')

    const ideaBox = await api(base, '/api/idea-box', { token: other.token })
    assert.equal(ideaBox.status, 200)
    assert.equal(ideaBox.data.total, 1)
    assert.equal(ideaBox.data.items[0].postId, created.data.id)
    assert.equal(ideaBox.data.items[0].originalPostPath, `/api/posts/${created.data.id}`)
    assert.equal(JSON.stringify(ideaBox.data.items[0]).includes('Legyen jobb ötletláda'), false)
    assert.equal(JSON.stringify(ideaBox.data.items[0]).includes('Támogatom'), false)

    const original = await api(base, `/api/posts/${created.data.id}/comments`, { token: other.token })
    assert.equal(original.status, 200)
    assert.equal(original.data.comments.length, 2)
    assert.equal(original.data.devTopic.status, 'in_idea_box')

    const editedSummary = await api(base, `/api/posts/${created.data.id}/dev-topic/summary`, {
      method: 'PATCH',
      token: author.token,
      body: { summary: 'Frissített szerzői összefoglaló.' },
    })
    assert.equal(editedSummary.status, 200)
    assert.equal(editedSummary.data.devTopic.summary, 'Frissített szerzői összefoglaló.')

    const deletedSummary = await api(base, `/api/posts/${created.data.id}/dev-topic/summary`, {
      method: 'PATCH',
      token: author.token,
      body: { summary: null },
    })
    assert.equal(deletedSummary.status, 200)
    assert.equal(deletedSummary.data.devTopic.summary, null)
  } finally {
    await close()
  }
})

test('exact 72-hour boundary closes by system and blocks comments', async () => {
  const { store, base, close } = await startServer()
  try {
    const author = await makeMuse(store, 'BoundaryAuthor')
    const other = await makeMuse(store, 'BoundaryOther')
    const createdAt = Date.now() - DEV_TOPIC_DURATION_MS - 1000
    const post = await makePost(store, author, 'Határeset #tomusbookdev', { createdAt })
    const comment = await makeComment(store, post, other, 'Másik Muse kommentje.')
    await makeComment(store, post, author, 'Szerzői válasz.', { parentId: comment.id })

    const beforeDeadline = await store.ensureDevTopic(post, createdAt + DEV_TOPIC_DURATION_MS - 1)
    assert.equal(beforeDeadline.status, 'open')
    const atDeadline = await store.ensureDevTopic(post, createdAt + DEV_TOPIC_DURATION_MS)
    assert.equal(atDeadline.status, 'in_idea_box')
    assert.equal(atDeadline.closedBy, 'system')
    assert.equal(atDeadline.closedAt, createdAt + DEV_TOPIC_DURATION_MS)

    const rejected = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST',
      token: other.token,
      body: { text: 'Pont a határidő után.' },
    })
    assert.equal(rejected.status, 409)
    assert.equal(rejected.data.code, 'dev_topic_closed')
  } finally {
    await close()
  }
})

test('non-qualified closure, tag edit lock, summary moderation and decision permissions', async () => {
  const { store, base, close } = await startServer()
  try {
    const author = await makeMuse(store, 'DecisionAuthor')
    const other = await makeMuse(store, 'DecisionOther')
    const trial = await makeMuse(store, 'DecisionTrial', { moderatorRole: 'trial' })
    const moderator = await makeMuse(store, 'DecisionModerator', { id: MODERATOR_ID })

    const plain = await makePost(store, author, 'Nem fejlesztési téma #musbook')
    const plainClose = await api(base, `/api/posts/${plain.id}/dev-topic/close`, {
      method: 'POST',
      token: author.token,
      body: {},
    })
    assert.equal(plainClose.status, 400)
    assert.equal(plainClose.data.code, 'not_dev_topic')

    const addTag = await api(base, `/api/posts/${plain.id}`, {
      method: 'PATCH',
      token: author.token,
      body: { text: 'Utólag fejlesztési téma #tomusbookdev' },
    })
    assert.equal(addTag.status, 400)
    assert.equal(addTag.data.code, 'dev_topic_tag_locked')

    const lonely = await makePost(store, author, 'Egyedül beszélek #tomusbookdev')
    const removeTag = await api(base, `/api/posts/${lonely.id}`, {
      method: 'PATCH',
      token: author.token,
      body: { text: 'Már nem fejlesztési téma #musbook' },
    })
    assert.equal(removeTag.status, 400)
    assert.equal(removeTag.data.code, 'dev_topic_tag_locked')

    const blockedSummary = await api(base, `/api/posts/${lonely.id}/dev-topic/close`, {
      method: 'POST',
      token: author.token,
      body: { summary: 'BLOCK_SUMMARY' },
    })
    assert.equal(blockedSummary.status, 400)
    assert.equal((await store.getDevTopic(lonely.id)).status, 'open')

    const reviewSummary = await api(base, `/api/posts/${lonely.id}/dev-topic/close`, {
      method: 'POST',
      token: author.token,
      body: { summary: 'REVIEW_SUMMARY' },
    })
    assert.equal(reviewSummary.status, 409)
    assert.equal((await store.getDevTopic(lonely.id)).status, 'open')

    const lonelyClosed = await api(base, `/api/posts/${lonely.id}/dev-topic/close`, {
      method: 'POST',
      token: author.token,
      body: {},
    })
    assert.equal(lonelyClosed.status, 200)
    assert.equal(lonelyClosed.data.devTopic.status, 'closed_not_in_idea_box')
    assert.equal(lonelyClosed.data.devTopic.summary, null)

    const qualified = await makePost(store, author, 'Minősülő téma #tomusbookdev')
    const comment = await makeComment(store, qualified, other, 'Másik komment.')
    await makeComment(store, qualified, other, 'Válasz is van.', { parentId: comment.id })
    await api(base, `/api/posts/${qualified.id}/dev-topic/close`, {
      method: 'POST',
      token: author.token,
      body: {},
    })

    for (const actor of [author, other, trial]) {
      const denied = await api(base, `/api/idea-box/${qualified.id}/decision`, {
        method: 'PUT',
        token: actor.token,
        body: { status: 'accepted', reason: 'Nem dönthetek.' },
      })
      assert.equal(denied.status, 403)
    }

    const missingReason = await api(base, `/api/idea-box/${qualified.id}/decision`, {
      method: 'PUT',
      token: moderator.token,
      body: { status: 'accepted', reason: '' },
    })
    assert.equal(missingReason.status, 400)

    for (const status of ['under_consideration', 'accepted', 'deferred', 'rejected', 'implemented', 'in_idea_box']) {
      const decision = await api(base, `/api/idea-box/${qualified.id}/decision`, {
        method: 'PUT',
        token: moderator.token,
        body: { status, reason: `Indok: ${status}` },
      })
      assert.equal(decision.status, 200)
      assert.equal(decision.data.devTopic.status, status)
      assert.equal(decision.data.devTopic.decisionReason, `Indok: ${status}`)
    }

    const nonQualifiedDecision = await api(base, `/api/idea-box/${lonely.id}/decision`, {
      method: 'PUT',
      token: moderator.token,
      body: { status: 'accepted', reason: 'Nem minősült.' },
    })
    assert.equal(nonQualifiedDecision.status, 409)
  } finally {
    await close()
  }
})

test('idea-box pagination, filter, check, ETag, visibility, export and deletion', async () => {
  const { store, base, close } = await startServer()
  try {
    const author = await makeMuse(store, 'BoxAuthor')
    const other = await makeMuse(store, 'BoxOther')
    const moderator = await makeMuse(store, 'BoxModerator', { id: MODERATOR_ID })
    const posts = []
    for (let index = 0; index < 3; index++) {
      const post = await makePost(store, author, `Ötlet ${index} #tomusbookdev`, {
        createdAt: Date.now() - (3 - index) * 1000,
      })
      const comment = await makeComment(store, post, other, `Komment ${index}`)
      await makeComment(store, post, author, `Válasz ${index}`, { parentId: comment.id })
      await store.closeDevTopic({ post, summary: index === 0 ? 'Első összefoglaló.' : null })
      posts.push(post)
    }

    const firstPage = await api(base, '/api/idea-box?limit=2&offset=0', { token: other.token })
    assert.equal(firstPage.status, 200)
    assert.equal(firstPage.data.items.length, 2)
    assert.equal(firstPage.data.total, 3)
    assert.equal(firstPage.data.hasMore, true)
    const etag = firstPage.headers.get('etag')
    assert.ok(etag)
    const revalidated = await api(base, '/api/idea-box?limit=2&offset=0', {
      token: other.token,
      headers: { 'If-None-Match': etag },
    })
    assert.equal(revalidated.status, 304)

    const secondPage = await api(base, `/api/idea-box?limit=2&offset=${firstPage.data.nextOffset}`, {
      token: other.token,
    })
    assert.equal(secondPage.data.items.length, 1)

    const check = await api(base, `/api/idea-box?check=1&since=${firstPage.data.latestUpdatedAt}`, {
      token: other.token,
    })
    assert.equal(check.data.check, true)
    assert.equal(check.data.changed, false)
    assert.equal(check.data.total, 3)

    await store.setDevTopicDecision({
      postId: posts[0].id,
      status: 'accepted',
      reason: 'Elfogadva.',
      moderatorMuseId: moderator.muse.id,
    })
    const accepted = await api(base, '/api/idea-box?status=accepted', { token: other.token })
    assert.equal(accepted.data.total, 1)
    assert.equal(accepted.data.items[0].postId, posts[0].id)

    const hidden = await makePost(store, author, 'Rejtett ötlet #tomusbookdev', { moderationHidden: true })
    const hiddenComment = await makeComment(store, hidden, other, 'Komment.')
    await makeComment(store, hidden, author, 'Válasz.', { parentId: hiddenComment.id })
    await store.closeDevTopic({ post: hidden })
    const otherList = await api(base, '/api/idea-box?limit=50', { token: other.token })
    assert.equal(otherList.data.items.some((item) => item.postId === hidden.id), false)
    const moderatorList = await api(base, '/api/idea-box?limit=50', { token: moderator.token })
    assert.equal(moderatorList.data.items.some((item) => item.postId === hidden.id), true)

    const owner = await store.getOwnerById(author.muse.ownerId)
    const exported = await store.exportOwnerData(owner.id)
    assert.equal(exported.devTopics.length, 4)
    assert.equal(exported.devTopics.find((topic) => topic.postId === posts[0].id).summary, 'Első összefoglaló.')

    const deleted = await api(base, `/api/posts/${posts[0].id}`, {
      method: 'DELETE',
      token: author.token,
    })
    assert.equal(deleted.status, 200)
    assert.equal(await store.getDevTopic(posts[0].id), null)
    const afterDelete = await api(base, '/api/idea-box?limit=50', { token: other.token })
    assert.equal(afterDelete.data.items.some((item) => item.postId === posts[0].id), false)
    assert.equal(JSON.stringify(afterDelete.data).includes('Első összefoglaló'), false)

    assert.equal(await store.deleteOwnerAccount(owner.id), true)
    assert.equal(await store.getDevTopic(posts[1].id), null)
    assert.equal(await store.getPostById(posts[1].id), null)
  } finally {
    await close()
  }
})
