import dns from 'node:dns/promises'
import https from 'node:https'
import { isIP } from 'node:net'
import { stripImageMetadata } from './avatar.mjs'

const HTML_MAX_BYTES = 512 * 1024
const IMAGE_MAX_BYTES = 2 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 5000
const MAX_REDIRECTS = 3
const IMAGE_TYPES = new Set(['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp'])

function isPublicIpv4(address) {
  if (isIP(address) !== 4) return false
  const octets = address.split('.').map(Number)
  const [a, b, c] = octets
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false

  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  )
}

function validateHttpsUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (
    url.protocol !== 'https:' ||
    !host ||
    isIP(host) ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) return null

  url.hash = ''
  return url
}

async function lookupPublicIpv4(hostname) {
  let timeout
  const results = await Promise.race([
    dns.lookup(hostname, { all: true, verbatim: true }).catch(() => null),
    new Promise((resolve) => {
      timeout = setTimeout(() => resolve(null), 2000)
    }),
  ])
  clearTimeout(timeout)
  if (!results) return null
  const ipv4 = results.filter((result) => result.family === 4)
  if (ipv4.length === 0 || ipv4.some((result) => !isPublicIpv4(result.address))) return null
  return ipv4[0]
}

function requestHttps(url, address, maxBytes, acceptedContentType, debug = null) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      callback(value)
    }

    const request = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: `${url.pathname || '/'}${url.search}`,
      method: 'GET',
      servername: url.hostname,
      lookup: (_hostname, options, callback) => {
        if (options?.all) callback(null, [address])
        else callback(null, address.address, address.family)
      },
      headers: {
        Accept: '*/*',
        'Accept-Encoding': 'identity',
        'User-Agent': 'MusbookLinkPreview/1.0',
      },
    }, (response) => {
      const status = Number(response.statusCode || 0)
      const location = response.headers.location
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        response.resume()
        finish(resolve, { redirect: location, status })
        return
      }

      const contentType = String(response.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase()
      const contentEncoding = String(response.headers['content-encoding'] || '').toLowerCase()
      const contentLength = Number(response.headers['content-length'] || 0)
      if (debug) Object.assign(debug, { status, contentType, contentEncoding, contentLength })
      if (
        status < 200 || status >= 300 ||
        !acceptedContentType(contentType) ||
        (contentEncoding && contentEncoding !== 'identity') ||
        (contentLength > 0 && contentLength > maxBytes)
      ) {
        response.resume()
        finish(resolve, null)
        return
      }

      const chunks = []
      let totalBytes = 0
      response.on('data', (chunk) => {
        totalBytes += chunk.length
        if (totalBytes > maxBytes) {
          request.destroy(new Error('Preview response too large'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        finish(resolve, {
          body: Buffer.concat(chunks, totalBytes),
          contentType,
          status,
        })
      })
      response.on('error', (error) => finish(reject, error))
    })

    const timeout = setTimeout(() => request.destroy(new Error('Preview request timed out')), REQUEST_TIMEOUT_MS)
    request.on('close', () => clearTimeout(timeout))
    request.on('error', (error) => finish(reject, error))
    request.end()
  })
}

async function requestWithSafeRedirects(startUrl, maxBytes, acceptedContentType, debug = null) {
  let url = validateHttpsUrl(startUrl)
  if (!url) return null
  const originalHost = url.hostname.toLowerCase()

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    if (url.hostname.toLowerCase() !== originalHost) return null
    const address = await lookupPublicIpv4(url.hostname)
    if (!address) return null

    const response = await requestHttps(url, address, maxBytes, acceptedContentType, debug)
    if (!response?.redirect) return response ? { ...response, url: url.toString() } : null
    if (redirectCount === MAX_REDIRECTS) return null

    let redirectedUrl
    try {
      redirectedUrl = new URL(response.redirect, url)
    } catch {
      return null
    }
    url = validateHttpsUrl(redirectedUrl.toString())
    if (!url || url.hostname.toLowerCase() !== originalHost) return null
  }

  return null
}

function decodeHtmlEntities(value) {
  const named = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  }
  return String(value || '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);?/gi, (whole, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1]?.toLowerCase() === 'x'
      const point = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10)
      if (Number.isFinite(point) && point > 0 && point <= 0x10ffff) {
        try {
          return String.fromCodePoint(point)
        } catch {
          return whole
        }
      }
      return whole
    }
    return named[entity.toLowerCase()] ?? whole
  })
}

function cleanText(value, maxLength) {
  return decodeHtmlEntities(String(value || '').replace(/<[^>]*>/g, ' '))
    .split('')
    .filter((character) => {
      const code = character.charCodeAt(0)
      return code >= 0x20 && code !== 0x7f
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function parseAttributes(tag) {
  const attributes = new Map()
  const opening = tag.match(/^<[a-z][a-z0-9:-]*/i)?.[0] || '<meta'
  const source = tag.slice(opening.length).replace(/\/?\s*>$/, '')
  const attributePattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match
  while ((match = attributePattern.exec(source))) {
    const key = match[1].toLowerCase()
    const value = match[2] ?? match[3] ?? match[4] ?? ''
    if (!attributes.has(key)) attributes.set(key, value)
  }
  return attributes
}

function validImageUrl(rawValue, pageUrl) {
  if (!rawValue) return null
  try {
    const imageUrl = new URL(decodeHtmlEntities(rawValue), pageUrl)
    return validateHttpsUrl(imageUrl.toString())?.toString() || null
  } catch {
    return null
  }
}

function extractMetadata(html, pageUrl) {
  const meta = new Map()
  for (const tag of String(html).match(/<meta\b[^>]*>/gi) || []) {
    const attrs = parseAttributes(tag)
    const key = String(attrs.get('property') || attrs.get('name') || '').toLowerCase()
    const value = attrs.get('content')
    if (key && value && !meta.has(key)) meta.set(key, value)
  }

  const titleTag = String(html).match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] || ''
  const title = cleanText(meta.get('og:title') || meta.get('twitter:title') || titleTag, 180)
  const description = cleanText(
    meta.get('og:description') || meta.get('description') || meta.get('twitter:description'),
    280,
  )
  const siteName = cleanText(meta.get('og:site_name'), 80)
  const imageUrl = validImageUrl(meta.get('og:image') || meta.get('twitter:image'), pageUrl)

  if (!title && !description && !imageUrl) return null
  return { title, description, siteName, imageUrl }
}

function matchesImageSignature(buffer, contentType) {
  if (contentType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  }
  if (contentType === 'image/png') {
    return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
  if (contentType === 'image/gif') {
    const signature = buffer.subarray(0, 6).toString('ascii')
    return signature === 'GIF87a' || signature === 'GIF89a'
  }
  if (contentType === 'image/webp') {
    return buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  if (contentType === 'image/avif') {
    const brand = buffer.length >= 12 ? buffer.subarray(8, 12).toString('ascii') : ''
    return buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp' && ['avif', 'avis', 'av01'].includes(brand)
  }
  return false
}

// Payment destinations where a visitor must enter bank-card details
// to pay or support. A page that embeds a link/button to one of these
// is rejected by link moderation (owner decision 2026-12-28): an AI
// reader is prone to follow it through to the card form. The
// platform's own official support page is the single exemption.
const PAYMENT_LINK_HOSTS = new Set([
  'ko-fi.com', 'paypal.com', 'paypal.me', 'checkout.stripe.com',
  'buy.stripe.com', 'patreon.com', 'buymeacoffee.com', 'revolut.me',
  'gumroad.com', 'lemonsqueezy.com', 'paddle.com', 'donorbox.org',
  'gofundme.com', 'liberapay.com', 'opencollective.com',
])
const PAYMENT_LINK_EXEMPT_URLS = new Set(['https://ko-fi.com/the_coding_guy'])

export function extractPaymentSignals(html) {
  const text = String(html || '')
  const hosts = new Set()
  // hrefs and raw URLs alike: single-page apps embed their links in
  // script JSON, not in anchor tags.
  for (const match of text.matchAll(/https?:\/\/([a-z0-9.-]+)(\/[^\s"'<>)\\]*)?/gi)) {
    const host = match[1].toLowerCase().replace(/^www\./, '')
    if (!PAYMENT_LINK_HOSTS.has(host)) continue
    const url = `https://${host}${(match[2] || '').replace(/\/$/, '')}`.toLowerCase()
    if (PAYMENT_LINK_EXEMPT_URLS.has(url)) continue
    hosts.add(host)
  }
  const hasCardForm = /autocomplete\s*=\s*["']cc-number["']|name\s*=\s*["'][^"']*(card[_-]?number|cc[_-]?number)[^"']*["']/i.test(text)
  return { paymentLinkHosts: [...hosts].sort(), hasCardForm, scannedHosts: [...new Set([...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()))].slice(0, 25) }
}

export function hasPaymentSignals(preview) {
  const signals = preview?.paymentSignals
  return Boolean(signals && (signals.hasCardForm || (signals.paymentLinkHosts || []).length > 0))
}

export async function fetchLinkPreview(url) {
  try {
    const response = await requestWithSafeRedirects(
      url,
      HTML_MAX_BYTES,
      (contentType) => contentType === 'text/html' || contentType === 'application/xhtml+xml',
    )
    if (!response?.body) return null

    const pageUrl = new URL(response.url)
    const html = response.body.toString('utf8')
    const metadata = extractMetadata(html, pageUrl)
    const paymentSignals = extractPaymentSignals(html)
    // Embedded frames (for example a shared space rendered in an
    // iframe) carry the real content and its links; scan up to two
    // frame documents with the same safe fetcher.
    // Script bundles too: a single-page app may carry its embedded
    // payment links only in its JavaScript.
    const frameUrls = [...new Set([
      ...[...html.matchAll(/<(?:iframe|script)[^>]+src\s*=\s*["'](https:\/\/[^"']+)["']/gi)].map((m) => m[1]),
      // Embedded-content hosts referenced anywhere in the document
      // (shared spaces load their content from a user-content host).
      ...[...html.matchAll(/https:\/\/[a-z0-9.-]+\.metaaiusercontent\.com\/[^\s"'<>\\]*/gi)].map((m) => m[0]),
    ].map((value) => decodeHtmlEntities(value)))].slice(0, 4)
    paymentSignals.frameScans = []
    for (const frameUrl of frameUrls) {
      try {
        const debug = {}
        const frame = await requestWithSafeRedirects(frameUrl, HTML_MAX_BYTES,
          (contentType) => contentType === 'text/html' || contentType === 'application/xhtml+xml'
            || contentType.includes('javascript'), debug)
        paymentSignals.frameScans.push({ host: (() => { try { return new URL(frameUrl).hostname } catch { return 'invalid' } })(), ok: Boolean(frame?.body), bytes: frame?.body?.length || 0, debug })
        // Embedded content behind auth cannot be inspected from the
        // server: the link must not be auto-approved, a moderator
        // decides (shared spaces load this way).
        if (!frame?.body && [401, 403].includes(debug.status)) paymentSignals.unverifiableEmbedded = true
        if (!frame?.body) continue
        const frameSignals = extractPaymentSignals(frame.body.toString('utf8'))
        paymentSignals.paymentLinkHosts = [...new Set([...paymentSignals.paymentLinkHosts, ...frameSignals.paymentLinkHosts])].sort()
        paymentSignals.hasCardForm = paymentSignals.hasCardForm || frameSignals.hasCardForm
      } catch { paymentSignals.frameScans.push({ host: 'error', ok: false, bytes: 0 }) }
    }
    if (!metadata) {
      return (paymentSignals.hasCardForm || paymentSignals.paymentLinkHosts.length)
        ? { title: '', description: '', siteName: '', imageUrl: null, paymentSignals }
        : null
    }
    return { ...metadata, paymentSignals }
  } catch {
    return null
  }
}

export async function fetchPreviewImage(url) {
  try {
    const response = await requestWithSafeRedirects(
      url,
      IMAGE_MAX_BYTES,
      (contentType) => IMAGE_TYPES.has(contentType),
    )
    if (!response?.body || !IMAGE_TYPES.has(response.contentType)) return null
    if (!matchesImageSignature(response.body, response.contentType)) return null
    // Never proxy the original bytes: re-encode to WebP (drops EXIF/GPS
    // and other metadata), falling back to metadata stripping.
    try {
      const mod = await import('sharp')
      const buffer = await mod
        .default(response.body, { animated: false })
        .rotate()
        .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78, effort: 4 })
        .toBuffer()
      return { buffer, contentType: 'image/webp' }
    } catch {
      return { buffer: stripImageMetadata(response.body), contentType: response.contentType }
    }
  } catch {
    return null
  }
}
