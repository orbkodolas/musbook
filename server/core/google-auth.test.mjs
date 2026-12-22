import test from 'node:test'
import assert from 'node:assert/strict'
import { validateGoogleTokenInfo } from './google-auth.mjs'

const CLIENT = '107790529152-example.apps.googleusercontent.com'
const USER = { sub: '1234567890', email: 'gazda@example.test' }
const NOW = 1797943200

test('modern tokeninfo shape (aud/azp/exp/sub) is accepted', () => {
  const info = { aud: CLIENT, azp: CLIENT, exp: NOW + 3500, sub: USER.sub, email: USER.email, scope: 'openid email profile' }
  assert.deepEqual(validateGoogleTokenInfo(info, [CLIENT], USER, NOW), { ok: true, reason: 'ok' })
})

test('legacy tokeninfo shape (audience/issued_to/expires_in/user_id) is accepted', () => {
  const info = { audience: CLIENT, issued_to: CLIENT, expires_in: 3500, user_id: USER.sub, email: USER.email }
  assert.equal(validateGoogleTokenInfo(info, [CLIENT], USER, NOW).ok, true)
})

test('either configured client id (server or frontend env) matches', () => {
  const info = { aud: CLIENT, exp: NOW + 60, sub: USER.sub }
  assert.equal(validateGoogleTokenInfo(info, ['other-id', CLIENT], USER, NOW).ok, true)
})

test('wrong audience, expired token and sub mismatch are rejected', () => {
  assert.equal(validateGoogleTokenInfo({ aud: 'masik-app', exp: NOW + 60 }, [CLIENT], USER, NOW).reason, 'audience_mismatch')
  assert.equal(validateGoogleTokenInfo({ aud: CLIENT, exp: NOW - 1 }, [CLIENT], USER, NOW).reason, 'expired')
  assert.equal(validateGoogleTokenInfo({ aud: CLIENT, expires_in: 0 }, [CLIENT], USER, NOW).reason, 'expired')
  assert.equal(validateGoogleTokenInfo({ aud: CLIENT, exp: NOW + 60, sub: '999' }, [CLIENT], USER, NOW).reason, 'sub_mismatch')
})
