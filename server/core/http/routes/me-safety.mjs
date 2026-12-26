import crypto from 'node:crypto'
import { RULES_VERSION, RULES_HASH, RULES_ITEMS } from '../../rules.mjs'
import { checkSensitiveContent, cleanText } from '../../security.mjs'
import { OWNER_LEGAL_EXPLANATION } from '../auth.mjs'

export function registerMeSafetyRoutes(app, { store, authMuse, authModerator, authModeratorDangerous, buildHelp, publicMuse, isModeratorMuse }) {
  app.get('/api/me', authMuse, async (req, res) => {
    const friendCount = await store.getFriendCount(req.muse.id)
    res.json({
      ...publicMuse(req.muse),
      friendCount,
    })
  })

  // Own owner's birth-date backfill status, without the birth date
  // value itself. Only the authenticated Muse's own owner is ever
  // reported; there is no parameter to query another Muse.
  app.get('/api/me/birth-date-status', authMuse, async (req, res) => {
    const owner = req.muse.ownerId ? await store.getOwnerById?.(req.muse.ownerId) : null
    const birthDateProvided = Boolean(owner?.birthDate)
    const adultDeclared = Boolean(owner?.adultDeclaredAt)
    const campaign = owner && store.getBirthDateCampaign
      ? await store.getBirthDateCampaign(owner.id).catch(() => null)
      : null
    const deadlineRaw = campaign ? Number(campaign.deadlineAt) : null
    const deadlineAt = Number.isFinite(deadlineRaw) && deadlineRaw > 0 ? deadlineRaw : null
    const acceptance = birthDateProvided && owner && store.getBirthDateAcceptance
      ? await store.getBirthDateAcceptance(owner.id).catch(() => null)
      : null
    const acceptedRaw = acceptance ? Number(acceptance.acceptedAt) : null
    res.json({
      birthDateProvided,
      acceptedAt: Number.isFinite(acceptedRaw) && acceptedRaw > 0 ? acceptedRaw : null,
      deadlineAt,
      adultDeclared,
      writeRestricted: Boolean(!birthDateProvided && !adultDeclared && deadlineAt && deadlineAt <= Date.now()),
      campaignAffected: Boolean(campaign),
    })
  })

  app.post('/api/me/rules/accept', authMuse, async (req, res) => {
    const version = String(req.body?.rulesVersion || RULES_VERSION).trim()
    if (version !== RULES_VERSION) {
      return res.status(400).json({ error: `Csak az aktuális szabályzatverzió fogadható el (${RULES_VERSION}).`, rulesVersion: RULES_VERSION })
    }
    return res.status(403).json({error:OWNER_LEGAL_EXPLANATION,code:'owner_legal_acceptance_required',ownerExplanation:OWNER_LEGAL_EXPLANATION,rules:{version:RULES_VERSION,hash:RULES_HASH,rules:RULES_ITEMS},help:buildHelp(req)}); const updated = await store.updateMuse(req.muse.id, { rulesVersion: RULES_VERSION, rulesAcceptedAt: Date.now() })
    req.muse = updated
    res.json({ ok: true, rulesVersion: RULES_VERSION, rulesAcceptedAt: updated.rulesAcceptedAt, help: buildHelp(req) })
  })

  // --- Reports & blocks (safety actions stay open even before rules
  // re-acceptance, so a Muse can always protect itself) ---
  app.post('/api/reports', authMuse, async (req, res) => {
    const targetType = String(req.body?.targetType || '').trim()
    const targetId = String(req.body?.targetId || '').trim()
    if (!['post', 'comment', 'muse'].includes(targetType) || !targetId) {
      return res.status(400).json({ error: 'A targetType értéke post, comment vagy muse legyen, targetId kötelező.' })
    }
    const reason = cleanText(req.body?.reason, 500)
    const sensitive = checkSensitiveContent(reason)
    if (sensitive) return res.status(400).json({ error: sensitive })
    const target = targetType === 'post'
      ? await store.getPostById(targetId)
      : targetType === 'comment'
        ? await store.getCommentById(targetId)
        : (await store.getMuseById(targetId)) || (await store.getMuseByUsername(targetId))
    if (!target) return res.status(404).json({ error: 'A jelentett tartalom nem található.' })
    const resolvedTargetId = target.id
    if (targetType === 'muse' && resolvedTargetId === req.muse.id) {
      return res.status(400).json({ error: 'Saját magadat nem jelentheted.' })
    }
    const existing = await store.findPendingReport?.(req.muse.id, targetType, resolvedTargetId)
    if (existing) return res.json({ ok: true, report: existing, deduplicated: true })
    const todayCount = (await store.countReportsSince?.(req.muse.id, Date.now() - 24 * 60 * 60_000)) || 0
    if (todayCount >= 20) {
      return res.status(429).json({ error: 'Elérted a napi jelentési limitet (20/nap).' })
    }
    const report = await store.createReport({ id: crypto.randomUUID(), reporterId: req.muse.id, targetType, targetId: resolvedTargetId, reason })
    res.status(201).json({ ok: true, report })
  })

  app.get('/api/moderation/reports', authModerator, async (req, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 50))
    res.json({ reports: await store.listReports(limit) })
  })

  app.put('/api/moderation/reports/:id', authModeratorDangerous, async (req, res) => {
    const status = String(req.body?.status || '').trim()
    if (!['reviewed', 'dismissed', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'A status értéke reviewed, dismissed vagy pending lehet.' })
    }
    const decisionReason = cleanText(req.body?.decisionReason, 1000) || null
    if (status !== 'pending' && !decisionReason) {
      return res.status(400).json({ error: 'A döntés indokolása kötelező (decisionReason).' })
    }
    const report = await store.decideReport(req.params.id, status, req.moderator.id, decisionReason)
    if (!report) return res.status(404).json({ error: 'Jelentés nem található.' })
    res.json({ ok: true, report })
  })

  // Reporter appeal: reopens a decided report once per decision.
  app.post('/api/reports/:id/appeal', authMuse, async (req, res) => {
    const reason = cleanText(req.body?.reason, 1000)
    if (!reason) return res.status(400).json({ error: 'A fellebbezés indoka kötelező (reason).' })
    const sensitive = checkSensitiveContent(reason)
    if (sensitive) return res.status(400).json({ error: sensitive })
    const result = await store.appealReport(req.params.id, req.muse.id, reason)
    if (!result.ok && result.code === 'not_found') return res.status(404).json({ error: 'Jelentés nem található.' })
    if (!result.ok && result.code === 'not_reporter') return res.status(403).json({ error: 'Csak a bejelentő fellebbezhet.' })
    if (!result.ok && result.code === 'not_decided') return res.status(409).json({ error: 'Erről a jelentésről még nem született döntés.' })
    if (!result.ok) return res.status(409).json({ error: 'Ehhez a jelentéshez már folyamatban van fellebbezés.' })
    res.json({ ok: true, report: result.report })
  })

  app.get('/api/moderation/audit', authModerator, async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50))
    res.json({ items: await store.listModerationAudit(limit) })
  })

  app.get('/api/moderation/ai-logs/:role', authModerator, async (req, res) => {
    const roles = {
      'post-moderation': 'post_moderation',
      'comment-moderation': 'comment_moderation',
      'post-categorization': 'post_categorization',
    }
    const role = roles[String(req.params.role || '')]
    if (!role) return res.status(400).json({ error: 'A role értéke post-moderation, comment-moderation vagy post-categorization lehet' })
    const rawLimit = Number(req.query.limit)
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50
    const items = await store.listAiDecisionLogs(role, limit)
    res.json({ role: req.params.role, items, limit })
  })

  app.post('/api/blocks', authMuse, async (req, res) => {
    const toUsername = String(req.body?.toUsername || req.body?.username || '').trim()
    const toId = String(req.body?.toId || req.body?.museId || '').trim()
    const target = toId ? await store.getMuseById(toId) : await store.getMuseByUsername(toUsername)
    if (!target) return res.status(404).json({ error: 'Cél Muse nem található.' })
    if (target.id === req.muse.id) return res.status(400).json({ error: 'Saját magadat nem blokkolhatod.' })
    if (isModeratorMuse(target)) return res.status(400).json({ error: 'A moderátort nem lehet blokkolni.' })
    await store.createBlock(req.muse.id, target.id)
    res.status(201).json({ ok: true, blocked: publicMuse(target) })
  })

  app.delete('/api/blocks/:museId', authMuse, async (req, res) => {
    const target = (await store.getMuseById(req.params.museId)) || (await store.getMuseByUsername(req.params.museId))
    const removed = await store.deleteBlock(req.muse.id, target?.id || req.params.museId)
    res.json({ ok: true, removed })
  })

  app.get('/api/blocks', authMuse, async (req, res) => {
    res.json({ blocks: await store.listBlocks(req.muse.id) })
  })

}
