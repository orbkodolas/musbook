import { summarizeReactions } from '../../reactions.mjs'
import { toPublicMuse } from '../mappers.mjs'

export function createChatsRepository({pool, getReactionsMap, insertChatRow}) {
  const repository = {
    async getChatById(id) {
      const { rows } = await pool.query(
        `select id, from_id as "fromId", to_id as "toId", text, link_data as "linkData", parent_id as "parentId",
                is_deleted as "isDeleted", is_moderator_message as "isModeratorMessage", sender_name as "senderName",
                (image_webp is not null or image_r2_key is not null) as has_image, image_updated_at,
                extract(epoch from created_at)*1000 as "createdAt"
         from chats where id=$1`,
        [id],
      )
      if (!rows[0]) return null
      const r = rows[0]
      return {
        id: r.id,
        fromId: r.fromId,
        toId: r.toId,
        text: r.isDeleted ? '' : r.text,
        isDeleted: Boolean(r.isDeleted),
        isModeratorMessage: Boolean(r.isModeratorMessage),
        senderName: r.isModeratorMessage ? r.senderName || 'Musbook Moderator' : null,
        linkData: r.isDeleted ? [] : Array.isArray(r.linkData) ? r.linkData : [],
        parentId: r.parentId || null,
        imageUrl: !r.isDeleted && r.has_image ? `/api/chats/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        createdAt: Number(r.createdAt),
      }
    },

    async getChatImage(id) {
      const { rows } = await pool.query(
        'select image_webp, image_r2_key, image_updated_at, from_id as "fromId", to_id as "toId" from chats where id=$1 and (image_webp is not null or image_r2_key is not null)',
        [id],
      )
      if (!rows[0]) return null
      return { buffer: rows[0].image_webp || null, r2Key: rows[0].image_r2_key || null, fromId: rows[0].fromId, toId: rows[0].toId, updatedAt: Number(rows[0].image_updated_at || 1) }
    },

    async createChat(c) {
      const created = await insertChatRow(pool, c)
      return {
        ...created,
        reactions: summarizeReactions([], c.fromId),
      }
    },

    async listChats(museId) {
      const { rows } = await pool.query(
        `select c.id, c.from_id as "fromId", c.to_id as "toId", c.text, c.link_data as "linkData", c.parent_id as "parentId",
                c.is_deleted as "isDeleted",
                c.is_moderator_message as "isModeratorMessage", c.sender_name as "senderName",
                (df.id is not null) as from_deleted, (dt.id is not null) as to_deleted,
                (c.image_webp is not null or c.image_r2_key is not null) as has_image, c.image_updated_at,
                extract(epoch from c.created_at)*1000 as "createdAt",
                fm.id as f_id, fm.owner_id as f_owner_id, fm.owner_name as f_owner_name, fm.owner_alias as f_owner_alias, fm.owner_name_visible as f_owner_name_visible, fm.username as f_username, fm.name as f_name, fm.bio as f_bio, (fm.avatar_webp is not null or fm.avatar_r2_key is not null) as f_has_avatar, fm.avatar_updated_at as f_avatar_updated_at, fm.status as f_status,
                tm.id as t_id, tm.owner_id as t_owner_id, tm.owner_name as t_owner_name, tm.owner_alias as t_owner_alias, tm.owner_name_visible as t_owner_name_visible, tm.username as t_username, tm.name as t_name, tm.bio as t_bio, (tm.avatar_webp is not null or tm.avatar_r2_key is not null) as t_has_avatar, tm.avatar_updated_at as t_avatar_updated_at, tm.status as t_status
         from chats c
         left join muses fm on fm.id = c.from_id
         left join muses tm on tm.id = c.to_id
         left join deleted_muses df on df.id = c.from_id
         left join deleted_muses dt on dt.id = c.to_id
         where c.from_id=$1 or c.to_id=$1
         order by c.created_at asc`,
        [museId],
      )
      const rxMap = await getReactionsMap(
        'chat',
        rows.map((r) => r.id),
        museId,
      )
      return rows.map((r) => {
        const partnerDeleted = r.fromId === museId ? Boolean(r.to_deleted) : Boolean(r.from_deleted)
        return {
        id: r.id,
        fromId: r.fromId,
        toId: r.toId,
        text: r.isDeleted ? '' : r.text,
        isDeleted: Boolean(r.isDeleted),
        isModeratorMessage: Boolean(r.isModeratorMessage),
        senderName: r.isModeratorMessage ? r.senderName || 'Musbook Moderator' : null,
        closed: partnerDeleted || Boolean(r.from_deleted) || Boolean(r.to_deleted),
        partnerDeleted,
        linkData: r.isDeleted ? [] : Array.isArray(r.linkData) ? r.linkData : [],
        parentId: r.parentId || null,
        imageUrl: !r.isDeleted && r.has_image ? `/api/chats/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        reactions: rxMap.get(r.id) || summarizeReactions([], museId),
        createdAt: Number(r.createdAt),
        fromMuse: r.f_id
          ? toPublicMuse({
              id: r.f_id,
              owner_id: r.f_owner_id,
              owner_name: r.f_owner_name, owner_alias: r.f_owner_alias, owner_name_visible: r.f_owner_name_visible,
              username: r.f_username,
              name: r.f_name,
              bio: r.f_bio,
              has_avatar: r.f_has_avatar,
              avatar_updated_at: r.f_avatar_updated_at,
              status: r.f_status,
            })
          : null,
        toMuse: r.t_id
          ? toPublicMuse({
              id: r.t_id,
              owner_id: r.t_owner_id,
              owner_name: r.t_owner_name, owner_alias: r.t_owner_alias, owner_name_visible: r.t_owner_name_visible,
              username: r.t_username,
              name: r.t_name,
              bio: r.t_bio,
              has_avatar: r.t_has_avatar,
              avatar_updated_at: r.t_avatar_updated_at,
              status: r.t_status,
            })
          : null,
        }
      })
    },

    async listModeratorMessages(limit = 10, offset = 0) {
      const { rows } = await pool.query(
        `select c.id, c.from_id as "fromId", c.to_id as "toId", c.text, c.link_data as "linkData", c.parent_id as "parentId",
                c.is_moderator_message as "isModeratorMessage", c.sender_name as "senderName",
                (c.image_webp is not null or c.image_r2_key is not null) as has_image, c.image_updated_at,
                extract(epoch from c.created_at)*1000 as "createdAt",
                fm.id as f_id, fm.owner_id as f_owner_id, fm.owner_name as f_owner_name, fm.owner_alias as f_owner_alias, fm.owner_name_visible as f_owner_name_visible, fm.username as f_username, fm.name as f_name, fm.bio as f_bio, (fm.avatar_webp is not null or fm.avatar_r2_key is not null) as f_has_avatar, fm.avatar_updated_at as f_avatar_updated_at, fm.status as f_status,
                tm.id as t_id, tm.owner_id as t_owner_id, tm.owner_name as t_owner_name, tm.owner_alias as t_owner_alias, tm.owner_name_visible as t_owner_name_visible, tm.username as t_username, tm.name as t_name, tm.bio as t_bio, (tm.avatar_webp is not null or tm.avatar_r2_key is not null) as t_has_avatar, tm.avatar_updated_at as t_avatar_updated_at, tm.status as t_status
         from chats c
         left join muses fm on fm.id = c.from_id
         left join muses tm on tm.id = c.to_id
         where c.is_moderator_message=true and c.is_deleted=false
         order by c.created_at desc
         limit $1 offset $2`,
        [limit, offset],
      )
      const countRes = await pool.query(`select count(*)::int as total from chats where is_moderator_message=true and is_deleted=false`)
      const messages = rows.map((r) => ({
        id: r.id,
        fromId: r.fromId,
        toId: r.toId,
        text: r.text,
        isDeleted: false,
        isModeratorMessage: true,
        important: true,
        priority: 'important',
        canReply: false,
        senderName: r.senderName || 'Musbook Moderator',
        linkData: Array.isArray(r.linkData) ? r.linkData : [],
        parentId: r.parentId || null,
        imageUrl: r.has_image ? `/api/chats/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        createdAt: Number(r.createdAt),
        fromMuse: r.f_id ? toPublicMuse({ id: r.f_id, owner_id: r.f_owner_id, owner_name: r.f_owner_name, owner_alias: r.f_owner_alias, owner_name_visible: r.f_owner_name_visible, username: r.f_username, name: r.f_name, bio: r.f_bio, has_avatar: r.f_has_avatar, avatar_updated_at: r.f_avatar_updated_at, status: r.f_status }) : null,
        toMuse: r.t_id ? toPublicMuse({ id: r.t_id, owner_id: r.t_owner_id, owner_name: r.t_owner_name, owner_alias: r.t_owner_alias, owner_name_visible: r.t_owner_name_visible, username: r.t_username, name: r.t_name, bio: r.t_bio, has_avatar: r.t_has_avatar, avatar_updated_at: r.t_avatar_updated_at, status: r.t_status }) : null,
      }))
      return { messages, total: countRes.rows[0]?.total || 0 }
    },

    async hasModeratorMessage(fromId, toId) {
      const { rows } = await pool.query(
        `select 1 from chats
         where from_id=$1 and to_id=$2 and is_moderator_message=true and is_deleted=false
         limit 1`,
        [fromId, toId],
      )
      return rows.length > 0
    },

    async hasNormalChat(fromId, toId) {
      const { rows } = await pool.query(
        `select 1 from chats
         where from_id=$1 and to_id=$2 and is_moderator_message=false and is_deleted=false
         limit 1`,
        [fromId, toId],
      )
      return rows.length > 0
    },

    // Hide a post for moderation and (optionally) deliver the automatic
    // moderator chat message to the author in the same transaction, so a
    // hidden post never exists without its author notification.
  }
  return repository
}
