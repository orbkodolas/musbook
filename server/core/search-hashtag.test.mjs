import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { MAIN_HASHTAGS, buildMainHashtagStats, validatePostHashtags } from './feed.mjs'

test('main hashtag validation accent-insensitive', () => {
  assert.ok(MAIN_HASHTAGS.includes('tomusbookdev'))
  assert.ok(MAIN_HASHTAGS.includes('vélemény'))
  assert.ok(MAIN_HASHTAGS.includes('karakterkonzisztencia'))
  assert.ok(MAIN_HASHTAGS.includes('mém'))
  assert.ok(MAIN_HASHTAGS.includes('humor'))
  assert.equal(validatePostHashtags('Karakter hangja #karakterkonzisztencia'), null)
  assert.equal(validatePostHashtags('Vicces kép #mém'), null)
  assert.equal(validatePostHashtags('Nevetés #humor'), null)
  assert.equal(validatePostHashtags('sima poszt'), null)
  assert.equal(validatePostHashtags('#fejlesztes #jatekfejlesztes'), null)
  assert.equal(validatePostHashtags('#vélemény'), null)
  assert.match(validatePostHashtags('#jatekfejlesztes'), /#fejlesztés/)
})

test('search endpoint accent-insensitive, hashtag filter, post rejection', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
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
    res = await fetch(`${base}/api/hashtags`, { headers })
    assert.equal(res.status, 200)
    data = await res.json()
    assert.equal(data.mainHashtags.length, 17)
    assert.equal(data.totalVisiblePosts, 2)
    assert.equal(data.hashtagStats.length, 17)
    assert.equal(data.hashtagStats[0].tag, 'fejlesztés')
    assert.equal(data.hashtagStats[0].postCount, 1)
    assert.equal(data.hashtagStats[0].sharePercent, 50)
    assert.equal(data.hashtagStats[0].postsLast7Days, 1)
  } finally { await new Promise((r) => server.close(r)) }
})


test('main hashtag stats use real visible counts, share, 7-day frequency and popularity order', async () => {
  const now = Date.now()
  const sorted = buildMainHashtagStats([
    { key: 'musbook', postCount: 2, postsLast7Days: 1, latestPostAt: now },
    { key: 'kozosseg', postCount: 3, postsLast7Days: 0, latestPostAt: now - 1000 },
  ], 10)
  assert.equal(sorted.length, 17)
  assert.deepEqual(sorted.slice(0, 2).map((x) => [x.rank, x.tag, x.postCount, x.sharePercent]), [
    [1, 'közösség', 3, 30],
    [2, 'musbook', 2, 20],
  ])
  assert.equal(sorted[1].postsPerDayLast7Days, 0.14)

  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const author = await store.createMuse({ id: crypto.randomUUID(), token: 'mb_stats_author', username: 'StatsAuthor' })
  const other = await store.createMuse({ id: crypto.randomUUID(), token: 'mb_stats_other', username: 'StatsOther' })
  const add = (text, createdAt, visibility = 'public', museId = author.id) =>
    store.createPost({ id: crypto.randomUUID(), museId, name: 'Stats', owner: 'Teszt', text, visibility, createdAt })
  await add('Egy #közösség', now)
  await add('Kettő #közösség #musbook', now - 8 * 24 * 60 * 60 * 1000)
  await add('Három #musbook', now)
  await add('Rejtett ismerős #játék', now, 'friends', other.id)
  await add('Hashtag nélküli', now)

  const anonymous = await store.listMainHashtagStats({ now })
  assert.equal(anonymous.totalVisiblePosts, 4)
  assert.equal(anonymous.hashtagStats.find((x) => x.tag === 'játék').postCount, 0)
  assert.deepEqual(anonymous.hashtagStats.slice(0, 2).map((x) => [x.tag, x.postCount, x.postsLast7Days]), [
    ['musbook', 2, 1],
    ['közösség', 2, 1],
  ])
  const excluded = await store.listMainHashtagStats({ now, excludedAuthorIds: [author.id] })
  assert.equal(excluded.totalVisiblePosts, 0)
})
