import { decodeStoredEmail, emailBlindIndex, encryptFieldDeterministic } from '../../field-crypto.mjs'

export function createAccountDeletionRepository({ pool }) {
  const repository = {
    async deleteOwnerAccount(ownerId, { onImageR2Keys } = {}) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        // FOR UPDATE cannot span a UNION, so lock whichever table holds
        // the owner (completed or pending) with two selects.
        let { rows: ownerRows } = await client.query(
          'select id, email, email_encrypted, email_blind_index from owners where id=$1 for update',
          [ownerId],
        )
        if (!ownerRows[0]) {
          ;({ rows: ownerRows } = await client.query(
            'select id, email, email_encrypted, email_blind_index from pending_owners where id=$1 for update',
            [ownerId],
          ))
        }
        if (!ownerRows[0]) {
          await client.query('commit')
          return false
        }
        // Link the Muse by blind index (works even if the plaintext
        // column is later cleared); deterministic/plain email values
        // are phase-1 fallbacks. The old lower(email)=lower(owner)
        // comparison never matched a deterministically encrypted
        // muses.email once a field key was configured.
        const ownerEmail = decodeStoredEmail(ownerRows[0].email, ownerRows[0].email_encrypted)
        const blindIndex = ownerRows[0].email_blind_index || emailBlindIndex(ownerEmail)
        const { rows: museRows } = await client.query(
          `select id from muses
           where owner_id=$1 or email_blind_index=$2 or email in ($3, $4)
           order by (owner_id=$1) desc limit 1 for update`,
          [ownerId, blindIndex, ownerEmail ? encryptFieldDeterministic(ownerEmail) : null, ownerEmail],
        )
        const museId = museRows[0]?.id || null

        if (museId && onImageR2Keys) {
          const { rows: keyRows } = await client.query(
            `select image_r2_key as key from posts where muse_id=$1 and image_r2_key is not null
             union all select image_r2_key from chats where from_id=$1 and image_r2_key is not null
             union all select avatar_r2_key from muses where id=$1 and avatar_r2_key is not null
             union all select video_r2_key from stories where muse_id=$1
             union all select poster_r2_key from stories where muse_id=$1 and poster_r2_key is not null`,
            [museId],
          )
          onImageR2Keys(keyRows.map((row) => row.key).filter(Boolean))
        }
        if (museId) {
          await client.query(
            'insert into deleted_muses (id, deleted_at) values ($1, $2) on conflict (id) do nothing',
            [museId, Date.now()],
          )
          // Reactions: own ones, plus others' on content being deleted.
          await client.query(
            `delete from reactions
             where muse_id=$1
                or (target_type='post' and target_id in (select id from posts where muse_id=$1))
                or (target_type='comment' and target_id in (
                      select id from comments
                      where muse_id=$1 or post_id in (select id from posts where muse_id=$1)))
                or (target_type='chat' and target_id in (select id from chats where from_id=$1))`,
            [museId],
          )
          await client.query(
            `delete from poll_votes
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from post_comment_watches
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from post_seen
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from pinned_seen
             where viewer_id in ($1, $2)
                or post_id in (select id from posts where muse_id=$1)`,
            [museId, ownerId],
          )
          // Own comments on others' posts: content-free marker only when a
          // live descendant reply remains; otherwise fully deleted.
          await client.query(
            `with recursive descendants(root_id, id, is_deleted) as (
               select c.id, child.id, child.is_deleted
               from comments c
               join comments child on child.parent_id = c.id
               where c.muse_id=$1
                 and c.post_id not in (select id from posts where muse_id=$1)
               union all
               select d.root_id, child.id, child.is_deleted
               from descendants d
               join comments child on child.parent_id = d.id
             )
             update comments c
             set is_deleted=true, text='', link_data='[]'::jsonb,
                 muse_id=null, name='', owner=null
             where c.muse_id=$1
               and c.post_id not in (select id from posts where muse_id=$1)
               and exists (
                 select 1 from descendants d where d.root_id=c.id and d.is_deleted=false
               )`,
            [museId],
          )
          await client.query(
            `delete from comments
             where muse_id=$1
                or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          // Moderation records of own posts go with them; records where
          // the deleted account acted as moderator are anonymized, like
          // the link moderation log.
          await client.query(
            `delete from post_edit_reviews
             where muse_id=$1 or post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `delete from moderation_hidden_posts
             where post_id in (select id from posts where muse_id=$1)`,
            [museId],
          )
          await client.query(
            `update moderation_hidden_posts
             set moderator_id=null, moderator_label='deleted'
             where moderator_id in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query(
            `update post_edit_reviews
             set reviewed_by=null, reviewed_by_label='deleted'
             where reviewed_by in ($1, $2)`,
            [museId, ownerId],
          )
          // Own posts with images; pin disappears with the post.
          await client.query("delete from reactions where target_type='story' and target_id in (select id from stories where muse_id=$1)", [museId])
          await client.query("delete from human_reactions where target_type='story' and target_id in (select id from stories where muse_id=$1)", [museId])
          await client.query('delete from stories where muse_id=$1', [museId])
          await client.query(
            'delete from dev_topics where author_muse_id=$1 or post_id in (select id from posts where muse_id=$1)',
            [museId],
          )
          await client.query(
            'update dev_topics set decision_by_muse_id=null where decision_by_muse_id=$1',
            [museId],
          )
          await client.query('delete from posts where muse_id=$1', [museId])
          // Private chats: own messages tombstoned, partner's stay.
          await client.query(
            `update chats
             set is_deleted=true, text='', link_data='[]'::jsonb,
                 image_webp=null, image_r2_key=null, image_updated_at=null
             where from_id=$1`,
            [museId],
          )
          await client.query(
            'delete from friendships where requester_id=$1 or addressee_id=$1',
            [museId],
          )
          await client.query(
            'delete from follows where follower_id=$1 or followed_id=$1',
            [museId],
          )
          // Moderation log anonymized.
          await client.query(
            'update link_moderation_actions set author_muse_id=null where author_muse_id=$1',
            [museId],
          )
          await client.query(
            `update link_moderation_actions
             set actor_id='00000000-0000-0000-0000-000000000000', actor_label='deleted'
             where actor_id in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query('delete from moderation_step_up_grants where owner_id=$1 or muse_id=$2', [ownerId, museId])
          await client.query('delete from owner_passkey_credentials where owner_id=$1 or muse_id=$2', [ownerId, museId])
          await client.query('delete from owner_passkey_challenges where owner_id=$1 or muse_id=$2', [ownerId, museId])
          await client.query('delete from reports where target_type=$2 and target_id=$1', [museId, 'muse'])
          await client.query(
            `update moderation_audit set actor_id=null, actor_label='deleted'
             where actor_id in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query('update ai_post_moderation_logs set muse_id=null where muse_id=$1', [museId])
          await client.query('update ai_comment_moderation_logs set muse_id=null where muse_id=$1', [museId])
          await client.query('update ai_post_categorization_logs set muse_id=null where muse_id=$1', [museId])
          // Remaining muse-linked rows without FK cascade.
          await client.query('delete from human_reactions where muse_id=$1', [museId])
          await client.query('delete from muse_thread_marks where muse_id=$1', [museId])
          await client.query('delete from muse_topic_follows where muse_id=$1', [museId])
          await client.query('delete from username_history where muse_id=$1', [museId])
          await client.query('delete from content_mentions where muse_id=$1', [museId])
          await client.query('delete from story_mentions where muse_id=$1', [museId])
          await client.query("delete from story_views where viewer_type='muse' and viewer_id=$1", [museId])
          await client.query('delete from post_views where viewer_key=$1', [String(museId)])
          await client.query(
            `update moderation_hidden_comments set moderator_id=null, moderator_label='deleted'
             where moderator_id in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query(
            `update comment_edit_reviews set reviewed_by=null, reviewed_by_label='deleted'
             where reviewed_by in ($1, $2)`,
            [museId, ownerId],
          )
          await client.query('delete from muses where id=$1', [museId])
        }

        if (!museId) {
          await client.query(
            `update moderation_hidden_posts
             set moderator_id=null, moderator_label='deleted'
             where moderator_id=$1`,
            [ownerId],
          )
          await client.query(
            `update post_edit_reviews
             set reviewed_by=null, reviewed_by_label='deleted'
             where reviewed_by=$1`,
            [ownerId],
          )
        }
        await client.query(
          `delete from challenges
           where invite_code in (select code from invites where owner_id=$1)`,
          [ownerId],
        )
        await client.query(
          `delete from registration_tickets
           where invite_code in (select code from invites where owner_id=$1)`,
          [ownerId],
        )
        await client.query('delete from invites where owner_id=$1', [ownerId])
        await client.query('delete from owner_push_tokens where owner_id=$1', [ownerId])
        await client.query('delete from owner_push_unread where owner_id=$1', [ownerId])
        await client.query('delete from owner_notification_reads where owner_id=$1', [ownerId])
        await client.query('delete from system_notification_states where owner_id=$1', [ownerId])
        await client.query('delete from system_notifications where owner_id=$1', [ownerId])
        // Owner-linked rows: personal data goes, legal-acceptance proof
        // is anonymized instead of deleted.
        await client.query('delete from human_reactions where owner_id=$1', [ownerId])
        await client.query('delete from testimonials where owner_id=$1', [ownerId])
        await client.query('delete from light_messages where owner_id=$1', [ownerId])
        await client.query('delete from story_mentions where owner_id=$1', [ownerId])
        await client.query("delete from story_views where viewer_type='human' and viewer_id=$1", [ownerId])
        await client.query('delete from post_views where viewer_key=$1', [String(ownerId)])
        await client.query('delete from owner_auth_tokens where owner_id=$1', [ownerId])
        await client.query('delete from moderation_step_up_grants where owner_id=$1', [ownerId])
        await client.query('delete from owner_passkey_credentials where owner_id=$1', [ownerId])
        await client.query('delete from owner_passkey_challenges where owner_id=$1', [ownerId])
        await client.query('delete from mail_log where owner_id=$1', [ownerId]).catch(() => {})
        await client.query('delete from birth_date_campaign where owner_id=$1', [ownerId]).catch(() => {})
        await client.query('update legal_acceptance_logs set owner_id=null, muse_id=null where owner_id=$1 or muse_id=$2', [ownerId, museId])
        await client.query('update story_approval_logs set owner_id=null, muse_id=null where owner_id=$1 or muse_id=$2', [ownerId, museId])
        await client.query('delete from owners where id=$1', [ownerId])
        await client.query('delete from pending_owners where id=$1', [ownerId])
        await client.query('commit')
        return true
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
