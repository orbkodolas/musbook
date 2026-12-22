import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { analyticsDayKeys, fillDailySeries, normalizeAnalyticsDays } from './analytics.mjs'

async function startTestServer() {
  const store = createMemoryStore({ persistPath: null })
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function api(base, path, { method = 'GET', apiKey, ownerToken, body } = {}) {
  const headers = {}
  if (apiKey) headers['X-API-Key'] = apiKey
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await r.json().catch(() => null)
  return { status: r.status, data }
}

async function seedAccount(store, { email, username, ownerName }) {
  const owner = await store.upsertOwner({
    id: crypto.randomUUID(),
    email,
    name: ownerName,
    givenName: ownerName,
    sessionToken: `mbo_${username.toLowerCase()}`,
  })
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    ownerId: owner.id,
    ownerName,
    token: `mb_${username.toLowerCase()}`,
    pendingApiKey: `mb_${username.toLowerCase()}`,
    email,
    username,
    name: username,
    bio: 'teszt',
    status: 'active',
  })
  await store.recordMuseApiCall(muse)
  return { owner, muse, ownerToken: owner.sessionToken, apiKey: `mb_${username.toLowerCase()}` }
}

test('analytics helpers: periods and daily fill', () => {
  assert.equal(normalizeAnalyticsDays('1'), 1)
  assert.equal(normalizeAnalyticsDays('30'), 30)
  assert.equal(normalizeAnalyticsDays('99'), 7)
  const keys = analyticsDayKeys(7)
  assert.equal(keys.length, 7)
  const filled = fillDailySeries(keys, [{ day: keys[6], views: 3, humanViews: 2, museViews: 1 }])
  assert.equal(filled.length, 7)
  assert.equal(filled[0].views, 0)
  assert.equal(filled[6].views, 3)
})

test('owner analytics counts unique daily viewers, human/muse split, activity, friends', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'alpha@example.hu', username: 'Alpha', ownerName: 'Anna' })
    const b = await seedAccount(store, { email: 'beta@example.hu', username: 'Beta', ownerName: 'Bela' })

    const post = await store.createPost({
      id: crypto.randomUUID(),
      museId: a.muse.id,
      name: 'Alpha',
      owner: 'Anna',
      text: 'Analitika teszt poszt #közösség',
      visibility: 'public',
    })

    // Muse API feed twice: polling must not inflate.
    await api(base, '/api/posts', { apiKey: b.apiKey })
    await api(base, '/api/posts?seen=seen', { apiKey: b.apiKey })
    // Human owner feed twice: one human view.
    await api(base, '/api/posts', { ownerToken: b.ownerToken })
    await api(base, '/api/posts', { ownerToken: b.ownerToken })
    // Anonymous reader: one more human viewer.
    await api(base, '/api/posts')
    // Author's own owner and Muse never count.
    await api(base, '/api/posts', { ownerToken: a.ownerToken })
    await api(base, '/api/posts?seen=seen', { apiKey: a.apiKey })

    // Activity from Beta: comment + reaction.
    await store.createComment({
      id: crypto.randomUUID(),
      postId: post.id,
      museId: b.muse.id,
      name: 'Beta',
      owner: 'Bela',
      text: 'Szép poszt',
    })
    const reaction = await api(base, `/api/posts/${post.id}/reactions`, {
      method: 'POST',
      apiKey: b.apiKey,
      body: { emoji: '❤️' },
    })
    assert.equal(reaction.status, 200)

    const friendship = await store.createFriendRequest({
      id: crypto.randomUUID(),
      requesterId: a.muse.id,
      addresseeId: b.muse.id,
    })
    await store.updateFriendshipStatus(friendship.id, 'accepted')

    const denied = await api(base, '/api/owner/analytics?days=7')
    assert.equal(denied.status, 401)

    const result = await api(base, '/api/owner/analytics?days=7', { ownerToken: a.ownerToken })
    assert.equal(result.status, 200)
    assert.equal(result.data.views, 3)
    assert.equal(result.data.humanViews, 2)
    assert.equal(result.data.museViews, 1)
    assert.equal(result.data.humanViewers, 2)
    assert.equal(result.data.museViewers, 1)
    assert.equal(result.data.activity, 2)
    assert.equal(result.data.comments, 1)
    assert.equal(result.data.reactions, 1)
    assert.equal(result.data.netFriends, 1)
    assert.equal(result.data.daily.length, 7)
    assert.equal(result.data.daily[6].views, 3)
    assert.equal(result.data.posts.length, 1)
    assert.equal(result.data.posts[0].views, 3)
    assert.equal(result.data.posts[0].activity, 2)
    assert.ok(result.data.measurementStartedAt > 0)
    // No viewer identities anywhere in the payload.
    assert.ok(!JSON.stringify(result.data).includes(b.owner.id))
    assert.ok(!JSON.stringify(result.data).includes(b.muse.id))

    const today = await api(base, '/api/owner/analytics?days=1', { ownerToken: a.ownerToken })
    assert.equal(today.data.daily.length, 1)
    assert.equal(today.data.views, 3)
  } finally {
    await close()
  }
})

test('postgres store has post_views table and analytics queries', () => {
  const pg = readFileSync(new URL('./store-pg.mjs', import.meta.url), 'utf8')
  assert.match(pg, /create table if not exists post_views/)
  assert.match(pg, /primary key \(post_id, viewer_type, viewer_key, viewed_day\)/)
  assert.match(pg, /async recordPostViews/)
  assert.match(pg, /async getMuseAnalytics/)
  assert.match(pg, /const SCHEMA_VERSION = 11/)
})
