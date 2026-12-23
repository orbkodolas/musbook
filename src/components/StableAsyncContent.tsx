import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Keeps the last rendered height while fresh data is loading.
 * Without this, replacing long content with a short skeleton collapses the
 * document, the browser clamps scrollY, and the page visibly jumps.
 */
export default function StableAsyncContent({
  busy,
  className,
  children,
}: {
  busy: boolean
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [stableHeight, setStableHeight] = useState(0)

  useEffect(() => {
    const element = ref.current
    if (!element || busy) return
    const measure = () => setStableHeight(element.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [busy])

  return (
    <div
      ref={ref}
      aria-busy={busy}
      className={className}
      style={busy && stableHeight > 0 ? { minHeight: stableHeight } : undefined}
    >
      {children}
    </div>
  )
}
