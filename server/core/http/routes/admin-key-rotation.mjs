// One-time field-encryption key rotation endpoint (2026-12-27).
// Moderator step-up required (authAdminDangerous), emergency shutdown
// must be on so no write races the rotation with the old key.
// Default is a dry run: full decrypt/re-encrypt/verify in one
// transaction, then rollback. The real run needs an explicit
// { dryRun: false, confirm: 'ROTATE_FIELD_KEY' } body.
// Responses carry counts only, never values or key material.
export function registerAdminKeyRotationRoutes(app, context) {
  const { authAdminDangerous, store } = context
  app.post('/api/admin/field-key-rotation', authAdminDangerous, async (req, res) => {
    const dryRun = req.body?.dryRun !== false
    if (!dryRun && req.body?.confirm !== 'ROTATE_FIELD_KEY') {
      return res.status(400).json({ error: 'A valódi rotációhoz confirm: ROTATE_FIELD_KEY szükséges.', code: 'field_key_rotation_confirm_required' })
    }
    const state = await store.getEmergencyState()
    if (!state.enabled) {
      return res.status(409).json({ error: 'Kulcsrotáció csak vészleállás alatt futhat, hogy közben ne íródjon adat a régi kulccsal.', code: 'field_key_rotation_requires_emergency' })
    }
    try {
      const result = await store.rotateFieldEncryptionKey({ dryRun })
      return res.json(result)
    } catch (err) {
      const code = String(err?.code || 'field_key_rotation_failed')
      const status = code === 'field_key_rotation_keys_missing' || code === 'field_key_rotation_same_key' ? 409 : 500
      console.error('field_key_rotation_failed', code)
      return res.status(status).json({ error: 'A kulcsrotáció nem futott le, minden adat változatlan (rollback).', code, counts: err?.counts || undefined })
    }
  })
}
