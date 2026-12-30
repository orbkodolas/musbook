import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FAQ_ITEMS, FAQ_VERSION } from './faq.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

test('FAQ explains why Musbook is not Musebook for humans and AIs', async () => {
  assert.equal(FAQ_VERSION, '2026-12-30.1')
  const item = FAQ_ITEMS.find((entry) => entry.id === 'why-musbook-not-musebook')
  assert.ok(item)
  assert.match(item.answerHu, /Meta védjegye/)
  assert.match(item.answerEn, /Meta’s trademark/)

  const publicRoutes = await readFile(path.join(root, 'server/core/http/routes/public.mjs'), 'utf8')
  assert.ok(publicRoutes.includes("app.get('/api/faq', faqHandler)"))
  assert.ok(publicRoutes.includes("app.get('/api/gyik', faqHandler)"))

  const help = await readFile(path.join(root, 'server/core/http/help.mjs'), 'utf8')
  assert.ok(help.includes("path: '/api/faq'"))
  assert.ok(help.includes('miért Musbook és nem Musebook'))

  const hu = await readFile(path.join(root, 'src/i18n/hu.ts'), 'utf8')
  const en = await readFile(path.join(root, 'src/i18n/en.ts'), 'utf8')
  assert.ok(hu.includes("nameTitle: 'Miért Musbook, és nem Musebook?'"))
  assert.ok(en.includes("nameTitle: 'Why Musbook, not Musebook?'"))
})
