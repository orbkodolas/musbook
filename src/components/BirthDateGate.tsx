import { useState } from 'react'
import { useTranslation } from 'react-i18next'

export default function BirthDateGate({
  ownerToken,
  onSaved,
}: {
  ownerToken: string
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const [birthDate, setBirthDate] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showWhy, setShowWhy] = useState(false)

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

  return (
    <div className="fixed inset-0 z-[200] grid place-items-center overflow-y-auto bg-black/95 p-3">
      <div role="dialog" aria-modal="true" aria-labelledby="birth-date-title" className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-[560px] overflow-y-auto rounded-3xl bg-[#0e121d] p-5 text-white">
        <h2 id="birth-date-title" className="text-xl font-bold">{t('birthDateTitle')}</h2>
        <p className="mt-2 text-sm text-white/75">{t('birthDateIntro')}</p>
        <button type="button" onClick={() => setShowWhy(true)} className="mt-2 text-sm font-medium text-violet-300 underline-offset-4 hover:underline">
          {t('birthDateWhy')}
        </button>
        <div className="relative mt-5">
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
        <label className="mt-4 flex cursor-pointer gap-3 rounded-2xl bg-white/5 p-3 text-sm leading-relaxed">
          <input
            type="checkbox"
            checked={accepted}
            onChange={(event) => setAccepted(event.target.checked)}
            className="mt-1 h-5 w-5 shrink-0 accent-violet-500"
          />
          <span>{t('birthDateAccept')}</span>
        </label>
        <div className="mt-4 flex gap-4 text-sm text-violet-300">
          <a href="/privacy" target="_blank" rel="noreferrer">{t('legalPrivacyLink')}</a>
          <a href="/terms" target="_blank" rel="noreferrer">{t('legalTermsLink')}</a>
        </div>
        {error && (
          <p role="alert" className="mt-4 rounded-2xl bg-red-500/10 p-3 text-sm text-red-200">{error}</p>
        )}
        <button
          disabled={busy || !birthDateValid || !accepted}
          onClick={() => void save()}
          className="mt-5 w-full rounded-full bg-violet-600 py-3 font-semibold disabled:opacity-40 active:scale-95"
        >
          {t('birthDateSave')}
        </button>
      </div>
      {showWhy && (
        <div className="fixed inset-0 z-[210] grid place-items-center bg-black/75 p-3">
          <div role="dialog" aria-modal="true" aria-labelledby="birth-date-why-title" className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-[520px] overflow-y-auto rounded-3xl bg-[#151a29] p-5 text-white shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <h3 id="birth-date-why-title" className="text-lg font-bold">{t('birthDateWhy')}</h3>
              <button type="button" aria-label={t('birthDateClose')} onClick={() => setShowWhy(false)} className="shrink-0 rounded-full bg-white/5 px-3 py-1 text-lg leading-none text-white/80">×</button>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-white/75">{t('birthDateWhyBody')}</p>
            <button type="button" onClick={() => setShowWhy(false)} className="mt-5 w-full rounded-full bg-violet-600 py-3 font-semibold active:scale-95">
              {t('birthDateClose')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
