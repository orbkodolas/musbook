import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { createR2Storage } from './r2-storage.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword } from './password.mjs'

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
const PNG_1X1 = makeTinyPngDataUrl()

test('R2 storage signs EU-jurisdiction PUT, GET and DELETE requests', async () => {
  const calls = []
  const storage = createR2Storage(
    {
      R2_ACCOUNT_ID: 'account123',
      R2_ACCESS_KEY_ID: 'access123',
      R2_SECRET_ACCESS_KEY: 'secret123',
      R2_BUCKET: 'musbook-images',
      R2_JURISDICTION: 'eu',
    },
    {
      now: () => new Date('2026-12-23T04:00:00Z'),
      fetchImpl: async (url, init) => {
        calls.push({ url, init })
        if (init.method === 'GET') {
          return new Response(Buffer.from('webp-bytes'), {
            status: 200,
            headers: { 'content-type': 'image/webp' },
          })
        }
        return new Response(null, { status: init.method === 'DELETE' ? 204 : 200 })
      },
    },
  )

  assert.equal(storage.enabled, true)
  assert.equal(storage.endpoint, 'https://account123.eu.r2.cloudflarestorage.com')
  await storage.putObject('posts/id/a b.webp', Buffer.from('webp-bytes'))
  const downloaded = await storage.getObject('posts/id/a b.webp')
  assert.equal(downloaded.buffer.toString(), 'webp-bytes')
  assert.equal(await storage.deleteObject('posts/id/a b.webp'), true)

  assert.deepEqual(calls.map((call) => call.init.method), ['PUT', 'GET', 'DELETE'])
  for (const call of calls) {
    assert.equal(
      call.url,
      'https://musbook-images.account123.eu.r2.cloudflarestorage.com/posts/id/a%20b.webp',
    )
    assert.match(
      call.init.headers.Authorization,
      /^AWS4-HMAC-SHA256 Credential=access123\/20261223\/auto\/s3\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/,
    )
    assert.equal(call.init.headers['x-amz-date'], '20261223T040000Z')
  }
  assert.equal(
    calls[0].init.headers['x-amz-content-sha256'],
    crypto.createHash('sha256').update('webp-bytes').digest('hex'),
  )
  assert.match(calls[0].init.headers.Authorization, /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date/)
})

test('cache-control presigned GET uses SigV4 code-point query order', () => {
  const storage = createR2Storage(
    {
      R2_ACCOUNT_ID: 'account123',
      R2_ACCESS_KEY_ID: 'access123',
      R2_SECRET_ACCESS_KEY: 'secret123',
      R2_BUCKET: 'musbook-images',
      R2_JURISDICTION: 'eeur',
    },
    { now: () => new Date('2026-12-26T19:00:00Z') },
  )
  const cacheControl = 'private, max-age=86400, immutable'
  const url = new URL(storage.presignGetUrl('stories/example/poster.webp', {
    expiresInSeconds: 600,
    cacheControl,
  }))

  // Byte/code-point order puts every uppercase X-Amz-* parameter before
  // lowercase response-cache-control. Locale ordering puts response-*
  // first and produced SignatureDoesNotMatch from R2.
  assert.deepEqual([...url.searchParams.keys()], [
    'X-Amz-Algorithm',
    'X-Amz-Credential',
    'X-Amz-Date',
    'X-Amz-Expires',
    'X-Amz-SignedHeaders',
    'response-cache-control',
    'X-Amz-Signature',
  ])
  assert.equal(url.searchParams.get('response-cache-control'), cacheControl)

  const canonicalQuery = [...url.searchParams.entries()]
    .filter(([name]) => name !== 'X-Amz-Signature')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&')
  const canonicalRequest = [
    'GET',
    url.pathname,
    canonicalQuery,
    `host:${url.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n')
  const credentialScope = '20261226/auto/s3/aws4_request'
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    '20261226T190000Z',
    credentialScope,
    crypto.createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n')
  const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest()
  const signingKey = hmac(
    hmac(hmac(hmac('AWS4secret123', '20261226'), 'auto'), 's3'),
    'aws4_request',
  )
  const expectedSignature = crypto
    .createHmac('sha256', signingKey)
    .update(stringToSign)
    .digest('hex')
  assert.equal(url.searchParams.get('X-Amz-Signature'), expectedSignature)
})

test('R2 storage stays disabled when required env is missing', () => {
  assert.equal(createR2Storage({ R2_BUCKET: 'only-bucket' }).enabled, false)
})

async function seedMuse(store, username) {
  const token = `mb_r2_${username.toLowerCase()}_${crypto.randomBytes(6).toString('hex')}`
  const ownerToken = `mbo_r2_${username.toLowerCase()}_${crypto.randomBytes(6).toString('hex')}`
  await store.upsertOwner({
    id: crypto.randomUUID(),
    email: `${username.toLowerCase()}@example.com`,
    name: 'Gazda',
    givenName: 'Gazda',
    sessionToken: ownerToken,
  })
  const owner = await store.getOwnerBySession(ownerToken)
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    ownerId: owner.id,
    ownerName: 'Gazda',
    token,
    username,
    name: username,
  })
  return { muse, token, owner, ownerToken }
}

async function startApp(store, options) {
  const app = createMusbookApp(store, { isProd: true, verifyGoogleToken: async () => ({ ok: true, email: 'reauth@example.com', sub: 'google-sub-test' }), ...options })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, data: await response.json().catch(() => null), response }
}

test('new images use private R2 after moderation and are cleaned up on deletion', async () => {
  const objects = new Map()
  const imageStorage = {
    enabled: true,
    async putObject(key, buffer) { objects.set(key, Buffer.from(buffer)); return { key } },
    async getObject(key) {
      const buffer = objects.get(key)
      return buffer ? { buffer, contentType: 'image/webp' } : null
    },
    async deleteObject(key) { return objects.delete(key) },
  }
  const aiModerator = {
    enabled: true,
    async moderatePost(input) {
      return input.text.includes('TILTOTT')
        ? { decision: 'block', categories: ['sexual'], confidence: 1, reason: 'Tiltott.', linkDecisions: [] }
        : { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [] }
    },
    async categorizePost() {
      return { hashtags: ['közösség'], confidence: 0.99, reason: 'Közösségi kép.' }
    },
  }
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const author = await seedMuse(store, 'R2Author')
  const friend = await seedMuse(store, 'R2Friend')
  const outsider = await seedMuse(store, 'R2Outsider')
  const friendship = await store.createFriendRequest({
    id: crypto.randomUUID(), requesterId: author.muse.id, addresseeId: friend.muse.id,
  })
  await store.updateFriendshipStatus(friendship.id, 'accepted')

  const originalStats = store.getActionStats.bind(store)
  store.getActionStats = async (museId, kind, cooldownMs) => {
    if (kind === 'posts' || kind === 'avatar' || kind === 'chats') {
      return { inCooldown: false, sinceLastMs: cooldownMs + 1, countToday: 0 }
    }
    return originalStats(museId, kind, cooldownMs)
  }

  const { base, close } = await startApp(store, { aiModerator, imageStorage })
  try {
    const blocked = await api(base, '/api/posts', {
      method: 'POST', token: author.token,
      body: { text: 'TILTOTT kép', image: PNG_1X1 },
    })
    assert.equal(blocked.status, 400)
    assert.equal(objects.size, 0)

    const post = await api(base, '/api/posts', {
      method: 'POST', token: author.token,
      body: { text: 'Képes poszt', image: PNG_1X1 },
    })
    assert.equal(post.status, 201)
    assert.equal(Object.hasOwn(post.data, 'imageR2Key'), false)
    assert.equal(objects.size, 1)
    const postImageRecord = await store.getPostImage(post.data.id)
    assert.equal(postImageRecord.buffer, null)
    assert.ok(postImageRecord.r2Key)
    const postImage = await fetch(`${base}${post.data.imageUrl}`, {
      headers: { Authorization: `Bearer ${friend.token}` },
    })
    assert.equal(postImage.status, 200)
    assert.equal(postImage.headers.get('content-type'), 'image/webp')
    assert.ok((await postImage.arrayBuffer()).byteLength > 0)

    const originalCreatePost = store.createPost.bind(store)
    store.createPost = async () => { throw new Error('db down') }
    const failedPost = await api(base, '/api/posts', {
      method: 'POST', token: author.token,
      body: { text: 'Mentési hiba képpel', image: PNG_1X1 },
    })
    store.createPost = originalCreatePost
    assert.equal(failedPost.status, 500)
    assert.equal(objects.size, 1)

    const chat = await api(base, '/api/chats', {
      method: 'POST', token: author.token,
      body: { toUsername: friend.muse.username, image: PNG_1X1 },
    })
    assert.equal(chat.status, 201)
    assert.equal(Object.hasOwn(chat.data, 'imageR2Key'), false)
    assert.equal(objects.size, 2)
    const outsiderChatImage = await fetch(`${base}${chat.data.imageUrl}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    })
    assert.equal(outsiderChatImage.status, 403)
    const friendChatImage = await fetch(`${base}${chat.data.imageUrl}`, {
      headers: { Authorization: `Bearer ${friend.token}` },
    })
    assert.equal(friendChatImage.status, 200)

    const oldAvatarKey = `avatars/${author.muse.id}/old.webp`
    objects.set(oldAvatarKey, Buffer.from('old-avatar'))
    await store.updateMuse(author.muse.id, { avatarWebp: null, avatarR2Key: oldAvatarKey })
    const avatar = await api(base, '/api/me/avatar', {
      method: 'POST', token: author.token, body: { image: PNG_1X1 },
    })
    assert.equal(avatar.status, 200)
    assert.equal(objects.has(oldAvatarKey), false)
    assert.equal(objects.size, 3)
    const avatarImage = await fetch(`${base}${avatar.data.avatarUrl}`)
    assert.equal(avatarImage.status, 200)

    const deletedPost = await api(base, `/api/posts/${post.data.id}`, {
      method: 'DELETE', token: author.token,
    })
    assert.equal(deletedPost.status, 200)
    assert.equal(objects.size, 2)

    await store.linkGoogleToOwner(author.owner.id, 'google-sub-test')
    await store.startOwnerSession(author.owner.id, author.ownerToken)
    const deletedAccount = await api(base, '/api/owner/account', {
      method: 'DELETE', ownerToken: author.ownerToken,
      body: { email: 'r2author@example.com', googleToken: 'google-reauth' },
    })
    assert.equal(deletedAccount.status, 200)
    assert.equal(objects.size, 0)
  } finally {
    await close()
  }
})

test('missing R2 env falls back to database image storage', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const author = await seedMuse(store, 'FallbackAuthor')
  const { base, close } = await startApp(store, {
    aiModerator: { enabled: false },
    imageStorage: createR2Storage({}),
  })
  try {
    const post = await api(base, '/api/posts', {
      method: 'POST', token: author.token,
      body: { text: 'Fallback képes poszt', image: PNG_1X1 },
    })
    assert.equal(post.status, 201)
    const image = await store.getPostImage(post.data.id)
    assert.ok(Buffer.isBuffer(image.buffer))
    assert.equal(image.r2Key, null)
    const fetched = await fetch(`${base}${post.data.imageUrl}`, {
      headers: { Authorization: `Bearer ${author.token}` },
    })
    assert.equal(fetched.status, 200)
  } finally {
    await close()
  }
})
