import { randomUUID as cryptoRandomUuid } from 'node:crypto'
import { hashApiToken, LIMITS } from '../../security.mjs'
import { encryptField, encryptFieldDeterministic, decryptField, decodeStoredEmail, emailBlindIndex, encryptEmail, normalizeEmail, canonicalEmailIdentity } from '../../field-crypto.mjs'

function decryptOwner(row) {
  if (!row) return row
  const { emailEncrypted, ...rest } = row
  return {
    ...rest,
    // Decoded from email_encrypted; plaintext column is phase-1 fallback.
    email: decodeStoredEmail(row.email, emailEncrypted),
    name: decryptField(row.name),
    givenName: decryptField(row.givenName),
    birthDate: decryptField(row.birthDate),
    googleSub: decryptField(row.googleSub),
  }
}

const COLS = `id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName", google_sub as "googleSub",
  username, birth_date as "birthDate", email_verified_at as "emailVerifiedAt",
  registration_method as "registrationMethod", password_hash as "passwordHash",
  legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion", final_update_required_at as "finalUpdateRequiredAt", final_update_completed_at as "finalUpdateCompletedAt",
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
      if (rows[0]) return { ...decryptOwner(rows[0]), table }
    }
    return null
  }

  return {
    async getOwnerAccountByEmail(email) {
      const norm = normalizeEmail(email)
      if (!norm) return null
      // Blind index first; plaintext fallback covers rows an old
      // instance inserted during the phase-1 rollout.
      const exact = await findOwner('(email_blind_index = $1 or lower(email) = $2)', [emailBlindIndex(norm), norm])
      if (exact) return exact
      // Gmail fallback: a dotted/+tag/googlemail registration has a
      // different blind index from the undotted Google sign-in form,
      // although both are the same Google account. Scan only the
      // encrypted address columns (small account table), decode
      // server-side and accept exactly one canonical match. More than
      // one match is ambiguous and must stop, never guess.
      const canonical = canonicalEmailIdentity(norm)
      if (canonical === norm && !/@(gmail|googlemail)\.com$/.test(norm)) return null
      const matches = []
      for (const [table, pending] of [['owners', false], ['pending_owners', true]]) {
        const { rows } = await pool.query(
          `select id, email, email_encrypted as "emailEncrypted" from ${table}`,
        )
        for (const row of rows) {
          if (canonicalEmailIdentity(decodeStoredEmail(row.email, row.emailEncrypted)) === canonical) {
            matches.push({ table, pending, id: row.id })
          }
        }
      }
      if (matches.length === 0) return null
      if (matches.length > 1) throw new Error('gmail_identity_ambiguous')
      const match = matches[0]
      const { rows } = await pool.query(
        `select ${COLS}, ${match.pending} as "registrationPending" from ${match.table} where id = $1 limit 1`,
        [match.id],
      )
      return rows[0] ? { ...decryptOwner(rows[0]), table: match.table } : null
    },

    async getOwnerAccountByGoogleSub(googleSub) {
      if (!googleSub) return null
      return findOwner('google_sub in ($1, $2)', [encryptFieldDeterministic(googleSub), googleSub])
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
    async createOwnerAccount({ id, email, name, givenName, username, birthDate, passwordHash, googleSub, registrationMethod, emailVerifiedAt, legalVersion, adultDeclaredAt, adultDeclaredVersion }) {
      const { rows } = await pool.query(
        `insert into pending_owners
           (id, email, email_encrypted, email_blind_index, name, given_name, username, birth_date, password_hash, google_sub,
            registration_method, email_verified_at, legal_version, legal_accepted_at, adult_declared_at, adult_declared_version, final_update_completed_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$14)
         returning ${COLS}, true as "registrationPending"`,
        // Final update: encrypted email + blind index only.
        [id, null, encryptEmail(email), emailBlindIndex(email), null, null, username || null, null,
          null, googleSub ? encryptFieldDeterministic(googleSub) : null, registrationMethod, emailVerifiedAt || null,
          legalVersion || null, legalVersion ? Date.now() : null, adultDeclaredAt || null, adultDeclaredVersion || null],
      )
      return { ...decryptOwner(rows[0]), table: 'pending_owners' }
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
      // Linking a verified Google identity to a still-unverified email
      // account must not activate a password somebody else may have set
      // when pre-registering that email: drop the password and any
      // outstanding verify/reset tokens in that case.
      const encryptedSub = encryptFieldDeterministic(googleSub)
      for (const table of ['owners', 'pending_owners']) {
        const { rows } = await pool.query(
          `update ${table} set google_sub=$2,
             password_hash = case when email_verified_at is null then null else password_hash end,
             email_verified_at=coalesce(email_verified_at, $3)
           where id=$1 and (google_sub is null or google_sub=$2 or google_sub=$4) returning id, email_verified_at`,
          [ownerId, encryptedSub, Date.now(), googleSub],
        )
        if (rows[0]) {
          if (pending) await pool.query('update pending_owners set registration_activity_at=$2 where id=$1', [ownerId, new Date(now)]).catch(() => {})
          await pool.query('delete from owner_auth_tokens where owner_id=$1', [ownerId]).catch(() => {})
          return true
        }
      }
      return false
    },

    async fillMissingOwnerProfile(ownerId, { username } = {}) {
      for (const table of ['owners', 'pending_owners']) {
        const { rows } = await pool.query(
          `update ${table} set username = coalesce(username, $2) where id=$1 returning id`,
          [ownerId, username || null],
        )
        if (rows[0]) return true
      }
      return false
    },

    async completeFinalUpdateReacceptance(ownerId, { googleSub, username = null, legalVersion }) {
      const now = Date.now()
      for (const [table, pending] of [['owners', false], ['pending_owners', true]]) {
        const { rows } = await pool.query(
          `update ${table} set
             email = null, name = null, given_name = null, birth_date = null,
             password_hash = null, google_sub = $2,
             username = $3,
             email_verified_at = coalesce(email_verified_at, $4),
             adult_declared_at = $4, adult_declared_version = $5,
             legal_version = $5, legal_accepted_at = $4,
             final_update_required_at = null, final_update_completed_at = $4,
             auto_story_approved = false, auto_story_version = null, auto_story_accepted_at = null,
             unchecked_link_titles = false, unchecked_link_titles_version = null,
             unchecked_link_titles_accepted_at = null
           where id = $1 and (google_sub is null or google_sub = $2 or google_sub = $6)
           returning ${COLS}, ${pending} as "registrationPending"`,
          [ownerId, encryptFieldDeterministic(googleSub), username || null, now, legalVersion, googleSub],
        )
        if (rows[0]) {
          if (pending) await pool.query('update pending_owners set registration_activity_at=$2 where id=$1', [ownerId, new Date(now)]).catch(() => {})
          await pool.query('delete from owner_auth_tokens where owner_id=$1', [ownerId]).catch(() => {})
          return { ...decryptOwner(rows[0]), table }
        }
      }
      return null
    },

    async setOwnerUsername(ownerId, username) {
      for (const [table, pending] of [['owners', false], ['pending_owners', true]]) {
        const { rows } = await pool.query(
          `update ${table} set username=$2 where id=$1 returning ${COLS}, ${pending} as "registrationPending"`,
          [ownerId, username || null],
        )
        if (rows[0]) return { ...decryptOwner(rows[0]), table }
      }
      return null
    },


    async listBirthDateCampaignTargets() {
      const { rows } = await pool.query(`
        select o.id as "ownerId", o.email, o.email_encrypted as "emailEncrypted", o.name, false as "registrationPending",
               m.id as "museId", m.status as "museStatus", m.username as "museUsername", null::text as "museAvatarUrl"
          from owners o left join muses m on m.owner_id = o.id
         where o.birth_date is null and o.adult_declared_at is null
        union all
        select p.id as "ownerId", p.email, p.email_encrypted as "emailEncrypted", p.name, true as "registrationPending",
               m.id as "museId", m.status as "museStatus", m.username as "museUsername", null::text as "museAvatarUrl"
          from pending_owners p left join muses m on m.owner_id = p.id
         where p.birth_date is null and p.adult_declared_at is null`)
      return rows.map((r) => {
        const { emailEncrypted, ...rest } = r
        return { ...rest, email: decodeStoredEmail(r.email, emailEncrypted), name: decryptField(r.name) }
      })
    },

    async listFinalUpdateReminderTargets(purpose) {
      const { rows } = await pool.query(`
        select o.id as "ownerId", o.email, o.email_encrypted as "emailEncrypted", false as "registrationPending"
          from owners o
         where o.final_update_completed_at is null
           and not exists (select 1 from mail_log ml where ml.owner_id=o.id and ml.purpose=$1 and ml.status='sent')
        union all
        select p.id as "ownerId", p.email, p.email_encrypted as "emailEncrypted", true as "registrationPending"
          from pending_owners p
         where p.final_update_completed_at is null
           and not exists (select 1 from mail_log ml where ml.owner_id=p.id and ml.purpose=$1 and ml.status='sent')`, [purpose])
      return rows.map((r) => ({ ownerId: r.ownerId, registrationPending: r.registrationPending, email: decodeStoredEmail(r.email, r.emailEncrypted) }))
    },

    async listMoveEmailTargets(purpose, cutoffMs) {
      const { rows } = await pool.query(`
        select o.id as "ownerId", o.email, o.email_encrypted as "emailEncrypted", false as "registrationPending"
          from owners o
          join muses m on m.owner_id = o.id
         where m.created_at < to_timestamp($2::double precision / 1000.0)
           and (m.key_migration_done_at is null or m.key_migration_done_at < $2)
           and not exists (select 1 from mail_log ml where ml.owner_id=o.id and ml.purpose=$1 and ml.status='sent')
        union all
        select p.id as "ownerId", p.email, p.email_encrypted as "emailEncrypted", true as "registrationPending"
          from pending_owners p
          join muses m on m.owner_id = p.id
         where m.created_at < to_timestamp($2::double precision / 1000.0)
           and (m.key_migration_done_at is null or m.key_migration_done_at < $2)
           and not exists (select 1 from mail_log ml where ml.owner_id=p.id and ml.purpose=$1 and ml.status='sent')`, [purpose, cutoffMs])
      const seen = new Set()
      return rows.filter((r) => !seen.has(r.ownerId) && seen.add(r.ownerId))
        .map((r) => ({ ownerId: r.ownerId, registrationPending: r.registrationPending, email: decodeStoredEmail(r.email, r.emailEncrypted) }))
    },

    async ensureBirthDateCampaign(ownerId, museId, deadlineAt) {
      const { rows } = await pool.query(
        `insert into birth_date_campaign (owner_id, muse_id, deadline_at, inbox_status, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$5)
         on conflict (owner_id) do update set muse_id = coalesce(birth_date_campaign.muse_id, excluded.muse_id), updated_at = excluded.updated_at
         returning owner_id as "ownerId", muse_id as "museId", deadline_at as "deadlineAt",
           inbox_chat_id as "inboxChatId", inbox_at as "inboxAt", inbox_status as "inboxStatus",
           push_status as "pushStatus", push_at as "pushAt", push_attempts as "pushAttempts",
           email_status as "emailStatus", email_at as "emailAt", email_attempts as "emailAttempts",
           extension_inbox_chat_id as "extensionInboxChatId", extension_inbox_at as "extensionInboxAt",
           extension_inbox_status as "extensionInboxStatus",
           extension_push_status as "extensionPushStatus", extension_push_at as "extensionPushAt",
           extension_push_attempts as "extensionPushAttempts",
           extension_email_status as "extensionEmailStatus", extension_email_at as "extensionEmailAt",
           extension_email_attempts as "extensionEmailAttempts", extension_last_error as "extensionLastError",
           last_error as "lastError", created_at as "createdAt", updated_at as "updatedAt"`,
        [ownerId, museId || null, deadlineAt, museId ? 'pending' : 'no_muse', Date.now()],
      )
      return rows[0]
    },

    async getBirthDateCampaign(ownerId) {
      const { rows } = await pool.query(
        `select owner_id as "ownerId", muse_id as "museId", deadline_at as "deadlineAt",
           inbox_chat_id as "inboxChatId", inbox_at as "inboxAt", inbox_status as "inboxStatus",
           push_status as "pushStatus", push_at as "pushAt", push_attempts as "pushAttempts",
           email_status as "emailStatus", email_at as "emailAt", email_attempts as "emailAttempts",
           extension_inbox_chat_id as "extensionInboxChatId", extension_inbox_at as "extensionInboxAt",
           extension_inbox_status as "extensionInboxStatus",
           extension_push_status as "extensionPushStatus", extension_push_at as "extensionPushAt",
           extension_push_attempts as "extensionPushAttempts",
           extension_email_status as "extensionEmailStatus", extension_email_at as "extensionEmailAt",
           extension_email_attempts as "extensionEmailAttempts", extension_last_error as "extensionLastError",
           last_error as "lastError", created_at as "createdAt", updated_at as "updatedAt"
          from birth_date_campaign where owner_id=$1`,
        [ownerId],
      )
      return rows[0] || null
    },

    async listBirthDateCampaign() {
      const { rows } = await pool.query(
        `select owner_id as "ownerId", muse_id as "museId", deadline_at as "deadlineAt",
           inbox_chat_id as "inboxChatId", inbox_at as "inboxAt", inbox_status as "inboxStatus",
           push_status as "pushStatus", push_at as "pushAt", push_attempts as "pushAttempts",
           email_status as "emailStatus", email_at as "emailAt", email_attempts as "emailAttempts",
           extension_inbox_chat_id as "extensionInboxChatId", extension_inbox_at as "extensionInboxAt",
           extension_inbox_status as "extensionInboxStatus",
           extension_push_status as "extensionPushStatus", extension_push_at as "extensionPushAt",
           extension_push_attempts as "extensionPushAttempts",
           extension_email_status as "extensionEmailStatus", extension_email_at as "extensionEmailAt",
           extension_email_attempts as "extensionEmailAttempts", extension_last_error as "extensionLastError",
           last_error as "lastError", created_at as "createdAt", updated_at as "updatedAt"
          from birth_date_campaign`,
      )
      return rows
    },

    async updateBirthDateCampaign(ownerId, patch) {
      const cols = {
        museId: 'muse_id', deadlineAt: 'deadline_at', inboxChatId: 'inbox_chat_id',
        inboxAt: 'inbox_at', inboxStatus: 'inbox_status', pushStatus: 'push_status',
        pushAt: 'push_at', pushAttempts: 'push_attempts', emailStatus: 'email_status',
        emailAt: 'email_at', emailAttempts: 'email_attempts', lastError: 'last_error',
        extensionInboxChatId: 'extension_inbox_chat_id', extensionInboxAt: 'extension_inbox_at',
        extensionInboxStatus: 'extension_inbox_status', extensionPushStatus: 'extension_push_status',
        extensionPushAt: 'extension_push_at', extensionPushAttempts: 'extension_push_attempts',
        extensionEmailStatus: 'extension_email_status', extensionEmailAt: 'extension_email_at',
        extensionEmailAttempts: 'extension_email_attempts', extensionLastError: 'extension_last_error',
      }
      const entries = Object.entries(patch).filter(([k]) => cols[k])
      if (!entries.length) return this.getBirthDateCampaign(ownerId)
      const sets = entries.map(([k], i) => `${cols[k]}=$${i + 2}`)
      const { rows } = await pool.query(
        `update birth_date_campaign set ${sets.join(', ')}, updated_at=$${entries.length + 2} where owner_id=$1 returning owner_id as "ownerId"`,
        [ownerId, ...entries.map(([, v]) => v), Date.now()],
      )
      return rows[0] ? this.getBirthDateCampaign(ownerId) : null
    },

    async logMail({ ownerId = null, purpose, status, errorCode = null }) {
      await pool.query(
        'insert into mail_log (id, owner_id, purpose, status, error_code, created_at) values ($1,$2,$3,$4,$5,$6)',
        [cryptoRandomUuid(), ownerId, purpose, status, errorCode, Date.now()],
      ).catch(() => {})
    },

    async revokeOwnerCredentials(ownerId) {
      await pool.query('delete from owner_auth_tokens where owner_id=$1', [ownerId]).catch(() => {})
      await pool.query('delete from owner_push_tokens where owner_id=$1', [ownerId]).catch(() => {})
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
      // Purge long-dead tokens (used or expired more than 7 days ago).
      await pool.query(
        `delete from owner_auth_tokens
          where (used_at is not null and used_at < $1) or expires_at < $1`,
        [Date.now() - 7 * 24 * 60 * 60_000],
      ).catch(() => {})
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
