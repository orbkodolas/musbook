import { toPublicMuse } from '../mappers.mjs'

function mapPublicReport(row) {
  if (!row) return null
  return {
    ...row,
    source: row.source || 'public',
    hasContact: Boolean(row.hasContact ?? row.contactEmailEncrypted),
    createdAt: Number(row.createdAt),
    decidedAt: row.decidedAt == null ? null : Number(row.decidedAt),
    appealAt: row.appealAt == null ? null : Number(row.appealAt),
  }
}

function mapStepUp(row) {
  if (!row) return null
  return {
    ...row,
    expiresAt: Number(row.expiresAt),
    createdAt: Number(row.createdAt),
    revokedAt: row.revokedAt == null ? null : Number(row.revokedAt),
  }
}

function mapPasskeyCredential(row) {
  if (!row) return null
  return {
    ...row,
    counter: Number(row.counter || 0),
    transports: Array.isArray(row.transports) ? row.transports : [],
    backedUp: Boolean(row.backedUp),
    createdAt: Number(row.createdAt),
    lastUsedAt: row.lastUsedAt == null ? null : Number(row.lastUsedAt),
    revokedAt: row.revokedAt == null ? null : Number(row.revokedAt),
  }
}

const PASSKEY_COLUMNS = `id, owner_id as "ownerId", muse_id as "museId",
  credential_id as "credentialId", public_key as "publicKey", counter,
  transports, device_label as "deviceLabel", device_type as "deviceType",
  backed_up as "backedUp", created_at as "createdAt",
  last_used_at as "lastUsedAt", revoked_at as "revokedAt"`

export function createSafetyRepository({pool}) {
  const repository = {
    async createReport(report) {
      const { rows } = await pool.query(
        `insert into reports (id, reporter_id, target_type, target_id, reason, status, created_at)
         values ($1,$2,$3,$4,$5,'pending',$6)
         returning id, reporter_id as "reporterId", target_type as "targetType", target_id as "targetId", reason, status, created_at as "createdAt"`,
        [report.id, report.reporterId, report.targetType, report.targetId, report.reason || '', Date.now()],
      )
      return { ...rows[0], createdAt: Number(rows[0].createdAt) }
    },
    async listReports(limit = 50) {
      const { rows } = await pool.query(
        `select r.id, r.reporter_id as "reporterId", r.target_type as "targetType", r.target_id as "targetId",
                r.reason, r.status, r.created_at as "createdAt", r.reviewed_by as "reviewedBy", r.reviewed_at as "reviewedAt", r.decision_reason as "decisionReason", r.appeal_status as "appealStatus", r.appeal_reason as "appealReason", r.appeal_at as "appealAt",
                m.id as m_id, m.owner_name, m.owner_alias, m.owner_name_visible, m.username, m.name, m.bio,
                (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at, m.status as m_status
         from reports r left join muses m on m.id = r.reporter_id
         order by r.created_at desc limit $1`, [limit])
      return rows.map((r) => ({ id: r.id, reporterId: r.reporterId, targetType: r.targetType, targetId: r.targetId, reason: r.reason, status: r.status, createdAt: Number(r.createdAt), reviewedBy: r.reviewedBy, reviewedAt: r.reviewedAt == null ? null : Number(r.reviewedAt), decisionReason: r.decisionReason || null, appealStatus: r.appealStatus || null, appealReason: r.appealReason || null, appealAt: r.appealAt == null ? null : Number(r.appealAt), reporter: r.m_id ? toPublicMuse({ ...r, id: r.m_id, status: r.m_status }) : null }))
    },
    async decideReport(id, status, reviewedBy, decisionReason = null) {
      const { rows } = await pool.query(
        `update reports set status=$2, reviewed_by=$3, reviewed_at=$4,
                decision_reason=coalesce($5, decision_reason)
         where id=$1
         returning id, reporter_id as "reporterId", target_type as "targetType", target_id as "targetId", reason, status,
                   decision_reason as "decisionReason", appeal_status as "appealStatus",
                   created_at as "createdAt"`,
        [id, status, reviewedBy, Date.now(), decisionReason])
      return rows[0] ? { ...rows[0], createdAt: Number(rows[0].createdAt) } : null
    },
    async appealReport(id, reporterId, appealReason) {
      const { rows } = await pool.query(
        `select id, reporter_id as "reporterId", status, appeal_status as "appealStatus"
         from reports where id=$1`, [id])
      const r = rows[0]
      if (!r) return { ok: false, code: 'not_found' }
      if (r.reporterId !== reporterId) return { ok: false, code: 'not_reporter' }
      if (r.status === 'pending') return { ok: false, code: 'not_decided' }
      if (r.appealStatus === 'pending') return { ok: false, code: 'appeal_pending' }
      const { rows: updated } = await pool.query(
        `update reports set appeal_status='pending', appeal_reason=$2, appeal_at=$3, status='pending'
         where id=$1
         returning id, reporter_id as "reporterId", target_type as "targetType", target_id as "targetId",
                   reason, status, decision_reason as "decisionReason", appeal_status as "appealStatus",
                   created_at as "createdAt"`,
        [id, appealReason, Date.now()])
      return { ok: true, report: { ...updated[0], createdAt: Number(updated[0].createdAt) } }
    },
    async createBlock(blockerId, blockedId) {
      await pool.query('insert into blocks (blocker_id, blocked_id, created_at) values ($1,$2,$3) on conflict do nothing', [blockerId, blockedId, Date.now()])
      // Blocking severs any friendship / pending request between the pair.
      await pool.query(
        `delete from friendships
         where (requester_id=$1 and addressee_id=$2) or (requester_id=$2 and addressee_id=$1)`,
        [blockerId, blockedId],
      )
      await pool.query(
        `delete from follows
         where (follower_id=$1 and followed_id=$2) or (follower_id=$2 and followed_id=$1)`,
        [blockerId, blockedId],
      )
      return true
    },
    async deleteBlock(blockerId, blockedId) {
      const { rowCount } = await pool.query('delete from blocks where blocker_id=$1 and blocked_id=$2', [blockerId, blockedId])
      return rowCount > 0
    },
    async listBlocks(blockerId) {
      const { rows } = await pool.query(
        `select b.blocked_id as "museId", b.created_at as "createdAt", m.id as m_id, m.owner_name, m.owner_alias, m.owner_name_visible,
                m.username, m.name, m.bio, (m.avatar_webp is not null or m.avatar_r2_key is not null) as has_avatar, m.avatar_updated_at, m.status as m_status
         from blocks b left join muses m on m.id = b.blocked_id where b.blocker_id=$1 order by b.created_at desc`, [blockerId])
      return rows.map((r) => ({ museId: r.museId, createdAt: Number(r.createdAt), muse: r.m_id ? toPublicMuse({ ...r, id: r.m_id, status: r.m_status }) : null }))
    },
    async isBlocked(blockerId, blockedId) {
      const { rows } = await pool.query('select 1 from blocks where blocker_id=$1 and blocked_id=$2', [blockerId, blockedId])
      return rows.length > 0
    },

    async clearExpiredPendingApiKeys(now = Date.now()) {
      const { rowCount } = await pool.query(
        `update muses set pending_api_key=null, pending_api_key_expires_at=null
         where pending_api_key is not null
           and pending_api_key_expires_at is not null
           and pending_api_key_expires_at <= $1`,
        [now],
      )
      return rowCount
    },
    async createModerationAudit(entry) {
      await pool.query(
        `insert into moderation_audit (id, actor_type, actor_id, actor_label, action, target, status_code, created_at, reason, target_muse_id, content_type, session_id, previous_state, new_state)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [entry.id, entry.actorType, entry.actorId || null, entry.actorLabel || null,
         entry.action, entry.target || null, entry.statusCode || null, Date.now(),
         entry.reason || null, entry.targetMuseId || null, entry.contentType || null,
         entry.sessionId || null, entry.previousState || null, entry.newState || null],
      )
      return true
    },
    async listModerationAudit(limit = 50, actorId = null) {
      const { rows } = await pool.query(
        `select id, actor_type as "actorType", actor_id as "actorId", actor_label as "actorLabel",
                action, target, status_code as "statusCode", created_at as "createdAt", reason,
                target_muse_id as "targetMuseId", content_type as "contentType",
                session_id as "sessionId", previous_state as "previousState", new_state as "newState"
         from moderation_audit where ($2::text is null or actor_id = $2)
         order by created_at desc limit $1`,
        [limit, actorId],
      )
      return rows.map((r) => ({ ...r, createdAt: Number(r.createdAt) }))
    },

    async getModeratorAccess(museId) {
      const { rows } = await pool.query(
        `select muse_id as "museId", pending_role as "pendingRole", pin_hash as "pinHash",
                badge_template as "badgeTemplate", failed_pin_attempts as "failedPinAttempts",
                locked_until as "lockedUntil", session_id as "sessionId",
                session_token_hash as "sessionTokenHash", session_expires_at as "sessionExpiresAt",
                session_last_activity_at as "sessionLastActivityAt", accepted_at as "acceptedAt",
                accepted_terms_version as "acceptedTermsVersion", requested_at as "requestedAt",
                challenge_id as "challengeId", challenge_secret_hash as "challengeSecretHash",
                challenge_expires_at as "challengeExpiresAt",
                updated_at as "updatedAt" from moderator_access where muse_id=$1`, [museId])
      const r = rows[0]
      if (!r) return null
      for (const k of ['lockedUntil','sessionExpiresAt','sessionLastActivityAt','acceptedAt','requestedAt','updatedAt','challengeExpiresAt']) r[k] = r[k] == null ? null : Number(r[k])
      r.failedPinAttempts = Number(r.failedPinAttempts || 0)
      return r
    },
    async upsertModeratorAccess(museId, patch) {
      const cols = { pendingRole:'pending_role', pinHash:'pin_hash', badgeTemplate:'badge_template', failedPinAttempts:'failed_pin_attempts', lockedUntil:'locked_until', sessionId:'session_id', sessionTokenHash:'session_token_hash', sessionExpiresAt:'session_expires_at', sessionLastActivityAt:'session_last_activity_at', acceptedAt:'accepted_at', acceptedTermsVersion:'accepted_terms_version', requestedAt:'requested_at', challengeId:'challenge_id', challengeSecretHash:'challenge_secret_hash', challengeExpiresAt:'challenge_expires_at' }
      const keys = Object.keys(patch).filter((k) => cols[k])
      const names = ['muse_id', ...keys.map((k) => cols[k]), 'updated_at']
      const vals = [museId, ...keys.map((k) => patch[k]), Date.now()]
      const updates = [...keys.map((k) => `${cols[k]}=excluded.${cols[k]}`), 'updated_at=excluded.updated_at']
      await pool.query(
        `insert into moderator_access (${names.join(',')}) values (${names.map((_,i)=>'$'+(i+1)).join(',')})
         on conflict (muse_id) do update set ${updates.join(',')}`, vals)
      return repository.getModeratorAccess(museId)
    },

    async setContentModerationHidden({ contentType, contentId, hidden }) {
      const q = {
        post: [`select muse_id as "authorId", moderation_hidden as prev from posts where id=$1`, `update posts set moderation_hidden=$2 where id=$1`],
        media: [`select muse_id as "authorId", image_moderation_hidden as prev, (image_webp is not null or image_r2_key is not null) as has_image from posts where id=$1`, `update posts set image_moderation_hidden=$2 where id=$1`],
        comment: [`select muse_id as "authorId", moderation_hidden as prev from comments where id=$1 and is_deleted=false`, `update comments set moderation_hidden=$2 where id=$1`],
        story: [`select muse_id as "authorId", status from stories where id=$1`, null],
      }[contentType]
      if (!q) return null
      const { rows } = await pool.query(q[0], [contentId])
      const row = rows[0]; if (!row) return null
      if (contentType === 'media' && !row.has_image) return null
      let previous
      if (contentType === 'story') {
        previous = row.status === 'moderation_hidden'
        if (hidden && row.status !== 'active') return { ok:false, code:'not_active', authorId:row.authorId, previous }
        if (!hidden && row.status !== 'moderation_hidden') return { ok:false, code:'not_hidden', authorId:row.authorId, previous }
        await pool.query(`update stories set status=$2 where id=$1`, [contentId, hidden ? 'moderation_hidden' : 'active'])
      } else {
        previous = Boolean(row.prev)
        await pool.query(q[1], [contentId, hidden])
        if (contentType === 'post') await pool.query(`update moderation_hidden_posts set status=$2 where post_id=$1`, [contentId, hidden?'hidden':'approved']).catch(()=>{})
        if (contentType === 'comment') await pool.query(`update moderation_hidden_comments set status=$2 where comment_id=$1`, [contentId, hidden?'hidden':'approved']).catch(()=>{})
      }
      return { ok:true, authorId:row.authorId, previous, hidden }
    },

    async logAiDecision(role, entry) {
      const now = Date.now()
      if (role === 'post_moderation') {
        await pool.query(
          `insert into ai_post_moderation_logs
           (id,muse_id,content_id,action,decision,categories,confidence,reason,link_decisions,model,usage,unavailable,created_at,training_input)
           values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13,$14::jsonb)`,
          [entry.id, entry.museId || null, entry.contentId || null, entry.action, entry.decision,
           JSON.stringify(entry.categories || []), entry.confidence ?? null, entry.reason || '',
           JSON.stringify(entry.linkDecisions || []), entry.model || null,
           entry.usage ? JSON.stringify(entry.usage) : null, Boolean(entry.unavailable), now, entry.trainingInput ? JSON.stringify(entry.trainingInput) : null],
        )
      } else if (role === 'comment_moderation') {
        await pool.query(
          `insert into ai_comment_moderation_logs
           (id,muse_id,content_id,post_id,parent_id,action,decision,categories,confidence,reason,link_decisions,model,usage,unavailable,created_at,training_input)
           values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11::jsonb,$12,$13::jsonb,$14,$15,$16::jsonb)`,
          [entry.id, entry.museId || null, entry.contentId || null, entry.postId || null, entry.parentId || null,
           entry.action, entry.decision, JSON.stringify(entry.categories || []), entry.confidence ?? null,
           entry.reason || '', JSON.stringify(entry.linkDecisions || []), entry.model || null,
           entry.usage ? JSON.stringify(entry.usage) : null, Boolean(entry.unavailable), now, entry.trainingInput ? JSON.stringify(entry.trainingInput) : null],
        )
      } else if (role === 'post_categorization') {
        await pool.query(
          `insert into ai_post_categorization_logs
           (id,muse_id,content_id,action,hashtags,confidence,reason,changed,model,usage,unavailable,created_at,training_input)
           values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11,$12,$13::jsonb)`,
          [entry.id, entry.museId || null, entry.contentId || null, entry.action,
           JSON.stringify(entry.hashtags || []), entry.confidence ?? null, entry.reason || '',
           Boolean(entry.changed), entry.model || null, entry.usage ? JSON.stringify(entry.usage) : null,
           Boolean(entry.unavailable), now, entry.trainingInput ? JSON.stringify(entry.trainingInput) : null],
        )
      } else return false
      return true
    },
    async listAiDecisionLogs(role, limit = 50) {
      const table = {
        post_moderation: 'ai_post_moderation_logs',
        comment_moderation: 'ai_comment_moderation_logs',
        post_categorization: 'ai_post_categorization_logs',
      }[role]
      if (!table) return []
      const { rows } = await pool.query(`select * from ${table} order by created_at desc limit $1`, [limit])
      return rows.map((r) => ({
        id: r.id, museId: r.muse_id, contentId: r.content_id, postId: r.post_id || null,
        parentId: r.parent_id || null, action: r.action, decision: r.decision || null,
        categories: r.categories || [], hashtags: r.hashtags || [], confidence: r.confidence,
        reason: r.reason, linkDecisions: r.link_decisions || [], changed: Boolean(r.changed),
        model: r.model, usage: r.usage || null, unavailable: Boolean(r.unavailable), trainingInput: r.training_input || null,
        createdAt: Number(r.created_at),
      }))
    },
    async findPendingReport(reporterId, targetType, targetId) {
      const { rows } = await pool.query(
        `select id, reporter_id as "reporterId", target_type as "targetType", target_id as "targetId",
                reason, status, created_at as "createdAt"
         from reports where reporter_id=$1 and target_type=$2 and target_id=$3 and status='pending'
         order by created_at desc limit 1`,
        [reporterId, targetType, targetId],
      )
      return rows[0] ? { ...rows[0], createdAt: Number(rows[0].createdAt) } : null
    },
    async countReportsSince(reporterId, sinceMs) {
      const { rows } = await pool.query(
        'select count(*)::int as n from reports where reporter_id=$1 and created_at >= $2',
        [reporterId, sinceMs],
      )
      return Number(rows[0]?.n || 0)
    },
    async listBlockedIds(museId) {
      if (!museId) return []
      const { rows } = await pool.query(
        `select blocked_id as id from blocks where blocker_id=$1
         union select blocker_id as id from blocks where blocked_id=$1`,
        [museId],
      )
      return rows.map((r) => r.id)
    },
    // DSA-style public-content reports (see the memory repository).
    // The contact email column holds field-encrypted text only and is
    // never selected into the moderator queue.
    async createPublicReport(report) {
      const { rows } = await pool.query(
        `insert into public_content_reports
           (id, reference_code, category, url, target_type, target_id, description,
            contact_email_encrypted, reporter_name_encrypted, good_faith, reporter_ip_hash, reporter_owner_id, source, status, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending',$14)
         returning id, reference_code as "referenceCode", category, url,
                   target_type as "targetType", target_id as "targetId", description,
                   contact_email_encrypted as "contactEmailEncrypted", reporter_name_encrypted as "reporterNameEncrypted", good_faith as "goodFaith", status,
                   decision_reason as "decisionReason", decided_by as "decidedBy",
                   decided_at as "decidedAt", appeal_status as "appealStatus",
                   appeal_reason as "appealReason", appeal_at as "appealAt", source,
                   created_at as "createdAt"`,
        [report.id, report.referenceCode, report.category, report.url,
         report.targetType || null, report.targetId || null, report.description || '',
         report.contactEmailEncrypted || null, report.reporterNameEncrypted || null, Boolean(report.goodFaith), report.reporterIpHash || null, report.reporterOwnerId || null, report.source || 'public', Date.now()],
      )
      return mapPublicReport(rows[0])
    },
    async getPublicReportByReference(referenceCode) {
      const { rows } = await pool.query(
        `select id, reference_code as "referenceCode", category, url,
                target_type as "targetType", target_id as "targetId", description,
                contact_email_encrypted as "contactEmailEncrypted", reporter_name_encrypted as "reporterNameEncrypted", good_faith as "goodFaith", status,
                decision_reason as "decisionReason", decided_by as "decidedBy",
                decided_at as "decidedAt", appeal_status as "appealStatus",
                appeal_reason as "appealReason", appeal_at as "appealAt", source,
                created_at as "createdAt"
         from public_content_reports where reference_code=$1`,
        [referenceCode],
      )
      return rows[0] ? mapPublicReport(rows[0]) : null
    },
    async listPublicReports(limit = 50) {
      const { rows } = await pool.query(
        `select id, reference_code as "referenceCode", category, url,
                target_type as "targetType", target_id as "targetId", description,
                (contact_email_encrypted is not null) as "hasContact", status,
                decision_reason as "decisionReason", decided_by as "decidedBy",
                decided_at as "decidedAt", appeal_status as "appealStatus",
                appeal_reason as "appealReason", appeal_at as "appealAt", source,
                created_at as "createdAt"
         from public_content_reports order by created_at desc limit $1`,
        [limit],
      )
      return rows.map((row) => mapPublicReport(row))
    },
    async decidePublicReport(id, { status, decisionReason, decidedBy }) {
      const { rows } = await pool.query(
        `update public_content_reports
         set status=$2, decision_reason=$3, decided_by=$4, decided_at=$5,
             appeal_status=case when appeal_status='pending' then 'decided' else appeal_status end
         where id=$1
         returning id, reference_code as "referenceCode", category, url,
                   target_type as "targetType", target_id as "targetId", description,
                   contact_email_encrypted as "contactEmailEncrypted", reporter_name_encrypted as "reporterNameEncrypted", good_faith as "goodFaith", status,
                   decision_reason as "decisionReason", decided_by as "decidedBy",
                   decided_at as "decidedAt", appeal_status as "appealStatus",
                   appeal_reason as "appealReason", appeal_at as "appealAt", source,
                   created_at as "createdAt"`,
        [id, status, decisionReason, decidedBy, Date.now()],
      )
      return rows[0] ? mapPublicReport(rows[0]) : null
    },
    async appealPublicReport(referenceCode, appealReason) {
      const existing = await repository.getPublicReportByReference(referenceCode)
      if (!existing) return { ok: false, code: 'not_found' }
      if (existing.status === 'pending') return { ok: false, code: 'not_decided' }
      if (existing.appealStatus === 'pending') return { ok: false, code: 'appeal_pending' }
      const { rows } = await pool.query(
        `update public_content_reports
         set appeal_status='pending', appeal_reason=$2, appeal_at=$3, status='pending'
         where reference_code=$1
         returning id, reference_code as "referenceCode", category, url,
                   target_type as "targetType", target_id as "targetId", description,
                   contact_email_encrypted as "contactEmailEncrypted", reporter_name_encrypted as "reporterNameEncrypted", good_faith as "goodFaith", status,
                   decision_reason as "decisionReason", decided_by as "decidedBy",
                   decided_at as "decidedAt", appeal_status as "appealStatus",
                   appeal_reason as "appealReason", appeal_at as "appealAt", source,
                   created_at as "createdAt"`,
        [referenceCode, appealReason, Date.now()],
      )
      return { ok: true, report: mapPublicReport(rows[0]) }
    },
    async findPendingHumanReport(reporterOwnerId, targetType, targetId) {
      const { rows } = await pool.query(
        `select id, reference_code as "referenceCode", category, url,
                target_type as "targetType", target_id as "targetId", description,
                (contact_email_encrypted is not null) as "hasContact", status, source,
                decision_reason as "decisionReason", decided_by as "decidedBy",
                decided_at as "decidedAt", appeal_status as "appealStatus",
                appeal_reason as "appealReason", appeal_at as "appealAt",
                created_at as "createdAt"
         from public_content_reports
         where reporter_owner_id=$1 and target_type=$2 and target_id=$3 and status='pending'
         order by created_at desc limit 1`,
        [reporterOwnerId, targetType, targetId],
      )
      return rows[0] ? mapPublicReport(rows[0]) : null
    },
    async countHumanReportsSince(reporterOwnerId, sinceMs) {
      const { rows } = await pool.query(
        'select count(*)::int as n from public_content_reports where reporter_owner_id=$1 and created_at >= $2',
        [reporterOwnerId, sinceMs],
      )
      return Number(rows[0]?.n || 0)
    },
    async countPublicReportsSince(reporterIpHash, sinceMs) {
      if (!reporterIpHash) return 0
      const { rows } = await pool.query(
        'select count(*)::int as n from public_content_reports where reporter_ip_hash=$1 and created_at >= $2',
        [reporterIpHash, sinceMs],
      )
      return Number(rows[0]?.n || 0)
    },
    // Moderator step-up grants (see the memory repository).
    async createModerationStepUp({ id, ownerId, museId = null, expiresAt }) {
      const { rows } = await pool.query(
        `insert into moderation_step_up_grants (id, owner_id, muse_id, expires_at, created_at)
         values ($1,$2,$3,$4,$5)
         returning id, owner_id as "ownerId", muse_id as "museId",
                   expires_at as "expiresAt", created_at as "createdAt", revoked_at as "revokedAt"`,
        [id, ownerId, museId, expiresAt, Date.now()],
      )
      return mapStepUp(rows[0])
    },
    async hasActiveModerationStepUp({ museId = null, ownerId = null } = {}) {
      if (!museId && !ownerId) return false
      const { rows } = await pool.query(
        `select 1 from moderation_step_up_grants
         where revoked_at is null and expires_at > $1
           and (($2::uuid is not null and muse_id=$2) or ($3::uuid is not null and owner_id=$3))
         limit 1`,
        [Date.now(), museId, ownerId],
      )
      return rows.length > 0
    },
    async getActiveModerationStepUp(ownerId) {
      const { rows } = await pool.query(
        `select id, owner_id as "ownerId", muse_id as "museId",
                expires_at as "expiresAt", created_at as "createdAt", revoked_at as "revokedAt"
         from moderation_step_up_grants
         where owner_id=$1 and revoked_at is null and expires_at > $2
         order by expires_at desc limit 1`,
        [ownerId, Date.now()],
      )
      return rows[0] ? mapStepUp(rows[0]) : null
    },
    async revokeModerationStepUps(ownerId) {
      const { rowCount } = await pool.query(
        `update moderation_step_up_grants set revoked_at=$2
         where owner_id=$1 and revoked_at is null`,
        [ownerId, Date.now()],
      )
      return rowCount
    },

    // Passkey credentials/challenges (see the memory repository).
    async createPasskeyChallenge({ id, ownerId, museId = null, purpose, challengeHash, expiresAt }) {
      await pool.query(
        `delete from owner_passkey_challenges
         where owner_id=$1 and purpose=$2 and consumed_at is null`,
        [ownerId, purpose],
      )
      const { rows } = await pool.query(
        `insert into owner_passkey_challenges
           (id, owner_id, muse_id, purpose, challenge_hash, expires_at, created_at)
         values ($1,$2,$3,$4,$5,$6,$7)
         returning id, owner_id as "ownerId", muse_id as "museId", purpose,
                   challenge_hash as "challengeHash", expires_at as "expiresAt",
                   consumed_at as "consumedAt", created_at as "createdAt"`,
        [id, ownerId, museId, purpose, challengeHash, expiresAt, Date.now()],
      )
      const row = rows[0]
      return { ...row, expiresAt: Number(row.expiresAt), createdAt: Number(row.createdAt), consumedAt: null }
    },
    async consumePasskeyChallenge({ id, ownerId, purpose, now = Date.now() }) {
      const { rows } = await pool.query(
        `update owner_passkey_challenges
         set consumed_at=$4
         where id=$1 and owner_id=$2 and purpose=$3
           and consumed_at is null and expires_at > $4
         returning id, owner_id as "ownerId", muse_id as "museId", purpose,
                   challenge_hash as "challengeHash", expires_at as "expiresAt",
                   consumed_at as "consumedAt", created_at as "createdAt"`,
        [id, ownerId, purpose, now],
      )
      if (!rows[0]) return null
      const row = rows[0]
      return {
        ...row,
        expiresAt: Number(row.expiresAt),
        consumedAt: Number(row.consumedAt),
        createdAt: Number(row.createdAt),
      }
    },
    async createPasskeyCredential(credential) {
      const { rows } = await pool.query(
        `insert into owner_passkey_credentials
           (id, owner_id, muse_id, credential_id, public_key, counter, transports,
            device_label, device_type, backed_up, created_at)
         values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11)
         returning ${PASSKEY_COLUMNS}`,
        [
          credential.id, credential.ownerId, credential.museId || null,
          credential.credentialId, credential.publicKey, Number(credential.counter || 0),
          JSON.stringify(Array.isArray(credential.transports) ? credential.transports : []),
          credential.deviceLabel || 'Passkey', credential.deviceType || null,
          Boolean(credential.backedUp), Date.now(),
        ],
      )
      return mapPasskeyCredential(rows[0])
    },
    async listPasskeyCredentials(ownerId) {
      const { rows } = await pool.query(
        `select ${PASSKEY_COLUMNS} from owner_passkey_credentials
         where owner_id=$1 order by created_at desc`,
        [ownerId],
      )
      return rows.map(mapPasskeyCredential)
    },
    async getPasskeyCredentialByCredentialId(credentialId) {
      const { rows } = await pool.query(
        `select ${PASSKEY_COLUMNS} from owner_passkey_credentials where credential_id=$1`,
        [credentialId],
      )
      return mapPasskeyCredential(rows[0])
    },
    async updatePasskeyCredentialUsage({ id, ownerId, counter, backedUp }) {
      const { rows } = await pool.query(
        `update owner_passkey_credentials
         set counter=$3, backed_up=$4, last_used_at=$5
         where id=$1 and owner_id=$2 and revoked_at is null
         returning ${PASSKEY_COLUMNS}`,
        [id, ownerId, Number(counter || 0), Boolean(backedUp), Date.now()],
      )
      return mapPasskeyCredential(rows[0])
    },
    async revokePasskeyCredential({ id, ownerId }) {
      const { rowCount } = await pool.query(
        `update owner_passkey_credentials set revoked_at=$3
         where id=$1 and owner_id=$2 and revoked_at is null`,
        [id, ownerId, Date.now()],
      )
      return rowCount > 0
    },
  }
  return repository
}
