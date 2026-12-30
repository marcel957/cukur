import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

test.describe.configure({ mode: 'serial' });

const run = Math.random().toString(36).slice(2, 7);
const owner = { name: 'Owner E2E', email: `owner-e2e-${run}@example.com`, password: 'E2E-Owner-Pass-2026!', shop: `Barber E2E ${run}`, branch: `Cabang ${run}`, barber: `Barber ${run}`, service: `Potong ${run}` };
const customer = { name: 'Pelanggan E2E', email: `customer-e2e-${run}@example.com`, password: 'E2E-Customer-Pass-2026!', phone: '081277770000' };
const chatText = 'Halo, besok buka?';
const ownerReply = 'Buka, silakan datang.';
const reviewText = 'Potongan rapi dan barbernya ramah.';
const reviewReply = 'Terima kasih, sampai jumpa lagi!';
const merchantKey = 'SB-e2e-not-real-server-key';

async function withDb(fn) {
  const password = (await readFile(new URL('../.local/e2e/db-password', import.meta.url), 'utf8')).trim();
  const client = new pg.Client({ connectionString: `postgresql://cukur:${password}@127.0.0.1:55435/postgres` });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}
const jakartaDate = daysAhead => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(Date.now() + daysAhead * 86400000));

async function noOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'tidak boleh ada scroll horizontal').toBeLessThanOrEqual(1);
}

async function searchAndOpen(page, query) {
  await page.locator('.search-panel input').fill(query);
  await page.locator('.search-panel button').click();
  const card = page.locator('.barber-card').filter({ hasText: query });
  await expect(card).toHaveCount(1);
  await card.locator('.barber-cover').click();
  await expect(page.locator('.booking-card')).toBeVisible();
}

let ownerContext, ownerPage, customerContext, customerPage;

test.beforeAll(async () => {
  // Hanya database khusus E2E; kosongkan bucket rate-limit agar tes berulang tidak terkena 429.
  await withDb(db => db.query('DELETE FROM "rateLimit"'));
});

test.afterAll(async () => {
  await ownerContext?.close();
  await customerContext?.close();
});

test('owner mendaftar, membuat bisnis, dan mengatur lokasi, barber, layanan', async ({ browser }) => {
  ownerContext = await browser.newContext();
  ownerPage = await ownerContext.newPage();
  await ownerPage.goto('/');
  await ownerPage.getByRole('button', { name: 'Daftar gratis' }).click();
  await ownerPage.locator('input[autocomplete="name"]').fill(owner.name);
  await ownerPage.locator('input[type=email]').fill(owner.email);
  await ownerPage.locator('.password-field input').fill(owner.password);
  await ownerPage.getByRole('button', { name: /Buat akun gratis/ }).click();
  await expect(ownerPage.locator('.profile-chip')).toContainText('Owner');

  await ownerPage.goto('/#/owner');
  await expect(ownerPage.locator('.onboard-form-wrap h1')).toContainText('barbershop');
  await ownerPage.locator('input[placeholder="Contoh: Northline Barber"]').fill(owner.shop);
  await ownerPage.locator('textarea').fill('Barbershop untuk pengujian otomatis.');
  await ownerPage.locator('input[placeholder="0812..."]').fill('081211112222');
  await ownerPage.getByRole('button', { name: /Buat barbershop/ }).click();
  await expect(ownerPage.locator('.owner-app')).toBeVisible();
  await expect(ownerPage.locator('.dashboard-heading h1')).toContainText('Hari ini');

  // Lokasi
  await ownerPage.locator('.owner-menu').getByRole('button', { name: 'Lokasi & barber' }).click();
  await ownerPage.getByRole('button', { name: /Tambah lokasi/ }).click();
  let dialog = ownerPage.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Nama cabang').fill(owner.branch);
  await dialog.getByLabel('Alamat lengkap').fill('Jl. Pengujian Otomatis No. 1');
  await dialog.getByLabel('Kota').fill('Pekanbaru');
  await dialog.getByRole('button', { name: /Simpan lokasi/ }).click();
  await expect(dialog).toBeHidden();
  await expect(ownerPage.locator('.admin-entity-head')).toContainText(owner.branch);
  await ownerPage.getByRole('button', { name: /Edit lokasi/ }).click();
  dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Alamat lengkap').fill('Jl. Pengujian Otomatis No. 2');
  await dialog.getByRole('button', { name: /Simpan lokasi/ }).click();
  await expect(dialog).toBeHidden();
  await expect(ownerPage.locator('.admin-entity-head')).toContainText('No. 2');

  // Barber
  await ownerPage.getByRole('button', { name: /Tambah barber/ }).click();
  dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Nama barber').fill(owner.barber);
  await dialog.getByLabel('Keahlian / specialty').fill('Fade');
  await dialog.getByRole('button', { name: /Simpan barber/ }).click();
  await expect(dialog).toBeHidden();
  await expect(ownerPage.locator('.barber-pill')).toContainText(owner.barber);
  await ownerPage.getByRole('button', { name: `Edit barber ${owner.barber}` }).click();
  dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Keahlian / specialty').fill('Classic & Fade');
  await dialog.getByRole('button', { name: /Simpan barber/ }).click();
  await expect(dialog).toBeHidden();
  await expect(ownerPage.locator('.barber-pill')).toContainText('Classic & Fade');

  // Layanan
  await ownerPage.locator('.owner-menu').getByRole('button', { name: 'Layanan & harga' }).click();
  await expect(ownerPage.locator('.dashboard-heading h1')).toContainText('Harga sesuai');
  await ownerPage.getByRole('button', { name: /Layanan baru/ }).click();
  dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Nama layanan').fill(owner.service);
  await dialog.getByLabel('Deskripsi yang dilihat pelanggan').fill('Potongan presisi untuk pengujian.');
  await dialog.getByLabel('Harga tetap (rupiah)').fill('65000');
  await dialog.getByRole('button', { name: /Simpan harga/ }).click();
  await expect(dialog).toBeHidden();
  const card = ownerPage.locator('.service-admin-card').filter({ hasText: owner.service });
  await expect(card).toContainText('Rp');
  await expect(card).toContainText('65.000');
  await expect(card).toContainText('45 menit');
  await card.getByRole('button', { name: `Edit ${owner.service}` }).click();
  dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Deskripsi yang dilihat pelanggan').fill('Potongan presisi dan konsultasi.');
  await dialog.getByRole('button', { name: /Simpan harga/ }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toContainText('konsultasi');
});

test('pelanggan mendaftar, mengubah profil, mencari, memulai chat, dan booking', async ({ browser }) => {
  customerContext = await browser.newContext();
  customerPage = await customerContext.newPage();
  await customerPage.goto('/');
  await customerPage.getByRole('button', { name: 'Daftar gratis' }).click();
  await customerPage.locator('input[autocomplete="name"]').fill(customer.name);
  await customerPage.locator('input[type=email]').fill(customer.email);
  await customerPage.locator('.password-field input').fill(customer.password);
  await customerPage.getByRole('button', { name: /Buat akun gratis/ }).click();
  await expect(customerPage.locator('.profile-chip')).toContainText('Pelanggan');

  // Profil
  await customerPage.goto('/#/profil');
  await expect(customerPage.getByRole('link', { name: 'Untuk owner', exact: true })).toHaveCount(0);
  await expect(customerPage.getByRole('button', { name: /Dashboard owner/ })).toHaveCount(0);
  await customerPage.getByLabel('Nomor WhatsApp (opsional)').fill(customer.phone);
  await customerPage.getByRole('button', { name: /Simpan profil/ }).click();
  await expect(customerPage.locator('.save-ok')).toHaveText('Profil tersimpan.');
  await expect(customerPage.locator('.toast')).toContainText('Profil berhasil diperbarui.');

  // Cari & buka detail
  await customerPage.goto('/');
  await searchAndOpen(customerPage, owner.shop);
  await expect(customerPage.locator('.detail-intro h1')).toHaveText(owner.shop);

  // Mulai chat dari halaman lokasi
  await customerPage.getByRole('button', { name: /Tanya barbershop/ }).click();
  await expect(customerPage).toHaveURL(/#\/pesan\//);
  await expect(customerPage.locator('.conversation-head')).toContainText(owner.shop);
  await customerPage.locator('.compose input').fill(chatText);
  await customerPage.locator('.compose button[type=submit]').click();
  await expect(customerPage.locator('.chat-message.outgoing').last()).toContainText(chatText);
  await expect(customerPage.locator('.thread-row')).toContainText(owner.shop);

  // Kembali ke detail dan booking
  await customerPage.goBack();
  await expect(customerPage.locator('.booking-card')).toBeVisible();
  const dateStr = jakartaDate(2);
  const slotsLoaded = customerPage.waitForResponse(r => r.url().includes('/api/slots') && r.url().includes(`date=${dateStr}`));
  await customerPage.locator('.booking-label input[type=date]').fill(dateStr);
  await slotsLoaded;
  await expect(customerPage.locator('.slot-btn').first()).toBeVisible();
  await customerPage.locator('.slot-btn').first().click();
  await customerPage.getByRole('button', { name: /Pilih slot & lanjut/ }).click();
  await expect(customerPage).toHaveURL(/#\/tiket\/[0-9a-f-]+/);
  const ticket = customerPage.locator('.ticket-card').first();
  await expect(ticket).toContainText('Menunggu konfirmasi');
  await expect(ticket).toContainText(owner.service);
  await expect(ticket).toContainText('65.000');
  await expect(ticket.locator('.ticket-footnote')).toContainText('Menunggu konfirmasi owner');

  // Daftar tiket juga memuat booking baru
  await customerPage.goto('/#/booking');
  await expect(customerPage.locator('.ticket-card')).toHaveCount(1);
  await expect(customerPage.locator('.ticket-card')).toContainText(owner.service);
  const ticketCard = customerPage.locator('.ticket-card').first();
  await ticketCard.focus();
  await expect(ticketCard).toBeFocused();
  await customerPage.keyboard.press('Enter');
  await expect(customerPage).toHaveURL(/#\/tiket\/[0-9a-f-]+$/);
  await customerPage.goto('/#/booking');
  await ticketCard.focus();
  await expect(ticketCard).toBeFocused();
  await customerPage.keyboard.press('Space');
  await expect(customerPage).toHaveURL(/#\/tiket\/[0-9a-f-]+$/);
});

test('owner menyetujui booking, menyelesaikan setelah pembayaran uji, dan membalas pesan', async () => {
  await ownerPage.locator('.owner-menu').getByRole('button', { name: 'Booking masuk' }).click();
  await expect(ownerPage.locator('.dashboard-heading h1')).toContainText('Booking masuk');
  const row = ownerPage.locator('.dash-booking-row').filter({ hasText: customer.name });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: /Setujui/ }).click();
  await expect(row).toContainText('Menunggu pembayaran');
  await expect(ownerPage.locator('.toast')).toContainText('Booking disetujui.');

  // Simulasikan pelunasan Midtrans + waktu layanan yang sudah lewat (gateway asli diuji di tests/integration.test.mjs).
  await withDb(db => db.query(`UPDATE bookings SET status='confirmed',payment_status='paid',starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour'
    WHERE id=(SELECT b.id FROM bookings b JOIN "user" u ON u.id=b.customer_id WHERE u.email=$1 ORDER BY b.created_at DESC LIMIT 1)`, [customer.email]));

  await ownerPage.getByRole('button', { name: /Segarkan/ }).click();
  await expect(row.getByRole('button', { name: /^Selesai$/ })).toBeVisible();
  await row.getByRole('button', { name: /^Selesai$/ }).click();
  await expect(ownerPage.locator('.toast')).toContainText('Booking ditandai selesai.');
  await expect(row.getByRole('button', { name: /^Selesai$/ })).toHaveCount(0);
  await expect(row.locator('.booking-actions .status')).toHaveText('Selesai');

  // Balas chat pelanggan
  await ownerPage.locator('.owner-menu').getByRole('button', { name: 'Pesan pelanggan' }).click();
  const thread = ownerPage.locator('.owner-thread').filter({ hasText: customer.name });
  await expect(thread).toHaveCount(1);
  await expect(thread).toHaveAttribute('aria-pressed', 'true');
  await expect(ownerPage.locator('.owner-chat .chat-message.incoming')).toContainText(chatText);
  await thread.click();
  await expect(thread).toHaveAttribute('aria-pressed', 'true');
  await ownerPage.locator('.owner-chat .compose input').fill(ownerReply);
  await ownerPage.locator('.owner-chat .compose button[type=submit]').click();
  await expect(ownerPage.locator('.owner-chat .chat-message.outgoing').last()).toContainText(ownerReply);
});

test('pelanggan menulis ulasan, owner membalas, dan hasilnya tampil di halaman publik', async () => {
  await customerPage.goto('/#/booking');
  await customerPage.reload();
  const ticket = customerPage.locator('.ticket-card').first();
  await expect(ticket.locator('.ticket-actions .status, .ticket-shop .status').first()).toHaveText('Selesai');
  await ticket.getByRole('button', { name: /Beri ulasan/ }).click();
  await expect(customerPage.locator('.review-page')).toBeVisible();
  await customerPage.locator('button[aria-label="5 dari 5 bintang"]').click();
  await customerPage.locator('.review-form textarea').fill(reviewText);
  await customerPage.getByRole('button', { name: /Kirim ulasan/ }).click();
  await expect(customerPage).toHaveURL(/#\/booking$/);
  await expect(customerPage.locator('.toast')).toContainText('Ulasan berhasil dikirim.');
  await expect(customerPage.locator('.ticket-card').first().getByRole('button', { name: /Beri ulasan/ })).toHaveCount(0);

  // Pesan balasan owner terlihat pelanggan
  await customerPage.goto('/#/pesan');
  const thread = customerPage.locator('.thread-row').filter({ hasText: owner.shop });
  await expect(thread).toContainText(ownerReply);
  await thread.click();
  await expect(customerPage.locator('.chat-message.outgoing').filter({ hasText: chatText })).toBeVisible();
  await expect(customerPage.locator('.chat-message.incoming').filter({ hasText: ownerReply })).toBeVisible();

  // Owner membalas ulasan
  await ownerPage.reload();
  await expect(ownerPage.locator('.owner-app')).toBeVisible();
  await ownerPage.locator('.owner-menu').getByRole('button', { name: 'Ulasan' }).click();
  const review = ownerPage.locator('.review-owner').filter({ hasText: customer.name });
  await expect(review).toContainText(reviewText);
  await review.getByRole('button', { name: /Balas ulasan/ }).click();
  await review.locator('textarea').fill(reviewReply);
  await review.getByRole('button', { name: /Simpan balasan/ }).click();
  await expect(review.locator('.review-reply')).toContainText(reviewReply);

  // Publik melihat ulasan dan balasan pada detail lokasi
  await customerPage.goto('/');
  await searchAndOpen(customerPage, owner.shop);
  const reviewSection = customerPage.locator('.review-section');
  await expect(reviewSection).toContainText(reviewText);
  await expect(reviewSection).toContainText(`Barber: ${reviewReply}`);
  await expect(customerPage.locator('.detail-trust .rating-pill')).toContainText('5');
});

test('owner menghubungkan merchant Midtrans dan melihat status paket', async () => {
  await ownerPage.locator('.owner-nav-item').click();
  await expect(ownerPage.locator('.settings-grid')).toBeVisible();
  await expect(ownerPage.locator('#subscription .subscription-price')).toContainText('Belum ditentukan');
  await expect(ownerPage.locator('#subscription').getByRole('button', { name: /Perpanjang via Midtrans/ })).toHaveCount(0);
  await expect(ownerPage.locator('#subscription')).toContainText('harga SaaS');

  const form = ownerPage.locator('.merchant-panel form');
  await form.locator('input[placeholder="MIDTRANS_MERCHANT_ID"]').fill('E2E_MERCHANT');
  await form.locator('input[placeholder^="Sandbox SB-Mid-server"]').fill(merchantKey);
  await form.locator('input[autocomplete="current-password"]').fill(owner.password);
  await form.getByRole('button', { name: /Sambungkan merchant/ }).click();
  await expect(ownerPage.locator('.merchant-panel .notice-success')).toContainText('Merchant aktif');
  await expect(form.locator('input[placeholder^="Sandbox SB-Mid-server"]')).toHaveValue('');
  expect(await ownerPage.locator('body').innerText()).not.toContain(merchantKey);
});

test('mobile: tanpa overflow, pencarian kosong, validasi login, navigasi owner, dan Escape menutup dialog', async ({ browser }) => {
  const publicContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const publicPage = await publicContext.newPage();
  await publicPage.goto('/');
  await expect(publicPage.getByRole('link', { name: 'Untuk owner', exact: true })).toHaveCount(0);
  await publicPage.goto('/#/owner');
  await expect(publicPage.locator('.auth-intro h1')).toContainText('Senang kamu kembali');
  await publicContext.close();

  const unknownContext = await browser.newContext();
  const unknownPage = await unknownContext.newPage();
  await unknownPage.goto('/#/daftar');
  await unknownPage.locator('input[autocomplete="name"]').fill('Pelanggan Mobile');
  await unknownPage.locator('input[type=email]').fill(`customer-mobile-${run}@example.com`);
  await unknownPage.locator('.password-field input').fill(customer.password);
  await unknownPage.getByRole('button', { name: /Buat akun gratis/ }).click();
  await unknownPage.goto('/#/owner');
  await expect(unknownPage.locator('.onboard-form-wrap h1')).toContainText('barbershop');
  expect((await unknownPage.request.get('/api/messages')).status()).toBe(200);
  await unknownContext.close();

  const mobileCustomerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const mobileCustomer = await mobileCustomerContext.newPage();
  await mobileCustomer.goto('/#/login');
  await mobileCustomer.locator('input[type=email]').fill(customer.email);
  await mobileCustomer.locator('.password-field input').fill(customer.password);
  await mobileCustomer.getByRole('button', { name: /^Masuk/ }).click();
  await expect(mobileCustomer.locator('.profile-chip')).toContainText('Pelanggan');
  await mobileCustomer.goto('/#/booking');
  await expect(mobileCustomer.locator('.ticket-card')).toHaveCount(1);
  await expect(mobileCustomer.locator('.ticket-card')).toContainText(owner.service);
  await mobileCustomer.waitForTimeout(600);
  await noOverflow(mobileCustomer);
  await mobileCustomer.goto('/#/pesan');
  await expect(mobileCustomer.locator('.message-layout')).toBeVisible();
  const mobileThread = mobileCustomer.locator('.thread-row').filter({ hasText: owner.shop });
  await expect(mobileThread).toHaveCount(1);
  await mobileThread.click();
  await expect(mobileCustomer.locator('.chat-message.outgoing').filter({ hasText: chatText })).toBeVisible();
  await expect(mobileCustomer.locator('.chat-message.incoming').filter({ hasText: ownerReply })).toBeVisible();
  await noOverflow(mobileCustomer);
  await mobileCustomerContext.close();

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await mobile.newPage();
  await page.goto('/');
  await expect(page.locator('.barber-card').first()).toBeVisible();
  await expect(page.locator('.mobile-dock')).toBeVisible();
  await page.waitForTimeout(700);
  await noOverflow(page);

  // Empty state pencarian
  await page.locator('.search-panel input').fill(`tidak-ada-${run}`);
  await page.locator('.search-panel button').click();
  await expect(page.locator('.empty-state')).toContainText('Belum ada tempat yang cocok.');
  await noOverflow(page);

  // Detail di mobile
  await searchAndOpen(page, owner.shop);
  await noOverflow(page);
  await expect(page.locator('.booking-card')).toBeVisible();

  // Route terproteksi menampilkan login; password salah menampilkan error
  await page.goto('/#/booking');
  await expect(page.locator('.auth-intro h1')).toContainText('Senang kamu kembali');
  await page.locator('input[type=email]').fill('salah@example.com');
  await page.locator('.password-field input').fill('Password-Salah-2026!');
  await page.getByRole('button', { name: /^Masuk/ }).click();
  await expect(page.locator('.notice-danger')).toBeVisible();
  await mobile.close();

  // Dashboard owner di mobile
  const mobileOwner = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const op = await mobileOwner.newPage();
  await op.goto('/#/login');
  await op.locator('input[type=email]').fill(owner.email);
  await op.locator('.password-field input').fill(owner.password);
  await op.getByRole('button', { name: /^Masuk/ }).click();
  await expect(op.locator('.profile-chip')).toContainText('Owner');
  await op.goto('/#/owner');
  await expect(op.locator('.stats-grid')).toBeVisible();
  await op.waitForTimeout(600);
  await noOverflow(op);

  await op.locator('.mobile-menu').click();
  await op.locator('.owner-menu').getByRole('button', { name: 'Pesan pelanggan' }).click();
  await expect(op.locator('.owner-thread')).toHaveCount(1);
  await expect(op.locator('.owner-thread')).toHaveAttribute('aria-pressed', 'true');
  await expect(op.locator('.owner-chat .chat-message.incoming')).toContainText(chatText);
  await expect(op.locator('.owner-chat .chat-message.outgoing')).toContainText(ownerReply);
  await noOverflow(op);

  const sidebar = op.locator('.owner-sidebar');
  await expect(sidebar).not.toHaveClass(/sidebar-open/);
  await op.locator('.mobile-menu').click();
  await expect(sidebar).toHaveClass(/sidebar-open/);
  await op.locator('.owner-menu').getByRole('button', { name: 'Layanan & harga' }).click();
  await expect(op.locator('.dashboard-heading h1')).toContainText('Harga sesuai');
  await expect(sidebar).not.toHaveClass(/sidebar-open/);
  await noOverflow(op);

  // Dialog dapat ditutup dengan keyboard
  await op.locator('.mobile-menu').click();
  await op.locator('.owner-menu').getByRole('button', { name: 'Lokasi & barber' }).click();
  await op.getByRole('button', { name: /Tambah lokasi/ }).click();
  await expect(op.getByRole('dialog')).toBeVisible();
  await op.keyboard.press('Escape');
  await expect(op.getByRole('dialog')).toBeHidden();
  await mobileOwner.close();
});
