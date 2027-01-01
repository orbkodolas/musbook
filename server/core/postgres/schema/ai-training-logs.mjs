export const SCHEMA_V62_SQL = `
alter table ai_post_moderation_logs add column if not exists training_input jsonb;
alter table ai_comment_moderation_logs add column if not exists training_input jsonb;
alter table ai_post_categorization_logs add column if not exists training_input jsonb;
`
export async function runSchemaV62(pool) { await pool.query(SCHEMA_V62_SQL) }
