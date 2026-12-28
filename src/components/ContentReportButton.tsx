import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, Flag, X } from 'lucide-react'

const CATEGORIES = [
  ['privacy_personal_data', 'reportReasonPersonalData'],
  ['harassment', 'reportReasonHarassment'],
  ['spam', 'reportReasonSpam'],
  ['false_claim', 'reportReasonFalseClaim'],
  ['prompt_injection', 'reportReasonPromptInjection'],
  ['illegal_content', 'reportReasonIllegal'],
  ['other', 'reportCatOther'],
] as const

const DETAIL_MIN = 10
const DETAIL_MAX = 1000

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
  const [category, setCategory] = useState('')
  const [detail, setDetail] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ referenceCode?: string; deduplicated?: boolean } | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  const detailLength = detail.trim().length
  const canSend = Boolean(ownerSessionActive && category && detailLength >= DETAIL_MIN && detailLength <= DETAIL_MAX && !sending)

  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const updateOpen = useCallback((next: boolean) => {
    setOpen(next)
    onOpenChangeRef.current?.(next)
  }, [])

  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    const trigger = triggerRef.current
    document.body.style.overflow = 'hidden'
    panelRef.current?.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      // The story player also listens for Escape/arrows on window:
      // while the report panel is open those keys belong to the panel.
      if (event.key === 'Escape' || event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.stopPropagation()
      }
      if (event.key === 'Escape') updateOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => {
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
      <button
        ref={triggerRef}
        type="button"
        onClick={() => updateOpen(true)}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/55 transition hover:bg-white/10 hover:text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70 ${className}`}
      >
        <Flag size={18} strokeWidth={1.9} />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[140] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) updateOpen(false)
          }}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-white/10 bg-[#111827] p-5 shadow-2xl sm:rounded-3xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-white">{label}</h2>
                <p className="mt-1 text-sm leading-relaxed text-white/65">{t('humanReportIntro')}</p>
              </div>
              <button
                type="button"
                onClick={() => updateOpen(false)}
                aria-label={t('close')}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/70 transition hover:bg-white/10 hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            {done ? (
              <div className="mt-5 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 p-4 text-sm leading-relaxed text-emerald-100">
                <p className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 size={18} />
                  {done.deduplicated ? t('humanReportDuplicate') : t('humanReportSuccess')}
                </p>
                {done.referenceCode && (
                  <p className="mt-2 text-emerald-100/80">
                    {t('reportReference')}: <span className="font-mono font-semibold">{done.referenceCode}</span>
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => updateOpen(false)}
                  className="mt-4 w-full rounded-full bg-white px-4 py-2.5 font-semibold text-slate-950 transition hover:bg-white/90"
                >
                  {t('close')}
                </button>
              </div>
            ) : !ownerSessionActive ? (
              <div className="mt-5 space-y-4 text-sm leading-relaxed text-white/75">
                <p>{t('humanReportLoginNeeded')}</p>
                <a
                  href="/report-illegal-content"
                  className="block rounded-full bg-white px-4 py-2.5 text-center font-semibold text-slate-950 transition hover:bg-white/90"
                >
                  {t('humanReportPublicForm')}
                </a>
              </div>
            ) : (
              <div className="mt-5 space-y-5">
                <fieldset>
                  <legend className="text-sm font-semibold text-white">{t('humanReportReasonTitle')}</legend>
                  <div className="mt-2 space-y-2">
                    {CATEGORIES.map(([value, labelKey]) => (
                      <label
                        key={value}
                        className={`flex cursor-pointer items-center gap-3 rounded-2xl border px-3.5 py-3 text-sm transition ${
                          category === value
                            ? 'border-amber-300/70 bg-amber-400/10 text-white'
                            : 'border-white/10 bg-white/[0.03] text-white/80 hover:border-white/25'
                        }`}
                      >
                        <input
                          type="radio"
                          name={`report-reason-${targetType}-${targetId}`}
                          value={value}
                          checked={category === value}
                          onChange={() => setCategory(value)}
                          className="h-4 w-4 shrink-0 accent-amber-400"
                        />
                        <span>{t(labelKey)}</span>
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
                    className="mt-2 w-full resize-none rounded-2xl border border-white/10 bg-white/[0.04] px-3.5 py-3 text-sm leading-relaxed text-white placeholder:text-white/35 focus:border-amber-300/70 focus:outline-none"
                  />
                  <div className="mt-1.5 flex items-center justify-between text-xs text-white/50">
                    <span>{detailLength < DETAIL_MIN ? t('humanReportDetailMin', { count: DETAIL_MIN }) : t('humanReportDetailReady')}</span>
                    <span>{detailLength}/{DETAIL_MAX}</span>
                  </div>
                </div>

                {error && (
                  <p role="alert" className="rounded-2xl border border-red-400/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-100">
                    {error}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={!canSend}
                  className="w-full rounded-full bg-amber-400 px-4 py-3 font-semibold text-slate-950 transition enabled:hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {sending ? t('reportSending') : t('humanReportSubmit')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
