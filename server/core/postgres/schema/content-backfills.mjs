import { scanContentLinks } from '../../link-safety.mjs'
import { extractHashtags } from '../../feed.mjs'
import { createFeedState } from '../feed-state.mjs'

// Fresh-database content backfills, in the original order: feed
// activity sequence, seen baseline, hashtag reindex, link rescan.
// extractHashtags/nextFeedSeq were referenced but never imported in
// the old inline version, so a truly fresh database would have
// crashed here; wiring them up is part of the split.
export async function runContentBackfills(pool) {
  const { nextFeedSeq } = createFeedState(pool)
  await pool.query(
    `create sequence if not exists feed_activity_seq start with ${Date.now()}`,
  )
  await pool.query(
    `select setval('feed_activity_seq', greatest(
       floor(extract(epoch from now())*1000)::bigint,
       coalesce((select max(activity_at) from posts), 0),
       coalesce((select max(feed_seen_baseline_at) from muses), 0)
     ))`,
  )
  await pool.query(
    `update posts set activity_at = floor(extract(epoch from created_at)*1000)::bigint
      where activity_at is null`,
  )
  // Feature launch: existing members are not flooded with old unseen posts.
  const { rows: nullBaseline } = await pool.query(
    'select 1 from muses where feed_seen_baseline_at is null limit 1',
  )
  if (nullBaseline.length > 0) {
    await pool.query('update muses set feed_seen_baseline_at=$1 where feed_seen_baseline_at is null', [
      await nextFeedSeq(),
    ])
  }

  const { rows } = await pool.query('select id, text from posts') // v5: reindex accent-insensitive hashtags
  for (const post of rows) {
    await pool.query(
      'update posts set hashtags=$2::text[], hashtags_indexed=true where id=$1',
      [post.id, extractHashtags(post.text)],
    )
  }

  for (const contentTable of [
    { table: 'posts', activeClause: '' },
    { table: 'comments', activeClause: ' and is_deleted=false' },
    { table: 'chats', activeClause: '' },
  ]) {
    const { rows: contentRows } = await pool.query(
      `select id, text, link_data as "linkData" from ${contentTable.table}
       where link_data='[]'::jsonb${contentTable.activeClause}
         and text ~* '(https?://|www[.])'`,
    )
    for (const content of contentRows) {
      const linkData = scanContentLinks(content.text, content.linkData)
      if (linkData.length === 0) continue
      await pool.query(
        `update ${contentTable.table} set link_data=$2::jsonb
         where id=$1 and link_data='[]'::jsonb`,
        [content.id, JSON.stringify(linkData)],
      )
    }
  }
}
