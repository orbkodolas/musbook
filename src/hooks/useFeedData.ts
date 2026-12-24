import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { fetchJsonWithEtag } from '../utils/queryFetch'
import type { PostItem } from '../types'

export type FeedSort = 'personal' | 'priority' | 'recent'

export function useFeedData({
  ownerToken,
  pathname,
  hasMuse,
  tab,
  tabScrollRef,
}: {
  ownerToken: string
  pathname: string
  hasMuse: boolean
  tab: string
  tabScrollRef: MutableRefObject<Partial<Record<string, number>>>
}) {
  const [posts, setPosts] = useState<PostItem[]>([])
  const [postsLoadedOnce, setPostsLoadedOnce] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchPosts, setSearchPosts] = useState<PostItem[] | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [hashtagStats, setHashtagStats] = useState<Array<{
    rank: number
    tag: string
    key: string
    postCount: number
    sharePercent: number
    postsLast7Days: number
    postsPerDayLast7Days: number
  }>>([])
  const [feedSort, setFeedSort] = useState<'personal' | 'priority' | 'recent'>(() => {
    try {
      const saved = window.localStorage.getItem('musbook-feed-sort')
      return saved === 'priority' || saved === 'recent' || saved === 'personal' ? saved : 'personal'
    } catch {
      return 'personal'
    }
  })
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem('musbook-recent-searches') || '[]')
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string').slice(0, 8) : []
    } catch {
      return []
    }
  })
  const [hasMorePosts, setHasMorePosts] = useState(true)
  const [nextBefore, setNextBefore] = useState<number | string | null>(null)
  const [nextOffset, setNextOffset] = useState<number>(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const hasPagedRef = useRef(false)
  const lastFeedFetchRef = useRef(0)
  const lastHashtagFetchRef = useRef(0)
  const effectiveFeedSortRef = useRef<'priority' | 'recent'>('priority')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchDraft, setSearchDraft] = useState('')

  const changeFeedSort = useCallback((nextSort: 'personal' | 'priority' | 'recent') => {
    if (nextSort === feedSort) return
    hasPagedRef.current = false
    setHasMorePosts(true)
    setNextBefore(null)
    setNextOffset(0)
    setLoadingMore(false)
    tabScrollRef.current.feed = 0
    if (nextSort !== 'personal') effectiveFeedSortRef.current = nextSort
    setFeedSort(nextSort)
    try { window.localStorage.setItem('musbook-feed-sort', nextSort) } catch {}
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [feedSort, tabScrollRef])

  const submitSearch = useCallback((rawQuery: string) => {
    const query = rawQuery.trim()
    if (!query) {
      setSearchQuery('')
      setSearchPosts(null)
      setSearchLoading(false)
      setSearchOpen(false)
      return
    }
    setSearchQuery(query)
    setSearchLoading(true)
    setSearchOpen(false)
    setRecentSearches((previous) => {
      const next = [query, ...previous.filter((item) => item.toLowerCase() !== query.toLowerCase())].slice(0, 8)
      try { window.localStorage.setItem('musbook-recent-searches', JSON.stringify(next)) } catch {}
      return next
    })
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [])

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    setSearchDraft('')
  }, [])

  useEffect(() => {
    if (!searchOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previousOverflow }
  }, [searchOpen])

  const loadPosts = useCallback(async (force = false) => {
    if (!force && Date.now() - lastFeedFetchRef.current < 15_000) return
    try {
      const sortQuery = feedSort === 'personal' ? '' : `&sort=${feedSort}`
      const data = await fetchJsonWithEtag<unknown>(
        `feed:${feedSort}`,
        `/api/posts?paginated=1&limit=20${sortQuery}`,
        ownerToken ? { 'x-owner-token': ownerToken } : {},
      )
      lastFeedFetchRef.current = Date.now()
      setPostsLoadedOnce(true)
      const page = (Array.isArray(data) ? { posts: data } : data) as { posts?: PostItem[]; sort?: string; hasMore?: boolean; nextBefore?: string | null; nextOffset?: number }
      if (page.sort === 'priority' || page.sort === 'recent') effectiveFeedSortRef.current = page.sort
      const fresh: PostItem[] = Array.isArray(page.posts) ? page.posts : []
      setPosts((prev) => {
        if (!hasPagedRef.current) {
          return JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh
        }
        const freshIds = new Set(fresh.map((p) => p.id))
        const older = prev.filter((p) => !freshIds.has(p.id))
        const merged = [...fresh, ...older]
        return JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged
      })
      if (!hasPagedRef.current) {
        setHasMorePosts(Boolean(page.hasMore))
        setNextBefore(page.nextBefore ?? null)
        setNextOffset(Number(page.nextOffset ?? fresh.length))
      }
    } catch {
      // silent background refresh failure
    }
  }, [ownerToken, feedSort])

  const loadMorePosts = async () => {
    if (loadingMore) return
    const activeSort = feedSort === 'personal' ? effectiveFeedSortRef.current : feedSort
    if (activeSort === 'recent' && !nextBefore) return
    if (activeSort === 'priority' && nextOffset <= 0) return
    setLoadingMore(true)
    try {
      const sortQuery = feedSort === 'personal' ? '' : `&sort=${feedSort}`
      const cursorQuery =
        activeSort === 'priority'
          ? `offset=${encodeURIComponent(String(nextOffset))}`
          : `before=${encodeURIComponent(String(nextBefore))}`
      const r = await fetch(
        `/api/posts?paginated=1&limit=20${sortQuery}&${cursorQuery}`,
        ownerToken ? { headers: { 'x-owner-token': ownerToken } } : undefined,
      )
      if (!r.ok) return
      const data = await r.json()
      const more: PostItem[] = Array.isArray(data?.posts) ? data.posts : []
      hasPagedRef.current = true
      setPosts((prev) => {
        const existing = new Set(prev.map((p) => p.id))
        return [...prev, ...more.filter((p) => !existing.has(p.id))]
      })
      setHasMorePosts(Boolean(data?.hasMore))
      setNextBefore(data?.nextBefore ?? null)
      setNextOffset(Number(data?.nextOffset ?? nextOffset + more.length))
    } finally {
      setLoadingMore(false)
    }
  }

  // Feed polling
  useEffect(() => {
    if (pathname.startsWith('/join') || !hasMuse || tab !== 'feed') return
    void loadPosts()

    const syncFeed = () => {
      if (document.visibilityState === 'visible') void loadPosts(true)
    }
    const timer = window.setInterval(syncFeed, 20_000)
    document.addEventListener('visibilitychange', syncFeed)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncFeed)
    }
  }, [pathname, hasMuse, tab, loadPosts])

  useEffect(() => {
    if (tab !== 'feed' || !hasMuse) return
    if (Date.now() - lastHashtagFetchRef.current < 5 * 60_000) return
    let cancelled = false
    fetchJsonWithEtag<{ hashtagStats?: unknown }>('hashtags', '/api/hashtags', ownerToken ? { 'x-owner-token': ownerToken } : {})
      .then((data) => {
        if (!cancelled) {
          lastHashtagFetchRef.current = Date.now()
          setHashtagStats(Array.isArray(data?.hashtagStats) ? data.hashtagStats as typeof hashtagStats : [])
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [tab, ownerToken, hasMuse])

  useEffect(() => {
    const q = searchQuery.trim()
    if (!hasMuse) return
    if (!q) return
    const timer = window.setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}&limit=50`, ownerToken ? { headers: { 'x-owner-token': ownerToken } } : undefined)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => setSearchPosts(Array.isArray(data?.posts) ? data.posts : []))
        .catch(() => setSearchPosts([]))
        .finally(() => setSearchLoading(false))
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchQuery, ownerToken, hasMuse])

  return {
    posts,
    setPosts,
    postsLoadedOnce,
    searchQuery,
    setSearchQuery,
    searchPosts,
    searchLoading,
    setSearchLoading,
    hashtagStats,
    feedSort,
    searchOpen,
    setSearchOpen,
    searchDraft,
    setSearchDraft,
    recentSearches,
    setRecentSearches,
    hasMorePosts,
    loadingMore,
    lastFeedFetchRef,
    lastHashtagFetchRef,
    changeFeedSort,
    submitSearch,
    closeSearch,
    loadPosts,
    loadMorePosts,
  }
}
