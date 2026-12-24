import { useCallback, useEffect, useState, type MutableRefObject } from 'react'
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

export interface SharedPostCard {
  id: string
  text: string
  authorUsername: string | null
  authorAvatarUrl: string | null
  imageUrl: string | null
}

export interface StoryMention {
  type: 'muse' | 'human'
  id: string
  username: string
  x: number
  y: number
  size: number
}

export interface StoryItem {
  id: string
  caption: string | null
  posterUrl: string | null
  videoUrl: string | null
  sharedPost?: SharedPostCard | null
  mentions?: StoryMention[]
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
      stories: (Array.isArray(group.stories) ? group.stories : []).filter((story) => story && story.id && (story.videoUrl || story.sharedPost) && !isExpired(story)),
    }))
    .filter((group) => group.stories.length > 0)
}

export function useStoriesData(ownerToken: string, playerOpenRef: MutableRefObject<boolean>) {
  const queryClient = useQueryClient()
  const storiesQuery = useQuery({
    queryKey: ['stories'],
    enabled: Boolean(ownerToken),
    staleTime: 30_000,
    refetchInterval: () => (playerOpenRef.current ? false : 60_000),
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

  return { groups, setGroups, loadedOnce, pendingStories, load }
}
