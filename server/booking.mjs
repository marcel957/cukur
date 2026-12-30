import { z } from 'zod';
import { HttpError, one, requireValue, transaction } from './db.mjs';

export const id = z.uuid();
export const text = (min = 1, max = 100) => z.string().trim().min(min).max(max);
export const days = z.array(z.number().int().min(0).max(6)).max(7).transform(v => [...new Set(v)]);
export const branchSchema = z.strictObject({
  name: text(2), address: text(5, 300), city: text(2, 80),
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
  image_url: z.union([z.literal(''), z.url().max(1000).refine(s => s.startsWith('https://'), 'Gunakan URL gambar HTTPS.')]).default(''),
  timezone: z.enum(['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura']).default('Asia/Jakarta'),
  opens: z.number().int().min(0).max(1425).multipleOf(15).default(540),
  closes: z.number().int().min(15).max(1440).multipleOf(15).default(1260),
  closed_days: days.default([]), active: z.boolean().default(true),
}).refine(v => v.closes > v.opens, 'Jam tutup harus sesudah jam buka.');
export const serviceSchema = z.strictObject({
  name: text(2), description: text(0, 500).default(''),
  price: z.number().int().min(1000).max(10000000),
  duration: z.number().int().min(15).max(240).multipleOf(15), active: z.boolean().default(true),
});
export const barberSchema = z.strictObject({
  branch_id: id, name: text(2), specialty: text(0, 200).default(''),
  off_days: days.default([]), active: z.boolean().default(true),
});
export const bookingSchema = z.strictObject({
  branch_id: id, barber_id: id, service_id: id,
  starts_at: z.iso.datetime({ offset: true }), note: text(0, 500).default(''),
});

export function subscriptionActive(tenant) {
  return Math.max(new Date(tenant.trial_ends_at || 0).getTime(), new Date(tenant.subscription_ends_at || 0).getTime()) > Date.now();
}
export async function expireBookings(db, branchId = null) {
  await db.query(`UPDATE bookings SET status='expired' WHERE status IN ('requested','awaiting_payment')
    AND (hold_until <= now() OR starts_at <= now()) AND ($1::uuid IS NULL OR branch_id=$1)`, [branchId]);
}
export async function lockBranch(db, branchId, tenantId = null) {
  return requireValue(await one(db, 'SELECT * FROM branches WHERE id=$1 AND ($2::uuid IS NULL OR tenant_id=$2) FOR UPDATE', [branchId, tenantId]));
}

const offsets = { 'Asia/Jakarta': 7, 'Asia/Makassar': 8, 'Asia/Jayapura': 9 };
export function localParts(instant, timezone) {
  const shifted = new Date(new Date(instant).getTime() + offsets[timezone] * 3600000);
  return { day: shifted.getUTCDay(), minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    date: shifted.toISOString().slice(0, 10), seconds: shifted.getUTCSeconds(), millis: shifted.getUTCMilliseconds() };
}
export function instantAt(date, minutes, timezone) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + (minutes - offsets[timezone] * 60) * 60000);
}
export function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new HttpError(400, 'Tanggal tidak valid.');
  return date;
}

export async function bookingContext(db, body, { locked = false } = {}) {
  const branch = locked ? await lockBranch(db, body.branch_id) : requireValue(await one(db, 'SELECT * FROM branches WHERE id=$1', [body.branch_id]));
  const tenant = requireValue(await one(db, 'SELECT * FROM tenants WHERE id=$1', [branch.tenant_id]));
  if (!branch.active || !subscriptionActive(tenant)) throw new HttpError(409, 'Barbershop sedang tidak menerima booking.');
  const barber = requireValue(await one(db, 'SELECT * FROM barbers WHERE id=$1 AND branch_id=$2 AND tenant_id=$3 AND active', [body.barber_id, branch.id, tenant.id]));
  const service = requireValue(await one(db, 'SELECT * FROM services WHERE id=$1 AND tenant_id=$2 AND active', [body.service_id, tenant.id]));
  return { branch, tenant, barber, service };
}

export function assertSchedule(context, startsAt) {
  const { branch, barber, service } = context;
  const start = new Date(startsAt);
  const local = localParts(start, branch.timezone);
  if (start.getTime() < Date.now() + 5 * 60000 || start.getTime() > Date.now() + 90 * 86400000) throw new HttpError(400, 'Pilih jadwal minimal 5 menit lagi, maksimal 90 hari.');
  if (local.seconds || local.millis || local.minute % 15 || local.minute < branch.opens || local.minute + service.duration > branch.closes || branch.closed_days.includes(local.day) || barber.off_days.includes(local.day)) throw new HttpError(409, 'Jadwal di luar jam kerja barber. Pilih slot lain.');
  return new Date(start.getTime() + service.duration * 60000);
}

export async function availableSlots(pool, body) {
  const { date } = body;
  validDate(date);
  const context = await bookingContext(pool, body);
  const { branch, barber, service } = context;
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (branch.closed_days.includes(weekday) || barber.off_days.includes(weekday)) return [];
  const bookings = (await pool.query(`SELECT starts_at,ends_at FROM bookings WHERE barber_id=$1
    AND status IN ('requested','awaiting_payment','confirmed','completed')
    AND (hold_until IS NULL OR hold_until > now() OR status IN ('confirmed','completed'))
    AND starts_at < $3 AND ends_at > $2`, [barber.id, instantAt(date, 0, branch.timezone), instantAt(date, 1440, branch.timezone)])).rows;
  const slots = [];
  for (let minute = branch.opens; minute + service.duration <= branch.closes; minute += 15) {
    const start = instantAt(date, minute, branch.timezone);
    const end = new Date(start.getTime() + service.duration * 60000);
    if (start.getTime() < Date.now() + 5 * 60000 || start.getTime() > Date.now() + 90 * 86400000) continue;
    if (bookings.some(b => start < b.ends_at && end > b.starts_at)) continue;
    slots.push({ starts_at: start.toISOString(), label: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}` });
  }
  return slots;
}

export async function createBooking(pool, customerId, input) {
  const body = bookingSchema.parse(input);
  return transaction(pool, async db => {
    const context = await bookingContext(db, body, { locked: true });
    await expireBookings(db, context.branch.id);
    const ends = assertSchedule(context, body.starts_at);
    const count = await one(db, "SELECT count(*)::int AS n FROM bookings WHERE customer_id=$1 AND status IN ('requested','awaiting_payment')", [customerId]);
    if (count.n >= 5) throw new HttpError(409, 'Selesaikan booking yang menunggu sebelum membuat booking baru.');
    return one(db, `INSERT INTO bookings (tenant_id,branch_id,barber_id,service_id,customer_id,starts_at,ends_at,service_name,amount,note,hold_until)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '30 minutes') RETURNING *`,
    [context.tenant.id, body.branch_id, body.barber_id, body.service_id, customerId, body.starts_at, ends, context.service.name, context.service.price, body.note]);
  });
}

export const bookingSelect = `SELECT b.*, t.name AS shop_name, br.name AS branch_name, br.address, br.city, br.timezone, br.latitude, br.longitude,
  ba.name AS barber_name, u.name AS customer_name, EXISTS(SELECT 1 FROM reviews r WHERE r.booking_id=b.id) AS reviewed
  FROM bookings b JOIN tenants t ON t.id=b.tenant_id JOIN branches br ON br.id=b.branch_id
  JOIN barbers ba ON ba.id=b.barber_id JOIN "user" u ON u.id=b.customer_id`;

export async function changeBooking(pool, userId, bookingId, input, ownerTenant = null) {
  const body = z.strictObject({ action: z.enum(['accept','cancel','complete','reschedule']), starts_at: z.iso.datetime({ offset: true }).optional() }).parse(input);
  const initial = requireValue(await one(pool, 'SELECT * FROM bookings WHERE id=$1 AND (customer_id=$2 OR tenant_id=$3)', [bookingId, userId, ownerTenant?.id || null]));
  return transaction(pool, async db => {
    await lockBranch(db, initial.branch_id);
    await expireBookings(db, initial.branch_id);
    const booking = requireValue(await one(db, 'SELECT * FROM bookings WHERE id=$1 FOR UPDATE', [bookingId]));
    const owner = ownerTenant?.id === booking.tenant_id;
    if (body.action !== 'cancel' && !owner) throw new HttpError(403, 'Aksi ini hanya untuk owner.');
    const activePayment = await one(db, "SELECT id FROM payments WHERE booking_id=$1 AND status IN ('creating','pending','paid') LIMIT 1", [bookingId]);
    if (body.action === 'accept') {
      if (booking.status !== 'requested') throw new HttpError(409, 'Booking sudah berubah. Muat ulang.');
        if (new Date(booking.starts_at) <= new Date(Date.now() + 15 * 60000)) throw new HttpError(409, 'Booking terlalu dekat untuk pembayaran online. Pilih slot minimal 15 menit lagi.');
        await db.query("UPDATE bookings SET status='awaiting_payment',hold_until=now()+interval '15 minutes' WHERE id=$1", [bookingId]);
    } else if (body.action === 'complete') {
      if (booking.status !== 'confirmed' || booking.payment_status !== 'paid' || new Date(booking.ends_at) > new Date()) throw new HttpError(409, 'Booking harus sudah dibayar dan waktunya selesai.');
      await db.query("UPDATE bookings SET status='completed' WHERE id=$1", [bookingId]);
    } else {
      if (activePayment || booking.payment_status !== 'unpaid') throw new HttpError(409, 'Transaksi sudah dibuat. Rekonsiliasi pembayaran/refund melalui Midtrans terlebih dahulu.');
      if (!['requested', 'awaiting_payment'].includes(booking.status)) throw new HttpError(409, 'Booking ini tidak dapat diubah.');
      if (body.action === 'cancel') await db.query("UPDATE bookings SET status='cancelled',hold_until=NULL WHERE id=$1", [bookingId]);
      else {
        if (!body.starts_at) throw new HttpError(400, 'Jadwal baru wajib diisi.');
        const context = await bookingContext(db, booking);
        // Existing duration and price are a contract, not the current service price.
        context.service.duration = (booking.ends_at - booking.starts_at) / 60000;
        const ends = assertSchedule(context, body.starts_at);
        await db.query("UPDATE bookings SET starts_at=$2,ends_at=$3,status='requested',hold_until=LEAST(now()+interval '30 minutes',$2::timestamptz) WHERE id=$1", [bookingId, body.starts_at, ends]);
      }
    }
    await db.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id) VALUES ($1,$2,$3,$4)', [booking.tenant_id, userId, `booking.${body.action}`, bookingId]);
    return one(db, `${bookingSelect} WHERE b.id=$1`, [bookingId]);
  });
}
