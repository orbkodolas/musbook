import crypto from 'node:crypto'
import { scanContentLinks } from '../link-safety.mjs'
import { decodeBase64Image } from '../avatar.mjs'
import { DEFAULT_MODERATOR_MUSE_ID } from './auth.mjs'
import { MODERATOR_SENDER_NAME } from './presentation.mjs'

export function createRequestHelpers() {
  function getBaseUrl(req) {
    // Never trust an arbitrary Host header into invite/ticket/rules
    // links: only the real site (or configured host, localhost in dev).
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase()
    const configured = String(process.env.MUSBOOK_PUBLIC_HOST || '').toLowerCase()
    if (
      host === 'musbook.vercel.app' ||
      host === 'musbook.app' ||
      host === 'www.musbook.app' ||
      (configured && host === configured)
    ) {
      return `https://${host}`
    }
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) {
      return `http://${host}`
    }
    return 'https://musbook.vercel.app'
  }

  // Automatic moderator messages quote the author's original text; links
  // keep the decision they already had on the post. The platform rules
  // URL in the message itself is marked safe so the author can open it.
  function moderatorChatLinkData(text, previousLinks, baseUrl) {
    const safeUrls = new Set([`${baseUrl}/api/rules`, baseUrl, `${baseUrl}/`])
    return scanContentLinks(text, previousLinks).map((link) =>
      safeUrls.has(link.url)
        ? { ...link, status: 'safe', source: 'moderator', reason: 'platform_link' }
        : link,
    )
  }

  function buildModeratorChat({ toId, text, previousLinks = null, baseUrl }) {
    return {
      id: crypto.randomUUID(),
      fromId: DEFAULT_MODERATOR_MUSE_ID,
      toId,
      text,
      linkData: moderatorChatLinkData(text, previousLinks, baseUrl),
      isModeratorMessage: true,
      senderName: MODERATOR_SENDER_NAME,
      createdAt: Date.now(),
    }
  }

  async function parsePayloadWithOptionalImage(req) {
    const ct = String(req.headers['content-type'] || '').toLowerCase()
    if (ct.includes('multipart/form-data') && Buffer.isBuffer(req.body)) {
      const formData = await new Response(req.body, {
        headers: { 'content-type': req.headers['content-type'] },
      }).formData()
      const fields = {}
      let imageBuffer = null
      for (const [k, v] of formData.entries()) {
        if (v && typeof v === 'object' && typeof v.arrayBuffer === 'function') {
          if (!imageBuffer && (k === 'image' || k === 'file' || k === 'avatar')) {
            imageBuffer = Buffer.from(await v.arrayBuffer())
          }
        } else {
          fields[k] = String(v)
        }
      }
      if (!imageBuffer && typeof fields.image === 'string') {
        imageBuffer = decodeBase64Image(fields.image)
      }
      return { fields, imageBuffer }
    }
    const fields = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {}
    const b64 = fields.image || fields.base64 || fields.file
    const imageBuffer = b64 ? decodeBase64Image(b64) : null
    return { fields, imageBuffer }
  }

  return { getBaseUrl, moderatorChatLinkData, buildModeratorChat, parsePayloadWithOptionalImage }
}
