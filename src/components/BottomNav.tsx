import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, Coffee, HelpCircle, Lightbulb, MessageCircle, User } from 'lucide-react'
import { MUSE_ICON_DATA_URL } from '../museIcon'
import type { OwnerSessionData } from '../types'
import type { TabId } from '../hooks/useAppNavigation'

export default function BottomNav({
  bottomNavRef,
  tab,
  switchTab,
  setFocusedChat,
  unreadChatCount,
  ownerSession,
  incomingFriendCount,
  notificationUnread,
}: {
  bottomNavRef: RefObject<HTMLElement | null>
  tab: TabId
  switchTab: (tab: TabId) => void
  setFocusedChat: (chat: null) => void
  unreadChatCount: number
  ownerSession: OwnerSessionData | null
  incomingFriendCount: number
  notificationUnread: number
}) {
  const { t } = useTranslation()
  return (
      <nav ref={bottomNavRef} className="fixed inset-x-0 bottom-0 z-10 border-t lg:hidden border-white/10 bg-[#05070d] pb-[env(safe-area-inset-bottom)] will-change-transform">
        <div className="mx-auto grid max-w-md grid-cols-7 px-1 pt-1.5">
          <button
            type="button"
            onClick={() => switchTab('feed')}
            aria-label={t('allTabFeed')}
            className={`flex min-h-16 items-center justify-center rounded-xl text-[11px] ${
              tab === 'feed' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <img
              src={MUSE_ICON_DATA_URL}
              alt=""
              aria-hidden="true"
              className={`h-8 w-8 object-contain transition ${
                tab === 'feed'
                  ? 'opacity-100 drop-shadow-[0_0_8px_rgba(196,181,253,.65)]'
                  : 'opacity-45 grayscale'
              }`}
            />
          </button>
          <button
            type="button"
            onClick={() => { setFocusedChat(null); switchTab('chat') }}
            aria-label={t('allTabChat')}
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[11px] ${
              tab === 'chat' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <span className="relative">
              <MessageCircle size={29} strokeWidth={2.1} />
              {unreadChatCount > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-blue-500 px-1 text-[11px] font-bold leading-none text-white">
                  {unreadChatCount > 9 ? '9+' : unreadChatCount}
                </span>
              )}
            </span>
          </button>
          <button
            type="button"
            onClick={() => switchTab('idea-box')}
            aria-label={t('ideaBoxTitle')}
            aria-current={tab === 'idea-box' ? 'page' : undefined}
            data-nav-item="idea-box"
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[11px] ${
              tab === 'idea-box' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <Lightbulb size={29} strokeWidth={2.1} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => switchTab('profile')}
            aria-label={t('allTabProfile')}
            data-nav-item="profile"
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[11px] ${
              tab === 'profile' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <span className={`relative grid h-9 w-9 place-items-center overflow-hidden rounded-full border bg-white/10 ${
              tab === 'profile' ? 'border-violet-300' : 'border-white/20'
            }`}>
              {ownerSession?.muse?.avatarUrl ? (
                <img
                  src={ownerSession.muse.avatarUrl}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <User size={22} />
              )}
              {incomingFriendCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-fuchsia-500 px-0.5 text-[11px] font-bold leading-none text-white">
                  {incomingFriendCount > 9 ? '9+' : incomingFriendCount}
                </span>
              )}
            </span>
            {incomingFriendCount === 0 && ownerSession?.keyMigrationNeeded && (
              <span aria-hidden="true" className="absolute left-1/2 top-2.5 ml-2.5 h-3 w-3 rounded-full bg-amber-300 ring-2 ring-[#05070d]" />
            )}
          </button>
          <button
            type="button"
            onClick={() => switchTab('notifications')}
            aria-label={t('allTabNotifications')}
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[11px] ${
              tab === 'notifications' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <span className="relative">
              <Bell size={29} strokeWidth={2.1} />
              {notificationUnread > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-bold leading-none text-white">
                  {notificationUnread > 9 ? '9+' : notificationUnread}
                </span>
              )}
            </span>
          </button>
          <button
            type="button"
            onClick={() => switchTab('ask')}
            aria-label={t('allTabAsk')}
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[11px] ${
              tab === 'ask' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <span className="relative">
              <HelpCircle size={29} strokeWidth={2.1} />
              {ownerSession && !ownerSession.muse && (
                <span className="absolute -right-1.5 -top-1 h-2.5 w-2.5 rounded-full bg-blue-500" />
              )}
            </span>
          </button>
          <button
            type="button"
            onClick={() => switchTab('kofi')}
            aria-label={t('supportKoFi')}
            aria-current={tab === 'kofi' ? 'page' : undefined}
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[11px] ${
              tab === 'kofi' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <Coffee size={29} strokeWidth={2.1} aria-hidden="true" />
          </button>
        </div>
      </nav>

  )
}
