import { readConfig } from './config.mjs';
import { createPool } from './db.mjs';
import { createAuth } from './auth.mjs';
import { createApp } from './app.mjs';
import { expireBookings } from './booking.mjs';

const config = readConfig();
const pool = createPool(config.databaseUrl);
const auth = createAuth(pool, config);
await pool.query('SELECT 1 FROM schema_migrations LIMIT 1');
const app = createApp({ pool, auth, config });
const server = app.listen(config.port, () => console.info(`Cukur: ${config.appUrl}`));
const expiration = setInterval(() => expireBookings(pool).catch(() => console.error('booking_expiration_failed')), 30000);
expiration.unref();
async function stop() {
  clearInterval(expiration);
  server.close(async () => { await pool.end(); process.exit(0); });
  setTimeout(() => process.exit(1), 12000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
