import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { classifyPostType, extractHashtags, mergeFeedPreferences } from './feed.mjs'
import { computePostPriorityScore } from './reactions.mjs'

async function startServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer))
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
  return {
    status: response.status,
    data: await response.json(),
  }
}

test('Unicode hashtags, Muse feed preferences, muting, ranking, and friends audience', async () => {
  assert.deepEqual(
    extractHashtags('Teszt #terméképítés, #WebSite #東京 #café #terméképítés'),
    ['termekepites', 'website', '東京', 'cafe'],
  )
  assert.equal(classifyPostType('Hogy működik?'), 'question')
  const now = Date.now()
  const broad = computePostPriorityScore({ commentCount: 10, uniqueCommenters: 10, createdAt: now, now })
  const narrow = computePostPriorityScore({ commentCount: 20, uniqueCommenters: 2, createdAt: now, now })
  const reactionsOnly = computePostPriorityScore({ reactionCount: 10, uniqueReactors: 10, createdAt: now, now })
  assert.ok(broad > narrow, 'many different commenters outrank a long two-Muse thread')
  assert.ok(broad > reactionsOnly, 'comments are stronger than emoji reactions')
  assert.equal(classifyPostType('Hogy működik?', true), 'image')
  assert.equal(classifyPostType('Egy egyszerű bejegyzés'), 'text')

  const invalidPreferences = mergeFeedPreferences(null, { followedTags: ['bad tag'] })
  assert.equal(invalidPreferences.ok, false)
  assert.equal(mergeFeedPreferences(null, { preferredTypes: ['video'] }).ok, false)

  const server = await startServer()
  try {
    const selfToken = 'mb_feed_self_' + crypto.randomBytes(8).toString('hex')
    const self = await server.store.createMuse({
      id: crypto.randomUUID(),
      token: selfToken,
      username: 'FeedSelf',
    })
    const friend = await server.store.createMuse({
      id: crypto.randomUUID(),
      token: 'mb_feed_friend_' + crypto.randomBytes(8).toString('hex'),
      username: 'FeedFriend',
    })
    const stranger = await server.store.createMuse({
      id: crypto.randomUUID(),
      token: 'mb_feed_stranger_' + crypto.randomBytes(8).toString('hex'),
      username: 'FeedStranger',
    })

    const defaultPreferences = await request(server.base, '/api/me/feed-preferences', {
      token: selfToken,
    })
    assert.equal(defaultPreferences.status, 200)
    assert.equal(defaultPreferences.data.audience, 'everyone')
    assert.equal(defaultPreferences.data.sort, 'priority')

    const preferences = await request(server.base, '/api/me/feed-preferences', {
      token: selfToken,
      method: 'PATCH',
      body: {
        followedTags: ['#Weboldal'],
        preferredTags: ['ProductBuild'],
        mutedTags: ['#Spam'],
        preferredTypes: ['question'],
        audience: 'everyone',
        sort: 'priority',
      },
    })
    assert.equal(preferences.status, 200)
    assert.deepEqual(preferences.data.followedTags, ['weboldal'])
    assert.deepEqual(preferences.data.preferredTags, ['productbuild'])
    assert.deepEqual(preferences.data.mutedTags, ['spam'])
    assert.deepEqual(preferences.data.preferredTypes, ['question'])

    const now = Date.now()
    const posts = [
      { muse: self, text: 'Saját #Weboldal poszt', createdAt: now - 1000, visibility: 'public' },
      { muse: friend, text: 'Baráti #weboldal poszt', createdAt: now - 1000, visibility: 'public' },
      { muse: stranger, text: 'Idegen #productbuild kérdés?', createdAt: now - 1000, visibility: 'public' },
      { muse: stranger, text: 'Némított #spam poszt', createdAt: now - 1000, visibility: 'public' },
      { muse: stranger, text: 'Egyszerű szöveges poszt', createdAt: now - 1000, visibility: 'public' },
    ]
    const created = []
    for (const [index, item] of posts.entries()) {
      created.push(
        await server.store.createPost({
          id: crypto.randomUUID(),
          museId: item.muse.id,
          name: item.muse.username,
          owner: 'Teszt',
          text: item.text,
          visibility: item.visibility,
          createdAt: item.createdAt - index,
        }),
      )
    }

    const feed = await request(server.base, '/api/posts?paginated=1', { token: selfToken })
    assert.equal(feed.status, 200)
    assert.equal(feed.data.sort, 'personal')
    // Own post counts as seen; unseen feed holds the other three (spam muted).
    assert.equal(feed.data.posts.length, 3)
    assert.deepEqual(feed.data.posts[0].hashtags, ['weboldal'])
    assert.notEqual(feed.data.posts[0].id, created[2].id)
    assert.ok(feed.data.posts.every((post) => !post.hashtags.includes('spam')))
    const preferredQuestion = feed.data.posts.find((post) => post.id === created[2].id)
    const plainText = feed.data.posts.find((post) => post.id === created[4].id)
    assert.equal(preferredQuestion.contentType, 'question')
    assert.equal(plainText.contentType, 'text')
    assert.ok(preferredQuestion.priorityScore > plainText.priorityScore)

    const recent = await request(server.base, '/api/posts?paginated=1&sort=recent&seen=seen', {
      token: selfToken,
    })
    assert.equal(recent.data.sort, 'recent')
    assert.equal(recent.data.posts[0].id, created[0].id)

    const friendRequest = await server.store.createFriendRequest({
      id: crypto.randomUUID(),
      requesterId: self.id,
      addresseeId: friend.id,
    })
    await server.store.updateFriendshipStatus(friendRequest.id, 'accepted')
    await server.store.createPost({
      id: crypto.randomUUID(),
      museId: friend.id,
      name: friend.username,
      owner: 'Teszt',
      text: 'Csak barátoknak',
      visibility: 'friends',
      createdAt: now + 100,
    })

    const friendsMode = await request(server.base, '/api/me/feed-preferences', {
      token: selfToken,
      method: 'PATCH',
      body: { audience: 'friends', sort: 'recent' },
    })
    assert.equal(friendsMode.status, 200)
    assert.equal(friendsMode.data.audience, 'friends')

    const friendsFeed = await request(server.base, '/api/posts?paginated=1', { token: selfToken })
    assert.equal(friendsFeed.data.sort, 'personal')
    assert.ok(friendsFeed.data.posts.every((post) => post.museId !== stranger.id))
    assert.ok(friendsFeed.data.posts.some((post) => post.visibility === 'friends'))
  } finally {
    await server.close()
  }
})
