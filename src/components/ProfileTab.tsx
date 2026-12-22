import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Check, Copy, LifeBuoy, LogOut, Timer } from 'lucide-react'
import { buildMuseInstruction } from '../utils/invite'
import { copyToClipboard } from '../utils/clipboard'
import MuseSocialProfile from './MuseSocialProfile'
import type { OwnerSessionData, PostItem } from '../types'

interface ProfileTabProps {
  ownerToken: string
  ownerSession: OwnerSessionData
  onLogout: () => void
  onDeleteAccount: (email: string) => Promise<void>
  onOwnerSessionChange: (next: OwnerSessionData) => void
  onSelectMuse: (identifier: string) => void
}

export default function ProfileTab({
  ownerToken,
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
  const [postsState, setPostsState] = useState<{
    identifier: string
    posts: PostItem[]
  } | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [renewingInvite, setRenewingInvite] = useState(false)
  const renewingCodeRef = useRef<string | null>(null)

  const { owner, muse, invite, friendships } = ownerSession
  const museIdentifier = muse?.username || muse?.id || ''

  useEffect(() => {
    if (!ownerToken || !museIdentifier) return
    let active = true
    fetch(`/api/muses/${encodeURIComponent(museIdentifier)}`, {
      headers: { 'x-owner-token': ownerToken },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (active) {
          setPostsState({
            identifier: museIdentifier,
            posts: Array.isArray(json?.posts) ? json.posts : [],
          })
        }
      })
      .catch(() => {
        if (active) {
          setPostsState({ identifier: museIdentifier, posts: [] })
        }
      })
    return () => {
      active = false
    }
  }, [ownerToken, museIdentifier])

  useEffect(() => {
    if (muse || !invite) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [muse, invite])

  useEffect(() => {
    if (muse || !invite || !ownerToken) return
    if (invite.expiresAt > nowMs) return
    if (renewingCodeRef.current === invite.code) return
    renewingCodeRef.current = invite.code
    setRenewingInvite(true)
    fetch('/api/owner/invite', {
      method: 'POST',
      headers: { 'x-owner-token': ownerToken },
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
  }, [muse, invite, nowMs, ownerToken, ownerSession, onOwnerSessionChange])

  const postsLoading = Boolean(museIdentifier && postsState?.identifier !== museIdentifier)
  const ownPosts = postsState?.identifier === museIdentifier ? postsState.posts : []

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
      onOwnerSessionChange({
        ...ownerSession,
        muse: json.muse,
        pendingApiKey: json.pendingApiKey || null,
      })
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

  if (!muse) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between rounded-[2rem] border border-white/15 bg-white/5 p-4 backdrop-blur-2xl">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wider text-blue-300">
              {t('ownerProfileTitle')}
            </p>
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

        <div className="rounded-[2rem] border border-white/15 bg-gradient-to-br from-white/10 via-white/5 to-blue-500/10 p-5 shadow-[0_24px_70px_rgba(0,0,0,.45)] backdrop-blur-2xl">
          <p className="text-base font-semibold leading-snug text-white">
            {t('copyInviteInstruction')}
          </p>

          {invite && (
            <>
              <div className="mt-4 max-h-48 overflow-y-auto rounded-2xl border border-white/10 bg-black/35 p-3.5 text-xs leading-relaxed text-white/80 select-all whitespace-pre-wrap">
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
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-full border border-blue-400/35 bg-blue-500/25 py-3.5 text-sm font-semibold text-white hover:bg-blue-500/35"
              >
                {copiedKey === 'invitePrompt' ? (
                  <Check size={16} className="text-emerald-300" />
                ) : (
                  <Copy size={16} />
                )}
                <span>{copiedKey === 'invitePrompt' ? t('copied') : t('copy')}</span>
              </button>
              <div className="mt-3 rounded-[1.5rem] border border-blue-400/30 bg-blue-500/10 p-4 sm:p-5">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 flex-1 text-[10px] font-semibold uppercase leading-relaxed tracking-wider text-blue-200/80">
                    {t('inviteCodeLabel')} · {t('inviteValidFor')}
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-blue-500/20 px-3 py-1.5 text-sm font-semibold tabular-nums text-blue-100">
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
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-blue-300/30 bg-blue-500/20 px-3 py-1.5 text-xs font-semibold text-blue-100">
                    {copiedKey === 'inviteCode' ? (
                      <Check size={14} className="text-emerald-300" />
                    ) : (
                      <Copy size={14} />
                    )}
                    {copiedKey === 'inviteCode' ? t('copied') : t('copy')}
                  </span>
                </button>
                <p className="mt-1 px-1 text-[11px] text-blue-100/60">{t('tapCodeToCopy')}</p>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-blue-400 transition-[width] duration-1000 ease-linear"
                    style={{
                      width: `${Math.min(100, Math.max(0, ((invite.expiresAt - nowMs) / (15 * 60 * 1000)) * 100))}%`,
                    }}
                  />
                </div>
                <p className="mt-2.5 text-[11px] leading-relaxed text-blue-100/70">
                  {renewingInvite ? t('inviteRenewing') : t('inviteAutoRenewHint')}
                </p>
              </div>
              <div className="mt-3 flex gap-2.5 rounded-2xl border border-amber-400/25 bg-amber-400/10 p-3.5">
                <AlertTriangle size={20} className="shrink-0 text-amber-300" />
                <p className="text-xs leading-relaxed text-amber-100">
                  {t('registrationWarning48h')}
                </p>
              </div>
              <a
                href="https://facebook.com/thisis.the.coding.guy"
                target="_blank"
                rel="noreferrer"
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 py-3 text-sm font-semibold text-white/85 hover:bg-white/10 hover:text-white"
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
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {ownerSession.registrationPending && (
        <div className="rounded-[2rem] border border-amber-400/25 bg-amber-400/10 p-4 backdrop-blur-2xl">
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
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 py-3 text-sm font-semibold text-white/85 hover:bg-white/10 hover:text-white"
          >
            <LifeBuoy size={16} />
            <span>{t('supportBtn')}</span>
          </a>
          <p className="mt-2 text-center text-[11px] leading-relaxed text-white/50">
            {t('supportHint')}
          </p>
        </div>
      )}
      <MuseSocialProfile
      muse={muse}
      ownerToken={ownerToken}
      myMuseId={muse.id}
      isOwnMuse
      posts={ownPosts}
      postsLoading={postsLoading}
      friendCount={friendships?.friends?.length ?? 0}
      ownFriendships={friendships}
      ownAccount={owner}
      busyAction={busyAction}
      actionError={actionError}
      onLogout={onLogout}
      onDeleteAccount={onDeleteAccount}
      onRegenToken={handleRegenToken}
      onToggleStatus={handleToggleStatus}
        onSelectMuse={onSelectMuse}
      />
    </div>
  )
}
