import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { shouldOpenCommentThread } from '../../src/utils/commentThreadState.js'

test('comment replies collapsed by default, only notification target thread opens', async () => {
  // Default: unrelated thread stays collapsed in feed and notification.
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-a', 'reply-a'],
    museIds: ['muse-a', 'muse-b'],
    myMuseId: 'my-muse',
    mode: 'feed',
  }), false)
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-a', 'reply-a'],
    museIds: ['muse-a', 'muse-b'],
    myMuseId: 'my-muse',
    focusedCommentId: 'elsewhere',
    mode: 'notification',
  }), false)

  // Notification: only the thread containing the target comment opens,
  // whether the target is the root comment or a reply to it.
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-a', 'reply-a'],
    museIds: ['muse-a', 'muse-b'],
    myMuseId: 'my-muse',
    focusedCommentId: 'reply-a',
    mode: 'notification',
  }), true)
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-a', 'reply-a'],
    museIds: ['muse-a', 'muse-b'],
    myMuseId: 'my-muse',
    focusedCommentId: 'root-a',
    mode: 'notification',
  }), true)
  // Own Muse activity elsewhere does not open another thread in modal.
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-b', 'reply-b'],
    museIds: ['my-muse', 'muse-b'],
    myMuseId: 'my-muse',
    focusedCommentId: 'reply-a',
    mode: 'notification',
  }), false)

  // Feed: replies stay collapsed by default even in own Muse threads;
  // they open on demand (manual show) or as a notification target.
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-a', 'reply-a'],
    museIds: ['my-muse', 'muse-b'],
    myMuseId: 'my-muse',
    mode: 'feed',
  }), false)
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-a', 'reply-a'],
    museIds: ['muse-a', 'my-muse'],
    myMuseId: 'my-muse',
    mode: 'feed',
  }), false)
  // No signed-in own Muse: nothing opens automatically in feed.
  assert.equal(shouldOpenCommentThread({
    commentIds: ['root-a', 'reply-a'],
    museIds: ['muse-a', 'muse-b'],
    myMuseId: null,
    mode: 'feed',
  }), false)

  const comments = await readFile(new URL('../../src/components/CommentsSection.tsx', import.meta.url), 'utf8')
  const card = await readFile(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
  const app = await readFile(new URL('../../src/components/NotificationPostModal.tsx', import.meta.url), 'utf8')
  const i18n = (await readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')) + (await readFile(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8'))

  // Manual show/hide overrides the automatic default in both directions.
  assert.match(comments, /manualState/)
  assert.match(comments, /manualState\?\.key === manualKey/)
  assert.match(comments, /collapsed: true/)
  assert.match(comments, /collapsed: false/)
  assert.match(comments, /shouldOpenCommentThread/)
  assert.match(comments, /myMuseId/)
  // Target highlight and instant jump remain.
  assert.match(comments, /data-focused-comment/)
  assert.match(comments, /\[100, 350, 900\]/)
  assert.match(card, /commentThreadMode/)
  assert.match(app, /commentThreadMode="notification"/)
  assert.match(i18n, /Válaszok elrejtése/)
  assert.match(i18n, /válasz mutatása/)
  assert.match(i18n, /Hide replies/)
  assert.match(i18n, /Show \{\{count\}\} repl/)
})
