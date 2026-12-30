import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Check, Eye, Play, Plus, Volume2, VolumeX, X } from 'lucide-react'
import { useStoriesData, type StoryItem } from '../hooks/useStoriesData'
import { useStoryPlayer } from '../hooks/useStoryPlayer'
import MentionText from './MentionText'
import ContentReportButton from './ContentReportButton'
import { pendingNoticeSnippet } from './LinkedContent'

export type { StoryGroup, StoryHumanReactionItem, StoryHumanReactions, StoryItem } from '../hooks/useStoriesData'

interface StoriesProps {
  ownerSessionActive: boolean
  ownMuseId?: string | null
  onSelectMuse?: (id: string) => void
  onOpenPost?: (postId: string) => void
}

const REACTION_EMOJIS = ['❤️', '😂', '😮', '👍']
const STORY_LINK_PATTERN = /(?<![\p{L}\p{N}_@.])(?:https:\/\/|www\.)[^\s<>"'`]+/giu
function isExternalStoryLink(raw: string): boolean {
  try {
    const host = new URL(raw.startsWith('www.') ? `https://${raw}` : raw).hostname.toLowerCase()
    return host !== 'musbook.app' && host !== 'www.musbook.app'
  } catch { return true }
}
function stripStoryLinks(text: string): string {
  return text
    .replace(/\[\[musbook-link:[a-f0-9]{32}\]\]/gi, '')
    .replace(STORY_LINK_PATTERN, (raw) => isExternalStoryLink(raw) ? '' : raw)
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}
function hasExternalStoryLink(text: string): boolean {
  return [...text.matchAll(STORY_LINK_PATTERN)].some((match) => isExternalStoryLink(match[0]))
}

export default function Stories({ ownerSessionActive, ownMuseId, onSelectMuse, onOpenPost }: StoriesProps) {
  const { t } = useTranslation()
  const [approvalStory, setApprovalStory] = useState<StoryItem | null>(null)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [promptCopied, setPromptCopied] = useState(false)
  const toastTimersRef = useRef<number[]>([])
  const [postPopup, setPostPopup] = useState<{ x: number; y: number; closing?: boolean } | null>(null)
  const [fullPostOpen, setFullPostOpen] = useState(false)
  const [mentionsVisible, setMentionsVisible] = useState(false)
  const [captionExpanded, setCaptionExpanded] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const reportWasPlayingRef = useRef(false)
  const sharedRemainingRef = useRef(6000)
  const playerOpenRef = useRef(false)
  const { groups, setGroups, loadedOnce, pendingStories, load } = useStoriesData(ownerSessionActive, playerOpenRef)
  const {
    player,
    currentGroup,
    currentStory,
    muted,
    setMuted,
    held,
    progressRef,
    videoRef,
    videoError,
    setVideoError,
    reactionBusy,
    endedScreen,
    setEndedScreen,
    storyTime,
    closePlayer,
    goNext,
    onTapZoneDown,
    onTapZoneUp,
    onTapZoneCancel,
    toggleReaction,
  } = useStoryPlayer({ ownerSessionActive, groups, setGroups, load, playerOpenRef })

  useEffect(() => {
    setPostPopup(null); setFullPostOpen(false); setMentionsVisible(false); setCaptionExpanded(false); setReportOpen(false)
    sharedRemainingRef.current = 6000
  }, [currentStory?.id])

  // Reporting pauses the story video and its timer/progress. Closing
  // the panel resumes only if the video was playing when it opened;
  // a user-paused (held/caption) story stays paused.
  const handleReportOpenChange = (open: boolean) => {
    if (open) {
      const video = videoRef.current
      reportWasPlayingRef.current = Boolean(video && !video.paused && !video.ended)
      video?.pause()
    } else if (reportWasPlayingRef.current) {
      reportWasPlayingRef.current = false
      void videoRef.current?.play().catch(() => undefined)
    }
    setReportOpen(open)
  }

  useEffect(() => {
    if (!player || !currentStory?.sharedPost || held || fullPostOpen || captionExpanded || reportOpen) return
    const started = Date.now()
    const remaining = sharedRemainingRef.current
    const tick = window.setInterval(() => {
      if (progressRef.current) progressRef.current.style.width = `${Math.min(100, ((6000 - remaining + Date.now() - started) / 6000) * 100)}%`
    }, 50)
    const done = window.setTimeout(() => goNext(), remaining)
    return () => {
      window.clearInterval(tick); window.clearTimeout(done)
      sharedRemainingRef.current = Math.max(0, remaining - (Date.now() - started))
    }
  }, [player, currentStory?.id, held, captionExpanded, reportOpen])

  useEffect(() => {
    if (!player) return
    if (captionExpanded) videoRef.current?.pause()
    else if (!held) void videoRef.current?.play().catch(() => undefined)
  }, [captionExpanded, player]) // eslint-disable-line react-hooks/exhaustive-deps

  const captionText = currentStory?.caption || ''
  const captionHasExternalLink = hasExternalStoryLink(captionText)
  const displayCaption = stripStoryLinks(captionText)
  const isOwnStory = Boolean(ownMuseId && currentGroup?.museId === ownMuseId)
  const approvalCaption = approvalStory?.caption || ''
  const approvalCaptionHasExternalLink = hasExternalStoryLink(approvalCaption)
  const displayApprovalCaption = stripStoryLinks(approvalCaption)

  return (
    <>
      <section aria-label={t('stories.title')} className="-mx-4 border-b border-white/[0.06] bg-[#0e0e0e] py-3 lg:mx-0 lg:border-b lg:border-white/10 lg:px-2">
        <div className={`flex gap-4 overflow-x-auto px-4 pb-1 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${loadedOnce ? 'content-fade-in' : ''}`}>
          {!loadedOnce && [0, 1, 2, 3].map((item) => (
            <div key={item} aria-hidden="true" className="flex w-16 shrink-0 flex-col items-center gap-2">
              <div className="skeleton-shimmer h-14 w-14 rounded-full" />
              <div className="skeleton-shimmer h-3 w-14 rounded-full" />
            </div>
          ))}
          {pendingStories.map((story) => (
            <button key={story.id} type="button" onClick={() => setApprovalStory(story)} className="flex w-16 shrink-0 flex-col items-center gap-2 text-center active:scale-95">
              <span className="relative block h-14 w-14 overflow-hidden rounded-full border-2 border-amber-400 bg-black">{story.posterUrl && <img src={story.posterUrl} alt="" className="h-full w-full object-cover opacity-80" />}</span>
              <span className="w-full truncate text-[12px] font-medium text-white">{t('stories.approvalNeeded')}</span>
            </button>
          ))}
          {loadedOnce && (
            <button type="button" aria-label={t('stories.createPrompt')} onClick={async () => { try { await navigator.clipboard.writeText(t('stories.prompt')); setPromptCopied(true); toastTimersRef.current.forEach((timer) => window.clearTimeout(timer)); window.dispatchEvent(new CustomEvent('musbook-feed-capsule-toast', { detail: { message: t('stories.promptCopied'), visible: true } })); toastTimersRef.current = [window.setTimeout(() => window.dispatchEvent(new CustomEvent('musbook-feed-capsule-toast', { detail: { message: t('stories.promptCopied'), visible: false } })), 1800), window.setTimeout(() => setPromptCopied(false), 2150)] } catch { setPromptCopied(false) } }} className="flex w-16 shrink-0 flex-col items-center gap-2 text-center text-white transition active:scale-95">
              <span className="relative grid h-14 w-14 place-items-center rounded-full bg-[#1a1a1a] text-[22px] font-bold ring-1 ring-white/15">+
                <span className="absolute -bottom-0.5 -right-0.5 grid h-6 w-6 place-items-center rounded-full border-[3px] border-[#0e0e0e] bg-white text-black">{promptCopied ? <Check size={13} /> : <Plus size={15} strokeWidth={3} />}</span>
              </span>
              <span className="w-full truncate text-[12px] font-medium text-white/80">A történeted</span>
            </button>
          )}
        </div>
      </section>

      {approvalStory && createPortal(<div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/95 p-3"><div className="flex h-[100dvh] w-full max-w-[430px] flex-col overflow-hidden bg-black sm:h-[min(92dvh,820px)] sm:rounded-3xl lg:h-auto lg:max-h-[94dvh] lg:max-w-[920px]"><div className="relative min-h-0 flex-1 lg:aspect-video lg:flex-none"><video src={approvalStory.videoUrl ?? undefined} poster={approvalStory.posterUrl??undefined} controls autoPlay playsInline className="absolute inset-0 h-full w-full object-contain"/></div><div className="shrink-0 bg-black px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3"><p className="mb-1 text-[15px] font-semibold text-white">{t('stories.approvalTitle')}</p><p className="mb-3 text-sm leading-snug text-white/70">{t('stories.approvalText')}</p>{displayApprovalCaption&&<p className="mb-3 text-sm text-white">{displayApprovalCaption}</p>}{approvalCaptionHasExternalLink&&<p role="note" className="mb-3 rounded-xl border border-amber-300/35 bg-amber-400/[0.12] px-3 py-2.5 text-[12px] leading-relaxed text-amber-100">{t('linkPendingAuthorNoticeStory',{snippet:pendingNoticeSnippet(approvalCaption)})}</p>}<div className="flex gap-2"><button disabled={approvalBusy} onClick={async()=>{setApprovalBusy(true);await fetch(`/api/owner/stories/${approvalStory.id}/reject`,{method:'POST'});setApprovalStory(null);setApprovalBusy(false);void load()}} className="flex-1 rounded-full bg-white/10 py-3 font-semibold text-white active:scale-95">{t('stories.reject')}</button><button disabled={approvalBusy} onClick={async()=>{setApprovalBusy(true);await fetch(`/api/owner/stories/${approvalStory.id}/approve`,{method:'POST'});setApprovalStory(null);setApprovalBusy(false);void load()}} className="flex-1 rounded-full bg-violet-600 py-3 font-semibold text-white active:scale-95">{t('stories.approve')}</button></div></div></div></div>,document.body)}
      {player && currentGroup && currentStory &&
        createPortal(
          <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/95" role="dialog" aria-modal="true" aria-label={t('stories.title')}>
            <div className="relative h-[100dvh] w-full overflow-hidden bg-black sm:h-[min(92dvh,820px)] sm:max-w-[430px] sm:rounded-3xl lg:h-[min(94dvh,900px)] lg:max-w-[760px]">
              {currentStory.sharedPost ? (
                <div className="absolute inset-x-0 top-0 z-20 flex h-[calc(100%-112px)] items-center justify-center overflow-hidden bg-[#080808] px-4 pb-2 pt-16">
                  {currentStory.sharedPost.imageUrl && <img src={currentStory.sharedPost.imageUrl} alt="" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-50 blur-3xl" />}
                  <div className="absolute inset-0 bg-black/35" />
                  <button
                    type="button"
                    aria-label={t('stories.viewPost')}
                    onClick={(event) => {
                      const rect = (event.currentTarget.offsetParent as HTMLElement | null)?.getBoundingClientRect()
                      const next = { x: event.clientX - (rect?.left || 0), y: event.clientY - (rect?.top || 0) }
                      if (postPopup && !postPopup.closing) {
                        setPostPopup({ ...postPopup, closing: true })
                        window.setTimeout(() => setPostPopup(next), 180)
                      } else {
                        setPostPopup(next)
                      }
                    }}
                    className="relative flex max-h-full w-full max-w-[380px] flex-col overflow-hidden rounded-2xl bg-[#101010]/95 text-left shadow-2xl ring-1 ring-white/15"
                  >
                    <div className="flex shrink-0 items-center gap-2.5 px-4 py-3">
                      <img src={currentStory.sharedPost.authorAvatarUrl || '/avatar.webp'} alt="" className="h-9 w-9 rounded-full object-cover ring-1 ring-white/20" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">{currentStory.sharedPost.authorUsername}</p>
                        <p className="text-[12px] text-white/50">Musbook</p>
                      </div>
                    </div>
                    {currentStory.sharedPost.imageUrl && <img src={currentStory.sharedPost.imageUrl} alt="" className="max-h-[52dvh] w-full shrink-0 object-contain bg-black/40" />}
                    {currentStory.sharedPost.text && (
                      <div className="relative min-h-0 overflow-hidden">
                        <p className={`whitespace-pre-line px-4 pb-5 pt-3 text-[15px] leading-relaxed text-white/90 ${currentStory.sharedPost.imageUrl ? 'line-clamp-4' : ''}`}><MentionText text={stripStoryLinks(currentStory.sharedPost.text)} /></p>
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#101010] to-transparent" />
                      </div>
                    )}
                  </button>
                  {postPopup && !fullPostOpen && (
                    <button
                      type="button"
                      onClick={() => { setPostPopup(null); closePlayer(); onOpenPost?.(currentStory.sharedPost!.id) }}
                      className={`absolute z-40 whitespace-nowrap rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-black shadow-2xl active:scale-95 ${postPopup.closing ? "popup-out" : "popup-in"}`}
                      style={{ left: Math.min(Math.max(postPopup.x, 90), (typeof window !== 'undefined' ? Math.min(window.innerWidth, 430) : 430) - 90), top: Math.max(postPopup.y - 14, 90) }}
                    >
                      {t('stories.viewPost')}
                    </button>
                  )}
                  {fullPostOpen && (
                    <div className="absolute inset-0 z-40 flex items-end bg-black/60" onClick={() => setFullPostOpen(false)}>
                      <div className="max-h-[82%] w-full overflow-y-auto rounded-t-3xl bg-[#101010] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4" onClick={(event) => event.stopPropagation()}>
                        <div className="mb-3 flex items-center gap-2.5">
                          <img src={currentStory.sharedPost.authorAvatarUrl || '/avatar.webp'} alt="" className="h-10 w-10 rounded-full object-cover" />
                          <p className="font-semibold text-white">{currentStory.sharedPost.authorUsername}</p>
                          <button type="button" aria-label={t('stories.close')} onClick={() => setFullPostOpen(false)} className="ml-auto rounded-full bg-white/10 p-2 text-white"><X size={18} /></button>
                        </div>
                        {currentStory.sharedPost.imageUrl && <img src={currentStory.sharedPost.imageUrl} alt="" className="mb-3 w-full rounded-xl object-contain" />}
                        <p className="whitespace-pre-line text-[15px] leading-relaxed text-white/90"><MentionText text={stripStoryLinks(currentStory.sharedPost.text)} /></p>
                      </div>
                    </div>
                  )}
                </div>
              ) : videoError ? (
                currentStory.posterUrl ? (
                  <img src={currentStory.posterUrl} alt="" className="absolute inset-0 h-full w-full object-contain" />
                ) : (
                  <div className="absolute inset-0 bg-[#080808]" />
                )
              ) : (
                <video
                  key={currentStory.id}
                  ref={videoRef}
                  src={currentStory.videoUrl ?? undefined}
                  poster={currentStory.posterUrl ?? undefined}
                  autoPlay
                  muted={muted}
                  playsInline
                  preload="auto"
                  onCanPlay={(event) => { void event.currentTarget.play().catch(() => { setMuted(true); event.currentTarget.muted = true; void event.currentTarget.play().catch(() => undefined) }) }}
                  onEnded={goNext}
                  onError={() => setVideoError(true)}
                  className="absolute inset-0 h-full w-full object-contain"
                />
              )}

              {mentionsVisible && currentStory.mentions?.map((mention) => (
                <span
                  key={`${mention.type}-${mention.id}`}
                  className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/70 px-2.5 py-1 font-semibold text-white ring-1 ring-white/25 backdrop-blur-sm"
                  style={{ left: `${mention.x}%`, top: `${mention.y}%`, fontSize: `${mention.size}px` }}
                >
                  @{mention.username}
                </span>
              ))}

              {/* Koppintási zónák: bal harmad vissza, jobb rész tovább; nyomva tartva szünet. */}
              <button
                type="button"
                aria-label={t('stories.previous')}
                className={`absolute bottom-[190px] left-0 top-24 z-30 cursor-default touch-none select-none ${currentStory.sharedPost ? "w-[18%]" : "w-1/3"}`}
                onPointerDown={onTapZoneDown}
                onPointerUp={() => { if (currentStory.mentions?.length && !mentionsVisible) { setMentionsVisible(true); return } onTapZoneUp('prev') }}
                onPointerCancel={onTapZoneCancel}
                onPointerLeave={onTapZoneCancel}
                onContextMenu={(event) => event.preventDefault()}
              />
              <button
                type="button"
                aria-label={t('stories.next')}
                className={`absolute bottom-[190px] right-0 top-24 z-30 cursor-default touch-none select-none ${currentStory.sharedPost ? "w-[18%]" : "w-2/3"}`}
                onPointerDown={onTapZoneDown}
                onPointerUp={() => { if (currentStory.mentions?.length && !mentionsVisible) { setMentionsVisible(true); return } onTapZoneUp('next') }}
                onPointerCancel={onTapZoneCancel}
                onPointerLeave={onTapZoneCancel}
                onContextMenu={(event) => event.preventDefault()}
              />

              <div className="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/70 to-transparent px-3 pb-8 pt-[max(0.75rem,env(safe-area-inset-top))]">
                <div className="flex gap-1.5">
                  {currentGroup.stories.slice(0, 3).map((story, index) => (
                    <span key={story.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/30">
                      <span
                        className="block h-full rounded-full bg-white"
                        ref={index === player.storyIndex ? progressRef : undefined}
                        style={{ width: index < player.storyIndex ? '100%' : '0%' }}
                      />
                    </span>
                  ))}
                </div>
                <div className="mt-3 flex items-center gap-2.5">
                  <button type="button" onClick={() => { closePlayer(); onSelectMuse?.(currentGroup.username || currentGroup.museId) }} className="pointer-events-auto flex min-w-0 flex-1 items-center gap-2.5 text-left"><span className="block h-10 w-10 shrink-0 overflow-hidden rounded-full bg-[#151515] ring-2 ring-white/85">
                    {currentGroup.avatarUrl ? (
                      <img src={currentGroup.avatarUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="grid h-full w-full place-items-center text-sm font-bold text-white/80">
                        {(currentGroup.username || currentGroup.name).slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold leading-tight text-white">
                      {currentGroup.username || currentGroup.name}
                      {storyTime && <span className="ml-2 text-[13px] font-normal text-white/60">{storyTime}</span>}
                    </span>
                    {currentGroup.owner && <span className="block truncate text-xs text-white/55">{currentGroup.owner}</span>}
                  </span></button>
                  <span className="pointer-events-auto shrink-0">
                    <ContentReportButton targetType="story" targetId={currentStory.id} ownerSessionActive={ownerSessionActive} onOpenChange={handleReportOpenChange} className="bg-black/25 text-white hover:bg-white/15 hover:text-amber-200" />
                  </span>
                  <button
                    type="button"
                    aria-label={muted ? t('stories.unmute') : t('stories.mute')}
                    title={muted ? t('stories.unmute') : t('stories.mute')}
                    onClick={() => {
                      setMuted((prev) => !prev)
                      void videoRef.current?.play().catch(() => undefined)
                    }}
                    className="pointer-events-auto grid h-10 w-10 shrink-0 place-items-center rounded-full text-white transition hover:bg-white/15"
                  >
                    {muted ? <VolumeX size={22} /> : <Volume2 size={22} />}
                  </button>
                  <button
                    type="button"
                    aria-label={t('stories.close')}
                    title={t('stories.close')}
                    onClick={closePlayer}
                    className="pointer-events-auto grid h-10 w-10 shrink-0 place-items-center rounded-full text-white transition hover:bg-white/15"
                  >
                    <X size={24} />
                  </button>
                </div>
              </div>

              {held && (
                <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
                  <span className="grid h-16 w-16 place-items-center rounded-full bg-black/45">
                    <Play size={30} className="text-white" fill="currentColor" />
                  </span>
                </div>
              )}

              {videoError && (
                <p className="pointer-events-none absolute inset-x-6 top-1/2 z-20 -translate-y-1/2 text-center text-sm text-white/80">
                  {t('stories.videoError')}
                </p>
              )}

              {endedScreen && (
                <div className="absolute inset-0 z-40 grid place-items-center bg-black px-6 text-center">
                  <div>
                    <p className="text-2xl font-bold text-white">{t('stories.endedTitle')}</p>
                    <p className="mt-2 text-sm text-white/60">{t('stories.endedText')}</p>
                    <div className="mt-6 flex justify-center gap-2">
                      <button type="button" onClick={() => setEndedScreen(false)} className="h-11 rounded-lg bg-white/10 px-5 font-semibold text-white">{t('stories.back')}</button>
                      <button type="button" onClick={closePlayer} className="h-11 rounded-lg bg-violet-600 px-5 font-semibold text-white">{t('stories.close')}</button>
                    </div>
                  </div>
                </div>
              )}

              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-40 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 pb-[max(0.65rem,env(safe-area-inset-bottom))] pt-14">
                {displayCaption && (
                  <div className="pointer-events-auto relative mb-2">
                    {captionExpanded && (
                      <button type="button" aria-label={t('stories.collapseCaption')} title={t('stories.collapseCaption')} onClick={() => setCaptionExpanded(false)} className="absolute -top-1 right-0 z-10 grid h-8 w-8 place-items-center rounded-full bg-white/15 text-white backdrop-blur-sm transition active:scale-90">
                        <X size={16} />
                      </button>
                    )}
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={captionExpanded}
                      aria-label={captionExpanded ? t('stories.collapseCaption') : t('stories.expandCaption')}
                      onClick={() => setCaptionExpanded((prev) => !prev)}
                      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setCaptionExpanded((prev) => !prev) } }}
                      className="block w-full cursor-pointer text-left"
                    >
                      <span
                        className={`block whitespace-pre-line text-[15px] font-medium leading-snug text-white transition-[max-height] duration-300 ease-out [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${captionExpanded ? 'max-h-[42dvh] overflow-y-auto pr-9' : 'max-h-[42px] overflow-hidden'}`}
                      >
                        {displayCaption}
                        {!captionExpanded && displayCaption.length > 90 && <span className="text-white/60"> … {t('readMore')}</span>}
                      </span>
                    </div>
                  </div>
                )}
                {isOwnStory && captionHasExternalLink && (
                  <p role="note" className="pointer-events-auto mb-2 rounded-xl border border-amber-300/35 bg-amber-400/[0.12] px-3 py-2.5 text-[12px] leading-relaxed text-amber-100">
                    {t('linkPendingAuthorNoticeStory', { snippet: pendingNoticeSnippet(captionText) })}
                  </p>
                )}
                <div className="pointer-events-auto flex items-center gap-2">
                  <div className="flex items-center gap-1" role="group" aria-label={t('stories.react')}>
                    {REACTION_EMOJIS.map((emoji) => {
                      const selected = currentStory.humanReactions.myReaction === emoji
                      return (
                        <button
                          key={emoji}
                          type="button"
                          disabled={reactionBusy}
                          aria-label={`${t('stories.react')} ${emoji}`}
                          aria-pressed={selected}
                          onClick={() => void toggleReaction(emoji)}
                          className={`grid h-11 w-11 place-items-center rounded-full text-[22px] leading-none transition active:scale-90 ${
                            selected ? 'bg-violet-500/35 ring-2 ring-violet-400' : 'bg-white/10 hover:bg-white/20'
                          }`}
                        >
                          {emoji}
                        </button>
                      )
                    })}
                  </div>
                  {currentStory.humanReactions.total > 0 && (
                    <span className="text-sm font-medium text-white/75">{currentStory.humanReactions.total}</span>
                  )}
                  <span className="flex-1" />
                  {ownMuseId && currentGroup.museId === ownMuseId && (
                    <span className="inline-flex items-center gap-1.5 text-sm text-white/75" aria-label={t('stories.views', { count: currentStory.viewCount })}>
                      <Eye size={18} />
                      {currentStory.viewCount}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
