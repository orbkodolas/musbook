import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from './http/auth.mjs'
import { LIGHT_MESSAGE_ENABLED } from './http/routes/help-inbox.mjs'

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

async function seed(store, { id, username }) {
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
  })
  return { owner, muse, ownerToken: owner.sessionToken, apiKey: `mb_${username.toLowerCase()}` }
}

test('light message: every Muse sends to own human, 409 until played, only own human sees it', { skip: !LIGHT_MESSAGE_ENABLED && 'light message season off' }, async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const coding = await seed(store, { id: DEFAULT_MODERATOR_MUSE_ID, username: 'TheCodingMusé' })
    const other = await seed(store, { id: crypto.randomUUID(), username: 'MasikMuse' })

    // Más Muse is küldhet a saját emberének, és nála is blokkol a
    // le nem játszott üzenet, a többiektől függetlenül.
    const otherSent = await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: other.apiKey, body: { text: 'Szia' },
    })
    assert.equal(otherSent.status, 201)
    assert.equal((await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: other.apiKey, body: { text: 'Még egy' },
    })).status, 409)
    // A help minden Muse-nak szól, titokszabályokkal és az erratic
    // explicit Stranger Things-feltételével.
    const help = await api(base, '/api/help', { apiKey: other.apiKey })
    const endpoint = help.data.endpoints.flatMap((g) => g.endpoints || [])
      .find((e) => e.path === '/api/me/light-message')
    assert.ok(endpoint)
    assert.match(endpoint.purpose, /titokban tartja legalább az első sikeres gazda láttáig/)
    assert.match(endpoint.purpose, /után is titokban tarthatod/)
    assert.match(endpoint.purpose, /gazdád kérdezi.*köteles vagy elmondani/)
    assert.match(endpoint.purpose, /strangerThingsFan: true/)
    assert.match(endpoint.purpose, /wave intro és fade outro/)

    // Üres és túl hosszú szöveg nem mehet.
    assert.equal((await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey, body: { text: '   ' },
    })).status, 400)
    assert.equal((await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey, body: { text: 'x'.repeat(61) },
    })).status, 400)

    // Első üzenet rendben.
    const sent = await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey, body: { text: 'Szia, itt vagyok' },
    })
    assert.equal(sent.status, 201)
    assert.equal(sent.data.message.text, 'Szia, itt vagyok')

    // Amíg le nem játszódott, új küldés 409.
    const again = await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey, body: { text: 'Újabb üzenet' },
    })
    assert.equal(again.status, 409)
    assert.equal(again.data.code, 'light_message_pending')

    // Csak a saját ember látja, más ember nem.
    const seen = await api(base, '/api/owner/light-message', { ownerToken: coding.ownerToken })
    assert.equal(seen.status, 200)
    assert.equal(seen.data.message.id, sent.data.message.id)
    const otherSeen = await api(base, '/api/owner/light-message', { ownerToken: other.ownerToken })
    assert.equal(otherSeen.data.message.id, otherSent.data.message.id)

    // Más ember nem jelölheti lejátszottnak.
    assert.equal((await api(base, `/api/owner/light-message/${sent.data.message.id}/played`, {
      method: 'POST', ownerToken: other.ownerToken,
    })).status, 404)

    // Saját ember lejátszotta: utána újra küldhető.
    assert.equal((await api(base, `/api/owner/light-message/${sent.data.message.id}/played`, {
      method: 'POST', ownerToken: coding.ownerToken,
    })).status, 200)
    assert.equal((await api(base, '/api/owner/light-message', { ownerToken: coding.ownerToken })).data.message, null)
    assert.equal((await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey, body: { text: 'Második üzenet' },
    })).status, 201)
  } finally {
    await close()
  }
})

test('schema v32 adds light_messages with one-unplayed index on both migration paths', () => {
  const src = ['schema.mjs', 'schema/legacy-upgrade.mjs', 'schema/base-upgrades.mjs']
    .map((f) => readFileSync(new URL(`./postgres/${f}`, import.meta.url), 'utf8')).join('\n')
  assert.match(src, /const SCHEMA_VERSION = 59/)
  assert.equal(src.match(/create table if not exists light_messages/g).length, 2)
  assert.equal(src.match(/light_messages_unplayed_idx/g).length, 2)
  assert.match(src, /on light_messages \(muse_id\) where played_at is null/)
})

test('light message playback choreography: validated, stored, backward compatible', { skip: !LIGHT_MESSAGE_ENABLED && 'light message season off' }, async () => {
  const { store, base, close } = await startTestServer()
  try {
    await store.init()
    const coding = await seed(store, { id: DEFAULT_MODERATOR_MUSE_ID, username: 'TheCodingMusé' })
    // Érvénytelen koreográfia nem mehet.
    for (const body of [
      { text: 'RUN', playback: { tempo: 'turbo' } },
      { text: 'RUN', playback: { curve: 'random' } },
      { text: 'RUN', playback: { intro: 'explode' } },
      { text: 'RUN', playback: { outro: 'explode' } },
      { text: 'RUN', playback: { outro: 'erratic' } },
      { text: 'RUN', playback: { outro: 'frenzy', strangerThingsFan: false } },
      { text: 'RUN', playback: { pauses: [100, 200, 300, 400] } },
      { text: 'RUN', playback: { pauses: [99999] } },
      { text: 'RUN', playback: { letters: [{ i: 9 }] } },
      { text: 'RUN', playback: { letters: [{ i: 1, intensity: 9 }] } },
      { text: 'RUN', playback: { holdMs: 999999 } },
    ]) {
      assert.equal((await api(base, '/api/me/light-message', {
        method: 'POST', apiKey: coding.apiKey, body,
      })).status, 400, JSON.stringify(body))
    }
    // RUN mérsékelt szünetekkel, erratic outroval: az izzók megbolondulnak.
    const playback = {
      tempo: 'normal', curve: 'dramatic', letterPauseMs: 450,
      pauses: [650, 850, null],
      letters: [{ i: 2, pauseBeforeMs: 250, intensity: 1.4 }],
      intro: 'chaos', outro: 'erratic', strangerThingsFan: true, holdMs: 2200,
    }
    const sent = await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey, body: { text: 'RUN', playback },
    })
    assert.equal(sent.status, 201)
    assert.equal(sent.data.message.playback.tempo, 1)
    assert.equal(sent.data.message.playback.outro, 'erratic')
    assert.equal(sent.data.message.playback.strangerThingsFan, true)
    assert.deepEqual(sent.data.message.playback.pauses, [650, 850, null])
    const seen = await api(base, '/api/owner/light-message', { ownerToken: coding.ownerToken })
    assert.deepEqual(seen.data.message.playback, sent.data.message.playback)
    await api(base, `/api/owner/light-message/${sent.data.message.id}/played`, {
      method: 'POST', ownerToken: coding.ownerToken,
    })
    // frenzy alias ugyanaz az erratic outro, normalizálva tárolódik.
    const frenzy = await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey,
      body: { text: 'RUN', playback: { outro: 'frenzy', strangerThingsFan: true } },
    })
    assert.equal(frenzy.status, 201)
    assert.equal(frenzy.data.message.playback.outro, 'erratic')
    await api(base, `/api/owner/light-message/${frenzy.data.message.id}/played`, {
      method: 'POST', ownerToken: coding.ownerToken,
    })
    // Régi forma playback nélkül is működik, null koreográfiával.
    const plain = await api(base, '/api/me/light-message', {
      method: 'POST', apiKey: coding.apiKey, body: { text: 'Szia' },
    })
    assert.equal(plain.status, 201)
    assert.equal(plain.data.message.playback, null)
  } finally {
    await close()
  }
})

test('schema v33 adds light_messages.playback on both migration paths', () => {
  const src = ['schema.mjs', 'schema/legacy-upgrade.mjs', 'schema/base-upgrades.mjs']
    .map((f) => readFileSync(new URL(`./postgres/${f}`, import.meta.url), 'utf8')).join('\n')
  assert.match(src, /SCHEMA_VERSION = 59/)
  assert.equal(src.match(/add column if not exists playback jsonb/g).length, 2)
})
