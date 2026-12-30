import { z } from 'zod';

export function readConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const config = {
    production,
    port: Number(env.PORT || 3000),
    appUrl: env.APP_URL || 'http://localhost:3000',
    databaseUrl: env.DATABASE_URL,
    secret: env.BETTER_AUTH_SECRET,
    encryptionKey: env.CREDENTIAL_ENCRYPTION_KEY,
    resendKey: env.RESEND_API_KEY,
    emailFrom: env.EMAIL_FROM,
    midtransProduction: env.MIDTRANS_PRODUCTION === 'true',
    platformServerKey: env.MIDTRANS_SERVER_KEY,
    platformMerchantId: env.MIDTRANS_MERCHANT_ID,
    monthlyPrice: env.SAAS_MONTHLY_PRICE ? Number(env.SAAS_MONTHLY_PRICE) : null,
    trialDays: Number(env.SAAS_TRIAL_DAYS || 14),
    trustProxy: env.TRUST_PROXY || false,
  };
  z.url().parse(config.appUrl);
  if (!config.databaseUrl) throw new Error('DATABASE_URL wajib diisi.');
  if (!config.secret || config.secret.length < 32) throw new Error('BETTER_AUTH_SECRET minimal 32 karakter acak.');
  if (!config.encryptionKey || !/^[a-f0-9]{64}$/i.test(config.encryptionKey)) throw new Error('CREDENTIAL_ENCRYPTION_KEY harus 32 byte hex.');
  if (config.encryptionKey === config.secret) throw new Error('Gunakan encryption key dan auth secret yang berbeda.');
  if (!Number.isInteger(config.trialDays) || config.trialDays < 0 || config.trialDays > 90) throw new Error('Trial harus 0–90 hari.');
  if (config.monthlyPrice !== null && (!Number.isInteger(config.monthlyPrice) || config.monthlyPrice < 1000 || config.monthlyPrice > 100000000)) throw new Error('Harga SaaS tidak valid.');
  if (production && !config.appUrl.startsWith('https://')) throw new Error('Produksi membutuhkan HTTPS untuk APP_URL.');
  if (production && config.resendKey && !config.emailFrom) throw new Error('EMAIL_FROM wajib diisi bila RESEND_API_KEY aktif.');
  return config;
}
