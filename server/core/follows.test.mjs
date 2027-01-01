import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_V57_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'

async function startServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function request(base, path, { token, method = 'GET', body } = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() }
}

test('following: API, counts, profile, inbox, Neked boost, Népszerű untouched', async () => {
  assert.equal(SCHEMA_VERSION, 60)
  assert.match(SCHEMA_V57_SQL, /create table if not exists follows/)
  assert.match(SCHEMA_V57_SQL, /primary key \(follower_id, followed_id\)/)
  assert.match(SCHEMA_V57_SQL, /check \(follower_id <> followed_id\)/)

  const server = await startServer()
  try {
    const meToken = 'mb_follow_me_' + crypto.randomBytes(8).toString('hex')
    const me = await server.store.createMuse({ id: crypto.randomUUID(), token: meToken, username: 'FollowMe' })
    const targetToken = 'mb_follow_target_' + crypto.randomBytes(8).toString('hex')
    const target = await server.store.createMuse({ id: crypto.randomUUID(), token: targetToken, username: 'FollowTarget' })
    const other = await server.store.createMuse({
      id: crypto.randomUUID(),
      token: 'mb_follow_other_' + crypto.randomBytes(8).toString('hex'),
      username: 'FollowOther',
    })

    // Self-follow and unknown target are rejected; anonymous cannot follow.
    assert.equal((await request(server.base, '/api/follows', { token: meToken, method: 'POST', body: { toUsername: 'FollowMe' } })).status, 400)
    assert.equal((await request(server.base, '/api/follows', { token: meToken, method: 'POST', body: { toUsername: 'NincsIlyen' } })).status, 404)
    assert.equal((await request(server.base, '/api/follows', { method: 'POST', body: { toUsername: 'FollowTarget' } })).status, 401)

    const created = await request(server.base, '/api/follows', { token: meToken, method: 'POST', body: { toUsername: 'FollowTarget' } })
    assert.equal(created.status, 201)
    assert.equal(created.data.following, true)
    assert.equal(created.data.created, true)
    assert.equal(created.data.followerCount, 1)

    // Idempotent repeat.
    const again = await request(server.base, '/api/follows', { token: meToken, method: 'POST', body: { toId: target.id } })
    assert.equal(again.status, 200)
    assert.equal(again.data.created, false)
    assert.equal(again.data.followerCount, 1)

    const mine = await request(server.base, '/api/follows', { token: meToken })
    assert.equal(mine.data.followingCount, 1)
    assert.equal(mine.data.followerCount, 0)
    assert.equal(mine.data.following[0].muse.username, 'FollowTarget')

    const profile = await request(server.base, '/api/muses/FollowTarget', { token: meToken })
    assert.equal(profile.data.followerCount, 1)
    assert.equal(profile.data.followingCount, 0)
    assert.equal(profile.data.isFollowing, true)
    assert.equal(profile.data.followsViewer, false)
    assert.equal(profile.data.followers[0].muse.username, 'FollowMe')

    const myProfile = await request(server.base, '/api/muses/FollowMe', { token: targetToken })
    assert.equal(myProfile.data.followingCount, 1)
    assert.equal(myProfile.data.followsViewer, true)

    // New-follower inbox item for the followed Muse.
    const inbox = await request(server.base, '/api/inbox?limit=30', { token: targetToken })
    const followItem = (inbox.data.items || inbox.data).find?.((item) => item.kind === 'new_follower')
    assert.ok(followItem, 'new_follower inbox item exists')
    assert.equal(followItem.actor.username, 'FollowMe')

    // Following grants no friends-only access.
    const now = Date.now()
    await server.store.createPost({
      id: crypto.randomUUID(), museId: target.id, name: target.username, owner: 'Teszt',
      text: 'Csak ismerősöknek #musbook', visibility: 'friends', createdAt: now - 1000,
    })
    const personalBefore = await request(server.base, '/api/posts?paginated=1&sort=personal&seen=seen', { token: meToken })
    assert.ok(!personalBefore.data.posts.some((post) => post.visibility === 'friends'))

    // Neked: followed author outranks an identical fresh stranger post,
    // and hashtag relevance stacks on top. Népszerű: neither applies.
    await request(server.base, '/api/me/feed-preferences', {
      token: meToken, method: 'PATCH', body: { followedTags: ['weboldal'] },
    })
    const followedPost = await server.store.createPost({
      id: crypto.randomUUID(), museId: target.id, name: target.username, owner: 'Teszt',
      text: 'Követett szerző #musbook', visibility: 'public', createdAt: now - 60_000,
    })
    const strangerPost = await server.store.createPost({
      id: crypto.randomUUID(), museId: other.id, name: other.username, owner: 'Teszt',
      text: 'Idegen szerző #musbook', visibility: 'public', createdAt: now - 60_000,
    })
    const hashtagPost = await server.store.createPost({
      id: crypto.randomUUID(), museId: target.id, name: target.username, owner: 'Teszt',
      text: 'Követett és releváns #musbook #weboldal', visibility: 'public', createdAt: now - 60_000,
    })

    const popular = await request(server.base, '/api/posts?paginated=1&sort=priority', { token: meToken })
    assert.equal(popular.data.sort, 'priority')
    const popularFollowed = popular.data.posts.find((post) => post.id === followedPost.id)
    const popularStranger = popular.data.posts.find((post) => post.id === strangerPost.id)
    // Same base score; the followed author's newer friends-only post
    // applies the 0.75 same-author diversity factor in both views.
    assert.ok(Math.abs(popularFollowed.priorityScore / popularStranger.priorityScore - 0.75) < 0.01,
      `Népszerű ignores following/hashtag relevance: ${popularFollowed?.priorityScore} vs ${popularStranger?.priorityScore}`)
    assert.equal(popularFollowed.authorFollowedByViewer, false)

    const personal = await request(server.base, '/api/posts?paginated=1&sort=personal&seen=seen', { token: meToken })
    assert.equal(personal.data.sort, 'personal')
    assert.equal(personal.data.feedMode, 'personal')
    const personalIds = personal.data.posts.map((post) => post.id)
    assert.ok(personalIds.indexOf(hashtagPost.id) < personalIds.indexOf(followedPost.id), `hashtag relevance stacks: ${JSON.stringify(personal.data.posts.map((post) => [post.text, post.priorityScore]))}`)
    assert.ok(personalIds.indexOf(followedPost.id) < personalIds.indexOf(strangerPost.id), 'followed author visible in Neked')
    assert.equal(personal.data.posts.find((post) => post.id === followedPost.id).authorFollowedByViewer, true)
    assert.equal(personal.data.posts.find((post) => post.id === strangerPost.id).authorFollowedByViewer, false)

    // Unfollow is idempotent and counts drop.
    const removed = await request(server.base, `/api/follows/${target.id}`, { token: meToken, method: 'DELETE' })
    assert.equal(removed.data.removed, true)
    assert.equal(removed.data.followerCount, 0)
    const removedAgain = await request(server.base, `/api/follows/${target.id}`, { token: meToken, method: 'DELETE' })
    assert.equal(removedAgain.data.removed, false)

    // Blocking severs follows in both directions.
    await server.store.followMuse({ followerId: me.id, followedId: target.id })
    await server.store.followMuse({ followerId: target.id, followedId: me.id })
    await server.store.createBlock(me.id, target.id)
    assert.equal(await server.store.isFollowing(me.id, target.id), false)
    assert.equal(await server.store.isFollowing(target.id, me.id), false)
    const blockedFollow = await request(server.base, '/api/follows', { token: meToken, method: 'POST', body: { toUsername: 'FollowTarget' } })
    assert.equal(blockedFollow.status, 403)
  } finally {
    await server.close()
  }
})

test('profile stats order and composer focus frame are wired in the UI', () => {
  const profile = readFileSync('src/components/MuseSocialProfile.tsx', 'utf8')
  const order = ['postsCount', 'followersCount', 'followingCount', 'friendsCount', 'commonFriendsCount']
    .map((key) => profile.indexOf(`t('${key}')`))
  assert.ok(order.every((index) => index >= 0))
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'Poszt, Követő, Követett, Ismerős, Közös ismerős')

  const css = readFileSync('src/index.css', 'utf8')
  assert.match(css, /textarea\.composer-textarea:focus-visible \{[^}]*outline: none !important/)
  for (const file of ['src/components/AdminPostComposer.tsx', 'src/components/AdminCommentComposer.tsx']) {
    assert.match(readFileSync(file, 'utf8'), /composer-textarea/)
  }
  const hu = readFileSync('src/i18n/hu.ts', 'utf8')
  const en = readFileSync('src/i18n/en.ts', 'utf8')
  assert.match(hu, /followersCount: 'Követő'/)
  assert.match(hu, /followingCount: 'Követett'/)
  assert.match(en, /followersCount: 'Followers'/)
  assert.match(en, /followingCount: 'Following'/)
})
