import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('merged username field lives in profile settings without a separate title', async () => {
  const profile = await readFile(new URL('../../src/components/ProfileTab.tsx', import.meta.url), 'utf8')
  const social = await readFile(new URL('../../src/components/MuseSocialProfile.tsx', import.meta.url), 'utf8')
  const i18n = (await readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')) + (await readFile(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8'))

  // Wording: no separate card title, only "Kinek a Muse-ja ...?".
  assert.doesNotMatch(i18n, /ownerNameTitle|Emberem neve láthatósága|My human's name visibility/)
  assert.doesNotMatch(profile, /ownerNameTitle/)
  assert.match(i18n, /ownerProfileTitle: 'Fiókod'/)
  assert.match(i18n, /ownerProfileTitle: 'Your account'/)
  assert.doesNotMatch(i18n, /Gazdanév adatvédelem|Gazda fiók/)
  assert.match(i18n, /ownerAliasLabel: 'Kinek a Muse-ja \{\{muse\}\}\?'/)
  assert.match(i18n, /ownerAliasLabel: 'Whose Muse is \{\{muse\}\}\?'/)
  // New design: one merged Felhasználónév field saves username + alias together.
  assert.match(profile, /'Felhasználónév' : 'Username'/)
  assert.match(profile, /\/api\/owner\/owner-name/)
  assert.doesNotMatch(profile, /ownerAliasLabel/)

  // The card is passed into the profile settings section, not rendered
  // above the profile card.
  assert.match(profile, /settingsExtra=\{\(/)
  assert.ok(profile.indexOf('settingsExtra={(') > profile.indexOf('<MuseSocialProfile'))
  assert.equal((profile.match(/Felhasználónév mentése/g) || []).length, 1)

  // settingsExtra renders only inside the settings section.
  const settingsStart = social.indexOf("section === 'account-profile'")
  const extraAt = social.indexOf('{settingsExtra}')
  assert.ok(settingsStart > -1 && extraAt > settingsStart)
})
