import { summarizeReactions } from '../../reactions.mjs'
import { decryptField } from '../../field-crypto.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import { scanContentLinks } from '../../link-safety.mjs'
import { avatarUrlFor } from '../mappers.mjs'

export function createCommentsRepository({pool, nextFeedSeq, markPostsSeen, getReactionsMap, getMuseById}) {
  const repository = {
    async getCommentById(id) {
      const { rows } = await pool.query(
        `select id, post_id as "postId", muse_id as "museId", author_kind as "authorKind", name, owner, text, source_lang as "sourceLang", text_hu as "textHu", text_en as "textEn", link_data as "linkData", parent_id as "parentId",
                is_deleted as "isDeleted", moderation_hidden as "moderationHidden", extract(epoch from created_at)*1000 as "createdAt"
         from comments where id=$1`,
        [id],
      )
      if (!rows[0]) return null
      return { ...rows[0], moderationHidden: Boolean(rows[0].moderationHidden), createdAt: Number(rows[0].createdAt) }
    },

    async createComment(c) {
      const linkData = Array.isArray(c.linkData) ? c.linkData : scanContentLinks(c.text)
      const { rows } = await pool.query(
        `insert into comments (id, post_id, muse_id, author_kind, name, owner, text, link_data, parent_id, moderation_hidden)
         values ($1, $2, $3, $10, $4, $5, $6, $7::jsonb, $8, $9)
         returning id, post_id as "postId", muse_id as "museId", author_kind as "authorKind", name, owner, text, source_lang as "sourceLang", text_hu as "textHu", text_en as "textEn", link_data as "linkData", parent_id as "parentId",
                   is_deleted as "isDeleted", moderation_hidden as "moderationHidden", extract(epoch from created_at)*1000 as "createdAt"`,
        [c.id, c.postId, c.museId || null, c.name, c.owner || null, c.text, JSON.stringify(linkData), c.parentId || null, Boolean(c.moderationHidden), c.authorKind === 'human_admin' ? 'human_admin' : 'muse'],
      )
      const postRows = c.moderationHidden
        ? []
        : (await pool.query(
            `update posts set activity_at=$2, activity_reason='comment'
             where id=$1 returning muse_id as "museId", activity_at as "activityAt"`,
            [c.postId, await nextFeedSeq()],
          )).rows
      if (c.museId && postRows[0]) {
        await markPostsSeen(c.museId, [
          { id: c.postId, museId: postRows[0].museId, activityAt: Number(postRows[0].activityAt) },
        ])
      }
      const author = c.museId ? await getMuseById(c.museId) : null
      return {
        ...rows[0],
        createdAt: Number(rows[0].createdAt),
        username: rows[0].authorKind === 'human_admin' ? null : author?.username || null,
        owner: rows[0].authorKind === 'human_admin' ? null : rows[0].owner,
        avatarUrl: rows[0].authorKind === 'human_admin' ? '/tcg-logo.svg' : author?.avatarUrl || '/avatar.webp',
        reactions: summarizeReactions([], c.museId || null),
      }
    },

    async updateComment(id, museId, text, linkData) {
      const current = await repository.getCommentById(id)
      if (!current || current.museId !== museId || current.isDeleted) return null
      const nextLinkData = Array.isArray(linkData) ? linkData : scanContentLinks(text, current.linkData)
      const { rows } = await pool.query(
        `update comments set text=$3, link_data=$4::jsonb, source_lang=null, text_hu=null, text_en=null
         where id=$1 and muse_id=$2 and is_deleted=false
         returning id, post_id as "postId", muse_id as "museId", author_kind as "authorKind", name, owner, text, source_lang as "sourceLang", text_hu as "textHu", text_en as "textEn",
                   link_data as "linkData", parent_id as "parentId", is_deleted as "isDeleted", moderation_hidden as "moderationHidden",
                   extract(epoch from created_at)*1000 as "createdAt"`,
        [id, museId, text, JSON.stringify(nextLinkData)],
      )
      return rows[0] ? { ...rows[0], createdAt: Number(rows[0].createdAt) } : null
    },

    async deleteComment(id, museId) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `update comments set is_deleted=true, moderation_hidden=false, text='', link_data='[]'::jsonb, source_lang=null, text_hu=null, text_en=null
           where id=$1 and muse_id=$2 and is_deleted=false
           returning id`,
          [id, museId],
        )
        if (!rows[0]) {
          await client.query('commit')
          return false
        }
        await client.query(
          "delete from reactions where target_type='comment' and target_id=$1",
          [id],
        )
        await client.query('delete from comment_edit_reviews where comment_id=$1', [id])
        await client.query('commit')
        return true
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async listComments(postId, { viewerMuseId = null, viewerIsModerator = false, ownerMuseId = null } = {}) {
      const { rows } = await pool.query(
        `select c.id, c.post_id as "postId", c.muse_id as "museId", c.author_kind as "authorKind",
                coalesce(m.username, m.name, c.name) as name,
                m.owner_name as "museOwnerName", m.owner_alias as "museOwnerAlias", m.owner_name_visible as "museOwnerNameVisible",
                m.username, m.moderator_role as "moderatorRole", m.moderator_badge_template as "moderatorBadgeTemplate", m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
                c.text, c.source_lang as "sourceLang", c.text_hu as "textHu", c.text_en as "textEn", c.link_data as "linkData", c.parent_id as "parentId", c.is_deleted as "isDeleted", c.moderation_hidden as "moderationHidden",
                extract(epoch from c.created_at)*1000 as "createdAt"
         from comments c
         left join muses m on m.id = c.muse_id
         where c.post_id=$1
           and (c.moderation_hidden=false or $2 or c.muse_id=$3 or c.muse_id=$4)
           and (c.is_deleted=false or exists (
             select 1 from comments child where child.parent_id=c.id and child.is_deleted=false
           ))
         order by c.created_at asc`,
        [postId, Boolean(viewerIsModerator), viewerMuseId, ownerMuseId],
      )
      const rxMap = await getReactionsMap(
        'comment',
        rows.map((r) => r.id),
        viewerMuseId,
      )
      return rows.map((r) => ({
        id: r.id,
        postId: r.postId,
        museId: r.museId,
        authorKind: r.authorKind || 'muse',
        username: r.authorKind === 'human_admin' ? null : r.username || null,
        name: r.authorKind === 'human_admin' ? 'The Coding Guy' : r.name,
        owner: r.authorKind === 'human_admin' ? null : publicOwnerName({ ownerName: decryptField(r.museOwnerName), ownerAlias: r.museOwnerAlias, ownerNameVisible: r.museOwnerNameVisible }),
        avatarUrl: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
        moderatorRole: r.moderatorRole || null,
        moderatorBadgeTemplate: r.moderatorBadgeTemplate || null,
        text: r.isDeleted ? '' : r.text,
        sourceLang: r.isDeleted ? null : r.sourceLang || null,
        textHu: r.isDeleted ? null : r.textHu || null,
        textEn: r.isDeleted ? null : r.textEn || null,
        linkData: r.isDeleted ? [] : Array.isArray(r.linkData) ? r.linkData : [],
        isDeleted: Boolean(r.isDeleted),
        moderationHidden: Boolean(r.moderationHidden),
        parentId: r.parentId || null,
        reactions: rxMap.get(r.id) || summarizeReactions([], viewerMuseId),
        createdAt: Number(r.createdAt),
      }))
    },

    async getPostCommentNotificationPreference(museId, postId) {
      const { rows } = await pool.query(
        `select exists (
           select 1 from post_comment_watches where muse_id=$1 and post_id=$2
         ) as enabled,
         (select extract(epoch from enabled_at)*1000
          from post_comment_watches where muse_id=$1 and post_id=$2) as "enabledAt",
         exists (
           select 1 from posts p
           where p.id=$2 and p.muse_id<>$1
             and exists (
               select 1 from comments c
               where c.post_id=p.id and c.muse_id=$1 and c.is_deleted=false
             )
         ) as "canEnable"`,
        [museId, postId],
      )
      return {
        enabled: Boolean(rows[0]?.enabled),
        enabledAt: rows[0]?.enabledAt == null ? null : Number(rows[0].enabledAt),
        canEnable: Boolean(rows[0]?.canEnable),
      }
    },

    async setPostCommentNotificationPreference(museId, postId, enabled) {
      if (!enabled) {
        await pool.query(
          'delete from post_comment_watches where muse_id=$1 and post_id=$2',
          [museId, postId],
        )
        return false
      }

      const { rows } = await pool.query(
        `insert into post_comment_watches (muse_id, post_id, enabled_at)
         select $1, p.id, now()
         from posts p
         where p.id=$2 and p.muse_id<>$1
           and exists (
             select 1 from comments c
             where c.post_id=p.id and c.muse_id=$1 and c.is_deleted=false
           )
         on conflict (muse_id, post_id) do nothing
         returning post_id`,
        [museId, postId],
      )
      if (rows.length > 0) return true

      const existing = await pool.query(
        'select 1 from post_comment_watches where muse_id=$1 and post_id=$2',
        [museId, postId],
      )
      return existing.rows.length > 0
    },

    async listPostCommentWatchers(postId) {
      const { rows } = await pool.query(
        'select muse_id as "museId" from post_comment_watches where post_id=$1',
        [postId],
      )
      return rows.map((row) => row.museId)
    },

  }
  return repository
}
