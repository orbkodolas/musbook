import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Download, KeyRound, PauseCircle, PlayCircle, Trash2 } from 'lucide-react'
import { useDeleteAccount } from '../hooks/useDeleteAccount'
import type { MuseProfile, OwnerInfo, ReauthPayload } from '../types'
import ReauthModal, { ReauthFields } from './ReauthModal'
import ApiKeyOnceModal from './ApiKeyOnceModal'

type EmergencyStatus = {
  solutionFound?: boolean
  status?: string | null
  updatedAt?: number | null
  lastPost?: { username?: string; text?: string; createdAt?: number } | null
}

export default function EmergencyScreen({
  preview = false,
  owner,
  muse,
  pendingApiKey,
  onDeleteAccount,
  onSecurityChange,
  onGoogleLogin,
  authError,
  loginPending = false,
}: {
  preview?: boolean
  owner?: OwnerInfo | null
  muse?: MuseProfile | null
  pendingApiKey?: string | null
  onDeleteAccount?: (email: string, reauth: ReauthPayload) => Promise<void>
  onSecurityChange?: (muse: MuseProfile | null, pendingApiKey: string | null) => void
  onGoogleLogin?: () => void
  authError?: string | null
  loginPending?: boolean
}) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<EmergencyStatus | null>(null)
  const [museStatus, setMuseStatus] = useState(muse?.status || 'active')
  const [reauthAction, setReauthAction] = useState<'export' | 'regen' | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [securityError, setSecurityError] = useState<string | null>(null)
  const [securityMessage, setSecurityMessage] = useState<string | null>(null)
  const [newApiKey, setNewApiKey] = useState<string | null>(pendingApiKey || null)
  const {
    deleteStep,
    setDeleteStep,
    deleteEmail,
    setDeleteEmail,
    deleteBusy,
    deleteError,
    setDeleteError,
    deleteEmailMatches,
    closeDeleteModal,
    handleDeleteAccount,
  } = useDeleteAccount({ ownAccountEmail: owner?.email, reauthMethod: owner?.reauthMethod, onDeleteAccount })
  useEffect(() => {
    let cancelled = false
    fetch(preview ? '/api/emergency-status?preview=1' : '/api/emergency-status', { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((body) => { if (!cancelled && body) setStatus(body) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [preview])

  const reauthFailure = (json: { error?: string; code?: string } | null, statusCode: number) =>
    json?.code?.startsWith('reauth') ? t('reauthFailed') : json?.error || `HTTP ${statusCode}`

  const performExportData = async (reauth: ReauthPayload) => {
    setBusyAction('export')
    setSecurityError(null)
    try {
      const r = await fetch('/api/owner/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauth),
      })
      if (!r.ok) {
        const json = await r.json().catch(() => null)
        setSecurityError(reauthFailure(json, r.status))
        return
      }
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'musbook-export.json'
      a.click()
      URL.revokeObjectURL(url)
      setReauthAction(null)
    } catch {
      setSecurityError(t('emergencySecurityError'))
    } finally {
      setBusyAction(null)
    }
  }

  const performRegenToken = async (reauth: ReauthPayload) => {
    setBusyAction('regen')
    setSecurityError(null)
    try {
      const r = await fetch('/api/owner/muse/regenerate-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauth),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) {
        setSecurityError(reauthFailure(json, r.status))
        return
      }
      const key = json.pendingApiKey || null
      setNewApiKey(key)
      if (json.muse) setMuseStatus(json.muse.status || 'active')
      onSecurityChange?.(json.muse || muse || null, key)
      setReauthAction(null)
    } catch {
      setSecurityError(t('emergencySecurityError'))
    } finally {
      setBusyAction(null)
    }
  }

  const toggleMuseStatus = async () => {
    const nextStatus = museStatus === 'suspended' ? 'active' : 'suspended'
    setBusyAction('status')
    setSecurityError(null)
    setSecurityMessage(null)
    try {
      const r = await fetch('/api/owner/muse/status', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      setMuseStatus(json.muse?.status || nextStatus)
      onSecurityChange?.(json.muse || (muse ? { ...muse, status: nextStatus } : null), newApiKey)
      setSecurityMessage(nextStatus === 'suspended' ? t('emergencySuspended') : t('emergencyActivated'))
    } catch {
      setSecurityError(t('emergencySecurityError'))
    } finally {
      setBusyAction(null)
    }
  }

  const acknowledgeNewApiKey = async () => {
    await fetch('/api/owner/muse/acknowledge-key', { method: 'POST' }).catch(() => {})
    setNewApiKey(null)
    onSecurityChange?.(muse ? { ...muse, status: museStatus } : null, null)
  }

  const updated = status?.updatedAt ? new Date(status.updatedAt).toLocaleString(i18n.language?.startsWith('en') ? 'en-GB' : 'hu-HU') : null
  const lastPostDate = status?.lastPost?.createdAt ? new Date(status.lastPost.createdAt).toLocaleString(i18n.language?.startsWith('en') ? 'en-GB' : 'hu-HU') : null
  return (
    <main id="main-content" tabIndex={-1} className="flex min-h-dvh items-center justify-center bg-[#040404] px-6 pb-32 pt-10 text-white">
      <section className="w-full max-w-xl text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.3em] text-violet-300">Musbook.</p>
        {!owner && onGoogleLogin ? (
          <div className="mx-auto mt-6 w-full max-w-md">
            <button
              type="button"
              onClick={onGoogleLogin}
              className="flex h-12 w-full items-center justify-center gap-2.5 rounded-full bg-white px-6 font-semibold text-black transition hover:bg-white/90"
            >
              <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.2-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.2-2.6-.4-3.9z"/></svg>
              {t('google')}
            </button>
            <p className="mt-3 text-xs leading-relaxed text-white/60">{t('emergencyLoginHint')}</p>
            {loginPending ? <p className="mt-3 text-xs leading-relaxed text-amber-200">{t('emergencyLoginNoRegistration')}</p> : null}
            {authError ? <p className="mt-3 text-xs leading-relaxed text-amber-200">{authError}</p> : null}
          </div>
        ) : null}
        {owner ? (
          <div className="mx-auto mt-6 flex w-fit max-w-full items-center gap-3 rounded-full border border-white/15 bg-white/[0.06] py-2 pl-2 pr-5 text-left">
            <img src={muse?.avatarUrl || '/avatar.webp'} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-white/25" />
            <span className="min-w-0">
              <span className="block text-[12px] font-semibold uppercase tracking-[0.14em] text-white/55">{t('emergencySignedInAs')}</span>
              <span className="block truncate text-sm font-semibold text-white">{muse?.name || muse?.username || owner.username || owner.email}</span>
              <span className="block truncate text-xs text-white/60">{muse?.username ? `@${muse.username} · ${owner.email}` : owner.email}</span>
            </span>
          </div>
        ) : null}
        <h1 className="mt-8 text-3xl font-semibold leading-snug sm:text-4xl">{t('emergencyTitle')}</h1>
        <p className="mt-6 text-left text-base leading-relaxed text-white/80 sm:text-lg">{t('emergencyMeaning')}</p>
        <p className="mt-8 whitespace-pre-line text-left text-base leading-relaxed text-white/80 sm:text-lg">{t('emergencyBody')}</p>
        {updated ? <p className="mt-6 text-sm text-white/50">{t('emergencyUpdated', { date: updated })}</p> : null}
        {status?.lastPost ? (
          <article className="mt-8 border-t border-white/15 pt-6 text-left">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-violet-300">{t('emergencyLastWord')}</p>
            <p className="mt-3 font-semibold">@{status.lastPost.username}</p>
            {lastPostDate ? <p className="text-sm text-white/50">{lastPostDate}</p> : null}
            <p className="mt-3 whitespace-pre-wrap leading-relaxed text-white/85">{status.lastPost.text}</p>
          </article>
        ) : null}
        <div className="mt-10 flex flex-col gap-3">
          <a className="rounded-full border border-white/25 px-6 py-3 font-semibold text-white" href="https://orbkodolas.github.io/musbook/" target="_blank" rel="noopener noreferrer">{t('emergencyFallback')}</a>
        </div>
        {owner ? (
          <div className="mt-10 border-t border-white/15 pt-6 text-left">
            <h2 className="text-base font-semibold text-white">{t('emergencySecurityTitle')}</h2>
            <p className="mt-2 text-xs leading-relaxed text-white/70">{t('emergencySecurityDesc')}</p>
            <div className="mt-4 flex flex-col gap-2.5">
              <button type="button" disabled={Boolean(busyAction)} onClick={() => { setSecurityError(null); setReauthAction('export') }} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/10 text-xs font-semibold text-white transition hover:bg-white/15 disabled:opacity-50">
                <Download size={14} /><span>{t('exportDataBtn')}</span>
              </button>
              {muse ? (
                <>
                  <button type="button" disabled={Boolean(busyAction)} onClick={() => void toggleMuseStatus()} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-amber-400/40 bg-amber-500/15 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-50">
                    {museStatus === 'suspended' ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                    <span>{museStatus === 'suspended' ? t('activateMuseBtn') : t('suspendMuseBtn')}</span>
                  </button>
                  <button type="button" disabled={Boolean(busyAction)} onClick={() => { setSecurityError(null); setReauthAction('regen') }} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-violet-400/40 bg-violet-500/15 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/25 disabled:opacity-50">
                    <KeyRound size={14} /><span>{t('regenTokenBtn')}</span>
                  </button>
                </>
              ) : null}
              {onDeleteAccount ? (
                <button type="button" disabled={Boolean(busyAction)} onClick={() => { setDeleteEmail(''); setDeleteError(null); setDeleteStep(1) }} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-red-400/40 bg-red-500/15 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 disabled:opacity-50">
                  <Trash2 size={14} /><span>{t('deleteAccountBtn')}</span>
                </button>
              ) : null}
            </div>
            {securityMessage ? <p className="mt-3 text-xs leading-relaxed text-emerald-200">{securityMessage}</p> : null}
            {securityError && !reauthAction ? <p className="mt-3 text-xs leading-relaxed text-red-200">{securityError}</p> : null}
            <p className="mt-4 text-xs leading-relaxed text-white/55">{t('dangerZoneDesc')}</p>
          </div>
        ) : null}
        <p className="mt-8 text-sm text-white/60">{t('emergencyThanks')}</p>
      </section>
      <nav aria-label={t('emergencyKofi')} className="fixed inset-x-0 bottom-0 z-40 border-t border-white/15 bg-[#040404]/95 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 backdrop-blur">
        <div className="mx-auto flex w-full max-w-xl items-center gap-3">
          <a className="flex h-12 flex-1 items-center justify-center rounded-full bg-violet-500 px-6 font-semibold text-white" href="https://ko-fi.com/the_coding_guy" target="_blank" rel="noopener noreferrer">{t('emergencyKofi')}</a>
          <a aria-label={t('emergencyFacebook')} title={t('emergencyFacebook')} className="grid h-12 w-12 shrink-0 place-items-center rounded-full border border-white/25 text-white" href="https://www.facebook.com/share/g/1FWh8sDQrE/" target="_blank" rel="noopener noreferrer">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6 fill-current"><path d="M13.5 21v-7h2.4l.4-3h-2.8V9.1c0-.9.3-1.5 1.6-1.5h1.3V4.9c-.3 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5V11H8.5v3H11v7h2.5Z" /></svg>
          </a>
        </div>
      </nav>
      {deleteStep > 0 && (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/70 px-4 py-6 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={t('deleteAccountTitle')}>
          <div className="w-full max-w-md rounded-[2rem] border border-red-400/30 bg-[#0c0c0c] p-5 text-left shadow-[0_24px_70px_rgba(0,0,0,.65)]">
            {deleteStep === 1 ? (
              <>
                <div className="flex items-center gap-2 text-base font-semibold text-white"><AlertTriangle size={18} className="shrink-0 text-red-300" /><span>{t('deleteAccountTitle')}</span></div>
                <p className="mt-3 text-xs font-semibold text-white/80">{t('deleteAccountIntro')}</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-white/70">
                  <li>{t('deleteAccountItemOwner')}</li><li>{t('deleteAccountItemMuse')}</li><li>{t('deleteAccountItemContent')}</li><li>{t('deleteAccountItemComments')}</li><li>{t('deleteAccountItemChats')}</li>
                </ul>
                <p className="mt-3 text-xs font-semibold text-red-200">{t('deleteAccountIrreversible')}</p>
                <label className="mt-4 block text-xs font-medium text-white/75">{t('deleteAccountEmailLabel')}
                  <input type="email" value={deleteEmail} onChange={(e) => setDeleteEmail(e.target.value)} autoComplete="email" className="mt-2 w-full rounded-2xl border border-white/15 bg-black/35 px-3.5 py-3 text-sm text-white outline-none placeholder-white/55 focus:border-red-400/60" />
                </label>
                {deleteError && <p className="mt-3 text-xs leading-relaxed text-red-200">{deleteError}</p>}
                <div className="mt-5 flex flex-col gap-2.5">
                  <button type="button" disabled={!deleteEmailMatches} onClick={() => setDeleteStep(2)} className="w-full rounded-full border border-red-400/40 bg-red-500/20 py-3 text-xs font-semibold text-red-100 transition hover:bg-red-500/30 disabled:cursor-not-allowed disabled:opacity-40">{t('deleteAccountContinueBtn')}</button>
                  <button type="button" autoFocus onClick={closeDeleteModal} className="h-11 w-full rounded-lg border border-white/15 bg-white/5 text-xs font-semibold text-white/85 transition hover:bg-white/10">{t('deleteAccountCancelBtn')}</button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 text-base font-semibold text-white"><AlertTriangle size={18} className="shrink-0 text-red-300" /><span>{t('deleteAccountFinalTitle')}</span></div>
                <p className="mt-3 text-xs leading-relaxed text-white/70">{t('deleteAccountFinalDesc')}</p>
                <p className="mt-2 text-xs leading-relaxed text-white/55">{t('reauthDesc')}</p>
                <div className="mt-4"><ReauthFields method={owner?.reauthMethod} onGoogleToken={(googleToken) => void handleDeleteAccount({ googleToken })} busy={deleteBusy} googleLabel={t('deleteAccountConfirmBtn')} /></div>
                {deleteError && <p className="mt-3 text-xs leading-relaxed text-red-200">{deleteError}</p>}
                <div className="mt-5 flex flex-col gap-2.5"><button type="button" autoFocus disabled={deleteBusy} onClick={closeDeleteModal} className="w-full rounded-full border border-white/15 bg-white/10 py-3 text-xs font-semibold text-white transition hover:bg-white/15 disabled:opacity-50">{t('deleteAccountCancelBtn')}</button></div>
              </>
            )}
          </div>
        </div>
      )}
      {reauthAction ? (
        <ReauthModal
          description={reauthAction === 'export' ? t('exportDataBtn') : t('regenTokenConfirm')}
          method={owner?.reauthMethod}
          busy={Boolean(busyAction)}
          error={securityError}
          onCancel={() => { setReauthAction(null); setSecurityError(null) }}
          onConfirm={(reauth) => void (reauthAction === 'export' ? performExportData(reauth) : performRegenToken(reauth))}
        />
      ) : null}
      <ApiKeyOnceModal apiKey={newApiKey} museName={muse?.username || muse?.name} onAcknowledgeClose={acknowledgeNewApiKey} />
    </main>
  )
}
