import sharp from 'sharp'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { writeFile } from 'node:fs/promises'

const root = path.dirname(fileURLToPath(import.meta.url)) + '/..'
const source = path.join(root, 'public/musbook-fav.png')

async function makeIcon(size, filename, { background = null, scale = 0.86 } = {}) {
  const trimmed = await sharp(source).trim().png().toBuffer()
  const meta = await sharp(trimmed).metadata()
  const target = Math.round(size * scale)
  const ratio = Math.min(target / meta.width, target / meta.height)
  const width = Math.round(meta.width * ratio)
  const height = Math.round(meta.height * ratio)
  const logo = await sharp(trimmed).resize(width, height).png().toBuffer()
  const image = sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: background ?? { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: logo, left: Math.round((size - width) / 2), top: Math.round((size - height) / 2) }])
    .png({ compressionLevel: 9, palette: true, quality: 90 })
  if (!filename) return image.toBuffer()
  await image.toFile(path.join(root, 'public', filename))
}

const dark = { r: 5, g: 7, b: 13, alpha: 1 }
await makeIcon(192, 'icon-192.png')
await makeIcon(512, 'icon-512.png')
await makeIcon(512, 'icon-maskable-512.png', { background: dark, scale: 0.68 })
await makeIcon(180, 'apple-touch-icon.png', { background: dark, scale: 0.78 })
await makeIcon(64, 'favicon-64.png', { scale: 0.94 })
await makeIcon(32, 'favicon-32.png', { scale: 0.96 })
// favicon.ico: PNG-embedded ICO (16/32/48/64) for browsers/crawlers that
// request /favicon.ico directly. Google Search needs a square icon larger
// than 48x48 linked from the homepage; the 64px layer and the linked
// 64/192px PNGs cover that.
async function makeFaviconIco() {
  const sizes = [16, 32, 48, 64]
  const images = []
  for (const size of sizes) images.push(await makeIcon(size, null, { scale: 0.96 }))
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(sizes.length, 4)
  const entries = []
  let offset = 6 + sizes.length * 16
  sizes.forEach((size, i) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2) // palette colors
    entry.writeUInt8(0, 3) // reserved
    entry.writeUInt16LE(1, 4) // color planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(images[i].length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += images[i].length
    entries.push(entry)
  })
  await writeFile(path.join(root, 'public', 'favicon.ico'), Buffer.concat([header, ...entries, ...images]))
}
await makeFaviconIco()
console.log('PWA icons generated')
