import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { one, requireValue, HttpError, transaction } from './db.mjs';
import { id, text, createBooking, availableSlots, bookingSelect, changeBooking, expireBookings } from './booking.mjs';
import { tenantSchema, publicTenantFields, ownedTenant, writeCatalog, branchListSql } from './catalog.mjs';
import { createPayments, merchantSchema, seal, publicPayment } from './payments.mjs';

export function createApp({ pool, auth, config, gatewayFetch }) {
  const app = express();
  const payments = createPayments(pool, config, gatewayFetch);
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.use(helmet({ contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
    imgSrc: ["'self'", 'https:', 'data:'], fontSrc: ["'self'"], connectSrc: ["'self'", ...(!config.production ? ['ws://localhost:*', 'ws://127.0.0.1:*'] : [])],
    objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: config.production ? [] : null,
  } }, strictTransportSecurity: config.production }));
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.all('/api/auth/*splat', toNodeHandler(auth));
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', rateLimit({ windowMs: 60000, limit: 240, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Terlalu banyak permintaan. Coba lagi sebentar.' } }));
  app.use('/api', (req, _res, next) => {
    if (['GET','HEAD','OPTIONS'].includes(req.method) || req.path === '/webhooks/midtrans') return next();
    const allowed = [config.appUrl, ...(!config.production ? [config.devOrigin || 'http://localhost:5173', 'http://127.0.0.1:5173'] : [])];
    if (!allowed.includes(req.get('origin'))) return next(new HttpError(403, 'Origin permintaan tidak diizinkan.'));
    next();
  });
  app.get('/api/health', async (_req, res) => { await pool.query('SELECT 1'); res.json({ status: 'ok' }); });
  app.get('/api/config', (_req, res) => res.json({ monthly_price: config.monthlyPrice, trial_days: config.trialDays, payment_mode: config.midtransProduction ? 'live' : 'sandbox', production: config.production, email_ready: !!config.resendKey }));
  app.post('/api/webhooks/midtrans', async (req, res) => {
    const paymentId = id.parse(req.body.order_id);
    await payments.reconcile(paymentId, req.body);
    res.json({ received: true });
  });
  app.get('/api/branches', async (req, res) => {
    const query = z.string().max(100).parse(req.query.q || '');
    const offset = Math.max(0, Number(req.query.page || 0)) * 24;
    if (!Number.isSafeInteger(offset) || offset > 100000) throw new HttpError(400, 'Halaman tidak valid.');
    const result = await pool.query(`${branchListSql} WHERE br.active AND (br.name ILIKE $1 OR br.city ILIKE $1 OR t.name ILIKE $1)
      ORDER BY t.demo,br.name,br.id LIMIT 25 OFFSET $2`, [`%${query}%`, offset]);
    res.json({ items: result.rows.slice(0, 24), has_more: result.rows.length > 24 });
  });
  app.get('/api/branches/:id', async (req, res) => {
    const branchId = id.parse(req.params.id);
    const branch = requireValue(await one(pool, `${branchListSql} WHERE br.id=$1 AND br.active`, [branchId]));
    const [services, barbers, reviews] = await Promise.all([
      pool.query('SELECT * FROM services WHERE tenant_id=$1 AND active ORDER BY price,name', [branch.tenant_id]),
      pool.query('SELECT * FROM barbers WHERE branch_id=$1 AND active ORDER BY name', [branchId]),
      pool.query(`SELECT r.id,r.rating,r.comment,r.reply,r.created_at,u.name AS customer_name FROM reviews r JOIN bookings b ON b.id=r.booking_id
        JOIN "user" u ON u.id=r.customer_id WHERE b.branch_id=$1 ORDER BY r.created_at DESC LIMIT 30`, [branchId]),
    ]);
    res.json({ branch, services: services.rows, barbers: barbers.rows, reviews: reviews.rows });
  });
  app.get('/api/slots', async (req, res) => {
    const query = z.object({ branch_id: id, barber_id: id, service_id: id, date: z.string().length(10) }).parse(req.query);
    res.json(await availableSlots(pool, query));
  });

  app.use('/api', async (req, _res, next) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw new HttpError(401, 'Masuk dahulu untuk melanjutkan.');
    // Verifikasi email hanya diwajibkan bila pengiriman email (Resend) benar-benar siap.
    // Tanpa email terkonfigurasi, pendaftaran tetap bisa dipakai (email_ready: false).
    if (config.production && config.resendKey && !session.user.emailVerified) throw new HttpError(403, 'Verifikasi email dahulu.');
    req.user = session.user; req.session = session.session; next();
  });
  app.get('/api/me', async (req, res) => {
    const [tenant, profile] = await Promise.all([
      one(pool, `SELECT ${publicTenantFields},merchant_id,(merchant_key_encrypted IS NOT NULL) AS gateway_connected FROM tenants WHERE owner_id=$1`, [req.user.id]),
      one(pool, 'SELECT phone FROM profiles WHERE user_id=$1', [req.user.id]),
    ]);
    res.json({ user: req.user, tenant: tenant || null, phone: profile?.phone || '' });
  });
  app.patch('/api/profile', async (req, res) => {
    const body = z.strictObject({ name: text(2), phone: text(0, 30) }).parse(req.body);
    await transaction(pool, async db => {
      await db.query('UPDATE "user" SET name=$2,"updatedAt"=now() WHERE id=$1', [req.user.id, body.name]);
      await db.query('INSERT INTO profiles(user_id,phone) VALUES ($1,$2) ON CONFLICT(user_id) DO UPDATE SET phone=$2', [req.user.id, body.phone]);
    });
    res.json({ saved: true });
  });
  app.post('/api/tenants', async (req, res) => {
    const body = tenantSchema.parse(req.body);
    const tenant = await one(pool, `INSERT INTO tenants(owner_id,name,description,phone,trial_ends_at) VALUES ($1,$2,$3,$4,now()+$5*interval '1 day') RETURNING ${publicTenantFields}`,
      [req.user.id, body.name, body.description, body.phone, config.trialDays]);
    res.status(201).json(tenant);
  });
  app.post('/api/bookings', async (req, res) => res.status(201).json(await createBooking(pool, req.user.id, req.body)));
  app.get('/api/bookings', async (req, res) => {
    const page = pageNumber(req.query.page);
    const items = (await pool.query(`${bookingSelect} WHERE b.customer_id=$1 ORDER BY b.created_at DESC LIMIT 21 OFFSET $2`, [req.user.id, page * 20])).rows;
    res.json({ items: items.slice(0, 20), has_more: items.length > 20 });
  });
  app.patch('/api/bookings/:id', async (req, res) => res.json(await changeBooking(pool, req.user.id, id.parse(req.params.id), req.body)));
  app.post('/api/bookings/:id/checkout', async (req, res) => res.json(await payments.checkout(req.user, 'booking', id.parse(req.params.id))));
  app.get('/api/bookings/:id/payments', async (req, res) => {
    const bookingId = id.parse(req.params.id);
    requireValue(await one(pool, 'SELECT id FROM bookings WHERE id=$1 AND customer_id=$2', [bookingId, req.user.id]));
    res.json((await pool.query('SELECT * FROM payments WHERE booking_id=$1 ORDER BY created_at DESC', [bookingId])).rows.map(publicPayment));
  });
  app.post('/api/payments/:id/sync', async (req, res) => {
    const paymentId = id.parse(req.params.id);
    requireValue(await one(pool, `SELECT p.id FROM payments p JOIN tenants t ON t.id=p.tenant_id WHERE p.id=$1 AND (p.payer_id=$2 OR t.owner_id=$2)`, [paymentId, req.user.id]));
    res.json(await payments.reconcile(paymentId));
  });
  app.post('/api/reviews', async (req, res) => {
    const body = z.strictObject({ booking_id: id, rating: z.number().int().min(1).max(5), comment: text(3, 1000) }).parse(req.body);
    const booking = requireValue(await one(pool, "SELECT * FROM bookings WHERE id=$1 AND customer_id=$2 AND status='completed' AND payment_status='paid'", [body.booking_id, req.user.id]), 409, 'Ulasan hanya untuk booking Anda yang selesai dan dibayar.');
    res.status(201).json(await one(pool, 'INSERT INTO reviews(booking_id,tenant_id,customer_id,rating,comment) VALUES ($1,$2,$3,$4,$5) RETURNING *', [booking.id, booking.tenant_id, req.user.id, body.rating, body.comment]));
  });
  app.get('/api/messages', async (req, res) => {
    res.json((await pool.query(`SELECT DISTINCT ON (m.tenant_id) m.tenant_id,t.name AS shop_name,m.body,m.created_at FROM messages m
      JOIN tenants t ON t.id=m.tenant_id WHERE m.customer_id=$1 ORDER BY m.tenant_id,m.created_at DESC`, [req.user.id])).rows);
  });
  app.get('/api/messages/:tenant', async (req, res) => {
    const tenantId = id.parse(req.params.tenant);
    const tenant = requireValue(await one(pool, 'SELECT id,name FROM tenants WHERE id=$1', [tenantId]));
    const before = req.query.before ? z.iso.datetime({ offset: true }).parse(req.query.before) : new Date().toISOString();
    const messages = (await pool.query('SELECT id,sender_id,body,created_at FROM messages WHERE tenant_id=$1 AND customer_id=$2 AND created_at<$3 ORDER BY created_at DESC LIMIT 101', [tenantId, req.user.id, before])).rows;
    res.json({ tenant, items: messages.slice(0, 100).reverse(), has_more: messages.length > 100 });
  });
  app.post('/api/messages/:tenant', async (req, res) => {
    const tenantId = id.parse(req.params.tenant);
    const body = z.strictObject({ body: text(1, 2000) }).parse(req.body);
    requireValue(await one(pool, 'SELECT id FROM tenants WHERE id=$1', [tenantId]));
    res.status(201).json(await one(pool, 'INSERT INTO messages(tenant_id,customer_id,sender_id,body) VALUES ($1,$2,$2,$3) RETURNING id,sender_id,body,created_at', [tenantId, req.user.id, body.body]));
  });

  app.use('/api/owner', async (req, _res, next) => { req.tenant = await ownedTenant(pool, req.user.id); next(); });
  app.get('/api/owner/data', async (req, res) => {
    const tenantId = req.tenant.id;
    const [branches, services, barbers, stats, reviews] = await Promise.all([
      pool.query('SELECT * FROM branches WHERE tenant_id=$1 ORDER BY name', [tenantId]),
      pool.query('SELECT * FROM services WHERE tenant_id=$1 ORDER BY name', [tenantId]),
      pool.query('SELECT * FROM barbers WHERE tenant_id=$1 ORDER BY name', [tenantId]),
      one(pool, `SELECT count(*)::int AS total_bookings,count(*) FILTER(WHERE status='requested')::int AS requests,
        count(*) FILTER(WHERE starts_at::date=current_date)::int AS today_bookings,
        COALESCE(sum(amount) FILTER(WHERE payment_status='paid'),0)::text AS revenue,
        count(DISTINCT customer_id)::int AS customers FROM bookings WHERE tenant_id=$1`, [tenantId]),
      pool.query(`SELECT r.*,u.name AS customer_name FROM reviews r JOIN "user" u ON u.id=r.customer_id WHERE r.tenant_id=$1 ORDER BY r.created_at DESC LIMIT 100`, [tenantId]),
    ]);
    res.json({ tenant: req.tenant, branches: branches.rows, services: services.rows, barbers: barbers.rows, stats, reviews: reviews.rows });
  });
  app.patch('/api/owner/tenant', async (req, res) => {
    const body = tenantSchema.parse(req.body);
    res.json(await one(pool, `UPDATE tenants SET name=$2,description=$3,phone=$4 WHERE id=$1 RETURNING ${publicTenantFields}`, [req.tenant.id, body.name, body.description, body.phone]));
  });
  for (const table of ['branches','services','barbers']) {
    app.post(`/api/owner/${table}`, async (req, res) => res.status(201).json(await writeCatalog(pool, req.tenant, table, null, req.body, req.user.id)));
    app.put(`/api/owner/${table}/:id`, async (req, res) => res.json(await writeCatalog(pool, req.tenant, table, id.parse(req.params.id), req.body, req.user.id)));
  }
  app.get('/api/owner/bookings', async (req, res) => {
    const page = pageNumber(req.query.page);
    const status = z.enum(['all','requested','awaiting_payment','confirmed','completed','cancelled','expired','payment_review']).parse(req.query.status || 'all');
    const items = (await pool.query(`${bookingSelect} WHERE b.tenant_id=$1 AND ($2='all' OR b.status=$2) ORDER BY b.created_at DESC LIMIT 21 OFFSET $3`, [req.tenant.id, status, page * 20])).rows;
    res.json({ items: items.slice(0, 20), has_more: items.length > 20 });
  });
  app.patch('/api/owner/bookings/:id', async (req, res) => res.json(await changeBooking(pool, req.user.id, id.parse(req.params.id), req.body, req.tenant)));
  app.get('/api/owner/payments', async (req, res) => {
    const page = pageNumber(req.query.page);
    const rows = (await pool.query('SELECT * FROM payments WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 21 OFFSET $2', [req.tenant.id, page * 20])).rows;
    res.json({ items: rows.slice(0, 20).map(publicPayment), has_more: rows.length > 20 });
  });
  app.get('/api/owner/customers', async (req, res) => {
    const page = pageNumber(req.query.page);
    const rows = (await pool.query(`SELECT u.id,u.name,count(*)::int AS visits, max(b.starts_at) AS last_visit,
      COALESCE(sum(b.amount) FILTER (WHERE b.payment_status='paid'),0)::text AS spent FROM bookings b
      JOIN "user" u ON u.id=b.customer_id WHERE b.tenant_id=$1 GROUP BY u.id,u.name ORDER BY max(b.created_at) DESC LIMIT 21 OFFSET $2`, [req.tenant.id, page * 20])).rows;
    res.json({ items: rows.slice(0, 20), has_more: rows.length > 20 });
  });
  app.get('/api/owner/messages', async (req, res) => {
    const page = pageNumber(req.query.page);
    const items = (await pool.query(`SELECT DISTINCT ON (m.customer_id) m.customer_id,u.name AS customer_name,m.body,m.created_at FROM messages m
      JOIN "user" u ON u.id=m.customer_id WHERE m.tenant_id=$1 ORDER BY m.customer_id,m.created_at DESC LIMIT 21 OFFSET $2`, [req.tenant.id, page * 20])).rows;
    res.json({ items: items.slice(0, 20), has_more: items.length > 20 });
  });
  app.get('/api/owner/messages/:customer', async (req, res) => {
    const customerId = text(1, 128).parse(req.params.customer);
    const before = req.query.before ? z.iso.datetime({ offset: true }).parse(req.query.before) : new Date().toISOString();
    const items = (await pool.query('SELECT id,sender_id,body,created_at FROM messages WHERE tenant_id=$1 AND customer_id=$2 AND created_at<$3 ORDER BY created_at DESC LIMIT 101', [req.tenant.id, customerId, before])).rows;
    res.json({ items: items.slice(0, 100).reverse(), has_more: items.length > 100 });
  });
  app.post('/api/owner/messages/:customer', async (req, res) => {
    const customerId = text(1, 128).parse(req.params.customer);
    const body = z.strictObject({ body: text(1, 2000) }).parse(req.body);
    requireValue(await one(pool, 'SELECT id FROM messages WHERE tenant_id=$1 AND customer_id=$2 LIMIT 1', [req.tenant.id, customerId]));
    res.status(201).json(await one(pool, 'INSERT INTO messages(tenant_id,customer_id,sender_id,body) VALUES ($1,$2,$3,$4) RETURNING id,sender_id,body,created_at', [req.tenant.id, customerId, req.user.id, body.body]));
  });
  app.patch('/api/owner/reviews/:id', async (req, res) => {
    const body = z.strictObject({ reply: text(0, 1000) }).parse(req.body);
    res.json(requireValue(await one(pool, 'UPDATE reviews SET reply=$3 WHERE id=$1 AND tenant_id=$2 RETURNING *', [id.parse(req.params.id), req.tenant.id, body.reply])));
  });
  app.post('/api/owner/gateway', async (req, res) => {
    const body = merchantSchema.parse(req.body);
    const verification = await auth.api.verifyPassword({ body: { password: body.current_password }, headers: fromNodeHeaders(req.headers) });
    if (!verification?.status) throw new HttpError(403, 'Password tidak cocok.');
    if (config.midtransProduction === body.server_key.startsWith('SB-')) throw new HttpError(400, 'Kunci merchant tidak cocok dengan mode sandbox/live platform.');
    await pool.query('UPDATE tenants SET merchant_id=$2,merchant_key_encrypted=$3 WHERE id=$1', [req.tenant.id, body.merchant_id, seal(body.server_key, config.encryptionKey)]);
    await pool.query('INSERT INTO audit_events(tenant_id,actor_id,action) VALUES ($1,$2,$3)', [req.tenant.id, req.user.id, 'gateway.updated']);
    res.json({ saved: true });
  });
  app.post('/api/owner/subscription/checkout', async (req, res) => res.json(await payments.checkout(req.user, 'subscription')));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Endpoint tidak ditemukan.')));
  const dist = path.resolve('dist');
  if (existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: config.production ? '1h' : 0 }));
    app.get('/{*splat}', (_req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(dist, 'index.html')); });
  }
  app.use((error, _req, res, _next) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Isian tidak valid. Periksa kembali data.', fields: error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) });
    if (error.code === '23P01') return res.status(409).json({ error: 'Slot baru saja diambil pelanggan lain. Pilih waktu berbeda.' });
    if (error.code === '23505') return res.status(409).json({ error: 'Data ini sudah ada. Muat ulang sebelum mencoba lagi.' });
    if (error.code === '23503') return res.status(409).json({ error: 'Data terkait tidak cocok atau masih digunakan.' });
    if (['55P03','40P01'].includes(error.code)) return res.status(409).json({ error: 'Data sedang diperbarui. Silakan coba lagi.' });
    const status = error.status || error.statusCode || 500;
    if (status >= 500) console.error('request_failed', { type: error.name, code: error.code || 'internal' });
    res.status(typeof status === 'number' ? status : 500).json({ error: error instanceof HttpError ? error.message : status < 500 ? 'Permintaan tidak valid.' : 'Terjadi gangguan server. Coba lagi sebentar.' });
  });
  return app;
}
function pageNumber(value = 0) {
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page < 0 || page > 5000) throw new HttpError(400, 'Halaman tidak valid.');
  return page;
}
