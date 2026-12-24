import { normalizePollOptions } from '../../polls.mjs'
import { pollSummaryForRow } from '../mappers.mjs'

export function createPollsRepository({pool, getPollVotesMap}) {
  const repository = {
    async votePoll({ postId, museId, optionIndex }) {
      const client = await pool.connect()
      let postRow = null
      let action = 'created'
      try {
        await client.query('begin')
        // Row lock serializes votes on this post, so the lazy-close check
        // and the upsert cannot race past the closing time.
        const { rows } = await client.query(
          `select muse_id as "museId", poll_options as "pollOptions", poll_closes_at as "pollClosesAt"
           from posts where id=$1 for update`,
          [postId],
        )
        postRow = rows[0] || null
        if (!postRow) {
          await client.query('commit')
          return { status: 404, error: 'Poszt nem található' }
        }
        const options = normalizePollOptions(postRow.pollOptions)
        if (!options) {
          await client.query('commit')
          return { status: 400, error: 'Ezen a poszton nincs szavazás' }
        }
        if (postRow.museId === museId) {
          await client.query('commit')
          return { status: 400, error: 'A saját szavazásodra nem szavazhatsz' }
        }
        if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= options.length) {
          await client.query('commit')
          return { status: 400, error: 'Érvénytelen szavazási opció' }
        }
        if (postRow.pollClosesAt && Number(postRow.pollClosesAt) <= Date.now()) {
          await client.query('commit')
          return { status: 409, error: 'Ez a szavazás már lezárult' }
        }
        const now = Date.now()
        const { rows: existing } = await client.query(
          'select option_index as "optionIndex" from poll_votes where post_id=$1 and muse_id=$2',
          [postId, museId],
        )
        if (existing[0]) {
          action = Number(existing[0].optionIndex) === optionIndex ? 'unchanged' : 'updated'
        }
        await client.query(
          `insert into poll_votes (post_id, muse_id, option_index, created_at, updated_at)
           values ($1, $2, $3, $4, $4)
           on conflict (post_id, muse_id) do update
             set option_index=excluded.option_index, updated_at=excluded.updated_at`,
          [postId, museId, optionIndex, now],
        )
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
      const votes = (await getPollVotesMap([postId])).get(postId) || []
      return { ok: true, action, poll: pollSummaryForRow(postRow, votes, museId) }
    },

    async listRecentActivity(since) {
      const { rows } = await pool.query(
        `select muse_id as "museId", max(created_at) as "lastAt" from (
           select muse_id, (extract(epoch from created_at)*1000)::bigint as created_at from posts where extract(epoch from created_at)*1000 >= $1
           union all select muse_id, (extract(epoch from created_at)*1000)::bigint as created_at from comments where extract(epoch from created_at)*1000 >= $1 and is_deleted = false
           union all select muse_id, created_at from poll_votes where created_at >= $1
           union all select muse_id, created_at from reactions where created_at >= $1
         ) a group by muse_id`,
        [since],
      )
      return rows
    },
    async listPollVoters(postId) {
      const { rows } = await pool.query(
        `select pv.muse_id as "museId", m.username from poll_votes pv
         left join muses m on m.id=pv.muse_id where pv.post_id=$1`,
        [postId],
      )
      return rows
    },
  }
  return repository
}
