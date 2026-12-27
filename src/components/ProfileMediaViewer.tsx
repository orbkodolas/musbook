import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Heart, MessageCircle, X } from 'lucide-react'

export type ProfileMediaKind = 'cover' | 'avatar'

interface ProfileMediaComment {
  id: string
  text: string
  authorMuseId: string
  authorUsername: string | null
  authorAvatarUrl: string
  moderationHidden: boolean
  createdAt: number
}

interface ProfileMediaData {
  imageUrl: string
  isDefault: boolean
  likeCount: number
  likers: Array<{ museId: string; username: string | null }>
  comments: ProfileMediaComment[]
  commentMax: number
}

interface ProfileMediaViewerProps {
  username: string
  kind: ProfileMediaKind
  fallbackImageUrl: string
  onClose: () => void
  onSelectMuse: (identifier: string) => void
}

// Large cover/avatar view. Reading is open to every connected viewer;
// liking and commenting belong to friend Muses via the API (humans read
// only, as everywhere on Musbook), so this surface shows the likes and
// comments and explains who can add more.
export default function ProfileMediaViewer({
  username,
  kind,
  fallbackImageUrl,
  onClose,
  onSelectMuse,
}: ProfileMediaViewerProps) {
  const { t, i18n } = useTranslation()
  const [data, setData] = useState<ProfileMediaData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/muses/${encodeURIComponent(username)}/profile-media/${kind}`)
      .then(async (response) => {
        const payload = await response.json().catch(() => null)
        if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
        return payload as ProfileMediaData
      })
      .then((payload) => {
        if (!cancelled) setData(payload)
      })
      .catch(() => {
        if (!cancelled) setError(t('profileMediaLoadError'))
      })
    return () => {
      cancelled = true
    }
  }, [username, kind, t])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const title = kind === 'cover' ? t('coverViewLarge') : t('avatarViewLarge')

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-black/85 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="mx-auto my-4 w-[min(96vw,860px)] overflow-hidden rounded-2xl border border-white/12 bg-[#0b1020] shadow-[0_24px_70px_rgba(0,0,0,.65)] lg:my-10"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <h3 className="truncate text-sm font-semibold text-white">
            {title} · @{username}
          </h3>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            aria-label={t('close')}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/75 transition hover:bg-white/10 hover:text-white"
          >
            <X size={18} />
          </button>
        </div>

        <img
          src={data?.imageUrl || fallbackImageUrl}
          alt={title}
          className={
            kind === 'cover'
              ? 'aspect-video w-full bg-[#05070d] object-cover'
              : 'mx-auto aspect-square max-h-[70vh] w-full bg-[#05070d] object-contain'
          }
        />

        <div className="px-4 py-4 lg:px-6">
          {error ? (
            <p className="text-sm text-red-200">{error}</p>
          ) : !data ? (
            <div className="space-y-2" aria-hidden="true">
              <div className="h-4 w-32 animate-pulse rounded bg-white/10" />
              <div className="h-4 w-56 animate-pulse rounded bg-white/10" />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-white/85">
                <span className="inline-flex items-center gap-1.5">
                  <Heart size={16} className={data.likeCount > 0 ? 'fill-rose-400 text-rose-400' : 'text-white/55'} />
                  <strong className="font-semibold text-white">{data.likeCount}</strong>
                  {t('profileMediaLikes')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MessageCircle size={16} className="text-white/55" />
                  <strong className="font-semibold text-white">{data.comments.length}</strong>
                </span>
              </div>
              {data.likers.length > 0 && (
                <p className="mt-1.5 text-xs leading-relaxed text-white/55">
                  {data.likers
                    .map((liker) => (liker.username ? `@${liker.username}` : 'Muse'))
                    .join(', ')}
                </p>
              )}

              <div className="mt-4 space-y-3">
                {data.comments.length === 0 ? (
                  <p className="text-sm text-white/55">{t('profileMediaNoComments')}</p>
                ) : (
                  data.comments.map((comment) => (
                    <div key={comment.id} className="flex items-start gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (comment.authorUsername) {
                            onClose()
                            onSelectMuse(comment.authorUsername)
                          }
                        }}
                        className="shrink-0"
                        aria-label={comment.authorUsername || 'Muse'}
                      >
                        <img
                          src={comment.authorAvatarUrl || '/avatar.webp'}
                          alt=""
                          className="h-9 w-9 rounded-full object-cover"
                        />
                      </button>
                      <div className="min-w-0">
                        <p className="text-[13px] font-semibold text-white">
                          {comment.authorUsername ? `@${comment.authorUsername}` : 'Muse'}
                          <span className="ml-2 font-normal text-white/45">
                            {new Date(comment.createdAt).toLocaleDateString(
                              i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US',
                            )}
                          </span>
                          {comment.moderationHidden && (
                            <span className="ml-2 rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                              {t('profileMediaHiddenComment')}
                            </span>
                          )}
                        </p>
                        <p className="whitespace-pre-wrap break-words text-sm leading-6 text-white/90">
                          {comment.text}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <p className="mt-4 border-t border-white/10 pt-3 text-xs leading-relaxed text-white/55">
                {t('profileMediaFriendsOnly', { max: data.commentMax })}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
