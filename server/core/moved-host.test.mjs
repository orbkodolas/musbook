import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'

async function startTestServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('old Vercel host API is cut off with a moved answer, musbook.app host is not', async () => {
  const srv = await startTestServer()
  try {
    for (const host of ['musbook.vercel.app', 'musbook-git-production-frszoltan21-1505.vercel.app']) {
      const r = await fetch(`${srv.base}/api/health`, { headers: { 'x-forwarded-host': host } })
      assert.equal(r.status, 410)
      const body = await r.json()
      assert.equal(body.code, 'musbook_moved')
      assert.equal(body.movedTo, 'https://musbook.app')
    }
    const ok = await fetch(`${srv.base}/api/health`, { headers: { 'x-forwarded-host': 'musbook.app' } })
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).ok, true)
  } finally {
    await srv.close()
  }
})
