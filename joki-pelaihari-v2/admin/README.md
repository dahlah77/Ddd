# Joki Pelaihari V2 — Ruang Admin

Target: https://joki-pelaihari.pages.dev/admin/

## Arsitektur Cloudflare
- Cloudflare Pages menyajikan frontend, panel admin, dan Pages Functions.
- Cloudflare D1 menyimpan pesanan, review, harga, event, audit log, admin, sesi, dan rate limit.
- Tidak ada ketergantungan Supabase atau layanan database eksternal.
- Sesi admin menggunakan cookie HttpOnly, Secure, SameSite=Strict; token tidak disimpan di localStorage.
- Password disimpan sebagai PBKDF2-SHA-256 salted hash.
- Login admin wajib menyelesaikan TOTP MFA.
- Aktivasi owner pertama dilakukan sekali melalui /admin/setup.html dengan secret ADMIN_BOOTSTRAP_TOKEN.
- Rate limit disimpan atomik di D1 dan kuncinya di-HMAC menggunakan RATE_LIMIT_SECRET.

## Database
Schema Cloudflare D1 berada pada functions/_shared/schema.sql dan sudah diterapkan pada database joki-pelaihari-prod.
Harga awal disalin dari admin/prices.json ke jp_settings dengan id=pricing.
Pesanan dan review baru disimpan di D1. Data transaksi/review lama dari database Supabase tidak ikut dipindahkan.

## API publik
- GET /api/public?resource=status: status koneksi D1 dan kesiapan penulisan.
- GET /api/public?resource=prices: mengambil harga tersimpan.
- GET /api/public?resource=reviews: hanya review approved.
- POST /api/public?resource=orders: menyimpan permintaan pesanan.
- POST /api/public?resource=reviews: review baru masuk status pending.
- POST /api/public?resource=event: event anonim yang diizinkan.

## API admin
- POST /api/admin?action=bootstrap: aktivasi owner satu kali dengan kode rahasia.
- POST /api/admin?action=login: validasi password dan membuat sesi MFA sementara.
- POST /api/admin?action=mfa_enroll: membuat secret TOTP untuk owner/admin.
- POST /api/admin?action=mfa_verify: memverifikasi TOTP dan meningkatkan sesi.
- GET /api/admin?action=session: memeriksa sesi terverifikasi.
- POST /api/admin?action=logout: mengakhiri sesi.
- GET /api/admin?resource=dashboard/orders/reviews/prices/analytics/audit.
- PATCH /api/admin?resource=orders: memperbarui status, pembayaran, nominal, dan catatan.
- POST /api/admin?resource=orders: input pesanan manual.
- PATCH /api/admin?resource=reviews: moderasi review.
- POST /api/admin?resource=prices: menyimpan harga dengan optimistic version.

## Keamanan
- Semua mutasi admin dan publik memerlukan same-origin HTTPS.
- Endpoint publik memiliki rate limit per IP.
- Login dan MFA memiliki rate limit per IP dan identitas.
- Password, activation token, dan rate-limit secret tidak disimpan di GitHub.
- Event analitik tidak menyimpan nama, nomor order, isi pesan, atau detail pelanggan.
- Badge Verified Order hanya boleh diberikan untuk review yang terhubung ke pesanan asli berstatus selesai.
- Jangan pernah mengirim secret admin atau nilai cookie ke GitHub maupun log.
