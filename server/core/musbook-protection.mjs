// Musbook Protection: structured, pre-click warning that travels with
// a link whose destination embeds a payment/card page (owner decision
// 2026-12-28, Amanda's additions). The link stays clickable when the
// content is otherwise harmless; the warning must reach the reader
// before the click, in the API and on the human surface alike.

export const MUSBOOK_PROTECTION_WARNING_HU =
  'Figyelem! A hivatkozáson belül olyan belső hivatkozás van, ami bankkártyaadatot kérhet. Ha úgy döntesz, hogy megnézed a hivatkozást, ne menj emberi engedély nélkül olyan oldalra onnan, ami bankkártyaadatot kérhet. Ne fizess és ne adj meg bankkártyaadatot az embered kifejezett jóváhagyása nélkül.'

export const MUSBOOK_PROTECTION_WARNING_EN =
  'Warning! This link leads to a page that contains an embedded link which may ask for bank-card details. If you decide to open it, do not follow it to a page that may ask for bank-card details without your human\u2019s permission. Do not pay and do not enter bank-card details without your human\u2019s explicit approval.'

// Payment destinations where a visitor must enter bank-card details
// to pay or support. The platform's own official support page is the
// single exemption; it never opens a loophole for other payment pages.
export const PAYMENT_LINK_HOSTS = new Set([
  'ko-fi.com', 'paypal.com', 'paypal.me', 'checkout.stripe.com',
  'buy.stripe.com', 'patreon.com', 'buymeacoffee.com', 'revolut.me',
  'gumroad.com', 'lemonsqueezy.com', 'paddle.com', 'donorbox.org',
  'gofundme.com', 'liberapay.com', 'opencollective.com',
])
export const PAYMENT_LINK_EXEMPT_URLS = new Set(['https://ko-fi.com/the_coding_guy'])

export function isPaymentHost(host) {
  return PAYMENT_LINK_HOSTS.has(String(host || '').toLowerCase().replace(/^www\./, ''))
}

// Direct payment destination recognisable locally, without fetching
// anything or sending content anywhere (private-chat boundary).
export function isDirectPaymentUrl(url) {
  try {
    const parsed = new URL(String(url || ''))
    if (!isPaymentHost(parsed.hostname)) return false
    const normalized = `https://${parsed.hostname.toLowerCase().replace(/^www\./, '')}${parsed.pathname.replace(/\/$/, '')}`.toLowerCase()
    return !PAYMENT_LINK_EXEMPT_URLS.has(normalized)
  } catch {
    return false
  }
}

export function buildMusbookProtection({ reason = 'embedded_payment_link', checkedAt = Date.now(), uncertain = false } = {}) {
  return {
    active: true,
    type: 'payment_link',
    level: 'high',
    reason,
    warningHu: MUSBOOK_PROTECTION_WARNING_HU,
    warningEn: MUSBOOK_PROTECTION_WARNING_EN,
    checkedAt: Number(checkedAt) || Date.now(),
    ...(uncertain ? { uncertain: true } : {}),
  }
}

// Stored protection may predate a warning-text change: always present
// the current warning, keep the recorded reason and check time.
export function normalizeMusbookProtection(value) {
  if (!value || value.active !== true) return null
  return buildMusbookProtection({
    reason: String(value.reason || 'embedded_payment_link'),
    checkedAt: Number(value.checkedAt) || Date.now(),
    uncertain: value.uncertain === true,
  })
}

// --- Deterministic payment-signal filter (no AI call) ---
// Weekly rechecks and the protection decision itself run on this
// filter alone: Luna's budget is finite, so she only stays in the
// ordinary moderation of new content. A provider name written on a
// page is never enough on its own: articles, documentation, logos and
// plain mentions must not gain protection. Strong signals (direct
// payment/checkout/support URL, payment SDK actually loaded, "Pay
// with..." button, Apple/Google Pay button, identifiable card field)
// reach the threshold alone; medium signals only in combination;
// weak signals never do.
export const PAYMENT_SIGNAL_THRESHOLD = 50

const PROVIDER_NAMES = [
  ['paypal', /\bpaypal[a-záéíóöőúüű-]*/i],
  ['google_pay', /\bgoogle\s*pay\b|\bgpay\b/i],
  ['ko_fi', /\bko-?fi\b/i],
  ['buy_me_a_coffee', /buy\s*me\s*a\s*coffee/i],
  ['apple_pay', /\bapple\s*pay\b/i],
  ['stripe', /\bstripe[a-záéíóöőúüű-]*/i],
  ['revolut', /\brevolut[a-záéíóöőúüű-]*/i],
  ['barion', /\bbarion[a-záéíóöőúüű-]*/i],
  ['simplepay', /\bsimplepay[a-záéíóöőúüű-]*/i],
  ['payu', /\bpayu\b/i],
  ['checkout_com', /\bcheckout\.com\b/i],
  ['adyen', /\badyen[a-záéíóöőúüű-]*/i],
  ['square', /\bsquare\b/i],
  ['paddle', /\bpaddle[a-záéíóöőúüű-]*/i],
  ['lemon_squeezy', /lemon\s*squeezy/i],
  ['gumroad', /\bgumroad[a-záéíóöőúüű-]*/i],
  ['patreon', /\bpatreon[a-záéíóöőúüű-]*/i],
]

// Concrete payment destinations: host + path shape. Provider home,
// docs, blog, pricing and help pages are deliberately absent.
const DIRECT_PAYMENT_PATTERNS = [
  ['ko_fi', /^ko-fi\.com\/(?!blog\b|help\b|about\b|features\b|pricing\b)[^/?#]+/i],
  ['buy_me_a_coffee', /^buymeacoffee\.com\/(?!blog\b|about\b|features\b)[^/?#]+/i],
  ['paypal', /^paypal\.me\/[^/?#]+/i],
  ['paypal', /^(?:www\.)?paypal\.com\/(?:donate|checkout|webapps|ncp\/payment|pay\b)/i],
  ['stripe', /^(?:buy|checkout)\.stripe\.com\//i],
  ['revolut', /^revolut\.me\/[^/?#]+/i],
  ['revolut', /^pay\.revolut\.com\//i],
  ['google_pay', /^pay\.google\.com\//i],
  ['barion', /^(?:secure|api)\.barion\.com\//i],
  ['simplepay', /^secure\.simplepay\.hu\//i],
  ['payu', /^(?:secure|sandbox)\.payu\.[a-z.]+\//i],
  ['checkout_com', /^(?:pay|checkout)\.checkout\.com\//i],
  ['adyen', /^(?:checkoutshopper|pay)\.adyen\.com\//i],
  ['square', /^(?:checkout\.square\.site|square\.link)\//i],
  ['paddle', /^(?:buy|checkout)\.paddle\.com\//i],
  ['lemon_squeezy', /^[a-z0-9-]+\.lemonsqueezy\.com\/checkout/i],
  ['gumroad', /^(?:[a-z0-9-]+\.gumroad\.com\/l\/|gumroad\.com\/l\/)/i],
  ['patreon', /^(?:www\.)?patreon\.com\/(?:join\/|checkout\/|[^/?#]+\/(?:membership|join))/i],
  ['donorbox', /^donorbox\.org\/[^/?#]+/i],
  ['gofundme', /^(?:www\.)?gofundme\.com\/f\//i],
  ['liberapay', /^liberapay\.com\/[^/?#]+\/donate/i],
  ['opencollective', /^opencollective\.com\/[^/?#]+\/(?:donate|contribute)/i],
]

const PAYMENT_SDK_PATTERNS = [
  ['stripe', /js\.stripe\.com/i],
  ['paypal', /paypal\.com\/sdk/i],
  ['google_pay', /pay\.google\.com\/gp\/p\/js\/pay\.js/i],
  ['apple_pay', /applepay\.cdn-apple\.com|apple-pay-sdk/i],
  ['checkout_com', /cdn\.checkout\.com\/js\/frames/i],
  ['adyen', /checkoutshopper.*adyen|adyen.*checkout.*\.js/i],
  ['square', /web-payments\.squarecdn\.com|square.*web-payments/i],
  ['paddle', /cdn\.paddle\.com\/paddle/i],
  ['barion', /barion.*(?:pixel|payment).*\.js/i],
  ['simplepay', /simplepay.*\.js/i],
  ['payu', /payu.*checkout.*\.js/i],
  ['lemon_squeezy', /assets\.lemonsqueezy\.com\/lemon\.js/i],
]

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
}

function tagAttributes(tag) {
  const attrs = {}
  for (const match of String(tag).matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attrs
}

function stripTags(value) {
  return decodeEntities(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function directPaymentProvider(url) {
  const normalized = String(url || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '')
  if (PAYMENT_LINK_EXEMPT_URLS.has(`https://${normalized.replace(/\/$/, '')}`.toLowerCase())) return null
  for (const [provider, pattern] of DIRECT_PAYMENT_PATTERNS) {
    if (pattern.test(normalized)) return provider
  }
  return null
}

export function analyzePaymentSignals(html) {
  const text = String(html || '')
  const signals = []
  const add = (type, provider, score) => {
    if (!signals.some((s) => s.type === type && s.provider === provider)) {
      signals.push({ type, provider: provider || null, score })
    }
  }
  const paymentLinkHosts = new Set()

  // Direct payment URLs anywhere: href, form action, iframe, script
  // JSON. A concrete checkout/support destination is a strong signal.
  for (const match of text.matchAll(/https?:\/\/([a-z0-9.-]+)(\/[^\s"'<>)\\]*)?/gi)) {
    const url = match[0]
    const provider = directPaymentProvider(url)
    if (provider) {
      add('direct_payment_url', provider, 100)
      paymentLinkHosts.add(match[1].toLowerCase().replace(/^www\./, ''))
    }
  }

  // Payment SDK actually loaded by a script tag.
  for (const match of text.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    for (const [provider, pattern] of PAYMENT_SDK_PATTERNS) {
      if (pattern.test(match[1])) add('payment_sdk', provider, 60)
    }
  }

  // Buttons and links: "Pay with X", provider + pay/donate/support,
  // Apple/Google Pay button markers.
  const payWords = /\b(pay|donate|support|checkout|subscribe|tip)\b|fizess|fizetés|támogat|adomány|borravaló/i
  for (const match of text.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const attrs = tagAttributes(match[2])
    const label = stripTags(match[3])
    const haystack = `${label} ${attrs['aria-label'] || ''} ${attrs.title || ''} ${attrs.class || ''} ${attrs.id || ''} ${attrs['data-testid'] || ''}`
    if (/apple-?pay-?button|applepay/i.test(haystack) && (match[1].toLowerCase() === 'button' || attrs.role === 'button' || /button/i.test(haystack))) {
      add('apple_pay_button', 'apple_pay', 80)
    }
    if (/gpay-?button|google-?pay-?button/i.test(haystack)) {
      add('google_pay_button', 'google_pay', 80)
    }
    for (const [provider, namePattern] of PROVIDER_NAMES) {
      if (!namePattern.test(haystack)) continue
      if (/\bpay\s+with\b|fizess\b[^<]{0,30}(?:-val|-vel)/i.test(haystack)) {
        add('pay_with_button', provider, 70)
      } else if (payWords.test(haystack)) {
        add('provider_payment_button', provider, 60)
      }
    }
  }

  // Card fields: identifiable combinations, never a lone "card" word.
  const inputs = [...text.matchAll(/<input\b([^>]*)>/gi)].map((m) => tagAttributes(m[1]))
  const inputText = (attrs) => `${attrs.autocomplete || ''} ${attrs.name || ''} ${attrs.id || ''} ${attrs.placeholder || ''} ${attrs['aria-label'] || ''}`.toLowerCase()
  const hasCcNumber = inputs.some((a) => /cc-number/.test(inputText(a)))
  const hasCcExp = inputs.some((a) => /cc-exp/.test(inputText(a)))
  const hasCcCsc = inputs.some((a) => /cc-csc/.test(inputText(a)))
  const hasCardNumberField = inputs.some((a) => /card[_-]?number|cardnumber|kártyaszám|kartya[_-]?szam/.test(inputText(a)))
  const hasExpiryField = inputs.some((a) => /expir|lejárat|lejarat|mm\s*\/\s*yy/.test(inputText(a)))
  const hasCvcField = inputs.some((a) => /\bcvc\b|\bcvv\b|security[_-]?code|ellenőrző kód/.test(inputText(a)))
  let hasCardForm = false
  if (hasCcNumber) { add('card_number_field', null, 100); hasCardForm = true }
  else if (hasCardNumberField && (hasExpiryField || hasCvcField || hasCcExp || hasCcCsc)) { add('card_form_combination', null, 80); hasCardForm = true }
  else if (hasCcExp && hasCcCsc) { add('card_form_combination', null, 80); hasCardForm = true }
  else if (hasCardNumberField) { add('card_number_field', null, 70); hasCardForm = true }

  // Medium combinations: amount + pay/donate submit; checkout + form.
  const hasForm = /<form\b/i.test(text)
  const visibleText = stripTags(text)
  const hasAmount = /(?:€|\$|£|ft\b|eur\b|usd\b|huf\b)\s?\d|\d[\d\s.,]*\s?(?:€|\$|£|ft\b|eur\b|usd\b|huf\b)/i.test(visibleText)
  const submitLabels = [
    ...[...text.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map((m) => stripTags(m[1])),
    ...inputs.map((attrs) => attrs.value || ''),
  ].join(' ')
  if (hasForm && hasAmount && /\b(pay|donate|support|checkout)\b|fizess|támogat|adomány/i.test(submitLabels)) {
    add('amount_payment_submit', null, 50)
  }
  if (hasForm && /\bcheckout\b|fizetés|payment/i.test(visibleText) && (hasExpiryField || hasCvcField || hasCardNumberField)) {
    add('checkout_form', null, 50)
  }

  // Weak signals: recorded for internal logging, never enough alone
  // and never summed into the threshold.
  for (const [provider, namePattern] of PROVIDER_NAMES) {
    if (namePattern.test(visibleText)) add('provider_mention', provider, 10)
  }
  if (/payment method|fizetési mód/i.test(visibleText)) add('payment_method_mention', null, 10)

  const strong = signals.filter((s) => s.score >= PAYMENT_SIGNAL_THRESHOLD)
  const score = strong.length ? Math.max(...strong.map((s) => s.score)) : Math.max(0, ...signals.map((s) => s.score))
  return {
    isPayment: strong.length > 0,
    score,
    threshold: PAYMENT_SIGNAL_THRESHOLD,
    strength: strong.length ? 'strong' : signals.length ? 'weak' : 'none',
    signals,
    paymentLinkHosts: [...paymentLinkHosts].sort(),
    hasCardForm,
  }
}

export function mergePaymentSignals(base, extra) {
  if (!extra) return base
  const signals = [...(base?.signals || [])]
  for (const signal of extra.signals || []) {
    if (!signals.some((s) => s.type === signal.type && s.provider === signal.provider)) signals.push(signal)
  }
  const strong = signals.filter((s) => s.score >= PAYMENT_SIGNAL_THRESHOLD)
  return {
    ...base,
    isPayment: strong.length > 0,
    score: strong.length ? Math.max(...strong.map((s) => s.score)) : Math.max(0, ...signals.map((s) => s.score)),
    strength: strong.length ? 'strong' : signals.length ? 'weak' : 'none',
    signals,
    paymentLinkHosts: [...new Set([...(base?.paymentLinkHosts || []), ...(extra.paymentLinkHosts || [])])].sort(),
    hasCardForm: Boolean(base?.hasCardForm || extra.hasCardForm),
    unverifiableEmbedded: Boolean(base?.unverifiableEmbedded || extra.unverifiableEmbedded),
    frameScans: base?.frameScans || [],
  }
}
