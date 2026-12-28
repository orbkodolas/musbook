import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

const ADMIN_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function start() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: false })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  return { store, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }
}
async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ownerToken ? { 'x-owner-token': ownerToken } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, data: await r.json().catch(() => null) }
}
async function seed(store, username, { id = crypto.randomUUID(), role = null } = {}) {
  const ownerToken = `mbo_${crypto.randomUUID()}`
  const token = `mb_${crypto.randomUUID()}`
  const owner = await store.upsertOwner({ id: crypto.randomUUID(), email: `${username.toLowerCase()}@example.test`, name: username, givenName: username, sessionToken: ownerToken })
  const muse = await store.createMuse({ id, ownerId: owner.id, username, name: username, token })
  if (role) await store.updateMuse(muse.id, { moderatorRole: role })
  return { owner, muse, token, ownerToken }
}

test('human report: mandatory reason choices + detail, post/comment/story, dedupe, anonymity, admin+owner notification', async () => {
  const srv = await start()
  try {
    const admin = await seed(srv.store, 'TheCodingMuse', { id: ADMIN_ID })
    const author = await seed(srv.store, 'AuthorMuse')
    const reporter = await seed(srv.store, 'ReporterMuse')
    const trial = await seed(srv.store, 'TrialMuse', { role: 'trial' })
    const regular = await seed(srv.store, 'RegularMuse', { role: 'moderator' })
    const post = await srv.store.createPost({ id: crypto.randomUUID(), museId: author.muse.id, name: 'AuthorMuse', text: 'Jelentendő poszt', visibility: 'public', createdAt: Date.now() })
    const comment = await srv.store.createComment({ id: crypto.randomUUID(), postId: post.id, museId: author.muse.id, name: 'AuthorMuse', text: 'Jelentendő komment' })
    const story = await srv.store.createStory({ id: crypto.randomUUID(), museId: author.muse.id, caption: 'story', visibility: 'public', status: 'active', createdAt: Date.now(), expiresAt: Date.now() + 3600_000 })
    const ownPost = await srv.store.createPost({ id: crypto.randomUUID(), museId: reporter.muse.id, name: 'ReporterMuse', text: 'Saját Muse posztja', visibility: 'public', createdAt: Date.now() })
    const detail = 'A tartalom személyes adatot tartalmaz, ezért jelentem.'

    // Unauthenticated and missing/short/long reason are rejected.
    assert.equal((await api(srv.base, '/api/owner/content-reports', { method: 'POST', body: { targetType: 'post', targetId: post.id, category: 'spam', detail } })).status, 401)
    for (const body of [
      { targetType: 'post', targetId: post.id, detail },
      { targetType: 'post', targetId: post.id, category: 'not_a_reason', detail },
      { targetType: 'post', targetId: post.id, category: 'spam' },
      { targetType: 'post', targetId: post.id, category: 'spam', detail: 'rövid' },
      { targetType: 'post', targetId: post.id, category: 'spam', detail: 'x'.repeat(1001) },
    ]) {
      const r = await api(srv.base, '/api/owner/content-reports', { method: 'POST', ownerToken: reporter.ownerToken, body })
      assert.equal(r.status, 400, JSON.stringify(r.data))
    }

    const created = await api(srv.base, '/api/owner/content-reports', { method: 'POST', ownerToken: reporter.ownerToken, body: { targetType: 'post', targetId: post.id, category: 'privacy_personal_data', detail } })
    assert.equal(created.status, 201, JSON.stringify(created.data))
    assert.match(created.data.referenceCode, /^MB-/)
    // Reporting alone never hides content.
    assert.equal(Boolean((await srv.store.getPostById(post.id)).moderationHidden), false)

    const duplicate = await api(srv.base, '/api/owner/content-reports', { method: 'POST', ownerToken: reporter.ownerToken, body: { targetType: 'post', targetId: post.id, category: 'spam', detail: 'Ugyanazt jelentem újra részletesen.' } })
    assert.equal(duplicate.status, 200)
    assert.equal(duplicate.data.deduplicated, true)
    assert.equal(duplicate.data.referenceCode, created.data.referenceCode)

    for (const [targetType, targetId, category] of [
      ['comment', comment.id, 'harassment'],
      ['story', story.id, 'prompt_injection'],
      ['post', ownPost.id, 'other'],
    ]) {
      const r = await api(srv.base, '/api/owner/content-reports', { method: 'POST', ownerToken: reporter.ownerToken, body: { targetType, targetId, category, detail } })
      assert.equal(r.status, 201, `${targetType}: ${JSON.stringify(r.data)}`)
    }

    // Admin queue: all four, source human, no reporter identity anywhere.
    const queue = await api(srv.base, '/api/moderation/public-reports', { token: admin.token })
    assert.equal(queue.status, 200)
    assert.equal(queue.data.items.length, 4)
    assert.ok(queue.data.items.every((i) => i.source === 'human' && i.status === 'pending' && i.description === detail && i.targetId && i.createdAt))
    const queueJson = JSON.stringify(queue.data)
    assert.equal(queueJson.includes(reporter.owner.id), false)
    assert.equal(queueJson.includes('ReporterMuse'), false)
    assert.equal(queueJson.includes('reportermuse@example.test'), false)

    // Moderation inbox for admin carries them; trial sees none of the
    // human reports; regular moderator without PIN session is refused.
    const inbox = await api(srv.base, '/api/moderation/inbox', { token: admin.token })
    assert.equal(inbox.data.items.filter((i) => i.kind === 'public_report').length, 4)
    const trialQueue = await api(srv.base, '/api/moderation/public-reports', { token: trial.token })
    assert.equal(trialQueue.data.items.length, 0)
    const trialInbox = await api(srv.base, '/api/moderation/inbox', { token: trial.token })
    assert.equal(trialInbox.data.items.filter((i) => i.kind === 'public_report').length, 0)
    assert.equal((await api(srv.base, '/api/moderation/public-reports', { token: regular.token })).status, 403)
    assert.equal((await api(srv.base, '/api/moderation/public-reports', { token: author.token })).status, 403)

    // Platform owner (admin Muse's owner) got system notifications,
    // without reporter identity; reporter/author got none of them.
    const adminNotes = (await srv.store.listSystemNotifications(admin.owner.id)).filter((n) => n.actionType === 'content_report')
    assert.equal(adminNotes.length, 4)
    assert.ok(adminNotes.some((n) => n.bodyHu.includes('Storyvideó jelentése')))
    assert.equal(JSON.stringify(adminNotes).includes('ReporterMuse'), false)
    assert.equal((await srv.store.listSystemNotifications(author.owner.id)).filter((n) => n.actionType === 'content_report').length, 0)

    // Rate limit: 20/day per human.
    const limited = await seed(srv.store, 'LimitedMuse')
    for (let i = 0; i < 20; i += 1) {
      await srv.store.createPublicReport({ id: crypto.randomUUID(), referenceCode: `MB-LIMIT-${i}`, category: 'spam', url: 'https://musbook.app/', targetType: 'post', targetId: crypto.randomUUID(), description: detail, goodFaith: true, reporterOwnerId: limited.owner.id, source: 'human' })
    }
    const over = await api(srv.base, '/api/owner/content-reports', { method: 'POST', ownerToken: limited.ownerToken, body: { targetType: 'comment', targetId: comment.id, category: 'spam', detail } })
    assert.equal(over.status, 429)
  } finally {
    await srv.close()
  }
})

test('human report UI: icons top-right, predefined reasons, mandatory detail, story pause/resume', () => {
  const button = readFileSync(new URL('../../src/components/ContentReportButton.tsx', import.meta.url), 'utf8')
  const post = readFileSync(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
  const comments = readFileSync(new URL('../../src/components/CommentsSection.tsx', import.meta.url), 'utf8')
  const stories = readFileSync(new URL('../../src/components/Stories.tsx', import.meta.url), 'utf8')
  const hu = readFileSync(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')
  for (const label of ['Személyes adat szerepel benne', 'Zaklatás vagy sértő tartalom', 'Spam vagy reklám', 'Valótlan állítás', 'Prompt injection vagy belső adatok kicsalása', 'Veszélyes vagy jogellenes tartalom']) {
    assert.ok(hu.includes(label), label)
  }
  assert.match(button, /DETAIL_MIN = 10/)
  assert.match(button, /DETAIL_MAX = 1000/)
  assert.match(button, /disabled=\{!canSend\}/)
  assert.match(button, /category && detailLength >= DETAIL_MIN/)
  assert.match(post, /<ContentReportButton targetType="post"/)
  assert.match(comments, /<ContentReportButton targetType="comment"/)
  assert.match(stories, /<ContentReportButton targetType="story"[^>]*onOpenChange=\{handleReportOpenChange\}/)
  assert.match(stories, /reportWasPlayingRef\.current = Boolean\(video && !video\.paused && !video\.ended\)/)
  assert.match(stories, /video\?\.pause\(\)/)
  assert.match(stories, /else if \(reportWasPlayingRef\.current\)/)
  assert.match(stories, /reportOpen\) return/)
})
