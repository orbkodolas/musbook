import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CommentItem } from '../types'

export function usePostComments(ownerToken: string) {
  const { t } = useTranslation()
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({})
  const [commentsByPost, setCommentsByPost] = useState<Record<string, CommentItem[]>>({})
  const [loadingComments, setLoadingComments] = useState<Record<string, boolean>>({})
  const [commentErrors, setCommentErrors] = useState<Record<string, string | null>>({})

  const loadComments = useCallback(
    async (postId: string, silent = false) => {
      if (!silent) {
        setLoadingComments((prev) => ({ ...prev, [postId]: true }))
        setCommentErrors((prev) => ({ ...prev, [postId]: null }))
      }
      try {
        const r = await fetch(
          `/api/posts/${postId}/comments`,
          ownerToken ? { headers: { 'x-owner-token': ownerToken } } : undefined,
        )
        if (!r.ok) throw new Error('HTTP ' + r.status)
        const data = await r.json()
        const list = Array.isArray(data) ? data : Array.isArray(data?.comments) ? data.comments : []
        setCommentsByPost((prev) =>
          JSON.stringify(prev[postId]) === JSON.stringify(list)
            ? prev
            : { ...prev, [postId]: list },
        )
        setCommentErrors((prev) => (prev[postId] ? { ...prev, [postId]: null } : prev))
      } catch {
        if (!silent) {
          setCommentErrors((prev) => ({ ...prev, [postId]: t('commentsLoadError') }))
        }
      } finally {
        if (!silent) {
          setLoadingComments((prev) => ({ ...prev, [postId]: false }))
        }
      }
    },
    [ownerToken, t],
  )

  const openCommentsFor = useCallback(
    (postId: string) => {
      setOpenComments((prev) => (prev[postId] ? prev : { ...prev, [postId]: true }))
      void loadComments(postId)
    },
    [loadComments],
  )

  const toggleComments = useCallback(
    (postId: string) => {
      setOpenComments((prev) => {
        const nextOpen = !prev[postId]
        if (nextOpen) void loadComments(postId)
        return { ...prev, [postId]: nextOpen }
      })
    },
    [loadComments],
  )

  return {
    openComments,
    commentsByPost,
    loadingComments,
    commentErrors,
    loadComments,
    openCommentsFor,
    toggleComments,
  }
}
