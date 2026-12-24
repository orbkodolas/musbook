import { summarizeReactions } from '../reactions.mjs'
import { avatarUrlFor } from './mappers.mjs'

export function createReactionQueries(pool) {
  async function getReactionsMap(targetType, targetIds, viewerMuseId = null) {
    const result = new Map()
    if (!targetIds || targetIds.length === 0) return result
    const { rows } = await pool.query(
      `select r.target_id as "targetId", r.muse_id as "museId", r.emoji,
              m.id as m_id, m.username as m_username, m.name as m_name,
              (m.avatar_webp is not null or m.avatar_r2_key is not null) as m_has_avatar, m.avatar_updated_at as m_avatar_updated_at
       from reactions r
       left join muses m on m.id = r.muse_id
       where r.target_type = $1 and r.target_id = any($2::uuid[])
       order by r.created_at asc`,
      [targetType, targetIds],
    )
    const grouped = new Map()
    for (const r of rows) {
      if (!grouped.has(r.targetId)) grouped.set(r.targetId, [])
      grouped.get(r.targetId).push({
        targetId: r.targetId,
        museId: r.museId,
        emoji: r.emoji,
        muse: r.m_id
          ? {
              id: r.m_id,
              username: r.m_username || null,
              name: r.m_username || r.m_name || 'Muse',
              avatarUrl: avatarUrlFor({
                id: r.m_id,
                has_avatar: r.m_has_avatar,
                avatar_updated_at: r.m_avatar_updated_at,
              }),
            }
          : null,
      })
    }
    for (const id of targetIds) {
      result.set(id, summarizeReactions(grouped.get(id) || [], viewerMuseId))
    }
    return result
  }

  return { getReactionsMap }
}
