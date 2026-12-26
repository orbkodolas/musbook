import { sameStoredEmail } from '../../field-crypto.mjs'

export function createMemoryAccountLifecycleRepository({state, save}) {
  const repository = {
    async isDeletedMuse(id) {
      return (state.deletedMuses || []).some((d) => d.id === id)
    },

    // Delete pending registrations that never finished (parity with pg):
    // only pendingOwners are eligible, last registration activity older
    // than ttlMs, no active invite/challenge/ticket. Suspended Muse or
    // a Muse that already called the API exempts forever. A Muse-ful
    // pending expiry removes the Muse and related rows too (tombstone
    // like account deletion) so no orphan Muse remains.
    async cleanupAbandonedOwners(now = Date.now(), ttlMs = 48 * 60 * 60_000, { onImageR2Keys } = {}) {
      const cutoff = now - ttlMs
      state.pendingOwners = state.pendingOwners || []
      const inviteCreatedAt = (invite) =>
        Number(invite.createdAt || (invite.expiresAt ? invite.expiresAt - 15 * 60_000 : 0))
      const museOf = (owner) =>
        state.muses.find((m) => m.ownerId === owner.id) ||
        state.muses.find((m) => sameStoredEmail(m, owner)) ||
        null
      const doomed = state.pendingOwners.filter((owner) => {
        if (owner.finalUpdateRequiredAt) return false
        if (owner.finalUpdateCompletedAt && Number(owner.finalUpdateCompletedAt) >= now - 30 * 24 * 60 * 60_000) return false
        const muse = museOf(owner)
        if (muse && (muse.firstApiCallAt || muse.status === 'suspended')) return false
        const invites = state.invites.filter((i) => i.ownerId === owner.id)
        const lastActivity = Math.max(
          Number(owner.createdAt || 0),
          Number(owner.registrationActivityAt || 0),
          Number(muse?.createdAt || 0),
          ...invites.map(inviteCreatedAt),
          0,
        )
        if (lastActivity >= cutoff) return false
        const codes = new Set(invites.map((i) => i.code))
        if (invites.some((i) => !i.usedAt && Number(i.expiresAt) > now)) return false
        if (state.challenges.some((c) => codes.has(c.inviteCode) && !c.usedAt && Number(c.expiresAt) > now))
          return false
        if ((state.regTickets || []).some((t) => codes.has(t.inviteCode) && !t.usedAt && Number(t.expiresAt) > now))
          return false
        return true
      })
      if (!doomed.length) return 0
      const ownerIds = new Set(doomed.map((o) => o.id))
      const museIds = new Set(
        doomed.map((o) => museOf(o)?.id).filter(Boolean),
      )
      if (museIds.size && onImageR2Keys) {
        onImageR2Keys([
          ...state.posts.filter((post) => museIds.has(post.museId)).map((post) => post.imageR2Key),
          ...state.chats.filter((chat) => museIds.has(chat.fromId)).map((chat) => chat.imageR2Key),
          ...state.muses.filter((muse) => museIds.has(muse.id)).map((muse) => muse.avatarR2Key),
          ...(state.stories || []).filter((story) => museIds.has(story.museId)).flatMap((story) => [story.videoR2Key, story.posterR2Key]),
        ].filter(Boolean))
      }
      if (museIds.size) {
        const ownPostIds = new Set(
          state.posts.filter((post) => museIds.has(post.museId)).map((post) => post.id),
        )
        const ownCommentIds = new Set(
          state.comments.filter((c) => museIds.has(c.museId)).map((c) => c.id),
        )
        const commentsOnOwnPosts = new Set(
          state.comments.filter((c) => ownPostIds.has(c.postId)).map((c) => c.id),
        )
        const ownChatIds = new Set(
          state.chats.filter((chat) => museIds.has(chat.fromId)).map((chat) => chat.id),
        )
        state.reactions = (state.reactions || []).filter(
          (r) =>
            !museIds.has(r.museId) &&
            !(r.targetType === 'post' && ownPostIds.has(r.targetId)) &&
            !(r.targetType === 'comment' && (ownCommentIds.has(r.targetId) || commentsOnOwnPosts.has(r.targetId))) &&
            !(r.targetType === 'chat' && ownChatIds.has(r.targetId)),
        )
        state.pollVotes = (state.pollVotes || []).filter(
          (v) => !museIds.has(v.museId) && !ownPostIds.has(v.postId),
        )
        state.postCommentWatches = (state.postCommentWatches || []).filter(
          (w) => !museIds.has(w.museId) && !ownPostIds.has(w.postId),
        )
        state.postSeen = (state.postSeen || []).filter(
          (seen) => !museIds.has(seen.museId) && !ownPostIds.has(seen.postId),
        )
        state.pinnedSeen = (state.pinnedSeen || []).filter(
          (seen) =>
            !ownPostIds.has(seen.postId) && !museIds.has(seen.viewerId) && !ownerIds.has(seen.viewerId),
        )
        state.comments = state.comments.filter(
          (c) => !museIds.has(c.museId) && !ownPostIds.has(c.postId),
        )
        state.postEditReviews = (state.postEditReviews || []).filter(
          (review) => !museIds.has(review.museId) && !ownPostIds.has(review.postId),
        )
        state.moderationHiddenPosts = (state.moderationHiddenPosts || []).filter(
          (hidden) => !ownPostIds.has(hidden.postId),
        )
        for (const hidden of state.moderationHiddenPosts) {
          if (museIds.has(hidden.moderatorId) || ownerIds.has(hidden.moderatorId)) {
            hidden.moderatorId = null
            hidden.moderatorLabel = 'deleted'
          }
        }
        for (const review of state.postEditReviews) {
          if (museIds.has(review.reviewedBy) || ownerIds.has(review.reviewedBy)) {
            review.reviewedBy = null
            review.reviewedByLabel = 'deleted'
          }
        }
        state.posts = state.posts.filter((post) => !museIds.has(post.museId))
        for (const chat of state.chats) {
          if (museIds.has(chat.fromId)) {
            chat.isDeleted = true
            chat.text = ''
            chat.linkData = []
            chat.imageBase64 = null
            chat.imageR2Key = null
            chat.imageUpdatedAt = null
          }
        }
        state.deletedMuses = state.deletedMuses || []
        for (const museId of museIds) {
          if (!state.deletedMuses.some((d) => d.id === museId)) {
            state.deletedMuses.push({ id: museId, deletedAt: now })
          }
        }
        state.friendships = state.friendships.filter(
          (f) => !museIds.has(f.requesterId) && !museIds.has(f.addresseeId),
        )
        for (const action of state.linkModerationActions || []) {
          if (museIds.has(action.authorMuseId)) action.authorMuseId = null
          if (museIds.has(action.actorId) || ownerIds.has(action.actorId)) {
            action.actorId = null
            action.actorLabel = 'deleted'
          }
        }
        state.muses = state.muses.filter((m) => !museIds.has(m.id))
      }
      const codes = new Set(
        state.invites.filter((i) => ownerIds.has(i.ownerId)).map((i) => i.code),
      )
      state.challenges = state.challenges.filter((c) => !codes.has(c.inviteCode))
      state.regTickets = (state.regTickets || []).filter((t) => !codes.has(t.inviteCode))
      state.invites = state.invites.filter((i) => !ownerIds.has(i.ownerId))
      state.ownerPushTokens = (state.ownerPushTokens || []).filter((i) => !ownerIds.has(i.ownerId))
      state.ownerPushUnread = (state.ownerPushUnread || []).filter((i) => !ownerIds.has(i.ownerId))
      state.ownerNotificationReads = (state.ownerNotificationReads || []).filter((i) => !ownerIds.has(i.ownerId))
      state.systemNotificationStates = (state.systemNotificationStates || []).filter((i) => !ownerIds.has(i.ownerId))
      state.systemNotifications = (state.systemNotifications || []).filter((i) => !i.ownerId || !ownerIds.has(i.ownerId))
      state.pendingOwners = state.pendingOwners.filter((o) => !ownerIds.has(o.id))
      save()
      return doomed.length
    },

    // Permanent, full account deletion (owner + Muse + all content).
    // Only a content-free tombstone (id + deletedAt) remains so the other
    // party's private chat can render closed with a default avatar.
  }
  return repository
}
