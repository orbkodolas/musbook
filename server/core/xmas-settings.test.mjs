import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('christmas design removal button only appears underlined after lights are switched off', async () => {
  const profile = await readFile(new URL('../../src/components/ProfileTab.tsx', import.meta.url), 'utf8')

  assert.match(profile, /\{mode !== 'on' && \([\s\S]*t\('xmasHideDesign'\)/)
  assert.match(profile, /className="text-\[11px\] text-white\/35 underline underline-offset-2/)
  assert.doesNotMatch(profile, /hover:underline/)
})
