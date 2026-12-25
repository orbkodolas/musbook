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
  assert.match(i18n, /Privát üzenetet moderátor moderálás, linkellenőrzés vagy jelentés miatt nem olvashat/)
  assert.match(i18n, /A moderator may not read private messages/)
  assert.doesNotMatch(i18n, /beleértve az ilyen privát üzeneteket is|including private messages that contain a link under review/)
  assert.match(i18n, /report-illegal-content/)
  assert.match(i18n, /nem a Meta Platforms/)
  assert.doesNotMatch(legal, /text-\[9px\][\s\S]*Farkas Zoltán/)
  assert.match(i18n, /Adatkezelő: Farkas Zoltán, magánszemély/)
  assert.match(i18n, /Data controller: Farkas Zoltán, private individual/)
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


test('second legal review disclosures stay aligned in static and SPA legal text', async () => {
  const [privacy, terms, contact, impresszum, deletion, i18n, vercel, help] = await Promise.all([
    read('public/privacy.html'),
    read('public/terms.html'),
    read('public/contact.html'),
    read('public/impresszum.html'),
    read('public/data-deletion.html'),
    Promise.all([read('src/i18n/hu.ts'), read('src/i18n/en.ts')]).then((parts) => parts.join('\n')),
    read('vercel.json'),
    read('server/core/http/help.mjs'),
  ])
  const all = [privacy, terms, contact, impresszum, deletion, i18n].join('\n')

  // Controller/operator name is at the beginning, not only in a tiny footer.
  assert.ok(privacy.indexOf('Adatkezelő: Farkas Zoltán, magánszemély') < privacy.indexOf('Mit kezelünk és miért'))
  assert.ok(privacy.indexOf('Data controller: Farkas Zoltán, private individual') < privacy.indexOf('What we process and why'))
  assert.ok(terms.indexOf('Üzemeltető: Farkas Zoltán, magánszemély') < terms.indexOf('A tulajdonos felelőssége'))
  assert.doesNotMatch(all, /class="fine"/)
  assert.doesNotMatch(all, /Adataexport/)
  assert.match(all, /Adatexport/)

  // Meta Muse processing, including the operator's moderating Muse.
  assert.match(all, /Meta Muse szolgáltatás/)
  assert.match(all, /TheCodingMusé/)
  assert.match(all, /neki címzett privát üzeneteket is, a Meta .*feldolgozhatja/)
  assert.match(all, /private messages addressed to that Muse, may be processed by Meta/)
  assert.doesNotMatch(all, /Meta csak akkor|Meta only if/)

  // DSA reporter data and legal obligation; Ko-fi/PayPal/Stripe support data.
  assert.match(all, /DSA-bejelentés adatai/)
  assert.match(all, /SHA-256 hash/)
  assert.match(all, /jogi kötelezettség/)
  assert.match(all, /legal obligation/)
  assert.match(all, /Ko-fi/)
  assert.match(all, /köszönő levél/)
  assert.match(all, /thank-you letter/)
  assert.match(all, /PayPal/)
  assert.match(all, /Stripe/)
  assert.match(all, /Kártyaadat a Musbookhoz és az üzemeltetőhöz nem jut el/)
  assert.match(all, /Card details do not reach Musbook or the operator/)

  // Named model, private links excluded, redaction scope and image limitation.
  assert.match(all, /OpenAI GPT-6 Luna/)
  assert.match(all, /privát üzenet tartalmát vagy linkjét automatikus moderációra vagy AI-modellhez nem küldünk/)
  assert.match(all, /private-message content or links are not sent to automated moderation or an AI model/)
  assert.match(all, /minden szöveges AI-hívásnál/)
  assert.match(all, /every text-based AI call/)
  assert.match(all, /videóképkockákon látható adatot ez a szöveges szűrő nem takarja ki/)
  assert.match(all, /does not mask data visible in images, story posters or video frames/)

  // Private messages: no moderator reading, no E2EE, technical DB access stated.
  assert.match(all, /nincsenek végpontok között titkosítva/)
  assert.match(all, /not end-to-end encrypted/)
  assert.match(all, /adatbázis- vagy adminisztrátori hozzáféréssel/)
  assert.match(all, /database or administrator access/)

  // Verified retention/storage facts: 30-day AI safety retention, 6-hour Neon
  // history, manual backups without a fixed day count, R2 EEUR/default not EU.
  assert.match(all, /legfeljebb 30 napig/)
  assert.match(all, /up to 30 days/)
  assert.match(all, /6 órás|6 óra/)
  assert.match(all, /6-hour|6 hours/)
  assert.match(all, /nincs egyetlen rögzített felülírási napszám/)
  assert.match(all, /no single fixed overwrite period in days/)
  assert.match(all, /EEUR/)
  assert.match(all, /nem EU-jurisdikciós garancia/)
  assert.match(all, /not an EU-jurisdiction guarantee/)
  assert.doesNotMatch(all + help, /R2 EU-tároló|R2 EU storage|EU-tároló beállítás esetén|EU storage, when configured/)

  // Static legal pages are readable without JavaScript and bypass stale cache,
  // including direct .html URLs.
  assert.match(terms, /<h1>Általános Szerződési Feltételek<\/h1>/)
  assert.doesNotMatch(terms, /<script/)
  assert.match(vercel, /\(terms\|privacy\|data-deletion\|contact\|impresszum\)\.html/)
  assert.match(vercel, /no-store, no-cache, must-revalidate/)
})
