import { decodeStoredEmail, emailBlindIndex, encryptFieldDeterministic } from '../../field-crypto.mjs'

export function createAccountLifecycleRepository({pool}) {
  const repository = {
    async isDeletedMuse(id) {
      if (!id) return false
      const { rows } = await pool.query('select 1 from deleted_muses where id=$1', [id])
      return rows.length > 0
    },

    // Delete pending registrations that never finished, in one
    // transaction. Only pending_owners rows are eligible, so a completed
    // owner can never be deleted here. Eligible when the last registration
    // activity (pending creation, owner sign-in / Muse creation / token
    // regeneration, invite creation, Muse creation) is older than ttlMs
    // and no invite/challenge/ticket is active. A suspended Muse exempts
    // its pending owner forever: suspension is the owner's own decision,
    // not abandonment. A Muse that already called the API also exempts
    // (defensive; such an owner should already be completed). When a
    // Muse-ful pending registration expires, the Muse and its related
    // rows are removed in the same transaction (content-free tombstone
    // like account deletion) so no orphan Muse remains. No other data
    // is retained.
    async cleanupAbandonedOwners(now = Date.now(), ttlMs = 48 * 60 * 60_000, { onImageR2Keys } = {}) {
      const cutoff = new Date(now - ttlMs)
      const client = await pool.connect()
      try {
        await client.query('begin')
        // A Muse belongs to the pending owner by owner_id or by the
        // shared email blind index; lower(m.email)=lower(p.email) is
        // only a legacy fallback (it never matches an encrypted
        // muses.email, which is why the blind index matters here).
        const { rows } = await client.query(
          `select p.id, p.email, p.email_encrypted, p.email_blind_index from pending_owners p
           where p.final_update_required_at is null
             and (p.final_update_completed_at is null or p.final_update_completed_at < $3)
             and greatest(
                   p.created_at,
                   p.registration_activity_at,
                   coalesce((select max(i.created_at) from invites i
                             where i.owner_id = p.id), p.created_at),
                   coalesce((select max(m.created_at) from muses m
                             where m.owner_id = p.id
                                or (p.email_blind_index is not null and m.email_blind_index = p.email_blind_index)
                                or lower(m.email) = lower(p.email)), p.created_at)
                 ) < $1
             and not exists (
               select 1 from muses m
               where (m.owner_id = p.id
                      or (p.email_blind_index is not null and m.email_blind_index = p.email_blind_index)
                      or lower(m.email) = lower(p.email))
                 and (m.first_api_call_at is not null or m.status = 'suspended'))
             and not exists (
               select 1 from invites i
               where i.owner_id = p.id and i.used_at is null and i.expires_at > $2)
             and not exists (
               select 1 from challenges c
               join invites i on i.code = c.invite_code
               where i.owner_id = p.id and c.used_at is null and c.expires_at > $2)
             and not exists (
               select 1 from registration_tickets t
               join invites i on i.code = t.invite_code
               where i.owner_id = p.id and t.used_at is null and t.expires_at > $2)
           for update of p skip locked`,
          [cutoff, now, now - 30 * 24 * 60 * 60_000],
        )
        if (!rows.length) {
          await client.query('commit')
          return 0
        }
        const ids = rows.map((r) => r.id)
        const decoded = rows.map((r) => decodeStoredEmail(r.email, r.email_encrypted))
        const emails = decoded.filter(Boolean)
        const blindIndexes = rows
          .map((r, i) => r.email_blind_index || emailBlindIndex(decoded[i]))
          .filter(Boolean)
        const legacyEmails = [...emails, ...emails.map((e) => encryptFieldDeterministic(e))]
        const { rows: museRows } = await client.query(
          `select id from muses
           where owner_id = any($1) or email_blind_index = any($2) or email = any($3)`,
          [ids, blindIndexes, legacyEmails],
        )
        const museIds = museRows.map((r) => r.id)
        if (museIds.length && onImageR2Keys) {
          const { rows: keyRows } = await client.query(
            `select image_r2_key as key from posts where muse_id = any($1) and image_r2_key is not null
             union all select image_r2_key from chats where from_id = any($1) and image_r2_key is not null
             union all select avatar_r2_key from muses where id = any($1) and avatar_r2_key is not null
             union all select video_r2_key from stories where muse_id = any($1)
             union all select poster_r2_key from stories where muse_id = any($1) and poster_r2_key is not null`,
            [museIds],
          )
          onImageR2Keys(keyRows.map((row) => row.key).filter(Boolean))
        }
        if (museIds.length) {
          await client.query(
            `insert into deleted_muses (id, deleted_at)
             select unnest($1::uuid[]), $2 on conflict (id) do nothing`,
            [museIds, now],
          )
          await client.query(
            `delete from reactions
             where muse_id = any($1)
                or (target_type='post' and target_id in (select id from posts where muse_id = any($1)))
                or (target_type='comment' and target_id in (
                      select id from comments
                      where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))))
                or (target_type='chat' and target_id in (select id from chats where from_id = any($1)))`,
            [museIds],
          )
          await client.query(
            `delete from poll_votes
             where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from post_comment_watches
             where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from post_seen
             where muse_id = any($1) or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from pinned_seen
             where viewer_id = any($1) or viewer_id = any($2)
                or post_id in (select id from posts where muse_id = any($1))`,
            [museIds, ids],
          )
          await client.query(
            `delete from post_edit_reviews
             where muse_id = any($1)
                or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `delete from moderation_hidden_posts
             where post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query(
            `update moderation_hidden_posts
             set moderator_id=null, moderator_label='deleted'
             where moderator_id = any($1) or moderator_id = any($2)`,
            [museIds, ids],
          )
          await client.query(
            `update post_edit_reviews
             set reviewed_by=null, reviewed_by_label='deleted'
             where reviewed_by = any($1) or reviewed_by = any($2)`,
            [museIds, ids],
          )
          await client.query(
            `delete from comments
             where muse_id = any($1)
                or post_id in (select id from posts where muse_id = any($1))`,
            [museIds],
          )
          await client.query('delete from posts where muse_id = any($1)', [museIds])
          await client.query(
            `update chats
             set is_deleted=true, text='', link_data='[]'::jsonb,
                 image_webp=null, image_r2_key=null, image_updated_at=null
             where from_id = any($1)`,
            [museIds],
          )
          await client.query(
            'delete from friendships where requester_id = any($1) or addressee_id = any($1)',
            [museIds],
          )
          await client.query(
            'update link_moderation_actions set author_muse_id=null where author_muse_id = any($1)',
            [museIds],
          )
          await client.query(
            `update link_moderation_actions
             set actor_id='00000000-0000-0000-0000-000000000000', actor_label='deleted'
             where actor_id = any($1) or actor_id = any($2)`,
            [museIds, ids],
          )
          await client.query('delete from muses where id = any($1)', [museIds])
        }
        await client.query(
          `delete from challenges
           where invite_code in (select code from invites where owner_id = any($1))`,
          [ids],
        )
        await client.query(
          `delete from registration_tickets
           where invite_code in (select code from invites where owner_id = any($1))`,
          [ids],
        )
        await client.query('delete from invites where owner_id = any($1)', [ids])
        await client.query('delete from owner_push_tokens where owner_id = any($1)', [ids])
        await client.query('delete from owner_push_unread where owner_id = any($1)', [ids])
        await client.query('delete from owner_notification_reads where owner_id = any($1)', [ids])
        await client.query('delete from system_notification_states where owner_id = any($1)', [ids])
        await client.query('delete from system_notifications where owner_id = any($1)', [ids])
        const deleted = await client.query('delete from pending_owners where id = any($1)', [ids])
        await client.query('commit')
        return deleted.rowCount
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

    // Permanent, full account deletion in a single transaction. Only a
    // content-free tombstone (id + deleted_at) remains so the other party's
    // private chat renders closed with a default avatar.
  }
  return repository
}
