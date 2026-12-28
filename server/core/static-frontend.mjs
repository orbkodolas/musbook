import express from 'express'
import path from 'node:path'

// Static frontend serving for the single-origin VPS deployment.
// This mirrors what vercel.json did on Vercel: the built `dist`
// directory is served by Express, the legal pages keep their clean
// URLs, unknown non-API paths fall back to the SPA entry point, and
// the same security/cache headers are sent. /api paths are never
// touched here; they fall through to the API middleware and routes.
//
// Installed before the API middleware so asset requests never hit
// the database-init middleware. Only GET/HEAD are served; anything
// else falls through unchanged.

const NO_STORE = 'no-store, no-cache, must-revalidate'
const IMMUTABLE = 'public, max-age=31536000, immutable'
// Unhashed public files (images, robots.txt, ...): revalidate every
// time, ETag still allows a cheap 304. Close to the Vercel default.
const REVALIDATE = 'public, max-age=0, must-revalidate'

const CSP =
  "default-src 'self'; script-src 'self' https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; img-src 'self' https: data: blob:; font-src 'self' https://fonts.gstatic.com; media-src 'self' https: blob:; connect-src 'self' https://accounts.google.com https://fcmregistrations.googleapis.com https://firebaseinstallations.googleapis.com; frame-src https://accounts.google.com; worker-src 'self' blob:; manifest-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests"

const SW_CSP =
  "default-src 'self'; script-src 'self' https://www.gstatic.com; connect-src 'self' https://fcmregistrations.googleapis.com https://firebaseinstallations.googleapis.com; worker-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'"

// Clean legal URLs from vercel.json rewrites.
const LEGAL_PAGES = new Map([
  ['/terms', 'terms.html'],
  ['/terms/', 'terms.html'],
  ['/privacy', 'privacy.html'],
  ['/privacy/', 'privacy.html'],
  ['/data-deletion', 'data-deletion.html'],
  ['/data-deletion/', 'data-deletion.html'],
  ['/contact', 'contact.html'],
  ['/contact/', 'contact.html'],
  ['/impresszum', 'impresszum.html'],
  ['/impresszum/', 'impresszum.html'],
])

const NO_STORE_FILES = new Set([
  '/index.html',
  '/manifest.webmanifest',
  '/version.json',
  '/legal.css',
  '/firebase-messaging-sw.js',
])

function setSecurityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.path === '/firebase-messaging-sw.js') {
    res.setHeader('Service-Worker-Allowed', '/')
    res.setHeader('Content-Security-Policy', SW_CSP)
    return
  }
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('Content-Security-Policy', CSP)
}

export function installStaticFrontend(app, staticDir) {
  const root = path.resolve(staticDir)
  const indexFile = path.join(root, 'index.html')

  const serveStatic = express.static(root, {
    index: false,
    dotfiles: 'deny',
    fallthrough: true,
    setHeaders(res, filePath) {
      const urlPath = '/' + path.relative(root, filePath).split(path.sep).join('/')
      if (urlPath.startsWith('/assets/')) res.setHeader('Cache-Control', IMMUTABLE)
      else if (NO_STORE_FILES.has(urlPath) || urlPath.endsWith('.html')) {
        res.setHeader('Cache-Control', NO_STORE)
      } else res.setHeader('Cache-Control', REVALIDATE)
    },
  })

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    if (req.path === '/api' || req.path.startsWith('/api/')) return next()

    setSecurityHeaders(req, res)

    if (req.path === '/.well-known/security.txt') {
      res.setHeader('Cache-Control', REVALIDATE)
      return res.sendFile(path.join(root, '.well-known', 'security.txt'), { dotfiles: 'allow' }, (err) => {
        if (err && !res.headersSent) next(err)
      })
    }

    const legalFile = LEGAL_PAGES.get(req.path)
    if (legalFile) {
      res.setHeader('Cache-Control', NO_STORE)
      return res.sendFile(path.join(root, legalFile), (err) => {
        if (err && !res.headersSent) next(err)
      })
    }

    return serveStatic(req, res, (err) => {
      if (err) return next(err)
      if (res.headersSent) return undefined
      // SPA fallback for extensionless paths. A missing file-like path
      // (for example /missing.png) is a plain 404 instead of HTML,
      // so broken asset references stay visible.
      if (path.posix.extname(req.path)) {
        res.setHeader('Cache-Control', NO_STORE)
        return res.status(404).type('text/plain').send('Not found')
      }
      res.setHeader('Cache-Control', NO_STORE)
      return res.sendFile(indexFile, (sendErr) => {
        if (sendErr && !res.headersSent) next(sendErr)
      })
    })
  })
}
