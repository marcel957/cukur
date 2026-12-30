import { readConfig } from '../server/config.mjs';
import { localDatabase } from './local-db.mjs';
import { createPool } from '../server/db.mjs';
import { createAuth } from '../server/auth.mjs';
import { createApp } from '../server/app.mjs';
import { migrate } from './migrate.mjs';
import { seed } from './seed.mjs';
import { spawn } from 'node:child_process';

const local = await localDatabase({ directory: process.env.CUKUR_LOCAL_DB_DIR || '.local', port: Number(process.env.CUKUR_LOCAL_DB_PORT || 55432) });
const override = readConfig({ ...process.env, DATABASE_URL: local.url, BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || 'dev-only-' + Buffer.alloc(32).toString('hex'), CREDENTIAL_ENCRYPTION_KEY: process.env.CREDENTIAL_ENCRYPTION_KEY || Buffer.alloc(32, 3).toString('hex') });
const config = { ...override, databaseUrl: local.url, appUrl: `http://localhost:${override.port}`, devOrigin: `http://localhost:${process.env.CUKUR_VITE_PORT || 5173}`, production: false, midtransProduction: false };
const pool = createPool(config.databaseUrl);
const auth = createAuth(pool, config);
await migrate(pool, auth);
if (process.env.SEED_DEMO === 'true') await seed(pool, config);
const app = createApp({ pool, auth, config });
const backend = app.listen(config.port, '127.0.0.1', () => console.info(`Cukur: ${config.appUrl} — database persisten di .local/`));
const frontend = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', process.env.CUKUR_VITE_PORT || '5173', '--strictPort', ...(process.env.CUKUR_VITE_PORT ? ['--bypass-lock'] : [])], { stdio: 'inherit' });
async function stop() {
  frontend.kill(); backend.close(async () => { await pool.end(); await local.database.stop(); process.exit(0); });
  setTimeout(() => process.exit(1), 12000).unref();
}
process.on('SIGINT', stop); process.on('SIGTERM', stop);
frontend.on('exit', code => { if (code && !frontend.killed) { console.error(`Vite berhenti (${code}).`); stop(); } });
