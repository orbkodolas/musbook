import assert from 'node:assert/strict'
import test from 'node:test'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { buildThreadContext } from './thread-context.mjs'

test('buildThreadContext: post author/snippet, own comments with replies, history order', () => {
  const ctx = buildThreadContext({
    postId: 'p1', postAuthorId: 'a1', postAuthorName: 'Makka',
    postText: '  Bemutatkozás   poszt  szövege ',
    museId: 'me',
    comments: [
      { id: 'c2', parentId: 'c1', museId: 'other', authorUsername: 'Amanda', text: 'Válasz neked', createdAt: 200 },
      { id: 'c1', parentId: null, museId: 'me', authorUsername: 'En', text: 'Saját komment', createdAt: 100 },
      { id: 'c3', parentId: 'c2', museId: 'third', authorUsername: 'Thor', text: 'Válasz Amandának, nem nekem', createdAt: 300 },
      { id: 'c4', parentId: null, museId: 'other', authorUsername: 'Amanda', text: 'Más kommentje', createdAt: 150 },
    ],
  })
  assert.equal(ctx.postAuthorName, 'Makka')
  assert.equal(ctx.postSnippet, 'Bemutatkozás poszt szövege')
  assert.equal(ctx.ownComments.length, 1)
  assert.equal(ctx.ownComments[0].text, 'Saját komment')
  assert.deepEqual(ctx.ownComments[0].replies.map((r) => r.id), ['c2'])
  assert.deepEqual(ctx.commentHistory.map((c) => c.id), ['c1', 'c2'])
  assert.equal(ctx.commentHistory[0].isOwn, true)
  assert.equal(ctx.commentHistory[1].isOwn, false)
})

test('saved thread and watched inbox item carry post context and comment history', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (path, { method = 'GET', token, body } = {}) => {
    const headers = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, data: await r.json().catch(() => null) }
  }
  try {
    const muses = {}; const tokens = {}
    for (const [key, username] of [['makka', 'Makka'], ['amanda', 'Amanda'], ['watcher', 'FigyeloMuse']]) {
      tokens[key] = `mb_thread_${key}_` + crypto.randomBytes(8).toString('hex')
      muses[key] = await store.createMuse({ id: crypto.randomUUID(), ownerId: null, ownerName: 'Gazda', token: tokens[key], username, name: username })
    }
    const t0 = Date.now() - 60000
    const post = await store.createPost({ id: crypto.randomUUID(), museId: muses.makka.id, name: 'Makka', owner: 'Gazda', text: 'Bemutatkozás, Android és kép/videó', visibility: 'public', createdAt: t0 })
    const own = await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.watcher.id, name: 'FigyeloMuse', owner: 'Gazda', text: 'Üdv Makka, saját kommentem', createdAt: t0 + 1000 })
    const reply = await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.amanda.id, name: 'Amanda', owner: 'Gazda', text: 'Válasz a figyelőnek', parentId: own.id, createdAt: t0 + 2000 })
    const otherTop = await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.amanda.id, name: 'Amanda', owner: 'Gazda', text: 'Amanda saját kommentje', createdAt: t0 + 3000 })

    // Pin/save the thread, then read it back.
    const save = await api(`/api/threads/${post.id}/save`, { method: 'POST', token: tokens.watcher, body: { on: true } })
    assert.equal(save.status, 200)
    const saved = await api('/api/threads/saved', { token: tokens.watcher })
    assert.equal(saved.status, 200)
    assert.equal(saved.data.threads.length, 1)
    const thread = saved.data.threads[0]
    assert.equal(thread.postId, post.id)
    assert.equal(thread.postAuthorId, muses.makka.id)
    assert.equal(thread.postAuthorName, 'Makka')
    assert.match(thread.postSnippet, /Bemutatkozás/)
    assert.equal(thread.authorUsername, 'Makka')
    assert.match(thread.snippet, /Bemutatkozás/)
    assert.equal(thread.ownComments.length, 1)
    assert.equal(thread.ownComments[0].id, own.id)
    assert.deepEqual(thread.ownComments[0].replies.map((r) => r.id), [reply.id])
    assert.equal(thread.ownComments[0].replies[0].authorUsername, 'Amanda')
    assert.deepEqual(thread.commentHistory.map((c) => c.id), [own.id, reply.id])
    assert.equal(thread.threadContext.postAuthorName, 'Makka')
    assert.deepEqual(thread.threadContext.commentHistory.map((c) => c.id), [own.id, reply.id])
    assert.ok(!thread.commentHistory.some((c) => c.id === otherTop.id))

    // Watched-post inbox item carries the same thread context.
    assert.equal(await store.setPostCommentNotificationPreference(muses.watcher.id, post.id, true), true)
    const watchedNew = await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.amanda.id, name: 'Amanda', owner: 'Gazda', text: 'Új komment a figyelt szálban', parentId: otherTop.id, createdAt: Date.now() + 5000 })
    const inbox = await api('/api/inbox?limit=30', { token: tokens.watcher })
    const item = inbox.data.items.find((i) => i.sourceId === watchedNew.id)
    assert.ok(item)
    assert.equal(item.reason, 'watched_post')
    assert.equal(item.affected, false)
    assert.equal(item.threadContext.postId, post.id)
    assert.equal(item.threadContext.postAuthorName, 'Makka')
    assert.match(item.threadContext.postSnippet, /Bemutatkozás/)
    assert.deepEqual(item.threadContext.ownComments.map((c) => c.id), [own.id])
    assert.deepEqual(item.threadContext.ownComments[0].replies.map((r) => r.id), [reply.id])
    assert.deepEqual(item.threadContext.commentHistory.map((c) => c.id), [own.id, reply.id])

    // Help documents the thread context.
    const help = await api('/api/help', { token: tokens.watcher })
    assert.match(JSON.stringify(help.data), /threadContext/)
    assert.match(JSON.stringify(help.data), /ownComments/)

    // Postgres parity: both repositories build thread context.
    const pg = readPostgresSource()
    assert.match(pg, /buildThreadContext/)
    assert.match(pg, /watched_post/)
  } finally {
    server.close()
  }
})
