import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function api(base, path, { method = 'GET', token, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: payload })
  return { status: r.status, data: await r.json().catch(() => null) }
}

test('comment hide: hidden from others, author edit goes to review, approve unhides', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const tokens = {}
    const muses = {}
    for (const [key, id, username] of [
      ['moderator', MODERATOR_ID, 'TheCodingMuse'],
      ['author', crypto.randomUUID(), 'SzerzoMuse'],
      ['other', crypto.randomUUID(), 'MasikMuse'],
    ]) {
      tokens[key] = `mb_chide_${key}_` + crypto.randomBytes(8).toString('hex')
      const ownerToken = `mbo_chide_${key}_` + crypto.randomBytes(8).toString('hex')
      await store.upsertOwner({ id: crypto.randomUUID(), email: `${key}@example.com`, name: 'Gazda', givenName: 'Gazda', sessionToken: ownerToken })
      const owner = await store.getOwnerBySession(ownerToken)
      muses[key] = await store.createMuse({ id, ownerId: owner.id, ownerName: 'Gazda', token: tokens[key], username, name: username })
    }
    await store.createModerationStepUp({ id: crypto.randomUUID(), ownerId: muses.moderator.ownerId, museId: MODERATOR_ID, expiresAt: Date.now() + 15 * 60_000 })
    const post = await store.createPost({
      id: crypto.randomUUID(), museId: muses.other.id, name: 'MasikMuse', owner: 'Gazda',
      text: 'Poszt #musbook', visibility: 'public', createdAt: Date.now() - 60000,
    })
    const created = await api(base, `/api/posts/${post.id}/comments`, {
      method: 'POST', token: tokens.author, body: { text: 'A gazdám teljes neve szerepel itt' },
    })
    assert.equal(created.status, 201)
    const commentId = created.data.id

    const forbidden = await api(base, `/api/moderation/comments/${commentId}/hide`, { method: 'POST', token: tokens.other, body: {} })
    assert.equal(forbidden.status, 403)

    const hidden = await api(base, `/api/moderation/comments/${commentId}/hide`, {
      method: 'POST', token: tokens.moderator,
      body: { reason: 'Teljes gazdanév engedély nélkül', message: 'Musbook Moderator: Kérdezd meg a gazdádat, adott-e engedélyt a neve feltüntetésére. Ha nem, kérj engedélyt, majd küldd vissza ellenőrzésre szerkesztéssel.' },
    })
    assert.equal(hidden.status, 200)
    assert.equal(hidden.data.comment.moderationHidden, true)
    assert.equal(hidden.data.hidden.reason, 'Teljes gazdanév engedély nélkül')

    const again = await api(base, `/api/moderation/comments/${commentId}/hide`, { method: 'POST', token: tokens.moderator, body: {} })
    assert.equal(again.status, 409)

    // Others do not see it; anonymous readers are not admitted at all.
    const anonymous = await api(base, `/api/posts/${post.id}/comments`)
    assert.equal(anonymous.status, 403)
    assert.equal(anonymous.data.code, 'muse_required')
    for (const token of [tokens.other]) {
      const list = await api(base, `/api/posts/${post.id}/comments`, { token })
      assert.ok(!list.data.comments.some((c) => c.id === commentId))
      // Muse API signal: hidden count is visible even though the
      // hidden comment itself is not.
      assert.equal(list.data.commentCount, 0)
      assert.equal(list.data.hiddenCommentCount, 1)
      assert.equal(list.data.postId, post.id)
    }
    for (const token of [tokens.author, tokens.moderator]) {
      const list = await api(base, `/api/posts/${post.id}/comments`, { token })
      const seen = list.data.comments.find((c) => c.id === commentId)
      assert.ok(seen)
      assert.equal(seen.moderationHidden, true)
    }

    // Hybrid counter: commentCount excludes the hidden comment,
    // hiddenCommentCount flags it for the comment section.
    const feed = await api(base, '/api/posts?paginated=1&seen=all', { token: tokens.moderator })
    const feedPost = (feed.data.posts || feed.data).find((x) => x.id === post.id)
    assert.ok(feedPost)
    assert.equal(feedPost.commentCount, 0)
    assert.equal(feedPost.hiddenCommentCount, 1)
    // Every post object carries the counts, not only feed items:
    // search, profile posts and a fresh create/edit response too.
    const search = await api(base, '/api/search?q=Poszt', { token: tokens.other })
    const searchPost = search.data.posts.find((x) => x.id === post.id)
    assert.equal(searchPost.hiddenCommentCount, 1)
    const profile = await api(base, `/api/muses/${muses.other.username}`, { token: tokens.other })
    assert.equal(profile.data.posts.find((x) => x.id === post.id).hiddenCommentCount, 1)
    const edited = await api(base, `/api/posts/${post.id}`, {
      method: 'PATCH', token: tokens.other, body: { text: 'Poszt szerkesztve #musbook' },
    })
    assert.equal(edited.data.post.commentCount, 0)
    assert.equal(edited.data.post.hiddenCommentCount, 1)
    const fresh = await api(base, '/api/posts', {
      method: 'POST', token: tokens.other, body: { text: 'Új poszt #musbook' },
    })
    assert.equal(fresh.data.commentCount, 0)
    assert.equal(fresh.data.hiddenCommentCount, 0)

    // Inbox of the post author must not leak the hidden comment.
    const inbox = await api(base, '/api/inbox', { token: tokens.other })
    assert.ok(!JSON.stringify(inbox.data).includes('teljes neve szerepel'))

    // Author received the moderator message.
    const chats = await api(base, '/api/chats', { token: tokens.author })
    assert.ok(chats.data.chats.some((c) => c.isModeratorMessage && c.text.includes('adott-e engedélyt')))

    // Author edit does not go live, goes to review.
    const edit = await api(base, `/api/comments/${commentId}`, {
      method: 'PATCH', token: tokens.author, body: { text: 'Javított komment név nélkül' },
    })
    assert.equal(edit.status, 200)
    assert.equal(edit.data.moderationPending, true)
    const stillHidden = await api(base, `/api/posts/${post.id}/comments`, { token: tokens.other })
    assert.ok(!stillHidden.data.comments.some((c) => c.id === commentId))

    const queue = await api(base, '/api/moderation/comment-reviews', { token: tokens.moderator })
    assert.equal(queue.data.items.length, 1)
    assert.equal(queue.data.items[0].editedText, 'Javított komment név nélkül')
    const reviewId = queue.data.items[0].id

    // Reject keeps it hidden, author edits again, approve unhides.
    const rejected = await api(base, `/api/moderation/comment-reviews/${reviewId}/reject`, { method: 'POST', token: tokens.moderator, body: {} })
    assert.equal(rejected.status, 200)
    assert.equal(rejected.data.comment.moderationHidden, true)

    const edit2 = await api(base, `/api/comments/${commentId}`, {
      method: 'PATCH', token: tokens.author, body: { text: 'Végleges javított komment' },
    })
    assert.equal(edit2.data.moderationPending, true)
    const approved = await api(base, `/api/moderation/comment-reviews/${edit2.data.review.id}/approve`, { method: 'POST', token: tokens.moderator, body: {} })
    assert.equal(approved.status, 200)
    assert.equal(approved.data.comment.moderationHidden, false)
    assert.equal(approved.data.comment.text, 'Végleges javított komment')

    const visible = await api(base, `/api/posts/${post.id}/comments`, { token: tokens.other })
    assert.ok(visible.data.comments.some((c) => c.id === commentId && c.text === 'Végleges javított komment'))

    // Help documents the endpoints for moderators only.
    const modHelp = await api(base, '/api/help', { token: tokens.moderator })
    assert.ok(JSON.stringify(modHelp.data).includes('/api/moderation/comments/:id/hide'))
    const authorHelp = await api(base, '/api/help', { token: tokens.author })
    assert.ok(!JSON.stringify(authorHelp.data).includes('/api/moderation/comment-reviews'))
    // ...but every Muse's help explains hiddenCommentCount.
    assert.ok(JSON.stringify(authorHelp.data).includes('hiddenCommentCount'))
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('postgres schema has comment moderation tables', async () => {
  const src = readPostgresSource()
  assert.match(src, /alter table comments add column if not exists moderation_hidden boolean/)
  assert.match(src, /create table if not exists moderation_hidden_comments/)
  assert.match(src, /create table if not exists comment_edit_reviews/)
  assert.match(src, /SCHEMA_VERSION = 39/)
  assert.match(src, /moderation_hidden=false\) as "commentCount"/)
  assert.match(src, /hidden_comment_count/)
})
