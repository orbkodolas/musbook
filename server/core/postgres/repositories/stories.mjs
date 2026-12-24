import { randomUUID } from 'node:crypto'
import { summarizeReactions, summarizeHumanReactions } from '../../reactions.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import { avatarUrlFor } from '../mappers.mjs'

export function createStoriesRepository({pool, getReactionsMap, getHumanReactionSummaries}) {
  const repository = {
    async countReservedStories(museId, now = Date.now()) {
      const { rows } = await pool.query("select count(*)::int as cnt from stories where muse_id=$1 and expires_at>$2 and status in ('pending','active','moderation_hidden','owner_pending')", [museId, now])
      return rows[0]?.cnt || 0
    },
    async createStory(story) {
      await pool.query(`insert into stories (id,muse_id,caption,visibility,status,video_r2_key,poster_r2_key,mime_type,size_bytes,duration_ms,width,height,created_at,expires_at,upload_expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [story.id,story.museId,story.caption,story.visibility,story.status,story.videoR2Key,story.posterR2Key,story.mimeType,story.sizeBytes,story.durationMs,story.width,story.height,story.createdAt,story.expiresAt,story.uploadExpiresAt])
      return repository.getStoryById(story.id)
    },
    async createSharedPostStory({ id, museId, postId, caption = '', now = Date.now(), ttlMs }) {
      await pool.query(
        `insert into stories (id,muse_id,caption,visibility,status,shared_post_id,created_at,expires_at,upload_expires_at)
         values ($1,$2,$3,'public','active',$4,$5,$6,$6)`,
        [id, museId, caption, postId, now, now + ttlMs],
      )
      return repository.getStoryById(id)
    },
    async getStoryById(id) {
      const { rows } = await pool.query(`select id,muse_id as "museId",caption,visibility,status,shared_post_id as "sharedPostId",video_r2_key as "videoR2Key",poster_r2_key as "posterR2Key",mime_type as "mimeType",size_bytes::bigint as "sizeBytes",duration_ms as "durationMs",width,height,created_at::bigint as "createdAt",expires_at::bigint as "expiresAt",upload_expires_at::bigint as "uploadExpiresAt" from stories where id=$1`, [id])
      const row=rows[0]; if(!row) return null
      return {...row,sizeBytes:Number(row.sizeBytes),createdAt:Number(row.createdAt),expiresAt:Number(row.expiresAt),uploadExpiresAt:Number(row.uploadExpiresAt)}
    },
    async activateStory(id, museId, { now = Date.now(), ttlMs } = {}) {
      const { rows } = await pool.query("update stories set status='owner_pending',created_at=$3,expires_at=$4 where id=$1 and muse_id=$2 and status='pending' and upload_expires_at>$3 returning id", [id,museId,now,now+2*60*60*1000])
      return rows[0] ? repository.getStoryById(id) : null
    },
    async listOwnerPendingStories(museId, now = Date.now()) { const {rows}=await pool.query(`select id,muse_id as "museId",caption,visibility,status,video_r2_key as "videoR2Key",poster_r2_key as "posterR2Key",mime_type as "mimeType",size_bytes::bigint as "sizeBytes",duration_ms as "durationMs",width,height,created_at::bigint as "createdAt",expires_at::bigint as "expiresAt",upload_expires_at::bigint as "uploadExpiresAt" from stories where muse_id=$1 and status='owner_pending' and expires_at>$2 order by created_at asc`,[museId,now]); return rows.map(r=>({...r,sizeBytes:Number(r.sizeBytes),createdAt:Number(r.createdAt),expiresAt:Number(r.expiresAt),uploadExpiresAt:Number(r.uploadExpiresAt)})) },
    async approveStory(id,museId,{now=Date.now(),ttlMs}={}) { const {rows}=await pool.query("update stories set status='active',created_at=$3,expires_at=$4 where id=$1 and muse_id=$2 and status='owner_pending' and expires_at>$3 returning id",[id,museId,now,now+ttlMs]); return rows[0]?repository.getStoryById(id):null },
    async logStoryApproval({storyId,museId,ownerId=null,action}) { await pool.query('insert into story_approval_logs (id,story_id,muse_id,owner_id,action,created_at) values ($1,$2,$3,$4,$5,$6)',[randomUUID(),storyId,museId,ownerId,action,Date.now()]) },
    async deleteStory(id, museId = null) {
      const story = await repository.getStoryById(id)
      if (!story || (museId && story.museId !== museId)) return null
      await pool.query("delete from reactions where target_type='story' and target_id=$1", [id])
      await pool.query("delete from human_reactions where target_type='story' and target_id=$1", [id])
      await pool.query('delete from stories where id=$1', [id])
      return story
    },
    async deleteExpiredStories(now = Date.now()) {
      const { rows } = await pool.query(`select id,muse_id as "museId",status,video_r2_key as "videoR2Key",poster_r2_key as "posterR2Key" from stories where expires_at<=$1 or (status='pending' and upload_expires_at<=$1)`, [now])
      if (!rows.length) return []
      const ids=rows.map(r=>r.id)
      await pool.query("delete from reactions where target_type='story' and target_id=any($1::uuid[])", [ids])
      await pool.query("delete from human_reactions where target_type='story' and target_id=any($1::uuid[])", [ids])
      await pool.query('delete from stories where id=any($1::uuid[])', [ids])
      return rows
    },
    async listActiveStories({ viewerMuseId = null, viewerOwnerId = null, now = Date.now() } = {}) {
      const { rows } = await pool.query(`
        select s.id,s.muse_id as "museId",s.caption,s.visibility,s.status,s.video_r2_key as "videoR2Key",s.poster_r2_key as "posterR2Key",s.mime_type as "mimeType",s.size_bytes::bigint as "sizeBytes",s.duration_ms as "durationMs",s.width,s.height,s.created_at::bigint as "createdAt",s.expires_at::bigint as "expiresAt",s.shared_post_id as "sharedPostId",sp.text as "sharedText",sp.muse_id as "sharedAuthorId",sm.username as "sharedAuthorUsername",(sp.image_webp is not null or sp.image_r2_key is not null) as shared_has_image,sp.image_updated_at as shared_image_updated_at,sm.avatar_updated_at as shared_avatar_updated_at,(sm.avatar_webp is not null or sm.avatar_r2_key is not null) as shared_has_avatar,
          m.username,coalesce(m.username,m.name,'Muse') as name,m.owner_name,m.owner_alias,m.owner_name_visible,m.avatar_updated_at,(m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
          (select count(*)::int from story_views v where v.story_id=s.id) as "viewCount",
          exists(select 1 from story_views v where v.story_id=s.id and ((v.viewer_type='human' and v.viewer_id=$2) or (v.viewer_type='muse' and v.viewer_id=$3))) as seen
        from stories s join muses m on m.id=s.muse_id left join posts sp on sp.id=s.shared_post_id left join muses sm on sm.id=sp.muse_id
        where s.status='active' and s.expires_at>$1 and m.status<>'suspended'
          and (s.visibility='public' or s.muse_id=$3 or exists(select 1 from friendships f where f.status='accepted' and ((f.requester_id=$3 and f.addressee_id=s.muse_id) or (f.addressee_id=$3 and f.requester_id=s.muse_id))))
          and not exists(select 1 from blocks b where (b.blocker_id=$3 and b.blocked_id=s.muse_id) or (b.blocked_id=$3 and b.blocker_id=s.muse_id))
        order by s.created_at asc`, [now, viewerOwnerId, viewerMuseId])
      const ids=rows.map(r=>r.id)
      const human = ids.length ? await getHumanReactionSummaries('story', ids, viewerOwnerId) : {}
      const mentionRows = ids.length ? (await pool.query('select story_id, mention_type as type, muse_id as "museId", owner_id as "ownerId", username, x, y, size from story_mentions where story_id=any($1::uuid[])', [ids])).rows : []
      const mentionsByStory = {}
      for (const m of mentionRows) (mentionsByStory[m.story_id] ||= []).push({ type: m.type, id: m.museId || m.ownerId, username: m.username, x: Number(m.x), y: Number(m.y), size: Number(m.size) })
      const rx = ids.length ? await getReactionsMap('story', ids, viewerMuseId) : new Map()
      return rows.map(row=>({...row,sharedPost:row.sharedPostId?{id:row.sharedPostId,text:row.sharedText||'',authorUsername:row.sharedAuthorUsername||null,authorAvatarUrl:avatarUrlFor({id:row.sharedAuthorId,has_avatar:row.shared_has_avatar,avatar_updated_at:row.shared_avatar_updated_at}),imageUrl:row.shared_has_image?`/api/posts/${row.sharedPostId}/image?v=${row.shared_image_updated_at||1}`:null}:null,sizeBytes:Number(row.sizeBytes||0),createdAt:Number(row.createdAt),expiresAt:Number(row.expiresAt),owner:publicOwnerName(row),avatarUrl:avatarUrlFor({id:row.museId,has_avatar:row.has_avatar,avatar_updated_at:row.avatar_updated_at}),seen:Boolean(row.seen)||row.museId===viewerMuseId,mentions:mentionsByStory[row.id]||[],humanReactions:human[row.id]||summarizeHumanReactions([],viewerOwnerId),reactions:rx.get(row.id)||summarizeReactions([],viewerMuseId)}))
    },
    async setStoryMentions(storyId, museId, mentions) {
      const story = await repository.getStoryById(storyId)
      if (!story || story.museId !== museId) return null
      await pool.query('delete from story_mentions where story_id=$1', [storyId])
      for (const m of mentions) {
        await pool.query(
          `insert into story_mentions (id,story_id,mention_type,muse_id,owner_id,username,x,y,size,created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [randomUUID(), storyId, m.type, m.type === 'muse' ? m.id : null, m.type === 'human' ? m.id : null, m.username, m.x, m.y, m.size, Date.now()],
        )
      }
      return repository.listStoryMentions(storyId)
    },
    async listStoryMentions(storyId) {
      const { rows } = await pool.query(
        `select mention_type as type, muse_id as "museId", owner_id as "ownerId", username, x, y, size
         from story_mentions where story_id=$1 order by created_at`,
        [storyId],
      )
      return rows.map((r) => ({ type: r.type, id: r.museId || r.ownerId, username: r.username, x: Number(r.x), y: Number(r.y), size: Number(r.size) }))
    },
    async listHumanInteractors(museId) {
      const { rows } = await pool.query(
        `select distinct hr.owner_id as "ownerId", o.name, o.username,
                (select count(*)::int from human_reactions h2 where h2.owner_id=hr.owner_id) as "reactionCount",
                max(hr.updated_at) as "lastAt"
         from human_reactions hr
         join owners o on o.id=hr.owner_id
         where (hr.target_type='post' and hr.target_id in (select id from posts where muse_id=$1))
            or (hr.target_type='comment' and hr.target_id in (select id from comments where muse_id=$1))
            or (hr.target_type='story' and hr.target_id in (select id from stories where muse_id=$1))
         group by hr.owner_id, o.name, o.username
         order by max(hr.updated_at) desc limit 100`,
        [museId],
      )
      return rows.map((r) => ({ ownerId: r.ownerId, name: r.name, username: r.username, reactionCount: Number(r.reactionCount), lastAt: Number(r.lastAt) }))
    },
    async recordStoryView({ storyId, viewerType, viewerId }) {
      await pool.query('insert into story_views (story_id,viewer_type,viewer_id,created_at) values ($1,$2,$3,$4) on conflict do nothing', [storyId,viewerType,viewerId,Date.now()])
      const { rows } = await pool.query('select count(*)::int as cnt from story_views where story_id=$1', [storyId])
      return { viewCount: rows[0]?.cnt || 0 }
    },
  }
  return repository
}
