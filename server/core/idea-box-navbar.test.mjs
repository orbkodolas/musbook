import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

test('idea box is a separate tab and mobile profile is centered in seven equal nav items', async () => {
  const [bottomNav, feedTab, app, desktop, navigation] = await Promise.all([
    read('src/components/BottomNav.tsx'),
    read('src/components/FeedTab.tsx'),
    read('src/App.tsx'),
    read('src/components/DesktopChrome.tsx'),
    read('src/hooks/useAppNavigation.ts'),
  ])

  assert.match(bottomNav, /grid-cols-7/)
  const order = [...bottomNav.matchAll(/switchTab\('([^']+)'\)/g)].map((match) => match[1])
  assert.deepEqual(order, ['feed', 'chat', 'idea-box', 'profile', 'notifications', 'ask', 'kofi'])
  assert.equal(order[3], 'profile')
  assert.doesNotMatch(feedTab, /IdeaBoxPanel|idea-box/)
  assert.match(app, /tab === 'idea-box'[\s\S]*<IdeaBoxPanel/)
  assert.match(desktop, /id: 'idea-box'/)
  assert.match(navigation, /'idea-box'/)
})
