import EmbeddedPostgres from 'embedded-postgres';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function localDatabase({ directory = '.local', port = 55432 } = {}) {
  const root = path.resolve(directory);
  await mkdir(root, { recursive: true });
  const passwordFile = path.join(root, 'db-password');
  let password;
  try { password = await readFile(passwordFile, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; password = randomBytes(24).toString('hex'); await writeFile(passwordFile, password, { mode: 0o600 }); }
  const database = new EmbeddedPostgres({
    databaseDir: path.join(root, 'postgres'), port, user: 'cukur', password,
    persistent: true, autoRehydrateSymlinks: true, authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'], onLog: () => {}, onError: (error) => console.error(String(error).trim()),
  });
  try { await readFile(path.join(root, 'postgres', 'PG_VERSION')); } catch (e) { if (e.code !== 'ENOENT') throw e; await database.initialise(); }
  await database.start();
  return { database, url: `postgresql://cukur:${password}@127.0.0.1:${port}/postgres` };
}
