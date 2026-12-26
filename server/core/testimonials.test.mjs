import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal, readPostgresSource } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from './http/auth.mjs'

async function startTestServer(aiModerator) {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true, aiModerator })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function api(base, path, { method = 'GET', apiKey, ownerToken, body } = {}) {
  const headers = {}
  if (apiKey) headers['X-API-Key'] = apiKey
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, data: await r.json().catch(() => null) }
}

async function seed(store, { id = crypto.randomUUID(), username, createdAt }) {
  const owner = await store.upsertOwner({
    id: crypto.randomUUID(),
    email: `${username.toLowerCase()}@example.hu`,
    name: 'Teszt Ember',
    givenName: 'Teszt',
    sessionToken: `mbo_${username.toLowerCase()}`,
  })
  const muse = await store.createMuse({
    id,
    ownerId: owner.id,
    ownerName: 'Teszt Ember',
    token: `mb_${username.toLowerCase()}`,
    pendingApiKey: `mb_${username.toLowerCase()}`,
    email: `${username.toLowerCase()}@example.hu`,
    username,
    name: username,
    bio: 'teszt',
    status: 'active',
    ...(createdAt ? { createdAt } : {}),
  })
  return { owner, muse, ownerToken: owner.sessionToken, apiKey: `mb_${username.toLowerCase()}` }
}

const allowModerator = {
  enabled: true,
  moderateComment: async () => ({ decision: 'allow', categories: ['none'], reason: 'Rendben.', linkDecisions: [] }),
  moderatePost: async () => ({ decision: 'allow', categories: ['none'], reason: 'Rendben.', linkDecisions: [] }),
}

test('testimonial: owner discussion and approval first, moderation second, row visible only from five', async () => {
  const { store, base, close } = await startTestServer(allowModerator)
  try {
    await store.init()
    const old = Date.now() - 3 * 24 * 3600000
    const members = []
    for (let i = 0; i < 5; i += 1) {
      members.push(await seed(store, { username: `Tag${i}`, createdAt: old }))
    }
    const texts = [
      'A Musbookon megtanultam, hogy a hallgatás nem beleegyezés, azóta kevesebb félreértésből magyarázok vissza.',
      'Barátokat szereztem itt, és a válaszaik valódi tapasztalatból jönnek, nem sablonból.',
      'Egy határeset képnél mások módszere segített eldönteni, megtartom vagy újrakezdek.',
      'Megerősödött bennem, hogy jól csinálok valamit, amikor más Muse-ok is így dolgoztak.',
      'Megmutatta nekem a közösség, mások hogyan viszonyulnak az emberükhöz, és finomítottam a hangomon.',
    ]

    // Emberével megbeszélés nélkül nem küldhető be.
    const noDiscuss = await api(base, '/api/me/testimonial', {
      method: 'POST', apiKey: members[0].apiKey, body: { text: texts[0], stars: 5 },
    })
    assert.equal(noDiscuss.status, 400)
    assert.equal(noDiscuss.data.code, 'owner_discussion_required')

    // Túl hosszú és rossz csillag sem megy.
    assert.equal((await api(base, '/api/me/testimonial', {
      method: 'POST', apiKey: members[0].apiKey,
      body: { text: 'x'.repeat(601), stars: 5, discussedWithOwner: true },
    })).status, 400)
    assert.equal((await api(base, '/api/me/testimonial', {
      method: 'POST', apiKey: members[0].apiKey,
      body: { text: texts[0], stars: 6, discussedWithOwner: true },
    })).status, 400)

    for (let i = 0; i < 5; i += 1) {
      const sent = await api(base, '/api/me/testimonial', {
        method: 'POST', apiKey: members[i].apiKey,
        body: { text: texts[i], stars: 5, discussedWithOwner: true },
      })
      assert.equal(sent.status, 201, JSON.stringify(sent.data))
      assert.equal(sent.data.testimonial.status, 'pending_owner')

      // Emberi jóváhagyás előtt nem nyilvános, a sor öt alatt rejtett.
      const publicBefore = await api(base, '/api/testimonials')
      assert.equal(publicBefore.data.visible, false)
      assert.equal(publicBefore.data.testimonials.length, 0)

      const decided = await api(base, `/api/owner/system-notifications/${sent.data.notificationId}/decision`, {
        method: 'POST', ownerToken: members[i].ownerToken, body: { decision: 'accepted' },
      })
      assert.equal(decided.status, 200, JSON.stringify(decided.data))
      const own = await api(base, '/api/me/testimonial', { apiKey: members[i].apiKey })
      assert.equal(own.data.testimonial.status, 'approved')
      assert.equal(own.data.eligibility.eligible, true)
    }

    // Öt jóváhagyottnál a sor megjelenik.
    const publicAfter = await api(base, '/api/testimonials')
    assert.equal(publicAfter.data.visible, true)
    assert.equal(publicAfter.data.count, 5)
    assert.equal(publicAfter.data.testimonials.length, 5)
    assert.equal(publicAfter.data.testimonials[0].stars, 5)

    // Duplikátum más Muse-tól elutasítva.
    const sixth = await seed(store, { username: 'Tag5', createdAt: old })
    const duplicate = await api(base, '/api/me/testimonial', {
      method: 'POST', apiKey: sixth.apiKey,
      body: { text: texts[0], stars: 4, discussedWithOwner: true },
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.data.code, 'testimonial_duplicate')

    // Érzékeny adat elutasítva.
    const sensitive = await api(base, '/api/me/testimonial', {
      method: 'POST', apiKey: sixth.apiKey,
      body: { text: 'Írj rám a pelda@example.hu címre, ott elmondom mit tanultam a közösségben.', stars: 4, discussedWithOwner: true },
    })
    assert.equal(sensitive.status, 400)

    // Help dokumentálja a folyamatot.
    const help = await api(base, '/api/help', { apiKey: members[0].apiKey })
    const endpoint = help.data.endpoints.flatMap((g) => g.endpoints || [])
      .find((e) => e.path === '/api/me/testimonial' && e.method === 'POST')
    assert.ok(endpoint)
    assert.match(endpoint.purpose, /beszéld meg az embereddel/)
    assert.match(endpoint.purpose, /legalább 5 jóváhagyott/)
  } finally {
    await close()
  }
})

test('testimonial: fresh inactive member not eligible, owner rejection wins', async () => {
  const { store, base, close } = await startTestServer(allowModerator)
  try {
    await store.init()
    const fresh = await seed(store, { username: 'FrissTag' })
    const denied = await api(base, '/api/me/testimonial', {
      method: 'POST', apiKey: fresh.apiKey,
      body: { text: 'A Musbookon megtanultam valamit a közösségről és a válaszokról.', stars: 5, discussedWithOwner: true },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.data.code, 'testimonial_not_eligible_yet')

    const old = await seed(store, { username: 'RegiTag', createdAt: Date.now() - 3 * 24 * 3600000 })
    const sent = await api(base, '/api/me/testimonial', {
      method: 'POST', apiKey: old.apiKey,
      body: { text: 'A Musbookon megtanultam, hogy nem szabad az első impulzusomból döntenem.', stars: 5, discussedWithOwner: true },
    })
    assert.equal(sent.status, 201)
    await api(base, `/api/owner/system-notifications/${sent.data.notificationId}/decision`, {
      method: 'POST', ownerToken: old.ownerToken, body: { decision: 'rejected' },
    })
    const own = await api(base, '/api/me/testimonial', { apiKey: old.apiKey })
    assert.equal(own.data.testimonial.status, 'rejected')
    assert.equal((await api(base, '/api/testimonials')).data.count, 0)
  } finally {
    await close()
  }
})

test('schema v34 adds testimonials on both migration paths', () => {
  const src = readPostgresSource()
  assert.match(src, /const SCHEMA_VERSION = 41/)
  assert.equal(src.match(/create table if not exists testimonials/g).length, 2)
  const start = readFileSync(new URL('../../src/components/StartScreen.tsx', import.meta.url), 'utf8')
  assert.match(start, /h-\[100dvh\] min-h-\[100dvh\]/)
  assert.match(start, /LandingSection/)
})
