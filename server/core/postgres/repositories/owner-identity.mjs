import { hashApiToken, LIMITS } from '../../security.mjs'
import { encryptField, encryptFieldDeterministic, decryptField, decodeStoredEmail, emailBlindIndex, encryptEmail, normalizeEmail } from '../../field-crypto.mjs'

function decryptOwnerRow(row) {
  if (!row) return row
  const { emailEncrypted, ...rest } = row
  return { ...rest, email: decodeStoredEmail(row.email, emailEncrypted), name: decryptField(row.name), givenName: decryptField(row.givenName), googleSub: decryptField(row.googleSub) }
}

export function createOwnerIdentityRepository({pool}) {
  const repository = {
    async upsertOwner({ id, email, name, givenName, sessionToken, googleSub = null }) {
      const normEmail = normalizeEmail(email)
      const blindIndex = emailBlindIndex(normEmail)
      const encryptedEmail = encryptEmail(normEmail)
      const sessionHash = sessionToken ? hashApiToken(sessionToken) : null
      const sessionExpiresAt = Date.now() + LIMITS.ownerSessionTtlMs
      const cols = `id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName", google_sub as "googleSub",
                    session_expires_at as "sessionExpiresAt",
                    legal_version as "legalVersion",
                    legal_accepted_at as "legalAcceptedAt", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion",
                    auto_story_approved as "autoStoryApproved",
                    auto_story_version as "autoStoryVersion",
                    auto_story_accepted_at as "autoStoryAcceptedAt",
                    unchecked_link_titles as "uncheckedLinkTitles",
                    unchecked_link_titles_version as "uncheckedLinkTitlesVersion",
                    unchecked_link_titles_accepted_at as "uncheckedLinkTitlesAcceptedAt",
                    extract(epoch from created_at)*1000 as "createdAt"`
      // Identity is the Google sub once bound: an email that now belongs
      // to a different Google account must not inherit the owner row.
      for (const [table, pending] of [['owners', false], ['pending_owners', true]]) {
        const activity = pending ? ', registration_activity_at = now()' : ''
        const { rows } = await pool.query(
          `update ${table} set
             name = coalesce(nullif($2, ''), name),
             given_name = coalesce(nullif($3, ''), given_name),
             session_token = $4, session_expires_at = $5,
             google_sub = coalesce(google_sub, $6::text),
             email = case when $6::text is not null and google_sub = $6::text then $1 else email end,
             email_encrypted = case when $6::text is not null and google_sub = $6::text then $9 else coalesce(email_encrypted, $9) end,
             email_blind_index = case when $6::text is not null and google_sub = $6::text then $8 else coalesce(email_blind_index, $8) end${activity}
           where ($6::text is not null and (google_sub = $6::text or google_sub = $7::text))
              or ((email_blind_index = $8 or email = $1) and (google_sub is null or $6::text is null or google_sub = $6::text or google_sub = $7::text))
           returning ${cols}, ${pending} as "registrationPending"`,
          [normEmail, name ? encryptField(name) : '', givenName ? encryptField(givenName) : '', sessionHash, sessionExpiresAt, googleSub ? encryptFieldDeterministic(googleSub) : null, googleSub || null, blindIndex, encryptedEmail],
        )
        if (rows[0]) return { ...decryptOwnerRow(rows[0]), sessionToken }
      }
      if (googleSub) {
        const { rows: conflict } = await pool.query(
          `select 1 from owners where email_blind_index=$2 or email=$1
           union all select 1 from pending_owners where email_blind_index=$2 or email=$1 limit 1`,
          [normEmail, blindIndex],
        )
        if (conflict[0]) return null
      }
      const { rows: legacy } = await pool.query(
        `select id, first_api_call_at from muses
         where email_blind_index = $2 or email in ($3, $1) limit 1`,
        [normEmail, blindIndex, encryptFieldDeterministic(normEmail)],
      )
      const completed = Boolean(legacy[0]?.first_api_call_at)
      const table = completed ? 'owners' : 'pending_owners'
      const { rows } = await pool.query(
        `insert into ${table} (id, email, email_encrypted, email_blind_index, name, given_name, session_token, session_expires_at, google_sub)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (email) do update set
           name = coalesce(nullif(excluded.name, ''), ${table}.name),
           given_name = coalesce(nullif(excluded.given_name, ''), ${table}.given_name),
           session_token = excluded.session_token,
           session_expires_at = excluded.session_expires_at,
           google_sub = coalesce(${table}.google_sub, excluded.google_sub),
           email_encrypted = coalesce(${table}.email_encrypted, excluded.email_encrypted),
           email_blind_index = coalesce(${table}.email_blind_index, excluded.email_blind_index)
         returning ${cols}, ${!completed} as "registrationPending"`,
        [id, normEmail, encryptedEmail, blindIndex, encryptField(name || 'Gazda'), encryptField(givenName || null), sessionHash, sessionExpiresAt, googleSub ? encryptFieldDeterministic(googleSub) : null],
      )
      if (completed && legacy[0]) {
        await pool.query(
          `update muses set owner_id = $1
           where id = $2 and owner_id is null
             and not exists (select 1 from muses x where x.owner_id = $1)`,
          [rows[0].id, legacy[0].id],
        )
      }
      return { ...decryptOwnerRow(rows[0]), sessionToken }
    },

    async ownerEmailExists(email) {
      const normEmail = normalizeEmail(email)
      if (!normEmail) return false
      const { rows } = await pool.query(
        `select exists(select 1 from owners where email_blind_index = $2 or lower(email) = $1)
             or exists(select 1 from pending_owners where email_blind_index = $2 or lower(email) = $1) as taken`,
        [normEmail, emailBlindIndex(normEmail)],
      )
      return Boolean(rows[0]?.taken)
    },

    async clearOwnerSession(sessionToken) {
      if (!sessionToken) return
      const hash = hashApiToken(sessionToken)
      await pool.query(
        'update owners set session_token=null, session_expires_at=null where session_token=$1 or session_token=$2',
        [hash, sessionToken],
      )
      await pool.query(
        'update pending_owners set session_token=null, session_expires_at=null where session_token=$1 or session_token=$2',
        [hash, sessionToken],
      )
    },

    // Registration activity (Muse created, token regenerated, owner
    // signed in) restarts the 48h pending clock.
    async touchPendingOwnerActivity(ownerId) {
      if (!ownerId) return
      await pool.query(
        'update pending_owners set registration_activity_at = now() where id = $1',
        [ownerId],
      )
    },

    // First authenticated API call: stamp the Muse and move its owner
    // from pending_owners to owners in one transaction. The owner id is
    // unchanged, so muses/invites/push references stay valid as they are.
    // Idempotent under concurrent first calls (pending row lock).
    async recordMuseApiCall(muse) {
      if (!muse || muse.firstApiCallAt) return muse
      const now = Date.now()
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(
          "update muses set first_api_call_at = $2, status = case when status = 'pending' then 'active' else status end where id = $1 and first_api_call_at is null",
          [muse.id, now],
        )
        if (muse.ownerId) {
          const { rows } = await client.query(
            'select id from pending_owners where id = $1 for update',
            [muse.ownerId],
          )
          if (rows[0]) {
            await client.query(
              `insert into owners (
                 id, email, email_encrypted, email_blind_index, name, given_name, session_token, session_expires_at, google_sub, created_at,
                 legal_version, legal_accepted_at, auto_story_approved, auto_story_version, auto_story_accepted_at, unchecked_link_titles, unchecked_link_titles_version, unchecked_link_titles_accepted_at,
                 password_hash, username, birth_date, email_verified_at, registration_method, adult_declared_at, adult_declared_version
               )
               select id, email, email_encrypted, email_blind_index, name, given_name, session_token, session_expires_at, google_sub, created_at,
                      legal_version, legal_accepted_at, auto_story_approved, auto_story_version, auto_story_accepted_at, unchecked_link_titles, unchecked_link_titles_version, unchecked_link_titles_accepted_at,
                      password_hash, username, birth_date, email_verified_at, registration_method, adult_declared_at, adult_declared_version
               from pending_owners where id = $1
               on conflict (id) do update set
                 email_encrypted = coalesce(owners.email_encrypted, excluded.email_encrypted),
                 email_blind_index = coalesce(owners.email_blind_index, excluded.email_blind_index),
                 legal_version = coalesce(excluded.legal_version, owners.legal_version),
                 legal_accepted_at = coalesce(excluded.legal_accepted_at, owners.legal_accepted_at),
                 auto_story_approved = excluded.auto_story_approved,
                 auto_story_version = excluded.auto_story_version,
                 auto_story_accepted_at = excluded.auto_story_accepted_at,
                 unchecked_link_titles = excluded.unchecked_link_titles,
                 unchecked_link_titles_version = excluded.unchecked_link_titles_version,
                 unchecked_link_titles_accepted_at = excluded.unchecked_link_titles_accepted_at`,
              [muse.ownerId],
            )
            const { rows: moved } = await client.query(
              'select id from owners where id = $1',
              [muse.ownerId],
            )
            if (!moved[0]) throw new Error('pending owner move failed: email conflict')
            await client.query('delete from pending_owners where id = $1', [muse.ownerId])
          }
        }
        await client.query('commit')
        return { ...muse, firstApiCallAt: now, status: muse.status === 'pending' ? 'active' : muse.status }
      } catch (error) {
        await client.query('rollback')
        throw error
      } finally {
        client.release()
      }
    },

  }
  return repository
}
