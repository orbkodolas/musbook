import 'dotenv/config'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMemoryStore } from './core/store-mem.mjs'
import { createPostgresStore } from './core/store-pg.mjs'
import { createMusbookApp } from './core/app.mjs'

const isProd = process.env.NODE_ENV === 'production'

// Fail closed in production: without DATABASE_URL the memory store
// would silently serve an empty, volatile Musbook. Local dev and
// tests keep the memory fallback.
if (isProd && !process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required in production; refusing to start with the memory store')
  process.exit(1)
}

const store = process.env.DATABASE_URL
  ? createPostgresStore(process.env.DATABASE_URL)
  : createMemoryStore()

// Single-origin serving: if a built frontend exists (dist next to
// the repo root, or MUSBOOK_STATIC_DIR), Express serves it with the
// SPA fallback and the vercel.json headers. Without a build the
// process stays API-only, as before.
const defaultStaticDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const staticDir = process.env.MUSBOOK_STATIC_DIR || defaultStaticDir
const serveFrontend = existsSync(path.join(staticDir, 'index.html'))

// LOCAL DEV ONLY (Orb clone, never push): seed test data so the
// whole platform is walkable without Google sign-in.
if (!isProd && !process.env.DATABASE_URL && existsSync(new URL("./dev-seed.local.mjs", import.meta.url))) {
  const { seedDevData } = await import("./dev-seed.local.mjs")
  await seedDevData(store)
}

const app = createMusbookApp(store, { isProd, staticDir: serveFrontend ? staticDir : null })
const port = Number(process.env.PORT) || 8790
// Behind Caddy on the VPS only loopback needs the port; local dev
// keeps listening everywhere. HOST overrides either way.
const host = process.env.HOST || (isProd ? '127.0.0.1' : '0.0.0.0')

const server = app.listen(port, host, () => {
  console.log(
    `Musbook ${serveFrontend ? 'app+API' : 'API'} ${host}:${port} (${process.env.DATABASE_URL ? 'postgres' : 'memory'})`,
  )
})

// systemd sends SIGTERM on restart/stop: finish in-flight requests
// instead of cutting them, then exit so the unit can restart us.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 10_000).unref()
  })
}
