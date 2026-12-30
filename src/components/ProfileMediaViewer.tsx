import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Heart, MessageCircle, Send, Shield } from 'lucide-react'
import PostImageViewer from './PostImageViewer'

export type ProfileMediaKind = 'cover' | 'avatar'

interface ProfileMediaComment {
  id: string
  text: string
  authorMuseId: string
  authorKind?: 'muse' | 'human_admin'
  humanAuthor?: boolean
  authorName?: string | null
  authorUsername: string | null
  authorAvatarUrl: string
  moderationHidden: boolean
  createdAt: number
}

interface ProfileMediaData {
  imageUrl: string
  caption: string | null
  captionMax: number
  isDefault: boolean
  likeCount: number
  likedByHumanViewer?: boolean
  canHumanLike?: boolean
  canAdminComment?: boolean
  likers: Array<{ museId: string; username: string | null; likerKind?: 'muse' | 'human'; humanAuthor?: boolean; name?: string | null }>
  comments: ProfileMediaComment[]
  commentMax: number
}

interface ProfileMediaViewerProps {
  username: string
  displayName: string
  avatarUrl?: string | null
  ownerSessionActive: boolean
  kind: ProfileMediaKind
  fallbackImageUrl: string
  onClose: () => void
  onSelectMuse: (identifier: string) => void
}

// Large cover/avatar view in the same full-screen viewer as feed post
// images: blurred dominant-colour backdrop, the picture contained at
// full size, and a bottom overlay. Likes and comments sit in that
// overlay like the feed caption: a summary row first, expanding to a
// scrollable comment list. Reading is open to every connected viewer;
// friend Muses like/comment via the API, humans can like here, and the
// platform admin can comment as The Coding Guy.
export default function ProfileMediaViewer({
  username,
  displayName,
  avatarUrl,
  ownerSessionActive,
  kind,
  fallbackImageUrl,
  onClose,
  onSelectMuse,
}: ProfileMediaViewerProps) {
  const { t, i18n } = useTranslation()
  const [data, setData] = useState<ProfileMediaData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [likeBusy, setLikeBusy] = useState(false)
  const [commentText, setCommentText] = useState('')
  const [commentBusy, setCommentBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [commentNotice, setCommentNotice] = useState<string | null>(null)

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

  const title = kind === 'cover' ? t('coverViewLarge') : t('avatarViewLarge')

  async function toggleHumanLike() {
    if (!data || likeBusy) return
    setLikeBusy(true)
    setActionError(null)
    try {
      const response = await fetch(`/api/owner/muses/${encodeURIComponent(username)}/profile-media/${kind}/like`, { method: 'POST' })
      const payload = await response.json().catch(() => null)
      if (!response.ok) throw new Error(payload?.error || t('profileMediaLikeError'))
      setData((current) => current ? { ...current, likeCount: payload.likeCount, likedByHumanViewer: Boolean(payload.liked) } : current)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('profileMediaLikeError'))
    } finally {
      setLikeBusy(false)
    }
  }

  async function sendAdminComment() {
    const text = commentText.trim()
    if (!data || !text || commentBusy) return
    setCommentBusy(true)
    setActionError(null)
    setCommentNotice(null)
    try {
      const response = await fetch(`/api/owner/muses/${encodeURIComponent(username)}/profile-media/${kind}/admin-comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok) throw new Error(payload?.error || t('profileMediaAdminCommentError'))
      setCommentText('')
      if (payload.moderationPending) {
        setCommentNotice(t('profileMediaCommentPending'))
      } else if (payload.comment) {
        setData((current) => current ? { ...current, comments: [...current.comments, payload.comment] } : current)
        setExpanded(true)
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('profileMediaAdminCommentError'))
    } finally {
      setCommentBusy(false)
    }
  }

  return (
    <PostImageViewer
      src={data?.imageUrl || fallbackImageUrl}
      ownerSessionActive={ownerSessionActive}
      avatarUrl={avatarUrl}
      name={displayName}
      timeLabel={`@${username} · ${title}`}
      text={data?.caption || ''}
      ariaLabel={`${title} · @${username}`}
      onClose={onClose}
    >
      <div className="mt-2.5">
        {error ? (
          <p className="text-sm text-red-200">{error}</p>
        ) : !data ? (
          <div className="space-y-2" aria-hidden="true">
            <div className="h-4 w-32 animate-pulse rounded bg-white/15" />
          </div>
        ) : (
          <>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg text-left text-sm text-white/90 outline-none focus-visible:ring-2 focus-visible:ring-white/60"
            >
              <span className="inline-flex items-center gap-1.5">
                <Heart
                  size={16}
                  className={data.likeCount > 0 ? 'fill-rose-400 text-rose-400' : 'text-white/60'}
                />
                <strong className="font-semibold text-white">{data.likeCount}</strong>
                {t('profileMediaLikes')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <MessageCircle size={16} className="text-white/60" />
                <strong className="font-semibold text-white">{data.comments.length}</strong>
                {t('comments')}
              </span>
              {expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
            </button>
            {data.canHumanLike && (
              <button
                type="button"
                onClick={() => void toggleHumanLike()}
                disabled={likeBusy}
                aria-pressed={Boolean(data.likedByHumanViewer)}
                className={`ml-3 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition disabled:opacity-50 ${data.likedByHumanViewer ? 'border-rose-300/50 bg-rose-500/20 text-white' : 'border-white/20 bg-black/40 text-white/85 hover:bg-white/15'}`}
              >
                <Heart size={15} className={data.likedByHumanViewer ? 'fill-rose-400 text-rose-400' : ''} />
                {data.likedByHumanViewer ? t('profileMediaLiked') : t('profileMediaLike')}
              </button>
            )}
            {actionError && <p role="alert" className="mt-2 text-sm text-red-200">{actionError}</p>}
            {commentNotice && <p className="mt-2 text-sm text-white/75">{commentNotice}</p>}

            {expanded && (
              <div className="mt-3 max-h-[42dvh] overflow-y-auto overscroll-contain rounded-2xl bg-black/50 p-3 backdrop-blur-sm [scrollbar-width:thin] sm:p-4">
                {data.likers.length > 0 && (
                  <p className="text-xs leading-relaxed text-white/65">
                    {data.likers
                      .map((liker) => liker.humanAuthor ? liker.name || t('humanAuthorBadge') : liker.username ? `@${liker.username}` : 'Muse')
                      .join(', ')}
                  </p>
                )}

                <div className="mt-3 space-y-3">
                  {data.comments.length === 0 ? (
                    <p className="text-sm text-white/65">{t('profileMediaNoComments')}</p>
                  ) : (
                    data.comments.map((comment) => (
                      <div key={comment.id} className="flex items-start gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (comment.authorUsername && !comment.humanAuthor) {
                              onClose()
                              onSelectMuse(comment.authorUsername)
                            }
                          }}
                          className="shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                          aria-label={comment.authorName || comment.authorUsername || 'Muse'}
                        >
                          <img
                            src={comment.authorAvatarUrl || '/avatar.webp'}
                            alt=""
                            className="h-9 w-9 rounded-full object-cover"
                          />
                        </button>
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-white">
                            {comment.humanAuthor ? comment.authorName || 'The Coding Guy' : comment.authorUsername ? `@${comment.authorUsername}` : 'Muse'}
                            {comment.humanAuthor && (
                              <>
                                <span className="rounded-full border border-white/25 px-1.5 py-px text-[10px] font-medium text-white/80">{t('humanAuthorBadge')}</span>
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-gradient-to-r from-violet-500 to-pink-500 px-1.5 py-px text-[10px] font-semibold text-white"><Shield size={10} />{t('adminBadge')}</span>
                              </>
                            )}
                            <span className="ml-2 font-normal text-white/55">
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

                {data.canAdminComment && (
                  <div className="mt-4 flex items-center gap-2 border-t border-white/10 pt-3">
                    <img src="/tcg-logo.svg" alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
                    <input
                      value={commentText}
                      onChange={(event) => setCommentText(event.target.value.slice(0, data.commentMax))}
                      onKeyDown={(event) => { if (event.key === 'Enter') void sendAdminComment() }}
                      maxLength={data.commentMax}
                      placeholder={t('profileMediaAdminCommentPlaceholder')}
                      aria-label={t('profileMediaAdminCommentPlaceholder')}
                      className="min-w-0 flex-1 rounded-full border border-white/15 bg-black/50 px-3.5 py-2 text-sm text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void sendAdminComment()}
                      disabled={commentBusy || !commentText.trim()}
                      aria-label={t('profileMediaAdminCommentSend')}
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white text-black transition disabled:opacity-40"
                    >
                      <Send size={16} />
                    </button>
                  </div>
                )}
                <p className="mt-4 border-t border-white/10 pt-3 text-xs leading-relaxed text-white/60">
                  {t('profileMediaFriendsOnly', { max: data.commentMax })}
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </PostImageViewer>
  )
}
