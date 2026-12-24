import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConversationGroup } from '../utils/chatConversations'

// Scroll positions survive ChatTab unmounting on tab switches. The
// conversation list and each conversation keep separate positions, so a
// thread's bottom scroll never lands on the list (or vice versa). Threads
// also remember their distance from the bottom, so a thread left at the
// latest message reopens at the latest message even if new ones arrived.
const chatListScrollPositions = new Map<string, number>()
const chatThreadScrollPositions = new Map<string, { top: number; bottomDistance: number }>()

function getDesktopThreadScroller() {
  if (typeof window === 'undefined' || window.innerWidth < 1024) return null
  return document.getElementById('musbook-chat-thread-scroll')
}

export function useChatScroll({
  activeGroup,
  activeAdminGroup,
  isAdmin,
  chatView,
  activeFocusedMessageId,
  focusedMessageNonce,
}: {
  activeGroup: ConversationGroup | null
  activeAdminGroup: { partnerId: string } | null
  isAdmin: boolean
  chatView: 'private' | 'moderator'
  activeFocusedMessageId: string | null
  focusedMessageNonce: number
}) {
  const [showScrollDown, setShowScrollDown] = useState(false)
  const [newIncomingWhileUp, setNewIncomingWhileUp] = useState(0)
  const isAtBottomRef = useRef(true)
  const jumpedNonceRef = useRef(0)
  const prevThreadStateRef = useRef<{ partnerId: string | null; msgCount: number }>({
    partnerId: null,
    msgCount: 0,
  })
  const activePartnerId = activeGroup?.partnerId || null
  const activeMsgCount = activeGroup?.messages.length || 0

  const scrollViewKey = activeGroup
    ? `thread:private:${activeGroup.partnerId}`
    : isAdmin && chatView === 'moderator'
      ? activeAdminGroup
        ? `thread:moderator:${activeAdminGroup.partnerId}`
        : 'list:moderator'
      : 'list:private'
  const scrollViewKeyRef = useRef(scrollViewKey)
  // While a view is mounting/transitioning, the browser may clamp the old
  // view's scroll position; those scroll events must not overwrite the
  // incoming view's saved position before it is restored.
  const restoringScrollRef = useRef(true)

  const saveScrollPosition = useCallback((key: string) => {
    if (typeof window === 'undefined') return
    if (key.startsWith('thread:')) {
      const scroller = getDesktopThreadScroller()
      chatThreadScrollPositions.set(key, scroller ? {
        top: scroller.scrollTop,
        bottomDistance: Math.max(0, scroller.scrollHeight - (scroller.scrollTop + scroller.clientHeight)),
      } : {
        top: window.scrollY,
        bottomDistance: Math.max(
          0,
          document.documentElement.scrollHeight - (window.scrollY + window.innerHeight),
        ),
      })
    } else {
      chatListScrollPositions.set(key, window.scrollY)
    }
  }, [])

  // Call before every list <-> thread (or private <-> moderator) switch:
  // save the outgoing view, then arm the restore guard for the incoming one.
  const beginScrollTransition = useCallback(
    (nextKey: string) => {
      saveScrollPosition(scrollViewKeyRef.current)
      if (nextKey === scrollViewKeyRef.current) return
      scrollViewKeyRef.current = nextKey
      restoringScrollRef.current = true
    },
    [saveScrollPosition],
  )

  // Continuously remember the current view's position (covers leaving via
  // the bottom navbar, which unmounts ChatTab without a click handler here).
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onScroll = () => {
      if (restoringScrollRef.current) return
      saveScrollPosition(scrollViewKeyRef.current)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      document.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [saveScrollPosition])

  // Restore the incoming view's own position: list where it was left,
  // thread where it was left (or at the latest message if it was at the
  // bottom / never opened). A focused notification message wins.
  useEffect(() => {
    scrollViewKeyRef.current = scrollViewKey
    restoringScrollRef.current = true
    const hasFocusedTarget = Boolean(
      activeFocusedMessageId && activeGroup?.messages.some((m) => m.id === activeFocusedMessageId),
    )
    if (hasFocusedTarget) {
      const timer = window.setTimeout(() => { restoringScrollRef.current = false }, 500)
      return () => window.clearTimeout(timer)
    }
    const restore = () => {
      const scroller = scrollViewKey.startsWith('thread:') ? getDesktopThreadScroller() : null
      const maxTop = scroller
        ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
        : Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      let target: number
      if (scrollViewKey.startsWith('thread:')) {
        const saved = chatThreadScrollPositions.get(scrollViewKey)
        target = !saved || saved.bottomDistance <= 120 ? maxTop : Math.min(saved.top, maxTop)
      } else {
        target = Math.min(chatListScrollPositions.get(scrollViewKey) ?? 0, maxTop)
      }
      if (scroller) scroller.scrollTo({ top: target, behavior: 'auto' })
      else window.scrollTo({ top: target, behavior: 'auto' })
    }
    const frame = window.requestAnimationFrame(() => window.requestAnimationFrame(restore))
    const timer = window.setTimeout(() => {
      restore()
      restoringScrollRef.current = false
    }, 120)
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer) }
    // activeGroup identity changes on every chat poll; only the view key and
    // the focused target should trigger a restore.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollViewKey, activeFocusedMessageId])

  const scrollToLatest = useCallback((behavior: ScrollBehavior = 'smooth') => {
    if (typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const scroller = getDesktopThreadScroller()
        const targetTop = scroller
          ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
          : Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
        if (scroller) scroller.scrollTo({ top: targetTop, behavior })
        else window.scrollTo({ top: targetTop, behavior })
        isAtBottomRef.current = true
        setShowScrollDown(false)
        setNewIncomingWhileUp(0)
      })
    })
  }, [])

  // Track user's scroll position accurately before new messages arrive
  useEffect(() => {
    if (!activePartnerId || typeof window === 'undefined') return

    const updateScrollState = () => {
      const scroller = getDesktopThreadScroller()
      const distanceFromBottom = scroller
        ? scroller.scrollHeight - (scroller.scrollTop + scroller.clientHeight)
        : document.documentElement.scrollHeight - (window.scrollY + window.innerHeight)
      const nearBottom = distanceFromBottom <= 120
      isAtBottomRef.current = nearBottom
      setShowScrollDown(!nearBottom)
      if (nearBottom) {
        setNewIncomingWhileUp(0)
      }
    }

    updateScrollState()
    const scroller = getDesktopThreadScroller()
    window.addEventListener('scroll', updateScrollState, { passive: true })
    scroller?.addEventListener('scroll', updateScrollState, { passive: true })
    window.addEventListener('resize', updateScrollState, { passive: true })
    return () => {
      window.removeEventListener('scroll', updateScrollState)
      scroller?.removeEventListener('scroll', updateScrollState)
      window.removeEventListener('resize', updateScrollState)
    }
  }, [activePartnerId])

  // Handle opening thread vs incoming messages without yanking scrolled-up readers
  useEffect(() => {
    const prev = prevThreadStateRef.current
    if (!activePartnerId) {
      prevThreadStateRef.current = { partnerId: null, msgCount: 0 }
      return
    }

    const switchedThread = prev.partnerId !== activePartnerId
    const addedCount = switchedThread ? 0 : Math.max(0, activeMsgCount - prev.msgCount)
    prevThreadStateRef.current = { partnerId: activePartnerId, msgCount: activeMsgCount }

    if (switchedThread) {
      const hasFocusedTarget = Boolean(
        activeFocusedMessageId && activeGroup?.messages.some((m) => m.id === activeFocusedMessageId),
      )
      const savedThreadScroll = chatThreadScrollPositions.get(`thread:private:${activePartnerId}`)
      if (!hasFocusedTarget && !savedThreadScroll) {
        isAtBottomRef.current = true
        scrollToLatest('auto')
      } else if (!hasFocusedTarget && savedThreadScroll) {
        isAtBottomRef.current = savedThreadScroll.bottomDistance <= 120
      }
      return
    }

    if (addedCount > 0) {
      if (isAtBottomRef.current) {
        scrollToLatest('smooth')
      } else {
        setNewIncomingWhileUp((c) => c + addedCount)
        setShowScrollDown(true)
      }
    }
  }, [activePartnerId, activeMsgCount, scrollToLatest, activeGroup, activeFocusedMessageId])

  // Instant jump to the notification's message, no smooth scrolling.
  useEffect(() => {
    if (!activeFocusedMessageId || focusedMessageNonce === 0) return
    if (jumpedNonceRef.current === focusedMessageNonce) return
    if (!activeGroup?.messages.some((m) => m.id === activeFocusedMessageId)) return
    jumpedNonceRef.current = focusedMessageNonce
    const jump = () => {
      document
        .getElementById(`chat-message-${activeFocusedMessageId}`)
        ?.scrollIntoView({ behavior: 'auto', block: 'center' })
    }
    const raf = requestAnimationFrame(jump)
    const timer = window.setTimeout(jump, 400)
    return () => { cancelAnimationFrame(raf); window.clearTimeout(timer) }
  }, [activeGroup, activeFocusedMessageId, focusedMessageNonce])

  return {
    showScrollDown,
    setShowScrollDown,
    newIncomingWhileUp,
    setNewIncomingWhileUp,
    beginScrollTransition,
    isAtBottomRef,
    scrollToLatest,
  }
}
