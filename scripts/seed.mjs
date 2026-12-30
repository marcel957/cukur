import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createPool, transaction } from '../server/db.mjs';
import { readConfig } from '../server/config.mjs';

export async function seed(pool, config) {
  if (config.production) throw new Error('Seed demo tidak boleh dijalankan di produksi.');
  const authConfig = { ...config, secret: config.secret || Buffer.alloc(32, 7).toString('hex'), appUrl: config.appUrl || 'http://localhost:3000' };
  const suffix = 'cukur-demo';
  const users = [
    { name: 'Raka Owner', email: 'owner@cukur.test', password: 'Demo-Owner-2026-Strong!' },
    { name: 'Naya Pelanggan', email: 'pelanggan@cukur.test', password: 'Demo-Customer-2026-Strong!' },
  ];
  const ids = {};
  for (const user of users) {
    let row = (await pool.query('SELECT id FROM "user" WHERE email=$1', [user.email])).rows[0];
    if (!row) {
      const { betterAuth } = await import('better-auth');
      const auth = betterAuth({ database: pool, secret: authConfig.secret, baseURL: authConfig.appUrl, emailAndPassword: { enabled: true } });
      const result = await auth.api.signUpEmail({ body: user });
      if (!result?.user) throw new Error(`Tidak dapat membuat akun demo ${user.email}`);
      row = result.user;
    }
    ids[user.email] = row.id;
  }
  await transaction(pool, async db => {
    let tenant = (await db.query('SELECT id FROM tenants WHERE owner_id=$1', [ids['owner@cukur.test']])).rows[0];
    if (!tenant) tenant = (await db.query("INSERT INTO tenants(owner_id,name,description,phone,trial_ends_at,demo) VALUES ($1,'Northline Barbers','Barbershop pria dengan barber spesialis.','081234567890',now()+interval '14 days',true) RETURNING id", [ids['owner@cukur.test']])).rows[0];
    const tenantId = tenant.id;
    let branch = (await db.query("SELECT id FROM branches WHERE tenant_id=$1 AND name='Northline Downtown'", [tenantId])).rows[0];
    if (!branch) branch = (await db.query("INSERT INTO branches(tenant_id,name,address,city,latitude,longitude,image_url) VALUES ($1,'Northline Downtown','Jl. Jenderal Sudirman No. 123','Pekanbaru',0.5071,101.4478,'') RETURNING id", [tenantId])).rows[0];
    let barber = (await db.query("SELECT id FROM barbers WHERE tenant_id=$1 AND branch_id=$2 AND name='Raka'", [tenantId, branch.id])).rows[0];
    if (!barber) barber = (await db.query("INSERT INTO barbers(tenant_id,branch_id,name,specialty,off_days) VALUES ($1,$2,'Raka','Classic & Taper',$3) RETURNING id", [tenantId, branch.id, [1]])).rows[0];
    for (const service of [{ name: 'Gentleman Cut', price: 75000, duration: 45, description: 'Konsultasi gaya dan potongan presisi.' },
      { name: 'Skin Fade', price: 90000, duration: 60, description: 'Skin fade detail dengan hot towel.' },
      { name: 'Cut & Beard', price: 120000, duration: 75, description: 'Potongan rambut dan perapian janggut.' }]) {
      await db.query('INSERT INTO services(tenant_id,name,description,price,duration) SELECT $1,$2,$3,$4,$5 WHERE NOT EXISTS (SELECT 1 FROM services WHERE tenant_id=$1 AND name=$2)', [tenantId, service.name, service.description, service.price, service.duration]);
    }
    await db.query('INSERT INTO profiles(user_id,phone) VALUES ($1,$2) ON CONFLICT(user_id) DO NOTHING', [ids['pelanggan@cukur.test'], '081299990000']);
    await db.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id) VALUES ($1,$2,$3,$4)', [tenantId, ids['owner@cukur.test'], `seed.${suffix}`, randomUUID()]);
  });
  console.info('Demo non-produksi: owner@cukur.test / Demo-Owner-2026-Strong!; pelanggan@cukur.test / Demo-Customer-2026-Strong!');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = readConfig(); const pool = createPool(config.databaseUrl);
  try { await seed(pool, config); } finally { await pool.end(); }
}
