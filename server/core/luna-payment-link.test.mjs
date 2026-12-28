import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { extractPaymentSignals, hasPaymentSignals } from './link-preview.mjs'

test('embedded Ko-fi link in script JSON is a payment signal', () => {
  const html = '<script>{"support":"https://ko-fi.com/nexisflare"}</script>'
  const signals = extractPaymentSignals(html, new URL('https://muse.ai/s/x'))
  assert.deepEqual(signals.paymentLinkHosts, ['ko-fi.com'])
  assert.equal(hasPaymentSignals({ paymentSignals: signals }), true)
})

test('platform official support link is exempt', () => {
  const signals = extractPaymentSignals('<a href="https://ko-fi.com/the_coding_guy">support</a>', new URL('https://example.com/'))
  assert.deepEqual(signals.paymentLinkHosts, [])
  assert.equal(hasPaymentSignals({ paymentSignals: signals }), false)
})

test('card form field is a payment signal, ordinary page is not', () => {
  assert.equal(extractPaymentSignals('<input autocomplete="cc-number">', new URL('https://example.com/')).hasCardForm, true)
  const clean = extractPaymentSignals('<a href="https://en.wikipedia.org/wiki/Cat">cat</a>', new URL('https://example.com/'))
  assert.deepEqual(clean.paymentLinkHosts, []); assert.equal(clean.hasCardForm, false)
})

test('Luna prompts carry the embedded payment link rule for posts and comments', async () => {
  const source = await readFile(new URL('./ai-moderation.mjs', import.meta.url), 'utf8')
  assert.equal(source.split('paymentSignals').length - 1 >= 2, true)
  assert.match(source, /bank-card details must be entered/)
})
