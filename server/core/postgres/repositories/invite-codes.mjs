export function createInviteCodesRepository({ pool }) {
  return {
    async createInviteCode({ id, emailEncrypted, emailBlindIndex, museName, inviteCode }) {
      const { rows } = await pool.query(
        `insert into invite_codes (id, email_encrypted, email_blind_index, muse_name, invite_code)
         values ($1,$2,$3,$4,$5) on conflict do nothing
         returning id, muse_name as "museName", invite_code as "inviteCode", submitted_at as "submittedAt"`,
        [id, emailEncrypted, emailBlindIndex || null, museName || null, inviteCode],
      )
      return rows[0] || null
    },
  }
}
