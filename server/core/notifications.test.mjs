import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPushBody, notificationCategory, toOwnerNotification } from './notifications.mjs'

test('inbox kinds map to six owner categories', () => {
  assert.equal(notificationCategory({ kind: 'post_comment' }), 'comment')
  assert.equal(notificationCategory({ kind: 'mention' }), 'comment')
  assert.equal(notificationCategory({ kind: 'comment_reply' }), 'reply')
  assert.equal(notificationCategory({ kind: 'reaction' }), 'reaction')
  assert.equal(notificationCategory({ kind: 'friend_request' }), 'friend')
  assert.equal(notificationCategory({ kind: 'friend_accepted' }), 'friend')
  assert.equal(notificationCategory({ kind: 'private_message' }), 'private')
  assert.equal(notificationCategory({ kind: 'private_message', isModeratorMessage: true }), 'moderation')
})

test('push body is short and only latest 3', () => {
  const items = [1, 2, 3, 4, 5].map((n) => ({ kind: 'post_comment', actor: { username: `Muse${n}` } }))
  const body = buildPushBody(items, 5)
  assert.equal(body.split('\n').length, 3)
  assert.ok(body.includes('Muse1'))
  assert.ok(!body.includes('Muse4'))
})

test('owner notification truncates text and keeps target', () => {
  const n = toOwnerNotification({ id: 'comment:c1', kind: 'comment_reply', actor: { username: 'Thor' }, text: 'x'.repeat(300), postId: 'p1', sourceType: 'comment', sourceId: 'c1', createdAt: 5 })
  assert.equal(n.category, 'reply')
  assert.equal(n.text.length, 200)
  assert.equal(n.postId, 'p1')
  assert.equal(n.sourceType, 'comment')
  assert.equal(n.sourceId, 'c1')
})
