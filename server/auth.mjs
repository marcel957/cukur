import { betterAuth } from 'better-auth';

export function createAuth(pool, config) {
  async function sendEmail(to, subject, url) {
    if (!config.resendKey) {
      console.info('email_unconfigured: email tidak dikirim; aktifkan Resend untuk verifikasi/reset.');
      return;
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${config.resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.emailFrom, to, subject, text: `${subject}\n\n${url}\n\nAbaikan email ini jika Anda tidak memintanya.` }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('email_delivery_failed');
  }
  return betterAuth({
    appName: 'Cukur', database: pool, secret: config.secret, baseURL: config.appUrl,
    trustedOrigins: [config.appUrl, ...(!config.production ? [config.devOrigin || 'http://localhost:5173', 'http://127.0.0.1:5173'] : [])],
    emailAndPassword: {
      enabled: true, minPasswordLength: 12, maxPasswordLength: 128,
      requireEmailVerification: config.production && !!config.resendKey,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, url }) => sendEmail(user.email, 'Atur ulang password Cukur', url),
    },
    emailVerification: {
      sendOnSignUp: config.production && !!config.resendKey, autoSignInAfterVerification: true,
      sendVerificationEmail: ({ user, url }) => sendEmail(user.email, 'Verifikasi email Cukur', url),
    },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24, freshAge: 60 * 60 },
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 100, customRules: {
      '/sign-in/email': { window: 60, max: 10 }, '/sign-up/email': { window: 60, max: 5 },
      '/request-password-reset': { window: 60, max: 3 },
    } },
    advanced: {
      useSecureCookies: config.production, cookiePrefix: 'cukur',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' },
      ipAddress: { ipAddressHeaders: config.trustProxy ? ['x-forwarded-for'] : [] },
      backgroundTasks: { handler: (promise) => { promise.catch(() => console.error('email_delivery_failed')); } },
    },
  });
}
