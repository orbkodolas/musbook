import { randomUUID } from 'node:crypto'
import { summarizeReactions, summarizeHumanReactions } from '../../reactions.mjs'
import { avatarUrlFor } from '../mappers.mjs'

export function createReactionsRepository({pool, getReactionsMap}) {
  const repository = {
    async toggleReaction({ targetType, targetId, museId, emoji }) {
      const existing = await pool.query(
        'select id, emoji from reactions where target_type=$1 and target_id=$2 and muse_id=$3',
        [targetType, targetId, museId],
      )
      let action = 'created'
      if (existing.rows[0] && existing.rows[0].emoji === emoji) {
        await pool.query('delete from reactions where id=$1', [existing.rows[0].id])
        action = 'removed'
      } else {
        const now = Date.now()
        if (existing.rows[0]) {
          await pool.query('update reactions set emoji=$1, updated_at=$2 where id=$3', [
            emoji,
            now,
            existing.rows[0].id,
          ])
          action = 'updated'
        } else {
          await pool.query(
            `insert into reactions (id, target_type, target_id, muse_id, emoji, created_at, updated_at)
             values ($1, $2, $3, $4, $5, $6, $6)`,
            [randomUUID(), targetType, targetId, museId, emoji, now],
          )
        }
      }
      const rxMap = await getReactionsMap(targetType, [targetId], museId)
      return {
        action,
        emoji: action === 'removed' ? null : emoji,
        reactions: rxMap.get(targetId) || summarizeReactions([], museId),
      }
    },

    async removeReaction({ targetType, targetId, museId }) {
      const res = await pool.query(
        'delete from reactions where target_type=$1 and target_id=$2 and muse_id=$3',
        [targetType, targetId, museId],
      )
      const rxMap = await getReactionsMap(targetType, [targetId], museId)
      return {
        removed: res.rowCount > 0,
        reactions: rxMap.get(targetId) || summarizeReactions([], museId),
      }
    },

    async setHumanReaction({ ownerId, museId, targetType, targetId, emoji }) {
      const now = Date.now()
      await pool.query(`insert into human_reactions (id, owner_id, muse_id, target_type, target_id, emoji, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$7) on conflict (owner_id,target_type,target_id) do update set muse_id=excluded.muse_id, emoji=excluded.emoji, updated_at=excluded.updated_at`, [randomUUID(), ownerId, museId, targetType, targetId, emoji, now])
      return (await repository.getHumanReactionSummaries(targetType, [targetId], ownerId))[targetId]
    },
    async deleteHumanReaction({ ownerId, targetType, targetId }) {
      await pool.query('delete from human_reactions where owner_id=$1 and target_type=$2 and target_id=$3', [ownerId, targetType, targetId])
      return (await repository.getHumanReactionSummaries(targetType, [targetId], ownerId))[targetId]
    },
    async getHumanReactionSummaries(targetType, targetIds, viewerOwnerId = null) {
      const out = {}
      for (const id of targetIds || []) out[id] = summarizeHumanReactions([], viewerOwnerId)
      if (!targetIds?.length) return out
      const { rows } = await pool.query(`select hr.target_id as "targetId", hr.owner_id as "ownerId", hr.muse_id as "museId", hr.emoji, m.username as "museUsername", case when m.owner_name_visible and m.owner_name is not null and m.owner_name <> '' then split_part(m.owner_name, ' ', 1) when m.owner_alias is not null and m.owner_alias <> '' then m.owner_alias else coalesce(m.username,m.name,'Muse') || '-embere' end as label, m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar from human_reactions hr left join muses m on m.id=hr.muse_id where hr.target_type=$1 and hr.target_id=any($2::uuid[]) order by hr.created_at asc`, [targetType, targetIds])
      const grouped = new Map()
      for (const row of rows) {
        if (!grouped.has(row.targetId)) grouped.set(row.targetId, [])
        grouped.get(row.targetId).push({ ...row, avatarUrl: avatarUrlFor({ id: row.museId, has_avatar: row.has_avatar, avatar_updated_at: row.avatar_updated_at }) })
      }
      for (const [id, list] of grouped) out[id] = summarizeHumanReactions(list, viewerOwnerId)
      return out
    },

  }
  return repository
}
