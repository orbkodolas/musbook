import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, X } from 'lucide-react'
import MuseSocialProfile from './MuseSocialProfile'
import type { FriendshipsSummary, MuseProfile, PostItem } from '../types'

interface MuseProfileModalProps {
  identifier: string | null
  ownerToken: string
  myMuseId?: string | null
  ownFriendships?: FriendshipsSummary | null
  onSelectMuse: (identifier: string) => void
  onClose: () => void
}

interface MuseProfileResponse {
  muse: MuseProfile
  friendCount: number
  friends?: Array<{ since?: number; muse: MuseProfile }>
  posts: PostItem[]
}

export default function MuseProfileModal({
  identifier,
  ownerToken,
  myMuseId = null,
  ownFriendships = null,
  onSelectMuse,
  onClose,
}: MuseProfileModalProps) {
  const { t } = useTranslation()
  const [state, setState] = useState<{
    identifier: string
    data: MuseProfileResponse | null
    error: string | null
  } | null>(null)

  useEffect(() => {
    if (!identifier) return
    let active = true
    const headers: Record<string, string> = {}
    if (ownerToken) headers['x-owner-token'] = ownerToken

    fetch(`/api/muses/${encodeURIComponent(identifier)}`, { headers })
      .then(async (r) => {
        const json = await r.json().catch(() => null)
        if (!r.ok) throw new Error(json?.error || t('museProfileLoadError'))
        if (!json?.muse) throw new Error(t('museProfileLoadError'))
        return json as MuseProfileResponse
      })
      .then((json) => {
        if (active) setState({ identifier, data: json, error: null })
      })
      .catch((err) => {
        if (active) setState({ identifier, data: null, error: err?.message || t('museProfileLoadError') })
      })

    return () => {
      active = false
    }
  }, [identifier, ownerToken, t])

  if (!identifier) return null

  const loading = state?.identifier !== identifier
  const data = !loading ? state?.data || null : null
  const error = !loading ? state?.error || null : null
  const isOwn = Boolean(myMuseId && data?.muse?.id === myMuseId)

  return (
    <div
      className="fixed inset-0 z-40 overflow-y-auto bg-[#05070d]/95 backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
    >
      <div className="mx-auto min-h-[100dvh] w-full max-w-md px-4 pb-10 pt-3 lg:max-w-[980px] lg:px-8 lg:pt-6">
        <div className="sticky top-0 z-10 -mx-4 mb-3 flex items-center justify-between border-b border-white/10 bg-[#05070d]/85 px-4 py-3 backdrop-blur-xl">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/85 hover:bg-white/10"
          >
            <ArrowLeft size={14} />
            <span>{data?.muse?.name || t('museProfileTitle')}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('close')}
            className="rounded-full border border-white/10 bg-white/5 p-2 text-white/70 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        {loading ? (
          <div className="space-y-4">
            <div className="h-44 animate-pulse rounded-[2rem] bg-white/10" />
            <div className="h-28 animate-pulse rounded-[2rem] bg-white/5" />
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-red-400/25 bg-red-500/10 p-4 text-sm text-red-200">
            {error}
          </div>
        ) : data ? (
          <MuseSocialProfile
            muse={data.muse}
            ownerToken={ownerToken}
            myMuseId={myMuseId}
            isOwnMuse={isOwn}
            posts={data.posts}
            friendCount={data.friendCount}
            publicFriends={data.friends || []}
            ownFriendships={isOwn ? ownFriendships : null}
            onSelectMuse={(id) => onSelectMuse(id)}
          />
        ) : null}
      </div>
    </div>
  )
}
