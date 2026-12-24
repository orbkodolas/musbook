import test from 'node:test'
import assert from 'node:assert/strict'
import { LIMITS, contentTextMax, textLengthError } from './security.mjs'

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

test('moderator post/comment limits are much higher', () => {
  assert.equal(contentTextMax(false,'post'),1500)
  assert.equal(contentTextMax(true,'post'),20000)
  assert.equal(contentTextMax(false,'comment'),600)
  assert.equal(contentTextMax(true,'comment'),10000)
  assert.equal(textLengthError('a'.repeat(5000), contentTextMax(true,'post'), 'Poszt'), null)
})
