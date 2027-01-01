export function createMuscoinRepository({ pool }) {
  return {
    async getMuscoinWallet(ownerId) {
      const now = Date.now()
      await pool.query(`insert into muscoin_wallets (owner_id,balance,created_at,updated_at) values ($1,1000,$2,$2) on conflict (owner_id) do nothing`, [ownerId, now])
      const { rows } = await pool.query(`select balance from muscoin_wallets where owner_id=$1`, [ownerId])
      const tx = await pool.query(`select id,amount,balance_after as "balanceAfter",kind,reference_id as "referenceId",created_at as "createdAt" from muscoin_transactions where owner_id=$1 order by created_at desc limit 50`, [ownerId])
      return { balance: Number(rows[0]?.balance || 0), transactions: tx.rows }
    },
    async spendMuscoin(ownerId, amount, kind, referenceId = null) {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const now = Date.now()
        await client.query(`insert into muscoin_wallets (owner_id,balance,created_at,updated_at) values ($1,1000,$2,$2) on conflict (owner_id) do nothing`, [ownerId, now])
        const { rows } = await client.query(`update muscoin_wallets set balance=balance-$2,updated_at=$3 where owner_id=$1 and balance>=$2 returning balance`, [ownerId, amount, now])
        if (!rows[0]) { await client.query('rollback'); return null }
        const balance = Number(rows[0].balance)
        await client.query(`insert into muscoin_transactions (id,owner_id,amount,balance_after,kind,reference_id,created_at) values (gen_random_uuid(),$1,$2,$3,$4,$5,$6)`, [ownerId, -amount, balance, kind, referenceId, now])
        await client.query('commit')
        return { balance }
      } catch (e) { await client.query('rollback').catch(()=>{}); throw e } finally { client.release() }
    },
  }
}
