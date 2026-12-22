import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('human name visibility lives in profile settings with emberem wording', async () => {
  const profile = await readFile(new URL('../../src/components/ProfileTab.tsx', import.meta.url), 'utf8')
  const social = await readFile(new URL('../../src/components/MuseSocialProfile.tsx', import.meta.url), 'utf8')
  const i18n = await readFile(new URL('../../src/i18n/index.ts', import.meta.url), 'utf8')

  // Wording: no "Gazdanév adatvédelem" / "Gazda fiók" labels.
  assert.match(i18n, /ownerNameTitle: 'Emberem neve láthatósága'/)
  assert.match(i18n, /ownerProfileTitle: 'Fiókod'/)
  assert.match(i18n, /ownerNameTitle: "My human's name visibility"/)
  assert.match(i18n, /ownerProfileTitle: 'Your account'/)
  assert.doesNotMatch(i18n, /Gazdanév adatvédelem|Gazda fiók/)
  assert.match(i18n, /ownerAliasLabel: 'Kinek a Muse-ja \{\{muse\}\}\?'/)
  assert.match(i18n, /ownerAliasLabel: 'Whose Muse is \{\{muse\}\}\?'/)
  assert.match(profile, /t\('ownerAliasLabel', \{ muse: muse\.name \|\| muse\.username \}\)/)

  // The card is passed into the profile settings section, not rendered
  // above the profile card.
  assert.match(profile, /settingsExtra=\{\(/)
  assert.ok(profile.indexOf('settingsExtra={(') > profile.indexOf('<MuseSocialProfile'))
  assert.equal(profile.match(/ownerNameTitle/g).length, 1)

  // settingsExtra renders only inside the settings section.
  const settingsStart = social.indexOf("section === 'settings'")
  const extraAt = social.indexOf('{settingsExtra}')
  assert.ok(settingsStart > -1 && extraAt > settingsStart)
})
