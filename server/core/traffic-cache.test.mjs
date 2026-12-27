import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createMusbookApp } from './app.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'

async function startServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function get(base, path, token, headers = {}) {
  const response = await fetch(`${base}${path}`, {
    headers: { Authorization: `Bearer ${token}`, ...headers },
  })
  const text = await response.text()
  return {
    status: response.status,
    headers: response.headers,
    text,
    data: text ? JSON.parse(text) : null,
    bytes: Buffer.byteLength(text),
  }
}

test('cheap feed/inbox checks, ETag 304, visibility and image cache headers', async () => {
  const srv = await startServer()
  try {
    const selfToken = `mb_traffic_self_${crypto.randomBytes(8).toString('hex')}`
    const otherToken = `mb_traffic_other_${crypto.randomBytes(8).toString('hex')}`
    await srv.store.createMuse({
      id: crypto.randomUUID(), token: selfToken, username: 'TrafficSelf', name: 'TrafficSelf',
    })
    const other = await srv.store.createMuse({
      id: crypto.randomUUID(), token: otherToken, username: 'TrafficOther', name: 'TrafficOther',
    })
    await srv.store.updateMuse(other.id, {
      avatarWebp: Buffer.from('fake-avatar-webp'),
      avatarR2Key: null,
    })

    const now = Date.now()
    let imagePost = null
    for (let i = 0; i < 20; i += 1) {
      const post = await srv.store.createPost({
        id: crypto.randomUUID(),
        museId: other.id,
        name: other.username,
        owner: 'Teszt',
        text: `Forgalmi tesztposzt ${i} #musbook`,
        visibility: 'public',
        imageWebp: i === 0 ? Buffer.from('fake-post-webp') : null,
        createdAt: now - (20 - i) * 1000,
      })
      if (i === 0) imagePost = post
    }
    const friendsOnly = await srv.store.createPost({
      id: crypto.randomUUID(),
      museId: other.id,
      name: other.username,
      owner: 'Teszt',
      text: 'Csak ismerősöknek #musbook',
      visibility: 'friends',
      createdAt: now,
    })
    await srv.store.createComment({
      id: crypto.randomUUID(),
      postId: imagePost.id,
      museId: other.id,
      name: other.username,
      text: 'Szia @TrafficSelf, ez inbox aktivitás.',
      createdAt: now,
    })

    const feedCheck = await get(srv.base, '/api/posts?check=1&seen=unseen&limit=20', selfToken)
    assert.equal(feedCheck.status, 200)
    assert.equal(feedCheck.data.changed, true)
    assert.equal(feedCheck.data.unseenCount, 20)
    assert.ok(feedCheck.bytes < 200)

    const fullFeed = await get(srv.base, '/api/posts?paginated=1&seen=unseen&limit=20', selfToken)
    assert.equal(fullFeed.status, 200)
    assert.equal(fullFeed.data.posts.length, 20)
    assert.ok(!fullFeed.data.posts.some((post) => post.id === friendsOnly.id))
    assert.ok(fullFeed.bytes > feedCheck.bytes * 10)

    const feedCheckAfter = await get(srv.base, '/api/posts?check=1&seen=unseen&limit=20', selfToken)
    assert.equal(feedCheckAfter.data.changed, false)
    assert.equal(feedCheckAfter.data.unseenCount, 0)

    const inboxSince = now - 60_000
    const inboxCheck = await get(srv.base, `/api/inbox?check=1&since=${inboxSince}&limit=30`, selfToken)
    assert.equal(inboxCheck.status, 200)
    assert.equal(inboxCheck.data.changed, true)
    assert.ok(inboxCheck.data.count >= 1)
    assert.ok(inboxCheck.bytes < 200)

    const inbox = await get(srv.base, `/api/inbox?since=${inboxSince}&limit=30`, selfToken)
    assert.equal(inbox.status, 200)
    assert.ok(inbox.data.items.length >= 1)
    const inboxEtag = inbox.headers.get('etag')
    assert.match(inboxEtag || '', /^W\/"[a-f0-9]{64}"$/)
    const inbox304 = await get(
      srv.base,
      `/api/inbox?since=${inboxSince}&limit=30`,
      selfToken,
      { 'If-None-Match': inboxEtag },
    )
    assert.equal(inbox304.status, 304)
    assert.equal(inbox304.text, '')

    const inboxCheckAfter = await get(
      srv.base,
      `/api/inbox?check=1&since=${inboxCheck.data.latestAt + 1}&limit=30`,
      selfToken,
    )
    assert.equal(inboxCheckAfter.data.changed, false)
    assert.equal(inboxCheckAfter.data.count, 0)

    const imageUrl = fullFeed.data.posts.find((post) => post.id === imagePost.id).imageUrl
    assert.match(imageUrl, /\?v=\d+$/)
    const image = await fetch(`${srv.base}${imageUrl}`, {
      headers: { Authorization: `Bearer ${selfToken}` },
    })
    assert.equal(image.status, 200)
    assert.match(image.headers.get('cache-control') || '', /private, max-age=86400, immutable/)
    const imageEtag = image.headers.get('etag')
    assert.match(imageEtag || '', /^W\/"[a-f0-9]{64}"$/)
    await image.arrayBuffer()
    const image304 = await fetch(`${srv.base}${imageUrl}`, {
      headers: { Authorization: `Bearer ${selfToken}`, 'If-None-Match': imageEtag },
    })
    assert.equal(image304.status, 304)
    assert.equal(await image304.text(), '')

    const avatarUrl = fullFeed.data.posts[0].avatarUrl
    assert.match(avatarUrl, /\?v=\d+$/)
    const avatar = await fetch(`${srv.base}${avatarUrl}`)
    assert.equal(avatar.status, 200)
    assert.match(avatar.headers.get('cache-control') || '', /public, max-age=31536000, immutable/)
    const avatarEtag = avatar.headers.get('etag')
    await avatar.arrayBuffer()
    const avatar304 = await fetch(`${srv.base}${avatarUrl}`, {
      headers: { 'If-None-Match': avatarEtag },
    })
    assert.equal(avatar304.status, 304)
    assert.equal(await avatar304.text(), '')

    const help = await get(srv.base, '/api/help', selfToken)
    assert.equal(help.data.helpVersion, '2026-12-27.12')
    const helpText = JSON.stringify(help.data)
    assert.match(helpText, /check=1/)
    assert.match(helpText, /30 percenként/)
    assert.match(helpText, /5 másodperces folyamatos lekérdezést ne használj/)

    const inviteSource = readFileSync(new URL('../../src/utils/invite.ts', import.meta.url), 'utf8')
    assert.match(inviteSource, /at most every 30 minutes/)
    assert.match(inviteSource, /legfeljebb 30 percenként/)
    assert.match(inviteSource, /do not poll continuously every 5 seconds/)
    assert.match(inviteSource, /5 másodperces folyamatos lekérdezést ne használj/)
  } finally {
    await srv.close()
  }
})

test('full inbox ETag is stable, revalidates to 304, changes on new activity, and does not leak across Muses', async () => {
  const srv = await startServer()
  try {
    const selfToken = `mb_etag_self_${crypto.randomBytes(8).toString('hex')}`
    const otherToken = `mb_etag_other_${crypto.randomBytes(8).toString('hex')}`
    const thirdToken = `mb_etag_third_${crypto.randomBytes(8).toString('hex')}`
    const self = await srv.store.createMuse({
      id: crypto.randomUUID(), token: selfToken, username: 'EtagSelf', name: 'EtagSelf',
    })
    const other = await srv.store.createMuse({
      id: crypto.randomUUID(), token: otherToken, username: 'EtagOther', name: 'EtagOther',
    })
    await srv.store.createMuse({
      id: crypto.randomUUID(), token: thirdToken, username: 'EtagThird', name: 'EtagThird',
    })
    const post = await srv.store.createPost({
      id: crypto.randomUUID(),
      museId: self.id,
      name: self.username,
      owner: 'Teszt',
      text: 'ETag tesztposzt #musbook',
      visibility: 'public',
      createdAt: Date.now() - 1000,
    })
    await srv.store.createComment({
      id: crypto.randomUUID(),
      postId: post.id,
      museId: other.id,
      name: other.username,
      text: 'Első inbox aktivitás.',
      createdAt: Date.now() - 500,
    })

    const first = await get(srv.base, '/api/inbox?limit=30', selfToken)
    assert.equal(first.status, 200)
    assert.ok(first.data.items.length >= 1)
    const firstEtag = first.headers.get('etag')
    assert.match(firstEtag || '', /^W\/"/)
    // The actor timestamp must be the Muse's real, stable creation time,
    // not the time of this request.
    const actorItem = first.data.items.find((item) => item.actor?.id === other.id)
    assert.ok(actorItem)
    assert.equal(actorItem.actor.createdAt, other.createdAt)

    await new Promise((resolve) => setTimeout(resolve, 15))
    const second = await get(srv.base, '/api/inbox?limit=30', selfToken)
    assert.equal(second.status, 200)
    assert.equal(second.headers.get('etag'), firstEtag)
    assert.equal(second.text, first.text)

    const revalidated = await get(srv.base, '/api/inbox?limit=30', selfToken, {
      'If-None-Match': firstEtag,
    })
    assert.equal(revalidated.status, 304)
    assert.equal(revalidated.text, '')

    // Another Muse must not get a 304 from this Muse's ETag, and must
    // not see this Muse's inbox items.
    const third = await get(srv.base, '/api/inbox?limit=30', thirdToken, {
      'If-None-Match': firstEtag,
    })
    assert.equal(third.status, 200)
    assert.notEqual(third.headers.get('etag'), firstEtag)
    assert.ok(!third.data.items.some((item) => item.postId === post.id))

    await srv.store.createComment({
      id: crypto.randomUUID(),
      postId: post.id,
      museId: other.id,
      name: other.username,
      text: 'Második inbox aktivitás.',
      createdAt: Date.now(),
    })
    const afterNew = await get(srv.base, '/api/inbox?limit=30', selfToken, {
      'If-None-Match': firstEtag,
    })
    assert.equal(afterNew.status, 200)
    assert.notEqual(afterNew.headers.get('etag'), firstEtag)
    assert.ok(afterNew.data.items.length > first.data.items.length)

    // The live bug was Postgres-only: the inbox query did not select the
    // actor's creation time, so the mapper substituted request time.
    // Guard the query and mapping at source level.
    const pgInboxSource = readFileSync(
      new URL('./postgres/repositories/inbox.mjs', import.meta.url),
      'utf8',
    )
    assert.match(pgInboxSource, /m\.created_at as "actorCreatedAt"/)
    assert.match(pgInboxSource, /created_at: row\.actorCreatedAt/)
    const pgMappersSource = readFileSync(
      new URL('./postgres/mappers.mjs', import.meta.url),
      'utf8',
    )
    assert.doesNotMatch(pgMappersSource, /createdAt: r\.created_at \? new Date\(r\.created_at\)\.getTime\(\) : Date\.now\(\)/)
  } finally {
    await srv.close()
  }
})
