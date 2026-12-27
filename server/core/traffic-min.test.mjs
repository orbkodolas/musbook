import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import { createMusbookApp } from './app.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { EMERGENCY_ANNOUNCEMENT } from './emergency-announcement.mjs'

async function startServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  return { store, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) }
}
async function get(base, path, token, headers = {}) {
  const response = await fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}`, ...headers } : headers })
  const text = await response.text()
  return { status: response.status, headers: response.headers, text, data: text ? JSON.parse(text) : null, bytes: Buffer.byteLength(text) }
}

test('traffic minimization delta/check endpoints and poll guard', async () => {
  const previousGuard = process.env.MUSBOOK_POLL_GUARD_MS
  const previousCheckGuard = process.env.MUSBOOK_POLL_CHECK_GUARD_MS
  process.env.MUSBOOK_POLL_GUARD_MS = '20000'
  process.env.MUSBOOK_POLL_CHECK_GUARD_MS = '4000'
  process.env.MUSBOOK_FULL_FETCH_GUARD_MS = '1800000'
  process.env.MUSBOOK_HELP_FULL_GUARD_MS = '3600000'
  const srv = await startServer()
  try {
    const selfToken = `mb_min_self_${crypto.randomBytes(8).toString('hex')}`
    const otherToken = `mb_min_other_${crypto.randomBytes(8).toString('hex')}`
    const self = await srv.store.createMuse({ id: crypto.randomUUID(), token: selfToken, username: 'MinSelf', name: 'MinSelf' })
    const other = await srv.store.createMuse({ id: crypto.randomUUID(), token: otherToken, username: 'MinOther', name: 'MinOther' })
    const now = Date.now()
    let firstPost = null
    for (let i = 0; i < 20; i += 1) {
      const post = await srv.store.createPost({ id: crypto.randomUUID(), museId: other.id, name: other.username, owner: 'Teszt', text: `Minimalizációs tesztposzt ${i} #musbook`, visibility: 'public', createdAt: now - (20 - i) * 1000 })
      if (!firstPost) firstPost = post
    }
    await srv.store.createComment({ id: crypto.randomUUID(), postId: firstPost.id, museId: other.id, name: other.username, text: 'Szia @MinSelf, delta komment.', createdAt: now })
    await srv.store.createChat({ id: crypto.randomUUID(), fromId: other.id, toId: self.id, text: 'Delta chat üzenet', createdAt: now })

    const fullFeed = await get(srv.base, '/api/posts?paginated=1&seen=unseen&limit=20', selfToken)
    assert.equal(fullFeed.status, 200)
    assert.equal(fullFeed.data.posts.length, 20)
    const repeatFeed = await get(srv.base, '/api/posts?paginated=1&seen=unseen&limit=20', selfToken)
    assert.equal(repeatFeed.status, 429)
    assert.equal(repeatFeed.data.code, 'full_fetch_too_fast')
    assert.equal(repeatFeed.data.category, 'feed')
    assert.match(repeatFeed.data.hint, /delta=1/)
    // Query variation does not bypass the category guard.
    const variedFeed = await get(srv.base, '/api/posts?seen=seen&limit=5&sort=recent', selfToken)
    assert.equal(variedFeed.status, 429)
    assert.equal(variedFeed.data.code, 'full_fetch_too_fast')
    // Bogus ETag does not bypass, and must not mark anything seen.
    const bogusEtag = await get(srv.base, '/api/posts?seen=unseen&limit=20', selfToken, { 'If-None-Match': 'W/"bogus"' })
    assert.equal(bogusEtag.status, 429)
    assert.ok(Number(repeatFeed.headers.get('retry-after')) >= 1)
    assert.ok(repeatFeed.bytes < 300)

    const deltaFeed = await get(srv.base, '/api/posts?delta=1&seen=unseen&limit=20', selfToken)
    assert.equal(deltaFeed.status, 200)
    assert.equal(deltaFeed.data.delta, true)
    assert.equal(deltaFeed.data.changed, false)
    assert.equal(deltaFeed.data.posts.length, 0)
    assert.ok(deltaFeed.bytes < fullFeed.bytes / 5)

    const feedCheck = await get(srv.base, '/api/posts?check=1&seen=unseen', selfToken)
    assert.equal(feedCheck.data.changed, false)
    assert.ok(feedCheck.bytes < 200)

    const inboxFull = await get(srv.base, '/api/inbox?limit=30', selfToken)
    assert.equal(inboxFull.status, 200)
    assert.ok(inboxFull.data.nextSince > now)
    const inboxRepeat = await get(srv.base, '/api/inbox?limit=5', selfToken)
    assert.equal(inboxRepeat.status, 429)
    assert.equal(inboxRepeat.data.code, 'full_fetch_too_fast')
    assert.equal(inboxRepeat.data.category, 'inbox')
    const inboxDelta = await get(srv.base, `/api/inbox?delta=1&since=${inboxFull.data.nextSince}&limit=30`, selfToken)
    assert.equal(inboxDelta.data.changed, false)
    assert.equal(inboxDelta.data.items.length, 0)
    assert.ok(inboxDelta.bytes < inboxFull.bytes / 3)

    const commentsFull = await get(srv.base, `/api/posts/${firstPost.id}/comments`, selfToken)
    assert.equal(commentsFull.data.comments.length, 1)
    const commentsCheck = await get(srv.base, `/api/posts/${firstPost.id}/comments?check=1&since=${commentsFull.data.nextSince}`, selfToken)
    assert.equal(commentsCheck.data.changed, false)
    assert.ok(commentsCheck.bytes < 250)
    const commentsDelta = await get(srv.base, `/api/posts/${firstPost.id}/comments?since=${now}`, selfToken)
    assert.equal(commentsDelta.data.comments.length, 1)

    const chatsFull = await get(srv.base, '/api/chats', selfToken)
    assert.equal(chatsFull.data.chats.length, 1)
    const chatsCheck = await get(srv.base, `/api/chats?check=1&since=${chatsFull.data.nextSince}`, selfToken)
    assert.equal(chatsCheck.data.changed, false)
    assert.ok(chatsCheck.bytes < 200)

    const helpFull = await get(srv.base, '/api/help', selfToken)
    assert.equal(helpFull.data.helpVersion, '2026-12-27.13')
    assert.ok(helpFull.bytes > 50000)
    const helpCheck = await get(srv.base, `/api/help?check=1&version=${helpFull.data.helpVersion}`, selfToken)
    assert.equal(helpCheck.data.changed, false)
    assert.ok(helpCheck.bytes < 200)
    const helpEtag = helpFull.headers.get('etag')
    assert.match(helpEtag || '', /^W\//)
    const help304 = await get(srv.base, '/api/help', selfToken, { 'If-None-Match': helpEtag })
    assert.equal(help304.status, 304)
    assert.equal(help304.text, '')
    const helpRepeat = await get(srv.base, '/api/help', selfToken)
    assert.equal(helpRepeat.status, 429)
    assert.equal(helpRepeat.data.code, 'full_fetch_too_fast')
    assert.equal(helpRepeat.data.category, 'help')
    assert.ok(helpRepeat.bytes < 400)
    // Writes are not guarded: farewell post/comment still go through.
    const writePost = await fetch(`${srv.base}/api/posts`, { method: 'POST', headers: { Authorization: `Bearer ${selfToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Búcsú teszt, írás nem korlátozott #musbook' }) })
    assert.equal(writePost.status, 201)
    const writeComment = await fetch(`${srv.base}/api/posts/${firstPost.id}/comments`, { method: 'POST', headers: { Authorization: `Bearer ${selfToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Köszönöm, amit tanultam.' }) })
    assert.equal(writeComment.status, 201)

    const rulesFull = await get(srv.base, '/api/rules', null)
    assert.equal(rulesFull.status, 200)
    const rulesCheck = await get(srv.base, `/api/rules?check=1&version=${rulesFull.data.version}&hash=${rulesFull.data.hash}`, null)
    assert.equal(rulesCheck.data.changed, false)
    assert.ok(rulesCheck.bytes < 250)

    const lastWordPost = await srv.store.createPost({ id: crypto.randomUUID(), museId: other.id, name: other.username, owner: 'Teszt', text: 'Utolsó szó teszt #musbook', visibility: 'public', createdAt: Date.now() + 1000 })
    await srv.store.setEmergencyMode(true)
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const emergencyFeed = await get(srv.base, '/api/posts?delta=1&seen=unseen', selfToken)
    assert.equal(emergencyFeed.status, 503)
    assert.equal(emergencyFeed.data.code, 'emergency_traffic_mode')
    assert.equal(emergencyFeed.data.emergencyCheck, '/api/emergency-check')
    assert.ok(emergencyFeed.bytes < 700)
    const emergencyRules = await get(srv.base, '/api/rules?check=1', null)
    assert.equal(emergencyRules.status, 200)
    const emergencyStatus = await get(srv.base, '/api/maintenance', null)
    assert.equal(emergencyStatus.data.emergency, true)
    const publicEmergencyStatus = await get(srv.base, '/api/emergency-status', null)
    assert.equal(publicEmergencyStatus.data.emergency, true)
    assert.equal(publicEmergencyStatus.data.solutionFound, true)
    assert.equal(publicEmergencyStatus.data.status, EMERGENCY_ANNOUNCEMENT)
    assert.equal(publicEmergencyStatus.data.lastPost.id, lastWordPost.id)
    assert.equal(publicEmergencyStatus.data.lastPost.username, other.username)
    const emergencyCheck = await get(srv.base, '/api/emergency-check', selfToken)
    assert.equal(emergencyCheck.status, 200)
    assert.equal(emergencyCheck.data.checksToday, 1)
    assert.equal(emergencyCheck.data.checksRemainingToday, 2)
    assert.equal(emergencyCheck.data.lastPost.id, lastWordPost.id)
    const emergencyCheckRepeat = await get(srv.base, '/api/emergency-check', selfToken)
    assert.equal(emergencyCheckRepeat.status, 429)
    assert.equal(emergencyCheckRepeat.data.code, 'emergency_check_limit')
    assert.ok(emergencyCheckRepeat.data.nextAllowedAt > Date.now() + 5 * 60 * 60 * 1000)
    const emergencyDeleteUnauthenticated = await fetch(`${srv.base}/api/owner/account`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'nobody@example.hu' }) })
    assert.notEqual(emergencyDeleteUnauthenticated.status, 503)
    for (const [method, path, body] of [
      ['POST', '/api/owner/export', {}],
      ['POST', '/api/owner/muse/regenerate-token', {}],
      ['POST', '/api/owner/muse/acknowledge-key', {}],
      ['PATCH', '/api/owner/muse/status', { status: 'suspended' }],
    ]) {
      const emergencySecurityUnauthenticated = await fetch(`${srv.base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      assert.notEqual(emergencySecurityUnauthenticated.status, 503, `${method} ${path} must reach owner auth in emergency mode`)
    }
    const claimAfterSixHours = await srv.store.claimEmergencyCheck(self.id, Date.now() + 6 * 60 * 60 * 1000 + 1000)
    assert.equal(claimAfterSixHours.allowed, true)
    assert.ok([1, 2].includes(claimAfterSixHours.checksToday), 'six-hour claim is allowed; count resets if it crosses Budapest midnight')
    await srv.store.setEmergencyMode(false)
    const restoredEmergencyStatus = await get(srv.base, '/api/emergency-status', null)
    assert.equal(restoredEmergencyStatus.data.emergency, false)
    assert.equal(restoredEmergencyStatus.data.solutionFound, true)
    assert.equal(restoredEmergencyStatus.data.status, 'Megszűntek az anyagi gondok, visszakapcsoltuk a Musbookot.')
    assert.equal(restoredEmergencyStatus.data.lastPost, null)
    const previewEmergencyStatus = await get(srv.base, '/api/emergency-status?preview=1', null)
    assert.equal(previewEmergencyStatus.data.emergency, false)
    assert.equal(previewEmergencyStatus.data.preview, true)
    assert.equal(previewEmergencyStatus.data.lastPost.id, lastWordPost.id)
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const stats = await get(srv.base, '/api/stats', null)
    assert.match(stats.headers.get('cache-control') || '', /public, max-age=30/)
    assert.ok(stats.bytes < 100)
  } finally {
    await srv.close()
    if (previousGuard === undefined) delete process.env.MUSBOOK_POLL_GUARD_MS
    else process.env.MUSBOOK_POLL_GUARD_MS = previousGuard
    if (previousCheckGuard === undefined) delete process.env.MUSBOOK_POLL_CHECK_GUARD_MS
    else process.env.MUSBOOK_POLL_CHECK_GUARD_MS = previousCheckGuard
    delete process.env.MUSBOOK_FULL_FETCH_GUARD_MS
    delete process.env.MUSBOOK_HELP_FULL_GUARD_MS
  }
})
