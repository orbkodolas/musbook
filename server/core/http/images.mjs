import crypto from 'node:crypto'
import { LIMITS } from '../security.mjs'

export function createImageService({ store, imageStorage }) {
  async function deleteR2Objects(keys) {
    const uniqueKeys = [...new Set((keys || []).filter(Boolean))]
    if (!imageStorage?.enabled || uniqueKeys.length === 0) return
    const results = await Promise.allSettled(uniqueKeys.map((key) => imageStorage.deleteObject(key)))
    const failures = results.filter((result) => result.status === 'rejected').length
    if (failures > 0) console.warn(`Cloudflare R2 objektumtörlés részben sikertelen: ${failures}/${uniqueKeys.length}`)
  }

  async function cleanupAbandonedOwnersWithImages() {
    const imageR2Keys = []
    const deleted = await store.cleanupAbandonedOwners(Date.now(), LIMITS.abandonedOwnerTtlMs, {
      onImageR2Keys: (keys) => imageR2Keys.push(...keys),
    })
    await deleteR2Objects(imageR2Keys)
    return deleted
  }

  async function cleanupExpiredStories() {
    if (!store.deleteExpiredStories) return 0
    const expired = await store.deleteExpiredStories(Date.now()); for (const story of expired) if (story.status==='owner_pending') await store.logStoryApproval?.({storyId:story.id,museId:story.museId,action:'expired_without_approval'})
    await deleteR2Objects(expired.flatMap((story) => [story.videoR2Key, story.posterR2Key]))
    return expired.length
  }

  async function storeNewImage(kind, ownerId, imageWebp) {
    if (!imageWebp) return { imageWebp: null, imageR2Key: null }
    if (!imageStorage?.enabled) return { imageWebp, imageR2Key: null }
    const imageR2Key = `${kind}/${ownerId}/${crypto.randomUUID()}.webp`
    await imageStorage.putObject(imageR2Key, imageWebp, 'image/webp')
    return { imageWebp: null, imageR2Key }
  }

  async function resolveStoredImageBuffer(image) {
    if (image?.buffer) return image.buffer
    if (!image?.r2Key) return null
    if (!imageStorage?.enabled) throw new Error('Cloudflare R2 nincs beállítva')
    const stored = await imageStorage.getObject(image.r2Key)
    return stored?.buffer || null
  }

  async function existingPostImageBuffer(id) {
    const image = await store.getPostImage(id).catch(() => null)
    if (!image) return null
    return resolveStoredImageBuffer(image).catch(() => null)
  }

  async function sendStoredImage(res, image, cacheControl) {
    let buffer
    try {
      buffer = await resolveStoredImageBuffer(image)
    } catch {
      return res.status(502).json({ error: 'A kép tárolója átmenetileg nem érhető el' })
    }
    if (!buffer) return res.status(404).json({ error: 'Kép nem található' })
    res.setHeader('Content-Type', 'image/webp')
    res.setHeader('Cache-Control', cacheControl)
    return res.send(buffer)
  }

  return { deleteR2Objects, cleanupAbandonedOwnersWithImages, cleanupExpiredStories, storeNewImage, resolveStoredImageBuffer, existingPostImageBuffer, sendStoredImage }
}
