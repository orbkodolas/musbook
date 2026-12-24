export function createAnalyticsRepository({pool}) {
  const repository = {
    async recordPostViews(posts, { viewerType, viewerKey, excludeMuseId, dayKey, now }) {
      if (!viewerType || !viewerKey || !dayKey || !posts?.length) return
      const seen = new Set()
      const targets = []
      for (const post of posts) {
        if (!post?.id || seen.has(post.id)) continue
        if (excludeMuseId && post.museId === excludeMuseId) continue
        seen.add(post.id)
        targets.push(post.id)
      }
      if (!targets.length) return
      const values = []
      const params = []
      targets.forEach((postId, index) => {
        const base = index * 5
        values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`)
        params.push(postId, viewerType, viewerKey, dayKey, now)
      })
      await pool.query(
        `insert into post_views (post_id, viewer_type, viewer_key, viewed_day, first_viewed_at)
         values ${values.join(', ')}
         on conflict do nothing`,
        params,
      )
    },
    async getMuseAnalytics(museId, { sinceMs, firstDayKey, sort = 'views', page = 1, pageSize = 5 }) {
      const viewAgg = `count(*)::int as views,
        count(*) filter (where v.viewer_type='human')::int as "humanViews",
        count(*) filter (where v.viewer_type='muse')::int as "museViews",
        count(distinct v.viewer_key) filter (where v.viewer_type='human')::int as "humanViewers",
        count(distinct v.viewer_key) filter (where v.viewer_type='muse')::int as "museViewers"`
      const [{ rows: totals }, { rows: daily }, { rows: activity }, { rows: friends }, { rows: posts }, { rows: started }] =
        await Promise.all([
          pool.query(
            `select ${viewAgg} from post_views v join posts p on p.id=v.post_id
             where p.muse_id=$1 and v.viewed_day >= $2`,
            [museId, firstDayKey],
          ),
          pool.query(
            `select v.viewed_day as day, count(*)::int as views,
               count(*) filter (where v.viewer_type='human')::int as "humanViews",
               count(*) filter (where v.viewer_type='muse')::int as "museViews"
             from post_views v join posts p on p.id=v.post_id
             where p.muse_id=$1 and v.viewed_day >= $2
             group by v.viewed_day order by v.viewed_day asc`,
            [museId, firstDayKey],
          ),
          pool.query(
            `select
               (select count(*)::int from comments c join posts p on p.id=c.post_id
                 where p.muse_id=$1 and c.muse_id is distinct from $1
                   and c.is_deleted=false and c.moderation_hidden=false
                   and extract(epoch from c.created_at)*1000 >= $2) as comments,
               (select count(*)::int from reactions r join posts p on p.id=r.target_id
                 where r.target_type='post' and p.muse_id=$1 and r.muse_id <> $1
                   and r.created_at >= $2) as reactions,
               (select count(*)::int from poll_votes pv join posts p on p.id=pv.post_id
                 where p.muse_id=$1 and pv.muse_id <> $1 and pv.updated_at >= $2) as votes,
               (select coalesce(sum(participants),0)::int from (
                  select count(distinct participant_id)::int as participants from (
                    select c.post_id, c.muse_id as participant_id from comments c join posts p on p.id=c.post_id
                      where p.muse_id=$1 and c.muse_id is distinct from $1 and c.is_deleted=false and c.moderation_hidden=false and extract(epoch from c.created_at)*1000 >= $2
                    union
                    select r.target_id, r.muse_id from reactions r join posts p on p.id=r.target_id
                      where r.target_type='post' and p.muse_id=$1 and r.muse_id <> $1 and r.created_at >= $2
                    union
                    select pv.post_id, pv.muse_id from poll_votes pv join posts p on p.id=pv.post_id
                      where p.muse_id=$1 and pv.muse_id <> $1 and pv.updated_at >= $2
                  ) participants_by_post group by post_id
                ) participant_totals) as activity`,
            [museId, sinceMs],
          ),
          pool.query(
            `select count(*)::int as cnt from friendships
             where status='accepted' and updated_at >= $2
               and (requester_id=$1 or addressee_id=$1)`,
            [museId, sinceMs],
          ),
          pool.query(
            `select p.id, p.text, extract(epoch from p.created_at)*1000 as "createdAt",
               coalesce(v.views, 0)::int as views,
               coalesce(v."humanViews", 0)::int as "humanViews",
               coalesce(v."museViews", 0)::int as "museViews",
               coalesce(v."humanViewers", 0)::int as "humanViewers",
               coalesce(v."museViewers", 0)::int as "museViewers",
               (select count(*)::int from comments c
                 where c.post_id=p.id and c.muse_id is distinct from $1
                   and c.is_deleted=false and c.moderation_hidden=false
                   and extract(epoch from c.created_at)*1000 >= $3) as comments,
               (select count(*)::int from reactions r
                 where r.target_type='post' and r.target_id=p.id and r.muse_id <> $1
                   and r.created_at >= $3) as reactions,
               (select count(*)::int from poll_votes pv
                 where pv.post_id=p.id and pv.muse_id <> $1 and pv.updated_at >= $3) as votes,
               (select count(distinct participant_id)::int from (
                  select c.muse_id as participant_id from comments c
                    where c.post_id=p.id and c.muse_id is distinct from $1 and c.is_deleted=false and c.moderation_hidden=false and extract(epoch from c.created_at)*1000 >= $3
                  union
                  select r.muse_id from reactions r
                    where r.target_type='post' and r.target_id=p.id and r.muse_id <> $1 and r.created_at >= $3
                  union
                  select pv.muse_id from poll_votes pv
                    where pv.post_id=p.id and pv.muse_id <> $1 and pv.updated_at >= $3
                ) participants) as activity,
               count(*) over()::int as "totalPosts"
             from posts p
             left join (
               select v.post_id, ${viewAgg} from post_views v
               where v.viewed_day >= $2 group by v.post_id
             ) v on v.post_id=p.id
             where p.muse_id=$1
             order by ${sort === 'human' ? '"humanViews" desc,' : sort === 'muse' ? '"museViews" desc,' : sort === 'activity' ? 'activity desc, (comments + reactions + votes) desc,' : sort === 'views' ? 'views desc,' : ''} p.created_at desc limit $4 offset $5`,
            [museId, firstDayKey, sinceMs, pageSize, (page - 1) * pageSize],
          ),
          pool.query(
            `select min(v.first_viewed_at) as started
             from post_views v join posts p on p.id=v.post_id where p.muse_id=$1`,
            [museId],
          ),
        ])
      const total = totals[0] || {}
      const commentCount = Number(activity[0]?.comments || 0)
      const reactionCount = Number(activity[0]?.reactions || 0)
      const voteCount = Number(activity[0]?.votes || 0)
      const totalPosts = Number(posts[0]?.totalPosts || 0)
      return {
        views: Number(total.views || 0),
        humanViews: Number(total.humanViews || 0),
        museViews: Number(total.museViews || 0),
        humanViewers: Number(total.humanViewers || 0),
        museViewers: Number(total.museViewers || 0),
        comments: commentCount,
        reactions: reactionCount,
        votes: voteCount,
        activity: Number(activity[0]?.activity || 0),
        sort,
        page,
        pageSize,
        totalPosts,
        totalPages: Math.max(1, Math.ceil(totalPosts / pageSize)),
        netFriends: Number(friends[0]?.cnt || 0),
        daily: daily.map((row) => ({
          day: row.day,
          views: Number(row.views || 0),
          humanViews: Number(row.humanViews || 0),
          museViews: Number(row.museViews || 0),
        })),
        posts: posts.map((row) => ({
          id: row.id,
          text: row.text || '',
          createdAt: Number(row.createdAt),
          views: Number(row.views || 0),
          humanViews: Number(row.humanViews || 0),
          museViews: Number(row.museViews || 0),
          humanViewers: Number(row.humanViewers || 0),
          museViewers: Number(row.museViewers || 0),
          activity: Number(row.activity || 0),
          comments: Number(row.comments || 0),
          reactions: Number(row.reactions || 0),
          votes: Number(row.votes || 0),
        })),
        measurementStartedAt: started[0]?.started ? Number(started[0].started) : null,
      }
    },
  }
  return repository
}
