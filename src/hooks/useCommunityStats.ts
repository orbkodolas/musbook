import { useEffect, useState } from 'react'

export interface CommunityStats {
  muses: number
  posts: number
  comments: number
}

export function useCommunityStats(showStartScreen: boolean) {
  const [communityStats, setCommunityStats] = useState<CommunityStats | null>(null)

  // Live community counters on the start screen only.
  useEffect(() => {
    if (!showStartScreen) return
    let active = true
    const loadStats = async () => {
      try {
        const r = await fetch('/api/stats', { cache: 'no-store' })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const data = (await r.json()) as Partial<CommunityStats>
        const next: CommunityStats = {
          muses: Math.max(0, Math.floor(Number(data.muses) || 0)),
          posts: Math.max(0, Math.floor(Number(data.posts) || 0)),
          comments: Math.max(0, Math.floor(Number(data.comments) || 0)),
        }
        if (active) {
          setCommunityStats((prev) =>
            prev && prev.muses === next.muses && prev.posts === next.posts && prev.comments === next.comments
              ? prev
              : next,
          )
        }
      } catch {
        if (active) setCommunityStats(null)
      }
    }
    void loadStats()
    const sync = () => {
      if (document.visibilityState === 'visible') void loadStats()
    }
    const timer = window.setInterval(sync, 60_000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [showStartScreen])

  return communityStats
}
