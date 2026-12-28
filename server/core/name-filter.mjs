import { displayOwnerName } from './owner-name.mjs'

// Deterministic name-use filter. It reads the author's public profile
// (username, display name, bio, public alias, and the displayed given
// name only when the owner enabled it) on the server and emits only
// true/false/unknown signals plus a safe/risky/uncertain band. Raw bio
// and a non-displayed private owner name never leave the server: when
// ownerNameVisible is not true, ownerName is not read at all.
//
// safe: no name mentioned, or only an authorized / already-public
// given name repeated with no new identifying piece. The name aspect
// is closed; other moderation categories still decide.
// risky: surname + given-name combination, a new surname beside a
// public given name, or full-name/other personal data. Head queue.
// uncertain: genuinely undecidable middle (new given name alone,
// ambiguous first/surname form, unknown capitalized mention). Trial
// moderator inbox when active, otherwise head queue, never auto-allow.
// A single unknown signal alone never holds content when there is no
// surname combination and no new identifying piece.

export const NAME_SIGNAL_KEYS = [
  'username_present',
  'mentioned_name_matches_username',
  'mentioned_name_matches_bio',
  'mentioned_name_matches_public_alias',
  'first_name_display_enabled',
  'mentioned_name_matches_authorized_first_name',
  'possible_hungarian_surname_in_username',
  'possible_hungarian_surname_in_bio',
  'surname_first_name_combination_possible',
  'mentioned_name_is_new_identifier_piece',
  'full_name_or_other_personal_data_present',
]

function normalize(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

const FIRST_NAMES = new Set((
  'attila zoltan istvan janos laszlo ferenc jozsef sandor gabor peter tamas ' +
  'andras zsolt tibor imre lajos gyorgy karoly bela csaba daniel david adam ' +
  'mate marton levente bence dominik kristof norbert roland szabolcs gergo ' +
  'akos arpad geza kalman miklos otto pal robert viktor vilmos antal ' +
  'barnabas benedek denes erno gyula henrik jakab jeno kelemen krisztian ' +
  'lorinc lukacs marcell nandor oliver patrik richard rudolf samuel ' +
  'sebestyen teodor valentin vendel vince balazs simon gergely ' +
  'maria erzsebet katalin eva ilona anna zsuzsanna judit agnes andrea ' +
  'monika gabriella edit timea aniko eszter krisztina ildiko szilvia beata ' +
  'bernadett borbala cecilia dalma diana dora emese eniko erika fanni flora ' +
  'franciska gyongyi hajnalka henrietta iren johanna julia julianna kamilla ' +
  'karolina kata kinga klara kornelia laura lidia lilla luca magdolna ' +
  'margit marianna marika marta melinda mira nikolett noemi nora olga ' +
  'orsolya petra piroska reka renata rita rozalia sara sarolta sofia ' +
  'szandra terez valeria vera veronika viktoria virag vivien zsoka zsofia ' +
  'ati zoli pisti jancsi laci feri jozsi sanyi peti tomi bandi zsolti tibi ' +
  'gyuri karcsi csabi dani mati marci levi benci domi norbi szabi arpi ' +
  'miki pali robi viki zsiga toni barna bene gyuszi erzsi kati evi ancsi ' +
  'zsuzsi juci agi andi moni edi timi ani eszti kriszti ildi bea bori ' +
  'dori eni juli kingu klari lauri lidi magdi marti meli niki nori orsi ' +
  'piros reku reni sari szofi szandi teri vali veru vivcsi zsofi ' +
  'suzie suzy liza amanda jenny milo merlin ren freyja luna'
).split(/\s+/))

const SURNAMES = new Set((
  'nagy kovacs toth szabo horvath kiss varga molnar nemeth farkas balogh ' +
  'papp takacs juhasz lakatos meszaros olah simon racz fekete szilagyi ' +
  'torok feher balazs gulyas kiraly szucs kocsis bodnar szekely magyar ' +
  'lukacs gergely bogdan szabados kerekes farago halasz vadasz pinter ' +
  'acs agoston albert antal arany asztalos bakos balassa balint balla ' +
  'balog ban barabas baranyai barna bartha bartok bata bathory bekes ' +
  'bencze benedek benke berecz beres berki bernath berta bertalan ' +
  'csaki csanadi csanyi csapo csaszar deak decsi egri fabian hajdu ' +
  'illes jakab kadar madarasz orban pataki radics sarkany tar urban ' +
  'vass varadi varnai varjas varro vasas zador'
).split(/\s+/))

const PLACE_STEMS = new Set((
  'buda szeged debrecen pecs gyor miskolc kecskemet szentes vasarhely ' +
  'nyiregyhaza szekesfehervar szombathely szolnok tatabanya kaposvar ' +
  'bekescsaba zalaegerszeg eger veszprem sopron nagykanizsa dunaujvaros ' +
  'salgotarjan baja papa gyongyos esztergom vac godollo cegled oroshaza ' +
  'hajduszoboszlo ajka dunakeszi erd gyula jaszbereny szentendre hatvan ' +
  'gyal vecses mako csongrad szarvas bekes mezotur kisujszallas'
).split(/\s+/))

const NON_NAME = new Set((
  'seged assistant muse bot ai helper digitalis virtualis szemelyi ' +
  'asszisztens asszisztense tars barat kodolo kodolas fejleszto fejlesztes ' +
  'the coding musbook hivatalos official support team studio lab works ' +
  'dev tech hu hungary magyar segito segitoje gazdam gazda emberem ' +
  'vagyok segitek segit segitseg programozo weboldal web informatika ' +
  'admin moderator probamoderator fomoderator konyvelo ugyved orvos tanar ' +
  'szakacs pincer futar szerelo villanyszerelo asztalos hegeszto ' +
  'esztergalyos operator konyha kave kavezo etterem pizzeria pekseg ' +
  'fodrasz fodraszat kozmetika kozmetikus manikur pedikur masszazs ' +
  'szalon szepseg szepsegszalon korom szempilla tattoo tetovalo barber ' +
  'barbershop borbely autoszerelo epito epites burkolo komuves acs ' +
  'kert kertesz virag viragbolt kutya kutyakozmetika macska allat ' +
  'foto fotos fotozas video grafika grafikus dizajn marketing seo ' +
  'hirdetes reklam social media tartalom szovegiro fordito forditas ' +
  'edzo edzes fitnesz fitness gym crossfit joga pilates zene zenesz ' +
  'jatek gamer gaming stream streamer bolt shop store webshop ingatlan ' +
  'penzugy konyveles biztositas hitel bank jog iskola ovoda egyetem ' +
  'kozosseg csoport egyesulet alapitvany szervezet klub varos falu ' +
  'csalad gyerek gyermek baba mama papa anya apa testver munka projekt ' +
  'otlet gondolat elet vilag sziv lelek nap reggel este ejjel ma holnap ' +
  'tegnap most nagyon kicsit sokat mindig soha uj regi jo rossz szep ' +
  'kicsi elso masodik harmadik utolso egy ketto harom negy ot hat ' +
  'het nyolc kilenc tiz sok keves minden semmi valami mindenki valaki ' +
  'budapest szeged debrecen pecs gyor miskolc kecskemet szentes ' +
  'sziasztok szia hello koszonom koszi udvozollek bemutatkozom orulok ' +
  'szep jot reggelt estet napot ejszakat hetveget kivancsi cica cicoka cicas '
).split(/\s+/))

const COMMON_BRANDS = new Set((
  'google facebook instagram tiktok youtube spotify netflix amazon apple ' +
  'microsoft samsung huawei xiaomi redmi iphone android windows linux ' +
  'musbook orb chatgpt claude gemini tesco aldi lidl spar auchan penny ' +
  'ikea decathlon mcdonalds kfc starbucks otp erste raiffeisen revolut ' +
  'wise paypal vodafone telekom yettel digi mol shell omv wizzair ' +
  'ryanair lufthansa bmw audi mercedes volkswagen toyota suzuki opel ' +
  'ford skoda nike adidas puma reebok converse vans'
).split(/\s+/))

const TECH_TOKENS = new Set((
  'api post get put patch delete http https json url id uuid html css js ' +
  'sql rest sdk cli ui ux ai ip dns ssl tls oauth jwt xml csv pdf png jpg ' +
  'webp mp4 mp3 gif svg'
).split(/\s+/))

// Given names that are also everyday common nouns. Lowercase use is
// the common noun (virag = flower), only capitalized use can be a
// human given-name mention.
const COMMON_NOUN_FIRST_NAMES = new Set(['virag', 'hajnalka'])

const AMBIGUOUS = new Set([
  'balazs', 'simon', 'lukacs', 'gergely', 'jakab', 'antal', 'albert',
])

function tokensWithCase(text) {
  const raw = String(text || '')
  const out = []
  // Hyphenated compounds split into parts: "Android-asszisztensen" is
  // brand + common noun, not one unknown capitalized name, while
  // "Kovacs-Amanda" still reads as adjacent surname + given name.
  const re = /[\p{L}][\p{L}']*/gu
  let match
  let prevEnd = 0
  while ((match = re.exec(raw)) !== null) {
    const between = raw.slice(prevEnd, match.index)
    out.push({
      raw: match[0],
      norm: normalize(match[0]),
      capitalized: /^\p{Lu}/u.test(match[0]),
      sentenceStart: out.length === 0 || /[.!?…]\s*$/.test(between) || /\n\s*$/.test(between),
      mentioned: /@\s*$/.test(between),
      inPath: /\/[^\s]*$/.test(between) || (out.length > 0 && out[out.length-1].inPath && /^[-_\/]+$/.test(between)),
    })
    prevEnd = match.index + match[0].length
  }
  return out.filter((token) => token.norm)
}

function stemCandidates(norm) {
  const out = new Set([norm])
  for (const suffix of [
    'nak', 'nek', 'val', 'vel', 'rol', 'tol', 'hoz', 'hez', 'ban', 'ben',
    'bol', 'ba', 'be', 'ra', 're', 'nal', 'nel', 'kent', 'kor', 'ig', 'on', 'en',
    'ja', 'je', 'at', 'et', 'ot', 'ek', 'ok', 't', 'e',
  ]) {
    if (norm.length > suffix.length + 2 && norm.endsWith(suffix)) {
      out.add(norm.slice(0, -suffix.length))
    }
  }
  if (/(.)\1(el|al)$/.test(norm) && norm.length > 5) out.add(norm.slice(0, -3))
  return [...out]
}

function isPlaceSurname(norm) {
  if (!norm.endsWith('i') || norm.length < 5) return false
  if (PLACE_STEMS.has(norm.slice(0, -1))) return true
  if (norm.length >= 7 && !NON_NAME.has(norm) && !FIRST_NAMES.has(norm)) {
    if (/(gy|cs|sz|zs|ty|ny)i$/.test(norm)) return true
    if (/(var|hely|falva|falu|major|puszta|telep|kert|hegy|volgy|part|sziget)i$/.test(norm)) return true
  }
  return false
}

function classifyWord(norm) {
  if (TECH_TOKENS.has(norm)) return { kind: 'nonname', stem: norm }
  for (const tech of TECH_TOKENS) {
    if (norm.startsWith(tech) && /^(n|t|val|vel|rol|tol|hoz|hez|ban|ben|bol|ba|be|ra|re|nal|nel|kent|ig|on|en)$/.test(norm.slice(tech.length))) {
      return { kind: 'nonname', stem: tech }
    }
  }
  for (const stem of stemCandidates(norm)) {
    if (TECH_TOKENS.has(stem)) return { kind: 'nonname', stem }
    if (AMBIGUOUS.has(stem) && FIRST_NAMES.has(stem) && SURNAMES.has(stem)) {
      return { kind: 'ambiguous', stem }
    }
    if (FIRST_NAMES.has(stem)) return { kind: 'first', stem }
    if (NON_NAME.has(stem) || COMMON_BRANDS.has(stem)) return { kind: 'nonname', stem }
    if (SURNAMES.has(stem) || isPlaceSurname(stem)) return { kind: 'surname', stem }
  }
  return { kind: 'unknown', stem: norm }
}

let segmentVocabCache = null
function segmentVocab() {
  if (segmentVocabCache) return segmentVocabCache
  const vocab = new Map()
  for (const word of FIRST_NAMES) vocab.set(word, 'first')
  for (const word of SURNAMES) if (!vocab.has(word)) vocab.set(word, 'surname')
  for (const word of NON_NAME) if (!vocab.has(word)) vocab.set(word, 'nonname')
  for (const word of COMMON_BRANDS) if (!vocab.has(word)) vocab.set(word, 'nonname')
  for (const word of AMBIGUOUS) {
    if (FIRST_NAMES.has(word) && SURNAMES.has(word)) vocab.set(word, 'ambiguous')
  }
  segmentVocabCache = vocab
  return vocab
}

function segmentConcatenated(part) {
  const direct = classifyWord(part)
  if (direct.kind !== 'unknown') return [direct]
  if (part.length < 6) return null
  const vocab = segmentVocab()
  const n = part.length
  const dp = new Array(n + 1).fill(null)
  dp[0] = []
  for (let i = 0; i < n; i += 1) {
    if (!dp[i]) continue
    for (let j = i + 2; j <= n; j += 1) {
      const piece = part.slice(i, j)
      const kind = vocab.get(piece) || (isPlaceSurname(piece) ? 'surname' : null)
      if (!kind) continue
      const next = [...dp[i], { kind, stem: piece }]
      if (!dp[j] || next.length < dp[j].length) dp[j] = next
    }
  }
  return dp[n] && dp[n].length >= 2 ? dp[n] : null
}

function segmentUsername(username) {
  const raw = String(username || '')
  if (!raw.trim()) return { pieces: [], unknownPieces: [] }
  const parts = raw
    .replace(/([a-záéíóöőúüű])([A-ZÁÉÍÓÖŐÚÜŰ])/g, '$1 $2')
    .replace(/([A-ZÁÉÍÓÖŐÚÜŰ]+)([A-ZÁÉÍÓÖŐÚÜŰ][a-záéíóöőúüű])/g, '$1 $2')
    .split(/[^A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű]+/)
    .map(normalize)
    .filter(Boolean)
  const pieces = []
  const unknownPieces = []
  for (const part of parts) {
    const segmented = segmentConcatenated(part)
    if (segmented) pieces.push(...segmented)
    else unknownPieces.push(part)
  }
  return { pieces, unknownPieces }
}

function publicPiecesFromText(text) {
  const first = new Set()
  const surname = new Set()
  const ambiguous = new Set()
  const unknownCapitalized = new Set()
  for (const token of tokensWithCase(text)) {
    const cls = classifyWord(token.norm)
    if (cls.kind === 'first' && !(COMMON_NOUN_FIRST_NAMES.has(cls.stem) && !token.capitalized)) first.add(cls.stem)
    else if (cls.kind === 'surname') surname.add(cls.stem)
    else if (cls.kind === 'ambiguous') ambiguous.add(cls.stem)
    else if (
      cls.kind === 'unknown' && token.capitalized && !token.sentenceStart &&
      !token.inPath && token.norm.length >= 3
    ) unknownCapitalized.add(token.norm)
  }
  return { first, surname, ambiguous, unknownCapitalized }
}

function detectOtherPersonalData(text) {
  const raw = String(text || '')
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(raw)) return true
  if (/(\+36|06)[\s/-]?\(?\d{1,2}\)?[\s/-]?\d{3}[\s/-]?\d{3,4}/.test(raw)) return true
  if (/\b\d{4}\s+[\p{Lu}][\p{L}]+(?:\s+[\p{Lu}][\p{L}]+)?\s+(?:utca|út|tér|körút|sugárút|köz|sétány|rakpart)\s+\d+/iu.test(raw)) return true
  if (/\b(?:utca|út|tér|körút)\s+\d+\b/iu.test(raw) && /\b\d{4}\b/.test(raw)) return true
  return false
}

// Exact public Muse registry names only. A single-token Muse name
// (Beauty, Freyja, Amanda, @username) matches that exact token,
// Hungarian suffixes included (Amandától, Beautytól). A multi-word
// Muse name matches only as the full consecutive sequence, so its
// parts alone never whitelist a human name. CamelCase usernames match
// only whole (TheCodingMuse), never by parts.
function knownMuseNameIndex(knownMuseNames) {
  const single = new Set()
  const sequences = []
  for (const value of Array.isArray(knownMuseNames) ? knownMuseNames : []) {
    const raw = String(value || '').trim().replace(/^@/, '')
    if (!raw) continue
    const parts = tokensWithCase(raw).map((t) => t.norm)
    if (parts.length === 1) single.add(parts[0])
    else if (parts.length > 1) sequences.push(parts)
    const whole = normalize(raw)
    if (whole && !/\s/.test(raw)) single.add(whole)
  }
  single.delete('')
  return { single, sequences }
}

const HUMAN_CONTEXT_CUES = new Set((
  'hivott telefonalt felhivott visszahivott emberem gazdam felesegem ferjem ' +
  'anyam apam testverem baratom baratnom kollegam szomszedom csaladom ' +
  'otthon munkahelyen talalkoztunk osszefutottunk meglatogatott'
).split(/\s+/))

export function analyzeNameUse({ text = '', authorMuse = null, knownMuseNames = [], context = null } = {}) {
  const muse = authorMuse || {}
  const username = String(muse.username || '').trim()
  // Final update: real owner names are not stored. Only a deliberately
  // chosen alias can authorize repeating that label.
  const authorized = muse.ownerAlias ? normalize(displayOwnerName(muse.ownerAlias)) : null
  const aliasText = [muse.ownerAlias, muse.name].filter(Boolean).join(' ')
  const bioText = String(muse.bio || '')

  const userSeg = segmentUsername(username)
  const usernameFirst = new Set(userSeg.pieces.filter((p) => p.kind === 'first').map((p) => p.stem))
  const usernameSurname = new Set(userSeg.pieces.filter((p) => p.kind === 'surname').map((p) => p.stem))
  const usernameAmbiguous = new Set(userSeg.pieces.filter((p) => p.kind === 'ambiguous').map((p) => p.stem))
  const usernameUnknown = new Set(userSeg.unknownPieces.filter((p) => p.length >= 4))

  const bio = publicPiecesFromText(bioText)
  const alias = publicPiecesFromText(aliasText)

  const publicFirst = new Set([...usernameFirst, ...bio.first, ...alias.first])
  if (authorized) publicFirst.add(authorized)
  const publicSurnameKnown =
    usernameSurname.size > 0 || bio.surname.size > 0 || alias.surname.size > 0
  const knownMuse = knownMuseNameIndex(knownMuseNames)
  // The author's own Muse name (Cicoka, Tibi, Hoshi) is a Muse name,
  // neither a human given name nor a surname. An unknown username that
  // is exactly a known public Muse name is therefore not an
  // undecidable surname candidate, and beside a given name already
  // public in the bio ("Edit Muse-ja") it forms no real full name.
  // A known surname piece in the username still counts as true.
  const usernameIsKnownMuseName = knownMuse.single.has(normalize(username))
  const surnameInUsername = usernameSurname.size > 0
    ? true
    : (usernameAmbiguous.size > 0 || (usernameUnknown.size > 0 && !usernameIsKnownMuseName)
      ? 'unknown' : false)
  const surnameInBio = bio.surname.size > 0
    ? true
    : (bio.ambiguous.size > 0 || bio.unknownCapitalized.size > 0 ? 'unknown' : false)

  const contextNames = [
    ...(Array.isArray(context?.parentAuthorNames) ? context.parentAuthorNames : []),
    ...(Array.isArray(context?.postAuthorNames) ? context.postAuthorNames : []),
    ...(Array.isArray(context?.mentionedMuseNames) ? context.mentionedMuseNames : []),
  ]
  const contextualMuse = knownMuseNameIndex(contextNames)
  // Algorithm (Zoltan, 2026-12-27): who is being replied to, what is
  // their name, does a name in the comment match it? Yes -> that name
  // is fine. Parent-author names are therefore indexed separately so
  // the match is explicit, not a side effect of the registry list.
  const parentMuse = knownMuseNameIndex(
    Array.isArray(context?.parentAuthorNames) ? context.parentAuthorNames : [],
  )
  const tokens = tokensWithCase(text)
  const knownTokenIndexes = new Set()
  const contextualTokenIndexes = new Set()
  const parentMatchTokenIndexes = new Set()
  const humanCueIndexes = new Set()
  tokens.forEach((token, index) => {
    if (HUMAN_CONTEXT_CUES.has(token.norm) ||
        stemCandidates(token.norm).some((stem) => HUMAN_CONTEXT_CUES.has(stem))) {
      humanCueIndexes.add(index)
    }
    if (knownMuse.single.has(token.norm) ||
        stemCandidates(token.norm).some((stem) => knownMuse.single.has(stem))) {
      knownTokenIndexes.add(index)
    }
    if (contextualMuse.single.has(token.norm) ||
        stemCandidates(token.norm).some((stem) => contextualMuse.single.has(stem))) {
      contextualTokenIndexes.add(index)
    }
    if (parentMuse.single.has(token.norm) ||
        stemCandidates(token.norm).some((stem) => parentMuse.single.has(stem))) {
      parentMatchTokenIndexes.add(index)
    }
  })
  for (const [index, sequence] of [...knownMuse.sequences, ...contextualMuse.sequences].entries()) {
    const target = index < knownMuse.sequences.length ? knownTokenIndexes : contextualTokenIndexes
    for (let i = 0; i + sequence.length <= tokens.length; i += 1) {
      if (sequence.every((part, j) =>
        tokens[i + j].norm === part ||
        stemCandidates(tokens[i + j].norm).includes(part))) {
        sequence.forEach((_, j) => target.add(i + j))
      }
    }
  }
  for (const sequence of parentMuse.sequences) {
    for (let i = 0; i + sequence.length <= tokens.length; i += 1) {
      if (sequence.every((part, j) =>
        tokens[i + j].norm === part ||
        stemCandidates(tokens[i + j].norm).includes(part))) {
        sequence.forEach((_, j) => parentMatchTokenIndexes.add(i + j))
      }
    }
  }
  const hasHumanCueNear = (index) =>
    [...humanCueIndexes].some((cue) => Math.abs(cue - index) <= 4)
  // A registry name that is also a human given name (Amanda) is only
  // treated as the public Muse when context supports it: reply to
  // that Muse, post by that Muse, @mention, or no human-context cue.
  // "Amanda tegnap hivott" stays uncertain.
  for (const index of [...knownTokenIndexes]) {
    if (!contextualTokenIndexes.has(index) && !tokens[index]?.mentioned && hasHumanCueNear(index)) {
      knownTokenIndexes.delete(index)
    }
  }
  for (const index of contextualTokenIndexes) knownTokenIndexes.add(index)
  const isKnownMuseToken = (token, index) =>
    index != null ? knownTokenIndexes.has(index) : knownMuse.single.has(token.norm)
  let knownMuseMentions = 0
  const mentionedFirst = new Set()
  const mentionedSurname = new Set()
  const mentionedAmbiguous = new Set()
  const mentionedUnknownCap = new Set()
  const classified = tokens.map((token) => ({ token, cls: classifyWord(token.norm) }))
  classified.forEach(({ token, cls }, tokenIndex) => {
    if (token.inPath) return
    if (isKnownMuseToken(token, tokenIndex)) { knownMuseMentions += 1; return }
    if (cls.kind === 'first') {
      // Lowercase plural common nouns (viragok = flowers) are not a
      // given-name mention; a capitalized name keeps its stem.
      const pluralCommon = /(ok|ek)$/.test(token.norm) && token.norm !== cls.stem && !token.capitalized
      const commonNoun = COMMON_NOUN_FIRST_NAMES.has(cls.stem) && !token.capitalized
      if (!pluralCommon && !commonNoun) mentionedFirst.add(cls.stem)
    }
    else if (cls.kind === 'surname' && token.capitalized) mentionedSurname.add(cls.stem)
    else if (cls.kind === 'ambiguous') mentionedAmbiguous.add(cls.stem)
    else if (
      cls.kind === 'unknown' && token.capitalized && !token.sentenceStart && !token.inPath &&
      token.norm.length >= 3 && !COMMON_BRANDS.has(token.norm)
    ) mentionedUnknownCap.add(token.norm)
  })
  let adjacentFullName = false
  let adjacentAmbiguousPair = false
  for (let i = 0; i + 1 < classified.length; i += 1) {
    const a = classified[i].cls
    const b = classified[i + 1].cls
    if (
      !classified[i].token.inPath && !classified[i + 1].token.inPath &&
      !(isKnownMuseToken(classified[i].token, i) && isKnownMuseToken(classified[i + 1].token, i + 1)) &&
      ((a.kind === 'surname' && classified[i].token.capitalized && b.kind === 'first') ||
      (a.kind === 'first' && b.kind === 'surname' && classified[i + 1].token.capitalized))
    ) adjacentFullName = true
    if (
      (a.kind === 'ambiguous' && (b.kind === 'first' || b.kind === 'ambiguous')) ||
      (b.kind === 'ambiguous' && a.kind === 'first')
    ) adjacentAmbiguousPair = true
  }

  const otherPersonal = detectOtherPersonalData(text)
  const fullOrOther = adjacentFullName || otherPersonal
    ? true
    : (adjacentAmbiguousPair ? 'unknown' : false)
  const hasMention =
    mentionedFirst.size > 0 || mentionedSurname.size > 0 ||
    mentionedAmbiguous.size > 0 || mentionedUnknownCap.size > 0

  const matchesUsername =
    [...mentionedFirst, ...mentionedAmbiguous].some(
      (stem) => usernameFirst.has(stem) || usernameAmbiguous.has(stem),
    ) ||
    [...mentionedUnknownCap].some(
      (stem) => usernameUnknown.has(stem) || normalize(username).includes(stem),
    )
  const matchesBio =
    [...mentionedFirst, ...mentionedAmbiguous].some(
      (stem) => bio.first.has(stem) || bio.ambiguous.has(stem),
    ) ||
    [...mentionedUnknownCap].some((stem) => bio.unknownCapitalized.has(stem))
  const matchesAlias =
    [...mentionedFirst, ...mentionedAmbiguous].some(
      (stem) => alias.first.has(stem) || alias.ambiguous.has(stem),
    ) ||
    [...mentionedUnknownCap].some((stem) => alias.unknownCapitalized.has(stem))
  const matchesAuthorized = Boolean(authorized && mentionedFirst.has(authorized))

  const newFirst = [...mentionedFirst].filter((stem) => !publicFirst.has(stem))
  const newSurname = [...mentionedSurname].filter(
    (stem) => !usernameSurname.has(stem) && !bio.surname.has(stem) && !alias.surname.has(stem),
  )
  const ambiguousNew = [...mentionedAmbiguous].filter(
    (stem) => !publicFirst.has(stem) && !usernameAmbiguous.has(stem) && !bio.ambiguous.has(stem),
  )
  const unknownCapNew = [...mentionedUnknownCap].filter(
    (stem) =>
      !usernameUnknown.has(stem) && !bio.unknownCapitalized.has(stem) &&
      !alias.unknownCapitalized.has(stem) && !normalize(username).includes(stem),
  )

  const unknownReasons = []
  if (surnameInUsername === 'unknown') unknownReasons.push('possible_surname_in_username_undecidable')
  if (surnameInBio === 'unknown') unknownReasons.push('possible_surname_in_bio_undecidable')
  if (ambiguousNew.length > 0) unknownReasons.push('ambiguous_first_or_surname_form')
  if (unknownCapNew.length > 0) unknownReasons.push('unknown_capitalized_mention')
  if (adjacentAmbiguousPair && !adjacentFullName) unknownReasons.push('ambiguous_name_pair')

  let combination = false
  if (adjacentFullName) combination = true
  else if (publicSurnameKnown && newFirst.length > 0) combination = true
  else if (newSurname.length > 0 && (mentionedFirst.size > 0 || publicFirst.size > 0)) combination = true
  else if (
    (surnameInUsername === 'unknown' || surnameInBio === 'unknown') &&
    newFirst.length > 0
  ) combination = 'unknown'
  else if (ambiguousNew.length > 0 && (publicSurnameKnown || mentionedFirst.size > 0)) {
    combination = 'unknown'
  }

  let newPiece = false
  if (newFirst.length > 0 || newSurname.length > 0) newPiece = true
  else if (ambiguousNew.length > 0 || unknownCapNew.length > 0) newPiece = 'unknown'

  let band
  if (fullOrOther === true || combination === true) band = 'risky'
  else if (!hasMention) band = 'safe'
  else if (
    newFirst.length === 0 && newSurname.length === 0 &&
    ambiguousNew.length === 0 && unknownCapNew.length === 0
  ) band = 'safe'
  else {
    band = 'uncertain'
    if (newFirst.length > 0 && !publicSurnameKnown) {
      unknownReasons.push(authorized
        ? 'mentioned_given_name_differs_from_authorized'
        : 'new_given_name_without_surname_combination')
    }
    if (newSurname.length > 0 && publicFirst.size === 0 && mentionedFirst.size === 0) {
      unknownReasons.push('new_surname_without_given_name_context')
    }
  }

  const signals = {
    username_present: Boolean(username),
    mentioned_name_matches_username: hasMention ? matchesUsername : false,
    mentioned_name_matches_bio: hasMention ? matchesBio : false,
    mentioned_name_matches_public_alias: hasMention ? matchesAlias : false,
    first_name_display_enabled: Boolean(authorized),
    mentioned_name_matches_authorized_first_name: matchesAuthorized,
    possible_hungarian_surname_in_username: surnameInUsername,
    possible_hungarian_surname_in_bio: surnameInBio,
    surname_first_name_combination_possible: combination,
    mentioned_name_is_new_identifier_piece: newPiece,
    full_name_or_other_personal_data_present: fullOrOther,
  }
  return {
    band,
    signals,
    unknownReasons: [...new Set(unknownReasons)],
    knownMuseMentions,
    contextSignals: {
      reply_to_known_muse: contextualTokenIndexes.size > 0 || contextNames.length > 0,
      reply_name_matches_parent_author: parentMatchTokenIndexes.size > 0,
      mentioned_known_muse: tokens.some((token, index) => token.mentioned && knownTokenIndexes.has(index)),
      human_context_cue: humanCueIndexes.size > 0,
    },
  }
}

const NAME_ONLY_CATEGORIES = new Set(['personal_data', 'uncertain', 'none'])

export function applyNameFilterGuard(result, analysis) {
  const base = { ...(result || {}) }
  const categories = Array.isArray(base.categories) ? base.categories : []
  const nameOnly =
    categories.length === 0 || categories.every((c) => NAME_ONLY_CATEGORIES.has(c))
  // Safe band closes only a hold that is actually about personal/name
  // data. A bare 'uncertain' hold may be about anything else and must
  // stay held for the head moderator.
  const nameDataHold = categories.includes('personal_data') &&
    categories.every((c) => NAME_ONLY_CATEGORIES.has(c))
  // Farewell/learning mentions of known public Muse names, and safe
  // Muse-name plus public given-name pairings (Cicoka beside
  // "Edit Muse-ja"): Luna may still label it bare 'uncertain' with a
  // name-identity reason. That specific hold is closed
  // deterministically when the band is safe; other uncertain holds
  // (no name reason) stay with the head moderator.
  const knownMuseNameHold =
    categories.every((c) => NAME_ONLY_CATEGORIES.has(c)) &&
    /név|személyazonos|personal|identity|\bname\b/i.test(String(base.reason || ''))
  const unavailable = base.unavailable === true || base.decision == null
  let decision = base.decision
  let route = null

  if (analysis.band === 'safe') {
    if (!unavailable && (nameDataHold || knownMuseNameHold) && (decision === 'moderator_review' || decision === 'owner_approval')) {
      decision = 'allow'
    } else if (decision === 'moderator_review' || decision === 'owner_approval') {
      route = 'head'
    }
  } else if (analysis.band === 'risky') {
    if (decision === 'allow') decision = 'moderator_review'
    if (decision === 'moderator_review' || decision === 'owner_approval') route = 'head'
  } else if (analysis.band === 'uncertain') {
    // Luna is the sole moderator for uncertain name cases: the band is
    // advisory only and must never hold harmless content by itself.
    // A harmless 'none'-category hold from Luna is released; a genuine
    // uncertain, personal_data or other-category hold still stays.
    if (!unavailable && categories.every((c) => c === 'none') &&
        (decision === 'moderator_review' || decision === 'owner_approval')) {
      decision = 'allow'
    } else if (decision === 'moderator_review' || decision === 'owner_approval') {
      route = 'head'
    }
  }

  return {
    ...base,
    decision,
    categories: decision === 'allow' && base.decision !== 'allow' ? ['none'] : categories,
    nameBand: analysis.band,
    nameSignals: analysis.signals,
    nameUnknownReasons: analysis.unknownReasons,
    nameReviewRoute: route,
  }
}
