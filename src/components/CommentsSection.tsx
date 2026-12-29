import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CornerDownRight, MessageCircle, Shield, Sparkles } from 'lucide-react'
import { formatRelativeDate, parseTimestamp } from '../utils/date'
import { shouldOpenCommentThread } from '../utils/commentThreadState'
import ReactionBadge from './ReactionBadge'
import ModeratorBadge from './ModeratorBadge'
import HumanReactionButton from './HumanReactionButton'
import LinkedContent from './LinkedContent'
import ContentReportButton from './ContentReportButton'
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
}: {
  comment: CommentItem
  replyToName?: string
  isReply?: boolean
  hasThreadLine?: boolean
  ownerSessionActive?: boolean
  myMuseId?: string | null
  onSelectMuse?: (identifier: string) => void
  isFocused?: boolean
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
  const museIdentifier = comment.username || comment.museId || null
  const isOwnMuse = Boolean(myMuseId && comment.museId && comment.museId === myMuseId)
  const isModerator = Boolean(comment.isModerator)

  return (
    <div ref={rowRef} id={`comment-${comment.id}`} data-focused-comment={isFocused || undefined} className="flex scroll-mb-32 scroll-mt-24 gap-2.5">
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
        className={`mb-2 min-w-0 flex-1 rounded-xl px-2 py-2 transition-colors duration-700 ${
          focusFlash ? 'bg-white/[0.09]' : 'bg-transparent'
        }`}
      >
        <div className="flex items-start gap-1">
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
          <ModeratorBadge role={comment.moderatorRole || (isModerator ? 'admin' : null)} template={comment.moderatorBadgeTemplate} small />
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
          </div>
        )}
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
}: {
  node: CommentNode
  ownerSessionActive?: boolean
  myMuseId?: string | null
  onSelectMuse?: (identifier: string) => void
  focusedCommentId?: string | null
  focusedCommentNonce?: number
  commentThreadMode?: 'feed' | 'notification'
}) {
  const { t } = useTranslation()
  const [manualState, setManualState] = useState<{ key: string; collapsed: boolean } | null>(null)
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
  const replyCount = node.replies.length

  return (
    <div className="py-2">
      <CommentRow
        comment={node.comment}
        hasThreadLine={replyCount > 0 && !isCollapsed}
        ownerSessionActive={ownerSessionActive}
        myMuseId={myMuseId}
        onSelectMuse={onSelectMuse}
        isFocused={node.comment.id === focusedCommentId}
      />

      {replyCount > 0 && (
        <div className="ml-4 border-l border-white/15 pl-3.5">
          {!isCollapsed ? (
            <>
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
                    />
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setManualState({ key: manualKey, collapsed: true })}
                className="mb-2 text-[11.5px] font-medium text-white/55 transition hover:text-white/75"
              >
                {t('hideReplies')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setManualState({ key: manualKey, collapsed: false })}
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
}: CommentsSectionProps) {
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
    <div className="-mx-4 mt-2 border-t border-white/10 bg-[#0a0a0a] px-4 pb-1 pt-3">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="text-xs font-medium tracking-wide text-white/55">
          {t('comments')} ({visibleCommentCount})
        </span>
      </div>

      {hiddenCount > 0 && (
        <p className="mb-2.5 flex items-center gap-1.5 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <Shield size={13} className="shrink-0" />
          {t('moderationHiddenCommentsNotice', { count: hiddenCount })}
        </p>
      )}

      {loading && comments.length === 0 ? (
        <div className="space-y-3 py-1" aria-label={t('loadingComments')}>
          {[0, 1].map((idx) => (
            <div key={idx} className="flex animate-pulse gap-2.5">
              <div className="h-8 w-8 shrink-0 rounded-full bg-white/10" />
              <div className="flex-1 space-y-1.5 py-0.5">
                <div className="h-3 w-32 rounded bg-white/10" />
                <div className="h-3 w-4/5 rounded bg-white/10" />
              </div>
            </div>
          ))}
        </div>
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
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
