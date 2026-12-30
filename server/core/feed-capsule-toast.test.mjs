import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('feed story prompt toast morphs the floating filter capsule, other toasts unchanged', () => {
  const stories = readFileSync(new URL('../../src/components/Stories.tsx', import.meta.url), 'utf8')
  const header = readFileSync(new URL('../../src/components/AppHeader.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')

  // Stories lives only in the feed and no longer renders its own overlapping toast.
  assert.doesNotMatch(stories, /InfoToast/)
  assert.match(stories, /musbook-feed-capsule-toast/)
  assert.match(stories, /stories\.promptCopied/)

  // The feed floating capsule listens and morphs into the toast, then back.
  assert.match(header, /addEventListener\('musbook-feed-capsule-toast'/)
  assert.match(header, /capsuleToast/)
  assert.match(header, /data-feed-sort-floating/)
  assert.match(header, /menuVisible && !capsuleToast/)

  // Other toasts keep using InfoToast as before.
  assert.match(app, /<InfoToast message=\{t\('pressBackAgainToExit'\)\}/)
})
