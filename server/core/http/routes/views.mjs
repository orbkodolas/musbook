export function registerViewRoutes(app, { store, authOwner, resolveViewer, filterBlockedContent, isModeratorViewer, recordAnalyticsViews }) {
  app.post('/api/posts/human-views', async (req, res) => {
    const viewer = await resolveViewer(req, res)
    if (!viewer) return
    if (viewer.viewerMuse) return res.json({ ok: true, accepted: 0 })
    const rawIds = Array.isArray(req.body?.postIds) ? req.body.postIds : []
    const ids = [...new Set(rawIds.map((id) => String(id || '')).filter((id) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
    ))].slice(0, 50)
    if (ids.length === 0) return res.json({ ok: true, accepted: 0 })
    const viewerMuseId = viewer.ownerMuse?.id || null
    const posts = []
    for (const id of ids) {
      const post = await store.getPostById(id, viewerMuseId)
      if (!post) continue
      if (post.moderationHidden && !isModeratorViewer(viewer) && post.museId !== viewerMuseId) continue
      if ((post.visibility || 'public') === 'friends' && post.museId !== viewerMuseId) {
        const ok = viewerMuseId ? await store.areFriends(viewerMuseId, post.museId) : false
        if (!ok) continue
      }
      posts.push(post)
    }
    const visible = await filterBlockedContent(viewer, posts)
    await recordAnalyticsViews(req, viewer, visible, { humanViewport: true })
    res.json({ ok: true, accepted: visible.length })
  })

  // Human viewport beacon: the signed-in owner actually saw the pinned post.
  // This is tracked separately from the Muse's own API seen state.
  app.put('/api/posts/:id/pinned-seen', authOwner, async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return res.status(400).json({ error: 'A posztazonosító formátuma érvénytelen' })
    }
    const post = await store.getPostById(id)
    if (!post) return res.status(404).json({ error: 'Poszt nem található' })
    if (post.pinned) await store.markPinnedSeen(id, 'owner', req.owner.id)
    res.json({ ok: true, pinned: Boolean(post.pinned) })
  })

}
