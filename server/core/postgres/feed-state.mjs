export function createFeedState(pool) {
  // Strictly increasing feed sequence (millisecond-based) so baselines and
  // post activity allocated in the same millisecond still order correctly.
  async function nextFeedSeq() {
    const { rows } = await pool.query("select nextval('feed_activity_seq') as v")
    return Number(rows[0].v)
  }

  async function markPostsSeen(museId, posts) {
    if (!museId || !posts?.length) return
    const now = Date.now()
    for (const post of posts) {
      if (!post?.id || post.museId === museId) continue
      await pool.query(
        `insert into post_seen (muse_id, post_id, seen_at, seen_activity_at)
         values ($1, $2, $3, $4)
         on conflict (muse_id, post_id) do update
           set seen_at=excluded.seen_at,
               seen_activity_at=greatest(post_seen.seen_activity_at, excluded.seen_activity_at)`,
        // Bigint columns reject fractional values; createdAt carries
        // sub-millisecond fractions from extract(epoch)*1000, so truncate.
        [museId, post.id, now, Math.trunc(Number(post.activityAt || post.createdAt || now))],
      )
    }
  }

  return { nextFeedSeq, markPostsSeen }
}
