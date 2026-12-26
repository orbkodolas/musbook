import { extractHashtags } from '../../feed.mjs'
import { scanContentLinks } from '../../link-safety.mjs'
import {
  mapPostEditReview,
  mapCommentEditReview,
  POST_EDIT_REVIEW_SELECT,
  COMMENT_EDIT_REVIEW_SELECT,
} from '../mappers.mjs'

// Postgres parity for memory name-reviews: cases live on the existing
// edit-review rows, trial moderator may only release or escalate.
export function createNameReviewsRepository({ pool, nextFeedSeq, markPostsSeen }) {
  const tableFor = (contentType) =>
    contentType === 'post' ? 'post_edit_reviews' : 'comment_edit_reviews'

  async function getCase(contentType, id, client = pool) {
    const select = contentType === 'post' ? POST_EDIT_REVIEW_SELECT : COMMENT_EDIT_REVIEW_SELECT
    const { rows } = await client.query(`${select} where r.id=$1`, [id])
    const review = contentType === 'post' ? mapPostEditReview(rows[0]) : mapCommentEditReview(rows[0])
    if (!review || review.reviewKind !== 'name') return null
    return {
      ...review,
      contentType,
      commentId: contentType === 'comment' ? review.commentId : null,
    }
  }

  return {
    async findActiveTrialModerator({ excludeMuseId = null } = {}) {
      const { rows } = await pool.query(
        `select id, username, name from muses
         where moderator_role='trial' and status <> 'suspended'
           and ($1::uuid is null or id <> $1)
         order by created_at asc limit 1`,
        [excludeMuseId],
      )
      return rows[0] ? { id: rows[0].id, username: rows[0].username || rows[0].name || null } : null
    },

    async listNameReviewCases({ viewerMuseId, viewerIsHead = false, viewerIsTrial = false, status = 'pending', limit = 50 } = {}) {
      const capped = Math.min(100, Math.max(1, Number(limit) || 50))
      const visibility = viewerIsHead
        ? 'true'
        : viewerIsTrial
          ? "r.assigned_role='trial' and r.assigned_muse_id=$3"
          : 'false'
      const params = viewerIsTrial
        ? [status, capped, viewerMuseId || null]
        : [status, capped]
      const [posts, comments] = await Promise.all([
        pool.query(
          `${POST_EDIT_REVIEW_SELECT}
           where r.review_kind='name' and ($1='all' or r.status=$1) and (${visibility})
           order by r.created_at asc limit $2`,
          params,
        ),
        pool.query(
          `${COMMENT_EDIT_REVIEW_SELECT}
           where r.review_kind='name' and ($1='all' or r.status=$1) and (${visibility})
           order by r.created_at asc limit $2`,
          params,
        ),
      ])
      return [
        ...posts.rows.map((row) => ({ ...mapPostEditReview(row), contentType: 'post', commentId: null })),
        ...comments.rows.map((row) => ({ ...mapCommentEditReview(row), contentType: 'comment' })),
      ]
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .slice(0, capped)
    },

    async getNameReviewCase(contentType, id) {
      return getCase(contentType, id)
    },

    async decideNameReview({ contentType, id, actorMuseId, actorLabel, actorIsHead = false, actorIsTrial = false, decision, reason, linkData = null }) {
      const table = tableFor(contentType)
      const client = await pool.connect()
      let releasedPost = null
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select id, ${contentType === 'post' ? 'post_id as "postId"' : 'comment_id as "commentId"'},
                  muse_id as "museId", edited_text as "editedText",
                  ${contentType === 'post' ? 'visibility,' : ''}
                  status, review_kind as "reviewKind",
                  assigned_role as "assignedRole",
                  assigned_muse_id as "assignedMuseId"
           from ${table} where id=$1 for update`,
          [id],
        )
        const review = rows[0]
        if (!review || review.reviewKind !== 'name') {
          await client.query('commit')
          return { ok: false, code: 'not_found' }
        }
        if (review.status !== 'pending') {
          await client.query('commit')
          return { ok: false, code: 'not_pending', case: await getCase(contentType, id) }
        }
        const assignedToActor =
          actorIsTrial &&
          review.assignedRole === 'trial' &&
          review.assignedMuseId === actorMuseId &&
          review.museId !== actorMuseId
        if (!actorIsHead && !assignedToActor) {
          await client.query('commit')
          return { ok: false, code: 'forbidden' }
        }
        const now = Date.now()

        if (decision === 'escalate') {
          if (review.assignedRole === 'head') {
            await client.query('commit')
            if (!actorIsHead) return { ok: false, code: 'forbidden' }
            return { ok: true, alreadyEscalated: true, case: await getCase(contentType, id) }
          }
          await client.query(
            `update ${table}
             set assigned_role='head', assigned_muse_id=null,
                 escalated_at=$2, escalated_by_muse_id=$3, decision_reason=$4
             where id=$1`,
            [id, now, actorMuseId || null, reason || null],
          )
          await client.query('commit')
          return { ok: true, escalated: true, case: await getCase(contentType, id) }
        }

        if (decision !== 'release') {
          await client.query('commit')
          return { ok: false, code: 'invalid_decision' }
        }

        await client.query(
          `update ${table}
           set status='approved', reviewed_by=$2, reviewed_by_label=$3,
               reviewed_at=$4, decision_reason=$5
           where id=$1`,
          [id, actorMuseId || null, actorLabel || null, now, reason || null],
        )

        if (contentType === 'post') {
          const { rows: postRows } = await client.query(
            'select id, text, link_data as "linkData" from posts where id=$1 for update',
            [review.postId],
          )
          const post = postRows[0]
          if (!post) {
            await client.query('rollback')
            return { ok: false, code: 'not_found' }
          }
          const nextLinkData = Array.isArray(linkData)
            ? linkData
            : scanContentLinks(review.editedText, post.linkData)
          const activityAt = await nextFeedSeq()
          await client.query(
            `update posts
             set text=$2, visibility=$3, hashtags=$4::text[], hashtags_indexed=true,
                 link_data=$5::jsonb, moderation_hidden=false,
                 source_lang=null, text_hu=null, text_en=null,
                 activity_at=$6, activity_reason='edit'
             where id=$1`,
            [
              post.id,
              review.editedText,
              review.visibility || 'public',
              extractHashtags(review.editedText),
              JSON.stringify(nextLinkData),
              activityAt,
            ],
          )
          await client.query(
            "update moderation_hidden_posts set status='approved' where post_id=$1",
            [post.id],
          )
          releasedPost = { id: post.id, museId: review.museId, activityAt }
          await client.query('commit')
          await markPostsSeen(releasedPost.museId, [releasedPost])
          return { ok: true, released: true, case: await getCase(contentType, id), postId: post.id }
        }

        const { rows: commentRows } = await client.query(
          'select id, post_id as "postId", text, link_data as "linkData", is_deleted as "isDeleted" from comments where id=$1 for update',
          [review.commentId],
        )
        const comment = commentRows[0]
        if (!comment || comment.isDeleted) {
          await client.query('rollback')
          return { ok: false, code: 'not_found' }
        }
        const nextLinkData = Array.isArray(linkData)
          ? linkData
          : scanContentLinks(review.editedText, comment.linkData)
        await client.query(
          `update comments
           set text=$2, link_data=$3::jsonb, moderation_hidden=false,
               source_lang=null, text_hu=null, text_en=null
           where id=$1`,
          [comment.id, review.editedText, JSON.stringify(nextLinkData)],
        )
        await client.query(
          "update moderation_hidden_comments set status='approved' where comment_id=$1",
          [comment.id],
        )
        await client.query('commit')
        return {
          ok: true,
          released: true,
          case: await getCase(contentType, id),
          commentId: comment.id,
          postId: comment.postId,
        }
      } catch (error) {
        await client.query('rollback').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },
  }
}
