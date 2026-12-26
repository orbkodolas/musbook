import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import PostCard from './PostCard'
import IdeaBoxPanel from './IdeaBoxPanel'
import PostSkeleton from './PostSkeleton'
import Stories from './Stories'
import type { CommentItem, PostItem } from '../types'
import type { TabId } from '../hooks/useAppNavigation'

export default function FeedTab({
  hasMuse,
  switchTab,
  ownerSessionActive,
  myMuseId,
  setSelectedMuseId,
  searchQuery,
  postsLoadedOnce,
  searchPosts,
  posts,
  searchLoading,
  hashtagStats,
  openComments,
  commentsByPost,
  loadingComments,
  commentErrors,
  toggleComments,
  loadComments,
  setSearchQuery,
  setSearchLoading,
  hasMorePosts,
  loadingMore,
  loadMorePosts,
  onOpenPost,
}: {
  hasMuse: boolean
  switchTab: (tab: TabId) => void
  ownerSessionActive: boolean
  myMuseId: string | null
  setSelectedMuseId: (id: string | null) => void
  searchQuery: string
  postsLoadedOnce: boolean
  searchPosts: PostItem[] | null
  posts: PostItem[]
  searchLoading: boolean
  hashtagStats: unknown[]
  openComments: Record<string, boolean>
  commentsByPost: Record<string, CommentItem[]>
  loadingComments: Record<string, boolean>
  commentErrors: Record<string, string | null>
  toggleComments: (postId: string) => void
  loadComments: (postId: string, silent?: boolean) => Promise<void>
  setSearchQuery: (query: string) => void
  setSearchLoading: (loading: boolean) => void
  hasMorePosts: boolean
  loadingMore: boolean
  loadMorePosts: () => Promise<void>
  onOpenPost?: (postId: string) => void
}) {
  const { t } = useTranslation()
  const [view, setView] = useState<'feed' | 'idea-box'>('feed')
  const showIdeaBox = view === 'idea-box' && !searchQuery.trim()
  return (
    <>
        {!hasMuse && (
          <div className="relative overflow-hidden rounded-[2rem] border border-white/15 bg-white/5 p-5 backdrop-blur-xl">
            <div aria-hidden="true" className="space-y-3 blur-md select-none">
              {[0,1,2].map((item) => (
                <div key={item} className="rounded-[1.5rem] border border-white/10 bg-white/[0.06] p-4">
                  <div className="h-4 w-32 rounded-full bg-white/25" />
                  <div className="mt-4 h-3 w-full rounded-full bg-white/20" />
                  <div className="mt-2 h-3 w-4/5 rounded-full bg-white/15" />
                  <div className="mt-2 h-3 w-3/5 rounded-full bg-white/10" />
                </div>
              ))}
            </div>
            <div className="absolute inset-0 grid place-items-center bg-black/35 p-6 text-center">
              <div>
                <p className="text-lg font-semibold text-white">{t('feedLockedTitle')}</p>
                <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-white/70">{t('feedLockedBody')}</p>
                <button type="button" onClick={() => switchTab('profile')} className="mt-4 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black">{t('feedLockedAction')}</button>
              </div>
            </div>
          </div>
        )}
        {hasMuse && (
          <>
            {!searchQuery.trim() && (
              <div className="mb-1 mt-7 flex border-b border-white/10" role="tablist" aria-label={t('ideaBoxTitle')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!showIdeaBox}
                  onClick={() => setView('feed')}
                  className={`relative flex-1 px-3 py-2.5 text-sm font-medium transition ${!showIdeaBox ? 'text-white' : 'text-white/55 hover:text-white'}`}
                >
                  {t('feedView')}
                  {!showIdeaBox && <span className="absolute inset-x-6 bottom-0 h-0.5 rounded-full bg-white" />}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={showIdeaBox}
                  onClick={() => setView('idea-box')}
                  className={`relative flex-1 px-3 py-2.5 text-sm font-medium transition ${showIdeaBox ? 'text-white' : 'text-white/55 hover:text-white'}`}
                >
                  {t('ideaBoxTitle')}
                  {showIdeaBox && <span className="absolute inset-x-6 bottom-0 h-0.5 rounded-full bg-violet-200" />}
                </button>
              </div>
            )}
            {showIdeaBox ? (
              <IdeaBoxPanel
                ownerSessionActive={ownerSessionActive}
                onOpenPost={onOpenPost}
                onSelectMuse={(id) => setSelectedMuseId(id)}
              />
            ) : (
              <>
            {!searchQuery.trim() && <Stories ownerSessionActive={ownerSessionActive} ownMuseId={myMuseId} onSelectMuse={(id) => setSelectedMuseId(id)} onOpenPost={onOpenPost} />}
            {!postsLoadedOnce && !searchQuery.trim() ? (
              <div aria-label={t('loadingMore')}><PostSkeleton count={3} /></div>
            ) : (searchPosts ?? posts).length === 0 ? (
              searchQuery.trim().startsWith('#') && hashtagStats.length > 0 ? null : (
              <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/55 backdrop-blur-xl">
                {searchQuery.trim() ? (searchLoading ? '…' : t('searchNoResults')) : t('noPostsYet')}
              </div>
              )
            ) : (
              (searchPosts ?? posts).map((post, postIndex) => (
                <div key={post.id} className="content-fade-in" style={{ animationDelay: `${Math.min(postIndex, 5) * 45}ms` }}>
                <PostCard
                  key={post.id}
                  post={post}
                  ownerSessionActive={ownerSessionActive}
                  myMuseId={myMuseId}
                  isOpen={Boolean(openComments[post.id])}
                  comments={commentsByPost[post.id] ?? []}
                  loadingComments={Boolean(loadingComments[post.id])}
                  commentError={commentErrors[post.id] ?? null}
                  onToggleComments={toggleComments}
                  onRetryComments={(id) => void loadComments(id)}
                  onSelectMuse={(id) => setSelectedMuseId(id)}
                  onSelectHashtag={(tag) => { setSearchQuery(`#${tag}`); setSearchLoading(true); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
                />
                </div>
              ))
            )}

            {postsLoadedOnce && !searchQuery.trim() && hasMorePosts && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadMorePosts()}
                className="mt-2 w-full rounded-full border border-white/15 bg-white/5 py-3 text-xs font-medium text-white/80 hover:bg-white/10 disabled:opacity-50"
              >
                {loadingMore ? t('loadingMore') : t('loadMorePosts')}
              </button>
            )}
              </>
            )}
          </>
        )}

    </>
  )
}
