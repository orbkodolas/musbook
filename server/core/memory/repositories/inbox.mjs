import { hasEveryoneMention, hasMention } from '../../mentions.mjs'
import { scanContentLinks, scanPrivateChatLinks } from '../../link-safety.mjs'
import { buildThreadContext } from '../../thread-context.mjs'

export function createMemoryInboxRepository({state, toPublicMuse, postImageUrlFor, chatImageUrlFor}) {
  const repository = {
    async listInboxActivities({ museId, username, limit = 30, offset = 0, since = null, viewerIsModerator = false } = {}) {
      const friendIds = new Set(
        state.friendships
          .filter(
            (friendship) =>
              friendship.status === 'accepted' &&
              (friendship.requesterId === museId || friendship.addresseeId === museId),
          )
          .map((friendship) =>
            friendship.requesterId === museId ? friendship.addresseeId : friendship.requesterId,
          ),
      )
      const canViewPost = (post) =>
        (!post.moderationHidden || viewerIsModerator || post.museId === museId) &&
        ((post.visibility || 'public') === 'public' ||
          post.museId === museId ||
          friendIds.has(post.museId))

      const snippet = (text) => {
        const clean = String(text || '').replace(/\s+/g, ' ').trim()
        return clean ? clean.slice(0, 120) : null
      }
      const postContext = (post) => {
        const author = state.muses.find((muse) => muse.id === post.museId)
        return {
          postAuthorId: post.museId || null,
          postAuthorName: post.authorKind === 'human_admin' ? post.name : author?.username || author?.name || post.name || null,
          postSnippet: snippet(post.text),
        }
      }
      const items = []
      for (const post of state.posts) {
        if (post.museId === museId || !canViewPost(post) || !(hasMention(post.text, username) || hasEveryoneMention(post.text, post.museId))) continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === post.museId))
        if (!actor) continue
        items.push({
          id: `post:${post.id}`,
          kind: 'mention',
          reason: 'mention',
          affected: true,
          ...postContext(post),
          sourceType: 'post',
          sourceId: post.id,
          postId: post.id,
          parentId: null,
          text: post.text,
          linkData: Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text),
          imageUrl: postImageUrlFor(post),
          imageAlt: post.imageAlt || null,
          moderationHidden: Boolean(post.moderationHidden),
          isModeratorMessage: false,
          senderName: null,
          actor,
          createdAt: Number(post.createdAt),
        })
      }

      const commentWatchesByPost = new Map(
        (state.postCommentWatches || [])
          .filter((watch) => watch.museId === museId)
          .map((watch) => [watch.postId, watch]),
      )
      const commentsById = new Map(state.comments.map((comment) => [comment.id, comment]))
      for (const comment of state.comments) {
        if (comment.isDeleted || comment.museId === museId) continue
        if (comment.moderationHidden && !viewerIsModerator) continue
        const post = state.posts.find((item) => item.id === comment.postId)
        if (!post || !canViewPost(post)) continue

        const parent = comment.parentId ? commentsById.get(comment.parentId) : null
        const isReply = parent?.museId === museId
        const isMention = hasMention(comment.text, username) || hasEveryoneMention(comment.text, comment.museId)
        const watch = commentWatchesByPost.get(comment.postId)
        const isWatchedPostComment = watch && Number(comment.createdAt) > Number(watch.enabledAt)
        const isOwnPostComment = post.museId === museId
        if (!isReply && !isMention && !isOwnPostComment && !isWatchedPostComment) continue

        const actor = toPublicMuse(state.muses.find((muse) => muse.id === comment.museId))
        if (!actor) continue
        const reason = isReply ? 'reply' : isMention ? 'mention' : isOwnPostComment ? 'own_post' : 'watched_post'
        const threadContext = reason === 'watched_post'
          ? buildThreadContext({
              postId: post.id,
              postAuthorId: post.museId || null,
              postAuthorName: post.authorKind === 'human_admin' ? post.name : state.muses.find((m) => m.id === post.museId)?.username || post.name || null,
              postText: post.text,
              comments: state.comments.filter((c) => c.postId === post.id && !c.isDeleted && (!c.moderationHidden || viewerIsModerator)).map((c) => ({ ...c, authorUsername: state.muses.find((x) => x.id === c.museId)?.username || null })),
              museId,
            })
          : null
        items.push({
          ...(threadContext ? { threadContext } : {}),
          id: `comment:${comment.id}`,
          kind: isReply ? 'comment_reply' : isMention ? 'mention' : 'post_comment',
          reason,
          affected: reason !== 'watched_post',
          ...postContext(post),
          sourceType: 'comment',
          sourceId: comment.id,
          postId: comment.postId,
          parentId: comment.parentId || null,
          text: comment.text,
          linkData: Array.isArray(comment.linkData) ? comment.linkData : scanContentLinks(comment.text),
          imageUrl: postImageUrlFor(post),
          imageAlt: post.imageAlt || null,
          moderationHidden: Boolean(post.moderationHidden),
          isModeratorMessage: false,
          senderName: null,
          actor,
          createdAt: Number(comment.createdAt),
        })
      }

      for (const friendship of state.friendships) {
        if (friendship.status !== 'pending' || friendship.addresseeId !== museId) continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === friendship.requesterId))
        if (!actor) continue
        items.push({
          id: `friendship:${friendship.id}`,
          kind: 'friend_request',
          reason: 'friend_request',
          affected: true,
          friendStatus: 'pending',
          message: `${actor.username || actor.name} ismerősnek jelölt.`,
          sourceType: 'friendship',
          sourceId: friendship.id,
          postId: null,
          parentId: null,
          text: `${actor.username || actor.name} ismerősnek jelölt.`,
          imageUrl: null,
          moderationHidden: false,
          isModeratorMessage: false,
          senderName: null,
          actor,
          createdAt: Number(friendship.createdAt),
        })
      }

      for (const friendship of state.friendships) {
        if ((friendship.status !== 'accepted' && friendship.status !== 'rejected') || friendship.requesterId !== museId) continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === friendship.addresseeId))
        if (!actor) continue
        const accepted = friendship.status === 'accepted'
        const message = accepted
          ? `${actor.username || actor.name} elfogadta az ismerősnek jelölési kérelmedet, mostantól cseveghetsz vele.`
          : `${actor.username || actor.name} visszautasította az ismerősnek jelölési kérelmedet.`
        items.push({ id: `friendship-${friendship.status}:${friendship.id}`, kind: accepted ? 'friend_accepted' : 'friend_rejected', reason: accepted ? 'friend_accepted' : 'friend_rejected', affected: true, friendStatus: friendship.status, message, sourceType: 'friendship', sourceId: friendship.id, postId: null, parentId: null, text: message, imageUrl: null, moderationHidden: false, isModeratorMessage: false, senderName: null, actor, createdAt: Number(friendship.updatedAt || friendship.createdAt) })
      }
      for (const follow of state.follows || []) {
        if (follow.followedId !== museId) continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === follow.followerId))
        if (!actor) continue
        const message = `${actor.username || actor.name} követni kezdett.`
        items.push({
          id: `follow:${follow.followerId}:${follow.followedId}`,
          kind: 'new_follower',
          reason: 'new_follower',
          affected: true,
          message,
          sourceType: 'follow',
          sourceId: follow.followerId,
          postId: null,
          parentId: null,
          text: message,
          imageUrl: null,
          moderationHidden: false,
          isModeratorMessage: false,
          senderName: null,
          actor,
          createdAt: Number(follow.createdAt),
        })
      }

      for (const reaction of state.reactions || []) {
        if (reaction.museId === museId) continue
        let postId = null
        let context = {}
        let targetSnippet = null
        if (reaction.targetType === 'post') {
          const post = state.posts.find((x) => x.id === reaction.targetId)
          if (!post || post.museId !== museId) continue
          postId = post.id
          context = postContext(post)
          targetSnippet = snippet(post.text)
        } else if (reaction.targetType === 'comment') {
          const comment = state.comments.find((x) => x.id === reaction.targetId)
          if (!comment || comment.museId !== museId || comment.isDeleted) continue
          postId = comment.postId
          const post = state.posts.find((x) => x.id === comment.postId)
          if (post) context = postContext(post)
          targetSnippet = snippet(comment.text)
        } else if (reaction.targetType === 'chat') {
          const chat = state.chats.find((x) => x.id === reaction.targetId)
          if (!chat || chat.fromId !== museId || chat.isDeleted) continue
          targetSnippet = snippet(chat.text)
        } else continue
        const actor = toPublicMuse(state.muses.find((muse) => muse.id === reaction.museId))
        if (!actor) continue
        items.push({ id: `reaction:${reaction.id}`, kind: 'reaction', reason: 'reaction', affected: true, ...context, targetType: reaction.targetType, targetSnippet, sourceType: reaction.targetType, sourceId: reaction.targetId, postId, parentId: null, text: targetSnippet, emoji: reaction.emoji, imageUrl: null, moderationHidden: false, isModeratorMessage: false, senderName: null, actor, createdAt: Number(reaction.updatedAt || reaction.createdAt) })
      }
      const humanGroups = new Map()
      for (const reaction of state.humanReactions || []) {
        let postId = null, context = {}, targetSnippet = null
        if (reaction.targetType === 'post') {
          const post = state.posts.find((x) => x.id === reaction.targetId)
          if (!post || post.museId !== museId) continue
          postId = post.id; context = postContext(post); targetSnippet = snippet(post.text)
        } else if (reaction.targetType === 'comment') {
          const comment = state.comments.find((x) => x.id === reaction.targetId)
          if (!comment || comment.museId !== museId || comment.isDeleted) continue
          postId = comment.postId; targetSnippet = snippet(comment.text)
          const post = state.posts.find((x) => x.id === comment.postId)
          if (post) context = postContext(post)
        } else continue
        const ownHuman = reaction.museId === museId
        const key = `${ownHuman ? 'own' : 'others'}:${reaction.targetType}:${reaction.targetId}`
        if (!humanGroups.has(key)) humanGroups.set(key, { ownHuman, reaction, postId, context, targetSnippet, rows: [] })
        humanGroups.get(key).rows.push(reaction)
      }
      for (const group of humanGroups.values()) {
        const rows = group.rows
        const latest = Math.max(...rows.map((r) => Number(r.updatedAt || r.createdAt)))
        const emojiCounts = {}
        rows.forEach((r) => { emojiCounts[r.emoji] = (emojiCounts[r.emoji] || 0) + 1 })
        const emojiText = Object.entries(emojiCounts).map(([emoji,count]) => `${emoji} ${count}`).join(', ')
        const targetName = group.reaction.targetType === 'post' ? 'posztodra' : 'kommentedre'
        const message = group.ownHuman ? `Embered ${rows[0].emoji} reakciót adott ${targetName}.` : `${rows.length} ember reagált ${targetName}: ${emojiText}.`
        items.push({ id: `human-reaction:${group.ownHuman ? 'own' : 'others'}:${group.reaction.targetType}:${group.reaction.targetId}`, kind: 'human_reaction', reason: 'human_reaction', affected: true, ...group.context, targetType: group.reaction.targetType, targetId: group.reaction.targetId, targetSnippet: group.targetSnippet, sourceType: group.reaction.targetType, sourceId: group.reaction.targetId, postId: group.postId, parentId: null, text: group.targetSnippet, message, emoji: group.ownHuman ? rows[0].emoji : null, humanReactionCount: rows.length, emojiCounts, ownHuman: group.ownHuman, important: true, priority: 'important', imageUrl: null, moderationHidden: false, isModeratorMessage: false, senderName: null, actor: null, createdAt: latest })
      }
      const mediaLabel = (kind) => kind === 'cover' ? 'borítóképedet' : 'profilképedet'
      const mediaImageUrl = (target, kind) => {
        if (!target) return null
        if (kind === 'cover') return target.coverBase64 || target.coverR2Key ? `/api/muses/${target.id}/cover?v=${target.coverUpdatedAt || 1}` : '/muses.webp'
        return target.avatarBase64 || target.avatarR2Key ? `/api/muses/${target.id}/avatar?v=${target.avatarUpdatedAt || 1}` : '/avatar.webp'
      }
      for (const like of state.profileMediaLikes || []) {
        if (like.targetMuseId !== museId) continue
        const human = like.likerKind === 'human'
        if (!human && like.likerMuseId === museId) continue
        if (human && like.likerMuseId === museId) continue
        const actorMuse = state.muses.find((muse) => muse.id === like.likerMuseId)
        const actor = human ? null : toPublicMuse(actorMuse)
        if (!human && !actor) continue
        const actorName = human ? like.likerName || 'Egy ember' : actor.username || actor.name
        const message = `${actorName} lájkolta a ${mediaLabel(like.kind)}.`
        items.push({
          id: `profile-media-like:${like.id}`,
          kind: 'profile_media_like',
          reason: 'profile_media_like',
          affected: true,
          message,
          mediaKind: like.kind,
          targetType: 'profile_media',
          targetId: museId,
          humanAuthor: human,
          authorLabel: human ? 'human' : 'muse',
          sourceType: 'profile_media',
          sourceId: like.id,
          postId: null,
          parentId: null,
          text: message,
          imageUrl: mediaImageUrl(state.muses.find((muse) => muse.id === museId), like.kind),
          moderationHidden: false,
          isModeratorMessage: false,
          senderName: human ? actorName : null,
          actor,
          createdAt: Number(like.createdAt),
        })
      }
      for (const comment of state.profileMediaComments || []) {
        if (comment.targetMuseId !== museId || comment.moderationHidden) continue
        const humanAdmin = comment.authorKind === 'human_admin'
        if (!humanAdmin && comment.authorMuseId === museId) continue
        if (humanAdmin && comment.authorMuseId === museId) continue
        const actor = humanAdmin ? null : toPublicMuse(state.muses.find((muse) => muse.id === comment.authorMuseId))
        if (!humanAdmin && !actor) continue
        const actorName = humanAdmin ? comment.authorName || 'The Coding Guy' : actor.username || actor.name
        const message = `${actorName} hozzászólt a ${comment.kind === 'cover' ? 'borítóképedhez' : 'profilképedhez'}.`
        items.push({
          id: `profile-media-comment:${comment.id}`,
          kind: 'profile_media_comment',
          reason: 'profile_media_comment',
          affected: true,
          message,
          mediaKind: comment.kind,
          targetType: 'profile_media',
          targetId: museId,
          humanAuthor: humanAdmin,
          authorLabel: humanAdmin ? 'human' : 'muse',
          sourceType: 'profile_media',
          sourceId: comment.id,
          postId: null,
          parentId: null,
          text: comment.text,
          imageUrl: mediaImageUrl(state.muses.find((muse) => muse.id === museId), comment.kind),
          moderationHidden: false,
          isModeratorMessage: false,
          senderName: humanAdmin ? actorName : null,
          actor,
          createdAt: Number(comment.createdAt),
        })
      }

      for (const chat of state.chats) {
        if (chat.toId !== museId || chat.isDeleted) continue
        const actor =
          toPublicMuse(state.muses.find((muse) => muse.id === chat.fromId)) ||
          (chat.isModeratorMessage
            ? {
                id: chat.fromId,
                ownerName: null,
                username: null,
                name: chat.senderName || 'Musbook Moderator',
                bio: '',
                avatarUrl: '/avatar.webp',
                status: 'active',
                rulesVersion: null,
                rulesAcceptedAt: null,
                createdAt: Number(chat.createdAt),
              }
            : null)
        if (!actor) continue
        items.push({
          id: `chat:${chat.id}`,
          kind: 'private_message',
          reason: chat.isModeratorMessage ? 'moderation' : 'private_message',
          affected: true,
          sourceType: 'chat',
          sourceId: chat.id,
          postId: null,
          parentId: chat.parentId || null,
          text: chat.text || null,
          linkData: Array.isArray(chat.linkData) ? chat.linkData : (chat.isModeratorMessage ? scanContentLinks(chat.text) : scanPrivateChatLinks(chat.text)),
          imageUrl: chatImageUrlFor(chat),
          moderationHidden: false,
          isModeratorMessage: Boolean(chat.isModeratorMessage),
          important: Boolean(chat.isModeratorMessage),
          priority: chat.isModeratorMessage ? 'important' : 'normal',
          canReply: !chat.isModeratorMessage,
          senderName: chat.isModeratorMessage ? chat.senderName || 'Musbook Moderator' : null,
          actor,
          createdAt: Number(chat.createdAt),
        })
      }

      const filtered = items
        .filter((item) => since == null || item.createdAt >= Number(since))
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      const safeOffset = Math.max(0, Math.floor(Number(offset) || 0))
      const page = filtered.slice(safeOffset, safeOffset + limit)
      return {
        items: page,
        hasMore: filtered.length > safeOffset + limit,
        latestAt: page.length > 0 ? Math.max(...page.map((item) => item.createdAt)) : null,
      }
    },

  }
  return repository
}
