import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Neked capsule scroll blur follows header visibility, tap blur stays separate', () => {
  const hook = readFileSync(new URL('../../src/hooks/useHideBarsOnFeedScroll.ts', import.meta.url), 'utf8')
  const header = readFileSync(new URL('../../src/components/AppHeader.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')

  // Scroll blur is state-driven: hidden header keeps it, visible header removes it.
  assert.match(hook, /const \[barsVisible, setBarsVisible\] = useState\(true\)/)
  assert.match(hook, /bottomNavVisibleRef\.current = visible\s+setBarsVisible\(visible\)/)
  assert.match(hook, /bottomNavVisibleRef\.current = true\s+setBarsVisible\(true\)/)
  assert.match(hook, /element\.classList\.toggle\('feed-sort-floating-blur', !visible\)/)
  assert.match(hook, /return \{ bottomNavRef, topHeaderRef, barsVisible \}/)
  assert.doesNotMatch(hook, /setTimeout/)
  assert.doesNotMatch(hook, /classList\.remove\('feed-sort-floating-blur'\)/)

  // A recreated portal/rerender receives the current header state from React.
  assert.match(app, /const \{ bottomNavRef, topHeaderRef, barsVisible \} = useHideBarsOnFeedScroll/)
  assert.match(app, /headerBarsVisible=\{barsVisible\}/)
  assert.match(header, /headerBarsVisible \? '' : 'feed-sort-floating-blur '/)

  // The solid-to-blur transition and light/ripple animation still run on scroll hide,
  // in both floating and fixed navbar modes.
  assert.match(css, /\[data-feed-sort-floating\] > button \{ transition: background-color \.38s ease, backdrop-filter \.38s ease/)
  assert.match(hook, /if \(!visible\) \{[\s\S]*querySelector\('\.report-submit-ripple'\)[\s\S]*duration: 1\.26/)
  assert.match(hook, /querySelector\('\.report-option-blur'\)[\s\S]*opacity: 1, duration: 0\.5, delay: 0\.25/)
  assert.match(hook, /y: visible \? 0 : floatingNavbar \? 8 : 68/)

  // Tap feedback uses its own transient class; its timer cannot remove scroll blur.
  assert.match(header, /classList\.add\('feed-sort-floating-tap-blur'\)/)
  assert.match(header, /classList\.remove\('feed-sort-floating-tap-blur'\)/)
  assert.doesNotMatch(header, /classList\.(?:add|remove)\('feed-sort-floating-blur'\)/)
  assert.match(header, /clearTimeout\(capsuleTapBlurTimeoutRef\.current\)/)
  assert.match(css, /\.feed-sort-floating-blur > button, \.feed-sort-floating-tap-blur > button/)
})
