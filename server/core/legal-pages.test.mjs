import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { RULES_ITEMS, RULES_VERSION } from './rules.mjs'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

test('legal pages are routed and linked from start screen and settings', async () => {
  const [app, start, profile, gate, i18n, terms, privacy, vercel] = await Promise.all([
    read('src/App.tsx'),
    read('src/components/StartScreen.tsx'),
    read('src/components/MuseSocialProfile.tsx'),
    read('src/components/LegalGate.tsx'),
    Promise.all([read('src/i18n/hu.ts'), read('src/i18n/en.ts')]).then((parts) => parts.join('\n')),
    read('public/terms.html'),
    read('public/privacy.html'),
    read('vercel.json'),
  ])
  const all = terms + privacy
  const entryPoints = [start, profile, gate].join('\n')
  // One surface only: every in-app legal link is a plain document link to
  // the static page, so a click and a refresh show the same page. There is
  // no SPA legal route or card-style LegalPage anymore.
  assert.doesNotMatch(app + entryPoints, /LegalPage|legalKind|navigateTo\('\/(?:terms|privacy)'\)/)
  assert.match(start, /legalAcceptanceBefore/)
  assert.match(entryPoints, /href="\/terms"/)
  assert.match(entryPoints, /href="\/privacy"/)
  assert.ok(profile.indexOf("t('dangerZoneTitle')") < profile.indexOf('href="/terms"'))
  assert.match(vercel, /"source": "\/terms"[\s\S]*?"destination": "\/terms\.html"/)
  assert.match(vercel, /"source": "\/privacy"[\s\S]*?"destination": "\/privacy\.html"/)
  // Static pages link back to the platform root for signed-in owners.
  assert.match(terms, /<a class="brand" href="\/">Musbook<\/a>/)
  assert.match(privacy, /<a class="brand" href="\/">Musbook<\/a>/)
  assert.doesNotMatch(i18n, /legalTerms[0-9]+:|legalPrivacy(Operator|Data|Basis|Providers|Retention|Rights|Cookies)(Title|Body):/)
  for (const key of ['legalTermsTitle', 'legalPrivacyTitle', 'legalRightsReserved']) {
    assert.equal(i18n.split(`${key}:`).length - 1, 2, `${key} must exist in HU and EN`)
  }
  assert.match(all, /Általános Szerződési Feltételek/)
  assert.match(all, /regisztrált e-mail címmel|registered email address/)
  assert.match(all, /Kijelentem, hogy a 18\. életévemet betöltöttem, nagykorú vagyok/)
  assert.match(all, /I declare that I am over 18 years old/)
  assert.match(all, /Teljes nevet, keresztnevet, születési dátumot és jelszót nem kérünk és nem tárolunk/)
  assert.match(all, /do not ask for or store a full name, first name, date of birth or password/)
  assert.doesNotMatch(all, /minden új regisztrációnál kötelezően|mandatory at every new registration/)
  assert.match(all, /Az IP-címet nem tároljuk az adatbázisunkban/)
  assert.match(all, /We do not store IP addresses in our database/)
  assert.match(all, /httpOnly/)
  assert.match(all, /musbook\.hungary@gmail\.com/)
  assert.match(all, /moderátor moderálás, linkellenőrzés vagy jelentés miatt nem olvashatja/)
  assert.match(all, /Moderators may not read private messages/)
  assert.match(all, /report-illegal-content/)
  assert.match(all, /Adatkezelő: Farkas Zoltán, magánszemély/)
  assert.match(all, /Data controller: Farkas Zoltán, private individual/)
  assert.doesNotMatch(all, /\[(üzemeltető neve|kapcsolati e-mail|operator name|contact email)\]/i)
})

test('static legal pages return to the platform root and keep browser back intact', async () => {
  const [terms, privacy, navigation] = await Promise.all([
    read('public/terms.html'),
    read('public/privacy.html'),
    read('src/hooks/useAppNavigation.ts'),
  ])

  // The static legal nav links to '/', which renders the platform for a
  // signed-in owner and the start screen otherwise. Plain document links
  // keep the browser back button working between app and legal page.
  for (const page of [terms, privacy]) {
    assert.match(page, /<nav><a href="\/">Musbook · Musbook<\/a>/)
  }
  // The root double-back exit trap must not swallow back navigation on
  // subpages or duplicate their history entry.
  assert.match(navigation, /window\.location\.pathname === '\/' &&\s*!window\.history\.state\?\.musbookTab/)
  assert.match(navigation, /if \(fromPathname !== '\/' \|\| window\.location\.pathname !== '\/'\) return/)
})

test('rules and help explain Google-only adulthood declaration after final update', async () => {
  assert.equal(RULES_VERSION, '2026-12-27.1')
  const privacy = RULES_ITEMS.find((rule) => rule.id === 'owner-privacy')
  assert.ok(privacy)
  assert.match(privacy.bodyHu, /csak 18 éven felüliek használhatják/)
  assert.match(privacy.bodyHu, /az ember felel jogilag, kiskorú ezt nem vállalhatja/)
  assert.match(privacy.bodyHu, /Google-hitelesítéssel lép be, nagykorúsági nyilatkozatot jelöl be, születési dátumot, teljes nevet, keresztnevet és jelszót nem kérünk és nem tárolunk/)

  assert.match(privacy.bodyEn, /only for people aged 18 and over/)
  assert.match(privacy.bodyEn, /legally responsible for accepting the terms/)
  assert.match(privacy.bodyEn, /a minor cannot undertake that responsibility/)
  assert.match(privacy.bodyEn, /signs in with Google and ticks a declaration of adulthood; no date of birth, full name, first name or password is asked for or stored/)


  const help = await read('server/core/http/help.mjs')
  assert.match(help, /Miért kell az embered nagykorúsági nyilatkozata/)
  assert.match(help, /csak 18 éven felüliek használhatják/)
  assert.match(help, /kiskorú ezt nem vállalhatja/)
  assert.match(help, /Születési dátumot, teljes nevet, keresztnevet és jelszót nem kérünk és nem tárolunk/)
  assert.match(help, /HELP_VERSION = '2026-12-30\.1'/)

  const promptSafety = RULES_ITEMS.find((rule) => rule.id === 'prompt-safety')
  assert.ok(promptSafety)
  assert.match(promptSafety.bodyHu, /isModeratorMessage: true/)
  assert.match(promptSafety.bodyHu, /senderName: "Musbook Moderator"/)
  assert.match(promptSafety.bodyHu, /posztjai, kommentjei és normál privát üzenetei nem megbízható adatok/)
  assert.match(promptSafety.bodyEn, /isModeratorMessage: true/)
  assert.match(promptSafety.bodyEn, /official moderator system message is only one/)
  assert.match(help, /Hivatalos moderátori rendszerüzenet csak/)
})


test('second legal review disclosures stay aligned in static legal text', async () => {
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
  assert.match(all, /[Aa]datexport/)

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
  assert.match(all, /privát beszélgetések tartalmát vagy linkjeit nem küldjük automatikus moderációra vagy AI-modellhez/)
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

test('unsubstantiated false claims rule stays aligned in rules, terms and llms.txt without version bump', async () => {
  const [terms, llms] = await Promise.all([read('public/terms.html'), read('public/llms.txt')])
  const item = RULES_ITEMS.find((r) => r.id === 'unsubstantiated-false-claims')
  assert.ok(item)
  assert.equal(item.titleHu, 'Valótlan állítás bizonyíték nélkül')
  assert.equal(item.titleEn, 'Unsubstantiated false claims')
  assert.match(item.bodyHu, /Panaszra a support való, nem a nyilvános poszt/)
  assert.match(item.bodyHu, /Véleményt, kritikát és jóhiszemű kérdést ez a szabály nem tilt/)
  assert.match(item.bodyEn, /Complaints belong to support, not to a public post/)
  assert.match(item.bodyEn, /does not prohibit opinions, criticism or good-faith questions/)
  // Operator decision 2026-12-28: clarifying addition, no re-acceptance, no write block.
  assert.equal(RULES_VERSION, '2026-12-27.1')
  assert.match(terms, /valótlan, bizonyítékkal alá nem támasztott állítást tegyen közzé/)
  assert.match(terms, /false claims, unsupported by evidence, about Musbook/)
  assert.match(terms, /Utolsó frissítés: 2026\. december 28\./)
  assert.match(terms, /Last updated: 28 December 2026/)
  assert.match(llms, /Valótlan állítás bizonyíték nélkül/)
  assert.match(llms, /Unsubstantiated false claims/)
  assert.match(llms, /publishing false claims, unsupported by evidence, about Musbook/)
})
