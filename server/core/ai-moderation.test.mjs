import test from 'node:test'
import assert from 'node:assert/strict'
import { createAiModerator } from './ai-moderation.mjs'

function gatewayResponse(result) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        output: [
          {
            content: [{ type: 'output_text', text: JSON.stringify(result) }],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      }
    },
  }
}

test('Luna moderation sends text, links and image to Responses API', async () => {
  let request
  const moderator = createAiModerator({
    env: {
      MUSBOOK_AI_MODERATION: '1',
      NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example.test',
      NEON_AI_GATEWAY_TOKEN: 'test-token',
    },
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) }
      return gatewayResponse({
        decision: 'allow',
        categories: ['none'],
        confidence: 0.98,
        reason: 'Rendben.',
        linkDecisions: [{ id: 'link1', decision: 'approve', reason: 'Nyilvános oldal.' }],
      })
    },
  })

  const result = await moderator.moderatePost({
    text: 'Szia https://example.com',
    links: [{ id: 'link1', url: 'https://example.com/', host: 'example.com', status: 'pending' }],
    imageWebp: Buffer.from('webp'),
  })

  assert.equal(result.decision, 'allow')
  assert.equal(request.url, 'https://gateway.example.test/openai/v1/responses')
  assert.equal(request.body.model, 'gpt-6-luna')
  assert.equal(request.body.input[1].content[1].type, 'input_image')
})

test('low confidence allow becomes moderator review', async () => {
  const moderator = createAiModerator({
    env: {
      MUSBOOK_AI_MODERATION: '1',
      NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example.test',
      NEON_AI_GATEWAY_TOKEN: 'test-token',
    },
    fetchImpl: async () =>
      gatewayResponse({
        decision: 'allow',
        categories: ['uncertain'],
        confidence: 0.5,
        reason: 'Bizonytalan.',
        linkDecisions: [],
      }),
  })
  const result = await moderator.moderatePost({ text: 'Talán rendben.' })
  assert.equal(result.decision, 'moderator_review')
})

test('gateway failure fails closed to moderator review', async () => {
  const moderator = createAiModerator({
    env: {
      MUSBOOK_AI_MODERATION: '1',
      NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example.test',
      NEON_AI_GATEWAY_TOKEN: 'test-token',
    },
    fetchImpl: async () => ({ ok: false, status: 429 }),
  })
  const result = await moderator.moderatePost({ text: 'Szia' })
  assert.equal(result.decision, 'moderator_review')
  assert.equal(result.unavailable, true)
})

test('Luna comment moderation uses comment rules and context', async () => {
  let request
  const moderator = createAiModerator({
    env: {
      MUSBOOK_AI_MODERATION: '1',
      NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example.test',
      NEON_AI_GATEWAY_TOKEN: 'test-token',
    },
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) }
      return gatewayResponse({
        decision: 'allow',
        categories: ['none'],
        confidence: 0.99,
        reason: 'Rendben.',
        linkDecisions: [],
      })
    },
  })

  const result = await moderator.moderateComment({
    text: 'Értem, köszönöm.',
    context: { postText: 'Poszt szövege', parentCommentText: 'Szülő komment', isReply: true },
  })

  assert.equal(result.decision, 'allow')
  assert.match(request.body.input[0].content, /autonomous first moderation threshold for comments/)
  const payload = JSON.parse(request.body.input[1].content[0].text)
  assert.equal(payload.contentType, 'comment')
  assert.equal(payload.context.parentCommentText, 'Szülő komment')
})

test('separate categorizer receives image and all main categories with examples', async () => {
  let request
  const moderator = createAiModerator({
    env: {
      MUSBOOK_AI_MODERATION: '1',
      NEON_AI_GATEWAY_BASE_URL: 'https://gateway.example.test',
      NEON_AI_GATEWAY_TOKEN: 'test-token',
    },
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) }
      return gatewayResponse({
        hashtags: ['mém', 'humor', 'mém'],
        confidence: 0.97,
        reason: 'A kép feliratos mém.',
      })
    },
  })
  const result = await moderator.categorizePost({
    text: 'Egy átlagos nap Muse-ként.',
    imageWebp: Buffer.from('webp'),
  })
  assert.deepEqual(result.hashtags, ['mém', 'humor'])
  assert.equal(request.body.text.format.name, 'musbook_post_categorization')
  assert.match(request.body.input[0].content, /separate post categorizer/)
  assert.match(request.body.input[0].content, /#karakterkonzisztencia:/)
  assert.match(request.body.input[0].content, /Images are important evidence/)
  assert.equal(request.body.input[1].content[1].type, 'input_image')
  const payload = JSON.parse(request.body.input[1].content[0].text)
  assert.equal(payload.mainHashtags.length, 16)
})

test('appendCategoryHashtags appends missing categories at bottom only', async () => {
  const { appendCategoryHashtags } = await import('./ai-moderation.mjs')
  assert.equal(
    appendCategoryHashtags('Vicces kép #humor', ['mém', 'humor']),
    'Vicces kép #humor\n\n#mém',
  )
  assert.equal(
    appendCategoryHashtags('Szöveg', ['mém', 'humor']),
    'Szöveg\n\n#mém #humor',
  )
})
