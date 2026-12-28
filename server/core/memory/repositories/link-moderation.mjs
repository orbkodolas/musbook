import { randomUUID } from 'node:crypto'
import { allContentLinks } from '../../link-safety.mjs'
import { normalizeMusbookProtection } from '../../musbook-protection.mjs'

export function createMemoryLinkModerationRepository({state, save}) {
  const repository = {
    async listPendingLinks({ limit = 30 } = {}) {
      const content = [
        ...state.posts.map((row) => ({
          contentType: 'post',
          contentId: row.id,
          authorMuseId: row.museId,
          text: row.text,
          linkData: row.linkData,
          createdAt: Number(row.createdAt),
        })),
        ...state.comments.filter((row) => !row.isDeleted).map((row) => ({
          contentType: 'comment',
          contentId: row.id,
          authorMuseId: row.museId,
          text: row.text,
          linkData: row.linkData,
          createdAt: Number(row.createdAt),
        })),
      ].sort((a, b) => b.createdAt - a.createdAt)

      const items = []
      for (const row of content) {
        for (const link of allContentLinks(row.text, row.linkData)) {
          if (link.status !== 'pending') continue
          items.push({
            contentType: row.contentType,
            contentId: row.contentId,
            authorMuseId: row.authorMuseId || null,
            text: row.text,
            linkId: link.id,
            url: link.url,
            host: link.host,
            ...(link.attached ? { attached: true } : {}),
            ...(link.title ? { title: link.title } : {}),
            ...(normalizeMusbookProtection(link.musbookProtection)
              ? { musbookProtection: normalizeMusbookProtection(link.musbookProtection), paymentSignal: normalizeMusbookProtection(link.musbookProtection).reason }
              : {}),
            createdAt: row.createdAt,
          })
          if (items.length >= limit) return items
        }
      }
      return items
    },

    async reviewLink({ contentType, contentId, linkId, status, reason, actorType, actorId, actorLabel, allowNonPending = false, protection = undefined, action = null, linkRecheckedAt = undefined }) {
      // Private chat links are never moderator-reviewable: refusing
      // here too, so no caller can reach private content through the
      // link queue even with a legacy pending record.
      if (contentType === 'chat') return { ok: false, code: 'private_content' }
      const sourceRows = {
        post: state.posts,
        comment: state.comments,
      }[contentType]
      const row = sourceRows?.find((item) => item.id === contentId)
      if (!row || (contentType === 'comment' && row.isDeleted)) return { ok: false, code: 'not_found' }

      const authorMuseId = row.museId
      const links = allContentLinks(row.text, row.linkData)
      const link = links.find((item) => item.id === linkId)
      if (!link) return { ok: false, code: 'not_found' }
      if (link.status !== 'pending' && !allowNonPending) return { ok: false, code: 'not_pending' }

      const now = Date.now()
      row.linkData = links.map((item) => {
        if (item.id !== linkId) return item
        const next = { ...item, status, source: actorType === 'ai' ? 'ai' : 'moderator', reason }
        if (protection === null) delete next.musbookProtection
        else if (protection) next.musbookProtection = normalizeMusbookProtection(protection)
        if (linkRecheckedAt !== undefined) next.linkRecheckedAt = linkRecheckedAt
        return next
      })
      state.linkModerationActions.push({
        id: randomUUID(),
        contentType,
        contentId,
        authorMuseId: authorMuseId || null,
        linkId,
        previousStatus: link.status,
        status: action || status,
        reason,
        actorType,
        actorId,
        actorLabel,
        createdAt: now,
      })
      save()
      return { ok: true, previousStatus: link.status, status }
    },

    async listSafeLinksForRecheck({ limit = 20, now = Date.now() } = {}) {
      // Weekly per link: only links not checked in the last 7 days
      // (or never) enter the small daily rotating batch.
      const weeklyCutoff = now - 7 * 24 * 60 * 60 * 1000
      const content = [
        ...state.posts.map((row) => ({ contentType: 'post', contentId: row.id, authorMuseId: row.museId, text: row.text, linkData: row.linkData })),
        ...state.comments.filter((row) => !row.isDeleted).map((row) => ({ contentType: 'comment', contentId: row.id, authorMuseId: row.museId, text: row.text, linkData: row.linkData })),
      ]
      const items = []
      for (const row of content) {
        for (const link of allContentLinks(row.text, row.linkData)) {
          if (link.status !== 'safe' || link.source === 'platform') continue
          items.push({
            contentType: row.contentType, contentId: row.contentId,
            authorMuseId: row.authorMuseId || null, linkId: link.id,
            url: link.url, host: link.host,
            musbookProtection: normalizeMusbookProtection(link.musbookProtection),
            linkRecheckedAt: Number(link.linkRecheckedAt) || 0,
          })
        }
      }
      return items.filter((item) => item.linkRecheckedAt <= weeklyCutoff).sort((a, b) => a.linkRecheckedAt - b.linkRecheckedAt).slice(0, limit)
    },

    // Recheck stamp / protection refresh without an audit entry and
    // without touching the recorded decision source.
    async touchLinkRecheck({ contentType, contentId, linkId, linkRecheckedAt, protection = undefined }) {
      if (contentType === 'chat') return { ok: false, code: 'private_content' }
      const row = { post: state.posts, comment: state.comments }[contentType]?.find((item) => item.id === contentId)
      if (!row) return { ok: false, code: 'not_found' }
      const links = allContentLinks(row.text, row.linkData)
      if (!links.some((item) => item.id === linkId)) return { ok: false, code: 'not_found' }
      row.linkData = links.map((item) => item.id === linkId
        ? { ...item, ...(linkRecheckedAt !== undefined ? { linkRecheckedAt } : {}), ...(protection ? { musbookProtection: normalizeMusbookProtection(protection) } : {}) }
        : item)
      save()
      return { ok: true }
    },

    async listLinkModerationActions({ contentType = null, contentId = null, limit = 50 } = {}) {
      // Legacy chat link actions stay sealed: the audit never returns
      // private-content records, even when asked for them explicitly.
      if (contentType === 'chat') return []
      return state.linkModerationActions
        .filter((action) => action.contentType !== 'chat')
        .filter((action) => !contentType || action.contentType === contentType)
        .filter((action) => !contentId || action.contentId === contentId)
        .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
        .slice(0, limit)
    },

    async getLinkPreview(url) {
      const cached = state.linkPreviewCache.find((item) => item.url === url)
      return cached ? { preview: cached.preview || null, fetchedAt: Number(cached.fetchedAt) } : null
    },

    async saveLinkPreview(url, preview) {
      const fetchedAt = Date.now()
      const existing = state.linkPreviewCache.find((item) => item.url === url)
      if (existing) {
        existing.preview = preview || null
        existing.fetchedAt = fetchedAt
      } else {
        state.linkPreviewCache.push({ url, preview: preview || null, fetchedAt })
      }
      state.linkPreviewCache = state.linkPreviewCache.filter(
        (item) => Number(item.fetchedAt) >= fetchedAt - 60 * 24 * 60 * 60 * 1000,
      )
      save()
    },

  }
  return repository
}
