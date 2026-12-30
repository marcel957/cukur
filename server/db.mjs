import pg from 'pg';

export function createPool(connectionString, options = {}) {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000, ...options });
  pool.on('error', () => console.error('database_pool_error'));
  return pool;
}

export async function transaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    const value = await action(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function one(db, sql, values = []) {
  return (await db.query(sql, values)).rows[0];
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function requireValue(value, status = 404, message = 'Data tidak ditemukan.') {
  if (!value) throw new HttpError(status, message);
  return value;
}
