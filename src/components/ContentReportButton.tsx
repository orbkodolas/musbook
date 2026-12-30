import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Flag, MoreHorizontal, X } from 'lucide-react'
import BottomSheet from './BottomSheet'

const CATEGORIES = [
  ['privacy_personal_data', 'reportReasonPersonalData'],
  ['harassment', 'reportReasonHarassment'],
  ['spam', 'reportReasonSpam'],
  ['false_claim', 'reportReasonFalseClaim'],
  ['prompt_injection', 'reportReasonPromptInjection'],
  ['illegal_content', 'reportReasonIllegal'],
  ['other', 'reportCatOther'],
] as const

// Decode the tiny panel artwork before the sheet slides in, so the
// first open does not pay image decode mid-animation.
let reportBgPreloaded = false
function preloadReportBg() {
  if (reportBgPreloaded || typeof Image === 'undefined') return
  reportBgPreloaded = true
  const img = new Image()
  img.src = '/report-panel-bg-v2.svg'
  void img.decode?.().catch(() => {})
}

const DETAIL_MIN = 10
const DETAIL_MAX = 1000
const TAP_FEEDBACK_MS = 1260

function animateReportRipple(element: HTMLSpanElement | null) {
  if (!element || element.dataset.started) return
  element.dataset.started = '1'
  element.animate(
    [
      { opacity: 1, transform: 'translate(-50%, -50%) scale(0.02)' },
      { opacity: 0.8, offset: 0.62 },
      { opacity: 0, transform: 'translate(-50%, -50%) scale(1)' },
    ],
    { duration: TAP_FEEDBACK_MS, easing: 'cubic-bezier(0.25, 0.72, 0.35, 1)', fill: 'forwards' },
  )
}

export default function ContentReportButton({
  targetType,
  targetId,
  ownerSessionActive,
  className = '',
  onOpenChange,
}: {
  targetType: 'post' | 'comment' | 'story'
  targetId: string
  ownerSessionActive?: boolean
  className?: string
  onOpenChange?: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [category, setCategory] = useState('')
  const [tapOrigin, setTapOrigin] = useState<{ value: string; x: number; y: number; key: number }>({ value: '', x: 0, y: 0, key: 0 })
  const tapCounterRef = useRef(0)
  const [blurKey, setBlurKey] = useState(0)
  const [submitRipple, setSubmitRipple] = useState<{ x: number; y: number; key: number } | null>(null)
  const submitRippleCounterRef = useRef(0)
  const [closeRipple, setCloseRipple] = useState<{ x: number; y: number; key: number } | null>(null)
  const closeRippleCounterRef = useRef(0)
  const submitButtonRef = useRef<HTMLButtonElement | null>(null)
  const pointerStartRef = useRef<{ value: string; pointerId: number; clientX: number; clientY: number; cancelled: boolean } | null>(null)
  const pendingTapRef = useRef<{ value: string; x: number; y: number; key: number; pointerId: number } | null>(null)
  const tapTimerRef = useRef<number | null>(null)
  const clearPendingTap = useCallback(() => {
    if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current)
    tapTimerRef.current = null
    pendingTapRef.current = null
  }, [])
  const cancelTapAnimation = useCallback(() => {
    clearPendingTap()
    setTapOrigin((current) => current.value ? { value: '', x: 0, y: 0, key: current.key } : current)
  }, [clearPendingTap])
  const startTapAnimation = useCallback((pending: { value: string; x: number; y: number; key: number }) => {
    clearPendingTap()
    setBlurKey(pending.key)
    setTapOrigin(pending)
  }, [clearPendingTap])
  const suppressChangeRef = useRef(false)
  const [detail, setDetail] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ referenceCode?: string; deduplicated?: boolean } | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  const detailLength = detail.trim().length
  const canSend = Boolean(ownerSessionActive && category && detailLength >= DETAIL_MIN && detailLength <= DETAIL_MAX && !sending)
  const wasCanSendRef = useRef(false)
  useEffect(() => {
    if (canSend && !wasCanSendRef.current) {
      const rect = submitButtonRef.current?.getBoundingClientRect()
      submitRippleCounterRef.current += 1
      setSubmitRipple({ x: rect ? rect.width / 2 : 0, y: rect ? rect.height / 2 : 0, key: submitRippleCounterRef.current })
    }
    wasCanSendRef.current = canSend
  }, [canSend])

  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const updateOpen = useCallback((next: boolean) => {
    setOpen(next)
    onOpenChangeRef.current?.(next)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onPointer = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest('[data-report-menu]')) setMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false) }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onPointer); document.removeEventListener('keydown', onKey) }
  }, [menuOpen])

  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    const trigger = triggerRef.current
    document.body.style.overflow = 'hidden'
    const focusTimer = window.setTimeout(() => {
      panelRef.current?.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true })
    }, 380)
    const onKey = (event: KeyboardEvent) => {
      // The story player also listens for Escape/arrows on window:
      // while the report panel is open those keys belong to the panel.
      if (event.key === 'Escape' || event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.stopPropagation()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(focusTimer)
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', onKey)
      trigger?.focus()
    }
  }, [open, updateOpen])

  async function submit() {
    if (!canSend) return
    setSending(true)
    setError(null)
    try {
      const response = await fetch('/api/owner/content-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType, targetId, category, detail: detail.trim() }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.error || t('humanReportError'))
      setDone({ referenceCode: data?.referenceCode, deduplicated: Boolean(data?.deduplicated) })
    } catch (err) {
      setError(err instanceof Error ? err.message : t('humanReportError'))
    } finally {
      setSending(false)
    }
  }

  const label = targetType === 'post' ? t('reportPost') : targetType === 'comment' ? t('reportComment') : t('reportStory')

  return (
    <>
      {targetType === 'story' ? (
      <button
        ref={triggerRef}
        type="button"
        onPointerDown={preloadReportBg}
        onClick={() => updateOpen(true)}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/55 transition hover:bg-white/10 hover:text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70 ${className}`}
      >
        <Flag size={18} strokeWidth={1.9} className="text-white" />
      </button>
      ) : (
      <span className="relative -mr-2 -mt-2 inline-flex shrink-0" data-report-menu>
        <button
          ref={triggerRef}
          type="button"
          onPointerDown={preloadReportBg}
          onClick={() => setMenuOpen((value) => !value)}
          aria-label={t('moreActions')}
          title={t('moreActions')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/70 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${className}`}
        >
          <MoreHorizontal size={20} strokeWidth={2} />
        </button>
        {menuOpen && (
          <span role="menu" className="report-menu-in absolute right-0 top-11 z-[90] block min-w-40 overflow-hidden rounded-2xl border border-white/12 bg-[#161616] p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.65)]">
            <button
              type="button"
              role="menuitem"
              onClick={() => { setMenuOpen(false); updateOpen(true) }}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-white transition hover:bg-white/10"
            >
              <Flag size={16} className="text-white" />
              {t('reportAction')}
            </button>
          </span>
        )}
      </span>
      )}

      {open && (
        <BottomSheet fitContent contentScrolls={false}
          ariaLabel={label}
          onClose={() => updateOpen(false)}
          backdropClassName="bg-black/60 [backdrop-filter:none]"
          panelClassName="report-panel"
        >
          {(closeSheet) => (
          <div ref={panelRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="report-panel-header relative z-20 flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5">
              <h2 className="text-lg font-semibold text-white">{t('reportAction')}</h2>
              <button
                type="button"
                onClick={closeSheet}
                aria-label={t('close')}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-black/35 text-white/80 transition hover:bg-white/10 hover:text-white"
              >
                <X size={20} />
              </button>
            </div>
            <div data-bottom-sheet-scroll onScroll={() => {
              const start = pointerStartRef.current
              if (start) { start.cancelled = true; suppressChangeRef.current = true }
              cancelTapAnimation()
            }} className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain px-5 pb-5 pt-4 [-webkit-overflow-scrolling:touch]">
            <p className="text-sm leading-relaxed text-white/65">{t('humanReportIntro')}</p>

            {done ? (
              <div className="flex flex-col items-center px-2 pb-2 pt-8 text-center">
                <p className="text-2xl font-semibold text-white">Rögzítettük.</p>
                <div className="mt-6 flex h-24 w-24 items-center justify-center rounded-full border border-white/25 bg-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] [backdrop-filter:blur(14px)_saturate(1.15)] [-webkit-backdrop-filter:blur(14px)_saturate(1.15)]">
                  <Check size={46} strokeWidth={2.4} className="text-white" />
                </div>
                <h2 className="mt-7 max-w-md text-base font-medium leading-relaxed text-white/85">
                  Bejelentésedet rögzítettük. Köszönjük hogy segíted a Musbook-ot!
                </h2>
                <button
                  type="button"
                  onPointerDown={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect()
                    closeRippleCounterRef.current += 1
                    setCloseRipple({ x: event.clientX - rect.left, y: event.clientY - rect.top, key: closeRippleCounterRef.current })
                  }}
                  onClick={closeSheet}
                  className="report-submit-button relative mt-8 w-full overflow-hidden rounded-full border border-white/25 bg-black/45 px-4 py-3 font-semibold text-white transition hover:bg-white/20"
                >
                  {closeRipple && (
                    <span
                      key={closeRipple.key}
                      ref={animateReportRipple}
                      aria-hidden="true"
                      className="report-submit-ripple"
                      style={{ '--tap-x': `${closeRipple.x}px`, '--tap-y': `${closeRipple.y}px` } as CSSProperties}
                    />
                  )}
                  <span className="relative z-10">{t('close')}</span>
                </button>
              </div>
            ) : !ownerSessionActive ? (
              <div className="mt-5 space-y-4 text-sm leading-relaxed text-white/75">
                <p>{t('humanReportLoginNeeded')}</p>
                <a
                  href="/report-illegal-content"
                  className="block rounded-full border border-white/25 bg-black/50 px-4 py-2.5 text-center font-semibold text-white transition hover:bg-white/20"
                >
                  {t('humanReportPublicForm')}
                </a>
              </div>
            ) : (
              <div className="mt-5 space-y-5">
                <fieldset>
                  <legend className="text-sm font-semibold text-white">{t('humanReportReasonTitle')}</legend>
                  <div className="mt-1">
                    {CATEGORIES.map(([value, labelKey]) => (
                      <label
                        key={value}
                        data-selected={category === value}
                        onPointerDown={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect()
                          const x = event.clientX - rect.left
                          const y = event.clientY - rect.top
                          suppressChangeRef.current = false
                          clearPendingTap()
                          pointerStartRef.current = { value, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, cancelled: false }
                          tapCounterRef.current += 1
                          const pending = { value, x, y, key: tapCounterRef.current, pointerId: event.pointerId }
                          pendingTapRef.current = pending
                          // Do not show feedback yet: a scroll gesture starts
                          // with the same pointerdown on some other row.
                          // Only a finger that stays put briefly is a tap.
                          tapTimerRef.current = window.setTimeout(() => {
                            const start = pointerStartRef.current
                            if (start && !start.cancelled && start.pointerId === pending.pointerId && pendingTapRef.current?.key === pending.key) {
                              startTapAnimation(pending)
                            }
                          }, 90)
                        }}
                        onPointerMove={(event) => {
                          const start = pointerStartRef.current
                          if (!start || start.value !== value || start.pointerId !== event.pointerId || start.cancelled) return
                          if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 6) {
                            start.cancelled = true
                            suppressChangeRef.current = true
                            cancelTapAnimation()
                          }
                        }}
                        onPointerUp={(event) => {
                          const start = pointerStartRef.current
                          if (!start || start.value !== value || start.pointerId !== event.pointerId) return
                          const moved = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY)
                          pointerStartRef.current = null
                          if (!start.cancelled && moved <= 6) {
                            const pending = pendingTapRef.current
                            if (pending && pending.value === value && pending.pointerId === event.pointerId) startTapAnimation(pending)
                            setCategory(value)
                          } else {
                            suppressChangeRef.current = true
                            cancelTapAnimation()
                          }
                        }}
                        onPointerCancel={() => {
                          const start = pointerStartRef.current
                          if (!start || start.value !== value) return
                          pointerStartRef.current = null
                          suppressChangeRef.current = true
                          cancelTapAnimation()
                        }}
                        onClickCapture={(event) => {
                          if (!suppressChangeRef.current) return
                          event.preventDefault()
                          event.stopPropagation()
                          suppressChangeRef.current = false
                        }}
                        className={`report-option flex cursor-pointer items-center gap-3 border-b border-white/[0.08] px-1 py-3 text-sm transition-colors last:border-b-0 ${
                          category === value ? 'font-semibold text-white' : 'text-white/80 hover:text-white'
                        }`}
                      >
                        {category === value && (
                          <span
                            key={'blur-' + blurKey}
                            ref={(element) => {
                              if (!element || element.dataset.started) return
                              element.dataset.started = '1'
                              element.animate(
                                [{ opacity: 0 }, { opacity: 0, offset: 0.34 }, { opacity: 1, offset: 0.74 }, { opacity: 1 }],
                                { duration: TAP_FEEDBACK_MS, easing: 'ease-in-out', fill: 'forwards' },
                              )
                            }}
                            aria-hidden="true"
                            className="report-option-blur"
                          />
                        )}
                        {tapOrigin.value === value && (
                          <span
                            key={tapOrigin.key}
                            ref={animateReportRipple}
                            aria-hidden="true"
                            className="report-option-ripple"
                            style={{ '--tap-x': `${tapOrigin.x}px`, '--tap-y': `${tapOrigin.y}px` } as CSSProperties}
                          />
                        )}
                        <input
                          type="radio"
                          name={`report-reason-${targetType}-${targetId}`}
                          value={value}
                          checked={category === value}
                          onChange={() => { if (!suppressChangeRef.current) setCategory(value) }}
                          className="relative z-10 h-4 w-4 shrink-0 accent-white"
                        />
                        <span className="relative z-10">{t(labelKey)}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div>
                  <label htmlFor={`report-detail-${targetType}-${targetId}`} className="text-sm font-semibold text-white">
                    {t('humanReportDetailTitle')}
                  </label>
                  <textarea
                    id={`report-detail-${targetType}-${targetId}`}
                    value={detail}
                    onChange={(event) => setDetail(event.target.value.slice(0, DETAIL_MAX))}
                    maxLength={DETAIL_MAX}
                    rows={3}
                    placeholder={t('humanReportDetailPlaceholder')}
                    className="mt-2 w-full resize-none rounded-2xl border border-white/10 bg-black/50 px-3.5 py-3 text-sm leading-relaxed text-white placeholder:text-white/35 focus:border-white/50 focus:outline-none"
                  />
                  <div className="mt-1.5 flex items-center justify-between text-xs text-white/50">
                    <span>{detailLength < DETAIL_MIN ? t('humanReportDetailMin', { count: DETAIL_MIN }) : t('humanReportDetailReady')}</span>
                    <span>{detailLength}/{DETAIL_MAX}</span>
                  </div>
                </div>

                {error && (
                  <p role="alert" className="rounded-2xl border border-red-400/30 bg-red-950/60 px-3.5 py-2.5 text-sm text-red-100">
                    {error}
                  </p>
                )}

              </div>
            )}
            </div>
            {!done && ownerSessionActive && (
              <div className="relative z-20 shrink-0 border-t border-white/10 bg-black/55 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-md">
              <button
                ref={submitButtonRef}
                type="button"
                onPointerDown={(event) => {
                  if (!canSend) return
                  const rect = event.currentTarget.getBoundingClientRect()
                  submitRippleCounterRef.current += 1
                  setSubmitRipple({ x: event.clientX - rect.left, y: event.clientY - rect.top, key: submitRippleCounterRef.current })
                }}
                onClick={() => void submit()}
                disabled={!canSend}
                style={{ backgroundImage: 'linear-gradient(90deg, rgba(255,255,255,0.28) 0%, rgba(255,255,255,0.08) 28%, rgba(255,255,255,0.02) 50%, rgba(255,255,255,0.08) 72%, rgba(255,255,255,0.28) 100%)' }}
                className="report-submit-button relative w-full overflow-hidden rounded-full border border-white/30 bg-black/45 px-4 py-3 font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] transition-[opacity,color,background-color] duration-500 enabled:hover:bg-white/20 disabled:cursor-not-allowed disabled:text-white/55 disabled:opacity-50"
              >
                {submitRipple && (
                  <span
                    key={submitRipple.key}
                    ref={animateReportRipple}
                    aria-hidden="true"
                    className="report-submit-ripple"
                    style={{ '--tap-x': `${submitRipple.x}px`, '--tap-y': `${submitRipple.y}px` } as CSSProperties}
                  />
                )}
                <span className="relative z-10">{sending ? t('reportSending') : t('humanReportSubmit')}</span>
              </button>
              </div>
            )}
          </div>
          )}
        </BottomSheet>
      )}
    </>
  )
}
