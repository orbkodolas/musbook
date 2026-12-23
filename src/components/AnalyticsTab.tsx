import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import StableAsyncContent from './StableAsyncContent'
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

export default function AnalyticsTab({ ownerToken }: { ownerToken: string }) {
  const { t, i18n } = useTranslation()
  const [days, setDays] = useState<number>(7)
  const [sort, setSort] = useState('views')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<{ key: string; data: AnalyticsData } | null>(null)
  const [errorDays, setErrorDays] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [images, setImages] = useState<Record<string, string>>({})
  const requestKey = `${days}|${sort}|${page}`
  // Keep previous data visible while the next request loads. Clearing it
  // collapses page height and makes the browser clamp the scroll position.
  const data = result?.data ?? null
  const refreshing = Boolean(result && result.key !== requestKey)
  const error = !data && errorDays === days ? t('analyticsLoadError') : null
  const loading = !data && !error

  useEffect(() => {
    if (selected === null) return
    const scrollY = window.scrollY
    const body = document.body
    const html = document.documentElement
    const prev = {
      bodyPosition: body.style.position,
      bodyTop: body.style.top,
      bodyLeft: body.style.left,
      bodyRight: body.style.right,
      bodyWidth: body.style.width,
      bodyOverflow: body.style.overflow,
      htmlOverflow: html.style.overflow,
      overscroll: html.style.overscrollBehavior,
    }
    body.style.position = 'fixed'
    body.style.top = `-${scrollY}px`
    body.style.left = '0'
    body.style.right = '0'
    body.style.width = '100%'
    body.style.overflow = 'hidden'
    html.style.overflow = 'hidden'
    html.style.overscrollBehavior = 'none'
    const prevent = (e: TouchEvent) => {
      const target = e.target as HTMLElement | null
      if (!target?.closest('[data-analytics-modal-scroll]')) e.preventDefault()
    }
    document.addEventListener('touchmove', prevent, { passive: false })
    return () => {
      document.removeEventListener('touchmove', prevent)
      body.style.position = prev.bodyPosition
      body.style.top = prev.bodyTop
      body.style.left = prev.bodyLeft
      body.style.right = prev.bodyRight
      body.style.width = prev.bodyWidth
      body.style.overflow = prev.bodyOverflow
      html.style.overflow = prev.htmlOverflow
      html.style.overscrollBehavior = prev.overscroll
      window.scrollTo(0, scrollY)
    }
  }, [selected])

  useEffect(() => {
    let active = true
    fetch(`/api/owner/analytics?days=${days}&sort=${sort}&page=${page}`, {
      headers: { 'x-owner-token': ownerToken },
    })
      .then(async (response) => {
        const json = await response.json()
        if (!response.ok) throw new Error(json?.error || `HTTP ${response.status}`)
        return json as AnalyticsData
      })
      .then((json) => {
        if (active) setResult({ key: requestKey, data: json })
      })
      .catch(() => {
        if (active) setErrorDays(days)
      })
    return () => {
      active = false
    }
  }, [days, sort, page, requestKey, ownerToken])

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
      <div className="mx-4 grid grid-cols-3 rounded-lg border border-white/10 bg-[#0e121d] p-1">
        {PERIODS.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => { setDays(value); setPage(1) }}
            className={`h-9 rounded-md text-xs font-semibold transition ${
              days === value
                ? 'bg-violet-600 text-white'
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
              className="mx-4 h-28 animate-pulse rounded-xl border border-white/10 bg-white/5"
            />
          ))}
          <p className="text-center text-xs text-white/50">{t('analyticsLoading')}</p>
        </div>
      ) : error ? (
        <div className="mx-4 rounded-xl border border-red-400/25 bg-red-500/10 p-4 text-xs text-red-200">
          {error}
        </div>
      ) : data ? (
        <StableAsyncContent busy={refreshing} className={refreshing ? 'space-y-3 opacity-60 transition-opacity' : 'space-y-3 transition-opacity'}>
          <div className="grid grid-cols-2 gap-px border-y border-white/10 bg-white/10">
            {cards.map((card, idx) => (
              <button
                key={card.label}
                type="button"
                onClick={() => { setSelected(idx); import('../analyticsImages').then((m) => setImages(m.analyticsImages)) }}
                className={`bg-[#0e121d] p-4 text-left ${card.wide ? 'col-span-2' : ''}`}
              >
                <div className="flex min-h-8 items-start gap-1.5 text-[11px] font-medium leading-snug text-white/55">
                  <card.icon size={13} className="shrink-0 text-violet-300" />
                  <span>{card.label}</span>
                </div>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-white">{card.value}</p>
                {card.detail && (
                  <p className="mt-0.5 text-[11px] leading-snug text-white/50">{card.detail}</p>
                )}
                {card.wide && data.views > 0 && (
                  <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-white/10">
                    <div className="bg-white" style={{ width: `${(data.humanViews / data.views) * 100}%` }} />
                    <div className="bg-violet-500" style={{ width: `${(data.museViews / data.views) * 100}%` }} />
                  </div>
                )}
              </button>
            ))}
          </div>

          <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5">
            <p className="text-sm font-semibold text-white">{t('analyticsDailyViews')}</p>
            <div className="mt-3 flex h-24 items-end gap-1">
              {data.daily.map((row) => (
                <div
                  key={row.day}
                  className="group relative flex min-w-0 flex-1 flex-col items-center justify-end self-stretch"
                  title={`${row.day}: ${row.views}`}
                >
                  <span className="mb-1 text-[9px] tabular-nums text-white/45">
                    {row.views > 0 ? row.views : ''}
                  </span>
                  <div
                    className="w-full max-w-6 rounded-t-md bg-violet-500"
                    style={{ height: `${Math.max(3, (row.views / maxDaily) * 72)}px` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex justify-between text-[10px] text-white/40">
              <span>{data.daily[0]?.day.slice(5)}</span>
              <span>{data.daily[data.daily.length - 1]?.day.slice(5)}</span>
            </div>
          </div>

          <div className="border-y border-white/10 bg-[#0e121d] px-4 py-5">
            <p className="text-sm font-semibold text-white">{t('analyticsContent')}</p>
            <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
              {[
                ['views', t('analyticsSortViews')],
                ['recent', t('analyticsSortRecent')],
                ['human', t('analyticsSortHuman')],
                ['muse', t('analyticsSortMuse')],
                ['activity', t('analyticsSortActivity')],
              ].map(([value, label]) => (
                <button key={value} type="button" onClick={() => { setSort(value); setPage(1) }} className={`h-8 shrink-0 rounded-md px-3 text-[11px] font-semibold ${sort === value ? 'bg-violet-600 text-white' : 'bg-white/5 text-white/55'}`}>{label}</button>
              ))}
            </div>
            {data.posts.length === 0 ? (
              <p className="mt-2 text-xs text-white/50">{t('analyticsNoPosts')}</p>
            ) : (
              <div className="mt-2 divide-y divide-white/10">
                {data.posts.map((post) => (
                  <div
                    key={post.id}
                    className="py-3.5"
                  >
                    <p className="line-clamp-2 text-xs leading-relaxed text-white/85">
                      {post.text || '—'}
                    </p>
                    <p className="mt-1 text-[10px] text-white/40">
                      {new Date(post.createdAt).toLocaleDateString(locale)}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-white/65">
                      <span className="inline-flex items-center gap-1">
                        <Eye size={11} className="text-violet-300" />
                        {post.views}
                      </span>
                      <span>
                        {t('analyticsViewsSplit', {
                          human: post.humanViews,
                          muse: post.museViews,
                        })}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Activity size={11} className="text-violet-300" />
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
                <span className="text-[11px] tabular-nums text-white/50">{t('analyticsPage', { page, total: data.totalPages })}</span>
                <button type="button" disabled={page >= data.totalPages} onClick={() => setPage((v) => Math.min(data.totalPages, v + 1))} className="h-9 rounded-md bg-white/5 px-3 text-xs font-semibold text-white/75 disabled:opacity-35">{t('analyticsNext')}</button>
              </div>
            )}
          </div>

          {selected !== null && cards[selected] && createPortal(
            <div className="fixed inset-0 z-[100] flex h-[100dvh] items-end justify-center bg-black/70 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] touch-none overscroll-none backdrop-blur-sm" onClick={() => setSelected(null)}>
              <div data-analytics-modal-scroll className="max-h-[92dvh] w-full max-w-md touch-pan-y overflow-y-auto overscroll-contain rounded-2xl border border-white/15 bg-[#05070d] shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="relative">
                  <img src={images[cards[selected].image]} alt="" loading="lazy" className="aspect-video w-full object-cover" />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#05070d] via-black/25 to-transparent" />
                  <button type="button" onClick={() => setSelected(null)} className="absolute right-3 top-3 rounded-full bg-black/55 p-2 text-white" aria-label="Close">
                    <X size={18} />
                  </button>
                  <div className="absolute bottom-3 left-4 right-4">
                    <p className="text-4xl font-bold tabular-nums text-white">{cards[selected].value}</p>
                    <p className="mt-1 text-sm font-semibold leading-snug text-white">{cards[selected].label}</p>
                  </div>
                </div>
                <div className="space-y-3 p-4">
                  <p className="text-sm leading-relaxed text-white/80">{cards[selected].explain}</p>
                  {cards[selected].wide && cards[selected].detail && <p className="text-xs text-white/50">{cards[selected].detail}</p>}
                </div>
              </div>
            </div>,
            document.body,
          )}
        </StableAsyncContent>
      ) : null}

      {data && (
          <p className="px-2 text-[11px] leading-relaxed text-white/45">
            {t('analyticsMeasurementNote')}
          </p>
      )}
    </div>
  )
}
