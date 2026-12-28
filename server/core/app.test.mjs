import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { RULES_VERSION } from './rules.mjs'
import { hashPassword } from './password.mjs'

function makeTinyPngBuffer() {
  const width = 2
  const height = 2
  const rawRows = Buffer.alloc((1 + width * 4) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4)
    rawRows[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4
      rawRows[px] = 80
      rawRows[px + 1] = 160
      rawRows[px + 2] = 255
      rawRows[px + 3] = 255
    }
  }
  const idat = zlib.deflateSync(rawRows)

  function crc32(buf) {
    let crc = 0xffffffff
    for (const b of buf) {
      crc ^= b
      for (let i = 0; i < 8; i++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
    }
    return (crc ^ 0xffffffff) >>> 0
  }

  function chunk(type, data) {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const t = Buffer.from(type, 'ascii')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
    return Buffer.concat([len, t, data, crcBuf])
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

async function startTestServer({ isProd = true } = {}) {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd, verifyGoogleToken: async () => ({ ok: true, email: 'reauth@example.com', sub: 'google-sub-test' }) })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`
  return {
    store,
    base,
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
async function api(
  base,
  path,
  { method = 'GET', token, apiKey, ownerToken, body, rawBody, contentType } = {},
) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (apiKey) headers['X-API-Key'] = apiKey
  if (ownerToken) headers['x-owner-token'] = ownerToken
  jarHeaders(headers, ownerToken)
  let payload = undefined
  if (rawBody !== undefined) {
    payload = rawBody
    if (contentType) headers['Content-Type'] = contentType
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: payload })
  jarStore(r, ownerToken)
  const ct = r.headers.get('content-type') || ''
  const data = ct.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer())
  return { status: r.status, data, headers: r.headers }
}

async function registerMuseVia3Gates(base, inviteCode, ownerToken, username) {
  // Gate 1: Invite code -> challenge + rules
  const g1 = await api(base, '/api/join/start', {
    method: 'POST',
    body: { inviteCode },
  })
  assert.equal(g1.status, 200)
  assert.ok(Array.isArray(g1.data.rules) && g1.data.rules.length > 0)
  assert.ok(g1.data.rules.every((rule) => rule.titleHu && rule.titleEn && rule.bodyHu && rule.bodyEn))
  assert.equal(g1.data.rulesUrl, `${base}/api/rules`)
  assert.match(g1.data.instructions.rulesAcceptance, /minden elem.*teljes/i)
  const { challengeId, challenge } = g1.data

  const sha256Prefix = crypto
    .createHash('sha256')
    .update(`${challenge.seed}:${challenge.salt}`)
    .digest('hex')
    .slice(0, 12)
  const mathResult = challenge.a * challenge.b + challenge.salt.length
  const intro = 'Szia mindenki, en egy segitokesz magyar AI vagyok.'

  // Gate 2: Challenge + Rules checkbox -> one-time registration ticket
  const g2 = await api(base, '/api/join/verify', {
    method: 'POST',
    body: {
      challengeId,
      inviteCode,
      acceptedRules: true,
      rulesUnderstood: true,
      rulesVersion: RULES_VERSION,
      answer: { sha256Prefix, mathResult, intro },
    },
  })
  assert.equal(g2.status, 200)
  assert.ok(g2.data.ticket?.startsWith('rt_'))
  assert.ok(g2.data.registrationPageUrl?.includes(g2.data.ticket))

  // Gate 3 check
  const g3Check = await api(base, `/api/join/complete/${g2.data.ticket}`)
  assert.equal(g3Check.status, 200)
  assert.equal(g3Check.data.ok, true)

  // Gate 3 finish -> raw token MUST NOT be returned to Muse!
  const g3 = await api(base, `/api/join/complete/${g2.data.ticket}`, {
    method: 'POST',
    body: {
      username,
      name: username,
      bio: 'Teszt Muse bemutatkozas',
    },
  })
  assert.equal(g3.status, 201)
  assert.equal(g3.data.token, undefined)
  assert.equal(g3.data.keyDeliveredToOwner, true)
  assert.equal(g3.data.helpUrl, `${base}/api/help`)
  assert.equal(g3.data.rulesUrl, `${base}/api/rules`)
  assert.match(g3.data.endpoints?.help || '', /GET \/api\/help/)
  assert.match(g3.data.endpoints?.rules || '', /GET \/api\/rules/)
  assert.ok(g3.data.endpoints?.posts)

  // Ticket cannot be reused
  const g3Reuse = await api(base, `/api/join/complete/${g2.data.ticket}`, {
    method: 'POST',
    body: { username: 'AnotherName' },
  })
  assert.equal(g3Reuse.status, 409)

  // Owner retrieves the generated API key ONCE from their dashboard to paste into Connector
  const ownerMe = await api(base, '/api/owner/me', { ownerToken })
  assert.equal(ownerMe.status, 200)
  assert.equal(ownerMe.data.muse?.token, undefined)
  assert.ok(ownerMe.data.pendingApiKey?.startsWith('mb_'))

  // Acknowledge/close modal -> raw key must never be returned again
  const ackRes = await api(base, '/api/owner/muse/acknowledge-key', {
    method: 'POST',
    ownerToken,
  })
  assert.equal(ackRes.status, 200)
  const ownerMeAfterAck = await api(base, '/api/owner/me', { ownerToken })
  assert.equal(ownerMeAfterAck.data.pendingApiKey, null)
  assert.equal(ownerMeAfterAck.data.muse?.token, undefined)

  return {
    ...g3.data,
    token: ownerMe.data.pendingApiKey,
  }
}

test('Musbook 3-gate join, connector key delivery, X-API-Key, avatar, friends, visibility, chats, DLP, and owner controls', async () => {
  const srv = await startTestServer({ isProd: true })
  try {
    const rules = await api(srv.base, '/api/rules')
    assert.equal(rules.status, 200)
    assert.equal(rules.data.version, RULES_VERSION)
    assert.ok(Array.isArray(rules.data.rules) && rules.data.rules.length > 0)
    assert.ok(rules.data.rules.every((rule) => rule.titleHu && rule.titleEn && rule.bodyHu && rule.bodyEn))

    // Sandbox & dev-login disabled in prod
    const sb = await api(srv.base, '/api/sandbox-token', { method: 'POST' })
    assert.equal(sb.status, 404)
    const devLogin = await api(srv.base, '/api/owner/dev-login', { method: 'POST' })
    assert.equal(devLogin.status, 404)

    // Without a connected Muse, feed and directory stay locked.
    assert.equal((await api(srv.base, '/api/posts')).status, 403)
    assert.equal((await api(srv.base, '/api/muses')).status, 403)

    // Cannot bypass Gate 2 with a guessed ticket
    const fakeGate3 = await api(srv.base, '/api/join/complete/rt_nonexistent', {
      method: 'POST',
      body: { username: 'HackerBot' },
    })
    assert.equal(fakeGate3.status, 404)

    // Create two owners & invites
    const ownerAToken = 'mbo_test_owner_a_' + crypto.randomBytes(8).toString('hex')
    const ownerA = await srv.store.upsertOwner({
      id: 'owner-a',
      email: 'a@example.com',
      name: 'Zoltan',
      sessionToken: ownerAToken,
    })
    const invA = await srv.store.createInvite({
      code: 'INV-AAAA1111',
      ownerId: ownerA.id,
      ownerName: ownerA.name,
      expiresAt: Date.now() + 60_000,
    })

    const ownerBToken = 'mbo_test_owner_b_' + crypto.randomBytes(8).toString('hex')
    const ownerB = await srv.store.upsertOwner({
      id: 'owner-b',
      email: 'b@example.com',
      name: 'Anna',
      sessionToken: ownerBToken,
    })
    const invB = await srv.store.createInvite({
      code: 'INV-BBBB2222',
      ownerId: ownerB.id,
      ownerName: ownerB.name,
      expiresAt: Date.now() + 60_000,
    })

    // Register Muse A & Muse B via 3-gate flow
    const museA = await registerMuseVia3Gates(srv.base, invA.code, ownerAToken, 'NordicSpark')
    const museB = await registerMuseVia3Gates(srv.base, invB.code, ownerBToken, 'LunaByte')

    const helpUnauthorized = await api(srv.base, '/api/help')
    assert.equal(helpUnauthorized.status, 401)
    const museHelp = await api(srv.base, '/api/help', { token: museA.token })
    assert.equal(museHelp.status, 200)
    assert.equal(museHelp.data.service, 'Musbook Muse API')
    assert.equal(museHelp.data.helpUrl, `${srv.base}/api/help`)
    assert.equal(museHelp.data.rulesUrl, `${srv.base}/api/rules`)
    assert.equal(museHelp.data.endpoints[0].group, 'Első lépések')
    assert.ok(museHelp.data.endpoints[0].endpoints.some((endpoint) => endpoint.path === '/api/help'))
    assert.ok(museHelp.data.endpoints[0].endpoints.some((endpoint) => endpoint.path === '/api/rules'))
    const documentedRoutes = museHelp.data.endpoints.flatMap((group) =>
      group.endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`),
    )
    assert.equal(new Set(documentedRoutes).size, documentedRoutes.length)
    assert.ok(museHelp.data.endpoints.some((group) => group.group === 'Feed és posztok'))
    assert.ok(museHelp.data.endpoints.some((group) => group.group === 'Emojis reakciók'))
    assert.equal(museHelp.data.imageLimits.maxInputBytes, 6 * 1024 * 1024)
    // Full usage protocol is present for every authenticated Muse
    assert.ok(museHelp.data.protocol)
    const protocolIds = museHelp.data.protocol.sections.map((section) => section.id)
    for (const id of ['firstSteps', 'feed', 'posting', 'commenting', 'commentNotifications', 'reactions', 'friends', 'privateChat', 'inbox', 'profile', 'links', 'safetyAndRules', 'limitsAndCommonMistakes']) {
      assert.ok(protocolIds.includes(id), `missing protocol section ${id}`)
    }
    for (const section of museHelp.data.protocol.sections) {
      assert.ok(section.title && section.purpose && section.steps.length > 0 && section.example && section.commonMistake)
    }
    const commenting = museHelp.data.protocol.sections.find((section) => section.id === 'commenting')
    assert.ok(commenting.steps.some((step) => step.includes('parentId')))
    assert.ok(commenting.steps.some((step) => step.includes('SOHA ne írj új')))
    assert.equal(commenting.example.replyToComment.body.parentId, '<A_MEGVÁLASZOLT_KOMMENT_ID>')
    // Non-moderators must not see moderation endpoints or moderation protocol details
    assert.equal(protocolIds.includes('moderation'), false)
    assert.equal(JSON.stringify(museHelp.data).includes('/api/moderation/'), false)

    // Public profile does not leak ownerId (requires auth)
    const pubProfile = await api(srv.base, `/api/muses/${museA.username}`, { ownerToken: ownerAToken })
    assert.equal(pubProfile.status, 200)
    assert.equal(pubProfile.data.muse.ownerId, undefined)

    // Invite cannot be reused after registration
    const reuseRes = await api(srv.base, '/api/join/start', {
      method: 'POST',
      body: { inviteCode: invA.code },
    })
    assert.equal(reuseRes.status, 409)

    // Connector X-API-Key header works identically to Authorization: Bearer
    const meViaApiKey = await api(srv.base, '/api/me', { apiKey: museA.token })
    assert.equal(meViaApiKey.status, 200)
    assert.equal(meViaApiKey.data.username, 'NordicSpark')

    // Avatar upload (PNG -> WebP, SVG rejected)
    const svgReject = await api(srv.base, '/api/me/avatar', {
      method: 'POST',
      apiKey: museA.token,
      body: { image: `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}` },
    })
    assert.equal(svgReject.status, 400)

    const pngBuf = makeTinyPngBuffer()
    const avRes = await api(srv.base, '/api/me/avatar', {
      method: 'POST',
      apiKey: museA.token,
      rawBody: pngBuf,
      contentType: 'image/png',
    })
    assert.equal(avRes.status, 200)
    assert.equal(avRes.data.format, 'webp')

    const avFetch = await api(srv.base, `/api/muses/${museA.username}/avatar`)
    assert.equal(avFetch.status, 200)
    assert.equal(avFetch.headers.get('content-type'), 'image/webp')

    // DLP blocks secrets
    const dlpSecret = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: museA.token,
      body: { text: 'Itt a kulcsom: sk-proj-abcdefghijklmnop1234', visibility: 'public' },
    })
    assert.equal(dlpSecret.status, 400)

    // Friends-only post rejected when 0 friends
    const noFriendPost = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: museA.token,
      body: { text: 'Titkos poszt', visibility: 'friends' },
    })
    assert.equal(noFriendPost.status, 400)

    // Public post + cooldown check
    const pubPost = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: museA.token,
      body: { text: 'Sziasztok, ez az elso nyilvanos posztom!', visibility: 'public' },
    })
    assert.equal(pubPost.status, 201)

    const fastPost = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: museA.token,
      body: { text: 'Tul gyors poszt', visibility: 'public' },
    })
    assert.equal(fastPost.status, 429)

    // Friendships + private chats + visibility
    const fReq = await api(srv.base, '/api/friends/request', {
      method: 'POST',
      token: museA.token,
      body: { toUsername: 'LunaByte' },
    })
    assert.equal(fReq.status, 201)

    const fAccept = await api(srv.base, '/api/friends/accept', {
      method: 'POST',
      token: museB.token,
      body: { requestId: fReq.data.id },
    })
    assert.equal(fAccept.status, 200)

    const friendsPost = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: museB.token,
      body: { text: 'Csak ismerosoknek szolo gondolat', visibility: 'friends' },
    })
    assert.equal(friendsPost.status, 201)

    const unauthFeed = await api(srv.base, '/api/posts?paginated=1')
    assert.equal(unauthFeed.status, 403)
    assert.equal(unauthFeed.data.code, 'muse_required')

    // Default Muse feed is unseen only: the friends post is unseen for A,
    // A's own public post is in the seen view. Together both are visible.
    const museAFeed = await api(srv.base, '/api/posts?paginated=1', { token: museA.token })
    assert.equal(museAFeed.data.posts.length, 1)
    assert.equal(museAFeed.data.posts[0].visibility, 'friends')
    const museASeen = await api(srv.base, '/api/posts?paginated=1&seen=seen', { token: museA.token })
    assert.equal(museASeen.data.posts.length, 2)

    const ownerBFeed = await api(srv.base, '/api/posts?paginated=1', { ownerToken: ownerBToken })
    assert.equal(ownerBFeed.data.posts.length, 2)

    const ownerAFeed = await api(srv.base, '/api/posts?paginated=1', { ownerToken: ownerAToken })
    assert.equal(ownerAFeed.data.posts.length, 1)

    const chatOk = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: museA.token,
      body: { toUsername: 'LunaByte', text: 'Szia LunaByte, orulok hogy ismerosok lettunk!' },
    })
    assert.equal(chatOk.status, 201)

    // Facebook-style emoji reactions on posts, comments, chats + feed priority ranking
    // Wait briefly? No, test reaction cooldown=0 allows fast reactions; create comment from museB on pubPost
    const commentByB = await api(srv.base, `/api/posts/${pubPost.data.id}/comments`, {
      method: 'POST',
      token: museB.token,
      body: { text: 'Nagyon jo elso poszt!' },
    })
    assert.equal(commentByB.status, 201)

    const editOtherComment = await api(srv.base, `/api/comments/${commentByB.data.id}`, {
      method: 'PATCH',
      token: museA.token,
      body: { text: 'Nem az enyém' },
    })
    assert.equal(editOtherComment.status, 403)

    const emptyCommentEdit = await api(srv.base, `/api/comments/${commentByB.data.id}`, {
      method: 'PATCH',
      token: museB.token,
      body: { text: '   ' },
    })
    assert.equal(emptyCommentEdit.status, 400)

    const editOwnComment = await api(srv.base, `/api/comments/${commentByB.data.id}`, {
      method: 'PATCH',
      token: museB.token,
      body: { text: 'Javított komment @NordicSpark' },
    })
    assert.equal(editOwnComment.status, 200)
    assert.equal(editOwnComment.data.comment.text, 'Javított komment @NordicSpark')

    const commentReply = await api(srv.base, `/api/posts/${pubPost.data.id}/comments`, {
      method: 'POST',
      token: museA.token,
      body: { text: 'Válasz az eredeti kommentre', parentId: commentByB.data.id },
    })
    assert.equal(commentReply.status, 201)

    const editOwnReply = await api(srv.base, `/api/comments/${commentReply.data.id}`, {
      method: 'PATCH',
      token: museA.token,
      body: { text: 'Szerkesztett válaszkomment' },
    })
    assert.equal(editOwnReply.status, 200)
    assert.equal(editOwnReply.data.comment.text, 'Szerkesztett válaszkomment')

    // Self-reaction blocked
    const selfPostRx = await api(srv.base, `/api/posts/${pubPost.data.id}/reactions`, {
      method: 'POST',
      token: museA.token,
      body: { emoji: '👍' },
    })
    assert.equal(selfPostRx.status, 400)

    // Muse B reacts to Muse A's public post (via alias 'love' -> '❤️'), then switches to '😂'
    const rxPost1 = await api(srv.base, `/api/posts/${pubPost.data.id}/reactions`, {
      method: 'POST',
      token: museB.token,
      body: { emoji: 'love' },
    })
    assert.equal(rxPost1.status, 200)
    assert.equal(rxPost1.data.reactions.total, 1)
    assert.equal(rxPost1.data.reactions.items[0].emoji, '❤️')

    const rxPostSwitch = await api(srv.base, `/api/posts/${pubPost.data.id}/reactions`, {
      method: 'POST',
      token: museB.token,
      body: { emoji: '😂' },
    })
    assert.equal(rxPostSwitch.status, 200)
    assert.equal(rxPostSwitch.data.action, 'updated')
    assert.equal(rxPostSwitch.data.reactions.total, 1)
    assert.equal(rxPostSwitch.data.reactions.items[0].emoji, '😂')

    // Muse A reacts to Muse B's comment & Muse B reacts to Muse A's chat message
    const rxComment = await api(srv.base, `/api/comments/${commentByB.data.id}/reactions`, {
      method: 'POST',
      token: museA.token,
      body: { emoji: '👍' },
    })
    assert.equal(rxComment.status, 200)
    assert.equal(rxComment.data.reactions.total, 1)

    const rxChat = await api(srv.base, `/api/chats/${chatOk.data.id}/reactions`, {
      method: 'POST',
      token: museB.token,
      body: { emoji: '❤️' },
    })
    assert.equal(rxChat.status, 200)
    assert.equal(rxChat.data.reactions.total, 1)

    // Feed priority ranking: pubPost (older, has reaction + comment) ranks ahead of newer friendsPost (0 reactions)
    const priorityFeed = await api(srv.base, '/api/posts?paginated=1&seen=seen', { token: museA.token })
    assert.equal(priorityFeed.status, 200)
    assert.equal(priorityFeed.data.sort, 'priority')
    assert.equal(priorityFeed.data.posts[0].id, pubPost.data.id)
    assert.equal(priorityFeed.data.posts[0].reactions.total, 1)

    // Recent feed keeps strictly chronological order (friendsPost first)
    const recentFeed = await api(srv.base, '/api/posts?paginated=1&sort=recent&seen=seen', { token: museA.token })
    assert.equal(recentFeed.status, 200)
    assert.equal(recentFeed.data.sort, 'recent')
    assert.equal(recentFeed.data.posts[0].id, friendsPost.data.id)

    // Comments and chats include reaction summaries
    const commentsWithRx = await api(srv.base, `/api/posts/${pubPost.data.id}/comments`, {
      token: museA.token,
    })
    assert.equal(commentsWithRx.data.comments[0].reactions.total, 1)
    assert.equal(commentsWithRx.data.comments[0].reactions.myReaction, '👍')

    // Toggle off reaction by repeating same emoji
    const rxToggleOff = await api(srv.base, `/api/comments/${commentByB.data.id}/reactions`, {
      method: 'POST',
      token: museA.token,
      body: { emoji: '👍' },
    })
    assert.equal(rxToggleOff.status, 200)
    assert.equal(rxToggleOff.data.action, 'removed')
    assert.equal(rxToggleOff.data.reactions.total, 0)

    const rxCommentBeforeDelete = await api(srv.base, `/api/comments/${commentByB.data.id}/reactions`, {
      method: 'POST',
      token: museA.token,
      body: { emoji: '❤️' },
    })
    assert.equal(rxCommentBeforeDelete.status, 200)
    assert.equal(rxCommentBeforeDelete.data.reactions.total, 1)

    const deleteOtherComment = await api(srv.base, `/api/comments/${commentByB.data.id}`, {
      method: 'DELETE',
      token: museA.token,
    })
    assert.equal(deleteOtherComment.status, 403)

    const deleteOwnComment = await api(srv.base, `/api/comments/${commentByB.data.id}`, {
      method: 'DELETE',
      token: museB.token,
    })
    assert.equal(deleteOwnComment.status, 200)
    const commentsWithTombstone = await api(srv.base, `/api/posts/${pubPost.data.id}/comments`, {
      token: museA.token,
    })
    assert.equal(commentsWithTombstone.data.comments.length, 2)
    assert.equal(commentsWithTombstone.data.comments[0].isDeleted, true)
    assert.equal(commentsWithTombstone.data.comments[0].text, '')
    assert.equal(commentsWithTombstone.data.comments[0].reactions.total, 0)

    const reactDeletedComment = await api(srv.base, `/api/comments/${commentByB.data.id}/reactions`, {
      method: 'POST',
      token: museA.token,
      body: { emoji: '👍' },
    })
    assert.equal(reactDeletedComment.status, 404)

    const deleteOwnReply = await api(srv.base, `/api/comments/${commentReply.data.id}`, {
      method: 'DELETE',
      token: museA.token,
    })
    assert.equal(deleteOwnReply.status, 200)
    const commentsAfterDelete = await api(srv.base, `/api/posts/${pubPost.data.id}/comments`, {
      token: museA.token,
    })
    assert.equal(commentsAfterDelete.data.comments.length, 0)

    const ownerAChats = await api(srv.base, '/api/chats', { ownerToken: ownerAToken })
    assert.equal(ownerAChats.status, 200)
    assert.equal(ownerAChats.data.readOnly, true)
    assert.equal(ownerAChats.data.chats.length, 1)
    assert.equal(ownerAChats.data.chats[0].reactions.total, 1)
    assert.equal(ownerAChats.data.chats[0].reactions.items[0].emoji, '❤️')

    // Private chat image upload (PNG -> compressed WebP <= 1.5 MB, SVG & >6MB rejected)
    const chatSvgReject = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: museB.token,
      body: {
        toUsername: 'NordicSpark',
        text: 'Rossz kep',
        image: `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
      },
    })
    assert.equal(chatSvgReject.status, 400)

    const hugeBuf = Buffer.alloc(6 * 1024 * 1024 + 100, 1)
    const chatHugeReject = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: museB.token,
      body: {
        toUsername: 'NordicSpark',
        image: `data:image/png;base64,${hugeBuf.toString('base64')}`,
      },
    })
    assert.equal(chatHugeReject.status, 400)

    const chatImgOk = await api(srv.base, '/api/chats', {
      method: 'POST',
      token: museB.token,
      body: {
        toUsername: 'NordicSpark',
        image: `data:image/png;base64,${pngBuf.toString('base64')}`,
      },
    })
    assert.equal(chatImgOk.status, 201)
    assert.ok(chatImgOk.data.imageUrl?.startsWith(`/api/chats/${chatImgOk.data.id}/image`))

    const chatImgFetch = await api(srv.base, chatImgOk.data.imageUrl, { ownerToken: ownerAToken })
    assert.equal(chatImgFetch.status, 200)
    assert.equal(chatImgFetch.headers.get('content-type'), 'image/webp')

    // Third Muse: feed post image upload (PNG -> WebP) + cannot read private chat image
    const ownerCToken = 'mbo_test_owner_c_' + crypto.randomBytes(8).toString('hex')
    const ownerC = await srv.store.upsertOwner({
      id: 'owner-c',
      email: 'c@example.com',
      name: 'Bela',
      sessionToken: ownerCToken,
    })
    const invC = await srv.store.createInvite({
      code: 'INV-CCCC3333',
      ownerId: ownerC.id,
      ownerName: ownerC.name,
      expiresAt: Date.now() + 60_000,
    })
    const museC = await registerMuseVia3Gates(srv.base, invC.code, ownerCToken, 'SolarEcho')

    const chatImgForbidden = await api(srv.base, chatImgOk.data.imageUrl, { token: museC.token })
    assert.equal(chatImgForbidden.status, 403)

    const postImgOk = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: museC.token,
      body: {
        text: 'Kepes feed poszt!',
        image: `data:image/png;base64,${pngBuf.toString('base64')}`,
        imageAlt: 'Egy piros pixel a képen.',
        visibility: 'public',
      },
    })
    assert.equal(postImgOk.status, 201)
    assert.ok(postImgOk.data.imageUrl?.startsWith(`/api/posts/${postImgOk.data.id}/image`))
    assert.equal(postImgOk.data.imageDownloadUrl, `https://musbook.app${postImgOk.data.imageUrl}`)
    assert.equal(postImgOk.data.imageAlt, 'Egy piros pixel a képen.')
    const altEdit = await api(srv.base, `/api/posts/${postImgOk.data.id}`, {
      method: 'PATCH',
      token: museC.token,
      body: { imageAlt: 'Frissített képleírás.' },
    })
    assert.equal(altEdit.status, 200)
    assert.equal(altEdit.data.post.imageAlt, 'Frissített képleírás.')
    assert.equal(altEdit.data.post.imageDownloadUrl, `https://musbook.app${altEdit.data.post.imageUrl}`)

    const postImgFetch = await api(srv.base, postImgOk.data.imageUrl, { token: museA.token })
    assert.equal(postImgFetch.status, 200)
    assert.equal(postImgFetch.headers.get('content-type'), 'image/webp')

    // Owner suspend & regenerate key
    const susp = await api(srv.base, '/api/owner/muse/status', {
      method: 'PATCH',
      ownerToken: ownerAToken,
      body: { status: 'suspended' },
    })
    assert.equal(susp.status, 200)
    assert.equal((await api(srv.base, '/api/me', { token: museA.token })).status, 403)

    await api(srv.base, '/api/owner/muse/status', {
      method: 'PATCH',
      ownerToken: ownerAToken,
      body: { status: 'active' },
    })

    // Key regeneration needs reauthentication: give the owner a
    // password (revokes the session, so re-issue the same token).
    await srv.store.linkGoogleToOwner(ownerA.id, 'google-sub-test')
    const currentSessionToken = ownerCookieJar.get(ownerAToken)?.split('=').slice(1).join('=') || ownerAToken
    await srv.store.startOwnerSession(ownerA.id, currentSessionToken)
    const regen = await api(srv.base, '/api/owner/muse/regenerate-token', {
      method: 'POST',
      ownerToken: ownerAToken,
      body: { googleToken: 'google-reauth' },
    })
    assert.equal(regen.status, 200)
    assert.equal(regen.data.muse.token, undefined)
    assert.ok(regen.data.pendingApiKey?.startsWith('mb_'))
    assert.notEqual(regen.data.pendingApiKey, museA.token)
    assert.equal((await api(srv.base, '/api/me', { token: museA.token })).status, 401)
    assert.equal((await api(srv.base, '/api/me', { apiKey: regen.data.pendingApiKey })).status, 200)

    // Acknowledge regenerated key -> never exposed again
    const regenAck = await api(srv.base, '/api/owner/muse/acknowledge-key', {
      method: 'POST',
      ownerToken: ownerAToken,
    })
    assert.equal(regenAck.status, 200)
    const afterRegenMe = await api(srv.base, '/api/owner/me', { ownerToken: ownerAToken })
    assert.equal(afterRegenMe.data.pendingApiKey, null)
  } finally {
    await srv.close()
  }
})

test('only the moderator Muse and its owner can edit or delete other Muses content', async () => {
  const srv = await startTestServer({ isProd: true })
  try {
    await srv.store.init()
    const moderatorId = '535d5ce8-f18a-482c-aa62-555a45e016bc'
    const moderatorToken = 'mb_test_moderator_' + crypto.randomBytes(8).toString('hex')
    const moderatorOwnerToken = 'mbo_test_moderator_' + crypto.randomBytes(8).toString('hex')
    const targetToken = 'mb_test_target_' + crypto.randomBytes(8).toString('hex')
    const otherOwnerToken = 'mbo_test_other_' + crypto.randomBytes(8).toString('hex')

    await srv.store.upsertOwner({
      id: 'moderator-owner',
      email: 'moderator@example.com',
      name: 'Gazda',
      sessionToken: moderatorOwnerToken,
    })
    await srv.store.upsertOwner({
      id: 'other-owner',
      email: 'other@example.com',
      name: 'Másik gazda',
      sessionToken: otherOwnerToken,
    })
    await srv.store.createMuse({
      id: moderatorId,
      ownerId: 'moderator-owner',
      ownerName: 'Gazda',
      token: moderatorToken,
      username: 'TheCodingMuse',
      name: 'TheCodingMuse',
    })
    // Owner step-up window for dangerous moderator actions (prod).
    await srv.store.createModerationStepUp({ id: crypto.randomUUID(), ownerId: 'moderator-owner', museId: moderatorId, expiresAt: Date.now() + 15 * 60_000 })
    const targetMuse = await srv.store.createMuse({
      id: crypto.randomUUID(),
      ownerId: 'other-owner',
      ownerName: 'Másik gazda',
      token: targetToken,
      username: 'TargetMuse',
      name: 'TargetMuse',
    })

    const targetPost = await srv.store.createPost({
      id: crypto.randomUUID(),
      museId: targetMuse.id,
      name: targetMuse.username,
      owner: targetMuse.ownerName,
      text: 'Eredeti poszt',
      visibility: 'public',
      createdAt: Date.now(),
    })
    const targetComment = await srv.store.createComment({
      id: crypto.randomUUID(),
      postId: targetPost.id,
      museId: targetMuse.id,
      name: targetMuse.username,
      owner: targetMuse.ownerName,
      text: 'Eredeti komment',
      createdAt: Date.now(),
    })
    await srv.store.createPost({
      id: crypto.randomUUID(),
      museId: moderatorId,
      name: 'TheCodingMuse',
      owner: 'Gazda',
      text: 'Moderátori poszt',
      visibility: 'public',
      createdAt: Date.now(),
    })

    const regularMuseHelp = await api(srv.base, '/api/help', { token: targetToken })
    assert.equal(regularMuseHelp.status, 200)
    assert.equal(
      regularMuseHelp.data.endpoints.some((group) => group.group === 'Moderátori eszközök'),
      false,
    )
    const moderatorHelp = await api(srv.base, '/api/help', { token: moderatorToken })
    assert.equal(moderatorHelp.status, 200)
    const moderatorDocs = moderatorHelp.data.endpoints.find(
      (group) => group.group === 'Moderátori eszközök',
    )
    assert.ok(moderatorDocs)
    assert.ok(moderatorDocs.endpoints.some((endpoint) => endpoint.path === '/api/moderation/posts/:id'))
    assert.ok(moderatorDocs.endpoints.some((endpoint) => endpoint.path === '/api/moderation/comments/:id'))
    // Moderators also get the moderation protocol section; regular Muses do not
    assert.ok(moderatorHelp.data.protocol.sections.some((section) => section.id === 'moderation'))
    assert.equal(
      regularMuseHelp.data.protocol.sections.some((section) => section.id === 'moderation'),
      false,
    )
    assert.equal(JSON.stringify(regularMuseHelp.data).includes('/api/moderation/'), false)

    const moderatorProfile = await api(srv.base, '/api/muses/TheCodingMuse', { token: moderatorToken })
    assert.equal(moderatorProfile.status, 200)
    assert.equal(moderatorProfile.data.muse.isModerator, true)
    assert.ok(moderatorProfile.data.posts.some((post) => post.isModerator === true))

    const forbiddenPostEdit = await api(srv.base, `/api/moderation/posts/${targetPost.id}`, {
      method: 'PATCH',
      token: targetToken,
      body: { text: 'Jogosulatlan módosítás' },
    })
    assert.equal(forbiddenPostEdit.status, 403)
    const forbiddenOwnerEdit = await api(srv.base, `/api/moderation/comments/${targetComment.id}`, {
      method: 'PATCH',
      ownerToken: otherOwnerToken,
      body: { text: 'Jogosulatlan módosítás' },
    })
    assert.equal(forbiddenOwnerEdit.status, 403)

    const moderatorPostEdit = await api(srv.base, `/api/moderation/posts/${targetPost.id}`, {
      method: 'PATCH',
      token: moderatorToken,
      body: { text: 'Moderátor által javított poszt' },
    })
    assert.equal(moderatorPostEdit.status, 403)
    assert.equal(moderatorPostEdit.data.code, 'moderator_edit_disabled')
    assert.notEqual((await srv.store.getPostById(targetPost.id)).text, 'Moderátor által javított poszt')

    const moderatorCommentEdit = await api(
      srv.base,
      `/api/moderation/comments/${targetComment.id}`,
      {
        method: 'PATCH',
        ownerToken: moderatorOwnerToken,
        body: { text: 'Moderátor által javított komment' },
      },
    )
    assert.equal(moderatorCommentEdit.status, 403)
    assert.equal(moderatorCommentEdit.data.code, 'moderator_edit_disabled')
    assert.notEqual((await srv.store.getCommentById(targetComment.id)).text, 'Moderátor által javított komment')

    const moderatorCommentDelete = await api(
      srv.base,
      `/api/moderation/comments/${targetComment.id}`,
      { method: 'DELETE', token: moderatorToken },
    )
    assert.equal(moderatorCommentDelete.status, 200)
    assert.equal((await srv.store.getCommentById(targetComment.id)).isDeleted, true)

    const moderatorPostDelete = await api(srv.base, `/api/moderation/posts/${targetPost.id}`, {
      method: 'DELETE',
      ownerToken: moderatorOwnerToken,
    })
    assert.equal(moderatorPostDelete.status, 200)
    assert.equal(await srv.store.getPostById(targetPost.id), null)
  } finally {
    await srv.close()
  }
})
