import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { formatRelativeDate } from '../utils/date'
import type { StoryGroup, StoryHumanReactions } from './useStoriesData'

const HOLD_MS = 220

export function useStoryPlayer({
  ownerToken,
  groups,
  setGroups,
  load,
  playerOpenRef,
}: {
  ownerToken: string
  groups: StoryGroup[]
  setGroups: Dispatch<SetStateAction<StoryGroup[]>>
  load: () => Promise<void>
  playerOpenRef: MutableRefObject<boolean>
}) {
  const { i18n } = useTranslation()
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

  useEffect(() => {
    playerOpenRef.current = Boolean(player)
  }, [player, playerOpenRef])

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


  return {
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
    openGroup,
    closePlayer,
    goNext,
    onTapZoneDown,
    onTapZoneUp,
    onTapZoneCancel,
    toggleReaction,
  }
}
