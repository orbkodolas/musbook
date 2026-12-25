import { useEffect, useRef, useState } from 'react'
import gsap from 'gsap'
import { useTranslation } from 'react-i18next'

export default function BirthDateGate({
  ownerToken,
  deadlineAt,
  closable = false,
  onClose,
  onSaved,
}: {
  ownerToken: string
  deadlineAt?: number | string | null
  closable?: boolean
  onClose?: () => void
  onSaved: () => void
}) {
  const { t, i18n } = useTranslation()
  // Postgres bigint values can arrive as numeric strings; never pass
  // them straight to Date, which would render "Invalid Date".
  const deadlineMs = Number(deadlineAt)
  const deadlineLabel = Number.isFinite(deadlineMs) && deadlineMs > 0
    ? new Date(deadlineMs).toLocaleString(
        i18n.language?.toLowerCase().startsWith('hu') ? 'hu-HU' : 'en-GB',
        { dateStyle: 'medium', timeStyle: 'short' },
      )
    : null
  const [birthDate, setBirthDate] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showWhy, setShowWhy] = useState(false)
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const whyPanelRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const ctx = gsap.context(() => {
      gsap.fromTo(backdropRef.current, { opacity: 0 }, { opacity: 1, duration: 0.28, ease: 'power2.out' })
      gsap.fromTo(panelRef.current, { yPercent: 105 }, { yPercent: 0, duration: 0.55, ease: 'power3.out' })
    })
    return () => ctx.revert()
  }, [])

  useEffect(() => {
    if (!showWhy || !whyPanelRef.current) return
    gsap.fromTo(whyPanelRef.current, { yPercent: 105 }, { yPercent: 0, duration: 0.5, ease: 'power3.out' })
  }, [showWhy])

  const birthDateValid = (() => {
    const parts = birthDate.split('.')
    if (parts.length !== 3 || parts[0].length !== 4 || parts[1].length !== 2 || parts[2].length !== 2) return false
    const birth = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
    if (birth.getFullYear() !== Number(parts[0]) || birth.getMonth() !== Number(parts[1]) - 1 || birth.getDate() !== Number(parts[2])) return false
    const now = new Date()
    let age = now.getFullYear() - birth.getFullYear()
    const monthDiff = now.getMonth() - birth.getMonth()
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) age -= 1
    return age >= 18 && age <= 120
  })()

  async function save() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/owner/birth-date', {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ birthDate, accepted }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        throw new Error(data?.error || t('birthDateError'))
      }
      onSaved()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t('birthDateError'))
    } finally {
      setBusy(false)
    }
  }

  const close = () => {
    if (!closable || !onClose) return
    gsap.to(panelRef.current, { yPercent: 105, duration: 0.35, ease: 'power2.in' })
    gsap.to(backdropRef.current, { opacity: 0, duration: 0.35, ease: 'power2.in', onComplete: onClose })
  }

  return (
    <div ref={backdropRef} onClick={(event) => { if (event.target === event.currentTarget) close() }} className="fixed inset-0 z-[200] flex items-end justify-center backdrop-blur-md">
      <section ref={panelRef} role="dialog" aria-modal="true" aria-labelledby="birth-date-title" className="max-h-[100dvh] w-full max-w-[560px] overflow-y-auto rounded-t-[28px] bg-[#0b1020] px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 text-white will-change-transform [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [@media(max-height:700px)]:px-4">
        <div className="mx-auto mb-3 h-1 w-12 rounded-full bg-white/20" />
        <div className="flex items-start justify-between gap-4">
          <h2 id="birth-date-title" className="text-2xl font-semibold">{t('birthDateTitle')}</h2>
          {closable && (
            <button type="button" aria-label={t('close')} onClick={close} className="shrink-0 rounded-full bg-white/5 px-3 py-1 text-lg leading-none text-white/80">×</button>
          )}
        </div>
        <p className="px-1 pt-1 text-sm text-white/70">{t('birthDateIntro')}</p>
        {deadlineLabel ? (
          <p className="px-1 pt-1 text-sm font-medium text-amber-200">
            {t('birthDateDeadline', { date: deadlineLabel })}
          </p>
        ) : null}
        <button type="button" onClick={() => setShowWhy(true)} className="mt-3 px-1 text-sm text-white/60 underline decoration-white/25 underline-offset-4">
          {t('birthDateWhy')}
        </button>
        <div className="relative pt-2">
          <input
            className="peer w-full rounded-none border-0 border-b border-white/15 bg-transparent px-1 py-2 pr-10 text-white outline-none focus:border-violet-400"
            id="birth-date-backfill"
            name="birthDate"
            type="text"
            inputMode="numeric"
            autoComplete="bday"
            placeholder=" "
            value={birthDate}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, '').slice(0, 8)
              setBirthDate([digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8)].filter(Boolean).join('.'))
            }}
          />
          <span className="pointer-events-none absolute left-1 top-4 text-base text-white/35 transition-all duration-200 peer-focus:top-0 peer-focus:text-xs peer-focus:text-violet-300 peer-[:not(:placeholder-shown)]:top-0 peer-[:not(:placeholder-shown)]:text-xs">
            {t('birthDateLabel')}
          </span>
          <button
            type="button"
            aria-label="Naptár megnyitása"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              const picker = document.getElementById('birth-date-backfill-picker') as HTMLInputElement | null
              if (picker) {
                try { picker.showPicker() } catch { picker.focus(); picker.click() }
              }
            }}
            className="absolute right-1 top-1/2 -translate-y-1/3 p-1 text-white/50"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
          </button>
          <input
            id="birth-date-backfill-picker"
            type="date"
            tabIndex={-1}
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 right-0 h-px w-px opacity-0 [color-scheme:dark]"
            onChange={(event) => {
              const [year, month, day] = event.target.value.split('-')
              if (year && month && day) setBirthDate(`${year}.${month}.${day}`)
            }}
          />
        </div>
        {birthDate && !birthDateValid && (
          <p className="px-1 pt-1.5 text-xs text-red-300">{t('birthDateUnder18')}</p>
        )}
        <label className="mt-3 flex cursor-pointer items-center gap-3 px-1 text-sm leading-snug text-white/70">
          <input
            type="checkbox"
            checked={accepted}
            onChange={(event) => setAccepted(event.target.checked)}
            className="h-5 w-5 shrink-0 accent-violet-500"
          />
          <span>
            {t('birthDateAcceptBefore')}
            <a href="/terms" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="font-medium text-white underline decoration-violet-400/70 underline-offset-4">{t('birthDateAcceptTerms')}</a>
            {t('birthDateAcceptBetween')}
            <a href="/privacy" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="font-medium text-white underline decoration-violet-400/70 underline-offset-4">{t('birthDateAcceptPrivacy')}</a>
            {t('birthDateAcceptAfter')}
          </span>
        </label>
        {error && (
          <p role="alert" className="px-1 pt-2 text-sm text-red-300">{error}</p>
        )}
        <button
          disabled={busy || !birthDateValid || !accepted}
          onClick={() => void save()}
          className="mt-4 w-full rounded-full bg-violet-600 py-2.5 font-semibold text-white transition disabled:opacity-40 active:scale-95"
        >
          {t('birthDateSave')}
        </button>
        {closable && (
          <button type="button" onClick={close} className="mt-2 w-full rounded-full py-2.5 text-sm font-semibold text-white/70 transition hover:bg-white/5 active:scale-95">
            {t('birthDateLater')}
          </button>
        )}
      </section>
      {showWhy && (
        <div className="fixed inset-0 z-[210] flex items-end justify-center backdrop-blur-md">
          <section ref={whyPanelRef} role="dialog" aria-modal="true" aria-labelledby="birth-date-why-title" className="max-h-[100dvh] w-full max-w-[560px] overflow-y-auto rounded-t-[28px] bg-[#0b1020] px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 text-white will-change-transform [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [@media(max-height:700px)]:px-4">
            <div className="mx-auto mb-3 h-1 w-12 rounded-full bg-white/20" />
            <div className="flex items-start justify-between gap-4">
              <h3 id="birth-date-why-title" className="text-2xl font-semibold">{t('birthDateWhy')}</h3>
              <button type="button" aria-label={t('birthDateClose')} onClick={() => setShowWhy(false)} className="shrink-0 rounded-full bg-white/5 px-3 py-1 text-lg leading-none text-white/80">×</button>
            </div>
            <p className="px-1 pt-2 text-sm leading-relaxed text-white/70">{t('birthDateWhyBody')}</p>
            <button type="button" onClick={() => setShowWhy(false)} className="mt-4 w-full rounded-full bg-violet-600 py-2.5 font-semibold text-white transition active:scale-95">
              {t('birthDateClose')}
            </button>
          </section>
        </div>
      )}
    </div>
  )
}
