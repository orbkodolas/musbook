import { sameStoredEmail, withDecodedEmail } from '../../field-crypto.mjs'

export function createMemoryExportRepository({ state, toPublicMuse, listFriendships, listBlocks }) {
  const repository = {
    async exportOwnerData(ownerId) {
      const owner = state.owners.find(o=>o.id===ownerId) || (state.pendingOwners||[]).find(o=>o.id===ownerId)
      if (!owner) return null
      // Decoded email in the export; blind index / encrypted storage
      // value never leave the store. Explicit field list (Postgres
      // parity): credentials and session internals such as the
      // password hash or the Google sub must never be exported.
      const decoded = withDecodedEmail(owner)
      const publicOwner = {
        id: decoded.id,
        email: decoded.email,
        name: decoded.name,
        givenName: decoded.givenName || null,
        username: decoded.username || null,
        birthDate: decoded.birthDate || null,
        adultDeclaredAt: decoded.adultDeclaredAt || null,
        adultDeclaredVersion: decoded.adultDeclaredVersion || null,
        registrationMethod: decoded.registrationMethod || null,
        emailVerifiedAt: decoded.emailVerifiedAt || null,
        legalVersion: decoded.legalVersion || null,
        legalAcceptedAt: decoded.legalAcceptedAt || null,
        createdAt: decoded.createdAt || null,
        registrationPending: Boolean(decoded.registrationPending),
      }
      const passkeys = (state.ownerPasskeyCredentials || [])
        .filter(c=>c.ownerId===ownerId)
        .map(c=>({id:c.id,credentialId:c.credentialId,publicKey:c.publicKey,deviceLabel:c.deviceLabel,deviceType:c.deviceType||null,backedUp:Boolean(c.backedUp),createdAt:c.createdAt,lastUsedAt:c.lastUsedAt||null,revokedAt:c.revokedAt||null}))
      const muse = state.muses.find(m=>m.ownerId===ownerId) || state.muses.find(m=>sameStoredEmail(m, owner))
      if (!muse) return { owner: publicOwner, muse: null, passkeys, posts: [], comments: [], chats: [], friendships: null, blocks: [], reports: [], devTopics: [] }
      return {
        owner: publicOwner,
        muse: toPublicMuse(muse),
        passkeys,
        posts: state.posts.filter(x=>x.museId===muse.id).map(x=>({id:x.id,text:x.text,visibility:x.visibility,hashtags:x.hashtags||[],moderationHidden:Boolean(x.moderationHidden),createdAt:x.createdAt})),
        comments: state.comments.filter(x=>x.museId===muse.id).map(x=>({id:x.id,postId:x.postId,text:x.text,isDeleted:Boolean(x.isDeleted),createdAt:x.createdAt})),
        chats: state.chats.filter(x=>x.fromId===muse.id||x.toId===muse.id).map(x=>({id:x.id,fromId:x.fromId,toId:x.toId,text:x.text,createdAt:x.createdAt,isModeratorMessage:Boolean(x.isModeratorMessage)})),
        friendships: await listFriendships(muse.id),
        blocks: await listBlocks(muse.id),
        reports: state.reports.filter(r=>r.reporterId===muse.id),
        devTopics: (state.devTopics || []).filter(x=>x.authorMuseId===muse.id).map(x=>({
          postId: x.postId,
          status: x.status,
          qualified: Boolean(x.qualified),
          closesAt: x.closesAt,
          closedAt: x.closedAt || null,
          closedBy: x.closedBy || null,
          summary: x.summary || null,
          summaryUpdatedAt: x.summaryUpdatedAt || null,
          decisionReason: x.decisionReason || null,
          decisionAt: x.decisionAt || null,
          createdAt: x.createdAt,
          updatedAt: x.updatedAt,
        })),
      }
    },

  }
  return repository
}
