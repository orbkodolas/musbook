import { useState } from 'react'
import { useTranslation } from 'react-i18next'

export default function LegalGate({
  ownerToken,
  registrationPending = false,
  onAccepted,
}: {
  ownerToken: string
  registrationPending?: boolean
  onAccepted: () => void
}) {
  const { t } = useTranslation()
  const [checks, setChecks] = useState({
    privacy: false,
    terms: false,
    contentResponsibility: false,
    storyApproval: false,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const items = [
    ['privacy', 'legalPrivacy'],
    ['terms', 'legalTerms'],
    ['contentResponsibility', 'legalContent'],
    ['storyApproval', 'legalStory'],
  ] as const

  async function accept() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/owner/legal/accept', {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
        body: JSON.stringify(checks),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        throw new Error(data?.error || t('legalAcceptError'))
      }
      onAccepted()
    } catch (acceptError) {
      setError(acceptError instanceof Error ? acceptError.message : t('legalAcceptError'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[200] overflow-y-auto bg-black/95 p-3">
      <div className="mx-auto my-4 w-full max-w-[560px] rounded-3xl bg-[#0e121d] p-5 text-white">
        <h2 className="text-xl font-bold">
          {t(registrationPending ? 'legalRegistrationTitle' : 'legalTitle')}
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-white/75">
          {t(registrationPending ? 'legalRegistrationIntro' : 'legalIntro')}
        </p>
        <div className="mt-4 space-y-3">
          {items.map(([key, label]) => (
            <label
              key={key}
              className="flex cursor-pointer gap-3 rounded-2xl bg-white/5 p-3 text-sm leading-relaxed"
            >
              <input
                type="checkbox"
                checked={checks[key]}
                onChange={(event) => setChecks({ ...checks, [key]: event.target.checked })}
                className="mt-1 h-5 w-5 shrink-0 accent-violet-500"
              />
              <span>{t(label)}</span>
            </label>
          ))}
        </div>
        <div className="mt-4 flex gap-4 text-sm text-violet-300">
          <a href="/privacy" target="_blank">{t('legalPrivacyLink')}</a>
          <a href="/terms" target="_blank">{t('legalTermsLink')}</a>
        </div>
        {error && (
          <p role="alert" className="mt-4 rounded-2xl bg-red-500/10 p-3 text-sm text-red-200">
            {error}
          </p>
        )}
        <button
          disabled={busy || !Object.values(checks).every(Boolean)}
          onClick={() => void accept()}
          className="mt-5 w-full rounded-full bg-violet-600 py-3 font-semibold disabled:opacity-40 active:scale-95"
        >
          {t('legalAccept')}
        </button>
      </div>
    </div>
  )
}
