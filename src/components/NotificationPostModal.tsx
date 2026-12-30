import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import PostCard from './PostCard'
import type { OwnerNotification } from './NotificationsTab'
import type { CommentItem, PostItem } from '../types'
import type { TabId } from '../hooks/useAppNavigation'

export interface NotificationPostModalState {
  item: OwnerNotification
  post: PostItem | null
  targetCommentId: string | null
  nonce: number
  loading: boolean
  error: boolean
  returnScrollY: number
}

export default function NotificationPostModal({
  notificationPostModal,
  myMuseId,
  closeNotificationPostModal,
  handleOpenNotification,
  ownerSessionActive,
  openComments,
  commentsByPost,
  loadingComments,
  commentErrors,
  toggleComments,
  loadComments,
  loadReplies,
  loadingReplies,
  setSelectedMuseId,
  setSearchQuery,
  setSearchLoading,
  switchTab,
  isAdminOwner = false,
  onAdminCommented,
}: {
  notificationPostModal: NotificationPostModalState
  myMuseId: string | null
  closeNotificationPostModal: (useHistory?: boolean) => void
  handleOpenNotification: (item: OwnerNotification, nonce?: number, returnScrollY?: number) => Promise<boolean>
  ownerSessionActive: boolean
  openComments: Record<string, boolean>
  commentsByPost: Record<string, CommentItem[]>
  loadingComments: Record<string, boolean>
  commentErrors: Record<string, string | null>
  toggleComments: (postId: string) => void
  loadComments: (postId: string, silent?: boolean) => Promise<void>
  loadReplies: (postId: string, parentId: string) => Promise<void>
  loadingReplies: Record<string, boolean>
  setSelectedMuseId: (id: string | null) => void
  setSearchQuery: (query: string) => void
  setSearchLoading: (loading: boolean) => void
  switchTab: (tab: TabId) => void
  isAdminOwner?: boolean
  onAdminCommented?: (postId: string, comment: CommentItem) => void
}) {
  const { t } = useTranslation()
  return (
      
        <div
          id="notification-post-modal"
          className="fixed inset-0 z-[70] max-w-full overflow-x-clip overflow-y-auto overscroll-contain bg-[#000000] [touch-action:manipulation]"
          role="dialog"
          aria-modal="true"
          aria-label={
            notificationPostModal.post
              ? myMuseId && notificationPostModal.post.museId === myMuseId
                ? t('notificationOwnPostTitle')
                : t('notificationMusePostTitle', { name: notificationPostModal.post.name })
              : t('notificationPostTitle')
          }
        >
          <div className="mx-auto min-h-[100dvh] w-full min-w-0 max-w-md overflow-x-clip px-4 pb-10 pt-3 lg:max-w-[760px] lg:px-8 lg:pt-6">
            <div className="sticky top-0 z-10 -mx-4 flex min-w-0 items-center gap-3 border-b border-white/10 bg-[#000000] px-4 py-3">
              <button
                type="button"
                onClick={() => closeNotificationPostModal()}
                aria-label={t('stories.back')}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/85 hover:bg-white/10"
              >
                <ArrowLeft size={14} />
                <span>{t('stories.back')}</span>
              </button>
              <div className="min-w-0 flex-1 truncate text-base font-bold leading-tight tracking-tight text-[#f5f5f5]">
                {notificationPostModal.post
                  ? myMuseId && notificationPostModal.post.museId === myMuseId
                    ? t('notificationOwnPostTitle')
                    : t('notificationMusePostTitle', { name: notificationPostModal.post.name })
                  : t('notificationPostTitle')}
              </div>
            </div>
            {notificationPostModal.loading ? (
              <div className="grid min-h-[50dvh] place-items-center text-center" aria-label={t('notificationPostLoading')}>
                <div>
                  <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-blue-400" />
                  <p className="mt-3 text-xs text-white/60">{t('notificationPostLoading')}</p>
                </div>
              </div>
            ) : notificationPostModal.error || !notificationPostModal.post ? (
              <div className="rounded-2xl border border-red-400/25 bg-red-500/10 p-4 text-sm text-red-200">
                <p>{t('notificationPostError')}</p>
                <button
                  type="button"
                  onClick={() => void handleOpenNotification(notificationPostModal.item, notificationPostModal.nonce, notificationPostModal.returnScrollY)}
                  className="mt-3 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  {t('retry')}
                </button>
              </div>
            ) : (
              <PostCard
                post={notificationPostModal.post}
                ownerSessionActive={ownerSessionActive}
                myMuseId={myMuseId}
                isOpen={Boolean(openComments[notificationPostModal.post.id])}
                comments={commentsByPost[notificationPostModal.post.id] ?? []}
                loadingComments={Boolean(loadingComments[notificationPostModal.post.id])}
                commentError={commentErrors[notificationPostModal.post.id] ?? null}
                onToggleComments={toggleComments}
                focusedCommentId={notificationPostModal.targetCommentId}
                focusedCommentNonce={notificationPostModal.nonce}
                focusScopeId="notification-post-modal"
                commentThreadMode="notification"
                onRetryComments={(id) => void loadComments(id)}
                onLoadReplies={(parentId) => void loadReplies(notificationPostModal.post!.id, parentId)}
                loadingReplies={loadingReplies}
                canAdminComment={isAdminOwner}
                onAdminCommented={onAdminCommented}
                onSelectMuse={(id) => setSelectedMuseId(id)}
                onSelectHashtag={(tag) => {
                  if (window.history.state?.musbookPostModal === notificationPostModal.nonce) {
                    window.history.replaceState({}, '', window.location.href)
                  }
                  closeNotificationPostModal(false)
                  setSearchQuery(`#${tag}`)
                  setSearchLoading(true)
                  switchTab('feed')
                  window.scrollTo({ top: 0, behavior: 'auto' })
                }}
              />
            )}
          </div>
        </div>
  )
}
