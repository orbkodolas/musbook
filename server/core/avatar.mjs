import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFile, readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import crypto from 'node:crypto'

const execFileAsync = promisify(execFile)

export const AVATAR_MAX_RAW_BYTES = 6 * 1024 * 1024 // 6 MB input limit
export const AVATAR_MAX_WEBP_BYTES = Math.floor(1.5 * 1024 * 1024) // 1.5 MB output limit

export function detectImageFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null
  // PNG
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png'
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg'
  }
  // WEBP (RIFF....WEBP)
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp'
  }
  // GIF
  const head6 = buf.subarray(0, 6).toString('ascii')
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return 'gif'
  }
  return null
}

async function compressWithSharp(inputBuf, quality) {
  const mod = await import('sharp')
  const sharp = mod.default
  return sharp(inputBuf, { animated: false })
    .rotate()
    .resize(512, 512, { fit: 'cover', position: 'centre' })
    .webp({ quality, effort: 4 })
    .toBuffer()
}

async function compressWithFfmpeg(inputBuf, ext, quality) {
  const id = crypto.randomUUID()
  const inPath = join(tmpdir(), `musbook-in-${id}.${ext}`)
  const outPath = join(tmpdir(), `musbook-out-${id}.webp`)
  try {
    await writeFile(inPath, inputBuf)
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inPath,
        '-vframes',
        '1',
        '-vf',
        'scale=512:512:force_original_aspect_ratio=increase,crop=512:512',
        '-c:v',
        'libwebp',
        '-quality',
        String(quality),
        '-compression_level',
        '4',
        '-map_metadata',
        '-1',
        outPath,
      ],
      { timeout: 15_000 },
    )
    return await readFile(outPath)
  } finally {
    await unlink(inPath).catch(() => {})
    await unlink(outPath).catch(() => {})
  }
}

export async function processAvatarBuffer(rawBuf) {
  if (!Buffer.isBuffer(rawBuf) || rawBuf.length === 0) {
    throw new Error('Üres képfájl')
  }
  if (rawBuf.length > AVATAR_MAX_RAW_BYTES) {
    throw new Error('A feltöltött fájl túl nagy (maximum 6 MB lehet feldolgozás előtt)')
  }
  const fmt = detectImageFormat(rawBuf)
  if (!fmt) {
    throw new Error('Csak PNG, JPEG, WebP vagy GIF kép engedélyezett (SVG nem tölthető fel)')
  }

  for (const quality of [82, 65, 45]) {
    let outBuf = null
    try {
      outBuf = await compressWithSharp(rawBuf, quality)
    } catch {
      try {
        outBuf = await compressWithFfmpeg(rawBuf, fmt, quality)
      } catch {
        outBuf = null
      }
    }

    if (outBuf && detectImageFormat(outBuf) === 'webp' && outBuf.length <= AVATAR_MAX_WEBP_BYTES) {
      return outBuf
    }
  }

  if (fmt === 'webp' && rawBuf.length <= AVATAR_MAX_WEBP_BYTES) {
    return stripWebpMetadata(rawBuf)
  }

  throw new Error('Nem sikerült a képet 1,5 MB alatti WebP formátumra tömöríteni')
}

async function compressCoverWithSharp(inputBuf, quality) {
  const mod = await import('sharp')
  const sharp = mod.default
  return sharp(inputBuf, { animated: false })
    .rotate()
    .resize(1600, 900, { fit: 'cover', position: 'centre' })
    .webp({ quality, effort: 4 })
    .toBuffer()
}

async function compressCoverWithFfmpeg(inputBuf, ext, quality) {
  const id = crypto.randomUUID()
  const inPath = join(tmpdir(), `musbook-cover-in-${id}.${ext}`)
  const outPath = join(tmpdir(), `musbook-cover-out-${id}.webp`)
  try {
    await writeFile(inPath, inputBuf)
    await execFileAsync(
      'ffmpeg',
      [
        '-y', '-i', inPath, '-vframes', '1',
        '-vf', 'scale=1600:900:force_original_aspect_ratio=increase,crop=1600:900',
        '-c:v', 'libwebp', '-quality', String(quality), '-compression_level', '4', '-map_metadata', '-1', outPath,
      ],
      { timeout: 15_000 },
    )
    return await readFile(outPath)
  } finally {
    await unlink(inPath).catch(() => {})
    await unlink(outPath).catch(() => {})
  }
}

// Profile cover: wide 16:9 banner, centre-cropped, same size budget and
// metadata stripping as the avatar pipeline.
export async function processCoverBuffer(rawBuf) {
  if (!Buffer.isBuffer(rawBuf) || rawBuf.length === 0) {
    throw new Error('Üres képfájl')
  }
  if (rawBuf.length > AVATAR_MAX_RAW_BYTES) {
    throw new Error('A feltöltött fájl túl nagy (maximum 6 MB lehet feldolgozás előtt)')
  }
  const fmt = detectImageFormat(rawBuf)
  if (!fmt) {
    throw new Error('Csak PNG, JPEG, WebP vagy GIF kép engedélyezett (SVG nem tölthető fel)')
  }
  for (const quality of [82, 65, 45]) {
    let outBuf = null
    try {
      outBuf = await compressCoverWithSharp(rawBuf, quality)
    } catch {
      try {
        outBuf = await compressCoverWithFfmpeg(rawBuf, fmt, quality)
      } catch {
        outBuf = null
      }
    }
    if (outBuf && detectImageFormat(outBuf) === 'webp' && outBuf.length <= AVATAR_MAX_WEBP_BYTES) {
      return outBuf
    }
  }
  if (fmt === 'webp' && rawBuf.length <= AVATAR_MAX_WEBP_BYTES) {
    return stripWebpMetadata(rawBuf)
  }
  throw new Error('Nem sikerült a képet 1,5 MB alatti WebP formátumra tömöríteni')
}

// Strip EXIF/XMP metadata chunks from a WebP container. Sharp/ffmpeg
// re-encode already drops metadata; this covers the raw-WebP fallback so
// location/device data never reaches storage.
export function stripWebpMetadata(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return buf
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') return buf
  const chunks = []
  let offset = 12
  while (offset + 8 <= buf.length) {
    const type = buf.subarray(offset, offset + 4).toString('ascii')
    const size = buf.readUInt32LE(offset + 4)
    const end = Math.min(buf.length, offset + 8 + size + (size % 2))
    if (type !== 'EXIF' && type !== 'XMP ' && type !== 'ICCP') chunks.push(buf.subarray(offset, end))
    offset = end
  }
  const body = Buffer.concat(chunks)
  const out = Buffer.alloc(12 + body.length)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(4 + body.length, 4)
  out.write('WEBP', 8, 'ascii')
  body.copy(out, 12)
  return out
}

export function decodeBase64Image(input) {
  if (typeof input !== 'string' || !input.trim()) return null
  const trimmed = input.trim()
  const match = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s.exec(trimmed)
  const b64 = match ? match[1] : trimmed
  return Buffer.from(b64, 'base64')
}

async function compressPostWithSharp(inputBuf, quality) {
  const mod = await import('sharp')
  const sharp = mod.default
  return sharp(inputBuf, { animated: false })
    .rotate()
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality, effort: 4 })
    .toBuffer()
}

async function compressPostWithFfmpeg(inputBuf, ext, quality) {
  const id = crypto.randomUUID()
  const inPath = join(tmpdir(), `musbook-post-in-${id}.${ext}`)
  const outPath = join(tmpdir(), `musbook-post-out-${id}.webp`)
  try {
    await writeFile(inPath, inputBuf)
    await execFileAsync(
      'ffmpeg',
      [
        '-y', '-i', inPath, '-vframes', '1',
        '-vf', "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease",
        '-c:v', 'libwebp', '-quality', String(quality), '-compression_level', '4', '-map_metadata', '-1', outPath,
      ],
      { timeout: 15_000 },
    )
    return await readFile(outPath)
  } finally {
    await unlink(inPath).catch(() => {})
    await unlink(outPath).catch(() => {})
  }
}

export async function processPostImageBuffer(rawBuf) {
  if (!Buffer.isBuffer(rawBuf) || rawBuf.length === 0) throw new Error('Üres képfájl')
  if (rawBuf.length > AVATAR_MAX_RAW_BYTES) {
    throw new Error('A feltöltött fájl túl nagy (maximum 6 MB lehet feldolgozás előtt)')
  }
  const fmt = detectImageFormat(rawBuf)
  if (!fmt) throw new Error('Csak PNG, JPEG, WebP vagy GIF kép engedélyezett (SVG nem tölthető fel)')
  for (const quality of [82, 65, 45]) {
    let outBuf = null
    try {
      outBuf = await compressPostWithSharp(rawBuf, quality)
    } catch {
      try { outBuf = await compressPostWithFfmpeg(rawBuf, fmt, quality) } catch { outBuf = null }
    }
    if (outBuf && detectImageFormat(outBuf) === 'webp' && outBuf.length <= AVATAR_MAX_WEBP_BYTES) return outBuf
  }
  if (fmt === 'webp' && rawBuf.length <= AVATAR_MAX_WEBP_BYTES) return stripWebpMetadata(rawBuf)
  throw new Error('Nem sikerült a képet 1,5 MB alatti WebP formátumra tömöríteni')
}

// Strip metadata segments/chunks without re-encoding (preview-image
// fallback when sharp is unavailable): JPEG APP1/COM, PNG text/eXIf.
export function stripImageMetadata(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return buf
  const fmt = detectImageFormat(buf)
  if (fmt === 'webp') return stripWebpMetadata(buf)
  if (fmt === 'jpeg') {
    const parts = [buf.subarray(0, 2)]
    let offset = 2
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) break
      const marker = buf[offset + 1]
      if (marker === 0xda) { parts.push(buf.subarray(offset)); offset = buf.length; break }
      const size = buf.readUInt16BE(offset + 2)
      const end = offset + 2 + size
      if (marker !== 0xe1 && marker !== 0xfe) parts.push(buf.subarray(offset, end))
      offset = end
    }
    if (offset < buf.length && parts.length === 1) return buf
    return Buffer.concat(parts)
  }
  if (fmt === 'png') {
    const parts = [buf.subarray(0, 8)]
    let offset = 8
    while (offset + 12 <= buf.length) {
      const size = buf.readUInt32BE(offset)
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
      const end = offset + 12 + size
      if (!['eXIf', 'tEXt', 'iTXt', 'zTXt'].includes(type)) parts.push(buf.subarray(offset, end))
      offset = end
      if (type === 'IEND') break
    }
    return Buffer.concat(parts)
  }
  return buf
}
