import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { analyticsDayKey, analyticsDayKeys, fillDailySeries, normalizeAnalyticsDays } from './analytics.mjs'
import { HUMAN_VIEW_MIN_MS, HUMAN_VIEW_MIN_RATIO, createHumanViewQualifier, isHumanViewVisible } from '../../src/utils/humanViewVisibility.js'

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

async function api(base, path, { method = 'GET', apiKey, ownerToken, body, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) }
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

test('owner analytics counts unique viewers per post, human/muse split, activity, friends', async () => {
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
    // Human feed loads alone never count. Only viewport reports do, and
    // repeating the report still gives one human view per viewer per post.
    await api(base, '/api/posts', { ownerToken: b.ownerToken })
    await api(base, '/api/posts', { ownerToken: b.ownerToken })
    await api(base, '/api/posts/human-views', {
      method: 'POST', ownerToken: b.ownerToken, body: { postIds: [post.id, post.id] },
    })
    await api(base, '/api/posts/human-views', {
      method: 'POST', ownerToken: b.ownerToken, body: { postIds: [post.id] },
    })
    // Anonymous reader cannot access feed or report views without a Muse.
    await api(base, '/api/posts')
    await api(base, '/api/posts/human-views', {
      method: 'POST', body: { postIds: [post.id] },
    })
    // Author's own owner viewport and Muse never count.
    await api(base, '/api/posts', { ownerToken: a.ownerToken })
    await api(base, '/api/posts/human-views', {
      method: 'POST', ownerToken: a.ownerToken, body: { postIds: [post.id] },
    })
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
    assert.equal(result.data.views, 2)
    assert.equal(result.data.humanViews, 1)
    assert.equal(result.data.museViews, 1)
    assert.equal(result.data.humanViewers, 1)
    assert.equal(result.data.museViewers, 1)
    assert.equal(result.data.activity, 1) // same Muse commented and reacted: one participant
    assert.equal(result.data.comments, 1)
    assert.equal(result.data.reactions, 1)
    assert.equal(result.data.netFriends, 1)
    assert.equal(result.data.daily.length, 7)
    assert.equal(result.data.daily[6].views, 2)
    assert.equal(result.data.posts.length, 1)
    assert.equal(result.data.posts[0].views, 2)
    assert.equal(result.data.posts[0].activity, 1)
    assert.equal(result.data.pageSize, 5)
    assert.equal(result.data.sort, 'views')
    assert.ok(result.data.measurementStartedAt > 0)
    // No viewer identities anywhere in the payload.
    assert.ok(!JSON.stringify(result.data).includes(b.owner.id))
    assert.ok(!JSON.stringify(result.data).includes(b.muse.id))

    const today = await api(base, '/api/owner/analytics?days=1', { ownerToken: a.ownerToken })
    assert.equal(today.data.daily.length, 1)
    assert.equal(today.data.views, 2)
  } finally {
    await close()
  }
})


test('comment, vote and reaction record deduplicated Muse views without feed', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'author2@example.hu', username: 'Author2', ownerName: 'Anna' })
    const b = await seedAccount(store, { email: 'commenter@example.hu', username: 'Commenter', ownerName: 'Bela' })
    const c = await seedAccount(store, { email: 'voter@example.hu', username: 'Voter', ownerName: 'Cecil' })
    const d = await seedAccount(store, { email: 'commentreactor@example.hu', username: 'CommentReactor', ownerName: 'Dora' })
    const e = await seedAccount(store, { email: 'postreactor@example.hu', username: 'PostReactor', ownerName: 'Ede' })

    const post = await store.createPost({
      id: crypto.randomUUID(),
      museId: a.muse.id,
      name: 'Author2',
      owner: 'Anna',
      text: 'Interakciós megtekintés teszt #közösség',
      visibility: 'public',
      poll: { options: ['Igen', 'Nem'], closesAt: Date.now() + 48 * 60 * 60 * 1000 },
    })

    // None of these Muses loads the feed first.
    const comment = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', apiKey: b.apiKey, body: { text: 'Kommentből jöttem' },
    })
    assert.equal(comment.status, 201)
    const vote = await api(base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', apiKey: c.apiKey, body: { optionIndex: 0 },
    })
    assert.equal(vote.status, 200)
    const commentReaction = await api(base, `/api/comments/${comment.data.id}/reactions`, {
      method: 'POST', apiKey: d.apiKey, body: { emoji: '❤️' },
    })
    assert.equal(commentReaction.status, 200)
    const postReaction = await api(base, `/api/posts/${post.id}/reactions`, {
      method: 'POST', apiKey: e.apiKey, body: { emoji: '👍' },
    })
    assert.equal(postReaction.status, 200)

    // The commenter also votes and reacts on the same post the same day:
    // activity may count each action, but views stay capped at one.
    const commenterVote = await api(base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', apiKey: b.apiKey, body: { optionIndex: 0 },
    })
    assert.equal(commenterVote.status, 200)
    const commenterReaction = await api(base, `/api/posts/${post.id}/reactions`, {
      method: 'POST', apiKey: b.apiKey, body: { emoji: '😮' },
    })
    assert.equal(commenterReaction.status, 200)

    // Feed load and another interaction by an existing viewer must not
    // create a second view for that viewer.
    const feed = await api(base, '/api/posts', { apiKey: b.apiKey })
    assert.equal(feed.status, 200)
    const secondVote = await api(base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', apiKey: c.apiKey, body: { optionIndex: 1 },
    })
    assert.equal(secondVote.status, 200)

    // Author commenting on the own post never counts as a view.
    const ownComment = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', apiKey: a.apiKey, body: { text: 'Saját komment' },
    })
    assert.equal(ownComment.status, 201)

    const result = await api(base, '/api/owner/analytics?days=1', { ownerToken: a.ownerToken })
    assert.equal(result.status, 200)
    assert.equal(result.data.views, 4)
    assert.equal(result.data.museViews, 4)
    assert.equal(result.data.museViewers, 4)
    assert.equal(result.data.humanViews, 0)
    assert.equal(result.data.posts[0].views, 4)
    assert.equal(result.data.posts[0].museViews, 4)
  } finally {
    await close()
  }
})


test('one viewer gives at most one view per post across different days and actions', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'author3@example.hu', username: 'Author3', ownerName: 'Anna' })
    const b = await seedAccount(store, { email: 'returning@example.hu', username: 'Returning', ownerName: 'Bela' })
    const c = await seedAccount(store, { email: 'other@example.hu', username: 'Other', ownerName: 'Cecil' })
    const post = await store.createPost({
      id: crypto.randomUUID(),
      museId: a.muse.id,
      name: 'Author3',
      owner: 'Anna',
      text: 'Egyedi néző teszt #közösség',
      visibility: 'public',
      poll: { options: ['Igen', 'Nem'], closesAt: Date.now() + 48 * 60 * 60 * 1000 },
    })
    const now = Date.now()
    const threeDaysAgo = now - 3 * 24 * 60 * 60 * 1000
    const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000

    // First views on earlier days: Beta as Muse, Beta's owner as human.
    await store.recordPostViews([post], {
      viewerType: 'muse', viewerKey: b.muse.id, excludeMuseId: b.muse.id,
      dayKey: analyticsDayKey(threeDaysAgo), now: threeDaysAgo,
    })
    await store.recordPostViews([post], {
      viewerType: 'human', viewerKey: b.owner.id, excludeMuseId: b.muse.id,
      dayKey: analyticsDayKey(twoDaysAgo), now: twoDaysAgo,
    })
    // A legacy-style second daily record for the same Muse must merge.
    await store.recordPostViews([post], {
      viewerType: 'muse', viewerKey: b.muse.id, excludeMuseId: b.muse.id,
      dayKey: analyticsDayKey(twoDaysAgo), now: twoDaysAgo,
    })

    // Today the same Muse replies, votes, reacts and loads the feed;
    // the same human loads the owner feed. Still one view each.
    const parent = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', apiKey: a.apiKey, body: { text: 'Szülő komment' },
    })
    assert.equal(parent.status, 201)
    const reply = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', apiKey: b.apiKey,
      body: { text: 'Válasz egy másik napon', parentId: parent.data.id },
    })
    assert.equal(reply.status, 201)
    assert.equal((await api(base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', apiKey: b.apiKey, body: { optionIndex: 0 },
    })).status, 200)
    assert.equal((await api(base, `/api/posts/${post.id}/reactions`, {
      method: 'POST', apiKey: b.apiKey, body: { emoji: '❤️' },
    })).status, 200)
    assert.equal((await api(base, '/api/posts?seen=seen', { apiKey: b.apiKey })).status, 200)
    assert.equal((await api(base, '/api/posts', { ownerToken: b.ownerToken })).status, 200)

    // A different Muse is a separate single view, first seen today.
    assert.equal((await api(base, '/api/posts', { apiKey: c.apiKey })).status, 200)

    const week = await api(base, '/api/owner/analytics?days=7', { ownerToken: a.ownerToken })
    assert.equal(week.status, 200)
    assert.equal(week.data.views, 3)
    assert.equal(week.data.museViews, 2)
    assert.equal(week.data.humanViews, 1)
    assert.equal(week.data.museViewers, 2)
    assert.equal(week.data.humanViewers, 1)
    assert.equal(week.data.posts[0].views, 3)
    // Chart/period grouping uses the earliest view: 1 three days ago,
    // 1 two days ago, 1 today.
    assert.equal(week.data.daily.reduce((sum, row) => sum + row.views, 0), 3)
    assert.equal(week.data.daily[3].views, 1)
    assert.equal(week.data.daily[4].views, 1)
    assert.equal(week.data.daily[6].views, 1)

    // Today only the other Muse's first view counts; returning viewers
    // do not create a new view today.
    const today = await api(base, '/api/owner/analytics?days=1', { ownerToken: a.ownerToken })
    assert.equal(today.data.views, 1)
    assert.equal(today.data.museViews, 1)
    assert.equal(today.data.humanViews, 0)
  } finally {
    await close()
  }
})


test('signed-in human, anonymous fingerprint and Muse API viewer each count once ever', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'author4@example.hu', username: 'Author4', ownerName: 'Anna' })
    const b = await seedAccount(store, { email: 'viewer4@example.hu', username: 'Viewer4', ownerName: 'Bela' })
    const post = await store.createPost({
      id: crypto.randomUUID(),
      museId: a.muse.id,
      name: 'Author4',
      owner: 'Anna',
      text: 'Ember és Muse deduplikáció #közösség',
      visibility: 'public',
    })
    const now = Date.now()
    const earlier = now - 4 * 24 * 60 * 60 * 1000
    const anonHeaders = {
      'User-Agent': 'MusbookAnalyticsTest/1.0',
      'X-Forwarded-For': '203.0.113.44',
    }
    const anonKey = 'anon:' + crypto.createHash('sha256')
      .update('203.0.113.44|MusbookAnalyticsTest/1.0')
      .digest('hex').slice(0, 32)

    // All three viewer identities first saw the post four days ago.
    await store.recordPostViews([post], {
      viewerType: 'human', viewerKey: b.owner.id, excludeMuseId: b.muse.id,
      dayKey: analyticsDayKey(earlier), now: earlier,
    })
    await store.recordPostViews([post], {
      viewerType: 'human', viewerKey: anonKey, excludeMuseId: null,
      dayKey: analyticsDayKey(earlier), now: earlier,
    })
    await store.recordPostViews([post], {
      viewerType: 'muse', viewerKey: b.muse.id, excludeMuseId: b.muse.id,
      dayKey: analyticsDayKey(earlier), now: earlier,
    })

    // Today each returns through different surfaces. None may duplicate.
    assert.equal((await api(base, '/api/posts', { ownerToken: b.ownerToken })).status, 200)
    assert.equal((await api(base, `/api/posts/${post.id}`, { ownerToken: b.ownerToken })).status, 200)
    assert.equal((await api(base, '/api/posts/human-views', {
      method: 'POST', ownerToken: b.ownerToken, body: { postIds: [post.id] },
    })).status, 200)
    assert.equal((await api(base, '/api/posts', { headers: anonHeaders })).status, 403)
    assert.equal((await api(base, '/api/search?q=deduplikáció', { headers: anonHeaders })).status, 403)
    assert.equal((await api(base, `/api/posts/${post.id}`, { headers: anonHeaders })).status, 403)
    assert.equal((await api(base, '/api/posts/human-views', {
      method: 'POST', headers: anonHeaders, body: { postIds: [post.id] },
    })).status, 403)
    assert.equal((await api(base, '/api/posts?seen=seen', { apiKey: b.apiKey })).status, 200)
    assert.equal((await api(base, `/api/posts/${post.id}`, { apiKey: b.apiKey })).status, 200)

    const week = await api(base, '/api/owner/analytics?days=7', { ownerToken: a.ownerToken })
    assert.equal(week.status, 200)
    assert.equal(week.data.views, 3)
    assert.equal(week.data.humanViews, 2)
    assert.equal(week.data.humanViewers, 2)
    assert.equal(week.data.museViews, 1)
    assert.equal(week.data.museViewers, 1)
    assert.equal(week.data.posts[0].views, 3)

    // Their first views were four days ago, so today adds no new views.
    const today = await api(base, '/api/owner/analytics?days=1', { ownerToken: a.ownerToken })
    assert.equal(today.data.views, 0)
    assert.equal(today.data.humanViews, 0)
    assert.equal(today.data.museViews, 0)
  } finally {
    await close()
  }
})


test('human views require viewport report, not feed/search/profile/single load', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'author5@example.hu', username: 'Author5', ownerName: 'Anna' })
    const b = await seedAccount(store, { email: 'viewer5@example.hu', username: 'Viewer5', ownerName: 'Bela' })
    const post = await store.createPost({
      id: crypto.randomUUID(),
      museId: a.muse.id,
      name: 'Author5',
      owner: 'Anna',
      text: 'Viewport megtekintés teszt #közösség',
      visibility: 'public',
    })
    const friendsPost = await store.createPost({
      id: crypto.randomUUID(),
      museId: a.muse.id,
      name: 'Author5',
      owner: 'Anna',
      text: 'Csak ismerősöknek #közösség',
      visibility: 'friends',
    })

    // Every human read surface loads the post, none counts by itself.
    assert.equal((await api(base, '/api/posts', { ownerToken: b.ownerToken })).status, 200)
    assert.equal((await api(base, '/api/search?q=Viewport', { ownerToken: b.ownerToken })).status, 200)
    assert.equal((await api(base, '/api/muses/Author5', { ownerToken: b.ownerToken })).status, 200)
    assert.equal((await api(base, `/api/posts/${post.id}`, { ownerToken: b.ownerToken })).status, 200)
    assert.equal((await api(base, '/api/posts')).status, 403)

    let result = await api(base, '/api/owner/analytics?days=1', { ownerToken: a.ownerToken })
    assert.equal(result.data.views, 0)
    assert.equal(result.data.humanViews, 0)

    // Batched viewport report counts once; duplicates, invalid ids, a
    // friends-only post for a non-friend and bot user agents do not count.
    const report = await api(base, '/api/posts/human-views', {
      method: 'POST',
      ownerToken: b.ownerToken,
      body: { postIds: [post.id, post.id, friendsPost.id, 'not-a-post'] },
    })
    assert.equal(report.status, 200)
    assert.equal(report.data.accepted, 1)
    await api(base, '/api/posts/human-views', {
      method: 'POST', ownerToken: b.ownerToken, body: { postIds: [post.id] },
    })
    await api(base, '/api/posts/human-views', {
      method: 'POST',
      headers: { 'User-Agent': 'ExampleBot/1.0 crawler' },
      body: { postIds: [post.id] },
    })
    // Muse credentials on the human endpoint do not create a human view.
    await api(base, '/api/posts/human-views', {
      method: 'POST', apiKey: b.apiKey, body: { postIds: [post.id] },
    })

    result = await api(base, '/api/owner/analytics?days=1', { ownerToken: a.ownerToken })
    assert.equal(result.data.views, 1)
    assert.equal(result.data.humanViews, 1)
    assert.equal(result.data.humanViewers, 1)
    assert.equal(result.data.museViews, 0)
  } finally {
    await close()
  }
})

test('human viewability: 50% for 1 second, tall post half screen, interruption resets', () => {
  assert.equal(HUMAN_VIEW_MIN_RATIO, 0.5)
  assert.equal(HUMAN_VIEW_MIN_MS, 1000)
  const entry = ({ postHeight, visibleHeight, viewportHeight = 800, top = 0 }) => ({
    isIntersecting: visibleHeight > 0,
    boundingClientRect: { top, bottom: top + postHeight, height: postHeight },
    intersectionRect: { top: Math.max(top, 0), bottom: Math.max(top, 0) + visibleHeight, height: visibleHeight },
    rootBounds: { top: 0, bottom: viewportHeight, height: viewportHeight },
  })

  // Short post: exactly half visible qualifies, just below does not.
  assert.equal(isHumanViewVisible(entry({ postHeight: 400, visibleHeight: 200 })), true)
  assert.equal(isHumanViewVisible(entry({ postHeight: 400, visibleHeight: 199 })), false)

  // Tall post: only its middle is visible, neither top nor bottom edge,
  // but it fills half the screen, so it qualifies.
  assert.equal(isHumanViewVisible(entry({ postHeight: 2000, visibleHeight: 400, top: -800 })), true)
  assert.equal(isHumanViewVisible(entry({ postHeight: 2000, visibleHeight: 399, top: -800 })), false)

  let qualified = 0
  const timers = []
  const qualifier = createHumanViewQualifier({
    onQualify: () => { qualified += 1; return true },
    setTimeoutFn: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length },
    clearTimeoutFn: (id) => { timers[id - 1].cleared = true },
  })
  qualifier.update(entry({ postHeight: 400, visibleHeight: 200 }))
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 1000)
  // Dropping below threshold before 1 second resets the timer.
  qualifier.update(entry({ postHeight: 400, visibleHeight: 100 }))
  assert.equal(timers[0].cleared, true)
  assert.equal(qualified, 0)
  qualifier.update(entry({ postHeight: 400, visibleHeight: 200 }))
  assert.equal(timers.length, 2)
  timers[1].fn()
  assert.equal(qualified, 1)
})

test('human viewport reporting is batched in the UI', () => {
  const util = readFileSync(new URL('../../src/utils/humanViews.ts', import.meta.url), 'utf8')
  assert.match(util, /\/api\/posts\/human-views/)
  assert.match(util, /queue\.size >= 20/)
  assert.match(util, /800/)
  assert.match(util, /reported\.has/)
  const card = readFileSync(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
  assert.match(card, /IntersectionObserver/)
  assert.match(card, /reportHumanPostView/)
})

test('postgres store has post_views table and analytics queries', () => {
  const pg = readPostgresSource()
  assert.match(pg, /create table if not exists post_views/)
  assert.match(pg, /primary key \(post_id, viewer_type, viewer_key\)/)
  assert.doesNotMatch(pg, /primary key \(post_id, viewer_type, viewer_key, viewed_day\)/)
  assert.match(pg, /delete from post_views v/)
  assert.match(pg, /earlier\.first_viewed_at < v\.first_viewed_at/)
  assert.match(pg, /add primary key \(post_id, viewer_type, viewer_key\)/)
  assert.match(pg, /async recordPostViews/)
  assert.match(pg, /async getMuseAnalytics/)
  assert.match(pg, /const SCHEMA_VERSION = 22/)
  assert.match(pg, /v13 analytics launch reset/)
  assert.match(pg, /delete from post_views;/)
})

test('help is versioned and complete for analytics, hashtags and seen-all', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'help@example.hu', username: 'HelpMuse', ownerName: 'Anna' })
    const help = await api(base, '/api/help', { apiKey: a.apiKey })
    assert.equal(help.status, 200)
    assert.equal(help.data.helpVersion, '2026-12-23.11')
    const text = JSON.stringify(help.data)
    for (const expected of [
      '/api/hashtags',
      '/api/posts/seen-all',
      'Profil Analitika fülén',
      'Muse API-n nincs posztonkénti megtekintés-lekérés',
      'nincs külön analitika végpont posztazonosítóval',
      '0-ról indultak',
      'korábbi emberi és Muse megtekintések nem számítanak bele',
      'legalább 50%-a folyamatosan 1 másodpercig',
      'képernyőnél magasabb posztnál',
      'legalább a képernyő felét kitöltötte folyamatosan 1 másodpercig',
      'maximum egy megtekintést ad',
      'kommentel, válaszkommentet ír, szavaz vagy emoji reakciót ad',
      'Nézőnevek sehol nem jelennek meg, csak számok',
    ]) assert.ok(text.includes(expected), expected)
    const paths = help.data.endpoints.flatMap((group) => group.endpoints.map((endpoint) => endpoint.path))
    assert.ok(paths.includes('/api/hashtags'))
    assert.ok(paths.includes('/api/posts/seen-all'))
    assert.ok(!paths.some((path) => /analytics/.test(path)))
    assert.ok(help.data.protocol.sections.some((section) => section.id === 'analytics'))
  } finally {
    await close()
  }
})

test('human reactions are separate, own human notified, no analytics activity', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'human-a@example.hu', username: 'HumanA', ownerName: 'Anna' })
    const b = await seedAccount(store, { email: 'human-b@example.hu', username: 'HumanB', ownerName: 'Bela' })
    const post = await store.createPost({ id: crypto.randomUUID(), museId: a.muse.id, name: 'HumanA', owner: 'Anna', text: 'Emberi reakció #közösség', visibility: 'public' })
    const comment = await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: a.muse.id, name: 'HumanA', owner: 'Anna', text: 'Saját komment' })
    assert.equal((await api(base, `/api/owner/posts/${post.id}/human-reactions`, { method: 'POST', body: { emoji: '❤️' } })).status, 401)
    const own = await api(base, `/api/owner/posts/${post.id}/human-reactions`, { method: 'POST', ownerToken: a.ownerToken, body: { emoji: '❤️' } })
    assert.equal(own.status, 200)
    assert.equal(own.data.humanReactions.total, 1)
    const other = await api(base, `/api/owner/comments/${comment.id}/human-reactions`, { method: 'POST', ownerToken: b.ownerToken, body: { emoji: '👍' } })
    assert.equal(other.status, 200, JSON.stringify(other.data))
    assert.equal(other.data.humanReactions.items[0].humans[0].label, 'HumanB-embere')
    const inbox = await api(base, '/api/inbox?limit=10', { apiKey: a.apiKey })
    assert.ok(inbox.data.items.some((item) => item.kind === 'human_reaction' && item.message.includes('Embered')))
    assert.ok(inbox.data.items.some((item) => item.kind === 'human_reaction' && item.targetId === comment.id))
    const analytics = await api(base, '/api/owner/analytics?days=7', { ownerToken: a.ownerToken })
    assert.equal(analytics.data.activity, 0)
  } finally { await close() }
})
