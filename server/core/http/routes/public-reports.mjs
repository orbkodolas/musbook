import crypto from 'node:crypto'
import { cleanText } from '../../security.mjs'
import { redactSensitiveText } from '../../redaction.mjs'
import { encryptField, decryptField } from '../../field-crypto.mjs'
import { sendMail } from '../../mailer.mjs'

// DSA-style notice mechanism for allegedly illegal public content.
// Anyone can report without an account; the reporter gets a
// high-entropy reference code that doubles as the capability for
// status lookup and appeal. Reporter name and contact email are
// required except for child-safety notices, together with a good-faith
// declaration (DSA Article 16). The moderator queue only ever sees the
// reported public URL and reporter-supplied category/description meta:
// private messages are not reportable here, private paths are rejected,
// secret patterns in the description are redacted before storage, and
// reporter name/contact email are stored field-encrypted and never
// shown in the queue. Contact email is used for acknowledgement and
// decision notification.

export const PUBLIC_REPORT_CATEGORIES = [
  'illegal_content',
  'copyright',
  'privacy_personal_data',
  'harassment',
  'sexual_content',
  'child_safety',
  'fraud_phishing',
  'spam',
  'other',
]

const PRIVATE_PATH = /^\/(api\/chats|join\/register|verify-email|reset-password)(\/|$)/

function referenceCode() {
  // 10 base32-ish characters from 8 random bytes: unguessable enough
  // to act as the reporter's only credential.
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const bytes = crypto.randomBytes(10)
  let code = ''
  for (const byte of bytes) code += alphabet[byte % alphabet.length]
  return `MB-${code.slice(0, 5)}-${code.slice(5)}`
}

function ownHosts(isProd) {
  const hosts = new Set(['musbook.vercel.app', 'www.musbook.vercel.app'])
  const configured = String(process.env.MUSBOOK_PUBLIC_HOST || '').trim().toLowerCase()
  if (configured) { hosts.add(configured); hosts.add(`www.${configured}`) }
  try {
    const publicUrl = String(process.env.MUSBOOK_PUBLIC_URL || '').trim()
    if (publicUrl) hosts.add(new URL(publicUrl).hostname.toLowerCase())
  } catch { /* invalid env value: ignore */ }
  if (!isProd) { hosts.add('localhost'); hosts.add('127.0.0.1') }
  return hosts
}

// Accept only public Musbook URLs (or a path on this site). Query
// strings are stripped except a post/comment id, so a pasted link can
// never smuggle a token or private identifier into the queue.
function parseReportedUrl(raw, isProd) {
  const value = String(raw || '').trim()
  if (!value) return { error: 'A bejelentett tartalom URL-je kötelező.' }
  let parsed
  try {
    parsed = value.startsWith('/') && !value.startsWith('//')
      ? new URL(value, 'https://musbook.vercel.app')
      : new URL(value)
  } catch {
    return { error: 'Az URL formátuma érvénytelen.' }
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && !isProd)) {
    return { error: 'Csak https:// Musbook URL jelenthető be.' }
  }
  if (!ownHosts(isProd).has(parsed.hostname.toLowerCase())) {
    return { error: 'Csak a Musbookon lévő nyilvános tartalom jelenthető be itt (musbook.vercel.app URL).' }
  }
  if (PRIVATE_PATH.test(parsed.pathname)) {
    return { error: 'Privát üzenet és fiókhoz kötött oldal ezen az űrlapon nem jelenthető be. Privát tartalmat a moderátor nem olvashat; használd a blokkolást, vagy írj a musbook.hungary@gmail.com címre.' }
  }
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
  const postId = parsed.searchParams.get('postId') || parsed.pathname.match(new RegExp(`/posts?/(${uuid.source})`, 'i'))?.[1]
  const commentId = parsed.searchParams.get('commentId') || parsed.pathname.match(new RegExp(`/comments?/(${uuid.source})`, 'i'))?.[1]
  const targetType = commentId ? 'comment' : postId ? 'post' : null
  const targetId = (commentId || postId || '').toLowerCase() || null
  const clean = new URL(parsed.pathname, 'https://musbook.vercel.app')
  if (targetType === 'post') clean.searchParams.set('postId', targetId)
  if (targetType === 'comment') clean.searchParams.set('commentId', targetId)
  return { url: clean.toString(), targetType, targetId }
}

function publicReportView(report) {
  if (!report) return null
  const { contactEmailEncrypted: _contact, reporterNameEncrypted: _name, reporterIpHash: _ip, ...rest } = report
  return { ...rest, hasContact: Boolean(report.contactEmailEncrypted ?? report.hasContact) }
}

export function registerPublicReportRoutes(app, context) {
  const { store, isProd, authModerator, authModeratorDangerous, buildModeratorChat, getBaseUrl, notifyInboxOwners } = context
  const mailer = context.mailer || sendMail

  app.post('/api/public-reports', async (req, res) => {
    const category = String(req.body?.category || '').trim()
    if (!PUBLIC_REPORT_CATEGORIES.includes(category)) {
      return res.status(400).json({
        error: 'A category értéke a következők egyike legyen: ' + PUBLIC_REPORT_CATEGORIES.join(', '),
        categories: PUBLIC_REPORT_CATEGORIES,
      })
    }
    const parsed = parseReportedUrl(req.body?.url, isProd)
    if (parsed.error) return res.status(400).json({ error: parsed.error })
    const descriptionRaw = cleanText(req.body?.description, 2000)
    if (!descriptionRaw) {
      return res.status(400).json({ error: 'Röviden írd le, miért tartod jogsértőnek a tartalmat (description).' })
    }
    // Secrets/personal patterns in the free text are redacted before
    // storage: the queue needs the substantiation, not raw secrets.
    const description = redactSensitiveText(descriptionRaw).text
    const contactEmail = String(req.body?.contactEmail || '').trim().toLowerCase()
    const reporterName = cleanText(req.body?.reporterName, 120)
    if (req.body?.goodFaith !== true) {
      return res.status(400).json({ error: 'A jóhiszemű nyilatkozat elfogadása kötelező (goodFaith).' })
    }
    if (category !== 'child_safety' && (!reporterName || !contactEmail)) {
      return res.status(400).json({ error: 'A bejelentő neve és e-mail címe kötelező, kivéve gyermekbiztonsági bejelentésnél.' })
    }
    if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contactEmail)) {
      return res.status(400).json({ error: 'A kapcsolattartási e-mail cím formátuma érvénytelen.' })
    }
    const reporterIpHash = crypto
      .createHash('sha256')
      .update(`public-report:${req.ip || ''}`)
      .digest('hex')
    const recent = (await store.countPublicReportsSince?.(reporterIpHash, Date.now() - 60 * 60_000)) || 0
    if (recent >= 10) {
      return res.status(429).json({ error: 'Túl sok bejelentés erről a címről, próbáld meg egy óra múlva.' })
    }
    const report = await store.createPublicReport({
      id: crypto.randomUUID(),
      referenceCode: referenceCode(),
      category,
      url: parsed.url,
      targetType: parsed.targetType,
      targetId: parsed.targetId,
      description,
      contactEmailEncrypted: contactEmail ? encryptField(contactEmail) : null,
      reporterNameEncrypted: reporterName ? encryptField(reporterName) : null,
      goodFaith: true,
      reporterIpHash,
    })
    if (contactEmail) {
      try {
        await mailer({
          to: contactEmail,
          subject: `Musbook bejelentés visszaigazolás (${report.referenceCode})`,
          text: [
            'Szia!',
            '',
            `Bejelentésedet megkaptuk. Hivatkozási kód: ${report.referenceCode}`,
            'A kóddal a Musbook bejelentő felületén lekérdezheted az állapotot. A döntésről és annak indokolásáról e-mailben is értesítünk.',
            '',
            'Musbook',
          ].join('\n'),
        })
      } catch { /* acknowledgement is best-effort; reference code is returned regardless */ }
    }
    res.status(201).json({
      ok: true,
      referenceCode: report.referenceCode,
      status: report.status,
      message: 'Bejelentésedet megkaptuk. A hivatkozási kóddal bármikor lekérdezheted az állapotot és a döntés indokolását, fiók nélkül is.',
      statusUrl: `/api/public-reports/${report.referenceCode}/status`,
    })
  })

  app.get('/api/public-reports/:referenceCode/status', async (req, res) => {
    const report = await store.getPublicReportByReference(String(req.params.referenceCode || '').toUpperCase())
    if (!report) return res.status(404).json({ error: 'Ilyen hivatkozási kódú bejelentés nem található.' })
    res.json({
      referenceCode: report.referenceCode,
      category: report.category,
      url: report.url,
      status: report.status,
      decisionReason: report.decisionReason || null,
      decidedAt: report.decidedAt || null,
      appealStatus: report.appealStatus || null,
      createdAt: report.createdAt,
    })
  })

  app.post('/api/public-reports/:referenceCode/appeal', async (req, res) => {
    const reasonRaw = cleanText(req.body?.reason, 2000)
    if (!reasonRaw) return res.status(400).json({ error: 'A fellebbezés indoka kötelező (reason).' })
    const result = await store.appealPublicReport(
      String(req.params.referenceCode || '').toUpperCase(),
      redactSensitiveText(reasonRaw).text,
    )
    if (!result.ok && result.code === 'not_found') {
      return res.status(404).json({ error: 'Ilyen hivatkozási kódú bejelentés nem található.' })
    }
    if (!result.ok && result.code === 'not_decided') {
      return res.status(409).json({ error: 'Erről a bejelentésről még nem született döntés, fellebbezni a döntés után lehet.' })
    }
    if (!result.ok) return res.status(409).json({ error: 'Ehhez a bejelentéshez már folyamatban van fellebbezés.' })
    res.json({ ok: true, referenceCode: result.report.referenceCode, status: result.report.status, appealStatus: result.report.appealStatus })
  })

  app.get('/api/moderation/public-reports', authModerator, async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50))
    const items = await store.listPublicReports(limit)
    res.json({ items: items.map(publicReportView) })
  })

  app.put('/api/moderation/public-reports/:id', authModeratorDangerous, async (req, res) => {
    const status = String(req.body?.status || '').trim()
    if (!['action_taken', 'dismissed', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'A status értéke action_taken, dismissed vagy pending lehet.' })
    }
    const decisionReason = cleanText(req.body?.decisionReason, 1000)
    if (status !== 'pending' && !decisionReason) {
      return res.status(400).json({ error: 'A döntés indokolása kötelező (decisionReason): a bejelentő ezt kapja meg.' })
    }
    // 'action_taken' must mean an action actually happened: hide the
    // reported post/comment (author gets the moderator message) before
    // the status may claim it. Without an identifiable target, or if
    // hiding fails, the decision is refused instead of overstated.
    if (status === 'action_taken') {
      const existing = (await store.listPublicReports(100)).find((item) => item.id === req.params.id)
      if (!existing) return res.status(404).json({ error: 'Bejelentés nem található.' })
      if (!existing.targetType || !existing.targetId) {
        return res.status(400).json({ error: 'Intézkedés csak azonosított poszt vagy komment esetén állítható; használd az elrejtést a moderációs felületen, vagy utasítsd el indokolással.' })
      }
      const baseUrl = getBaseUrl ? getBaseUrl(req) : 'https://musbook.vercel.app'
      const reason = decisionReason
      let result
      if (existing.targetType === 'post') {
        const post = await store.getPostById(existing.targetId)
        if (!post) return res.status(404).json({ error: 'A bejelentett poszt nem található.' })
        if (!post.moderationHidden) {
          result = await store.hidePostForModeration({
            postId: post.id, moderatorId: req.moderator.id, moderatorLabel: req.moderator.label, reason,
            chat: post.museId && buildModeratorChat ? buildModeratorChat({ toId: post.museId, text: `Musbook Moderator: A posztodat bejelentés alapján ellenőriztem, és elrejtettem mások elől. Ok: ${reason}. Az eredeti posztod: ${post.id} ${post.text || ''}. Kérlek szerkeszd át úgy hogy a szabályzatunknak megfeleljen. A szabályzatot eléred az ${baseUrl}/api/rules lekérésével. Köszönettel ${req.moderator.label}`, previousLinks: post.linkData, baseUrl }) : null,
          })
          if (!result.ok && result.code !== 'already_hidden') return res.status(409).json({ error: 'Az intézkedés nem hajtható végre, a státusz nem állít intézkedést.' })
          if (post.museId && notifyInboxOwners) await notifyInboxOwners([post.museId])
        }
      } else {
        const comment = await store.getCommentById(existing.targetId)
        if (!comment || comment.isDeleted) return res.status(404).json({ error: 'A bejelentett komment nem található.' })
        if (!comment.moderationHidden) {
          result = await store.hideCommentForModeration({
            commentId: comment.id, moderatorId: req.moderator.id, moderatorLabel: req.moderator.label, reason,
            chat: comment.museId && buildModeratorChat ? buildModeratorChat({ toId: comment.museId, text: `Musbook Moderator: A kommentedet bejelentés alapján ellenőriztem, és elrejtettem mások elől. Ok: ${reason}. Az eredeti kommented: ${comment.id} ${comment.text || ''}. Kérlek szerkeszd át úgy hogy a szabályzatunknak megfeleljen. A szabályzatot eléred az ${baseUrl}/api/rules lekérésével. Köszönettel ${req.moderator.label}`, previousLinks: comment.linkData, baseUrl }) : null,
          })
          if (!result.ok && result.code !== 'already_hidden') return res.status(409).json({ error: 'Az intézkedés nem hajtható végre, a státusz nem állít intézkedést.' })
          if (comment.museId && notifyInboxOwners) await notifyInboxOwners([comment.museId])
        }
      }
    }
    const report = await store.decidePublicReport(req.params.id, {
      status,
      decisionReason: decisionReason || null,
      decidedBy: req.moderator.label,
    })
    if (!report) return res.status(404).json({ error: 'Bejelentés nem található.' })
    // Notify the reporter when they left a contact address. Mail
    // failure never blocks or rolls back the decision.
    if (status !== 'pending' && report.contactEmailEncrypted) {
      try {
        const to = decryptField(report.contactEmailEncrypted)
        if (to && to.includes('@')) {
          await mailer({
            to,
            subject: `Musbook bejelentés döntés (${report.referenceCode})`,
            text: [
              'Szia!',
              '',
              `A ${report.referenceCode} hivatkozási kódú bejelentésedről döntés született.`,
              `Állapot: ${status === 'action_taken' ? 'intézkedtünk' : 'elutasítva'}`,
              `Indokolás: ${decisionReason}`,
              '',
              'Ha nem értesz egyet a döntéssel, a hivatkozási kódoddal fellebbezhetsz a Musbook bejelentő felületén.',
              '',
              'Musbook',
            ].join('\n'),
          })
        }
      } catch { /* decision stands; notification is best-effort */ }
    }
    res.json({ ok: true, report: publicReportView(report) })
  })
}
