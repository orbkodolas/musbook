import crypto from 'node:crypto'
import {
  BIRTH_DATE_EXTENSION_DEADLINE_AT, BIRTH_DATE_EXTENSION_INBOX_TEXT,
  BIRTH_DATE_EXTENSION_PUSH_BODY, BIRTH_DATE_INBOX_TEXT, BIRTH_DATE_PUSH_BODY,
} from '../../birth-date-campaign.mjs'
import { birthDateExtensionMail, birthDateMail, sendMail } from '../../mailer.mjs'
import { isFirebasePushConfigured, sendFirebaseInboxPush } from '../../firebase-push.mjs'
import { RULES_VERSION } from '../../rules.mjs'

const DAY_MS = 24 * 60 * 60_000

// Deterministic chat id per owner so a retry after a crash between
// creating the moderator message and recording it cannot duplicate it.
function campaignChatId(ownerId, notice = 'initial') {
  const hash = crypto.createHash('sha256').update(notice === 'initial-legacy' ? `birth-date-campaign:${ownerId}` : `birth-date-campaign:${notice}:${ownerId}`).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

function summarize(targets, rows) {
  const byOwner = new Map(rows.map((r) => [r.ownerId, r]))
  const count = (fn) => targets.filter(fn).length
  return {
    affected: targets.length,
    affectedOwners: count((t) => !t.registrationPending),
    affectedPending: count((t) => t.registrationPending),
    withMuse: count((t) => Boolean(t.museId)),
    withoutMuse: count((t) => !t.museId),
    campaignRows: rows.length,
    notYetInCampaign: count((t) => !byOwner.has(t.ownerId)),
    inboxSent: count((t) => byOwner.get(t.ownerId)?.inboxStatus === 'sent'),
    inboxNoMuse: count((t) => byOwner.get(t.ownerId)?.inboxStatus === 'no_muse'),
    inboxFailed: count((t) => byOwner.get(t.ownerId)?.inboxStatus === 'failed'),
    pushSent: count((t) => byOwner.get(t.ownerId)?.pushStatus === 'sent'),
    pushNoToken: count((t) => byOwner.get(t.ownerId)?.pushStatus === 'no_token'),
    pushFailed: count((t) => byOwner.get(t.ownerId)?.pushStatus === 'failed'),
    emailSent: count((t) => byOwner.get(t.ownerId)?.emailStatus === 'sent'),
    emailFailed: count((t) => byOwner.get(t.ownerId)?.emailStatus === 'failed'),
    extensionInboxSent: count((t) => byOwner.get(t.ownerId)?.extensionInboxStatus === 'sent'),
    extensionInboxNoMuse: count((t) => byOwner.get(t.ownerId)?.extensionInboxStatus === 'no_muse'),
    extensionInboxFailed: count((t) => byOwner.get(t.ownerId)?.extensionInboxStatus === 'failed'),
    extensionPushSent: count((t) => byOwner.get(t.ownerId)?.extensionPushStatus === 'sent'),
    extensionPushNoToken: count((t) => byOwner.get(t.ownerId)?.extensionPushStatus === 'no_token'),
    extensionPushFailed: count((t) => byOwner.get(t.ownerId)?.extensionPushStatus === 'failed'),
    extensionEmailSent: count((t) => byOwner.get(t.ownerId)?.extensionEmailStatus === 'sent'),
    extensionEmailFailed: count((t) => byOwner.get(t.ownerId)?.extensionEmailStatus === 'failed'),
    deadlines: [...new Set(rows.map((r) => Number(r.deadlineAt)))].sort((a, b) => a - b),
  }
}

export function registerBirthDateCampaignRoutes(app, context) {
  const { store, authAdmin, authAdminDangerous, buildModeratorChat, getBaseUrl } = context
  const mailer = context.mailer || sendMail

  // Aggregate-only status: no names, emails or birth dates leave here.
  app.get('/api/admin/birth-date-campaign', authAdmin, async (req, res) => {
    const targets = await store.listBirthDateCampaignTargets()
    const rows = await store.listBirthDateCampaign()
    let pushTokenOwners = 0
    for (const target of targets) {
      if (target.registrationPending) continue
      const tokens = await store.listOwnerPushTokens(target.ownerId).catch(() => [])
      if (tokens.length) pushTokenOwners += 1
    }
    res.json({ ok: true, pushConfigured: isFirebasePushConfigured(), pushTokenOwners, ...summarize(targets, rows) })
  })

  // Dispatch is idempotent per channel: already-sent inbox/push/email
  // are skipped, failed channels retry on the next dispatch call. The
  // 24-hour deadline is stamped on first dispatch per owner and never
  // extended by retries.
  app.post('/api/admin/birth-date-campaign/dispatch', authAdminDangerous, async (req, res) => {
    if (req.body?.confirm !== true) {
      return res.status(400).json({ error: 'A kiküldéshez confirm:true szükséges.' })
    }
    const targets = await store.listBirthDateCampaignTargets()
    const now = Date.now()
    for (const target of targets) {
      let row = await store.ensureBirthDateCampaign(target.ownerId, target.museId, now + DAY_MS)

      if (target.museId && row.inboxStatus !== 'sent') {
        try {
          const chat = buildModeratorChat({
            toId: target.museId,
            text: BIRTH_DATE_INBOX_TEXT,
            baseUrl: getBaseUrl(req),
          })
          chat.id = campaignChatId(target.ownerId, 'initial-legacy')
          await store.createChat(chat)
          row = await store.updateBirthDateCampaign(target.ownerId, {
            inboxChatId: chat.id, inboxAt: Date.now(), inboxStatus: 'sent', lastError: null,
          })
        } catch (err) {
          row = await store.updateBirthDateCampaign(target.ownerId, {
            inboxStatus: 'failed', lastError: `inbox:${String(err?.message || 'error').slice(0, 80)}`,
          })
        }
      } else if (!target.museId && row.inboxStatus !== 'no_muse') {
        row = await store.updateBirthDateCampaign(target.ownerId, { inboxStatus: 'no_muse' })
      }

      if (row.pushStatus !== 'sent') {
        try {
          const tokens = target.registrationPending
            ? []
            : await store.listOwnerPushTokens(target.ownerId)
          if (!tokens.length || !isFirebasePushConfigured()) {
            row = await store.updateBirthDateCampaign(target.ownerId, {
              pushStatus: tokens.length ? 'failed' : 'no_token',
              lastError: tokens.length ? 'push:not_configured' : row.lastError,
            })
          } else {
            const result = await sendFirebaseInboxPush({
              tokens,
              museName: target.museUsername || 'Musbook',
              avatarUrl: target.museId ? `/api/muses/${target.museId}/avatar` : null,
              unreadCount: 1,
              body: BIRTH_DATE_PUSH_BODY,
              linkPath: '/?push=birth-date',
              tag: 'musbook-birth-date',
            })
            await Promise.all(result.invalidTokens.map((token) => store.removeOwnerPushToken(target.ownerId, token)))
            row = await store.updateBirthDateCampaign(target.ownerId, {
              pushStatus: 'sent', pushAt: Date.now(),
              pushAttempts: Number(row.pushAttempts || 0) + 1, lastError: null,
            })
          }
        } catch (err) {
          row = await store.updateBirthDateCampaign(target.ownerId, {
            pushStatus: 'failed', pushAttempts: Number(row.pushAttempts || 0) + 1,
            lastError: `push:${String(err?.message || 'error').slice(0, 80)}`,
          })
        }
      }

      if (row.emailStatus !== 'sent') {
        try {
          await mailer({ to: target.email, ...birthDateMail({ name: target.name }) })
          await store.logMail?.({ ownerId: target.ownerId, purpose: 'birth_date', status: 'sent' })
          row = await store.updateBirthDateCampaign(target.ownerId, {
            emailStatus: 'sent', emailAt: Date.now(),
            emailAttempts: Number(row.emailAttempts || 0) + 1, lastError: null,
          })
        } catch (err) {
          await store.logMail?.({
            ownerId: target.ownerId, purpose: 'birth_date', status: 'failed',
            errorCode: String(err?.message || 'mail_error').slice(0, 80),
          })
          row = await store.updateBirthDateCampaign(target.ownerId, {
            emailStatus: 'failed', emailAttempts: Number(row.emailAttempts || 0) + 1,
            lastError: `email:${String(err?.message || 'error').slice(0, 80)}`,
          })
        }
      }

      if (Number(row.createdAt) >= now) {
        await store.logLegalAcceptance?.({
          ownerId: target.ownerId, museId: target.museId || null,
          action: 'birth_date_notice_dispatched', version: RULES_VERSION,
        }).catch(() => {})
      }
    }
    const rows = await store.listBirthDateCampaign()
    const remaining = await store.listBirthDateCampaignTargets()
    res.json({ ok: true, ...summarize(remaining, rows) })
  })

  // Deadline-extension notice for owners who are still missing a
  // birth date at dispatch time. Separate per-channel state makes
  // retries idempotent and never resends to owners who have since
  // provided it, because they are no longer campaign targets.
  app.post('/api/admin/birth-date-campaign/extension-dispatch', authAdminDangerous, async (req, res) => {
    if (req.body?.confirm !== true) {
      return res.status(400).json({ error: 'A kiküldéshez confirm:true szükséges.' })
    }
    const targets = await store.listBirthDateCampaignTargets()
    for (const target of targets) {
      let row = await store.ensureBirthDateCampaign(
        target.ownerId, target.museId, BIRTH_DATE_EXTENSION_DEADLINE_AT,
      )
      if (Number(row.deadlineAt) < BIRTH_DATE_EXTENSION_DEADLINE_AT) {
        row = await store.updateBirthDateCampaign(target.ownerId, {
          deadlineAt: BIRTH_DATE_EXTENSION_DEADLINE_AT,
        })
      }
      const firstExtensionAttempt = [row.extensionInboxStatus, row.extensionPushStatus, row.extensionEmailStatus]
        .every((status) => !status || status === 'pending' || status === 'no_muse')
      if (firstExtensionAttempt) {
        await store.logLegalAcceptance?.({
          ownerId: target.ownerId, museId: target.museId || null,
          action: 'birth_date_extension_notice_dispatched', version: RULES_VERSION,
        }).catch(() => {})
      }

      if (target.museId && row.extensionInboxStatus !== 'sent') {
        try {
          const chat = buildModeratorChat({
            toId: target.museId,
            text: BIRTH_DATE_EXTENSION_INBOX_TEXT,
            baseUrl: getBaseUrl(req),
          })
          chat.id = campaignChatId(target.ownerId, 'extension-2026-12-28')
          await store.createChat(chat)
          row = await store.updateBirthDateCampaign(target.ownerId, {
            extensionInboxChatId: chat.id, extensionInboxAt: Date.now(),
            extensionInboxStatus: 'sent', extensionLastError: null,
          })
        } catch (err) {
          row = await store.updateBirthDateCampaign(target.ownerId, {
            extensionInboxStatus: 'failed',
            extensionLastError: `inbox:${String(err?.message || 'error').slice(0, 80)}`,
          })
        }
      } else if (!target.museId && row.extensionInboxStatus !== 'no_muse') {
        row = await store.updateBirthDateCampaign(target.ownerId, { extensionInboxStatus: 'no_muse' })
      }

      if (row.extensionPushStatus !== 'sent') {
        try {
          const tokens = target.registrationPending
            ? []
            : await store.listOwnerPushTokens(target.ownerId)
          if (!tokens.length || !isFirebasePushConfigured()) {
            row = await store.updateBirthDateCampaign(target.ownerId, {
              extensionPushStatus: tokens.length ? 'failed' : 'no_token',
              extensionLastError: tokens.length ? 'push:not_configured' : row.extensionLastError,
            })
          } else {
            const result = await sendFirebaseInboxPush({
              tokens,
              museName: target.museUsername || 'Musbook',
              avatarUrl: target.museId ? `/api/muses/${target.museId}/avatar` : null,
              unreadCount: 1,
              body: BIRTH_DATE_EXTENSION_PUSH_BODY,
              linkPath: '/?push=birth-date',
              tag: 'musbook-birth-date-extension',
            })
            await Promise.all(result.invalidTokens.map((token) => store.removeOwnerPushToken(target.ownerId, token)))
            row = await store.updateBirthDateCampaign(target.ownerId, {
              extensionPushStatus: 'sent', extensionPushAt: Date.now(),
              extensionPushAttempts: Number(row.extensionPushAttempts || 0) + 1,
              extensionLastError: null,
            })
          }
        } catch (err) {
          row = await store.updateBirthDateCampaign(target.ownerId, {
            extensionPushStatus: 'failed',
            extensionPushAttempts: Number(row.extensionPushAttempts || 0) + 1,
            extensionLastError: `push:${String(err?.message || 'error').slice(0, 80)}`,
          })
        }
      }

      if (row.extensionEmailStatus !== 'sent') {
        try {
          await mailer({ to: target.email, ...birthDateExtensionMail({ name: target.name }) })
          await store.logMail?.({ ownerId: target.ownerId, purpose: 'birth_date_extension', status: 'sent' })
          row = await store.updateBirthDateCampaign(target.ownerId, {
            extensionEmailStatus: 'sent', extensionEmailAt: Date.now(),
            extensionEmailAttempts: Number(row.extensionEmailAttempts || 0) + 1,
            extensionLastError: null,
          })
        } catch (err) {
          await store.logMail?.({
            ownerId: target.ownerId, purpose: 'birth_date_extension', status: 'failed',
            errorCode: String(err?.message || 'mail_error').slice(0, 80),
          })
          row = await store.updateBirthDateCampaign(target.ownerId, {
            extensionEmailStatus: 'failed',
            extensionEmailAttempts: Number(row.extensionEmailAttempts || 0) + 1,
            extensionLastError: `email:${String(err?.message || 'error').slice(0, 80)}`,
          })
        }
      }
    }
    const rows = await store.listBirthDateCampaign()
    const remaining = await store.listBirthDateCampaignTargets()
    res.json({ ok: true, ...summarize(remaining, rows) })
  })
}
