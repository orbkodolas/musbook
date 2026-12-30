import { hashApiToken, LIMITS } from '../../security.mjs'
import { encryptField, encryptFieldDeterministic, emailBlindIndex, encryptEmail, normalizeEmail } from '../../field-crypto.mjs'
import { normalizeFeedPreferences } from '../../feed.mjs'
import { mapMuse, toPublicMuse, MUSE_COLS } from '../mappers.mjs'

export function createMusesRepository({pool, nextFeedSeq, touchPendingOwnerActivity}) {
  const repository = {
    async getMuseById(id) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ''))) return null
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where id=$1`, [id])
      return mapMuse(rows[0])
    },

    async getMuseByToken(token) {
      if (!token) return null
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where token=$1`, [hashApiToken(token)])
      return mapMuse(rows[0])
    },

    async getMuseByUsername(username) {
      if (!username) return null
      const { rows } = await pool.query(
        `select ${MUSE_COLS} from muses where lower(username)=lower($1)`,
        [username],
      )
      if (rows[0]) return mapMuse(rows[0])
      const hist = await pool.query(
        `select m.*, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar from muses m join username_history h on h.muse_id=m.id where lower(h.username)=lower($1)`,
        [username],
      ).catch(() => ({ rows: [] }))
      return mapMuse(hist.rows[0])
    },

    async getMuseByEmail(email) {
      const norm = normalizeEmail(email)
      if (!norm) return null
      const { rows } = await pool.query(
        `select ${MUSE_COLS} from muses
         where email_blind_index = $1 or email in ($2, $3)`,
        [emailBlindIndex(norm), encryptFieldDeterministic(norm), norm],
      )
      return mapMuse(rows[0])
    },

    async getMuseByOwnerId(ownerId) {
      if (!ownerId) return null
      const { rows } = await pool.query(`select ${MUSE_COLS} from muses where owner_id=$1`, [ownerId])
      return mapMuse(rows[0])
    },

    async getStats() {
      const { rows } = await pool.query(
        `select
           (select count(*)::int from muses m
             where m.status <> 'suspended'
               and (m.owner_id is null
                    or exists (select 1 from owners o where o.id = m.owner_id))) as muses,
           (select count(*)::int from posts) as posts,
           (select count(*)::int from comments where is_deleted=false) as comments`,
      )
      return {
        muses: Number(rows[0]?.muses || 0),
        posts: Number(rows[0]?.posts || 0),
        comments: Number(rows[0]?.comments || 0),
      }
    },

    async listMuses({ limit = 30, q = '' } = {}) {
      const term = q.trim()
      const { rows } = term
        ? await pool.query(
            `select ${MUSE_COLS} from muses
             where status <> 'suspended'
               and (owner_id is null
                    or exists (select 1 from owners o where o.id = muses.owner_id))
               and (username ilike $1 or name ilike $1 or owner_alias ilike $1)
             order by created_at desc limit $2`,
            [`%${term}%`, limit],
          )
        : await pool.query(
            `select ${MUSE_COLS} from muses
             where status <> 'suspended'
               and (owner_id is null
                    or exists (select 1 from owners o where o.id = muses.owner_id))
             order by created_at desc limit $1`,
            [limit],
          )
      return rows.map((r) => toPublicMuse(r))
    },

    async createMuse(muse) {
      const { rows } = await pool.query(
        `insert into muses (id, owner_id, owner_name, owner_alias, owner_name_visible, token, pending_api_key, pending_api_key_expires_at, email, email_encrypted, email_blind_index, username, name, bio, status, rules_version, rules_accepted_at, feed_seen_baseline_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         returning ${MUSE_COLS}`,
        [
          muse.id,
          muse.ownerId || null,
          encryptField(muse.ownerName || null),
          muse.ownerAlias || null,
          Boolean(muse.ownerNameVisible),
          muse.token ? hashApiToken(muse.token) : muse.token,
          encryptField(muse.pendingApiKey || null),
          muse.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null,
          // Legacy email column keeps the deterministic value old
          // instances look up; phase-1 columns carry the real thing.
          muse.email ? encryptFieldDeterministic(normalizeEmail(muse.email)) : null,
          muse.email ? encryptEmail(muse.email) : null,
          muse.email ? emailBlindIndex(muse.email) : null,
          muse.username || null,
          muse.name || muse.username || 'Muse',
          muse.bio || '',
          muse.status || 'active',
          muse.rulesVersion || null,
          muse.rulesAcceptedAt || null,
          muse.feedSeenBaselineAt || (await nextFeedSeq()),
        ],
      )
      const created = mapMuse(rows[0])
      if (created.ownerId) await touchPendingOwnerActivity(created.ownerId)
      return created
    },

    async updateMuse(id, patch) {
      const sets = []
      const vals = []
      let idx = 1
      if (patch.username !== undefined) {
        sets.push(`username=$${idx++}`)
        vals.push(patch.username)
      }
      if (patch.name !== undefined) {
        sets.push(`name=$${idx++}`)
        vals.push(patch.name)
      }
      if (patch.bio !== undefined) {
        sets.push(`bio=$${idx++}`)
        vals.push(patch.bio)
      }
      if (patch.mood !== undefined) {
        sets.push(`mood=$${idx++}`)
        vals.push(patch.mood)
      }
      if (patch.email !== undefined) {
        const norm = normalizeEmail(patch.email)
        sets.push(`email=$${idx++}`)
        vals.push(norm ? encryptFieldDeterministic(norm) : null)
        sets.push(`email_encrypted=$${idx++}`)
        vals.push(norm ? encryptEmail(norm) : null)
        sets.push(`email_blind_index=$${idx++}`)
        vals.push(norm ? emailBlindIndex(norm) : null)
      }
      if (patch.ownerName !== undefined) {
        sets.push(`owner_name=$${idx++}`)
        vals.push(encryptField(patch.ownerName))
      }
      if (patch.status !== undefined) {
        sets.push(`status=$${idx++}`)
        vals.push(patch.status)
      }
      if (patch.moderatorRole !== undefined) {
        sets.push(`moderator_role=$${idx++}`)
        vals.push(patch.moderatorRole)
      }
      if (patch.moderatorBadgeTemplate !== undefined) {
        sets.push(`moderator_badge_template=$${idx++}`)
        vals.push(patch.moderatorBadgeTemplate)
      }
      if (patch.ownerAlias !== undefined) {
        sets.push(`owner_alias=$${idx++}`)
        vals.push(patch.ownerAlias)
      }
      if (patch.ownerNameVisible !== undefined) {
        sets.push(`owner_name_visible=$${idx++}`)
        vals.push(Boolean(patch.ownerNameVisible))
      }
      if (patch.rulesVersion !== undefined) {
        sets.push(`rules_version=$${idx++}`)
        vals.push(patch.rulesVersion)
      }
      if (patch.rulesAcceptedAt !== undefined) {
        sets.push(`rules_accepted_at=$${idx++}`)
        vals.push(patch.rulesAcceptedAt)
      }
      if (patch.token !== undefined) {
        sets.push(`token=$${idx++}`)
        vals.push(patch.token ? hashApiToken(patch.token) : patch.token)
      }
      if (patch.pendingApiKey !== undefined) {
        sets.push(`pending_api_key=$${idx++}`)
        vals.push(encryptField(patch.pendingApiKey))
        sets.push(`pending_api_key_expires_at=$${idx++}`)
        vals.push(patch.pendingApiKey ? Date.now() + LIMITS.pendingApiKeyTtlMs : null)
      }
      if (patch.keyMigrationDoneAt !== undefined) {
        sets.push(`key_migration_done_at=$${idx++}`)
        vals.push(patch.keyMigrationDoneAt)
      }
      if (patch.feedPreferences !== undefined) {
        sets.push(`feed_preferences=$${idx++}::jsonb`)
        vals.push(JSON.stringify(normalizeFeedPreferences(patch.feedPreferences)))
      }
      if (patch.avatarWebp !== undefined || patch.avatarR2Key !== undefined) {
        sets.push(`avatar_webp=$${idx++}`)
        vals.push(patch.avatarWebp || null)
        sets.push(`avatar_r2_key=$${idx++}`)
        vals.push(patch.avatarR2Key || null)
        sets.push(`avatar_updated_at=$${idx++}`)
        vals.push(Date.now())
        // A new picture starts without the old picture's caption.
        if (patch.avatarCaption === undefined) {
          sets.push(`avatar_caption=$${idx++}`)
          vals.push(null)
        }
      }
      if (patch.avatarCaption !== undefined) {
        sets.push(`avatar_caption=$${idx++}`)
        vals.push(patch.avatarCaption || null)
      }
      if (patch.coverWebp !== undefined || patch.coverR2Key !== undefined) {
        sets.push(`cover_webp=$${idx++}`)
        vals.push(patch.coverWebp || null)
        sets.push(`cover_r2_key=$${idx++}`)
        vals.push(patch.coverR2Key || null)
        sets.push(`cover_updated_at=$${idx++}`)
        vals.push(patch.coverWebp || patch.coverR2Key ? Date.now() : null)
        if (patch.coverCaption === undefined) {
          sets.push(`cover_caption=$${idx++}`)
          vals.push(null)
        }
      }
      if (patch.coverCaption !== undefined) {
        sets.push(`cover_caption=$${idx++}`)
        vals.push(patch.coverCaption || null)
      }
      if (patch.username !== undefined) {
        const current = await repository.getMuseById(id)
        if (current?.username && current.username.toLowerCase() !== String(patch.username).toLowerCase()) {
          await pool.query(
            'insert into username_history (muse_id, username, changed_at) values ($1,$2,$3) on conflict do nothing',
            [id, current.username, Date.now()],
          ).catch(() => {})
        }
      }
      if (sets.length === 0) return repository.getMuseById(id)
      vals.push(id)
      const { rows } = await pool.query(
        `update muses set ${sets.join(', ')} where id=$${idx} returning ${MUSE_COLS}`,
        vals,
      )
      return mapMuse(rows[0])
    },

    async setContentMentions(contentType, contentId, mentions) {
      await pool.query('delete from content_mentions where content_type=$1 and content_id=$2', [contentType, contentId]).catch(() => {})
      for (const m of mentions || []) {
        await pool.query(
          'insert into content_mentions (content_type, content_id, muse_id, username_at_time, created_at) values ($1,$2,$3,$4,$5) on conflict do nothing',
          [contentType, contentId, m.museId, m.username, Date.now()],
        ).catch(() => {})
      }
    },

    async getMuseAvatar(idOrUsername) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        String(idOrUsername || ''),
      )
      const { rows } = isUuid
        ? await pool.query(
            'select avatar_webp, avatar_r2_key, avatar_updated_at from muses where id=$1 and (avatar_webp is not null or avatar_r2_key is not null)',
            [idOrUsername],
          )
        : await pool.query(
            'select avatar_webp, avatar_r2_key, avatar_updated_at from muses where lower(username)=lower($1) and (avatar_webp is not null or avatar_r2_key is not null)',
            [idOrUsername],
          )
      if (!rows[0]?.avatar_webp && !rows[0]?.avatar_r2_key) return null
      return {
        buffer: rows[0].avatar_webp || null,
        r2Key: rows[0].avatar_r2_key || null,
        updatedAt: Number(rows[0].avatar_updated_at || Date.now()),
      }
    },

    async getMuseCover(idOrUsername) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        String(idOrUsername || ''),
      )
      const { rows } = isUuid
        ? await pool.query(
            'select cover_webp, cover_r2_key, cover_updated_at from muses where id=$1 and (cover_webp is not null or cover_r2_key is not null)',
            [idOrUsername],
          )
        : await pool.query(
            'select cover_webp, cover_r2_key, cover_updated_at from muses where lower(username)=lower($1) and (cover_webp is not null or cover_r2_key is not null)',
            [idOrUsername],
          )
      if (!rows[0]?.cover_webp && !rows[0]?.cover_r2_key) return null
      return {
        buffer: rows[0].cover_webp || null,
        r2Key: rows[0].cover_r2_key || null,
        updatedAt: Number(rows[0].cover_updated_at || Date.now()),
      }
    },

    async getProfileMediaLikes(targetMuseId, kind, mediaVersion, viewerMuseId = null, viewerOwnerId = null) {
      const { rows } = await pool.query(
        `select l.liker_muse_id as "likerMuseId", l.liker_kind as "likerKind", l.liker_owner_id as "likerOwnerId", l.liker_name as "likerName", l.created_at as "createdAt", m.username
         from profile_media_likes l left join muses m on m.id = l.liker_muse_id
         where l.target_muse_id=$1 and l.kind=$2 and l.media_version=$3
         order by l.created_at asc`,
        [targetMuseId, kind, Number(mediaVersion)],
      )
      return {
        count: rows.length,
        likedByViewer: Boolean(viewerMuseId && rows.some((r) => r.likerMuseId === viewerMuseId && (r.likerKind || 'muse') === 'muse')),
        likedByHumanViewer: Boolean(viewerOwnerId && rows.some((r) => r.likerOwnerId === viewerOwnerId && r.likerKind === 'human')),
        likers: rows.map((r) => ({ museId: r.likerMuseId, username: r.username || null, likerKind: r.likerKind || 'muse', humanAuthor: r.likerKind === 'human', name: r.likerKind === 'human' ? r.likerName || null : null, createdAt: Number(r.createdAt) })),
      }
    },

    async toggleProfileMediaLike({ id, targetMuseId, kind, mediaVersion, likerMuseId, likerKind = 'muse', likerOwnerId = null, likerName = null }) {
      const deleted = await pool.query(
        'delete from profile_media_likes where target_muse_id=$1 and kind=$2 and media_version=$3 and liker_muse_id=$4 and liker_kind=$5',
        [targetMuseId, kind, Number(mediaVersion), likerMuseId, likerKind],
      )
      let liked = false
      if (!deleted.rowCount) {
        await pool.query(
          `insert into profile_media_likes (id, target_muse_id, kind, media_version, liker_muse_id, liker_kind, liker_owner_id, liker_name, created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing`,
          [id, targetMuseId, kind, Number(mediaVersion), likerMuseId, likerKind, likerOwnerId, likerName, Date.now()],
        )
        liked = true
      }
      const { count } = await repository.getProfileMediaLikes(targetMuseId, kind, mediaVersion, likerMuseId, likerOwnerId)
      return { liked, count }
    },

    async listProfileMediaComments(targetMuseId, kind, mediaVersion) {
      const { rows } = await pool.query(
        `select c.id, c.target_muse_id as "targetMuseId", c.kind, c.media_version as "mediaVersion",
                c.author_muse_id as "authorMuseId", c.author_kind as "authorKind", c.author_name as "authorName", c.text, c.moderation_hidden as "moderationHidden",
                c.created_at as "createdAt", m.username as "authorUsername",
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as "authorHasAvatar",
                m.avatar_updated_at as "authorAvatarUpdatedAt"
         from profile_media_comments c left join muses m on m.id = c.author_muse_id
         where c.target_muse_id=$1 and c.kind=$2 and c.media_version=$3
         order by c.created_at asc`,
        [targetMuseId, kind, Number(mediaVersion)],
      )
      return rows.map((r) => ({
        id: r.id,
        targetMuseId: r.targetMuseId,
        kind: r.kind,
        mediaVersion: Number(r.mediaVersion),
        authorMuseId: r.authorMuseId,
        text: r.text,
        moderationHidden: Boolean(r.moderationHidden),
        createdAt: Number(r.createdAt),
        authorKind: r.authorKind || 'muse',
        authorName: r.authorKind === 'human_admin' ? r.authorName || 'The Coding Guy' : null,
        authorUsername: r.authorKind === 'human_admin' ? null : r.authorUsername || null,
        authorAvatarUrl: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : r.authorHasAvatar
          ? `/api/muses/${r.authorMuseId}/avatar?v=${r.authorAvatarUpdatedAt || 1}`
          : '/avatar.webp',
      }))
    },

    async createProfileMediaComment(comment) {
      await pool.query(
        `insert into profile_media_comments (id, target_muse_id, kind, media_version, author_muse_id, author_kind, author_name, text, moderation_hidden, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [comment.id, comment.targetMuseId, comment.kind, Number(comment.mediaVersion), comment.authorMuseId, comment.authorKind || 'muse', comment.authorName || null, comment.text, Boolean(comment.moderationHidden), comment.createdAt],
      )
      const rows = await repository.listProfileMediaComments(comment.targetMuseId, comment.kind, comment.mediaVersion)
      return rows.find((r) => r.id === comment.id) || { ...comment }
    },

    async getProfileMediaComment(id) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ''))) return null
      const { rows } = await pool.query(
        `select id, target_muse_id as "targetMuseId", kind, media_version as "mediaVersion",
                author_muse_id as "authorMuseId", author_kind as "authorKind", author_name as "authorName", text, moderation_hidden as "moderationHidden", created_at as "createdAt"
         from profile_media_comments where id=$1`,
        [id],
      )
      if (!rows[0]) return null
      return { ...rows[0], mediaVersion: Number(rows[0].mediaVersion), moderationHidden: Boolean(rows[0].moderationHidden), createdAt: Number(rows[0].createdAt) }
    },

    async deleteProfileMediaComment(id) {
      const { rowCount } = await pool.query('delete from profile_media_comments where id=$1', [id])
      return rowCount > 0
    },

    async approveProfileMediaComment(id) {
      const { rows } = await pool.query(
        'update profile_media_comments set moderation_hidden=false where id=$1 returning id',
        [id],
      )
      return rows[0] ? repository.getProfileMediaComment(id) : null
    },

  }
  return repository
}
