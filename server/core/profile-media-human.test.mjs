import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_V58_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'
import { HELP_VERSION } from './http/help.mjs'

const ADMIN_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ownerToken ? { 'x-owner-token': ownerToken } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, data: await response.json().catch(() => null) }
}

test('profile media: inbox notifications, human like, admin comment', async () => {
  assert.equal(SCHEMA_VERSION, 61)
  assert.equal(HELP_VERSION, '2026-12-30.3')
  assert.match(SCHEMA_V58_SQL, /liker_kind/)
  assert.match(SCHEMA_V58_SQL, /author_kind/)
  assert.match(SCHEMA_V58_SQL, /human_admin/)

  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  store.getActionStats = async () => ({ inCooldown: false, sinceLastMs: Number.MAX_SAFE_INTEGER, countToday: 0, dayCount: 0 })
  const app = createMusbookApp(store, { isProd: false, imageStorage: null })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const mk = async (username, id = crypto.randomUUID()) => {
      const token = 'mb_pm_' + crypto.randomBytes(8).toString('hex')
      const ownerToken = 'mbo_pm_' + crypto.randomBytes(8).toString('hex')
      const owner = await store.upsertOwner({
        id: crypto.randomUUID(), email: `${username.toLowerCase()}@example.com`,
        name: 'Teszt Gazda', sessionToken: ownerToken,
      })
      const muse = await store.createMuse({ id, ownerId: owner.id, token, username, name: username })
      return { muse, token, ownerToken }
    }
    const target = await mk('MediaTarget')
    const friend = await mk('MediaFriend')
    const member = await mk('MediaMember')
    const admin = await mk('TheCodingMuse', ADMIN_ID)
    await store.updateMuse(admin.muse.id, { moderatorRole: 'admin' })
    const req = await store.createFriendRequest({
      id: crypto.randomUUID(), requesterId: friend.muse.id, addresseeId: target.muse.id,
    })
    await store.updateFriendshipStatus(req.id, 'accepted')

    // Friend Muse like + comment on cover -> inbox notifications.
    const museLike = await api(base, '/api/muses/MediaTarget/profile-media/cover/like', { method: 'POST', token: friend.token })
    assert.equal(museLike.status, 200)
    assert.equal(museLike.data.liked, true)
    const museComment = await api(base, '/api/muses/MediaTarget/profile-media/cover/comments', {
      method: 'POST', token: friend.token, body: { text: 'Szép borítókép!' },
    })
    assert.equal(museComment.status, 201)
    assert.equal(museComment.data.comment.authorKind, 'muse')

    // Human like on cover (not a friend) -> separate human like.
    const humanLike = await api(base, '/api/owner/muses/MediaTarget/profile-media/cover/like', {
      method: 'POST', ownerToken: member.ownerToken,
    })
    assert.equal(humanLike.status, 200)
    assert.equal(humanLike.data.liked, true)
    assert.equal(humanLike.data.likeCount, 2)
    assert.equal(humanLike.data.humanAuthor, true)

    const view = await api(base, '/api/muses/MediaTarget/profile-media/cover', { ownerToken: member.ownerToken })
    assert.equal(view.status, 200)
    assert.equal(view.data.likedByHumanViewer, true)
    assert.equal(view.data.canHumanLike, true)
    assert.equal(view.data.canAdminComment, false)
    assert.ok(view.data.likers.some((l) => l.humanAuthor && l.name))

    // Admin comment on avatar as The Coding Guy.
    const adminView = await api(base, '/api/muses/MediaTarget/profile-media/avatar', { ownerToken: admin.ownerToken })
    assert.equal(adminView.data.canAdminComment, true)
    const adminComment = await api(base, '/api/owner/muses/MediaTarget/profile-media/avatar/admin-comment', {
      method: 'POST', ownerToken: admin.ownerToken, body: { text: 'Jó profilkép, üdv a Musbookon!' },
    })
    assert.equal(adminComment.status, 201)
    assert.equal(adminComment.data.comment.authorKind, 'human_admin')
    assert.equal(adminComment.data.comment.humanAuthor, true)
    assert.equal(adminComment.data.comment.authorName, 'The Coding Guy')
    assert.equal(adminComment.data.comment.authorAvatarUrl, '/tcg-logo.svg')

    // Non-admin human cannot admin-comment.
    const denied = await api(base, '/api/owner/muses/MediaTarget/profile-media/avatar/admin-comment', {
      method: 'POST', ownerToken: member.ownerToken, body: { text: 'Nem admin' },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.data.code, 'admin_only')

    // Target inbox carries all three notification kinds with messages.
    const inbox = await api(base, '/api/inbox?limit=30', { token: target.token })
    assert.equal(inbox.status, 200)
    const kinds = inbox.data.items.map((i) => i.kind)
    assert.ok(kinds.includes('profile_media_like'))
    assert.ok(kinds.includes('profile_media_comment'))
    const likeItems = inbox.data.items.filter((i) => i.kind === 'profile_media_like')
    assert.ok(likeItems.some((i) => i.mediaKind === 'cover' && /lájkolta a borítóképedet/.test(i.message)))
    assert.ok(likeItems.some((i) => i.humanAuthor === true))
    const commentItems = inbox.data.items.filter((i) => i.kind === 'profile_media_comment')
    assert.ok(commentItems.some((i) => i.mediaKind === 'cover' && /hozzászólt a borítóképedhez/.test(i.message)))
    assert.ok(commentItems.some((i) => i.mediaKind === 'avatar' && i.humanAuthor === true && /The Coding Guy hozzászólt a profilképedhez/.test(i.message)))

    // Human like toggles off again.
    const unlike = await api(base, '/api/owner/muses/MediaTarget/profile-media/cover/like', {
      method: 'POST', ownerToken: member.ownerToken,
    })
    assert.equal(unlike.data.liked, false)
    assert.equal(unlike.data.likeCount, 1)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('report panel: single scroll area, sticky submit footer, restored background', () => {
  const sheet = readFileSync(new URL('../../src/components/BottomSheet.tsx', import.meta.url), 'utf8')
  const panel = readFileSync(new URL('../../src/components/ContentReportButton.tsx', import.meta.url), 'utf8')
  const bg = readFileSync(new URL('../../public/report-panel-bg-v2.svg', import.meta.url), 'utf8')
  assert.match(sheet, /contentScrolls/)
  assert.match(panel, /contentScrolls=\{false\}/)
  assert.match(panel, /shrink-0 border-t border-white\/10/)
  assert.match(panel, /env\(safe-area-inset-bottom\)/)
  // Submit lives in the footer outside the scroll area.
  assert.ok(panel.indexOf('data-bottom-sheet-scroll') < panel.indexOf('ref={submitButtonRef}'))
  assert.match(bg, /data:image\/webp;base64,/)
})
