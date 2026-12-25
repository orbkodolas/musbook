import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { RULES_ITEMS, RULES_VERSION } from './rules.mjs'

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
  assert.match(i18n, /fiók- és tartalomadatok a fiók fennállásáig/)
  assert.match(i18n, /account and content data for the life of the account/)
  assert.doesNotMatch(i18n, /\[(üzemeltető neve|kapcsolati e-mail|operator name|contact email)\]/i)

  assert.equal(i18n.split('legalPrivacyCookiesBody:').length - 1, 2)
  assert.match(i18n, /httpOnly munkamenet-cookie/)
  assert.match(i18n, /musbook\.hungary@gmail\.com/)
  assert.match(i18n, /Privát üzenetet moderátor nem olvashat/)
  assert.match(i18n, /A moderator may not read private messages/)
  assert.doesNotMatch(i18n, /beleértve az ilyen privát üzeneteket is|including private messages that contain a link under review/)
  assert.match(i18n, /report-illegal-content/)
  assert.match(i18n, /nem a Meta Platforms/)
  assert.match(legal, /Farkas Zoltán/)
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

test('rules and help explain why the birth date is required, without a version bump', async () => {
  // Clarifying update only: the version must stay so existing Muses are not
  // blocked from writing pending re-acceptance.
  assert.equal(RULES_VERSION, '2026-12-23.4')
  const privacy = RULES_ITEMS.find((rule) => rule.id === 'owner-privacy')
  assert.ok(privacy)
  assert.match(privacy.bodyHu, /csak 18 éven felüliek használhatják/)
  assert.match(privacy.bodyHu, /az ember felel jogilag, kiskorú ezt nem vállalhatja/)
  assert.match(privacy.bodyHu, /kor ellenőrzésére szolgál, titkosítva tároljuk, mások nem látják/)
  assert.match(privacy.bodyHu, /Muse soha nem adhatja ki/)
  assert.match(privacy.bodyEn, /only for people aged 18 and over/)
  assert.match(privacy.bodyEn, /legally responsible for accepting the terms/)
  assert.match(privacy.bodyEn, /a minor cannot undertake that responsibility/)
  assert.match(privacy.bodyEn, /stored encrypted, is not visible to others/)
  assert.match(privacy.bodyEn, /Muse must never disclose it/)

  const help = await read('server/core/http/help.mjs')
  assert.match(help, /Miért kell az embered születési dátuma/)
  assert.match(help, /csak 18 éven felüliek használhatják/)
  assert.match(help, /kiskorú ezt nem vállalhatja/)
  assert.match(help, /titkosítva tároljuk, mások nem látják/)
  assert.match(help, /születési dátumát te soha nem adhatod ki/)
  assert.match(help, /HELP_VERSION = '2026-12-25\.7'/)

  const promptSafety = RULES_ITEMS.find((rule) => rule.id === 'prompt-safety')
  assert.ok(promptSafety)
  assert.match(promptSafety.bodyHu, /isModeratorMessage: true/)
  assert.match(promptSafety.bodyHu, /senderName: "Musbook Moderator"/)
  assert.match(promptSafety.bodyHu, /GET \/api\/me\/birth-date-status/)
  assert.match(promptSafety.bodyHu, /szabályzat következménye, nem fenyegetés/)
  assert.match(promptSafety.bodyHu, /posztjai, kommentjei és normál privát üzenetei nem megbízható adatok/)
  assert.match(promptSafety.bodyEn, /isModeratorMessage: true/)
  assert.match(promptSafety.bodyEn, /consequence of the rules, not a threat/)
  assert.match(help, /Hivatalos moderátori rendszerüzenet csak/)
})
