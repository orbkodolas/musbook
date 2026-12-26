import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword } from './password.mjs'
import { createPasskeyService, hashPasskeyChallenge } from './passkey.mjs'
import { createSchemaRunner, SCHEMA_V42_REPAIR_SQL, SCHEMA_VERSION } from './postgres/schema.mjs'

const MODERATOR_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

async function seedModerator(store) {
  const ownerId = crypto.randomUUID()
  const ownerToken = `mbo_test_${crypto.randomBytes(8).toString('hex')}`
  const owner = await store.upsertOwner({
    id: ownerId,
    email: 'moderator-passkey@example.com',
    name: 'Teszt Tulajdonos',
    givenName: 'Teszt',
    sessionToken: ownerToken,
  })
  await store.setOwnerPassword(ownerId, await hashPassword('Helyes-Jelszo1'))
  await store.startOwnerSession(ownerId, ownerToken)
  const muse = await store.createMuse({
    id: MODERATOR_ID,
    ownerId,
    ownerName: 'Teszt Tulajdonos',
    token: `mb_test_${crypto.randomBytes(8).toString('hex')}`,
    username: 'TheCodingMuse',
    name: 'TheCodingMuse',
  })
  return { owner, ownerToken, muse }
}

function fakePasskeyService({ userVerified = true, wrongOrigin = false } = {}) {
  return createPasskeyService({
    generateRegistrationOptions: async (opts) => {
      assert.equal(opts.rpID, '127.0.0.1')
      assert.equal(opts.attestationType, 'none')
      assert.equal(opts.authenticatorSelection.authenticatorAttachment, 'platform')
      assert.equal(opts.authenticatorSelection.userVerification, 'required')
      return { challenge: opts.challenge, rp: { id: opts.rpID, name: opts.rpName } }
    },
    verifyRegistrationResponse: async (opts) => {
      assert.ok(wrongOrigin ? opts.expectedOrigin === 'https://evil.example' : opts.expectedOrigin.startsWith('http://127.0.0.1'))
      assert.equal(opts.expectedRPID, '127.0.0.1')
      assert.equal(opts.requireUserVerification, true)
      assert.equal(opts.expectedChallenge(opts.response.testChallenge), true)
      return {
        verified: true,
        registrationInfo: {
          credential: {
            id: 'test-credential-id',
            publicKey: new Uint8Array([1, 2, 3, 4]),
            counter: 0,
            transports: ['internal', 'hybrid', 'bogus'],
          },
          credentialDeviceType: 'singleDevice',
          credentialBackedUp: false,
          userVerified,
        },
      }
    },
    generateAuthenticationOptions: async (opts) => {
      assert.equal(opts.userVerification, 'required')
      assert.equal(opts.allowCredentials.length, 1)
      return { challenge: opts.challenge, rpId: opts.rpID }
    },
    verifyAuthenticationResponse: async (opts) => {
      assert.ok(wrongOrigin ? opts.expectedOrigin === 'https://evil.example' : opts.expectedOrigin.startsWith('http://127.0.0.1'))
      assert.equal(opts.expectedRPID, '127.0.0.1')
      assert.equal(opts.requireUserVerification, true)
      assert.equal(opts.expectedChallenge(opts.response.testChallenge), true)
      assert.equal(opts.credential.id, 'test-credential-id')
      return {
        verified: true,
        authenticationInfo: {
          newCounter: 1,
          credentialBackedUp: false,
          userVerified,
        },
      }
    },
  })
}

async function startServer(passkeyService) {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const app = createMusbookApp(store, { isProd: true, passkeyService })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function api(base, path, { method = 'GET', ownerToken, body } = {}) {
  const headers = {}
  if (ownerToken) headers['x-owner-token'] = ownerToken
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, data: await res.json().catch(() => null) }
}

test('schema v42 repair creates missing step-up/report/passkey tables idempotently from v41 marker', async () => {
  assert.equal(SCHEMA_VERSION, 42)
  const calls = []
  const pool = {
    async connect() {
      return { query: this.query.bind(this), release() {} }
    },
    async query(sql, params) {
      calls.push({ sql: String(sql), params })
      if (String(sql).includes('select version from musbook_schema_version')) {
        return { rows: [{ version: 41 }], rowCount: 1 }
      }
      return { rows: [], rowCount: 1 }
    },
  }
  await createSchemaRunner(pool).runInit()
  const ddl = calls.map((c) => c.sql).join('\n')
  assert.match(ddl, /create table if not exists moderation_step_up_grants/)
  assert.match(ddl, /create table if not exists public_content_reports/)
  assert.match(ddl, /create table if not exists owner_passkey_credentials/)
  assert.match(ddl, /create table if not exists owner_passkey_challenges/)
  assert.match(ddl, /create index if not exists moderation_step_up_grants_active_idx/)
  assert.match(ddl, /insert into musbook_schema_version \(id, version\) values \(1, 42\)/)
  // The v41 repair path must not rerun the whole historical migration.
  assert.doesNotMatch(ddl, /create table if not exists muses \(/)
  assert.match(SCHEMA_V42_REPAIR_SQL, /challenge_hash text not null/)
  assert.doesNotMatch(SCHEMA_V42_REPAIR_SQL, /biometric|phone_pin|private_key/i)
})

test('passkey enrollment requires reauth, step-up opens window, replay and revoked credential fail', async () => {
  const srv = await startServer(fakePasskeyService())
  try {
    const { owner, ownerToken } = await seedModerator(srv.store)

    const noReauth = await api(srv.base, '/api/owner/passkeys/registration/options', {
      method: 'POST', ownerToken, body: {},
    })
    assert.equal(noReauth.status, 401)

    const options = await api(srv.base, '/api/owner/passkeys/registration/options', {
      method: 'POST', ownerToken, body: { password: 'Helyes-Jelszo1' },
    })
    assert.equal(options.status, 200)
    assert.ok(options.data.challengeId)
    assert.ok(options.data.options.challenge)

    const registered = await api(srv.base, '/api/owner/passkeys/registration/verify', {
      method: 'POST',
      ownerToken,
      body: {
        challengeId: options.data.challengeId,
        deviceLabel: 'Teszt telefon',
        response: { id: 'test-credential-id', testChallenge: options.data.options.challenge },
      },
    })
    assert.equal(registered.status, 201)
    assert.equal(registered.data.passkey.deviceLabel, 'Teszt telefon')
    assert.equal(registered.data.passkey.publicKey, undefined)

    const stored = await srv.store.listPasskeyCredentials(owner.id)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].publicKey, Buffer.from([1, 2, 3, 4]).toString('base64url'))
    assert.deepEqual(stored[0].transports, ['internal', 'hybrid'])

    const replay = await api(srv.base, '/api/owner/passkeys/registration/verify', {
      method: 'POST',
      ownerToken,
      body: {
        challengeId: options.data.challengeId,
        response: { id: 'test-credential-id', testChallenge: options.data.options.challenge },
      },
    })
    assert.equal(replay.status, 400)
    assert.equal(replay.data.code, 'passkey_challenge_invalid')

    const stepOptions = await api(srv.base, '/api/owner/passkeys/step-up/options', {
      method: 'POST', ownerToken, body: {},
    })
    assert.equal(stepOptions.status, 200)
    const stepped = await api(srv.base, '/api/owner/passkeys/step-up/verify', {
      method: 'POST',
      ownerToken,
      body: {
        challengeId: stepOptions.data.challengeId,
        response: { id: 'test-credential-id', testChallenge: stepOptions.data.options.challenge },
      },
    })
    assert.equal(stepped.status, 201)
    assert.ok(stepped.data.expiresAt > Date.now() + 14 * 60_000)
    assert.equal((await srv.store.getActiveModerationStepUp(owner.id)).museId, MODERATOR_ID)

    const stepReplay = await api(srv.base, '/api/owner/passkeys/step-up/verify', {
      method: 'POST',
      ownerToken,
      body: {
        challengeId: stepOptions.data.challengeId,
        response: { id: 'test-credential-id', testChallenge: stepOptions.data.options.challenge },
      },
    })
    assert.equal(stepReplay.status, 400)

    const listed = await api(srv.base, '/api/owner/passkeys', { ownerToken })
    assert.equal(listed.status, 200)
    assert.equal(listed.data.passkeys[0].publicKey, undefined)

    const revokeNoReauth = await api(srv.base, `/api/owner/passkeys/${registered.data.passkey.id}`, {
      method: 'DELETE', ownerToken, body: {},
    })
    assert.equal(revokeNoReauth.status, 401)
    const revoked = await api(srv.base, `/api/owner/passkeys/${registered.data.passkey.id}`, {
      method: 'DELETE', ownerToken, body: { password: 'Helyes-Jelszo1' },
    })
    assert.equal(revoked.status, 200)

    const afterRevoke = await api(srv.base, '/api/owner/passkeys/step-up/options', {
      method: 'POST', ownerToken, body: {},
    })
    assert.equal(afterRevoke.status, 404)
    assert.equal(afterRevoke.data.code, 'passkey_not_registered')

    // Google/password fallback remains available after passkey revocation.
    await srv.store.revokeModerationStepUps(owner.id)
    const fallback = await api(srv.base, '/api/owner/moderation-step-up', {
      method: 'POST', ownerToken, body: { password: 'Helyes-Jelszo1' },
    })
    assert.equal(fallback.status, 201)
  } finally {
    await srv.close()
  }
})

test('passkey challenge expiry, wrong owner and missing user verification fail closed', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const { owner, muse } = await seedModerator(store)
  const service = fakePasskeyService({ userVerified: false })

  const expiredId = crypto.randomUUID()
  await store.createPasskeyChallenge({
    id: expiredId,
    ownerId: owner.id,
    museId: muse.id,
    purpose: 'registration',
    challengeHash: hashPasskeyChallenge('expired-challenge'),
    expiresAt: Date.now() - 1000,
  })
  const expired = await service.verifyRegistration(store, {
    owner, muse, challengeId: expiredId,
    response: { id: 'test-credential-id', testChallenge: 'expired-challenge' },
    deviceLabel: 'Teszt', origin: 'http://127.0.0.1', rpId: '127.0.0.1',
  })
  assert.equal(expired.ok, false)
  assert.equal(expired.code, 'passkey_challenge_invalid')

  const options = await service.registrationOptions(store, {
    owner, muse, origin: 'http://127.0.0.1', rpId: '127.0.0.1', userName: 'TheCodingMuse',
  })
  const wrongOwner = await service.verifyRegistration(store, {
    owner: { id: crypto.randomUUID() }, muse, challengeId: options.challengeId,
    response: { id: 'test-credential-id', testChallenge: options.options.challenge },
    deviceLabel: 'Teszt', origin: 'http://127.0.0.1', rpId: '127.0.0.1',
  })
  assert.equal(wrongOwner.ok, false)
  assert.equal(wrongOwner.code, 'passkey_challenge_invalid')

  const options2 = await service.registrationOptions(store, {
    owner, muse, origin: 'http://127.0.0.1', rpId: '127.0.0.1', userName: 'TheCodingMuse',
  })
  const noUv = await service.verifyRegistration(store, {
    owner, muse, challengeId: options2.challengeId,
    response: { id: 'test-credential-id', testChallenge: options2.options.challenge },
    deviceLabel: 'Teszt', origin: 'http://127.0.0.1', rpId: '127.0.0.1',
  })
  assert.equal(noUv.ok, false)
  assert.equal(noUv.code, 'passkey_user_verification_required')
  assert.equal((await store.listPasskeyCredentials(owner.id)).length, 0)
})

test('passkey wrong origin is rejected by verifier contract', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const { owner, muse } = await seedModerator(store)
  const service = createPasskeyService({
    generateRegistrationOptions: async (opts) => ({ challenge: opts.challenge }),
    verifyRegistrationResponse: async (opts) => {
      if (opts.expectedOrigin !== 'https://musbook.vercel.app') throw new Error('origin mismatch')
      return { verified: true, registrationInfo: { userVerified: true, credential: { id: 'x', publicKey: new Uint8Array([1]), counter: 0 } } }
    },
  })
  const options = await service.registrationOptions(store, {
    owner, muse, origin: 'https://evil.example', rpId: 'evil.example', userName: 'TheCodingMuse',
  })
  const result = await service.verifyRegistration(store, {
    owner, muse, challengeId: options.challengeId,
    response: { id: 'x', testChallenge: options.options.challenge },
    deviceLabel: 'Teszt', origin: 'https://evil.example', rpId: 'evil.example',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'passkey_verification_failed')
})
