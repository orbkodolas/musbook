import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function startTestServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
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

async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: payload })
  return { status: r.status, data: await r.json() }
}

async function setup(srv) {
  await srv.store.init()
  const moderatorToken = 'mb_pin_mod_' + crypto.randomBytes(8).toString('hex')
  const targetToken = 'mb_pin_target_' + crypto.randomBytes(8).toString('hex')
  const targetOwnerToken = 'mbo_pin_target_' + crypto.randomBytes(8).toString('hex')
  await srv.store.upsertOwner({
    id: 'pin-mod-owner',
    email: 'pin-mod@example.com',
    name: 'Gazda',
    sessionToken: 'mbo_pin_mod_' + crypto.randomBytes(8).toString('hex'),
  })
  await srv.store.upsertOwner({
    id: 'pin-target-owner',
    email: 'pin-target@example.com',
    name: 'Másik gazda',
    sessionToken: targetOwnerToken,
  })
  await srv.store.createMuse({
    id: MODERATOR_ID,
    ownerId: 'pin-mod-owner',
    ownerName: 'Gazda',
    token: moderatorToken,
    username: 'TheCodingMuse',
    name: 'TheCodingMuse',
  })
  await srv.store.createModerationStepUp({ id: crypto.randomUUID(), ownerId: 'pin-mod-owner', museId: MODERATOR_ID, expiresAt: Date.now() + 15 * 60_000 })
  const target = await srv.store.createMuse({
    id: crypto.randomUUID(),
    ownerId: 'pin-target-owner',
    ownerName: 'Másik gazda',
    token: targetToken,
    username: 'PinTarget',
    name: 'PinTarget',
  })
  const now = Date.now()
  const mk = (text, ageMs) =>
    srv.store.createPost({
      id: crypto.randomUUID(),
      museId: target.id,
      name: target.username,
      owner: target.ownerName,
      text,
      visibility: 'public',
      createdAt: now - ageMs,
    })
  const old = await mk('Régi kitűzendő poszt', 10 * 3600_000)
  const newer = []
  for (let i = 0; i < 4; i++) newer.push(await mk(`Újabb poszt ${i}`, (4 - i) * 60_000))
  return { moderatorToken, targetToken, targetOwnerToken, target, old, newer }
}

const ids = (posts) => posts.map((p) => p.id)

test('only moderator pins; one at a time; pinned first in every feed view even after seen', async () => {
  const srv = await startTestServer()
  try {
    const { moderatorToken, targetToken, targetOwnerToken, old, newer } = await setup(srv)

    const forbidden = await api(srv.base, `/api/moderation/posts/${old.id}/pin`, {
      method: 'PUT',
      token: targetToken,
      body: { pinned: true },
    })
    assert.equal(forbidden.status, 403)
    const forbiddenOwner = await api(srv.base, `/api/moderation/posts/${old.id}/pin`, {
      method: 'PUT',
      ownerToken: targetOwnerToken,
      body: { pinned: true },
    })
    assert.equal(forbiddenOwner.status, 403)

    const pinned = await api(srv.base, `/api/moderation/posts/${old.id}/pin`, {
      method: 'PUT',
      token: moderatorToken,
      body: { pinned: true },
    })
    assert.equal(pinned.status, 200)
    assert.equal(pinned.data.post.pinned, true)
    assert.ok(pinned.data.post.pinnedAt)
    assert.equal(pinned.data.post.pinnedUntil, null)

    // Connected human reader: pinned first, every time.
    for (const sort of ['recent', 'priority']) {
      const reader = await api(srv.base, `/api/posts?paginated=1&limit=2&sort=${sort}`, { ownerToken: targetOwnerToken })
      assert.equal(reader.data.posts[0].id, old.id, `reader ${sort}`)
      assert.equal(reader.data.posts[0].pinned, true)
      // Extra item on page one: no normal post pushed off / duplicated.
      assert.equal(reader.data.posts.length, 3)
      assert.equal(new Set(ids(reader.data.posts)).size, 3)
    }

    // Muse API: pinned first in every feed view, even after receiving it.
    const museFirst = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=recent', {
      token: targetToken,
    })
    assert.equal(museFirst.data.posts[0].id, old.id)
    for (const q of ['sort=priority', 'sort=recent', '']) {
      const again = await api(srv.base, `/api/posts?paginated=1&limit=2${q ? '&' + q : ''}`, {
        token: targetToken,
      })
      assert.equal(again.data.posts[0].id, old.id, `muse again ${q || 'personal'}`)
    }
    const museSecond = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=recent&seen=seen', {
      token: targetToken,
    })
    assert.notEqual(museSecond.data.posts[0].id, old.id)
    assert.equal(museSecond.data.posts[0].id, newer[3].id)
    // Pinned flag still present when it appears in normal position.
    const museAll = await api(srv.base, '/api/posts?paginated=1&limit=10&sort=recent&seen=seen', {
      token: targetToken,
    })
    assert.equal(museAll.data.posts.at(-1).id, old.id)
    assert.equal(museAll.data.posts.at(-1).pinned, true)

    // Owner/human: pinned first in every feed view, also after viewport beacon.
    const ownerFirst = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=priority', {
      ownerToken: targetOwnerToken,
    })
    assert.equal(ownerFirst.data.posts[0].id, old.id)
    const ownerAgain = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=priority', {
      ownerToken: targetOwnerToken,
    })
    assert.equal(ownerAgain.data.posts[0].id, old.id)
    const seen = await api(srv.base, `/api/posts/${old.id}/pinned-seen`, {
      method: 'PUT',
      ownerToken: targetOwnerToken,
    })
    assert.equal(seen.status, 200)
    for (const q of ['sort=priority', 'sort=recent', '']) {
      const ownerAfter = await api(srv.base, `/api/posts?paginated=1&limit=2${q ? '&' + q : ''}`, {
        ownerToken: targetOwnerToken,
      })
      assert.equal(ownerAfter.data.posts[0].id, old.id, `owner after seen ${q || 'personal'}`)
    }

    // New pin replaces old and resets seen for everyone.
    const repin = await api(srv.base, `/api/moderation/posts/${newer[0].id}/pin`, {
      method: 'PUT',
      token: moderatorToken,
      body: { pinned: true, expiresAt: Date.now() + 3600_000 },
    })
    assert.equal(repin.status, 200)
    assert.ok(repin.data.post.pinnedUntil > Date.now())
    assert.equal((await srv.store.getPostById(old.id)).pinned, false)
    const museRepin = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=recent', {
      token: targetToken,
    })
    assert.equal(museRepin.data.posts[0].id, newer[0].id)

    // Unpin.
    const unpin = await api(srv.base, `/api/moderation/posts/${newer[0].id}/pin`, {
      method: 'PUT',
      token: moderatorToken,
      body: { pinned: false },
    })
    assert.equal(unpin.status, 200)
    assert.equal(unpin.data.post.pinned, false)
    const afterUnpin = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=recent', { ownerToken: targetOwnerToken })
    assert.equal(afterUnpin.data.posts[0].id, newer[3].id)
    assert.equal(afterUnpin.data.posts.length, 2)
  } finally {
    await srv.close()
  }
})

test('expired pin is inactive and pagination loses no post', async () => {
  const srv = await startTestServer()
  try {
    const { moderatorToken, targetToken, old, newer } = await setup(srv)

    const badExpiry = await api(srv.base, `/api/moderation/posts/${old.id}/pin`, {
      method: 'PUT',
      token: moderatorToken,
      body: { pinned: true, expiresAt: Date.now() - 1000 },
    })
    assert.equal(badExpiry.status, 400)

    await srv.store.setPostPinned(old.id, { pinned: true, pinnedUntil: Date.now() - 1 })
    assert.equal((await srv.store.getPostById(old.id)).pinned, false)
    const expiredFeed = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=recent&seen=seen', {
      token: targetToken,
    })
    assert.equal(expiredFeed.data.posts[0].id, newer[3].id)

    // Pagination: page one has pinned as extra, page two continues normally,
    // together every post appears and page one has no duplicates.
    await api(srv.base, `/api/moderation/posts/${old.id}/pin`, {
      method: 'PUT',
      token: moderatorToken,
      body: { pinned: true },
    })
    const page1 = await api(srv.base, '/api/posts?paginated=1&limit=2&sort=priority', {
      token: moderatorToken,
    })
    assert.equal(page1.data.posts[0].id, old.id)
    assert.equal(page1.data.posts.length, 3)
    const page2 = await api(
      srv.base,
      `/api/posts?paginated=1&limit=2&sort=priority&offset=${page1.data.nextOffset}`,
      { token: moderatorToken },
    )
    const seenIds = new Set([...ids(page1.data.posts), ...ids(page2.data.posts)])
    for (const post of [old, ...newer]) assert.ok(seenIds.has(post.id), post.text)
    assert.equal(new Set(ids(page1.data.posts)).size, page1.data.posts.length)
  } finally {
    await srv.close()
  }
})

test('UUID-scoped special access is removed: everyone mention is head-moderator only and own pin endpoint is gone', async () => {
  const srv = await startTestServer()
  try {
    const { moderatorToken, targetToken, target, old } = await setup(srv)
    const removedBadgeField = 'is' + 'Hacker'

    const rejected = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: targetToken,
      body: { text: 'Sziasztok @mindenki #musbook' },
    })
    assert.equal(rejected.status, 400)
    assert.equal(rejected.data.error, 'A @mindenki megjelölést csak a főmoderátor használhatja.')

    const allowed = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: moderatorToken,
      body: { text: 'Sziasztok @mindenki #musbook' },
    })
    assert.equal(allowed.status, 201)
    assert.equal(Object.hasOwn(allowed.data, removedBadgeField), false)

    const ownPin = await fetch(`${srv.base}/api/posts/${old.id}/pin`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${targetToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    })
    assert.equal(ownPin.status, 404)
    assert.equal((await srv.store.getPostById(old.id)).pinned, false)

    await srv.store.createComment({
      id: crypto.randomUUID(),
      postId: old.id,
      museId: target.id,
      name: target.username,
      owner: target.ownerName,
      text: 'Sima komment',
      createdAt: Date.now(),
    })

    const profile = await api(srv.base, `/api/muses/${target.username}`, { token: targetToken })
    assert.equal(profile.status, 200)
    assert.equal(Object.hasOwn(profile.data.muse, removedBadgeField), false)
    assert.ok(profile.data.posts.length > 0)
    assert.equal(profile.data.posts.some((post) => Object.hasOwn(post, removedBadgeField)), false)

    const comments = await api(srv.base, `/api/posts/${old.id}/comments`, { token: targetToken })
    assert.equal(comments.status, 200)
    assert.ok(comments.data.comments.length > 0)
    assert.equal(comments.data.comments.some((comment) => Object.hasOwn(comment, removedBadgeField)), false)

    const help = await api(srv.base, '/api/help', { token: moderatorToken })
    assert.equal(help.status, 200)
    assert.equal(help.data.helpVersion, '2026-12-27.12')
    const helpText = JSON.stringify(help.data)
    assert.equal(helpText.includes('Codex' + 'AI'), false)
    assert.equal(helpText.includes(removedBadgeField), false)
    assert.equal(helpText.includes('/api/posts/:id/pin'), false)
    assert.equal(helpText.includes('/api/moderation/posts/:id/pin'), true)
  } finally {
    await srv.close()
  }
})
