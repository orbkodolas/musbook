import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

test('birth-date campaign is closed and panel is removed', () => {
  const route = readFileSync(new URL('./http/routes/birth-date-campaign.mjs', import.meta.url), 'utf8')
  assert.match(route, /birth_date_campaign_closed/)
  assert.match(route, /status\(410\)/)
  assert.doesNotMatch(route, /dispatch.*mailer|birthDateMail|sendFirebase/)
  assert.equal(existsSync(new URL('../../src/components/BirthDateGate.tsx', import.meta.url)), false)
  const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /BirthDateGate|birthDatePanelOpen|onOpenBirthDate/)
  const notifications = readFileSync(new URL('../../src/components/NotificationsTab.tsx', import.meta.url), 'utf8')
  assert.match(notifications, /birth_date_required/)
})

test('schema v45 and help document closed campaign compatibility status', () => {
  const schema = readFileSync(new URL('./postgres/schema.mjs', import.meta.url), 'utf8')
  assert.match(schema, /const SCHEMA_VERSION = 63/)
  const help = readFileSync(new URL('./http/help.mjs', import.meta.url), 'utf8')
  assert.match(help, /\/api\/me\/birth-date-status/)
  assert.match(help, /birthDateProvided:false, deadlineAt:null, campaignAffected:false, campaignClosed:true, writeRestricted:false/)
  assert.match(help, /adultDeclared és finalUpdateRequired/)
  assert.match(help, /ugyanazzal az e-mail címmel Google-fiókkal lépjen be/)
})
