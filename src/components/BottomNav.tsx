import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, Coffee, HelpCircle, MessageCircle, User } from 'lucide-react'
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
        <div className="mx-auto grid max-w-md grid-cols-[1fr_auto_1fr] items-center px-1 pt-1.5">
          <div className="grid grid-cols-2">
          <button
            type="button"
            onClick={() => switchTab('feed')}
            aria-label={t('allTabFeed')}
            className={`flex min-h-16 items-center justify-center rounded-xl text-[10px] ${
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
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[10px] ${
              tab === 'chat' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <span className="relative">
              <MessageCircle size={29} strokeWidth={2.1} />
              {unreadChatCount > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-blue-500 px-1 text-[9px] font-bold leading-none text-white">
                  {unreadChatCount > 9 ? '9+' : unreadChatCount}
                </span>
              )}
            </span>
          </button>
          </div>
          <button
            type="button"
            onClick={() => switchTab('profile')}
            aria-label={t('allTabProfile')}
            className={`relative flex min-h-16 w-16 items-center justify-center justify-self-center rounded-xl text-[10px] ${
              tab === 'profile' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <span className="relative -translate-y-4">
              <span className={`grid h-14 w-14 place-items-center overflow-hidden rounded-full border-2 bg-[#141826] shadow-[0_10px_24px_rgba(0,0,0,.55)] ring-4 ring-[#05070d] ${
                tab === 'profile' ? 'border-violet-300' : 'border-white/25'
              }`}>
                {ownerSession?.muse?.avatarUrl ? (
                  <img
                    src={ownerSession.muse.avatarUrl}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <User size={26} />
                )}
              </span>
              {incomingFriendCount > 0 && (
                <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-fuchsia-500 px-1 text-[9px] font-bold leading-none text-white">
                  {incomingFriendCount > 9 ? '9+' : incomingFriendCount}
                </span>
              )}
            </span>
          </button>
          <div className="grid grid-cols-3">
          <button
            type="button"
            onClick={() => switchTab('notifications')}
            aria-label={t('allTabNotifications')}
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[10px] ${
              tab === 'notifications' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <span className="relative">
              <Bell size={29} strokeWidth={2.1} />
              {notificationUnread > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[9px] font-bold leading-none text-white">
                  {notificationUnread > 9 ? '9+' : notificationUnread}
                </span>
              )}
            </span>
          </button>
          <button
            type="button"
            onClick={() => switchTab('ask')}
            aria-label={t('allTabAsk')}
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[10px] ${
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
            className={`relative flex min-h-16 items-center justify-center rounded-xl text-[10px] ${
              tab === 'kofi' ? 'text-violet-300' : 'text-white/50'
            }`}
          >
            <Coffee size={29} strokeWidth={2.1} aria-hidden="true" />
          </button>
          </div>
        </div>
      </nav>

  )
}
