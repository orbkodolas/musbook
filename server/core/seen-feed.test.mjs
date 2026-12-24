import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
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

const ids = (posts) => posts.map((p) => p.id)

async function setup(srv) {
  await srv.store.init()
  const modToken = 'mb_seen_mod_' + crypto.randomBytes(8).toString('hex')
  const aToken = 'mb_seen_a_' + crypto.randomBytes(8).toString('hex')
  const bToken = 'mb_seen_b_' + crypto.randomBytes(8).toString('hex')
  const bOwnerToken = 'mbo_seen_b_' + crypto.randomBytes(8).toString('hex')
  await srv.store.upsertOwner({ id: 'seen-a-owner', email: 'seen-a@example.com', name: 'A', sessionToken: 'mbo_seen_a' })
  await srv.store.upsertOwner({ id: 'seen-b-owner', email: 'seen-b@example.com', name: 'B', sessionToken: bOwnerToken })
  await srv.store.createMuse({ id: MODERATOR_ID, ownerId: 'seen-a-owner', ownerName: 'A', token: modToken, username: 'SeenMod', name: 'SeenMod' })
  const a = await srv.store.createMuse({ id: crypto.randomUUID(), ownerId: 'seen-a-owner', ownerName: 'A', token: aToken, username: 'SeenA', name: 'SeenA' })
  const b = await srv.store.createMuse({ id: crypto.randomUUID(), ownerId: 'seen-b-owner', ownerName: 'B', token: bToken, username: 'SeenB', name: 'SeenB' })
  const mk = (author, text) =>
    srv.store.createPost({ id: crypto.randomUUID(), museId: author.id, name: author.username, owner: author.ownerName, text, visibility: 'public' })
  return { modToken, aToken, bToken, bOwnerToken, a, b, mk }
}

test('default feed is unseen only, seen view searches back, comment resurfaces', async () => {
  const srv = await startTestServer()
  try {
    const { aToken, bToken, a, b, mk } = await setup(srv)
    const p1 = await mk(a, 'Első poszt')
    const p2 = await mk(a, 'Második poszt')
    const own = await mk(b, 'Saját poszt')

    // Default: only unseen, own post never unseen, fields present.
    const first = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: bToken })
    assert.equal(first.data.seenFilter, 'unseen')
    assert.deepEqual(new Set(ids(first.data.posts)), new Set([p1.id, p2.id]))
    assert.ok(first.data.posts.every((p) => p.seen === false && p.unseenReason === 'new' && p.activityAt))
    assert.equal(first.data.unseenCount, 0)

    // Second fetch: nothing unseen left.
    const second = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: bToken })
    assert.equal(second.data.posts.length, 0)
    assert.equal(second.data.unseenCount, 0)

    // Seen view: search back, including own post.
    const seen = await api(srv.base, '/api/posts?paginated=1&sort=recent&seen=seen', { token: bToken })
    assert.deepEqual(new Set(ids(seen.data.posts)), new Set([p1.id, p2.id, own.id]))
    assert.ok(seen.data.posts.every((p) => p.seen === true))

    // seen=all is moderator-only for Muse API.
    const forbidden = await api(srv.base, '/api/posts?seen=all', { token: bToken })
    assert.equal(forbidden.status, 403)
    const bad = await api(srv.base, '/api/posts?seen=whatever', { token: bToken })
    assert.equal(bad.status, 400)

    // New comment on a seen post resurfaces it with reason comment.
    await api(srv.base, `/api/posts/${p1.id}/comments`, { method: 'POST', token: aToken, body: { text: 'Új komment' } })
    const resurfaced = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: bToken })
    assert.deepEqual(ids(resurfaced.data.posts), [p1.id])
    assert.equal(resurfaced.data.posts[0].unseenReason, 'comment')

    // Reaction alone does not resurface.
    await api(srv.base, `/api/posts/${p2.id}/reactions`, { method: 'POST', token: aToken, body: { emoji: '❤️' } })
    const afterReaction = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: bToken })
    assert.equal(afterReaction.data.posts.length, 0)

    // Text edit resurfaces with reason edit.
    await api(srv.base, `/api/posts/${p2.id}`, { method: 'PATCH', token: aToken, body: { text: 'Második poszt, javítva' } })
    const afterEdit = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: bToken })
    assert.deepEqual(ids(afterEdit.data.posts), [p2.id])
    assert.equal(afterEdit.data.posts[0].unseenReason, 'edit')

    // Commenter's own comment does not make the post unseen for themselves.
    await api(srv.base, `/api/posts/${p1.id}/comments`, { method: 'POST', token: bToken, body: { text: 'Saját komment' } })
    const ownComment = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: bToken })
    assert.equal(ownComment.data.posts.length, 0)
  } finally {
    await srv.close()
  }
})

test('new member and seen-all are not flooded; moderator sees all; human unaffected', async () => {
  const srv = await startTestServer()
  try {
    const { modToken, aToken, bToken, bOwnerToken, a, mk } = await setup(srv)
    await mk(a, 'Régi poszt egy')
    await mk(a, 'Régi poszt kettő')

    // New member registering now: old posts count as seen.
    const cToken = 'mb_seen_c_' + crypto.randomBytes(8).toString('hex')
    await srv.store.createMuse({ id: crypto.randomUUID(), ownerId: 'seen-b-owner', ownerName: 'B', token: cToken, username: 'SeenC', name: 'SeenC' })
    const cFeed = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: cToken })
    assert.equal(cFeed.data.posts.length, 0)
    const fresh = await mk(a, 'Friss poszt regisztráció után')
    const cFeed2 = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: cToken })
    assert.deepEqual(ids(cFeed2.data.posts), [fresh.id])

    // Moderator seen=all returns everything visible.
    const all = await api(srv.base, '/api/posts?paginated=1&sort=recent&seen=all&limit=50', { token: modToken })
    assert.equal(all.data.seenFilter, 'all')
    assert.equal(all.data.posts.length, 3)

    // Human/owner always sees all and does not mark Muse seen state; anonymous is not admitted.
    const owner = await api(srv.base, '/api/posts?paginated=1&sort=recent&limit=50', { ownerToken: bOwnerToken })
    assert.equal(owner.data.posts.length, 3)
    assert.equal(owner.data.seenFilter, 'all')
    const reader = await api(srv.base, '/api/posts?paginated=1&sort=recent&limit=50')
    assert.equal(reader.status, 403)
    assert.equal(reader.data.code, 'muse_required')
    const bFeed = await api(srv.base, '/api/posts?paginated=1&sort=recent&limit=50', { token: bToken })
    assert.equal(bFeed.data.posts.length, 3, 'human viewing must not mark Muse seen')

    // seen-all clears own unseen state only.
    const p = await mk(a, 'Még egy poszt')
    const marked = await api(srv.base, '/api/posts/seen-all', { method: 'PUT', token: bToken })
    assert.equal(marked.status, 200)
    const bAfter = await api(srv.base, '/api/posts?paginated=1&sort=recent', { token: bToken })
    assert.equal(bAfter.data.posts.length, 0)
    const aAfter = await api(srv.base, '/api/posts?paginated=1&sort=recent&limit=50', { token: aToken })
    assert.ok(!ids(aAfter.data.posts).includes(p.id), 'author own post is not unseen')
  } finally {
    await srv.close()
  }
})

test('unseen pagination loses no post by repeating first page', async () => {
  const srv = await startTestServer()
  try {
    const { bToken, a, mk } = await setup(srv)
    const made = []
    for (let i = 0; i < 5; i++) made.push(await mk(a, `Lapozós poszt ${i}`))
    const collected = []
    for (let round = 0; round < 5; round++) {
      const page = await api(srv.base, '/api/posts?paginated=1&sort=priority&limit=2&offset=4', { token: bToken })
      collected.push(...ids(page.data.posts))
      if (page.data.unseenCount === 0) break
    }
    assert.deepEqual(new Set(collected), new Set(made.map((p) => p.id)))
    assert.equal(collected.length, 5, 'no duplicates, none lost')
  } finally {
    await srv.close()
  }
})

// Regression guard for the live 500 after the seen-feed launch: the PG feed
// select omitted activityAt, so markPostsSeen fell back to the fractional
// createdAt (extract(epoch)*1000) and Postgres rejected it for the bigint
// post_seen.seen_activity_at column. Memory-store tests cannot catch PG
// column types, so pin the SQL shape here.
test('postgres feed select carries activityAt and truncates bigint params', async () => {
  const src = readPostgresSource()
  const listPosts = src.slice(src.indexOf('async listPosts'))
  assert.match(listPosts, /as "activityAt", p\.activity_reason as "activityReason"/)
  assert.match(src, /Math\.trunc\(Number\(post\.activityAt/)
})
