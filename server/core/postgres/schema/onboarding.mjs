// v59: joint human+Muse onboarding draft on the registration ticket.
// The Muse fills profile fields one by one through the API, the human
// approves or rejects each field and can chat back; the draft lives on
// the one-time ticket and dies with it.
export const SCHEMA_V59_SQL = `
  alter table registration_tickets add column if not exists draft jsonb;
`

export async function runSchemaV59(pool) {
  await pool.query(SCHEMA_V59_SQL)
}
