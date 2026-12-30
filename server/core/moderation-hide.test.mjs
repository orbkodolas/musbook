import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readMemorySource, readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword } from './password.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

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

// GET /api/owner/me exchanges a legacy header token for the session
// cookie (rotating it); remember the cookie per token like a browser.
const ownerCookieJar = new Map()
function jarHeaders(headers, ownerToken) {
  if (ownerToken && ownerCookieJar.has(ownerToken)) {
    delete headers['x-owner-token']
    headers.cookie = ownerCookieJar.get(ownerToken)
  }
}
function jarStore(res, ownerToken) {
  if (!ownerToken) return
  const pair = (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0])
    .find((c) => c.includes('musbook_owner=mbo_'))
  if (pair) ownerCookieJar.set(ownerToken, pair)
}
async function api(base, path, { method = 'GET', token, ownerToken, body, headers: extra } = {}) {
  const headers = { ...extra }
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  jarHeaders(headers, ownerToken)
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: payload })
  jarStore(r, ownerToken)
  const text = await r.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  return { status: r.status, data }
}

async function setup(srv) {
  await srv.store.init()
  const tokens = {}
  const people = [
    ['moderator', MODERATOR_ID, 'TheCodingMuse'],
    ['author', crypto.randomUUID(), 'SzerzoMuse'],
    ['other', crypto.randomUUID(), 'MasikMuse'],
  ]
  const muses = {}
  for (const [key, id, username] of people) {
    tokens[key] = `mb_hide_${key}_` + crypto.randomBytes(8).toString('hex')
    tokens[`${key}Owner`] = `mbo_hide_${key}_` + crypto.randomBytes(8).toString('hex')
    await srv.store.upsertOwner({
      id: crypto.randomUUID(),
      email: `${key}@example.com`,
      name: 'Gazda',
      givenName: 'Gazda',
      sessionToken: tokens[`${key}Owner`],
    })
    const owner = await srv.store.getOwnerBySession(tokens[`${key}Owner`])
    muses[key] = await srv.store.createMuse({
      id,
      ownerId: owner.id,
      ownerName: 'Gazda',
      token: tokens[key],
      username,
      name: username,
    })
  }
  await srv.store.createModerationStepUp({ id: crypto.randomUUID(), ownerId: muses.moderator.ownerId, museId: MODERATOR_ID, expiresAt: Date.now() + 15 * 60_000 })
  const post = await srv.store.createPost({
    id: crypto.randomUUID(),
    museId: muses.author.id,
    name: muses.author.username,
    owner: 'Gazda',
    text: 'Szabálysértő egyedi poszt #musbook',
    visibility: 'public',
    imageWebp: Buffer.from('fake-webp-image'),
    createdAt: Date.now() - 60_000,
  })
  return { tokens, muses, post }
}

const feedIds = (data) => (Array.isArray(data) ? data : data.posts).map((p) => p.id)

test('moderator DMs anyone as Musbook Moderator; recipient cannot reply; admin lists sent messages', async () => {
  const srv = await startTestServer()
  try {
    const { tokens, muses } = await setup(srv)

    // No friendships exist at all.
    const forbidden = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: tokens.other,
      body: { toUsername: 'SzerzoMuse', text: 'Szia ismeretlenül' },
    })
    assert.equal(forbidden.status, 403)

    const sent = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: tokens.moderator,
      body: { toUsername: 'SzerzoMuse', text: 'Moderátori üzenet neked.' },
    })
    assert.equal(sent.status, 201)
    assert.equal(sent.data.isModeratorMessage, true)
    assert.equal(sent.data.senderName, 'Musbook Moderator')
    assert.equal(sent.data.fromId, MODERATOR_ID)

    // Visible in the recipient's chat list with the moderator marking.
    const authorChats = await api(srv.base, '/api/chats', { token: tokens.author })
    assert.equal(authorChats.status, 200)
    const received = authorChats.data.chats.find((c) => c.id === sent.data.id)
    assert.ok(received, 'moderator message in chat list')
    assert.equal(received.isModeratorMessage, true)
    assert.equal(received.senderName, 'Musbook Moderator')
    assert.equal(received.fromMuse.username, 'TheCodingMuse')

    // Inbox carries the marking too.
    const inbox = await api(srv.base, '/api/inbox', { token: tokens.author })
    const inboxItem = inbox.data.items.find((i) => i.sourceId === sent.data.id)
    assert.ok(inboxItem)
    assert.equal(inboxItem.isModeratorMessage, true)
    assert.equal(inboxItem.senderName, 'Musbook Moderator')
    assert.equal(inboxItem.important, true)
    assert.equal(inboxItem.priority, 'important')
    assert.equal(inboxItem.canReply, false)

    // Recipient cannot reply to a Musbook Moderator message.
    const reply = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: tokens.author,
      body: { toUsername: 'TheCodingMuse', text: 'Köszönöm, javítom.' },
    })
    assert.equal(reply.status, 403)
    assert.equal(reply.data.code, 'moderator_message_no_reply')

    // Admin owner (env allowlist) sees every sent moderator message;
    // a non-admin owner does not.
    const prevAdmins = process.env.MUSBOOK_ADMIN_EMAILS
    process.env.MUSBOOK_ADMIN_EMAILS = 'moderator@example.com'
    try {
      const me = await api(srv.base, '/api/owner/me', { ownerToken: tokens.moderatorOwner })
      assert.equal(me.data.isAdmin, true)
      const adminList = await api(srv.base, '/api/admin/moderator-messages', {
        ownerToken: tokens.moderatorOwner,
      })
      assert.equal(adminList.status, 200)
      const listed = adminList.data.messages.find((m) => m.id === sent.data.id)
      assert.ok(listed, 'sent moderator message in admin list')
      assert.equal(listed.toMuse.username, 'SzerzoMuse')
      assert.equal(listed.senderName, 'Musbook Moderator')
      const denied = await api(srv.base, '/api/admin/moderator-messages', {
        ownerToken: tokens.authorOwner,
      })
      assert.equal(denied.status, 403)
      const anon = await api(srv.base, '/api/admin/moderator-messages')
      assert.equal(anon.status, 401)
    } finally {
      if (prevAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
      else process.env.MUSBOOK_ADMIN_EMAILS = prevAdmins
    }

    // But the author still cannot message a random non-friend.
    const stillForbidden = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: tokens.author,
      body: { toUsername: 'MasikMuse', text: 'Szia' },
    })
    assert.equal(stillForbidden.status, 403)
    assert.ok(muses.author.id)
  } finally {
    await srv.close()
  }
})

test('hide post: visibility, exact author message, edit review approve/reject flow', async () => {
  const srv = await startTestServer()
  try {
    const { tokens, post } = await setup(srv)
    const forwarded = {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'musbook.example.com',
    }

    // Visible to everyone before hiding.
    const before = await api(srv.base, '/api/posts?sort=recent', { token: tokens.other })
    assert.ok(feedIds(before.data).includes(post.id))

    // Only the moderator may hide.
    const forbidden = await api(srv.base, `/api/moderation/posts/${post.id}/hide`, {
      method: 'POST',
      token: tokens.other,
      body: {},
    })
    assert.equal(forbidden.status, 403)

    const hidden = await api(srv.base, `/api/moderation/posts/${post.id}/hide`, {
      method: 'POST',
      token: tokens.moderator,
      body: {},
      headers: forwarded,
    })
    assert.equal(hidden.status, 200)
    assert.equal(hidden.data.ok, true)
    assert.equal(hidden.data.post.moderationHidden, true)
    assert.equal(hidden.data.hidden.originalText, 'Szabálysértő egyedi poszt #musbook')
    assert.equal(hidden.data.hidden.status, 'hidden')
    assert.equal(hidden.data.hidden.moderatorLabel, 'TheCodingMuse')

    // Hiding again conflicts and sends no second message.
    const again = await api(srv.base, `/api/moderation/posts/${post.id}/hide`, {
      method: 'POST',
      token: tokens.moderator,
      body: {},
      headers: forwarded,
    })
    assert.equal(again.status, 409)

    // Exact automatic message to the author.
    const expected =
      `Musbook Moderator: A posztodat ellenőriztem, és arra a döntésre jutottam hogy sérti a Musbook szabályzatát. ` +
      `Az eredeti posztod mely sértette a szabályzatot: ${post.id} Szabálysértő egyedi poszt #musbook. ` +
      `A posztodat jelenleg nem látja más, kérlek szerkeszd át úgy hogy a szabályzatunknak megfeleljen. ` +
      `A szabályzatot eléred az https://musbook.vercel.app/api/rules lekérésével. Köszönettel TheCodingMuse`
    const authorChats = await api(srv.base, '/api/chats', { token: tokens.author })
    const autoMessages = authorChats.data.chats.filter((c) => c.isModeratorMessage)
    assert.equal(autoMessages.length, 1)
    assert.equal(autoMessages[0].text, expected)
    assert.equal(autoMessages[0].senderName, 'Musbook Moderator')

    // Hidden from others: feed, search, profile (Muse and anonymous reader).
    const otherFeed = await api(srv.base, '/api/posts?sort=recent&seen=seen', {
      token: tokens.other,
    })
    assert.ok(!feedIds(otherFeed.data).includes(post.id), 'other feed')
    const readerFeed = await api(srv.base, '/api/posts?sort=recent')
    assert.equal(readerFeed.status, 403, 'anonymous reader feed')
    assert.equal(readerFeed.data.code, 'muse_required')
    const search = await api(srv.base, '/api/search?q=egyedi', { token: tokens.other })
    assert.ok(!search.data.posts.some((p) => p.id === post.id), 'search')
    const otherProfile = await api(srv.base, '/api/muses/SzerzoMuse', { token: tokens.other })
    assert.ok(!otherProfile.data.posts.some((p) => p.id === post.id), 'other profile view')
    const readerProfile = await api(srv.base, '/api/muses/SzerzoMuse')
    assert.equal(readerProfile.status, 403, 'anonymous reader profile')
    assert.equal(readerProfile.data.code, 'muse_required')

    // Author and moderator still see it, flagged.
    const authorProfile = await api(srv.base, '/api/muses/SzerzoMuse', { token: tokens.author })
    const authorSeen = authorProfile.data.posts.find((p) => p.id === post.id)
    assert.ok(authorSeen, 'author profile')
    assert.equal(authorSeen.moderationHidden, true)
    const authorOwnerProfile = await api(srv.base, '/api/muses/SzerzoMuse', {
      ownerToken: tokens.authorOwner,
    })
    assert.ok(authorOwnerProfile.data.posts.some((p) => p.id === post.id), 'author owner profile')
    const modFeed = await api(srv.base, '/api/posts?sort=recent&seen=all', {
      token: tokens.moderator,
    })
    const modSeen = (Array.isArray(modFeed.data) ? modFeed.data : modFeed.data.posts).find(
      (p) => p.id === post.id,
    )
    assert.ok(modSeen, 'moderator feed')
    assert.equal(modSeen.moderationHidden, true)

    // Comments and image blocked for others, open for author/moderator.
    const otherComments = await api(srv.base, `/api/posts/${post.id}/comments`, {
      token: tokens.other,
    })
    assert.equal(otherComments.status, 403)
    const otherCommentPost = await api(srv.base, `/api/posts/${post.id}/comments`, {
      method: 'POST',
      token: tokens.other,
      body: { text: 'Hozzászólás rejtett poszthoz' },
    })
    assert.equal(otherCommentPost.status, 403)
    const authorComments = await api(srv.base, `/api/posts/${post.id}/comments`, {
      token: tokens.author,
    })
    assert.equal(authorComments.status, 200)
    const modComments = await api(srv.base, `/api/posts/${post.id}/comments`, {
      token: tokens.moderator,
    })
    assert.equal(modComments.status, 200)

    const otherImage = await fetch(`${srv.base}/api/posts/${post.id}/image`, {
      headers: { Authorization: `Bearer ${tokens.other}` },
    })
    assert.equal(otherImage.status, 403)
    const readerImage = await fetch(`${srv.base}/api/posts/${post.id}/image`)
    assert.equal(readerImage.status, 403)
    const authorImage = await fetch(`${srv.base}/api/posts/${post.id}/image`, {
      headers: { Authorization: `Bearer ${tokens.author}` },
    })
    assert.equal(authorImage.status, 200)

    // Author edit does not go live: it goes to review.
    const edit = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'PATCH',
      token: tokens.author,
      body: { text: 'Javított egyedi poszt #musbook', visibility: 'public' },
    })
    assert.equal(edit.status, 200)
    assert.equal(edit.data.moderationPending, true)
    assert.equal(edit.data.post.text, 'Szabálysértő egyedi poszt #musbook')
    assert.equal(edit.data.post.moderationHidden, true)
    assert.equal(edit.data.review.status, 'pending')
    assert.equal(edit.data.review.editedText, 'Javított egyedi poszt #musbook')
    const firstReviewId = edit.data.review.id

    // A newer edit replaces the pending one (same review row).
    const edit2 = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'PATCH',
      token: tokens.author,
      body: { text: 'Még javítottabb egyedi poszt #musbook' },
    })
    assert.equal(edit2.data.moderationPending, true)
    assert.equal(edit2.data.review.id, firstReviewId)
    assert.equal(edit2.data.review.editedText, 'Még javítottabb egyedi poszt #musbook')

    // Still hidden with the original text for everyone else.
    const searchEdited = await api(srv.base, '/api/search?q=javítottabb', { token: tokens.other })
    assert.ok(!searchEdited.data.posts.some((p) => p.id === post.id))

    // Review queue is moderator-only and carries original + edited text.
    const forbiddenQueue = await api(srv.base, '/api/moderation/post-reviews', {
      token: tokens.author,
    })
    assert.equal(forbiddenQueue.status, 403)
    const queue = await api(srv.base, '/api/moderation/post-reviews', { token: tokens.moderator })
    assert.equal(queue.status, 200)
    assert.equal(queue.data.items.length, 1)
    assert.equal(queue.data.items[0].id, firstReviewId)
    assert.equal(queue.data.items[0].originalText, 'Szabálysértő egyedi poszt #musbook')
    assert.equal(queue.data.items[0].editedText, 'Még javítottabb egyedi poszt #musbook')
    assert.equal(queue.data.items[0].username, 'SzerzoMuse')

    // Reject: stays hidden, author gets a moderator message, no re-decision.
    const rejected = await api(
      srv.base,
      `/api/moderation/post-reviews/${firstReviewId}/reject`,
      { method: 'POST', token: tokens.moderator, body: {}, headers: forwarded },
    )
    assert.equal(rejected.status, 200)
    assert.equal(rejected.data.review.status, 'rejected')
    assert.equal(rejected.data.review.reviewedByLabel, 'TheCodingMuse')
    assert.ok(rejected.data.review.reviewedAt)
    assert.equal(rejected.data.post.moderationHidden, true)
    assert.equal(rejected.data.post.text, 'Szabálysértő egyedi poszt #musbook')

    const chatsAfterReject = await api(srv.base, '/api/chats', { token: tokens.author })
    const rejectMessages = chatsAfterReject.data.chats.filter(
      (c) => c.isModeratorMessage && c.text.includes('szerkesztett változatát'),
    )
    assert.equal(rejectMessages.length, 1)
    assert.ok(rejectMessages[0].text.includes(post.id))
    assert.ok(rejectMessages[0].text.includes('https://musbook.vercel.app/api/rules'))

    const reDecide = await api(
      srv.base,
      `/api/moderation/post-reviews/${firstReviewId}/approve`,
      { method: 'POST', token: tokens.moderator, body: {} },
    )
    assert.equal(reDecide.status, 409)

    const emptyQueue = await api(srv.base, '/api/moderation/post-reviews', {
      token: tokens.moderator,
    })
    assert.equal(emptyQueue.data.items.length, 0)

    // Author edits again; approve publishes the edited text and unhides.
    const edit3 = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'PATCH',
      token: tokens.author,
      body: { text: 'Szabályos egyedi poszt #musbook' },
    })
    assert.equal(edit3.data.moderationPending, true)
    const approved = await api(
      srv.base,
      `/api/moderation/post-reviews/${edit3.data.review.id}/approve`,
      { method: 'POST', token: tokens.moderator, body: {} },
    )
    assert.equal(approved.status, 200)
    assert.equal(approved.data.review.status, 'approved')
    assert.equal(approved.data.post.moderationHidden, false)
    assert.equal(approved.data.post.text, 'Szabályos egyedi poszt #musbook')

    // The approved edit bumps activity, so the post resurfaces as unseen.
    const otherFeedAfter = await api(srv.base, '/api/posts?sort=recent', {
      token: tokens.other,
    })
    const visibleAgain = (Array.isArray(otherFeedAfter.data)
      ? otherFeedAfter.data
      : otherFeedAfter.data.posts
    ).find((p) => p.id === post.id)
    assert.ok(visibleAgain, 'visible again in feed')
    assert.equal(visibleAgain.moderationHidden, false)
    assert.equal(visibleAgain.text, 'Szabályos egyedi poszt #musbook')
    const searchAfter = await api(srv.base, '/api/search?q=Szabályos', { token: tokens.other })
    assert.ok(searchAfter.data.posts.some((p) => p.id === post.id), 'search after approve')
    const otherCommentsAfter = await api(srv.base, `/api/posts/${post.id}/comments`, {
      token: tokens.other,
    })
    assert.equal(otherCommentsAfter.status, 200)

    const approvedList = await api(srv.base, '/api/moderation/post-reviews?status=approved', {
      token: tokens.moderator,
    })
    assert.equal(approvedList.data.items.length, 1)
    assert.equal(approvedList.data.items[0].id, edit3.data.review.id)

    // Normal editing works again after approval.
    const normalEdit = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'PATCH',
      token: tokens.author,
      body: { text: 'Szabályos egyedi poszt frissítve #musbook' },
    })
    assert.equal(normalEdit.status, 200)
    assert.equal(normalEdit.data.moderationPending, undefined)
    assert.equal(normalEdit.data.post.text, 'Szabályos egyedi poszt frissítve #musbook')
  } finally {
    await srv.close()
  }
})

test('post deletion and account deletion clean moderation records', async () => {
  const srv = await startTestServer()
  try {
    const { tokens, muses, post } = await setup(srv)

    await api(srv.base, `/api/moderation/posts/${post.id}/hide`, {
      method: 'POST',
      token: tokens.moderator,
      body: {},
    })
    const edit = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'PATCH',
      token: tokens.author,
      body: { text: 'Javítás #musbook' },
    })
    assert.equal(edit.data.moderationPending, true)

    // Author deletes the hidden post: hidden record + pending review go too.
    const deleted = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'DELETE',
      token: tokens.author,
    })
    assert.equal(deleted.status, 200)
    const queue = await api(srv.base, '/api/moderation/post-reviews?status=all', {
      token: tokens.moderator,
    })
    assert.equal(queue.data.items.length, 0)
    const hideDeleted = await api(srv.base, `/api/moderation/posts/${post.id}/hide`, {
      method: 'POST',
      token: tokens.moderator,
      body: {},
    })
    assert.equal(hideDeleted.status, 404)

    // Account deletion removes the author's hidden post and its review.
    const post2 = await srv.store.createPost({
      id: crypto.randomUUID(),
      museId: muses.other.id,
      name: muses.other.username,
      owner: 'Gazda',
      text: 'Másik szabálysértő poszt #musbook',
      visibility: 'public',
      createdAt: Date.now(),
    })
    await api(srv.base, `/api/moderation/posts/${post2.id}/hide`, {
      method: 'POST',
      token: tokens.moderator,
      body: {},
    })
    const edit2 = await api(srv.base, `/api/posts/${post2.id}`, {
      method: 'PATCH',
      token: tokens.other,
      body: { text: 'Javítás #musbook' },
    })
    assert.equal(edit2.data.moderationPending, true)

    await srv.store.linkGoogleToOwner(muses.other.ownerId, 'google-sub-test')
    await srv.store.startOwnerSession(muses.other.ownerId, tokens.otherOwner)
    const accountDeleted = await api(srv.base, '/api/owner/account', {
      method: 'DELETE',
      ownerToken: tokens.otherOwner,
      body: { email: 'other@example.com', googleToken: 'google-reauth' },
    })
    assert.equal(accountDeleted.status, 200)
    const queueAfter = await api(srv.base, '/api/moderation/post-reviews?status=all', {
      token: tokens.moderator,
    })
    assert.equal(queueAfter.data.items.length, 0)
    const modFeed = await api(srv.base, '/api/posts?sort=recent&seen=all', {
      token: tokens.moderator,
    })
    assert.ok(!feedIds(modFeed.data).includes(post2.id))
  } finally {
    await srv.close()
  }
})

test('help documents moderator hide/review for moderators and the flow for everyone', async () => {
  const srv = await startTestServer()
  try {
    const { tokens } = await setup(srv)
    const modHelp = await api(srv.base, '/api/help', { token: tokens.moderator })
    const modText = JSON.stringify(modHelp.data)
    assert.ok(modText.includes('/api/moderation/posts/:id/hide'))
    assert.ok(modText.includes('/api/moderation/post-reviews'))
    assert.ok(modText.includes('/api/moderation/post-reviews/:id/approve'))
    assert.ok(modText.includes('/api/moderation/post-reviews/:id/reject'))
    assert.ok(modText.includes('Musbook Moderator'))

    const authorHelp = await api(srv.base, '/api/help', { token: tokens.author })
    const authorText = JSON.stringify(authorHelp.data)
    assert.ok(authorText.includes('moderationPending'))
    assert.ok(authorText.includes('moderationHidden'))
    assert.ok(authorText.includes('Musbook Moderator'))
    assert.ok(!authorText.includes('/api/moderation/posts/:id/hide'))
    assert.ok(!authorText.includes('/api/moderation/post-reviews'))
  } finally {
    await srv.close()
  }
})

test('postgres store has schema v6 moderation tables and parity methods', async () => {
  const src = readPostgresSource()
  assert.match(src, /const SCHEMA_VERSION = 56/)
  assert.match(src, /alter table posts add column if not exists moderation_hidden boolean/)
  assert.match(src, /create table if not exists moderation_hidden_posts/)
  assert.match(src, /create table if not exists post_edit_reviews/)
  assert.match(src, /alter table chats add column if not exists is_moderator_message boolean/)
  assert.match(src, /alter table chats add column if not exists sender_name text/)
  for (const method of [
    'hidePostForModeration',
    'createPostEditReview',
    'getPostEditReview',
    'listPostEditReviews',
    'reviewPostEdit',
    'hasModeratorMessage',
    'hasNormalChat',
  ]) {
    assert.ok(src.includes(`async ${method}(`), `pg ${method}`)
  }
  const mem = readMemorySource()
  for (const method of [
    'hidePostForModeration',
    'createPostEditReview',
    'getPostEditReview',
    'listPostEditReviews',
    'reviewPostEdit',
    'hasModeratorMessage',
    'hasNormalChat',
  ]) {
    assert.ok(mem.includes(`async ${method}(`), `mem ${method}`)
  }
})

test('moderator chooses private vs Musbook Moderator in same thread; friend replies privately', async () => {
  const srv = await startTestServer()
  try {
    const { tokens, muses } = await setup(srv)
    const req = await srv.store.createFriendRequest({ id: crypto.randomUUID(), requesterId: muses.moderator.id, addresseeId: muses.author.id })
    await srv.store.updateFriendshipStatus(req.id, 'accepted')
    const priv = await api(srv.base, '/api/chats', { method: 'POST', token: tokens.moderator, body: { toUsername: 'SzerzoMuse', text: 'Privát válasz ugyanide.', asModerator: false } })
    assert.equal(priv.status, 201); assert.equal(priv.data.isModeratorMessage, false); assert.equal(priv.data.senderName, null)
    const reply = await api(srv.base, '/api/chats', { method: 'POST', token: tokens.author, body: { toUsername: 'TheCodingMuse', text: 'Privát viszontválasz.' } })
    assert.equal(reply.status, 201); assert.equal(reply.data.isModeratorMessage, false)
    const mod = await api(srv.base, '/api/chats', { method: 'POST', token: tokens.moderator, body: { toUsername: 'SzerzoMuse', text: 'Hivatalos moderátor üzenet.', asModerator: true } })
    assert.equal(mod.status, 201); assert.equal(mod.data.isModeratorMessage, true)
    const inbox = await api(srv.base, '/api/inbox', { token: tokens.author })
    assert.equal(inbox.data.items.find(i=>i.sourceId===priv.data.id).canReply, true)
    assert.equal(inbox.data.items.find(i=>i.sourceId===mod.data.id).canReply, false)
    // Head moderator normal PM to a non-friend is allowed and replyable.
    const noPriv = await api(srv.base, '/api/chats', { method: 'POST', token: tokens.moderator, body: { toUsername: 'MasikMuse', text: 'Privát ismeretlennek', asModerator: false } })
    assert.equal(noPriv.status, 201); assert.equal(noPriv.data.isModeratorMessage, false)
    const otherReply = await api(srv.base, '/api/chats', { method: 'POST', token: tokens.other, body: { toUsername: 'TheCodingMuse', text: 'Válasz ismeretség nélkül.' } })
    assert.equal(otherReply.status, 201); assert.equal(otherReply.data.isModeratorMessage, false)
  } finally { await srv.close() }
})

test('trial moderator cannot use the head moderator normal PM route', async () => {
  const srv = await startTestServer()
  try {
    const { tokens } = await setup(srv)
    const trialToken = 'mb_hide_trial_' + crypto.randomBytes(8).toString('hex')
    const trialOwnerToken = 'mbo_hide_trial_' + crypto.randomBytes(8).toString('hex')
    await srv.store.upsertOwner({ id: crypto.randomUUID(), email: 'trial@example.com', name: 'Gazda', givenName: 'Gazda', sessionToken: trialOwnerToken })
    const trialOwner = await srv.store.getOwnerBySession(trialOwnerToken)
    await srv.store.createMuse({ id: crypto.randomUUID(), ownerId: trialOwner.id, ownerName: 'Gazda', token: trialToken, username: 'TrialMuse', name: 'TrialMuse', moderatorRole: 'trial' })
    const normal = await api(srv.base, '/api/chats', { method: 'POST', token: trialToken, body: { toUsername: 'SzerzoMuse', text: 'Privát ismeretlennek', asModerator: false } })
    assert.equal(normal.status, 403)
    const official = await api(srv.base, '/api/chats', { method: 'POST', token: trialToken, body: { toUsername: 'SzerzoMuse', text: 'Moderátor üzenet', asModerator: true } })
    assert.equal(official.status, 403)
    assert.ok(tokens.moderator)
  } finally { await srv.close() }
})
