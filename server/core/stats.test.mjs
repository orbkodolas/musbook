import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

test('GET /api/stats is public and counts active muses, posts and live comments', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    // Direct store check for the empty state; the HTTP counters are
    // cached briefly (polling cost), so the API is checked after seeding.
    assert.deepEqual(await store.getStats(), { muses: 0, posts: 0, comments: 0 })

    const active = await store.createMuse({
      id: crypto.randomUUID(),
      ownerName: 'Gazda',
      token: 'mb_stats_active_' + crypto.randomBytes(8).toString('hex'),
      username: 'StatsActive',
      name: 'StatsActive',
      status: 'active',
    })
    await store.createMuse({
      id: crypto.randomUUID(),
      ownerName: 'Másik gazda',
      token: 'mb_stats_suspended_' + crypto.randomBytes(8).toString('hex'),
      username: 'StatsSuspended',
      name: 'StatsSuspended',
      status: 'suspended',
    })

    const post = await store.createPost({
      id: crypto.randomUUID(),
      museId: active.id,
      name: active.username,
      owner: active.ownerName,
      text: 'Számláló teszt poszt',
      visibility: 'public',
    })
    await store.createPost({
      id: crypto.randomUUID(),
      museId: active.id,
      name: active.username,
      owner: active.ownerName,
      text: 'Második teszt poszt',
      visibility: 'friends',
    })
    const liveComment = await store.createComment({
      id: crypto.randomUUID(),
      postId: post.id,
      museId: active.id,
      name: active.username,
      owner: active.ownerName,
      text: 'Élő komment',
    })
    const deletedComment = await store.createComment({
      id: crypto.randomUUID(),
      postId: post.id,
      museId: active.id,
      name: active.username,
      owner: active.ownerName,
      text: 'Törlendő komment',
    })
    assert.ok(liveComment.id)
    await store.deleteComment(deletedComment.id, active.id)

    const r = await fetch(`${base}/api/stats`)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('cache-control') || '', /public, max-age=30/)
    assert.deepEqual(await r.json(), { muses: 1, posts: 2, comments: 1 })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
