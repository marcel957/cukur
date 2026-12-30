import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { one, requireValue, transaction, HttpError } from './db.mjs';
import { lockBranch, expireBookings } from './booking.mjs';

export function seal(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(v => v.toString('base64url')).join('.');
}
export function unseal(value, key) {
  const [iv, tag, data] = value.split('.').map(v => Buffer.from(v, 'base64url'));
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
}
export function verifySignature(body, key) {
  if (typeof body.signature_key !== 'string' || !/^[a-f0-9]{128}$/i.test(body.signature_key)) return false;
  const expected = createHash('sha512').update(`${body.order_id}${body.status_code}${body.gross_amount}${key}`).digest();
  return timingSafeEqual(expected, Buffer.from(body.signature_key, 'hex'));
}
export function mapGatewayStatus(data) {
  if (data.transaction_status === 'settlement' || (data.transaction_status === 'capture' && data.fraud_status === 'accept')) return 'paid';
  if (['refund', 'chargeback'].includes(data.transaction_status)) return 'refunded';
  if (['partial_refund', 'partial_chargeback'].includes(data.transaction_status)) return 'partial_refund';
  if (['deny', 'cancel', 'expire', 'failure'].includes(data.transaction_status)) return 'failed';
  return 'pending';
}

export function createPayments(pool, config, gatewayFetch = fetch) {
  const production = config.midtransProduction;
  const core = production ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
  const snap = production ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com';

  async function gateway(url, key, options = {}) {
    let response;
    try {
      response = await gatewayFetch(url, { ...options, headers: { Accept: 'application/json', 'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` }, signal: AbortSignal.timeout(10000) });
    } catch { throw new HttpError(502, 'Midtrans belum merespons. Jangan bayar ulang; periksa status transaksi.'); }
    let body;
    try { body = await response.json(); } catch { throw new HttpError(502, 'Respons gateway tidak valid. Periksa status transaksi.'); }
    return { response, body };
  }

  async function checkout(user, kind, bookingId = null) {
    const payment = await transaction(pool, async db => {
      let tenant, booking, amount, key, merchant;
      if (kind === 'booking') {
        const initial = requireValue(await one(db, 'SELECT * FROM bookings WHERE id=$1 AND customer_id=$2', [bookingId, user.id]));
        await lockBranch(db, initial.branch_id);
        await expireBookings(db, initial.branch_id);
        booking = requireValue(await one(db, 'SELECT * FROM bookings WHERE id=$1 FOR UPDATE', [bookingId]));
        if (booking.status !== 'awaiting_payment' || booking.payment_status !== 'unpaid' || new Date(booking.hold_until) <= new Date()) throw new HttpError(409, 'Booking belum dikonfirmasi owner atau waktu pembayaran habis.');
        tenant = await one(db, 'SELECT * FROM tenants WHERE id=$1', [booking.tenant_id]);
        if (!tenant.merchant_id || !tenant.merchant_key_encrypted) throw new HttpError(409, 'Owner belum menghubungkan merchant Midtrans. Hubungi barbershop.');
        key = unseal(tenant.merchant_key_encrypted, config.encryptionKey);
        merchant = tenant.merchant_id; amount = booking.amount;
      } else {
        tenant = requireValue(await one(db, 'SELECT * FROM tenants WHERE owner_id=$1 FOR UPDATE', [user.id]), 403, 'Buat bisnis dahulu.');
        if (!config.monthlyPrice || !config.platformServerKey || !config.platformMerchantId) throw new HttpError(503, 'Checkout paket belum dikonfigurasi platform. Hubungi pengelola.');
        key = config.platformServerKey; merchant = config.platformMerchantId; amount = config.monthlyPrice;
      }
      const existing = await one(db, `SELECT * FROM payments WHERE tenant_id=$1 AND kind=$2
        AND ($3::uuid IS NULL OR booking_id=$3) AND status IN ('creating','pending','paid')
        ${kind === 'subscription' ? "AND status <> 'paid'" : ''} ORDER BY created_at DESC LIMIT 1`, [tenant.id, kind, bookingId]);
      if (existing) return existing;
      return one(db, `INSERT INTO payments(tenant_id,booking_id,payer_id,kind,amount,merchant_id,credential_encrypted)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [tenant.id, bookingId, user.id, kind, amount, merchant, seal(key, config.encryptionKey)]);
    });
    if (payment.redirect_url) return publicPayment(payment);
    const key = unseal(payment.credential_encrypted, config.encryptionKey);
    let expiry = 60;
    if (payment.booking_id) {
      const booking = await one(pool, 'SELECT hold_until FROM bookings WHERE id=$1', [payment.booking_id]);
      expiry = Math.max(1, Math.floor((new Date(booking.hold_until) - Date.now()) / 1000));
    }
    const { response, body } = await gateway(`${snap}/snap/v1/transactions`, key, {
      method: 'POST', body: JSON.stringify({ transaction_details: { order_id: payment.id, gross_amount: payment.amount },
        customer_details: { first_name: user.name.slice(0, 50), email: user.email },
        item_details: [{ id: payment.kind, price: payment.amount, quantity: 1, name: payment.kind === 'booking' ? 'Booking barbershop' : 'Cukur Pro 30 hari' }],
        callbacks: { finish: `${config.appUrl}/?payment=${payment.id}#/tiket` },
        expiry: { unit: 'seconds', duration: expiry }, credit_card: { secure: true },
      }),
    });
    if (!response.ok || !body.redirect_url) {
      // Ambiguous delivery is never retried under a new order id: money may already be in flight.
      throw new HttpError(502, 'Checkout belum tersedia. Periksa status transaksi ini atau hubungi owner; jangan buat pembayaran ganda.');
    }
    const redirect = new URL(body.redirect_url);
    if (redirect.origin !== snap) throw new HttpError(502, 'Alamat checkout gateway tidak valid.');
    const updated = await one(pool, "UPDATE payments SET redirect_url=$2,status=CASE WHEN status='creating' THEN 'pending' ELSE status END,updated_at=now() WHERE id=$1 RETURNING *", [payment.id, redirect.href]);
    return publicPayment(updated);
  }

  async function reconcile(paymentId, notification = null) {
    const initial = requireValue(await one(pool, 'SELECT * FROM payments WHERE id=$1', [paymentId]));
    const key = unseal(initial.credential_encrypted, config.encryptionKey);
    if (notification && !verifySignature(notification, key)) throw new HttpError(403, 'Signature pembayaran tidak valid.');
    return transaction(pool, async db => {
      let booking;
      if (initial.booking_id) {
        booking = await one(db, 'SELECT * FROM bookings WHERE id=$1', [initial.booking_id]);
        await lockBranch(db, booking.branch_id);
        await expireBookings(db, booking.branch_id);
        booking = await one(db, 'SELECT * FROM bookings WHERE id=$1 FOR UPDATE', [initial.booking_id]);
      } else await db.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [initial.tenant_id]);
      const payment = await one(db, 'SELECT * FROM payments WHERE id=$1 FOR UPDATE', [paymentId]);
      const { response, body } = await gateway(`${core}/v2/${payment.id}/status`, key);
      if (String(body.status_code) === '404' || response.status === 404) {
        if (notification) throw new HttpError(502, 'Status gateway belum tersedia; kirim ulang notifikasi.');
        return publicPayment(payment);
      }
      if (!response.ok || !['200', '201', '202'].includes(String(body.status_code))) throw new HttpError(502, 'Status transaksi belum dapat diverifikasi.');
      if (body.order_id !== payment.id || body.merchant_id !== payment.merchant_id || !/^\d+(?:\.0{1,2})?$/.test(String(body.gross_amount)) || Number(body.gross_amount) !== payment.amount) throw new HttpError(403, 'Data pembayaran tidak cocok dengan invoice.');
      const status = mapGatewayStatus(body);
      const wasPaid = !!payment.paid_at;
      if (status === 'pending' && ['paid','refunded','partial_refund','failed'].includes(payment.status)) return publicPayment(payment);
      const updated = await one(db, `UPDATE payments SET status=$2,gateway_status=$3,paid_at=CASE WHEN $2='paid' THEN COALESCE(paid_at,now()) ELSE paid_at END,updated_at=now() WHERE id=$1 RETURNING *`, [payment.id, status, body.transaction_status]);
      if (booking) {
        if (status === 'paid' && !wasPaid) {
          const onTime = booking.status === 'awaiting_payment' && new Date(booking.hold_until) > new Date() && new Date(booking.starts_at) > new Date();
          await db.query("UPDATE bookings SET payment_status='paid',status=$2,hold_until=NULL WHERE id=$1", [booking.id, onTime ? 'confirmed' : 'payment_review']);
        } else if (status === 'refunded' || status === 'partial_refund' || (status === 'failed' && wasPaid)) {
          await db.query('UPDATE bookings SET payment_status=$2,status=$3,hold_until=NULL WHERE id=$1', [booking.id, status === 'failed' ? 'reversed' : status, booking.status === 'completed' ? 'completed' : 'payment_review']);
        }
      } else if (status === 'paid' && !payment.entitlement_applied) {
        const tenant = await one(db, 'SELECT * FROM tenants WHERE id=$1', [payment.tenant_id]);
        const starts = new Date(Math.max(new Date(tenant.subscription_ends_at || 0).getTime(), new Date(tenant.trial_ends_at).getTime()));
        const ends = new Date(starts.getTime() + 30 * 86400000);
        await db.query('INSERT INTO subscription_grants(payment_id,tenant_id,days,starts_at,ends_at) VALUES ($1,$2,30,$3,$4) ON CONFLICT DO NOTHING', [payment.id, tenant.id, starts, ends]);
        await db.query('UPDATE tenants SET subscription_ends_at=$2 WHERE id=$1', [tenant.id, ends]);
        await db.query('UPDATE payments SET entitlement_applied=true WHERE id=$1', [payment.id]);
      } else if (payment.kind === 'subscription' && (['refunded','partial_refund'].includes(status) || (status === 'failed' && wasPaid))) {
        await db.query('UPDATE subscription_grants SET revoked=true WHERE payment_id=$1', [payment.id]);
        const tenant = await one(db, 'SELECT * FROM tenants WHERE id=$1', [payment.tenant_id]);
        let until = new Date(tenant.trial_ends_at);
        const grants = (await db.query('SELECT * FROM subscription_grants WHERE tenant_id=$1 ORDER BY starts_at,payment_id', [tenant.id])).rows;
        for (const grant of grants) {
          if (grant.revoked) continue;
          const starts = new Date(Math.max(until.getTime(), new Date(grant.starts_at).getTime()));
          until = new Date(starts.getTime() + grant.days * 86400000);
        }
        await db.query('UPDATE tenants SET subscription_ends_at=$2 WHERE id=$1', [tenant.id, until]);
      }
      if (status !== payment.status) await db.query('INSERT INTO audit_events(tenant_id,action,entity_id) VALUES ($1,$2,$3)', [payment.tenant_id, `payment.${status}`, payment.id]);
      return publicPayment(updated);
    });
  }
  return { checkout, reconcile };
}
export function publicPayment(payment) {
  const { id, tenant_id, booking_id, payer_id, kind, amount, status, redirect_url, gateway_status, paid_at, created_at, updated_at } = payment;
  return { id, tenant_id, booking_id, payer_id, kind, amount, status, redirect_url, gateway_status, paid_at, created_at, updated_at };
}
export const merchantSchema = z.strictObject({
  merchant_id: z.string().trim().min(3).max(100).regex(/^[A-Za-z0-9_-]+$/),
  server_key: z.string().trim().min(10).max(500), current_password: z.string().min(1).max(128),
});
