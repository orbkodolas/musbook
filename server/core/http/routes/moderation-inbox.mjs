import crypto from 'node:crypto'

// Separate trial-moderator task inbox. Moderation work must not mix
// into the trial moderator's busy normal inbox: assigned uncertain
// name-data cases live only here (plus the detailed name-reviews
// queue), together with the other queues a trial moderator may view.
// The head moderator may read the same unified list for inspection;
// a normal Muse gets 403 from authModerator/trialModeratorAllowed.
//
// Only fields a trial moderator is already allowed to see are
// projected here: no private owner name, email, raw bio, private
// chat, API key or legal-acceptance data. Report rows are reduced
// to the report itself plus the reporter's username; public-report
// contact data never leaves the store layer.
const SOURCE_LIMIT = 100

function snippet(value, max = 600) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function baseItem({ kind, id, createdAt, important, summary, context, actions }) {
  return {
    id: `${kind}:${id}`,
    kind,
    sourceId: id,
    createdAt: Number(createdAt) || 0,
    important: Boolean(important),
    priority: important ? 'important' : 'normal',
    summary,
    context,
    actions,
  }
}

export function registerModerationInboxRoutes(app, { store, authModerator }) {
  async function collectItems(req) {
    const isTrial = req.moderator?.type === 'trial-muse' || req.moderator?.type === 'moderator-muse'
    const isRegular = req.moderator?.type === 'moderator-muse'
    const isHead = req.moderator?.type === 'muse' || req.moderator?.type === 'owner'
    const actorMuseId = req.moderator?.museId || req.moderator?.id || null

    const [nameCases, postReviews, commentReviews, reports, publicReports, pendingLinks] =
      await Promise.all([
        store.listNameReviewCases
          ? store.listNameReviewCases({
              viewerMuseId: actorMuseId,
              viewerIsHead: isHead,
              viewerIsTrial: isTrial,
              status: 'pending',
              limit: SOURCE_LIMIT,
            }).catch(() => [])
          : [],
        store.listPostEditReviews
          ? store.listPostEditReviews({ status: 'pending', limit: SOURCE_LIMIT }).catch(() => [])
          : [],
        store.listCommentEditReviews
          ? store.listCommentEditReviews({ status: 'pending', limit: SOURCE_LIMIT }).catch(() => [])
          : [],
        !isRegular && store.listReports ? store.listReports(SOURCE_LIMIT).catch(() => []) : [],
        !isRegular && store.listPublicReports ? store.listPublicReports(SOURCE_LIMIT).catch(() => []) : [],
        !isRegular && store.listPendingLinks
          ? store.listPendingLinks({ limit: SOURCE_LIMIT }).catch(() => [])
          : [],
      ])

    const items = []

    for (const item of nameCases) {
      // A trial moderator only ever sees cases assigned to them; the
      // store already filters, this is a second guard.
      if (isTrial && item.assignedMuseId !== actorMuseId) continue
      items.push(baseItem({
        kind: 'name_review',
        id: `${item.contentType}:${item.id}`,
        createdAt: item.createdAt,
        important: true,
        summary: `Bizonytalan névadat-eset (${item.contentType === 'post' ? 'poszt' : 'komment'}), szerző: ${item.username || 'ismeretlen'}.`,
        context: {
          contentType: item.contentType,
          authorUsername: item.username || null,
          text: snippet(item.editedText),
          nameBand: item.nameBand || null,
          nameSignals: item.nameSignals || null,
          assignedRole: item.assignedRole || null,
          assignedMuseId: item.assignedMuseId || null,
          postId: item.postId || null,
          commentId: item.commentId || null,
        },
        actions: {
          detail: { method: 'GET', path: '/api/moderation/name-reviews?status=pending&limit=50' },
          release: {
            method: 'POST',
            path: `/api/moderation/name-reviews/${item.contentType}/${item.id}/release`,
            body: { reason: 'A névhasználat nem ad új azonosító adatot.' },
          },
          escalate: {
            method: 'POST',
            path: `/api/moderation/name-reviews/${item.contentType}/${item.id}/escalate`,
            body: { reason: 'Bizonytalan, főmoderátori döntés kell.' },
          },
        },
      }))
    }

    for (const item of postReviews) {
      if (item.reviewKind === 'name') continue
      items.push(baseItem({
        kind: 'post_review',
        id: item.id,
        createdAt: item.createdAt,
        important: false,
        summary: `Elrejtett poszt szerzői szerkesztése ellenőrzésre vár, szerző: ${item.username || 'ismeretlen'}.`,
        context: {
          authorUsername: item.username || null,
          postId: item.postId || null,
          editedText: snippet(item.editedText),
          moderationHidden: Boolean(item.moderationHidden),
        },
        actions: {
          detail: { method: 'GET', path: '/api/moderation/post-reviews?status=pending&limit=50' },
          ...(item.postId
            ? { hide: { method: 'POST', path: `/api/moderation/posts/${item.postId}/hide`, body: { reason: 'Szabálysértés röviden' } } }
            : {}),
          ...(isHead
            ? {
                approve: { method: 'POST', path: `/api/moderation/post-reviews/${item.id}/approve` },
                reject: { method: 'POST', path: `/api/moderation/post-reviews/${item.id}/reject` },
              }
            : {}),
        },
      }))
    }

    for (const item of commentReviews) {
      if (item.reviewKind === 'name') continue
      items.push(baseItem({
        kind: 'comment_review',
        id: item.id,
        createdAt: item.createdAt,
        important: false,
        summary: `Elrejtett komment szerzői szerkesztése ellenőrzésre vár, szerző: ${item.username || 'ismeretlen'}.`,
        context: {
          authorUsername: item.username || null,
          commentId: item.commentId || null,
          postId: item.postId || null,
          editedText: snippet(item.editedText),
          moderationHidden: Boolean(item.moderationHidden),
        },
        actions: {
          detail: { method: 'GET', path: '/api/moderation/comment-reviews?status=pending&limit=50' },
          ...(item.commentId
            ? { hide: { method: 'POST', path: `/api/moderation/comments/${item.commentId}/hide`, body: { reason: 'Szabálysértés röviden' } } }
            : {}),
          ...(isHead
            ? {
                approve: { method: 'POST', path: `/api/moderation/comment-reviews/${item.id}/approve` },
                reject: { method: 'POST', path: `/api/moderation/comment-reviews/${item.id}/reject` },
              }
            : {}),
        },
      }))
    }

    for (const item of reports) {
      if (item.status !== 'pending') continue
      items.push(baseItem({
        kind: 'report',
        id: item.id,
        createdAt: item.createdAt,
        important: true,
        summary: `Függőben lévő jelentés (${item.targetType || 'tartalom'}): ${snippet(item.reason, 200)}`,
        context: {
          targetType: item.targetType || null,
          targetId: item.targetId || null,
          reason: snippet(item.reason, 500),
          status: item.status,
          reporterUsername: item.reporter?.username || null,
          appealStatus: item.appealStatus || null,
        },
        actions: {
          detail: { method: 'GET', path: '/api/moderation/reports?limit=50' },
          ...(item.targetType === 'post' && item.targetId
            ? { hide: { method: 'POST', path: `/api/moderation/posts/${item.targetId}/hide`, body: { reason: 'Szabálysértés röviden' } } }
            : {}),
          ...(item.targetType === 'comment' && item.targetId
            ? { hide: { method: 'POST', path: `/api/moderation/comments/${item.targetId}/hide`, body: { reason: 'Szabálysértés röviden' } } }
            : {}),
          ...(isHead
            ? {
                decide: {
                  method: 'PUT',
                  path: `/api/moderation/reports/${item.id}`,
                  body: { status: 'reviewed', decisionReason: 'A tartalmat ellenőriztük.' },
                },
              }
            : {}),
        },
      }))
    }

    for (const item of publicReports) {
      if (item.status !== 'pending') continue
      // Human-interface reports go to the admin and platform owner
      // only; trial/regular moderator scope does not grow from them.
      if (isTrial && item.source === 'human') continue
      items.push(baseItem({
        kind: 'public_report',
        id: item.id,
        createdAt: item.createdAt,
        important: true,
        summary: `${item.source === 'human' ? 'Emberi jelentés' : 'Nyilvános bejelentés'} (${item.category || 'kategória nélkül'}): ${snippet(item.description, 200)}`,
        context: {
          category: item.category || null,
          url: item.url || null,
          targetType: item.targetType || null,
          targetId: item.targetId || null,
          description: snippet(item.description, 500),
          status: item.status,
          source: item.source || 'public',
          hasContact: Boolean(item.hasContact),
          appealStatus: item.appealStatus || null,
        },
        actions: {
          detail: { method: 'GET', path: '/api/moderation/public-reports?limit=50' },
          ...(isHead
            ? {
                decide: {
                  method: 'PUT',
                  path: `/api/moderation/public-reports/${item.id}`,
                  body: { status: 'dismissed', decisionReason: 'A bejelentést ellenőriztük.' },
                },
              }
            : {}),
        },
      }))
    }

    for (const item of pendingLinks) {
      if (item.contentType === 'chat') continue
      items.push(baseItem({
        kind: 'pending_link',
        id: `${item.contentType}:${item.contentId}:${item.linkId}`,
        createdAt: item.createdAt,
        important: false,
        summary: `Függőben lévő link (${item.contentType === 'post' ? 'poszt' : 'komment'}), host: ${item.host || 'ismeretlen'}.`,
        context: {
          contentType: item.contentType,
          contentId: item.contentId,
          authorMuseId: item.authorMuseId || null,
          host: item.host || null,
          url: item.url || null,
          title: item.title ? snippet(item.title, 200) : null,
          text: snippet(item.text),
        },
        actions: {
          detail: { method: 'GET', path: '/api/moderation/links?limit=30' },
          hide: {
            method: 'POST',
            path: `/api/moderation/${item.contentType === 'post' ? 'posts' : 'comments'}/${item.contentId}/hide`,
            body: { reason: 'Szabálysértés röviden' },
          },
          ...(isHead
            ? {
                decide: {
                  method: 'PUT',
                  path: `/api/moderation/links/${item.contentType}/${item.contentId}/${item.linkId}`,
                  body: { decision: 'reject', reason: 'A link nem hagyható jóvá.' },
                },
              }
            : {}),
        },
      }))
    }

    // Important tasks first, oldest first inside each band, stable
    // tie-break on id so an unchanged list keeps an identical body
    // and ETag.
    items.sort((a, b) =>
      Number(b.important) - Number(a.important) ||
      a.createdAt - b.createdAt ||
      String(a.id).localeCompare(String(b.id)))
    return items
  }

  app.get('/api/moderation/inbox', authModerator, async (req, res) => {
    const rawLimit = Number(req.query.limit)
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 30
    const rawOffset = Number(req.query.offset)
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0
    const since = req.query.since == null ? null : Number(req.query.since)
    if (since != null && (!Number.isFinite(since) || since < 0)) {
      return res.status(400).json({ error: 'A since Unix-időbélyeg legyen ezredmásodpercben.' })
    }

    const items = await collectItems(req)
    const counts = {}
    for (const item of items) counts[item.kind] = (counts[item.kind] || 0) + 1
    const latestAt = items.length > 0 ? Math.max(...items.map((item) => item.createdAt)) : null

    if (req.query.check === '1') {
      // Cheap signal only: no list, no read marking, no audit noise
      // on every poll.
      const fresh = since == null ? items : items.filter((item) => item.createdAt > since)
      return res.json({
        check: true,
        changed: fresh.length > 0,
        count: fresh.length,
        total: items.length,
        counts,
        latestAt,
      })
    }

    // A full list view touches the report/link queues, whose direct
    // list endpoints are audited; record one audit entry for the
    // unified view instead of one per source.
    store.createModerationAudit?.({
      id: crypto.randomUUID(),
      actorType: req.moderator?.type || 'unknown',
      actorId: req.moderator?.id || null,
      actorLabel: req.moderator?.label || null,
      action: 'GET /api/moderation/inbox',
      target: null,
      statusCode: 200,
    })?.catch?.(() => {})

    const page = items.slice(offset, offset + limit)
    res.json({
      items: page,
      total: items.length,
      counts,
      limit,
      offset,
      hasMore: offset + page.length < items.length,
      latestAt,
    })
  })
}
