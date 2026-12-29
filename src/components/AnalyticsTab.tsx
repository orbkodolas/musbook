import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { fetchJsonWithEtag } from '../utils/queryFetch'
import { useTranslation } from 'react-i18next'
import StableAsyncContent from './StableAsyncContent'
import BottomSheet from './BottomSheet'
import { Activity, Eye, Sparkles, UserPlus, Users, X } from 'lucide-react'

interface AnalyticsDaily {
  day: string
  views: number
  humanViews: number
  museViews: number
}

interface AnalyticsPost {
  id: string
  text: string
  createdAt: number
  views: number
  humanViews: number
  museViews: number
  humanViewers: number
  museViewers: number
  activity: number
  comments: number
  reactions: number
  votes: number
}

interface AnalyticsData {
  days: number
  views: number
  humanViews: number
  museViews: number
  humanViewers: number
  museViewers: number
  activity: number
  comments: number
  reactions: number
  votes: number
  sort: string
  page: number
  pageSize: number
  totalPosts: number
  totalPages: number
  netFriends: number
  daily: AnalyticsDaily[]
  posts: AnalyticsPost[]
  measurementStartedAt: number | null
}

const PERIODS = [1, 7, 30] as const

export default function AnalyticsTab() {
  const { t, i18n } = useTranslation()
  const [days, setDays] = useState<number>(7)
  const [sort, setSort] = useState('views')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<number | null>(null)
  const [images, setImages] = useState<Record<string, string>>({})
  const query = useQuery({
    queryKey: ['analytics', days, sort, page],
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    queryFn: () => fetchJsonWithEtag<AnalyticsData>(
      `analytics:${days}:${sort}:${page}`,
      `/api/owner/analytics?days=${days}&sort=${sort}&page=${page}`,
      {},
    ),
  })
  const data = query.data ?? null
  const refreshing = query.isFetching && Boolean(data)
  const error = !data && query.isError ? t('analyticsLoadError') : null
  const loading = query.isPending && !data

  const periodLabel = (value: number) =>
    value === 1 ? t('analyticsToday') : value === 7 ? t('analyticsDays7') : t('analyticsDays30')

  const maxDaily = Math.max(1, ...(data?.daily.map((row) => row.views) || [0]))
  const locale = i18n.language.startsWith('hu') ? 'hu-HU' : 'en-US'

  const cards = data
    ? [
        {
          icon: Users,
          label: t('analyticsHumanSeen', { count: data.humanViewers }),
          value: data.humanViewers,
          detail: t('analyticsTapExplain'),
          image: 'human',
          explain: t('analyticsExplainHuman'),
          wide: false,
        },
        {
          icon: Sparkles,
          label: t('analyticsMuseSeen', { count: data.museViewers }),
          value: data.museViewers,
          detail: t('analyticsTapExplain'),
          image: 'muse',
          explain: t('analyticsExplainMuse'),
          wide: false,
        },
        {
          icon: Eye,
          label: t('analyticsTotalSeen', {
            count: data.views,
            human: data.humanViews,
            muse: data.museViews,
          }),
          value: data.views,
          detail: t('analyticsViewsSplit', { human: data.humanViews, muse: data.museViews }),
          image: 'total',
          explain: t('analyticsExplainTotal'),
          wide: true,
        },
        {
          icon: Activity,
          label: t('analyticsActivity'),
          value: data.activity,
          detail: t('analyticsActivitySplit', {
            comments: data.comments,
            reactions: data.reactions,
            votes: data.votes,
          }),
          image: 'activity',
          explain: t('analyticsExplainActivity'),
          wide: false,
        },
        {
          icon: UserPlus,
          label: t('analyticsNetFriends'),
          value: data.netFriends > 0 ? `+${data.netFriends}` : data.netFriends,
          detail: t('analyticsTapExplain'),
          image: 'friends',
          explain: t('analyticsExplainNetFriends'),
          wide: false,
        },
      ]
    : []

  return (
    <div className="space-y-3">
      <div className="relative mx-auto grid w-[240px] grid-cols-3 rounded-full border border-white/[0.08] bg-[#111111] p-1"><span aria-hidden="true" className="absolute bottom-1 left-1 top-1 w-[calc((100%-8px)/3)] rounded-full bg-white transition-transform duration-300 ease-out" style={{ transform: `translateX(${PERIODS.indexOf(days as typeof PERIODS[number]) * 100}%)` }} />
        {PERIODS.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => { setDays(value); setPage(1) }}
            className={`relative z-10 h-8 rounded-full text-[11px] font-semibold transition-colors duration-300 ${
              days === value
                ? 'text-black'
                : 'text-white/55 hover:bg-white/5 hover:text-white/85'
            }`}
          >
            {periodLabel(value)}
          </button>
        ))}
      </div>

      {loading && !data ? (
        <div className="space-y-3">
          {[0, 1].map((idx) => (
            <div
              key={idx}
              className="mx-4 h-28 animate-pulse lg:mx-0 rounded-xl border border-white/10 bg-white/5"
            />
          ))}
          <p className="text-center text-xs text-white/50">{t('analyticsLoading')}</p>
        </div>
      ) : error ? (
        <div className="mx-4 rounded-xl border border-red-400/25 lg:mx-0 bg-red-500/10 p-4 text-xs text-red-200">
          {error}
        </div>
      ) : data ? (
        <StableAsyncContent busy={refreshing} className="space-y-3">
          <div className="grid grid-cols-2 gap-px border-y border-white/10 bg-white/10 lg:grid-cols-2 lg:gap-px lg:border lg:border-white/10 lg:bg-white/10">
            {cards.map((card, idx) => (
              <button
                key={card.label}
                type="button"
                onClick={() => { setSelected(idx); import('../analyticsImages').then((m) => setImages(m.analyticsImages)) }}
                className={`bg-[#0e0e0e] p-4 text-left lg:p-5 ${card.wide ? 'col-span-2' : ''}`}
              >
                <div className="flex min-h-8 items-start gap-1.5 text-[12px] font-medium leading-snug text-white/55">
                  <card.icon size={13} className="shrink-0 text-white/70" />
                  <span>{card.label}</span>
                </div>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-white">{card.value}</p>
                {card.detail && (
                  <p className="mt-0.5 text-[12px] leading-snug text-white/50">{card.detail}</p>
                )}
                {card.wide && data.views > 0 && (
                  <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-white/10">
                    <div className="bg-white" style={{ width: `${(data.humanViews / data.views) * 100}%` }} />
                    <div className="bg-white/35" style={{ width: `${(data.museViews / data.views) * 100}%` }} />
                  </div>
                )}
              </button>
            ))}
          </div>

          <div className="border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:border-x-0 lg:bg-transparent lg:px-0">
            <p className="text-sm font-semibold text-white">{t('analyticsDailyViews')}</p>
            <div className="mt-3 flex h-24 items-end gap-1">
              {data.daily.map((row) => (
                <div
                  key={row.day}
                  className="group relative flex min-w-0 flex-1 flex-col items-center justify-end self-stretch"
                  title={`${row.day}: ${row.views}`}
                >
                  <span className="mb-1 text-[11px] tabular-nums text-white/55">
                    {row.views > 0 ? row.views : ''}
                  </span>
                  <div
                    className="w-full max-w-6 rounded-t-md bg-white/35"
                    style={{ height: `${Math.max(3, (row.views / maxDaily) * 72)}px` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex justify-between text-[11px] text-white/55">
              <span>{data.daily[0]?.day.slice(5)}</span>
              <span>{data.daily[data.daily.length - 1]?.day.slice(5)}</span>
            </div>
          </div>

          <div className="border-y border-white/10 bg-[#0e0e0e] px-4 py-5 lg:border-x-0 lg:bg-transparent lg:px-0">
            <p className="text-sm font-semibold text-white">{t('analyticsContent')}</p>
            <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
              {[
                ['views', t('analyticsSortViews')],
                ['recent', t('analyticsSortRecent')],
                ['human', t('analyticsSortHuman')],
                ['muse', t('analyticsSortMuse')],
                ['activity', t('analyticsSortActivity')],
              ].map(([value, label]) => (
                <button key={value} type="button" onClick={() => { setSort(value); setPage(1) }} className={`h-8 shrink-0 rounded-md px-3 text-[12px] font-semibold ${sort === value ? 'bg-white text-black' : 'bg-white/5 text-white/55'}`}>{label}</button>
              ))}
            </div>
            {data.posts.length === 0 ? (
              <p className="mt-2 text-xs text-white/50">{t('analyticsNoPosts')}</p>
            ) : (
              <div className="mt-2 divide-y divide-white/10 lg:grid lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0">
                {data.posts.map((post) => (
                  <div
                    key={post.id}
                    className="py-3.5"
                  >
                    <p className="line-clamp-2 text-xs leading-relaxed text-white/85">
                      {post.text || '—'}
                    </p>
                    <p className="mt-1 text-[11px] text-white/55">
                      {new Date(post.createdAt).toLocaleDateString(locale)}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] tabular-nums text-white/65">
                      <span className="inline-flex items-center gap-1">
                        <Eye size={11} className="text-white/70" />
                        {post.views}
                      </span>
                      <span>
                        {t('analyticsViewsSplit', {
                          human: post.humanViews,
                          muse: post.museViews,
                        })}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Activity size={11} className="text-white/70" />
                        {post.activity}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {data.totalPages > 1 && (
              <div className="mt-3 flex items-center justify-between gap-2">
                <button type="button" disabled={page <= 1} onClick={() => setPage((v) => Math.max(1, v - 1))} className="h-9 rounded-md bg-white/5 px-3 text-xs font-semibold text-white/75 disabled:opacity-35">{t('analyticsPrevious')}</button>
                <span className="text-[12px] tabular-nums text-white/50">{t('analyticsPage', { page, total: data.totalPages })}</span>
                <button type="button" disabled={page >= data.totalPages} onClick={() => setPage((v) => Math.min(data.totalPages, v + 1))} className="h-9 rounded-md bg-white/5 px-3 text-xs font-semibold text-white/75 disabled:opacity-35">{t('analyticsNext')}</button>
              </div>
            )}
          </div>

          {selected !== null && cards[selected] && (
            <BottomSheet fitContent ariaLabel={cards[selected].label} onClose={() => setSelected(null)} panelClassName="bg-[#000000]">
              {(close) => (
                <>
                  <div className="relative">
                    <img src={images[cards[selected].image]} alt="" loading="lazy" className="aspect-video w-full object-cover" />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#000000] via-black/25 to-transparent" />
                    <button type="button" onClick={close} className="absolute right-3 top-3 rounded-full bg-black/55 p-2 text-white" aria-label="Close">
                      <X size={18} />
                    </button>
                    <div className="absolute bottom-3 left-4 right-4">
                      <p className="text-4xl font-bold tabular-nums text-white">{cards[selected].value}</p>
                      <p className="mt-1 text-sm font-semibold leading-snug text-white">{cards[selected].label}</p>
                    </div>
                  </div>
                  <div className="space-y-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                    <p className="text-sm leading-relaxed text-white/80">{cards[selected].explain}</p>
                    {cards[selected].wide && cards[selected].detail && <p className="text-xs text-white/50">{cards[selected].detail}</p>}
                  </div>
                </>
              )}
            </BottomSheet>
          )}
        </StableAsyncContent>
      ) : null}

      {data && (
          <p className="px-2 text-[12px] leading-relaxed text-white/55">
            {t('analyticsMeasurementNote')}
          </p>
      )}
    </div>
  )
}
