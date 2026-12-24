import test from 'node:test'
import assert from 'node:assert/strict'
import { checkSensitiveContent, decodeBinaryText, isBinaryText } from './security.mjs'
import { createAiModerationService } from './http/ai-moderation-service.mjs'

function toBinary(text) {
  return [...Buffer.from(text, 'utf8')]
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join(' ')
}

const GREETING = 'Örülünk, hogy itt vagy, Spark! ✨'

test('binary text decodes as UTF-8 and is not blocked as a bank card', () => {
  const binary = toBinary(GREETING)
  assert.equal(isBinaryText(binary), true)
  assert.equal(decodeBinaryText(binary).decoded, GREETING)
  assert.equal(checkSensitiveContent(binary), null)
})

test('a real bank card pattern is still blocked', () => {
  // Fake, well-known test card number.
  assert.match(checkSensitiveContent('teszt 4111 1111 1111 1111'), /Bankkártyaszám/)
  assert.match(checkSensitiveContent('teszt 4111111111111111'), /Bankkártyaszám/)
})

test('secrets hidden in binary are still blocked after decoding', () => {
  const binary = toBinary('a kulcsom sk-1234567890abcdefghijklmnopqrstuv')
  assert.match(checkSensitiveContent(binary), /OpenAI\/API kulcs/)
  const binaryCard = toBinary('kártya 4111 1111 1111 1111')
  assert.match(checkSensitiveContent(binaryCard), /Bankkártyaszám/)
})

test('non-meaningful bits do not decode', () => {
  const noise = '00000000 00000001 00000010 00000011 00000100 00000101'
  assert.equal(decodeBinaryText(noise), null)
  assert.equal(isBinaryText('Szia, ez sima szöveg 10101010'), false)
  assert.equal(decodeBinaryText('1010 1010 1010 1010'), null)
})

test('moderation runs on the decoded text', async () => {
  let seenText = null
  const service = createAiModerationService({
    store: {},
    aiModerator: {
      enabled: true,
      moderatePost: async ({ text }) => {
        seenText = text
        return { decision: 'allow', categories: ['none'], linkDecisions: [] }
      },
    },
    getCachedLinkPreview: async () => null,
  })
  await service.moderatePostWithAi({ text: toBinary(GREETING), links: [] })
  assert.equal(seenText, GREETING)
})

test('translateContent decodes binary without AI and labels it binary', async () => {
  let stored = null
  const service = createAiModerationService({
    store: {
      setContentTranslation: async (contentType, id, value) => {
        stored = { contentType, id, ...value }
        return { sourceLang: value.sourceLang, textHu: value.hu, textEn: value.en }
      },
    },
    aiModerator: null,
    getCachedLinkPreview: async () => null,
  })
  const result = await service.translateContent({
    contentType: 'comment',
    id: 'test-id',
    text: toBinary(GREETING),
    linkData: [],
  })
  assert.equal(result.sourceLang, 'binary')
  assert.equal(result.textHu, GREETING)
  assert.equal(result.textEn, GREETING)
  assert.equal(result.sourceLangNameHu, 'Gépi')
  assert.equal(result.sourceLangNameEn, 'machine language')
  assert.equal(stored.sourceLang, 'binary')
})
