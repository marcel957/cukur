# Cukur

SaaS multi-owner untuk barbershop: pelanggan mencari tempat, memilih barber dan slot, membuat booking, melihat tiket, mengirim pesan, dan menulis ulasan. Owner mengelola cabang, barber, layanan, jadwal, booking, transaksi, pesan, ulasan, serta merchant pembayaran milik bisnisnya. Data owner dibatasi di API berdasarkan tenant.

## Jalankan lokal

Prasyarat: Node.js >=24 dan npm. PostgreSQL lokal dijalankan otomatis lewat `embedded-postgres`; data development disimpan di `.local/` (diabaikan Git). Tidak perlu Midtrans/Resend untuk menguji alur tanpa pembayaran nyata.

```powershell
npm ci
$env:SEED_DEMO='true'; npm run dev
```

Buka `http://localhost:5173`. `SEED_DEMO=true` mengisi lokasi dan akun contoh **khusus development**; untuk mencoba tanpa data contoh, jalankan `npm run dev` tanpa variabel itu. Data demo termasuk kata sandi hanya dicetak di terminal lokal oleh seed; jangan jalankan seed pada database berisi data penting. Dev server API di `http://localhost:3000`, Vite mem-proxy `/api` ke API. Hentikan dengan Ctrl+C.

```powershell
npm test           # PostgreSQL asli + API, gateway HTTP test double
npm run test:e2e   # Chromium, server + database E2E terpisah di .local/e2e/
npm run build      # dist/ berisi frontend statis yang disajikan Express
npm audit --omit=dev
```

Tes E2E membuat akun, booking, dan merchant palsu di **database khusus tes**; tahapan pelunasan/status layanan pada tes browser dimanipulasi di database tes agar tidak menghubungi Midtrans. Pengujian kontrak gateway dan webhook memakai test double di `tests/integration.test.mjs`. Itu bukan pengganti uji transaksi sandbox sungguhan.

## Deploy ke Vercel + Supabase

Repo ini dikonfigurasi agar Express dilayani sebagai satu Vercel Function melalui `app.mjs`. Buat project Supabase PostgreSQL, gunakan URL koneksi **session pooler** untuk `DATABASE_URL` (Vercel/serverless), lalu jalankan migrasi satu kali dari terminal tepercaya dengan env produksi:

```powershell
npm ci
$env:NODE_ENV='production'
$env:APP_URL='https://<domain-vercel-atau-domain-sendiri>'
$env:DATABASE_URL='<supabase-session-pooler-url>'
$env:BETTER_AUTH_SECRET='<secret-acak-minimal-32-karakter>'
$env:CREDENTIAL_ENCRYPTION_KEY='<64-karakter-hex-acak-yang-berbeda>'
$env:RESEND_API_KEY='<secret-resend>'
$env:EMAIL_FROM='Cukur <noreply@domain-terverifikasi>'
npm run db:migrate
```

Setelah project Vercel dibuat/di-link, set variabel yang sama di **Vercel Project → Settings → Environment Variables** untuk Production (dan Preview jika dibutuhkan), ganti `APP_URL` ke domain deployment final. Jangan menyimpan nilainya ke `.env` yang dilacak Git atau mengirim secret melalui chat. Deploy dengan `npx vercel --prod`; cek `https://<domain>/api/health` dan alur signup/email sebelum dibagikan.

`SAAS_MONTHLY_PRICE` dan konfigurasi Midtrans platform sengaja tidak diisi otomatis: operator harus memasukkan harga yang disetujui dan kredensial merchant yang sah. Email verifikasi/reset mewajibkan domain pengirim Resend terverifikasi. Jangan aktifkan transaksi live sebelum uji sandbox.

## Konfigurasi produksi

Host Node.js + PostgreSQL, satu origin HTTPS untuk frontend/API dan proxy HTTPS yang tepercaya. Salin daftar nama variabel dari `.env.example` ke secret manager hosting (jangan commit `.env`). Build dan migrasi sebelum menjalankan server:

```powershell
npm ci
npm run build
npm run db:migrate
npm start
```

| Variabel | Fungsi |
|---|---|
| `NODE_ENV=production`, `PORT`, `APP_URL` | `APP_URL` adalah URL publik HTTPS yang tepat, termasuk origin auth/redirect. |
| `DATABASE_URL` | URL PostgreSQL; gunakan TLS, backup terjadwal, dan role database dengan izin terbatas. |
| `BETTER_AUTH_SECRET` | Secret acak unik minimal 32 karakter. Rotasi akan memengaruhi sesi. |
| `CREDENTIAL_ENCRYPTION_KEY` | 32 byte acak dalam 64 karakter hex; **berbeda** dari auth secret. Backup aman: kehilangan key membuat snapshot credential merchant tidak dapat dibuka; rotasi perlu migrasi ciphertext. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Domain pengirim harus terverifikasi di Resend. Email verifikasi/reset wajib siap di produksi. |
| `MIDTRANS_PRODUCTION`, `MIDTRANS_SERVER_KEY`, `MIDTRANS_MERCHANT_ID` | Merchant **platform** untuk langganan. `false` memakai sandbox; `true` hanya setelah kredensial live disetujui dan diuji. Owner memasukkan merchant sendiri lewat dashboard untuk pembayaran jasa. |
| `SAAS_MONTHLY_PRICE`, `SAAS_TRIAL_DAYS` | Harga integer IDR yang disetujui operator; tanpa harga checkout langganan nonaktif. Trial default 14 hari, maksimum 90. |
| `TRUST_PROXY` | Hanya set bila reverse proxy HTTPS benar-benar tepercaya dan header forwarded dibersihkan oleh proxy. Jangan percaya header dari publik. |

Midtrans Snap mengarahkan pelanggan ke gateway. Daftarkan **Payment Notification URL** untuk merchant platform *dan merchant masing-masing owner* ke `https://<domain-aplikasi>/api/webhooks/midtrans`. Endpoint server memverifikasi signature dan meminta status ulang ke Midtrans; harus dapat diakses publik via HTTPS ketika live. Finish redirect kembali ke `APP_URL/?payment=<id>#/tiket` (saat langganan, owner juga dapat melihat transaksi di dashboard). Simulasikan `settlement`, `expire`, refund, notifikasi duplikat, dan transaksi terlambat di sandbox sebelum mengaktifkan live. Jangan masukkan kunci owner/platform ke frontend.

### Checklist sebelum go-live

- [ ] Tentukan harga SaaS resmi dan persetujuan merchant platform/owner; jangan memakai harga tes.
- [ ] Pasang domain HTTPS, sertifikat, healthcheck `/api/health`, dan konfigurasi proxy tepercaya.
- [ ] Verifikasi domain Resend, uji kirim email verifikasi/reset dan login setelah verifikasi.
- [ ] Siapkan database produksi, backup terenkripsi dan uji restore; jalankan migrasi dengan rencana rollback backup.
- [ ] Uji transaksi Midtrans sandbox end-to-end (Snap, callback, webhook, refund, expired, retry), kemudian validasi merchant live terpisah.
- [ ] Simpan secret di secret manager; periksa izin akses, log tanpa data rahasia, retensi data, dan kebijakan privasi/ketentuan layanan.
- [ ] Jalankan `npm test`, `npm run test:e2e`, `npm run build`, serta audit dependensi di lingkungan rilis.
- [ ] Uji beban, monitoring/alerting, dan review keamanan produksi sebelum membuka akses publik.

Belum ada pembelian layanan, deploy publik, atau transaksi live yang dilakukan untuk proyek ini.
