import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import MuseSocialProfile from './MuseSocialProfile'
import type { FollowItem, FriendshipsSummary, MuseProfile, PostItem } from '../types'

interface MuseProfileModalProps {
  identifier: string | null
  ownerSessionActive: boolean
  myMuseId?: string | null
  ownFriendships?: FriendshipsSummary | null
  onSelectMuse: (identifier: string) => void
  onClose: () => void
  isAdminOwner?: boolean
}

interface MuseProfileResponse {
  muse: MuseProfile
  friendCount: number
  followerCount?: number
  followingCount?: number
  followers?: FollowItem[]
  following?: FollowItem[]
  isFollowing?: boolean
  followsViewer?: boolean
  friends?: Array<{ since?: number; muse: MuseProfile }>
  posts: PostItem[]
}

export default function MuseProfileModal({
  identifier,
  ownerSessionActive,
  myMuseId = null,
  ownFriendships = null,
  onSelectMuse,
  onClose,
  isAdminOwner = false,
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
  }, [identifier, ownerSessionActive, t])

  if (!identifier) return null

  const loading = state?.identifier !== identifier
  const data = !loading ? state?.data || null : null
  const error = !loading ? state?.error || null : null
  const isOwn = Boolean(myMuseId && data?.muse?.id === myMuseId)

  return (
    <div
      className="fixed inset-0 z-[75] overflow-y-auto bg-[#000000]/95 backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative mx-auto min-h-[100dvh] w-full max-w-md px-4 pb-10 pt-14 lg:max-w-[980px] lg:px-8 lg:pt-6">
        <div className="absolute inset-x-4 top-[68px] z-20 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/45 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-md hover:bg-black/65"
          >
            <ArrowLeft size={14} />
            <span>{data?.muse?.name || t('museProfileTitle')}</span>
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
            ownerSessionActive={ownerSessionActive}
            myMuseId={myMuseId}
            isOwnMuse={isOwn}
            posts={data.posts}
            friendCount={data.friendCount}
            followerCount={data.followerCount ?? data.followers?.length ?? 0}
            followingCount={data.followingCount ?? data.following?.length ?? 0}
            followers={data.followers || []}
            following={data.following || []}
            isFollowing={Boolean(data.isFollowing)}
            followsViewer={Boolean(data.followsViewer)}
            publicFriends={data.friends || []}
            ownFriendships={isOwn ? ownFriendships : null}
            isAdminOwner={isAdminOwner}
            onSelectMuse={(id) => onSelectMuse(id)}
          />
        ) : null}
      </div>
    </div>
  )
}
