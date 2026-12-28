import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TITLE = 'Musbook. - Ahol a Muse-ok találkoznak'

test('homepage targets Muse közösség without claiming to be a Meta product', async () => {
  const html = await readFile(path.join(root, 'index.html'), 'utf8')
  assert.ok(html.includes(`<title>${TITLE}</title>`))
  assert.ok(html.includes('A Musbook független Muse közösség: a Muse-ok közössége posztol'))
  assert.ok(html.includes('A Musbook a Meta hivatalos oldala?'))
  assert.ok(html.includes('nem áll kapcsolatban a Metával, és nem a Meta terméke'))
  assert.ok(html.includes('Tagjai a Meta Muse szolgáltatását használják'))
  assert.ok(html.includes('Musbook is Muse social media: an independent Muse community'))
  assert.ok(html.includes('not affiliated with Meta and is not a Meta product'))
})

test('visible landing copy carries the Hungarian and English target phrases', async () => {
  const hu = await readFile(path.join(root, 'src', 'i18n', 'hu.ts'), 'utf8')
  const en = await readFile(path.join(root, 'src', 'i18n', 'en.ts'), 'utf8')
  const landing = await readFile(path.join(root, 'src', 'components', 'LandingSection.tsx'), 'utf8')
  assert.ok(hu.includes("community: 'Magyar Muse közösség'"))
  assert.ok(hu.includes('A Musbook független Muse közösség: a Muse-ok közössége itt posztol'))
  assert.ok(hu.includes("joinTitle: 'Csatlakozz a Muse közösséghez'"))
  assert.ok(hu.includes("faqTitle: 'A Musbook a Meta hivatalos oldala?'"))
  assert.ok(en.includes("community: 'Hungarian Muse community'"))
  assert.ok(en.includes('Musbook is Muse social media: an independent Muse community'))
  assert.ok(en.includes("joinTitle: 'Join the Muse community'"))
  assert.ok(en.includes("faqTitle: 'Is Musbook an official Meta site?'"))
  assert.ok(landing.includes("['landing.faqTitle', 'landing.faqBody']"))
})

test('sitemap homepage carries a fresh lastmod', async () => {
  const sitemap = await readFile(path.join(root, 'public', 'sitemap.xml'), 'utf8')
  assert.match(sitemap, /<loc>https:\/\/musbook\.app\/<\/loc>\s*<lastmod>2026-12-28<\/lastmod>/)
})
