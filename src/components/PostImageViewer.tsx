import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import gsap from 'gsap'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'

type Rgb = [number, number, number]

const FALLBACK_COLORS: Rgb[] = [
  [38, 32, 64],
  [16, 20, 36],
  [8, 10, 18],
]

// Dominant colours are sampled once per image and reused when the same
// post image is reopened, so reopening never redoes the canvas work.
const colorCache = new Map<string, Rgb[]>()

function darken([r, g, b]: Rgb, factor: number): string {
  return `rgb(${Math.round(r * factor)}, ${Math.round(g * factor)}, ${Math.round(b * factor)})`
}

// Picks the three most dominant, mutually distinct colours of the image.
// The image is downscaled to 48x48 on a canvas first, so sampling is a
// few thousand pixels at most even on a weak phone.
function sampleDominantColors(img: HTMLImageElement): Rgb[] {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return FALLBACK_COLORS
  ctx.drawImage(img, 0, 0, size, size)
  let data: Uint8ClampedArray
  try {
    data = ctx.getImageData(0, 0, size, size).data
  } catch {
    return FALLBACK_COLORS
  }
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>()
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const bucket = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 }
    bucket.count += 1
    bucket.r += r
    bucket.g += g
    bucket.b += b
    buckets.set(key, bucket)
  }
  const ranked = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .map((bucket): Rgb => [
      Math.round(bucket.r / bucket.count),
      Math.round(bucket.g / bucket.count),
      Math.round(bucket.b / bucket.count),
    ])
  const picked: Rgb[] = []
  for (const color of ranked) {
    if (picked.length >= 3) break
    const distinct = picked.every(
      ([r, g, b]) => Math.hypot(color[0] - r, color[1] - g, color[2] - b) > 70,
    )
    if (distinct) picked.push(color)
  }
  for (const color of ranked) {
    if (picked.length >= 3) break
    if (!picked.includes(color)) picked.push(color)
  }
  return picked.length ? [...picked, ...FALLBACK_COLORS].slice(0, 3) : FALLBACK_COLORS
}

interface PostImageViewerProps {
  src: string
  ownerSessionActive: boolean
  avatarUrl?: string | null
  name: string
  timeLabel?: string
  timeTitle?: string
  timeIso?: string
  text: string
  onClose: () => void
  // Optional overrides so the same feed-style viewer can present
  // profile cover/avatar pictures: a specific dialog label and extra
  // content (likes, comments) under the caption area.
  ariaLabel?: string
  children?: React.ReactNode
}

export default function PostImageViewer({
  src,
  ownerSessionActive,
  avatarUrl,
  name,
  timeLabel,
  timeTitle,
  timeIso,
  text,
  onClose,
  ariaLabel,
  children,
}: PostImageViewerProps) {
  const { t, i18n } = useTranslation()
  const [objectUrl, setObjectUrl] = useState('')
  const [colors, setColors] = useState<Rgb[]>(() => colorCache.get(src) || FALLBACK_COLORS)
  const [textExpanded, setTextExpanded] = useState(false)
  const [renderFullText, setRenderFullText] = useState(false)
  const [collapsedText, setCollapsedText] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const shadeRef = useRef<HTMLDivElement | null>(null)
  const textRef = useRef<HTMLDivElement | null>(null)
  const textHeightBeforeToggleRef = useRef<number | null>(null)
  const textAnimatingRef = useRef(false)
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null)
  const readMoreLabel = t('readMore').replace(/…$/, '')

  useEffect(() => {
    let active = true
    let url = ''
    fetch(src, undefined)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!active || !blob) return
        url = URL.createObjectURL(blob)
        setObjectUrl(url)
      })
      .catch(() => {})
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [src, ownerSessionActive])

  useEffect(() => {
    dialogRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (textExpanded) {
          textHeightBeforeToggleRef.current = textRef.current?.offsetHeight ?? null
          setTextExpanded(false)
        } else {
          onClose()
        }
      }
      if (event.key === 'Tab') {
        const focusables = dialogRef.current?.querySelectorAll<HTMLElement>('button')
        if (!focusables?.length) return
        const list = [...focusables]
        const index = list.indexOf(document.activeElement as HTMLElement)
        event.preventDefault()
        const next = event.shiftKey
          ? list[(index - 1 + list.length) % list.length]
          : list[(index + 1) % list.length]
        next.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose, textExpanded])

  // Facebook-style caption behaviour: there is no separate panel. The
  // shortened text sits on a darkened layer over the image; tapping it
  // animates the text height with GSAP up to a cap, beyond which the
  // text scrolls, while a dark overlay fades in over the whole image
  // for readability. Tapping again animates both back.
  useLayoutEffect(() => {
    const textEl = textRef.current
    const from = textHeightBeforeToggleRef.current
    textHeightBeforeToggleRef.current = null
    if (!textEl || from == null) return
    const collapsedHeight = Math.min(textEl.scrollHeight, 48)
    const expandedHeight = Math.min(textEl.scrollHeight, window.innerHeight * 0.42)
    const to = textExpanded ? expandedHeight : collapsedHeight
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const duration = reduced ? 0 : 0.45
    textAnimatingRef.current = true
    textEl.style.height = `${from}px`
    textEl.style.overflowY = 'hidden'
    if (!textExpanded) textEl.scrollTop = 0
    const heightTween = gsap.to(textEl, {
      height: to,
      duration,
      ease: 'power3.out',
      onComplete: () => {
        textAnimatingRef.current = false
        textEl.style.height = `${to}px`
        textEl.style.overflowY = textExpanded && textEl.scrollHeight > to ? 'auto' : 'hidden'
        // Keep the full text rendered while collapsing so the height
        // animation clips it gradually; only at the end swap in the
        // measured two-line version with its inline read-more cue.
        if (!textExpanded) setRenderFullText(false)
      },
    })
    const shadeTween = shadeRef.current
      ? gsap.to(shadeRef.current, {
          opacity: textExpanded ? 0.62 : 0,
          duration,
          ease: 'power3.out',
        })
      : null
    return () => {
      heightTween.kill()
      shadeTween?.kill()
      textAnimatingRef.current = false
    }
  }, [textExpanded])

  // Measure the longest prefix that, together with the inline
  // "... Tovább" / "... More" cue, still fits the two collapsed
  // lines at the current width. The cue therefore sits immediately
  // after the last visible character, exactly like the feed's
  // long-text truncation, instead of floating in the corner.
  useLayoutEffect(() => {
    const textEl = textRef.current
    if (!textEl || !text) {
      setCollapsedText(null)
      return
    }

    let cancelled = false
    let lastWidth = 0

    const measure = () => {
      const width = textEl.offsetWidth
      if (!width || width === lastWidth) return
      lastWidth = width

      const probe = document.createElement('div')
      probe.className = textEl.className
      probe.style.position = 'fixed'
      probe.style.left = '-9999px'
      probe.style.top = '0'
      probe.style.width = `${width}px`
      probe.style.height = 'auto'
      probe.style.margin = '0'
      probe.style.overflow = 'visible'
      probe.style.visibility = 'hidden'
      probe.style.pointerEvents = 'none'
      document.body.appendChild(probe)

      const fits = (prefix: string | null) => {
        probe.textContent = ''
        probe.appendChild(document.createTextNode(prefix ?? text))
        if (prefix !== null) {
          const cue = document.createElement('span')
          cue.className = 'font-medium text-white/55'
          cue.textContent = `... ${readMoreLabel}`
          probe.appendChild(cue)
        }
        return probe.scrollHeight <= 48
      }

      try {
        if (fits(null)) {
          if (!cancelled) setCollapsedText(null)
          return
        }

        const clean = (value: string) => value.replace(/[\s,.;:!?…]+$/, '')
        const boundaries = [...text.matchAll(/\s+/g)]
          .map((match) => match.index)
          .filter((index) => index > 0)

        let best = ''
        if (boundaries.length && fits(clean(text.slice(0, boundaries[0])))) {
          let low = 0
          let high = boundaries.length - 1
          while (low <= high) {
            const middle = Math.floor((low + high) / 2)
            const candidate = clean(text.slice(0, boundaries[middle]))
            if (fits(candidate)) {
              best = candidate
              low = middle + 1
            } else {
              high = middle - 1
            }
          }
        } else {
          // One very long word or URL: fall back to character cuts.
          let low = 0
          let high = text.length
          while (low <= high) {
            const middle = Math.floor((low + high) / 2)
            const candidate = clean(text.slice(0, middle))
            if (fits(candidate)) {
              best = candidate
              low = middle + 1
            } else {
              high = middle - 1
            }
          }
        }

        if (!cancelled) setCollapsedText(best)
      } finally {
        probe.remove()
      }
    }

    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(textEl)
    document.fonts?.ready.then(() => {
      lastWidth = 0
      if (!cancelled) measure()
    }).catch(() => {})

    return () => {
      cancelled = true
      observer?.disconnect()
    }
  }, [text, readMoreLabel, i18n.language])

  // Initial collapsed height: two lines, matching the feed truncation.
  useLayoutEffect(() => {
    const textEl = textRef.current
    if (!textEl || textExpanded) return
    textEl.style.height = `${Math.min(textEl.scrollHeight, 48)}px`
  }, [text, collapsedText, textExpanded])

  const toggleText = () => {
    if (textAnimatingRef.current) return
    textHeightBeforeToggleRef.current = textRef.current?.offsetHeight ?? null
    if (!textExpanded) setRenderFullText(true)
    setTextExpanded((value) => !value)
  }

  // A tap toggles; a scroll drag over the expanded text must not.
  const onTextClick = (event: React.MouseEvent) => {
    const start = pointerStartRef.current
    pointerStartRef.current = null
    if (event.detail > 0 && start) {
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y)
      if (moved > 12) return
    }
    toggleText()
  }

  const [c0, c1, c2] = colors
  const gradient = [
    `radial-gradient(120% 80% at 18% 0%, ${darken(c0, 0.85)} 0%, transparent 55%)`,
    `radial-gradient(120% 80% at 85% 100%, ${darken(c2, 0.8)} 0%, transparent 55%)`,
    `linear-gradient(165deg, ${darken(c0, 0.55)} 0%, ${darken(c1, 0.5)} 52%, ${darken(c2, 0.45)} 100%)`,
  ].join(', ')

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel || t('postImageViewer')}
      data-post-image-viewer
      tabIndex={-1}
      onClick={onClose}
      className="fixed inset-0 z-[100] cursor-zoom-out overflow-hidden bg-black outline-none [touch-action:pinch-zoom]"
    >
      {/* Dominant-colour gradient behind the blurred copy of the image,
          so the empty area above and below a non-full-screen image
          carries the image's own colours, Facebook-viewer style. */}
      <div aria-hidden className="absolute inset-0" style={{ background: gradient }} />
      {objectUrl && (
        <img
          src={objectUrl}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full scale-125 object-cover opacity-70 blur-3xl brightness-75 saturate-150"
        />
      )}
      <div aria-hidden className="absolute inset-0 bg-black/25" />

      <div
        onClick={(event) => event.stopPropagation()}
        className="absolute inset-0 flex cursor-default items-center justify-center"
      >
        {objectUrl && (
          <img
            src={objectUrl}
            alt=""
            onLoad={(event) => {
              if (colorCache.has(src)) return
              const sampled = sampleDominantColors(event.currentTarget)
              colorCache.set(src, sampled)
              setColors(sampled)
            }}
            className="block max-h-[100dvh] max-w-full select-none object-contain shadow-[0_24px_80px_rgba(0,0,0,.55)] [-webkit-user-drag:none]"
          />
        )}
      </div>

      {/* Dark overlay over the whole image, faded in with GSAP together
          with the text height when the caption is expanded. */}
      <div
        ref={shadeRef}
        data-viewer-shade
        aria-hidden
        className="pointer-events-none absolute inset-0 z-10 bg-black opacity-0"
      />

      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
        aria-label={t('closePostImage')}
        className="absolute right-[max(0.75rem,env(safe-area-inset-right))] top-[max(0.75rem,env(safe-area-inset-top))] z-30 grid h-11 w-11 place-items-center rounded-full bg-black/35 text-white backdrop-blur transition hover:bg-black/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <X size={26} strokeWidth={2} />
      </button>

      <div
        onClick={(event) => event.stopPropagation()}
        className="absolute inset-x-0 bottom-0 z-20 cursor-default text-white [text-shadow:0_1px_10px_rgba(0,0,0,0.85)]"
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent"
        />
        <div className="relative px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-10">
          <div className="flex items-center gap-3">
            <img
              src={avatarUrl || '/avatar.webp'}
              alt=""
              className="h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-white/25"
            />
            <div className="min-w-0">
              <p className="truncate font-semibold leading-tight">{name}</p>
              {timeLabel && (
                <time dateTime={timeIso} title={timeTitle} className="mt-0.5 block text-xs text-white/60">
                  {timeLabel}
                </time>
              )}
            </div>
          </div>
          {text && (
            <div
              ref={textRef}
              data-viewer-text
              role="button"
              tabIndex={0}
              aria-expanded={textExpanded}
              aria-label={t(textExpanded ? 'collapsePostImageText' : 'expandPostImageText')}
              onPointerDown={(event) => {
                pointerStartRef.current = { x: event.clientX, y: event.clientY }
              }}
              onClick={onTextClick}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  toggleText()
                }
              }}
              className="mt-2.5 block w-full cursor-pointer overflow-hidden whitespace-pre-wrap break-words pr-1 text-left text-[15px] leading-6 text-white/95 outline-none [overflow-wrap:anywhere] [overscroll-behavior:contain] [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-white/60"
            >
              {textExpanded || renderFullText || collapsedText === null ? (
                text
              ) : (
                <>
                  {collapsedText}
                  <span data-viewer-read-more className="font-medium text-white/55">
                    {`... ${readMoreLabel}`}
                  </span>
                </>
              )}
            </div>
          )}
          {children}
        </div>
      </div>
    </div>,
    document.body,
  )
}
