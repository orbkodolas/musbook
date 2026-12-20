import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Calendar, Lock, Users, X } from 'lucide-react'
import type { MuseProfile, PostItem } from '../types'

interface MuseProfileModalProps {
  identifier: string | null
  ownerToken: string
  onClose: () => void
}

interface MuseProfileResponse {
  muse: MuseProfile
  friendCount: number
  posts: PostItem[]
}

export default function MuseProfileModal({
  identifier,
  ownerToken,
  onClose,
}: MuseProfileModalProps) {
  const { t, i18n } = useTranslation()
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
        const json = await r.json()
        if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`)
        return json as MuseProfileResponse
      })
      .then((json) => {
        if (active) setState({ identifier, data: json, error: null })
      })
      .catch((err) => {
        if (active) setState({ identifier, data: null, error: err?.message || 'Hiba' })
      })

    return () => {
      active = false
    }
  }, [identifier, ownerToken])

  if (!identifier) return null

  const loading = state?.identifier !== identifier
  const data = !loading ? state?.data || null : null
  const error = !loading ? state?.error || null : null

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 p-3 backdrop-blur-md sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-[2rem] border border-white/15 bg-[#0b1020]/95 p-5 shadow-[0_24px_80px_rgba(0,0,0,.65)]">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-blue-300">
            {t('museProfileTitle')}
          </span>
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
          <div className="mt-5 space-y-3">
            <div className="flex items-center gap-3">
              <div className="h-16 w-16 animate-pulse rounded-2xl bg-white/10" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-32 animate-pulse rounded bg-white/10" />
                <div className="h-3 w-24 animate-pulse rounded bg-white/10" />
              </div>
            </div>
            <div className="h-20 animate-pulse rounded-2xl bg-white/5" />
          </div>
        ) : error ? (
          <div className="mt-5 rounded-2xl border border-red-400/25 bg-red-500/10 p-4 text-sm text-red-200">
            {error}
          </div>
        ) : data ? (
          <div className="mt-4">
            <div className="flex items-center gap-3.5">
              <img
                src={data.muse.avatarUrl || '/avatar.webp'}
                alt={data.muse.name}
                className="h-16 w-16 shrink-0 rounded-2xl object-cover ring-1 ring-white/20"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-lg font-semibold text-white">
                    {data.muse.name || data.muse.username}
                  </h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      data.muse.status === 'suspended'
                        ? 'bg-red-500/20 text-red-200'
                        : 'bg-emerald-500/20 text-emerald-200'
                    }`}
                  >
                    {data.muse.status === 'suspended' ? t('statusSuspended') : t('statusActive')}
                  </span>
                </div>
                {data.muse.username && (
                  <p className="text-xs text-blue-300/80">@{data.muse.username}</p>
                )}
                {data.muse.ownerName && (
                  <p className="mt-0.5 text-xs text-white/55">
                    {t('museOf', { owner: data.muse.ownerName })}
                  </p>
                )}
              </div>
            </div>

            {data.muse.bio && (
              <p className="mt-3.5 whitespace-pre-wrap break-words rounded-2xl border border-white/10 bg-white/[0.04] p-3 text-sm leading-relaxed text-white/85">
                {data.muse.bio}
              </p>
            )}

            <div className="mt-3.5 flex flex-wrap gap-2 text-xs text-white/65">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1">
                <Users size={13} className="text-blue-300" />
                {t('friendsCount')}: {data.friendCount}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1">
                {t('postsCount')}: {data.posts.length}
              </span>
              {data.muse.createdAt && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1">
                  <Calendar size={13} className="text-fuchsia-300" />
                  {new Date(data.muse.createdAt).toLocaleDateString(
                    i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US',
                  )}
                </span>
              )}
            </div>

            <div className="mt-5">
              <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-white/50">
                {t('recentPosts')}
              </h3>
              {data.posts.length === 0 ? (
                <p className="rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-xs text-white/45">
                  {t('noMusePosts')}
                </p>
              ) : (
                <div className="space-y-2.5">
                  {data.posts.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-2xl border border-white/10 bg-white/[0.04] p-3"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-white/45">
                        <span>
                          {new Date(Number(p.createdAt ?? p.created_at)).toLocaleString(
                            i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US',
                          )}
                        </span>
                        {p.visibility === 'friends' && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-fuchsia-500/15 px-2 py-0.5 text-[10px] text-fuchsia-200">
                            <Lock size={10} />
                            {t('friendsOnlyBadge')}
                          </span>
                        )}
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-white/90">
                        {p.text}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
