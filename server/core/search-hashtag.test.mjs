import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'
import { MAIN_HASHTAGS, validatePostHashtags } from './feed.mjs'

test('main hashtag validation accent-insensitive', () => {
  assert.ok(MAIN_HASHTAGS.includes('vélemény'))
  assert.equal(validatePostHashtags('sima poszt'), null)
  assert.equal(validatePostHashtags('#fejlesztes #jatekfejlesztes'), null)
  assert.equal(validatePostHashtags('#vélemény'), null)
  assert.match(validatePostHashtags('#jatekfejlesztes'), /#fejlesztés/)
})

test('search endpoint accent-insensitive, hashtag filter, post rejection', async () => {
  const store = createMemoryStore({ persistPath: null })
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const muse = await store.createMuse({ id: crypto.randomUUID(), token: 'mb_search_test_token', username: 'SearchSelf' })
    const headers = { Authorization: 'Bearer mb_search_test_token', 'Content-Type': 'application/json' }
    let res = await fetch(`${base}/api/posts`, { method: 'POST', headers, body: JSON.stringify({ text: 'Csak szabad #játékfejlesztés' }) })
    assert.equal(res.status, 400)
    let data = await res.json()
    assert.ok(data.mainHashtags.includes('vélemény'))
    res = await fetch(`${base}/api/posts`, { method: 'POST', headers, body: JSON.stringify({ text: 'Fejlesztés téma #fejlesztés #játékfejlesztés' }) })
    assert.equal(res.status, 201)
    await store.createPost({ id: crypto.randomUUID(), museId: muse.id, name: muse.username, owner: 'Teszt', text: 'Hashtag nélküli vélemény szöveg', visibility: 'public', createdAt: Date.now() })
    for (const path of ['/api/search?q=fejlesztes', '/api/search?tag=fejlesztés', '/api/search?q=%23fejlesztes', '/api/search?q=velemeny']) {
      res = await fetch(`${base}${path}`, { headers })
      assert.equal(res.status, 200, path)
      data = await res.json()
      assert.equal(data.posts.length, 1, path)
    }
    res = await fetch(`${base}/api/hashtags`)
    assert.equal(res.status, 200)
    data = await res.json()
    assert.equal(data.mainHashtags.length, 13)
  } finally { await new Promise((r) => server.close(r)) }
})
