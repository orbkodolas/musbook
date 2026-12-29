import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createMemoryStore } from './store-mem.mjs'
import { withAcceptedLegal } from './test-helpers.mjs'
import { createMusbookApp } from './app.mjs'
import { hashPassword } from './password.mjs'
import { classifyPasskeyVerificationError, createPasskeyService, hashPasskeyChallenge } from './passkey.mjs'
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
  await store.linkGoogleToOwner(ownerId, 'google-sub-test')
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
    logger: { warn() {} },
    generateRegistrationOptions: async (opts) => {
      assert.equal(opts.rpID, '127.0.0.1')
      assert.equal(opts.attestationType, 'none')
      assert.equal(opts.authenticatorSelection.authenticatorAttachment, 'platform')
      assert.equal(opts.authenticatorSelection.userVerification, 'required')
      return { challenge: Buffer.from(opts.challenge).toString('base64url'), rp: { id: opts.rpID, name: opts.rpName } }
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
      return { challenge: Buffer.from(opts.challenge).toString('base64url'), rpId: opts.rpID }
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
  const app = createMusbookApp(store, { isProd: true, passkeyService, verifyGoogleToken: async () => ({ ok: true, email: 'reauth@example.com', sub: 'google-sub-test' }) })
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

// Minimal virtual authenticator producing real WebAuthn-shaped
// attestation/assertion bytes (ES256, attestation "none", UP+UV,
// multi-device backed-up flags like a synced Google passkey). This
// exercises SimpleWebAuthn's real generate + verify paths end to end,
// which the mock-based tests above cannot do.
function cborHead(major, value) {
  if (value < 24) return Buffer.from([(major << 5) | value])
  if (value < 256) return Buffer.from([(major << 5) | 24, value])
  const buf = Buffer.alloc(3)
  buf[0] = (major << 5) | 25
  buf.writeUInt16BE(value, 1)
  return buf
}
function cborEncode(value) {
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value])
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8')
    return Buffer.concat([cborHead(3, bytes.length), bytes])
  }
  if (Number.isInteger(value)) {
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value)
  }
  if (value instanceof Map) {
    return Buffer.concat([
      cborHead(5, value.size),
      ...[...value.entries()].flatMap(([k, v]) => [cborEncode(k), cborEncode(v)]),
    ])
  }
  throw new Error(`unsupported CBOR test value: ${typeof value}`)
}
function createVirtualAuthenticator(rpId, origin) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const credentialId = crypto.randomBytes(32)
  const cosePublicKey = cborEncode(new Map([
    [1, 2], [3, -7], [-1, 1],
    [-2, Buffer.from(jwk.x, 'base64url')],
    [-3, Buffer.from(jwk.y, 'base64url')],
  ]))
  const rpIdHash = crypto.createHash('sha256').update(rpId).digest()
  const clientData = (type, challenge) => Buffer.from(JSON.stringify({
    type, challenge, origin, crossOrigin: false,
  }), 'utf8')
  return {
    credentialId: credentialId.toString('base64url'),
    register(challenge) {
      const counter = Buffer.alloc(4)
      const credIdLength = Buffer.alloc(2)
      credIdLength.writeUInt16BE(credentialId.length)
      const authData = Buffer.concat([
        rpIdHash,
        Buffer.from([0x5d]), // UP | UV | BE | BS | AT
        counter,
        Buffer.alloc(16), // AAGUID
        credIdLength,
        credentialId,
        cosePublicKey,
      ])
      const attestationObject = cborEncode(new Map([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]))
      return {
        id: credentialId.toString('base64url'),
        rawId: credentialId.toString('base64url'),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: clientData('webauthn.create', challenge).toString('base64url'),
          attestationObject: attestationObject.toString('base64url'),
          transports: ['internal'],
        },
      }
    },
    authenticate(challenge, counterValue = 1) {
      const counter = Buffer.alloc(4)
      counter.writeUInt32BE(counterValue)
      const authData = Buffer.concat([
        rpIdHash,
        Buffer.from([0x1d]), // UP | UV | BE | BS
        counter,
      ])
      const clientDataJSON = clientData('webauthn.get', challenge)
      const signed = Buffer.concat([
        authData,
        crypto.createHash('sha256').update(clientDataJSON).digest(),
      ])
      const signature = crypto.sign('sha256', signed, privateKey)
      return {
        id: credentialId.toString('base64url'),
        rawId: credentialId.toString('base64url'),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: clientDataJSON.toString('base64url'),
          authenticatorData: authData.toString('base64url'),
          signature: signature.toString('base64url'),
          userHandle: null,
        },
      }
    },
  }
}

test('schema v42 repair creates missing step-up/report/passkey tables idempotently from v41 marker', async () => {
  assert.equal(SCHEMA_VERSION, 54)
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
  assert.match(ddl, /insert into musbook_schema_version \(id, version\) values \(1, 54\)/)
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
      method: 'POST', ownerToken, body: { googleToken: 'google-reauth' },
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
      method: 'DELETE', ownerToken, body: { googleToken: 'google-reauth' },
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
      method: 'POST', ownerToken, body: { googleToken: 'google-reauth' },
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
    logger: { warn() {} },
    generateRegistrationOptions: async (opts) => ({ challenge: Buffer.from(opts.challenge).toString('base64url') }),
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
  assert.equal(result.code, 'passkey_origin_mismatch')
})

test('virtual authenticator registration and step-up verify with real SimpleWebAuthn', async () => {
  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const { owner, muse } = await seedModerator(store)
  const storedHashes = []
  const originalCreateChallenge = store.createPasskeyChallenge.bind(store)
  store.createPasskeyChallenge = async (challenge) => {
    storedHashes.push(challenge.challengeHash)
    return originalCreateChallenge(challenge)
  }
  // No generate/verify overrides: this exercises SimpleWebAuthn 14.x
  // itself with real attestation/assertion bytes. A string challenge
  // would be UTF-8/base64url double-encoded by the library and the
  // authenticator-returned challenge would not match the stored hash,
  // which is exactly how the live Android enrollment failed after
  // Google had already created the passkey.
  const service = createPasskeyService({ logger: { warn() {} } })
  const authenticator = createVirtualAuthenticator('musbook.vercel.app', 'https://musbook.vercel.app')

  const registration = await service.registrationOptions(store, {
    owner, muse, rpId: 'musbook.vercel.app', userName: 'TheCodingMuse',
  })
  assert.equal(Buffer.from(registration.options.challenge, 'base64url').length, 32)
  assert.equal(hashPasskeyChallenge(registration.options.challenge), storedHashes[0])
  assert.equal(registration.options.rp.id, 'musbook.vercel.app')
  assert.equal(registration.options.authenticatorSelection.userVerification, 'required')

  const registered = await service.verifyRegistration(store, {
    owner, muse,
    challengeId: registration.challengeId,
    response: authenticator.register(registration.options.challenge),
    deviceLabel: 'Virtuális telefon',
    origin: 'https://musbook.vercel.app',
    rpId: 'musbook.vercel.app',
  })
  assert.equal(registered.ok, true, JSON.stringify(registered))
  assert.equal(registered.credential.credentialId, authenticator.credentialId)
  assert.equal(registered.credential.deviceType, 'multiDevice')
  assert.equal(registered.credential.backedUp, true)
  assert.deepEqual(registered.credential.transports, ['internal'])

  const stepUp = await service.authenticationOptions(store, {
    owner, muse, rpId: 'musbook.vercel.app',
  })
  assert.equal(stepUp.ok, true)
  assert.equal(Buffer.from(stepUp.options.challenge, 'base64url').length, 32)
  assert.equal(hashPasskeyChallenge(stepUp.options.challenge), storedHashes[1])

  const authenticated = await service.verifyAuthentication(store, {
    owner,
    challengeId: stepUp.challengeId,
    response: authenticator.authenticate(stepUp.options.challenge),
    origin: 'https://musbook.vercel.app',
    rpId: 'musbook.vercel.app',
  })
  assert.equal(authenticated.ok, true, JSON.stringify(authenticated))
  assert.equal(authenticated.credential.counter, 1)
  assert.ok(authenticated.credential.lastUsedAt)
})

test('passkey verification diagnostics classify without logging response details', async () => {
  assert.equal(
    classifyPasskeyVerificationError(new Error('Custom challenge verifier returned false for registration response challenge "secret-challenge"')),
    'passkey_challenge_mismatch',
  )
  const originError = new Error('Unexpected response origin "https://evil.example"')
  originError.code = 'UNEXPECTED_ORIGIN'
  assert.equal(classifyPasskeyVerificationError(originError), 'passkey_origin_mismatch')

  const store = withAcceptedLegal(createMemoryStore({ persistPath: null }))
  await store.init()
  const { owner, muse } = await seedModerator(store)
  const warnings = []
  const service = createPasskeyService({
    logger: { warn: (...args) => warnings.push(args) },
    generateRegistrationOptions: async (opts) => ({ challenge: Buffer.from(opts.challenge).toString('base64url') }),
    verifyRegistrationResponse: async () => {
      throw new Error('Custom challenge verifier returned false for registration response challenge "do-not-log-this"')
    },
  })
  const options = await service.registrationOptions(store, {
    owner, muse, rpId: 'musbook.vercel.app', userName: 'TheCodingMuse',
  })
  const result = await service.verifyRegistration(store, {
    owner, muse, challengeId: options.challengeId,
    response: { id: 'do-not-log-credential' },
    deviceLabel: 'Teszt', origin: 'https://musbook.vercel.app', rpId: 'musbook.vercel.app',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'passkey_challenge_mismatch')
  assert.equal(warnings.length, 1)
  assert.doesNotMatch(JSON.stringify(warnings), /do-not-log/)
  assert.equal(warnings[0][1].code, 'passkey_challenge_mismatch')
})
