import crypto from 'node:crypto'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'

// WebAuthn/passkey confirmation for the moderator step-up window.
//
// Privacy boundary: the phone performs fingerprint/face/PIN user
// verification locally. Musbook receives only the WebAuthn assertion
// and stores the credential ID + public key. Biometric data, the phone
// PIN and the private key never reach this server or its database.
// Challenges are random, purpose-bound, one-time, short-lived and
// persisted only as SHA-256 hashes.

export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000
const ALLOWED_TRANSPORTS = new Set(['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal'])

export function hashPasskeyChallenge(challenge) {
  return crypto.createHash('sha256').update(String(challenge)).digest('hex')
}

export function passkeyChallengeMatches(challenge, expectedHash) {
  const actual = Buffer.from(hashPasskeyChallenge(challenge), 'hex')
  const expected = Buffer.from(String(expectedHash || ''), 'hex')
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

export function sanitizePasskeyTransports(transports) {
  if (!Array.isArray(transports)) return []
  return [...new Set(transports.map((t) => String(t).toLowerCase()).filter((t) => ALLOWED_TRANSPORTS.has(t)))]
}

export function publicPasskeyCredential(credential) {
  if (!credential) return null
  return {
    id: credential.id,
    deviceLabel: credential.deviceLabel || 'Passkey',
    deviceType: credential.deviceType || null,
    backedUp: Boolean(credential.backedUp),
    transports: sanitizePasskeyTransports(credential.transports),
    createdAt: credential.createdAt,
    lastUsedAt: credential.lastUsedAt || null,
    revokedAt: credential.revokedAt || null,
  }
}

function ownerUserId(ownerId) {
  const hex = String(ownerId || '').replace(/-/g, '')
  if (/^[0-9a-f]{32}$/i.test(hex)) return Buffer.from(hex, 'hex')
  return crypto.createHash('sha256').update(String(ownerId || '')).digest()
}

export function createPasskeyService(overrides = {}) {
  const generateRegistration = overrides.generateRegistrationOptions || generateRegistrationOptions
  const verifyRegistration = overrides.verifyRegistrationResponse || verifyRegistrationResponse
  const generateAuthentication = overrides.generateAuthenticationOptions || generateAuthenticationOptions
  const verifyAuthentication = overrides.verifyAuthenticationResponse || verifyAuthenticationResponse

  async function createChallenge(store, { ownerId, museId, purpose }) {
    const challenge = crypto.randomBytes(32).toString('base64url')
    const row = await store.createPasskeyChallenge({
      id: crypto.randomUUID(),
      ownerId,
      museId: museId || null,
      purpose,
      challengeHash: hashPasskeyChallenge(challenge),
      expiresAt: Date.now() + PASSKEY_CHALLENGE_TTL_MS,
    })
    return { challenge, challengeId: row.id, expiresAt: row.expiresAt }
  }

  return {
    async registrationOptions(store, { owner, muse, rpId, userName }) {
      const existing = (await store.listPasskeyCredentials(owner.id)).filter((c) => !c.revokedAt)
      const { challenge, challengeId, expiresAt } = await createChallenge(store, {
        ownerId: owner.id,
        museId: muse?.id || null,
        purpose: 'registration',
      })
      const options = await generateRegistration({
        rpName: 'Musbook',
        rpID: rpId,
        userName,
        userID: ownerUserId(owner.id),
        userDisplayName: userName,
        challenge,
        timeout: PASSKEY_CHALLENGE_TTL_MS,
        attestationType: 'none',
        excludeCredentials: existing.map((c) => ({
          id: c.credentialId,
          transports: sanitizePasskeyTransports(c.transports),
        })),
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'preferred',
          userVerification: 'required',
        },
        preferredAuthenticatorType: 'localDevice',
      })
      return { challengeId, expiresAt, options }
    },

    async verifyRegistration(store, { owner, muse, challengeId, response, deviceLabel, origin, rpId }) {
      const challenge = await store.consumePasskeyChallenge({
        id: challengeId,
        ownerId: owner.id,
        purpose: 'registration',
      })
      if (!challenge) return { ok: false, code: 'passkey_challenge_invalid' }
      let verification
      try {
        verification = await verifyRegistration({
          response,
          expectedChallenge: (candidate) => passkeyChallengeMatches(candidate, challenge.challengeHash),
          expectedOrigin: origin,
          expectedRPID: rpId,
          requireUserPresence: true,
          requireUserVerification: true,
        })
      } catch {
        return { ok: false, code: 'passkey_verification_failed' }
      }
      if (!verification?.verified || !verification.registrationInfo?.credential) {
        return { ok: false, code: 'passkey_verification_failed' }
      }
      const info = verification.registrationInfo
      if (!info.userVerified) return { ok: false, code: 'passkey_user_verification_required' }
      const credential = info.credential
      try {
        const saved = await store.createPasskeyCredential({
          id: crypto.randomUUID(),
          ownerId: owner.id,
          museId: muse?.id || null,
          credentialId: credential.id,
          publicKey: Buffer.from(credential.publicKey).toString('base64url'),
          counter: credential.counter,
          transports: sanitizePasskeyTransports(credential.transports || response?.response?.transports),
          deviceLabel,
          deviceType: info.credentialDeviceType || null,
          backedUp: info.credentialBackedUp,
        })
        return { ok: true, credential: saved }
      } catch (err) {
        if (err?.code === '23505') return { ok: false, code: 'passkey_already_registered' }
        throw err
      }
    },

    async authenticationOptions(store, { owner, muse, rpId }) {
      const credentials = (await store.listPasskeyCredentials(owner.id)).filter((c) => !c.revokedAt)
      if (!credentials.length) return { ok: false, code: 'passkey_not_registered' }
      const { challenge, challengeId, expiresAt } = await createChallenge(store, {
        ownerId: owner.id,
        museId: muse?.id || null,
        purpose: 'step_up',
      })
      const options = await generateAuthentication({
        rpID: rpId,
        challenge,
        timeout: PASSKEY_CHALLENGE_TTL_MS,
        allowCredentials: credentials.map((c) => ({
          id: c.credentialId,
          transports: sanitizePasskeyTransports(c.transports),
        })),
        userVerification: 'required',
      })
      return { ok: true, challengeId, expiresAt, options }
    },

    async verifyAuthentication(store, { owner, challengeId, response, origin, rpId }) {
      const challenge = await store.consumePasskeyChallenge({
        id: challengeId,
        ownerId: owner.id,
        purpose: 'step_up',
      })
      if (!challenge) return { ok: false, code: 'passkey_challenge_invalid' }
      const credentialId = String(response?.id || '')
      if (!credentialId) return { ok: false, code: 'passkey_verification_failed' }
      const credential = await store.getPasskeyCredentialByCredentialId(credentialId)
      if (!credential || credential.ownerId !== owner.id || credential.revokedAt) {
        return { ok: false, code: 'passkey_credential_invalid' }
      }
      let verification
      try {
        verification = await verifyAuthentication({
          response,
          expectedChallenge: (candidate) => passkeyChallengeMatches(candidate, challenge.challengeHash),
          expectedOrigin: origin,
          expectedRPID: rpId,
          credential: {
            id: credential.credentialId,
            publicKey: Buffer.from(credential.publicKey, 'base64url'),
            counter: Number(credential.counter || 0),
            transports: sanitizePasskeyTransports(credential.transports),
          },
          requireUserVerification: true,
        })
      } catch {
        return { ok: false, code: 'passkey_verification_failed' }
      }
      if (!verification?.verified || !verification.authenticationInfo?.userVerified) {
        return { ok: false, code: 'passkey_user_verification_required' }
      }
      const updated = await store.updatePasskeyCredentialUsage({
        id: credential.id,
        ownerId: owner.id,
        counter: verification.authenticationInfo.newCounter,
        backedUp: verification.authenticationInfo.credentialBackedUp,
      })
      if (!updated) return { ok: false, code: 'passkey_credential_invalid' }
      return { ok: true, credential: updated }
    },
  }
}
