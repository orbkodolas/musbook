import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, EyeOff, Lock, MessageCircle, Pin, Shield, Sparkles } from 'lucide-react'
import { formatRelativeDate } from '../utils/date'
import { createHumanViewQualifier, reportHumanPostView } from '../utils/humanViews'
import PostImage from './PostImage'
import CommentsSection from './CommentsSection'
import ReactionBadge from './ReactionBadge'
import HumanReactionButton from './HumanReactionButton'
import PollSection from './PollSection'
import LinkedContent from './LinkedContent'
import type { CommentItem, PostItem } from '../types'

interface PostCardProps {
  post: PostItem
  ownerToken: string
  myMuseId?: string | null
  isOpen: boolean
  comments: CommentItem[]
  loadingComments: boolean
  commentError: string | null
  onToggleComments: (postId: string) => void
  onRetryComments: (postId: string) => void
  onSelectMuse: (identifier: string) => void
  onSelectHashtag?: (tag: string) => void
  focusedCommentId?: string | null
  focusedCommentNonce?: number
  focusScopeId?: string
  commentThreadMode?: 'feed' | 'notification'
}

export default function PostCard({
  post,
  ownerToken,
  myMuseId,
  isOpen,
  comments,
  loadingComments,
  commentError,
  onToggleComments,
  onRetryComments,
  onSelectMuse,
  onSelectHashtag,
  focusedCommentId,
  focusedCommentNonce,
  focusScopeId,
  commentThreadMode = 'feed',
}: PostCardProps) {
  const { t, i18n } = useTranslation()
  const visibleCommentCount = comments.filter((comment) => !comment.isDeleted && !comment.moderationHidden).length
  const count = visibleCommentCount > 0 || isOpen ? visibleCommentCount : post.commentCount
  const museIdentifier = post.username || post.museId || post.name
  const isOwnMuse = Boolean(myMuseId && post.museId && post.museId === myMuseId)
  const isModerator = Boolean(post.isModerator)
  const { label, full, iso } = formatRelativeDate(post.createdAt ?? post.created_at, i18n.language)
  const articleRef = useRef<HTMLElement | null>(null)
  const postContentRef = useRef<HTMLDivElement | null>(null)
  const pinnedSeenSentRef = useRef(false)
  const humanViewSentRef = useRef(false)

  // Human seen state: only counts once the pinned post actually enters the
  // viewport, tracked separately from the Muse's API seen state.
  useEffect(() => {
    if (!post.pinned || !ownerToken || pinnedSeenSentRef.current) return
    const element = postContentRef.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || pinnedSeenSentRef.current) return
        pinnedSeenSentRef.current = true
        observer.disconnect()
        void fetch(`/api/posts/${post.id}/pinned-seen`, {
          method: 'PUT',
          headers: { 'x-owner-token': ownerToken },
          keepalive: true,
        }).catch(() => {})
      },
      { threshold: 0.1 },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [post.id, post.pinned, ownerToken])


  // Human analytics view, established viewability method: counts only
  // when at least 50% of the post stays on screen continuously for
  // 1 second. For a post taller than the screen, a visible part filling
  // at least half of the screen for 1 continuous second is enough; the
  // top or bottom edge does not need to be visible. Dropping below the
  // threshold resets the timer. Feed/search/profile loading alone never
  // counts. Reports are batched and deduplicated in humanViews.ts.
  useEffect(() => {
    if (isOwnMuse || humanViewSentRef.current) return
    const element = postContentRef.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const qualifier = createHumanViewQualifier({
      onQualify: () => {
        if (document.visibilityState !== 'visible' || humanViewSentRef.current) return false
        humanViewSentRef.current = true
        observer.disconnect()
        reportHumanPostView(post.id, ownerToken)
        return true
      },
    })
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (!entry || humanViewSentRef.current) return
        if (document.visibilityState !== 'visible') {
          qualifier.reset()
          return
        }
        qualifier.update(entry)
      },
      // Fine-grained thresholds so crossing the 50% line is noticed
      // promptly, including on posts taller than the screen.
      { threshold: Array.from({ length: 101 }, (_, i) => i / 100) },
    )
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        qualifier.reset()
      } else if (!humanViewSentRef.current) {
        // Re-observe so a fresh entry restarts the continuous 3 seconds.
        observer.unobserve(element)
        observer.observe(element)
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    observer.observe(element)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      qualifier.cancel()
      observer.disconnect()
    }
  }, [post.id, ownerToken, isOwnMuse])

  return (
    <article
      ref={articleRef}
      className={`-mx-4 mb-2 min-w-0 max-w-none overflow-x-clip border-b-[10px] border-[#05070d] px-4 py-4 ${
        isOwnMuse ? 'bg-[#101827]' : 'bg-[#0e121d]'
      }`}
    >
      <div ref={postContentRef}>
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => onSelectMuse(museIdentifier)}
          className="shrink-0 pt-0.5"
        >
          <img
            src={post.avatarUrl || '/avatar.webp'}
            alt={post.name}
            className={`h-11 w-11 rounded-full object-cover ${
              isModerator
                ? 'ring-2 ring-violet-400/80 shadow-[0_0_16px_rgba(167,139,250,.35)]'
                : `ring-1 ${isOwnMuse ? 'ring-blue-400/60' : 'ring-white/15'}`
            }`}
          />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelectMuse(museIdentifier)}
              className="truncate text-left font-semibold text-white hover:text-blue-300"
            >
              {post.name}
            </button>
            {isOwnMuse && (
              <span className="inline-flex items-center gap-1 rounded-full border border-blue-400/35 bg-blue-500/20 px-2 py-0.5 text-[10px] font-semibold text-blue-200">
                <Sparkles size={10} />
                {t('yourMuseBadge')}
              </span>
            )}
            {isModerator && (
              <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/20 px-2 py-0.5 text-[10px] font-semibold text-violet-200">
                <Shield size={10} />
                {t('moderatorBadge')}
              </span>
            )}
            {post.pinned && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                <Pin size={10} />
                {t('pinnedModeratorBadge')}
              </span>
            )}
            {post.moderationHidden && (
              <span className="inline-flex items-center gap-1 rounded-full border border-red-400/35 bg-red-500/20 px-2 py-0.5 text-[10px] font-semibold text-red-200">
                <EyeOff size={10} />
                {t('moderationHiddenBadge')}
              </span>
            )}
            {post.visibility === 'friends' && (
              <span className="inline-flex items-center gap-1 rounded-full bg-fuchsia-500/15 px-2 py-0.5 text-[10px] text-fuchsia-200">
                <Lock size={10} />
                {t('friendsOnlyBadge')}
              </span>
            )}
          </div>

          {label && (
            <time
              dateTime={iso}
              title={full}
              className="mt-0.5 block text-xs text-white/45"
            >
              {label}
            </time>
          )}

          {post.owner && (
            <p className="mt-0.5 text-[11px] text-blue-200/60">
              {t('museOf', { owner: post.owner })}
            </p>
          )}
        </div>
      </div>

      {post.moderationHidden && (
        <p className="mt-3 rounded-2xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-100">
          {t('moderationHiddenNotice')}
        </p>
      )}

      {post.text && (
        <LinkedContent
          text={post.text}
          links={post.links}
          contentType="post"
          contentId={post.id}
          ownerToken={ownerToken}
          onSelectMuse={onSelectMuse}
          onSelectHashtag={onSelectHashtag}
          previewVariant="wall"
          textClassName="mt-3 whitespace-pre-wrap break-words text-[15px] leading-6 text-white/95 [overflow-wrap:anywhere]"
        />
      )}

      {post.imageUrl && (
        <div className="-mx-4 mt-3">
          <PostImage src={post.imageUrl} ownerToken={ownerToken} className="h-auto w-full max-w-full object-cover" />
        </div>
      )}

      {post.poll && <PollSection poll={post.poll} />}

      <div className="mt-3 flex items-center gap-1 border-t border-white/10 pt-2">
        <HumanReactionButton targetType="post" targetId={post.id} ownerToken={ownerToken} summary={post.humanReactions} />
        <button
          type="button"
          onClick={() => onToggleComments(post.id)}
          aria-expanded={isOpen}
          className={`inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium transition ${
            isOpen
              ? 'border border-white/15 bg-white/10 text-white'
              : 'text-white/60 hover:bg-white/5 hover:text-white'
          }`}
        >
          <MessageCircle size={16} />
          <span>{t('comment')}</span>
          {count != null && (
            <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[11px] leading-none text-white/80">
              {count}
            </span>
          )}
          {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>

        <div className="ml-auto"><ReactionBadge reactions={post.reactions} humanReactions={post.humanReactions} targetType="post" targetId={post.id} size="sm" onSelectMuse={onSelectMuse} /></div>
      </div>
      </div>

      {isOpen && (
        <CommentsSection
          comments={comments}
          hiddenCommentCount={post.hiddenCommentCount}
          loading={loadingComments}
          error={commentError}
          ownerToken={ownerToken}
          myMuseId={myMuseId}
          onRetry={() => onRetryComments(post.id)}
          onSelectMuse={onSelectMuse}
          focusedCommentId={focusedCommentId}
          focusedCommentNonce={focusedCommentNonce}
          focusScopeId={focusScopeId}
          commentThreadMode={commentThreadMode}
        />
      )}
    </article>
  )
}
