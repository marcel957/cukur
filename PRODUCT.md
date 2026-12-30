# Cukur

Platform SaaS multi-owner untuk booking barbershop Indonesia. Nama Cukur adalah nama kerja dari folder proyek, dapat diubah sebelum peluncuran.

## Kebutuhan disetujui
- Pelanggan: email/password, profil, pencarian lokasi, layanan/harga, pemilihan barber dan jam, tiket booking, rating/komentar, pesan.
- Owner: bisnis sendiri, cabang/lokasi, barber/jadwal, layanan/harga, booking, pelanggan terkait, pesan dan transaksi/detail. Tidak dapat mengubah riwayat finansial sah atau tenant lain.
- Midtrans Snap: merchant per owner untuk jasa, merchant platform untuk SaaS. Paket bulanan diperpanjang via checkout, bukan debit otomatis. Harga SaaS dikonfigurasi server.
- React dari ZIP dipertahankan. Backend Express + PostgreSQL + Better Auth disetujui. Verifikasi email produksi dan reset password melalui Resend.
- Target paket siap deployment; belum ada hosting/domain atau kredensial merchant/email. Tidak membeli layanan atau deploy live.
- Visual adaptasi premium ZIP: abu hangat, vermilion, bentuk membulat; responsif dan motion dengan reduced-motion.

## Asumsi operasional yang terlihat di UI
- Zona jadwal cabang Asia/Jakarta, Asia/Makassar, atau Asia/Jayapura. Jam buka harian; hari tutup dan ketidaktersediaan barber dapat diubah.
- Owner menerima booking sebelum pelanggan membayar; slot menunggu konfirmasi 30 menit dan slot pembayaran 15 menit. Booking yang kedaluwarsa dibersihkan berkala.
- Booking berbayar tidak dapat dibatalkan/dipindah diam-diam; refund diproses di portal Midtrans dan direkonsiliasi melalui webhook/status API.
- Data contoh diberi label demo, hanya di-seed eksplisit di lingkungan non-produksi.
