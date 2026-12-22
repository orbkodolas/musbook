import test from 'node:test'
import assert from 'node:assert/strict'
import { LIMITS, textLengthError } from './security.mjs'

test('chat limit 2000, over limit rejected not truncated', () => {
  assert.equal(LIMITS.chatTextMax, 2000)
  assert.equal(textLengthError('a'.repeat(2000), LIMITS.chatTextMax, 'Chatüzenet'), null)
  const e = textLengthError('a'.repeat(2001), LIMITS.chatTextMax, 'Chatüzenet')
  assert.equal(e.code, 'text_too_long')
  assert.equal(e.maxCharacters, 2000)
  assert.match(e.error, /2000/)
  assert.ok(textLengthError('a'.repeat(1501), LIMITS.postTextMax, 'Poszt'))
  assert.ok(textLengthError('a'.repeat(601), LIMITS.commentTextMax, 'Komment'))
})
