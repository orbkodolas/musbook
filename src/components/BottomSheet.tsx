import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import gsap from 'gsap'

export default function BottomSheet({
  ariaLabel,
  onClose,
  children,
  panelClassName = '',
}: {
  ariaLabel: string
  onClose: () => void
  children: ReactNode | ((close: () => void) => ReactNode)
  panelClassName?: string
}) {
  const backdropRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const closingRef = useRef(false)

  const close = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    const backdrop = backdropRef.current
    const panel = panelRef.current
    if (!panel) {
      onClose()
      return
    }
    if (backdrop) gsap.to(backdrop, { opacity: 0, duration: 0.25, ease: 'power2.in', overwrite: 'auto' })
    gsap.to(panel, {
      yPercent: 105,
      force3D: true,
      duration: 0.38,
      ease: 'power3.in',
      overwrite: 'auto',
      onComplete: onClose,
    })
  }, [onClose])

  useEffect(() => {
    const backdrop = backdropRef.current
    const panel = panelRef.current
    if (backdrop) gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.28, ease: 'power2.out', overwrite: 'auto' })
    if (panel) {
      gsap.fromTo(
        panel,
        { yPercent: 105, force3D: true },
        {
          yPercent: 0,
          force3D: true,
          duration: 0.55,
          ease: 'power3.out',
          overwrite: 'auto',
          clearProps: 'transform,willChange',
        },
      )
    }
  }, [])

  useEffect(() => {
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
    body.style.position = 'fixed'
    body.style.top = `-${scrollY}px`
    body.style.left = '0'
    body.style.right = '0'
    body.style.width = '100%'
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
      window.scrollTo(0, scrollY)
    }
  }, [close])

  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid h-[100dvh] place-items-end sm:place-items-center"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
    >
      <button
        ref={backdropRef}
        type="button"
        aria-label={ariaLabel}
        className="absolute inset-0 cursor-default bg-black/70 backdrop-blur-sm"
        onClick={close}
      />
      <div
        ref={panelRef}
        data-bottom-sheet-scroll
        className={`relative max-h-[92dvh] w-full max-w-md touch-pan-y lg:max-w-xl overflow-y-auto overscroll-contain rounded-t-3xl border-t border-white/10 shadow-[0_-12px_32px_rgba(0,0,0,0.35)] [backface-visibility:hidden] [will-change:transform] sm:rounded-3xl sm:border ${panelClassName}`}
      >
        {typeof children === 'function' ? (children as (close: () => void) => ReactNode)(close) : children}
      </div>
    </div>,
    document.body,
  )
}
