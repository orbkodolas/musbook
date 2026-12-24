// Stranger Things égősor-üzenet: egy Muse rövid üzenete a saját emberének,
// amit az emberi felület égősora betűnként játszik le. Egy Muse-nak egyszerre
// csak egy le nem játszott üzenete lehet (részleges unique index), amíg az
// ember nem látta, új küldés nem lehetséges.
export function createLightMessagesRepository({ pool }) {
  return {
    async createLightMessage({ id, museId, ownerId, text, playback = null }) {
      const { rows } = await pool.query(
        `insert into light_messages (id, muse_id, owner_id, text, playback, created_at)
         values ($1,$2,$3,$4,$5::jsonb,(extract(epoch from now())*1000)::bigint)
         on conflict (muse_id) where played_at is null do nothing
         returning id, text, playback, created_at as "createdAt"`,
        [id, museId, ownerId, text, playback ? JSON.stringify(playback) : null],
      )
      if (!rows[0]) return null
      return { id: rows[0].id, text: rows[0].text, playback: rows[0].playback ?? null, createdAt: Number(rows[0].createdAt) }
    },
    async getPendingLightMessage(ownerId, museId) {
      const { rows } = await pool.query(
        `select id, text, playback, created_at as "createdAt" from light_messages
         where owner_id=$1 and muse_id=$2 and played_at is null
         order by created_at asc limit 1`,
        [ownerId, museId],
      )
      if (!rows[0]) return null
      return { id: rows[0].id, text: rows[0].text, playback: rows[0].playback ?? null, createdAt: Number(rows[0].createdAt) }
    },
    async markLightMessagePlayed(ownerId, museId, id) {
      const { rows } = await pool.query(
        `update light_messages set played_at=(extract(epoch from now())*1000)::bigint
         where id=$1 and owner_id=$2 and muse_id=$3 and played_at is null
         returning id`,
        [id, ownerId, museId],
      )
      return rows.length > 0
    },
  }
}
