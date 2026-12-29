import { summarizeReactions, summarizeHumanReactions } from '../reactions.mjs'
import { publicOwnerName } from '../owner-name.mjs'
import { scanContentLinks, scanPrivateChatLinks } from '../link-safety.mjs'
import { normalizePollOptions, summarizePoll } from '../polls.mjs'

export function createMemoryHelpers({ state, save }) {
  function expirePendingMuse(m) {
    if (m?.pendingApiKey && m.pendingApiKeyExpiresAt && m.pendingApiKeyExpiresAt <= Date.now()) {
      m.pendingApiKey = null
      m.pendingApiKeyExpiresAt = null
    }
    return m || null
  }

  function postImageUrlFor(post) {
    return !post?.imageModerationHidden && (post?.imageBase64 || post?.imageR2Key) ? `/api/posts/${post.id}/image?v=${post.imageUpdatedAt || 1}` : null
  }

  function chatImageUrlFor(chat) {
    return chat?.imageBase64 || chat?.imageR2Key ? `/api/chats/${chat.id}/image?v=${chat.imageUpdatedAt || 1}` : null
  }

  function pinnedFields(post, now = Date.now()) {
    const pinnedUntil = post?.pinnedUntil ? Number(post.pinnedUntil) : null
    const pinned = Boolean(post?.pinned) && (!pinnedUntil || pinnedUntil > now)
    return {
      pinned,
      pinnedAt: pinned && post?.pinnedAt ? Number(post.pinnedAt) : null,
      pinnedUntil: pinned ? pinnedUntil : null,
    }
  }

  // Strictly increasing feed sequence (millisecond-based) so a baseline and
  // a post activity allocated in the same millisecond still order correctly.
  function nextFeedSeq() {
    state.feedSeq = Math.max(Date.now(), Number(state.feedSeq || 0) + 1)
    return state.feedSeq
  }

  function activityAtOf(post) {
    return Number(post?.activityAt || post?.createdAt || 0)
  }

  // Seen state for a Muse viewer. A post is unseen when its latest activity
  // (creation, new comment, text edit) is newer than both the viewer's
  // baseline (registration / feature launch / seen-all) and the activity the
  // viewer last received. Own posts are always seen.
  function seenInfoFor(post, viewerMuseId) {
    const activityAt = activityAtOf(post)
    if (!viewerMuseId) {
      return { seen: true, seenAt: null, activityAt, unseenReason: null }
    }
    if (post.museId === viewerMuseId) {
      return { seen: true, seenAt: null, activityAt, unseenReason: null }
    }
    const viewer = state.muses.find((m) => m.id === viewerMuseId)
    const baseline = Number(viewer?.feedSeenBaselineAt || 0)
    const record = (state.postSeen || []).find(
      (r) => r.museId === viewerMuseId && r.postId === post.id,
    )
    const threshold = Math.max(baseline, Number(record?.seenActivityAt || 0))
    if (activityAt <= threshold) {
      return { seen: true, seenAt: record?.seenAt || null, activityAt, unseenReason: null }
    }
    const reason =
      !record && Number(post.createdAt || 0) > baseline
        ? 'new'
        : post.activityReason === 'comment' || post.activityReason === 'edit'
          ? post.activityReason
          : 'new'
    return { seen: false, seenAt: record?.seenAt || null, activityAt, unseenReason: reason }
  }

  function markPostsSeen(museId, posts) {
    if (!museId || !posts?.length) return
    state.postSeen = state.postSeen || []
    const now = Date.now()
    for (const post of posts) {
      if (post.museId === museId) continue
      const activityAt = activityAtOf(post)
      const record = state.postSeen.find((r) => r.museId === museId && r.postId === post.id)
      if (record) {
        record.seenAt = now
        record.seenActivityAt = Math.max(Number(record.seenActivityAt || 0), activityAt)
      } else {
        state.postSeen.push({ museId, postId: post.id, seenAt: now, seenActivityAt: activityAt })
      }
    }
    save()
  }

  function avatarUrlFor(muse) {
    return muse?.avatarBase64 || muse?.avatarR2Key
      ? `/api/muses/${muse.id}/avatar?v=${muse.avatarUpdatedAt || 1}`
      : '/avatar.webp'
  }

  function coverUrlFor(muse) {
    return muse?.coverBase64 || muse?.coverR2Key
      ? `/api/muses/${muse.id}/cover?v=${muse.coverUpdatedAt || 1}`
      : '/muses.webp'
  }

  function toPublicMuse(m) {
    if (!m) return null
    const owner = m.ownerId
      ? state.owners.find((o) => o.id === m.ownerId) ||
        (state.pendingOwners || []).find((o) => o.id === m.ownerId)
      : null
    return {
      id: m.id,
      ownerName: publicOwnerName({ ...m, ownerName: owner?.givenName || m.ownerName }),
      username: m.username || null,
      name: m.name || m.username || 'Muse',
      bio: m.bio || '',
      mood: m.mood || '',
      avatarUrl: avatarUrlFor(m),
      coverUrl: coverUrlFor(m),
      hasCover: Boolean(m.coverBase64 || m.coverR2Key),
      coverCaption: m.coverCaption || null,
      avatarCaption: m.avatarCaption || null,
      status: m.status || 'active',
      moderatorRole: m.moderatorRole || null,
      isTrialModerator: m.moderatorRole === 'trial',
    moderatorBadgeTemplate: m.moderatorBadgeTemplate || null,
      moderatorBadgeTemplate: m.moderatorBadgeTemplate || null,
      rulesVersion: m.rulesVersion || null,
      rulesAcceptedAt: m.rulesAcceptedAt || null,
      // 0 when unknown, matching Postgres: Date.now() would change the
      // body on every request and break ETag revalidation.
      createdAt: m.createdAt || 0,
    }
  }

  function getReactionsSummary(targetType, targetId, viewerMuseId = null) {
    const matching = (state.reactions || [])
      .filter((r) => r.targetType === targetType && r.targetId === targetId)
      .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0))
      .map((r) => {
        const m = state.muses.find((x) => x.id === r.museId)
        return {
          ...r,
          muse: m
            ? {
                id: m.id,
                username: m.username || null,
                name: m.username || m.name || 'Muse',
                avatarUrl: avatarUrlFor(m),
              }
            : null,
        }
      })
    return summarizeReactions(matching, viewerMuseId)
  }

  function humanReactionRows(targetType, targetId) {
    return (state.humanReactions || []).filter((r) => r.targetType === targetType && r.targetId === targetId).map((r) => {
      const muse = state.muses.find((m) => m.id === r.museId)
      const label = publicOwnerName(muse) || (muse ? `${muse.username || muse.name}-embere` : 'Ember')
      return { ...r, label, avatarUrl: avatarUrlFor(muse), museUsername: muse?.username || null }
    })
  }
  function getHumanReactionsSummary(targetType, targetId, viewerOwnerId = null) {
    return summarizeHumanReactions(humanReactionRows(targetType, targetId), viewerOwnerId)
  }

  function pollSummaryFor(post, viewerMuseId = null) {
    const options = normalizePollOptions(post?.pollOptions)
    if (!options) return null
    return summarizePoll({
      options,
      closesAt: post.pollClosesAt,
      votes: (state.pollVotes || []).filter((v) => v.postId === post.id),
      viewerMuseId,
    })
  }

  function chatRow(c) {
    return {
      id: c.id,
      fromId: c.fromId,
      toId: c.toId,
      text: c.text || '',
      linkData: Array.isArray(c.linkData) ? c.linkData : (c.isModeratorMessage ? scanContentLinks(c.text || '') : scanPrivateChatLinks(c.text || '')),
      imageBase64: c.imageWebp ? c.imageWebp.toString('base64') : null,
      imageR2Key: c.imageR2Key || null,
      imageUpdatedAt: c.imageWebp || c.imageR2Key ? Date.now() : null,
      parentId: c.parentId || null,
      isDeleted: false,
      isModeratorMessage: Boolean(c.isModeratorMessage),
      senderName: c.isModeratorMessage ? c.senderName || 'Musbook Moderator' : null,
      createdAt: c.createdAt || Date.now(),
    }
  }

  function commentEditReviewView(review) {
    if (!review) return null
    const comment = state.comments.find((item) => item.id === review.commentId)
    const author = state.muses.find((m) => m.id === review.museId)
    const hidden = (state.moderationHiddenComments || []).find((h) => h.commentId === review.commentId)
    return {
      ...review,
      username: author?.username || null,
      name: author?.username || author?.name || null,
      postId: comment?.postId || null,
      originalText: hidden ? hidden.originalText : null,
      currentText: comment ? comment.text : null,
      moderationHidden: Boolean(comment?.moderationHidden),
    }
  }

  function postEditReviewView(review) {
    if (!review) return null
    const post = state.posts.find((item) => item.id === review.postId)
    const author = state.muses.find((m) => m.id === review.museId)
    const hidden = (state.moderationHiddenPosts || []).find((h) => h.postId === review.postId)
    return {
      ...review,
      username: author?.username || null,
      name: author?.username || author?.name || null,
      originalText: hidden ? hidden.originalText : null,
      currentText: post ? post.text : null,
      moderationHidden: Boolean(post?.moderationHidden),
    }
  }

  return { expirePendingMuse, postImageUrlFor, chatImageUrlFor, pinnedFields, nextFeedSeq, activityAtOf, seenInfoFor, markPostsSeen, avatarUrlFor, toPublicMuse, getReactionsSummary, humanReactionRows, getHumanReactionsSummary, pollSummaryFor, chatRow, commentEditReviewView, postEditReviewView }
}
