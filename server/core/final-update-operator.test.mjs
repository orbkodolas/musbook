import test from 'node:test'
import assert from 'node:assert/strict'
import {
  alreadyApplied,
  parseOperatorArgs,
  validateDryRun,
  validatePostcondition,
  validatePreflight,
} from '../../scripts/final-update-operator.mjs'

const before = {
  owners: 63, pending_owners: 7, muses: 63,
  owners_plaintext_email: 63, pending_plaintext_email: 7,
  owners_missing_encrypted_email: 0, pending_missing_encrypted_email: 0,
  owners_personal_fields: 63, pending_personal_fields: 7,
  owners_sessions: 10, pending_sessions: 2,
  muses_owner_name: 63, muses_legacy_email: 0, auth_tokens: 2,
  owners_duplicate_blind_index: 0, pending_duplicate_blind_index: 0,
  cross_duplicate_blind_index: 0, final_completed: 0, final_required: 0,
}
const after = {
  ...before,
  owners_plaintext_email: 0, pending_plaintext_email: 0,
  owners_personal_fields: 0, pending_personal_fields: 0,
  owners_sessions: 0, pending_sessions: 0,
  muses_owner_name: 0, auth_tokens: 0, final_required: 70,
}

test('operator preflight requires every external preparation gate', () => {
  const options = parseOperatorArgs([
    '--execute', '--confirm=FINAL-UPDATE', '--backup-branch=b',
    '--backup-deletion-deadline=2027-01-03T03:00:00+01:00',
    '--deployment=dpl_x', '--maintenance-switch-live',
    '--final-deployment-ready', '--cron-disabled', '--staged-production-target',
    '--maintenance-env-override-absent', '--database-target-verified',
  ])
  assert.deepEqual(validatePreflight(options, { DATABASE_URL: 'postgres://example' }), [])
  assert.ok(validatePreflight(parseOperatorArgs([]), {}).length >= 7)
})

test('operator dry-run and postcondition stop on ambiguous or changed state', () => {
  assert.deepEqual(validateDryRun(before), [])
  assert.match(validateDryRun({ ...before, cross_duplicate_blind_index: 1 }).join(' '), /collision/)
  assert.match(validateDryRun(after).join(' '), /already applied|ambiguous/)
  assert.deepEqual(validatePostcondition(before, after), [])
  assert.match(validatePostcondition(before, { ...after, muses: 62 }).join(' '), /muses count changed/)
  assert.equal(alreadyApplied(after), true)
  assert.equal(alreadyApplied({ ...after, owners_sessions: 1 }), false)
})
