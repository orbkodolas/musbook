import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import gsap from 'gsap'
import { Check } from 'lucide-react'

export default function InfoToast({ message, visible, bottomClass = 'bottom-[calc(5.6rem+env(safe-area-inset-bottom))] lg:bottom-6' }: { message: string | null; visible: boolean; bottomClass?: string }) {
  const [rendered, setRendered] = useState(false)
  const [shownMessage, setShownMessage] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const rippleRef = useRef<HTMLSpanElement | null>(null)
  const blurRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    if (visible && message) {
      setShownMessage(message)
      setRendered(true)
    }
  }, [visible, message])

  useEffect(() => {
    if (!rendered || !rootRef.current) return
    const root = rootRef.current
    const ripple = rippleRef.current
    const blur = blurRef.current
    const feedback = (reverse = false) => {
      if (ripple) reverse ? gsap.fromTo(ripple, { opacity: 0, xPercent: -50, yPercent: -50, scale: 1 }, { opacity: 1, xPercent: -50, yPercent: -50, scale: 0.02, duration: 0.42, ease: 'power2.in', overwrite: 'auto' }) : gsap.fromTo(ripple, { opacity: 1, xPercent: -50, yPercent: -50, scale: 0.02 }, { opacity: 0, xPercent: -50, yPercent: -50, scale: 1, duration: 0.9, ease: 'power2.out', overwrite: 'auto' })
      if (blur) gsap.fromTo(blur, { opacity: 0 }, { opacity: 1, duration: 0.42, delay: 0.16, ease: 'power2.out', overwrite: 'auto', onComplete: () => gsap.to(blur, { opacity: 0, duration: 0.3 }) })
    }
    if (visible) {
      feedback()
      gsap.fromTo(root, { y: 120, opacity: 0 }, { y: 0, opacity: 1, duration: 0.42, ease: 'power3.out', overwrite: 'auto' })
    } else {
      feedback(true)
      gsap.to(root, { y: 120, opacity: 0, duration: 0.42, ease: 'power3.in', overwrite: 'auto', onComplete: () => setRendered(false) })
    }
  }, [rendered, visible, shownMessage])

  if (!rendered) return null
  return createPortal(
    <div className={`pointer-events-none fixed inset-x-0 ${bottomClass} z-[60] flex justify-center px-4`} role="status" aria-live="polite">
      <div ref={rootRef} className="relative flex min-h-11 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-[#171717]/95 px-4 py-2 text-[13px] font-medium leading-none text-white shadow-[0_16px_40px_rgba(0,0,0,.55)] will-change-transform">
        <span ref={blurRef} aria-hidden="true" className="report-option-blur" />
        <span ref={rippleRef} aria-hidden="true" className="report-submit-ripple" />
        <span className="relative z-[2] inline-flex items-center gap-2 leading-none"><Check size={15} className="shrink-0" />{shownMessage}</span>
      </div>
    </div>,
    document.body,
  )
}
