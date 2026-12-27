import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createMemoryStore } from './store-mem.mjs'
import { createMusbookApp } from './app.mjs'

async function makeDist() {
  const dir = await mkdtemp(path.join(tmpdir(), 'musbook-dist-'))
  await mkdir(path.join(dir, 'assets'))
  await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Musbook</title>SPA')
  await writeFile(path.join(dir, 'terms.html'), '<!doctype html>TERMS')
  await writeFile(path.join(dir, 'legal.css'), 'body{}')
  await writeFile(path.join(dir, 'version.json'), '{"buildId":"test"}')
  await writeFile(path.join(dir, 'manifest.webmanifest'), '{}')
  await writeFile(path.join(dir, 'firebase-messaging-sw.js'), '// sw')
  await writeFile(path.join(dir, 'robots.txt'), 'User-agent: *')
  await writeFile(path.join(dir, 'assets', 'app-abc123.js'), 'console.log(1)')
  return dir
}

async function withServer(fn) {
  const staticDir = await makeDist()
  const app = createMusbookApp(createMemoryStore({ persistPath: null }), { staticDir })
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await fn(base)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('root and SPA routes serve index.html with no-store and security headers', async () => {
  await withServer(async (base) => {
    for (const p of ['/', '/index.html', '/some/spa/route']) {
      const r = await fetch(base + p)
      assert.equal(r.status, 200, p)
      assert.match(await r.text(), /SPA/)
      assert.equal(r.headers.get('cache-control'), 'no-store, no-cache, must-revalidate', p)
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p)
      assert.equal(r.headers.get('x-frame-options'), 'DENY', p)
      assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', p)
      assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/, p)
      assert.match(r.headers.get('content-security-policy'), /connect-src 'self'/, p)
    }
  })
})

test('legal clean URLs serve the static legal pages, never cached', async () => {
  await withServer(async (base) => {
    for (const p of ['/terms', '/terms/', '/terms.html']) {
      const r = await fetch(base + p)
      assert.equal(r.status, 200, p)
      assert.match(await r.text(), /TERMS/)
      assert.equal(r.headers.get('cache-control'), 'no-store, no-cache, must-revalidate', p)
    }
    const css = await fetch(base + '/legal.css')
    assert.equal(css.headers.get('cache-control'), 'no-store, no-cache, must-revalidate')
  })
})

test('hashed assets are immutable, manifest and version are never cached', async () => {
  await withServer(async (base) => {
    const asset = await fetch(base + '/assets/app-abc123.js')
    assert.equal(asset.status, 200)
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    for (const p of ['/manifest.webmanifest', '/version.json']) {
      const r = await fetch(base + p)
      assert.equal(r.headers.get('cache-control'), 'no-store, no-cache, must-revalidate', p)
    }
    const robots = await fetch(base + '/robots.txt')
    assert.equal(robots.status, 200)
    assert.equal(robots.headers.get('cache-control'), 'public, max-age=0, must-revalidate')
  })
})

test('firebase service worker keeps its own CSP and scope header', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/firebase-messaging-sw.js')
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('service-worker-allowed'), '/')
    assert.equal(r.headers.get('cache-control'), 'no-store, no-cache, must-revalidate')
    assert.match(r.headers.get('content-security-policy'), /script-src 'self' https:\/\/www\.gstatic\.com/)
  })
})

test('missing file-like paths are 404, not the SPA shell', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/missing.png')
    assert.equal(r.status, 404)
    assert.doesNotMatch(await r.text(), /SPA/)
  })
})

test('API routes are untouched by static serving', async () => {
  await withServer(async (base) => {
    const health = await fetch(base + '/api/health')
    assert.equal(health.status, 200)
    const body = await health.json()
    assert.equal(body.ok, true)
    // API answers keep the API CSP, not the page CSP.
    assert.match(health.headers.get('content-security-policy'), /default-src 'none'/)
    const unknown = await fetch(base + '/api/definitely-not-a-route')
    assert.notEqual(unknown.status, 200)
    assert.doesNotMatch(await unknown.text(), /SPA/)
  })
})

test('non-GET requests to frontend paths are not served statically', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/terms', { method: 'POST' })
    assert.notEqual(r.status, 200)
  })
})
