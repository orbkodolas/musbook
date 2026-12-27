import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Flag } from 'lucide-react'

const CATEGORIES = [
  ['illegal_content', 'reportCatIllegal'],
  ['copyright', 'reportCatCopyright'],
  ['privacy_personal_data', 'reportCatPrivacy'],
  ['harassment', 'reportCatHarassment'],
  ['sexual_content', 'reportCatSexual'],
  ['child_safety', 'reportCatChildSafety'],
  ['fraud_phishing', 'reportCatFraud'],
  ['spam', 'reportCatSpam'],
  ['other', 'reportCatOther'],
] as const

interface ReportStatus {
  referenceCode: string
  category: string
  url: string
  status: string
  decisionReason: string | null
  appealStatus: string | null
}

/**
 * DSA-style notice form for allegedly illegal public content. Works
 * without an account; the reference code returned on submission is
 * the reporter's credential for status lookup and appeal.
 */
export default function PublicReportPage({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation()
  const [category, setCategory] = useState<string>('illegal_content')
  const [url, setUrl] = useState('')
  const [description, setDescription] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [reporterName, setReporterName] = useState('')
  const [goodFaith, setGoodFaith] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [referenceCode, setReferenceCode] = useState<string | null>(null)

  const [lookupCode, setLookupCode] = useState('')
  const [status, setStatus] = useState<ReportStatus | null>(null)
  const [appealReason, setAppealReason] = useState('')
  const [appealSent, setAppealSent] = useState(false)

  const inputClass =
    'mt-2 w-full rounded-2xl border border-white/15 bg-black/35 px-3.5 py-3 text-sm text-white outline-none placeholder-white/55 focus:border-violet-400/60 disabled:opacity-50'
  const labelClass = 'block text-xs font-medium text-white/75'

  async function submitReport() {
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/public-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          url: url.trim(),
          description: description.trim(),
          ...(contactEmail.trim() ? { contactEmail: contactEmail.trim() } : {}),
          ...(reporterName.trim() ? { reporterName: reporterName.trim() } : {}),
          goodFaith,
        }),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      setReferenceCode(json.referenceCode)
      setLookupCode(json.referenceCode)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusy(false)
    }
  }

  async function checkStatus() {
    setBusy(true)
    setError(null)
    setAppealSent(false)
    try {
      const r = await fetch(
        `/api/public-reports/${encodeURIComponent(lookupCode.trim().toUpperCase())}/status`,
      )
      const json = await r.json().catch(() => null)
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      setStatus(json)
    } catch (err) {
      setStatus(null)
      setError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusy(false)
    }
  }

  async function submitAppeal() {
    setBusy(true)
    setError(null)
    try {
      const r = await fetch(
        `/api/public-reports/${encodeURIComponent(lookupCode.trim().toUpperCase())}/appeal`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: appealReason.trim() }),
        },
      )
      const json = await r.json().catch(() => null)
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      setAppealSent(true)
      setAppealReason('')
      await checkStatus()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main id="main-content" tabIndex={-1} className="relative min-h-[100dvh] overflow-x-clip bg-[#05070d] text-white">
      <div className="pointer-events-none fixed -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,rgba(59,130,246,.4),transparent_65%)] blur-3xl" />
      <section className="relative mx-auto w-full max-w-2xl px-4 pb-10 pt-5 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xl font-semibold text-[#f5f5f5]">Musbook.</span>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-white/85 backdrop-blur-xl transition hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft size={14} />
            {t('legalBack')}
          </button>
        </div>

        <article className="mt-5 rounded-[2rem] border border-white/15 bg-white/5 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl sm:p-7">
          <div className="flex items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-blue-400/25 bg-blue-500/15 text-blue-200">
              <Flag size={20} />
            </span>
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold leading-tight">{t('reportContentTitle')}</h1>
              <p className="mt-2 text-sm leading-relaxed text-white/70">{t('reportContentIntro')}</p>
            </div>
          </div>

          {error && (
            <p className="mt-4 rounded-2xl border border-red-400/30 bg-red-500/10 px-4 py-3 text-sm text-red-100">
              {error}
            </p>
          )}

          {referenceCode ? (
            <div className="mt-5 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-4 py-4 text-sm text-emerald-50">
              <p>{t('reportSuccess')}</p>
              <p className="mt-1 break-all text-lg font-bold tracking-wide">{referenceCode}</p>
              <p className="mt-1 text-emerald-100/80">{t('reportKeepCode')}</p>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              <label className={labelClass}>
                {t('reportCategory')}
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  disabled={busy}
                  className={inputClass}
                >
                  {CATEGORIES.map(([value, key]) => (
                    <option key={value} value={value} className="bg-[#111623]">
                      {t(key)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={labelClass}>
                {t('reportUrl')}
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://musbook.vercel.app/?postId=…"
                  disabled={busy}
                  className={inputClass}
                />
              </label>
              <label className={labelClass}>
                {t('reportDescription')}
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  disabled={busy}
                  className={inputClass}
                />
              </label>
              <label className={labelClass}>
                {t('reportName')}
                <input value={reporterName} onChange={(e) => setReporterName(e.target.value)} autoComplete="name" disabled={busy} className={inputClass} />
              </label>
              <label className={labelClass}>
                {t('reportContact')}
                <input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  autoComplete="email"
                  disabled={busy}
                  className={inputClass}
                />
              </label>
              <label className="flex items-start gap-3 text-sm leading-relaxed text-white/80">
                <input type="checkbox" checked={goodFaith} onChange={(e) => setGoodFaith(e.target.checked)} disabled={busy} className="mt-1 h-4 w-4 shrink-0" />
                <span>{t('reportGoodFaith')}</span>
              </label>
              <button
                type="button"
                disabled={busy || !url.trim() || !description.trim() || !goodFaith || (category !== 'child_safety' && (!reporterName.trim() || !contactEmail.trim()))}
                onClick={() => void submitReport()}
                className="h-12 w-full rounded-lg bg-violet-600 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
              >
                {busy ? t('reportSending') : t('reportSubmit')}
              </button>
            </div>
          )}

          <div className="mt-8 border-t border-white/10 pt-5">
            <h2 className="text-base font-semibold">{t('reportStatusTitle')}</h2>
            <div className="mt-3 flex gap-2">
              <input
                value={lookupCode}
                onChange={(e) => setLookupCode(e.target.value)}
                placeholder="MB-XXXXX-XXXXX"
                disabled={busy}
                className="min-w-0 flex-1 rounded-2xl border border-white/15 bg-black/35 px-3.5 py-3 text-sm uppercase text-white outline-none placeholder-white/55 focus:border-violet-400/60 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={busy || !lookupCode.trim()}
                onClick={() => void checkStatus()}
                className="shrink-0 rounded-lg border border-white/15 bg-white/5 px-4 text-sm font-semibold transition hover:bg-white/10 disabled:opacity-50"
              >
                {t('reportCheck')}
              </button>
            </div>
            {status && (
              <div className="mt-4 space-y-2 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-4 text-sm text-white/85">
                <p className="break-all">{status.url}</p>
                <p>
                  {t('reportCategory')}: {status.category} · {status.status}
                  {status.appealStatus ? ` · ${status.appealStatus}` : ''}
                </p>
                {status.decisionReason && <p className="leading-relaxed">{status.decisionReason}</p>}
                {appealSent && <p className="text-emerald-200">{t('reportAppealSent')}</p>}
                {status.status !== 'pending' && status.appealStatus !== 'pending' && (
                  <div className="space-y-3 pt-2">
                    <label className={labelClass}>
                      {t('reportAppeal')}
                      <textarea
                        value={appealReason}
                        onChange={(e) => setAppealReason(e.target.value)}
                        rows={3}
                        maxLength={2000}
                        disabled={busy}
                        className={inputClass}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy || !appealReason.trim()}
                      onClick={() => void submitAppeal()}
                      className="h-11 w-full rounded-lg bg-violet-600 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
                    >
                      {t('reportAppealSubmit')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </article>
      </section>
    </main>
  )
}
