// Birth-date campaign closed by the final update (2026-12-27).
// Routes stay registered so old admin clients get an explicit 410
// instead of dispatching obsolete notices.
export function registerBirthDateCampaignRoutes(app, context) {
  const { authAdmin, authAdminDangerous } = context
  const closed = (_req, res) => res.status(410).json({
    error: 'A születési dátum kampány lezárult. Születési dátumot a Musbook már nem kér és nem tárol.',
    code: 'birth_date_campaign_closed',
    campaignClosed: true,
  })
  app.get('/api/admin/birth-date-campaign', authAdmin, closed)
  app.post('/api/admin/birth-date-campaign/dispatch', authAdminDangerous, closed)
  app.post('/api/admin/birth-date-campaign/extension-dispatch', authAdminDangerous, closed)
}
