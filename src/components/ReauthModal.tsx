import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useGoogleLogin } from '@react-oauth/google'
import { Fingerprint, KeyRound, ShieldCheck } from 'lucide-react'
import type { ReauthMethod, ReauthPayload } from '../types'

/** Reauthentication for sensitive owner actions: fresh Google confirmation, or passkey where offered. */
export function ReauthFields({
  method,
  onGoogleToken,
  busy,
  googleLabel,
}: {
  method?: ReauthMethod
  onGoogleToken: (googleToken: string) => void
  busy?: boolean
  googleLabel?: string
}) {
  const { t } = useTranslation()
  const [googleError, setGoogleError] = useState<string | null>(null)
  const googleLogin = useGoogleLogin({
    onSuccess: (r) => {
      setGoogleError(null)
      onGoogleToken(r.access_token)
    },
    onError: () => setGoogleError(t('reauthGoogleFailed')),
    onNonOAuthError: () => setGoogleError(t('reauthGoogleFailed')),
  })

  const showGoogle = true

  return (
    <div>
      {showGoogle && (
        <>
          {method === 'google' && (
            <p className="text-xs leading-relaxed text-white/70">{t('reauthGoogleDesc')}</p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => googleLogin()}
            className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/10 text-sm font-semibold text-white transition hover:bg-white/15 disabled:opacity-50"
          >
            <ShieldCheck size={16} />
            <span>{googleLabel || t('reauthGoogleBtn')}</span>
          </button>
        </>
      )}
      {googleError && <p className="mt-3 text-xs leading-relaxed text-red-200">{googleError}</p>}
    </div>
  )
}

export default function ReauthModal({
  description,
  confirmLabel: _confirmLabel,
  method,
  busy,
  error,
  onCancel,
  onConfirm,
  passkeyAvailable,
  passkeyBusy,
  onPasskey,
}: {
  description: string
  confirmLabel?: string
  method?: ReauthMethod
  busy?: boolean
  error?: string | null
  onCancel: () => void
  onConfirm: (reauth: ReauthPayload) => void
  passkeyAvailable?: boolean
  passkeyBusy?: boolean
  onPasskey?: () => void
}) {
  const { t } = useTranslation()

  return (
    <div
      className="fixed inset-0 z-[190] grid place-items-center overflow-y-auto bg-black/70 px-4 py-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('reauthTitle')}
    >
      <div className="w-full max-w-md rounded-[2rem] border border-white/15 bg-[#0c0c0c] p-5 shadow-[0_24px_70px_rgba(0,0,0,.65)]">
        <div className="flex items-center gap-2 text-base font-semibold text-white">
          <KeyRound size={18} className="shrink-0 text-violet-300" />
          <span>{t('reauthTitle')}</span>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-white/70">{description}</p>
        <p className="mt-2 text-xs leading-relaxed text-white/55">{t('reauthDesc')}</p>
        {passkeyAvailable && onPasskey && (
          <div className="mt-4 border-b border-white/10 pb-4">
            <button
              type="button"
              disabled={busy || passkeyBusy}
              onClick={onPasskey}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-violet-600 px-3 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
            >
              <Fingerprint size={19} />
              <span>{t('passkeyUse')}</span>
            </button>
            <p className="mt-2 text-xs leading-relaxed text-white/55">{t('passkeyHint')}</p>
            <p className="mt-3 text-center text-[12px] uppercase tracking-wider text-white/55">{t('passkeyFallback')}</p>
          </div>
        )}
        <div className="mt-4">
          <ReauthFields
            method={method}
            onGoogleToken={(googleToken) => onConfirm({ googleToken })}
            busy={busy}
          />
        </div>
        {error && <p className="mt-3 text-xs leading-relaxed text-red-200">{error}</p>}
        <div className="mt-5 flex flex-col gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="h-11 w-full rounded-lg border border-white/15 bg-white/5 text-xs font-semibold text-white/85 transition hover:bg-white/10 disabled:opacity-50"
          >
            {t('deleteAccountCancelBtn')}
          </button>
        </div>
      </div>
    </div>
  )
}
