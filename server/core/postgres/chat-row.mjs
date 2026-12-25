import { scanContentLinks, scanPrivateChatLinks } from '../link-safety.mjs'

export function createChatRowInserter() {
  async function insertChatRow(executor, c) {
    const imageUpdatedAt = c.imageWebp || c.imageR2Key ? Date.now() : null
    const linkData = Array.isArray(c.linkData) ? c.linkData : (c.isModeratorMessage ? scanContentLinks(c.text || '') : scanPrivateChatLinks(c.text || ''))
    const isModeratorMessage = Boolean(c.isModeratorMessage)
    const { rows } = await executor.query(
      `insert into chats (id, from_id, to_id, text, link_data, parent_id, image_webp, image_r2_key, image_updated_at, is_moderator_message, sender_name)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11)
       on conflict (id) do update set id = excluded.id
       returning id, from_id as "fromId", to_id as "toId", text, link_data as "linkData", parent_id as "parentId",
                 is_moderator_message as "isModeratorMessage", sender_name as "senderName",
                 extract(epoch from created_at)*1000 as "createdAt"`,
      [
        c.id,
        c.fromId,
        c.toId,
        c.text || '',
        JSON.stringify(linkData),
        c.parentId || null,
        c.imageWebp || null,
        c.imageR2Key || null,
        imageUpdatedAt,
        isModeratorMessage,
        isModeratorMessage ? c.senderName || 'Musbook Moderator' : null,
      ],
    )
    return {
      ...rows[0],
      isDeleted: false,
      isModeratorMessage: Boolean(rows[0].isModeratorMessage),
      senderName: rows[0].isModeratorMessage ? rows[0].senderName || 'Musbook Moderator' : null,
      imageUrl: c.imageWebp || c.imageR2Key ? `/api/chats/${c.id}/image?v=${imageUpdatedAt}` : null,
      imageR2Key: c.imageR2Key || null,
      createdAt: Number(rows[0].createdAt),
    }
  }

  return insertChatRow
}
