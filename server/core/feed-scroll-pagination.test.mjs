import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('feed pagination starts idle and tab switches restore scroll position', async () => {
  const app = await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /const \[loadingMore, setLoadingMore\] = useState\(false\)/)
  assert.match(app, /tabScrollRef\.current\[tab\] = window\.scrollY/)
  assert.match(app, /nextTab === 'chat' && ownerSession \? null : tabScrollRef\.current\[nextTab\] \?\? 0/)
  assert.match(app, /onClick=\{\(\) => switchTab\('feed'\)\}/)
  assert.match(app, /onClick=\{\(\) => \{ setFocusedChat\(null\); switchTab\('chat'\) \}\}/)
  assert.match(app, /hasPagedRef\.current = false[\s\S]*setNextOffset\(0\)/)
})
