#!/usr/bin/env node
// One-button midnight operator for the Musbook final update.
//
// Default mode is a read-only plan. Execution requires one explicit
// approval flag set and stops at every uncertain state. External gates
// (Neon backup branch, Vercel promote, human smoke) are explicit resume
// inputs: this script never guesses that they happened.
//
// Examples:
//   node scripts/final-update-operator.mjs --plan
//   DATABASE_URL=... node scripts/final-update-operator.mjs --execute \
//     --confirm=FINAL-UPDATE --state=/tmp/musbook-final-state.json \
//     --backup-branch=backup-20261227-0000-final \
//     --backup-deletion-deadline=2027-01-03T03:00:00+01:00 \
//     --deployment=dpl_... --cron-disabled
//   ... same command plus --backup-ready after the branch is ready
//   ... same command plus --backup-ready --deployment-promoted
//   ... same command plus --backup-ready --deployment-promoted --smoke-passed
//
// The state/log files contain only step names, timestamps, deployment /
// branch identifiers supplied by the operator, and aggregate counts.
import { spawn } from 'node:child_process'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const migrationScript = path.join(here, 'final-update-migration.mjs')

export const OPERATOR_STEPS = [
  'preflight',
  'maintenance_on',
  'backup_gate',
  'dry_run',
  'schema',
  'freeze',
  'apply',
  'postcondition',
  'deploy_gate',
  'unfreeze',
  'maintenance_off',
  'smoke_gate',
  'complete',
]

export function parseOperatorArgs(argv) {
  const args = new Map()
  const flags = new Set()
  for (const arg of argv) {
    if (arg.startsWith('--') && arg.includes('=')) {
      const [key, ...rest] = arg.slice(2).split('=')
      args.set(key, rest.join('='))
    } else if (arg.startsWith('--')) flags.add(arg.slice(2))
  }
  return {
    execute: flags.has('execute'),
    confirm: args.get('confirm') || '',
    statePath: args.get('state') || '/tmp/musbook-final-update-state.json',
    logPath: args.get('log') || '/tmp/musbook-final-update-operator.jsonl',
    baseUrl: (args.get('base-url') || 'https://musbook.vercel.app').replace(/\/$/, ''),
    backupBranch: args.get('backup-branch') || '',
    backupDeletionDeadline: args.get('backup-deletion-deadline') || '',
    deployment: args.get('deployment') || '',
    backupReady: flags.has('backup-ready'),
    deploymentPromoted: flags.has('deployment-promoted'),
    smokePassed: flags.has('smoke-passed'),
    cronDisabled: flags.has('cron-disabled'),
    maintenanceSwitchLive: flags.has('maintenance-switch-live'),
    finalDeploymentReady: flags.has('final-deployment-ready'),
    stagedProductionTarget: flags.has('staged-production-target'),
    maintenanceEnvOverrideAbsent: flags.has('maintenance-env-override-absent'),
    gmailVariantReviewed: flags.has('gmail-variant-reviewed'),
    databaseTargetVerified: flags.has('database-target-verified'),
  }
}

export function validatePreflight(options, env = process.env) {
  const problems = []
  if (!env.DATABASE_URL) problems.push('DATABASE_URL missing')
  if (options.confirm !== 'FINAL-UPDATE') problems.push('--confirm=FINAL-UPDATE missing')
  if (!options.backupBranch) problems.push('--backup-branch missing')
  if (!options.backupDeletionDeadline || Number.isNaN(Date.parse(options.backupDeletionDeadline))) {
    problems.push('valid --backup-deletion-deadline missing')
  }
  if (!options.deployment) problems.push('--deployment missing')
  if (!options.maintenanceSwitchLive) problems.push('maintenance switch deployment not confirmed live')
  if (!options.finalDeploymentReady) problems.push('final deployment not confirmed ready to promote')
  if (!options.cronDisabled) problems.push('birth-date reminder cron disablement not confirmed')
  if (!options.stagedProductionTarget) problems.push('deployment is not confirmed as production target with --skip-domain (preview promote rebuilds)')
  if (!options.maintenanceEnvOverrideAbsent) problems.push('MUSBOOK_MAINTENANCE_MODE=1 absence not confirmed')
  if (!options.databaseTargetVerified) problems.push('production Neon branch/endpoint target not verified against DATABASE_URL')
  return problems
}

export function validateDryRun(counts, options = {}) {
  const problems = []
  if (!counts || typeof counts !== 'object') return ['counts missing']
  if (counts.owners_missing_encrypted_email > 0) problems.push('owners missing encrypted email/blind index')
  if (counts.pending_missing_encrypted_email > 0) problems.push('pending owners missing encrypted email/blind index')
  if (counts.owners_duplicate_blind_index > 0) problems.push('duplicate owner blind index')
  if (counts.pending_duplicate_blind_index > 0) problems.push('duplicate pending blind index')
  if (counts.cross_duplicate_blind_index > 0) problems.push('owner/pending blind-index collision')
  if (counts.final_completed > 0) problems.push('some accounts already completed reacceptance')
  if (counts.final_required > 0) problems.push('cleanup already applied or ambiguous reacceptance state')
  if (counts.invalid_encrypted_email_format > 0) problems.push('invalid encrypted email format')
  if (counts.invalid_blind_index_format > 0) problems.push('invalid blind index format')
  if (counts.ownerless_muses_with_legacy_email > 0) problems.push('ownerless Muse linked only by legacy email')
  if (counts.gmail_variant_email > 0 && !options.gmailVariantReviewed) problems.push('Gmail dot/plus/googlemail variants need review before plaintext deletion')
  return problems
}

export function validatePostcondition(before, after) {
  const problems = []
  if (!before || !after) return ['before/after counts missing']
  for (const key of ['owners', 'pending_owners', 'muses']) {
    if (after[key] !== before[key]) problems.push(`${key} count changed`)
  }
  for (const key of [
    'owners_plaintext_email', 'pending_plaintext_email',
    'owners_personal_fields', 'pending_personal_fields',
    'owners_sessions', 'pending_sessions',
    'muses_owner_name', 'muses_legacy_email', 'auth_tokens',
    'owners_missing_encrypted_email', 'pending_missing_encrypted_email',
    'owners_duplicate_blind_index', 'pending_duplicate_blind_index',
    'cross_duplicate_blind_index', 'final_completed',
  ]) {
    if (after[key] !== 0) problems.push(`${key} is not zero`)
  }
  if (after.final_required !== after.owners + after.pending_owners) {
    problems.push('not every account requires reacceptance')
  }
  return problems
}

export function alreadyApplied(counts) {
  return Boolean(counts)
    && counts.final_completed === 0
    && counts.final_required === counts.owners + counts.pending_owners
    && counts.owners_plaintext_email === 0
    && counts.pending_plaintext_email === 0
    && counts.owners_personal_fields === 0
    && counts.pending_personal_fields === 0
    && counts.owners_sessions === 0
    && counts.pending_sessions === 0
}

function runMigration(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [migrationScript, '--http', ...args], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), 120_000)
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return reject(new Error(stderr.trim() || `migration exited ${code}`))
      try { resolve(JSON.parse(stdout)) } catch { reject(new Error('migration returned non-JSON output')) }
    })
  })
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
  const body = await response.json().catch(() => ({}))
  return { status: response.status, body, retryAfter: response.headers.get('retry-after') }
}

async function waitFor(label, check, { attempts = 15, delayMs = 1_000 } = {}) {
  let last
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = await check()
    if (last.ok) return last
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
  throw new Error(`${label} not confirmed: ${JSON.stringify(last)}`)
}

async function loadState(statePath) {
  try { return JSON.parse(await readFile(statePath, 'utf8')) } catch { return { completed: [], counts: {} } }
}

async function saveState(statePath, state) {
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
}

async function log(options, event) {
  const row = { at: new Date().toISOString(), ...event }
  await appendFile(options.logPath, `${JSON.stringify(row)}\n`, { mode: 0o600 })
  console.log(JSON.stringify(row))
}

async function main() {
  const options = parseOperatorArgs(process.argv.slice(2))
  if (!options.execute) {
    console.log(JSON.stringify({
      mode: 'plan',
      steps: OPERATOR_STEPS,
      externalGates: ['backup branch ready', 'final deployment promoted', 'head-moderator smoke passed'],
      stopRule: 'Any failed check stops the process; maintenance and freeze stay on after cleanup until a human decides.',
    }, null, 2))
    return
  }

  const problems = validatePreflight(options)
  if (problems.length) throw new Error(`preflight failed: ${problems.join('; ')}`)

  const state = await loadState(options.statePath)
  state.backupBranch = options.backupBranch
  state.backupDeletionDeadline = options.backupDeletionDeadline
  state.deployment = options.deployment
  const done = new Set(state.completed || [])
  const complete = async (step, detail = {}) => {
    if (!done.has(step)) {
      done.add(step)
      state.completed = [...done]
      await saveState(options.statePath, state)
    }
    await log(options, { step, status: 'ok', ...detail })
  }
  const stopAtGate = async (step, instruction) => {
    await saveState(options.statePath, state)
    await log(options, { step, status: 'waiting_for_human', instruction })
  }

  await complete('preflight')

  if (!done.has('maintenance_on')) {
    await runMigration(['--maintenance-on', '--confirm=FINAL-UPDATE'])
    await waitFor('maintenance API block', async () => {
      const maintenance = await fetchJson(`${options.baseUrl}/api/maintenance`)
      const stats = await fetchJson(`${options.baseUrl}/api/stats`)
      return {
        ok: maintenance.body?.maintenance === true && stats.status === 503 && stats.body?.code === 'maintenance',
        maintenance: maintenance.body?.maintenance,
        statsStatus: stats.status,
        retryAfter: stats.retryAfter,
      }
    })
    await complete('maintenance_on')
  }

  if (!options.backupReady) {
    await stopAtGate('backup_gate', `Create Neon restore branch ${options.backupBranch}, verify it is ready, then rerun with --backup-ready. Deletion deadline: ${options.backupDeletionDeadline}`)
    return
  }
  await complete('backup_gate', { backupBranch: options.backupBranch })

  if (!done.has('dry_run')) {
    const { counts, status } = await runMigration(['--status'])
    const dryProblems = validateDryRun(counts, options)
    if (dryProblems.length) throw new Error(`dry-run blocked: ${dryProblems.join('; ')}`)
    if (status.maintenance_enabled !== true) throw new Error('dry-run blocked: maintenance flag is not on in DB')
    state.counts.before = counts
    state.statusBefore = status
    await saveState(options.statePath, state)
    await complete('dry_run', { counts, status })
  }

  if (!done.has('schema')) {
    await runMigration(['--schema', '--confirm=FINAL-UPDATE'])
    const { status } = await runMigration(['--status'])
    if (status.schema_version < 45) throw new Error(`schema blocked: version ${status.schema_version}`)
    await complete('schema', { schemaVersion: status.schema_version })
  }

  if (!done.has('freeze')) {
    await runMigration(['--freeze', '--confirm=FINAL-UPDATE'])
    const { status } = await runMigration(['--status'])
    if (status.freeze_triggers < 5) throw new Error(`freeze blocked: only ${status.freeze_triggers} triggers`)
    await complete('freeze', { freezeTriggers: status.freeze_triggers })
  }

  if (!done.has('apply')) {
    try {
      const result = await runMigration(['--apply', '--confirm=FINAL-UPDATE'])
      state.counts.after = result.after
    } catch (err) {
      // A lost response after commit is indistinguishable from a failed
      // apply at the transport layer. Re-read aggregate state: only the
      // exact clean postcondition may be treated as applied.
      const { counts } = await runMigration(['--status'])
      if (!alreadyApplied(counts)) throw err
      state.counts.after = counts
      await log(options, { step: 'apply', status: 'recovered_already_applied', counts })
    }
    await saveState(options.statePath, state)
    await complete('apply', { counts: state.counts.after })
  }

  if (!done.has('postcondition')) {
    const { counts, status } = await runMigration(['--status'])
    const postProblems = validatePostcondition(state.counts.before, counts)
    if (postProblems.length) throw new Error(`postcondition blocked: ${postProblems.join('; ')}`)
    if (status.maintenance_enabled !== true || status.freeze_triggers < 5) {
      throw new Error('postcondition blocked: maintenance/freeze no longer active')
    }
    for (const key of ['posts', 'comments', 'chats', 'friendships']) {
      if (state.statusBefore && status[key] !== state.statusBefore[key]) {
        throw new Error(`postcondition blocked: ${key} count changed`)
      }
    }
    state.counts.after = counts
    state.statusAfter = status
    await saveState(options.statePath, state)
    await complete('postcondition', { counts, status })
  }

  if (!options.deploymentPromoted) {
    await stopAtGate('deploy_gate', `Promote prepared deployment ${options.deployment} to production, verify /api/maintenance still returns true, then rerun with --deployment-promoted. Keep maintenance and freeze on.`)
    return
  }
  await waitFor('promoted deployment maintenance block', async () => {
    const maintenance = await fetchJson(`${options.baseUrl}/api/maintenance`)
    const stats = await fetchJson(`${options.baseUrl}/api/stats`)
    return {
      ok: maintenance.body?.maintenance === true && stats.status === 503,
      maintenance: maintenance.body?.maintenance,
      statsStatus: stats.status,
    }
  })
  await complete('deploy_gate', { deployment: options.deployment })

  if (!done.has('unfreeze')) {
    await runMigration(['--unfreeze', '--confirm=FINAL-UPDATE'])
    const { status } = await runMigration(['--status'])
    if (status.freeze_triggers !== 0) throw new Error(`unfreeze blocked: ${status.freeze_triggers} triggers remain`)
    await complete('unfreeze')
  }

  if (!done.has('maintenance_off')) {
    await runMigration(['--maintenance-off', '--confirm=FINAL-UPDATE'])
    await waitFor('maintenance off and help version', async () => {
      const maintenance = await fetchJson(`${options.baseUrl}/api/maintenance`)
      const help = await fetchJson(`${options.baseUrl}/api/help`)
      return {
        ok: maintenance.body?.maintenance === false && help.status === 200 && help.body?.version === '2026-12-27.1',
        maintenance: maintenance.body?.maintenance,
        helpStatus: help.status,
        helpVersion: help.body?.version || null,
      }
    })
    await complete('maintenance_off')
  }

  if (!options.smokePassed) {
    await stopAtGate('smoke_gate', 'Head moderator: sign in with the original Google email, tick 18+ and legal acceptance, check profile/feed/inbox/Muse write/passkey or Google fallback on mobile and desktop. Then rerun with --smoke-passed.')
    return
  }
  await complete('smoke_gate')
  await complete('complete', {
    backupBranch: options.backupBranch,
    backupDeletionDeadline: options.backupDeletionDeadline,
    deployment: options.deployment,
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(JSON.stringify({ status: 'stopped', error: String(err?.message || err) }))
    process.exit(1)
  })
}
