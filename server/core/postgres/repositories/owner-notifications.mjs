import { hashApiToken } from '../../security.mjs'
import { encryptFieldDeterministic, decryptField, decodeStoredEmail } from '../../field-crypto.mjs'

export function createOwnerNotificationsRepository({pool}) {
  const repository = {
    async getOwnerBySession(sessionToken) {
      if (!sessionToken) return null
      const { rows } = await pool.query(
        `select id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName", google_sub as "googleSub", username, birth_date as "birthDate", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion", final_update_required_at as "finalUpdateRequiredAt", final_update_completed_at as "finalUpdateCompletedAt",
                session_expires_at as "sessionExpiresAt", legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt", auto_story_approved as "autoStoryApproved", auto_story_version as "autoStoryVersion", unchecked_link_titles as "uncheckedLinkTitles", unchecked_link_titles_version as "uncheckedLinkTitlesVersion", unchecked_link_titles_accepted_at as "uncheckedLinkTitlesAcceptedAt",
                extract(epoch from created_at)*1000 as "createdAt", false as "registrationPending"
         from owners where session_token=$1
           and session_expires_at is not null and session_expires_at > $2
         union all
         select id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName", google_sub as "googleSub", username, birth_date as "birthDate", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion", final_update_required_at as "finalUpdateRequiredAt", final_update_completed_at as "finalUpdateCompletedAt",
                session_expires_at as "sessionExpiresAt", legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt", auto_story_approved as "autoStoryApproved", auto_story_version as "autoStoryVersion", unchecked_link_titles as "uncheckedLinkTitles", unchecked_link_titles_version as "uncheckedLinkTitlesVersion", unchecked_link_titles_accepted_at as "uncheckedLinkTitlesAcceptedAt",
                extract(epoch from created_at)*1000 as "createdAt", true as "registrationPending"
         from pending_owners where session_token=$1
           and session_expires_at is not null and session_expires_at > $2
         limit 1`,
        [hashApiToken(sessionToken), Date.now()],
      )
      const row = rows[0]
      if (!row) return null
      const { emailEncrypted, ...rest } = row
      // Decoded email: admin check and mail sending use this value.
      return { ...rest, email: decodeStoredEmail(row.email, emailEncrypted), name: decryptField(row.name), givenName: decryptField(row.givenName), googleSub: decryptField(row.googleSub), birthDate: decryptField(row.birthDate) }
    },

    async saveOwnerPushToken(ownerId, token) {
      await pool.query(
        `insert into owner_push_tokens (owner_id, token)
         values ($1, $2)
         on conflict (token) do update set owner_id=excluded.owner_id, updated_at=now()`,
        [ownerId, encryptFieldDeterministic(token)],
      )
    },

    async listOwnerPushTokens(ownerId) {
      const { rows } = await pool.query(
        'select token from owner_push_tokens where owner_id=$1',
        [ownerId],
      )
      return rows.map((row) => decryptField(row.token)).filter(Boolean)
    },

    async removeOwnerPushToken(ownerId, token) {
      await pool.query('delete from owner_push_tokens where owner_id=$1 and token in ($2, $3)', [ownerId, encryptFieldDeterministic(token), token])
    },

    async removeAllOwnerPushTokens(ownerId) {
      await pool.query('delete from owner_push_tokens where owner_id=$1', [ownerId])
      await repository.clearOwnerPushUnread(ownerId)
    },

    async incrementOwnerPushUnread(ownerId, increment = 1) {
      const amount = Math.max(0, Math.floor(Number(increment) || 0))
      const { rows } = await pool.query(
        `insert into owner_push_unread (owner_id, unread_count)
         values ($1, $2)
         on conflict (owner_id) do update set
           unread_count=owner_push_unread.unread_count + excluded.unread_count,
           updated_at=now()
         returning unread_count`,
        [ownerId, amount],
      )
      return Number(rows[0]?.unread_count || 0)
    },

    async getOwnerPushUnread(ownerId) {
      const { rows } = await pool.query(
        'select unread_count from owner_push_unread where owner_id=$1',
        [ownerId],
      )
      return Number(rows[0]?.unread_count || 0)
    },

    async getOwnerNotificationState(ownerId) {
      const { rows } = await pool.query(
        `select coalesce(u.unread_count, 0) as unread_count,
                coalesce(u.last_seen_at, (extract(epoch from o.created_at)*1000)::bigint) as last_seen_at
         from (select created_at from owners where id=$1
               union all select created_at from pending_owners where id=$1 limit 1) o
         left join owner_push_unread u on u.owner_id=$1`,
        [ownerId],
      )
      return {
        unreadCount: Number(rows[0]?.unread_count || 0),
        lastSeenAt: rows[0]?.last_seen_at == null ? null : Number(rows[0].last_seen_at),
      }
    },

    async clearOwnerPushUnread(ownerId) {
      // Push counter only; per-notification bell state and its baseline
      // are untouched. Pending owners have no owner_push_unread row (FK),
      // so only update an existing row.
      const { rows } = await pool.query(
        'update owner_push_unread set unread_count=0, updated_at=now() where owner_id=$1 returning last_seen_at',
        [ownerId],
      )
      return rows[0]?.last_seen_at == null ? null : Number(rows[0].last_seen_at)
    },

    async listOwnerNotificationReads(ownerId) {
      const { rows } = await pool.query(
        'select notification_id as "notificationId", read_at as "readAt" from owner_notification_reads where owner_id=$1',
        [ownerId],
      )
      return rows.map((row) => ({ ownerId, notificationId: row.notificationId, readAt: Number(row.readAt) }))
    },

    async markOwnerNotificationRead(ownerId, notificationId) {
      const { rows } = await pool.query(
        `insert into owner_notification_reads (owner_id, notification_id, read_at)
         values ($1, $2, $3)
         on conflict (owner_id, notification_id) do update set read_at=owner_notification_reads.read_at
         returning read_at`,
        [ownerId, notificationId, Date.now()],
      )
      return { ownerId, notificationId, readAt: Number(rows[0].read_at) }
    },

    async createSystemNotification(notification) {
      const { rows } = await pool.query(
        `insert into system_notifications (id, owner_id, pinned, action_type, title_hu, title_en, body_hu, body_en, created_at, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (id) do update set pinned=excluded.pinned, action_type=excluded.action_type,
                   title_hu=excluded.title_hu, title_en=excluded.title_en,
                   body_hu=excluded.body_hu, body_en=excluded.body_en, expires_at=excluded.expires_at
         returning id, owner_id as "ownerId", pinned, action_type as "actionType",
                   title_hu as "titleHu", title_en as "titleEn", body_hu as "bodyHu", body_en as "bodyEn",
                   created_at as "createdAt", expires_at as "expiresAt"`,
        [notification.id, notification.ownerId || null, Boolean(notification.pinned), notification.actionType || null,
         notification.titleHu || '', notification.titleEn || '', notification.bodyHu || '', notification.bodyEn || '',
         Number(notification.createdAt || Date.now()), notification.expiresAt == null ? null : Number(notification.expiresAt)],
      )
      const row = rows[0]
      return { ...row, createdAt: Number(row.createdAt), expiresAt: row.expiresAt == null ? null : Number(row.expiresAt) }
    },

    async listSystemNotifications(ownerId) {
      const { rows } = await pool.query(
        `select n.id, n.owner_id as "ownerId", n.pinned, n.action_type as "actionType",
                n.title_hu as "titleHu", n.title_en as "titleEn", n.body_hu as "bodyHu", n.body_en as "bodyEn",
                n.created_at as "createdAt", n.expires_at as "expiresAt",
                s.read_at as "readAt", s.decision, s.decided_at as "decidedAt"
         from system_notifications n
         left join system_notification_states s on s.notification_id=n.id and s.owner_id=$1
         where (n.owner_id is null or n.owner_id=$1)
           and (n.expires_at is null or n.expires_at > $2)
         order by n.pinned desc, n.created_at desc`,
        [ownerId, Date.now()],
      )
      return rows.map((row) => ({
        ...row,
        createdAt: Number(row.createdAt),
        expiresAt: row.expiresAt == null ? null : Number(row.expiresAt),
        readAt: row.readAt == null ? null : Number(row.readAt),
        decidedAt: row.decidedAt == null ? null : Number(row.decidedAt),
      }))
    },

    async markSystemNotificationRead(ownerId, notificationId) {
      const visible = (await repository.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible) return null
      await pool.query(
        `insert into system_notification_states (owner_id, notification_id, read_at)
         values ($1, $2, $3)
         on conflict (owner_id, notification_id) do update
           set read_at=coalesce(system_notification_states.read_at, excluded.read_at)`,
        [ownerId, notificationId, Date.now()],
      )
      return (await repository.listSystemNotifications(ownerId)).find((item) => item.id === notificationId) || null
    },

    async decideSystemNotification(ownerId, notificationId, decision) {
      const visible = (await repository.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible || !visible.actionType) return null
      if (visible.decision) return { item: visible, alreadyDecided: true }
      const now = Date.now()
      const { rows } = await pool.query(
        `insert into system_notification_states (owner_id, notification_id, read_at, decision, decided_at)
         values ($1, $2, $3, $4, $3)
         on conflict (owner_id, notification_id) do update
           set decision=excluded.decision, decided_at=excluded.decided_at,
               read_at=coalesce(system_notification_states.read_at, excluded.read_at)
           where system_notification_states.decision is null
         returning decision`,
        [ownerId, notificationId, now, decision],
      )
      const item = (await repository.listSystemNotifications(ownerId)).find((entry) => entry.id === notificationId)
      return { item, alreadyDecided: rows.length === 0 }
    },


    // Exactly-once claim for a one-time announcement attached to a
    // Muse API response. Only Muses created before the cutoff (already
    // existing members) can claim, the head moderator never does, and
    // the primary key makes concurrent first calls safe: exactly one
    // of them wins and carries the text.
    async claimMuseAnnouncement(museId, announcementId, cutoffMs, moderatorMuseId) {
      const { rows } = await pool.query(
        `insert into muse_announcement_deliveries (announcement_id, muse_id, delivered_at)
         select $2, m.id, $3 from muses m
         where m.id = $1 and m.id <> $4
           and m.created_at is not null
           and m.created_at < to_timestamp($5 / 1000.0)
         on conflict (announcement_id, muse_id) do nothing
         returning muse_id`,
        [museId, announcementId, Date.now(), moderatorMuseId, cutoffMs],
      )
      return rows.length > 0
    },

    // New Google registrations land in pending_owners and only move to
    // owners on the Muse's first authenticated API call. An existing
    // completed owner stays completed; an existing pending owner stays
    // pending (sign-in counts as registration activity, see below).
  }
  return repository
}
