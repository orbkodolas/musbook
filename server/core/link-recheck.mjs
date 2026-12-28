import { hasPaymentSignals } from './link-preview.mjs'
import { buildMusbookProtection, normalizeMusbookProtection } from './musbook-protection.mjs'

// One recheck of an already-decided link against the Musbook
// Protection rule. Used by the moderator recheck endpoint and by the
// daily cron batch, so both behave identically:
// - payment signal found: safe link keeps/gains protection, never
//   rejected for that alone; pending link records the signal.
// - signal verifiably gone: protection is removed.
// - embedded content unverifiable: a safe link without protection
//   returns to pending; a protected safe link stays safe with its
//   warning (marked uncertain), the warning never silently vanishes.
// - destination unreachable: state is preserved untouched.
export async function recheckLinkProtection({ store, getCachedLinkPreview, contentType, contentId, link, actorId = null, actorLabel = 'Luna (újraellenőrzés)' }) {
  const preview = await getCachedLinkPreview(link.url, { force: true }).catch(() => null)
  if (!preview || !('paymentSignals' in preview)) {
    return { ok: false, code: 'recheck_unavailable', status: link.status, changed: false }
  }
  const now = Date.now()
  const existing = normalizeMusbookProtection(link.musbookProtection)
  const base = { contentType, contentId, linkId: link.id, actorType: 'ai', actorId, actorLabel, allowNonPending: true }

  if (hasPaymentSignals(preview)) {
    const protection = buildMusbookProtection({ reason: 'embedded_payment_link', checkedAt: now })
    if (link.status === 'safe' && existing && existing.reason === 'embedded_payment_link') {
      // Already protected: refresh the check stamp only, no audit noise.
      await store.touchLinkRecheck?.({ contentType, contentId, linkId: link.id, linkRecheckedAt: now, protection }).catch(() => null)
      return { ok: true, status: 'safe', previousStatus: 'safe', changed: false, musbookProtection: protection, paymentSignals: preview.paymentSignals }
    }
    if (link.status === 'rejected') {
      return { ok: true, status: 'rejected', changed: false, paymentSignals: preview.paymentSignals }
    }
    const status = link.status === 'safe' ? 'safe' : 'pending'
    const reason = status === 'safe'
      ? 'A céloldal beágyazott fizetési hivatkozást tartalmaz (bankkártyaadatot kérő oldal), ezért a link Musbook Protection figyelmeztetéssel marad kattintható.'
      : 'A céloldal beágyazott fizetési hivatkozást tartalmaz (bankkártyaadatot kérő oldal); moderátori döntésnél Musbook Protection figyelmeztetéssel hagyható jóvá.'
    const result = await store.reviewLink({
      ...base, status, reason, protection, linkRecheckedAt: now,
      action: status === 'safe' ? 'recheck_protection_added' : 'recheck_payment_signal_recorded',
    })
    if (!result.ok) return { ok: false, code: result.code, status: link.status, changed: false }
    return { ok: true, status, previousStatus: result.previousStatus, changed: true, reason, musbookProtection: protection, paymentSignals: preview.paymentSignals }
  }

  if (preview.paymentSignals?.unverifiableEmbedded) {
    if (link.status === 'safe' && existing) {
      const protection = buildMusbookProtection({ reason: existing.reason, checkedAt: now, uncertain: true })
      await store.touchLinkRecheck?.({ contentType, contentId, linkId: link.id, linkRecheckedAt: now, protection }).catch(() => null)
      return { ok: true, status: 'safe', previousStatus: 'safe', changed: false, musbookProtection: protection, paymentSignals: preview.paymentSignals }
    }
    if (link.status === 'safe') {
      const reason = 'A céloldal beágyazott tartalma szerverről nem ellenőrizhető, ezért a link moderátori ellenőrzésre visszakerült.'
      const result = await store.reviewLink({
        ...base, status: 'pending', reason,
        protection: buildMusbookProtection({ reason: 'unverifiable_embedded_payment_risk', checkedAt: now }),
        linkRecheckedAt: now, action: 'recheck_unverifiable_pending',
      })
      if (!result.ok) return { ok: false, code: result.code, status: link.status, changed: false }
      return { ok: true, status: 'pending', previousStatus: result.previousStatus, changed: true, reason, paymentSignals: preview.paymentSignals }
    }
    if (link.status === 'pending' && !existing) {
      const protection = buildMusbookProtection({ reason: 'unverifiable_embedded_payment_risk', checkedAt: now })
      const result = await store.reviewLink({
        ...base, status: 'pending',
        reason: 'A céloldal beágyazott tartalma szerverről nem ellenőrizhető; moderátori döntésnél Musbook Protection figyelmeztetéssel hagyható jóvá.',
        protection, linkRecheckedAt: now, action: 'recheck_unverifiable_recorded',
      })
      if (!result.ok) return { ok: false, code: result.code, status: link.status, changed: false }
      return { ok: true, status: 'pending', previousStatus: result.previousStatus, changed: true, musbookProtection: protection, paymentSignals: preview.paymentSignals }
    }
    return { ok: true, status: link.status, changed: false, paymentSignals: preview.paymentSignals }
  }

  // Verifiably no payment signal any more.
  if (existing && link.status === 'safe') {
    const reason = 'Újraellenőrzéskor a céloldalon már nincs beágyazott fizetési hivatkozás, ezért a Musbook Protection figyelmeztetés lekerült a linkről.'
    const result = await store.reviewLink({
      ...base, status: 'safe', reason, protection: null, linkRecheckedAt: now,
      action: 'recheck_protection_removed',
    })
    if (!result.ok) return { ok: false, code: result.code, status: link.status, changed: false }
    return { ok: true, status: 'safe', previousStatus: result.previousStatus, changed: true, reason, paymentSignals: preview.paymentSignals }
  }
  if (link.status === 'safe') {
    // Stamp the successful check so the daily batch rotates fairly.
    await store.touchLinkRecheck?.({ contentType, contentId, linkId: link.id, linkRecheckedAt: now }).catch(() => null)
  }
  return { ok: true, status: link.status, changed: false, paymentSignals: preview.paymentSignals }
}
