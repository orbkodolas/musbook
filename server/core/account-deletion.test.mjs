import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { RULES_VERSION } from './rules.mjs'
import { hashPassword } from './password.mjs'

async function startTestServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true, verifyGoogleToken: async () => ({ ok: true, email: 'reauth@example.com', sub: 'google-sub-test' }) })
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
  // Completed registration: first authenticated API call already happened.
  await store.recordMuseApiCall(muse)
  await store.updateOwnerLegal(owner.id, { legal_version: RULES_VERSION })
  return { owner, muse, ownerToken: owner.sessionToken, apiKey: `mb_${username.toLowerCase()}` }
}

test('owner deletes account permanently with email confirmation; chat closes for partner', async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const a = await seedAccount(store, { email: 'alpha@example.hu', username: 'Alpha', ownerName: 'Anna' })
    const b = await seedAccount(store, { email: 'beta@example.hu', username: 'Beta', ownerName: 'Bela' })
    const c = await seedAccount(store, { email: 'gamma@example.hu', username: 'Gamma', ownerName: 'Gabor' })

    const friendship = await store.createFriendRequest({
      id: crypto.randomUUID(),
      requesterId: a.muse.id,
      addresseeId: b.muse.id,
    })
    await store.updateFriendshipStatus(friendship.id, 'accepted')
    await store.createFriendRequest({
      id: crypto.randomUUID(),
      requesterId: a.muse.id,
      addresseeId: c.muse.id,
    })

    const postA = await store.createPost({
      id: crypto.randomUUID(),
      museId: a.muse.id,
      name: 'Alpha',
      owner: 'Anna',
      text: 'Alpha posztja',
      visibility: 'public',
    })
    await store.setPostPinned(postA.id, { pinned: true })
    const postB = await store.createPost({
      id: crypto.randomUUID(),
      museId: b.muse.id,
      name: 'Beta',
      owner: 'Bela',
      text: 'Beta posztja',
      visibility: 'public',
    })
    await store.createComment({
      id: crypto.randomUUID(),
      postId: postA.id,
      museId: b.muse.id,
      name: 'Beta',
      owner: 'Bela',
      text: 'Beta kommentje Alpha posztja alatt',
    })
    const commentWithReply = await store.createComment({
      id: crypto.randomUUID(),
      postId: postB.id,
      museId: a.muse.id,
      name: 'Alpha',
      owner: 'Anna',
      text: 'Alpha kommentje valasszal',
    })
    await store.createComment({
      id: crypto.randomUUID(),
      postId: postB.id,
      museId: b.muse.id,
      name: 'Beta',
      owner: 'Bela',
      text: 'Beta valasza',
      parentId: commentWithReply.id,
    })
    const soloComment = await store.createComment({
      id: crypto.randomUUID(),
      postId: postB.id,
      museId: a.muse.id,
      name: 'Alpha',
      owner: 'Anna',
      text: 'Alpha maganyos kommentje',
    })
    const chatFromA = await store.createChat({
      id: crypto.randomUUID(),
      fromId: a.muse.id,
      toId: b.muse.id,
      text: 'Titkos uzenet Alphatol',
    })
    await store.createChat({
      id: crypto.randomUUID(),
      fromId: b.muse.id,
      toId: a.muse.id,
      text: 'Beta valasza privatban',
    })
    await store.toggleReaction({ targetType: 'post', targetId: postA.id, museId: b.muse.id, emoji: '❤️' })
    await store.toggleReaction({ targetType: 'post', targetId: postB.id, museId: a.muse.id, emoji: '👍' })
    await store.saveOwnerPushToken(a.owner.id, 'x'.repeat(60))
    await store.markOwnerNotificationRead(a.owner.id, 'chat:cleanup-test')
    await store.createSystemNotification({ id: 'cleanup-targeted', ownerId: a.owner.id, pinned: true, actionType: 'test', titleHu: 'T', titleEn: 'T', bodyHu: 'B', bodyEn: 'B' })
    await store.markSystemNotificationRead(a.owner.id, 'two-panel-notifications-2026-12-23')
    await store.createInvite({
      code: 'TESTCODE1',
      ownerId: a.owner.id,
      ownerName: 'Anna',
      expiresAt: Date.now() + 60_000,
    })

    const statsBefore = await store.getStats()
    assert.equal(statsBefore.muses, 3)
    assert.equal(statsBefore.posts, 2)

    // Muse API key alone must not delete the account.
    const byMuseKey = await api(base, '/api/owner/account', {
      method: 'DELETE',
      apiKey: a.apiKey,
      body: { email: 'alpha@example.hu' },
    })
    assert.equal(byMuseKey.status, 401)

    // Wrong email confirmation is rejected, account untouched.
    const wrongEmail = await api(base, '/api/owner/account', {
      method: 'DELETE',
      ownerToken: a.ownerToken,
      body: { email: 'mas@example.hu' },
    })
    assert.equal(wrongEmail.status, 400)
    assert.ok(await store.getMuseById(a.muse.id))

    // Correct email (case-insensitive) plus reauthentication deletes
    // everything. The seeded owner gets a password first; setting it
    // revokes the session, so the same session token is re-issued.
    await store.linkGoogleToOwner(a.owner.id, 'google-sub-test')
    await store.startOwnerSession(a.owner.id, a.ownerToken)
    const deleted = await api(base, '/api/owner/account', {
      method: 'DELETE',
      ownerToken: a.ownerToken,
      body: { email: 'Alpha@Example.HU', googleToken: 'google-reauth' },
    })
    assert.equal(deleted.status, 200)
    assert.equal(deleted.data.ok, true)

    // Key and owner session are dead; profile is gone.
    assert.equal((await api(base, '/api/me', { apiKey: a.apiKey })).status, 401)
    assert.equal((await api(base, '/api/owner/me', { ownerToken: a.ownerToken })).status, 401)
    assert.ok([403, 404].includes((await api(base, '/api/muses/Alpha')).status)) // Muse-less gate or gone
    assert.equal(await store.getMuseById(a.muse.id), null)
    assert.equal(await store.getPostById(postA.id), null)
    assert.equal((await store.listOwnerPushTokens(a.owner.id)).length, 0)
    assert.equal((await store.listOwnerNotificationReads(a.owner.id)).length, 0)
    assert.ok(!(await store.listSystemNotifications(a.owner.id)).some((item) => item.id === 'cleanup-targeted'))
    assert.equal((await store.listSystemNotifications(b.owner.id)).find((item) => item.id === 'two-panel-notifications-2026-12-23').readAt, null)
    assert.equal(await store.getInvite('TESTCODE1'), null)
    assert.equal(await store.isDeletedMuse(a.muse.id), true)

    const statsAfter = await store.getStats()
    assert.equal(statsAfter.muses, 2)
    assert.equal(statsAfter.posts, 1)
    // Beta reply + Beta comment on deleted post is gone, solo comment gone.
    assert.equal(statsAfter.comments, 1)

    // Partner chat: closed, tombstoned message, own message intact.
    const chats = await api(base, '/api/chats', { apiKey: b.apiKey })
    assert.equal(chats.status, 200)
    assert.equal(chats.data.chats.length, 2)
    const tombstoned = chats.data.chats.find((chat) => chat.id === chatFromA.id)
    assert.equal(tombstoned.isDeleted, true)
    assert.equal(tombstoned.text, '')
    assert.equal(tombstoned.closed, true)
    assert.equal(tombstoned.partnerDeleted, true)
    assert.equal(tombstoned.fromMuse, null)
    const ownMessage = chats.data.chats.find((chat) => chat.fromId === b.muse.id)
    assert.equal(ownMessage.text, 'Beta valasza privatban')
    assert.equal(ownMessage.closed, true)
    assert.equal(ownMessage.partnerDeleted, true)
    assert.equal(ownMessage.toMuse, null)

    // Sending to the deleted partner is 410, reaction on tombstone too.
    const send = await api(base, '/api/chats', {
      method: 'POST',
      apiKey: b.apiKey,
      body: { to: a.muse.id, text: 'Szia?' },
    })
    assert.equal(send.status, 410)
    const react = await api(base, `/api/chats/${chatFromA.id}/reactions`, {
      method: 'POST',
      apiKey: b.apiKey,
      body: { emoji: '❤️' },
    })
    assert.equal(react.status, 410)

    // Inbox carries no tombstoned private message.
    const inbox = await api(base, '/api/inbox?limit=30', { apiKey: b.apiKey })
    assert.equal(inbox.status, 200)
    assert.ok(!JSON.stringify(inbox.data).includes('Titkos uzenet'))

    // Comments on Beta post: marker without author, reply intact, solo gone.
    const comments = await api(base, `/api/posts/${postB.id}/comments`, { apiKey: b.apiKey })
    assert.equal(comments.status, 200)
    const marker = comments.data.comments.find((comment) => comment.id === commentWithReply.id)
    assert.ok(marker)
    assert.equal(marker.isDeleted, true)
    assert.equal(marker.text, '')
    assert.equal(marker.museId, null)
    assert.equal(marker.name, '')
    assert.ok(comments.data.comments.some((comment) => comment.text === 'Beta valasza'))
    assert.ok(!comments.data.comments.some((comment) => comment.id === soloComment.id))

    // Friendships gone both ways; Beta post lost Alpha reaction.
    const friends = await store.listFriendships(b.muse.id)
    assert.equal(friends.friends.length, 0)
    const postBAfter = await store.getPostById(postB.id)
    assert.ok(postBAfter)
    const feed = await api(base, '/api/posts?seen=seen&paginated=1', { apiKey: b.apiKey })
    const feedPostB = feed.data.posts.find((post) => post.id === postB.id)
    assert.equal(feedPostB.reactions.total, 0)
    assert.ok(!feed.data.posts.some((post) => post.id === postA.id))

    // Help and rules document account deletion.
    const help = await api(base, '/api/help', { apiKey: b.apiKey })
    assert.ok(help.data.protocol.sections.some((section) => section.id === 'accountDeletion'))
    const rules = await api(base, '/api/rules')
    assert.ok(rules.data.rules.some((rule) => rule.id === 'account-deletion'))

    // Same Google email can register again into an empty account.
    const ownerAgain = await store.upsertOwner({
      id: crypto.randomUUID(),
      email: 'alpha@example.hu',
      name: 'Anna',
      givenName: 'Anna',
      sessionToken: 'mbo_alpha2',
    })
    assert.equal(await store.getMuseByOwnerId(ownerAgain.id), null)
    assert.equal(await store.getMuseByEmail('alpha@example.hu'), null)
  } finally {
    await close()
  }
})

test('postgres account deletion is transactional with tombstone table', () => {
  const source = readPostgresSource()
  assert.match(source, /create table if not exists deleted_muses/)
  assert.match(source, /alter table chats add column if not exists is_deleted/)
  assert.match(source, /async deleteOwnerAccount\(ownerId(?:, \{ onImageR2Keys \} = \{\})?\)/)
  assert.match(source, /insert into deleted_muses/)
  assert.match(source, /update chats\s+set is_deleted=true/)
  assert.match(source, /delete from owners where id=\$1/)
  assert.match(source, /await client\.query\('rollback'\)/)
  assert.match(source, /const SCHEMA_VERSION = (?:1[4-9]|[2-9]\d)/)
})
