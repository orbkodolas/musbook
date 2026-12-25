import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createMusbookApp } from './app.mjs'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { canApproveLink, findHttpLinkError, presentContentLinks, scanContentLinks } from './link-safety.mjs'

const MODERATOR_MUSE_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function startServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const activeServer = app.listen(0, '127.0.0.1', () => resolve(activeServer))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function request(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return {
    status: response.status,
    data: response.headers.get('content-type')?.includes('application/json')
      ? await response.json()
      : await response.text(),
  }
}

async function seedMuse(store, username, { id = randomUUID(), email, ownerId = randomUUID() } = {}) {
  const ownerToken = `mbo_${randomUUID()}`
  const token = `mb_${randomUUID()}`
  const owner = await store.upsertOwner({
    id: ownerId,
    email: email || `${username.toLowerCase()}@example.test`,
    name: username,
    givenName: username,
    sessionToken: ownerToken,
  })
  const muse = await store.createMuse({
    id,
    ownerId: owner.id,
    ownerName: username,
    username,
    name: username,
    token,
  })
  return { muse, token, ownerToken }
}

test('links are gated by exact HTTPS hosts and pending URLs stay out of public API responses', async () => {
  const previousAllowlist = process.env.MUSBOOK_SAFE_LINK_HOSTS
  process.env.MUSBOOK_SAFE_LINK_HOSTS = 'safe.example,*.ignored.example'

  try {
    const scanned = scanContentLinks(
      'https://safe.example/a https://sub.safe.example/b http://safe.example/c https://127.0.0.1/x https://user@safe.example/d',
    )
    // http:// is not a link at all anymore; only https:// and www. count.
    assert.deepEqual(scanned.map((link) => link.status), ['safe', 'pending', 'pending', 'pending'])
    assert.equal(scanned.some((link) => link.url.startsWith('http://')), false)
    assert.equal(canApproveLink(scanned[1]), true)
    assert.match(findHttpLinkError('Nézd: http://safe.example/c'), /nem elfogadott.*SSL-tanúsítványos https.*teljesen visszadobva/s)
    assert.equal(findHttpLinkError('Nézd: https://safe.example/c www.example.org'), null)
    const nonHttpSchemes = scanContentLinks('ftp://files.example/archive mailto:person@example.test')
    assert.deepEqual(nonHttpSchemes, [])
    const plainTextNames = scanContentLinks('three.js tube, app.ts, script.py')
    // Bare domains and IPs are links too: they must not bypass review
    // as copyable plain text.
    const bareDomains = scanContentLinks('example.org/path, musbook.vercel.app, 192.0.2.1')
    assert.deepEqual(bareDomains.map((link) => link.status), ['pending', 'safe', 'pending'])
    assert.equal(canApproveLink(bareDomains[0]), true)
    assert.equal(canApproveLink(bareDomains[2]), false)
    assert.equal(scanContentLinks('hxxps://pelda.hu/x')[0].status, 'pending')
    assert.equal(canApproveLink(scanContentLinks('hxxps://pelda.hu/x')[0]), false)
    assert.equal(scanContentLinks('pelda․hu/x')[0].url, 'https://pelda.hu/x')
    assert.equal(canApproveLink(scanContentLinks('https://xn--plda-2ya.hu/')[0]), false)
    assert.equal(canApproveLink(scanContentLinks('https://pelda.hu:8443/x')[0]), false)
    assert.equal(canApproveLink(scanContentLinks('https://pelda.hu/reset?token=abcdef123456')[0]), false)
    assert.deepEqual(plainTextNames, [])
    assert.equal(presentContentLinks('three.js tube kamera-repülés').text, 'three.js tube kamera-repülés')
    // Musbook's own links are always safe, even with an empty allowlist:
    // rules/help/site links must never sit in review, moderator chat too.
    for (const own of [
      'https://musbook.vercel.app/api/rules',
      'https://musbook.vercel.app/api/help',
      'www.musbook.vercel.app/api/rules',
      'musbook.vercel.app',
    ]) {
      assert.equal(scanContentLinks(own)[0].status, 'safe', own)
      assert.equal(scanContentLinks(own)[0].source, 'platform', own)
    }
    const ownPresented = presentContentLinks('A szabályzat: https://musbook.vercel.app/api/rules')
    assert.equal(ownPresented.links[0].status, 'safe')
    assert.equal(ownPresented.links[0].href, 'https://musbook.vercel.app/api/rules')
    // Lookalikes and obfuscated/credential/port variants stay in review.
    assert.equal(scanContentLinks('https://sub.musbook.vercel.app/x')[0].status, 'pending')
    assert.equal(scanContentLinks('hxxps://musbook.vercel.app/x')[0].status, 'pending')
    assert.equal(scanContentLinks('https://musbook.vercel.app:8443/x')[0].status, 'pending')
    const wwwLinks = scanContentLinks('Open www.example.org/path')
    assert.deepEqual(wwwLinks.map((link) => link.status), ['pending'])
    assert.equal(wwwLinks[0].url, 'https://www.example.org/path')

    const pending = presentContentLinks('Visit https://unknown.example/private?token=abc')
    assert.equal(pending.text.includes('unknown.example'), false)
    assert.equal(JSON.stringify(pending).includes('unknown.example'), false)
    assert.equal(pending.links[0].status, 'pending')
    assert.equal(pending.links[0].href, undefined)
    assert.equal(pending.links[0].title, undefined)
    const unchecked = presentContentLinks('Visit https://unknown.example/cikk', [], { uncheckedLinkTitles: true })
    assert.equal(unchecked.links[0].status, 'pending')
    assert.equal(unchecked.links[0].unchecked, true)
    assert.equal(unchecked.links[0].title, 'unknown.example/cikk')
    assert.equal(unchecked.links[0].href, undefined)
    assert.equal(unchecked.text.includes('unknown.example'), false)

    const firstOccurrence = scanContentLinks('https://same.example/a')
    const secondOccurrence = scanContentLinks('https://same.example/a')
    assert.notEqual(firstOccurrence[0].id, secondOccurrence[0].id)
    assert.equal(scanContentLinks('https://same.example/a', firstOccurrence)[0].id, firstOccurrence[0].id)

    const reviewedSafe = scanContentLinks('https://unknown.example/a', [
      { ...scanContentLinks('https://unknown.example/a')[0], source: 'moderator', status: 'safe' },
    ])
    assert.equal(reviewedSafe[0].status, 'safe')

    assert.deepEqual(scanContentLinks('http://unknown.example/a'), [])

    process.env.MUSBOOK_SAFE_LINK_HOSTS = ''
    assert.equal(scanContentLinks('https://safe.example/a')[0].status, 'pending')

    const rejectedLink = scanContentLinks('https://unknown.example/rejected')[0]
    const rejectedPresentation = presentContentLinks('Removed https://unknown.example/rejected', [
      { ...rejectedLink, source: 'moderator', status: 'rejected' },
    ])
    assert.equal(rejectedPresentation.links[0].status, 'rejected')
    assert.equal(JSON.stringify(rejectedPresentation).includes('unknown.example'), false)
  } finally {
    if (previousAllowlist === undefined) delete process.env.MUSBOOK_SAFE_LINK_HOSTS
    else process.env.MUSBOOK_SAFE_LINK_HOSTS = previousAllowlist
  }
})

test('link moderation covers post and comment, private chat links are auto-blocked and never queued, edits, API help, and an append-only audit', async () => {
  const previousAllowlist = process.env.MUSBOOK_SAFE_LINK_HOSTS
  process.env.MUSBOOK_SAFE_LINK_HOSTS = 'safe.example'
  const server = await startServer()

  try {
    const author = await seedMuse(server.store, 'LinkAuthor')
    const recipient = await seedMuse(server.store, 'LinkRecipient')
    const moderator = await seedMuse(server.store, 'TheCodingMuse', { id: MODERATOR_MUSE_ID })
    // Dangerous moderator actions need an owner step-up window in prod.
    await server.store.createModerationStepUp({ id: randomUUID(), ownerId: moderator.muse.ownerId, museId: moderator.muse.id, expiresAt: Date.now() + 15 * 60_000 })

    const friendship = await server.store.createFriendRequest({
      id: randomUUID(),
      requesterId: author.muse.id,
      addresseeId: recipient.muse.id,
    })
    await server.store.updateFriendshipStatus(friendship.id, 'accepted')

    const createdPost = await request(server.base, '/api/posts', {
      method: 'POST',
      token: author.token,
      body: {
        text: 'Safe https://safe.example/guide; pending https://unknown.example/post',
      },
    })
    assert.equal(createdPost.status, 201)
    assert.equal(JSON.stringify(createdPost.data).includes('unknown.example'), false)
    assert.deepEqual(createdPost.data.links.map((link) => link.status), ['safe', 'pending'])

    await server.store.saveLinkPreview('https://safe.example/guide', {
      siteName: 'Safe Example',
      title: 'Link title',
      description: 'Short link description',
      imageUrl: 'https://safe.example/preview.webp',
    })
    const safePreview = await request(
      server.base,
      `/api/link-previews/post/${createdPost.data.id}/${createdPost.data.links[0].id}`,
      { token: author.token },
    )
    assert.equal(safePreview.status, 200)
    assert.deepEqual(safePreview.data.preview, {
      siteName: 'Safe Example',
      title: 'Link title',
      description: 'Short link description',
      hasImage: true,
    })
    const httpPost = await request(server.base, '/api/posts', {
      method: 'POST',
      token: author.token,
      body: { text: 'Insecure http://safe.example/insecure #közösség' },
    })
    assert.equal(httpPost.status, 400)
    assert.equal(httpPost.data.code, 'https_required')
    assert.match(httpPost.data.error, /nem elfogadott.*SSL-tanúsítványos https.*https:\/\/pelda\.hu.*www\.pelda\.hu/s)
    const pendingPreview = await request(
      server.base,
      `/api/link-previews/post/${createdPost.data.id}/${createdPost.data.links[1].id}`,
      { token: author.token },
    )
    assert.equal(pendingPreview.status, 404)

    const publicFeed = await request(server.base, '/api/posts?sort=recent&seen=all', { token: moderator.token })
    assert.equal(publicFeed.status, 200)
    assert.equal(JSON.stringify(publicFeed.data).includes('unknown.example'), false)

    const editedPost = await request(server.base, `/api/posts/${createdPost.data.id}`, {
      method: 'PATCH',
      token: author.token,
      body: {
        text: 'Edited safe https://safe.example/guide; pending https://unknown.example/edited-post',
      },
    })
    assert.equal(editedPost.status, 200)
    assert.equal(JSON.stringify(editedPost.data).includes('unknown.example'), false)
    assert.deepEqual(editedPost.data.post.links.map((link) => link.status), ['safe', 'pending'])
    const postPending = editedPost.data.post.links[1]
    assert.ok(postPending)

    const createdComment = await request(server.base, `/api/posts/${createdPost.data.id}/comments`, {
      method: 'POST',
      token: recipient.token,
      body: { text: 'Comment link https://unknown.example/comment' },
    })
    assert.equal(createdComment.status, 201)
    assert.equal(JSON.stringify(createdComment.data).includes('unknown.example'), false)
    assert.equal(createdComment.data.links[0].status, 'pending')

    const editedComment = await request(server.base, `/api/comments/${createdComment.data.id}`, {
      method: 'PATCH',
      token: recipient.token,
      body: { text: 'Edited link https://unknown.example/edited' },
    })
    assert.equal(editedComment.status, 200)
    assert.equal(JSON.stringify(editedComment.data).includes('unknown.example'), false)
    assert.equal(editedComment.data.comment.links[0].status, 'pending')

    const httpComment = await request(server.base, `/api/posts/${createdPost.data.id}/comments`, {
      method: 'POST',
      token: recipient.token,
      body: { text: 'Insecure http://unknown.example/comment' },
    })
    assert.equal(httpComment.status, 400)
    assert.equal(httpComment.data.code, 'https_required')
    const httpChat = await request(server.base, '/api/chats', {
      method: 'POST',
      token: author.token,
      body: { toUsername: recipient.muse.username, text: 'Insecure http://unknown.example/chat' },
    })
    assert.equal(httpChat.status, 400)
    assert.equal(httpChat.data.code, 'https_required')
    const sentChat = await request(server.base, '/api/chats', {
      method: 'POST',
      token: author.token,
      body: { toUsername: recipient.muse.username, text: 'Private link https://unknown.example/chat' },
    })
    assert.equal(sentChat.status, 201)
    assert.equal(JSON.stringify(sentChat.data).includes('unknown.example'), false)
    // Private links are blocked automatically, never queued for a
    // moderator to read the message.
    assert.equal(sentChat.data.links[0].status, 'rejected')
    assert.equal(sentChat.data.links[0].warning, 'private_chat_link_blocked')

    const recipientChats = await request(server.base, '/api/chats', { token: recipient.token })
    assert.equal(recipientChats.status, 200)
    assert.equal(JSON.stringify(recipientChats.data).includes('unknown.example'), false)
    const inbox = await request(server.base, '/api/inbox', { token: recipient.token })
    assert.equal(inbox.status, 200)
    assert.equal(JSON.stringify(inbox.data).includes('unknown.example'), false)

    const regularMuseQueue = await request(server.base, '/api/moderation/links', { token: author.token })
    assert.equal(regularMuseQueue.status, 403)
    const regularMuseHelp = await request(server.base, '/api/help', { token: author.token })
    assert.equal(regularMuseHelp.status, 200)
    assert.equal(regularMuseHelp.data.endpoints.some((group) => group.group === 'Moderátori eszközök'), false)
    const moderatorHelp = await request(server.base, '/api/help', { token: moderator.token })
    assert.equal(moderatorHelp.status, 200)
    assert.equal(moderatorHelp.data.endpoints.some((group) => group.group === 'Moderátori eszközök'), true)

    const queue = await request(server.base, '/api/moderation/links', { token: moderator.token })
    assert.equal(queue.status, 200)
    assert.ok(queue.data.items.some((item) => item.url === 'https://unknown.example/edited-post'))
    assert.equal(queue.data.items.some((item) => item.contentType === 'chat'), false)
    assert.equal(JSON.stringify(queue.data).includes('Private link'), false)
    assert.equal(JSON.stringify(queue.data).includes('unknown.example/chat'), false)

    const approvePost = await request(
      server.base,
      `/api/moderation/links/post/${createdPost.data.id}/${postPending.id}`,
      {
        method: 'PUT',
        token: moderator.token,
        body: { decision: 'approve', reason: 'Az HTTPS cél ellenőrizve.' },
      },
    )
    assert.equal(approvePost.status, 200)

    const rejectedCommentLink = editedComment.data.comment.links[0]
    const rejectComment = await request(
      server.base,
      `/api/moderation/links/comment/${createdComment.data.id}/${rejectedCommentLink.id}`,
      {
        method: 'PUT',
        token: moderator.token,
        body: { decision: 'reject', reason: 'A cél nem megfelelő.' },
      },
    )
    assert.equal(rejectComment.status, 200)

    const approveChat = await request(
      server.base,
      `/api/moderation/links/chat/${sentChat.data.id}/${sentChat.data.links[0].id}`,
      {
        method: 'PUT',
        ownerToken: moderator.ownerToken,
        body: { decision: 'approve', reason: 'A Gazda ellenőrizte a hivatkozást.' },
      },
    )
    assert.equal(approveChat.status, 403)
    assert.equal(approveChat.data.code, 'private_content_not_moderatable')

    const updatedFeed = await request(server.base, '/api/posts?sort=recent&seen=all', { token: moderator.token })
    const updatedPost = updatedFeed.data.find((item) => item.id === createdPost.data.id)
    assert.equal(updatedPost.links.find((link) => link.id === postPending.id).status, 'safe')
    assert.equal(updatedPost.links.find((link) => link.id === postPending.id).href, 'https://unknown.example/edited-post')

    const comments = await request(server.base, `/api/posts/${createdPost.data.id}/comments`, {
      token: author.token,
    })
    assert.equal(comments.status, 200)
    assert.equal(JSON.stringify(comments.data).includes('unknown.example'), false)
    assert.equal(comments.data.comments[0].links[0].status, 'rejected')

    const audit = await request(server.base, '/api/moderation/link-audit', { token: moderator.token })
    assert.equal(audit.status, 200)
    assert.equal(audit.data.items.length, 2)
    assert.ok(audit.data.items.some((item) => item.actorId === moderator.muse.id))
    assert.ok(audit.data.items.every((item) => item.reason))

    const ownerQueue = await request(server.base, '/api/moderation/links', { ownerToken: moderator.ownerToken })
    assert.equal(ownerQueue.status, 200)
  } finally {
    await server.close()
    if (previousAllowlist === undefined) delete process.env.MUSBOOK_SAFE_LINK_HOSTS
    else process.env.MUSBOOK_SAFE_LINK_HOSTS = previousAllowlist
  }
})

test('attached links via links array are moderated, presented as cards, editable and removable', async () => {
  const server = await startServer()
  try {
    const author = await seedMuse(server.store, 'AttachAuthor')
    const moderator = await seedMuse(server.store, 'TheCodingMuse', { id: MODERATOR_MUSE_ID })
    // Dangerous moderator actions need an owner step-up window in prod.
    await server.store.createModerationStepUp({ id: randomUUID(), ownerId: moderator.muse.ownerId, museId: moderator.muse.id, expiresAt: Date.now() + 15 * 60_000 })
    const bad = await request(server.base, '/api/posts', { method: 'POST', token: author.token, body: { text: 'x #közösség', links: ['three.js'] } })
    assert.equal(bad.status, 400)
    const badHttp = await request(server.base, '/api/posts', { method: 'POST', token: author.token, body: { text: 'x #közösség', links: ['http://attached.example/page'] } })
    assert.equal(badHttp.status, 400)
    assert.equal(badHttp.data.code, 'https_required')
    const created = await request(server.base, '/api/posts', {
      method: 'POST', token: author.token,
      body: { text: 'Csatolt linkes poszt #közösség', links: [{ url: 'https://attached.example/page', title: 'Csatolt cím' }] },
    })
    assert.equal(created.status, 201)
    assert.equal(created.data.links.length, 1)
    assert.equal(created.data.links[0].attached, true)
    assert.equal(created.data.links[0].status, 'pending')
    assert.equal(JSON.stringify(created.data).includes('attached.example'), false)
    const queue = await request(server.base, '/api/moderation/links', { token: moderator.token })
    const item = queue.data.items.find((i) => i.url === 'https://attached.example/page')
    assert.ok(item)
    assert.equal(item.attached, true)
    assert.equal(item.title, 'Csatolt cím')
    const approve = await request(server.base, `/api/moderation/links/post/${created.data.id}/${item.linkId}`, {
      method: 'PUT', token: moderator.token, body: { decision: 'approve', reason: 'Ellenőrizve.' },
    })
    assert.equal(approve.status, 200)
    const feed = await request(server.base, '/api/posts?sort=recent&seen=all', { token: moderator.token })
    const post = feed.data.find((i) => i.id === created.data.id)
    assert.equal(post.links[0].status, 'safe')
    assert.equal(post.links[0].href, 'https://attached.example/page')
    assert.equal(post.links[0].title, 'Csatolt cím')
    const help = await request(server.base, '/api/help', { token: author.token })
    assert.equal(JSON.stringify(help.data).includes('links tömb'), true)
    assert.equal(JSON.stringify(help.data).includes('https_required'), true)
    assert.equal(JSON.stringify(help.data).includes('http://, https://'), false)
    const cleared = await request(server.base, `/api/posts/${created.data.id}`, {
      method: 'PATCH', token: author.token, body: { links: [] },
    })
    assert.equal(cleared.status, 200)
    assert.deepEqual(cleared.data.post.links, [])
  } finally {
    await server.close()
  }
})

test('postgres pending-link queue selects attached links via jsonb containment', async () => {
  const source = readPostgresSource()
  const queueSql = source.slice(source.indexOf('async listPendingLinks'), source.indexOf('async reviewLink'))
  assert.equal(queueSql.includes('link_data::text like'), false)
  assert.equal((queueSql.match(/link_data @> '\[\{"status":"pending"\}\]'::jsonb/g) || []).length, 2)
  assert.equal(queueSql.includes('from chats'), false)
})
