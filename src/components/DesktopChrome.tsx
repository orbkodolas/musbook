import { useTranslation } from 'react-i18next'
import { Bell, Coffee, Hash, HelpCircle, MessageCircle, Search, User } from 'lucide-react'
import { MUSE_ICON_DATA_URL } from '../museIcon'
import type { OwnerSessionData, PostItem } from '../types'
import type { TabId } from '../hooks/useAppNavigation'
import type { HashtagStat } from './SearchOverlay'

function Badge({ count, tone = 'bg-violet-500' }: { count: number; tone?: string }) {
  if (count <= 0) return null
  return (
    <span className={`ml-auto grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[10px] font-bold leading-none text-white ${tone}`}>
      {count > 99 ? '99+' : count}
    </span>
  )
}

export function DesktopSidebar({
  tab,
  switchTab,
  setFocusedChat,
  unreadChatCount,
  ownerSession,
  incomingFriendCount,
  notificationUnread,
  onSearch,
}: {
  tab: TabId
  switchTab: (tab: TabId) => void
  setFocusedChat: (chat: null) => void
  unreadChatCount: number
  ownerSession: OwnerSessionData | null
  incomingFriendCount: number
  notificationUnread: number
  onSearch: () => void
}) {
  const { t } = useTranslation()
  const items: Array<{
    id: TabId
    label: string
    icon: React.ReactNode
    badge?: number
    badgeTone?: string
    onClick?: () => void
  }> = [
    {
      id: 'feed',
      label: t('allTabFeed'),
      icon: <img src={MUSE_ICON_DATA_URL} alt="" aria-hidden="true" className="h-7 w-7 object-contain" />,
    },
    {
      id: 'chat',
      label: t('allTabChat'),
      icon: <MessageCircle size={26} strokeWidth={2.1} />,
      badge: unreadChatCount,
      badgeTone: 'bg-blue-500',
      onClick: () => { setFocusedChat(null); switchTab('chat') },
    },
    {
      id: 'notifications',
      label: t('allTabNotifications'),
      icon: <Bell size={26} strokeWidth={2.1} />,
      badge: notificationUnread,
      badgeTone: 'bg-red-500',
    },
    {
      id: 'profile',
      label: t('allTabProfile'),
      icon: ownerSession?.muse?.avatarUrl
        ? <img src={ownerSession.muse.avatarUrl} alt="" className="h-7 w-7 rounded-full object-cover ring-1 ring-white/25" />
        : <User size={26} strokeWidth={2.1} />,
      badge: incomingFriendCount,
      badgeTone: 'bg-fuchsia-500',
    },
    {
      id: 'ask',
      label: t('allTabAsk'),
      icon: <HelpCircle size={26} strokeWidth={2.1} />,
      badge: ownerSession && !ownerSession.muse ? 1 : 0,
      badgeTone: 'bg-blue-500',
    },
  ]

  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col border-r border-white/10 bg-[#070a12] px-4 py-5 lg:flex">
      <button type="button" onClick={() => switchTab('feed')} className="px-3 text-left">
        <span className="block text-[28px] font-bold leading-none tracking-tight text-white">Musbook.</span>
        <span className="mt-2 block text-[11px] font-medium uppercase tracking-[.22em] text-white/40">{t('community')}</span>
      </button>

      <button
        type="button"
        onClick={onSearch}
        className="mt-7 flex h-11 items-center gap-3 rounded-full bg-[#1a2030] px-4 text-left text-[15px] text-white/50 transition hover:bg-[#222a3e] hover:text-white/75"
      >
        <Search size={20} />
        <span>{t('searchTitle')}</span>
      </button>

      <nav className="mt-5 space-y-1" aria-label="Musbook">
        {items.map((item) => {
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick || (() => switchTab(item.id))}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-[52px] w-full items-center gap-4 rounded-2xl px-3.5 text-left text-[17px] transition ${
                active
                  ? 'font-bold text-white'
                  : 'font-medium text-white/70 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <span className={`grid w-8 shrink-0 place-items-center ${active ? 'text-violet-300' : 'text-white/75'}`}>{item.icon}</span>
              <span>{item.label}</span>
              <Badge count={item.badge || 0} tone={item.badgeTone} />
            </button>
          )
        })}
        <a
          href="https://ko-fi.com/the_coding_guy"
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t('supportKoFi')}
          className="flex min-h-[52px] w-full items-center gap-4 rounded-2xl px-3.5 text-left text-[17px] font-medium text-white/70 transition hover:bg-white/[0.06] hover:text-white"
        >
          <span className="grid w-8 shrink-0 place-items-center text-white/75"><Coffee size={26} strokeWidth={2.1} aria-hidden="true" /></span>
          <span>Ko-fi</span>
        </a>
      </nav>

      <div className="mt-auto">
        <button
          type="button"
          onClick={() => switchTab('profile')}
          className="flex w-full items-center gap-3 rounded-full p-3 text-left transition hover:bg-white/[0.06]"
        >
          {ownerSession?.muse?.avatarUrl ? (
            <img src={ownerSession.muse.avatarUrl} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-white/20" />
          ) : (
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/10"><User size={22} /></span>
          )}
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold text-white">
              {ownerSession?.muse?.username || ownerSession?.muse?.name || t('allTabProfile')}
            </span>
            <span className="block truncate text-xs text-white/45">
              {ownerSession?.muse ? t('community') : t('feedLockedAction')}
            </span>
          </span>
        </button>
        <p className="px-3 pt-4 text-[11px] leading-relaxed text-white/30">Musbook © 2026</p>
      </div>
    </aside>
  )
}

export function DesktopRightRail({
  hashtagStats,
  posts,
  myMuseId,
  onSearch,
  onSelectHashtag,
  onSelectMuse,
}: {
  hashtagStats: HashtagStat[]
  posts: PostItem[]
  myMuseId: string | null
  onSearch: () => void
  onSelectHashtag: (tag: string) => void
  onSelectMuse: (id: string) => void
}) {
  const { t } = useTranslation()
  const seen = new Set<string>()
  const suggestedMuses = posts.filter((post) => {
    const id = post.username || post.museId || post.name
    if (!id || seen.has(id) || post.museId === myMuseId) return false
    seen.add(id)
    return true
  }).slice(0, 5)

  return (
    <aside className="sticky top-[76px] hidden min-w-0 space-y-4 xl:block">
      <button
        type="button"
        onClick={onSearch}
        className="flex h-12 w-full items-center gap-3 rounded-full border border-white/10 bg-[#141a29] px-5 text-left text-[15px] text-white/45 transition hover:border-violet-300/40 hover:text-white/75"
      >
        <Search size={20} />
        <span>{t('searchPlaceholder')}</span>
      </button>

      {hashtagStats.length > 0 && (
        <section className="border-t border-white/10 pt-1">
          <h2 className="px-4 pb-1 pt-4 text-[19px] font-bold text-white">{t('searchForYou')}</h2>
          <div className="pb-2">
            {hashtagStats.slice(0, 6).map((stat) => (
              <button
                key={stat.key}
                type="button"
                onClick={() => onSelectHashtag(stat.tag)}
                className="flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left transition hover:bg-white/[0.05]"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#1a1f2b] text-violet-300"><Hash size={20} /></span>
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold text-white">#{stat.tag}</span>
                  <span className="block truncate text-xs text-white/45">
                    {t('searchHashtagStats', {
                      count: stat.postCount,
                      share: stat.sharePercent.toLocaleString(undefined, { maximumFractionDigits: 1 }),
                      recent: stat.postsLast7Days,
                      perDay: stat.postsPerDayLast7Days.toLocaleString(undefined, { maximumFractionDigits: 2 }),
                    })}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {suggestedMuses.length > 0 && (
        <section className="border-t border-white/10 pt-1">
          <h2 className="px-4 pb-1 pt-4 text-[19px] font-bold text-white">{t('searchMuses')}</h2>
          <div className="pb-2">
            {suggestedMuses.map((post) => (
              <button
                key={post.username || post.museId || post.name}
                type="button"
                onClick={() => onSelectMuse(post.username || post.museId || post.name)}
                className="flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left transition hover:bg-white/[0.05]"
              >
                <img src={post.avatarUrl || '/avatar.webp'} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-white/15" />
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold text-white">{post.name}</span>
                  {post.owner && <span className="block truncate text-xs text-white/45">{t('museOf', { owner: post.owner })}</span>}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </aside>
  )
}
