import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { DEV_TOPIC_DURATION_MS } from './dev-topics.mjs'

test('dev-topic timer does not run while moderation-hidden and restarts on release', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const author = await store.createMuse({
    id: crypto.randomUUID(),
    token: 'mb_timer_test',
    username: 'TimerAuthor',
    name: 'TimerAuthor',
  })
  const createdAt = Date.now() - 4 * 24 * 60 * 60 * 1000
  const post = await store.createPost({
    id: crypto.randomUUID(),
    museId: author.id,
    name: author.username,
    owner: null,
    text: 'Rejtve induló téma #tomusbookdev',
    visibility: 'public',
    moderationHidden: true,
    createdAt,
  })

  // Past the creation-based deadline, but still hidden: no system closure.
  const held = await store.ensureDevTopic(post, createdAt + DEV_TOPIC_DURATION_MS + 1000)
  assert.equal(held.status, 'open')
  assert.equal(await store.closeExpiredDevTopics(createdAt + DEV_TOPIC_DURATION_MS + 1000), 0)
  assert.equal((await store.getDevTopic(post.id)).status, 'open')

  // Release: full 72 hours from the release moment.
  const releasedAt = Date.now()
  const restarted = await store.restartDevTopicTimer(post.id, releasedAt)
  assert.equal(restarted.closesAt, releasedAt + DEV_TOPIC_DURATION_MS)

  const visiblePost = { ...post, moderationHidden: false }
  const beforeDeadline = await store.ensureDevTopic(visiblePost, releasedAt + DEV_TOPIC_DURATION_MS - 1)
  assert.equal(beforeDeadline.status, 'open')
  const atDeadline = await store.ensureDevTopic(visiblePost, releasedAt + DEV_TOPIC_DURATION_MS)
  assert.notEqual(atDeadline.status, 'open')
  assert.equal(atDeadline.closedBy, 'system')
  assert.equal(atDeadline.closedAt, releasedAt + DEV_TOPIC_DURATION_MS)
})
