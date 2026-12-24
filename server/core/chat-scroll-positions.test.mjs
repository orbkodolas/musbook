import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('chat list and each conversation keep separate scroll positions', async () => {
  const app = await readFile(new URL('../../src/hooks/useAppNavigation.ts', import.meta.url), 'utf8')
  const chat = (await readFile(new URL('../../src/components/ChatTab.tsx', import.meta.url), 'utf8')) + (await readFile(new URL('../../src/hooks/useChatScroll.ts', import.meta.url), 'utf8'))

  // The tab-level restore must not apply a conversation's scroll to the list.
  assert.match(app, /nextTab === 'chat' && hasOwnerSession \? null/)

  // Separate stores and keys for lists vs. threads (private and moderator).
  assert.match(chat, /const chatListScrollPositions = new Map/)
  assert.match(chat, /const chatThreadScrollPositions = new Map/)
  assert.match(chat, /`thread:private:\$\{activeGroup\.partnerId\}`/)
  assert.match(chat, /'list:private'/)
  assert.match(chat, /'list:moderator'/)
  assert.match(chat, /`thread:moderator:\$\{g\.partnerId\}`/)

  // Transitions save the outgoing view and arm the restore guard so browser
  // scroll clamping cannot overwrite the incoming view's saved position.
  assert.match(chat, /beginScrollTransition\(`thread:private:\$\{g\.partnerId\}`\)/)
  assert.match(chat, /beginScrollTransition\('list:private'\)/)
  assert.match(chat, /if \(restoringScrollRef\.current\) return/)

  // Threads remember distance from the bottom and reopen at the latest
  // message when they were left there; a focused message still wins.
  assert.match(chat, /bottomDistance/)
  assert.match(chat, /saved\.bottomDistance <= 120 \? maxTop/)
  assert.match(chat, /hasFocusedTarget/)
})
