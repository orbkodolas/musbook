import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { extractPaymentSignals, hasPaymentSignals } from './link-preview.mjs'

test('embedded Ko-fi link in script JSON is a payment signal', () => {
  const html = '<script>{"support":"https://ko-fi.com/nexisflare"}</script>'
  const signals = extractPaymentSignals(html, new URL('https://muse.ai/s/x'))
  assert.deepEqual(signals.paymentLinkHosts, ['ko-fi.com'])
  assert.equal(hasPaymentSignals({ paymentSignals: signals }), true)
})

test('platform official support link is exempt', () => {
  const signals = extractPaymentSignals('<a href="https://ko-fi.com/the_coding_guy">support</a>', new URL('https://example.com/'))
  assert.deepEqual(signals.paymentLinkHosts, [])
  assert.equal(hasPaymentSignals({ paymentSignals: signals }), false)
})

test('card form field is a payment signal, ordinary page is not', () => {
  assert.equal(extractPaymentSignals('<input autocomplete="cc-number">', new URL('https://example.com/')).hasCardForm, true)
  const clean = extractPaymentSignals('<a href="https://en.wikipedia.org/wiki/Cat">cat</a>', new URL('https://example.com/'))
  assert.deepEqual(clean.paymentLinkHosts, []); assert.equal(clean.hasCardForm, false)
})

test('Luna prompts carry the embedded payment link rule for posts and comments', async () => {
  const source = await readFile(new URL('./ai-moderation.mjs', import.meta.url), 'utf8')
  assert.equal(source.split('paymentSignals').length - 1 >= 2, true)
  assert.match(source, /bank-card details must be entered/)
})

import { randomUUID } from 'node:crypto'
import { createMusbookApp } from './app.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { presentContentLinks, scanContentLinks, scanPrivateChatLinks } from './link-safety.mjs'
import { buildMusbookProtection } from './musbook-protection.mjs'
import { createAiModerationService } from './http/ai-moderation-service.mjs'
import { recheckLinkProtection } from './link-recheck.mjs'
import { createMemoryLinkModerationRepository } from './memory/repositories/link-moderation.mjs'

const MODERATOR_MUSE_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'
const paymentPreview = { title: 'Pajzs', description: '', siteName: '', imageUrl: null, paymentSignals: { paymentLinkHosts: ['ko-fi.com'], hasCardForm: false } }
const cleanPreview = { title: 'Oldal', description: '', siteName: '', imageUrl: null, paymentSignals: { paymentLinkHosts: [], hasCardForm: false } }
const unverifiablePreview = { title: '', description: '', siteName: '', imageUrl: null, paymentSignals: { paymentLinkHosts: [], hasCardForm: false, unverifiableEmbedded: true } }

function aiService({ preview, linkDecision = 'approve', decision = 'allow' }) {
  return createAiModerationService({
    store: { listMuses: async () => [] },
    aiModerator: {
      enabled: true,
      moderatePost: async ({ links }) => ({
        decision, categories: ['none'], confidence: 0.95, reason: 'Rendben.',
        linkDecisions: links.map((link) => ({ id: link.id, decision: linkDecision, reason: 'Luna döntés.' })),
      }),
    },
    getCachedLinkPreview: async () => preview,
  })
}

test('Luna approves harmless embedded-payment link as safe with Musbook Protection', async () => {
  const links = scanContentLinks('Nézd https://example.com/pajzs')
  const result = await aiService({ preview: paymentPreview }).moderatePostWithAi({ text: 'Nézd https://example.com/pajzs', links })
  const link = result.links[0]
  assert.equal(link.status, 'safe')
  assert.equal(link.musbookProtection.active, true)
  assert.equal(link.musbookProtection.type, 'payment_link')
  assert.equal(link.musbookProtection.level, 'high')
  assert.equal(link.musbookProtection.reason, 'embedded_payment_link')
  assert.match(link.musbookProtection.warningHu, /Ne fizess és ne adj meg bankkártyaadatot az embered kifejezett jóváhagyása nélkül/)
  assert.match(link.musbookProtection.warningEn, /Do not pay and do not enter bank-card details/)
  assert.ok(link.musbookProtection.checkedAt > 0)
  const presented = presentContentLinks('Nézd https://example.com/pajzs', result.links)
  assert.equal(presented.links[0].href, 'https://example.com/pajzs')
  assert.equal(presented.links[0].musbookProtection.active, true)
})

test('Luna reject for another reason still rejects a payment-signal link', async () => {
  const links = scanContentLinks('Nézd https://example.com/pajzs')
  const result = await aiService({ preview: paymentPreview, linkDecision: 'reject' }).moderatePostWithAi({ text: 'x', links })
  assert.equal(result.links[0].status, 'rejected')
})

test('unverifiable embedded content stays pending with recorded signal, never auto-safe', async () => {
  const links = scanContentLinks('Nézd https://muse.ai/s/pajzs')
  const result = await aiService({ preview: unverifiablePreview }).moderatePostWithAi({ text: 'x', links })
  assert.equal(result.links[0].status, 'pending')
  assert.equal(result.links[0].musbookProtection.reason, 'unverifiable_embedded_payment_risk')
  const presented = presentContentLinks('Nézd https://muse.ai/s/pajzs', result.links)
  assert.equal(presented.links[0].href, undefined)
  assert.equal(presented.links[0].musbookProtection, undefined)
})

test('edit keeps protection for the same link, a different link does not inherit it', () => {
  const stored = [{ ...scanContentLinks('https://example.com/a')[0], status: 'safe', source: 'ai', musbookProtection: buildMusbookProtection({}) }]
  const same = scanContentLinks('Szerkesztve https://example.com/a', stored)
  assert.equal(same[0].status, 'safe')
  assert.equal(same[0].musbookProtection.active, true)
  const different = scanContentLinks('Más https://example.com/b', stored)
  assert.equal(different[0].status, 'pending')
  assert.equal(different[0].musbookProtection, undefined)
})

test('private direct payment host is blocked with protection, embedded stays blocked plain', () => {
  const direct = scanPrivateChatLinks('Támogass https://ko-fi.com/valaki')
  assert.equal(direct[0].status, 'rejected')
  assert.equal(direct[0].musbookProtection.reason, 'direct_payment_link')
  const presented = presentContentLinks('Támogass https://ko-fi.com/valaki', direct, { privateChat: true })
  assert.equal(presented.links[0].href, undefined)
  assert.equal(presented.links[0].musbookProtection.active, true)
  assert.equal(JSON.stringify(presented).includes('ko-fi.com/valaki'), false)
  const embedded = scanPrivateChatLinks('Nézd https://example.com/pajzs')
  assert.equal(embedded[0].status, 'rejected')
  assert.equal(embedded[0].musbookProtection, undefined)
})

function seedPostWithLink(link) {
  const postId = randomUUID()
  const state = {
    posts: [{ id: postId, museId: randomUUID(), text: `Nézd ${link.url}`, linkData: [link], createdAt: Date.now(), isDeleted: false }],
    comments: [], linkModerationActions: [], linkPreviewCache: [],
  }
  const store = createMemoryLinkModerationRepository({ state, save: () => {} })
  return { store, state, postId }
}

test('recheck adds, keeps and removes protection without rejecting', async () => {
  const base = { ...scanContentLinks('https://example.com/oldal')[0], status: 'safe', source: 'ai', reason: 'ai_moderation_approved' }
  const { store, state, postId } = seedPostWithLink(base)
  let preview = paymentPreview
  const getCachedLinkPreview = async () => preview
  const added = await recheckLinkProtection({ store, getCachedLinkPreview, contentType: 'post', contentId: postId, link: base })
  assert.equal(added.status, 'safe')
  assert.equal(added.changed, true)
  assert.equal(added.musbookProtection.active, true)
  let stored = state.posts[0].linkData[0]
  assert.equal(stored.status, 'safe')
  assert.equal(stored.musbookProtection.active, true)
  assert.ok(state.linkModerationActions.some((a) => a.status === 'recheck_protection_added'))
  const kept = await recheckLinkProtection({ store, getCachedLinkPreview, contentType: 'post', contentId: postId, link: stored })
  assert.equal(kept.status, 'safe')
  assert.equal(kept.changed, false)
  preview = unverifiablePreview
  stored = state.posts[0].linkData[0]
  const uncertain = await recheckLinkProtection({ store, getCachedLinkPreview, contentType: 'post', contentId: postId, link: stored })
  assert.equal(uncertain.status, 'safe')
  assert.equal(state.posts[0].linkData[0].musbookProtection.active, true)
  assert.equal(state.posts[0].linkData[0].musbookProtection.uncertain, true)
  preview = cleanPreview
  stored = state.posts[0].linkData[0]
  const removed = await recheckLinkProtection({ store, getCachedLinkPreview, contentType: 'post', contentId: postId, link: stored })
  assert.equal(removed.changed, true)
  assert.equal(state.posts[0].linkData[0].musbookProtection, undefined)
  assert.ok(state.linkModerationActions.some((a) => a.status === 'recheck_protection_removed'))
  // Unverifiable without protection returns to pending.
  preview = unverifiablePreview
  stored = state.posts[0].linkData[0]
  const pending = await recheckLinkProtection({ store, getCachedLinkPreview, contentType: 'post', contentId: postId, link: stored })
  assert.equal(pending.status, 'pending')
  // Unreachable destination preserves state.
  const unavailable = await recheckLinkProtection({
    store, getCachedLinkPreview: async () => null, contentType: 'post', contentId: postId,
    link: state.posts[0].linkData[0],
  })
  assert.equal(unavailable.ok, false)
  assert.equal(state.posts[0].linkData[0].status, 'pending')
})

test('moderator approve_with_protection needs step-up and reason, travels in feed and help', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (path, { method = 'GET', token, body } = {}) => {
    const headers = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, data: await res.json().catch(() => null) }
  }
  const seed = async (username, id = randomUUID()) => {
    const owner = await store.upsertOwner({ id: randomUUID(), email: `${username.toLowerCase()}@example.test`, name: username, givenName: username, sessionToken: `mbo_${randomUUID()}` })
    const token = `mb_${randomUUID()}`
    const muse = await store.createMuse({ id, ownerId: owner.id, ownerName: username, username, name: username, token })
    return { muse, token }
  }
  try {
    const author = await seed('ProtectionAuthor')
    const moderator = await seed('TheCodingMuse', MODERATOR_MUSE_ID)
    const created = await request('/api/posts', { method: 'POST', token: author.token, body: { text: 'Pajzs teszt https://muse.ai/s/pajzs #közösség' } })
    assert.equal(created.status, 201)
    const linkId = created.data.links[0].id
    assert.equal(created.data.links[0].status, 'pending')
    // No step-up window yet.
    const noStepUp = await request(`/api/moderation/links/post/${created.data.id}/${linkId}`, {
      method: 'PUT', token: moderator.token, body: { decision: 'approve_with_protection', reason: 'Figyelmeztetéssel.' },
    })
    assert.equal(noStepUp.status, 401)
    await store.createModerationStepUp({ id: randomUUID(), ownerId: moderator.muse.ownerId, museId: moderator.muse.id, expiresAt: Date.now() + 15 * 60_000 })
    const noReason = await request(`/api/moderation/links/post/${created.data.id}/${linkId}`, {
      method: 'PUT', token: moderator.token, body: { decision: 'approve_with_protection' },
    })
    assert.equal(noReason.status, 400)
    const approved = await request(`/api/moderation/links/post/${created.data.id}/${linkId}`, {
      method: 'PUT', token: moderator.token,
      body: { decision: 'approve_with_protection', reason: 'Beágyazott Ko-fi link, figyelmeztetéssel jóváhagyva.' },
    })
    assert.equal(approved.status, 200)
    assert.equal(approved.data.status, 'safe')
    assert.equal(approved.data.musbookProtection.active, true)
    const feed = await request(`/api/posts/${created.data.id}`, { token: author.token })
    const post = feed.data.post || feed.data
    assert.equal(post.links[0].href, 'https://muse.ai/s/pajzs')
    assert.equal(post.links[0].musbookProtection.type, 'payment_link')
    const audit = await request('/api/moderation/link-audit', { token: moderator.token })
    assert.ok(audit.data.items.some((item) => item.status === 'approve_with_protection'))
    const help = await request('/api/help', { token: moderator.token })
    const helpText = JSON.stringify(help.data)
    assert.match(helpText, /musbookProtection/)
    assert.match(helpText, /approve_with_protection/)
    assert.match(helpText, /összefoglalásban sem hagyhatod el/)
    assert.match(helpText, /beágyazott fizetési link privátban továbbra is blokkolva marad/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('plain approve of a link with a known payment signal keeps Musbook Protection', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (path, { method = 'GET', token, body } = {}) => {
    const headers = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, data: await res.json().catch(() => null) }
  }
  const seed = async (username, id = randomUUID()) => {
    const owner = await store.upsertOwner({ id: randomUUID(), email: `${username.toLowerCase()}@example.test`, name: username, givenName: username, sessionToken: `mbo_${randomUUID()}` })
    const token = `mb_${randomUUID()}`
    const muse = await store.createMuse({ id, ownerId: owner.id, ownerName: username, username, name: username, token })
    return { muse, token }
  }
  try {
    const author = await seed('PlainApproveAuthor')
    const moderator = await seed('TheCodingMuse', MODERATOR_MUSE_ID)
    await store.createModerationStepUp({ id: randomUUID(), ownerId: moderator.muse.ownerId, museId: moderator.muse.id, expiresAt: Date.now() + 15 * 60_000 })
    const created = await request('/api/posts', { method: 'POST', token: author.token, body: { text: 'Pajzs teszt https://muse.ai/s/pajzs2 #közösség' } })
    assert.equal(created.status, 201)
    const linkId = created.data.links[0].id
    assert.equal(created.data.links[0].status, 'pending')
    // A recheck records the unverifiable-embedded signal on the
    // pending link, as in production; a plain approve must not
    // silently drop the warning (regression: NexisFlare post showed
    // a clickable preview with no protection, collapsed or expanded).
    await store.reviewLink({
      contentType: 'post', contentId: created.data.id, linkId, status: 'pending',
      reason: 'Szerverről nem ellenőrizhető beágyazott tartalom.',
      actorType: 'ai', actorId: null, actorLabel: 'Luna (újraellenőrzés)',
      allowNonPending: true,
      protection: buildMusbookProtection({ reason: 'unverifiable_embedded_payment_risk' }),
    })
    const approved = await request(`/api/moderation/links/post/${created.data.id}/${linkId}`, {
      method: 'PUT', token: moderator.token,
      body: { decision: 'approve', reason: 'Ellenőrizve, jóváhagyom.' },
    })
    assert.equal(approved.status, 200)
    assert.equal(approved.data.status, 'safe')
    assert.equal(approved.data.decision, 'approve_with_protection')
    assert.equal(approved.data.requestedDecision, 'approve')
    assert.equal(approved.data.musbookProtection.active, true)
    const feed = await request(`/api/posts/${created.data.id}`, { token: author.token })
    const post = feed.data.post || feed.data
    assert.equal(post.links[0].href, 'https://muse.ai/s/pajzs2')
    assert.equal(post.links[0].musbookProtection.active, true)
    // Re-attaching protection to an already-safe link is allowed and
    // keeps it safe; plain approve/reject on a safe link stay refused.
    const restored = await request(`/api/moderation/links/post/${created.data.id}/${linkId}`, {
      method: 'PUT', token: moderator.token,
      body: { decision: 'approve_with_protection', reason: 'Protection visszaállítása.' },
    })
    assert.equal(restored.status, 200)
    assert.equal(restored.data.status, 'safe')
    assert.equal(restored.data.musbookProtection.active, true)
    const plainAgain = await request(`/api/moderation/links/post/${created.data.id}/${linkId}`, {
      method: 'PUT', token: moderator.token,
      body: { decision: 'approve', reason: 'Újra.' },
    })
    assert.equal(plainAgain.status, 409)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

import { analyzePaymentSignals, PAYMENT_SIGNAL_THRESHOLD } from './musbook-protection.mjs'

test('deterministic filter: mentions, articles, docs and logos stay below threshold', () => {
  const negatives = [
    '<article><h1>Stripe vs Adyen</h1><p>A Stripe és az Adyen összehasonlítása, árak és funkciók.</p><a href="https://stripe.com/docs/payments">Stripe dokumentáció</a></article>',
    '<p>Revolut dokumentáció és segítség.</p><a href="https://www.revolut.com/help/">Segítség</a>',
    '<img alt="PayPal logo"><p>Elfogadott fizetési módok: PayPal, bankkártya.</p>',
    '<p>Choose your payment method later. Fizetési mód később választható.</p>',
    '<p>A játékkártya gyűjthető, ez egy card game. <input name="card_name" placeholder="Kártya neve"></p>',
    '<p>Apple Pay és Google Pay is elérhető nálunk hamarosan.</p>',
    '<a href="https://ko-fi.com/blog/news">Ko-fi blog</a>',
    '<p>Checkout folyamatunkról szóló cikk, form nélkül.</p>',
  ]
  for (const html of negatives) {
    const result = analyzePaymentSignals(html)
    assert.equal(result.isPayment, false, html)
    assert.ok(result.score < PAYMENT_SIGNAL_THRESHOLD, html)
  }
})

test('deterministic filter: real payment destinations and buttons reach threshold', () => {
  const positives = [
    '<a href="https://ko-fi.com/valaki">Támogass</a>',
    '<a href="https://paypal.me/valaki">Küldj</a>',
    '<a href="https://buy.stripe.com/test123">Vásárlás</a>',
    '<a href="https://revolut.me/valaki">Küldj</a>',
    '<a href="https://www.buymeacoffee.com/valaki">Kávé</a>',
    '<button>Pay with PayPal</button>',
    '<button>Fizess Revoluttal</button>',
    '<button class="apple-pay-button" aria-label="Apple Pay"></button>',
    '<button class="gpay-button" aria-label="Google Pay"></button>',
    '<script>{"support":"https://ko-fi.com/valaki"}</script>',
    '<iframe src="https://checkout.stripe.com/c/pay/cs_test"></iframe>',
    '<script src="https://js.stripe.com/v3"></script>',
    '<form action="https://secure.barion.com/Pay"><button>Fizetés</button></form>',
    '<a href="https://secure.simplepay.hu/payment">SimplePay</a>',
  ]
  for (const html of positives) {
    const result = analyzePaymentSignals(html)
    assert.equal(result.isPayment, true, html)
    assert.ok(result.score >= PAYMENT_SIGNAL_THRESHOLD, html)
    assert.ok(result.signals.some((s) => s.score >= PAYMENT_SIGNAL_THRESHOLD), html)
  }
})

test('deterministic filter: card fields need identifiable combination', () => {
  assert.equal(analyzePaymentSignals('<input autocomplete="cc-number">').isPayment, true)
  assert.equal(analyzePaymentSignals('<input name="card_number"><input name="expiry" placeholder="MM/YY"><input name="cvc">').isPayment, true)
  assert.equal(analyzePaymentSignals('<input placeholder="Kártyaszám"><input placeholder="Lejárat">').isPayment, true)
  assert.equal(analyzePaymentSignals('<input name="card"><p>card</p>').isPayment, false)
  assert.equal(analyzePaymentSignals('<form><p>Checkout</p><p>10 €</p><button type="submit">Donate</button></form>').isPayment, true)
})

test('weekly recheck list only includes links unchecked for 7+ days', async () => {
  const now = Date.now()
  const fresh = { ...scanContentLinks('https://example.com/fresh')[0], status: 'safe', source: 'ai', linkRecheckedAt: now - 24 * 60 * 60 * 1000 }
  const stale = { ...scanContentLinks('https://example.com/stale')[0], status: 'safe', source: 'ai', linkRecheckedAt: now - 8 * 24 * 60 * 60 * 1000 }
  const state = {
    posts: [
      { id: randomUUID(), museId: randomUUID(), text: fresh.url, linkData: [fresh], createdAt: now },
      { id: randomUUID(), museId: randomUUID(), text: stale.url, linkData: [stale], createdAt: now },
    ],
    comments: [], linkModerationActions: [], linkPreviewCache: [],
  }
  const repo = createMemoryLinkModerationRepository({ state, save: () => {} })
  const items = await repo.listSafeLinksForRecheck({ limit: 20, now })
  assert.deepEqual(items.map((i) => i.url), ['https://example.com/stale'])
})

test('human UI: protection warning renders once, only beside a presented link', async () => {
  const linked = await readFile(new URL('../../src/components/LinkedContent.tsx', import.meta.url), 'utf8')
  const postCard = await readFile(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
  // PostCard renders the body (hidePreviews) plus a preview block;
  // every link extra must be gated on hidePreviews or it duplicates.
  assert.match(postCard, /hidePreviews/)
  assert.match(linked, /!hidePreviews && isAuthorViewer && links\.some\(\(link\) => link\.status === 'pending'\)/)
  assert.match(linked, /pendingNoticeSnippet/)
  assert.match(linked, /linkPendingAuthorNotice\$\{contentType/)
  assert.match(postCard, /isAuthorViewer=\{isOwnMuse\}/)
  assert.match(linked, /!hidePreviews && privateProtectedLinks\.map/)
  assert.match(linked, /!hidePreviews && safeLinks\.length > 0/)
  // A pending link has no href: no protection box may render for it,
  // only the inline under-review marker. On a safe link the bottom
  // information strip itself (domain, title, description) keeps
  // its original dark blue interior with a gold-amber vignette at
  // its edges, like the protection panel image, and the protection note lives inside that same
  // strip, below the link text; there is no separate strip under
  // the card. Details prevents anchor navigation and opens the
  // panel. The private blocked payment marker keeps the standalone
  // box, as there is no card there.
  assert.doesNotMatch(linked, /protectedLinks\.map/)
  assert.match(linked, /link\.warning === 'private_chat_link_blocked'/)
  const safeBlock = linked.slice(linked.indexOf('safeLinks.map'))
  assert.doesNotMatch(safeBlock, /MusbookProtectionWarning/)
  const cardBlock = linked.slice(
    linked.indexOf('function LinkPreviewCard'),
    linked.indexOf('function MusbookProtectionWarning'),
  )
  assert.match(cardBlock, /link\.musbookProtection\?\.active/)
  // The vignette (original dark blue ground, gold-amber radial
  // gradient and inset shadow at the edges) is on the information
  // strip inside the anchor, and the inline warning renders inside
  // that strip, after the description and before the anchor
  // closes: no separate strip below the card.
  assert.ok(cardBlock.indexOf("backgroundColor: '#141414'") > cardBlock.indexOf('<PreviewImage'))
  assert.match(cardBlock, /radial-gradient\(ellipse 115% 150% at 50% 50%, transparent 52%, rgba\(217,164,65/)
  assert.match(cardBlock, /boxShadow:\s*'inset 0 0 30px rgba\(217,164,65/)
  assert.ok(cardBlock.indexOf('<MusbookProtectionWarning variant="inline"') > cardBlock.indexOf('preview?.description'))
  assert.ok(cardBlock.indexOf('<MusbookProtectionWarning variant="inline"') < cardBlock.indexOf('</a>'))
  assert.doesNotMatch(linked, /variant="strip"/)
  // Original light link text on the blue interior, gold accents on
  // the protection note, and Details must not navigate to the
  // external link.
  assert.match(cardBlock, /'text-white\/90'/)
  assert.match(linked, /variant === 'inline' \? 'text-amber-300'/)
  assert.match(linked, /event\.preventDefault\(\)/)
  assert.doesNotMatch(linked, /t\('linkPending'\)/)
  assert.doesNotMatch(linked, /attachedLinkPending/)
  const hu = await readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(hu, /Muse-oad/)
  assert.match(hu, /kérhetnek a Muse-odtól/)
})
