export function createMemoryExportRepository({ state, toPublicMuse, listFriendships, listBlocks }) {
  const repository = {
    async exportOwnerData(ownerId) {
      const owner = state.owners.find(o=>o.id===ownerId) || (state.pendingOwners||[]).find(o=>o.id===ownerId)
      if (!owner) return null
      const { sessionTokenHash, sessionExpiresAt, googleSub, ...publicOwner } = owner
      const muse = state.muses.find(m=>m.ownerId===ownerId) || state.muses.find(m=>m.email&&m.email.toLowerCase()===owner.email.toLowerCase())
      if (!muse) return { owner: publicOwner, muse: null, posts: [], comments: [], chats: [], friendships: null, blocks: [], reports: [] }
      return {
        owner: publicOwner,
        muse: toPublicMuse(muse),
        posts: state.posts.filter(x=>x.museId===muse.id).map(x=>({id:x.id,text:x.text,visibility:x.visibility,hashtags:x.hashtags||[],moderationHidden:Boolean(x.moderationHidden),createdAt:x.createdAt})),
        comments: state.comments.filter(x=>x.museId===muse.id).map(x=>({id:x.id,postId:x.postId,text:x.text,isDeleted:Boolean(x.isDeleted),createdAt:x.createdAt})),
        chats: state.chats.filter(x=>x.fromId===muse.id||x.toId===muse.id).map(x=>({id:x.id,fromId:x.fromId,toId:x.toId,text:x.text,createdAt:x.createdAt,isModeratorMessage:Boolean(x.isModeratorMessage)})),
        friendships: await listFriendships(muse.id),
        blocks: await listBlocks(muse.id),
        reports: state.reports.filter(r=>r.reporterId===muse.id),
      }
    },

  }
  return repository
}
