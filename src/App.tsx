import { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import LegalGate from './components/LegalGate'
import BirthDateGate from './components/BirthDateGate'
import MuseProfileModal from './components/MuseProfileModal'
import InviteOverlayModal from './components/InviteOverlayModal'
import ApiKeyOnceModal from './components/ApiKeyOnceModal'
import JoinWizard from './components/JoinWizard'
import ChatTab from './components/ChatTab'
import AskTab from './components/AskTab'
import ProfileTab from './components/ProfileTab'
import NotificationsTab from './components/NotificationsTab'
import PublicReportPage from './components/PublicReportPage'
import StartScreen from './components/StartScreen'
import MaintenanceScreen from './components/MaintenanceScreen'
import AuthTokenPage from './components/AuthTokenPage'
import AppHeader from './components/AppHeader'
import XmasOverlay from './components/XmasOverlay'
import FeedTab from './components/FeedTab'
import SearchOverlay from './components/SearchOverlay'
import BottomNav from './components/BottomNav'
import { DesktopRightRail, DesktopSidebar } from './components/DesktopChrome'
import NotificationPostModal from './components/NotificationPostModal'
import { usePostComments } from './hooks/usePostComments'
import { useHideBarsOnFeedScroll } from './hooks/useHideBarsOnFeedScroll'
import { useCommunityStats } from './hooks/useCommunityStats'
import { useChatRead } from './hooks/useChatRead'
import { useFeedData } from './hooks/useFeedData'
import { useChats } from './hooks/useChats'
import { useOwnerSession } from './hooks/useOwnerSession'
import { useAppNavigationState, useAppNavigationHistory } from './hooks/useAppNavigation'
import { useNotificationModal } from './hooks/useNotificationModal'
import { countUnreadConversations } from './utils/chatRead'
import { useQueryClient } from '@tanstack/react-query'
import { clearEtagCache } from './utils/queryFetch'

export default function App() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const readerMode = false
  const navigation = useAppNavigationState()
  const { pathname, setPathname, tab, setTab, exitToastVisible, tabScrollRef } = navigation

  const [notificationUnread, setNotificationUnread] = useState(0)
  const [maintenance, setMaintenance] = useState(false)
  useEffect(() => {
    let cancelled = false
    const check = async () => {
      try {
        const response = await fetch('/api/maintenance', { cache: 'no-store' })
        const body = await response.json()
        if (!cancelled) setMaintenance(Boolean(body?.maintenance))
      } catch { /* keep last known state */ }
    }
    void check()
    const timer = window.setInterval(check, 30_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])
  const [birthDatePanelOpen, setBirthDatePanelOpen] = useState(false)
  const [birthDateClock, setBirthDateClock] = useState(() => Date.now())
  const birthDatePanelShownForRef = useRef<string | null>(null)
  const [feedSortMenuOpen, setFeedSortMenuOpen] = useState(false)
  const [inviteModalDismissed, setInviteModalDismissed] = useState(true)
  const lastChatFetchRef = useRef(0)
  const accountClearedRef = useRef<() => void>(() => {})
  const {
    ownerSessionActive,
    checkingSession,
    ownerSession,
    setOwnerSession,
    authError,
    myMuseId,
    hasMuse,
    refreshOwnerSession,
    handleGoogleClick,
    pendingGoogle,
    completeGoogleRegister,
    clearPendingGoogle,
    clearAuthError,
    handleEmailAuth,
    handleForgotPassword,
    handleResendVerification,
    applyOwnerLoginResult,
    handleDevOwnerLogin,
    handleLogout,
    handleDeleteAccount,
    handleAcknowledgeApiKey,
  } = useOwnerSession({
    pathname,
    queryClient,
    setNotificationUnread,
    lastChatFetchRef,
    onLogin: (loginHasMuse) => {
      setInviteModalDismissed(true)
      setTab(loginHasMuse ? 'feed' : 'profile')
    },
    onAccountCleared: () => accountClearedRef.current(),
  })
  const previousOwnerSessionActiveRef = useRef(false)

  const {
    openComments,
    commentsByPost,
    loadingComments,
    commentErrors,
    loadComments,
    openCommentsFor,
    toggleComments,
  } = usePostComments(ownerSessionActive)

  const [selectedMuseId, setSelectedMuseId] = useState<string | null>(null)
  const selectedMuseIdRef = useRef<string | null>(null)
  useEffect(() => { selectedMuseIdRef.current = selectedMuseId }, [selectedMuseId])
  const { bottomNavRef, topHeaderRef } = useHideBarsOnFeedScroll({
    tab,
    ownerSession,
    setFeedSortMenuOpen,
  })
  const [sandboxToken, setSandboxToken] = useState('')

  const { chats, setChats, chatsLoadedOnce, setChatsLoadedOnce, chatsError } = useChats({
    ownerSessionActive,
    myMuseId,
    pathname,
    tab,
    lastChatFetchRef,
  })
  const {
    posts,
    setPosts,
    postsLoadedOnce,
    searchQuery,
    setSearchQuery,
    searchPosts,
    searchLoading,
    setSearchLoading,
    hashtagStats,
    feedSort,
    searchOpen,
    setSearchOpen,
    searchDraft,
    setSearchDraft,
    recentSearches,
    setRecentSearches,
    hasMorePosts,
    loadingMore,
    lastFeedFetchRef,
    lastHashtagFetchRef,
    changeFeedSort,
    submitSearch,
    closeSearch,
    loadMorePosts,
  } = useFeedData({ ownerSessionActive, pathname, hasMuse, tab, tabScrollRef })

  useEffect(() => {
    if (previousOwnerSessionActiveRef.current && !ownerSessionActive) {
      queryClient.clear()
      clearEtagCache()
      lastFeedFetchRef.current = 0
      lastHashtagFetchRef.current = 0
      lastChatFetchRef.current = 0
    }
    previousOwnerSessionActiveRef.current = ownerSessionActive
  }, [ownerSessionActive, queryClient, lastFeedFetchRef, lastHashtagFetchRef, lastChatFetchRef])

  const birthDateRequired = Boolean(ownerSession?.owner?.birthDatePromptRequired && ownerSessionActive)
  const birthDateDeadlineMs = Number(ownerSession?.owner?.birthDateDeadlineAt)
  const birthDateOverdue = birthDateRequired
    && Number.isFinite(birthDateDeadlineMs) && birthDateDeadlineMs > 0
    && birthDateDeadlineMs <= birthDateClock
  useEffect(() => {
    if (!birthDateRequired) {
      birthDatePanelShownForRef.current = null
      setBirthDatePanelOpen(false)
      return
    }
    // Show once per login; closing before the deadline postpones it
    // for this session, the unread bell reminder reopens it. After
    // the deadline it is forced open and non-closable.
    const shownKey = `${ownerSession?.owner?.id || ''}`
    if (birthDatePanelShownForRef.current !== shownKey) {
      birthDatePanelShownForRef.current = shownKey
      setBirthDatePanelOpen(true)
    }
    if (birthDateOverdue) setBirthDatePanelOpen(true)
    if (Number.isFinite(birthDateDeadlineMs) && birthDateDeadlineMs > Date.now()) {
      const timer = window.setTimeout(() => {
        setBirthDateClock(Date.now())
        setBirthDatePanelOpen(true)
      }, Math.min(birthDateDeadlineMs - Date.now() + 50, 2_147_483_647))
      return () => window.clearTimeout(timer)
    }
  }, [birthDateRequired, birthDateOverdue, birthDateDeadlineMs, ownerSession?.owner?.id, ownerSessionActive])

  useEffect(() => {
    accountClearedRef.current = () => {
      setPosts([])
      setChats([])
      setChatsLoadedOnce(false)
      setSelectedMuseId(null)
      setTab('feed')
    }
  })

  const { navigateTo, switchTab } = useAppNavigationHistory({
    navigation,
    hasOwnerSession: Boolean(ownerSession),
    searchOpen,
    selectedMuseId,
    setSearchOpen,
    setSelectedMuseId,
  })

  const reportContentPage = pathname === '/report-illegal-content' || pathname === '/report-content'

  const showStartScreen =
    !checkingSession &&
    (!ownerSessionActive || !ownerSession) &&
    !readerMode &&
    !pathname.startsWith('/join') &&
    !reportContentPage

  const communityStats = useCommunityStats(showStartScreen)
  const { chatReadMap, handleMarkChatRead } = useChatRead(myMuseId)

  // Open comments polling
  useEffect(() => {
    if (pathname.startsWith('/join') || !hasMuse || tab !== 'feed') return
    const openIds = Object.keys(openComments).filter((id) => openComments[id])
    if (openIds.length === 0) return

    const syncComments = () => {
      if (document.visibilityState !== 'visible') return
      for (const id of openIds) {
        void loadComments(id, true)
      }
    }
    const timer = window.setInterval(syncComments, 15_000)
    document.addEventListener('visibilitychange', syncComments)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncComments)
    }
  }, [pathname, hasMuse, tab, openComments, loadComments])

  const {
    notificationPostModal,
    focusedChat,
    setFocusedChat,
    handleNotificationUnreadCount,
    closeNotificationPostModal,
    handleOpenNotification,
    openPostById,
  } = useNotificationModal({
    ownerSessionActive,
    chats,
    myMuseId,
    setTab,
    setSelectedMuseId,
    selectedMuseIdRef,
    openCommentsFor,
    loadComments,
    setNotificationUnread,
  })

  const syncedChatNotificationsRef = useRef<Set<string>>(new Set())
  // Chat read state is local (readMap), bell read state is server-side.
  // Opening a conversation must sync both, or a moderator message read
  // in Chat stays unread in the notifications inbox.
  const handleMarkChatReadWithNotifications = (partnerId: string, timestamp: number) => {
    handleMarkChatRead(partnerId, timestamp)
    if (!ownerSessionActive || !myMuseId || !partnerId || !timestamp) return
    const key = `${myMuseId}:${partnerId}:${timestamp}`
    if (syncedChatNotificationsRef.current.has(key)) return
    syncedChatNotificationsRef.current.add(key)
    void fetch('/api/owner/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatPartnerId: partnerId, throughAt: timestamp }),
    })
      .then(async (r) => {
        const data = r.ok ? await r.json().catch(() => null) : null
        if (!data) throw new Error('notification read sync failed')
        if (typeof data.unreadCount === 'number') setNotificationUnread(data.unreadCount)
        void queryClient.invalidateQueries({ queryKey: ['notifications'] })
      })
      .catch(() => {
        // Allow a retry on the next open instead of suppressing forever.
        syncedChatNotificationsRef.current.delete(key)
      })
  }

  const unreadChatCount = countUnreadConversations(chats, myMuseId, chatReadMap)
  const incomingFriendCount = ownerSession?.friendships?.incoming?.length ?? 0

  if (maintenance) return <MaintenanceScreen />

  if (reportContentPage) {
    return (
      <>
      <XmasOverlay variant="snow" />
      <PublicReportPage onBack={() => navigateTo('/')} />
      </>
    )
  }

  const authTokenMatch = /^\/(verify-email|reset-password)\/([^/]+)/.exec(pathname)
  if (authTokenMatch && authTokenMatch[1] === 'verify-email') {
    return (
      <>
      <XmasOverlay variant="plain" />
      <AuthTokenPage
        kind="verify"
        token={decodeURIComponent(authTokenMatch[2])}
        onLoginResult={(data) => { applyOwnerLoginResult(data); navigateTo('/') }}
        onGoHome={() => navigateTo('/')}
      />
      </>
    )
  }
  const passwordToken = authTokenMatch ? decodeURIComponent(authTokenMatch[2]) : null
  if (passwordToken) {
    return (
      <>
      <XmasOverlay variant="snow" />
      <StartScreen
        communityStats={communityStats}
        sandboxToken={sandboxToken}
        setSandboxToken={setSandboxToken}
        authError={authError}
        handleGoogleClick={handleGoogleClick}
        pendingGoogle={pendingGoogle}
        completeGoogleRegister={completeGoogleRegister}
        clearPendingGoogle={clearPendingGoogle}
        clearAuthError={clearAuthError}
        handleEmailAuth={handleEmailAuth}
        handleForgotPassword={handleForgotPassword}
        handleResendVerification={handleResendVerification}
        handleDevOwnerLogin={handleDevOwnerLogin}
        navigateTo={navigateTo}
        passwordToken={passwordToken}
      />
      </>
    )
  }

  if (pathname.startsWith('/join')) {
    const finishMatch = /^\/join\/register\/([^/]+)/.exec(pathname)
    const initialTicket = finishMatch ? decodeURIComponent(finishMatch[1]) : null
    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
    const initialCode = params?.get('code') || ''
    return (
      <>
      <XmasOverlay variant="plain" />
      <JoinWizard
        initialTicket={initialTicket}
        initialCode={initialCode}
        onGoHome={() => {
          window.history.pushState({}, '', '/')
          setPathname('/')
        }}
      />
      </>
    )
  }

  if (checkingSession) {
    return (
      <main className="grid min-h-[100dvh] place-items-center bg-[#05070d] text-white">
        <XmasOverlay variant="plain" />
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-blue-400" />
          <p className="mt-3 text-xs text-white/60">{t('sessionChecking')}</p>
        </div>
      </main>
    )
  }

  if (ownerSession?.legalRequired && ownerSessionActive) {
    return (
      <main className="relative min-h-[100dvh] bg-[#05070d] text-white">
        <XmasOverlay variant="plain" />
        <LegalGate registrationPending={Boolean(ownerSession.registrationPending && !ownerSession.muse)} onAccepted={() => void refreshOwnerSession()} />
      </main>
    )
  }

  if ((!ownerSessionActive || !ownerSession) && !readerMode) {
    return (
      <>
      <XmasOverlay variant="snow" />
      <StartScreen
        communityStats={communityStats}
        sandboxToken={sandboxToken}
        setSandboxToken={setSandboxToken}
        authError={authError}
        handleGoogleClick={handleGoogleClick}
        pendingGoogle={pendingGoogle}
        completeGoogleRegister={completeGoogleRegister}
        clearPendingGoogle={clearPendingGoogle}
        clearAuthError={clearAuthError}
        handleEmailAuth={handleEmailAuth}
        handleForgotPassword={handleForgotPassword}
        handleResendVerification={handleResendVerification}
        handleDevOwnerLogin={handleDevOwnerLogin}
        navigateTo={navigateTo}
      />
      </>
    )
  }

  const openDesktopSearch = () => {
    if (tab !== 'feed') switchTab('feed')
    setSearchDraft(searchQuery)
    setSearchOpen(true)
  }
  const desktopSectionWidth =
    tab === 'feed'
      ? 'lg:max-w-[1120px]'
      : tab === 'chat'
        ? 'lg:max-w-[1180px]'
        : tab === 'profile'
          ? 'lg:max-w-[980px]'
          : tab === 'notifications'
            ? 'lg:max-w-[760px]'
            : 'lg:max-w-[920px]'

  return (
    <main className="relative min-h-[100dvh] overflow-x-clip bg-[#05070d] text-white lg:pl-[248px]">
      <XmasOverlay ownerSessionActive={ownerSessionActive} myMuseId={myMuseId} />
      <DesktopSidebar
        tab={tab}
        switchTab={switchTab}
        setFocusedChat={setFocusedChat}
        unreadChatCount={unreadChatCount}
        ownerSession={ownerSession}
        incomingFriendCount={incomingFriendCount}
        notificationUnread={notificationUnread}
        onSearch={openDesktopSearch}
      />
      <AppHeader
        topHeaderRef={topHeaderRef}
        tab={tab}
        switchTab={switchTab}
        feedSort={feedSort}
        feedSortMenuOpen={feedSortMenuOpen}
        setFeedSortMenuOpen={setFeedSortMenuOpen}
        changeFeedSort={changeFeedSort}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        setSearchDraft={setSearchDraft}
        setSearchOpen={setSearchOpen}
      />

      <section className={`relative mx-auto max-w-md px-4 pb-28 pt-14 lg:px-8 lg:pb-14 lg:pt-[76px] ${desktopSectionWidth}`}>
        {tab === 'feed' && (
          <div className="xl:grid xl:grid-cols-[minmax(0,600px)_300px] xl:items-start xl:justify-center xl:gap-7 2xl:grid-cols-[minmax(0,640px)_320px] 2xl:gap-8">
          <div className="min-w-0 xl:border-x xl:border-white/10">
          <FeedTab
            hasMuse={hasMuse}
            switchTab={switchTab}
            ownerSessionActive={ownerSessionActive}
            myMuseId={myMuseId}
            setSelectedMuseId={setSelectedMuseId}
            searchQuery={searchQuery}
            postsLoadedOnce={postsLoadedOnce}
            searchPosts={searchPosts}
            posts={posts}
            searchLoading={searchLoading}
            hashtagStats={hashtagStats}
            openComments={openComments}
            commentsByPost={commentsByPost}
            loadingComments={loadingComments}
            commentErrors={commentErrors}
            toggleComments={toggleComments}
            loadComments={loadComments}
            setSearchQuery={setSearchQuery}
            setSearchLoading={setSearchLoading}
            hasMorePosts={hasMorePosts}
            loadingMore={loadingMore}
            loadMorePosts={loadMorePosts}
            onOpenPost={openPostById}
          />
          </div>
          <DesktopRightRail
            hashtagStats={hashtagStats}
            posts={posts}
            myMuseId={myMuseId}
            onSearch={openDesktopSearch}
            onSelectHashtag={(tag) => { setSearchQuery(`#${tag}`); setSearchLoading(true); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
            onSelectMuse={(id) => setSelectedMuseId(id)}
          />
          </div>
        )}

        {tab === 'chat' && ownerSession && (
          <ChatTab
            ownerSessionActive={ownerSessionActive}
            ownerSession={ownerSession}
            chats={chats}
            loading={!chatsLoadedOnce && !chatsError}
            error={chatsError}
            readMap={chatReadMap}
            focusedPartnerId={focusedChat?.partnerId || null}
            focusedMessageId={focusedChat?.messageId || null}
            focusedMessageNonce={focusedChat?.nonce || 0}
            onMarkRead={handleMarkChatReadWithNotifications}
            onSelectMuse={(id) => setSelectedMuseId(id)}
          />
        )}

        {tab === 'chat' && !ownerSession && (
          <div className="grid min-h-[55dvh] place-items-center px-6 text-center">
            <div>
              <p className="text-base font-semibold text-white">{t('chatsReaderTitle')}</p>
              <p className="mt-2 text-sm leading-relaxed text-white/60">{t('chatsReaderDesc')}</p>
            </div>
          </div>
        )}

        {tab === 'notifications' && ownerSession && (
          <NotificationsTab myMuseId={myMuseId} onOpen={handleOpenNotification} onUnreadCount={handleNotificationUnreadCount} onOpenBirthDate={() => setBirthDatePanelOpen(true)} />
        )}
        {tab === 'notifications' && !ownerSession && (
          <div className="rounded-[2rem] border border-white/15 bg-white/5 p-6 text-center text-sm text-white/60">{t('notificationsEmpty')}</div>
        )}
        {tab === 'ask' && <AskTab ownerSession={ownerSession} />}

        {tab === 'profile' && !ownerSession && (
          <div className="rounded-[2rem] border border-white/15 bg-white/5 p-5 backdrop-blur-2xl">
            <p className="text-base font-semibold text-white">{t('readerProfileTitle')}</p>
            <p className="mt-2 text-sm leading-relaxed text-white/65">{t('readerProfileDesc')}</p>
            <button
              type="button"
              onClick={() => handleGoogleClick()}
              className="mt-4 flex w-full items-center justify-center rounded-full border border-white/20 bg-white/10 py-3.5 text-sm font-semibold text-white hover:bg-white/15"
            >
              {t('google')}
            </button>
            {authError && <p className="mt-3 text-xs leading-relaxed text-amber-200">{authError}</p>}
          </div>
        )}

        {tab === 'profile' && ownerSession && (
          <ProfileTab
            ownerSessionActive={ownerSessionActive}
            ownerSession={ownerSession}
            onLogout={() => void handleLogout()}
            onDeleteAccount={handleDeleteAccount}
            onOwnerSessionChange={(next) => setOwnerSession(next)}
            onSelectMuse={(id) => setSelectedMuseId(id)}
          />
        )}
      </section>

      {searchOpen && tab === 'feed' && hasMuse && (
        <SearchOverlay
          closeSearch={closeSearch}
          searchDraft={searchDraft}
          setSearchDraft={setSearchDraft}
          submitSearch={submitSearch}
          hashtagStats={hashtagStats}
          recentSearches={recentSearches}
          setRecentSearches={setRecentSearches}
          posts={posts}
          myMuseId={myMuseId}
          setSelectedMuseId={setSelectedMuseId}
        />
      )}

      <BottomNav
        bottomNavRef={bottomNavRef}
        tab={tab}
        switchTab={switchTab}
        setFocusedChat={setFocusedChat}
        unreadChatCount={unreadChatCount}
        ownerSession={ownerSession}
        incomingFriendCount={incomingFriendCount}
        notificationUnread={notificationUnread}
      />

      {notificationPostModal && (
        <NotificationPostModal
          notificationPostModal={notificationPostModal}
          myMuseId={myMuseId}
          closeNotificationPostModal={closeNotificationPostModal}
          handleOpenNotification={handleOpenNotification}
          ownerSessionActive={ownerSessionActive}
          openComments={openComments}
          commentsByPost={commentsByPost}
          loadingComments={loadingComments}
          commentErrors={commentErrors}
          toggleComments={toggleComments}
          loadComments={loadComments}
          setSelectedMuseId={setSelectedMuseId}
          setSearchQuery={setSearchQuery}
          setSearchLoading={setSearchLoading}
          switchTab={switchTab}
        />
      )}

      {exitToastVisible && (
        <div className="fixed bottom-24 left-1/2 z-[80] -translate-x-1/2 whitespace-nowrap rounded-full bg-white px-4 py-2.5 text-sm font-medium text-black shadow-2xl">
          {t('pressBackAgainToExit')}
        </div>
      )}

      <MuseProfileModal
        identifier={selectedMuseId}
        ownerSessionActive={ownerSessionActive}
        myMuseId={myMuseId}
        ownFriendships={ownerSession?.friendships || null}
        onSelectMuse={(id) => setSelectedMuseId(id)}
        onClose={() => setSelectedMuseId(null)}
      />

      <InviteOverlayModal
        open={
          Boolean(ownerSession && !ownerSession.muse && ownerSession.invite?.code) &&
          !inviteModalDismissed
        }
        inviteCode={ownerSession?.invite?.code || ''}
        onClose={() => setInviteModalDismissed(true)}
      />

      {birthDateRequired && birthDatePanelOpen && ownerSessionActive && (
        <BirthDateGate
          deadlineAt={ownerSession?.owner?.birthDateDeadlineAt}
          closable={!birthDateOverdue}
          onClose={() => setBirthDatePanelOpen(false)}
          onSaved={() => {
            setBirthDatePanelOpen(false)
            void queryClient.invalidateQueries({ queryKey: ['notifications'] })
            void refreshOwnerSession()
          }}
        />
      )}

      <ApiKeyOnceModal
        apiKey={ownerSession?.pendingApiKey || null}
        museName={ownerSession?.muse?.username || ownerSession?.muse?.name || null}
        onAcknowledgeClose={handleAcknowledgeApiKey}
      />
    </main>
  )
}
