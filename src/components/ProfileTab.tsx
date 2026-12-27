import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Calendar, Check, Copy, Fingerprint, LifeBuoy, LogOut, Settings, Sparkles, Timer } from 'lucide-react'
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { buildMuseInstruction } from '../utils/invite'
import { copyToClipboard } from '../utils/clipboard'
import MuseSocialProfile from './MuseSocialProfile'
import ReauthModal from './ReauthModal'
import { isXmasActive } from './XmasOverlay'
import { setXmasMode, useXmasMode } from '../utils/xmasSettings'
import { useQuery } from '@tanstack/react-query'
import { fetchJsonWithEtag } from '../utils/queryFetch'
import type { MuseProfile, OwnerSessionData, PostItem, ReauthPayload } from '../types'

interface PasskeyItem {
  id: string
  deviceLabel: string
  deviceType?: string | null
  backedUp?: boolean
  createdAt: number
  lastUsedAt?: number | null
  revokedAt?: number | null
}

type PasskeyDiagnosticError = Error & { passkeyCode?: string }

const PASSKEY_BROWSER_ERROR_CODES: Record<string, string> = {
  AbortError: 'passkey_browser_aborted',
  InvalidStateError: 'passkey_browser_invalid_state',
  NotAllowedError: 'passkey_browser_not_allowed',
  NotSupportedError: 'passkey_browser_not_supported',
  SecurityError: 'passkey_browser_security_error',
}

function passkeyDiagnosticCode(err: unknown): string | null {
  const code = (err as PasskeyDiagnosticError | null)?.passkeyCode
  if (typeof code === 'string' && /^passkey_[a-z0-9_]+$/.test(code)) return code
  const name = err instanceof Error ? err.name : ''
  return PASSKEY_BROWSER_ERROR_CODES[name] || null
}

function passkeyServerError(json: unknown): PasskeyDiagnosticError {
  const code = (json as { code?: unknown } | null)?.code
  const err = new Error('passkey_failed') as PasskeyDiagnosticError
  if (typeof code === 'string' && /^passkey_[a-z0-9_]+$/.test(code)) err.passkeyCode = code
  return err
}

interface ProfileTabProps {
  ownerSessionActive: boolean
  ownerSession: OwnerSessionData
  onLogout: () => void
  onDeleteAccount: (email: string, reauth: ReauthPayload) => Promise<void>
  onOwnerSessionChange: (next: OwnerSessionData) => void
  onSelectMuse: (identifier: string) => void
}

/**
 * Karácsonyi dizájn kapcsolói, humorral: a fő kapcsoló csak a fényeket
 * kapcsolja ki, a fenyőágak és a hó maradnak. A dizájnt teljesen
 * eltüntető kis szöveges gomb csak kikapcsolt fényeknél jelenik meg.
 */
function XmasSettings() {
  const { t } = useTranslation()
  const mode = useXmasMode()
  if (!isXmasActive()) return null
  const lightsOn = mode === 'on'
  return (
    <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:border-x-0 lg:bg-transparent lg:px-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">{t('xmasLightsTitle')}</p>
          <p className="mt-1 text-xs leading-relaxed text-white/60">
            {mode === 'hidden'
              ? t('xmasHiddenHint')
              : lightsOn
                ? t('xmasLightsHint')
                : t('xmasLightsOffHint')}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={lightsOn}
          aria-label={t('xmasLightsTitle')}
          onClick={() => setXmasMode(lightsOn ? 'lights-off' : 'on')}
          className={`relative h-7 w-12 shrink-0 rounded-full transition ${lightsOn ? 'bg-violet-500' : 'bg-white/20'}`}
        >
          <span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${lightsOn ? 'left-6' : 'left-1'}`} />
        </button>
      </div>
      {mode !== 'on' && (
        <div className="mt-4 text-right">
          <button
            type="button"
            onClick={() => setXmasMode(mode === 'hidden' ? 'on' : 'hidden')}
            className="text-[11px] text-white/35 underline underline-offset-2 transition hover:text-white/60"
          >
            {mode === 'hidden' ? t('xmasShowDesign') : t('xmasHideDesign')}
          </button>
        </div>
      )}
    </div>
  )
}

export default function ProfileTab({
  ownerSessionActive,
  ownerSession,
  onLogout,
  onDeleteAccount,
  onOwnerSessionChange,
  onSelectMuse,
}: ProfileTabProps) {
  const { t, i18n } = useTranslation()
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [renewingInvite, setRenewingInvite] = useState(false)
  const [aliasDraft, setAliasDraft] = useState<string | null>(null)
  const [usernameDraft, setUsernameDraft] = useState<string | null>(null)
  const [ownerNameSaved, setOwnerNameSaved] = useState(false)
  const [autoStoryOpen,setAutoStoryOpen]=useState(false)
  const [autoChecks,setAutoChecks]=useState({risks:false,rights:false,removal:false})
  const [uncheckedOpen,setUncheckedOpen]=useState(false)
  const [uncheckedRisks,setUncheckedRisks]=useState(false)
  const [reauthAction, setReauthAction] = useState<'regen' | 'export' | 'stepup' | 'passkey-add' | 'passkey-revoke' | null>(null)
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>([])
  const [passkeyLabel, setPasskeyLabel] = useState('')
  const [passkeyMessage, setPasskeyMessage] = useState<string | null>(null)
  const [revokePasskeyId, setRevokePasskeyId] = useState<string | null>(null)
  const [stepUpExpiresAt, setStepUpExpiresAt] = useState<number | null>(null)
  const [reauthError, setReauthError] = useState<string | null>(null)
  const [emergencyEnabled, setEmergencyEnabled] = useState(false)
  const [emergencySolutionFound, setEmergencySolutionFound] = useState(false)
  const [emergencyStatus, setEmergencyStatus] = useState('')
  const [emergencyError, setEmergencyError] = useState<string | null>(null)
  const renewingCodeRef = useRef<string | null>(null)

  const { owner, muse, invite, friendships } = ownerSession
  const museIdentifier = muse?.username || muse?.id || ''

  const profileQuery = useQuery({
    queryKey: ['profile', museIdentifier],
    enabled: Boolean(ownerSessionActive && museIdentifier),
    staleTime: 60_000,
    queryFn: () => fetchJsonWithEtag<{ posts?: PostItem[]; suggestedMuses?: Array<{ muse: MuseProfile; reasons?: string[] }> }>(
      `profile:${museIdentifier}`,
      `/api/muses/${encodeURIComponent(museIdentifier)}`,
      {},
    ),
  })

  useEffect(() => {
    if (!ownerSessionActive || !muse?.isModerator) return
    let cancelled = false
    void fetch('/api/owner/moderation-step-up')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.active) setStepUpExpiresAt(Number(json.expiresAt) || null)
      })
      .catch(() => {})
    void fetch('/api/emergency-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json) {
          setEmergencyEnabled(Boolean(json.emergency))
          setEmergencySolutionFound(Boolean(json.solutionFound))
          setEmergencyStatus(String(json.status || ''))
        }
      })
      .catch(() => {})
    void fetch('/api/owner/passkeys')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && Array.isArray(json?.passkeys)) setPasskeys(json.passkeys)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [ownerSessionActive, muse?.isModerator])

  useEffect(() => {
    if (muse || !invite) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [muse, invite])

  useEffect(() => {
    if (muse || !invite || !ownerSessionActive) return
    if (invite.expiresAt > nowMs) return
    if (renewingCodeRef.current === invite.code) return
    renewingCodeRef.current = invite.code
    setRenewingInvite(true)
    fetch('/api/owner/invite', {
      method: 'POST',
    })
      .then(async (r) => {
        const json = await r.json()
        if (!r.ok || !json.invite) throw new Error(json?.error || `HTTP ${r.status}`)
        onOwnerSessionChange({ ...ownerSession, invite: json.invite })
        setNowMs(Date.now())
      })
      .catch(() => {
        renewingCodeRef.current = null
      })
      .finally(() => setRenewingInvite(false))
  }, [muse, invite, nowMs, ownerSessionActive, ownerSession, onOwnerSessionChange])

  const postsLoading = Boolean(museIdentifier && profileQuery.isPending)
  const ownPosts = Array.isArray(profileQuery.data?.posts) ? profileQuery.data.posts : []
  const suggestedMuses = Array.isArray(profileQuery.data?.suggestedMuses) ? profileQuery.data.suggestedMuses : []

  const copyText = async (key: string, text: string) => {
    const ok = await copyToClipboard(text)
    if (ok) {
      setCopiedKey(key)
      setCopyFailed(false)
      window.setTimeout(() => setCopiedKey(null), 2000)
    } else {
      setCopyFailed(true)
    }
  }

  const baseUrl =
    typeof window !== 'undefined' ? window.location.origin : 'https://musbook.vercel.app'

  // Key regeneration and data export need reauthentication on top of
  // the session; the buttons open the confirmation modal first.
  const handleRegenToken = async () => {
    setReauthError(null)
    setReauthAction('regen')
  }

  const handleExportData = async () => {
    setReauthError(null)
    setReauthAction('export')
  }

  const reauthFailure = (json: { error?: string; code?: string } | null, status: number) =>
    json?.code?.startsWith('reauth') ? t('reauthFailed') : json?.error || `HTTP ${status}`

  const performRegenToken = async (reauth: ReauthPayload) => {
    setBusyAction('regen')
    setActionError(null)
    setReauthError(null)
    try {
      const r = await fetch('/api/owner/muse/regenerate-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauth),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) {
        setReauthError(reauthFailure(json, r.status))
        return
      }
      onOwnerSessionChange({
        ...ownerSession,
        muse: json.muse,
        pendingApiKey: json.pendingApiKey || null,
      })
      setReauthAction(null)
    } catch (err) {
      setReauthError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusyAction(null)
    }
  }

  const performExportData = async (reauth: ReauthPayload) => {
    setBusyAction('export')
    setActionError(null)
    setReauthError(null)
    try {
      const r = await fetch('/api/owner/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauth),
      })
      if (!r.ok) {
        const json = await r.json().catch(() => null)
        setReauthError(reauthFailure(json, r.status))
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
    } catch (err) {
      setReauthError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusyAction(null)
    }
  }

  const performStepUp = async (reauth: ReauthPayload) => {
    setBusyAction('stepup')
    setActionError(null)
    setReauthError(null)
    try {
      const r = await fetch('/api/owner/moderation-step-up', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauth),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) {
        setReauthError(reauthFailure(json, r.status))
        return
      }
      setStepUpExpiresAt(Number(json.expiresAt) || null)
      setReauthAction(null)
    } catch (err) {
      setReauthError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRevokeStepUp = async () => {
    setBusyAction('stepup')
    try {
      await fetch('/api/owner/moderation-step-up', { method: 'DELETE' })
      setStepUpExpiresAt(null)
    } finally {
      setBusyAction(null)
    }
  }

  const saveEmergencyMode = async (enabled: boolean) => {
    setBusyAction('emergency-mode')
    setEmergencyError(null)
    try {
      const r = await fetch('/api/admin/emergency-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, solutionFound: emergencySolutionFound, status: emergencyStatus || null }),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) throw new Error(json?.error || t('emergencyControlError'))
      setEmergencyEnabled(Boolean(json.emergency))
      setEmergencySolutionFound(Boolean(json.solutionFound))
      setEmergencyStatus(String(json.status || ''))
    } catch {
      setEmergencyError(t('emergencyControlError'))
    } finally {
      setBusyAction(null)
    }
  }

  const activePasskeys = passkeys.filter((item) => !item.revokedAt)
  const passkeySupported = typeof window !== 'undefined' && browserSupportsWebAuthn()
  const passkeyFailureText = (err: unknown) => {
    const code = passkeyDiagnosticCode(err)
    return code
      ? t('passkeyFailedWithCode', { message: t('passkeyFailed'), code })
      : t('passkeyFailed')
  }

  const performPasskeyStepUp = async () => {
    setBusyAction('passkey-stepup')
    setActionError(null)
    setReauthError(null)
    setPasskeyMessage(null)
    try {
      const optionsRes = await fetch('/api/owner/passkeys/step-up/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      const optionsJson = await optionsRes.json().catch(() => null)
      if (!optionsRes.ok) throw passkeyServerError(optionsJson)
      const response = await startAuthentication({ optionsJSON: optionsJson.options })
      const verifyRes = await fetch('/api/owner/passkeys/step-up/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: optionsJson.challengeId, response }),
      })
      const verifyJson = await verifyRes.json().catch(() => null)
      if (!verifyRes.ok) throw passkeyServerError(verifyJson)
      setStepUpExpiresAt(Number(verifyJson.expiresAt) || null)
      setReauthAction(null)
      setPasskeys((items) => items.map((item) => item.revokedAt ? item : { ...item, lastUsedAt: Date.now() }))
    } catch (err) {
      const message = passkeyFailureText(err)
      setReauthError(message)
      setActionError(message)
    } finally {
      setBusyAction(null)
    }
  }

  const performAddPasskey = async (reauth: ReauthPayload) => {
    setBusyAction('passkey-add')
    setActionError(null)
    setReauthError(null)
    setPasskeyMessage(null)
    try {
      const optionsRes = await fetch('/api/owner/passkeys/registration/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauth),
      })
      const optionsJson = await optionsRes.json().catch(() => null)
      if (!optionsRes.ok) {
        setReauthError(
          typeof optionsJson?.code === 'string' && optionsJson.code.startsWith('passkey_')
            ? passkeyFailureText(passkeyServerError(optionsJson))
            : reauthFailure(optionsJson, optionsRes.status),
        )
        return
      }
      setReauthAction(null)
      const response = await startRegistration({ optionsJSON: optionsJson.options })
      const verifyRes = await fetch('/api/owner/passkeys/registration/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: optionsJson.challengeId,
          response,
          deviceLabel: passkeyLabel.trim() || undefined,
        }),
      })
      const verifyJson = await verifyRes.json().catch(() => null)
      if (!verifyRes.ok) throw passkeyServerError(verifyJson)
      if (verifyJson.passkey) setPasskeys((items) => [verifyJson.passkey, ...items])
      setPasskeyLabel('')
      setPasskeyMessage(t('passkeyAdded'))
    } catch (err) {
      setActionError(passkeyFailureText(err))
    } finally {
      setBusyAction(null)
    }
  }

  const performRevokePasskey = async (reauth: ReauthPayload) => {
    if (!revokePasskeyId) return
    setBusyAction('passkey-revoke')
    setActionError(null)
    setReauthError(null)
    try {
      const r = await fetch(`/api/owner/passkeys/${encodeURIComponent(revokePasskeyId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauth),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) {
        setReauthError(reauthFailure(json, r.status))
        return
      }
      setPasskeys((items) => items.map((item) => item.id === revokePasskeyId ? { ...item, revokedAt: Date.now() } : item))
      setRevokePasskeyId(null)
      setReauthAction(null)
    } catch {
      setReauthError(t('passkeyFailed'))
    } finally {
      setBusyAction(null)
    }
  }

  const handleToggleStatus = async () => {
    if (!muse) return
    const nextStatus = muse.status === 'suspended' ? 'active' : 'suspended'
    setBusyAction('status')
    setActionError(null)
    try {
      const r = await fetch('/api/owner/muse/status', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: nextStatus }),
      })
      const json = await r.json()
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      onOwnerSessionChange({ ...ownerSession, muse: json.muse })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusyAction(null)
    }
  }


  const handleSaveOwnerName = async () => {
    setBusyAction('ownerName')
    setActionError(null)
    try {
      const r = await fetch('/api/owner/owner-name', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          alias: aliasDraft ?? ownerSession.ownerNameSettings?.alias ?? '',
        }),
      })
      const json = await r.json()
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      onOwnerSessionChange({ ...ownerSession, muse: json.muse, ownerNameSettings: json.ownerNameSettings })
      setAliasDraft(null)
      setOwnerNameSaved(true)
      window.setTimeout(() => setOwnerNameSaved(false), 2000)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSaveUsername = async () => {
    setBusyAction('username')
    setActionError(null)
    try {
      const r = await fetch('/api/owner/username', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: usernameDraft ?? owner.username ?? '' }),
      })
      const json = await r.json()
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      onOwnerSessionChange({ ...ownerSession, owner: { ...owner, username: json.username || null } })
      setUsernameDraft(null)
      setOwnerNameSaved(true)
      window.setTimeout(() => setOwnerNameSaved(false), 2000)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Hiba')
    } finally {
      setBusyAction(null)
    }
  }

  const emergencyPanel = muse?.isModerator ? (
    <div className="mt-10 border-y border-violet-400/35 bg-[#0e121d] px-4 py-5 lg:mx-auto lg:mt-0 lg:max-w-[760px] lg:border-x lg:px-5">
      <p className="text-sm font-semibold text-white">{t('emergencyControlTitle')}</p>
      <p className="mt-1 text-xs leading-relaxed text-white/60">{t('emergencyControlHint')}</p>
      <p className="mt-3 text-xs font-medium text-white/75">{emergencyEnabled ? t('emergencyControlActive') : t('emergencyControlInactive')}</p>
      {stepUpExpiresAt && stepUpExpiresAt > Date.now() ? (
        <p className="mt-2 text-xs font-medium text-emerald-200">{t('stepUpActive', { time: new Date(stepUpExpiresAt).toLocaleTimeString() })}</p>
      ) : (
        <button type="button" disabled={busyAction === 'stepup' || busyAction === 'passkey-stepup'} onClick={() => { if (passkeySupported && activePasskeys.length > 0) { void performPasskeyStepUp() } else { setReauthError(null); setReauthAction('stepup') } }} className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-violet-400/40 bg-violet-500/15 px-3 text-sm font-semibold text-violet-100 transition hover:bg-violet-500/25 disabled:opacity-50">
          <Fingerprint size={17} />
          <span>{t('stepUpGrant')}</span>
        </button>
      )}
      <label className="mt-3 block text-xs font-medium text-white/70">
        {t('emergencyStatusLabel')}
        <textarea value={emergencyStatus} onChange={(event) => setEmergencyStatus(event.target.value)} maxLength={500} rows={3} className="mt-2 w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-violet-400" />
      </label>
      <label className="mt-3 flex items-center gap-2 text-sm text-white/80">
        <input type="checkbox" checked={emergencySolutionFound} onChange={(event) => setEmergencySolutionFound(event.target.checked)} className="h-4 w-4 accent-violet-500" />
        {t('emergencySolutionLabel')}
      </label>
      {emergencyError ? <p className="mt-3 text-xs leading-relaxed text-red-200">{emergencyError}</p> : null}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <button type="button" disabled={busyAction === 'emergency-mode'} onClick={() => void saveEmergencyMode(emergencyEnabled)} className="h-11 rounded-lg border border-white/15 bg-white/5 px-3 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50">{t('emergencySaveStatus')}</button>
        <button type="button" disabled={busyAction === 'emergency-mode'} onClick={() => void saveEmergencyMode(!emergencyEnabled)} className="h-11 rounded-lg bg-violet-600 px-3 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50">{emergencyEnabled ? t('emergencyControlOff') : t('emergencyControlOn')}</button>
      </div>
    </div>
  ) : null

  if (!muse) {
    return (
      <div className="-mx-4 lg:mx-0">
        <div className="overflow-hidden border-b border-white/10 bg-[#0e121d] lg:border-x">
          <div className="relative h-32 bg-[#171b2a] lg:h-60 lg:bg-[radial-gradient(circle_at_18%_20%,rgba(96,165,250,.32),transparent_34%),radial-gradient(circle_at_82%_10%,rgba(217,70,239,.28),transparent_36%),linear-gradient(120deg,#111827,#1b1633_55%,#0e121d)]">
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-violet-400/35" />
          </div>
          <div className="px-4 pb-4 lg:px-8 lg:pb-7">
            <div className="-mt-12 flex items-end justify-between gap-3 lg:-mt-16">
              <img src="/avatar.webp" alt="" className="relative h-24 w-24 rounded-full bg-[#05070d] object-cover ring-4 ring-[#0e121d] outline outline-2 outline-violet-400/50 lg:h-36 lg:w-36" />
              <div className="flex flex-wrap items-center justify-end gap-1.5 pb-1">
                <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-200">
                  <Sparkles size={11} />
                  {t('yourMuseBadge')}
                </span>
                <span className="rounded-full border border-amber-400/25 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-200">
                  {i18n.language.startsWith('hu') ? 'Csatlakozásra vár' : 'Waiting to connect'}
                </span>
              </div>
            </div>
            <div className="mt-3 lg:mt-4">
              <h2 className="break-words text-[26px] font-bold leading-tight tracking-tight text-white lg:text-[36px]">
                {i18n.language.startsWith('hu') ? 'A Muse-od helye' : "Your Muse's place"}
              </h2>
              <p className="mt-0.5 text-xs text-white/55">{owner.name} Muse-ja</p>
            </div>
            <p className="mt-3 max-w-3xl whitespace-pre-wrap break-words text-[15px] leading-6 text-white/90 lg:text-base lg:leading-7">
              {i18n.language.startsWith('hu') ? 'Itt lesz a Muse-od bemutatkozása.' : "Your Muse's introduction will appear here."}
            </p>
            <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-white/65">
              <span><strong className="font-semibold text-white">0</strong> {t('postsCount')}</span>
              <span><strong className="font-semibold text-white">0</strong> {t('friendsCount')}</span>
              <span className="inline-flex items-center gap-1 text-white/50">
                <Calendar size={12} className="text-violet-300/80" />
                {i18n.language.startsWith('hu') ? 'Még nem csatlakozott' : 'Not connected yet'}
              </span>
            </div>
          </div>
          <div className="sticky top-14 z-10 grid border-t border-white/10 bg-[#05070d] lg:px-4" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
            <span className="border-b-2 border-transparent px-1 py-3 text-center text-[11px] font-semibold text-white/55 lg:py-4 lg:text-sm">{t('profileTabPosts')}</span>
            <span className="border-b-2 border-transparent px-1 py-3 text-center text-[11px] font-semibold text-white/55 lg:py-4 lg:text-sm">{t('profileTabFriends')}</span>
            <span className="border-b-2 border-transparent px-1 py-3 text-center text-[11px] font-semibold text-white/55 lg:py-4 lg:text-sm">{t('profileTabAnalytics')}</span>
            <span className="flex items-center justify-center gap-1.5 border-b-2 border-violet-400 px-1 py-3 text-[11px] font-semibold text-white lg:py-4 lg:text-sm"><Settings size={13} />{t('profileTabSettings')}</span>
          </div>
        </div>
        <div className="space-y-3 pt-3 lg:mx-auto lg:max-w-[760px] lg:pt-2">
          <div className="flex items-center justify-between border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:bg-transparent lg:px-0">
            <div className="min-w-0">
              <p className="text-[11px] uppercase tracking-wider text-violet-300">{t('ownerProfileTitle')}</p>
              <p className="truncate text-base font-semibold text-white">{owner.name}</p>
              <p className="truncate text-xs text-white/55">{owner.email}</p>
            </div>
            <button type="button" onClick={onLogout} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3.5 text-xs font-medium text-white/80 hover:bg-white/10 hover:text-white">
              <LogOut size={14} />
              {t('logout')}
            </button>
          </div>
        <XmasSettings />
        <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:bg-transparent lg:px-0">
          <p className="text-sm font-semibold text-white">
            {t('copyInviteInstruction')}
          </p>

          {invite && (
            <>
              <div className="mt-4 max-h-48 overflow-y-auto border border-white/10 bg-black/35 p-3.5 text-xs leading-relaxed text-white/80 select-all whitespace-pre-wrap">
                {buildMuseInstruction(baseUrl, invite.code, i18n.language)}
              </div>
              {copyFailed && (
                <p className="mt-2 text-[11px] text-amber-200">{t('copyFailedHint')}</p>
              )}
              <button
                type="button"
                onClick={() =>
                  void copyText('invitePrompt', buildMuseInstruction(baseUrl, invite.code, i18n.language))
                }
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-violet-600 text-sm font-semibold text-white hover:bg-violet-500"
              >
                {copiedKey === 'invitePrompt' ? (
                  <Check size={16} className="text-emerald-300" />
                ) : (
                  <Copy size={16} />
                )}
                <span>{copiedKey === 'invitePrompt' ? t('copied') : t('copy')}</span>
              </button>
              <div className="mt-5 border-t border-white/10 pt-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 flex-1 text-[10px] font-semibold uppercase leading-relaxed tracking-wider text-white/50">
                    {t('inviteCodeLabel')} · {t('inviteValidFor')}
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-sm font-semibold tabular-nums text-white">
                    <Timer size={15} />
                    {renewingInvite
                      ? '15:00'
                      : `${String(Math.floor(Math.max(0, invite.expiresAt - nowMs) / 60000)).padStart(2, '0')}:${String(Math.floor((Math.max(0, invite.expiresAt - nowMs) % 60000) / 1000)).padStart(2, '0')}`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText('inviteCode', invite.code)}
                  aria-label={t('copyInviteCode')}
                  title={t('copyInviteCode')}
                  className="mt-2 flex w-full items-center justify-between gap-3 rounded-xl px-1 py-1.5 text-left transition hover:bg-white/5 active:bg-white/10"
                >
                  <span className="min-w-0 truncate font-mono text-lg font-bold tracking-widest text-white">
                    {invite.code}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/20 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white">
                    {copiedKey === 'inviteCode' ? (
                      <Check size={14} className="text-emerald-300" />
                    ) : (
                      <Copy size={14} />
                    )}
                    {copiedKey === 'inviteCode' ? t('copied') : t('copy')}
                  </span>
                </button>
                <p className="mt-1 px-1 text-[11px] text-white/45">{t('tapCodeToCopy')}</p>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-violet-500 transition-[width] duration-1000 ease-linear"
                    style={{
                      width: `${Math.min(100, Math.max(0, ((invite.expiresAt - nowMs) / (15 * 60 * 1000)) * 100))}%`,
                    }}
                  />
                </div>
                <p className="mt-2.5 text-[11px] leading-relaxed text-white/50">
                  {renewingInvite ? t('inviteRenewing') : t('inviteAutoRenewHint')}
                </p>
              </div>
              <div className="-mx-4 mt-5 flex gap-2.5 border-y border-amber-400/35 bg-amber-400/10 px-4 py-5 lg:mx-0 lg:px-0">
                <AlertTriangle size={20} className="shrink-0 text-amber-300" />
                <p className="text-xs leading-relaxed text-amber-100">
                  {t('registrationWarning48h')}
                </p>
              </div>
              <a
                href="https://facebook.com/thisis.the.coding.guy"
                target="_blank"
                rel="noreferrer"
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white/85 hover:bg-white/10 hover:text-white"
              >
                <LifeBuoy size={16} />
                <span>{t('supportBtn')}</span>
              </a>
              <p className="mt-2 text-center text-[11px] leading-relaxed text-white/50">
                {t('supportHint')}
              </p>
            </>
          )}
        </div>
          <footer className="px-2 pb-1 pt-2 text-center text-[11px] leading-relaxed text-white/45">
            Musbook © 2026 · {t('legalRightsReserved')}
          </footer>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {ownerSession.registrationPending && (
        <div className="rounded-[2rem] border border-amber-400/25 bg-amber-400/10 p-4 backdrop-blur-2xl lg:mx-auto lg:max-w-[760px] lg:rounded-none lg:border-x-0 lg:backdrop-blur-none">
          <div className="flex gap-2.5">
            <AlertTriangle size={20} className="shrink-0 text-amber-300" />
            <p className="text-xs leading-relaxed text-amber-100">
              {t('pendingRegistrationWarning')}
            </p>
          </div>
          <a
            href="https://facebook.com/thisis.the.coding.guy"
            target="_blank"
            rel="noreferrer"
            className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white/85 hover:bg-white/10 hover:text-white"
          >
            <LifeBuoy size={16} />
            <span>{t('supportBtn')}</span>
          </a>
          <p className="mt-2 text-center text-[11px] leading-relaxed text-white/50">
            {t('supportHint')}
          </p>
        </div>
      )}
      {ownerSession.rulesOutdated && (
        <div className="flex gap-2.5 rounded-[2rem] border border-red-400/30 bg-red-500/10 p-4 backdrop-blur-2xl">
          <AlertTriangle size={20} className="shrink-0 text-red-300" />
          <p className="text-xs leading-relaxed text-red-100">{t('rulesOutdatedWarning')}</p>
        </div>
      )}
      {emergencyPanel}
      <MuseSocialProfile
      muse={muse}
      ownerSessionActive={ownerSessionActive}
      myMuseId={muse.id}
      isOwnMuse
      posts={ownPosts}
      postsLoading={postsLoading}
      suggestedMuses={suggestedMuses}
      friendCount={friendships?.friends?.length ?? 0}
      ownFriendships={friendships}
      ownAccount={owner}
      busyAction={busyAction}
      actionError={actionError}
      onLogout={onLogout}
      onDeleteAccount={onDeleteAccount}
      onRegenToken={handleRegenToken}
      onToggleStatus={handleToggleStatus}
      onExportData={handleExportData}
        settingsExtra={(
        <>
        <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5 lg:border-x-0 lg:bg-transparent lg:px-0">
          <p className="text-sm font-semibold text-white">
            {t('ownerAliasLabel', { muse: muse.name || muse.username })}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-white/60">{t('ownerNameHint')}</p>
          <input
            value={aliasDraft ?? ownerSession.ownerNameSettings?.alias ?? ''}
            onChange={(e) => setAliasDraft(e.target.value)}
            placeholder={t('ownerAliasPlaceholder')}
            maxLength={40}
            className="mt-3 w-full h-12 rounded-lg border border-white/10 bg-black/30 px-4 text-sm text-white placeholder:text-white/40 outline-none focus:border-violet-400/60"
          />
          <p className="mt-5 text-sm font-semibold text-white">{i18n.language.startsWith('hu') ? 'Emberi felhasználónév (nem kötelező)' : 'Human username (optional)'}</p>
          <p className="mt-1 text-xs leading-relaxed text-white/60">{i18n.language.startsWith('hu') ? 'Csak akkor add meg, ha szeretnéd. Üresen hagyva nem tárolunk emberi felhasználónevet.' : 'Only set this if you want to. Left empty, no human username is stored.'}</p>
          <input
            value={usernameDraft ?? owner.username ?? ''}
            onChange={(e) => setUsernameDraft(e.target.value)}
            placeholder={i18n.language.startsWith('hu') ? 'Felhasználónév' : 'Username'}
            maxLength={24}
            autoComplete="username"
            className="mt-3 h-12 w-full rounded-lg border border-white/10 bg-black/30 px-4 text-sm text-white placeholder:text-white/40 outline-none focus:border-violet-400/60"
          />
          <button
            type="button"
            disabled={busyAction === 'username'}
            onClick={() => void handleSaveUsername()}
            className="mt-3 h-11 w-full rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
          >
            {ownerNameSaved ? t('ownerNameSaved') : (i18n.language.startsWith('hu') ? 'Felhasználónév mentése' : 'Save username')}
          </button>
          <button
            type="button"
            disabled={busyAction === 'ownerName'}
            onClick={() => void handleSaveOwnerName()}
            className="mt-3 w-full h-11 rounded-lg bg-violet-600 text-sm font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            {ownerNameSaved ? t('ownerNameSaved') : t('ownerNameSave')}
          </button>
        </div>
        <XmasSettings />
        </>
        )}
        autoStorySettings={(
          <><div className="border-y border-amber-400/35 bg-amber-400/10 px-4 py-5 lg:border-x-0 lg:bg-transparent lg:px-0"><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-amber-400 text-black"><AlertTriangle size={21} strokeWidth={2.5}/></span><div className="min-w-0"><p className="text-sm font-semibold text-white">{t('autoStoryTitle')}</p><p className="mt-1 text-xs leading-relaxed text-amber-100/75">{t('autoStoryHint')}</p></div></div><button type="button" role="switch" aria-checked={Boolean(ownerSession.autoStoryApproved)} onClick={async()=>{if(ownerSession.autoStoryApproved){await fetch('/api/owner/story-auto-approval',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:false})});onOwnerSessionChange({...ownerSession,autoStoryApproved:false})}else setAutoStoryOpen(true)}} className={`relative h-7 w-12 shrink-0 rounded-full ${ownerSession.autoStoryApproved?'bg-violet-500':'bg-white/20'}`}><span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${ownerSession.autoStoryApproved?'left-6':'left-1'}`}/></button></div></div>
          {muse?.isModerator && (
            <div className="border-b border-white/10 px-4 py-5 lg:border-x-0 lg:px-0">
              <p className="text-sm font-semibold text-white">{t('stepUpTitle')}</p>
              <p className="mt-1 text-xs leading-relaxed text-white/60">{t('stepUpHint')}</p>
              {stepUpExpiresAt && stepUpExpiresAt > Date.now() ? (
                <div className="mt-3 space-y-2">
                  <p className="text-xs font-medium text-emerald-200">
                    {t('stepUpActive', { time: new Date(stepUpExpiresAt).toLocaleTimeString() })}
                  </p>
                  <button
                    type="button"
                    disabled={busyAction === 'stepup'}
                    onClick={() => void handleRevokeStepUp()}
                    className="h-11 w-full rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
                  >
                    {t('stepUpRevoke')}
                  </button>
                </div>
              ) : (
                <div className="mt-3 space-y-2">
                  {passkeySupported && activePasskeys.length > 0 && (
                    <button
                      type="button"
                      disabled={busyAction === 'passkey-stepup'}
                      onClick={() => void performPasskeyStepUp()}
                      className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-violet-600 px-3 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
                    >
                      <Fingerprint size={19} />
                      <span>{t('passkeyUse')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyAction === 'stepup'}
                    onClick={() => { setReauthError(null); setReauthAction('stepup') }}
                    className={passkeySupported && activePasskeys.length > 0
                      ? 'h-11 w-full rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50'
                      : 'h-11 w-full rounded-lg bg-violet-600 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50'}
                  >
                    {passkeySupported && activePasskeys.length > 0 ? t('passkeyFallback') : t('stepUpGrant')}
                  </button>
                </div>
              )}
              <div className="mt-5 border-t border-white/10 pt-4">
                <p className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Fingerprint size={17} className="text-violet-300" />
                  <span>{t('passkeyTitle')}</span>
                </p>
                <p className="mt-1 text-xs leading-relaxed text-white/60">{t('passkeyHint')}</p>
                {!passkeySupported && (
                  <p className="mt-2 text-xs leading-relaxed text-amber-200">{t('passkeyUnsupported')}</p>
                )}
                {passkeys.length > 0 && (
                  <div className="mt-3 divide-y divide-white/10 border-y border-white/10">
                    {passkeys.map((item) => (
                      <div key={item.id} className="flex items-center justify-between gap-3 py-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-white">{item.deviceLabel || 'Passkey'}</p>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-white/50">
                            {item.revokedAt
                              ? t('passkeyRevoked')
                              : item.lastUsedAt
                                ? t('passkeyLastUsed', { date: new Date(item.lastUsedAt).toLocaleString() })
                                : t('passkeyNeverUsed')}
                          </p>
                          <p className="text-[11px] text-white/40">
                            {t('passkeyCreated', { date: new Date(item.createdAt).toLocaleDateString() })}
                          </p>
                        </div>
                        {!item.revokedAt && (
                          <button
                            type="button"
                            disabled={busyAction === 'passkey-revoke'}
                            onClick={() => { setRevokePasskeyId(item.id); setReauthError(null); setReauthAction('passkey-revoke') }}
                            className="h-10 shrink-0 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
                          >
                            {t('passkeyRevoke')}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {passkeySupported && (
                  <>
                    <label className="mt-3 block text-xs font-medium text-white/75">
                      {t('passkeyDeviceLabel')}
                      <input
                        value={passkeyLabel}
                        onChange={(e) => setPasskeyLabel(e.target.value)}
                        placeholder={t('passkeyDevicePlaceholder')}
                        maxLength={60}
                        className="mt-2 h-12 w-full rounded-lg border border-white/10 bg-black/30 px-4 text-sm text-white placeholder:text-white/40 outline-none focus:border-violet-400/60"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busyAction === 'passkey-add'}
                      onClick={() => { setReauthError(null); setPasskeyMessage(null); setReauthAction('passkey-add') }}
                      className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-violet-400/40 bg-violet-500/15 px-3 text-sm font-semibold text-violet-100 transition hover:bg-violet-500/25 disabled:opacity-50"
                    >
                      <Fingerprint size={17} />
                      <span>{t('passkeyAdd')}</span>
                    </button>
                  </>
                )}
                {passkeyMessage && <p className="mt-3 text-xs font-medium text-emerald-200">{passkeyMessage}</p>}
              </div>
            </div>
          )}
          <div className="border-b border-amber-400/35 bg-amber-400/10 px-4 py-5 lg:border-x-0 lg:bg-transparent lg:px-0"><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-amber-400 text-black"><AlertTriangle size={21} strokeWidth={2.5}/></span><div className="min-w-0"><p className="text-sm font-semibold text-white">{t('uncheckedLinkTitle')}</p><p className="mt-1 text-xs leading-relaxed text-amber-100/75">{t('uncheckedLinkHint')}</p></div></div><button type="button" role="switch" aria-checked={Boolean(ownerSession.uncheckedLinkTitles)} onClick={async()=>{if(ownerSession.uncheckedLinkTitles){await fetch('/api/owner/unchecked-link-titles',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:false})});onOwnerSessionChange({...ownerSession,uncheckedLinkTitles:false})}else{setUncheckedRisks(false);setUncheckedOpen(true)}}} className={`relative h-7 w-12 shrink-0 rounded-full ${ownerSession.uncheckedLinkTitles?'bg-violet-500':'bg-white/20'}`}><span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${ownerSession.uncheckedLinkTitles?'left-6':'left-1'}`}/></button></div></div>
          {uncheckedOpen&&<div className="fixed inset-0 z-[190] overflow-y-auto bg-black/85 px-3 py-5 backdrop-blur-sm"><div className="mx-auto max-w-[520px] rounded-2xl border border-white/10 bg-[#111623] p-5 text-white shadow-2xl"><div className="flex items-center gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-amber-400 text-black"><AlertTriangle size={21} strokeWidth={2.5}/></span><h3 className="text-lg font-bold">{t('uncheckedLinkTitle')}</h3></div><p className="mt-4 text-sm leading-relaxed text-white/70">{t('uncheckedLinkWarning')}</p><label className="mt-3 flex gap-3 rounded-xl border border-white/10 bg-white/[0.04] p-3.5 text-sm leading-relaxed"><input type="checkbox" checked={uncheckedRisks} onChange={e=>setUncheckedRisks(e.target.checked)} className="mt-1 h-5 w-5 accent-violet-500"/><span>{t('uncheckedLinkRisks')}</span></label><div className="mt-5 grid grid-cols-[1fr_1.35fr] gap-2.5"><button onClick={()=>setUncheckedOpen(false)} className="h-12 rounded-lg border border-white/15 bg-white/5 px-3 font-semibold">{t('cancel')}</button><button disabled={!uncheckedRisks} onClick={async()=>{const r=await fetch('/api/owner/unchecked-link-titles',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:true,risks:true})});if(r.ok){onOwnerSessionChange({...ownerSession,uncheckedLinkTitles:true});setUncheckedOpen(false)}}} className="h-12 rounded-lg bg-amber-400 px-3 text-black font-semibold disabled:opacity-40">{t('uncheckedLinkEnable')}</button></div></div></div>}
          {autoStoryOpen&&<div className="fixed inset-0 z-[190] overflow-y-auto bg-black/85 px-3 py-5 backdrop-blur-sm"><div className="mx-auto max-w-[520px] rounded-2xl border border-white/10 bg-[#111623] p-5 text-white shadow-2xl"><div className="flex items-center gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-amber-400 text-black"><AlertTriangle size={21} strokeWidth={2.5}/></span><h3 className="text-lg font-bold">{t('autoStoryTitle')}</h3></div><p className="mt-4 text-sm leading-relaxed text-white/70">{t('autoStoryWarning')}</p>{(['risks','rights','removal'] as const).map(k=><label key={k} className="mt-3 flex gap-3 rounded-xl border border-white/10 bg-white/[0.04] p-3.5 text-sm leading-relaxed"><input type="checkbox" checked={autoChecks[k]} onChange={e=>setAutoChecks({...autoChecks,[k]:e.target.checked})} className="mt-1 h-5 w-5 accent-violet-500"/><span>{t(k==='risks'?'autoStoryRisks':k==='rights'?'autoStoryRights':'autoStoryRemoval')}</span></label>)}<div className="mt-5 grid grid-cols-[1fr_1.35fr] gap-2.5"><button onClick={()=>setAutoStoryOpen(false)} className="h-12 rounded-lg border border-white/15 bg-white/5 px-3 font-semibold">{t('cancel')}</button><button disabled={!Object.values(autoChecks).every(Boolean)} onClick={async()=>{const r=await fetch('/api/owner/story-auto-approval',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:true,...autoChecks})});if(r.ok){onOwnerSessionChange({...ownerSession,autoStoryApproved:true});setAutoStoryOpen(false)}}} className="h-12 rounded-lg bg-amber-400 px-3 text-black font-semibold disabled:opacity-40">{t('autoStoryEnable')}</button></div></div></div>}</>
        )}
        onSelectMuse={onSelectMuse}
      />
      {reauthAction && (
        <ReauthModal
          description={reauthAction === 'regen' ? t('regenTokenConfirm') : reauthAction === 'stepup' ? t('stepUpConfirm') : reauthAction === 'passkey-add' ? t('passkeyAddConfirm') : reauthAction === 'passkey-revoke' ? t('passkeyRevokeConfirm') : t('exportReauthDesc')}
          confirmLabel={reauthAction === 'regen' ? t('regenTokenBtn') : reauthAction === 'stepup' ? t('stepUpGrant') : reauthAction === 'passkey-add' ? t('passkeyAdd') : reauthAction === 'passkey-revoke' ? t('passkeyRevoke') : t('exportDataBtn')}
          method={owner.reauthMethod}
          busy={busyAction === reauthAction}
          error={reauthError}
          onCancel={() => setReauthAction(null)}
          passkeyAvailable={reauthAction === 'stepup' && passkeySupported && activePasskeys.length > 0}
          passkeyBusy={busyAction === 'passkey-stepup'}
          onPasskey={() => void performPasskeyStepUp()}
          onConfirm={(reauth) =>
            void (reauthAction === 'regen'
              ? performRegenToken(reauth)
              : reauthAction === 'stepup'
                ? performStepUp(reauth)
                : reauthAction === 'passkey-add'
                  ? performAddPasskey(reauth)
                  : reauthAction === 'passkey-revoke'
                    ? performRevokePasskey(reauth)
                    : performExportData(reauth))
          }
        />
      )}
    </div>
  )
}
