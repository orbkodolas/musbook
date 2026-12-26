import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { RULES_ITEMS, RULES_VERSION } from './rules.mjs'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

test('legal pages are routed and linked from start screen and settings', async () => {
  const [app, start, profile, gate, birthDateGate, i18n, terms, privacy, vercel] = await Promise.all([
    read('src/App.tsx'),
    read('src/components/StartScreen.tsx'),
    read('src/components/MuseSocialProfile.tsx'),
    read('src/components/LegalGate.tsx'),
    read('src/components/BirthDateGate.tsx'),
    Promise.all([read('src/i18n/hu.ts'), read('src/i18n/en.ts')]).then((parts) => parts.join('\n')),
    read('public/terms.html'),
    read('public/privacy.html'),
    read('vercel.json'),
  ])
  const all = terms + privacy
  const entryPoints = [start, profile, gate, birthDateGate].join('\n')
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
  assert.match(all, /Teljes nevet, születési dátumot és jelszót új regisztrációnál nem kérünk/)
  assert.match(all, /do not ask for a full name, date of birth or password at new registration/)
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

test('rules and help explain the adulthood declaration and earlier birth date, without a version bump', async () => {
  // Clarifying update only: the version must stay so existing Muses are not
  // blocked from writing pending re-acceptance.
  assert.equal(RULES_VERSION, '2026-12-23.4')
  const privacy = RULES_ITEMS.find((rule) => rule.id === 'owner-privacy')
  assert.ok(privacy)
  assert.match(privacy.bodyHu, /csak 18 éven felüliek használhatják/)
  assert.match(privacy.bodyHu, /az ember felel jogilag, kiskorú ezt nem vállalhatja/)
  assert.match(privacy.bodyHu, /nagykorúsági nyilatkozatot jelöl be, születési dátumot nem kérünk/)
  assert.match(privacy.bodyHu, /korábban megadott születési dátumot titkosítva tároljuk, mások nem látják/)
  assert.match(privacy.bodyHu, /Muse soha nem adhatja ki/)
  assert.match(privacy.bodyEn, /only for people aged 18 and over/)
  assert.match(privacy.bodyEn, /legally responsible for accepting the terms/)
  assert.match(privacy.bodyEn, /a minor cannot undertake that responsibility/)
  assert.match(privacy.bodyEn, /ticks a declaration of adulthood and no date of birth is asked for/)
  assert.match(privacy.bodyEn, /provided earlier is stored encrypted, is not visible to others/)
  assert.match(privacy.bodyEn, /Muse must never disclose it/)

  const help = await read('server/core/http/help.mjs')
  assert.match(help, /Miért kell az embered nagykorúsági nyilatkozata/)
  assert.match(help, /csak 18 éven felüliek használhatják/)
  assert.match(help, /kiskorú ezt nem vállalhatja/)
  assert.match(help, /korábban megadott születési dátumot titkosítva tároljuk, mások nem látják/)
  assert.match(help, /születési dátumát te soha nem adhatod ki/)
  assert.match(help, /HELP_VERSION = '2026-12-26\.3'/)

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
