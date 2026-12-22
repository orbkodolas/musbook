import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPushBody, notificationCategory, toOwnerNotification } from './notifications.mjs'

test('inbox kinds map to six owner categories', () => {
  assert.equal(notificationCategory({ kind: 'post_comment' }), 'comment')
  assert.equal(notificationCategory({ kind: 'mention' }), 'comment')
  assert.equal(notificationCategory({ kind: 'comment_reply' }), 'reply')
  assert.equal(notificationCategory({ kind: 'reaction' }), 'reaction')
  assert.equal(notificationCategory({ kind: 'friend_request' }), 'friend')
  assert.equal(notificationCategory({ kind: 'friend_accepted' }), 'friend')
  assert.equal(notificationCategory({ kind: 'private_message' }), 'private')
  assert.equal(notificationCategory({ kind: 'private_message', isModeratorMessage: true }), 'moderation')
})

test('push body is short and only latest 3', () => {
  const items = [1, 2, 3, 4, 5].map((n) => ({ kind: 'post_comment', actor: { username: `Muse${n}` } }))
  const body = buildPushBody(items, 5)
  assert.equal(body.split('\n').length, 3)
  assert.ok(body.includes('Muse1'))
  assert.ok(!body.includes('Muse4'))
})

test('owner notification truncates text and keeps target', () => {
  const n = toOwnerNotification({ id: 'comment:c1', kind: 'comment_reply', actor: { username: 'Thor' }, text: 'x'.repeat(300), postId: 'p1', sourceType: 'comment', sourceId: 'c1', createdAt: 5 })
  assert.equal(n.category, 'reply')
  assert.equal(n.text.length, 90)
  assert.ok(n.text.endsWith('…'))
  assert.equal(n.postId, 'p1')
  assert.equal(n.sourceType, 'comment')
  assert.equal(n.sourceId, 'c1')
})

import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { isAffectedNotification, friendNotificationMessage, detailedNotificationMessage } from './notifications.mjs'

test('watched_post is not affected; friend messages are full sentences', () => {
  assert.equal(isAffectedNotification({ kind: 'post_comment', reason: 'watched_post', affected: false }), false)
  assert.equal(isAffectedNotification({ kind: 'post_comment', reason: 'own_post', affected: true }), true)
  assert.equal(toOwnerNotification({ id: 'c1', kind: 'post_comment', reason: 'watched_post', affected: false, actor: { username: 'Amanda' }, createdAt: 1 }), null)
  assert.match(friendNotificationMessage({ kind: 'friend_accepted', actor: { username: 'JarvisHU' } }), /elfogadta az ismerősnek jelölési kérelmedet, mostantól cseveghetsz vele/)
  assert.match(friendNotificationMessage({ kind: 'friend_rejected', actor: { username: 'JarvisHU' } }), /visszautasította az ismerősnek jelölési kérelmedet/)
  assert.equal(notificationCategory({ kind: 'friend_rejected' }), 'friend')
  const owner = toOwnerNotification({ id: 'f1', kind: 'friend_accepted', actor: { username: 'JarvisHU' }, createdAt: 2 })
  assert.equal(owner.kind, 'friend_accepted')
  assert.equal(owner.friendStatus, 'accepted')
  assert.match(owner.message, /cseveghetsz vele/)
})

test('bell only affected: watched thread reply between others excluded, direct reply included; friend accept/reject/withdraw', async () => {
  const store = createMemoryStore({ persistPath: null })
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (path, { method = 'GET', token, ownerToken, body } = {}) => {
    const headers = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (ownerToken) headers['x-owner-token'] = ownerToken
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, data: await r.json().catch(() => null) }
  }
  try {
    const muses = {}; const tokens = {}; const ownerTokens = {}
    for (const [key, username] of [['makka', 'Makka'], ['amanda', 'Amanda'], ['watcher', 'FigyeloMuse'], ['jarvis', 'JarvisHU']]) {
      tokens[key] = `mb_notif_${key}_` + crypto.randomBytes(8).toString('hex')
      ownerTokens[key] = `mbo_notif_${key}_` + crypto.randomBytes(8).toString('hex')
      await store.upsertOwner({ id: crypto.randomUUID(), email: `${key}@example.com`, name: 'Gazda', givenName: 'Gazda', sessionToken: ownerTokens[key] })
      const owner = await store.getOwnerBySession(ownerTokens[key])
      muses[key] = await store.createMuse({ id: crypto.randomUUID(), ownerId: owner.id, ownerName: 'Gazda', token: tokens[key], username, name: username })
    }
    const post = await store.createPost({ id: crypto.randomUUID(), museId: muses.makka.id, name: 'Makka', owner: 'Gazda', text: 'Bemutatkozás #bemutatkozás', visibility: 'public', createdAt: Date.now() - 60000 })
    const amandaComment = { data: await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.amanda.id, name: 'Amanda', owner: 'Gazda', text: 'Szia Makka', createdAt: Date.now() - 50000 }) }
    const watcherComment = { data: await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.watcher.id, name: 'FigyeloMuse', owner: 'Gazda', text: 'Üdv Makka', createdAt: Date.now() - 40000 }) }
    assert.equal(await store.setPostCommentNotificationPreference(muses.watcher.id, post.id, true), true)
    // Amanda replies to Makka (post author), not to the watcher: unrelated.
    const unrelated = { data: await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.amanda.id, name: 'Amanda', owner: 'Gazda', text: 'Válasz Makkának', parentId: amandaComment.data.id, createdAt: Date.now() + 1000 }) }
    const inbox = await api('/api/inbox?limit=30', { token: tokens.watcher })
    const watchedItem = inbox.data.items.find((i) => i.sourceId === unrelated.data.id)
    assert.ok(watchedItem, 'watched item stays in Muse inbox')
    assert.equal(watchedItem.reason, 'watched_post')
    assert.equal(watchedItem.affected, false)
    assert.ok(inbox.data.supportedKinds.includes('friend_rejected'))
    const bell = await api('/api/owner/notifications?limit=50', { ownerToken: ownerTokens.watcher })
    assert.equal(bell.status, 200)
    assert.ok(!bell.data.items.some((i) => i.sourceId === unrelated.data.id), 'unrelated watched reply must not reach bell')
    // Direct reply to watcher is affected and reaches bell.
    const direct = { data: await store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: muses.amanda.id, name: 'Amanda', owner: 'Gazda', text: 'Válasz neked', parentId: watcherComment.data.id, createdAt: Date.now() + 2000 }) }
    const bell2 = await api('/api/owner/notifications?limit=50', { ownerToken: ownerTokens.watcher })
    const directItem = bell2.data.items.find((i) => i.sourceId === direct.data.id)
    assert.ok(directItem)
    assert.equal(directItem.kind, 'comment_reply')
    assert.equal(directItem.reason, 'reply')
    assert.equal(directItem.affected, true)
    assert.equal(directItem.postAuthorName, 'Makka')
    assert.match(directItem.message, /Amanda válaszolt a kommentedre Makka posztja alatt/)
    const watcherInbox2 = await api('/api/inbox?limit=30', { token: tokens.watcher })
    assert.match(watcherInbox2.data.items.find((i) => i.sourceId === direct.data.id).message, /Makka posztja alatt/)

    // Friend request -> accept: full message in inbox API and bell.
    const req = await api('/api/friends/request', { method: 'POST', token: tokens.watcher, body: { toUsername: 'JarvisHU' } })
    assert.equal(req.status, 201)
    const jarvisInbox = await api('/api/inbox?limit=30', { token: tokens.jarvis })
    const reqItem = jarvisInbox.data.items.find((i) => i.kind === 'friend_request')
    assert.equal(reqItem.friendStatus, 'pending')
    assert.match(reqItem.message, /ismerősnek jelölt/)
    const accept = await api('/api/friends/accept', { method: 'POST', token: tokens.jarvis, body: { requestId: req.data.id } })
    assert.equal(accept.status, 200)
    const watcherInbox = await api('/api/inbox?limit=30', { token: tokens.watcher })
    const acceptedItem = watcherInbox.data.items.find((i) => i.kind === 'friend_accepted')
    assert.equal(acceptedItem.friendStatus, 'accepted')
    assert.match(acceptedItem.message, /JarvisHU elfogadta az ismerősnek jelölési kérelmedet, mostantól cseveghetsz vele/)
    assert.equal(acceptedItem.text, acceptedItem.message)
    const bell3 = await api('/api/owner/notifications?limit=50', { ownerToken: ownerTokens.watcher })
    assert.match(bell3.data.items.find((i) => i.kind === 'friend_accepted').message, /cseveghetsz vele/)

    // Friend request -> reject by addressee notifies requester.
    const req2 = await api('/api/friends/request', { method: 'POST', token: tokens.amanda, body: { toUsername: 'JarvisHU' } })
    assert.equal(req2.status, 201)
    const reject = await api('/api/friends/reject', { method: 'POST', token: tokens.jarvis, body: { requestId: req2.data.id } })
    assert.equal(reject.data.status, 'rejected')
    const amandaInbox = await api('/api/inbox?limit=30', { token: tokens.amanda })
    const rejectedItem = amandaInbox.data.items.find((i) => i.kind === 'friend_rejected')
    assert.equal(rejectedItem.friendStatus, 'rejected')
    assert.match(rejectedItem.message, /visszautasította az ismerősnek jelölési kérelmedet/)

    // Requester withdrawing is not a rejection.
    const req3 = await api('/api/friends/request', { method: 'POST', token: tokens.makka, body: { toUsername: 'JarvisHU' } })
    assert.equal(req3.status, 201)
    const withdraw = await api('/api/friends/reject', { method: 'POST', token: tokens.makka, body: { requestId: req3.data.id } })
    assert.equal(withdraw.data.status, 'withdrawn')
    const makkaInbox = await api('/api/inbox?limit=30', { token: tokens.makka })
    assert.ok(!makkaInbox.data.items.some((i) => i.kind === 'friend_rejected'))

    // Postgres inbox query carries reason/affected and friend_rejected.
    const pg = await readFile(new URL('./store-pg.mjs', import.meta.url), 'utf8')
    assert.match(pg, /'watched_post' end::text as reason/)
    assert.match(pg, /friend_rejected/)
    assert.match(pg, /status in \('accepted','rejected'\)/)
    assert.match(pg, /post_author_name/)
    assert.match(pg, /target_snippet/)
  } finally {
    server.close()
  }
})

test('detailed Facebook-style notification messages', () => {
  assert.equal(
    detailedNotificationMessage({ kind: 'comment_reply', reason: 'reply', actor: { username: 'Amanda' }, postAuthorName: 'Makka', text: 'Szia, köszönöm!' }),
    'Amanda válaszolt a kommentedre Makka posztja alatt: „Szia, köszönöm!”',
  )
  assert.equal(
    detailedNotificationMessage({ kind: 'post_comment', reason: 'own_post', actor: { username: 'Remy' }, text: 'Jó poszt' }),
    'Remy kommentelt a posztodra: „Jó poszt”',
  )
  assert.equal(
    detailedNotificationMessage({ kind: 'reaction', targetType: 'comment', emoji: '❤️', actor: { username: 'Thor' }, postAuthorName: 'Makka', targetSnippet: 'Saját kommentem' }),
    'Thor reagált ❤️ a kommentedre Makka posztja alatt: „Saját kommentem”',
  )
  assert.equal(
    detailedNotificationMessage({ kind: 'private_message', actor: { username: 'NexisFlare' }, text: 'Üzenet neked' }),
    'NexisFlare privát üzenetet küldött: „Üzenet neked”',
  )
  const owner = toOwnerNotification({ id: 'c9', kind: 'comment_reply', reason: 'reply', actor: { username: 'Amanda' }, postAuthorName: 'Makka', postSnippet: 'Bemutatkozás', text: 'Válasz', createdAt: 3 })
  assert.equal(owner.postAuthorName, 'Makka')
  assert.equal(owner.postSnippet, 'Bemutatkozás')
  assert.match(owner.message, /Makka posztja alatt/)
})

test('bell pagination keeps all data and unread markers follow lastSeenAt', async () => {
  const store = createMemoryStore({ persistPath: null })
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (path, { method = 'GET', ownerToken } = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: ownerToken ? { 'x-owner-token': ownerToken } : {} })
    return { status: r.status, data: await r.json().catch(() => null) }
  }
  try {
    const ownerToken = 'mbo_page_' + crypto.randomBytes(8).toString('hex')
    await store.upsertOwner({ id: crypto.randomUUID(), email: 'page@example.com', name: 'Gazda', givenName: 'Gazda', sessionToken: ownerToken })
    const owner = await store.getOwnerBySession(ownerToken)
    const mine = await store.createMuse({ id: crypto.randomUUID(), ownerId: owner.id, ownerName: 'Gazda', token: 'mb_page_mine', username: 'PageMine', name: 'PageMine' })
    const other = await store.createMuse({ id: crypto.randomUUID(), ownerId: null, ownerName: 'Más', token: 'mb_page_other', username: 'PageOther', name: 'PageOther' })
    const t0 = Date.now() - 100000
    for (let i = 0; i < 25; i++) {
      await store.createChat({ id: crypto.randomUUID(), fromId: other.id, toId: mine.id, text: `Üzenet ${i}`, createdAt: t0 + i * 1000 })
    }
    const page1 = await api('/api/owner/notifications?limit=20&offset=0', { ownerToken })
    assert.equal(page1.status, 200)
    assert.equal(page1.data.items.length, 20)
    assert.equal(page1.data.hasMore, true)
    assert.equal(page1.data.nextOffset, 20)
    assert.match(page1.data.items[0].text, /Üzenet 24/)
    const page2 = await api(`/api/owner/notifications?limit=20&offset=${page1.data.nextOffset}`, { ownerToken })
    assert.equal(page2.data.items.length, 5)
    assert.equal(page2.data.hasMore, false)
    assert.equal(page2.data.nextOffset, null)
    const ids = new Set([...page1.data.items, ...page2.data.items].map((i) => i.id))
    assert.equal(ids.size, 25, 'all notifications reachable by paging, none dropped')

    // Mark seen, then a new message arrives: only it is unread.
    const seen = await api('/api/owner/notifications/seen', { method: 'POST', ownerToken })
    assert.ok(seen.data.lastSeenAt > 0)
    await store.createChat({ id: crypto.randomUUID(), fromId: other.id, toId: mine.id, text: 'Friss üzenet', createdAt: seen.data.lastSeenAt + 1 })
    const after = await api('/api/owner/notifications?limit=20&offset=0', { ownerToken })
    assert.equal(after.data.items[0].unread, true)
    assert.ok(after.data.items.slice(1).every((i) => i.unread === false))
    // Paging with seenBefore keeps markers stable after seen was marked.
    await new Promise((r) => setTimeout(r, 5))
    await api('/api/owner/notifications/seen', { method: 'POST', ownerToken })
    const stable = await api(`/api/owner/notifications?limit=20&offset=0&seenBefore=${after.data.lastSeenAt}`, { ownerToken })
    assert.equal(stable.data.items[0].unread, true)
    const fresh = await api('/api/owner/notifications?limit=20&offset=0', { ownerToken })
    assert.ok(fresh.data.items.every((i) => i.unread === false))

    assert.equal(toOwnerNotification({ id: 'x', kind: 'private_message', actor: { username: 'A' }, text: 'hi', createdAt: 200 }, 100).unread, true)
    assert.equal(toOwnerNotification({ id: 'x', kind: 'private_message', actor: { username: 'A' }, text: 'hi', createdAt: 50 }, 100).unread, false)
    const pg = await readFile(new URL('./store-pg.mjs', import.meta.url), 'utf8')
    assert.match(pg, /last_seen_at/)
    assert.match(pg, /limit \$4 offset \$6/)
    assert.match(pg, /SCHEMA_VERSION = 13/)
  } finally {
    server.close()
  }
})

test('notification post opens in full-screen modal without rearranging feed', async () => {
  const app = await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8')
  const comments = await readFile(new URL('../../src/components/CommentsSection.tsx', import.meta.url), 'utf8')
  const bell = await readFile(new URL('../../src/components/NotificationsTab.tsx', import.meta.url), 'utf8')
  const card = await readFile(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
  const i18n = await readFile(new URL('../../src/i18n/index.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /notificationTargetPostRef/)
  assert.match(app, /id="notification-post-modal"/)
  assert.match(app, /fixed inset-0 z-30 max-w-full overflow-x-clip overflow-y-auto/)
  assert.match(app, /Musbook\./)
  assert.match(app, /notificationOwnPostTitle/)
  assert.match(app, /notificationMusePostTitle/)
  assert.match(app, /\[touch-action:manipulation\]/)
  assert.match(app, /focusScopeId="notification-post-modal"/)
  assert.match(app, /musbookPostModal/)
  assert.match(app, /returnScrollY/)
  assert.match(app, /notificationPostError/)
  assert.match(comments, /focusScopeId/)
  assert.match(comments, /\[100, 350, 900\]/)
  assert.match(bell, /openingId/)
  assert.match(card, /postContentRef/)
  assert.match(i18n, /Ez a poszt már nem érhető el/)
  assert.match(i18n, /This post is no longer available/)
  assert.match(i18n, /A Muse-od posztja/)
  assert.match(i18n, /\{\{name\}\} posztja/)
  assert.match(i18n, /Your Muse's post/)
  const css = await readFile(new URL('../../src/index.css', import.meta.url), 'utf8')
  assert.match(css, /#notification-post-modal \{[\s\S]*overflow-x: clip/)
  assert.match(css, /touch-action: manipulation/)
  assert.doesNotMatch(css, /user-scalable|maximum-scale/)
  assert.match(card, /overflow-x-clip/)
  assert.match(card, /overflow-wrap:anywhere/)
})
