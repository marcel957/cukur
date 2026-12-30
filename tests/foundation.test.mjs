import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { localDatabase } from '../scripts/local-db.mjs';
import { createPool } from '../server/db.mjs';
import { createAuth } from '../server/auth.mjs';
import { migrate } from '../scripts/migrate.mjs';

test('PostgreSQL asli: migrasi idempotent, sign-up dan session', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cukur-test-foundation-'));
  const { database, url } = await localDatabase({ directory, port: 55433 });
  const pool = createPool(url);
  try {
    const auth = createAuth(pool, { secret: randomBytes(32).toString('hex'), appUrl: 'http://localhost:3000', production: false });
    await migrate(pool, auth);
    await migrate(pool, auth);
    const response = await auth.api.signUpEmail({ body: { name: 'Test Customer', email: `test-${Date.now()}@example.com`, password: randomBytes(24).toString('hex') }, asResponse: true });
    assert.equal(response.status, 200, await response.clone().text());
    assert.ok(response.headers.get('set-cookie')?.includes('HttpOnly'));
    const body = await response.json();
    assert.ok(body.user.id);
    assert.ok((await pool.query('SELECT 1 FROM tenants LIMIT 1')).rows);
  } finally { await pool.end(); await database.stop(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
});
