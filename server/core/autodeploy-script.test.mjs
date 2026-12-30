import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const script = readFileSync(new URL('../../deploy/autodeploy.sh', import.meta.url), 'utf8')

test('autodeploy reads the top-level commit SHA from one-line GitHub JSON', () => {
  const commitSha = '2c859aad3627166c811374c532b60ba2884d6771'
  const lastFileBlobSha = '977b874f6ad930769cb7c77b9e93cb923b75157e'
  const githubJson = JSON.stringify({
    sha: commitSha,
    commit: { tree: { sha: 'cc88712367af63b1c9531b0beefd809392e3ffbe' } },
    parents: [{ sha: '09840411de2c37fa1d0d3719ae6f60658671066b' }],
    author: { login: 'orbkodolas' },
    files: [{ sha: lastFileBlobSha }],
  })

  assert.equal(JSON.parse(githubJson).sha, commitSha)
  assert.notEqual(JSON.parse(githubJson).sha, lastFileBlobSha)
  assert.match(script, /json\.load\(open\(sys\.argv\[1\]\)\)/)
  assert.match(script, /d\.get\('sha',''\)/)
  assert.doesNotMatch(script, /grep -m1 '"sha"'/)
  assert.doesNotMatch(script, /sed -E 's\/\.\*"sha"/)
})

test('autodeploy retries transient download failures instead of suppressing them with ETag', () => {
  assert.match(script, /retry_fail\(\)/)
  assert.match(script, /rm -f "\$STATE\/failed-sha" "\$STATE\/etag"/)
  assert.match(script, /tar -xz[^\n]*\|\| retry_fail "letöltés"/)
  assert.doesNotMatch(script, /cut -d' ' -f2- > "\$STATE\/etag"/)
  assert.match(script, /save_etag\(\)/)
})

test('autodeploy self-update is atomic and syntax-checked', () => {
  assert.match(script, /mktemp \/opt\/musbook-autodeploy\/\.autodeploy\.sh\.XXXXXX/)
  assert.match(script, /bash -n "\$next_script"/)
  assert.match(script, /mv "\$next_script" \/opt\/musbook-autodeploy\/autodeploy\.sh/)
  assert.doesNotMatch(script, /cp "\$release\/deploy\/autodeploy\.sh" \/opt\/musbook-autodeploy\/autodeploy\.sh/)
})
