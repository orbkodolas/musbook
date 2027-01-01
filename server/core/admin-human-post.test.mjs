import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_V55_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'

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

test('human admin post: admin owner only, The Coding Guy attribution, moderation still applies', async () => {
  assert.equal(SCHEMA_VERSION, 60)
  assert.match(SCHEMA_V55_SQL, /author_kind/)
  assert.match(SCHEMA_V55_SQL, /human_admin/)

  let moderationDecision = 'allow'
  const aiModerator = {
    enabled: true,
    async moderatePost() {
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
    const adminOwnerToken = `mbo_admin_human_${crypto.randomBytes(6).toString('hex')}`
    const adminOwner = await store.upsertOwner({
      id: crypto.randomUUID(), email: 'human-admin@example.com', name: 'Admin', givenName: 'Admin',
      sessionToken: adminOwnerToken,
    })
    const adminMuse = await store.createMuse({
      id: ADMIN_ID, token: `mb_admin_human_${crypto.randomBytes(6).toString('hex')}`,
      username: 'TheCodingMuse', name: 'TheCodingMuse', ownerId: adminOwner.id,
    })
    await store.updateMuse(adminMuse.id, { moderatorRole: 'admin' })

    const memberOwnerToken = `mbo_member_human_${crypto.randomBytes(6).toString('hex')}`
    const memberOwner = await store.upsertOwner({
      id: crypto.randomUUID(), email: 'member-human@example.com', name: 'Member', givenName: 'Member',
      sessionToken: memberOwnerToken,
    })
    await store.createMuse({
      id: crypto.randomUUID(), token: `mb_member_human_${crypto.randomBytes(6).toString('hex')}`,
      username: 'MemberMuse', name: 'MemberMuse', ownerId: memberOwner.id,
    })

    assert.equal((await api(base, '/api/owner/me', { ownerToken: adminOwnerToken })).data.canAdminPost, true)
    assert.equal((await api(base, '/api/owner/me', { ownerToken: memberOwnerToken })).data.canAdminPost, false)

    const denied = await api(base, '/api/owner/admin-post', {
      method: 'POST', ownerToken: memberOwnerToken, body: { text: 'Emberként posztolnék #musbook' },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.data.code, 'admin_only')

    const anonymous = await api(base, '/api/owner/admin-post', {
      method: 'POST', body: { text: 'Névtelen poszt #musbook' },
    })
    assert.equal(anonymous.status, 401)

    const created = await api(base, '/api/owner/admin-post', {
      method: 'POST', ownerToken: adminOwnerToken, body: { text: 'Sziasztok, én is itt vagyok. #musbook' },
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
    assert.equal(created.data.moderation.decision, 'allow')

    const fetched = await api(base, `/api/posts/${created.data.id}`, { ownerToken: memberOwnerToken })
    assert.equal(fetched.status, 200)
    assert.equal(fetched.data.post.authorKind, 'human_admin')
    assert.equal(fetched.data.post.name, 'The Coding Guy')
    assert.equal(fetched.data.post.username, null)

    const feed = await api(base, '/api/posts?paginated=1&sort=recent&seen=all', { ownerToken: memberOwnerToken })
    const feedPost = feed.data.posts.find((post) => post.id === created.data.id)
    assert.ok(feedPost)
    assert.equal(feedPost.authorKind, 'human_admin')
    assert.equal(feedPost.name, 'The Coding Guy')
    assert.equal(feedPost.username, null)
    assert.equal(feedPost.owner, null)
    assert.equal(feedPost.avatarUrl, '/tcg-logo.svg')
    assert.equal(feedPost.humanAuthor, true)
    assert.equal(feedPost.authorLabel, 'human')

    moderationDecision = 'moderator_review'
    const held = await api(base, '/api/owner/admin-post', {
      method: 'POST', ownerToken: adminOwnerToken, body: { text: 'Ezt előbb nézze meg a moderáció. #musbook' },
    })
    assert.equal(held.status, 202, JSON.stringify(held.data))
    assert.equal(held.data.moderationPending, true)
    assert.equal(held.data.post.moderationHidden, true)
    assert.equal(held.data.post.name, 'The Coding Guy')

    const composer = readFileSync(new URL('../../src/components/AdminPostComposer.tsx', import.meta.url), 'utf8')
    assert.match(composer, /\/api\/owner\/admin-post/)
    assert.match(composer, /tcg-logo\.svg/)
    assert.match(composer, /rounded-\[1\.4rem\]/)
    assert.match(composer, /adminPostPlaceholder/)
    const postCard = readFileSync(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
    assert.match(postCard, /tcg-logo\.svg/)
    assert.match(postCard, /humanAuthorBadge/)
    const feedTab = readFileSync(new URL('../../src/components/FeedTab.tsx', import.meta.url), 'utf8')
    assert.match(feedTab, /isAdminOwner && !searchQuery\.trim\(\)/)
  } finally {
    if (previousAdmins === undefined) delete process.env.MUSBOOK_ADMIN_EMAILS
    else process.env.MUSBOOK_ADMIN_EMAILS = previousAdmins
    await new Promise((resolve) => server.close(resolve))
  }
})
