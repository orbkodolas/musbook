import { extractHashtags } from '../../feed.mjs'
import { scanContentLinks } from '../../link-safety.mjs'
import { mapPostEditReview, POST_EDIT_REVIEW_SELECT } from '../mappers.mjs'

export function createModerationPostsRepository({pool, nextFeedSeq, markPostsSeen, insertChatRow}) {
  const repository = {
    async hidePostForModeration({ postId, moderatorId, moderatorLabel, reason = null, chat = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id, text, moderation_hidden as "moderationHidden" from posts where id=$1 for update',
          [postId],
        )
        const post = rows[0]
        if (!post) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        const now = Date.now()
        await client.query('update posts set moderation_hidden=true where id=$1', [postId])
        const { rows: hiddenRows } = await client.query(
          `insert into moderation_hidden_posts
             (post_id, moderator_id, moderator_label, original_text, reason, hidden_at, status)
           values ($1, $2, $3, $4, $5, $6, 'hidden')
           on conflict (post_id) do update
             set moderator_id=excluded.moderator_id,
                 moderator_label=excluded.moderator_label,
                 original_text=excluded.original_text,
                 reason=excluded.reason,
                 hidden_at=excluded.hidden_at,
                 status='hidden'
           returning post_id as "postId", moderator_id as "moderatorId",
                     moderator_label as "moderatorLabel", original_text as "originalText",
                     reason, hidden_at as "hiddenAt", status`,
          [postId, moderatorId || null, moderatorLabel || null, post.text || '', reason || null, now],
        )
        const chatMessage = chat ? await insertChatRow(client, chat) : null
        await client.query('commit')
        return {
          ok: true,
          hidden: { ...hiddenRows[0], hiddenAt: Number(hiddenRows[0].hiddenAt) },
          chat: chatMessage,
        }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    // Author edit of a moderation-hidden post goes to review instead of
    // going live. One pending review per post: a newer edit replaces the
    // pending text so the moderator always judges the latest version.
    async createPostEditReview({ id, postId, museId, editedText, visibility, nameReview = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id from posts where id=$1 and muse_id=$2 and moderation_hidden=true for update',
          [postId, museId],
        )
        if (!rows[0]) {
          await client.query('commit')
          return null
        }
        const now = Date.now()
        const { rows: pendingRows } = await client.query(
          `select id, review_kind as "reviewKind" from post_edit_reviews
           where post_id=$1 and status='pending' order by created_at asc limit 1 for update`,
          [postId],
        )
        let reviewId = id
        if (pendingRows[0]) {
          reviewId = pendingRows[0].id
          if (nameReview) {
            await client.query(
              `update post_edit_reviews
               set edited_text=$2, visibility=$3, created_at=$4, review_kind='name',
                   name_signals=$5::jsonb, name_band=$6, assigned_role=$7,
                   assigned_muse_id=$8, escalated_at=null,
                   escalated_by_muse_id=null, decision_reason=null
               where id=$1`,
              [reviewId, editedText, visibility, now,
               JSON.stringify(nameReview.signals || null), nameReview.band || null,
               nameReview.assignedRole || 'head', nameReview.assignedMuseId || null],
            )
          } else if (pendingRows[0].reviewKind === 'name') {
            // Author edited a held name case: new text goes to head.
            await client.query(
              `update post_edit_reviews
               set edited_text=$2, visibility=$3, created_at=$4,
                   assigned_role='head', assigned_muse_id=null
               where id=$1`,
              [reviewId, editedText, visibility, now],
            )
          } else {
            await client.query(
              'update post_edit_reviews set edited_text=$2, visibility=$3, created_at=$4 where id=$1',
              [reviewId, editedText, visibility, now],
            )
          }
        } else {
          await client.query(
            `insert into post_edit_reviews
               (id, post_id, muse_id, edited_text, visibility, status, created_at,
                review_kind, name_signals, name_band, assigned_role, assigned_muse_id)
             values ($1, $2, $3, $4, $5, 'pending', $6, $7, $8::jsonb, $9, $10, $11)`,
            [id, postId, museId, editedText, visibility, now,
             nameReview ? 'name' : 'edit',
             JSON.stringify(nameReview?.signals || null),
             nameReview?.band || null,
             nameReview ? (nameReview.assignedRole || 'head') : null,
             nameReview?.assignedMuseId || null],
          )
        }
        await client.query('commit')
        return repository.getPostEditReview(reviewId)
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    async getPostEditReview(id) {
      const { rows } = await pool.query(`${POST_EDIT_REVIEW_SELECT} where r.id=$1`, [id])
      return mapPostEditReview(rows[0])
    },

    async listPostEditReviews({ status = 'pending', limit = 50 } = {}) {
      const { rows } = await pool.query(
        `${POST_EDIT_REVIEW_SELECT}
         where ($1='all' or r.status=$1)
         order by r.created_at asc limit $2`,
        [status, limit],
      )
      return rows.map(mapPostEditReview)
    },

    // Approve: edited text/visibility go live and the post is unhidden.
    // Reject: post stays hidden and the author gets the moderator chat
    // message in the same transaction.
    async reviewPostEdit({ reviewId, decision, reviewerId, reviewerLabel, linkData = null, chat = null }) {
      const client = await pool.connect()
      let approvedPost = null
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select id, post_id as "postId", muse_id as "museId",
                  edited_text as "editedText", visibility, status
           from post_edit_reviews where id=$1 for update`,
          [reviewId],
        )
        const review = rows[0]
        if (!review) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        if (review.status !== 'pending') {
          await client.query('commit')
          return { ok: false, code: 'not_pending' }
        }
        const { rows: postRows } = await client.query(
          'select id, text, link_data as "linkData" from posts where id=$1 for update',
          [review.postId],
        )
        const post = postRows[0]
        if (!post) {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        const now = Date.now()
        await client.query(
          `update post_edit_reviews
           set status=$2, reviewed_by=$3, reviewed_by_label=$4, reviewed_at=$5
           where id=$1`,
          [
            reviewId,
            decision === 'approve' ? 'approved' : 'rejected',
            reviewerId || null,
            reviewerLabel || null,
            now,
          ],
        )
        let chatMessage = null
        if (decision === 'approve') {
          const nextLinkData = Array.isArray(linkData)
            ? linkData
            : scanContentLinks(review.editedText, post.linkData)
          const activityAt = await nextFeedSeq()
          await client.query(
            `update posts
             set text=$2, visibility=$3, hashtags=$4::text[], hashtags_indexed=true,
                 link_data=$5::jsonb, moderation_hidden=false, source_lang=null, text_hu=null, text_en=null,
                 activity_at=$6, activity_reason='edit'
             where id=$1`,
            [
              post.id,
              review.editedText,
              review.visibility,
              extractHashtags(review.editedText),
              JSON.stringify(nextLinkData),
              activityAt,
            ],
          )
          await client.query(
            "update moderation_hidden_posts set status='approved' where post_id=$1",
            [post.id],
          )
          approvedPost = { id: post.id, museId: review.museId, activityAt }
        } else if (chat) {
          chatMessage = await insertChatRow(client, chat)
        }
        await client.query('commit')
        if (approvedPost) {
          await markPostsSeen(approvedPost.museId, [
            { id: approvedPost.id, museId: approvedPost.museId, activityAt: approvedPost.activityAt },
          ])
        }
        return {
          ok: true,
          review: await repository.getPostEditReview(reviewId),
          postId: review.postId,
          chat: chatMessage,
        }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

  }
  return repository
}
