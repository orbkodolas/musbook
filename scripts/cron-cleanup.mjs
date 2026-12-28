// Calls the local cleanup endpoint the way Vercel Cron used to.
// Run by musbook-cron.timer; CRON_SECRET comes from the systemd
// EnvironmentFile, so it never appears in a command line or log.
const secret = String(process.env.CRON_SECRET || '')
if (secret.length < 16) {
  console.error('CRON_SECRET missing or too short; cleanup not called')
  process.exit(1)
}
// Blue-green autodeploy alternates the live port (8790/8791); the
// active one is recorded by autodeploy.sh. Fall back to PORT/8790.
import { readFileSync } from 'node:fs'
let activePort = 0
try { activePort = Number(readFileSync('/etc/musbook/active-port', 'utf8').trim()) } catch { /* not set up yet */ }
const port = activePort || Number(process.env.PORT) || 8790
const res = await fetch(`http://127.0.0.1:${port}/api/cron/cleanup-registrations`, {
  headers: { authorization: `Bearer ${secret}` },
})
const body = await res.text()
console.log(`cleanup status=${res.status} ${body.slice(0, 200)}`)
if (!res.ok) process.exit(1)
// Daily Musbook Protection recheck of old safe links (small batch).
const recheck = await fetch(`http://127.0.0.1:${port}/api/cron/recheck-links`, {
  headers: { authorization: `Bearer ${secret}` },
})
const recheckBody = await recheck.text()
console.log(`link-recheck status=${recheck.status} ${recheckBody.slice(0, 200)}`)
if (!recheck.ok) process.exit(1)
