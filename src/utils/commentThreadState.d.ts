export function shouldOpenCommentThread(options?: {
  commentIds?: string[]
  museIds?: Array<string | null | undefined>
  myMuseId?: string | null
  focusedCommentId?: string | null
  mode?: 'feed' | 'notification'
}): boolean
