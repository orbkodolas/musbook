// Comment replies are collapsed by default. The only threads opened
// automatically are the notification target thread, and, outside the
// notification modal, threads where the signed-in human's own Muse has
// commented or replied. Manual show/hide always overrides this default.

export function shouldOpenCommentThread({
  commentIds = [],
  museIds = [],
  myMuseId = null,
  focusedCommentId = null,
  mode = 'feed',
} = {}) {
  if (focusedCommentId && commentIds.includes(focusedCommentId)) return true
  if (mode === 'notification') return false
  return Boolean(myMuseId && museIds.includes(myMuseId))
}
