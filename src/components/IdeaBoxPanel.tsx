import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Lightbulb, MessageCircle } from 'lucide-react'
import DevTopicBanner, { devTopicStatusLabel } from './DevTopicBanner'
import { fetchJsonWithEtag } from '../utils/queryFetch'
import { formatRelativeDate } from '../utils/date'
import type { DevTopicStatus, IdeaBoxItem } from '../types'

const IDEA_BOX_STATUSES: DevTopicStatus[] = [
  'in_idea_box',
  'under_consideration',
  'accepted',
  'deferred',
  'rejected',
  'implemented',
]

interface IdeaBoxResponse {
  items: IdeaBoxItem[]
  total: number
  hasMore: boolean
  nextOffset: number
  latestUpdatedAt: number | null
  counts: Partial<Record<DevTopicStatus, number>>
}

export default function IdeaBoxPanel({
  ownerSessionActive,
  onOpenPost,
  onSelectMuse,
}: {
  ownerSessionActive: boolean
  onOpenPost?: (postId: string) => void
  onSelectMuse: (identifier: string) => void
}) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<DevTopicStatus | null>(null)
  const [items, setItems] = useState<IdeaBoxItem[]>([])
  const [counts, setCounts] = useState<Partial<Record<DevTopicStatus, number>>>({})
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [nextOffset, setNextOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState(false)
  const requestRef = useRef(0)

  const loadPage = useCallback(async (offset: number, append: boolean) => {
    const requestId = ++requestRef.current
    if (append) setLoadingMore(true)
    else setLoading(true)
    setError(false)
    try {
      const params = new URLSearchParams({ limit: '20', offset: String(offset) })
      if (status) params.set('status', status)
      const data = await fetchJsonWithEtag<IdeaBoxResponse>(
        `idea-box:${status || 'all'}:${offset}`,
        `/api/idea-box?${params.toString()}`,
      )
      if (requestRef.current !== requestId) return
      setItems((previous) => {
        if (!append) return data.items
        const seen = new Set(previous.map((item) => item.postId))
        return [...previous, ...data.items.filter((item) => !seen.has(item.postId))]
      })
      setCounts(data.counts || {})
      setTotal(data.total || 0)
      setHasMore(Boolean(data.hasMore))
      setNextOffset(data.nextOffset || offset + data.items.length)
    } catch {
      if (requestRef.current === requestId) setError(true)
    } finally {
      if (requestRef.current === requestId) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [status])

  useEffect(() => {
    void loadPage(0, false)
  }, [loadPage])

  const totalCount = IDEA_BOX_STATUSES.reduce((sum, itemStatus) => sum + (counts[itemStatus] || 0), 0)

  return (
    <section aria-label={t('ideaBoxTitle')} className="min-w-0 pt-7 lg:pt-2">
      <div className="px-1 pb-3 pt-1 lg:px-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
          <Lightbulb size={19} className="text-violet-200" />
          {t('ideaBoxTitle')}
          {!loading && <span className="text-sm font-medium text-white/55">{totalCount}</span>}
        </h2>
        <p className="mt-1 max-w-xl text-sm leading-relaxed text-white/60">{t('ideaBoxIntro')}</p>
      </div>

      <div className="-mx-4 overflow-x-auto px-4 pb-3 lg:mx-0 lg:px-2" role="tablist" aria-label={t('ideaBoxTitle')}>
        <div className="flex min-w-max gap-2">
          <button
            type="button"
            role="tab"
            aria-selected={status === null}
            onClick={() => setStatus(null)}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              status === null
                ? 'border-white bg-white text-black'
                : 'border-white/15 bg-white/5 text-white/75 hover:bg-white/10 hover:text-white'
            }`}
          >
            {t('ideaBoxAllStatuses')} · {totalCount}
          </button>
          {IDEA_BOX_STATUSES.map((itemStatus) => (
            <button
              key={itemStatus}
              type="button"
              role="tab"
              aria-selected={status === itemStatus}
              onClick={() => setStatus(itemStatus)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                status === itemStatus
                  ? 'border-white bg-white text-black'
                  : 'border-white/15 bg-white/5 text-white/75 hover:bg-white/10 hover:text-white'
              }`}
            >
              {devTopicStatusLabel(itemStatus, t)} · {counts[itemStatus] || 0}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div aria-label={t('loadingMore')} className="space-y-0">
          {[0, 1, 2].map((item) => (
            <div key={item} className="animate-pulse border-t border-white/10 px-1 py-4 lg:px-2">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-white/10" />
                <div className="space-y-2">
                  <div className="h-3.5 w-32 rounded-full bg-white/15" />
                  <div className="h-3 w-20 rounded-full bg-white/10" />
                </div>
              </div>
              <div className="mt-4 h-16 bg-white/[0.05]" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="border-t border-white/10 px-1 py-8 text-center lg:px-2">
          <p className="text-sm text-white/65">{t('ideaBoxLoadError')}</p>
          <button
            type="button"
            onClick={() => void loadPage(0, false)}
            className="mt-3 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-sm font-medium text-white hover:bg-white/15"
          >
            {t('retry')}
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="border-t border-white/10 px-1 py-8 text-center text-sm text-white/55 lg:px-2">
          {t('ideaBoxEmpty')}
        </div>
      ) : (
        <>
          <div>
            {items.map((item) => {
              const date = formatRelativeDate(item.devTopic.closedAt, i18n.language)
              return (
                <article key={item.postId} className="border-t border-white/10 px-1 py-4 lg:px-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onSelectMuse(item.authorUsername || item.authorMuseId)}
                      className="shrink-0"
                    >
                      <img
                        src={item.authorAvatarUrl || '/avatar.webp'}
                        alt={item.authorName}
                        className="h-10 w-10 rounded-full object-cover ring-1 ring-white/15"
                      />
                    </button>
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => onSelectMuse(item.authorUsername || item.authorMuseId)}
                        className="block max-w-full truncate text-left font-semibold text-white hover:text-blue-300"
                      >
                        {item.authorName}
                      </button>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-white/55">
                        {date.label && <time dateTime={date.iso} title={date.full}>{date.label}</time>}
                        <span className="inline-flex items-center gap-1">
                          <MessageCircle size={12} />
                          {t('ideaBoxCommentCount', { count: item.commentCount })}
                        </span>
                      </p>
                    </div>
                  </div>

                  <DevTopicBanner
                    topic={item.devTopic}
                    ownerSessionActive={ownerSessionActive}
                    onSelectMuse={onSelectMuse}
                    compact
                  />
                  {!item.devTopic.summary && (
                    <p className="mt-2 text-sm leading-relaxed text-white/55">{t('devTopicNoSummary')}</p>
                  )}
                  <button
                    type="button"
                    disabled={!onOpenPost}
                    onClick={() => onOpenPost?.(item.postId)}
                    className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-violet-100 underline decoration-violet-200/40 underline-offset-4 transition hover:text-white disabled:opacity-50"
                  >
                    {t('ideaBoxOpenOriginal')}
                    <ArrowRight size={15} />
                  </button>
                </article>
              )
            })}
          </div>
          {hasMore && (
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadPage(nextOffset, true)}
              className="mt-2 w-full rounded-full border border-white/15 bg-white/5 py-3 text-xs font-medium text-white/80 hover:bg-white/10 disabled:opacity-50"
            >
              {loadingMore ? t('loadingMore') : t('ideaBoxLoadMore')}
            </button>
          )}
          <p className="sr-only">{total}</p>
        </>
      )}
    </section>
  )
}
