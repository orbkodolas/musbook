import { useEffect, useRef, useState } from 'react'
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
  const [barsVisible, setBarsVisible] = useState(true)

  useEffect(() => {
    const nav = bottomNavRef.current
    const header = topHeaderRef.current
    if (!nav) return
    let anchorY = window.scrollY
    let direction = 0
    // Cache-elt xmas elemek: kapcsoláskor nincs DOM-keresés görgetés közben.
    const xmasTop = document.querySelectorAll('[data-xmas-top]')
    const feedSortFloating = document.querySelectorAll('[data-feed-sort-floating]')
    const ignoreScrollUntil = window.performance.now() + 900

    const setVisible = (visible: boolean) => {
      if (bottomNavVisibleRef.current === visible) return
      bottomNavVisibleRef.current = visible
      setBarsVisible(visible)
      window.dispatchEvent(new CustomEvent('musbook-bars-visible', { detail: visible }))
      const floatingNavbar = (() => { try { return localStorage.getItem('musbook-navbar-style') !== 'fixed' } catch { return true } })()
      gsap.to(nav, {
        yPercent: visible || floatingNavbar ? 0 : 110,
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
      const currentFeedSortFloating = document.querySelectorAll('[data-feed-sort-floating]')
      currentFeedSortFloating.forEach((element) => {
        element.classList.toggle('feed-sort-floating-blur', !visible)
        if (!visible) {
          const ripple = element.querySelector('.report-submit-ripple')
          const blur = element.querySelector('.report-option-blur')
          if (ripple) { const rippleElement = ripple as HTMLElement; rippleElement.style.setProperty('--tap-x', '50%'); rippleElement.style.setProperty('--tap-y', '50%'); gsap.fromTo(ripple, { opacity: 1, xPercent: -50, yPercent: -50, scale: 0.02 }, { opacity: 0, xPercent: -50, yPercent: -50, scale: 1, duration: 1.26, ease: 'power2.out', overwrite: 'auto' }) }
          if (blur) gsap.fromTo(blur, { opacity: 0 }, { opacity: 1, duration: 0.5, delay: 0.25, ease: 'power2.out', overwrite: 'auto', onComplete: () => gsap.to(blur, { opacity: 0, duration: 0.35 }) })
        }
      })
      if (currentFeedSortFloating.length) gsap.to(currentFeedSortFloating, { y: visible ? 0 : floatingNavbar ? 8 : 68, opacity: 1, duration: 0.38, ease: visible ? 'power3.out' : 'power3.inOut', overwrite: 'auto', force3D: true })
      if (!visible) setFeedSortMenuOpen(false)
    }

    bottomNavVisibleRef.current = true
    setBarsVisible(true)
    gsap.set(nav, { yPercent: 0 })
    if (header) gsap.set(header, { yPercent: 0 })
    gsap.set(xmasTop, { y: 0 })
    gsap.set(feedSortFloating, { y: 0, opacity: 1 })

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
      gsap.killTweensOf(feedSortFloating)
    }
  }, [tab, ownerSession, setFeedSortMenuOpen])

  return { bottomNavRef, topHeaderRef, barsVisible }
}
