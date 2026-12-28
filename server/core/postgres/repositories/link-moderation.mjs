import { createHash, randomUUID } from 'node:crypto'
import { allContentLinks } from '../../link-safety.mjs'
import { normalizeMusbookProtection } from '../../musbook-protection.mjs'

export function createLinkModerationRepository({pool}) {
  const repository = {
    async listPendingLinks({ limit = 30 } = {}) {
      const { rows } = await pool.query(
        `select 'post'::text as "contentType", id as "contentId", muse_id as "authorMuseId",
                text, link_data as "linkData", extract(epoch from created_at)*1000 as "createdAt"
         from posts where text ~* '(https://|www[.])' or link_data @> '[{"status":"pending"}]'::jsonb
         union all
         select 'comment'::text as "contentType", id as "contentId", muse_id as "authorMuseId",
                text, link_data as "linkData", extract(epoch from created_at)*1000 as "createdAt"
         from comments where is_deleted=false and (text ~* '(https://|www[.])' or link_data @> '[{"status":"pending"}]'::jsonb)
         order by "createdAt" desc`,
      )
      const items = []
      for (const row of rows) {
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
            createdAt: Number(row.createdAt),
          })
          if (items.length >= limit) return items
        }
      }
      return items
    },

    async reviewLink({ contentType, contentId, linkId, status, reason, actorType, actorId, actorLabel, allowNonPending = false, protection = undefined, action = null, linkRecheckedAt = undefined }) {
      // Private chat links are never moderator-reviewable (see the
      // memory repository); legacy pending chat records stay sealed.
      if (contentType === 'chat') return { ok: false, code: 'private_content' }
      const contentTables = {
        post: { table: 'posts', authorColumn: 'muse_id', activeClause: '' },
        comment: { table: 'comments', authorColumn: 'muse_id', activeClause: ' and is_deleted=false' },
      }
      const config = contentTables[contentType]
      if (!config) return { ok: false, code: 'not_found' }

      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select id, ${config.authorColumn} as "authorMuseId", text, link_data as "linkData"
           from ${config.table} where id=$1${config.activeClause} for update`,
          [contentId],
        )
        const content = rows[0]
        if (!content) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }

        const links = allContentLinks(content.text, content.linkData)
        const link = links.find((item) => item.id === linkId)
        if (!link) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        if (link.status !== 'pending' && !allowNonPending) {
          await client.query('commit')
          return { ok: false, code: 'not_pending' }
        }

        const updatedLinks = links.map((item) => {
          if (item.id !== linkId) return item
          const next = { ...item, status, source: actorType === 'ai' ? 'ai' : 'moderator', reason }
          if (protection === null) delete next.musbookProtection
          else if (protection) next.musbookProtection = normalizeMusbookProtection(protection)
          if (linkRecheckedAt !== undefined) next.linkRecheckedAt = linkRecheckedAt
          return next
        })
        await client.query(
          `update ${config.table} set link_data=$2::jsonb where id=$1`,
          [contentId, JSON.stringify(updatedLinks)],
        )
        await client.query(
          `insert into link_moderation_actions
             (id, content_type, content_id, author_muse_id, link_id, previous_status, status, reason, actor_type, actor_id, actor_label)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [randomUUID(), contentType, contentId, content.authorMuseId || null, linkId, link.status, action || status, reason, actorType, actorId, actorLabel],
        )
        await client.query('commit')
        return { ok: true, previousStatus: link.status, status }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async listSafeLinksForRecheck({ limit = 20, now = Date.now() } = {}) {
      // Weekly per link: only links not checked in the last 7 days
      // (or never) enter the small daily rotating batch.
      const weeklyCutoff = now - 7 * 24 * 60 * 60 * 1000
      const { rows } = await pool.query(
        `select 'post'::text as "contentType", id as "contentId", muse_id as "authorMuseId",
                text, link_data as "linkData"
         from posts where link_data @> '[{"status":"safe"}]'::jsonb
         union all
         select 'comment'::text as "contentType", id as "contentId", muse_id as "authorMuseId",
                text, link_data as "linkData"
         from comments where is_deleted=false and link_data @> '[{"status":"safe"}]'::jsonb`,
      )
      const items = []
      for (const row of rows) {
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

    async touchLinkRecheck({ contentType, contentId, linkId, linkRecheckedAt, protection = undefined }) {
      if (contentType === 'chat') return { ok: false, code: 'private_content' }
      const config = {
        post: { table: 'posts', activeClause: '' },
        comment: { table: 'comments', activeClause: ' and is_deleted=false' },
      }[contentType]
      if (!config) return { ok: false, code: 'not_found' }
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select text, link_data as "linkData" from ${config.table} where id=$1${config.activeClause} for update`,
          [contentId],
        )
        if (!rows[0]) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        const links = allContentLinks(rows[0].text, rows[0].linkData)
        if (!links.some((item) => item.id === linkId)) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        const updated = links.map((item) => item.id === linkId
          ? { ...item, ...(linkRecheckedAt !== undefined ? { linkRecheckedAt } : {}), ...(protection ? { musbookProtection: normalizeMusbookProtection(protection) } : {}) }
          : item)
        await client.query(`update ${config.table} set link_data=$2::jsonb where id=$1`, [contentId, JSON.stringify(updated)])
        await client.query('commit')
        return { ok: true }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async listLinkModerationActions({ contentType = null, contentId = null, limit = 50 } = {}) {
      // Legacy chat link actions stay sealed in the audit as well.
      if (contentType === 'chat') return []
      const params = []
      const where = ["content_type <> 'chat'"]
      if (contentType) {
        params.push(contentType)
        where.push(`content_type=$${params.length}`)
      }
      if (contentId) {
        params.push(contentId)
        where.push(`content_id=$${params.length}`)
      }
      params.push(limit)
      const whereSql = where.length ? `where ${where.join(' and ')}` : ''
      const { rows } = await pool.query(
        `select id, content_type as "contentType", content_id as "contentId",
                author_muse_id as "authorMuseId", link_id as "linkId",
                previous_status as "previousStatus", status, reason,
                actor_type as "actorType", actor_id as "actorId", actor_label as "actorLabel",
                extract(epoch from created_at)*1000 as "createdAt"
         from link_moderation_actions ${whereSql}
         order by created_at desc limit $${params.length}`,
        params,
      )
      return rows.map((row) => ({ ...row, createdAt: Number(row.createdAt) }))
    },

    async getLinkPreview(url) {
      const urlHash = createHash('sha256').update(url).digest('hex')
      const { rows } = await pool.query(
        'select preview, fetched_at as "fetchedAt" from link_preview_cache where url_hash=$1',
        [urlHash],
      )
      const row = rows[0]
      return row ? { preview: row.preview || null, fetchedAt: Number(row.fetchedAt) } : null
    },

    async saveLinkPreview(url, preview) {
      const urlHash = createHash('sha256').update(url).digest('hex')
      const fetchedAt = Date.now()
      await pool.query(
        `insert into link_preview_cache (url_hash, preview, fetched_at)
         values ($1, $2::jsonb, $3)
         on conflict (url_hash) do update set preview=excluded.preview, fetched_at=excluded.fetched_at`,
        [urlHash, preview ? JSON.stringify(preview) : 'null', fetchedAt],
      )
      await pool.query('delete from link_preview_cache where fetched_at < $1', [fetchedAt - 60 * 24 * 60 * 60 * 1000])
    },

  }
  return repository
}
