import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import gsap from 'gsap'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, Check, Coffee, DoorOpen, Mail, Search } from 'lucide-react'
import type { FeedSort } from '../hooks/useFeedData'
import type { TabId } from '../hooks/useAppNavigation'
import { MUSE_ICON_DATA_URL } from '../museIcon'

export default function AppHeader({
  topHeaderRef,
  headerBarsVisible,
  tab,
  switchTab,
  feedSort,
  feedSortMenuOpen,
  setFeedSortMenuOpen,
  changeFeedSort,
  searchQuery,
  setSearchDraft,
  setSearchOpen,
  accountName,
  accountAvatarUrl,
  onLogout,
  isAdminOwner = false,
}: {
  topHeaderRef: RefObject<HTMLElement | null>
  headerBarsVisible: boolean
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
  accountName?: string | null
  accountAvatarUrl?: string | null
  onLogout?: () => void
  isAdminOwner?: boolean
}) {
  const { t } = useTranslation()
  const menuRef = useRef<HTMLDivElement | null>(null)
  const labelRef = useRef<HTMLSpanElement | null>(null)
  const sortRippleRef = useRef<HTMLSpanElement | null>(null)
  const sortBlurRef = useRef<HTMLSpanElement | null>(null)
  const capsuleButtonRef = useRef<HTMLButtonElement | null>(null)
  const capsulePrevWidthRef = useRef<number | null>(null)
  const capsuleTapBlurTimeoutRef = useRef<number | null>(null)
  const [capsuleToast, setCapsuleToast] = useState<string | null>(null)
  useEffect(() => () => {
    if (capsuleTapBlurTimeoutRef.current !== null) window.clearTimeout(capsuleTapBlurTimeoutRef.current)
  }, [])
  // Feed-only: the story prompt-copy toast morphs this floating filter
  // capsule into the toast instead of overlapping it. Other toasts unchanged.
  useEffect(() => {
    const onCapsuleToast = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string; visible?: boolean }>).detail
      capsulePrevWidthRef.current = capsuleButtonRef.current?.getBoundingClientRect().width ?? null
      if (detail?.visible && detail.message) { setFeedSortMenuOpen(false); setCapsuleToast(detail.message) }
      else setCapsuleToast(null)
    }
    window.addEventListener('musbook-feed-capsule-toast', onCapsuleToast)
    return () => window.removeEventListener('musbook-feed-capsule-toast', onCapsuleToast)
  }, [setFeedSortMenuOpen])
  useLayoutEffect(() => {
    const button = capsuleButtonRef.current
    const prevWidth = capsulePrevWidthRef.current
    capsulePrevWidthRef.current = null
    if (!button || !prevWidth) return
    const naturalWidth = button.getBoundingClientRect().width
    if (Math.abs(naturalWidth - prevWidth) < 2) return
    gsap.fromTo(button, { width: prevWidth }, { width: naturalWidth, duration: 0.38, ease: 'power3.out', overwrite: 'auto', clearProps: 'width' })
  }, [capsuleToast])
  useLayoutEffect(() => { if (labelRef.current) gsap.fromTo(labelRef.current, { opacity: 0, y: 4 }, { opacity: 1, y: 0, duration: 0.22, ease: "power2.out", overwrite: "auto" }) }, [feedSort])
  const [menuVisible, setMenuVisible] = useState(false)
  const [pendingSort, setPendingSort] = useState<FeedSort | null>(null)
  const [hamburgerOpen, setHamburgerOpen] = useState(false)
  const GIFT_ENABLED = false
  const [giftOpen, setGiftOpen] = useState(false)
  const [giftCode, setGiftCode] = useState('')
  const [giftSending, setGiftSending] = useState(false)
  const [giftError, setGiftError] = useState('')
  const [giftDone, setGiftDone] = useState(false)
  const [walletOpen, setWalletOpen] = useState(false)
  const [wallet, setWallet] = useState<{balance:number,transactions:any[]}|null>(null)
  useEffect(() => { if (walletOpen) fetch('/api/owner/muscoin',{credentials:'include'}).then(r=>r.json()).then(setWallet).catch(()=>{}) }, [walletOpen])
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [profileMenuVisible, setProfileMenuVisible] = useState(false)
  const profileMenuRef = useRef<HTMLDivElement | null>(null)
  const [contactMenuOpen, setContactMenuOpen] = useState(false)
  const [contactMenuVisible, setContactMenuVisible] = useState(false)
  const contactMenuRef = useRef<HTMLDivElement | null>(null)
  const toggleContactMenu = () => { if (!contactMenuOpen) { setContactMenuOpen(true); setContactMenuVisible(true); return } setContactMenuOpen(false); const menu = contactMenuRef.current; if (!menu) { setContactMenuVisible(false); return } gsap.to(menu, { height: 0, opacity: 0, duration: 0.26, ease: 'power3.inOut', overwrite: 'auto', onComplete: () => setContactMenuVisible(false) }) }
  useLayoutEffect(() => { if (contactMenuVisible && contactMenuOpen && contactMenuRef.current) gsap.fromTo(contactMenuRef.current, { height: 0, opacity: 0 }, { height: 'auto', opacity: 1, duration: 0.3, ease: 'power3.out', overwrite: 'auto', clearProps: 'height,opacity' }) }, [contactMenuVisible, contactMenuOpen])
  const toggleProfileMenu = () => { if (!profileMenuOpen) { setProfileMenuOpen(true); setProfileMenuVisible(true); return } setProfileMenuOpen(false); const menu = profileMenuRef.current; if (!menu) { setProfileMenuVisible(false); return } gsap.to(menu, { height: 0, opacity: 0, duration: 0.26, ease: 'power3.inOut', overwrite: 'auto', onComplete: () => setProfileMenuVisible(false) }) }
  useLayoutEffect(() => { if (profileMenuVisible && profileMenuOpen && profileMenuRef.current) gsap.fromTo(profileMenuRef.current, { height: 0, opacity: 0 }, { height: 'auto', opacity: 1, duration: 0.3, ease: 'power3.out', overwrite: 'auto', clearProps: 'height,opacity' }) }, [profileMenuVisible, profileMenuOpen])
  const hamburgerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { if (!hamburgerOpen) return; const previous = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = previous } }, [hamburgerOpen])
  useLayoutEffect(() => { if (hamburgerOpen && hamburgerRef.current) gsap.fromTo(hamburgerRef.current, { xPercent: -100 }, { xPercent: 0, duration: 0.34, ease: "power3.out", overwrite: "auto" }) }, [hamburgerOpen])
  const closeHamburger = (after?: () => void) => { const panel = hamburgerRef.current; if (!panel) { setHamburgerOpen(false); after?.(); return } gsap.to(panel, { xPercent: -100, duration: 0.28, ease: "power3.in", overwrite: "auto", onComplete: () => { setHamburgerOpen(false); after?.() } }) }
  const closingRef = useRef(false)
  useEffect(() => { if (feedSortMenuOpen) { closingRef.current = false; setMenuVisible(true) } }, [feedSortMenuOpen])
  const closeMenu = (after?: () => void) => {
    if (closingRef.current) return
    closingRef.current = true
    const menu = menuRef.current
    if (!menu) { setMenuVisible(false); setFeedSortMenuOpen(false); after?.(); return }
    gsap.to(menu, { opacity: 0, xPercent: -50, y: 6, scale: 0.97, transformOrigin: "bottom center", duration: 0.2, ease: "power2.in", overwrite: "auto", onComplete: () => { setMenuVisible(false); setFeedSortMenuOpen(false); after?.() } })
  }
  useLayoutEffect(() => {
    if (!menuVisible || !menuRef.current) return
    gsap.fromTo(menuRef.current, { opacity: 0, xPercent: -50, y: 6, scale: 0.97, transformOrigin: 'bottom center' }, { opacity: 1, xPercent: -50, y: 0, scale: 1, duration: 0.24, ease: 'power3.out', overwrite: 'auto' })
  }, [menuVisible])
  return (
      <header ref={topHeaderRef} className="fixed inset-x-0 top-0 z-[90] border-b border-white/10 bg-[#000000] will-change-transform lg:left-[248px]">
        <div className="relative mx-auto flex h-14 max-w-md items-center gap-2 px-4 lg:max-w-none lg:px-8">
          <button
            type="button"
            onClick={() => switchTab('feed')}
            className="shrink-0 text-[21px] font-bold tracking-tight text-white lg:hidden"
          >
            Musbook.
          </button>
          <span className="gold-foil-text -ml-1 shrink-0 text-[15px] font-bold tracking-tight lg:hidden">2027</span>
          {GIFT_ENABLED && <button type="button" onClick={() => setGiftOpen(true)} aria-label="Újévi ajándék" className="gift-newyear relative flex shrink-0 items-center -ml-2 -mt-0.5 p-0.5 lg:hidden">
            <span className="gift-sparks" aria-hidden="true"><i /><i /><i /><i /><i /></span>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <defs>
                <linearGradient id="gift-gold" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#ae8625" />
                  <stop offset=".38" stopColor="#f7ef8a" />
                  <stop offset=".72" stopColor="#d2ac47" />
                  <stop offset=".88" stopColor="#edc967" />
                  <stop offset="1" stopColor="#ae8625" />
                  <animateTransform attributeName="gradientTransform" type="translate" values="-1 -1; 1 1" dur="2.8s" repeatCount="indefinite" />
                </linearGradient>
              </defs>
              <path className="gift-lid" d="M12 7V20M12 7H8.46429C7.94332 7 7.4437 6.78929 7.07533 6.41421C6.70695 6.03914 6.5 5.53043 6.5 5C6.5 4.46957 6.70695 3.96086 7.07533 3.58579C7.4437 3.21071 7.94332 3 8.46429 3C11.2143 3 12 7 12 7ZM12 7H15.5357C16.0567 7 16.5563 6.78929 16.9247 6.41421C17.293 6.03914 17.5 5.53043 17.5 5C17.5 4.46957 17.293 3.96086 16.9247 3.58579C16.5563 3.21071 16.0567 3 15.5357 3C12.7857 3 12 7 12 7ZM4.6 12H19.4C19.9601 12 20.2401 12 20.454 11.891C20.6422 11.7951 20.7951 11.6422 20.891 11.454C21 11.2401 21 10.9601 21 10.4V8.6C21 8.03995 21 7.75992 20.891 7.54601C20.7951 7.35785 20.6422 7.20487 20.454 7.10899C20.2401 7 19.9601 7 19.4 7H4.6C4.03995 7 3.75992 7 3.54601 7.10899C3.35785 7.20487 3.20487 7.35785 3.10899 7.54601C3 7.75992 3 8.03995 3 8.6V10.4C3 10.9601 3 11.2401 3.10899 11.454C3.20487 11.6422 3.35785 11.7951 3.54601 11.891C3.75992 12 4.03995 12 4.6 12Z" stroke="url(#gift-gold)" /><path d="M5 12H19V17.8C19 18.9201 19 19.4802 18.782 19.908C18.5903 20.2843 18.2843 20.5903 17.908 20.782C17.4802 21 16.9201 21 15.8 21H8.2C7.07989 21 6.51984 21 6.09202 20.782C5.71569 20.5903 5.40973 20.2843 5.21799 19.908C5 19.4802 5 18.9201 5 17.8V12Z" stroke="url(#gift-gold)" />
            </svg>
          </button>}
          <span className="hidden text-[19px] font-bold tracking-tight text-white lg:block">
            {tab === 'feed' ? t('allTabFeed') : tab === 'chat' ? t('allTabChat') : tab === 'profile' ? t('allTabProfile') : tab === 'notifications' ? t('allTabNotifications') : tab === 'idea-box' ? t('ideaBoxTitle') : tab === 'kofi' ? 'Ko-fi' : t('allTabAsk')}
          </span>

          {tab === 'feed' && (
            <>
              {createPortal(<div data-feed-sort-floating className={`${headerBarsVisible ? '' : 'feed-sort-floating-blur '}fixed inset-x-0 bottom-[96px] z-[70] flex justify-center will-change-transform`}>{hamburgerOpen ? <span className="text-[15px] font-semibold text-white">Menü</span> : <>
                <button
                  ref={capsuleButtonRef}
                  type="button"
                  aria-live={capsuleToast ? 'polite' : undefined}
                  onClick={(event) => {
                    if (capsuleToast) return
                    const floatingNavbar = (() => { try { return localStorage.getItem('musbook-navbar-style') !== 'fixed' } catch { return true } })()
                    if (floatingNavbar) {
                      const button = event.currentTarget
                      const rect = button.getBoundingClientRect()
                      button.style.setProperty('--tap-x', `${((event.clientX - rect.left) / rect.width) * 100}%`)
                      button.style.setProperty('--tap-y', `${((event.clientY - rect.top) / rect.height) * 100}%`)
                      const wrapper = button.closest('[data-feed-sort-floating]')
                      wrapper?.classList.add('feed-sort-floating-tap-blur')
                      if (capsuleTapBlurTimeoutRef.current !== null) window.clearTimeout(capsuleTapBlurTimeoutRef.current)
                      capsuleTapBlurTimeoutRef.current = window.setTimeout(() => {
                        wrapper?.classList.remove('feed-sort-floating-tap-blur')
                        capsuleTapBlurTimeoutRef.current = null
                      }, 1260)
                      if (sortRippleRef.current) gsap.fromTo(sortRippleRef.current, { opacity: 1, xPercent: -50, yPercent: -50, scale: 0.02 }, { opacity: 0, xPercent: -50, yPercent: -50, scale: 1, duration: 1.26, ease: 'power2.out', overwrite: 'auto' })
                      if (sortBlurRef.current) gsap.timeline({ overwrite: 'auto' }).to(sortBlurRef.current, { opacity: 1, duration: 0.42, ease: 'power2.out' }, 0.42).to(sortBlurRef.current, { opacity: 0, duration: 0.42, ease: 'power2.inOut' }, 0.84)
                    }
                    if (feedSortMenuOpen) closeMenu(); else setFeedSortMenuOpen(true)
                  }}
                  aria-expanded={feedSortMenuOpen}
                  className="relative inline-flex items-center gap-1 overflow-hidden rounded-full border border-white/10 bg-[#111111] px-4 py-2  text-[15px] font-semibold text-white transition hover:bg-white/10"
                >
                  <span ref={sortBlurRef} aria-hidden="true" className="report-option-blur" /><span ref={sortRippleRef} aria-hidden="true" className="report-submit-ripple" />{capsuleToast ? <span key="capsule-toast" role="status" className="relative z-[2] inline-flex items-center gap-2 whitespace-nowrap text-[13px]"><Check size={15} className="shrink-0" />{capsuleToast}</span> : <span ref={labelRef} className="relative z-[2]" >{feedSort === 'personal' ? t('feedSortPersonal') : feedSort === 'priority' ? t('feedSortPriority') : t('feedSortRecent')}</span>}
                  
                </button>
                {menuVisible && !capsuleToast && (
                  <div ref={menuRef} className="absolute bottom-[calc(100%+8px)] left-1/2 -translate-x-1/2 w-52 overflow-hidden rounded-2xl opacity-0 border border-white/10 bg-[#171717] p-1.5 shadow-[0_18px_50px_rgba(0,0,0,.55)]">
                    {([
                      ['personal', t('feedSortPersonal')],
                      ['priority', t('feedSortPriority')],
                      ['recent', t('feedSortRecent')],
                    ] as const).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => { setPendingSort(value); window.setTimeout(() => closeMenu(() => { changeFeedSort(value); setPendingSort(null) }), 160) }}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm font-medium text-white transition hover:bg-white/10"
                      >
                        <span>{label}</span>
                        {(pendingSort ?? feedSort) === value && <Check size={17} className="text-white" />}
                      </button>
                    ))}
                      <button type="button" onClick={() => closeMenu(() => { setSearchDraft(searchQuery); setSearchOpen(true) })} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-white transition hover:bg-white/10"><Search size={17} />{t('searchTitle')}</button>
                  </div>
                )}
              </>}
              </div>, document.body)}
            </>
          )}
              <div className="relative ml-auto shrink-0">
                <button type="button" aria-label="Menü" aria-expanded={hamburgerOpen} onClick={() => hamburgerOpen ? closeHamburger() : setHamburgerOpen(true)} className="grid h-10 w-10 place-items-center rounded-full text-white transition hover:bg-white/10">
                  <span className="relative block h-5 w-6" aria-hidden="true">
                    <span className={`absolute left-0 top-0 h-0.5 w-6 rounded-full bg-white transition-all duration-300 ${hamburgerOpen ? 'translate-y-[9px] rotate-45' : ''}`} />
                    <span className={`absolute left-0 top-[9px] h-0.5 w-6 rounded-full bg-white transition-all duration-300 ${hamburgerOpen ? 'opacity-0' : ''}`} />
                    <span className={`absolute left-0 top-[18px] h-0.5 w-6 rounded-full bg-white transition-all duration-300 ${hamburgerOpen ? '-translate-y-[9px] -rotate-45' : ''}`} />
                  </span>
                </button>
                {hamburgerOpen && createPortal(
                  <div ref={hamburgerRef} className="fixed inset-0 z-[80] flex touch-none flex-col overscroll-none bg-[#000000] px-6 pb-10 pt-4">
                    <nav className="mt-16 flex flex-col gap-1">
                      <button type="button" aria-expanded={profileMenuOpen} onClick={toggleProfileMenu} className="flex items-center justify-between rounded-2xl px-4 py-4 text-left text-[20px] font-semibold text-white transition hover:bg-white/10"><span>{t('accountMenuTitle')}</span><span aria-hidden="true" className="text-[22px] font-light leading-none text-white/60">{profileMenuOpen ? '−' : '+'}</span></button>
                      {profileMenuVisible && (
                        <div ref={profileMenuRef} className="ml-4 flex flex-col gap-1 overflow-hidden border-l border-white/10 pl-3">
                          {([['account-profile', t('allTabProfile')], ['security', 'Kulcs és biztonság'], ['danger', t('dangerZoneTitle')]] as const).map(([value, label]) => (
                            <button key={value} type="button" onClick={() => closeHamburger(() => { sessionStorage.setItem('musbook-profile-section', value); switchTab('profile'); window.setTimeout(() => window.dispatchEvent(new CustomEvent('musbook-profile-section', { detail: value })), 80) })} className={`rounded-2xl px-4 py-3 text-left text-[17px] font-medium transition hover:bg-white/10 ${value === 'danger' ? 'text-red-300' : 'text-white/85'}`}>{label}</button>
                          ))}
                        </div>
                      )}
                      {isAdminOwner && <button type="button" onClick={() => { setHamburgerOpen(false); setWalletOpen(true) }} className="rounded-2xl px-4 py-4 text-left text-[20px] font-semibold text-white transition hover:bg-white/10">Pénztárca</button>}
                      {([['idea-box', t('ideaBoxTitle')], ['ask', t('allTabAsk')]] as const).map(([value, label]) => (
                        <button key={value} type="button" onClick={() => closeHamburger(() => switchTab(value))} className="rounded-2xl px-4 py-4 text-left text-[20px] font-semibold text-white transition hover:bg-white/10">{label}</button>
                      ))}
                      <button type="button" aria-expanded={contactMenuOpen} onClick={toggleContactMenu} className="flex items-center justify-between rounded-2xl px-4 py-4 text-left text-[20px] font-semibold text-white transition hover:bg-white/10"><span>Kapcsolat</span><span aria-hidden="true" className="text-[22px] font-light leading-none text-white/60">{contactMenuOpen ? '−' : '+'}</span></button>
                      {contactMenuVisible && (
                        <div ref={contactMenuRef} className="ml-4 flex flex-col gap-1 overflow-hidden border-l border-white/10 pl-3">
                          <a href="mailto:musbook.hungary@gmail.com" className="flex items-center gap-3 rounded-2xl px-4 py-3 text-[15px] font-medium text-white/85 transition hover:bg-white/10"><Mail size={17} />musbook.hungary@gmail.com</a>
                          <a href="https://facebook.com/thisis.the.coding.guy" target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-2xl px-4 py-3 text-[17px] font-medium text-white/85 transition hover:bg-white/10"><svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 21v-7h2.4l.4-3h-2.8V9.1c0-.9.3-1.5 1.6-1.5h1.3V4.9c-.3 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5V11H8.5v3H11v7h2.5z"/></svg>Facebook/tcg<ArrowUpRight size={13} className="opacity-60" /></a>
                          <div className="px-4 py-3">
                            <p className="flex items-center gap-1.5 text-[12px] text-white/55"><Coffee size={13} />Hívj meg egy kávéra</p>
                            <div className="mt-2.5 flex items-center gap-2.5">
                              <a href="https://ko-fi.com/the_coding_guy" target="_blank" rel="noreferrer" aria-label="Ko-fi" className="flex h-9 items-center justify-center rounded-full border border-white/10 bg-[#111111] px-4"><img src="/support-me-on-kofi.svg" alt="Ko-fi" className="h-3.5 w-auto" /></a>
                              <a href="https://revolut.me/musbook" target="_blank" rel="noreferrer" aria-label="Revolut" className="flex h-9 items-center justify-center rounded-full border border-white/10 bg-[#111111] px-4"><img src="/support-me-on-revolut.svg" alt="Revolut" className="h-[11px] w-auto" /></a>
                            </div>
                          </div>
                        </div>
                      )}
{GIFT_ENABLED && <button type="button" onClick={() => { setHamburgerOpen(false); setGiftOpen(true) }} className="flex items-center gap-3 rounded-2xl px-4 py-4 text-left text-[20px] font-semibold text-white transition hover:bg-white/10"><span className="gold-foil-text">New Year Gift</span><svg width="22" height="22" viewBox="0 0 24 24" fill="none" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <defs>
                <linearGradient id="gift-gold" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#ae8625" />
                  <stop offset=".38" stopColor="#f7ef8a" />
                  <stop offset=".72" stopColor="#d2ac47" />
                  <stop offset=".88" stopColor="#edc967" />
                  <stop offset="1" stopColor="#ae8625" />
                  <animateTransform attributeName="gradientTransform" type="translate" values="-1 -1; 1 1" dur="2.8s" repeatCount="indefinite" />
                </linearGradient>
              </defs>
              <path className="gift-lid" d="M12 7V20M12 7H8.46429C7.94332 7 7.4437 6.78929 7.07533 6.41421C6.70695 6.03914 6.5 5.53043 6.5 5C6.5 4.46957 6.70695 3.96086 7.07533 3.58579C7.4437 3.21071 7.94332 3 8.46429 3C11.2143 3 12 7 12 7ZM12 7H15.5357C16.0567 7 16.5563 6.78929 16.9247 6.41421C17.293 6.03914 17.5 5.53043 17.5 5C17.5 4.46957 17.293 3.96086 16.9247 3.58579C16.5563 3.21071 16.0567 3 15.5357 3C12.7857 3 12 7 12 7ZM4.6 12H19.4C19.9601 12 20.2401 12 20.454 11.891C20.6422 11.7951 20.7951 11.6422 20.891 11.454C21 11.2401 21 10.9601 21 10.4V8.6C21 8.03995 21 7.75992 20.891 7.54601C20.7951 7.35785 20.6422 7.20487 20.454 7.10899C20.2401 7 19.9601 7 19.4 7H4.6C4.03995 7 3.75992 7 3.54601 7.10899C3.35785 7.20487 3.20487 7.35785 3.10899 7.54601C3 7.75992 3 8.03995 3 8.6V10.4C3 10.9601 3 11.2401 3.10899 11.454C3.20487 11.6422 3.35785 11.7951 3.54601 11.891C3.75992 12 4.03995 12 4.6 12Z" stroke="url(#gift-gold)" /><path d="M5 12H19V17.8C19 18.9201 19 19.4802 18.782 19.908C18.5903 20.2843 18.2843 20.5903 17.908 20.782C17.4802 21 16.9201 21 15.8 21H8.2C7.07989 21 6.51984 21 6.09202 20.782C5.71569 20.5903 5.40973 20.2843 5.21799 19.908C5 19.4802 5 18.9201 5 17.8V12Z" stroke="url(#gift-gold)" />
            </svg></button>}
                                          </nav>
                    {onLogout && (
                      <div className="mt-auto flex items-center justify-between gap-3 px-2 py-3">
                        <button type="button" onClick={() => closeHamburger(() => switchTab('profile'))} className="flex min-w-0 items-center gap-3 rounded-full pr-2 text-left transition hover:bg-white/10">
                          {accountAvatarUrl ? <img src={accountAvatarUrl} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-white/25" /> : <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/10 text-sm font-bold text-white">{(accountName || 'F').slice(0, 1)}</span>}
                          <span className="truncate text-[15px] font-semibold text-white">{accountName || 'Fiók'}</span>
                        </button>
                        <button type="button" onClick={() => closeHamburger(onLogout)} className="flex shrink-0 items-center gap-2 rounded-full px-3 py-2 text-[13px] font-medium text-white/80 transition hover:bg-white/10 hover:text-white">
                          <span>{t('logout')}</span>
                          <DoorOpen size={20} />
                        </button>
                      </div>
                    )}
                  </div>, document.body)}
              </div>
        </div>
{walletOpen && createPortal(<div className="fixed inset-0 z-[100] overflow-y-auto bg-black px-6 pb-10 pt-16 text-white"><button type="button" aria-label="Bezárás" onClick={() => setWalletOpen(false)} className="absolute right-5 top-5 text-3xl">×</button><h2 className="text-2xl font-bold">Pénztárca</h2><div className="mt-8 flex items-center gap-4"><span className="grid h-16 w-16 place-items-center overflow-hidden rounded-full border-2 border-[#caa53d] bg-black"><img src={MUSE_ICON_DATA_URL} alt="" className="h-9 w-9 object-contain" /></span><div><p className="text-sm text-white/60">Muscoin egyenleg</p><p className="text-4xl font-bold">{wallet ? wallet.balance : '…'}</p></div></div><h3 className="mt-10 text-lg font-semibold">Hogyan szerezhetsz?</h3><p className="mt-2 text-white/70">Kihívások hamarosan. Itt látod majd haladásukat és jutalmukat.</p><h3 className="mt-8 text-lg font-semibold">Tranzakciók</h3><div className="mt-3 space-y-2">{wallet?.transactions?.length ? wallet.transactions.map((tx:any)=><div key={tx.id} className="flex justify-between rounded-2xl bg-white/5 px-4 py-3"><span>{tx.kind}</span><span>{tx.amount} · {tx.balanceAfter}</span></div>) : <p className="text-white/60">Még nincs tranzakció.</p>}</div></div>, document.body)}
{giftOpen && createPortal(<div className="fixed inset-0 z-[100] grid place-items-start overflow-y-auto bg-black/70 px-5 pb-5 pt-16" onClick={() => setGiftOpen(false)}><div className="relative w-full max-w-sm select-none overflow-hidden rounded-[28px] bg-gradient-to-b from-[#171106] via-[#070707] to-black p-6 text-center shadow-[0_30px_100px_rgba(0,0,0,.85),inset_0_1px_0_rgba(247,239,138,.35)]" onClick={e => e.stopPropagation()}><img src="/new-year-gift.svg" alt="" className="absolute inset-0 h-full w-full object-cover" /><div className="absolute inset-0 bg-gradient-to-b from-black/35 via-black/55 to-black/95" /><svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="wg1" gradientUnits="userSpaceOnUse" x1="1" y1="28" x2="28" y2="1"><stop offset="0" stopColor="#e8e2d0" stopOpacity="0"/><stop offset=".35" stopColor="#ffffff"/><stop offset=".65" stopColor="#e8e2d0"/><stop offset="1" stopColor="#e8e2d0" stopOpacity="0"/></linearGradient><linearGradient id="wg2" gradientUnits="userSpaceOnUse" x1="72" y1="99" x2="99" y2="72"><stop offset="0" stopColor="#e8e2d0" stopOpacity="0"/><stop offset=".35" stopColor="#ffffff"/><stop offset=".65" stopColor="#e8e2d0"/><stop offset="1" stopColor="#e8e2d0" stopOpacity="0"/></linearGradient></defs><path d="M1 28 V9 Q1 1 9 1 H28" fill="none" stroke="url(#wg1)" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/><path d="M72 99 H91 Q99 99 99 91 V72" fill="none" stroke="url(#wg2)" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/></svg><button type="button" aria-label="Bezárás" onClick={() => setGiftOpen(false)} className="absolute right-4 top-4 z-10 grid h-9 w-9 place-items-center rounded-full bg-black/35 text-xl text-white/85 backdrop-blur">×</button><p className="relative mt-20 text-lg font-semibold text-white">Boldog újévet kíván a Musbook!</p><p className="relative mt-2 text-sm leading-relaxed text-white/80">1 Milliárd Muse-token neked, mert értékes tagja vagy a közösségnek.</p><p className="relative mt-5 text-xs text-white/65">Add meg a 6 jegyű Muse meghívókódod.</p><label className="relative mt-5 block h-16 border-b border-[#d2ac47]/70"><div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-5 text-3xl font-light text-[#f7ef8a]">{Array.from({length:6},(_,i)=><span key={i+(giftCode[i]??"")} className={giftCode[i] ? "matrix-digit" : "text-white/25"}>{giftCode[i] ?? "–"}</span>)}</div><input autoFocus value={giftCode} onChange={e => setGiftCode(e.target.value.replace(/[^a-zA-Z0-9]/g,"").toUpperCase().slice(0,6))} onPaste={e => {e.preventDefault(); setGiftCode(e.clipboardData.getData("text").replace(/[^a-zA-Z0-9]/g,"").toUpperCase().slice(0,6))}} inputMode="text" autoCapitalize="characters" autoComplete="off" onContextMenu={e => e.preventDefault()} onSelect={e => e.currentTarget.setSelectionRange(e.currentTarget.value.length,e.currentTarget.value.length)} aria-label="6 karakteres kód" className="no-focus-outline absolute -left-[9999px] top-0 h-px w-px opacity-0 outline-none" /></label>{giftDone ? <div className="relative mt-9 flex flex-col items-center gap-2 py-2 text-white"><span className="grid h-14 w-14 place-items-center rounded-full border border-[#d2ac47]/70 bg-black/40 text-3xl text-[#f7ef8a]">✓</span><span className="text-lg font-semibold">Kész</span></div> : <div className="relative mt-9 h-[52px]"><button type="button" disabled={giftCode.length !== 6 || giftSending} onClick={async () => { setGiftSending(true); setGiftError(""); try { const r = await fetch("/api/owner/invite-codes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: giftCode }) }); if (!r.ok) { const d = await r.json().catch(() => null); throw new Error(d?.error || "") } setGiftDone(true) } catch (e) { setGiftError(e instanceof Error && e.message ? e.message : "Nem sikerült elküldeni. Próbáld újra.") } finally { setGiftSending(false) } }} className={`gift-accept w-full transition-all duration-500 ${giftCode.length === 6 ? "scale-100 opacity-100 saturate-100" : "scale-[.98] opacity-35 saturate-50"} disabled:cursor-not-allowed rounded-full bg-gradient-to-r from-[#ae8625] via-[#f7ef8a] to-[#d2ac47] py-3 font-bold text-black`}>{giftSending ? "Küldés…" : "Fogadom"}</button></div>}{giftError && <p className="relative mt-3 text-sm text-red-300">{giftError}</p>}</div></div>, document.body)}
            </header>

  )
}
