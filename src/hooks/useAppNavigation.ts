import { useCallback, useEffect, useRef, useState } from 'react'

export type TabId = 'feed' | 'chat' | 'idea-box' | 'notifications' | 'ask' | 'profile' | 'kofi'

export function useAppNavigationState() {
  const [pathname, setPathname] = useState(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/',
  )

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const [tab, setTab] = useState<TabId>(() => {
    if (typeof window === 'undefined') return 'feed'
    if (new URLSearchParams(window.location.search).get('push') === 'notifications') return 'notifications'
    const hashTab = window.location.hash.replace('#', '')
    return hashTab === 'chat' || hashTab === 'idea-box' || hashTab === 'notifications' || hashTab === 'ask' || hashTab === 'profile' || hashTab === 'kofi'
      ? hashTab
      : 'feed'
  })
  const [exitToastVisible, setExitToastVisible] = useState(false)
  const lastRootBackRef = useRef(0)
  const tabRef = useRef<TabId>('feed')
  useEffect(() => {
    tabRef.current = tab
    if (window.location.pathname !== '/') return
    const url = new URL(window.location.href)
    url.hash = tab === 'feed' ? '' : tab
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }, [tab])
  const tabScrollRef = useRef<Partial<Record<TabId, number>>>({})
  const pendingTabScrollRef = useRef<number | null>(null)

  return {
    pathname,
    setPathname,
    tab,
    setTab,
    exitToastVisible,
    setExitToastVisible,
    lastRootBackRef,
    tabRef,
    tabScrollRef,
    pendingTabScrollRef,
  }
}

export type AppNavigationState = ReturnType<typeof useAppNavigationState>

export function useAppNavigationHistory({
  navigation,
  hasOwnerSession,
  searchOpen,
  selectedMuseId,
  setSearchOpen,
  setSelectedMuseId,
}: {
  navigation: AppNavigationState
  hasOwnerSession: boolean
  searchOpen: boolean
  selectedMuseId: string | null
  setSearchOpen: (open: boolean) => void
  setSelectedMuseId: (id: string | null) => void
}) {
  const {
    setPathname,
    tab,
    setTab,
    setExitToastVisible,
    lastRootBackRef,
    tabRef,
    tabScrollRef,
    pendingTabScrollRef,
  } = navigation

  useEffect(() => {
    if (!searchOpen && !selectedMuseId) return
    if (!window.history.state?.musbookOverlay) {
      window.history.pushState({ musbookOverlay: true }, '', window.location.href)
    }
    const onPop = () => {
      if (selectedMuseId) setSelectedMuseId(null)
      else setSearchOpen(false)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [searchOpen, selectedMuseId, setSearchOpen, setSelectedMuseId])

  const navigateTo = useCallback((nextPath: string) => {
    window.history.pushState({}, '', nextPath)
    setPathname(nextPath)
    window.scrollTo({ top: 0 })
  }, [setPathname])

  const switchTab = useCallback((nextTab: TabId) => {
    if (nextTab === tab) return
    tabScrollRef.current[tab] = window.scrollY
    // Chat has separate scroll positions for its list and each conversation,
    // restored by ChatTab itself; a single tab-level position would apply a
    // conversation's bottom scroll to the conversation list.
    pendingTabScrollRef.current =
      nextTab === 'chat' && hasOwnerSession ? null : tabScrollRef.current[nextTab] ?? 0
    window.history.pushState({ musbookTab: nextTab }, '', window.location.href)
    setTab(nextTab)
  }, [tab, hasOwnerSession, pendingTabScrollRef, setTab, tabScrollRef])

  useEffect(() => {
    if (pendingTabScrollRef.current == null) return
    const target = pendingTabScrollRef.current
    pendingTabScrollRef.current = null
    const restore = () => window.scrollTo({ top: target, behavior: 'auto' })
    const frame = window.requestAnimationFrame(() => window.requestAnimationFrame(restore))
    const timer = window.setTimeout(restore, 120)
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer) }
  }, [tab, pendingTabScrollRef])

  const previousPathnameRef = useRef(
    typeof window !== 'undefined' ? window.location.pathname : '/',
  )
  useEffect(() => {
    previousPathnameRef.current = navigation.pathname
  }, [navigation.pathname])

  useEffect(() => {
    // The root back-trap (double-back to exit) only belongs on the platform
    // root. On subpages like /privacy or /terms it would swallow the back
    // navigation and duplicate the subpage history entry, so the legal
    // page's Back button could never return to the platform.
    if (
      window.location.pathname === '/' &&
      !window.history.state?.musbookTab &&
      !window.history.state?.musbookRoot
    ) {
      window.history.replaceState({ musbookRoot: true }, '', window.location.href)
      window.history.pushState({ musbookRoot: true }, '', window.location.href)
    }
    const onPop = (event: PopStateEvent) => {
      const fromPathname = previousPathnameRef.current
      previousPathnameRef.current = window.location.pathname
      if (fromPathname !== '/' || window.location.pathname !== '/') return
      const state = event.state || {}
      if (state.musbookPostModal || state.musbookChatThread || state.musbookOverlay) return
      if (state.musbookTab) {
        setSearchOpen(false)
        setSelectedMuseId(null)
        tabScrollRef.current[tabRef.current] = window.scrollY
        pendingTabScrollRef.current = state.musbookTab === 'chat' ? null : tabScrollRef.current[state.musbookTab as TabId] ?? 0
        setTab(state.musbookTab as TabId)
        return
      }
      if (tabRef.current !== 'feed') {
        tabScrollRef.current[tabRef.current] = window.scrollY
        pendingTabScrollRef.current = tabScrollRef.current.feed ?? 0
        setTab('feed')
        window.history.pushState({ musbookRoot: true }, '', window.location.href)
        return
      }
      const now = Date.now()
      if (now - lastRootBackRef.current < 2000) {
        window.history.back()
        return
      }
      lastRootBackRef.current = now
      setExitToastVisible(true)
      window.setTimeout(() => setExitToastVisible(false), 2000)
      window.history.pushState({ musbookRoot: true }, '', window.location.href)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [lastRootBackRef, pendingTabScrollRef, setExitToastVisible, setSearchOpen, setSelectedMuseId, setTab, tabRef, tabScrollRef])

  return { navigateTo, switchTab }
}
