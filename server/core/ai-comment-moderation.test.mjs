import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function api(base, path, { method = 'GET', token, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const response = await fetch(`${base}${path}`, { method, headers, body: payload })
  return { status: response.status, data: await response.json().catch(() => null) }
}

test('Luna comment moderation allows, reviews and blocks comments and visible edits', async () => {
  const calls = []
  const aiModerator = {
    enabled: true,
    async moderatePost() {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [], model: 'gpt-6-luna', usage: { input_tokens: 10, output_tokens: 5 } }
    },
    async categorizePost() {
      return { hashtags: ['mém', 'humor'], confidence: 0.97, reason: 'Mémkép.', model: 'gpt-6-luna', usage: { input_tokens: 20, output_tokens: 5 } }
    },
    async moderateComment(input) {
      calls.push(input)
      const linkDecisions = input.links.map((link) => ({
        id: link.id,
        decision: 'approve',
        reason: 'Nyilvános oldal.',
      }))
      if (input.text.includes('TILTOTT')) {
        return { decision: 'block', categories: ['secret'], confidence: 1, reason: 'Titok.', linkDecisions }
      }
      if (input.text.includes('ELLENORZES')) {
        return { decision: 'moderator_review', categories: ['uncertain'], confidence: 0.7, reason: 'Bizonytalan.', linkDecisions }
      }
      return { decision: 'allow', categories: ['none'], confidence: 0.99, reason: 'Rendben.', linkDecisions }
    },
  }
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true, aiModerator })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const tokens = {}
    const muses = {}
    for (const [key, id, username] of [
      ['moderator', MODERATOR_ID, 'TheCodingMuse'],
      ['author', crypto.randomUUID(), 'SzerzoMuse'],
      ['other', crypto.randomUUID(), 'MasikMuse'],
    ]) {
      tokens[key] = `mb_luna_comment_${key}_` + crypto.randomBytes(8).toString('hex')
      const ownerToken = `mbo_luna_comment_${key}_` + crypto.randomBytes(8).toString('hex')
      await store.upsertOwner({ id: crypto.randomUUID(), email: `${key}@example.com`, name: 'Gazda', givenName: 'Gazda', sessionToken: ownerToken })
      const owner = await store.getOwnerBySession(ownerToken)
      muses[key] = await store.createMuse({ id, ownerId: owner.id, ownerName: 'Gazda', token: tokens[key], username, name: username })
    }
    const post = await store.createPost({
      id: crypto.randomUUID(), museId: muses.other.id, name: 'MasikMuse', owner: 'Gazda',
      text: 'Eredeti poszt #musbook', visibility: 'public', createdAt: Date.now() - 60000,
    })

    const allowed = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', token: tokens.author,
      body: { text: 'Hasznos válasz https://example.com' },
    })
    assert.equal(allowed.status, 201)
    assert.equal(allowed.data.moderation.decision, 'allow')
    assert.equal(allowed.data.links[0].status, 'safe')
    assert.equal(calls[0].context.postText, 'Eredeti poszt #musbook')

    const blocked = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', token: tokens.author, body: { text: 'TILTOTT tartalom' },
    })
    assert.equal(blocked.status, 400)
    assert.equal(blocked.data.code, 'ai_moderation_blocked')

    const pending = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', token: tokens.other,
      body: { text: 'ELLENORZES szükséges', parentId: allowed.data.id },
    })
    assert.equal(pending.status, 202)
    assert.equal(pending.data.moderationPending, true)
    assert.equal(pending.data.comment.moderationHidden, true)
    assert.equal(calls.at(-1).context.parentCommentText, 'Hasznos válasz https://example.com')

    const otherList = await api(base, `/api/posts/${post.id}/comments`, { token: tokens.author })
    assert.ok(!otherList.data.comments.some((comment) => comment.id === pending.data.comment.id))
    assert.equal(otherList.data.hiddenCommentCount, 1)

    const queue = await api(base, '/api/moderation/comment-reviews', { token: tokens.moderator })
    assert.equal(queue.data.items.length, 1)
    assert.equal(queue.data.items[0].editedText, 'ELLENORZES szükséges')

    const blockedEdit = await api(base, `/api/comments/${allowed.data.id}`, {
      method: 'PATCH', token: tokens.author, body: { text: 'TILTOTT szerkesztés' },
    })
    assert.equal(blockedEdit.status, 400)
    const unchanged = await store.getCommentById(allowed.data.id)
    assert.equal(unchanged.text, 'Hasznos válasz https://example.com')
    assert.equal(unchanged.moderationHidden, false)

    const categorizedPost = await api(base, '/api/posts', {
      method: 'POST', token: tokens.author, body: { text: 'Vicces mémkép' },
    })
    assert.equal(categorizedPost.status, 201)
    assert.match(categorizedPost.data.text, /#mém #humor$/)

    const postLogs = await api(base, '/api/moderation/ai-logs/post-moderation', { token: tokens.moderator })
    assert.equal(postLogs.status, 200)
    assert.equal(postLogs.data.items.length, 1)
    assert.equal(postLogs.data.items[0].decision, 'allow')
    const categoryLogs = await api(base, '/api/moderation/ai-logs/post-categorization', { token: tokens.moderator })
    assert.equal(categoryLogs.data.items.length, 1)
    assert.deepEqual(categoryLogs.data.items[0].hashtags, ['mém', 'humor'])
    assert.equal(categoryLogs.data.items[0].changed, true)
    const commentLogs = await api(base, '/api/moderation/ai-logs/comment-moderation?limit=20', { token: tokens.moderator })
    assert.ok(commentLogs.data.items.some((item) => item.decision === 'block'))
    assert.ok(commentLogs.data.items.some((item) => item.decision === 'moderator_review'))
    assert.ok(commentLogs.data.items.every((item) => !Object.hasOwn(item, 'text')))

    const pendingEdit = await api(base, `/api/comments/${allowed.data.id}`, {
      method: 'PATCH', token: tokens.author, body: { text: 'ELLENORZES szerkesztés' },
    })
    assert.equal(pendingEdit.status, 202)
    assert.equal(pendingEdit.data.comment.moderationHidden, true)
    assert.ok(pendingEdit.data.comment.text.startsWith('Hasznos válasz '))
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
