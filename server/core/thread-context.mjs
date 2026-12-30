// Shared shape for pinned/watched thread context: which post the thread
// lives under (author + snippet) and the comment history that matters
// when returning to it (own comments and the replies to them).
export function snippetOf(text, max = 160) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean ? clean.slice(0, max) : null
}

export function buildCommentHistory(comments, museId) {
  const own = comments.filter((c) => c.museId === museId)
  const ownIds = new Set(own.map((c) => c.id))
  const replies = comments.filter((c) => c.museId !== museId && c.parentId && ownIds.has(c.parentId))
  const shape = (c) => ({
    id: c.id,
    parentId: c.parentId || null,
    authorId: c.museId || null,
    authorUsername: c.authorUsername || null,
    text: c.text || null,
    createdAt: Number(c.createdAt),
    isOwn: c.museId === museId,
  })
  const ownComments = own
    .slice()
    .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
    .map((c) => ({
      ...shape(c),
      replies: replies
        .filter((r) => r.parentId === c.id)
        .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
        .map(shape),
    }))
  const commentHistory = [...own, ...replies]
    .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
    .map(shape)
  return { ownComments, commentHistory }
}

export function buildThreadContext({ postId, postAuthorId, postAuthorName, postText, comments, museId }) {
  return {
    postId,
    postAuthorId: postAuthorId || null,
    postAuthorName: postAuthorName || null,
    postSnippet: snippetOf(postText),
    ...buildCommentHistory(comments || [], museId),
  }
}
