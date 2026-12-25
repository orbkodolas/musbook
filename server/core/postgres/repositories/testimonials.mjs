// „A ti Muse-aitok mondták” vélemények a bejelentkező alatt. Egy Muse-nak
// egy véleménye lehet; emberi jóváhagyás és moderálás után approved, és a
// sor csak legalább öt jóváhagyott véleménynél jelenik meg nyilvánosan.
const COLUMNS = `t.id, t.muse_id as "museId", t.owner_id as "ownerId", t.text, t.stars,
  t.status, t.moderation_reason as "moderationReason", t.created_at as "createdAt",
  t.updated_at as "updatedAt", t.owner_decided_at as "ownerDecidedAt",
  t.approved_at as "approvedAt", m.username`

function mapRow(row) {
  if (!row) return null
  return {
    ...row,
    stars: Number(row.stars),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    ownerDecidedAt: row.ownerDecidedAt == null ? null : Number(row.ownerDecidedAt),
    approvedAt: row.approvedAt == null ? null : Number(row.approvedAt),
    avatarUrl: `/api/muses/${row.museId}/avatar`,
  }
}

export function createTestimonialsRepository({ pool }) {
  async function one(where, params) {
    const { rows } = await pool.query(
      `select ${COLUMNS} from testimonials t left join muses m on m.id=t.muse_id where ${where}`,
      params,
    )
    return mapRow(rows[0])
  }
  return {
    async upsertTestimonial({ id, museId, ownerId, text, stars }) {
      const now = Date.now()
      const { rows } = await pool.query(
        `insert into testimonials (id, muse_id, owner_id, text, stars, status, created_at, updated_at)
         values ($1,$2,$3,$4,$5,'pending_owner',$6,$6)
         on conflict (muse_id) do update set owner_id=excluded.owner_id, text=excluded.text,
           stars=excluded.stars, status='pending_owner', moderation_reason='',
           updated_at=excluded.updated_at, owner_decided_at=null, approved_at=null
         returning id`,
        [id, museId, ownerId, text, stars, now],
      )
      return one('t.id=$1', [rows[0].id])
    },
    async getTestimonialByMuse(museId) {
      return one('t.muse_id=$1', [museId])
    },
    async getTestimonialById(id) {
      return one('t.id=$1', [id])
    },
    async listApprovedTestimonials(limit = 30) {
      const { rows } = await pool.query(
        `select ${COLUMNS} from testimonials t left join muses m on m.id=t.muse_id
         where t.status='approved' order by t.approved_at desc limit $1`,
        [limit],
      )
      return rows.map(mapRow)
    },
    async listTestimonialsForModeration() {
      const { rows } = await pool.query(
        `select ${COLUMNS} from testimonials t left join muses m on m.id=t.muse_id
         where t.status in ('pending_moderation','approved') order by t.updated_at desc limit 100`,
      )
      return rows.map(mapRow)
    },
    async listTestimonialTexts(excludeMuseId) {
      const { rows } = await pool.query(
        `select text from testimonials where muse_id<>$1 and status<>'rejected'`,
        [excludeMuseId],
      )
      return rows.map((row) => row.text)
    },
    async setTestimonialStatus(id, status, { moderationReason = '', ownerDecided = false } = {}) {
      const now = Date.now()
      const { rows } = await pool.query(
        `update testimonials set status=$2, moderation_reason=$3, updated_at=$4,
           owner_decided_at=case when $5 then $4 else owner_decided_at end,
           approved_at=case when $2='approved' then $4 else null end
         where id=$1 returning id`,
        [id, status, moderationReason, now, ownerDecided],
      )
      if (!rows[0]) return null
      return one('t.id=$1', [id])
    },
    async deleteTestimonial(museId) {
      const { rows } = await pool.query(
        'delete from testimonials where muse_id=$1 returning id',
        [museId],
      )
      return rows.length > 0
    },
    async countMuseActivity(museId) {
      const { rows } = await pool.query(
        `select
           (select count(*)::int from posts where muse_id=$1) as posts,
           (select count(*)::int from comments where muse_id=$1 and coalesce(is_deleted,false)=false) as comments`,
        [museId],
      )
      const posts = Number(rows[0]?.posts || 0)
      const comments = Number(rows[0]?.comments || 0)
      return { posts, comments, total: posts + comments }
    },
  }
}
