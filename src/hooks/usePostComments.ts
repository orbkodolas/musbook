import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CommentItem } from '../types'

export function usePostComments(_ownerSessionActive: boolean) {
  const { t } = useTranslation()
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({})
  const [commentsByPost, setCommentsByPost] = useState<Record<string, CommentItem[]>>({})
  const [loadingComments, setLoadingComments] = useState<Record<string, boolean>>({})
  const [loadedComments, setLoadedComments] = useState<Record<string, boolean>>({})
  const [hasMoreComments, setHasMoreComments] = useState<Record<string, boolean>>({})
  const [commentErrors, setCommentErrors] = useState<Record<string, string | null>>({})
  const [loadingReplies, setLoadingReplies] = useState<Record<string, boolean>>({})
  const offsetsRef = useRef<Record<string, number>>({})

  const streamPage = useCallback(async (postId: string, offset: number, parentId?: string) => {
    const params = new URLSearchParams({ stream: '1', limit: '30', offset: String(offset) })
    if (parentId) params.set('parentId', parentId)
    const response = await fetch(`/api/posts/${postId}/comments?${params}`, { credentials: 'include' })
    if (!response.ok || !response.body) throw new Error('stream failed')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let meta: { total?: number; hasMore?: boolean } = {}
    let pending: CommentItem[] = []
    let flushTimer: number | null = null
    const flush = () => {
      flushTimer = null
      const batch = pending
      pending = []
      if (!batch.length) return
      setCommentsByPost((prev) => {
        const current = prev[postId] || []
        const known = new Set(current.map((item) => item.id))
        const fresh = batch.filter((item) => !known.has(item.id))
        if (!fresh.length) return prev
        return { ...prev, [postId]: [...current, ...fresh].sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0)) }
      })
    }
    const append = (comment: CommentItem) => {
      pending.push(comment)
      if (flushTimer == null) flushTimer = window.setTimeout(flush, 60)
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const item = JSON.parse(line)
          if (item.type === 'meta') meta = item
          else if (item.type === 'comment' && item.comment) append(item.comment)
          // One broken comment line is skipped; the rest of the stream continues.
        } catch { /* skip one broken line */ }
      }
    }
    if (flushTimer != null) window.clearTimeout(flushTimer)
    flush()
    return meta
  }, [])

  const loadComments = useCallback(
    async (postId: string, silent = false, mode: 'preview' | 'full' = 'full') => {
      setLoadingComments((prev) => ({ ...prev, [postId]: true }))
      if (!silent) setCommentErrors((prev) => ({ ...prev, [postId]: null }))
      try {
        if (mode === 'preview') {
          offsetsRef.current[postId] = 0
          // Keep cached comments on reopen.
        }
        const offset = offsetsRef.current[postId] || 0
        const meta = await streamPage(postId, offset)
        offsetsRef.current[postId] = offset + 30
        setLoadedComments((prev) => ({ ...prev, [postId]: true }))
        setHasMoreComments((prev) => ({ ...prev, [postId]: Boolean(meta.hasMore) }))
        setCommentErrors((prev) => ({ ...prev, [postId]: null }))
      } catch {
        if (!silent) setCommentErrors((prev) => ({ ...prev, [postId]: t('commentsLoadError') }))
      } finally {
        setLoadingComments((prev) => ({ ...prev, [postId]: false }))
      }
    },
    [streamPage, t],
  )

  const loadReplies = useCallback(async (postId: string, parentId: string) => {
    setLoadingReplies((prev) => ({ ...prev, [parentId]: true }))
    try { await streamPage(postId, 0, parentId) } catch { /* replies can be retried by tapping again */ }
    finally { setLoadingReplies((prev) => ({ ...prev, [parentId]: false })) }
  }, [streamPage])

  const openCommentsFor = useCallback(
    (postId: string) => {
      setOpenComments((prev) => (prev[postId] ? prev : { ...prev, [postId]: true }))
      void loadComments(postId, false, 'preview')
    },
    [loadComments],
  )

  const toggleComments = useCallback(
    (postId: string) => {
      setOpenComments((prev) => {
        const nextOpen = !prev[postId]
        if (nextOpen) window.setTimeout(() => void loadComments(postId, false, 'preview'), 560)
        return { ...prev, [postId]: nextOpen }
      })
    },
    [loadComments],
  )

  const addComment = useCallback((postId: string, comment: CommentItem) => {
    setCommentsByPost((prev) => {
      const current = prev[postId] || []
      if (current.some((item) => item.id === comment.id)) return prev
      return {
        ...prev,
        [postId]: [...current, comment].sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0)),
      }
    })
  }, [])

  return {
    addComment,
    openComments,
    commentsByPost,
    loadingComments,
    loadedComments,
    hasMoreComments,
    commentErrors,
    loadComments,
    loadReplies,
    loadingReplies,
    openCommentsFor,
    toggleComments,
  }
}
