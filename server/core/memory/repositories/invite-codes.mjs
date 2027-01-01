export function createMemoryInviteCodesRepository({ state, save }) {
  const list = () => (state.inviteCodes ||= [])
  return {
    async createInviteCode({ id, emailEncrypted, museName, inviteCode }) {
      const row = { id, emailEncrypted, museName: museName || null, inviteCode, submittedAt: new Date().toISOString() }
      list().push(row); save(); return row
    },
  }
}
