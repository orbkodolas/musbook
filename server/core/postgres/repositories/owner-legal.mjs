import { randomUUID } from 'node:crypto'
import { decryptField, decodeStoredEmail } from '../../field-crypto.mjs'

const LEGAL_COLUMNS = new Set([
  'legal_version',
  'legal_accepted_at',
  'auto_story_approved',
  'auto_story_version',
  'auto_story_accepted_at',
  'unchecked_link_titles',
  'unchecked_link_titles_version',
  'unchecked_link_titles_accepted_at',
])

export function createOwnerLegalRepository({ pool }) {
  const repository = {
    async getOwnerById(id) {
      const { rows } = await pool.query(
        `select id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName",
                legal_version as "legalVersion",
                legal_accepted_at as "legalAcceptedAt",
                auto_story_approved as "autoStoryApproved",
                auto_story_version as "autoStoryVersion",
                auto_story_accepted_at as "autoStoryAcceptedAt",
                unchecked_link_titles as "uncheckedLinkTitles",
                unchecked_link_titles_version as "uncheckedLinkTitlesVersion",
                unchecked_link_titles_accepted_at as "uncheckedLinkTitlesAcceptedAt",
                birth_date as "birthDate", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion", username, google_sub as "googleSub", final_update_required_at as "finalUpdateRequiredAt", final_update_completed_at as "finalUpdateCompletedAt",
                false as "registrationPending"
           from owners where id = $1
         union all
         select id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName",
                legal_version as "legalVersion",
                legal_accepted_at as "legalAcceptedAt",
                auto_story_approved as "autoStoryApproved",
                auto_story_version as "autoStoryVersion",
                auto_story_accepted_at as "autoStoryAcceptedAt",
                unchecked_link_titles as "uncheckedLinkTitles",
                unchecked_link_titles_version as "uncheckedLinkTitlesVersion",
                unchecked_link_titles_accepted_at as "uncheckedLinkTitlesAcceptedAt",
                birth_date as "birthDate", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion", username, google_sub as "googleSub", final_update_required_at as "finalUpdateRequiredAt", final_update_completed_at as "finalUpdateCompletedAt",
                true as "registrationPending"
           from pending_owners where id = $1
         limit 1`,
        [id],
      )
      const row = rows[0]
      if (!row) return null
      const { emailEncrypted, ...rest } = row
      return { ...rest, email: decodeStoredEmail(row.email, emailEncrypted), name: decryptField(row.name), givenName: decryptField(row.givenName), birthDate: decryptField(row.birthDate), googleSub: decryptField(row.googleSub) }
    },

    async updateOwnerLegal(ownerId, fields) {
      const entries = Object.entries(fields).filter(([column]) => LEGAL_COLUMNS.has(column))
      if (!entries.length) return false
      const sets = entries.map(([column], index) => `${column} = $${index + 1}`)
      const values = entries.map(([, value]) => value)
      values.push(ownerId)
      const idParam = `$${values.length}`
      const completed = await pool.query(
        `update owners set ${sets.join(', ')} where id = ${idParam}`,
        values,
      )
      if (completed.rowCount) return true
      const pending = await pool.query(
        `update pending_owners set ${sets.join(', ')} where id = ${idParam}`,
        values,
      )
      return pending.rowCount > 0
    },

    async getBirthDateAcceptance(ownerId) {
      const { rows } = await pool.query(
        `select created_at as "createdAt" from legal_acceptance_logs
          where owner_id = $1 and action = 'birth_date_provided'
          order by created_at desc limit 1`,
        [ownerId],
      )
      return rows[0] ? { acceptedAt: Number(rows[0].createdAt) } : null
    },

    async getLegalAcceptanceLogs(ownerId) {
      const { rows } = await pool.query(
        `select owner_id as "ownerId", muse_id as "museId", action, version, created_at as "createdAt"
           from legal_acceptance_logs where owner_id = $1 order by created_at asc`,
        [ownerId],
      )
      return rows.map((row) => ({ ...row, createdAt: Number(row.createdAt) }))
    },

    async logLegalAcceptance({ ownerId, museId = null, action, version }) {
      await pool.query(
        'insert into legal_acceptance_logs (id, owner_id, muse_id, action, version, created_at) values ($1, $2, $3, $4, $5, $6)',
        [randomUUID(), ownerId, museId, action, version, Date.now()],
      )
    },
  }
  return repository
}
