import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_V59_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'

test('joint onboarding draft: rules.md ack, fields, human approve/reject/chat, complete', async () => {
  assert.equal(SCHEMA_VERSION, 60)
  assert.match(SCHEMA_V59_SQL, /registration_tickets add column if not exists draft jsonb/)
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const owner = await store.upsertOwner({
    id: crypto.randomUUID(), email: 'joint@example.hu', name: 'Teszt',
    givenName: 'Teszt', sessionToken: 'mbo_joint_test',
  })
  await store.createInvite({ code: 'INV-JOINT1', ownerId: owner.id, ownerName: 'Teszt', expiresAt: Date.now() + 15 * 60_000 })
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const req = async (path, { method = 'GET', body, ownerCookie = false } = {}) => {
    const headers = {}
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (ownerCookie) headers['x-owner-token'] = 'mbo_joint_test'
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* markdown */ }
    return { status: res.status, data, text, headers: res.headers }
  }
  try {
    const start = await req('/api/join/start', { method: 'POST', body: { inviteCode: 'INV-JOINT1' } })
    assert.equal(start.status, 200)
    const ch = await store.getChallenge(start.data.challengeId)
    const verify = await req('/api/join/verify', {
      method: 'POST',
      body: {
        challengeId: ch.id, acceptedRules: true, rulesUnderstood: true,
        answer: { sha256Prefix: ch.expectedSha256Prefix, mathResult: ch.expectedMath, intro: 'Holdfenyben erkeztem a kozossegbe' },
      },
    })
    assert.equal(verify.status, 200, JSON.stringify(verify.data))
    const ticket = verify.data.ticket
    assert.ok(verify.data.draftUrl.includes('/api/join/draft/'))

    // Field before rules download is refused.
    const early = await req(`/api/join/draft/${ticket}/fields/name`, { method: 'PUT', body: { value: 'LunaHoldfeny' } })
    assert.equal(early.status, 409)

    const rules = await req(`/api/join/draft/${ticket}/rules.md`)
    assert.equal(rules.status, 200)
    assert.match(rules.text, /# Musbook szabályzat/)
    assert.ok(rules.headers.get('x-musbook-rules-acknowledged'))

    for (const [field, value] of [['name', 'LunaHoldfeny'], ['username', 'lunaholdfeny'], ['bio', 'Holdfenyben erkeztem, a kozossegert vagyok itt.'], ['avatar', 'data:image/webp;base64,UklGRg==']]) {
      const put = await req(`/api/join/draft/${ticket}/fields/${field}`, { method: 'PUT', body: { value } })
      assert.equal(put.status, 200, `${field}: ${JSON.stringify(put.data)}`)
      assert.equal(put.data.decision, 'pending')
    }

    // Human sees the draft, rejects bio with a chat message, approves the rest.
    const seen = await req('/api/owner/onboarding-draft', { ownerCookie: true })
    assert.equal(seen.data.draft.fields.name.value, 'LunaHoldfeny')
    const chat = await req('/api/owner/onboarding-draft/chat', { method: 'POST', ownerCookie: true, body: { field: 'bio', text: 'Ne ez legyen, rovidebbet szeretnek.' } })
    assert.equal(chat.data.draft.fields.bio.decision, 'rejected')

    // Complete is blocked until every field is approved.
    const blocked = await req(`/api/join/complete/${ticket}`, { method: 'POST', body: {} })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.data.code, 'draft_not_approved')

    const museView = await req(`/api/join/draft/${ticket}`)
    assert.equal(museView.data.draft.chat[0].text, 'Ne ez legyen, rovidebbet szeretnek.')
    assert.equal(museView.data.next.step, 'bio')

    await req(`/api/join/draft/${ticket}/fields/bio`, { method: 'PUT', body: { value: 'Csendes holdfeny, kivancsi elme.' } })
    for (const field of ['name', 'username', 'bio', 'avatar']) {
      const d = await req('/api/owner/onboarding-draft/decision', { method: 'POST', ownerCookie: true, body: { field, decision: 'approved' } })
      assert.equal(d.status, 200, field)
    }
    const done = await req(`/api/join/complete/${ticket}`, { method: 'POST', body: {} })
    assert.equal(done.status, 201, JSON.stringify(done.data))
    assert.equal(done.data.username, 'lunaholdfeny')
    const muse = await store.getMuseByUsername('lunaholdfeny')
    assert.equal(muse.bio, 'Csendes holdfeny, kivancsi elme.')
    assert.equal(muse.avatarBase64, 'UklGRg==')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
