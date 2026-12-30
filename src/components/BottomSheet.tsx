import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import gsap from 'gsap'

export default function BottomSheet({
  ariaLabel,
  onClose,
  children,
  panelClassName = '',
  backdropClassName = '',
  fitContent = false,
  contentScrolls = true,
  keyboardAware = false,
}: {
  ariaLabel: string
  onClose: () => void
  children: ReactNode | ((close: () => void) => ReactNode)
  panelClassName?: string
  backdropClassName?: string
  fitContent?: boolean
  // False when the child owns its layout (fixed header, its own scroll
  // area, sticky footer): the sheet then provides a bounded flex
  // column instead of wrapping the child in a second scroller, which
  // broke touch scrolling and pushed footers below the fold.
  contentScrolls?: boolean
  // Opt-in for sheets with a bottom composer: follow the visual
  // viewport so the on-screen keyboard cannot cover the composer.
  keyboardAware?: boolean
}) {
  const backdropRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const closingRef = useRef(false)
  const dragRef = useRef<{ startY: number; dy: number; pointerId: number; active: boolean; fromHandle: boolean } | null>(null)
  const [visualViewport, setVisualViewport] = useState<{ height: number; offsetTop: number } | null>(null)

  useEffect(() => {
    if (!keyboardAware || !window.visualViewport) return
    const viewport = window.visualViewport
    const update = () => setVisualViewport({ height: viewport.height, offsetTop: viewport.offsetTop })
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [keyboardAware])

  const close = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    const backdrop = backdropRef.current
    const panel = panelRef.current
    if (!panel) {
      onClose()
      return
    }
    if (backdrop) gsap.to(backdrop, { opacity: 0, duration: 0.26, ease: 'power2.out', overwrite: 'auto' })
    gsap.set(panel, { willChange: 'transform' })
    gsap.to(panel, {
      y: window.innerHeight,
      force3D: true,
      duration: 0.26,
      ease: 'power3.in',
      overwrite: 'auto',
      onComplete: onClose,
    })
  }, [onClose])

  // Layout effect: the off-screen start pose is set before first
  // paint, so the panel never flashes at its final position and then
  // jumps. Only transform/opacity animate; will-change exists only
  // for the duration of the slide and is cleared afterwards.
  useLayoutEffect(() => {
    const backdrop = backdropRef.current
    const panel = panelRef.current
    if (backdrop) backdrop.style.opacity = '1'
    if (panel) {
      gsap.fromTo(
        panel,
        { y: window.innerHeight, force3D: true, willChange: 'transform' },
        {
          y: 0,
          force3D: true,
          duration: 0.32,
          ease: 'power3.out',
          overwrite: 'auto',
          clearProps: 'transform,willChange',
        },
      )
    }
  }, [])

  const onHandlePointerDown = (event: React.PointerEvent) => {
    if (event.pointerType === 'touch') return
    if (closingRef.current) return
    const fromHandle = Boolean((event.target as HTMLElement).closest('[data-bottom-sheet-handle]'))
    dragRef.current = { startY: event.clientY, dy: 0, pointerId: event.pointerId, active: fromHandle, fromHandle }
    if (fromHandle) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }
  const onHandlePointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current
    const panel = panelRef.current
    if (!drag || !panel || event.pointerId !== drag.pointerId) return
    const rawDy = event.clientY - drag.startY
    if (!drag.active) {
      const scroller = panel.querySelector('[data-bottom-sheet-scroll]') as HTMLElement | null
      if (rawDy > 8 && (!scroller || scroller.scrollTop <= 0)) {
        drag.active = true
        drag.startY = event.clientY
        ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      } else if (rawDy < -8) {
        dragRef.current = null
        return
      } else return
    }
    drag.dy = Math.max(0, event.clientY - drag.startY)
    gsap.set(panel, { y: drag.dy, force3D: true })
    if (backdropRef.current) gsap.set(backdropRef.current, { opacity: Math.max(0.25, 1 - drag.dy / 320) })
  }
  const onHandlePointerUp = (event: React.PointerEvent) => {
    const drag = dragRef.current
    const panel = panelRef.current
    if (!drag || event.pointerId !== drag.pointerId) return
    dragRef.current = null
    if (drag.dy > 90) {
      close()
      return
    }
    if (panel) gsap.to(panel, { y: 0, duration: 0.22, ease: 'power3.out', overwrite: 'auto', clearProps: 'transform' })
    if (backdropRef.current) gsap.to(backdropRef.current, { opacity: 1, duration: 0.18, overwrite: 'auto' })
  }


  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    let startY = 0
    let dy = 0
    let active = false
    let decided = false
    const onStart = (event: TouchEvent) => {
      startY = event.touches[0].clientY
      dy = 0
      active = false
      decided = false
      const scroller = panel.querySelector('[data-bottom-sheet-scroll]') as HTMLElement | null
      if (scroller) scroller.style.touchAction = 'pan-y'
    }
    const onMove = (event: TouchEvent) => {
      const y = event.touches[0].clientY
      const rawDy = y - startY
      if (!decided && Math.abs(rawDy) > 3) {
        decided = true
        const scroller = panel.querySelector('[data-bottom-sheet-scroll]') as HTMLElement | null
        const fromHandle = Boolean((event.target as HTMLElement).closest('[data-bottom-sheet-handle]'))
        active = fromHandle || (rawDy > 0 && (!scroller || scroller.scrollTop <= 0))
        if (active) startY = y
      }
      if (!active) return
      event.preventDefault()
      dy = Math.max(0, y - startY)
      panel.style.transform = `translate3d(0, ${dy}px, 0)`
      if (backdropRef.current) backdropRef.current.style.opacity = String(Math.max(0.25, 1 - dy / 320))
    }
    const onEnd = () => {
      if (!active) return
      active = false
      if (dy > 90) close()
      else {
        gsap.to(panel, { y: 0, duration: 0.22, ease: 'power3.out', overwrite: 'auto', clearProps: 'transform' })
        if (backdropRef.current) backdropRef.current.style.opacity = '1'
      }
    }
    panel.addEventListener('touchstart', onStart, { passive: true })
    panel.addEventListener('touchmove', onMove, { passive: false })
    panel.addEventListener('touchend', onEnd)
    panel.addEventListener('touchcancel', onEnd)
    return () => {
      panel.removeEventListener('touchstart', onStart)
      panel.removeEventListener('touchmove', onMove)
      panel.removeEventListener('touchend', onEnd)
      panel.removeEventListener('touchcancel', onEnd)
    }
  }, [close])

  useLayoutEffect(() => {
    const scrollY = window.scrollY
    const body = document.body
    const html = document.documentElement
    const prev = {
      bodyPosition: body.style.position,
      bodyTop: body.style.top,
      bodyLeft: body.style.left,
      bodyRight: body.style.right,
      bodyWidth: body.style.width,
      bodyOverflow: body.style.overflow,
      htmlOverflow: html.style.overflow,
      overscroll: html.style.overscrollBehavior,
    }
    body.style.overflow = 'hidden'
    html.style.overflow = 'hidden'
    html.style.overscrollBehavior = 'none'
    const prevent = (event: TouchEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('[data-bottom-sheet-scroll]')) event.preventDefault()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('touchmove', prevent, { passive: false })
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('touchmove', prevent)
      window.removeEventListener('keydown', onKey)
      body.style.position = prev.bodyPosition
      body.style.top = prev.bodyTop
      body.style.left = prev.bodyLeft
      body.style.right = prev.bodyRight
      body.style.width = prev.bodyWidth
      body.style.overflow = prev.bodyOverflow
      html.style.overflow = prev.htmlOverflow
      html.style.overscrollBehavior = prev.overscroll
      if (Math.abs(window.scrollY - scrollY) > 1) window.scrollTo(0, scrollY)
    }
  }, [close])

  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid h-[100dvh] place-items-end sm:place-items-center"
      style={keyboardAware && visualViewport ? {
        height: `${visualViewport.height}px`,
        transform: `translate3d(0, ${visualViewport.offsetTop}px, 0)`,
      } : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
    >
      <button
        ref={backdropRef}
        type="button"
        aria-label={ariaLabel}
        className={`absolute inset-0 cursor-default bg-black/55 backdrop-blur-md ${backdropClassName}`}
        onClick={close}
      />
      <div
        ref={panelRef}
        onPointerDown={onHandlePointerDown}
        onPointerMove={onHandlePointerMove}
        onPointerUp={onHandlePointerUp}
        onPointerCancel={onHandlePointerUp}
        style={keyboardAware && visualViewport ? { height: `min(92svh, ${visualViewport.height}px)` } : undefined}
        className={`relative ${fitContent ? 'h-auto max-h-[92svh]' : 'h-[92svh]'} w-full max-w-md touch-pan-y overflow-hidden rounded-t-3xl border-t border-white/10 [backface-visibility:hidden] [contain:layout_style] sm:h-auto sm:max-h-[92svh] sm:rounded-3xl sm:border lg:max-w-xl ${panelClassName}`}
      >
        {contentScrolls ? (
          <div data-bottom-sheet-scroll className={`${fitContent ? 'max-h-[92svh]' : 'h-full'} overflow-y-auto overscroll-contain`}>
            {typeof children === 'function' ? (children as (close: () => void) => ReactNode)(close) : children}
          </div>
        ) : (
          <div className={`flex ${fitContent ? 'max-h-[92svh]' : 'h-full'} min-h-0 flex-col overflow-hidden`}>
            {typeof children === 'function' ? (children as (close: () => void) => ReactNode)(close) : children}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
