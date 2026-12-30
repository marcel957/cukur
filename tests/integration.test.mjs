import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { localDatabase } from '../scripts/local-db.mjs';
import { createPool, one } from '../server/db.mjs';
import { createAuth } from '../server/auth.mjs';
import { createApp } from '../server/app.mjs';
import { migrate } from '../scripts/migrate.mjs';
import { seal, unseal } from '../server/payments.mjs';

test('API end-to-end dengan PostgreSQL asli; Midtrans HTTP test double', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cukur-test-api-'));
  const { database, url } = await localDatabase({ directory, port: 55434 });
  const pool = createPool(url);
  const config = { secret: randomBytes(32).toString('hex'), encryptionKey: randomBytes(32).toString('hex'), databaseUrl: url,
    appUrl: 'http://localhost:3000', production: false, midtransProduction: false, trialDays: 14,
    monthlyPrice: 149000, platformServerKey: 'SB-test-platform-only-not-live', platformMerchantId: 'PLATFORM_TEST' };
  const gatewayOrders = new Map();
  const auth = createAuth(pool, config);
  await migrate(pool, auth);
  const app = createApp({ pool, auth, config, gatewayFetch: async (url, opts) => {
    const key = Buffer.from(opts.headers.Authorization.slice(6), 'base64').toString().slice(0, -1);
    if (opts.method === 'POST') {
      const data = JSON.parse(opts.body);
      const payment = await one(pool, 'SELECT * FROM payments WHERE id=$1', [data.transaction_details.order_id]);
      assert.equal(key, unseal(payment.credential_encrypted, config.encryptionKey));
      assert.equal(data.transaction_details.gross_amount, payment.amount);
      gatewayOrders.set(payment.id, { order_id: payment.id, gross_amount: `${payment.amount}.00`, merchant_id: payment.merchant_id,
        transaction_status: 'pending', status_code: '201', fraud_status: 'accept' });
      return Response.json({ token: 'test-double-token', redirect_url: `https://app.sandbox.midtrans.com/snap/v4/redirection/${payment.id}` });
    }
    const paymentId = url.split('/').at(-2);
    return Response.json(gatewayOrders.get(paymentId) || { status_code: '404' });
  } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(method, path, body, cookie = '', origin = config.appUrl) {
    const response = await fetch(`${base}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    return { status: response.status, data, cookie: response.headers.getSetCookie().map(v => v.split(';')[0]).join('; ') };
  }
  async function account(label) {
    const password = randomBytes(20).toString('hex');
    const response = await request('POST', '/auth/sign-up/email', { name: label, email: `${label.replaceAll(' ', '')}-${randomBytes(5).toString('hex')}@example.com`, password });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return { ...response.data.user, password, cookie: response.cookie };
  }
  let owner, other, customer, customer2, tenant, tenant2, branch, service, barber, booking, payment;
  const merchantKey = 'SB-test-owner-only-not-live';
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  try {
    await t.test('akun nyata, CSRF, dan privilege boundary', async () => {
      owner = await account('Owner'); other = await account('Other Owner'); customer = await account('Customer'); customer2 = await account('Customer Two');
      assert.equal((await request('GET', '/owner/data')).status, 401);
      assert.equal((await request('GET', '/owner/data', undefined, customer.cookie)).status, 403);
      assert.equal((await request('GET', '/owner/messages', undefined, customer.cookie)).status, 403);
      assert.equal((await request('POST', '/tenants', { name: 'Evil' }, customer.cookie, 'https://evil.example')).status, 403);
      tenant = (await request('POST', '/tenants', { name: 'Test Barber', description: '', phone: '' }, owner.cookie)).data;
      tenant2 = (await request('POST', '/tenants', { name: 'Other Barber' }, other.cookie)).data;
      assert.ok(tenant.id); assert.ok(tenant2.id);
      assert.equal((await request('POST', '/tenants', { name: 'Again' }, owner.cookie)).status, 409);
    });
    await t.test('CRUD katalog, owner isolation, validation', async () => {
      branch = (await request('POST', '/owner/branches', { name: 'Cabang Test', city: 'Pekanbaru', address: 'Jalan Contoh 10', opens: 540, closes: 1260 }, owner.cookie)).data;
      service = (await request('POST', '/owner/services', { name: 'Haircut', price: 50000, duration: 45 }, owner.cookie)).data;
      barber = (await request('POST', '/owner/barbers', { name: 'Ardi', branch_id: branch.id, specialty: 'Fade' }, owner.cookie)).data;
      assert.ok(barber.id, JSON.stringify(barber));
      assert.equal((await request('POST', '/owner/barbers', { name: 'Steal', branch_id: branch.id }, other.cookie)).status, 404);
      assert.equal((await request('PUT', `/owner/services/${service.id}`, { name: 'Evil', price: 1000, duration: 15 }, other.cookie)).status, 404);
      assert.equal((await request('POST', '/owner/services', { name: 'Bad', price: -1, duration: 15 }, owner.cookie)).status, 400);
      const foreignService = (await request('POST', '/owner/services', { name: 'Other', price: 10000, duration: 30 }, other.cookie)).data;
      assert.equal((await request('GET', `/slots?branch_id=${branch.id}&barber_id=${barber.id}&service_id=${foreignService.id}&date=${tomorrow}`)).status, 404);
    });
    await t.test('booking konkuren: hanya satu berhasil, snapshot harga tetap', async () => {
      const slots = await request('GET', `/slots?branch_id=${branch.id}&barber_id=${barber.id}&service_id=${service.id}&date=${tomorrow}`);
      assert.equal(slots.status, 200, JSON.stringify(slots.data)); assert.ok(slots.data.length);
      const body = { branch_id: branch.id, barber_id: barber.id, service_id: service.id, starts_at: slots.data[0].starts_at };
      const requests = await Promise.all([request('POST', '/bookings', body, customer.cookie), request('POST', '/bookings', body, customer2.cookie)]);
      assert.deepEqual(requests.map(r => r.status).sort(), [201, 409]);
      const winner = requests.findIndex(r => r.status === 201);
      if (winner === 1) [customer, customer2] = [customer2, customer];
      booking = requests[winner].data;
      await request('PUT', `/owner/services/${service.id}`, { name: 'New Price', price: 75000, duration: 60 }, owner.cookie);
      assert.equal((await one(pool, 'SELECT amount FROM bookings WHERE id=$1', [booking.id])).amount, 50000);
      assert.equal((await request('PUT', `/owner/branches/${branch.id}`, { name: 'Closed', city: 'Pekanbaru', address: 'Jalan Contoh 10', active: false }, owner.cookie)).status, 409);
      assert.equal((await request('PATCH', `/owner/bookings/${booking.id}`, { action: 'accept' }, other.cookie)).status, 404);
      assert.equal((await request('PATCH', `/bookings/${booking.id}`, { action: 'cancel' }, customer2.cookie)).status, 404);
      assert.equal((await request('POST', `/bookings/${booking.id}/checkout`, {}, customer.cookie)).status, 409);
    });
    await t.test('merchant encrypted, password reauth, accepted checkout nominal server', async () => {
      let result = await request('POST', '/owner/gateway', { merchant_id: 'OWNER_TEST', server_key: merchantKey, current_password: 'wrong-password' }, owner.cookie);
      assert.notEqual(result.status, 200);
      result = await request('POST', '/owner/gateway', { merchant_id: 'OWNER_TEST', server_key: merchantKey, current_password: owner.password }, owner.cookie);
      assert.equal(result.status, 200, JSON.stringify(result.data));
      const stored = await one(pool, 'SELECT merchant_key_encrypted FROM tenants WHERE id=$1', [tenant.id]);
      assert.ok(!stored.merchant_key_encrypted.includes(merchantKey));
      assert.equal(unseal(stored.merchant_key_encrypted, config.encryptionKey), merchantKey);
      assert.ok(!JSON.stringify((await request('GET', '/owner/data', undefined, owner.cookie)).data).includes(merchantKey));
      assert.equal((await request('PATCH', `/owner/bookings/${booking.id}`, { action: 'accept' }, owner.cookie)).status, 200);
      const checkout = await request('POST', `/bookings/${booking.id}/checkout`, { amount: 1 }, customer.cookie);
      assert.equal(checkout.status, 200, JSON.stringify(checkout.data));
      payment = checkout.data;
      assert.equal(payment.amount, 50000); assert.ok(payment.redirect_url);
      const second = await request('POST', `/bookings/${booking.id}/checkout`, {}, customer.cookie);
      assert.equal(second.data.id, payment.id);
      assert.ok(!JSON.stringify(payment).includes('credential'));
    });
    async function webhook(paymentId, key, changes = {}) {
      Object.assign(gatewayOrders.get(paymentId), changes);
      const data = { ...gatewayOrders.get(paymentId) };
      data.signature_key = createHash('sha512').update(`${data.order_id}${data.status_code}${data.gross_amount}${key}`).digest('hex');
      return request('POST', '/webhooks/midtrans', data);
    }
    await t.test('webhook palsu/nominal salah ditolak, pembayaran idempotent', async () => {
      assert.equal((await request('POST', '/webhooks/midtrans', { order_id: payment.id, signature_key: 'fake' })).status, 403);
      const mismatch = await webhook(payment.id, merchantKey, { transaction_status: 'settlement', status_code: '200', gross_amount: '1.00' });
      assert.equal(mismatch.status, 403);
      assert.equal((await webhook(payment.id, merchantKey, { gross_amount: '50000.00' })).status, 200);
      assert.equal((await webhook(payment.id, merchantKey)).status, 200);
      const result = await one(pool, 'SELECT status,payment_status FROM bookings WHERE id=$1', [booking.id]);
      assert.deepEqual(result, { status: 'confirmed', payment_status: 'paid' });
      assert.equal((await request('POST', `/payments/${payment.id}/sync`, {}, customer2.cookie)).status, 404);
    });
    await t.test('ulasan hanya setelah selesai; pesan thread terisolasi', async () => {
      assert.equal((await request('POST', '/reviews', { booking_id: booking.id, rating: 5, comment: 'Mantap' }, customer.cookie)).status, 409);
      await pool.query("UPDATE bookings SET starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' WHERE id=$1", [booking.id]);
      assert.equal((await request('PATCH', `/owner/bookings/${booking.id}`, { action: 'complete' }, owner.cookie)).status, 200);
      const review = await request('POST', '/reviews', { booking_id: booking.id, rating: 5, comment: 'Potongan rapi!' }, customer.cookie);
      assert.equal(review.status, 201);
      assert.equal((await request('PATCH', `/owner/reviews/${review.data.id}`, { reply: 'Terima kasih' }, other.cookie)).status, 404);
      assert.equal((await request('PATCH', `/owner/reviews/${review.data.id}`, { reply: 'Terima kasih' }, owner.cookie)).status, 200);
      assert.equal((await request('POST', `/messages/${tenant.id}`, { body: 'Halo, buka besok?' }, customer.cookie)).status, 201);
      assert.equal((await request('GET', `/messages/${tenant.id}`, undefined, customer2.cookie)).data.items.length, 0);
      assert.equal((await request('POST', `/owner/messages/${customer.id}`, { body: 'Buka, kak.' }, other.cookie)).status, 404);
      assert.equal((await request('POST', `/owner/messages/${customer.id}`, { body: 'Buka, kak.' }, owner.cookie)).status, 201);
    });
    await t.test('refund/reversal menghapus status paid, bukan diabaikan', async () => {
      assert.equal((await webhook(payment.id, merchantKey, { transaction_status: 'refund' })).status, 200);
      assert.equal((await one(pool, 'SELECT payment_status FROM bookings WHERE id=$1', [booking.id])).payment_status, 'refunded');
    });
    await t.test('SaaS hanya merchant platform; webhook duplikat tidak menambah durasi', async () => {
      const checkout = await request('POST', '/owner/subscription/checkout', {}, owner.cookie);
      assert.equal(checkout.status, 200, JSON.stringify(checkout.data));
      const p = checkout.data;
      assert.equal(p.amount, 149000);
      await webhook(p.id, config.platformServerKey, { transaction_status: 'settlement', status_code: '200' });
      const first = await one(pool, 'SELECT subscription_ends_at FROM tenants WHERE id=$1', [tenant.id]);
      await webhook(p.id, config.platformServerKey);
      const second = await one(pool, 'SELECT subscription_ends_at FROM tenants WHERE id=$1', [tenant.id]);
      assert.deepEqual(first, second);
      await webhook(p.id, config.platformServerKey, { transaction_status: 'refund' });
      const revoked = await one(pool, 'SELECT revoked FROM subscription_grants WHERE payment_id=$1', [p.id]);
      assert.equal(revoked.revoked, true);
    });
    await t.test('late payment tidak mengaktifkan slot yang sudah kedaluwarsa', async () => {
      const slots = (await request('GET', `/slots?branch_id=${branch.id}&barber_id=${barber.id}&service_id=${service.id}&date=${tomorrow}`)).data;
      const b = (await request('POST', '/bookings', { branch_id: branch.id, barber_id: barber.id, service_id: service.id, starts_at: slots[0].starts_at }, customer.cookie)).data;
      await request('PATCH', `/owner/bookings/${b.id}`, { action: 'accept' }, owner.cookie);
      const p = (await request('POST', `/bookings/${b.id}/checkout`, {}, customer.cookie)).data;
      await pool.query("UPDATE bookings SET hold_until=now()-interval '1 second' WHERE id=$1", [b.id]);
      await webhook(p.id, merchantKey, { transaction_status: 'settlement', status_code: '200' });
      const result = await one(pool, 'SELECT status,payment_status FROM bookings WHERE id=$1', [b.id]);
      assert.deepEqual(result, { status: 'payment_review', payment_status: 'paid' });
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
    await pool.end(); await database.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});
