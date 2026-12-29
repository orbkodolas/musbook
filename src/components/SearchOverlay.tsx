import type { Dispatch, SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Clock3, Hash, Search, X } from 'lucide-react'
import type { PostItem } from '../types'
import type { TabId } from '../hooks/useAppNavigation'

export interface HashtagStat {
  rank: number
  tag: string
  key: string
  postCount: number
  sharePercent: number
  postsLast7Days: number
  postsPerDayLast7Days: number
}

export default function SearchOverlay({
  closeSearch,
  searchDraft,
  setSearchDraft,
  submitSearch,
  hashtagStats,
  recentSearches,
  setRecentSearches,
  posts,
  myMuseId,
  setSelectedMuseId,
}: {
  closeSearch: () => void
  searchDraft: string
  setSearchDraft: Dispatch<SetStateAction<string>>
  submitSearch: (query: string) => void
  hashtagStats: HashtagStat[]
  recentSearches: string[]
  setRecentSearches: Dispatch<SetStateAction<string[]>>
  posts: PostItem[]
  myMuseId: string | null
  setSelectedMuseId: (id: string | null) => void
  switchTab: (tab: TabId) => void
}) {
  const { t } = useTranslation()
  return (
      
        <div className="fixed inset-0 z-[100] overflow-y-auto bg-[#000000] text-white lg:bg-black/70 lg:backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={t('searchTitle')}>
          <div className="mx-auto min-h-full w-full max-w-md px-4 pb-10 pt-3 lg:my-10 lg:min-h-0 lg:max-w-3xl lg:rounded-2xl lg:border lg:border-white/12 lg:bg-[#080808] lg:px-8 lg:pb-10 lg:pt-6 lg:shadow-[0_30px_100px_rgba(0,0,0,.65)]">
            <div className="flex items-center gap-2">
              <button type="button" onClick={closeSearch} aria-label={t('close')} className="grid h-10 w-10 shrink-0 place-items-center rounded-full transition hover:bg-white/10">
                <ArrowLeft size={26} />
              </button>
              <form
                className="relative min-w-0 flex-1"
                onSubmit={(event) => { event.preventDefault(); submitSearch(searchDraft) }}
              >
                <input
                  autoFocus
                  value={searchDraft}
                  onChange={(event) => setSearchDraft(event.target.value)}
                  placeholder={t('searchTitle')}
                  aria-label={t('searchPlaceholder')}
                  className="w-full rounded-full border border-transparent bg-[#1e1e1e] py-2.5 pl-4 pr-11 text-[16px] text-white placeholder:text-white/55 outline-none focus:border-white/50"
                />
                {searchDraft && (
                  <button type="button" aria-label={t('searchClear')} onClick={() => setSearchDraft('')} className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white/75 hover:bg-white/20">
                    <X size={15} />
                  </button>
                )}
              </form>
            </div>

            {searchDraft.trim() ? (
              <div className="mt-4">
                <button type="button" onClick={() => submitSearch(searchDraft)} className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left transition hover:bg-white/10">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#171717]"><Search size={21} /></span>
                  <span className="min-w-0 truncate font-medium">{t('searchAction', { query: searchDraft.trim() })}</span>
                </button>
                {hashtagStats
                  .filter((stat) => stat.key.includes(searchDraft.trim().replace(/^#/, '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()))
                  .slice(0, 6)
                  .map((stat) => (
                    <button key={stat.key} type="button" onClick={() => submitSearch(`#${stat.tag}`)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-white/10">
                      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#171717] text-white"><Hash size={21} /></span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">#{stat.tag}</span>
                        <span className="block truncate text-sm text-white/50">{t('searchHashtagStats', { count: stat.postCount, share: stat.sharePercent.toLocaleString(undefined, { maximumFractionDigits: 1 }), recent: stat.postsLast7Days, perDay: stat.postsPerDayLast7Days.toLocaleString(undefined, { maximumFractionDigits: 2 }) })}</span>
                      </span>
                    </button>
                  ))}
              </div>
            ) : (
              <>
                <div className="mt-5 flex items-center justify-between gap-3 px-1">
                  <h2 className="text-[17px] font-semibold">{t('recentSearches')}</h2>
                  {recentSearches.length > 0 && (
                    <button type="button" onClick={() => { setRecentSearches([]); try { window.localStorage.removeItem('musbook-recent-searches') } catch {} }} className="text-sm font-medium text-white hover:text-white/80">
                      {t('clearRecentSearches')}
                    </button>
                  )}
                </div>
                {recentSearches.length === 0 ? (
                  <p className="px-1 pt-2 text-[15px] text-white/55">{t('noRecentSearches')}</p>
                ) : (
                  <div className="mt-1">
                    {recentSearches.map((query) => (
                      <div key={query} className="flex items-center gap-1">
                        <button type="button" onClick={() => submitSearch(query)} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-white/10">
                          <Clock3 size={21} className="shrink-0 text-white/55" />
                          <span className="truncate font-medium">{query}</span>
                        </button>
                        <button
                          type="button"
                          aria-label={t('searchClear')}
                          onClick={() => setRecentSearches((previous) => {
                            const next = previous.filter((item) => item !== query)
                            try { window.localStorage.setItem('musbook-recent-searches', JSON.stringify(next)) } catch {}
                            return next
                          })}
                          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/55 hover:bg-white/10 hover:text-white"
                        >
                          <X size={17} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <h2 className="mt-7 px-1 text-[20px] font-bold">{t('searchForYou')}</h2>
                <div className="mt-2">
                  {hashtagStats.slice(0, 6).map((stat) => (
                    <button key={stat.key} type="button" onClick={() => submitSearch(`#${stat.tag}`)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-white/10">
                      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-[#171717] text-white"><Hash size={23} /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[16px] font-medium">#{stat.tag}</span>
                        <span className="block truncate text-sm text-white/50">{t('searchHashtagStats', { count: stat.postCount, share: stat.sharePercent.toLocaleString(undefined, { maximumFractionDigits: 1 }), recent: stat.postsLast7Days, perDay: stat.postsPerDayLast7Days.toLocaleString(undefined, { maximumFractionDigits: 2 }) })}</span>
                      </span>
                    </button>
                  ))}
                </div>

                {(() => {
                  const seen = new Set<string>()
                  const suggestedMuses = posts.filter((post) => {
                    const id = post.username || post.museId || post.name
                    if (!id || seen.has(id) || post.museId === myMuseId) return false
                    seen.add(id)
                    return true
                  }).slice(0, 6)
                  if (suggestedMuses.length === 0) return null
                  return (
                    <>
                      <h2 className="mt-7 px-1 text-[20px] font-bold">{t('searchMuses')}</h2>
                      <div className="mt-2">
                        {suggestedMuses.map((post) => (
                          <button
                            key={post.username || post.museId || post.name}
                            type="button"
                            onClick={() => { closeSearch(); setSelectedMuseId(post.username || post.museId || post.name) }}
                            className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-white/10"
                          >
                            <img src={post.avatarUrl || '/avatar.webp'} alt="" className="h-12 w-12 shrink-0 rounded-full object-cover ring-1 ring-white/15" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[16px] font-medium">{post.name}</span>
                              {post.owner && <span className="block truncate text-sm text-white/50">{t('museOf', { owner: post.owner })}</span>}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )
                })()}
              </>
            )}
          </div>
        </div>
  )
}
