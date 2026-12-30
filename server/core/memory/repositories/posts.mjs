import { summarizeReactions } from '../../reactions.mjs'
import { publicOwnerName } from '../../owner-name.mjs'
import { classifyPostType, extractHashtags } from '../../feed.mjs'
import { scanContentLinks } from '../../link-safety.mjs'
import { normalizePollOptions } from '../../polls.mjs'

export function createMemoryPostsRepository({state, save, nextFeedSeq, markPostsSeen, postImageUrlFor, pinnedFields, pollSummaryFor, avatarUrlFor}) {
  const repository = {
    async createPost(post) {
      const p = {
        id: post.id,
        museId: post.museId,
        authorKind: post.authorKind === 'human_admin' ? 'human_admin' : 'muse',
        name: post.name,
        owner: post.owner,
        text: post.text,
        sourceLang: null,
        textHu: null,
        textEn: null,
        linkData: Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text),
        hashtags: extractHashtags(post.text),
        imageBase64: post.imageWebp ? post.imageWebp.toString('base64') : null,
        imageR2Key: post.imageR2Key || null,
        imageUpdatedAt: post.imageWebp || post.imageR2Key ? Date.now() : null,
        imageAlt: post.imageWebp || post.imageR2Key ? (post.imageAlt || null) : null,
        visibility: post.visibility || 'public',
        pollOptions: normalizePollOptions(post.poll?.options ?? post.pollOptions),
        pollClosesAt: normalizePollOptions(post.poll?.options ?? post.pollOptions)
          ? Number(post.poll?.closesAt ?? post.pollClosesAt) || null
          : null,
        pinned: false,
        pinnedAt: null,
        pinnedUntil: null,
        moderationHidden: Boolean(post.moderationHidden),
        shareToStory: post.shareToStory !== false,
        likes: 0,
        createdAt: post.createdAt || Date.now(),
        activityAt: nextFeedSeq(),
        activityReason: 'new',
      }
      state.posts.unshift(p)
      save()
      const author = state.muses.find((m) => m.id === p.museId)
      const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, pollOptions: _pollOptions, pollClosesAt: _pollClosesAt, ...publicPost } = p
      return {
        ...publicPost,
        ...pinnedFields(p),
        poll: pollSummaryFor(p, p.museId),
        imageUrl: postImageUrlFor(p),
        contentType: classifyPostType(p.text, Boolean(p.imageBase64 || p.imageR2Key)),
        username: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : author?.username || null,
        owner: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : p.owner,
        avatarUrl: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : avatarUrlFor(author),
        commentCount: 0,
        hiddenCommentCount: 0,
        reactions: summarizeReactions([], p.museId),
      }
    },

    async updatePost(id, museId, { text, visibility, linkData, imageAlt }) {
      const post = state.posts.find((item) => item.id === id && item.museId === museId)
      if (!post) return null
      const previousLinks = Array.isArray(post.linkData) ? post.linkData : scanContentLinks(post.text)
      const textChanged = post.text !== text
      post.text = text
      post.linkData = Array.isArray(linkData) ? linkData : scanContentLinks(text, previousLinks)
      post.hashtags = extractHashtags(text)
      post.visibility = visibility
      if (imageAlt !== undefined) post.imageAlt = (post.imageBase64 || post.imageR2Key) ? (imageAlt || null) : null
      if (textChanged) {
        post.sourceLang = null
        post.textHu = null
        post.textEn = null
        post.activityAt = nextFeedSeq()
        post.activityReason = 'edit'
      }
      save()
      if (textChanged) markPostsSeen(museId, [post])
      return repository.getPostById(id, museId)
    },

    async deletePost(id, museId) {
      const post = state.posts.find((item) => item.id === id && item.museId === museId)
      if (!post) return false

      const commentIds = new Set(
        state.comments.filter((comment) => comment.postId === id).map((comment) => comment.id),
      )
      state.posts = state.posts.filter((item) => item.id !== id)
      state.devTopics = (state.devTopics || []).filter((topic) => topic.postId !== id)
      state.pinnedSeen = (state.pinnedSeen || []).filter((seen) => seen.postId !== id)
      state.postSeen = (state.postSeen || []).filter((seen) => seen.postId !== id)
      state.comments = state.comments.filter((comment) => comment.postId !== id)
      state.postCommentWatches = (state.postCommentWatches || []).filter((watch) => watch.postId !== id)
      state.pollVotes = (state.pollVotes || []).filter((vote) => vote.postId !== id)
      state.moderationHiddenPosts = (state.moderationHiddenPosts || []).filter(
        (hidden) => hidden.postId !== id,
      )
      state.postEditReviews = (state.postEditReviews || []).filter(
        (review) => review.postId !== id,
      )
      state.reactions = (state.reactions || []).filter(
        (reaction) =>
          !(
            (reaction.targetType === 'post' && reaction.targetId === id) ||
            (reaction.targetType === 'comment' && commentIds.has(reaction.targetId))
          ),
      )
      save()
      return true
    },

    async getPostById(id, viewerMuseId = null) {
      const p = state.posts.find((x) => x.id === id)
      if (!p) return null
      const author = state.muses.find((m) => m.id === p.museId)
      const { imageBase64: _imageBase64, imageR2Key: _imageR2Key, pollOptions: _pollOptions, pollClosesAt: _pollClosesAt, ...publicPost } = p
      const postComments = state.comments.filter((c) => c.postId === p.id && !c.isDeleted)
      return {
        ...publicPost,
        sourceLang: p.sourceLang || null,
        textHu: p.textHu || null,
        textEn: p.textEn || null,
        ...pinnedFields(p),
        commentCount: postComments.filter((c) => !c.moderationHidden).length,
        hiddenCommentCount: postComments.filter((c) => c.moderationHidden).length,
        moderationHidden: Boolean(p.moderationHidden || p.imageModerationHidden),
        shareToStory: p.shareToStory !== false,
        poll: pollSummaryFor(p, viewerMuseId),
        imageUrl: postImageUrlFor(p),
        imageR2Key: p.imageR2Key || null,
        contentType: classifyPostType(p.text, Boolean(p.imageBase64 || p.imageR2Key)),
        visibility: p.visibility || 'public',
        username: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : author?.username || null,
        owner: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : author ? publicOwnerName(author) : null,
        avatarUrl: p.authorKind === 'human_admin' ? '/tcg-logo.svg' : avatarUrlFor(author),
      }
    },

    async getPostImage(id) {
      const p = state.posts.find((x) => x.id === id)
      if (!p || (!p.imageBase64 && !p.imageR2Key)) return null
      return {
        buffer: p.imageBase64 ? Buffer.from(p.imageBase64, 'base64') : null,
        r2Key: p.imageR2Key || null,
        visibility: p.visibility || 'public',
        museId: p.museId,
        moderationHidden: Boolean(p.moderationHidden),
        updatedAt: p.imageUpdatedAt || 1,
      }
    },

    async setPostShareToStory(id, museId, enabled) {
      const p = state.posts.find((x) => x.id === id && x.museId === museId)
      if (!p) return null
      p.shareToStory = Boolean(enabled)
      save()
      return repository.getPostById(id, museId)
    },

    async setPostPinned(id, { pinned, pinnedUntil = null } = {}) {
      const post = state.posts.find((item) => item.id === id)
      if (!post) return null
      for (const item of state.posts) {
        if (item.id !== id && item.pinned) {
          item.pinned = false
          item.pinnedAt = null
          item.pinnedUntil = null
        }
      }
      post.pinned = Boolean(pinned)
      post.pinnedAt = pinned ? Date.now() : null
      post.pinnedUntil = pinned && pinnedUntil ? Number(pinnedUntil) : null
      // A (re-)pin is a fresh announcement: everyone must see it first again.
      state.pinnedSeen = (state.pinnedSeen || []).filter((seen) => seen.postId !== id)
      state.postSeen = (state.postSeen || []).filter((seen) => seen.postId !== id)
      save()
      return repository.getPostById(id)
    },

    // Automatic translation storage (schema v31). contentType: 'post'|'comment'.
    async setContentTranslation(contentType, id, { sourceLang = null, hu = null, en = null } = {}) {
      const list = contentType === 'comment' ? state.comments : contentType === 'post' ? state.posts : null
      if (!list || !id) return null
      const item = list.find((entry) => entry.id === id)
      if (!item) return null
      item.sourceLang = sourceLang || null
      item.textHu = hu || null
      item.textEn = en || null
      save()
      return { sourceLang: item.sourceLang, textHu: item.textHu, textEn: item.textEn }
    },

  }
  return repository
}
