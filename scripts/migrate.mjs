import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { getMigrations } from 'better-auth/db/migration';
import { createPool, transaction } from '../server/db.mjs';
import { createAuth } from '../server/auth.mjs';
import { readConfig } from '../server/config.mjs';

export async function migrate(pool, auth) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(8274301)');
    const authMigrations = await getMigrations(auth.options);
    await authMigrations.runMigrations();
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const files = (await readdir(new URL('../server/migrations/', import.meta.url))).filter(f => f.endsWith('.sql')).sort();
    for (const name of files) {
      if ((await client.query('SELECT 1 FROM schema_migrations WHERE name=$1', [name])).rowCount) continue;
      const sql = await readFile(new URL(`../server/migrations/${name}`, import.meta.url), 'utf8');
      await transaction(pool, async db => {
        await db.query(sql);
        await db.query('INSERT INTO schema_migrations(name) VALUES ($1)', [name]);
      });
      console.info(`Migrated: ${name}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(8274301)');
    client.release();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = readConfig();
  const pool = createPool(config.databaseUrl);
  try { await migrate(pool, createAuth(pool, config)); } finally { await pool.end(); }
}
