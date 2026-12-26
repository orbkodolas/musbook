import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Coffee, Search } from 'lucide-react'
import type { FeedSort } from '../hooks/useFeedData'
import type { TabId } from '../hooks/useAppNavigation'

export default function AppHeader({
  topHeaderRef,
  tab,
  switchTab,
  feedSort,
  feedSortMenuOpen,
  setFeedSortMenuOpen,
  changeFeedSort,
  searchOpen,
  searchQuery,
  setSearchDraft,
  setSearchOpen,
}: {
  topHeaderRef: RefObject<HTMLElement | null>
  tab: TabId
  switchTab: (tab: TabId) => void
  feedSort: FeedSort
  feedSortMenuOpen: boolean
  setFeedSortMenuOpen: Dispatch<SetStateAction<boolean>>
  changeFeedSort: (sort: FeedSort) => void
  searchOpen: boolean
  searchQuery: string
  setSearchDraft: Dispatch<SetStateAction<string>>
  setSearchOpen: Dispatch<SetStateAction<boolean>>
}) {
  const { t } = useTranslation()
  return (
      <header ref={topHeaderRef} className="fixed inset-x-0 top-0 z-40 border-b border-white/10 bg-[#05070d] will-change-transform lg:left-[248px]">
        <div className="relative mx-auto flex h-14 max-w-md items-center gap-2 px-4 lg:max-w-none lg:px-8">
          <button
            type="button"
            onClick={() => switchTab('feed')}
            className="shrink-0 text-[21px] font-bold tracking-tight text-white lg:hidden"
          >
            Musbook.
          </button>
          <span className="hidden text-[19px] font-bold tracking-tight text-white lg:block">
            {tab === 'feed' ? t('allTabFeed') : tab === 'chat' ? t('allTabChat') : tab === 'profile' ? t('allTabProfile') : tab === 'notifications' ? t('allTabNotifications') : t('allTabAsk')}
          </span>

          {tab === 'feed' && (
            <>
              <div className="relative ml-auto">
                <button
                  type="button"
                  onClick={() => setFeedSortMenuOpen((open) => !open)}
                  aria-expanded={feedSortMenuOpen}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-2 text-[15px] font-semibold text-white transition hover:bg-white/10"
                >
                  {feedSort === 'personal' ? t('feedSortPersonal') : feedSort === 'priority' ? t('feedSortPriority') : t('feedSortRecent')}
                  <ChevronDown size={17} className={`transition-transform ${feedSortMenuOpen ? 'rotate-180' : ''}`} />
                </button>
                {feedSortMenuOpen && (
                  <div className="absolute right-0 top-[calc(100%+8px)] w-52 overflow-hidden rounded-2xl border border-white/10 bg-[#1a1f2b] p-1.5 shadow-[0_18px_50px_rgba(0,0,0,.55)]">
                    {([
                      ['personal', t('feedSortPersonal')],
                      ['priority', t('feedSortPriority')],
                      ['recent', t('feedSortRecent')],
                    ] as const).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => { setFeedSortMenuOpen(false); changeFeedSort(value) }}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm font-medium text-white transition hover:bg-white/10"
                      >
                        <span>{label}</span>
                        {feedSort === value && <Check size={17} className="text-violet-300" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label={t('searchPlaceholder')}
                aria-expanded={searchOpen || Boolean(searchQuery)}
                onClick={() => { setSearchDraft(searchQuery); setSearchOpen(true) }}
                className={`grid h-10 w-10 shrink-0 place-items-center rounded-full transition hover:bg-white/10 ${searchOpen || searchQuery ? 'text-violet-300' : 'text-white'}`}
              >
                <Search size={24} strokeWidth={2.1} />
              </button>
            </>
          )}
          <a
            href="https://ko-fi.com/the_coding_guy"
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('supportKoFi')}
            title={t('supportKoFi')}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-white/15 px-3 text-[13px] font-semibold text-white/85 transition hover:bg-white/10 hover:text-white lg:hidden ${tab === 'feed' ? '' : 'ml-auto'}`}
          >
            <Coffee size={16} strokeWidth={2.1} aria-hidden="true" />
            <span>Ko-fi</span>
          </a>
        </div>
      </header>

  )
}
