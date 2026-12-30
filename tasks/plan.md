# Rencana implementasi Cukur

## Arsitektur & invariant
- Monolit Express menyajikan API dan build React, satu origin. PostgreSQL adalah source of truth, query terparameterisasi.
- Better Auth memiliki identitas/sesi; kepemilikan bisnis ditentukan server dari owner_id, tidak dari role yang dikirim browser.
- Composite FK memastikan cabang, layanan, barber, booking terikat tenant yang sama. Lock cabang + exclusion constraint PostgreSQL mencegah overlap pada perubahan/booking konkuren.
- Uang integer IDR dan snapshot harga/durasi/nama pada booking. Klien tidak menentukan nominal checkout.
- Kunci merchant owner terenkripsi AES-GCM dengan key environment terpisah. Tidak dikembalikan API/log, setiap payment menyimpan snapshot kredensial agar rotasi aman untuk transaksi berjalan.
- Webhook: signature sah, GET status ke Midtrans, merchant/nominal/order cocok, pemrosesan transactional/idempotent. Refund/reversal tidak boleh diperlakukan masih paid.
- Pembayaran hanya sesudah owner konfirmasi. Kedaluwarsa reservasi melepas slot; pembayaran terlambat menjadi payment_review, bukan mengonfirmasi slot yang sudah diambil.

## Urutan & bukti
1. Foundation: dependensi, konfigurasi, migrasi/auth, test DB PostgreSQL lokal ephemeral.
2. Tenant/catalog: daftar akun, membuat bisnis, CRUD cabang/barber/layanan dan isolasi tenant (API integration tests).
3. Booking: slot, reservasi, owner konfirmasi, tiket, transaksi, ulasan dan pesan (concurrency/authorization tests).
4. Billing: Snap jasa/SaaS, encrypted credentials, status reconciliation, idempotensi dan late-payment tests dengan HTTP double. Sandbox live butuh kredensial user.
5. UI: pelanggan/owner lengkap, adaptasi ZIP, responsive/motion, browser E2E dan screenshot.
6. Deploy: Docker/Compose, panduan backup/migrasi/rollback, env dan CI; tidak mengklaim Docker runtime tanpa daemon.

## Risiko / go-live gate
- Midtrans dan Resend belum memiliki kredensial; tes kontrak bukan bukti transaksi sandbox nyata.
- Persetujuan multi-merchant/penanganan kunci harus dikonfirmasi dengan Midtrans sebelum live. Tidak ada split settlement.
- Harga SaaS, legal/privacy, kebijakan refund, domain, merchant approval, restore drill dan monitoring adalah gate produksi.
