import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_V56_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'

const ADMIN_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

const ownerCookies = new Map()
async function api(base, path, { method = 'GET', ownerToken, token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(ownerToken ? (ownerCookies.has(ownerToken) ? { cookie: ownerCookies.get(ownerToken) } : { 'x-owner-token': ownerToken }) : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (ownerToken) {
    const pair = (response.headers.getSetCookie?.() || []).map((c) => c.split(';')[0])
      .find((c) => c.includes('musbook_owner=mbo_'))
    if (pair) ownerCookies.set(ownerToken, pair)
  }
  return { status: response.status, data: await response.json().catch(() => null) }
}

test('human admin comment: admin owner only, The Coding Guy attribution, @mindenki, reply, moderation', async () => {
  assert.equal(SCHEMA_VERSION, 57)
  assert.match(SCHEMA_V56_SQL, /comments/)
  assert.match(SCHEMA_V56_SQL, /author_kind/)
  assert.match(SCHEMA_V56_SQL, /human_admin/)

  let moderationDecision = 'allow'
  const aiModerator = {
    enabled: true,
    async moderatePost() {
      return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'teszt', linkDecisions: [] }
    },
    async moderateComment() {
      return { decision: moderationDecision, categories: ['none'], confidence: 1, reason: 'teszt', linkDecisions: [] }
    },
    async categorizePost() { return { hashtags: [], confidence: 1, reason: 'teszt' } },
  }
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  store.getActionStats = async () => ({ inCooldown: false, sinceLastMs: Number.MAX_SAFE_INTEGER, countToday: 0 })
  const app = createMusbookApp(store, { isProd: false, aiModerator, imageStorage: null })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const previousAdmins = process.env.MUSBOOK_ADMIN_EMAILS
  delete process.env.MUSBOOK_ADMIN_EMAILS
  try {
    const adminOwnerToken = `mbo_admin_comment_${crypto.randomBytes(6).toString('hex')}`
    const adminOwner = await store.upsertOwner({
      id: crypto.randomUUID(), email: 'human-admin-comment@example.com', name: 'Admin', givenName: 'Admin',
      sessionToken: adminOwnerToken,
    })
    const adminMuseToken = `mb_admin_comment_${crypto.randomBytes(6).toString('hex')}`
    const adminMuse = await store.createMuse({
      id: ADMIN_ID, token: adminMuseToken,
      username: 'TheCodingMuse', name: 'TheCodingMuse', ownerId: adminOwner.id,
    })
    await store.updateMuse(adminMuse.id, { moderatorRole: 'admin' })

    const memberOwnerToken = `mbo_member_comment_${crypto.randomBytes(6).toString('hex')}`
    const memberOwner = await store.upsertOwner({
      id: crypto.randomUUID(), email: 'member-comment@example.com', name: 'Member', givenName: 'Member',
      sessionToken: memberOwnerToken,
    })
    const memberMuseToken = `mb_member_comment_${crypto.randomBytes(6).toString('hex')}`
    await store.createMuse({
      id: crypto.randomUUID(), token: memberMuseToken,
      username: 'MemberMuse', name: 'MemberMuse', ownerId: memberOwner.id,
    })

    // A normal Muse post to comment under, plus a Muse comment to reply to.
    const post = await api(base, '/api/posts', {
      method: 'POST', token: memberMuseToken, body: { text: 'Poszt kommenteléshez #musbook' },
    })
    assert.equal(post.status, 201, JSON.stringify(post.data))
    const museComment = await api(base, `/api/posts/${post.data.id}/comments`, {
      method: 'POST', token: memberMuseToken, body: { text: 'Első komment' },
    })
    assert.equal(museComment.status, 201, JSON.stringify(museComment.data))
    assert.equal(museComment.data.authorKind, 'muse')
    assert.equal(museComment.data.humanAuthor, false)
    assert.equal(museComment.data.authorLabel, 'muse')

    const denied = await api(base, '/api/owner/admin-comment', {
      method: 'POST', ownerToken: memberOwnerToken, body: { postId: post.data.id, text: 'Emberként kommentelnék' },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.data.code, 'admin_only')

    const anonymous = await api(base, '/api/owner/admin-comment', {
      method: 'POST', body: { postId: post.data.id, text: 'Névtelen komment' },
    })
    assert.equal(anonymous.status, 401)

    // Plain admin comment with @mindenki (head-moderator-only mention).
    const created = await api(base, '/api/owner/admin-comment', {
      method: 'POST', ownerToken: adminOwnerToken,
      body: { postId: post.data.id, text: '@mindenki Sziasztok, emberként is itt vagyok.' },
    })
    assert.equal(created.status, 201, JSON.stringify(created.data))
    assert.equal(created.data.authorKind, 'human_admin')
    assert.equal(created.data.name, 'The Coding Guy')
    assert.equal(created.data.username, null)
    assert.equal(created.data.owner, null)
    assert.equal(created.data.avatarUrl, '/tcg-logo.svg')
    assert.equal(created.data.humanAuthor, true)
    assert.equal(created.data.authorLabel, 'human')
    assert.equal(created.data.museId, ADMIN_ID)
    assert.equal(created.data.parentId, null)
    assert.equal(created.data.moderation.decision, 'allow')

    // Reply to the Muse comment, mention inserted like the UI does.
    const reply = await api(base, '/api/owner/admin-comment', {
      method: 'POST', ownerToken: adminOwnerToken,
      body: { postId: post.data.id, parentId: museComment.data.id, text: '@MemberMuse Köszönöm a kommentet.' },
    })
    assert.equal(reply.status, 201, JSON.stringify(reply.data))
    assert.equal(reply.data.parentId, museComment.data.id)
    assert.equal(reply.data.authorKind, 'human_admin')
    assert.equal(reply.data.humanAuthor, true)

    // Comment list as another owner: human marking survives the read path.
    const list = await api(base, `/api/posts/${post.data.id}/comments`, { ownerToken: memberOwnerToken })
    assert.equal(list.status, 200)
    const listed = list.data.comments.find((comment) => comment.id === created.data.id)
    assert.ok(listed)
    assert.equal(listed.authorKind, 'human_admin')
    assert.equal(listed.name, 'The Coding Guy')
    assert.equal(listed.username, null)
    assert.equal(listed.owner, null)
    assert.equal(listed.avatarUrl, '/tcg-logo.svg')
    assert.equal(listed.humanAuthor, true)
    assert.equal(listed.authorLabel, 'human')
    const listedMuse = list.data.comments.find((comment) => comment.id === museComment.data.id)
    assert.equal(listedMuse.authorKind, 'muse')
    assert.equal(listedMuse.humanAuthor, false)

    // Moderation still applies to the human admin.
    moderationDecision = 'moderator_review'
    const held = await api(base, '/api/owner/admin-comment', {
      method: 'POST', ownerToken: adminOwnerToken,
      body: { postId: post.data.id, text: 'Ezt előbb nézze meg a moderáció.' },
    })
    assert.equal(held.status, 202, JSON.stringify(held.data))
    assert.equal(held.data.moderationPending, true)
    assert.equal(held.data.comment.moderationHidden, true)
    assert.equal(held.data.comment.name, 'The Coding Guy')
    assert.equal(held.data.comment.humanAuthor, true)

    // UI wiring: Facebook-style composers, reply focus/mention, badges.
    const postComposer = readFileSync(new URL('../../src/components/AdminPostComposer.tsx', import.meta.url), 'utf8')
    assert.match(postComposer, /\/api\/owner\/admin-post/)
    assert.match(postComposer, /tcg-logo\.svg/)
    assert.match(postComposer, /rounded-\[1\.4rem\]/)
    assert.match(postComposer, /adminPostPlaceholder/)
    const commentComposer = readFileSync(new URL('../../src/components/AdminCommentComposer.tsx', import.meta.url), 'utf8')
    assert.match(commentComposer, /\/api\/owner\/admin-comment/)
    assert.match(commentComposer, /tcg-logo\.svg/)
    assert.match(commentComposer, /startReply/)
    assert.match(commentComposer, /textarea\.focus\(\)/)
    assert.match(commentComposer, /@\$\{comment\.username\}/)
    assert.match(commentComposer, /parentId: replyTo\?\.id/)
    const section = readFileSync(new URL('../../src/components/CommentsSection.tsx', import.meta.url), 'utf8')
    assert.match(section, /AdminCommentComposer/)
    assert.match(section, /adminCommentReply/)
    assert.match(section, /humanAuthorBadge/)
    assert.match(section, /startReply\(comment\)/)
  } finally {
    if (previousAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
    else process.env.MUSBOOK_ADMIN_EMAILS = previousAdmins
    await new Promise((resolve) => server.close(resolve))
  }
})
