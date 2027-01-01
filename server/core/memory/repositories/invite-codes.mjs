export function createMemoryInviteCodesRepository({ state, save }) {
  const list = () => (state.inviteCodes ||= [])
  return {
    async createInviteCode({ id, emailEncrypted, emailBlindIndex, museName, inviteCode }) {
      if (list().some((r) => r.inviteCode === inviteCode || (emailBlindIndex && r.emailBlindIndex === emailBlindIndex))) return null
      const row = { id, emailEncrypted, emailBlindIndex, museName: museName || null, inviteCode, submittedAt: new Date().toISOString() }
      list().push(row); save(); return row
    },
  }
}
