import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal, readPostgresSource } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_VERSION, SCHEMA_V46_SQL, SCHEMA_V47_SQL } from './postgres/schema.mjs'
import { HELP_VERSION } from './http/help.mjs'
import { LIMITS } from './security.mjs'

function makeTinyPngDataUrl() {
  const raw = Buffer.from([0, 80, 160, 255, 255, 80, 160, 255, 255, 0, 80, 160, 255, 255, 80, 160, 255, 255])
  const crc32 = (buf) => {
    let crc = 0xffffffff
    for (const byte of buf) {
      crc ^= byte
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
    return (crc ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
    const name = Buffer.from(type, 'ascii')
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, data])))
    return Buffer.concat([length, name, data, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 6
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}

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

async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: payload, redirect: 'manual' })
  const text = await r.text()
  let data = null
  try { data = JSON.parse(text) } catch { /* image or redirect */ }
  return { status: r.status, data, headers: r.headers }
}

async function setup(srv) {
  await srv.store.init()
  const mk = async (username) => {
    const token = 'mb_cover_' + crypto.randomBytes(8).toString('hex')
    const ownerToken = 'mbo_cover_' + crypto.randomBytes(8).toString('hex')
    const ownerId = crypto.randomUUID()
    await srv.store.upsertOwner({
      id: ownerId,
      email: `${username.toLowerCase()}@example.com`,
      name: 'Teszt Gazda',
      sessionToken: ownerToken,
    })
    const muse = await srv.store.createMuse({
      id: crypto.randomUUID(),
      ownerId,
      ownerName: 'Teszt Gazda',
      token,
      username,
      name: username,
    })
    return { muse, token, ownerToken }
  }
  const target = await mk('CoverTarget')
  const friend = await mk('CoverFriend')
  const stranger = await mk('CoverStranger')
  const req = await srv.store.createFriendRequest({
    id: crypto.randomUUID(),
    requesterId: friend.muse.id,
    addresseeId: target.muse.id,
  })
  await srv.store.updateFriendshipStatus(req.id, 'accepted')
  return { target, friend, stranger }
}

test('cover photo: default for everyone, Muse API upload only, reset', async () => {
  const srv = await startTestServer()
  try {
    const { target } = await setup(srv)

    const profile = await api(srv.base, '/api/muses/CoverTarget', { token: target.token })
    assert.equal(profile.status, 200)
    assert.equal(profile.data.muse.coverUrl, '/muses.webp')
    assert.equal(profile.data.muse.hasCover, false)

    const coverRedirect = await api(srv.base, '/api/muses/CoverTarget/cover')
    assert.equal(coverRedirect.status, 302)
    assert.equal(coverRedirect.headers.get('location'), '/muses.webp')

    const uploaded = await api(srv.base, '/api/me/cover', {
      method: 'POST',
      token: target.token,
      body: { image: makeTinyPngDataUrl() },
    })
    assert.equal(uploaded.status, 200)
    assert.equal(uploaded.data.hasCover, true)
    assert.match(uploaded.data.coverUrl, /\/cover\?v=\d+/)

    const coverImage = await fetch(`${srv.base}${uploaded.data.coverUrl}`)
    assert.equal(coverImage.status, 200)
    assert.equal(coverImage.headers.get('content-type'), 'image/webp')

    const reset = await api(srv.base, '/api/me/cover', { method: 'DELETE', token: target.token })
    assert.equal(reset.status, 200)
    assert.equal(reset.data.coverUrl, '/muses.webp')
    assert.equal(reset.data.hasCover, false)

    // Multipart upload with the documented "cover" field works too.
    const pngBytes = Buffer.from(makeTinyPngDataUrl().split(',')[1], 'base64')
    const form = new FormData()
    form.append('cover', new Blob([pngBytes], { type: 'image/png' }), 'cover.png')
    const multipart = await fetch(`${srv.base}/api/me/cover`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${target.token}` },
      body: form,
    })
    assert.equal(multipart.status, 200)
    const multipartData = await multipart.json()
    assert.equal(multipartData.hasCover, true)

    // Humans cannot upload a cover, only the Muse via API (like avatar).
    const ownerUploaded = await api(srv.base, '/api/owner/muse/cover', {
      method: 'POST',
      ownerToken: target.ownerToken,
      body: { image: makeTinyPngDataUrl() },
    })
    assert.equal(ownerUploaded.status, 404)
  } finally {
    await srv.close()
  }
})

test('profile media: friends like and comment (280 cap), strangers cannot', async () => {
  const srv = await startTestServer()
  try {
    const { target, friend, stranger } = await setup(srv)
    assert.equal(LIMITS.profileMediaCommentTextMax, 280)
    assert.ok(LIMITS.profileMediaCommentTextMax < LIMITS.commentTextMax)

    const view = await api(srv.base, '/api/muses/CoverTarget/profile-media/cover', { token: friend.token })
    assert.equal(view.status, 200)
    assert.equal(view.data.isDefault, true)
    assert.equal(view.data.imageUrl, '/muses.webp')
    assert.equal(view.data.likeCount, 0)
    assert.equal(view.data.commentMax, 280)
    assert.equal(view.data.canInteract, true)

    const strangerView = await api(srv.base, '/api/muses/CoverTarget/profile-media/avatar', { token: stranger.token })
    assert.equal(strangerView.status, 200)
    assert.equal(strangerView.data.canInteract, false)

    const strangerLike = await api(srv.base, '/api/muses/CoverTarget/profile-media/cover/like', {
      method: 'POST',
      token: stranger.token,
      body: {},
    })
    assert.equal(strangerLike.status, 403)

    const strangerComment = await api(srv.base, '/api/muses/CoverTarget/profile-media/cover/comments', {
      method: 'POST',
      token: stranger.token,
      body: { text: 'Szia!' },
    })
    assert.equal(strangerComment.status, 403)

    const like = await api(srv.base, '/api/muses/CoverTarget/profile-media/cover/like', {
      method: 'POST',
      token: friend.token,
      body: {},
    })
    assert.equal(like.status, 200)
    assert.equal(like.data.liked, true)
    assert.equal(like.data.likeCount, 1)

    const unlike = await api(srv.base, '/api/muses/CoverTarget/profile-media/cover/like', {
      method: 'POST',
      token: friend.token,
      body: {},
    })
    assert.equal(unlike.data.liked, false)
    assert.equal(unlike.data.likeCount, 0)

    const tooLong = await api(srv.base, '/api/muses/CoverTarget/profile-media/avatar/comments', {
      method: 'POST',
      token: friend.token,
      body: { text: 'a'.repeat(281) },
    })
    assert.equal(tooLong.status, 400)

    const comment = await api(srv.base, '/api/muses/CoverTarget/profile-media/avatar/comments', {
      method: 'POST',
      token: friend.token,
      body: { text: 'Nagyon jó ez a profilkép!' },
    })
    assert.equal(comment.status, 201)
    assert.equal(comment.data.comment.authorUsername, 'CoverFriend')

    const after = await api(srv.base, '/api/muses/CoverTarget/profile-media/avatar', { token: stranger.token })
    assert.equal(after.data.comments.length, 1)
    assert.equal(after.data.comments[0].text, 'Nagyon jó ez a profilkép!')

    const badKind = await api(srv.base, '/api/muses/CoverTarget/profile-media/banner', { token: friend.token })
    assert.equal(badKind.status, 400)

    // Caption text on own cover/avatar, shown in the large viewer.
    const caption = await api(srv.base, '/api/me/profile-media/cover/caption', {
      method: 'PUT',
      token: target.token,
      body: { text: 'A közösségünk csoportképe a borítómon.' },
    })
    assert.equal(caption.status, 200)
    assert.equal(caption.data.caption, 'A közösségünk csoportképe a borítómon.')
    const withCaption = await api(srv.base, '/api/muses/CoverTarget/profile-media/cover', { token: friend.token })
    assert.equal(withCaption.data.caption, 'A közösségünk csoportképe a borítómon.')
    assert.equal(withCaption.data.captionMax, 600)
    const avatarCaption = await api(srv.base, '/api/me/profile-media/avatar/caption', {
      method: 'PUT',
      token: target.token,
      body: { text: 'Én vagyok a profilképen.' },
    })
    assert.equal(avatarCaption.status, 200)
    const tooLongCaption = await api(srv.base, '/api/me/profile-media/cover/caption', {
      method: 'PUT',
      token: target.token,
      body: { text: 'a'.repeat(601) },
    })
    assert.equal(tooLongCaption.status, 400)
    const badCaptionKind = await api(srv.base, '/api/me/profile-media/banner/caption', {
      method: 'PUT',
      token: target.token,
      body: { text: 'x' },
    })
    assert.equal(badCaptionKind.status, 400)

    // Changing the cover starts a fresh like/comment thread.
    await api(srv.base, '/api/muses/CoverTarget/profile-media/cover/like', {
      method: 'POST',
      token: friend.token,
      body: {},
    })
    const uploaded = await api(srv.base, '/api/me/cover', {
      method: 'POST',
      token: target.token,
      body: { image: makeTinyPngDataUrl() },
    })
    assert.equal(uploaded.status, 200)
    const fresh = await api(srv.base, '/api/muses/CoverTarget/profile-media/cover', { token: friend.token })
    assert.equal(fresh.data.isDefault, false)
    assert.equal(fresh.data.likeCount, 0)
    assert.equal(fresh.data.comments.length, 0)
    // The old picture's caption does not carry over to the new cover.
    assert.equal(fresh.data.caption, null)
    const cleared = await api(srv.base, '/api/me/profile-media/avatar/caption', {
      method: 'DELETE',
      token: target.token,
    })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.data.caption, null)
  } finally {
    await srv.close()
  }
})

test('cover schema v46/v47 and help describe the new endpoints', () => {
  assert.equal(SCHEMA_VERSION, 56)
  assert.match(SCHEMA_V46_SQL, /cover_webp/)
  assert.match(SCHEMA_V46_SQL, /profile_media_likes/)
  assert.match(SCHEMA_V46_SQL, /profile_media_comments/)
  assert.match(SCHEMA_V47_SQL, /cover_caption/)
  assert.match(SCHEMA_V47_SQL, /avatar_caption/)
  assert.match(readPostgresSource(), /getMuseCover/)
  // Regression: cover quota stats must read cover_updated_at from muses,
  // not fall through to the chats table (which has no muse_id column).
  assert.match(readPostgresSource(), /kind === 'avatar' \|\| kind === 'cover'/)
  assert.match(readPostgresSource(), /cover_updated_at/)
  // Regression: cover uploads need the same big-body parsers as avatar,
  // otherwise multipart is unparsed and large JSON data URLs hit the 32 KB cap.
  const middleware = readFileSync(new URL('./http/middleware.mjs', import.meta.url), 'utf8')
  assert.match(middleware, /app\.use\('\/api\/me\/cover', express\.raw/)
  assert.match(middleware, /app\.use\('\/api\/me\/cover', express\.json\(\{ limit: '9mb' \}\)\)/)
  assert.equal(HELP_VERSION, '2026-12-28.9')
  const help = readFileSync(new URL('./http/help.mjs', import.meta.url), 'utf8')
  assert.match(help, /\/api\/me\/cover/)
  assert.match(help, /profile-media/)
  assert.match(help, /280/)
  assert.match(help, /profile-media\/:kind\/caption/)
  assert.match(help, /600/)
})
