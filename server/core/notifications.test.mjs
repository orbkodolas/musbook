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
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { isAffectedNotification, friendNotificationMessage, detailedNotificationMessage } from './notifications.mjs'
import { RULES_VERSION } from './rules.mjs'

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
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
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
      await store.updateOwnerLegal(owner.id, { legal_version: RULES_VERSION })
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
    const pg = readPostgresSource()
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

test('bell pagination keeps all data; list opening does not clear, target read clears one', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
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
    const t0 = Date.now() + 1000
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

    // All 25 arrived after the baseline: unread, plus the seeded
    // official Musbook notification.
    assert.equal(page1.data.communityUnreadCount, 25)
    assert.equal(page1.data.officialUnreadCount, 1)
    assert.equal(page1.data.unreadCount, 26)
    assert.ok(page1.data.items.every((i) => i.unread === true))
    assert.equal(page1.data.systemItems.length, 1)
    assert.equal(page1.data.systemItems[0].unread, true)
    // Opening the list again (and the deprecated seen endpoint) clears nothing.
    const reopened = await api('/api/owner/notifications?limit=20&offset=0', { ownerToken })
    assert.equal(reopened.data.unreadCount, 26)
    const seen = await api('/api/owner/notifications/seen', { method: 'POST', ownerToken })
    assert.equal(seen.data.deprecated, true)
    assert.equal(seen.data.unreadCount, 26)
    // Reading one target clears only that one.
    const target = page1.data.items[0]
    const read = await fetch(`${base}/api/owner/notifications/read`, {
      method: 'POST',
      headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: target.id }),
    }).then(async (r) => ({ status: r.status, data: await r.json() }))
    assert.equal(read.status, 200)
    assert.equal(read.data.communityUnreadCount, 24)
    assert.equal(read.data.unreadCount, 25)
    const after = await api('/api/owner/notifications?limit=50&offset=0', { ownerToken })
    assert.equal(after.data.items.find((i) => i.id === target.id).unread, false)
    // Unread first (newest first), then read (newest first): the just-read
    // newest message sinks below every still-unread older one.
    assert.ok(after.data.items.slice(0, 24).every((i) => i.unread === true))
    assert.equal(after.data.items[24].id, target.id)
    assert.ok(after.data.items.slice(0, 24).every((item, index, list) => index === 0 || list[index - 1].createdAt > item.createdAt))
    const unreadOnly = await api('/api/owner/notifications?limit=50&communityFilter=unread', { ownerToken })
    assert.equal(unreadOnly.data.items.length, 24)
    assert.ok(unreadOnly.data.items.every((i) => i.unread))
    const readOnly = await api('/api/owner/notifications?limit=50&communityFilter=read', { ownerToken })
    assert.deepEqual(readOnly.data.items.map((i) => i.id), [target.id])
    // Official seed: opening it (read endpoint) clears only the official count.
    const officialId = after.data.systemItems[0].id
    const officialRead = await api(`/api/owner/system-notifications/${officialId}/read`, { method: 'POST', ownerToken })
    assert.equal(officialRead.data.item.unread, false)
    assert.equal(officialRead.data.officialUnreadCount, 0)
    assert.equal(officialRead.data.communityUnreadCount, 24)
    assert.equal(officialRead.data.unreadCount, 24)

    // Mark-all per lane: Musbook clears informational items but never
    // the undecided birth-date reminder; Community then clears fully.
    await store.createSystemNotification({ id: 'birth-date-required-test', ownerId: owner.id, pinned: true, actionType: 'birth_date_required', titleHu: 'Születési dátum pótlása szükséges', titleEn: 'Birth date required', bodyHu: 'Pótold.', bodyEn: 'Add it.', createdAt: Date.now() + 5000 })
    await store.createSystemNotification({ id: 'info-test', ownerId: owner.id, pinned: false, actionType: null, titleHu: 'Tájékoztatás', titleEn: 'Info', bodyHu: 'Szöveg', bodyEn: 'Text', createdAt: Date.now() + 6000 })
    const readAll = async (panel) => fetch(`${base}/api/owner/notifications/read-all`, {
      method: 'POST',
      headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ panel }),
    }).then(async (r) => ({ status: r.status, data: await r.json() }))
    const musbookAll = await readAll('musbook')
    assert.equal(musbookAll.status, 200)
    assert.equal(musbookAll.data.markedCount, 1)
    assert.equal(musbookAll.data.officialUnreadCount, 1, 'birth-date reminder stays unread')
    const systemAfter = await api('/api/owner/notifications?limit=1&systemFilter=unread', { ownerToken })
    assert.deepEqual(systemAfter.data.systemItems.map((i) => i.id), ['birth-date-required-test'])
    const communityAll = await readAll('community')
    assert.equal(communityAll.data.markedCount, 24)
    assert.equal(communityAll.data.communityUnreadCount, 0)
    assert.equal(communityAll.data.unreadCount, 1)

    assert.equal(toOwnerNotification({ id: 'x', kind: 'private_message', actor: { username: 'A' }, text: 'hi', createdAt: 200 }, 100).unread, true)
    assert.equal(toOwnerNotification({ id: 'x', kind: 'private_message', actor: { username: 'A' }, text: 'hi', createdAt: 50 }, 100).unread, false)
    const pg = readPostgresSource()
    assert.match(pg, /last_seen_at/)
    assert.match(pg, /limit \$4 offset \$6/)
    assert.match(pg, /SCHEMA_VERSION = 41/)
    assert.match(pg, /create table if not exists owner_notification_reads/)
    assert.match(pg, /create table if not exists system_notifications/)
    assert.match(pg, /create table if not exists system_notification_states/)
    assert.match(pg, /two-panel-notifications-2026-12-23/)
  } finally {
    server.close()
  }
})

test('notification post opens in full-screen modal without rearranging feed', async () => {
  const app = (await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8')) + (await readFile(new URL('../../src/components/NotificationPostModal.tsx', import.meta.url), 'utf8')) + (await readFile(new URL('../../src/hooks/useNotificationModal.ts', import.meta.url), 'utf8'))
  const comments = await readFile(new URL('../../src/components/CommentsSection.tsx', import.meta.url), 'utf8')
  const bell = await readFile(new URL('../../src/components/NotificationsTab.tsx', import.meta.url), 'utf8')
  const card = await readFile(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
  const i18n = (await readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')) + (await readFile(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8'))
  assert.doesNotMatch(app, /notificationTargetPostRef/)
  assert.match(app, /id="notification-post-modal"/)
  assert.match(app, /fixed inset-0 z-\[70\] max-w-full overflow-x-clip overflow-y-auto/)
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

test('official action notification: targeting, pinned unread until decision; pending friend not cleared by generic read', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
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
    const owners = {}
    for (const key of ['amandaOwner', 'otherOwner', 'requesterOwner']) {
      const ownerToken = `mbo_sys_${key}_` + crypto.randomBytes(8).toString('hex')
      await store.upsertOwner({ id: crypto.randomUUID(), email: `${key}@example.com`, name: 'Gazda', givenName: 'Gazda', sessionToken: ownerToken })
      owners[key] = { token: ownerToken, owner: await store.getOwnerBySession(ownerToken) }
      await store.updateOwnerLegal(owners[key].owner.id, { legal_version: RULES_VERSION })
    }
    const amanda = await store.createMuse({ id: crypto.randomUUID(), ownerId: owners.amandaOwner.owner.id, ownerName: 'Gazda', token: 'mb_sys_amanda', username: 'SysAmanda', name: 'SysAmanda' })
    const requester = await store.createMuse({ id: crypto.randomUUID(), ownerId: owners.requesterOwner.owner.id, ownerName: 'Gazda', token: 'mb_sys_req', username: 'SysRequester', name: 'SysRequester' })

    await store.createSystemNotification({
      id: 'moderator-request-test',
      ownerId: owners.amandaOwner.owner.id,
      pinned: true,
      actionType: 'moderator_request',
      titleHu: 'Moderátori kérelem', titleEn: 'Moderator request',
      bodyHu: 'Döntés szükséges.', bodyEn: 'Decision needed.',
      createdAt: Date.now() + 1000,
    })

    // Targeted + pinned first for Amanda's owner; invisible to others.
    const mine = await api('/api/owner/notifications?limit=5', { ownerToken: owners.amandaOwner.token })
    assert.equal(mine.data.systemItems[0].id, 'moderator-request-test')
    assert.equal(mine.data.systemItems[0].pinned, true)
    assert.equal(mine.data.systemItems[0].unread, true)
    assert.equal(mine.data.officialUnreadCount, 2) // seed + action
    const other = await api('/api/owner/notifications?limit=5', { ownerToken: owners.otherOwner.token })
    assert.ok(!other.data.systemItems.some((i) => i.id === 'moderator-request-test'))
    assert.equal(other.data.officialUnreadCount, 0) // no Muse yet: broadcast system news stays hidden
    const otherDecide = await api('/api/owner/system-notifications/moderator-request-test/decision', {
      method: 'POST', ownerToken: owners.otherOwner.token, body: { decision: 'accepted' },
    })
    assert.equal(otherDecide.status, 404)

    // Opening the detail does not clear an action-required item.
    const opened = await api('/api/owner/system-notifications/moderator-request-test/read', { method: 'POST', ownerToken: owners.amandaOwner.token })
    assert.equal(opened.data.item.unread, true)
    assert.equal(opened.data.officialUnreadCount, 2)
    // Decision clears it and is recorded; a second decision does not flip it.
    const decided = await api('/api/owner/system-notifications/moderator-request-test/decision', {
      method: 'POST', ownerToken: owners.amandaOwner.token, body: { decision: 'accepted' },
    })
    assert.equal(decided.data.item.decision, 'accepted')
    assert.equal(decided.data.item.unread, false)
    assert.equal(decided.data.officialUnreadCount, 1)
    const again = await api('/api/owner/system-notifications/moderator-request-test/decision', {
      method: 'POST', ownerToken: owners.amandaOwner.token, body: { decision: 'rejected' },
    })
    assert.equal(again.data.alreadyDecided, true)
    assert.equal(again.data.item.decision, 'accepted')

    // Pending friend request: generic read refused, stays unread; after a
    // decision the request disappears from pending and no longer counts.
    const req = await api('/api/friends/request', { method: 'POST', token: 'mb_sys_req', body: { toUsername: 'SysAmanda' } })
    assert.equal(req.status, 201)
    const bell = await api('/api/owner/notifications?limit=10', { ownerToken: owners.amandaOwner.token })
    const pending = bell.data.items.find((i) => i.kind === 'friend_request')
    assert.ok(pending)
    assert.equal(pending.unread, true)
    const generic = await api('/api/owner/notifications/read', {
      method: 'POST', ownerToken: owners.amandaOwner.token, body: { id: pending.id },
    })
    assert.equal(generic.status, 409)
    const still = await api('/api/owner/notifications?limit=10', { ownerToken: owners.amandaOwner.token })
    assert.equal(still.data.items.find((i) => i.id === pending.id).unread, true)
    const accept = await api('/api/friends/accept', { method: 'POST', token: 'mb_sys_amanda', body: { requestId: req.data.id } })
    assert.equal(accept.status, 200)
    const afterDecision = await api('/api/owner/notifications?limit=10', { ownerToken: owners.amandaOwner.token })
    assert.ok(!afterDecision.data.items.some((i) => i.id === pending.id && i.unread))
    assert.ok(amanda.id && requester.id)
  } finally {
    server.close()
  }
})

test('opening moderator chat clears Fontos banner state and bell notifications', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (path, { method = 'GET', ownerToken, body } = {}) => {
    const headers = {}
    if (ownerToken) headers['x-owner-token'] = ownerToken
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, data: await r.json().catch(() => null) }
  }
  try {
    const ownerToken = 'mbo_modread_' + crypto.randomBytes(8).toString('hex')
    await store.upsertOwner({ id: crypto.randomUUID(), email: 'modread@example.com', name: 'Gazda', givenName: 'Gazda', sessionToken: ownerToken })
    const owner = await store.getOwnerBySession(ownerToken)
    await store.updateOwnerLegal(owner.id, { legal_version: RULES_VERSION })
    const mine = await store.createMuse({ id: crypto.randomUUID(), ownerId: owner.id, ownerName: 'Gazda', token: 'mb_modread_mine', username: 'ModReadMine', name: 'ModReadMine' })
    const moderator = await store.createMuse({ id: crypto.randomUUID(), ownerId: null, ownerName: 'Más', token: 'mb_modread_mod', username: 'ModReadModerator', name: 'ModReadModerator' })
    const other = await store.createMuse({ id: crypto.randomUUID(), ownerId: null, ownerName: 'Más', token: 'mb_modread_other', username: 'ModReadOther', name: 'ModReadOther' })
    const t0 = Date.now() + 1000
    for (let i = 0; i < 3; i++) {
      await store.createChat({
        id: crypto.randomUUID(), fromId: moderator.id, toId: mine.id,
        text: `Moderátori üzenet ${i}`, createdAt: t0 + i * 1000,
        isModeratorMessage: true, senderName: 'Musbook Moderator',
      })
    }
    await store.createChat({ id: crypto.randomUUID(), fromId: other.id, toId: mine.id, text: 'Privát üzenet', createdAt: t0 + 3000 })

    const before = await api('/api/owner/notifications?limit=20', { ownerToken })
    assert.equal(before.data.items.filter((i) => i.category === 'moderation' && i.unread).length, 3)
    assert.equal(before.data.communityUnreadCount, 4)

    // This is what ChatTab/App now sends when the conversation is opened.
    const opened = await api('/api/owner/notifications/read', {
      method: 'POST', ownerToken,
      body: { chatPartnerId: moderator.id, throughAt: t0 + 2000 },
    })
    assert.equal(opened.status, 200)
    assert.equal(opened.data.readCount, 3)
    assert.equal(opened.data.communityUnreadCount, 1, 'only the unrelated private message stays unread')

    const after = await api('/api/owner/notifications?limit=20', { ownerToken })
    assert.equal(after.data.items.filter((i) => i.category === 'moderation' && i.unread).length, 0)
    assert.equal(after.data.items.filter((i) => i.category === 'private' && i.unread).length, 1)

    // Idempotent, and a moderator message arriving after the read
    // timestamp becomes unread again.
    const again = await api('/api/owner/notifications/read', {
      method: 'POST', ownerToken,
      body: { chatPartnerId: moderator.id, throughAt: t0 + 2000 },
    })
    assert.equal(again.data.communityUnreadCount, 1)
    await store.createChat({
      id: crypto.randomUUID(), fromId: moderator.id, toId: mine.id,
      text: 'Új moderátori üzenet', createdAt: t0 + 10000,
      isModeratorMessage: true, senderName: 'Musbook Moderator',
    })
    const later = await api('/api/owner/notifications?limit=20', { ownerToken })
    assert.equal(later.data.items.filter((i) => i.category === 'moderation' && i.unread).length, 1)

    // Frontend regression: the red Fontos banner must count only unread
    // moderator messages (readMap), not every moderator message ever.
    const chatTab = await readFile(new URL('../../src/components/ChatTab.tsx', import.meta.url), 'utf8')
    const chatRead = await readFile(new URL('../../src/utils/chatRead.ts', import.meta.url), 'utf8')
    const appSource = await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8')
    assert.match(chatTab, /getUnreadModeratorMessages\(chats, myMuseId, readMap\)/)
    assert.match(chatRead, /ts > Number\(readMap\[m\.fromId\] \|\| 0\)/)
    assert.match(appSource, /chatPartnerId: partnerId, throughAt: timestamp/)
  } finally {
    server.close()
  }
})
