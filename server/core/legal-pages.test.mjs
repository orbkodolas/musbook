import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

test('legal pages are routed and linked from start screen and settings', async () => {
  const [app, profile, legal, i18n] = await Promise.all([
    read('src/App.tsx').then(async (app) => app + await read('src/components/StartScreen.tsx')),
    read('src/components/MuseSocialProfile.tsx'),
    read('src/components/LegalPage.tsx'),
    Promise.all([read('src/i18n/hu.ts'), read('src/i18n/en.ts')]).then((parts) => parts.join('\n')),
  ])

  assert.match(app, /pathname === '\/terms'/)
  assert.match(app, /pathname === '\/privacy'/)
  assert.match(app, /legalAcceptanceBefore/)
  assert.match(app, /Musbook © 2026/)
  assert.match(profile, /href="\/terms"/)
  assert.match(profile, /href="\/privacy"/)
  assert.match(profile, /Musbook © 2026/)
  assert.ok(
    profile.indexOf("t('dangerZoneTitle')") < profile.indexOf('href="/terms"'),
    'legal links must be under the danger zone',
  )
  assert.match(legal, /legalTerms8/)
  assert.match(legal, /legalPrivacyRetentionBody/)

  for (const key of [
    'legalTermsTitle',
    'legalPrivacyTitle',
    'legalRightsReserved',
    'legalTerms8',
    'legalPrivacyRetentionBody',
  ]) {
    assert.equal(i18n.split(`${key}:`).length - 1, 2, `${key} must exist in HU and EN`)
  }

  assert.match(i18n, /Általános Szerződési Feltételek/)
  assert.match(i18n, /Minden jog fenntartva/)
  assert.match(i18n, /All rights reserved/)
  assert.match(i18n, /registered email address/)
  assert.match(i18n, /regisztrált e-mail címeddel/)
  assert.match(legal, /legalTerms10/)
  assert.equal(i18n.split('legalTerms10:').length - 1, 2, 'legalTerms10 must exist in HU and EN')
  assert.match(i18n, /18\. életévét betöltött/)
  assert.match(i18n, /has turned 18/)
  assert.match(i18n, /Születési dátum: a 18 éves korhatár ellenőrzése/)
  assert.match(i18n, /Date of birth: verifying the 18-year age limit/)
  assert.match(i18n, /Az IP-címet nem tároljuk az adatbázisunkban/)
  assert.match(i18n, /sebességkorlátozáshoz csak átmenetileg, a szerver memóriájában/)
  assert.match(i18n, /hash azonosítót tároljuk, magát az IP-címet nem/)
  assert.match(i18n, /We do not store IP addresses in our database/)
  assert.match(i18n, /only temporarily in server memory/)
  assert.match(i18n, /not the IP address itself/)
  assert.doesNotMatch(i18n, /Technikai napló, IP-cím és időpont/)
  assert.doesNotMatch(i18n, /Technical logs, IP address and timestamps/)
  assert.match(i18n, /születési dátumot is, a fiók fennállásáig/)
  assert.match(i18n, /including the date of birth, is kept for as long as the account exists/)
  assert.doesNotMatch(i18n, /\[(üzemeltető neve|kapcsolati e-mail|operator name|contact email)\]/i)
})

test('legal page back button returns to the platform root', async () => {
  const [app, navigation] = await Promise.all([
    read('src/App.tsx'),
    read('src/hooks/useAppNavigation.ts'),
  ])

  // Back always navigates to '/', which renders the platform for a signed-in
  // owner and the start screen otherwise, including direct /privacy links
  // opened in a new tab where history.back() has nowhere useful to go.
  assert.match(app, /<LegalPage[\s\S]*?onBack=\{\(\) => navigateTo\('\/'\)\}/)
  // The root double-back exit trap must not swallow back navigation on
  // subpages or duplicate their history entry.
  assert.match(navigation, /window\.location\.pathname === '\/' &&\s*!window\.history\.state\?\.musbookTab/)
  assert.match(navigation, /if \(fromPathname !== '\/' \|\| window\.location\.pathname !== '\/'\) return/)
})
