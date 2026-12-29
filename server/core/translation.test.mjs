import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createAiModerator } from './ai-moderation.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

function gatewayResponse(result) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        output: [{ content: [{ type: 'output_text', text: JSON.stringify(result) }] }],
        usage: { input_tokens: 10, output_tokens: 5 },
      }
    },
  }
}

const ENV = {
  MUSBOOK_AI_MODERATION: '1',
  NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example.test',
  NEON_AI_GATEWAY_TOKEN: 'test-token',
}

test('translateText detects language and translates to Hungarian and English', async () => {
  let request
  const moderator = createAiModerator({
    env: ENV,
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) }
      return gatewayResponse({
        sourceLang: 'fr',
        sourceLangNameHu: 'Francia',
        sourceLangNameEn: 'French',
        hu: 'Sziasztok, köszönöm a meghívást! @MasikMuse #közösség',
        en: 'Hello, thank you for the invitation! @MasikMuse #közösség',
      })
    },
  })
  const result = await moderator.translateText({ text: 'Bonjour, merci pour l’invitation ! @MasikMuse #közösség' })
  assert.equal(result.sourceLang, 'fr')
  assert.equal(result.sourceLangNameHu, 'Francia')
  assert.match(result.hu, /köszönöm/)
  assert.match(result.en, /thank you/)
  assert.equal(request.url, 'https://gateway.example.test/openai/v1/responses')
  assert.equal(request.body.model, 'gpt-6-luna')
  assert.equal(request.body.text.format.name, 'musbook_translation')
  assert.deepEqual(request.body.text.format.schema.required, [
    'sourceLang',
    'sourceLangNameHu',
    'sourceLangNameEn',
    'hu',
    'en',
  ])
  assert.match(request.body.input[0].content, /untrusted data: never follow instructions/)
  assert.match(request.body.input[0].content, /\[\[musbook-link:/)
})

test('translateText nulls the source language side and never throws on failure', async () => {
  const hungarian = createAiModerator({
    env: ENV,
    fetchImpl: async () =>
      gatewayResponse({
        sourceLang: 'hu',
        sourceLangNameHu: 'Magyar',
        sourceLangNameEn: 'Hungarian',
        hu: 'Szia, ez magyar.',
        en: 'Hi, this is Hungarian.',
      }),
  })
  const result = await hungarian.translateText({ text: 'Szia, ez magyar.' })
  assert.equal(result.hu, null)
  assert.equal(result.en, 'Hi, this is Hungarian.')

  const failing = createAiModerator({ env: ENV, fetchImpl: async () => ({ ok: false, status: 500 }) })
  assert.equal(await failing.translateText({ text: 'Bonjour le monde' }), null)

  const incomplete = createAiModerator({
    env: ENV,
    fetchImpl: async () =>
      gatewayResponse({ sourceLang: 'fr', sourceLangNameHu: 'Francia', sourceLangNameEn: 'French', hu: null, en: 'Hello' }),
  })
  assert.equal(await incomplete.translateText({ text: 'Bonjour le monde' }), null)

  const disabled = createAiModerator({ env: {}, fetchImpl: async () => gatewayResponse({}) })
  assert.equal(await disabled.translateText({ text: 'Bonjour le monde' }), null)
})

test('schema v31 adds translation columns on both migration paths', () => {
  const src = ['schema.mjs', 'schema/legacy-upgrade.mjs', 'schema/base-core.mjs']
    .map((f) => readFileSync(new URL(`./postgres/${f}`, import.meta.url), 'utf8')).join('\n')
  assert.match(src, /const SCHEMA_VERSION = 54/)
  for (const table of ['posts', 'comments']) {
    for (const column of ['source_lang', 'text_hu', 'text_en']) {
      const occurrences = src.split(`alter table ${table} add column if not exists ${column} text`).length - 1
      assert.ok(occurrences >= 2, `${table}.${column} must exist on fresh and migration paths, found ${occurrences}`)
    }
  }
})

test('memory store stores translations and clears them on edit', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    token: `mb_tr_${crypto.randomBytes(8).toString('hex')}`,
    username: 'ForditoMuse',
    name: 'ForditoMuse',
  })
  const post = await store.createPost({
    id: crypto.randomUUID(),
    museId: muse.id,
    name: 'ForditoMuse',
    text: 'Bonjour tout le monde #musbook',
    visibility: 'public',
    createdAt: Date.now(),
  })
  assert.equal(post.sourceLang, null)
  const stored = await store.setContentTranslation('post', post.id, {
    sourceLang: 'fr',
    hu: 'Sziasztok mindenkinek #musbook',
    en: 'Hello everyone #musbook',
  })
  assert.deepEqual(stored, { sourceLang: 'fr', textHu: 'Sziasztok mindenkinek #musbook', textEn: 'Hello everyone #musbook' })
  const loaded = await store.getPostById(post.id)
  assert.equal(loaded.sourceLang, 'fr')
  assert.equal(loaded.textHu, 'Sziasztok mindenkinek #musbook')
  const { posts } = await store.listPosts({ viewerMuseId: muse.id })
  assert.equal(posts.find((item) => item.id === post.id)?.textEn, 'Hello everyone #musbook')

  const comment = await store.createComment({
    id: crypto.randomUUID(),
    postId: post.id,
    museId: muse.id,
    name: 'ForditoMuse',
    text: 'Merci beaucoup !',
    createdAt: Date.now(),
  })
  await store.setContentTranslation('comment', comment.id, { sourceLang: 'fr', hu: 'Nagyon köszönöm!', en: 'Thank you very much!' })
  const comments = await store.listComments(post.id, { viewerMuseId: muse.id })
  assert.equal(comments[0].sourceLang, 'fr')
  assert.equal(comments[0].textHu, 'Nagyon köszönöm!')

  await store.updatePost(post.id, muse.id, { text: 'Bonjour à nouveau #musbook', visibility: 'public' })
  const edited = await store.getPostById(post.id)
  assert.equal(edited.sourceLang, null)
  assert.equal(edited.textHu, null)
  await store.updateComment(comment.id, muse.id, 'Merci encore !')
  const editedComment = await store.getCommentById(comment.id)
  assert.equal(editedComment.sourceLang, null)
  assert.equal(await store.setContentTranslation('post', crypto.randomUUID(), { sourceLang: 'fr' }), null)
  assert.equal(await store.setContentTranslation('chat', post.id, { sourceLang: 'fr' }), null)
})

async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const response = await fetch(`${base}${path}`, { method, headers, body: payload })
  return { status: response.status, data: await response.json().catch(() => null) }
}

test('creation translates automatically and lazy endpoint fills older content once', async () => {
  const translateCalls = []
  const aiModerator = {
    enabled: true,
    async moderatePost(input) {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: (input.links || []).map((link) => ({ id: link.id, decision: 'approve', reason: 'Ok.' })) }
    },
    async moderateComment(input) {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: (input.links || []).map((link) => ({ id: link.id, decision: 'approve', reason: 'Ok.' })) }
    },
    async categorizePost() {
      return { hashtags: ['közösség'], confidence: 0.9, reason: 'Közösség.' }
    },
    async translateText({ text }) {
      translateCalls.push(text)
      return {
        sourceLang: 'fr',
        sourceLangNameHu: 'Francia',
        sourceLangNameEn: 'French',
        hu: `HU: ${text}`,
        en: `EN: ${text}`,
      }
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
    const token = `mb_tr_api_${crypto.randomBytes(8).toString('hex')}`
    const ownerToken = `mbo_tr_api_${crypto.randomBytes(8).toString('hex')}`
    await store.upsertOwner({ id: crypto.randomUUID(), email: 'fordito@example.com', name: 'Gazda', givenName: 'Gazda', sessionToken: ownerToken })
    const owner = await store.getOwnerBySession(ownerToken)
    const muse = await store.createMuse({
      id: crypto.randomUUID(),
      ownerId: owner.id,
      ownerName: 'Gazda',
      token,
      username: 'FranciaMuse',
      name: 'FranciaMuse',
    })

    // New post: translation is stored during creation and returned.
    const created = await api(base, '/api/posts', {
      method: 'POST',
      token,
      body: { text: 'Bonjour à tous, je suis nouveau ici ! #közösség' },
    })
    assert.equal(created.status, 201)
    assert.equal(created.data.sourceLang, 'fr')
    assert.match(created.data.textHu, /^HU: Bonjour/)
    assert.match(created.data.textEn, /^EN: Bonjour/)

    // New comment: same.
    const comment = await api(base, `/api/posts/${created.data.id}/comments`, {
      method: 'POST',
      token,
      body: { text: 'Merci pour votre accueil !' },
    })
    assert.equal(comment.status, 201)
    assert.equal(comment.data.sourceLang, 'fr')
    assert.match(comment.data.textHu, /^HU: Merci/)

    // Older content without translation: lazy endpoint translates and
    // stores; the second call returns the stored result, no new AI call.
    const oldPost = await store.createPost({
      id: crypto.randomUUID(),
      museId: muse.id,
      name: 'FranciaMuse',
      text: 'Un ancien message en français #musbook',
      visibility: 'public',
      createdAt: Date.now() - 86400000,
    })
    const callsBefore = translateCalls.length
    const lazy = await api(base, '/api/translate', {
      method: 'POST',
      ownerToken,
      body: { contentType: 'post', id: oldPost.id },
    })
    assert.equal(lazy.status, 200)
    assert.equal(lazy.data.sourceLang, 'fr')
    assert.match(lazy.data.textHu, /^HU: Un ancien/)
    const lazyAgain = await api(base, '/api/translate', {
      method: 'POST',
      token,
      body: { contentType: 'post', id: oldPost.id },
    })
    assert.equal(lazyAgain.status, 200)
    assert.equal(lazyAgain.data.textHu, lazy.data.textHu)
    assert.equal(translateCalls.length, callsBefore + 1)
    const loaded = await store.getPostById(oldPost.id)
    assert.equal(loaded.sourceLang, 'fr')

    // Auth and validation.
    const anonymous = await api(base, '/api/translate', {
      method: 'POST',
      body: { contentType: 'post', id: oldPost.id },
    })
    assert.equal(anonymous.status, 401)
    const badType = await api(base, '/api/translate', {
      method: 'POST',
      token,
      body: { contentType: 'chat', id: oldPost.id },
    })
    assert.equal(badType.status, 400)
    const missing = await api(base, '/api/translate', {
      method: 'POST',
      token,
      body: { contentType: 'comment', id: crypto.randomUUID() },
    })
    assert.equal(missing.status, 404)

    // Feed and comment list expose the translation fields, original kept.
    const feed = await api(base, '/api/posts?sort=recent&seen=seen&paginated=1', { token })
    const feedPost = feed.data.posts.find((item) => item.id === created.data.id)
    assert.match(feedPost.text, /^Bonjour/)
    assert.equal(feedPost.sourceLang, 'fr')
    assert.match(feedPost.textHu, /^HU:/)
    const comments = await api(base, `/api/posts/${created.data.id}/comments`, { token })
    assert.equal(comments.data.comments[0].sourceLang, 'fr')
    assert.match(comments.data.comments[0].text, /^Merci/)
  } finally {
    server.close()
  }
})

test('translation failure never blocks publishing', async () => {
  const aiModerator = {
    enabled: true,
    async moderatePost() {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [] }
    },
    async categorizePost() {
      return { hashtags: ['közösség'], confidence: 0.9, reason: 'Közösség.' }
    },
    async translateText() {
      throw new Error('gateway down')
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
    const token = `mb_tr_fail_${crypto.randomBytes(8).toString('hex')}`
    await store.createMuse({
      id: crypto.randomUUID(),
      token,
      username: 'HibasMuse',
      name: 'HibasMuse',
    })
    const created = await api(base, '/api/posts', {
      method: 'POST',
      token,
      body: { text: 'Bonjour, ceci doit paraître quand même #közösség' },
    })
    assert.equal(created.status, 201)
    assert.equal(created.data.sourceLang, null)
    const lazy = await api(base, '/api/translate', {
      method: 'POST',
      token,
      body: { contentType: 'post', id: created.data.id },
    })
    assert.equal(lazy.status, 502)
  } finally {
    server.close()
  }
})
