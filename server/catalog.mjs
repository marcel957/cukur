import { z } from 'zod';
import { one, transaction, requireValue, HttpError } from './db.mjs';
import { branchSchema, serviceSchema, barberSchema, text, lockBranch, expireBookings, localParts } from './booking.mjs';

export const tenantSchema = z.strictObject({ name: text(2), description: text(0, 1000).default(''), phone: text(0, 30).default('') });
export const publicTenantFields = 'id,name,description,phone,demo,trial_ends_at,subscription_ends_at';
export async function ownedTenant(pool, userId) {
  return requireValue(await one(pool, `SELECT ${publicTenantFields}, merchant_id, (merchant_key_encrypted IS NOT NULL) AS gateway_connected FROM tenants WHERE owner_id=$1`, [userId]), 403, 'Buat bisnis untuk mengakses dashboard owner.');
}
export async function writeCatalog(pool, tenant, table, entityId, input, actorId) {
  const definitions = { branches: branchSchema, services: serviceSchema, barbers: barberSchema };
  const schema = definitions[table];
  if (!schema) throw new HttpError(404, 'Jenis data tidak ditemukan.');
  const body = schema.parse(input);
  return transaction(pool, async db => {
    let previous;
    if (entityId) previous = requireValue(await one(db, `SELECT * FROM ${table} WHERE id=$1 AND tenant_id=$2`, [entityId, tenant.id]));
    if (table === 'branches' && entityId) {
      await lockBranch(db, entityId, tenant.id);
      await expireBookings(db, entityId);
      const future = (await db.query("SELECT starts_at,ends_at FROM bookings WHERE branch_id=$1 AND ends_at>now() AND status IN ('requested','awaiting_payment','confirmed')", [entityId])).rows;
      if (future.some(b => {
        const start = localParts(b.starts_at, body.timezone);
        const end = localParts(new Date(b.ends_at.getTime() - 1), body.timezone);
        return !body.active || body.timezone !== previous.timezone || start.minute < body.opens || end.minute >= body.closes || body.closed_days.includes(start.day);
      })) throw new HttpError(409, 'Perubahan jadwal/lokasi nonaktif akan mengganggu booking aktif. Selesaikan booking tersebut dahulu.');
    }
    if (table === 'barbers') {
      if (previous && previous.branch_id !== body.branch_id) {
        const branches = [previous.branch_id, body.branch_id].sort();
        for (const branchId of branches) await lockBranch(db, branchId, tenant.id);
      } else await lockBranch(db, body.branch_id, tenant.id);
      if (previous) {
        await expireBookings(db, previous.branch_id);
        const branch = await one(db, 'SELECT * FROM branches WHERE id=$1', [previous.branch_id]);
        const future = (await db.query("SELECT starts_at FROM bookings WHERE barber_id=$1 AND ends_at>now() AND status IN ('requested','awaiting_payment','confirmed')", [entityId])).rows;
        if (future.some(b => !body.active || body.branch_id !== previous.branch_id || body.off_days.includes(localParts(b.starts_at, branch.timezone).day))) throw new HttpError(409, 'Barber memiliki booking aktif pada jadwal ini.');
      }
    }
    const columns = Object.keys(body);
    const values = Object.values(body);
    let row;
    if (entityId) row = await one(db, `UPDATE ${table} SET ${columns.map((k, i) => `${k}=$${i + 1}`).join(',')} WHERE id=$${values.length + 1} AND tenant_id=$${values.length + 2} RETURNING *`, [...values, entityId, tenant.id]);
    else row = await one(db, `INSERT INTO ${table}(${columns.join(',')},tenant_id) VALUES (${[...values, tenant.id].map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, [...values, tenant.id]);
    await db.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id) VALUES ($1,$2,$3,$4)', [tenant.id, actorId, `${table}.${entityId ? 'updated' : 'created'}`, row.id]);
    return row;
  });
}

export const branchListSql = `SELECT br.*, t.name AS shop_name, t.description, t.demo,
  (SELECT min(s.price) FROM services s WHERE s.tenant_id=t.id AND s.active) AS min_price,
  (SELECT round(avg(r.rating),1) FROM reviews r JOIN bookings b ON b.id=r.booking_id WHERE b.branch_id=br.id) AS rating,
  (SELECT count(*)::int FROM reviews r JOIN bookings b ON b.id=r.booking_id WHERE b.branch_id=br.id) AS review_count,
  (GREATEST(t.trial_ends_at,COALESCE(t.subscription_ends_at,t.trial_ends_at))>now()) AS accepts_bookings
  FROM branches br JOIN tenants t ON t.id=br.tenant_id`;
