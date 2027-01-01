export const SCHEMA_V63_SQL = `
create table if not exists muscoin_wallets (
  owner_id uuid primary key,
  balance bigint not null default 1000 check (balance >= 0),
  created_at bigint not null,
  updated_at bigint not null
);
create table if not exists muscoin_transactions (
  id uuid primary key,
  owner_id uuid not null,
  amount bigint not null,
  balance_after bigint not null,
  kind text not null,
  reference_id text,
  created_at bigint not null
);
create index if not exists muscoin_transactions_owner_idx on muscoin_transactions (owner_id, created_at desc);
`
export async function runSchemaV63(pool) { await pool.query(SCHEMA_V63_SQL) }
