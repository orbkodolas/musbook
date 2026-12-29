import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ThumbsUp } from 'lucide-react'
import type { HumanReactionsSummary } from '../types'

const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '😡']

// Emoji are text glyphs, not images: flex/grid centring centres the font's
// advance box, while the visible ink inside that box is asymmetric on
// Android (Noto Color Emoji side bearings differ per glyph, and the heart
// is a two-codepoint sequence). Measure each glyph's actual ink bounds and
// shift by the difference between ink centre and advance-box centre, so the
// visible emoji -- not its invisible text box -- sits in the circle centre.
function measureEmojiInkOffsets(): Record<string, { x: number; y: number }> {
  const offsets: Record<string, { x: number; y: number }> = {}
  if (typeof document === 'undefined') return offsets
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return offsets
  ctx.font = '24px "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  for (const emoji of EMOJIS) {
    const m = ctx.measureText(emoji)
    if (
      Number.isFinite(m.actualBoundingBoxLeft) &&
      Number.isFinite(m.actualBoundingBoxRight) &&
      Number.isFinite(m.actualBoundingBoxAscent) &&
      Number.isFinite(m.actualBoundingBoxDescent) &&
      Number.isFinite(m.fontBoundingBoxAscent) &&
      Number.isFinite(m.fontBoundingBoxDescent)
    ) {
      const x = (m.width - m.actualBoundingBoxRight + m.actualBoundingBoxLeft) / 2
      // Baseline position inside a 24px line box, then ink centre vs box centre.
      const baseline = (24 - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent
      const inkCentreY = baseline + (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2
      const y = 12 - inkCentreY
      // Guard against bogus metrics on unusual font stacks.
      offsets[emoji] = {
        x: Math.max(-4, Math.min(4, x)),
        y: Math.max(-4, Math.min(4, y)),
      }
    }
  }
  return offsets
}

export default function HumanReactionButton({
  targetType,
  targetId,
  ownerSessionActive,
  summary,
  size = 'sm',
  variant = 'pill',
}: {
  targetType: 'post' | 'comment'
  targetId: string
  ownerSessionActive?: boolean
  summary?: HumanReactionsSummary | null
  size?: 'xs' | 'sm'
  variant?: 'pill' | 'icon'
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState<HumanReactionsSummary>(summary || { total: 0, items: [], myReaction: null })
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const [pressedEmoji, setPressedEmoji] = useState<string | null>(null)
  const [dragEmoji, setDragEmoji] = useState<string | null>(null)
  const rootRef = useRef<HTMLSpanElement>(null)
  const emojiRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const dragEmojiRef = useRef<string | null>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const longPressActiveRef = useRef(false)
  const dragPointerRef = useRef<number | null>(null)
  const pressStartRef = useRef<{ x: number; y: number } | null>(null)
  const suppressClickRef = useRef(false)
  const suppressEmojiClickRef = useRef(false)
  const emojiInkOffsets = useMemo(measureEmojiInkOffsets, [])
  const exitTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)

  const clearTimers = () => {
    if (exitTimerRef.current) window.clearTimeout(exitTimerRef.current)
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current)
    exitTimerRef.current = null
    closeTimerRef.current = null
  }

  const closePopup = (delay = 0) => {
    clearTimers()
    exitTimerRef.current = window.setTimeout(() => setClosing(true), delay)
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false)
      setClosing(false)
      setPressedEmoji(null)
    }, delay + 230)
  }

  useEffect(() => () => { clearTimers(); if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current) }, [])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) closePopup()
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') closePopup() }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown) }
  }, [open])

  useEffect(() => {
    setCurrent(summary || { total: 0, items: [], myReaction: null })
  }, [summary])

  if (!ownerSessionActive) return null

  const choose = async (emoji: string) => {
    if (busy || closing) return
    setPressedEmoji(emoji)
    setBusy(true)
    closePopup(170)
    try {
      const removing = current.myReaction === emoji
      const response = await fetch(`/api/owner/${targetType === 'post' ? 'posts' : 'comments'}/${targetId}/human-reactions`, {
        method: removing ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: removing ? undefined : JSON.stringify({ emoji }),
      })
      const data = await response.json()
      if (response.ok && data.humanReactions) { setCurrent(data.humanReactions); window.dispatchEvent(new CustomEvent('musbook-human-reaction', { detail: { targetType, targetId, humanReactions: data.humanReactions } })) }
    } finally {
      setBusy(false)
    }
  }

  const setDrag = (emoji: string | null) => {
    if (dragEmojiRef.current !== emoji) {
      dragEmojiRef.current = emoji
      setDragEmoji(emoji)
      if (emoji && navigator.vibrate) navigator.vibrate(5)
    }
  }

  // Drag selection follows the horizontal position only: the nearest emoji
  // centre wins, Y is ignored, and positions past either end clamp to the
  // first/last emoji. Sliding above, below or beside the row therefore
  // keeps (and can still change) the current selection, and releasing
  // outside the row selects whatever is highlighted.
  const emojiAtPoint = (clientX: number): string | null => {
    let nearest: string | null = null
    let nearestDistance = Infinity
    for (const emoji of EMOJIS) {
      const el = emojiRefs.current[emoji]
      if (!el) continue
      const r = el.getBoundingClientRect()
      const distance = Math.abs(clientX - (r.left + r.right) / 2)
      if (distance < nearestDistance) {
        nearestDistance = distance
        nearest = emoji
      }
    }
    return nearest
  }

  const endDrag = (select: boolean) => {
    const emoji = dragEmojiRef.current
    longPressActiveRef.current = false
    dragPointerRef.current = null
    pressStartRef.current = null
    setDrag(null)
    if (select && emoji) void choose(emoji)
  }

  const onMainPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    pressStartRef.current = { x: event.clientX, y: event.clientY }
    dragPointerRef.current = event.pointerId
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* noop */ }
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = window.setTimeout(() => {
      longPressActiveRef.current = true
      suppressClickRef.current = true
      clearTimers()
      setClosing(false)
      setPressedEmoji(null)
      setOpen(true)
      if (navigator.vibrate) navigator.vibrate(12)
    }, 320)
  }

  const onMainPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (dragPointerRef.current !== event.pointerId) return
    if (longPressActiveRef.current) {
      const found = emojiAtPoint(event.clientX)
      if (found) setDrag(found)
    } else if (pressStartRef.current && Math.hypot(event.clientX - pressStartRef.current.x, event.clientY - pressStartRef.current.y) > 14) {
      if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current)
    }
  }

  const onMainPointerUp = () => {
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current)
    if (longPressActiveRef.current) {
      suppressClickRef.current = true
      endDrag(true)
    } else {
      dragPointerRef.current = null
      pressStartRef.current = null
    }
  }

  const onMainPointerCancel = () => {
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current)
    endDrag(false)
  }

  const onEmojiPointerDown = (emoji: string) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (busy || closing) return
    dragPointerRef.current = event.pointerId
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* noop */ }
    setDrag(emoji)
  }

  const onEmojiPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (dragPointerRef.current !== event.pointerId) return
    const found = emojiAtPoint(event.clientX)
    if (found) setDrag(found)
  }

  const onEmojiPointerUp = (emoji: string) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (dragPointerRef.current !== event.pointerId) return
    suppressEmojiClickRef.current = true
    if (dragEmojiRef.current) endDrag(true)
    else { endDrag(false); if (!busy && !closing) void choose(emoji) }
  }

  return (
    <span ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        onPointerDown={onMainPointerDown}
        onPointerMove={onMainPointerMove}
        onPointerUp={onMainPointerUp}
        onPointerCancel={onMainPointerCancel}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => { event.stopPropagation(); if (suppressClickRef.current) { suppressClickRef.current = false; return } if (open) closePopup(); else { clearTimers(); setClosing(false); setPressedEmoji(null); setOpen(true) } }}
        aria-label={t('humanReact')}
        aria-expanded={open}
        title={t('humanReact')}
        className={variant === 'icon'
          ? 'grid shrink-0 touch-none select-none place-items-center rounded-full transition hover:bg-white/10 ' + (size === 'xs' ? 'h-8 w-8' : 'h-10 w-10') + ' ' + (current.myReaction ? 'text-violet-300' : 'text-white/75 hover:text-white')
          : 'inline-flex touch-none select-none items-center gap-1.5 rounded-full border transition ' + (current.myReaction ? 'border-blue-400/45 bg-blue-500/20 text-white' : 'border-white/12 bg-white/[0.04] text-white/65 hover:bg-white/10 hover:text-white') + ' ' + (size === 'xs' ? 'px-2 py-0.5 text-[12px]' : 'px-3 py-1.5 text-xs font-medium')}
      >
        {current.myReaction
          ? <span className={variant === 'icon' ? (size === 'xs' ? 'text-base leading-none' : 'text-xl leading-none') : undefined}>{current.myReaction}</span>
          : <ThumbsUp size={variant === 'icon' ? (size === 'xs' ? 19 : 24) : (size === 'xs' ? 12 : 15)} strokeWidth={1.9} />}
        {variant !== 'icon' && <span>{t('humanReact')}</span>}
      </button>
      {open && (
        <span role="menu" aria-label={t('humanReact')} className={(closing ? 'reaction-popup-out ' : 'reaction-popup-in ') + 'absolute bottom-full left-0 z-[90] mb-2 flex touch-none select-none items-center gap-1 rounded-full border border-white/15 bg-[#161616]/95 p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.65)] backdrop-blur-md'} onClick={(event) => event.stopPropagation()} onContextMenu={(event) => event.preventDefault()}>
          {EMOJIS.map((emoji) => (
            <button
              key={emoji}
              ref={(el) => { emojiRefs.current[emoji] = el }}
              type="button"
              role="menuitem"
              disabled={busy}
              aria-label={emoji}
              title={current.myReaction === emoji ? t('humanReactionRemoveHint') : emoji}
              onPointerDown={onEmojiPointerDown(emoji)}
              onPointerMove={onEmojiPointerMove}
              onPointerUp={onEmojiPointerUp(emoji)}
              onPointerCancel={() => endDrag(false)}
              onClick={() => { if (suppressEmojiClickRef.current) { suppressEmojiClickRef.current = false; return } void choose(emoji) }}
              className={'relative h-11 w-11 shrink-0 touch-none select-none origin-center rounded-full p-0 text-center text-2xl leading-none transition-transform duration-150 ease-out hover:scale-110 ' + ((pressedEmoji === emoji || dragEmoji === emoji) ? 'reaction-emoji-pressed z-10 ' : '')}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 top-1/2 grid h-6 w-6 place-items-center text-center leading-none"
                style={{ transform: `translate(calc(-50% + ${(emojiInkOffsets[emoji]?.x ?? 0).toFixed(2)}px), calc(-50% + ${(emojiInkOffsets[emoji]?.y ?? 0).toFixed(2)}px))` }}
              >{emoji}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  )
}
