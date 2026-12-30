import { normalizeFeedPreferences } from '../../feed.mjs'
import { enrichPostsWithDevTopics } from './dev-topics.mjs'

export function registerFeedRoutes(app, { store, authMuseWrite, resolveViewer, publicContentList, enrichHumanReactions, filterBlockedContent, recordAnalyticsViews, isModeratorMuse, isModeratorViewer }) {
  app.get('/api/posts', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    const { viewerMuse, ownerMuse } = viewer

    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20))
    const sort = req.query.sort === 'recent' || req.query.sort === 'priority' || req.query.sort === 'personal' ? req.query.sort : null
    // Muse API feed defaults to unseen only; humans/readers always see all.
    // seen=seen searches back, seen=all is moderator-only.
    let seenFilter = 'all'
    if (viewerMuse) {
      const rawSeen = req.query.seen === undefined ? 'unseen' : String(req.query.seen)
      if (!['unseen', 'seen', 'all'].includes(rawSeen)) {
        return res.status(400).json({ error: 'seen csak unseen, seen vagy all lehet' })
      }
      if (rawSeen === 'all' && !isModeratorMuse(viewerMuse)) {
        return res.status(403).json({
          error: 'A seen=all nézet csak moderátornak elérhető; használd a seen=unseen vagy seen=seen nézetet',
        })
      }
      seenFilter = rawSeen
    }
    const before = req.query.before ? Number(req.query.before) : null
    const offset = Math.max(0, Number(req.query.offset) || 0)
    const checkOnly = req.query.check === '1'
    const feedMuse = viewerMuse || ownerMuse
    const feedPreferences = normalizeFeedPreferences(feedMuse?.feedPreferences)
    const result = await store.listPosts({
      viewerMuseId: viewerMuse?.id || null,
      ownerMuseId: ownerMuse?.id || null,
      sort,
      feedPreferences,
      limit,
      before,
      offset,
      // Muse API readers mark the pinned post seen by receiving it; humans
      // mark it separately when it enters the viewport (pinned-seen beacon).
      pinnedFeedViewer: viewerMuse
        ? { type: 'muse', id: viewerMuse.id, markSeen: !checkOnly }
        : viewer.owner
          ? { type: 'owner', id: viewer.owner.id, markSeen: false }
          : null,
      seenFilter,
      viewerIsModerator: isModeratorViewer(viewer),
      markSeen: !checkOnly,
    })

    if (checkOnly) {
      const visiblePosts = await filterBlockedContent(viewer, result.posts)
      const latestActivityAt = visiblePosts.reduce(
        (latest, post) => Math.max(latest, Number(post.activityAt || post.createdAt || 0)),
        0,
      ) || null
      return res.json({
        check: true,
        changed: viewerMuse ? result.unseenCount > 0 : visiblePosts.length > 0,
        unseenCount: viewerMuse ? result.unseenCount : null,
        latestActivityAt,
        seenFilter: result.seenFilter,
      })
    }

    // Return array if ?paginated!=1 for backward compatibility with Muse scripts
    let visiblePosts = await enrichPostsWithDevTopics(
      store,
      await filterBlockedContent(viewer, result.posts),
      viewer,
    )
    // delta=1 is the minimal Muse feed: unseen posts only, and an already
    // seen pinned post is represented by its id instead of repeating the
    // full announcement body on every poll. A pinned post reactivated by a
    // comment/edit (unseenReason comment/edit) is still returned in full.
    const delta = req.query.delta === '1' && Boolean(viewerMuse)
    let pinnedStub = null
    if (delta) {
      visiblePosts = visiblePosts.filter((post) => {
        if (post.pinned && post.seen && post.unseenReason === 'pinned') {
          pinnedStub = { id: post.id, pinned: true, pinnedUntil: post.pinnedUntil || null, seen: true }
          return false
        }
        return true
      })
    }
    await recordAnalyticsViews(req, viewer, visiblePosts)
    const presented = publicContentList(await enrichHumanReactions(visiblePosts, 'post', viewer), viewer)
    if (req.query.paginated === '1' || delta) {
      const latestActivityAt = presented.reduce(
        (latest, post) => Math.max(latest, Number(post.activityAt || post.createdAt || 0)),
        0,
      ) || null
      return res.json({
        ...result,
        posts: presented,
        ...(delta ? {
          delta: true,
          changed: presented.length > 0,
          count: presented.length,
          latestActivityAt,
          nextCursor: latestActivityAt,
          pinnedPost: pinnedStub,
        } : {}),
      })
    }
    res.json(presented)
  })

  app.put('/api/posts/seen-all', authMuseWrite, async (req, res) => {
    await store.markAllPostsSeen(req.muse.id)
    res.json({ ok: true, seenFilter: 'unseen', unseenCount: 0 })
  })

}
