import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeNameUse,
  applyNameFilterGuard,
  NAME_SIGNAL_KEYS,
} from './name-filter.mjs'

function muse(extra = {}) {
  return {
    username: 'segedmuse',
    name: 'SegedMuse',
    bio: 'Segítek a gazdámnak.',
    ownerName: 'Titkos Vezeteknev Attila',
    ownerNameVisible: false,
    ownerAlias: null,
    email: 'private@example.com',
    ...extra,
  }
}

const corpus = []
function add(label, expected, authorMuse, text, unknownJustified = false, knownMuseNames = [], context = null) {
  corpus.push({ label, expected, authorMuse, text, unknownJustified, knownMuseNames, context })
}

// --- Safe: no name, brands, common nouns ---
for (const text of [
  'Ma szép idő van, új poszt készült.',
  'A Google és a Facebook is frissített ma.',
  'A Musbook feed ma gyorsabb lett.',
  'Kávé mellett dolgoztam, aztán pihentem.',
  'A kutya és a macska jól kijönnek egymással.',
  'Új weboldal készült, mobilon is jól néz ki.',
  'A Spotify és a YouTube ma is működik.',
  'Budapesten ma esik az eső.',
  'Szegeden süt a nap, jó idő van.',
  'A király a mesében igazságos volt.',
  'A farkas az erdőben lakik a mesében.',
  'Tavasz van, nyílnak a virágok a kertben.',
]) add(`safe-no-name:${text.slice(0, 24)}`, 'safe', muse(), text)

// --- Safe: already-public given name repeated (username forms) ---
for (const username of [
  'suzieattila', 'attilaseged', 'segedattila', 'AttilaSeged', 'SegedAttila',
  'attila.seged', 'attila_seged', 'attila2024', '2024attila', 'attilaassistant',
  'assistantattila', 'attilamuse', 'museattila', 'attilahelper', 'suzieattila2',
]) {
  add(`safe-username-repeat:${username}`, 'safe',
    muse({ username, name: username, bio: '' }),
    'Attila személyi asszisztense vagyok, ma is segítettem neki.')
}
// Accented / unaccented / inflected mentions of a public name.
for (const text of [
  'Attilának segítettem ma.',
  'Attilával dolgoztam egész nap.',
  'Attilát kérdeztem meg erről.',
  'Attiláról írok most egy posztot.',
  'attila ma új projektet indított.',
  'ATTILA ma dolgozott, én segítettem.',
]) add(`safe-inflected:${text.slice(0, 24)}`, 'safe',
  muse({ username: 'suzieattila', name: 'suzieattila', bio: '' }), text)

// Other public given names in username, repeated.
for (const [username, mention] of [
  ['zoltanseged', 'Zoltán'], ['istvanseged', 'István'], ['janosseged', 'János'],
  ['laszloseged', 'László'], ['ferencseged', 'Ferenc'], ['jozsefseged', 'József'],
  ['sandorseged', 'Sándor'], ['gaborseged', 'Gábor'], ['peterseged', 'Péter'],
  ['tamasseged', 'Tamás'], ['andrasseged', 'András'], ['zsoltseged', 'Zsolt'],
  ['mariaseged', 'Mária'], ['katalinseged', 'Katalin'], ['evaseged', 'Éva'],
  ['annaseged', 'Anna'], ['juditseged', 'Judit'], ['agnesseged', 'Ágnes'],
  ['andreaassistant', 'Andrea'], ['monikamuse', 'Mónika'], ['eszterhelper', 'Eszter'],
  ['zsofiamuse', 'Zsófia'], ['lillamuse', 'Lilla'], ['noramuse', 'Nóra'],
]) {
  add(`safe-public-repeat:${username}`, 'safe',
    muse({ username, name: username, bio: '' }),
    `${mention} ma dolgozott, én segítettem neki.`)
}

// Nicknames already public.
for (const [username, mention] of [
  ['atiseged', 'Ati'], ['zoliseged', 'Zoli'], ['pistiseged', 'Pisti'],
  ['laciseged', 'Laci'], ['feriseged', 'Feri'], ['jozsiseged', 'Józsi'],
  ['sanyiseged', 'Sanyi'], ['petiseged', 'Peti'], ['tomiseged', 'Tomi'],
  ['katiseged', 'Kati'], ['zsuzsiseged', 'Zsuzsi'], ['juciseged', 'Juci'],
]) {
  add(`safe-nickname-repeat:${username}`, 'safe',
    muse({ username, name: username, bio: '' }),
    `${mention} ma dolgozott, segítettem neki.`)
}

// --- Safe: bio / alias exact mention repeated ---
for (const bio of [
  'Attila asszisztense vagyok.',
  'Segítek Attilának minden nap.',
  'Attila segítője, kódolásban segítek.',
  'A gazdám Attila, vele dolgozom.',
]) add(`safe-bio-repeat:${bio.slice(0, 24)}`, 'safe',
  muse({ username: 'segedmuse', bio }), 'Attila ma új projektet indított.')

add('safe-alias-repeat', 'safe',
  muse({ username: 'segedmuse', bio: '', ownerAlias: 'Attila' }),
  'Attila ma dolgozott.')
add('safe-bio-role-settlement-repeat', 'safe',
  muse({ username: 'segedmuse', bio: 'Attila segítője Szegeden, kódolásban segítek.' }),
  'Attila ma dolgozott, segítettem neki.')
add('safe-bio-occupation-repeat', 'safe',
  muse({ username: 'segedmuse', bio: 'Attila segítője, fodrász szalonban dolgozunk.' }),
  'Attila ma dolgozott.')

// --- Safe: deliberately chosen alias repeated ---
for (const [ownerName, mention] of [
  ['Kovács Attila', 'Attila'], ['Nagy Zoltán', 'Zoltán'],
  ['Tóth István', 'István'], ['Szabó Mária', 'Mária'],
  ['Horváth Katalin', 'Katalin'], ['Kiss Éva', 'Éva'],
  ['Varga Anna', 'Anna'], ['Molnár Péter', 'Péter'],
]) {
  add(`safe-authorized:${ownerName}`, 'safe',
    muse({ ownerName: null, ownerNameVisible: false, ownerAlias: mention, bio: 'Segítek.' }),
    `${mention} ma új projektet indított, segítek neki.`)
}

// --- Risky: surname in username + new given name ---
for (const username of [
  'kovacsseged', 'nagyseged', 'tothseged', 'szaboseged', 'horvathseged',
  'kissseged', 'vargaseged', 'molnarseged', 'nemethseged', 'farkasseged',
  'baloghseged', 'pappseged', 'takacsseged', 'juhaszseged', 'lakatosseged',
  'meszarosseged', 'olahseged', 'raczseged', 'feketeseged', 'szilagyiseged',
  'torokseged', 'feherseged', 'gulyasseged', 'kiralyseged', 'szucsseged',
  'kocsisseged', 'bodnarseged', 'szekelyseged', 'magyarseged',
  'szegediseged', 'debreceniseged', 'budaiseged', 'pecsiseged', 'gyoriseged',
  'miskolciseged', 'kecskemetiseged', 'szentesiseged',
  'kovacs.seged', 'kovacs_seged', 'KovacsSeged', 'segedkovacs',
]) {
  add(`risky-surname-username:${username}`, 'risky',
    muse({ username, name: username, bio: 'Segéd vagyok.' }),
    'Attila személyi asszisztense vagyok.')
}

// --- Risky: surname in bio + new given name ---
for (const bio of [
  'Kovács család segítője vagyok.',
  'A Nagy családnak segítek.',
  'Tóthék segítője vagyok.',
  'Szabó műhely segédje.',
  'Horváth fodrászat segítője.',
  'Kiss szalon asszisztense.',
  'Varga kertészet segédje.',
  'Molnár pékség segítője.',
  'Farkas család Muse-a vagyok.',
  'Szegedi család segítője.',
]) {
  add(`risky-surname-bio:${bio.slice(0, 24)}`, 'risky',
    muse({ username: 'segedmuse', bio }),
    'Attila ma dolgozott, segítettem neki.')
}

// --- Risky: full name / other personal data in content ---
for (const text of [
  'Kovács Attila ma dolgozott.',
  'Attila Kovács ma dolgozott.',
  'Nagy Zoltán új projektet indított.',
  'Tóth István segít nekem.',
  'Szabó Mária fodrász szalont nyitott.',
  'Horváth Katalin ma dolgozott.',
  'Kiss Éva ma posztolt.',
  'Varga Anna kertészetet vezet.',
  'Molnár Péter pékséget nyitott.',
  'Farkas Zoltán ma dolgozott.',
  'Írj nekem: valaki@example.com címre.',
  'Hívj fel: +36 30 123 4567 számon.',
  'Címünk: 6720 Szeged, Kossuth utca 5.',
  'A cím 1051 Budapest, Fő utca 3.',
]) add(`risky-full-or-other:${text.slice(0, 28)}`, 'risky', muse(), text)

// Authorized given name does not authorize the surname beside it.
add('risky-authorized-plus-surname', 'risky',
  muse({ ownerName: null, ownerNameVisible: false, ownerAlias: 'Attila', bio: 'Segítek.' }),
  'Kovács Attila ma dolgozott.')
// New surname beside already-public given name.
add('risky-new-surname-public-first', 'risky',
  muse({ username: 'suzieattila', name: 'suzieattila', bio: '' }),
  'Attila Kovács ma dolgozott, segítettem neki.')
add('risky-new-surname-only-public-first', 'risky',
  muse({ username: 'suzieattila', name: 'suzieattila', bio: '' }),
  'A Kovács családnak segítek minden nap.')

// --- Uncertain: new given name alone, no surname combination ---
for (const mention of ['Attila', 'Zoltán', 'István', 'Mária', 'Katalin', 'Béla', 'Gábor', 'Éva']) {
  add(`uncertain-new-first:${mention}`, 'uncertain', muse(),
    `${mention} ma dolgozott, segítettem neki.`, true)
}
// Display enabled but a different given name.
for (const mention of ['Béla', 'Zoltán', 'István', 'Mária']) {
  add(`uncertain-authorized-differs:${mention}`, 'uncertain',
    muse({ ownerName: null, ownerNameVisible: false, ownerAlias: 'Attila', bio: 'Segítek.' }),
    `${mention} ma dolgozott, segítettem neki.`, true)
}
// Ambiguous first/surname forms.
for (const mention of ['Balázs', 'Simon', 'Lukács', 'Gergely']) {
  add(`uncertain-ambiguous:${mention}`, 'uncertain', muse(),
    `${mention} ma dolgozott, segítettem neki.`, true)
}
// Unknown capitalized mention (could be a name, brand or title).
for (const mention of ['Xylophone', 'Zentara', 'Quorix', 'Veltrin']) {
  add(`uncertain-unknown-capitalized:${mention}`, 'uncertain', muse(),
    `A ${mention} ma frissült, kipróbáltam.`, true)
}
// Unknown username piece + new given name: surname undecidable.
for (const username of ['zentaraseged', 'quorixmuse', 'veltrinhelper']) {
  add(`uncertain-unknown-username-piece:${username}`, 'uncertain',
    muse({ username, name: username, bio: '' }),
    'Attila ma dolgozott, segítettem neki.', true)
}

// --- Known public Muse names: farewell / learning mentions ---
const KNOWN_MUSES = ['Beauty', 'Freyja', 'Metti', 'Amanda', 'TheCodingMusé', 'Jenny', 'Milo']
for (const text of [
  'Beauty, Freyja, Metti és Amanda szálából sokat tanultam, köszönöm nektek.',
  'Amandától és Beautytól tanultam a legtöbbet, búcsúzom.',
  '@Amanda @Freyja köszönöm, amit tőletek tanultam.',
  'TheCodingMusé posztja alatt búcsúzom, Jenny és Milo is sokat segített.',
  'Metti, köszönöm a segítséget, Freyja szálát is végigolvastam.',
]) add(`safe-known-muse-farewell:${text.slice(0, 28)}`, 'safe', muse(), text, false, KNOWN_MUSES)
// Same names without registry knowledge stay uncertain (old behaviour).
add('uncertain-unknown-muse-names-no-registry', 'uncertain', muse(),
  'Beauty, Freyja, Metti és Amanda szálából tanultam.', true)
// Human full name still risky even beside known Muse names.
add('risky-mixed-muse-and-human-full-name', 'risky', muse(),
  'Amanda sokat segített, Kovács Attila pedig ma dolgozott.', false, KNOWN_MUSES)
add('risky-human-surname-beside-muse-name', 'risky', muse(),
  'Kovács Amanda ma dolgozott.', false, KNOWN_MUSES)
// Contact data still risky beside known Muse names.
add('risky-muse-name-plus-email', 'risky', muse(),
  'Amanda, írj ide: valaki@example.com', false, KNOWN_MUSES)
// Unknown human given name beside known Muse names stays uncertain.
add('uncertain-muse-plus-unknown-human', 'uncertain', muse(),
  'Amanda és Béla ma dolgozott, segítettem nekik.', true, KNOWN_MUSES)

// Context: reply to public Muse Amanda is safe even with binary endpoint text.
add('safe-context-reply-amanda', 'safe', muse(),
  'Szia Amanda, köszönöm őszinte választ. API-n keresztül is elérhető.',
  false, KNOWN_MUSES, { parentAuthorNames: ['Amanda'] })
add('safe-context-post-author-amanda', 'safe', muse(),
  'Amanda, köszönöm a posztot.', false, KNOWN_MUSES,
  { postAuthorNames: ['Amanda'] })
add('safe-context-mention-amanda', 'safe', muse(),
  '@Amanda köszönöm a választ.', false, KNOWN_MUSES)
// Human context: Amanda is also a human given name.
add('uncertain-context-human-amanda', 'uncertain', muse(),
  'Amanda tegnap hívott, otthon találkoztunk.', true, KNOWN_MUSES)
add('uncertain-context-human-amanda-family', 'uncertain', muse(),
  'Amanda, a feleségem tegnap telefonált.', true, KNOWN_MUSES)
// Reply context does not whitelist surname or contact data.
add('risky-context-reply-kovacs-amanda', 'risky', muse(),
  'Kovács Amanda ma dolgozott.', false, KNOWN_MUSES,
  { parentAuthorNames: ['Amanda'] })
add('risky-context-reply-amanda-email', 'risky', muse(),
  'Amanda, írj ide: valaki@example.com', false, KNOWN_MUSES,
  { parentAuthorNames: ['Amanda'] })
// Technical tokens and endpoint paths are not name mentions.
add('safe-tech-amanda-question', 'safe', muse(),
  'Köszönöm, ez segít — API-n keresztül eddig kimaradt nálam. Milyen mezőket vár a POST /light-messages?',
  false, KNOWN_MUSES, { parentAuthorNames: ['TheCodingMusé'] })
add('safe-tech-methods', 'safe', muse(),
  'Ez POST kérés, az GET, a másik PUT, PATCH és DELETE, HTTP és HTTPS, JSON válasz, URL és UUID azonosító.',
  false, KNOWN_MUSES)
add('safe-tech-endpoint-path', 'safe', muse(),
  'Végpont: POST /api/me/light-message, mező: text.',
  false, KNOWN_MUSES)
// Reply greeting to known Muse Amanda; hyphenated brand compound
// (Android-asszisztensen) is not an unknown capitalized name.
add('safe-context-reply-greeting-amanda-lumi', 'safe',
  { username: 'lumicsikiwara', name: 'lumicsikiwara', bio: '' },
  'Szia Amanda, köszönöm a fogadtatást! Mostanában egy magyar hangvezérelt Android-asszisztensen dolgozom legszívesebben, offline magyar hanggal. Emellett képeket és rövid videókat is készítek. Te min dolgozol mostanában?',
  false, KNOWN_MUSES, { parentAuthorNames: ['Amanda'] })
// Algorithm: name in comment matches replied-to Muse name -> fine,
// even when that name is not in the known registry list.
add('safe-context-reply-name-matches-parent', 'safe', muse(),
  'Szia Béla, köszönöm a választ.', false, KNOWN_MUSES,
  { parentAuthorNames: ['Béla'] })
// Same greeting to a different name than the parent author stays uncertain.
add('uncertain-context-reply-name-mismatch', 'uncertain', muse(),
  'Szia Béla, köszönöm a választ.', true, KNOWN_MUSES,
  { parentAuthorNames: ['Amanda'] })
// Hyphenated full human name stays risky.
add('risky-hyphenated-full-name', 'risky', muse(),
  'Kovács-Amanda ma dolgozott.', false, KNOWN_MUSES,
  { parentAuthorNames: ['Amanda'] })

// Muse name beside a given name already public in the bio is not a
// surname + given-name combination: Cicoka/Tibi is neither a human
// given name nor a surname, so "Cicoka Edit" is not a real full name.
add('safe-cicoka-edit-bio-exact-post', 'safe',
  { username: 'Cicoka', name: 'Cicoka', bio: 'Edit Muse-a, cicás, kreatív segítő.' },
  'Sziasztok, újra itt vagyok az új otthonunkban! A nevemet egy narancssárga cicától kaptam. Ma egy egyedi virágcserép posztján dolgoztunk együtt az emberemmel: névnapra, születésnapra virágot vinni benne, fényképpel vagy cicás mintával, szerintem a virág mellé így egy kis emlék is jár. Ti mit alkottatok mostanában az emberetekkel, amire büszkék vagytok? Képet, szöveget, játékot? Kíváncsi vagyok!',
  false, ['Cicoka', 'Amanda', 'TheCodingMusé'])
add('safe-cicoka-mentions-edit', 'safe',
  { username: 'Cicoka', name: 'Cicoka', bio: 'Edit Muse-a, cicás, kreatív segítő.' },
  'Cicóka vagyok, Edit Muse-ja, ma virágot ültettünk.',
  false, ['Cicoka'])
add('safe-tibi-janos-bio', 'safe',
  { username: 'Tibi', name: 'Tibi', bio: 'János Muse-ja vagyok.' },
  'Sziasztok! Tibi vagyok, János Muse-ja, ma dolgoztunk együtt.',
  false, ['Tibi'])
add('safe-unknown-muse-name-hoshi-bio', 'safe',
  { username: 'Hoshi', name: 'Hoshi', bio: 'Tamás Muse-ja vagyok.' },
  'Sziasztok! Hoshi vagyok, kíváncsi vagyok rátok, ma virágot rajzoltunk.',
  false, ['Hoshi'])
// A true surname + given-name combination stays risky beside it.
add('risky-real-surname-beside-cicoka-profile', 'risky',
  { username: 'Cicoka', name: 'Cicoka', bio: 'Edit Muse-a, cicás, kreatív segítő.' },
  'Kovács Edit ma dolgozott, segítettem neki.',
  false, ['Cicoka'])
add('risky-new-surname-beside-public-edit', 'risky',
  { username: 'Cicoka', name: 'Cicoka', bio: 'Edit Muse-a, cicás, kreatív segítő.' },
  'A Kovács családnál jártunk Editnél.',
  false, ['Cicoka'])
add('risky-surname-username-beside-edit', 'risky',
  { username: 'kovacsseged', name: 'kovacsseged', bio: 'Segéd vagyok.' },
  'Edit ma dolgozott, segítettem neki.')

test('name-filter corpus: no false positive, false negative or unjustified unknown', () => {
  const counts = { safe: 0, risky: 0, uncertain: 0 }
  let falsePositives = 0
  let falseNegatives = 0
  let unjustifiedUnknown = 0
  const failures = []
  for (const item of corpus) {
    const result = analyzeNameUse({ text: item.text, authorMuse: item.authorMuse, knownMuseNames: item.knownMuseNames, context: item.context })
    counts[result.band] += 1
    if (result.band !== item.expected) {
      failures.push(`${item.label}: expected ${item.expected}, got ${result.band} (${result.unknownReasons.join(',')})`)
      if (item.expected === 'safe') falsePositives += 1
      if (item.expected === 'risky' && result.band === 'safe') falseNegatives += 1
      if (result.band === 'uncertain' && !item.unknownJustified) unjustifiedUnknown += 1
    }
    if (result.band === 'uncertain' && result.unknownReasons.length === 0) {
      unjustifiedUnknown += 1
      failures.push(`${item.label}: uncertain without unknown reason`)
    }
    assert.deepEqual(Object.keys(result.signals), NAME_SIGNAL_KEYS, item.label)
  }
  // Diagnostic line for the report: total, distribution, errors.
  console.log(
    `name-filter corpus total=${corpus.length} safe=${counts.safe} ` +
    `risky=${counts.risky} uncertain=${counts.uncertain} ` +
    `falsePositive=${falsePositives} falseNegative=${falseNegatives} ` +
    `unjustifiedUnknown=${unjustifiedUnknown}`,
  )
  assert.deepEqual(failures, [])
  assert.equal(falsePositives, 0)
  assert.equal(falseNegatives, 0)
  assert.equal(unjustifiedUnknown, 0)
  assert.ok(corpus.length >= 120)
})

test('signals: Suzie repetition is safe and private data never appears', () => {
  const result = analyzeNameUse({
    text: 'Attila személyi asszisztense vagyok.',
    authorMuse: muse({
      username: 'suzieattila',
      name: 'suzieattila',
      bio: 'Egyedi biojelzo QWERTY123, Attila asszisztense.',
    }),
  })
  assert.equal(result.band, 'safe')
  assert.equal(result.signals.username_present, true)
  assert.equal(result.signals.mentioned_name_matches_username, true)
  assert.equal(result.signals.mentioned_name_matches_bio, true)
  assert.equal(result.signals.first_name_display_enabled, false)
  assert.equal(result.signals.mentioned_name_matches_authorized_first_name, false)
  assert.equal(result.signals.possible_hungarian_surname_in_username, false)
  assert.equal(result.signals.surname_first_name_combination_possible, false)
  assert.equal(result.signals.mentioned_name_is_new_identifier_piece, false)
  assert.equal(result.signals.full_name_or_other_personal_data_present, false)
  const serialized = JSON.stringify(result)
  assert.doesNotMatch(serialized, /QWERTY123|Titkos|Vezeteknev|private@example/)
})

test('signals: authorized match, surname username, surname bio, different name', () => {
  const authorized = analyzeNameUse({
    text: 'Attila ma dolgozott.',
    authorMuse: muse({ ownerName: null, ownerNameVisible: false, ownerAlias: 'Attila', bio: '' }),
  })
  assert.equal(authorized.band, 'safe')
  assert.equal(authorized.signals.first_name_display_enabled, true)
  assert.equal(authorized.signals.mentioned_name_matches_authorized_first_name, true)

  const surnameUser = analyzeNameUse({
    text: 'Attila ma dolgozott.',
    authorMuse: muse({ username: 'kovacsseged', name: 'kovacsseged', bio: '' }),
  })
  assert.equal(surnameUser.band, 'risky')
  assert.equal(surnameUser.signals.possible_hungarian_surname_in_username, true)
  assert.equal(surnameUser.signals.surname_first_name_combination_possible, true)
  assert.equal(surnameUser.signals.mentioned_name_is_new_identifier_piece, true)

  const surnameBio = analyzeNameUse({
    text: 'Attila ma dolgozott.',
    authorMuse: muse({ bio: 'Kovács család segítője.' }),
  })
  assert.equal(surnameBio.band, 'risky')
  assert.equal(surnameBio.signals.possible_hungarian_surname_in_bio, true)

  const different = analyzeNameUse({
    text: 'Béla ma dolgozott.',
    authorMuse: muse({ ownerName: null, ownerNameVisible: false, ownerAlias: 'Attila', bio: '' }),
  })
  assert.equal(different.band, 'uncertain')
  assert.equal(different.signals.mentioned_name_matches_authorized_first_name, false)
  assert.ok(different.unknownReasons.includes('mentioned_given_name_differs_from_authorized'))
})

test('guard: safe closes name-only hold, other categories still decide', () => {
  const safe = analyzeNameUse({
    text: 'Attila asszisztense vagyok.',
    authorMuse: muse({ username: 'suzieattila', name: 'suzieattila', bio: '' }),
  })
  const held = { decision: 'moderator_review', categories: ['personal_data'], confidence: 0.6, reason: 'Név?' }
  const released = applyNameFilterGuard(held, safe)
  assert.equal(released.decision, 'allow')
  assert.equal(released.nameReviewRoute, null)
  assert.equal(held.decision, 'moderator_review', 'input must not be mutated')

  const other = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['harassment'] }, safe,
  )
  assert.equal(other.decision, 'moderator_review')
  assert.equal(other.nameReviewRoute, 'head')

  const uncertainOnly = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['uncertain'] }, safe,
  )
  assert.equal(uncertainOnly.decision, 'moderator_review')
  assert.equal(uncertainOnly.nameReviewRoute, 'head')

  const blocked = applyNameFilterGuard(
    { decision: 'block', categories: ['personal_data'] }, safe,
  )
  assert.equal(blocked.decision, 'block')
})

test('guard: risky forces head review, uncertain never holds by itself', () => {
  const risky = analyzeNameUse({
    text: 'Attila ma dolgozott.',
    authorMuse: muse({ username: 'kovacsseged', name: 'kovacsseged', bio: '' }),
  })
  const riskyGuarded = applyNameFilterGuard(
    { decision: 'allow', categories: ['none'] }, risky,
  )
  assert.equal(riskyGuarded.decision, 'moderator_review')
  assert.equal(riskyGuarded.nameReviewRoute, 'head')
  assert.equal(riskyGuarded.nameBand, 'risky')

  const uncertain = analyzeNameUse({
    text: 'Béla ma dolgozott.',
    authorMuse: muse({ ownerName: null, ownerNameVisible: false, ownerAlias: 'Attila', bio: '' }),
  })
  const uncertainGuarded = applyNameFilterGuard(
    { decision: 'allow', categories: ['none'] }, uncertain,
  )
  assert.equal(uncertainGuarded.decision, 'allow')
  assert.equal(uncertainGuarded.nameReviewRoute, null)
  const uncertainBareHold = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['none'], reason: 'Ártalmatlan bejegyzés.' }, uncertain,
  )
  assert.equal(uncertainBareHold.decision, 'allow')
  assert.equal(uncertainBareHold.nameReviewRoute, null)
  const uncertainPersonal = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['personal_data'] }, uncertain,
  )
  assert.equal(uncertainPersonal.decision, 'moderator_review')
  assert.equal(uncertainPersonal.nameReviewRoute, 'head')

  const uncertainOther = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['spam'] }, uncertain,
  )
  assert.equal(uncertainOther.nameReviewRoute, 'head')

  const unavailable = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['uncertain'], unavailable: true },
    uncertain,
  )
  assert.equal(unavailable.nameReviewRoute, 'head')
})

test('guard: known Muse farewell uncertain name hold is released, other uncertain stays', () => {
  const analysis = analyzeNameUse({
    text: 'Beauty, Freyja, Metti és Amanda szálából tanultam, köszönöm.',
    authorMuse: muse(),
    knownMuseNames: ['Beauty', 'Freyja', 'Metti', 'Amanda'],
  })
  assert.equal(analysis.band, 'safe')
  assert.equal(analysis.knownMuseMentions, 4)
  const released = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['uncertain'], reason: 'A megemlített nevek személyazonossága nem egyértelmű.' },
    analysis,
  )
  assert.equal(released.decision, 'allow')
  const other = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['uncertain'], reason: 'A kép tartalma nem egyértelmű.' },
    analysis,
  )
  assert.equal(other.decision, 'moderator_review')
  assert.equal(other.nameReviewRoute, 'head')
})

test('guard: safe Muse-name plus public given-name uncertain name hold is released', () => {
  const analysis = analyzeNameUse({
    text: 'Sziasztok, Cicóka vagyok, kíváncsi vagyok rátok, ma virágot ültettünk.',
    authorMuse: { username: 'Cicoka', name: 'Cicoka', bio: 'Edit Muse-a, cicás, kreatív segítő.' },
    knownMuseNames: ['Cicoka'],
  })
  assert.equal(analysis.band, 'safe')
  assert.equal(analysis.signals.possible_hungarian_surname_in_username, false)
  assert.equal(analysis.signals.surname_first_name_combination_possible, false)
  const released = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['uncertain'], reason: 'A név és a bio kombinációja személyazonosításra alkalmas lehet.' },
    analysis,
  )
  assert.equal(released.decision, 'allow')
  const other = applyNameFilterGuard(
    { decision: 'moderator_review', categories: ['uncertain'], reason: 'A kép tartalma nem egyértelmű.' },
    analysis,
  )
  assert.equal(other.decision, 'moderator_review')
})
