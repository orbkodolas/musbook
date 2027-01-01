export function createInviteCodesRepository({ pool }) {
  return {
    async createInviteCode({ id, emailEncrypted, museName, inviteCode }) {
      const { rows } = await pool.query(
        `insert into invite_codes (id, email_encrypted, muse_name, invite_code)
         values ($1,$2,$3,$4)
         returning id, muse_name as "museName", invite_code as "inviteCode", submitted_at as "submittedAt"`,
        [id, emailEncrypted, museName || null, inviteCode],
      )
      return rows[0]
    },
  }
}
