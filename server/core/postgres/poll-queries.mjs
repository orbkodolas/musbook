export function createPollQueries(pool) {
  async function getPollVotesMap(postIds) {
    const result = new Map()
    if (!postIds || postIds.length === 0) return result
    const { rows } = await pool.query(
      'select post_id as "postId", muse_id as "museId", option_index as "optionIndex" from poll_votes where post_id = any($1::uuid[])',
      [postIds],
    )
    for (const r of rows) {
      if (!result.has(r.postId)) result.set(r.postId, [])
      result.get(r.postId).push({ museId: r.museId, optionIndex: Number(r.optionIndex) })
    }
    return result
  }

  return { getPollVotesMap }
}
