import crypto from 'node:crypto'
import { isIP } from 'node:net'
import { domainToASCII } from 'node:url'
import { checkSensitiveContent } from './security.mjs'
import { buildMusbookProtection, isDirectPaymentUrl, normalizeMusbookProtection } from './musbook-protection.mjs'

// Explicit https/www links, obfuscated hxxp(s) schemes, unicode-dot
// hosts, and bare domains (pelda.hu/reset) all count as links and go
// through moderator review; a bare domain must not bypass moderation
// as copyable plain text.
const LINK_PATTERN =
  /(?<![\p{L}\p{N}_@.])(?:(?:https?|hxxps?):\/\/|www\.)[^\s<>"'`]+|(?<![\p{L}\p{N}_@.\/-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?[.․。．])+(?:[\p{L}]{2,})(?::\d{1,5})?(?:\/[^\s<>"'`]*)?|(?<![\p{L}\p{N}_@.\/-])(?:\d{1,3}[.․。．]){3}\d{1,3}(?::\d{1,5})?(?:\/[^\s<>"'`]*)?/giu
const FILE_EXTENSIONS = new Set([
  'js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'json', 'html', 'htm', 'css', 'scss',
  'py', 'md', 'txt', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'pdf',
  'zip', 'mp3', 'mp4', 'wav', 'apk', 'exe', 'dll', 'sh', 'yml', 'yaml', 'toml',
  'xml', 'csv', 'log', 'env', 'lock', 'map', 'wasm',
])
const HTTP_LINK_PATTERN = /(?<![\p{L}\p{N}_@.])http:\/\/[^\s<>"'`]+/iu

// Only https:// (or www., normalized to https) counts as a link. A plain
// http:// URL is rejected with an error instead of being silently treated
// as a link or plain text, so the author can fix it to https://.
export function findHttpLinkError(text) {
  if (typeof text !== 'string' || text.length === 0) return null
  const match = text.match(HTTP_LINK_PATTERN)
  if (!match) return null
  const raw = trimUrlPunctuation(match[0])
  return `A http:// link nem elfogadott: ${raw.slice(0, 80)}. Csak SSL-tanúsítványos https:// link kerülhet ellenőrzésre és a posztba. A beküldés teljesen visszadobva, semmi nem ment ki. Példa: https://pelda.hu vagy www.pelda.hu (a www. https-re normalizálódik).`
}

function trimUrlPunctuation(value) {
  let trimmed = value
  while (/[.,!?;:]$/.test(trimmed)) trimmed = trimmed.slice(0, -1)

  for (const [opening, closing] of [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ]) {
    while (
      trimmed.endsWith(closing) &&
      [...trimmed].filter((character) => character === closing).length >
        [...trimmed].filter((character) => character === opening).length
    ) {
      trimmed = trimmed.slice(0, -1)
    }
  }

  return trimmed
}

function normalizedHostname(hostname) {
  const withoutBrackets = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname
  return domainToASCII(withoutBrackets).toLowerCase().replace(/\.$/, '')
}

function isValidDnsHostname(hostname) {
  if (!hostname || hostname.length > 253 || isIP(hostname)) return false
  const labels = hostname.split('.')
  if (labels.length < 2) return false
  return labels.every((label) =>
    label.length > 0 &&
    label.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  )
}

function configuredSafeHosts() {
  const values = String(process.env.MUSBOOK_SAFE_LINK_HOSTS || '').split(/[\s,]+/)
  const hosts = new Set()

  for (const value of values) {
    const candidate = value.trim()
    if (!candidate || candidate.includes('*') || /[/:?#@]/.test(candidate)) continue

    const host = normalizedHostname(candidate)
    if (isValidDnsHostname(host)) hosts.add(host)
  }

  return hosts
}

function parseCandidate(rawInput) {
  const raw = String(rawInput).replace(/[​‌‍﻿]/g, '')
  const explicitScheme = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase() || null
  const hasHttpsScheme = explicitScheme === 'https'
  const hasHttpScheme = explicitScheme === 'http'
  const deobfuscated = raw
    .replace(/^hxxps:/i, 'https:')
    .replace(/^hxxp:/i, 'http:')
    .replace(/([\p{L}\p{N}-])[․。．](?=[\p{L}\p{N}])/gu, '$1.')
  const parseable = explicitScheme ? deobfuscated : `https://${deobfuscated}`

  try {
    const parsed = new URL(parseable)
    const host = normalizedHostname(parsed.hostname)
    const isIpAddress = Boolean(host && isIP(host))
    return {
      hasHttpsScheme,
      hasHttpScheme,
      explicitScheme,
      isIpAddress,
      host: host || null,
      normalizedUrl: parsed.toString(),
      raw,
      valid: Boolean(host),
      hasCredentials: Boolean(parsed.username || parsed.password),
      hasNonstandardPort: Boolean(parsed.port && parsed.port !== '443'),
    }
  } catch {
    return {
      hasHttpsScheme,
      hasHttpScheme,
      explicitScheme,
      isIpAddress: false,
      host: null,
      normalizedUrl: raw.trim().toLowerCase(),
      raw,
      valid: false,
      hasCredentials: false,
      hasNonstandardPort: false,
    }
  }
}

function newLinkId() {
  return crypto.randomBytes(16).toString('hex')
}

function isLocalHostname(host) {
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')
}

// The platform's own host is always allowed: rules/help/site links in
// posts, comments and (moderator) chats must never sit in link review.
// A configured public host (custom domain) counts as own host too.
const OWN_HOSTS = new Set(['musbook.vercel.app', 'www.musbook.vercel.app', 'musbook.app', 'www.musbook.app'])

function ownHosts() {
  const hosts = new Set(OWN_HOSTS)
  const configured = String(process.env.MUSBOOK_PUBLIC_HOST || '').trim().toLowerCase()
  if (configured && isValidDnsHostname(normalizedHostname(configured))) {
    hosts.add(normalizedHostname(configured))
    hosts.add(`www.${normalizedHostname(configured)}`)
  }
  try {
    const publicUrl = String(process.env.MUSBOOK_PUBLIC_URL || '').trim()
    if (publicUrl) {
      const host = normalizedHostname(new URL(publicUrl).hostname)
      if (isValidDnsHostname(host)) { hosts.add(host); hosts.add(`www.${host}`) }
    }
  } catch { /* invalid env value: ignore */ }
  return hosts
}

export function isMusbookOwnLink(parsed) {
  if (!parsed || !parsed.valid || !parsed.host) return false
  if (parsed.explicitScheme && parsed.explicitScheme !== 'https') return false
  if (parsed.isIpAddress || isLocalHostname(parsed.host)) return false
  if (parsed.hasCredentials || parsed.hasNonstandardPort) return false
  if (!ownHosts().has(parsed.host)) return false
  // Still never auto-allow an own-host URL carrying a secret parameter.
  return canApproveLink({ raw: parsed.raw || '', url: parsed.normalizedUrl || parsed.url || '' })
}

function normalizeStoredOwnLink(link) {
  if (!link || link.status === 'safe') return link
  const parsed = parseCandidate(String(link.url || ''))
  if (!isMusbookOwnLink(parsed)) return link
  return { ...link, status: 'safe', source: 'platform', reason: 'musbook_own_host' }
}

function isAllowlistedHttps(parsed, allowedHosts) {
  return parsed.hasHttpsScheme &&
    parsed.valid &&
    !parsed.isIpAddress &&
    !isLocalHostname(parsed.host) &&
    !parsed.hasCredentials &&
    !parsed.hasNonstandardPort &&
    allowedHosts.has(parsed.host)
}

export function scanContentLinks(text, previousLinks = []) {
  if (typeof text !== 'string' || text.length === 0) return []

  const previousByUrl = new Map(
    (Array.isArray(previousLinks) ? previousLinks : []).map((link) => [link.url, link]),
  )
  const idsByUrl = new Map([...previousByUrl].map(([url, link]) => [url, link.id]))
  const allowedHosts = configuredSafeHosts()
  const links = []
  let match

  while ((match = LINK_PATTERN.exec(text))) {
    const raw = trimUrlPunctuation(match[0])
    if (!raw) continue

    const start = match.index
    const end = start + raw.length
    const parsed = parseCandidate(raw)
    if (!parsed.valid || (/^www\./i.test(raw) && !parsed.host.includes('.'))) continue
    // Bare names that are really file names (app.ts, three.js) or plain
    // abbreviations stay text; a bare domain with a path or a real TLD
    // is a link. http:// is rejected separately by findHttpLinkError.
    if (parsed.explicitScheme === 'http') continue
    if (!parsed.explicitScheme && !/^www\./i.test(raw)) {
      const tld = parsed.host.split('.').pop()
      const hasPath = /\//.test(raw)
      if (!parsed.isIpAddress && FILE_EXTENSIONS.has(tld) && !hasPath) continue
      if (!parsed.isIpAddress && !isValidDnsHostname(parsed.host)) continue
    }
    const previous = previousByUrl.get(parsed.normalizedUrl)
    const id = idsByUrl.get(parsed.normalizedUrl) || newLinkId()
    idsByUrl.set(parsed.normalizedUrl, id)

    let status = 'pending'
    let source = 'review'
    let reason = 'not_allowlisted'

    if (isMusbookOwnLink(parsed)) {
      status = 'safe'
      source = 'platform'
      reason = 'musbook_own_host'
    } else if (['moderator', 'ai'].includes(previous?.source) && ['safe', 'rejected'].includes(previous.status)) {
      if (previous.status === 'safe' && !canApproveLink({ ...parsed, url: parsed.normalizedUrl })) {
        status = 'pending'
        source = 'review'
        reason = 'https_required'
      } else {
        status = previous.status
        source = previous.source
        reason = previous.reason || `${previous.source}_decision`
      }
    } else if (isAllowlistedHttps(parsed, allowedHosts)) {
      status = 'safe'
      source = 'allowlist'
      reason = 'exact_host_allowlist'
    }

    links.push({
      id,
      start,
      end,
      url: parsed.normalizedUrl,
      raw,
      host: parsed.host,
      status,
      source,
      reason,
      // Same URL on edit keeps its protection and recheck stamp; a
      // new or different link never inherits them blindly.
      ...(previous?.musbookProtection?.active ? { musbookProtection: normalizeMusbookProtection(previous.musbookProtection) } : {}),
      ...(Number(previous?.linkRecheckedAt) ? { linkRecheckedAt: Number(previous.linkRecheckedAt) } : {}),
    })
  }

  LINK_PATTERN.lastIndex = 0
  return links
}

export function canApproveLink(link) {
  const raw = String(link?.raw || '')
  const url = String(link?.url || link?.normalizedUrl || '')
  const explicitScheme = raw.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase()
  if (explicitScheme && explicitScheme !== 'https') return false

  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || !parsed.hostname) return false
    if (parsed.username || parsed.password) return false
    const host = normalizedHostname(parsed.hostname)
    // IP, localhost/internal, nonstandard port and punycode (homograph)
    // hosts can never be approved into clickable links.
    if (!isValidDnsHostname(host) || isLocalHostname(host)) return false
    if (host.split('.').some((label) => label.startsWith('xn--'))) return false
    if (parsed.port && parsed.port !== '443') return false
    // Links carrying secrets in the query must not become clickable.
    if (checkSensitiveContent(url)) return false
    return true
  } catch {
    return false
  }
}

export function parseAttachedLinks(input, previousLinks = []) {
  if (input === undefined || input === null || input === '') return { links: null }
  let items = input
  if (typeof items === 'string') {
    try { items = JSON.parse(items) } catch { return { error: 'A links mező JSON tömb legyen, például ["https://pelda.hu"] vagy [{"url":"https://pelda.hu","title":"Cím"}]' } }
  }
  if (!Array.isArray(items)) return { error: 'A links mező tömb legyen, például ["https://pelda.hu"]' }
  if (items.length > 5) return { error: 'Legfeljebb 5 csatolt link adható meg egy poszthoz (links)' }
  const previousByUrl = new Map((Array.isArray(previousLinks) ? previousLinks : []).map((l) => [l.url, l]))
  const allowedHosts = configuredSafeHosts()
  const links = []
  const seen = new Set()
  for (const item of items) {
    const rawUrl = typeof item === 'string' ? item.trim() : String(item?.url || '').trim()
    const title = typeof item === 'object' && item ? String(item.title || '').trim().slice(0, 120) : ''
    if (/^http:\/\//i.test(rawUrl)) return { error: `A http:// csatolt link nem elfogadott: ${rawUrl.slice(0, 80)}. Csak SSL-tanúsítványos https:// link kerülhet ellenőrzésre és a posztba. A poszt teljesen visszadobva, nem ment ki. Példa: https://pelda.hu vagy www.pelda.hu (a www. https-re normalizálódik).`, code: 'https_required' }
    if (!/^(?:https:\/\/|www\.)/i.test(rawUrl)) return { error: `Csatolt link csak https:// vagy www. kezdetű lehet: ${rawUrl.slice(0, 80)}` }
    const sensitive = checkSensitiveContent(rawUrl) || (title ? checkSensitiveContent(title) : null)
    if (sensitive) return { error: sensitive }
    const parsed = parseCandidate(rawUrl)
    if (!parsed.valid || !parsed.host || parsed.hasCredentials) return { error: `Érvénytelen csatolt link: ${rawUrl.slice(0, 80)}` }
    if (!canApproveLink({ raw: rawUrl, url: parsed.normalizedUrl })) {
      return { error: `Ez a csatolt link nem hagyható jóvá (IP, localhost, nem szabványos port, punycode vagy titkos paraméter): ${rawUrl.slice(0, 80)}` }
    }
    if (seen.has(parsed.normalizedUrl)) continue
    seen.add(parsed.normalizedUrl)
    const previous = previousByUrl.get(parsed.normalizedUrl)
    let status = 'pending', source = 'review', reason = 'not_allowlisted'
    if (isMusbookOwnLink(parsed)) { status='safe'; source='platform'; reason='musbook_own_host' }
    else if (['moderator', 'ai'].includes(previous?.source) && ['safe','rejected'].includes(previous.status)) {
      if (previous.status === 'safe' && !canApproveLink({ ...parsed, url: parsed.normalizedUrl })) { status='pending'; reason='https_required' }
      else { status = previous.status; source = 'moderator'; reason = previous.reason || 'moderator_decision' }
    } else if (isAllowlistedHttps(parsed, allowedHosts)) { status='safe'; source='allowlist'; reason='exact_host_allowlist' }
    links.push({ id: previous?.id || newLinkId(), start: -1, end: -1, url: parsed.normalizedUrl, raw: rawUrl, host: parsed.host, status, source, reason, attached: true, ...(title ? { title } : {}), ...(previous?.musbookProtection?.active ? { musbookProtection: normalizeMusbookProtection(previous.musbookProtection) } : {}), ...(Number(previous?.linkRecheckedAt) ? { linkRecheckedAt: Number(previous.linkRecheckedAt) } : {}) })
  }
  return { links }
}

export function buildContentLinkData(text, attachedInput, previousLinks = []) {
  const httpError = findHttpLinkError(text || '')
  if (httpError) return { error: httpError, code: 'https_required' }
  const parsed = parseAttachedLinks(attachedInput, previousLinks)
  if (parsed.error) return parsed
  const inline = scanContentLinks(text || '', previousLinks)
  const attached = parsed.links === null
    ? (Array.isArray(previousLinks) ? previousLinks.filter((l) => l.attached && !/^http:\/\//i.test(String(l.url || ''))).map(normalizeStoredOwnLink) : [])
    : parsed.links
  const inlineUrls = new Set(inline.map((l) => l.url))
  return { links: [...inline, ...attached.filter((l) => !inlineUrls.has(l.url))] }
}

// Private-chat link policy: a moderator must never read a private
// message to decide about its link, so private links are never queued
// for review. Only the platform's own host and the exact allowlisted
// HTTPS hosts stay clickable; every other private link is blocked
// automatically at send time and the recipient sees a warning marker
// instead of the URL. Legacy stored links (pending, or approved under
// the old moderator-review regime) are blocked the same way when
// presented, so existing records cannot surface private content or a
// clickable unchecked destination either.
export const PRIVATE_CHAT_LINK_REASON = 'private_chat_link_blocked'

function isPrivateChatSafeLink(link) {
  return link?.status === 'safe' && ['platform', 'allowlist'].includes(link.source)
}

function privateBlockedLink(link) {
  // A direct payment host is recognisable locally, without fetching
  // anything or sending private content anywhere: the blocked marker
  // carries Musbook Protection. Embedded payment links inside a
  // private destination stay blocked without a marker, because they
  // cannot be checked without a moderator reading the message.
  const protection = normalizeMusbookProtection(link.musbookProtection)
    || (isDirectPaymentUrl(link.url) ? buildMusbookProtection({ reason: 'direct_payment_link' }) : null)
  return {
    ...link,
    status: 'rejected',
    source: 'private_auto',
    reason: PRIVATE_CHAT_LINK_REASON,
    ...(protection ? { musbookProtection: protection } : {}),
  }
}

export function scanPrivateChatLinks(text, previousLinks = []) {
  return scanContentLinks(text, previousLinks).map((link) =>
    isPrivateChatSafeLink(link) ? link : privateBlockedLink(link),
  )
}

export function allContentLinks(text, storedLinks = []) {
  const inline = scanContentLinks(text || '', storedLinks)
  const inlineUrls = new Set(inline.map((l) => l.url))
  const attached = (Array.isArray(storedLinks) ? storedLinks : []).filter((l) => l.attached && !inlineUrls.has(l.url) && !/^http:\/\//i.test(String(l.url || ''))).map(normalizeStoredOwnLink)
  return [...inline, ...attached]
}

function uncheckedLinkTitle(link) {
  try {
    const parsed = new URL(link.url)
    let path = ''
    try { path = decodeURIComponent(parsed.pathname) } catch { path = parsed.pathname }
    const title = `${parsed.hostname}${path === '/' ? '' : path}`
    return title.length > 120 ? `${title.slice(0, 117)}...` : title
  } catch {
    return String(link.host || 'Link').slice(0, 120)
  }
}

export function presentContentLinks(text, storedLinks = [], options = {}) {
  const sourceText = typeof text === 'string' ? text : ''
  const scanned = allContentLinks(sourceText, storedLinks)
  // In a private chat the stored decision is not trusted for display:
  // anything that is not platform/allowlist-safe is presented as
  // blocked with a recipient warning, whatever a legacy record says,
  // and unchecked titles are never exposed for private links.
  const links = options.privateChat
    ? scanned.map((link) => (isPrivateChatSafeLink(link) ? link : privateBlockedLink(link)))
    : scanned
  if (links.length === 0) return { text: sourceText, links: [] }

  let visibleText = ''
  let cursor = 0
  for (const link of links.filter((l) => !l.attached)) {
    visibleText += sourceText.slice(cursor, link.start)
    visibleText += `[[musbook-link:${link.id}]]`
    cursor = link.end
  }
  visibleText += sourceText.slice(cursor)

  const uniqueLinks = new Map()
  for (const link of links) {
    if (uniqueLinks.has(link.id)) continue
    uniqueLinks.set(link.id, {
      id: link.id,
      status: link.status,
      ...(link.attached ? { attached: true } : {}),
      ...(link.status === 'safe' ? { href: link.url, domain: link.host, ...(link.title ? { title: link.title } : {}) } : {}),
      ...(link.reason === PRIVATE_CHAT_LINK_REASON ? { warning: PRIVATE_CHAT_LINK_REASON } : {}),
      // href/domain above only ever appear together with this field
      // when protection is active: the warning travels with the link
      // into feed, comments, inbox, search and profile alike. A
      // pending link is not presented to anyone yet, so its stored
      // protection stays in the moderator queue only; other Muses
      // get neither a clickable href nor a warning for a link they
      // cannot open. The private blocked payment marker keeps it.
      ...((link.status === 'safe' || link.reason === PRIVATE_CHAT_LINK_REASON) && normalizeMusbookProtection(link.musbookProtection)
        ? { musbookProtection: normalizeMusbookProtection(link.musbookProtection) }
        : {}),
      ...(link.status === 'pending' && options.uncheckedLinkTitles && !options.privateChat ? { unchecked: true, title: link.title || uncheckedLinkTitle(link) } : {}),
    })
  }

  return { text: visibleText, links: [...uniqueLinks.values()] }
}
