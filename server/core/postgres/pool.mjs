import pg from 'pg'

export function createPostgresPool(connectionString) {
  return new pg.Pool({
    connectionString,
    max: 3,
    ssl: { rejectUnauthorized: false },
  })
}

// One explicit transaction boundary: every query inside work(client) runs on
// the same connection. Commit only after work resolves; rollback on any
// failure; always release the client back to the pool.
export async function withTransaction(pool, work) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (err) {
    try {
      await client.query('rollback')
    } catch {
      // Preserve the original failure; releasing below drops the session if
      // rollback itself could not complete.
    }
    throw err
  } finally {
    client.release()
  }
}
