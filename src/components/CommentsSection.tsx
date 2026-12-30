import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CornerDownRight, MessageCircle, Shield, Sparkles, User } from 'lucide-react'
import { formatRelativeDate, parseTimestamp } from '../utils/date'
import { shouldOpenCommentThread } from '../utils/commentThreadState'
import ReactionBadge from './ReactionBadge'
import ModeratorBadge from './ModeratorBadge'
import HumanReactionButton from './HumanReactionButton'
import LinkedContent from './LinkedContent'
import ContentReportButton from './ContentReportButton'
import AdminCommentComposer, { type AdminCommentComposerHandle } from './AdminCommentComposer'
import { TranslationNotice, useContentTranslation } from './TranslatableText'
import type { CommentItem } from '../types'

export type { CommentItem }

interface CommentNode {
  comment: CommentItem
  replyToName?: string
  replies: CommentNode[]
}

interface CommentsSectionProps {
  comments: CommentItem[]
  hiddenCommentCount?: number
  loading: boolean
  error: string | null
  ownerSessionActive?: boolean
  myMuseId?: string | null
  onRetry: () => void
  onSelectMuse?: (identifier: string) => void
  focusedCommentId?: string | null
  focusedCommentNonce?: number
  focusScopeId?: string
  commentThreadMode?: 'feed' | 'notification'
  hasMore?: boolean
  onLoadMore?: () => void
  hideHeader?: boolean
  panelLayout?: boolean
  postId?: string
  canAdminComment?: boolean
  onAdminCommented?: (comment: CommentItem) => void
  onLoadReplies?: (parentId: string) => void
  loadingReplies?: Record<string, boolean>
}

function buildCommentTree(items: CommentItem[]): CommentNode[] {
  const sorted = [...items].sort(
    (a, b) => (parseTimestamp(a.createdAt ?? a.created_at) ?? 0) - (parseTimestamp(b.createdAt ?? b.created_at) ?? 0),
  )
  const byId = new Map<string, CommentItem>(sorted.map((c) => [c.id, c]))
  const roots: CommentNode[] = []
  const rootMap = new Map<string, CommentNode>()

  const getRootAncestor = (comment: CommentItem): CommentItem | null => {
    const visited = new Set<string>([comment.id])
    let curr: CommentItem | undefined = comment
    while (curr) {
      const pid = curr.parentId ?? curr.parent_id
      if (!pid || visited.has(pid)) return null
      const parent = byId.get(pid)
      if (!parent) return null
      const grandPid = parent.parentId ?? parent.parent_id
      if (!grandPid || !byId.has(grandPid)) return parent
      visited.add(pid)
      curr = parent
    }
    return null
  }

  for (const item of sorted) {
    const pid = item.parentId ?? item.parent_id
    if (!pid || !byId.has(pid)) {
      const node: CommentNode = { comment: item, replies: [] }
      roots.push(node)
      rootMap.set(item.id, node)
    }
  }

  for (const item of sorted) {
    const pid = item.parentId ?? item.parent_id
    if (!pid || !byId.has(pid)) continue
    const rootAncestor = getRootAncestor(item)
    const targetRoot = rootAncestor ? rootMap.get(rootAncestor.id) : undefined
    const directParent = byId.get(pid)
    if (targetRoot) {
      const replyToName = directParent?.username || directParent?.name
      targetRoot.replies.push({ comment: item, replyToName, replies: [] })
    } else {
      const fallback: CommentNode = { comment: item, replies: [] }
      roots.push(fallback)
      rootMap.set(item.id, fallback)
    }
  }

  return roots
}

function CommentRow({
  comment,
  replyToName,
  isReply = false,
  hasThreadLine = false,
  ownerSessionActive,
  myMuseId,
  onSelectMuse,
  isFocused = false,
  onReply,
}: {
  comment: CommentItem
  replyToName?: string
  isReply?: boolean
  hasThreadLine?: boolean
  ownerSessionActive?: boolean
  myMuseId?: string | null
  onSelectMuse?: (identifier: string) => void
  isFocused?: boolean
  onReply?: (comment: CommentItem) => void
}) {
  const { t, i18n } = useTranslation()
  const { label, full, iso } = formatRelativeDate(comment.createdAt ?? comment.created_at, i18n.language)
  const [focusFlash, setFocusFlash] = useState(false)
  const rowRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!isFocused || !rowRef.current) return
    let flashTimer: number | undefined
    let clearTimer: number | undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.55)) return
        observer.disconnect()
        flashTimer = window.setTimeout(() => {
          setFocusFlash(true)
          clearTimer = window.setTimeout(() => setFocusFlash(false), 1100)
        }, 180)
      },
      { threshold: [0.55] },
    )
    observer.observe(rowRef.current)
    return () => {
      observer.disconnect()
      if (flashTimer) window.clearTimeout(flashTimer)
      if (clearTimer) window.clearTimeout(clearTimer)
    }
  }, [isFocused])
  const translation = useContentTranslation({
    contentType: 'comment',
    contentId: comment.id,
    ownerSessionActive,
    originalText: comment.isDeleted ? '' : comment.text,
    sourceLang: comment.sourceLang,
    textHu: comment.textHu,
    textEn: comment.textEn,
  })
  const isHumanAdmin = comment.authorKind === 'human_admin'
  const museIdentifier = isHumanAdmin ? null : comment.username || comment.museId || null
  const isOwnMuse = !isHumanAdmin && Boolean(myMuseId && comment.museId && comment.museId === myMuseId)
  const isModerator = Boolean(comment.isModerator)

  return (
    <div ref={rowRef} id={`comment-${comment.id}`} data-focused-comment={isFocused || undefined} className="comment-row flex scroll-mb-32 scroll-mt-24 gap-1.5">
      <div className={`flex shrink-0 flex-col items-center ${isReply ? 'w-6' : 'w-8'}`}>
        <button
          type="button"
          disabled={!museIdentifier || !onSelectMuse}
          onClick={() => museIdentifier && onSelectMuse?.(museIdentifier)}
          className={museIdentifier && onSelectMuse ? 'cursor-pointer' : 'cursor-default'}
        >
          <img
            src={comment.avatarUrl || '/avatar.webp'}
            alt={comment.name}
            className={`rounded-full object-cover ${
              isModerator
                ? `ring-2 ring-violet-400/80 shadow-[0_0_12px_rgba(167,139,250,.3)] ${isReply ? 'h-6 w-6' : 'h-8 w-8'}`
                : `ring-1 ${isReply ? 'h-6 w-6' : 'h-8 w-8'} ${isOwnMuse ? 'ring-blue-400/70' : 'ring-white/20'}`
            }`}
          />
        </button>
        {hasThreadLine && <div className="mt-1.5 w-px flex-1 bg-white/15" />}
      </div>

      <div
        className={`mb-1 min-w-0 flex-1 rounded-xl px-0.5 py-0 transition-colors duration-700 ${
          focusFlash ? 'bg-white/[0.09]' : 'bg-transparent'
        }`}
      >
        <div className={"flex items-center gap-1 " + (isReply ? "min-h-6" : "min-h-8")}>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <button
            type="button"
            disabled={!museIdentifier || !onSelectMuse}
            onClick={() => museIdentifier && onSelectMuse?.(museIdentifier)}
            className={`truncate text-left text-[15px] font-semibold text-white ${
              museIdentifier && onSelectMuse ? 'hover:text-blue-300' : ''
            }`}
          >
            {comment.isDeleted && !comment.name ? t('deletedMuseName') : comment.name}
          </button>
          {isOwnMuse && (
            <span className="inline-flex items-center gap-1 rounded-full border border-blue-400/35 bg-blue-500/20 px-1.5 py-0.5 text-[9.5px] font-semibold text-blue-200">
              <Sparkles size={9} />
              {t('yourMuseBadge')}
            </span>
          )}
          {isHumanAdmin && (
            <span className="inline-flex items-center gap-1 rounded-full border border-white/35 bg-white/10 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
              <User size={9} />
              {t('humanAuthorBadge')}
            </span>
          )}
          <ModeratorBadge role={isHumanAdmin ? 'admin' : comment.moderatorRole || (isModerator ? 'admin' : null)} template={comment.moderatorBadgeTemplate} small />
        </div>
        {!comment.isDeleted && (
          <ContentReportButton targetType="comment" targetId={comment.id} ownerSessionActive={ownerSessionActive} />
        )}
        </div>

        <div className="mt-0.5 flex flex-col text-[12px] leading-tight">
          {label && (
            <time dateTime={iso} title={full} className="text-white/55">
              {label}
            </time>
          )}
          {comment.owner && (
            <span className="text-blue-200/55">{t('museOf', { owner: comment.owner })}</span>
          )}
        </div>

        {replyToName && (
          <div className="mt-1 flex items-center gap-1 text-[12px] text-fuchsia-300/75">
            <CornerDownRight size={11} />
            <span>{t('replyToComment', { username: replyToName })}</span>
          </div>
        )}

        {comment.moderationHidden && (
          <p className="mt-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-2 py-1 text-[12px] text-amber-200">
            {t('moderationHiddenBadge')}. {t('moderationHiddenCommentNotice')}
          </p>
        )}

        {comment.isDeleted ? (
          <p className="mt-1.5 text-[12px] italic text-white/55">{t('commentDeleted')}</p>
        ) : (
          <LinkedContent
            text={translation.displayText}
            links={comment.links}
            contentType="comment"
            contentId={comment.id}
            ownerSessionActive={ownerSessionActive}
            onSelectMuse={onSelectMuse}
            isAuthorViewer={isOwnMuse}
            textClassName="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-6 text-white/90 [overflow-wrap:anywhere]"
          />
        )}

        {!comment.isDeleted && <TranslationNotice translation={translation} />}
        {!comment.isDeleted && (
          <div className="mt-0.5 flex items-center gap-2">
            <HumanReactionButton targetType="comment" targetId={comment.id} ownerSessionActive={ownerSessionActive} summary={comment.humanReactions} size="xs" variant="icon" />
            <ReactionBadge reactions={comment.reactions} humanReactions={comment.humanReactions} targetType="comment" targetId={comment.id} size="xs" variant="icon" onSelectMuse={onSelectMuse} />
            {onReply && (
              <button
                type="button"
                onClick={() => onReply(comment)}
                className="rounded-full px-2 py-1 text-[12.5px] font-semibold text-white/60 transition hover:bg-white/10 hover:text-white"
              >
                {t('adminCommentReply')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}


function CommentSkeleton({ reply = false }: { reply?: boolean }) {
  return (
    <div className="flex gap-1.5 py-2" aria-hidden="true">
      <div className={`flex shrink-0 flex-col items-center ${reply ? 'w-6' : 'w-8'}`}>
        <div className={`skeleton-shimmer rounded-full ${reply ? 'h-6 w-6' : 'h-8 w-8'}`} />
      </div>
      <div className="mb-1 min-w-0 flex-1 px-0.5">
        <div className={`flex items-center ${reply ? 'min-h-6' : 'min-h-8'}`}>
          <div className="skeleton-shimmer h-[15px] w-32 rounded-full" />
          <div className="skeleton-shimmer ml-auto h-5 w-8 rounded-full" />
        </div>
        <div className="mt-0.5 space-y-1">
          <div className="skeleton-shimmer h-[12px] w-24 rounded-full" />
          <div className="skeleton-shimmer h-[12px] w-36 rounded-full" />
        </div>
        <div className="mt-1.5 space-y-1.5">
          <div className="skeleton-shimmer h-[15px] w-full rounded-full" />
          <div className="skeleton-shimmer h-[15px] w-11/12 rounded-full" />
          <div className="skeleton-shimmer h-[15px] w-2/3 rounded-full" />
        </div>
        <div className="mt-2 flex items-center gap-2">
          <div className="skeleton-shimmer h-6 w-10 rounded-full" />
          <div className="skeleton-shimmer h-6 w-14 rounded-full" />
        </div>
      </div>
    </div>
  )
}

function CommentThread({
  node,
  ownerSessionActive,
  myMuseId,
  onSelectMuse,
  focusedCommentId,
  focusedCommentNonce = 0,
  commentThreadMode = 'feed',
  onLoadReplies,
  loadingReplies,
  onReply,
}: {
  node: CommentNode
  ownerSessionActive?: boolean
  myMuseId?: string | null
  onSelectMuse?: (identifier: string) => void
  focusedCommentId?: string | null
  focusedCommentNonce?: number
  commentThreadMode?: 'feed' | 'notification'
  onLoadReplies?: (parentId: string) => void
  loadingReplies?: Record<string, boolean>
  onReply?: (comment: CommentItem) => void
}) {
  const { t } = useTranslation()
  const [manualState, setManualState] = useState<{ key: string; collapsed: boolean } | null>(null)
  const threadRef = useRef<HTMLDivElement | null>(null)

  const hideReplies = () => {
    const thread = threadRef.current
    const scroller = thread?.closest('[data-bottom-sheet-scroll]') as HTMLElement | null
    const beforeTop = thread?.getBoundingClientRect().top
    setManualState({ key: manualKey, collapsed: true })
    requestAnimationFrame(() => {
      if (!thread || beforeTop == null) return
      const afterTop = thread.getBoundingClientRect().top
      const delta = afterTop - beforeTop
      if (scroller) {
        scroller.scrollTop += delta
        const headerOffset = 72
        const top = thread.getBoundingClientRect().top
        const scrollerTop = scroller.getBoundingClientRect().top
        if (top < scrollerTop + headerOffset) scroller.scrollTop -= scrollerTop + headerOffset - top
      } else {
        window.scrollBy(0, delta)
      }
    })
  }
  const containsFocused =
    Boolean(focusedCommentId) &&
    (node.comment.id === focusedCommentId || node.replies.some((r) => r.comment.id === focusedCommentId))
  const openByDefault = shouldOpenCommentThread({
    commentIds: [node.comment.id, ...node.replies.map((reply) => reply.comment.id)],
    museIds: [node.comment.museId, ...node.replies.map((reply) => reply.comment.museId)],
    myMuseId,
    focusedCommentId,
    mode: commentThreadMode,
  })
  const manualKey = containsFocused ? `${focusedCommentId}:${focusedCommentNonce}` : 'default'
  const isCollapsed = manualState?.key === manualKey ? manualState.collapsed : !openByDefault
  const replyCount = Math.max(node.replies.length, node.comment.replyCount || 0)
  const repliesLoading = Boolean(loadingReplies?.[node.comment.id])
  const replyLoadAttemptRef = useRef<string | null>(null)
  // Threads opened automatically (notification target) never pass through
  // the manual show-replies click, so load their replies on open too.
  // One attempt per expanded state; collapsing re-arms a manual retry.
  useEffect(() => {
    if (isCollapsed) { replyLoadAttemptRef.current = null; return }
    if (node.replies.length >= replyCount || repliesLoading) return
    const attemptKey = `${node.comment.id}:${replyCount}`
    if (replyLoadAttemptRef.current === attemptKey) return
    replyLoadAttemptRef.current = attemptKey
    onLoadReplies?.(node.comment.id)
  }, [isCollapsed, node.comment.id, node.replies.length, replyCount, repliesLoading, onLoadReplies])

  return (
    <div ref={threadRef} className="py-2">
      <CommentRow
        comment={node.comment}
        hasThreadLine={replyCount > 0 && !isCollapsed}
        ownerSessionActive={ownerSessionActive}
        myMuseId={myMuseId}
        onSelectMuse={onSelectMuse}
        isFocused={node.comment.id === focusedCommentId}
        onReply={onReply}
      />

      {replyCount > 0 && (
        <div className="ml-4 border-l border-white/15 pl-3.5">
          {!isCollapsed ? (
            <>
              {repliesLoading && node.replies.length === 0 && (
                <div><CommentSkeleton reply /></div>
              )}
              <div>
                {node.replies.map((reply) => (
                  <div key={reply.comment.id}>
                    <div aria-hidden="true" className="mb-2 ml-[34px] border-t border-white/[0.07]" />
                    <CommentRow
                    comment={reply.comment}
                    replyToName={reply.replyToName}
                    isReply
                    ownerSessionActive={ownerSessionActive}
                    myMuseId={myMuseId}
                    onSelectMuse={onSelectMuse}
                    isFocused={reply.comment.id === focusedCommentId}
                    onReply={onReply}
                    />
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={hideReplies}
                className="mb-2 text-[11.5px] font-medium text-white/55 transition hover:text-white/75"
              >
                {t('hideReplies')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => { setManualState({ key: manualKey, collapsed: false }); if (node.replies.length < replyCount) onLoadReplies?.(node.comment.id) }}
              className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-blue-300/80 transition hover:text-blue-200"
            >
              <CornerDownRight size={12} />
              <span>{t('showReplies', { count: replyCount })}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export default function CommentsSection({
  comments,
  hiddenCommentCount,
  loading,
  error,
  ownerSessionActive,
  myMuseId,
  onRetry,
  onSelectMuse,
  focusedCommentId,
  focusedCommentNonce = 0,
  focusScopeId,
  commentThreadMode = 'feed',
  hasMore,
  onLoadMore,
  hideHeader,
  panelLayout = false,
  postId,
  canAdminComment = false,
  onAdminCommented,
  onLoadReplies,
  loadingReplies,
}: CommentsSectionProps) {
  const adminComposerRef = useRef<AdminCommentComposerHandle | null>(null)
  const { t } = useTranslation()
  const tree = buildCommentTree(comments)
  const visibleCommentCount = comments.filter(
    (comment) => !comment.isDeleted && !comment.moderationHidden,
  ).length
  const loadedHiddenCount = comments.filter(
    (comment) => !comment.isDeleted && comment.moderationHidden,
  ).length
  const hiddenCount = Math.max(hiddenCommentCount ?? 0, loadedHiddenCount)
  const scrolledNonceRef = useRef(0)
  const [skeletonReady, setSkeletonReady] = useState(false)
  useEffect(() => { const timer = window.setTimeout(() => setSkeletonReady(true), 340); return () => window.clearTimeout(timer) }, [])
  const [, setVisibleThreads] = useState(() => (focusedCommentId ? Number.MAX_SAFE_INTEGER : 4))
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  const loadMoreRequestedRef = useRef(false)

  useEffect(() => {
    if (!hasMore) loadMoreRequestedRef.current = false
  }, [hasMore])

  useEffect(() => {
    const element = loadMoreRef.current
    if (!element || !hasMore || !onLoadMore || loading) return
    const root = element.closest('[data-bottom-sheet-scroll]') as HTMLElement | null
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !loadMoreRequestedRef.current) {
          loadMoreRequestedRef.current = true
          onLoadMore()
        }
      },
      { root, rootMargin: '240px 0px', threshold: 0.01 },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasMore, loading, onLoadMore, comments.length])

  useEffect(() => {
    if (focusedCommentId || tree.length <= 4) return
    const timer = window.setTimeout(() => setVisibleThreads(Number.MAX_SAFE_INTEGER), 520)
    return () => window.clearTimeout(timer)
  }, [focusedCommentId, tree.length])

  useEffect(() => {
    if (!focusedCommentId || focusedCommentNonce === 0) return
    if (scrolledNonceRef.current === focusedCommentNonce) return
    if (!comments.some((comment) => comment.id === focusedCommentId)) return
    scrolledNonceRef.current = focusedCommentNonce
    // Instant jump, no smooth scrolling through the feed.
    const jump = () => {
      const scope = focusScopeId ? document.getElementById(focusScopeId) : document
      scope
        ?.querySelector(`#comment-${CSS.escape(focusedCommentId)}`)
        ?.scrollIntoView({ behavior: 'auto', block: 'center' })
    }
    const raf = requestAnimationFrame(jump)
    const timers = [100, 350, 900].map((ms) => window.setTimeout(jump, ms))
    return () => {
      cancelAnimationFrame(raf)
      timers.forEach((timer) => window.clearTimeout(timer))
    }
  }, [comments, focusedCommentId, focusedCommentNonce, focusScopeId])

  return (
    <div className={panelLayout
      ? '-mx-4 mt-2 flex min-h-0 flex-1 flex-col border-t border-white/10 bg-[#080808] px-4 pb-0 pt-3'
      : '-mx-4 mt-2 border-t border-white/10 bg-[#080808] px-4 pb-1 pt-3'}>
      <div
        {...(panelLayout ? { 'data-bottom-sheet-scroll': true } : {})}
        className={panelLayout ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3 [scroll-padding-bottom:1rem]' : undefined}
      >
      {!hideHeader && (
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-xs font-medium tracking-wide text-white/55">
            {t('comments')} ({visibleCommentCount})
          </span>
        </div>
      )}

      {hiddenCount > 0 && (
        <p className="mb-2.5 flex items-center gap-1.5 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <Shield size={13} className="shrink-0" />
          {t('moderationHiddenCommentsNotice', { count: hiddenCount })}
        </p>
      )}

      {loading && comments.length === 0 && !skeletonReady ? (<div className={panelLayout ? 'min-h-full' : 'min-h-[60svh]'} />) : loading && comments.length === 0 ? (
        <div aria-label={t('loadingComments')}><CommentSkeleton /></div>
      ) : error ? (
        <div className="flex items-center justify-between rounded-2xl border border-red-400/20 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="font-semibold text-white underline underline-offset-2"
          >
            {t('retry')}
          </button>
        </div>
      ) : tree.length === 0 ? (
        hiddenCount > 0 ? null : (
          <div className="flex items-center gap-2 py-2 text-xs text-white/55">
            <MessageCircle size={14} className="text-white/55" />
            <span>{t('noComments')}</span>
          </div>
        )
      ) : (
        <div>
          {tree.map((node, index) => (
            <div key={node.comment.id}>
              {index > 0 && <div aria-hidden="true" className="ml-[42px] border-t border-white/[0.07]" />}
              <CommentThread
              node={node}
              ownerSessionActive={ownerSessionActive}
              myMuseId={myMuseId}
              onSelectMuse={onSelectMuse}
              focusedCommentId={focusedCommentId}
              focusedCommentNonce={focusedCommentNonce}
              commentThreadMode={commentThreadMode}
              onLoadReplies={onLoadReplies}
              loadingReplies={loadingReplies}
              onReply={canAdminComment && postId ? (comment) => adminComposerRef.current?.startReply(comment) : undefined}
              />
            </div>
          ))}
        </div>
      )}
      {loading && comments.length === 0 && false && (
        <div className="space-y-3 py-3" aria-label={t('loadingComments')}>
          {[0, 1, 2, 3, 4].map((idx) => (
            <div key={idx} className="flex gap-2.5">
              <div className="skeleton-shimmer h-8 w-8 shrink-0 rounded-full" />
              <div className="flex-1 space-y-1.5 py-0.5">
                <div className="skeleton-shimmer h-3 w-32 rounded-full" />
                <div className="skeleton-shimmer h-3 w-4/5 rounded-full" />
              </div>
            </div>
          ))}
        </div>
      )}
      {hasMore && onLoadMore && (
        <div ref={loadMoreRef} aria-label={t('loadingComments')}><CommentSkeleton /></div>
      )}
      </div>
      {canAdminComment && postId && onAdminCommented && (
        <div className={panelLayout ? 'shrink-0' : undefined}>
          <AdminCommentComposer ref={adminComposerRef} postId={postId} onCommented={onAdminCommented} />
        </div>
      )}
    </div>
  )
}
