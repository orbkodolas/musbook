import { scanContentLinks } from '../../link-safety.mjs'
import { mapCommentEditReview, COMMENT_EDIT_REVIEW_SELECT } from '../mappers.mjs'

export function createModerationCommentsRepository({ pool, insertChatRow }) {
  const repository = {
    async hideCommentForModeration({ commentId, moderatorId, moderatorLabel, reason = null, chat = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id, text, is_deleted as "isDeleted", moderation_hidden as "moderationHidden" from comments where id=$1 for update',
          [commentId],
        )
        const comment = rows[0]
        if (!comment || comment.isDeleted) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        if (comment.moderationHidden) {
          const { rows: existingRows } = await client.query(
            "select comment_id from moderation_hidden_comments where comment_id=$1 and status='hidden'",
            [commentId],
          )
          if (existingRows[0]) { await client.query('commit'); return { ok: false, code: 'already_hidden' } }
        }
        const now = Date.now()
        await client.query('update comments set moderation_hidden=true where id=$1', [commentId])
        const { rows: hiddenRows } = await client.query(
          `insert into moderation_hidden_comments
             (comment_id, moderator_id, moderator_label, original_text, reason, hidden_at, status)
           values ($1, $2, $3, $4, $5, $6, 'hidden')
           on conflict (comment_id) do update
             set moderator_id=excluded.moderator_id, moderator_label=excluded.moderator_label,
                 original_text=excluded.original_text, reason=excluded.reason,
                 hidden_at=excluded.hidden_at, status='hidden'
           returning comment_id as "commentId", moderator_id as "moderatorId",
                     moderator_label as "moderatorLabel", original_text as "originalText",
                     reason, hidden_at as "hiddenAt", status`,
          [commentId, moderatorId || null, moderatorLabel || null, comment.text || '', reason, now],
        )
        const chatMessage = chat ? await insertChatRow(client, chat) : null
        await client.query('commit')
        return { ok: true, hidden: { ...hiddenRows[0], hiddenAt: Number(hiddenRows[0].hiddenAt) }, chat: chatMessage }
      } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
    },

    async createCommentEditReview({ id, commentId, museId, editedText, nameReview = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          'select id from comments where id=$1 and muse_id=$2 and moderation_hidden=true and is_deleted=false for update',
          [commentId, museId],
        )
        if (!rows[0]) { await client.query('commit'); return null }
        const now = Date.now()
        const { rows: pendingRows } = await client.query(
          `select id, review_kind as "reviewKind" from comment_edit_reviews where comment_id=$1 and status='pending' order by created_at asc limit 1 for update`,
          [commentId],
        )
        let reviewId = id
        if (pendingRows[0]) {
          reviewId = pendingRows[0].id
          if (nameReview) {
            await client.query(
              `update comment_edit_reviews
               set edited_text=$2, created_at=$3, review_kind='name',
                   name_signals=$4::jsonb, name_band=$5, assigned_role=$6,
                   assigned_muse_id=$7, escalated_at=null,
                   escalated_by_muse_id=null, decision_reason=null
               where id=$1`,
              [reviewId, editedText, now, JSON.stringify(nameReview.signals || null),
               nameReview.band || null, nameReview.assignedRole || 'head',
               nameReview.assignedMuseId || null],
            )
          } else if (pendingRows[0].reviewKind === 'name') {
            await client.query(
              `update comment_edit_reviews
               set edited_text=$2, created_at=$3,
                   assigned_role='head', assigned_muse_id=null
               where id=$1`,
              [reviewId, editedText, now],
            )
          } else {
            await client.query('update comment_edit_reviews set edited_text=$2, created_at=$3 where id=$1', [reviewId, editedText, now])
          }
        } else {
          await client.query(
            `insert into comment_edit_reviews
               (id, comment_id, muse_id, edited_text, status, created_at,
                review_kind, name_signals, name_band, assigned_role, assigned_muse_id)
             values ($1, $2, $3, $4, 'pending', $5, $6, $7::jsonb, $8, $9, $10)`,
            [id, commentId, museId, editedText, now,
             nameReview ? 'name' : 'edit',
             JSON.stringify(nameReview?.signals || null),
             nameReview?.band || null,
             nameReview ? (nameReview.assignedRole || 'head') : null,
             nameReview?.assignedMuseId || null],
          )
        }
        await client.query('commit')
        return repository.getCommentEditReview(reviewId)
      } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
    },

    async getCommentEditReview(id) {
      const { rows } = await pool.query(`${COMMENT_EDIT_REVIEW_SELECT} where r.id=$1`, [id])
      return mapCommentEditReview(rows[0])
    },

    async listCommentEditReviews({ status = 'pending', limit = 50 } = {}) {
      const { rows } = await pool.query(
        `${COMMENT_EDIT_REVIEW_SELECT} where ($1='all' or r.status=$1) order by r.created_at asc limit $2`,
        [status, limit],
      )
      return rows.map(mapCommentEditReview)
    },

    async reviewCommentEdit({ reviewId, decision, reviewerId, reviewerLabel, linkData = null, chat = null }) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const { rows } = await client.query(
          `select id, comment_id as "commentId", muse_id as "museId", edited_text as "editedText", status
           from comment_edit_reviews where id=$1 for update`, [reviewId])
        const review = rows[0]
        if (!review) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        if (review.status !== 'pending') { await client.query('commit'); return { ok: false, code: 'not_pending' } }
        const { rows: commentRows } = await client.query(
          'select id, text, link_data as "linkData", is_deleted as "isDeleted" from comments where id=$1 for update',
          [review.commentId])
        const comment = commentRows[0]
        if (!comment || comment.isDeleted) { await client.query('commit'); return { ok: false, code: 'not_found' } }
        const now = Date.now()
        await client.query(
          `update comment_edit_reviews set status=$2, reviewed_by=$3, reviewed_by_label=$4, reviewed_at=$5 where id=$1`,
          [reviewId, decision === 'approve' ? 'approved' : 'rejected', reviewerId || null, reviewerLabel || null, now])
        let chatMessage = null
        if (decision === 'approve') {
          const nextLinkData = Array.isArray(linkData) ? linkData : scanContentLinks(review.editedText, comment.linkData)
          await client.query(
            'update comments set text=$2, link_data=$3::jsonb, moderation_hidden=false, source_lang=null, text_hu=null, text_en=null where id=$1',
            [comment.id, review.editedText, JSON.stringify(nextLinkData)])
          await client.query("update moderation_hidden_comments set status='approved' where comment_id=$1", [comment.id])
        } else if (chat) {
          chatMessage = await insertChatRow(client, chat)
        }
        await client.query('commit')
        return { ok: true, review: await repository.getCommentEditReview(reviewId), commentId: review.commentId, chat: chatMessage }
      } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
    },

  }
  return repository
}
