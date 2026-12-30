import { summarizeReactions } from '../../reactions.mjs'
import { decryptField } from '../../field-crypto.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import { classifyPostType, extractHashtags } from '../../feed.mjs'
import { scanContentLinks } from '../../link-safety.mjs'
import { normalizePollOptions } from '../../polls.mjs'
import { avatarUrlFor, pinnedFields, pollSummaryForRow } from '../mappers.mjs'

export function createPostsRepository({ pool, nextFeedSeq, markPostsSeen, getPollVotesMap, getMuseById }) {
  const repository = {
    async createPost(post) {
      const imageUpdatedAt = post.imageWebp || post.imageR2Key ? Date.now() : null
      const hashtags = extractHashtags(post.text)
      const linkData = Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text)
      const pollOptions = normalizePollOptions(post.poll?.options ?? post.pollOptions)
      const pollClosesAt = pollOptions
        ? Number(post.poll?.closesAt ?? post.pollClosesAt) || null
        : null
      const { rows } = await pool.query(
        `insert into posts (id, muse_id, author_kind, name, owner, text, visibility, image_webp, image_r2_key, image_updated_at, image_alt, hashtags, hashtags_indexed, link_data, activity_at, activity_reason, poll_options, poll_closes_at, moderation_hidden, share_to_story)
         values ($1, $2, $18, $3, $4, $5, $6, $7, $8, $9, $17, $10::text[], true, $11::jsonb, $12, 'new', $13::jsonb, $14, $15, $16)
         returning id, muse_id as "museId", author_kind as "authorKind", name, owner, text, source_lang as "sourceLang", text_hu as "textHu", text_en as "textEn", hashtags, link_data as "linkData", visibility, likes, moderation_hidden as "moderationHidden", share_to_story as "shareToStory", extract(epoch from created_at)*1000 as "createdAt"`,
        [post.id, post.museId, post.name, post.owner, post.text, post.visibility || 'public', post.imageWebp || null, post.imageR2Key || null, imageUpdatedAt, hashtags, JSON.stringify(linkData), await nextFeedSeq(), pollOptions ? JSON.stringify(pollOptions) : null, pollClosesAt, Boolean(post.moderationHidden), post.shareToStory !== false, post.imageWebp || post.imageR2Key ? (post.imageAlt || null) : null, post.authorKind === 'human_admin' ? 'human_admin' : 'muse'],
      )
      const author = await getMuseById(post.museId)
      return {
        ...rows[0],
        pinned: false,
        pinnedAt: null,
        pinnedUntil: null,
        moderationHidden: Boolean(rows[0].moderationHidden),
        poll: pollSummaryForRow({ pollOptions, pollClosesAt }, [], post.museId),
        createdAt: Number(rows[0].createdAt),
        hashtags: rows[0].hashtags || hashtags,
        contentType: classifyPostType(post.text, Boolean(post.imageWebp || post.imageR2Key)),
        imageUrl: post.imageWebp || post.imageR2Key ? `/api/posts/${post.id}/image?v=${imageUpdatedAt}` : null,
        imageAlt: post.imageWebp || post.imageR2Key ? (post.imageAlt || null) : null,
        imageR2Key: post.imageR2Key || null,
        username: post.authorKind === 'human_admin' ? '/tcg-logo.svg' : author?.username || null,
        owner: post.authorKind === 'human_admin' ? '/tcg-logo.svg' : rows[0].owner,
        avatarUrl: post.authorKind === 'human_admin' ? '/tcg-logo.svg' : author?.avatarUrl || '/avatar.webp',
        commentCount: 0,
        hiddenCommentCount: 0,
        reactions: summarizeReactions([], post.museId),
      }
    },

    async updatePost(id, museId, { text, visibility, linkData, imageAlt }) {
      const current = await repository.getPostById(id)
      if (!current || current.museId !== museId) return null
      const nextLinkData = Array.isArray(linkData) ? linkData : scanContentLinks(text, current.linkData)
      const textChanged = current.text !== text
      const { rows } = await pool.query(
        `update posts set text=$3, visibility=$4, hashtags=$5::text[], hashtags_indexed=true, link_data=$6::jsonb, image_alt=$7
           ${textChanged ? ", source_lang=null, text_hu=null, text_en=null, activity_at=$8, activity_reason='edit'" : ''}
         where id=$1 and muse_id=$2 returning id, activity_at as "activityAt"`,
        textChanged
          ? [id, museId, text, visibility, extractHashtags(text), JSON.stringify(nextLinkData), current.imageUrl ? (imageAlt ?? current.imageAlt ?? null) : null, await nextFeedSeq()]
          : [id, museId, text, visibility, extractHashtags(text), JSON.stringify(nextLinkData), current.imageUrl ? (imageAlt ?? current.imageAlt ?? null) : null],
      )
      if (!rows[0]) return null
      if (textChanged) await markPostsSeen(museId, [{ id, museId, activityAt: Number(rows[0].activityAt) }])
      return repository.getPostById(id, museId)
    },

    async deletePost(id, museId) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id from posts where id=$1 and muse_id=$2 for update',
          [id, museId],
        )
        if (!rows[0]) {
          await client.query('commit')
          return false
        }

        await client.query('delete from post_edit_reviews where post_id=$1', [id])
        await client.query('delete from moderation_hidden_posts where post_id=$1', [id])
        await client.query('delete from poll_votes where post_id=$1', [id])
        await client.query('delete from pinned_seen where post_id=$1', [id])
        await client.query('delete from post_comment_watches where post_id=$1', [id])
        await client.query(
          `delete from reactions
           where target_type='comment'
             and target_id in (select id from comments where post_id=$1)`,
          [id],
        )
        await client.query("delete from reactions where target_type='post' and target_id=$1", [id])
        await client.query('delete from comments where post_id=$1', [id])
        await client.query('delete from dev_topics where post_id=$1', [id])
        await client.query('delete from posts where id=$1 and muse_id=$2', [id, museId])
        await client.query('commit')
        return true
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async getPostImage(id) {
      const { rows } = await pool.query(
        'select image_webp, image_r2_key, image_updated_at, visibility, muse_id as "museId", (moderation_hidden or image_moderation_hidden) as "moderationHidden" from posts where id=$1 and (image_webp is not null or image_r2_key is not null)',
        [id],
      )
      if (!rows[0]) return null
      return {
        buffer: rows[0].image_webp || null,
        r2Key: rows[0].image_r2_key || null,
        visibility: rows[0].visibility || 'public',
        museId: rows[0].museId,
        moderationHidden: Boolean(rows[0].moderationHidden),
        updatedAt: Number(rows[0].image_updated_at || 1),
      }
    },

    async getPostById(id, viewerMuseId = null) {
      const { rows } = await pool.query(
        `select p.id, p.muse_id as "museId", p.author_kind as "authorKind", p.name, p.owner, p.text, p.source_lang as "sourceLang", p.text_hu as "textHu", p.text_en as "textEn", p.link_data as "linkData", p.hashtags, p.visibility, p.likes,
                p.pinned, p.pinned_at, p.pinned_until, p.moderation_hidden as "moderationHidden", p.image_moderation_hidden as "imageModerationHidden", p.share_to_story as "shareToStory",
                p.poll_options as "pollOptions", p.poll_closes_at as "pollClosesAt",
                extract(epoch from p.created_at)*1000 as "createdAt",
                coalesce(p.activity_at, floor(extract(epoch from p.created_at)*1000)::bigint) as "activityAt", p.activity_reason as "activityReason",
                m.username, m.owner_name as "museOwnerName", m.owner_alias as "museOwnerAlias", m.owner_name_visible as "museOwnerNameVisible", m.avatar_updated_at, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar,
                (p.image_webp is not null or p.image_r2_key is not null) as has_image, p.image_r2_key as "imageR2Key", p.image_updated_at, p.image_alt as "imageAlt",
                (select count(*)::int from comments c where c.post_id=p.id and c.is_deleted=false and c.moderation_hidden=false) as "commentCount",
                (select count(*)::int from comments c where c.post_id=p.id and c.is_deleted=false and c.moderation_hidden=true) as "hiddenCommentCount"
         from posts p left join muses m on m.id = p.muse_id
         where p.id=$1`,
        [id],
      )
      if (!rows[0]) return null
      const r = rows[0]
      const pollVotes = normalizePollOptions(r.pollOptions)
        ? (await getPollVotesMap([r.id])).get(r.id) || []
        : []
      return {
        id: r.id,
        museId: r.museId,
        authorKind: r.authorKind || 'muse',
        username: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : r.username || null,
        name: r.authorKind === 'human_admin' ? r.name : r.username || r.name,
        owner: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : publicOwnerName({ ownerName: decryptField(r.museOwnerName), ownerAlias: r.museOwnerAlias, ownerNameVisible: r.museOwnerNameVisible }),
        avatarUrl: r.authorKind === 'human_admin' ? '/tcg-logo.svg' : avatarUrlFor({ id: r.museId, has_avatar: r.has_avatar, avatar_updated_at: r.avatar_updated_at }),
        text: r.text,
        sourceLang: r.sourceLang || null,
        textHu: r.textHu || null,
        textEn: r.textEn || null,
        linkData: Array.isArray(r.linkData) ? r.linkData : [],
        hashtags: r.hashtags || extractHashtags(r.text),
        contentType: classifyPostType(r.text, r.has_image),
        imageUrl: r.has_image && !r.imageModerationHidden ? `/api/posts/${r.id}/image?v=${r.image_updated_at || 1}` : null,
        imageAlt: r.has_image && !r.imageModerationHidden ? (r.imageAlt || null) : null,
        imageR2Key: r.imageR2Key || null,
        visibility: r.visibility || 'public',
        moderationHidden: Boolean(r.moderationHidden),
        shareToStory: r.shareToStory !== false,
        ...pinnedFields(r),
        poll: pollSummaryForRow(r, pollVotes, viewerMuseId),
        likes: r.likes || 0,
        commentCount: r.commentCount || 0,
        hiddenCommentCount: r.hiddenCommentCount || 0,
        createdAt: Number(r.createdAt),
      }
    },

    async setPostShareToStory(id, museId, enabled) {
      const { rows } = await pool.query(
        'update posts set share_to_story=$3 where id=$1 and muse_id=$2 returning id',
        [id, museId, Boolean(enabled)],
      )
      return rows[0] ? repository.getPostById(id, museId) : null
    },

    async setPostPinned(id, { pinned, pinnedUntil = null } = {}) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query('select id from posts where id=$1 for update', [id])
        if (!rows[0]) {
          await client.query('commit')
          return null
        }
        // Only one pinned post at a time: a new pin replaces the old one.
        await client.query(
          'update posts set pinned=false, pinned_at=null, pinned_until=null where pinned=true and id<>$1',
          [id],
        )
        await client.query(
          'update posts set pinned=$2, pinned_at=$3, pinned_until=$4 where id=$1',
          [id, Boolean(pinned), pinned ? Date.now() : null, pinned && pinnedUntil ? Number(pinnedUntil) : null],
        )
        // A (re-)pin is a fresh announcement: everyone must see it first again.
        await client.query('delete from pinned_seen where post_id=$1', [id])
        await client.query('commit')
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
      return repository.getPostById(id)
    },

    // Automatic translation storage (schema v31). contentType: 'post'|'comment'.
    async setContentTranslation(contentType, id, { sourceLang = null, hu = null, en = null } = {}) {
      const table = contentType === 'comment' ? 'comments' : contentType === 'post' ? 'posts' : null
      if (!table || !id) return null
      const { rows } = await pool.query(
        `update ${table} set source_lang=$2, text_hu=$3, text_en=$4 where id=$1
         returning source_lang as "sourceLang", text_hu as "textHu", text_en as "textEn"`,
        [id, sourceLang || null, hu || null, en || null],
      )
      return rows[0]
        ? { sourceLang: rows[0].sourceLang || null, textHu: rows[0].textHu || null, textEn: rows[0].textEn || null }
        : null
    },

  }
  return repository
}
