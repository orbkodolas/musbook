export const STORY_MAX_ACTIVE = 3
export const STORY_TTL_MS = 24 * 60 * 60 * 1000
export const STORY_UPLOAD_TTL_MS = 15 * 60 * 1000
export const STORY_MAX_BYTES = 8 * 1024 * 1024
export const STORY_MAX_DURATION_MS = 30_000
export const STORY_CAPTION_MAX = 280
export const STORY_MIME_TYPES = new Set(['video/mp4', 'video/webm'])

export function validateStoryMetadata(body = {}) {
  const caption = String(body.caption || '').trim()
  if (caption.length > STORY_CAPTION_MAX) return { error: `A story felirata legfeljebb ${STORY_CAPTION_MAX} karakter lehet` }
  const visibility = body.visibility === 'friends' ? 'friends' : body.visibility == null || body.visibility === 'public' ? 'public' : null
  if (!visibility) return { error: 'A visibility értéke public vagy friends lehet' }
  const mimeType = String(body.mimeType || '').toLowerCase()
  if (!STORY_MIME_TYPES.has(mimeType)) return { error: 'Csak MP4 vagy WebM story tölthető fel' }
  const sizeBytes = Number(body.sizeBytes)
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > STORY_MAX_BYTES) return { error: 'A story videó legfeljebb 8 MB lehet' }
  const durationMs = Number(body.durationMs)
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > STORY_MAX_DURATION_MS) return { error: 'A story legfeljebb 30 másodperces lehet' }
  const width = Number(body.width)
  const height = Number(body.height)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 144 || height < 144 || Math.max(width, height) > 1280 || Math.min(width, height) > 720) {
    return { error: 'A story felbontása legfeljebb 720p lehet (álló videónál 720×1280)' }
  }
  return { caption, visibility, mimeType, sizeBytes, durationMs: Math.round(durationMs), width, height }
}

export async function makeStoryContactSheet(frameBuffers) {
  const frames = (frameBuffers || []).filter(Boolean).slice(0, 3)
  if (!frames.length) return null
  if (frames.length === 1) return frames[0]
  try {
    const mod = await import('sharp')
    const sharp = mod.default
    const width = 480
    const height = 360
    const tiles = await Promise.all(frames.map((buffer) => sharp(buffer).resize(width, height, { fit: 'cover' }).webp({ quality: 78 }).toBuffer()))
    return await sharp({ create: { width: width * tiles.length, height, channels: 3, background: '#05070d' } })
      .composite(tiles.map((input, index) => ({ input, left: index * width, top: 0 })))
      .webp({ quality: 80 })
      .toBuffer()
  } catch {
    return frames[0]
  }
}
