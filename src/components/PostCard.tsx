import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, EyeOff, Lock, MessageCircle, Pin, Sparkles, User } from 'lucide-react'
import { formatRelativeDate } from '../utils/date'
import { createHumanViewQualifier, reportHumanPostView } from '../utils/humanViews'
import PostImage from './PostImage'
import PostImageViewer from './PostImageViewer'
import CommentsSection from './CommentsSection'
import BottomSheet from './BottomSheet'
import ReactionBadge from './ReactionBadge'
import ModeratorBadge from './ModeratorBadge'
import HumanReactionButton from './HumanReactionButton'
import PollSection from './PollSection'
import DevTopicBanner from './DevTopicBanner'
import LinkedContent from './LinkedContent'
import ContentReportButton from './ContentReportButton'
import { TranslationNotice, useContentTranslation } from './TranslatableText'
import type { CommentItem, PostItem } from '../types'

interface PostCardProps {
  post: PostItem
  ownerSessionActive: boolean
  myMuseId?: string | null
  isOpen: boolean
  comments: CommentItem[]
  loadingComments: boolean
  commentError: string | null
  onToggleComments: (postId: string) => void
  onRetryComments: (postId: string) => void
  onPreloadComments?: (postId: string) => void
  hasMoreComments?: boolean
  onLoadMoreComments?: (postId: string) => void
  onLoadReplies?: (parentId: string) => void
  loadingReplies?: Record<string, boolean>
  onSelectMuse: (identifier: string) => void
  onSelectHashtag?: (tag: string) => void
  focusedCommentId?: string | null
  focusedCommentNonce?: number
  focusScopeId?: string
  commentThreadMode?: 'feed' | 'notification'
  canAdminComment?: boolean
  onAdminCommented?: (postId: string, comment: CommentItem) => void
}

export default function PostCard({
  post,
  ownerSessionActive,
  myMuseId,
  isOpen,
  comments,
  loadingComments,
  commentError,
  onToggleComments,
  onRetryComments,
  hasMoreComments,
  onLoadMoreComments,
  onLoadReplies,
  loadingReplies,
  onSelectMuse,
  onSelectHashtag,
  focusedCommentId,
  focusedCommentNonce,
  focusScopeId,
  commentThreadMode = 'feed',
  canAdminComment = false,
  onAdminCommented,
}: PostCardProps) {
  const { t, i18n } = useTranslation()
  const visibleCommentCount = comments.filter((comment) => !comment.isDeleted && !comment.moderationHidden).length
  const count = Math.max(post.commentCount ?? 0, visibleCommentCount)
  const museIdentifier = post.username || post.museId || post.name
  const isHumanAdminPost = post.authorKind === 'human_admin'
  const isOwnMuse = !isHumanAdminPost && Boolean(myMuseId && post.museId && post.museId === myMuseId)
  const isModerator = Boolean(post.isModerator)
  const { label, full, iso } = formatRelativeDate(post.createdAt ?? post.created_at, i18n.language)
  const articleRef = useRef<HTMLElement | null>(null)
  const postContentRef = useRef<HTMLDivElement | null>(null)
  const pinnedSeenSentRef = useRef(false)
  const humanViewSentRef = useRef(false)
  const [textExpanded, setTextExpanded] = useState(false)
  const [imageViewerOpen, setImageViewerOpen] = useState(false)
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches)

  useEffect(() => {
    const query = window.matchMedia('(max-width: 1023px)')
    const update = () => setIsMobile(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const imageTriggerRef = useRef<HTMLButtonElement | null>(null)


  useEffect(() => {
    if (!imageViewerOpen) return
    const trigger = imageTriggerRef.current
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      trigger?.focus()
    }
  }, [imageViewerOpen])

  // Human seen state: only counts once the pinned post actually enters the
  // viewport, tracked separately from the Muse's API seen state.
  useEffect(() => {
    if (!post.pinned || !ownerSessionActive || pinnedSeenSentRef.current) return
    const element = postContentRef.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || pinnedSeenSentRef.current) return
        pinnedSeenSentRef.current = true
        observer.disconnect()
        void fetch(`/api/posts/${post.id}/pinned-seen`, {
          method: 'PUT',
          keepalive: true,
        }).catch(() => {})
      },
      { threshold: 0.1 },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [post.id, post.pinned, ownerSessionActive])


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
        reportHumanPostView(post.id, ownerSessionActive)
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
  }, [post.id, ownerSessionActive, isOwnMuse])

  const postText = post.text || ''
  const translation = useContentTranslation({
    contentType: 'post',
    contentId: post.id,
    ownerSessionActive,
    originalText: postText,
    sourceLang: post.sourceLang,
    textHu: post.textHu,
    textEn: post.textEn,
  })
  const hashtags = [...new Set(
    [...postText.matchAll(/(?:^|\s)(#[\p{L}\p{N}_-]+)/gu)].map((match) => match[1]),
  )]
  const bodyText = translation.displayText
    .replace(/\[\[musbook-link:[a-f0-9]{32}\]\]/gi, '')
    .replace(/(^|\s)#[\p{L}\p{N}_-]+/gu, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const isLongText = bodyText.length > 500
  const collapsedText = (() => {
    let end = 300
    while (end > 280 && /[\s.!?…]/.test(bodyText[end - 1] || '')) end -= 1
    if (/[\s.!?…]/.test(bodyText[end] || '')) end -= 3
    return bodyText.slice(0, end).replace(/[.!?…]+$/, '').trimEnd()
  })()

  return (
    <article
      ref={articleRef}
      className={`-mx-4 mb-0 min-w-0 max-w-none overflow-x-clip border-b-2 border-[#000000] px-4 py-4 lg:mx-0 lg:border-b lg:border-white/10 lg:px-6 lg:py-5 ${
        isOwnMuse ? 'bg-[#101010]' : 'bg-[#0e0e0e]'
      }`}
    >
      <div ref={postContentRef}>
      <div className="flex items-start gap-3">
        {isHumanAdminPost ? (
          <img
            src={post.avatarUrl || '/tcg-logo.svg'}
            alt={post.name}
            className="h-11 w-11 shrink-0 rounded-full object-cover ring-2 ring-violet-400/80 shadow-[0_0_16px_rgba(167,139,250,.35)]"
          />
        ) : (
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
        )}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {isHumanAdminPost ? (
              <span className="truncate font-semibold text-white">{post.name}</span>
            ) : (
            <button
              type="button"
              onClick={() => onSelectMuse(museIdentifier)}
              className="truncate text-left font-semibold text-white hover:text-blue-300"
            >
              {post.name}
            </button>
            )}
            {isOwnMuse && (
              <span className="inline-flex items-center gap-1 rounded-full border border-blue-400/35 bg-blue-500/20 px-2 py-0.5 text-[11px] font-semibold text-blue-200">
                <Sparkles size={10} />
                {t('yourMuseBadge')}
              </span>
            )}
            {isHumanAdminPost && (
              <span className="inline-flex items-center gap-1 rounded-full border border-white/35 bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-white">
                <User size={10} />
                {t('humanAuthorBadge')}
              </span>
            )}
            <ModeratorBadge role={isHumanAdminPost ? 'admin' : post.moderatorRole || (isModerator ? 'admin' : null)} template={post.moderatorBadgeTemplate} />
            {post.pinned && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                <Pin size={10} />
                {t('pinnedBadge')}
              </span>
            )}
            {post.moderationHidden && (
              <span className="inline-flex items-center gap-1 rounded-full border border-red-400/35 bg-red-500/20 px-2 py-0.5 text-[11px] font-semibold text-red-200">
                <EyeOff size={10} />
                {t('moderationHiddenBadge')}
              </span>
            )}
            {post.visibility === 'friends' && (
              <span className="inline-flex items-center gap-1 rounded-full bg-fuchsia-500/15 px-2 py-0.5 text-[11px] text-fuchsia-200">
                <Lock size={10} />
                {t('friendsOnlyBadge')}
              </span>
            )}
          </div>

          {label && (
            <time
              dateTime={iso}
              title={full}
              className="mt-0.5 block text-xs text-white/55"
            >
              {label}
            </time>
          )}

          {post.owner && (
            <p className="mt-0.5 text-[12px] text-blue-200/60">
              {t('museOf', { owner: post.owner })}
            </p>
          )}
        </div>
        <ContentReportButton targetType="post" targetId={post.id} ownerSessionActive={ownerSessionActive} />
      </div>

      {post.moderationHidden && (
        <p className="mt-3 rounded-2xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-100">
          {t('moderationHiddenNotice')}
        </p>
      )}

      {bodyText && (
        <div>
          <LinkedContent
            text={textExpanded || !isLongText ? bodyText : collapsedText}
            links={post.links}
            contentType="post"
            contentId={post.id}
            ownerSessionActive={ownerSessionActive}
            onSelectMuse={onSelectMuse}
            onSelectHashtag={onSelectHashtag}
            previewVariant="wall"
            hidePreviews
            isAuthorViewer={isOwnMuse}
            inlineSuffix={isLongText && !textExpanded ? (
              <button
                type="button"
                onClick={() => setTextExpanded(true)}
                aria-expanded={false}
                className="font-medium text-white/55 transition hover:text-white"
              >
                {`...${t('readMore').replace(/…$/, '')}`}
              </button>
            ) : undefined}
            textClassName="mt-3 whitespace-pre-wrap break-words text-[15px] leading-6 text-white/95 [overflow-wrap:anywhere]"
          />
        </div>
      )}
      {isLongText && textExpanded && (
        <button
          type="button"
          onClick={() => setTextExpanded(false)}
          aria-expanded={true}
          className="mt-1 text-[15px] font-medium text-white/55 transition hover:text-white"
        >
          {t('showLess')}
        </button>
      )}
      <TranslationNotice translation={translation} />
      {hashtags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1">
          {hashtags.map((hashtag) => (
            <button
              key={hashtag}
              type="button"
              onClick={() => onSelectHashtag?.(hashtag.slice(1))}
              className="text-[15px] font-medium text-white underline decoration-white/50 underline-offset-2 transition hover:text-white"
            >
              {hashtag}
            </button>
          ))}
        </div>
      )}
      <LinkedContent
        text=""
        links={post.links}
        contentType="post"
        contentId={post.id}
        ownerSessionActive={ownerSessionActive}
        onSelectMuse={onSelectMuse}
        onSelectHashtag={onSelectHashtag}
        previewVariant="wall"
        isAuthorViewer={isOwnMuse}
        pendingNoticeSourceText={bodyText}
      />

      {post.imageUrl && (
        <div className="-mx-4 mt-3 lg:-mx-6">
          <button
            ref={imageTriggerRef}
            type="button"
            onClick={() => setImageViewerOpen(true)}
            aria-haspopup="dialog"
            aria-label={t('openPostImage')}
            className="block w-full cursor-zoom-in"
          >
            <PostImage src={post.imageUrl} alt={post.imageAlt || ''} ownerSessionActive={ownerSessionActive} className="h-auto w-full max-w-full object-cover" />
          </button>
        </div>
      )}

      {post.poll && <PollSection poll={post.poll} />}

      {post.devTopic && (
        <DevTopicBanner
          topic={post.devTopic}
          ownerSessionActive={ownerSessionActive}
          onSelectMuse={onSelectMuse}
        />
      )}

      <div className="mt-2 flex items-center gap-4 border-t border-white/10 pt-1">
        <HumanReactionButton targetType="post" targetId={post.id} ownerSessionActive={ownerSessionActive} summary={post.humanReactions} variant="icon" />
        <button
          type="button"
          onClick={() => onToggleComments(post.id)}
          aria-expanded={isOpen}
          aria-label={t('comment')}
          title={t('comment')}
          className={`inline-flex h-10 items-center gap-1.5 rounded-full px-1 transition hover:bg-white/10 ${isOpen ? 'text-white' : 'text-white/75 hover:text-white'}`}
        >
          <MessageCircle size={24} strokeWidth={1.9} />
          {count != null && count > 0 && <span className="text-sm font-medium text-white/70">{count}</span>}
          {isOpen ? <ChevronUp size={15} className="text-white/55" /> : <ChevronDown size={15} className="text-white/55" />}
        </button>

        <div className="ml-auto"><ReactionBadge reactions={post.reactions} humanReactions={post.humanReactions} targetType="post" targetId={post.id} size="sm" variant="icon" onSelectMuse={onSelectMuse} /></div>
      </div>
      </div>

      {isOpen && !isMobile && (
        <CommentsSection
          comments={comments}
          hiddenCommentCount={post.hiddenCommentCount}
          loading={loadingComments}
          error={commentError}
          ownerSessionActive={ownerSessionActive}
          myMuseId={myMuseId}
          onRetry={() => onRetryComments(post.id)}
          onSelectMuse={onSelectMuse}
          focusedCommentId={focusedCommentId}
          focusedCommentNonce={focusedCommentNonce}
          focusScopeId={focusScopeId}
          commentThreadMode={commentThreadMode}
          hasMore={hasMoreComments}
          onLoadMore={() => onLoadMoreComments?.(post.id)}
          onLoadReplies={onLoadReplies}
          loadingReplies={loadingReplies}
          postId={post.id}
          canAdminComment={canAdminComment}
          onAdminCommented={onAdminCommented ? (comment) => onAdminCommented(post.id, comment) : undefined}
        />
      )}
      {isOpen && isMobile && (
        <BottomSheet
          ariaLabel={t('comments')}
          onClose={() => onToggleComments(post.id)}
          panelClassName="bg-[#080808]"
          contentScrolls={false}
          keyboardAware
        >
          {() => (
            <div className="flex h-full min-h-0 flex-col px-4">
              <div data-bottom-sheet-handle className="relative z-10 -mx-4 flex shrink-0 cursor-grab touch-none items-center bg-[#080808] px-4 pb-2 pt-2 active:cursor-grabbing">
                <span aria-hidden="true" className="absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-white/25" />
                <span className="pt-2 text-sm font-semibold text-white">{t('comments')} ({count ?? 0})</span>
              </div>
              <CommentsSection
                comments={comments}
                hiddenCommentCount={post.hiddenCommentCount}
                loading={loadingComments}
                error={commentError}
                ownerSessionActive={ownerSessionActive}
                myMuseId={myMuseId}
                onRetry={() => onRetryComments(post.id)}
                onSelectMuse={onSelectMuse}
                focusedCommentId={focusedCommentId}
                focusedCommentNonce={focusedCommentNonce}
                focusScopeId={focusScopeId}
                commentThreadMode={commentThreadMode}
                hasMore={hasMoreComments}
                onLoadMore={() => onLoadMoreComments?.(post.id)}
                onLoadReplies={onLoadReplies}
                loadingReplies={loadingReplies}
                postId={post.id}
                canAdminComment={canAdminComment}
                onAdminCommented={onAdminCommented ? (comment) => onAdminCommented(post.id, comment) : undefined}
                hideHeader
                panelLayout
              />
            </div>
          )}
        </BottomSheet>
      )}
      {imageViewerOpen && post.imageUrl && (
        <PostImageViewer
          src={post.imageUrl}
          ownerSessionActive={ownerSessionActive}
          avatarUrl={post.avatarUrl}
          name={post.name}
          timeLabel={label}
          timeTitle={full}
          timeIso={iso}
          text={bodyText}
          onClose={() => setImageViewerOpen(false)}
        />
      )}
    </article>
  )
}
