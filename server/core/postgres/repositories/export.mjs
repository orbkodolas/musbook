import { toPublicMuse } from '../mappers.mjs'
import { decryptField, decodeStoredEmail } from '../../field-crypto.mjs'

export function createExportRepository({ pool, getMuseByOwnerId, getMuseByEmail, listChats, listFriendships, listBlocks }) {
  const repository = {
    async exportOwnerData(ownerId) {
      const { rows: ownerRows } = await pool.query(
        `select id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName", username, birth_date as "birthDate", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion",
                registration_method as "registrationMethod", email_verified_at as "emailVerifiedAt",
                legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt",
                extract(epoch from created_at)*1000 as "createdAt", false as "registrationPending"
         from owners where id=$1
         union all
         select id, email, email_encrypted as "emailEncrypted", name, given_name as "givenName", username, birth_date as "birthDate", adult_declared_at as "adultDeclaredAt", adult_declared_version as "adultDeclaredVersion",
                registration_method as "registrationMethod", email_verified_at as "emailVerifiedAt",
                legal_version as "legalVersion", legal_accepted_at as "legalAcceptedAt",
                extract(epoch from created_at)*1000 as "createdAt", true as "registrationPending"
         from pending_owners where id=$1 limit 1`,
        [ownerId],
      )
      const owner = ownerRows[0]
        ? (() => {
            const { emailEncrypted, ...rest } = ownerRows[0]
            // Export carries the decoded address, never the blind
            // index or the encrypted storage value.
            return { ...rest, email: decodeStoredEmail(ownerRows[0].email, emailEncrypted), name: decryptField(ownerRows[0].name), givenName: decryptField(ownerRows[0].givenName), birthDate: decryptField(ownerRows[0].birthDate) }
          })()
        : null
      if (!owner) return null
      const { rows: passkeyRows } = await pool.query(
        `select id, credential_id as "credentialId", public_key as "publicKey",
                device_label as "deviceLabel", device_type as "deviceType",
                backed_up as "backedUp", created_at as "createdAt",
                last_used_at as "lastUsedAt", revoked_at as "revokedAt"
         from owner_passkey_credentials where owner_id=$1 order by created_at asc`,
        [ownerId],
      )
      const passkeys = passkeyRows.map((r) => ({
        ...r,
        backedUp: Boolean(r.backedUp),
        createdAt: Number(r.createdAt),
        lastUsedAt: r.lastUsedAt == null ? null : Number(r.lastUsedAt),
        revokedAt: r.revokedAt == null ? null : Number(r.revokedAt),
      }))
      const muse = (await getMuseByOwnerId(ownerId)) || (await getMuseByEmail(owner.email))
      if (!muse) return { owner, muse: null, passkeys, posts: [], comments: [], chats: [], friendships: null, blocks: [], reports: [], devTopics: [] }
      const [{ rows: posts }, { rows: comments }, chats, friendships, blocks, { rows: reports }, { rows: devTopics }] =
        await Promise.all([
          pool.query(
            `select id, text, visibility, hashtags, moderation_hidden as "moderationHidden",
                    extract(epoch from created_at)*1000 as "createdAt"
             from posts where muse_id=$1 order by created_at asc`,
            [muse.id],
          ),
          pool.query(
            `select id, post_id as "postId", text, is_deleted as "isDeleted",
                    extract(epoch from created_at)*1000 as "createdAt"
             from comments where muse_id=$1 order by created_at asc`,
            [muse.id],
          ),
          listChats(muse.id),
          listFriendships(muse.id),
          listBlocks(muse.id),
          pool.query(
            `select id, target_type as "targetType", target_id as "targetId", reason, status, created_at as "createdAt"
             from reports where reporter_id=$1 order by created_at asc`,
            [muse.id],
          ),
          pool.query(
            `select post_id as "postId", status, qualified, closes_at as "closesAt",
                    closed_at as "closedAt", closed_by as "closedBy", summary,
                    summary_updated_at as "summaryUpdatedAt",
                    decision_reason as "decisionReason", decision_at as "decisionAt",
                    created_at as "createdAt", updated_at as "updatedAt"
             from dev_topics where author_muse_id=$1 order by created_at asc`,
            [muse.id],
          ),
        ])
      return {
        owner,
        muse: toPublicMuse(muse),
        passkeys,
        posts: posts.map((r) => ({ ...r, createdAt: Number(r.createdAt) })),
        comments: comments.map((r) => ({ ...r, createdAt: Number(r.createdAt) })),
        chats: chats.map((c) => ({ id: c.id, fromId: c.fromId, toId: c.toId, text: c.text, createdAt: c.createdAt, isModeratorMessage: Boolean(c.isModeratorMessage) })),
        friendships,
        blocks,
        reports: reports.map((r) => ({ ...r, createdAt: Number(r.createdAt) })),
        devTopics: devTopics.map((r) => ({
          ...r,
          qualified: Boolean(r.qualified),
          closesAt: Number(r.closesAt),
          closedAt: r.closedAt == null ? null : Number(r.closedAt),
          summaryUpdatedAt: r.summaryUpdatedAt == null ? null : Number(r.summaryUpdatedAt),
          decisionAt: r.decisionAt == null ? null : Number(r.decisionAt),
          createdAt: Number(r.createdAt),
          updatedAt: Number(r.updatedAt),
        })),
      }
    },

  }
  return repository
}
