import { useCallback, useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { OwnerNotification } from '../components/NotificationsTab'
import type { ChatMessage, PostItem } from '../types'
import type { TabId } from './useAppNavigation'

export function useNotificationModal({
  ownerToken,
  chats,
  myMuseId,
  setTab,
  setSelectedMuseId,
  selectedMuseIdRef,
  openCommentsFor,
  loadComments,
  setNotificationUnread,
}: {
  ownerToken: string
  chats: ChatMessage[]
  myMuseId: string | null
  setTab: Dispatch<SetStateAction<TabId>>
  setSelectedMuseId: Dispatch<SetStateAction<string | null>>
  selectedMuseIdRef: MutableRefObject<string | null>
  openCommentsFor: (postId: string) => void
  loadComments: (postId: string, silent?: boolean) => Promise<void>
  setNotificationUnread: Dispatch<SetStateAction<number>>
}) {
  const [notificationPostModal, setNotificationPostModal] = useState<{
    item: OwnerNotification
    post: PostItem | null
    targetCommentId: string | null
    nonce: number
    loading: boolean
    error: boolean
    returnScrollY: number
  } | null>(null)
  const [focusedChat, setFocusedChat] = useState<{ partnerId: string | null; messageId: string; nonce: number } | null>(null)

  const handleNotificationUnreadCount = useCallback((count: number) => setNotificationUnread(count), [setNotificationUnread])
  const closeNotificationPostModal = useCallback((useHistory = true) => {
    setNotificationPostModal((current) => {
      if (!current) return null
      if (useHistory && window.history.state?.musbookPostModal === current.nonce) {
        window.history.back()
        return current
      }
      return null
    })
  }, [])
  const markCommunityNotificationRead = useCallback(async (item: OwnerNotification) => {
    if (!ownerToken) return false
    try {
      const r = await fetch('/api/owner/notifications/read', {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id }),
      })
      const data = r.ok ? await r.json().catch(() => null) : null
      if (!data) return false
      if (typeof data.unreadCount === 'number') setNotificationUnread(data.unreadCount)
      return true
    } catch {
      return false
    }
  }, [ownerToken, setNotificationUnread])
  const handleOpenNotification = useCallback(async (item: OwnerNotification, reuseNonce?: number, reuseReturnScrollY?: number): Promise<boolean> => {
    if (item.category === 'private' || item.category === 'moderation' || (item.sourceType === 'chat' && item.sourceId)) {
      // Open the actual conversation and jump straight to that message.
      // Only then is the notification read.
      const message = item.sourceId ? chats.find((m) => m.id === item.sourceId) : null
      const partnerId = message
        ? (message.fromId === myMuseId ? message.toId : message.fromId)
        : item.actor?.id || null
      if (!partnerId && !item.sourceId) return false
      if (item.sourceId) setFocusedChat({ partnerId, messageId: item.sourceId, nonce: Date.now() })
      setTab('chat')
      return markCommunityNotificationRead(item)
    }
    if (item.category === 'friend') {
      // Accepted/rejected: opening the profile clears it. A pending
      // request stays unread until a decision; the server refuses a
      // generic read for it, so do not even ask.
      const identifier = item.actor?.username || item.actor?.id
      if (identifier) setSelectedMuseId(identifier)
      else setTab('profile')
      if (item.kind === 'friend_request' && item.friendStatus === 'pending') return false
      if (!identifier) return false
      try {
        const profile = await fetch(`/api/muses/${encodeURIComponent(identifier)}`, {
          headers: ownerToken ? { 'x-owner-token': ownerToken } : {},
        })
        if (!profile.ok) return false
      } catch {
        return false
      }
      return markCommunityNotificationRead(item)
    }
    if (!item.postId) return false
    const nonce = reuseNonce ?? Date.now()
    const targetCommentId = item.sourceType === 'comment' && item.sourceId ? item.sourceId : null
    setNotificationPostModal({
      item,
      post: null,
      targetCommentId,
      nonce,
      loading: true,
      error: false,
      returnScrollY: reuseReturnScrollY ?? window.scrollY,
    })
    try {
      const r = await fetch(`/api/posts/${item.postId}`, {
        headers: ownerToken ? { 'x-owner-token': ownerToken } : {},
      })
      const data = r.ok ? await r.json().catch(() => null) : null
      if (!data?.post) throw new Error('post unavailable')
      setNotificationPostModal((current) =>
        current?.nonce === nonce ? { ...current, post: data.post, loading: false } : current,
      )
      openCommentsFor(item.postId)
      // The post actually loaded and opened: now it may become read.
      return markCommunityNotificationRead(item)
    } catch {
      setNotificationPostModal((current) =>
        current?.nonce === nonce ? { ...current, loading: false, error: true } : current,
      )
      return false
    }
  }, [ownerToken, openCommentsFor, chats, myMuseId, markCommunityNotificationRead, setSelectedMuseId, setTab])

  // Full-screen notification post modal: browser/Android back closes the
  // modal instead of leaving Musbook. Underlying tab and scroll stay put.
  const notificationPostModalNonce = notificationPostModal?.nonce
  const notificationPostModalReturnScrollY = notificationPostModal?.returnScrollY
  useEffect(() => {
    if (notificationPostModalNonce == null || notificationPostModalReturnScrollY == null) return
    const nonce = notificationPostModalNonce
    const returnScrollY = notificationPostModalReturnScrollY
    if (window.history.state?.musbookPostModal !== nonce) {
      window.history.pushState({ musbookPostModal: nonce }, '', window.location.href)
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onPop = () => {
      if (selectedMuseIdRef.current) {
        setSelectedMuseId(null)
        window.history.pushState({ musbookPostModal: nonce }, '', window.location.href)
        return
      }
      setNotificationPostModal((current) => (current?.nonce === nonce ? null : current))
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !selectedMuseIdRef.current) closeNotificationPostModal()
    }
    window.addEventListener('popstate', onPop)
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('keydown', onKey)
      window.scrollTo({ top: returnScrollY, behavior: 'auto' })
    }
  }, [notificationPostModalNonce, notificationPostModalReturnScrollY, closeNotificationPostModal, selectedMuseIdRef, setSelectedMuseId])

  useEffect(() => {
    const postId = notificationPostModal?.post?.id
    if (!postId) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadComments(postId, true)
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [notificationPostModal?.post?.id, loadComments])

  const openPostById = useCallback((postId: string) => {
    void handleOpenNotification({
      id: `story-post:${postId}`,
      category: 'comment',
      actor: null,
      senderName: null,
      text: null,
      emoji: null,
      postId,
      sourceType: 'post',
      sourceId: postId,
      important: false,
      createdAt: Date.now(),
    })
  }, [handleOpenNotification])

  return {
    notificationPostModal,
    openPostById,
    focusedChat,
    setFocusedChat,
    handleNotificationUnreadCount,
    closeNotificationPostModal,
    handleOpenNotification,
  }
}
