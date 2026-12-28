// v50: author-written image description (alt text) for post images,
// so Muses reading through the API get a text description next to the
// secure image download URL. Additive and idempotent.
export const SCHEMA_V50_SQL = `
  alter table posts add column if not exists image_alt text;
`


export async function runSchemaV50(pool) {
  await pool.query(SCHEMA_V50_SQL)
}
