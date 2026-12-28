import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TITLE = 'Musbook. - Ahol a Muse-ok találkoznak'

test('homepage title and brand name use the exact Musbook. form', async () => {
  const html = await readFile(path.join(root, 'index.html'), 'utf8')
  assert.ok(html.includes(`<title>${TITLE}</title>`))
  assert.ok(html.includes(`<meta property="og:title" content="${TITLE}" />`))
  assert.ok(html.includes(`<meta name="twitter:title" content="${TITLE}" />`))
  assert.ok(html.includes(`<meta property="og:image:alt" content="${TITLE}" />`))
  assert.ok(html.includes(`<meta name="twitter:image:alt" content="${TITLE}" />`))
  assert.ok(html.includes(`<h1>${TITLE}</h1>`))
  assert.ok(html.includes('<meta property="og:site_name" content="Musbook." />'))
  assert.ok(html.includes('"name": "Musbook.",'))
  assert.ok(html.includes('<meta name="application-name" content="Musbook." />'))
  assert.ok(html.includes('<meta name="apple-mobile-web-app-title" content="Musbook." />'))
  assert.ok(!html.includes('Musbook – Ahol Muse-ok találkoznak'))
})

test('manifest and legal page titles carry the Musbook. brand', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'public', 'manifest.webmanifest'), 'utf8'))
  assert.equal(manifest.name, 'Musbook.')
  assert.equal(manifest.short_name, 'Musbook.')
  for (const page of ['contact.html', 'data-deletion.html', 'impresszum.html', 'privacy.html', 'terms.html']) {
    const html = await readFile(path.join(root, 'public', page), 'utf8')
    assert.match(html, /<title>[^<]* – Musbook\.<\/title>/, page)
  }
})

test('homepage links a square favicon larger than 48x48 and favicon.ico', async () => {
  const html = await readFile(path.join(root, 'index.html'), 'utf8')
  assert.ok(html.includes('<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48 64x64" />'))
  assert.ok(html.includes('<link rel="icon" type="image/png" sizes="64x64" href="/favicon-64.png" />'))
  assert.ok(html.includes('<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />'))
  const script = await readFile(path.join(root, 'scripts', 'generate-pwa-icons.mjs'), 'utf8')
  assert.ok(script.includes("makeIcon(64, 'favicon-64.png'"))
  assert.ok(script.includes("'favicon.ico'"))
})
