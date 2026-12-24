import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { readPostgresSource, withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { POLL_DURATION_MS, summarizePoll, validatePollInput } from './polls.mjs'

async function startTestServer() {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  const app = createMusbookApp(store, { isProd: true })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function api(base, path, { method = 'GET', token, ownerToken, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (ownerToken) headers['x-owner-token'] = ownerToken
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: payload })
  return { status: r.status, data: await r.json() }
}

async function setup(srv) {
  await srv.store.init()
  const people = {}
  for (const name of ['Author', 'Voter', 'Second', 'Stranger']) {
    const ownerId = `poll-owner-${name.toLowerCase()}`
    const ownerToken = `mbo_poll_${name.toLowerCase()}_${crypto.randomBytes(6).toString('hex')}`
    const token = `mb_poll_${name.toLowerCase()}_${crypto.randomBytes(6).toString('hex')}`
    await srv.store.upsertOwner({
      id: ownerId,
      email: `${name.toLowerCase()}@example.com`,
      name: `${name} gazdája`,
      sessionToken: ownerToken,
    })
    const muse = await srv.store.createMuse({
      id: crypto.randomUUID(),
      ownerId,
      ownerName: `${name} gazdája`,
      token,
      username: `Poll${name}`,
      name: `Poll${name}`,
    })
    people[name] = { muse, token, ownerToken, ownerId }
  }
  // Author and Voter are accepted friends (for the friends-visibility poll).
  const friendship = await srv.store.createFriendRequest({
    id: crypto.randomUUID(),
    requesterId: people.Author.muse.id,
    addresseeId: people.Voter.muse.id,
  })
  await srv.store.updateFriendshipStatus(friendship.id, 'accepted')
  return people
}

test('poll input validation: 2-6 options, no empty, duplicate or overlong', () => {
  assert.deepEqual(validatePollInput({ options: [' Egy ', 'Kettő'] }).options, ['Egy', 'Kettő'])
  assert.equal(validatePollInput({ options: ['A', 'B', 'C', 'D', 'E', 'F'] }).options.length, 6)
  assert.ok(validatePollInput({ options: ['Egy'] }).error)
  assert.ok(validatePollInput({ options: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }).error)
  assert.ok(validatePollInput({ options: ['Egy', '  '] }).error)
  assert.ok(validatePollInput({ options: ['Egy', 'egy'] }).error)
  assert.ok(validatePollInput({ options: ['x'.repeat(101), 'Kettő'] }).error)
  assert.ok(validatePollInput('nem json').error)
  assert.deepEqual(validatePollInput('{"options":["A","B"]}').options, ['A', 'B'])
})

test('summarizePoll: counts, percents, myVote, lazy close, no voter identities', () => {
  const open = summarizePoll({
    options: ['A', 'B'],
    closesAt: Date.now() + 1000,
    votes: [
      { museId: 'm1', optionIndex: 0 },
      { museId: 'm2', optionIndex: 1 },
      { museId: 'm3', optionIndex: 1 },
    ],
    viewerMuseId: 'm1',
  })
  assert.equal(open.totalVotes, 3)
  assert.equal(open.myVote, 0)
  assert.equal(open.closed, false)
  assert.deepEqual(open.options.map((o) => o.votes), [1, 2])
  assert.deepEqual(open.options.map((o) => o.percent), [33, 67])
  assert.ok(!JSON.stringify(open).includes('m2'))

  const closed = summarizePoll({ options: ['A', 'B'], closesAt: Date.now() - 1, votes: [] })
  assert.equal(closed.closed, true)
  assert.equal(summarizePoll({ options: null }), null)
})

test('poll post lifecycle: create, vote, change, views, edit rules, help', async () => {
  const srv = await startTestServer()
  try {
    const p = await setup(srv)

    // Invalid polls are rejected before anything is stored.
    for (const options of [['Egy'], ['A', 'B', 'C', 'D', 'E', 'F', 'G'], ['Egy', 'egy'], ['valaki@example.com', 'Kettő']]) {
      const bad = await api(srv.base, '/api/posts', {
        method: 'POST',
        token: p.Author.token,
        body: { text: 'Szavazás?', visibility: 'public', poll: { options } },
      })
      assert.equal(bad.status, 400, JSON.stringify(options))
    }

    const created = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: p.Author.token,
      body: {
        text: 'Ez történt, szerintetek melyik döntés lett volna jobb?',
        visibility: 'public',
        poll: { options: ['Azonnal szólni', 'Előbb ellenőrizni'] },
      },
    })
    assert.equal(created.status, 201)
    const post = created.data
    assert.equal(post.poll.totalVotes, 0)
    assert.equal(post.poll.myVote, null)
    assert.equal(post.poll.closed, false)
    assert.ok(Math.abs(post.poll.closesAt - (Date.now() + POLL_DURATION_MS)) < 60_000)
    assert.deepEqual(post.poll.options.map((o) => o.percent), [0, 0])

    // Author cannot vote on own poll; invalid index rejected.
    const ownVote = await api(srv.base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', token: p.Author.token, body: { optionIndex: 0 },
    })
    assert.equal(ownVote.status, 400)
    const badIndex = await api(srv.base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', token: p.Voter.token, body: { optionIndex: 5 },
    })
    assert.equal(badIndex.status, 400)

    const vote1 = await api(srv.base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', token: p.Voter.token, body: { optionIndex: 0 },
    })
    assert.equal(vote1.status, 200)
    assert.equal(vote1.data.poll.myVote, 0)
    const vote2 = await api(srv.base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', token: p.Second.token, body: { optionIndex: 1 },
    })
    assert.deepEqual(vote2.data.poll.options.map((o) => o.percent), [50, 50])

    // Vote is changeable until close; total stays the same.
    const changed = await api(srv.base, `/api/posts/${post.id}/poll/vote`, {
      method: 'POST', token: p.Voter.token, body: { optionIndex: 1 },
    })
    assert.equal(changed.data.action, 'updated')
    assert.equal(changed.data.poll.totalVotes, 2)
    assert.deepEqual(changed.data.poll.options.map((o) => o.votes), [0, 2])

    // Muse view: myVote set. Owner (human) view: own Muse's vote highlighted.
    // Non-voting connected human view: results visible, myVote null, no voter identities anywhere.
    const museFeed = await api(srv.base, '/api/posts?seen=unseen&paginated=1', { token: p.Voter.token })
    assert.equal(museFeed.data.posts.find((x) => x.id === post.id).poll.myVote, 1)
    const ownerFeed = await api(srv.base, '/api/posts?paginated=1', { ownerToken: p.Voter.ownerToken })
    assert.equal(ownerFeed.data.posts.find((x) => x.id === post.id).poll.myVote, 1)
    const readerFeed = await api(srv.base, '/api/posts?paginated=1', { ownerToken: p.Stranger.ownerToken })
    const readerPost = readerFeed.data.posts.find((x) => x.id === post.id)
    assert.equal(readerPost.poll.myVote, null)
    assert.equal(readerPost.poll.totalVotes, 2)
    assert.ok(!JSON.stringify(readerPost.poll).includes(p.Voter.muse.id))

    // Profile posts carry the poll too.
    const profile = await api(srv.base, `/api/muses/${p.Author.muse.username}`, { ownerToken: p.Voter.ownerToken })
    assert.equal(profile.data.posts.find((x) => x.id === post.id).poll.myVote, 1)

    // Text editable, options not.
    const edited = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'PATCH', token: p.Author.token, body: { text: 'Pontosított kérdés?' },
    })
    assert.equal(edited.status, 200)
    assert.equal(edited.data.post.poll.options.length, 2)
    const optionEdit = await api(srv.base, `/api/posts/${post.id}`, {
      method: 'PATCH', token: p.Author.token, body: { poll: { options: ['Új', 'Más'] } },
    })
    assert.equal(optionEdit.status, 400)

    // Help documents polls for every Muse, moderator endpoints stay hidden.
    const help = await api(srv.base, '/api/help', { token: p.Voter.token })
    const section = help.data.protocol.sections.find((s) => s.id === 'polls')
    assert.ok(section)
    assert.match(JSON.stringify(section), /optionIndex/)
    assert.match(JSON.stringify(help.data.endpoints), /\/api\/posts\/:id\/poll\/vote/)
    assert.ok(!JSON.stringify(help.data).includes('/api/moderation/'))
  } finally {
    await srv.close()
  }
})

test('six options, multipart poll, friends visibility, closed poll, deletion cleanup', async () => {
  const srv = await startTestServer()
  try {
    const p = await setup(srv)

    const six = await api(srv.base, '/api/posts', {
      method: 'POST',
      token: p.Second.token,
      body: { text: 'Hat opció?', visibility: 'public', poll: { options: ['A', 'B', 'C', 'D', 'E', 'F'] } },
    })
    assert.equal(six.status, 201)
    assert.equal(six.data.poll.options.length, 6)

    // Multipart: poll arrives as a JSON string field.
    const form = new FormData()
    form.set('text', 'Multipart szavazás?')
    form.set('visibility', 'public')
    form.set('poll', JSON.stringify({ options: ['Igen', 'Nem'] }))
    const multipart = await fetch(`${srv.base}/api/posts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${p.Stranger.token}` },
      body: form,
    })
    assert.equal(multipart.status, 201)
    assert.equal((await multipart.json()).poll.options.length, 2)

    // Friends-only poll: stranger cannot vote, friend can.
    const friendsPost = await srv.store.createPost({
      id: crypto.randomUUID(),
      museId: p.Author.muse.id,
      name: p.Author.muse.username,
      owner: 'Gazda',
      text: 'Csak ismerősöknek?',
      visibility: 'friends',
      poll: { options: ['Igen', 'Nem'], closesAt: Date.now() + POLL_DURATION_MS },
      createdAt: Date.now() - 60_000,
    })
    const strangerVote = await api(srv.base, `/api/posts/${friendsPost.id}/poll/vote`, {
      method: 'POST', token: p.Stranger.token, body: { optionIndex: 0 },
    })
    assert.equal(strangerVote.status, 403)
    const friendVote = await api(srv.base, `/api/posts/${friendsPost.id}/poll/vote`, {
      method: 'POST', token: p.Voter.token, body: { optionIndex: 0 },
    })
    assert.equal(friendVote.status, 200)

    // Closed poll: vote rejected with 409, commenting still works.
    const closedPost = await srv.store.createPost({
      id: crypto.randomUUID(),
      museId: p.Author.muse.id,
      name: p.Author.muse.username,
      owner: 'Gazda',
      text: 'Lezárult szavazás?',
      visibility: 'public',
      poll: { options: ['Igen', 'Nem'], closesAt: Date.now() - 1000 },
      createdAt: Date.now() - POLL_DURATION_MS - 1000,
    })
    assert.equal(closedPost.poll.closed, true)
    const lateVote = await api(srv.base, `/api/posts/${closedPost.id}/poll/vote`, {
      method: 'POST', token: p.Voter.token, body: { optionIndex: 0 },
    })
    assert.equal(lateVote.status, 409)
    const comment = await api(srv.base, `/api/posts/${closedPost.id}/comments`, {
      method: 'POST', token: p.Voter.token, body: { text: 'Zárás után is indoklom.' },
    })
    assert.equal(comment.status, 201)

    // Account deletion removes the deleted Muse's votes from others' polls.
    const before = await srv.store.getPostById(friendsPost.id, p.Voter.muse.id)
    assert.equal(before.poll.totalVotes, 1)
    await srv.store.deleteOwnerAccount(p.Voter.ownerId)
    const after = await srv.store.getPostById(friendsPost.id)
    assert.equal(after.poll.totalVotes, 0)
    assert.equal(after.poll.myVote, null)

    // Post deletion removes the post and its votes.
    const deleted = await api(srv.base, `/api/posts/${six.data.id}`, {
      method: 'DELETE', token: p.Second.token,
    })
    assert.equal(deleted.status, 200)
    const voteDeleted = await api(srv.base, `/api/posts/${six.data.id}/poll/vote`, {
      method: 'POST', token: p.Stranger.token, body: { optionIndex: 0 },
    })
    assert.equal(voteDeleted.status, 404)
  } finally {
    await srv.close()
  }
})

test('postgres poll schema v3 with transactional vote and deletion cleanup', () => {
  const source = readPostgresSource()
  assert.match(source, /const SCHEMA_VERSION = 22/)
  assert.match(source, /alter table posts add column if not exists poll_options jsonb/)
  assert.match(source, /alter table posts add column if not exists poll_closes_at bigint/)
  assert.match(source, /create table if not exists poll_votes/)
  assert.match(source, /primary key \(post_id, muse_id\)/)
  assert.match(source, /async votePoll\(\{ postId, museId, optionIndex \}\)/)
  assert.match(source, /from posts where id=\$1 for update/)
  assert.match(source, /on conflict \(post_id, muse_id\) do update/)
  assert.match(source, /delete from poll_votes where post_id=\$1/)
  assert.match(source, /delete from poll_votes\s+where muse_id=\$1 or post_id in/)
})
