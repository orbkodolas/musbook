import { canUseEveryoneMention, extractMentionUsernames } from '../mentions.mjs'
import { allContentLinks } from '../link-safety.mjs'

export function createContentAccess({ store, resolveViewer, canSeeModerationHidden, canViewPost }) {
  async function resolveSafeContentLink(req, res) {
    const { contentType, contentId } = req.params
    const linkId = String(req.params.linkId || '').toLowerCase()
    if (!['post', 'comment', 'chat'].includes(contentType)) {
      res.status(400).json({ error: 'A contentType értéke post, comment vagy chat lehet' })
      return null
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contentId)) {
      res.status(400).json({ error: 'A tartalomazonosító formátuma érvénytelen' })
      return null
    }
    if (!/^[0-9a-f]{32}$/.test(linkId)) {
      res.status(400).json({ error: 'A linkazonosító formátuma érvénytelen' })
      return null
    }

    const content = contentType === 'post'
      ? await store.getPostById(contentId)
      : contentType === 'comment'
        ? await store.getCommentById(contentId)
        : await store.getChatById(contentId)
    if (!content || content.isDeleted) {
      res.status(404).json({ error: 'Tartalom nem található' })
      return null
    }

    const viewer = await resolveViewer(req, res)
    if (!viewer) return null
    if (contentType === 'chat') {
      const targetMuse = viewer.viewerMuse || viewer.ownerMuse
      if (!targetMuse) {
        res.status(401).json({ error: 'Hitelesítés szükséges' })
        return null
      }
      if (content.fromId !== targetMuse.id && content.toId !== targetMuse.id) {
        res.status(403).json({ error: 'Ez az üzenet csak a beszélgetés résztvevői számára látható' })
        return null
      }
    } else {
      const post = contentType === 'post' ? content : await store.getPostById(content.postId)
      if (!post) {
        res.status(404).json({ error: 'A poszt nem található' })
        return null
      }
      if (!canSeeModerationHidden(post, viewer.viewerMuse, viewer.ownerMuse)) {
        res.status(403).json({ error: 'Ez a poszt moderáció miatt el van rejtve' })
        return null
      }
      if (post.visibility === 'friends') {
        const friendIds = new Set()
        if (viewer.viewerMuse && (await store.areFriends(viewer.viewerMuse.id, post.museId))) {
          friendIds.add(post.museId)
        }
        if (!canViewPost(post, viewer.viewerMuse, viewer.ownerMuse?.id || null, friendIds)) {
          res.status(403).json({ error: 'Ez a poszt csak az ismerősök számára látható' })
          return null
        }
      }
    }

    const link = allContentLinks(content.text, content.linkData).find((item) => item.id === linkId)
    if (!link || link.status !== 'safe') {
      res.status(404).json({ error: 'Az előnézet nem érhető el' })
      return null
    }
    return { content, link }
  }

  async function validateMentionTargets(text, authorMuseId = null) {
    const allUsernames = extractMentionUsernames(text)
    const everyone = allUsernames.some((n) => n.toLowerCase() === 'mindenki')
    if (everyone && !canUseEveryoneMention(authorMuseId)) {
      return 'A @mindenki megjelöléshez nincs engedélye ennek a Muse-fióknak.'
    }
    const usernames = allUsernames.filter((n) => n.toLowerCase() !== 'mindenki')
    const targets = await Promise.all(usernames.map((username) => store.getMuseByUsername(username)))
    const missing = usernames.filter((_, index) => !targets[index] || targets[index].status === 'suspended')
    if (missing.length > 0) {
      return `Nem található aktív Muse-megjelölés: ${missing.map((name) => `@${name}`).join(', ')}`
    }
    if (authorMuseId) {
      for (const target of targets) {
        if (
          target &&
          target.id !== authorMuseId &&
          ((await store.isBlocked(target.id, authorMuseId)) ||
            (await store.isBlocked(authorMuseId, target.id)))
        ) {
          return 'Blokkolt Muse nem jelölhető meg.'
        }
      }
    }
    return null
  }

  return { resolveSafeContentLink, validateMentionTargets }
}
