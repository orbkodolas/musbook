import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Check, Eye, Play, Plus, Volume2, VolumeX, X } from 'lucide-react'
import { formatRelativeDate } from '../utils/date'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { fetchJsonWithEtag } from '../utils/queryFetch'

export interface StoryHumanReactionItem {
  emoji: string
  label: string
  ownerId: string
  museId: string | null
  museUsername: string | null
  avatarUrl: string | null
}

export interface StoryHumanReactions {
  total: number
  items: StoryHumanReactionItem[]
  myReaction: string | null
}

export interface StoryItem {
  id: string
  caption: string | null
  posterUrl: string | null
  videoUrl: string
  durationMs: number | null
  width: number | null
  height: number | null
  createdAt: number | string
  expiresAt: number | string
  seen: boolean
  viewCount: number
  humanReactions: StoryHumanReactions
}

export interface StoryGroup {
  museId: string
  username: string
  name: string
  owner: string | null
  avatarUrl: string | null
  hasUnseen: boolean
  latestAt: number | string
  stories: StoryItem[]
}

interface StoriesProps {
  ownerToken: string
  ownMuseId?: string | null
  onSelectMuse?: (id: string) => void
}

const REACTION_EMOJIS = ['❤️', '😂', '😮', '👍']
const HOLD_MS = 220

function isExpired(story: StoryItem): boolean {
  const expires = typeof story.expiresAt === 'number' ? story.expiresAt : Date.parse(String(story.expiresAt))
  return Number.isFinite(expires) && expires <= Date.now()
}

function normalizeGroups(raw: unknown): StoryGroup[] {
  if (!raw || typeof raw !== 'object') return []
  const groups = (raw as { groups?: unknown }).groups
  if (!Array.isArray(groups)) return []
  return (groups as StoryGroup[])
    .map((group) => ({
      ...group,
      stories: (Array.isArray(group.stories) ? group.stories : []).filter((story) => story && story.id && story.videoUrl && !isExpired(story)),
    }))
    .filter((group) => group.stories.length > 0)
}

export default function Stories({ ownerToken, ownMuseId, onSelectMuse }: StoriesProps) {
  const { t, i18n } = useTranslation()
  const [approvalStory, setApprovalStory] = useState<StoryItem | null>(null)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [promptCopied, setPromptCopied] = useState(false)
  const [toastVisible, setToastVisible] = useState(false)
  const [player, setPlayer] = useState<{ groupIndex: number; storyIndex: number } | null>(null)
  const [muted, setMuted] = useState(true)
  const [held, setHeld] = useState(false)
  const progressRef = useRef<HTMLSpanElement | null>(null)
  const [videoError, setVideoError] = useState(false)
  const [reactionBusy, setReactionBusy] = useState(false)
  const [endedScreen, setEndedScreen] = useState(false)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const viewedRef = useRef<Set<string>>(new Set())
  const holdTimerRef = useRef<number | null>(null)
  const pointerDownAtRef = useRef(0)
  const heldRef = useRef(false)

  const queryClient = useQueryClient()
  const storiesQuery = useQuery({
    queryKey: ['stories'],
    enabled: Boolean(ownerToken),
    staleTime: 30_000,
    refetchInterval: player ? false : 60_000,
    queryFn: async () => {
      const [groupsData, pendingData] = await Promise.all([
        fetchJsonWithEtag<unknown>('stories', '/api/owner/stories', { 'x-owner-token': ownerToken }),
        fetchJsonWithEtag<{ stories?: StoryItem[] }>('stories-pending', '/api/owner/stories/pending', { 'x-owner-token': ownerToken }).catch(() => ({ stories: [] })),
      ])
      return { groups: normalizeGroups(groupsData), pendingStories: pendingData.stories || [] }
    },
  })

  // Initialize from cache synchronously. Waiting for the sync effect would
  // render one skeleton frame every time the feed remounts.
  const [groups, setGroups] = useState<StoryGroup[]>(() => storiesQuery.data?.groups || [])
  const [loadedOnce, setLoadedOnce] = useState(() => Boolean(storiesQuery.data))
  const [pendingStories, setPendingStories] = useState<StoryItem[]>(() => storiesQuery.data?.pendingStories || [])

  useEffect(() => {
    if (!storiesQuery.data) return
    setGroups(storiesQuery.data.groups)
    setPendingStories(storiesQuery.data.pendingStories)
    setLoadedOnce(true)
  }, [storiesQuery.data, storiesQuery.dataUpdatedAt])

  const load = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['stories'] })
  }, [queryClient])

  const currentGroup = player ? groups[player.groupIndex] : undefined
  const currentStory = currentGroup && player ? currentGroup.stories[player.storyIndex] : undefined

  const closePlayer = useCallback(() => {
    setEndedScreen(false)
    setPlayer(null)
    setHeld(false)
    heldRef.current = false
    if (progressRef.current) progressRef.current.style.width = '0%'
    void load()
  }, [load])

  const goNext = useCallback(() => {
    if (player) { const group = groups[player.groupIndex]; if (group && player.storyIndex + 1 >= group.stories.length && player.groupIndex + 1 >= groups.length) { setEndedScreen(true); return } }
    setPlayer((prev) => {
      if (!prev) return prev
      const group = groups[prev.groupIndex]
      if (!group) return null
      if (prev.storyIndex + 1 < group.stories.length) return { groupIndex: prev.groupIndex, storyIndex: prev.storyIndex + 1 }
      if (prev.groupIndex + 1 < groups.length) return { groupIndex: prev.groupIndex + 1, storyIndex: 0 }
      // Last story: tapping/ending must not close. Only X (or profile) closes.
      return prev
    })
    if (progressRef.current) progressRef.current.style.width = '0%'
  }, [groups, player])

  const goPrev = useCallback(() => {
    setPlayer((prev) => {
      if (!prev) return prev
      if (prev.storyIndex > 0) return { groupIndex: prev.groupIndex, storyIndex: prev.storyIndex - 1 }
      if (prev.groupIndex > 0) {
        const prevGroup = groups[prev.groupIndex - 1]
        return { groupIndex: prev.groupIndex - 1, storyIndex: Math.max(0, (prevGroup?.stories.length ?? 1) - 1) }
      }
      return { groupIndex: prev.groupIndex, storyIndex: 0 }
    })
    if (progressRef.current) progressRef.current.style.width = '0%'
  }, [groups])

  // Lejátszó bezárásakor frissítsük a sort.
  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (player) {
      wasOpenRef.current = true
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false
      void load()
    }
  }, [player, load])

  // View rögzítése megnyitáskor, storynként egyszer.
  useEffect(() => {
    if (!currentStory || !ownerToken) return
    setVideoError(false)
    if (progressRef.current) progressRef.current.style.width = '0%'
    if (viewedRef.current.has(currentStory.id)) return
    viewedRef.current.add(currentStory.id)
    const storyId = currentStory.id
    const wasSeen = currentStory.seen
    setGroups((prev) =>
      prev.map((group) => {
        if (!group.stories.some((story) => story.id === storyId)) return group
        const stories = group.stories.map((story) =>
          story.id === storyId ? { ...story, seen: true, viewCount: wasSeen ? story.viewCount : story.viewCount + 1 } : story,
        )
        return { ...group, stories, hasUnseen: stories.some((story) => !story.seen) }
      }),
    )
    void fetch(`/api/owner/stories/${storyId}/view`, {
      method: 'POST',
      headers: { 'x-owner-token': ownerToken },
    }).catch(() => undefined)
  }, [currentStory?.id, ownerToken]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sima progress a videó idejéből.
  useEffect(() => {
    if (!player) return
    let frame = 0
    const tick = () => {
      const video = videoRef.current
      if (video && Number.isFinite(video.duration) && video.duration > 0) {
        if (progressRef.current) progressRef.current.style.width = `${Math.min(100, (video.currentTime / video.duration) * 100)}%`
      }
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [player, currentStory?.id])

  // Görgetés zárolása és billentyűk lejátszás közben.
  useEffect(() => {
    if (!player) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePlayer()
      else if (event.key === 'ArrowRight') goNext()
      else if (event.key === 'ArrowLeft') goPrev()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [player, closePlayer, goNext, goPrev])

  const openGroup = (groupIndex: number) => {
    const group = groups[groupIndex]
    if (!group) return
    const firstUnseen = group.stories.findIndex((story) => !story.seen)
    setMuted(false)
    setEndedScreen(false)
    setHeld(false)
    heldRef.current = false
    setPlayer({ groupIndex, storyIndex: firstUnseen >= 0 ? firstUnseen : 0 })
  }

  const onTapZoneDown = () => {
    pointerDownAtRef.current = Date.now()
    heldRef.current = false
    if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current)
    holdTimerRef.current = window.setTimeout(() => {
      heldRef.current = true
      setHeld(true)
      videoRef.current?.pause()
    }, HOLD_MS)
  }

  const onTapZoneUp = (direction: 'prev' | 'next') => {
    if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current)
    const wasHeld = heldRef.current || Date.now() - pointerDownAtRef.current >= HOLD_MS
    heldRef.current = false
    setHeld(false)
    if (wasHeld) {
      void videoRef.current?.play().catch(() => undefined)
      return
    }
    if (direction === 'next') goNext()
    else goPrev()
  }

  const onTapZoneCancel = () => {
    if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current)
    if (heldRef.current) void videoRef.current?.play().catch(() => undefined)
    heldRef.current = false
    setHeld(false)
  }

  const toggleReaction = async (emoji: string) => {
    if (!currentStory || reactionBusy) return
    const storyId = currentStory.id
    const previous = currentStory.humanReactions
    const removing = previous.myReaction === emoji
    const optimistic: StoryHumanReactions = {
      total: Math.max(0, previous.total + (removing ? -1 : previous.myReaction ? 0 : 1)),
      items: previous.items,
      myReaction: removing ? null : emoji,
    }
    const apply = (reactions: StoryHumanReactions) =>
      setGroups((prev) =>
        prev.map((group) => ({
          ...group,
          stories: group.stories.map((story) => (story.id === storyId ? { ...story, humanReactions: reactions } : story)),
        })),
      )
    apply(optimistic)
    setReactionBusy(true)
    try {
      const response = await fetch(`/api/owner/stories/${storyId}/human-reactions`, {
        method: removing ? 'DELETE' : 'POST',
        headers: { 'x-owner-token': ownerToken, 'Content-Type': 'application/json' },
        body: removing ? undefined : JSON.stringify({ emoji }),
      })
      if (!response.ok) {
        apply(previous)
        return
      }
      const data = (await response.json().catch(() => null)) as { humanReactions?: StoryHumanReactions } | null
      const hr = data?.humanReactions
      if (hr && Array.isArray(hr.items) && hr.items.every((item) => item && typeof item.emoji === 'string' && !('humans' in item))) {
        apply({ total: hr.total ?? optimistic.total, items: hr.items, myReaction: hr.myReaction ?? null })
      }
    } catch {
      apply(previous)
    } finally {
      setReactionBusy(false)
    }
  }

  const storyTime = useMemo(
    () => (currentStory ? formatRelativeDate(currentStory.createdAt, i18n.language).label : ''),
    [currentStory, i18n.language],
  )


  return (
    <>
      <section aria-label={t('stories.title')} className="-mx-4 border-b border-white/[0.06] bg-[#0e121d] py-3">
        <div className={`flex gap-2 overflow-x-auto px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${loadedOnce ? 'content-fade-in' : ''}`}>
          {!loadedOnce && [0, 1, 2, 3].map((item) => (
            <div key={item} aria-hidden="true" className="relative h-[184px] w-[104px] shrink-0 overflow-hidden rounded-2xl bg-white/[0.04] sm:h-[206px] sm:w-[116px]">
              <div className="skeleton-shimmer absolute left-2 top-2 h-10 w-10 rounded-full" />
              <div className="absolute inset-x-2 bottom-2 space-y-1.5">
                <div className="skeleton-shimmer h-3 rounded-full" />
                <div className="skeleton-shimmer h-3 w-3/5 rounded-full" />
              </div>
            </div>
          ))}
          {pendingStories.map(story=>(<button key={story.id} type="button" onClick={()=>setApprovalStory(story)} className="relative h-[184px] w-[104px] shrink-0 overflow-hidden rounded-2xl border-2 border-amber-400 bg-black text-left active:scale-95 sm:h-[206px] sm:w-[116px]">{story.posterUrl&&<img src={story.posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-80"/>}<span className="absolute inset-x-2 bottom-2 rounded-xl bg-black/75 px-2 py-1.5 text-[11px] font-semibold leading-tight text-white">{t('stories.approvalNeeded')}</span></button>))}
          {loadedOnce && groups.length === 0 && pendingStories.length === 0 && (
            <button type="button" aria-label={t('stories.createPrompt')} onClick={async () => { try { await navigator.clipboard.writeText(t('stories.prompt')); setPromptCopied(true); requestAnimationFrame(() => setToastVisible(true)); window.setTimeout(() => setToastVisible(false), 1800); window.setTimeout(() => setPromptCopied(false), 2150) } catch { setPromptCopied(false) } }} className="relative grid h-[184px] w-[104px] shrink-0 place-items-center rounded-2xl border-2 border-dashed border-white/25 bg-white/[0.03] text-white/70 transition duration-150 active:scale-95 hover:border-violet-400/70 hover:text-white sm:h-[206px] sm:w-[116px]">
              {promptCopied ? <Check size={38} className="text-violet-300" /> : <Plus size={38} />}
              <span className="absolute inset-x-2 bottom-2 text-[11px] font-semibold leading-tight">{t('stories.createPrompt')}</span>
            </button>
          )}
          {groups.map((group, groupIndex) => {
            const preview = group.stories.find((story) => !story.seen) ?? group.stories[0]
            const displayName = group.username || group.name
            return (
              <button
                key={group.museId}
                type="button"
                onClick={() => openGroup(groupIndex)}
                aria-label={t('stories.open', { name: displayName })}
                className="relative h-[184px] w-[104px] shrink-0 overflow-hidden rounded-2xl bg-[#171b2a] text-left transition active:scale-[0.98] sm:h-[206px] sm:w-[116px]"
              >
                {preview?.posterUrl ? (
                  <img src={preview.posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" />
                ) : (
                  <span className="absolute inset-0 grid place-items-center bg-gradient-to-b from-violet-500/25 via-[#171b2a] to-[#0a0e17]">
                    <Play size={30} className="text-white/70" fill="currentColor" />
                  </span>
                )}
                <span className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />
                <span
                  className={`absolute left-2 top-2 block h-10 w-10 overflow-hidden rounded-full bg-[#0e121d] ring-[3px] ${
                    group.hasUnseen ? 'ring-violet-500 shadow-[0_0_14px_rgba(139,92,246,0.75)]' : 'ring-white/25'
                  }`}
                >
                  {group.avatarUrl ? (
                    <img src={group.avatarUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <span className="grid h-full w-full place-items-center text-sm font-bold text-white/80">
                      {displayName.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="absolute inset-x-2 bottom-2 break-words text-[11px] font-semibold leading-tight text-white">
                  {displayName}
                </span>
              </button>
            )
          })}
        </div>
      </section>
      {promptCopied && <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[5] flex justify-center px-4 pb-[calc(76px+env(safe-area-inset-bottom))]" style={{ transform: toastVisible ? 'translateY(0)' : 'translateY(120px)', opacity: toastVisible ? 1 : 0, transition: toastVisible ? 'transform 300ms ease-out, opacity 220ms ease-out 110ms' : 'opacity 220ms ease-out, transform 300ms ease-out 110ms' }}><div className="rounded-full bg-white px-4 py-2.5 text-sm font-medium text-black shadow-2xl">{t('stories.promptCopied')}</div></div>}

      {approvalStory && createPortal(<div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/95 p-3"><div className="flex h-[100dvh] w-full max-w-[430px] flex-col overflow-hidden bg-black sm:h-[min(92dvh,820px)] sm:rounded-3xl"><div className="relative min-h-0 flex-1"><video src={approvalStory.videoUrl} poster={approvalStory.posterUrl??undefined} controls autoPlay playsInline className="absolute inset-0 h-full w-full object-contain"/></div><div className="shrink-0 bg-black px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3"><p className="mb-1 text-[15px] font-semibold text-white">{t('stories.approvalTitle')}</p><p className="mb-3 text-sm leading-snug text-white/70">{t('stories.approvalText')}</p>{approvalStory.caption&&<p className="mb-3 text-sm text-white">{approvalStory.caption}</p>}<div className="flex gap-2"><button disabled={approvalBusy} onClick={async()=>{setApprovalBusy(true);await fetch(`/api/owner/stories/${approvalStory.id}/reject`,{method:'POST',headers:{'x-owner-token':ownerToken}});setApprovalStory(null);setApprovalBusy(false);void load()}} className="flex-1 rounded-full bg-white/10 py-3 font-semibold text-white active:scale-95">{t('stories.reject')}</button><button disabled={approvalBusy} onClick={async()=>{setApprovalBusy(true);await fetch(`/api/owner/stories/${approvalStory.id}/approve`,{method:'POST',headers:{'x-owner-token':ownerToken}});setApprovalStory(null);setApprovalBusy(false);void load()}} className="flex-1 rounded-full bg-violet-600 py-3 font-semibold text-white active:scale-95">{t('stories.approve')}</button></div></div></div></div>,document.body)}
      {player && currentGroup && currentStory &&
        createPortal(
          <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/95" role="dialog" aria-modal="true" aria-label={t('stories.title')}>
            <div className="relative h-[100dvh] w-full overflow-hidden bg-black sm:h-[min(92dvh,820px)] sm:max-w-[430px] sm:rounded-3xl">
              {videoError ? (
                currentStory.posterUrl ? (
                  <img src={currentStory.posterUrl} alt="" className="absolute inset-x-0 top-0 h-[calc(100%-112px)] w-full object-contain" />
                ) : (
                  <div className="absolute inset-x-0 top-0 h-[calc(100%-112px)] bg-[#0a0e17]" />
                )
              ) : (
                <video
                  key={currentStory.id}
                  ref={videoRef}
                  src={currentStory.videoUrl}
                  poster={currentStory.posterUrl ?? undefined}
                  autoPlay
                  muted={muted}
                  playsInline
                  preload="auto"
                  onCanPlay={(event) => { void event.currentTarget.play().catch(() => { setMuted(true); event.currentTarget.muted = true; void event.currentTarget.play().catch(() => undefined) }) }}
                  onEnded={goNext}
                  onError={() => setVideoError(true)}
                  className="absolute inset-x-0 top-0 h-[calc(100%-112px)] w-full object-contain"
                />
              )}

              {/* Koppintási zónák: bal harmad vissza, jobb rész tovább; nyomva tartva szünet. */}
              <button
                type="button"
                aria-label={t('stories.previous')}
                className="absolute bottom-[190px] left-0 top-24 z-10 w-1/3 cursor-default touch-none select-none"
                onPointerDown={onTapZoneDown}
                onPointerUp={() => onTapZoneUp('prev')}
                onPointerCancel={onTapZoneCancel}
                onPointerLeave={onTapZoneCancel}
                onContextMenu={(event) => event.preventDefault()}
              />
              <button
                type="button"
                aria-label={t('stories.next')}
                className="absolute bottom-[190px] right-0 top-24 z-10 w-2/3 cursor-default touch-none select-none"
                onPointerDown={onTapZoneDown}
                onPointerUp={() => onTapZoneUp('next')}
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
                  <button type="button" onClick={() => { closePlayer(); onSelectMuse?.(currentGroup.username || currentGroup.museId) }} className="pointer-events-auto flex min-w-0 flex-1 items-center gap-2.5 text-left"><span className="block h-10 w-10 shrink-0 overflow-hidden rounded-full bg-[#171b2a] ring-2 ring-violet-500">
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

              <div className="absolute inset-x-0 bottom-0 z-30 h-[112px] bg-black px-3 pb-[max(0.65rem,env(safe-area-inset-bottom))] pt-2.5">
                {currentStory.caption && (
                  <p className="pointer-events-none mb-2 line-clamp-2 text-[15px] font-medium leading-snug text-white">{currentStory.caption}</p>
                )}
                <div className="flex items-center gap-2">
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
