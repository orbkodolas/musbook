import { hashApiToken } from '../../security.mjs'
import { withDecodedEmail } from '../../field-crypto.mjs'

export function createMemoryOwnerNotificationsRepository({state, save}) {
  const repository = {
    async getOwnerBySession(sessionToken) {
      if (!sessionToken) return null
      const hash = hashApiToken(sessionToken)
      const owner =
        state.owners.find((o) => o.sessionTokenHash === hash) ||
        (state.pendingOwners || []).find((o) => o.sessionTokenHash === hash) ||
        null
      if (!owner) return null
      if (!owner.sessionExpiresAt || owner.sessionExpiresAt <= Date.now()) return null
      // Decoded email for the admin check / mail sending; the blind
      // index and encrypted value stay in storage.
      return withDecodedEmail(owner)
    },

    async saveOwnerPushToken(ownerId, token) {
      const current = state.ownerPushTokens.find((item) => item.token === token)
      if (current) {
        current.ownerId = ownerId
        current.updatedAt = Date.now()
      } else {
        state.ownerPushTokens.push({ ownerId, token, createdAt: Date.now(), updatedAt: Date.now() })
      }
      save()
    },

    async listOwnerPushTokens(ownerId) {
      return state.ownerPushTokens
        .filter((item) => item.ownerId === ownerId)
        .map((item) => item.token)
    },

    async removeOwnerPushToken(ownerId, token) {
      const before = state.ownerPushTokens.length
      state.ownerPushTokens = state.ownerPushTokens.filter(
        (item) => item.ownerId !== ownerId || item.token !== token,
      )
      if (state.ownerPushTokens.length !== before) save()
    },

    async removeAllOwnerPushTokens(ownerId) {
      const before = state.ownerPushTokens.length
      const unreadBefore = state.ownerPushUnread.length
      state.ownerPushTokens = state.ownerPushTokens.filter((item) => item.ownerId !== ownerId)
      state.ownerPushUnread = state.ownerPushUnread.filter((item) => item.ownerId !== ownerId)
      if (state.ownerPushTokens.length !== before || state.ownerPushUnread.length !== unreadBefore) save()
    },

    async incrementOwnerPushUnread(ownerId, increment = 1) {
      let stateRow = state.ownerPushUnread.find((item) => item.ownerId === ownerId)
      if (!stateRow) {
        stateRow = { ownerId, count: 0 }
        state.ownerPushUnread.push(stateRow)
      }
      stateRow.count += Math.max(0, Math.floor(Number(increment) || 0))
      save()
      return stateRow.count
    },

    async getOwnerPushUnread(ownerId) {
      return state.ownerPushUnread.find((item) => item.ownerId === ownerId)?.count || 0
    },

    async getOwnerNotificationState(ownerId) {
      const stateRow = state.ownerPushUnread.find((item) => item.ownerId === ownerId)
      const owner = state.owners.find((item) => item.id === ownerId) || (state.pendingOwners || []).find((item) => item.id === ownerId)
      return {
        unreadCount: stateRow?.count || 0,
        // Existing lastSeenAt is the unread baseline. Owners without one
        // start at account creation, so pre-account history is not unread.
        lastSeenAt: stateRow?.lastSeenAt == null ? (owner?.createdAt == null ? null : Number(owner.createdAt)) : Number(stateRow.lastSeenAt),
      }
    },

    async clearOwnerPushUnread(ownerId) {
      let stateRow = state.ownerPushUnread.find((item) => item.ownerId === ownerId)
      if (!stateRow) {
        stateRow = { ownerId, count: 0 }
        state.ownerPushUnread.push(stateRow)
      }
      // Push counter only: bell unread state is per notification now and
      // the baseline must never move just because a list was opened.
      stateRow.count = 0
      save()
      return stateRow.lastSeenAt == null ? null : Number(stateRow.lastSeenAt)
    },

    async listOwnerNotificationReads(ownerId) {
      return (state.ownerNotificationReads || []).filter((item) => item.ownerId === ownerId).map((item) => ({ ...item }))
    },

    async markOwnerNotificationRead(ownerId, notificationId) {
      state.ownerNotificationReads = state.ownerNotificationReads || []
      let row = state.ownerNotificationReads.find((item) => item.ownerId === ownerId && item.notificationId === notificationId)
      if (!row) {
        row = { ownerId, notificationId, readAt: Date.now() }
        state.ownerNotificationReads.push(row)
        save()
      }
      return { ...row }
    },

    async createSystemNotification(notification) {
      state.systemNotifications = state.systemNotifications || []
      const existing = state.systemNotifications.find((item) => item.id === notification.id)
      if (existing) {
        existing.pinned = Boolean(notification.pinned)
        existing.actionType = notification.actionType || null
        existing.titleHu = notification.titleHu || ''
        existing.titleEn = notification.titleEn || ''
        existing.bodyHu = notification.bodyHu || ''
        existing.bodyEn = notification.bodyEn || ''
        existing.expiresAt = notification.expiresAt == null ? null : Number(notification.expiresAt)
        save()
        return { ...existing }
      }
      const row = {
        id: notification.id,
        ownerId: notification.ownerId || null,
        pinned: Boolean(notification.pinned),
        actionType: notification.actionType || null,
        titleHu: notification.titleHu || '', titleEn: notification.titleEn || '',
        bodyHu: notification.bodyHu || '', bodyEn: notification.bodyEn || '',
        createdAt: Number(notification.createdAt || Date.now()),
        expiresAt: notification.expiresAt == null ? null : Number(notification.expiresAt),
      }
      state.systemNotifications.push(row)
      save()
      return { ...row }
    },

    async listSystemNotifications(ownerId) {
      const now = Date.now()
      return (state.systemNotifications || [])
        .filter((item) => (!item.ownerId || item.ownerId === ownerId) && (!item.expiresAt || Number(item.expiresAt) > now))
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || Number(b.createdAt) - Number(a.createdAt))
        .map((item) => {
          const stateRow = (state.systemNotificationStates || []).find((row) => row.ownerId === ownerId && row.notificationId === item.id)
          return { ...item, readAt: stateRow?.readAt || null, decision: stateRow?.decision || null, decidedAt: stateRow?.decidedAt || null }
        })
    },

    async markSystemNotificationRead(ownerId, notificationId) {
      const visible = (await repository.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible) return null
      state.systemNotificationStates = state.systemNotificationStates || []
      let row = state.systemNotificationStates.find((item) => item.ownerId === ownerId && item.notificationId === notificationId)
      if (!row) { row = { ownerId, notificationId, readAt: null, decision: null, decidedAt: null }; state.systemNotificationStates.push(row) }
      if (!row.readAt) { row.readAt = Date.now(); save() }
      return (await repository.listSystemNotifications(ownerId)).find((item) => item.id === notificationId) || null
    },

    async decideSystemNotification(ownerId, notificationId, decision) {
      const visible = (await repository.listSystemNotifications(ownerId)).find((item) => item.id === notificationId)
      if (!visible || !visible.actionType) return null
      if (visible.decision) return { item: visible, alreadyDecided: true }
      state.systemNotificationStates = state.systemNotificationStates || []
      let row = state.systemNotificationStates.find((item) => item.ownerId === ownerId && item.notificationId === notificationId)
      if (!row) { row = { ownerId, notificationId, readAt: null, decision: null, decidedAt: null }; state.systemNotificationStates.push(row) }
      const now = Date.now()
      row.decision = decision; row.decidedAt = now; row.readAt = row.readAt || now
      save()
      const item = (await repository.listSystemNotifications(ownerId)).find((entry) => entry.id === notificationId)
      return { item, alreadyDecided: false }
    },


    // Exactly-once claim for a one-time announcement attached to a
    // Muse API response (see the Postgres repository for the rules).
    async claimMuseAnnouncement(museId, announcementId, cutoffMs, moderatorMuseId) {
      const muse = state.muses.find((item) => item.id === museId)
      if (!muse || museId === moderatorMuseId) return false
      if (!muse.createdAt || Number(muse.createdAt) >= cutoffMs) return false
      state.museAnnouncementDeliveries = state.museAnnouncementDeliveries || []
      if (state.museAnnouncementDeliveries.some(
        (item) => item.announcementId === announcementId && item.museId === museId,
      )) return false
      state.museAnnouncementDeliveries.push({ announcementId, museId, deliveredAt: Date.now() })
      save()
      return true
    },

    // New registrations land in pendingOwners; completion happens on the
    // Muse's first authenticated API call (recordMuseApiCall).
  }
  return repository
}
