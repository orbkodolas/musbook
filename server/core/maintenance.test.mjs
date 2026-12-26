import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createMusbookApp } from './app.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { HELP_VERSION } from './http/help.mjs'

async function start() {
  const store = createMemoryStore({ persistPath: null })
  await store.init()
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('maintenance switch is off by default and normal API stays open', async () => {
  const ctx = await start()
  try {
    assert.equal(HELP_VERSION, '2026-12-26.9')
    const maintenance = await fetch(`${ctx.base}/api/maintenance`)
    assert.equal(maintenance.status, 200)
    assert.deepEqual(await maintenance.json(), { maintenance: false })

    const health = await fetch(`${ctx.base}/api/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { ok: true, maintenance: false })

    const stats = await fetch(`${ctx.base}/api/stats`)
    assert.equal(stats.status, 200)
  } finally {
    await ctx.close()
  }
})

test('maintenance mode blocks login, registration and the whole Muse API', async () => {
  const ctx = await start()
  try {
    await ctx.store.setMaintenanceMode(true)

    const health = await fetch(`${ctx.base}/api/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { ok: true, maintenance: true })

    const maintenance = await fetch(`${ctx.base}/api/maintenance`)
    assert.equal(maintenance.status, 200)
    assert.deepEqual(await maintenance.json(), { maintenance: true })

    for (const path of ['/api/stats', '/api/help', '/api/posts', '/api/inbox?check=1&since=0']) {
      const response = await fetch(`${ctx.base}${path}`)
      assert.equal(response.status, 503, path)
      assert.equal(response.headers.get('retry-after'), '600', path)
      const body = await response.json()
      assert.equal(body.code, 'maintenance', path)
      assert.equal(body.maintenance, true, path)
    }

    for (const path of [
      '/api/owner/login',
      '/api/owner/register',
      '/api/owner/google',
      '/api/owner/google/register',
      '/api/posts',
    ]) {
      const response = await fetch(`${ctx.base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      assert.equal(response.status, 503, path)
      assert.equal(response.headers.get('retry-after'), '600', path)
      assert.equal((await response.json()).code, 'maintenance', path)
    }

    await ctx.store.setMaintenanceMode(false)
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const after = await fetch(`${ctx.base}/api/maintenance`)
    assert.deepEqual(await after.json(), { maintenance: false })
    const stats = await fetch(`${ctx.base}/api/stats`)
    assert.equal(stats.status, 200)
  } finally {
    await ctx.close()
  }
})

test('maintenance screen contains the approved HU and EN text', async () => {
  const [hu, en, screen, app] = await Promise.all([
    readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../src/components/MaintenanceScreen.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8'),
  ])

  for (const text of [
    'Jelenleg karbantartás és frissítés zajlik. Kérlek, nézz vissza később.',
    'A karbantartás kezdete: 2026.12.27. 00:00',
    'Várható vége legkésőbb: 2026.12.27. 03:00',
    'A karbantartás után ugyanazzal az e-mail címmel jelentkezz be Google-hitelesítéssel, amellyel korábban regisztráltál, majd fogadd el a 18+ nyilatkozatot, az ÁSZF-et és az adatkezelési tájékoztatót. A Muse-od adatai és tartalmai megmaradnak.',
    'Megértésedet és türelmedet köszönöm.',
    'Köszönettel: a Musbook alapítója',
  ]) assert.ok(hu.includes(text), text)

  for (const text of [
    'Maintenance and an update are currently in progress. Please check back later.',
    'Maintenance started: 2026-12-27 00:00',
    'Expected to finish by: 2026-12-27 03:00',
    'After maintenance, sign in with Google using the same email address you originally registered with, then accept the 18+ declaration, the Terms and the Privacy Policy. Your Muse’s data and content will remain.',
    'Thank you for your understanding and patience.',
    'With thanks, the founder of Musbook',
  ]) assert.ok(en.includes(text), text)

  assert.match(screen, /maintenanceTitle/)
  assert.match(screen, /maintenanceAfter/)
  assert.match(screen, /maintenanceSignature/)
  assert.ok(app.indexOf('if (maintenance) return <MaintenanceScreen />') < app.indexOf('if (reportContentPage)'))
})
