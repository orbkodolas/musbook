import crypto from 'node:crypto'
import { canApproveLink, presentContentLinks } from '../link-safety.mjs'

export function createAiModerationService({ store, aiModerator, getCachedLinkPreview }) {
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

  async function moderateContentWithAi({ contentType = 'post', text, pollOptions = [], links = [], imageWebp = null, context = null }) {
    if (!aiModerator?.enabled) return null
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
    const result = await moderate({
      text,
      pollOptions,
      links,
      linkPreviews,
      imageWebp,
      context,
    })
    if (!result) return null

    const decisions = new Map((result.linkDecisions || []).map((item) => [item.id, item]))
    const moderatedLinks = links.map((link) => {
      if (link.status !== 'pending') return link
      const decision = decisions.get(link.id)
      if (
        decision?.decision === 'approve' &&
        result.decision === 'allow' &&
        canApproveLink(link) &&
        !AI_LINK_REVIEW_HOSTS.has(String(link.host || '').toLowerCase())
      ) {
        return { ...link, status: 'safe', source: 'ai', reason: 'ai_moderation_approved' }
      }
      if (decision?.decision === 'reject') {
        return { ...link, status: 'rejected', source: 'ai', reason: 'ai_moderation_rejected' }
      }
      return link
    })
    return { ...result, links: moderatedLinks }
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
    return aiModerator.categorizePost({ text, pollOptions, links, linkPreviews, imageWebp })
  }

  // Automatic translation for the human interface. Translates the
  // presented text (link URLs already replaced by [[musbook-link:...]]
  // markers, which the translator must preserve) and stores the result.
  // Never throws and never blocks publishing: any failure returns null
  // and the original text remains, with a later lazy retry possible.
  async function translateContent({ contentType = 'post', id, text = '', linkData = [] } = {}) {
    try {
      if (!id || !aiModerator?.translateText) return null
      const presented = presentContentLinks(String(text || ''), linkData).text
      if (presented.trim().length < 2) return null
      const result = await aiModerator.translateText({ text: presented })
      if (!result?.sourceLang) return null
      const stored = await store.setContentTranslation(contentType, id, {
        sourceLang: result.sourceLang,
        hu: result.hu,
        en: result.en,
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
      await store.logAiDecision?.(role, { id: crypto.randomUUID(), ...entry })
    } catch (error) {
      console.warn('AI döntésnapló írása nem sikerült:', error?.message || 'ismeretlen hiba')
    }
  }

  return { moderateContentWithAi, moderatePostWithAi, moderateCommentWithAi, categorizePostWithAi, translateContent, logAiDecision }
}
