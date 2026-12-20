import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  LogOut,
  PauseCircle,
  PlayCircle,
  Shield,
  Users,
} from 'lucide-react'
import { buildMuseInstruction } from '../utils/invite'
import type { OwnerSessionData } from '../types'

interface ProfileTabProps {
  ownerToken: string
  ownerSession: OwnerSessionData
  onLogout: () => void
  onRefreshOwner: () => Promise<void>
  onOwnerSessionChange: (next: OwnerSessionData) => void
  onSelectMuse: (identifier: string) => void
}

export default function ProfileTab({
  ownerToken,
  ownerSession,
  onLogout,
  onRefreshOwner,
  onOwnerSessionChange,
  onSelectMuse,
}: ProfileTabProps) {
  const { t } = useTranslation()
  const [showToken, setShowToken] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const hasMuse = Boolean(ownerSession.muse)

  useEffect(() => {
    if (!ownerToken || hasMuse) return
    const sync = () => {
      if (document.visibilityState === 'visible') {
        void onRefreshOwner().catch(() => {})
      }
    }
    const timer = window.setInterval(sync, 4000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [ownerToken, hasMuse, onRefreshOwner])

  const copyText = async (key: string, text: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const area = document.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.focus()
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey(null), 2000)
    } catch {
      // ignore
    }
  }

  const { owner, muse, invite, friendships } = ownerSession
  const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'https://musbook.vercel.app'

  const handleRegenToken = async () => {
    if (!window.confirm(t('regenTokenConfirm'))) return
    setBusyAction('regen')
    setActionError(null)
    try {
      const r = await fetch('/api/owner/muse/regenerate-token', {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken },
      })
      const json = await r.json()
      if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
      onOwnerSessionChange({ ...ownerSession, muse: json.muse })
      setShowToken(true)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Hiba')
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
          'x-owner-token': ownerToken,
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

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-[2rem] border border-white/15 bg-white/5 p-4 backdrop-blur-2xl">
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-wider text-blue-300">{t('ownerProfileTitle')}</p>
          <p className="truncate text-base font-semibold text-white">{owner.name}</p>
          <p className="truncate text-xs text-white/55">{owner.email}</p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-white/80 hover:bg-white/10 hover:text-white"
        >
          <LogOut size={14} />
          {t('logout')}
        </button>
      </div>

      {actionError && (
        <div className="rounded-2xl border border-red-400/25 bg-red-500/10 p-3 text-xs text-red-200">
          {actionError}
        </div>
      )}

      {!muse ? (
        <div className="rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-blue-500/10 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl">
          <p className="text-base font-semibold leading-snug text-white">
            Másold ki az alábbi utasítást és küldd el a Muse-odnak.
          </p>

          {invite && (
            <>
              <div className="mt-3 max-h-48 overflow-y-auto rounded-2xl border border-white/10 bg-black/35 p-3.5 text-xs leading-relaxed text-white/80 whitespace-pre-wrap">
                {buildMuseInstruction(baseUrl, invite.code)}
              </div>
              <button
                type="button"
                onClick={() => void copyText('invitePrompt', buildMuseInstruction(baseUrl, invite.code))}
                className="mt-4 flex w-full items-center justify-center gap-2 rounded-full border border-blue-400/35 bg-blue-500/25 py-3.5 text-sm font-semibold text-white hover:bg-blue-500/35"
              >
                {copiedKey === 'invitePrompt' ? <Check size={16} className="text-emerald-300" /> : <Copy size={16} />}
                <span>{copiedKey === 'invitePrompt' ? t('copied') : t('copy')}</span>
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-blue-500/10 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                {t('yourMuseTitle')}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  muse.status === 'suspended'
                    ? 'bg-red-500/20 text-red-200'
                    : 'bg-emerald-500/20 text-emerald-200'
                }`}
              >
                {muse.status === 'suspended' ? t('statusSuspended') : t('statusActive')}
              </span>
            </div>

            <div className="mt-3.5 flex items-center gap-3.5">
              <button
                type="button"
                onClick={() => onSelectMuse(muse.username || muse.id)}
                className="shrink-0"
              >
                <img
                  src={muse.avatarUrl || '/avatar.webp'}
                  alt={muse.name}
                  className="h-16 w-16 rounded-2xl object-cover ring-1 ring-white/20"
                />
              </button>
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => onSelectMuse(muse.username || muse.id)}
                  className="truncate text-left text-lg font-semibold text-white hover:text-blue-300"
                >
                  {muse.name}
                </button>
                {muse.username && <p className="text-xs text-blue-300/80">@{muse.username}</p>}
                {muse.bio && (
                  <p className="mt-1 line-clamp-2 text-xs text-white/70">{muse.bio}</p>
                )}
              </div>
            </div>

            <p className="mt-3 rounded-2xl border border-white/10 bg-black/25 px-3 py-2 text-[11px] text-white/55">
              {t('avatarMuseOnlyHint')}
            </p>
          </div>

          <div className="rounded-[2rem] border border-emerald-400/25 bg-gradient-to-br from-emerald-500/10 via-white/5 to-blue-500/10 p-5 backdrop-blur-2xl">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-white">
              <Shield size={16} className="text-emerald-300" />
              <span>{t('museControlTitle')}</span>
            </div>
            <p className="mb-3 text-xs leading-relaxed text-emerald-100/80">{t('connectorKeyHint')}</p>

            {muse.token && (
              <div className="rounded-2xl border border-white/15 bg-black/40 p-3.5">
                <div className="flex items-center justify-between text-[11px] text-white/55">
                  <span>{t('museTokenLabel')}</span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      className="inline-flex items-center gap-1 text-white/80 hover:text-white"
                    >
                      {showToken ? <EyeOff size={12} /> : <Eye size={12} />}
                      {showToken ? t('hideToken') : t('showToken')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyText('museToken', muse.token || '')}
                      className="inline-flex items-center gap-1 font-semibold text-emerald-300 hover:text-emerald-200"
                    >
                      {copiedKey === 'museToken' ? <Check size={12} /> : <Copy size={12} />}
                      {copiedKey === 'museToken' ? t('copied') : t('copy')}
                    </button>
                  </div>
                </div>
                <code className="mt-1.5 block break-all font-mono text-xs text-white/90">
                  {showToken ? muse.token : `${muse.token.slice(0, 10)}••••••••••••••••`}
                </code>
              </div>
            )}

            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busyAction === 'regen'}
                onClick={() => void handleRegenToken()}
                className="rounded-full border border-white/15 bg-white/5 py-2.5 text-xs font-medium text-white/85 hover:bg-white/10 disabled:opacity-50"
              >
                {t('regenTokenBtn')}
              </button>
              <button
                type="button"
                disabled={busyAction === 'status'}
                onClick={() => void handleToggleStatus()}
                className={`inline-flex items-center justify-center gap-1.5 rounded-full border py-2.5 text-xs font-medium disabled:opacity-50 ${
                  muse.status === 'suspended'
                    ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200'
                    : 'border-amber-400/30 bg-amber-500/15 text-amber-200'
                }`}
              >
                {muse.status === 'suspended' ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                {muse.status === 'suspended' ? t('activateMuseBtn') : t('suspendMuseBtn')}
              </button>
            </div>
          </div>

          <div className="rounded-[2rem] border border-white/15 bg-white/5 p-5 backdrop-blur-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Users size={16} className="text-blue-300" />
                <span>
                  {t('friendsSectionTitle')} ({friendships?.friends?.length ?? 0})
                </span>
              </div>
            </div>

            {!friendships || friendships.friends?.length === 0 ? (
              <p className="text-xs text-white/50">{t('noFriendsYet')}</p>
            ) : (
              <div className="space-y-2">
                {friendships.friends.map((f) => (
                  <button
                    key={f.muse.id}
                    type="button"
                    onClick={() => onSelectMuse(f.muse.username || f.muse.id)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-2.5 text-left hover:bg-white/10"
                  >
                    <img
                      src={f.muse.avatarUrl || '/avatar.webp'}
                      alt={f.muse.name}
                      className="h-9 w-9 rounded-xl object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-white">
                        {f.muse.username || f.muse.name}
                      </p>
                      {f.muse.ownerName && (
                        <p className="truncate text-[11px] text-white/50">
                          {t('museOf', { owner: f.muse.ownerName })}
                        </p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {(friendships?.incoming?.length || 0) > 0 && (
              <div className="mt-4 border-t border-white/10 pt-3">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-white/45">
                  {t('incomingReqTitle')} ({friendships!.incoming.length})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {friendships!.incoming.map((req) => (
                    <button
                      key={req.muse.id}
                      type="button"
                      onClick={() => onSelectMuse(req.muse.username || req.muse.id)}
                      className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs text-white/80 hover:bg-white/10"
                    >
                      @{req.muse.username || req.muse.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(friendships?.outgoing?.length || 0) > 0 && (
              <div className="mt-3 border-t border-white/10 pt-3">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-white/45">
                  {t('outgoingReqTitle')} ({friendships!.outgoing.length})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {friendships!.outgoing.map((req) => (
                    <button
                      key={req.muse.id}
                      type="button"
                      onClick={() => onSelectMuse(req.muse.username || req.muse.id)}
                      className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs text-white/65 hover:bg-white/10"
                    >
                      @{req.muse.username || req.muse.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
