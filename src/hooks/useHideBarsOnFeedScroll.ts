import { useEffect, useRef } from 'react'
import gsap from 'gsap'

export function useHideBarsOnFeedScroll({
  tab,
  ownerSession,
  setFeedSortMenuOpen,
}: {
  tab: string
  ownerSession: unknown
  setFeedSortMenuOpen: (open: boolean) => void
}) {
  const bottomNavRef = useRef<HTMLElement | null>(null)
  const topHeaderRef = useRef<HTMLElement | null>(null)
  const bottomNavVisibleRef = useRef(true)

  useEffect(() => {
    const nav = bottomNavRef.current
    const header = topHeaderRef.current
    if (!nav) return
    let anchorY = window.scrollY
    let direction = 0
    // Cache-elt xmas elemek: kapcsoláskor nincs DOM-keresés görgetés közben.
    const xmasTop = document.querySelectorAll('[data-xmas-top]')
    const ignoreScrollUntil = window.performance.now() + 900

    const setVisible = (visible: boolean) => {
      if (bottomNavVisibleRef.current === visible) return
      bottomNavVisibleRef.current = visible
      gsap.to(nav, {
        yPercent: visible ? 0 : 110,
        duration: 0.38,
        ease: visible ? 'power3.out' : 'power3.inOut',
        overwrite: 'auto',
      })
      if (header) {
        gsap.to(header, {
          yPercent: visible ? 0 : -110,
          duration: 0.38,
          ease: visible ? 'power3.out' : 'power3.inOut',
          overwrite: 'auto',
        })
      }
      // Xmas réteg: fejléc nélkül a fejléc helyére (felső 56px sávba)
      // húzódik animálva, hogy ne üljön rá a feed tartalmára.
      if (xmasTop.length) {
        gsap.to(xmasTop, {
          y: visible ? 0 : -54,
          duration: 0.38,
          ease: visible ? 'power3.out' : 'power3.inOut',
          overwrite: 'auto',
          force3D: true,
        })
      }
      if (!visible) setFeedSortMenuOpen(false)
    }

    bottomNavVisibleRef.current = true
    gsap.set(nav, { yPercent: 0 })
    if (header) gsap.set(header, { yPercent: 0 })
    gsap.set(xmasTop, { y: 0 })

    // Header and bottom navigation hide on scroll only in the feed.
    // Every other screen keeps both bars visible.
    if (tab !== 'feed') return

    const onScroll = () => {
      const y = Math.max(0, window.scrollY)
      if (window.performance.now() < ignoreScrollUntil) {
        anchorY = y
        direction = 0
        return
      }
      const delta = y - anchorY
      const nextDirection = delta > 2 ? 1 : delta < -2 ? -1 : direction

      if (nextDirection !== direction) {
        direction = nextDirection
        anchorY = y
        return
      }

      if (y < 80) {
        setVisible(true)
        anchorY = y
      } else if (direction > 0 && delta > 24 && y > 140) {
        setVisible(false)
        anchorY = y
      } else if (direction < 0 && delta < -12) {
        setVisible(true)
        anchorY = y
      }
    }

    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      gsap.killTweensOf(nav)
      if (header) gsap.killTweensOf(header)
      gsap.killTweensOf(xmasTop)
    }
  }, [tab, ownerSession, setFeedSortMenuOpen])

  return { bottomNavRef, topHeaderRef }
}
