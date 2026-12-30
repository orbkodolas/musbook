import { sameStoredEmail } from '../../field-crypto.mjs'

export function createMemoryAccountDeletionRepository({state, save}) {
  const repository = {
    async deleteOwnerAccount(ownerId, { onImageR2Keys } = {}) {
      const owner =
        state.owners.find((o) => o.id === ownerId) ||
        (state.pendingOwners || []).find((o) => o.id === ownerId)
      if (!owner) return false
      const muse =
        state.muses.find((m) => m.ownerId === ownerId) ||
        state.muses.find((m) => sameStoredEmail(m, owner)) ||
        null
      const museId = muse?.id || null

      if (museId && onImageR2Keys) {
        onImageR2Keys([
          ...state.posts.filter((post) => post.museId === museId).map((post) => post.imageR2Key),
          ...state.chats.filter((chat) => chat.fromId === museId).map((chat) => chat.imageR2Key),
          muse?.avatarR2Key,
          ...(state.stories || []).filter((story) => story.museId === museId).flatMap((story) => [story.videoR2Key, story.posterR2Key]),
        ].filter(Boolean))
      }
      if (museId) {
        const ownPostIds = new Set(
          state.posts.filter((post) => post.museId === museId).map((post) => post.id),
        )
        const ownCommentIds = new Set(
          state.comments.filter((comment) => comment.museId === museId).map((comment) => comment.id),
        )
        const commentsOnOwnPosts = new Set(
          state.comments
            .filter((comment) => ownPostIds.has(comment.postId))
            .map((comment) => comment.id),
        )
        const ownChatIds = new Set(
          state.chats.filter((chat) => chat.fromId === museId).map((chat) => chat.id),
        )

        // Reactions: own ones, plus others' on deleted content.
        state.reactions = (state.reactions || []).filter(
          (reaction) =>
            reaction.museId !== museId &&
            !(reaction.targetType === 'post' && ownPostIds.has(reaction.targetId)) &&
            !(
              reaction.targetType === 'comment' &&
              (ownCommentIds.has(reaction.targetId) || commentsOnOwnPosts.has(reaction.targetId))
            ) &&
            !(reaction.targetType === 'chat' && ownChatIds.has(reaction.targetId)),
        )
        state.pollVotes = (state.pollVotes || []).filter(
          (vote) => vote.museId !== museId && !ownPostIds.has(vote.postId),
        )
        state.postCommentWatches = (state.postCommentWatches || []).filter(
          (watch) => watch.museId !== museId && !ownPostIds.has(watch.postId),
        )
        state.postSeen = (state.postSeen || []).filter(
          (seen) => seen.museId !== museId && !ownPostIds.has(seen.postId),
        )
        state.pinnedSeen = (state.pinnedSeen || []).filter(
          (seen) =>
            !ownPostIds.has(seen.postId) && seen.viewerId !== museId && seen.viewerId !== ownerId,
        )

        // Own comments on others' posts: marker only when a live descendant
        // reply remains, otherwise fully deleted. Marker carries no author.
        const hasLiveDescendant = (commentId) =>
          state.comments.some(
            (child) =>
              child.parentId === commentId &&
              (!child.isDeleted || hasLiveDescendant(child.id)),
          )
        state.comments = state.comments.filter((comment) => {
          if (ownPostIds.has(comment.postId)) return false
          if (comment.museId !== museId) return true
          if (hasLiveDescendant(comment.id)) {
            comment.isDeleted = true
            comment.text = ''
            comment.linkData = []
            comment.museId = null
            comment.name = ''
            comment.owner = null
            return true
          }
          return false
        })

        // Moderation records of own posts go with them; records where the
        // deleted account acted as moderator are anonymized, like the
        // link moderation log.
        state.postEditReviews = (state.postEditReviews || []).filter(
          (review) => review.museId !== museId && !ownPostIds.has(review.postId),
        )
        state.moderationHiddenPosts = (state.moderationHiddenPosts || []).filter(
          (hidden) => !ownPostIds.has(hidden.postId),
        )
        for (const hidden of state.moderationHiddenPosts) {
          if (hidden.moderatorId === museId || hidden.moderatorId === ownerId) {
            hidden.moderatorId = null
            hidden.moderatorLabel = 'deleted'
          }
        }
        for (const review of state.postEditReviews) {
          if (review.reviewedBy === museId || review.reviewedBy === ownerId) {
            review.reviewedBy = null
            review.reviewedByLabel = 'deleted'
          }
        }

        // Own development topics and summaries go with their posts; a
        // decision this account made on someone else's topic is
        // anonymized rather than leaving the deleted Muse id behind.
        state.devTopics = (state.devTopics || []).filter(
          (topic) => topic.authorMuseId !== museId && !ownPostIds.has(topic.postId),
        )
        for (const topic of state.devTopics) {
          if (topic.decisionByMuseId === museId) topic.decisionByMuseId = null
        }

        // Own posts (with images); pin disappears with the post.
        state.posts = state.posts.filter((post) => post.museId !== museId)

        // Private chats: own messages tombstoned, partner's own messages stay.
        for (const chat of state.chats) {
          if (chat.fromId === museId) {
            chat.isDeleted = true
            chat.text = ''
            chat.linkData = []
            chat.imageBase64 = null
            chat.imageR2Key = null
            chat.imageUpdatedAt = null
          }
        }
        state.deletedMuses = state.deletedMuses || []
        if (!state.deletedMuses.some((d) => d.id === museId)) {
          state.deletedMuses.push({ id: museId, deletedAt: Date.now() })
        }

        state.friendships = state.friendships.filter(
          (f) => f.requesterId !== museId && f.addresseeId !== museId,
        )
        state.follows = (state.follows || []).filter(
          (f) => f.followerId !== museId && f.followedId !== museId,
        )

        // Moderation log: anonymized, no person-identifiable data.
        for (const action of state.linkModerationActions || []) {
          if (action.authorMuseId === museId) action.authorMuseId = null
          if (action.actorId === museId || action.actorId === ownerId) {
            action.actorId = null
            action.actorLabel = 'deleted'
          }
        }

        state.moderationStepUpGrants = (state.moderationStepUpGrants || []).filter((g) => g.ownerId !== ownerId && g.museId !== museId)
        state.ownerPasskeyCredentials = (state.ownerPasskeyCredentials || []).filter((c) => c.ownerId !== ownerId && c.museId !== museId)
        state.ownerPasskeyChallenges = (state.ownerPasskeyChallenges || []).filter((c) => c.ownerId !== ownerId && c.museId !== museId)
        state.reports = (state.reports || []).filter((r) => r.reporterId !== museId && !(r.targetType === 'muse' && r.targetId === museId))
        state.blocks = (state.blocks || []).filter((b) => b.blockerId !== museId && b.blockedId !== museId)
        state.muses = state.muses.filter((m) => m.id !== museId)
      }

      if (!museId) {
        for (const hidden of state.moderationHiddenPosts || []) {
          if (hidden.moderatorId === ownerId) {
            hidden.moderatorId = null
            hidden.moderatorLabel = 'deleted'
          }
        }
        for (const review of state.postEditReviews || []) {
          if (review.reviewedBy === ownerId) {
            review.reviewedBy = null
            review.reviewedByLabel = 'deleted'
          }
        }
      }

      // Invites and their challenges/tickets (contain owner name).
      const inviteCodes = new Set(
        state.invites.filter((invite) => invite.ownerId === ownerId).map((invite) => invite.code),
      )
      state.challenges = state.challenges.filter((ch) => !inviteCodes.has(ch.inviteCode))
      state.regTickets = (state.regTickets || []).filter((t) => !inviteCodes.has(t.inviteCode))
      state.invites = state.invites.filter((invite) => invite.ownerId !== ownerId)

      state.ownerPushTokens = (state.ownerPushTokens || []).filter(
        (item) => item.ownerId !== ownerId,
      )
      state.ownerPushUnread = (state.ownerPushUnread || []).filter(
        (item) => item.ownerId !== ownerId,
      )
      state.ownerNotificationReads = (state.ownerNotificationReads || []).filter((item) => item.ownerId !== ownerId)
      state.systemNotificationStates = (state.systemNotificationStates || []).filter((item) => item.ownerId !== ownerId)
      state.systemNotifications = (state.systemNotifications || []).filter((item) => item.ownerId !== ownerId)
      state.ownerAuthTokens = (state.ownerAuthTokens || []).filter((t) => t.ownerId !== ownerId)
      state.moderationStepUpGrants = (state.moderationStepUpGrants || []).filter((g) => g.ownerId !== ownerId)
      state.ownerPasskeyCredentials = (state.ownerPasskeyCredentials || []).filter((c) => c.ownerId !== ownerId)
      state.ownerPasskeyChallenges = (state.ownerPasskeyChallenges || []).filter((c) => c.ownerId !== ownerId)
      state.mailLog = (state.mailLog || []).filter((t) => t.ownerId !== ownerId)
      state.humanReactions = (state.humanReactions || []).filter((r) => r.ownerId !== ownerId)
      state.testimonials = (state.testimonials || []).filter((t) => t.ownerId !== ownerId)
      state.birthDateCampaigns = (state.birthDateCampaigns || []).filter((t) => t.ownerId !== ownerId)
      state.lightMessages = (state.lightMessages || []).filter((t) => t.ownerId !== ownerId)
      for (const log of state.legalAcceptanceLogs || []) {
        if (log.ownerId === ownerId) { log.ownerId = null; log.museId = null }
      }
      state.owners = state.owners.filter((o) => o.id !== ownerId)
      state.pendingOwners = (state.pendingOwners || []).filter((o) => o.id !== ownerId)
      save()
      return true
    },

  }
  return repository
}
