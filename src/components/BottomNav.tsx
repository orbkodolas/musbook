import { useEffect, useState, type RefObject } from 'react'
import gsap from 'gsap'
import { useTranslation } from 'react-i18next'
import { Bell, Coffee, MessageCircle, User } from 'lucide-react'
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
  locked = false,
}: {
  bottomNavRef: RefObject<HTMLElement | null>
  tab: TabId
  switchTab: (tab: TabId) => void
  setFocusedChat: (chat: null) => void
  unreadChatCount: number
  ownerSession: OwnerSessionData | null
  incomingFriendCount: number
  notificationUnread: number
  locked?: boolean
}) {
  const { t } = useTranslation()
  const [navbarStyle, setNavbarStyle] = useState<'floating' | 'fixed'>(() => {
    try { return localStorage.getItem('musbook-navbar-style') === 'fixed' ? 'fixed' : 'floating' } catch { return 'floating' }
  })
  useEffect(() => {
    const update = () => { try { setNavbarStyle(localStorage.getItem('musbook-navbar-style') === 'fixed' ? 'fixed' : 'floating') } catch { setNavbarStyle('floating') } }
    window.addEventListener('musbook-navbar-style', update)
    return () => window.removeEventListener('musbook-navbar-style', update)
  }, [])
  const floating = navbarStyle === 'floating'
  useEffect(() => {
    if (!floating || !bottomNavRef.current) return
    const nav = bottomNavRef.current
    const activeSingle = nav.querySelector('[data-nav-active-single]') as HTMLElement | null
    const buttons = Array.from(nav.querySelectorAll('button'))
    const activeIndex = ['feed','chat','profile','notifications','kofi'].indexOf(tab)
    const activeButton = buttons[activeIndex]
    if (!activeSingle || !activeButton) return
    const navRect = nav.getBoundingClientRect()
    const buttonRect = activeButton.getBoundingClientRect()
    const targetWidth = buttonRect.width * 1.28 - 6
    const targetLeft = buttonRect.left - navRect.left + (buttonRect.width - targetWidth) / 2
    gsap.to(activeSingle, { left: targetLeft, width: targetWidth, duration: 0.3, ease: 'power3.out', overwrite: 'auto' })
  }, [floating, bottomNavRef, tab])
  const labelClass = `absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10.5px] font-medium leading-none `
  return (
      <nav ref={bottomNavRef} style={floating ? { width: "calc(94% - 1.5rem)" } : undefined} className={(locked ? "[&_button:disabled]:opacity-30 [&_button:disabled]:pointer-events-none " : "") + (floating ? "fixed inset-x-0 mx-auto bottom-[calc(0.65rem+env(safe-area-inset-bottom))] z-[75] lg:hidden will-change-transform" : "fixed inset-x-0 bottom-0 z-[75] border-t lg:hidden border-white/10 bg-[#000000] pb-[env(safe-area-inset-bottom)] will-change-transform")}>
        {floating && <span data-nav-active-single aria-hidden="true" className="absolute z-[1] top-[3px] bottom-[3px] rounded-full bg-transparent will-change-transform" />}{floating && <span data-nav-background aria-hidden="true" className="absolute inset-0 z-0 rounded-full border border-white/12 bg-black shadow-[0_16px_44px_rgba(0,0,0,.65)] will-change-transform" />}<div className={floating ? "relative z-[2] mx-auto grid max-w-md grid-cols-5 p-[3px]" : "mx-auto grid max-w-md grid-cols-5 px-1 pt-1.5"}>
          <button
            type="button"
            disabled={locked} onClick={() => { if (!locked) switchTab('feed') }}
            aria-label={t('allTabFeed')}
            className={`relative flex min-h-16 flex-col items-center justify-center gap-0 rounded-full text-[11px] transition-colors duration-300 ${floating ? "pb-4" : "pb-0"} ${
              tab === 'feed' ? (floating ? 'text-white' : 'text-white') : 'text-white/50'
            }`}
          >
                        <span data-nav-icon className="relative z-[1] grid place-items-center will-change-transform"><img
              src={MUSE_ICON_DATA_URL}
              alt=""
              aria-hidden="true"
              className={`h-8 w-8 object-contain ${
                tab === 'feed'
                  ? 'opacity-100'
                  : 'opacity-45 grayscale'
              }`}
            /></span>
            {floating && <span data-nav-label className={labelClass}>Hírfolyam</span>}
          </button>
          <button
            type="button"
            disabled={locked} onClick={() => { if (!locked) { setFocusedChat(null); switchTab('chat') } }}
            aria-label={t('allTabChat')}
            className={`relative flex min-h-16 flex-col items-center justify-center gap-0 rounded-full text-[11px] transition-colors duration-300 ${floating ? "pb-4" : "pb-0"} ${
              tab === 'chat' ? (floating ? 'text-white' : 'text-white') : 'text-white/50'
            }`}
          >
                        <span data-nav-icon className="relative will-change-transform">
              <MessageCircle size={29} strokeWidth={2.1} />
              {unreadChatCount > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-blue-500 px-1 text-[11px] font-bold leading-none text-white">
                  {unreadChatCount > 9 ? '9+' : unreadChatCount}
                </span>
              )}
            </span>
            {floating && <span data-nav-label className={labelClass}>Csevegések</span>}
          </button>
          <button
            type="button"
            onClick={() => switchTab('profile')}
            aria-label={t('allTabProfile')}
            data-nav-item="profile"
            className={`relative flex min-h-16 flex-col items-center justify-center gap-0 rounded-full text-[11px] transition-colors duration-300 ${floating ? "pb-4" : "pb-0"} ${
              tab === 'profile' ? (floating ? 'text-white' : 'text-white') : 'text-white/50'
            }`}
          >
                        <span data-nav-icon className={`relative grid h-8 w-8 place-items-center overflow-hidden rounded-full border bg-white/10 ${
              tab === 'profile' ? 'border-white' : 'border-white/20'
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
            {floating && <span data-nav-label className={labelClass}>Profilod</span>}
                        
          </button>
          <button
            type="button"
            disabled={locked} onClick={() => { if (!locked) switchTab('notifications') }}
            aria-label={t('allTabNotifications')}
            className={`relative flex min-h-16 flex-col items-center justify-center gap-0 rounded-full text-[11px] transition-colors duration-300 ${floating ? "pb-4" : "pb-0"} ${
              tab === 'notifications' ? (floating ? 'text-white' : 'text-white') : 'text-white/50'
            }`}
          >
                        <span data-nav-icon className="relative will-change-transform">
              <Bell size={29} strokeWidth={2.1} />
              {notificationUnread > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-bold leading-none text-white">
                  {notificationUnread > 9 ? '9+' : notificationUnread}
                </span>
              )}
            </span>
            {floating && <span data-nav-label className={labelClass}>Értesítések</span>}
          </button>
          <button
            type="button"
            disabled={locked} onClick={() => { if (!locked) switchTab('kofi') }}
            aria-label={t('supportKoFi')}
            aria-current={tab === 'kofi' ? 'page' : undefined}
            className={`relative flex min-h-16 flex-col items-center justify-center gap-0 rounded-full text-[11px] transition-colors duration-300 ${floating ? "pb-4" : "pb-0"} ${
              tab === 'kofi' ? (floating ? 'text-white' : 'text-white') : 'text-white/50'
            }`}
          >
                        <span data-nav-icon className="will-change-transform"><Coffee size={34} strokeWidth={2.1} aria-hidden="true" /></span>{floating && <span data-nav-label className={labelClass}>Támogatás</span>}
          </button>
        </div>
      </nav>

  )
}
