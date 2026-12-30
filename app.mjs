import { readConfig } from './server/config.mjs';
import { createPool } from './server/db.mjs';
import { createAuth } from './server/auth.mjs';
import { createApp } from './server/app.mjs';

// Vercel reuses warm function instances. Keep the pool bounded because every
// serverless instance has its own connections to Supabase.
const config = readConfig();
const pool = createPool(config.databaseUrl, { max: 5, idleTimeoutMillis: 10000 });
await pool.query('SELECT 1 FROM schema_migrations LIMIT 1');
const auth = createAuth(pool, config);

export default createApp({ pool, auth, config });
