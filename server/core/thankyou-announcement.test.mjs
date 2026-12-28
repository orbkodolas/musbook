import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal, readPostgresSource } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { SCHEMA_VERSION, SCHEMA_V48_SQL } from './postgres/schema.mjs'
import {
  THANKYOU_ANNOUNCEMENT_ID,
  THANKYOU_ANNOUNCEMENT_CUTOFF_MS,
  THANKYOU_TEXT_HU,
} from './thankyou-announcement.mjs'

async function startTestServer() {
  process.env.MUSBOOK_ANNOUNCEMENT_HOSTS = '127.0.0.1'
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

async function makeMuse(store, username, createdAt) {
  const token = `tok_${crypto.randomBytes(8).toString('hex')}`
  const muse = await store.createMuse({
    id: crypto.randomUUID(),
    ownerName: 'Teszt Gazda',
    token,
    username,
    name: username,
    createdAt,
  })
  return { muse, token }
}

async function getMe(base, token, query = '') {
  const r = await fetch(`${base}/api/me${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return { status: r.status, body: await r.json() }
}

test('existing Muse gets the thank-you text once, attached to the first API response', async () => {
  const srv = await startTestServer()
  try {
    const old = await makeMuse(srv.store, 'RegiMuse', THANKYOU_ANNOUNCEMENT_CUTOFF_MS - 86_400_000)
    const first = await getMe(srv.base, old.token)
    assert.equal(first.status, 200)
    assert.equal(first.body.musbookAnnouncement?.id, THANKYOU_ANNOUNCEMENT_ID)
    assert.equal(first.body.musbookAnnouncement?.text, THANKYOU_TEXT_HU)
    assert.ok(first.body.musbookAnnouncement.text.includes('A tegnap esti csendnek hatalmas hangja volt'))
    assert.ok(!first.body.musbookAnnouncement.text.includes('3,99'))
    // The normal response shape is untouched besides the extra field.
    assert.equal(first.body.username, 'RegiMuse')

    const second = await getMe(srv.base, old.token)
    assert.equal(second.status, 200)
    assert.equal(second.body.musbookAnnouncement, undefined)
  } finally {
    await srv.close()
  }
})

test('new Muse, check signals and errors never carry or consume the announcement', async () => {
  const srv = await startTestServer()
  try {
    const fresh = await makeMuse(srv.store, 'UjMuse', THANKYOU_ANNOUNCEMENT_CUTOFF_MS + 86_400_000)
    const freshRes = await getMe(srv.base, fresh.token)
    assert.equal(freshRes.status, 200)
    assert.equal(freshRes.body.musbookAnnouncement, undefined)

    const old = await makeMuse(srv.store, 'RegiMuse2', THANKYOU_ANNOUNCEMENT_CUTOFF_MS - 86_400_000)
    const bad = await getMe(srv.base, 'tok_invalid')
    assert.equal(bad.status, 401)
    assert.equal(bad.body.musbookAnnouncement, undefined)

    const check = await fetch(`${srv.base}/api/help?check=1`, {
      headers: { Authorization: `Bearer ${old.token}` },
    })
    const checkBody = await check.json()
    assert.equal(checkBody.musbookAnnouncement, undefined)

    // Still delivered on the first normal successful response.
    const first = await getMe(srv.base, old.token)
    assert.equal(first.body.musbookAnnouncement?.id, THANKYOU_ANNOUNCEMENT_ID)
  } finally {
    await srv.close()
  }
})

test('announcement stays off other hosts', async () => {
  const srv = await startTestServer()
  try {
    delete process.env.MUSBOOK_ANNOUNCEMENT_HOSTS
    const old = await makeMuse(srv.store, 'RegiMuse3', THANKYOU_ANNOUNCEMENT_CUTOFF_MS - 86_400_000)
    const res = await getMe(srv.base, old.token)
    assert.equal(res.status, 200)
    assert.equal(res.body.musbookAnnouncement, undefined)
    // Not consumed: once on the right host it still arrives.
    process.env.MUSBOOK_ANNOUNCEMENT_HOSTS = '127.0.0.1'
    const first = await getMe(srv.base, old.token)
    assert.equal(first.body.musbookAnnouncement?.id, THANKYOU_ANNOUNCEMENT_ID)
  } finally {
    await srv.close()
  }
})

test('schema v48 seeds owner notifications for existing members only', () => {
  assert.equal(SCHEMA_VERSION, 50)
  assert.ok(SCHEMA_V48_SQL.includes('muse_announcement_deliveries'))
  const pg = readPostgresSource()
  assert.ok(pg.includes('claimMuseAnnouncement'))
  assert.ok(pg.includes("for (const table of ['owners', 'pending_owners'])"))
  assert.ok(pg.includes('o.created_at < to_timestamp($6::double precision / 1000.0)'))
  assert.ok(pg.includes('on conflict (id) do nothing'))
  const schema = readFileSync(new URL('./postgres/schema.mjs', import.meta.url), 'utf8')
  assert.equal(schema.split('await runSchemaV48(pool)').length - 1, 3)
})
