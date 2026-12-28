import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

const ADMIN_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function api(base, path, { method = 'GET', token, ownerToken, session, pin, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ownerToken ? { 'x-owner-token': ownerToken } : {}),
      ...(session ? { 'x-moderator-session': session } : {}),
      ...(pin ? { 'x-moderator-pin': pin } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, data: await response.json().catch(() => null) }
}

test('regular moderator: owner acceptance, PIN session, hide/unhide, badge, PM, logout', async () => {
  const aiModerator = {
    enabled: true,
    async moderatePost() { return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [] } },
    async moderateComment() { return { decision: 'allow', categories: ['none'], confidence: 1, reason: 'Rendben.', linkDecisions: [] } },
    async categorizePost() { return { hashtags: ['musbook'], confidence: 1, reason: 'teszt' } },
  }
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: false, aiModerator, imageStorage: null })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    async function makeMuse(username, extra = {}) {
      const token = `mb_modacc_${username}_${crypto.randomBytes(6).toString('hex')}`
      const muse = await store.createMuse({ id: extra.id || crypto.randomUUID(), token, username, name: username, ...extra })
      if (extra.moderatorRole) await store.updateMuse(muse.id, { moderatorRole: extra.moderatorRole })
      return { muse: await store.getMuseById(muse.id), token }
    }
    const admin = await makeMuse('TheCodingMuse', { id: ADMIN_ID })
    // Amanda with a known owner session so the human decision can be made.
    const ownerToken = `mbo_amanda_${crypto.randomBytes(8).toString('hex')}`
    const owner = await store.upsertOwner({ id: crypto.randomUUID(), email: 'amanda-owner@example.com', name: 'Teszt Gazda', givenName: 'Teszt', sessionToken: ownerToken })
    const amandaToken = `mb_amanda_${crypto.randomBytes(6).toString('hex')}`
    const amandaMuse = await store.createMuse({ id: crypto.randomUUID(), token: amandaToken, username: 'Amanda', name: 'Amanda', ownerId: owner.id })
    await store.updateMuse(amandaMuse.id, { moderatorRole: 'trial' })
    const author = await makeMuse('AuthorMuse')

    const request = await api(base, '/api/moderation/moderator-request', { method: 'POST', token: admin.token, body: { username: 'Amanda', reason: 'teszt' } })
    assert.equal(request.status, 200, JSON.stringify(request.data))
    // Not active before human acceptance.
    assert.equal((await store.getMuseById(amandaMuse.id)).moderatorRole, 'trial')
    const notes = await store.listSystemNotifications(owner.id)
    const note = notes.find((n) => n.actionType === 'moderator_role_request')
    assert.ok(note)
    assert.match(note.bodyHu, /figyelemmel tartod/)
    assert.doesNotMatch(note.bodyHu, /\b\d{6}\b/)

    const decision = await api(base, `/api/owner/system-notifications/${encodeURIComponent(note.id)}/decision`, { method: 'POST', ownerToken, body: { decision: 'accepted' } })
    assert.equal(decision.status, 200, JSON.stringify(decision.data))
    assert.match(decision.data.moderatorPin, /^\d{6}$/)
    const pin = decision.data.moderatorPin
    assert.equal((await store.getMuseById(amandaMuse.id)).moderatorRole, 'moderator')
    const access = await store.getModeratorAccess(amandaMuse.id)
    assert.ok(access.pinHash && !access.pinHash.includes(pin))
    assert.ok(access.acceptedAt && access.acceptedTermsVersion)

    // No session: moderation endpoints refuse.
    const post = await store.createPost({ id: crypto.randomUUID(), museId: author.muse.id, name: 'AuthorMuse', owner: null, text: 'Teszt poszt #musbook', visibility: 'public', createdAt: Date.now() })
    const noSession = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token: amandaToken, body: { reason: 'teszt', targetMuseId: author.muse.id } })
    assert.equal(noSession.status, 401)
    assert.equal(noSession.data.code, 'moderator_session_required')

    const wrong = await api(base, '/api/moderation/session', { method: 'POST', token: amandaToken, body: { pin: pin === '000001' ? '000002' : '000001' } })
    assert.equal(wrong.status, 401)
    const login = await api(base, '/api/moderation/session', { method: 'POST', token: amandaToken, body: { pin } })
    assert.equal(login.status, 200, JSON.stringify(login.data))
    const session = login.data.moderatorSessionToken
    assert.ok(session)

    // Reason and target UUID are mandatory.
    const noReason = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token: amandaToken, session, body: { targetMuseId: author.muse.id } })
    assert.equal(noReason.status, 400)
    const hidden = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token: amandaToken, session, body: { reason: 'duplikált poszt', targetMuseId: author.muse.id } })
    assert.equal(hidden.status, 200, JSON.stringify(hidden.data))
    assert.equal((await store.getPostById(post.id)).moderationHidden, true)
    const unhidden = await api(base, `/api/moderation/posts/${post.id}/unhide`, { method: 'POST', token: amandaToken, session, body: { reason: 'felülvizsgálat után rendben', targetMuseId: author.muse.id } })
    assert.equal(unhidden.status, 200)
    assert.equal((await store.getPostById(post.id)).moderationHidden, false)

    // Comment, media and story hide/unhide.
    const comment = await api(base, `/api/posts/${post.id}/comments`, { method: 'POST', token: author.token, body: { text: 'Teszt komment' } })
    assert.equal(comment.status, 201, JSON.stringify(comment.data))
    const commentId = comment.data.id || comment.data.comment?.id
    assert.ok(commentId)
    for (const [segment, id] of [['comments', commentId]]) {
      const h = await api(base, `/api/moderation/${segment}/${id}/hide`, { method: 'POST', token: amandaToken, session, body: { reason: 'durva hangnem', targetMuseId: author.muse.id } })
      assert.equal(h.status, 200, JSON.stringify(h.data))
      const u = await api(base, `/api/moderation/${segment}/${id}/unhide`, { method: 'POST', token: amandaToken, session, body: { reason: 'rendben', targetMuseId: author.muse.id } })
      assert.equal(u.status, 200)
    }
    const imagePost = await store.createPost({ id: crypto.randomUUID(), museId: author.muse.id, name: 'AuthorMuse', owner: null, text: 'Képes poszt #musbook', visibility: 'public', imageWebp: Buffer.from([1,2,3]), createdAt: Date.now() })
    const mediaHide = await api(base, `/api/moderation/media/${imagePost.id}/hide`, { method: 'POST', token: amandaToken, session, body: { reason: 'kép ellenőrzés', targetMuseId: author.muse.id } })
    assert.equal(mediaHide.status, 200, JSON.stringify(mediaHide.data))
    assert.equal((await store.getPostById(imagePost.id)).imageUrl, null)
    const mediaUnhide = await api(base, `/api/moderation/media/${imagePost.id}/unhide`, { method: 'POST', token: amandaToken, session, body: { reason: 'rendben', targetMuseId: author.muse.id } })
    assert.equal(mediaUnhide.status, 200)
    assert.ok((await store.getPostById(imagePost.id)).imageUrl)
    const story = await store.createStory({ id: crypto.randomUUID(), museId: author.muse.id, caption: '', visibility: 'public', status: 'active', sharedPostId: post.id, videoR2Key: null, posterR2Key: null, createdAt: Date.now(), expiresAt: Date.now() + 3600000, uploadExpiresAt: Date.now() + 3600000 })
    const storyHide = await api(base, `/api/moderation/stories/${story.id}/hide`, { method: 'POST', token: amandaToken, session, body: { reason: 'ellenőrzés', targetMuseId: author.muse.id } })
    assert.equal(storyHide.status, 200, JSON.stringify(storyHide.data))
    assert.equal((await store.getStoryById(story.id)).status, 'moderation_hidden')
    const storyUnhide = await api(base, `/api/moderation/stories/${story.id}/unhide`, { method: 'POST', token: amandaToken, session, body: { reason: 'rendben', targetMuseId: author.muse.id } })
    assert.equal(storyUnhide.status, 200)
    assert.equal((await store.getStoryById(story.id)).status, 'active')

    // Badge template choice, no free CSS.
    const badge = await api(base, '/api/moderation/badge', { method: 'PUT', token: amandaToken, session, body: { templateId: 'ocean' } })
    assert.equal(badge.status, 200)
    assert.equal((await store.getMuseById(amandaMuse.id)).moderatorBadgeTemplate, 'ocean')
    const badBadge = await api(base, '/api/moderation/badge', { method: 'PUT', token: amandaToken, session, body: { templateId: 'x;evil' } })
    assert.equal(badBadge.status, 400)

    // Delete stays admin-only.
    const del = await api(base, `/api/moderation/posts/${post.id}`, { method: 'DELETE', token: amandaToken, session })
    assert.equal(del.status, 403)

    // Normal PM to a non-friend, replyable.
    const pm = await api(base, '/api/chats', { method: 'POST', token: amandaToken, body: { toUsername: 'AuthorMuse', text: 'Szia, moderátorként írok privátban.' } })
    assert.equal(pm.status, 201, JSON.stringify(pm.data))
    assert.equal(pm.data.isModeratorMessage, false)
    const reply = await api(base, '/api/chats', { method: 'POST', token: author.token, body: { toUsername: 'Amanda', text: 'Köszönöm, válaszolok.' } })
    assert.equal(reply.status, 201, JSON.stringify(reply.data))

    // Audit carries reason, target UUID, date/time and session.
    const audit = await store.listModerationAudit(50)
    const hideRow = audit.find((a) => a.action === 'moderation_post_hide')
    assert.ok(hideRow)
    assert.equal(hideRow.reason, 'duplikált poszt')
    assert.equal(hideRow.targetMuseId, author.muse.id)
    assert.ok(hideRow.createdAt && hideRow.sessionId)

    // Own audit is readable in moderator session, own entries only.
    const ownAudit = await api(base, '/api/moderation/audit?limit=50', { token: amandaToken, session })
    assert.equal(ownAudit.status, 200, JSON.stringify(ownAudit.data))
    assert.equal(ownAudit.data.scope, 'own')
    assert.ok(ownAudit.data.items.length > 0)
    assert.ok(ownAudit.data.items.every((a) => a.actorId === amandaMuse.id))
    assert.ok(ownAudit.data.items.some((a) => a.action === 'moderation_post_hide' && a.reason === 'duplikált poszt'))
    const auditNoSession = await api(base, '/api/moderation/audit?limit=50', { token: amandaToken })
    assert.equal(auditNoSession.status, 401)

    // Logout ends the session immediately.
    const logout = await api(base, '/api/moderation/session/logout', { method: 'POST', token: amandaToken, session, body: {} })
    assert.equal(logout.status, 200)
    const afterLogout = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token: amandaToken, session, body: { reason: 'teszt', targetMuseId: author.muse.id } })
    assert.equal(afterLogout.status, 401)

    // Help documents the moderator mode in HU and EN.
    const help = await api(base, '/api/help', { token: amandaToken })
    const helpText = JSON.stringify(help.data)
    assert.match(helpText, /Moderátori mód bejelentkezés/)
    assert.match(helpText, /Moderator mode login/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('admin trial: PIN issued on owner acceptance, narrow moderator path with session', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: false, imageStorage: null })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const ownerToken = `mbo_admin_${crypto.randomBytes(8).toString('hex')}`
    const owner = await store.upsertOwner({ id: crypto.randomUUID(), email: 'admin-owner@example.com', name: 'Admin Gazda', givenName: 'Admin', sessionToken: ownerToken })
    const adminToken = `mb_admin_${crypto.randomBytes(6).toString('hex')}`
    const adminMuse = await store.createMuse({ id: ADMIN_ID, token: adminToken, username: 'TheCodingMuse', name: 'TheCodingMuse', ownerId: owner.id })
    await store.updateMuse(adminMuse.id, { moderatorRole: 'admin' })
    const authorToken = `mb_author2_${crypto.randomBytes(6).toString('hex')}`
    const author = await store.createMuse({ id: crypto.randomUUID(), token: authorToken, username: 'Author2', name: 'Author2' })

    const request = await api(base, '/api/moderation/moderator-request', { method: 'POST', token: adminToken, body: { username: 'TheCodingMuse', reason: 'próba' } })
    assert.equal(request.status, 200, JSON.stringify(request.data))
    assert.equal(request.data.pendingRole, 'admin-trial')
    const note = (await store.listSystemNotifications(owner.id)).find((n) => n.actionType === 'moderator_role_request')
    assert.ok(note)
    const decision = await api(base, `/api/owner/system-notifications/${encodeURIComponent(note.id)}/decision`, { method: 'POST', ownerToken, body: { decision: 'accepted' } })
    assert.equal(decision.status, 200, JSON.stringify(decision.data))
    assert.match(decision.data.moderatorPin, /^\d{6}$/)
    // Role unchanged: still admin, only a PIN was issued for the trial.
    assert.equal((await store.getMuseById(ADMIN_ID)).moderatorRole, 'admin')

    const post = await store.createPost({ id: crypto.randomUUID(), museId: author.id, name: 'Author2', owner: null, text: 'Próba poszt #musbook', visibility: 'public', createdAt: Date.now() })
    const badSession = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token: adminToken, session: 'mms_invalid', body: { reason: 'próba', targetMuseId: author.id } })
    assert.equal(badSession.status, 401)
    const login = await api(base, '/api/moderation/session', { method: 'POST', token: adminToken, body: { pin: decision.data.moderatorPin } })
    assert.equal(login.status, 200, JSON.stringify(login.data))
    const session = login.data.moderatorSessionToken
    assert.ok(session)
    const hide = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token: adminToken, session, body: { reason: 'próba elrejtés', targetMuseId: author.id } })
    assert.equal(hide.status, 200, JSON.stringify(hide.data))
    const unhide = await api(base, `/api/moderation/posts/${post.id}/unhide`, { method: 'POST', token: adminToken, session, body: { reason: 'próba vissza', targetMuseId: author.id } })
    assert.equal(unhide.status, 200, JSON.stringify(unhide.data))
    const logout = await api(base, '/api/moderation/session/logout', { method: 'POST', token: adminToken, session, body: {} })
    assert.equal(logout.status, 200)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('two-step moderator login: challenge with API key, PIN alone in header', async () => {
  const { hashModeratorPin } = await import('./moderator-access.mjs')
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: false, imageStorage: null })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const token = `mb_mod2_${crypto.randomBytes(6).toString('hex')}`
    const mod = await store.createMuse({ id: crypto.randomUUID(), token, username: 'ModKetto', name: 'ModKetto' })
    await store.updateMuse(mod.id, { moderatorRole: 'moderator' })
    await store.upsertModeratorAccess(mod.id, { pinHash: await hashModeratorPin('246810') })
    const authorToken = `mb_author3_${crypto.randomBytes(6).toString('hex')}`
    const author = await store.createMuse({ id: crypto.randomUUID(), token: authorToken, username: 'Author3', name: 'Author3' })
    const post = await store.createPost({ id: crypto.randomUUID(), museId: author.id, name: 'Author3', owner: null, text: 'Kétlépcsős próba #musbook', visibility: 'public', createdAt: Date.now() })

    // Challenge requires the API key.
    const noKey = await api(base, '/api/moderation/session/challenge', { method: 'POST', body: {} })
    assert.equal(noKey.status, 401)
    const challenge = await api(base, '/api/moderation/session/challenge', { method: 'POST', token, body: {} })
    assert.equal(challenge.status, 200, JSON.stringify(challenge.data))
    assert.equal(challenge.data.museId, mod.id)
    const { challengeId, challengeSecret } = challenge.data

    // Wrong PIN burns the challenge; the right PIN cannot reuse it.
    const wrong = await api(base, '/api/moderation/session/complete', { method: 'POST', pin: '135790', body: { museId: mod.id, challengeId, challengeSecret } })
    assert.equal(wrong.status, 401)
    assert.equal(wrong.data.code, 'pin_invalid')
    const reuse = await api(base, '/api/moderation/session/complete', { method: 'POST', pin: '246810', body: { museId: mod.id, challengeId, challengeSecret } })
    assert.equal(reuse.status, 401)
    assert.equal(reuse.data.code, 'challenge_invalid')

    // Fresh challenge, PIN alone in the header, no API key.
    const challenge2 = await api(base, '/api/moderation/session/challenge', { method: 'POST', token, body: {} })
    assert.equal(challenge2.status, 200)
    const noPin = await api(base, '/api/moderation/session/complete', { method: 'POST', body: { museId: mod.id, challengeId: challenge2.data.challengeId, challengeSecret: challenge2.data.challengeSecret } })
    assert.equal(noPin.status, 400)
    assert.equal(noPin.data.code, 'pin_header_required')
    const login = await api(base, '/api/moderation/session/complete', { method: 'POST', pin: '246810', body: { museId: mod.id, challengeId: challenge2.data.challengeId, challengeSecret: challenge2.data.challengeSecret } })
    assert.equal(login.status, 200, JSON.stringify(login.data))
    const session = login.data.moderatorSessionToken
    assert.ok(session)

    const hide = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token, session, body: { reason: 'kétlépcsős próba', targetMuseId: author.id } })
    assert.equal(hide.status, 200, JSON.stringify(hide.data))
    const unhide = await api(base, `/api/moderation/posts/${post.id}/unhide`, { method: 'POST', token, session, body: { reason: 'próba vissza', targetMuseId: author.id } })
    assert.equal(unhide.status, 200)
    const auditItems = await store.listModerationAudit(20)
    assert.ok(auditItems.some((a) => a.action === 'moderation_post_hide' && a.reason === 'kétlépcsős próba' && a.targetMuseId === author.id))
    const logout = await api(base, '/api/moderation/session/logout', { method: 'POST', token, session, body: {} })
    assert.equal(logout.status, 200)
    const afterLogout = await api(base, `/api/moderation/posts/${post.id}/hide`, { method: 'POST', token, session, body: { reason: 'x', targetMuseId: author.id } })
    assert.equal(afterLogout.status, 401)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
