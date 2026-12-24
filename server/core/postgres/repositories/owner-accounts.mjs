import { hashApiToken, LIMITS } from '../../security.mjs'

const COLS = `id, email, name, given_name as "givenName", google_sub as "googleSub",
  username, birth_date as "birthDate", email_verified_at as "emailVerifiedAt",
  registration_method as "registrationMethod", password_hash as "passwordHash",
  legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt",
  auto_story_approved as "autoStoryApproved", auto_story_version as "autoStoryVersion", unchecked_link_titles as "uncheckedLinkTitles", unchecked_link_titles_version as "uncheckedLinkTitlesVersion", unchecked_link_titles_accepted_at as "uncheckedLinkTitlesAcceptedAt",
  auto_story_accepted_at as "autoStoryAcceptedAt",
  extract(epoch from created_at)*1000 as "createdAt"`

export function createOwnerAccountsRepository({ pool }) {
  async function findOwner(where, params) {
    for (const [table, pending] of [['owners', false], ['pending_owners', true]]) {
      const { rows } = await pool.query(
        `select ${COLS}, ${pending} as "registrationPending" from ${table} where ${where} limit 1`,
        params,
      )
      if (rows[0]) return { ...rows[0], table }
    }
    return null
  }

  return {
    async getOwnerAccountByEmail(email) {
      return findOwner('lower(email) = $1', [String(email || '').toLowerCase()])
    },

    async getOwnerAccountByGoogleSub(googleSub) {
      if (!googleSub) return null
      return findOwner('google_sub = $1', [googleSub])
    },

    async ownerUsernameTaken(username) {
      const norm = String(username || '').toLowerCase()
      const { rows } = await pool.query(
        `select exists(select 1 from owners where lower(username) = $1)
             or exists(select 1 from pending_owners where lower(username) = $1)
             or exists(select 1 from muses where lower(username) = $1) as taken`,
        [norm],
      )
      return Boolean(rows[0]?.taken)
    },

    // New human account always starts pending; it completes on the
    // Muse's first authenticated API call, like Google registrations.
    async createOwnerAccount({ id, email, name, givenName, username, birthDate, passwordHash, googleSub, registrationMethod, emailVerifiedAt, legalVersion }) {
      const { rows } = await pool.query(
        `insert into pending_owners
           (id, email, name, given_name, username, birth_date, password_hash, google_sub,
            registration_method, email_verified_at, legal_version, legal_accepted_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         returning ${COLS}, true as "registrationPending"`,
        [id, String(email).toLowerCase(), name, givenName || null, username || null, birthDate || null,
          passwordHash || null, googleSub || null, registrationMethod, emailVerifiedAt || null,
          legalVersion || null, legalVersion ? Date.now() : null],
      )
      return { ...rows[0], table: 'pending_owners' }
    },

    async startOwnerSession(ownerId, sessionToken) {
      const hash = hashApiToken(sessionToken)
      const expires = Date.now() + LIMITS.ownerSessionTtlMs
      for (const table of ['owners', 'pending_owners']) {
        const activity = table === 'pending_owners' ? ', registration_activity_at = now()' : ''
        const { rows } = await pool.query(
          `update ${table} set session_token=$2, session_expires_at=$3${activity} where id=$1 returning id`,
          [ownerId, hash, expires],
        )
        if (rows[0]) return true
      }
      return false
    },

    async linkGoogleToOwner(ownerId, googleSub) {
      for (const table of ['owners', 'pending_owners']) {
        const { rows } = await pool.query(
          `update ${table} set google_sub=$2, email_verified_at=coalesce(email_verified_at, $3)
           where id=$1 and (google_sub is null or google_sub=$2) returning id`,
          [ownerId, googleSub, Date.now()],
        )
        if (rows[0]) return true
      }
      return false
    },

    async setOwnerPassword(ownerId, passwordHash) {
      for (const table of ['owners', 'pending_owners']) {
        const { rows } = await pool.query(
          `update ${table} set password_hash=$2, session_token=null, session_expires_at=null where id=$1 returning id`,
          [ownerId, passwordHash],
        )
        if (rows[0]) return true
      }
      return false
    },

    async markOwnerEmailVerified(ownerId) {
      for (const table of ['owners', 'pending_owners']) {
        const { rows } = await pool.query(
          `update ${table} set email_verified_at=coalesce(email_verified_at, $2) where id=$1 returning id`,
          [ownerId, Date.now()],
        )
        if (rows[0]) return true
      }
      return false
    },

    // One-time tokens (verify / reset) are stored hashed, like sessions.
    async createAuthToken({ id, ownerId, purpose, token, expiresAt }) {
      await pool.query(
        'delete from owner_auth_tokens where owner_id=$1 and purpose=$2 and used_at is null',
        [ownerId, purpose],
      )
      await pool.query(
        'insert into owner_auth_tokens (id, owner_id, purpose, token_hash, expires_at, created_at) values ($1,$2,$3,$4,$5,$6)',
        [id, ownerId, purpose, hashApiToken(token), expiresAt, Date.now()],
      )
    },

    async consumeAuthToken(token, purpose) {
      const { rows } = await pool.query(
        `update owner_auth_tokens set used_at=$3
         where token_hash=$1 and purpose=$2 and used_at is null and expires_at > $3
         returning owner_id as "ownerId"`,
        [hashApiToken(token), purpose, Date.now()],
      )
      return rows[0]?.ownerId || null
    },
  }
}
