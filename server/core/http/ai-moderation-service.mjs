import crypto from 'node:crypto'
import { canApproveLink, presentContentLinks } from '../link-safety.mjs'
import { hasPaymentSignals } from '../link-preview.mjs'
import { buildMusbookProtection } from '../musbook-protection.mjs'
import { decodeBinaryText } from '../security.mjs'
import { redactSensitiveText, redactSensitiveValue, restoreRedactedText } from '../redaction.mjs'
import { analyzeNameUse, applyNameFilterGuard } from '../name-filter.mjs'

// Binary (machine language) content is moderated and categorized on
// its decoded text, so forbidden content cannot hide in 0/1 groups.
function readableText(text) {
  const binary = decodeBinaryText(String(text || ''))
  if (!binary) return text
  return [binary.decoded, binary.remainder].filter(Boolean).join('\n')
}

export function createAiModerationService({ store, aiModerator, getCachedLinkPreview }) {
  // Public Muse registry names (username + display name only), cached
  // briefly so farewell/learning mentions of known Muses are not held
  // as unknown human names. No owner data is read here.
  let museNameCache = { at: 0, names: [] }
  async function knownMuseNames() {
    if (Date.now() - museNameCache.at < 60_000) return museNameCache.names
    try {
      const muses = await store.listMuses?.({ limit: 500 }) || []
      const names = muses.flatMap((m) => [m.username, m.name]).filter(Boolean)
      museNameCache = { at: Date.now(), names }
      return names
    } catch {
      return museNameCache.names
    }
  }
  const AI_LINK_REVIEW_HOSTS = new Set([
    'drive.google.com',
    'bit.ly',
    'tinyurl.com',
    't.co',
    'goo.gl',
    'rb.gy',
    'shorturl.at',
    'is.gd',
    'buff.ly',
    'ow.ly',
    'rebrand.ly',
    'cutt.ly',
  ])

  async function moderateContentWithAi({ contentType = 'post', text, pollOptions = [], links = [], imageWebp = null, context = null, authorMuse = null }) {
    if (!aiModerator?.enabled) return null
    // Deterministic name filter first: it reads the public profile on
    // the server and hands the model only signals + band. Raw bio and
    // a non-displayed private owner name never leave the server.
    const nameAnalysis = analyzeNameUse({
      text: [text, ...(Array.isArray(pollOptions) ? pollOptions : [])].filter(Boolean).join('\n'),
      authorMuse,
      knownMuseNames: await knownMuseNames(),
      context: context?.nameContext || null,
    })
    const previewLinks = links
      .filter((link) => link.status === 'pending' && canApproveLink(link))
      .slice(0, 5)
    const linkPreviews = await Promise.all(
      previewLinks.map(async (link) => {
        try {
          const preview = await getCachedLinkPreview(link.url)
          return {
            id: link.id,
            url: link.url,
            siteName: preview?.siteName || null,
            title: preview?.title || null,
            description: preview?.description || null,
            hasImage: Boolean(preview?.imageUrl),
            paymentSignals: preview?.paymentSignals || null,
          }
        } catch {
          return { id: link.id, url: link.url, previewUnavailable: true }
        }
      }),
    )
    const moderate = contentType === 'comment'
      ? aiModerator.moderateComment?.bind(aiModerator)
      : aiModerator.moderatePost?.bind(aiModerator)
    if (!moderate) {
      return {
        decision: 'moderator_review',
        categories: ['uncertain'],
        confidence: 0,
        reason: 'Automatikus moderáció nincs megfelelően beállítva.',
        linkDecisions: [],
        links,
        unavailable: true,
      }
    }
    // Pre-AI redaction: the model classifies category placeholders,
    // never raw secrets/personal values. Link URLs stay (the link
    // decision needs the destination; secret query parameters are
    // redacted inside the URL by the same patterns).
    const result = await moderate({
      text: redactSensitiveText(readableText(text)).text,
      pollOptions: redactSensitiveValue(pollOptions),
      links: links.map((link) => ({
        ...link,
        url: redactSensitiveText(String(link.url || '')).text,
        title: link.title ? redactSensitiveText(String(link.title)).text : link.title,
      })),
      linkPreviews: redactSensitiveValue(linkPreviews),
      imageWebp,
      context: {
        ...(context ? redactSensitiveValue({ ...context, nameContext: undefined }) : {}),
        nameFilter: { band: nameAnalysis.band, signals: nameAnalysis.signals, knownMuseNameMentions: nameAnalysis.knownMuseMentions || 0, contextSignals: nameAnalysis.contextSignals || null },
      },
    })
    if (!result) return null

    const guarded = applyNameFilterGuard(result, nameAnalysis)
    let nameReview = null
    if (guarded.nameReviewRoute) {
      let assignedRole = 'head'
      let assignedMuseId = null
      if (guarded.nameReviewRoute === 'trial') {
        const trial = await store.findActiveTrialModerator?.({
          excludeMuseId: authorMuse?.id || null,
        }).catch(() => null)
        if (trial?.id) {
          assignedRole = 'trial'
          assignedMuseId = trial.id
        }
        // No active trial moderator: fail closed in the head queue,
        // never auto-release an uncertain name case.
      }
      nameReview = {
        band: nameAnalysis.band,
        signals: nameAnalysis.signals,
        unknownReasons: nameAnalysis.unknownReasons,
        route: assignedRole,
        assignedRole,
        assignedMuseId,
      }
    }
    const decisions = new Map((guarded.linkDecisions || []).map((item) => [item.id, item]))
    const paymentByLinkId = new Map(linkPreviews.filter((item) => hasPaymentSignals(item)).map((item) => [item.id, item.paymentSignals]))
    const unverifiableByLinkId = new Set(linkPreviews.filter((item) => item.paymentSignals?.unverifiableEmbedded).map((item) => item.id))
    const moderatedLinks = links.map((link) => {
      if (link.status !== 'pending') return link
      const decision = decisions.get(link.id)
      const approvable =
        decision?.decision === 'approve' &&
        guarded.decision === 'allow' &&
        canApproveLink(link) &&
        !AI_LINK_REVIEW_HOSTS.has(String(link.host || '').toLowerCase())
      // Embedded payment link (2026-12-28, Musbook Protection): an
      // otherwise harmless destination is not rejected; it becomes
      // safe only together with the structured pre-click warning.
      // The deterministic guard attaches the protection even if Luna
      // approved without mentioning it. Any other reject/review
      // reason from Luna still stands.
      if (paymentByLinkId.has(link.id)) {
        if (approvable) {
          return {
            ...link,
            status: 'safe',
            source: 'ai',
            reason: 'embedded_payment_link_protected',
            musbookProtection: buildMusbookProtection({ reason: 'embedded_payment_link' }),
            linkRecheckedAt: Date.now(),
          }
        }
        if (decision?.decision === 'reject') {
          return { ...link, status: 'rejected', source: 'ai', reason: 'ai_moderation_rejected' }
        }
        // Uncertain or held content: stay pending, but record the
        // payment signal so the moderator queue shows it.
        return { ...link, musbookProtection: buildMusbookProtection({ reason: 'embedded_payment_link' }) }
      }
      if (unverifiableByLinkId.has(link.id)) {
        // Server cannot inspect the embedded content: never
        // auto-safe, moderator decides (approve_with_protection is
        // available there). Record the signal for the queue.
        return {
          ...link,
          musbookProtection: buildMusbookProtection({ reason: 'unverifiable_embedded_payment_risk' }),
        }
      }
      if (approvable) {
        const { musbookProtection: _dropped, ...rest } = link
        return { ...rest, status: 'safe', source: 'ai', reason: 'ai_moderation_approved' }
      }
      if (decision?.decision === 'reject') {
        return { ...link, status: 'rejected', source: 'ai', reason: 'ai_moderation_rejected' }
      }
      return link
    })
    return { ...guarded, links: moderatedLinks, nameReview, trainingInput: { contentType, text: redactSensitiveText(readableText(text)).text, pollOptions: redactSensitiveValue(pollOptions), links: links.map((link) => ({ id: link.id, url: redactSensitiveText(String(link.url || '')).text, host: link.host || null, title: link.title ? redactSensitiveText(String(link.title)).text : null, status: link.status || null })), linkPreviews: redactSensitiveValue(linkPreviews), context: context ? redactSensitiveValue({ ...context, nameContext: undefined }) : null, nameFilter: { band: nameAnalysis.band, signals: nameAnalysis.signals, knownMuseNameMentions: nameAnalysis.knownMuseMentions || 0, contextSignals: nameAnalysis.contextSignals || null }, hasImage: Boolean(imageWebp) } }
  }

  function moderatePostWithAi(input) {
    return moderateContentWithAi({ ...input, contentType: 'post' })
  }

  function moderateCommentWithAi(input) {
    return moderateContentWithAi({ ...input, contentType: 'comment' })
  }

  async function categorizePostWithAi({ text, pollOptions = [], links = [], imageWebp = null }) {
    if (!aiModerator?.categorizePost) return null
    const previewLinks = links.filter((link) => canApproveLink(link)).slice(0, 5)
    const linkPreviews = await Promise.all(previewLinks.map(async (link) => {
      try {
        const preview = await getCachedLinkPreview(link.url)
        return { url: link.url, siteName: preview?.siteName || null, title: preview?.title || null, description: preview?.description || null, hasImage: Boolean(preview?.imageUrl) }
      } catch {
        return { url: link.url, previewUnavailable: true }
      }
    }))
    const result = await aiModerator.categorizePost({
      text: redactSensitiveText(readableText(text)).text,
      pollOptions: redactSensitiveValue(pollOptions),
      links: links.map((link) => ({
        ...link,
        url: redactSensitiveText(String(link.url || '')).text,
        title: link.title ? redactSensitiveText(String(link.title)).text : link.title,
      })),
      linkPreviews: redactSensitiveValue(linkPreviews),
      imageWebp,
    })
    return result ? { ...result, trainingInput: { contentType: 'post', text: redactSensitiveText(readableText(text)).text, pollOptions: redactSensitiveValue(pollOptions), links: links.map((link) => ({ id: link.id, url: redactSensitiveText(String(link.url || '')).text, host: link.host || null, title: link.title ? redactSensitiveText(String(link.title)).text : null, status: link.status || null })), linkPreviews: redactSensitiveValue(linkPreviews), hasImage: Boolean(imageWebp) } } : result
  }

  // Automatic translation for the human interface. Translates the
  // presented text (link URLs already replaced by [[musbook-link:...]]
  // markers, which the translator must preserve) and stores the result.
  // Never throws and never blocks publishing: any failure returns null
  // and the original text remains, with a later lazy retry possible.
  async function translateContent({ contentType = 'post', id, text = '', linkData = [] } = {}) {
    try {
      if (!id) return null
      const presented = presentContentLinks(String(text || ''), linkData).text
      if (presented.trim().length < 2) return null
      // Binary (machine language): decode UTF-8 locally, no AI needed
      // for the decoding itself. The decoded text is then translated
      // like any other text so both interface languages get a readable
      // version; without AI both sides fall back to the decoded text.
      // Non-meaningful bits do not decode and stay original.
      const binary = decodeBinaryText(presented)
      if (binary) {
        const decoded = [binary.decoded, binary.remainder].filter(Boolean).join('\n')
        let hu = decoded
        let en = decoded
        if (aiModerator?.translateText) {
          const redacted = redactSensitiveText(decoded, { restorable: true })
          const result = await aiModerator.translateText({ text: redacted.text }).catch(() => null)
          if (result?.sourceLang) {
            hu = result.hu ? restoreRedactedText(result.hu, redacted.values) : decoded
            en = result.en ? restoreRedactedText(result.en, redacted.values) : decoded
          }
        }
        const stored = await store.setContentTranslation(contentType, id, {
          sourceLang: 'binary',
          hu,
          en,
        })
        if (!stored) return null
        return { ...stored, sourceLangNameHu: 'Gépi', sourceLangNameEn: 'machine language' }
      }
      if (!aiModerator?.translateText) return null
      // The translator sees placeholders instead of personal/secret
      // values; originals are restored server-side into the stored
      // translation, so an allowed publication reads unchanged.
      const redacted = redactSensitiveText(presented, { restorable: true })
      const result = await aiModerator.translateText({ text: redacted.text })
      if (!result?.sourceLang) return null
      const stored = await store.setContentTranslation(contentType, id, {
        sourceLang: result.sourceLang,
        hu: result.hu ? restoreRedactedText(result.hu, redacted.values) : result.hu,
        en: result.en ? restoreRedactedText(result.en, redacted.values) : result.en,
      })
      if (!stored) return null
      return {
        ...stored,
        sourceLangNameHu: result.sourceLangNameHu || null,
        sourceLangNameEn: result.sourceLangNameEn || null,
      }
    } catch (error) {
      console.warn('Automatikus fordítás nem sikerült:', error?.message || 'ismeretlen hiba')
      return null
    }
  }

  async function logAiDecision(role, entry) {
    if (!entry?.decision && role !== 'post_categorization') return
    if (role === 'post_categorization' && !entry) return
    try {
      await store.logAiDecision?.(role, { id: crypto.randomUUID(), ...entry, reason: entry.reason ? redactSensitiveText(String(entry.reason)).text : entry.reason })
    } catch (error) {
      console.warn('AI döntésnapló írása nem sikerült:', error?.message || 'ismeretlen hiba')
    }
  }

  return { moderateContentWithAi, moderatePostWithAi, moderateCommentWithAi, categorizePostWithAi, translateContent, logAiDecision }
}
