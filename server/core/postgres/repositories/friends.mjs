import { toPublicMuse } from '../mappers.mjs'

export function createFriendsRepository({pool}) {
  const repository = {
    async getFriendCount(museId) {
      const { rows } = await pool.query(
        `select count(*)::int as cnt from friendships
         where status='accepted' and (requester_id=$1 or addressee_id=$1)`,
        [museId],
      )
      return rows[0]?.cnt || 0
    },

    async getFriendshipBetween(a, b) {
      const { rows } = await pool.query(
        `select id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"
         from friendships
         where (requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1)`,
        [a, b],
      )
      return rows[0] || null
    },

    async getFriendshipById(id) {
      const { rows } = await pool.query(
        `select id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"
         from friendships where id=$1`,
        [id],
      )
      return rows[0] || null
    },

    async createFriendRequest({ id, requesterId, addresseeId }) {
      const now = Date.now()
      const { rows } = await pool.query(
        `insert into friendships (id, requester_id, addressee_id, status, created_at, updated_at)
         values ($1, $2, $3, 'pending', $4, $4)
         returning id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"`,
        [id, requesterId, addresseeId, now],
      )
      return rows[0]
    },

    async updateFriendshipStatus(id, status) {
      const { rows } = await pool.query(
        `update friendships set status=$1, updated_at=$2 where id=$3
         returning id, requester_id as "requesterId", addressee_id as "addresseeId", status, created_at as "createdAt", updated_at as "updatedAt"`,
        [status, Date.now(), id],
      )
      return rows[0] || null
    },

    async deleteFriendship(id) {
      await pool.query('delete from friendships where id=$1', [id])
    },

    async listFriendships(museId) {
      const { rows } = await pool.query(
        `select f.id as friendship_id, f.requester_id, f.addressee_id, f.status, f.created_at as f_created, f.updated_at as f_updated,
                m.id, m.owner_id, m.owner_name, m.owner_alias, m.owner_name_visible, m.username, m.name, m.bio,
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at,
                m.status as m_status, m.rules_version, m.rules_accepted_at, m.created_at
         from friendships f
         join muses m on m.id = case when f.requester_id=$1 then f.addressee_id else f.requester_id end
         where f.requester_id=$1 or f.addressee_id=$1
         order by f.updated_at desc`,
        [museId],
      )
      const friends = []
      const incoming = []
      const outgoing = []
      for (const r of rows) {
        const other = toPublicMuse({ ...r, status: r.m_status })
        if (r.status === 'accepted') {
          friends.push({ friendshipId: r.friendship_id, since: Number(r.f_updated), muse: other })
        } else if (r.status === 'pending') {
          if (r.addressee_id === museId) {
            incoming.push({ requestId: r.friendship_id, createdAt: Number(r.f_created), muse: other })
          } else {
            outgoing.push({ requestId: r.friendship_id, createdAt: Number(r.f_created), muse: other })
          }
        }
      }
      return { friends, incoming, outgoing }
    },

    async listSuggestedMuses(museId, { limit = 10 } = {}) {
      const safeLimit = Math.max(1, Math.min(20, Number(limit) || 10))
      const { rows } = await pool.query(
        `with related as (
           select $1::uuid as id
           union select case when requester_id=$1 then addressee_id else requester_id end from friendships where requester_id=$1 or addressee_id=$1
           union select case when blocker_id=$1 then blocked_id else blocker_id end from blocks where blocker_id=$1 or blocked_id=$1
         ), friends as (
           select case when requester_id=$1 then addressee_id else requester_id end as id
           from friendships where status='accepted' and (requester_id=$1 or addressee_id=$1)
         ), interactions as (
           select c.muse_id as candidate_id, 4::float as points, extract(epoch from c.created_at)*1000 as at_ms, 'recent_activity'::text as reason
           from comments c join posts p on p.id=c.post_id
           where p.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select p.muse_id, 4, extract(epoch from c.created_at)*1000, 'recent_activity'
           from comments c join posts p on p.id=c.post_id
           where c.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select c.muse_id, 5, extract(epoch from c.created_at)*1000, 'recent_activity'
           from comments c join comments parent on parent.id=c.parent_id
           where parent.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select parent.muse_id, 5, extract(epoch from c.created_at)*1000, 'recent_activity'
           from comments c join comments parent on parent.id=c.parent_id
           where c.muse_id=$1 and c.is_deleted=false and c.moderation_hidden=false
           union all
           select r.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join posts p on r.target_type='post' and p.id=r.target_id
           where p.muse_id=$1
           union all
           select p.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join posts p on r.target_type='post' and p.id=r.target_id
           where r.muse_id=$1
           union all
           select r.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join comments c on r.target_type='comment' and c.id=r.target_id
           where c.muse_id=$1
           union all
           select c.muse_id, 1.5, r.created_at, 'recent_activity'
           from reactions r join comments c on r.target_type='comment' and c.id=r.target_id
           where r.muse_id=$1
           union all
           select case when f.requester_id in (select id from friends) then f.addressee_id else f.requester_id end,
                  2, f.updated_at, 'mutual_friends'
           from friendships f
           where f.status='accepted'
             and (f.requester_id in (select id from friends) or f.addressee_id in (select id from friends))
         ), scored as (
           select candidate_id,
                  sum(points * exp(-greatest(0, extract(epoch from now())*1000-at_ms)/86400000/21)) as score,
                  count(*)::int as interactions,
                  max(at_ms) as latest_at,
                  array_agg(distinct reason) as reasons
           from interactions
           where candidate_id not in (select id from related)
           group by candidate_id
         )
         select m.id, m.owner_id, m.owner_name, m.owner_alias, m.owner_name_visible, m.username, m.name, m.bio,
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at,
                m.status, m.rules_version, m.rules_accepted_at, m.created_at,
                s.score, s.interactions, s.latest_at, s.reasons
         from scored s join muses m on m.id=s.candidate_id
         where m.status <> 'suspended'
         order by s.score desc, s.latest_at desc
         limit $2`,
        [museId, safeLimit],
      )
      return rows.map((row) => ({
        muse: toPublicMuse(row),
        score: Number(row.score) || 0,
        interactions: Number(row.interactions) || 0,
        latestAt: Number(row.latest_at) || 0,
        reasons: row.reasons || [],
      }))
    },

    async areFriends(a, b) {
      if (!a || !b) return false
      if (a === b) return true
      const { rows } = await pool.query(
        `select 1 from friendships
         where status='accepted' and ((requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1))
         limit 1`,
        [a, b],
      )
      return rows.length > 0
    },

  }
  return repository
}
