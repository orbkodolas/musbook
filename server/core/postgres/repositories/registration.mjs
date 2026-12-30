import { encryptField, encryptFieldDeterministic, decryptField } from '../../field-crypto.mjs'

function decryptInvite(row) {
  return row ? { ...row, code: decryptField(row.code), ownerName: decryptField(row.ownerName) } : row
}

export function createRegistrationRepository({pool}) {
  const repository = {
    async createInvite({ code, ownerId, ownerName, expiresAt }) {
      await pool.query('delete from invites where owner_id=$1 and used_at is null', [ownerId])
      await pool.query(
        'insert into invites (code, owner_id, owner_name, expires_at) values ($1, $2, $3, $4)',
        [encryptFieldDeterministic(code), ownerId, encryptField(ownerName), expiresAt],
      )
      return { code, ownerId, ownerName, expiresAt, usedAt: null, museId: null }
    },

    async getInvite(code) {
      if (!code) return null
      const { rows } = await pool.query(
        'select code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt", used_at as "usedAt", muse_id as "museId" from invites where code=$1',
        [encryptFieldDeterministic(String(code).trim().toUpperCase())],
      )
      if (rows[0]) return decryptInvite(rows[0])
      const legacy = await pool.query(
        'select code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt", used_at as "usedAt", muse_id as "museId" from invites where code=$1',
        [String(code).trim().toUpperCase()],
      )
      return decryptInvite(legacy.rows[0] || null)
    },

    async getActiveInviteByOwner(ownerId) {
      const { rows } = await pool.query(
        'select code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt" from invites where owner_id=$1 and used_at is null and expires_at > $2 limit 1',
        [ownerId, Date.now()],
      )
      return decryptInvite(rows[0] || null)
    },

    async updateInviteOwnerName(code, ownerName) {
      const { rows } = await pool.query(
        `update invites set owner_name=$2 where code=$1
         returning code, owner_id as "ownerId", owner_name as "ownerName", expires_at as "expiresAt", used_at as "usedAt", muse_id as "museId"`,
        [encryptFieldDeterministic(code), encryptField(ownerName)],
      )
      return decryptInvite(rows[0] || null)
    },

    async markInviteUsed(code, museId) {
      const { rows } = await pool.query(
        'update invites set used_at=$1, muse_id=$2 where code in ($3, $4) and used_at is null returning code',
        [Date.now(), museId, encryptFieldDeterministic(code), code],
      )
      return rows.length > 0
    },

    async createChallenge(ch) {
      await pool.query('delete from challenges where expires_at < $1', [Date.now() - 60_000])
      await pool.query(
        `insert into challenges (id, seed, salt, a, b, expected_sha256_prefix, expected_math, invite_code, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          ch.id,
          ch.seed,
          ch.salt,
          ch.a,
          ch.b,
          ch.expectedSha256Prefix,
          ch.expectedMath,
          ch.inviteCode ? encryptFieldDeterministic(ch.inviteCode) : null,
          ch.expiresAt,
        ],
      )
      return ch
    },

    async getChallenge(id) {
      const { rows } = await pool.query(
        `select id, seed, salt, a, b,
                expected_sha256_prefix as "expectedSha256Prefix",
                expected_math as "expectedMath",
                invite_code as "inviteCode",
                expires_at as "expiresAt",
                used_at as "usedAt"
         from challenges where id=$1`,
        [id],
      )
      const row = rows[0]
      return row ? { ...row, inviteCode: decryptField(row.inviteCode) } : null
    },

    async markChallengeUsed(id) {
      const { rows } = await pool.query(
        'update challenges set used_at=$1 where id=$2 and used_at is null returning id',
        [Date.now(), id],
      )
      return rows.length > 0
    },

    async createRegTicket(t) {
      await pool.query('delete from registration_tickets where expires_at < $1', [Date.now() - 60_000])
      await pool.query(
        `insert into registration_tickets (ticket, invite_code, rules_version, rules_accepted_at, expires_at)
         values ($1, $2, $3, $4, $5)`,
        [encryptFieldDeterministic(t.ticket), t.inviteCode ? encryptFieldDeterministic(t.inviteCode) : null, t.rulesVersion || null, t.rulesAcceptedAt || Date.now(), t.expiresAt],
      )
      return { ...t, usedAt: null }
    },

    async getRegTicket(ticket) {
      if (!ticket) return null
      const { rows } = await pool.query(
        `select ticket, invite_code as "inviteCode", rules_version as "rulesVersion",
                rules_accepted_at as "rulesAcceptedAt", expires_at as "expiresAt", used_at as "usedAt", draft
         from registration_tickets where ticket in ($1, $2)`,
        [encryptFieldDeterministic(ticket), ticket],
      )
      const row = rows[0]
      return row ? { ...row, ticket: decryptField(row.ticket), inviteCode: decryptField(row.inviteCode) } : null
    },

    async markRegTicketUsed(ticket) {
      const { rows } = await pool.query(
        'update registration_tickets set used_at=$1 where ticket in ($2, $3) and used_at is null returning ticket',
        [Date.now(), encryptFieldDeterministic(ticket), ticket],
      )
      return rows.length > 0
    },

    async updateRegTicketDraft(ticket, draft) {
      const { rows } = await pool.query(
        'update registration_tickets set draft=$1 where ticket in ($2, $3) and used_at is null returning ticket',
        [JSON.stringify(draft), encryptFieldDeterministic(ticket), ticket],
      )
      return rows.length > 0
    },

    async getRegTicketByOwner(ownerId) {
      const { rows } = await pool.query(
        `select rt.ticket, rt.invite_code as "inviteCode", rt.rules_version as "rulesVersion",
                rt.rules_accepted_at as "rulesAcceptedAt", rt.expires_at as "expiresAt", rt.used_at as "usedAt", rt.draft
         from registration_tickets rt
         left join invites i on i.code = rt.invite_code
         where (i.owner_id=$1 or rt.draft->>'ownerId'=$1::text) and rt.used_at is null and rt.expires_at > $2
         order by rt.expires_at desc limit 1`,
        [ownerId, Date.now()],
      )
      const row = rows[0]
      return row ? { ...row, ticket: decryptField(row.ticket), inviteCode: decryptField(row.inviteCode) } : null
    },

    async getActionStats(museId, kind, cooldownWindowMs, dayWindowMs = 86_400_000) {
      const sinceDay = new Date(Date.now() - dayWindowMs)
      if (kind === 'avatar' || kind === 'cover') {
        const column = kind === 'avatar' ? 'avatar_updated_at' : 'cover_updated_at'
        const { rows } = await pool.query(`select ${column} as updated_at from muses where id=$1`, [museId])
        const lastAt = rows[0]?.updated_at ? Number(rows[0].updated_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: lastAt ? sinceLastMs < cooldownWindowMs : false,
          dayCount: 0,
        }
      }
      if (kind === 'friendships') {
        const sinceMs = Date.now() - dayWindowMs
        const { rows } = await pool.query(
          `select max(created_at) as last_at, count(*)::int as day_count
           from friendships where requester_id=$1 and created_at >= $2`,
          [museId, sinceMs],
        )
        const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: sinceLastMs < cooldownWindowMs,
          dayCount: rows[0]?.day_count || 0,
        }
      }

      if (kind === 'reactions') {
        const sinceMs = Date.now() - dayWindowMs
        const { rows } = await pool.query(
          `select max(updated_at) as last_at, count(*)::int as day_count
           from reactions where muse_id=$1 and created_at >= $2`,
          [museId, sinceMs],
        )
        const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
        const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
        return {
          sinceLastMs,
          inCooldown: lastAt ? sinceLastMs < cooldownWindowMs : false,
          dayCount: rows[0]?.day_count || 0,
        }
      }

      const table = kind === 'posts' ? 'posts' : kind === 'comments' ? 'comments' : 'chats'
      const col = kind === 'chats' ? 'from_id' : 'muse_id'
      const { rows } = await pool.query(
        `select extract(epoch from max(created_at))*1000 as last_at, count(*)::int as day_count
         from ${table} where ${col}=$1 and created_at >= $2`,
        [museId, sinceDay],
      )
      const lastAt = rows[0]?.last_at ? Number(rows[0].last_at) : 0
      const sinceLastMs = lastAt ? Date.now() - lastAt : Infinity
      return {
        sinceLastMs,
        inCooldown: sinceLastMs < cooldownWindowMs,
        dayCount: rows[0]?.day_count || 0,
      }
    },

  }
  return repository
}
