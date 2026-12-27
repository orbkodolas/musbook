import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

test('index, SPA routes, manifest, version and service worker are never cached', async () => {
  const vercel = JSON.parse(await read('vercel.json'))
  const cacheHeader = (source) =>
    vercel.headers
      .find((entry) => entry.source === source)
      ?.headers.find((header) => header.key === 'Cache-Control')?.value

  for (const source of [
    '/',
    '/index.html',
    '/((?!assets/|api/|.*\\.[^/]+$).*)',
    '/manifest.webmanifest',
    '/version.json',
    '/firebase-messaging-sw.js',
  ]) {
    assert.equal(cacheHeader(source), 'no-store, no-cache, must-revalidate', source)
  }
  assert.equal(cacheHeader('/assets/:path*'), 'public, max-age=31536000, immutable')
})

test('service worker deletes old caches and activates immediately', async () => {
  const sw = await read('public/firebase-messaging-sw.js')
  assert.match(sw, /self\.skipWaiting\(\)/)
  assert.match(sw, /caches\.keys\(\)/)
  assert.match(sw, /caches\.delete\(cacheName\)/)
  assert.match(sw, /self\.clients\.claim\(\)/)
})

test('frontend checks build version and reloads once for a stale bundle', async () => {
  const main = await read('src/main.tsx')
  const version = await read('src/utils/frontendVersion.ts')
  const vite = await read('vite.config.ts')
  assert.match(main, /watchFrontendVersion\(\)/)
  assert.match(main, /updateViaCache: 'none'/)
  assert.match(main, /registration\.update\(\)/)
  assert.match(version, /fetch\('\/version\.json'/)
  assert.match(version, /cache: 'no-store'/)
  assert.match(version, /RELOAD_GUARD_KEY/)
  assert.match(vite, /fileName: 'version\.json'/)
  assert.match(vite, /__MUSBOOK_BUILD_ID__/)
})

test('start screen remains Google-only without a password login link', async () => {
  const startScreen = await read('src/components/StartScreen.tsx')
  assert.doesNotMatch(startScreen, /Bejelentkezés jelszóval|Sign in with password/)
  assert.doesNotMatch(startScreen, /véglegesítő frissítés után|After the final update/)
})
