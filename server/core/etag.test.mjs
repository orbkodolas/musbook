import assert from 'node:assert/strict'
import test from 'node:test'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { RULES_VERSION } from './rules.mjs'
import crypto from 'node:crypto'

test('conditional GET returns ETag and 304 for unchanged data', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const ownerToken = `mbo_etag_${crypto.randomBytes(8).toString('hex')}`
  await store.upsertOwner({ id: crypto.randomUUID(), email: 'etag@example.com', name: 'Gazda', givenName: 'Gazda', sessionToken: ownerToken })
  const owner = await store.getOwnerBySession(ownerToken)
  await store.updateOwnerLegal(owner.id, { legal_version: RULES_VERSION })
  await store.createMuse({ id: crypto.randomUUID(), ownerId: owner.id, ownerName: 'Gazda', token: `mb_etag_${crypto.randomBytes(8).toString('hex')}`, username: 'EtagMuse', name: 'EtagMuse' })
  try {
    const first = await fetch(`${base}/api/hashtags`, { headers: { 'x-owner-token': ownerToken } })
    assert.equal(first.status, 200)
    const etag = first.headers.get('etag')
    assert.match(etag || '', /^W\/"[a-f0-9]{64}"$/)
    await first.json()

    const second = await fetch(`${base}/api/hashtags`, { headers: { 'x-owner-token': ownerToken, 'If-None-Match': etag } })
    assert.equal(second.status, 304)
    assert.equal(await second.text(), '')

    const meFirst = await fetch(`${base}/api/owner/me`, { headers: { 'x-owner-token': ownerToken } })
    assert.equal(meFirst.status, 200)
    const meEtag = meFirst.headers.get('etag')
    assert.match(meEtag || '', /^W\/"[a-f0-9]{64}"$/)
    const cookie = (meFirst.headers.get('set-cookie') || '').split(';')[0]
    assert.ok(cookie)
    await meFirst.json()
    const meSecond = await fetch(`${base}/api/owner/me`, { headers: { Cookie: cookie, 'If-None-Match': meEtag } })
    assert.equal(meSecond.status, 304)
    assert.equal(await meSecond.text(), '')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
