import {
  json, parseBody, sameOrigin, str, isUuid, constantTimeEqual,
  hashPassword, verifyPassword, newTotpSecret, verifyTotp,
  createSession, getSession, removeSession, sessionCookie, clearSessionCookie,
  rateLimit, audit, fail, validOrderStatus, validPaymentStatus, validReviewStatus
} from "./_lib.js";

function emailValid(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function bootstrap(request, env) {
  if (request.method !== "POST") return json({ error: "Metode tidak tersedia" }, 405);
  if (!await rateLimit(env, request, "admin-bootstrap", 5, 3600)) return json({ error: "Terlalu banyak percobaan aktivasi" }, 429);
  const body = await parseBody(request, 3000);
  const email = str(body.email, 254).toLowerCase();
  const password = body.password;
  const token = body.activation_code;
  if (!emailValid(email) || typeof password !== "string" || password.length < 12 || password.length > 128) {
    return json({ error: "Email atau kata sandi tidak memenuhi ketentuan" }, 400);
  }
  if (!env.ADMIN_BOOTSTRAP_TOKEN || !env.ADMIN_OWNER_EMAIL ||
      email !== String(env.ADMIN_OWNER_EMAIL).toLowerCase() ||
      !await constantTimeEqual(token, env.ADMIN_BOOTSTRAP_TOKEN)) {
    return json({ error: "Kode aktivasi tidak valid" }, 403);
  }
  const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM jp_admin_users").first();
  if (Number(count?.total || 0) > 0) return json({ error: "Aktivasi pemilik sudah pernah digunakan" }, 409);

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  try {
    await env.DB.prepare(
      "INSERT INTO jp_admin_users(id,email,password_hash,role,active) VALUES(?,?,?,'owner',1)"
    ).bind(id, email, passwordHash).run();
  } catch {
    return json({ error: "Akun pemilik sudah dibuat atau email sudah terdaftar" }, 409);
  }
  await audit(env, id, "bootstrap_owner", "admin", id);
  return json({ ok: true, email, message: "Akun pemilik dibuat. Silakan masuk dan aktifkan TOTP." }, 201);
}

async function login(request, env) {
  if (request.method !== "POST") return json({ error: "Metode tidak tersedia" }, 405);
  const body = await parseBody(request, 3000);
  const email = str(body.email, 254).toLowerCase();
  const password = body.password;
  if (!emailValid(email) || typeof password !== "string" || password.length < 8 || password.length > 128) {
    return json({ error: "Email atau kata sandi tidak valid" }, 400);
  }
  if (!await rateLimit(env, request, "admin-login", 8, 3600) ||
      !await rateLimit(env, request, "admin-login-account", 30, 3600, email)) {
    return json({ error: "Terlalu banyak percobaan login" }, 429);
  }

  const user = await env.DB.prepare(
    "SELECT id,email,password_hash,role,active,totp_secret,totp_enabled " +
    "FROM jp_admin_users WHERE email=? COLLATE NOCASE LIMIT 1"
  ).bind(email).first();
  if (!user || !user.active || !await verifyPassword(password, user.password_hash)) {
    return json({ error: "Kredensial tidak valid atau akun belum aktif" }, 401);
  }

  const session = await createSession(env, user.id, 1);
  const step = user.totp_enabled ? "challenge" : "enroll";
  return json(
    { ok: true, mfa_required: true, step },
    200,
    { "Set-Cookie": sessionCookie(session.token, session.lifetime) }
  );
}

export async function onRequest({ request, env }) {
  try {
    if (!env.DB) return json({ configured: false, error: "Database Cloudflare belum terhubung" }, 503);
    const url = new URL(request.url);
    const action = url.searchParams.get("action") || "";
    const resource = url.searchParams.get("resource") || "dashboard";

    if (request.method === "OPTIONS") return json({ error: "Metode tidak diizinkan" }, 405);
    if (request.method !== "GET" && !sameOrigin(request)) {
      return json({ error: "Permintaan lintas situs ditolak" }, 403);
    }

    if (action === "bootstrap") return await bootstrap(request, env);
    if (action === "login") return await login(request, env);

    const active = await getSession(request, env);

    if (action === "logout") {
      if (active) await removeSession(env, active.session_id);
      return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
    }

    if (action.startsWith("mfa_")) {
      if (!active) return json({ error: "Sesi awal sudah berakhir. Silakan login ulang." }, 401);
      if (action === "mfa_state" && request.method === "GET") {
        return json({ step: active.mfa_level === 2 ? "complete" : active.totp_enabled ? "challenge" : "enroll" });
      }
      if (action === "mfa_factor" && request.method === "GET") {
        return active.totp_enabled
          ? json({ factor_id: "totp" })
          : json({ error: "Autentikator belum terdaftar" }, 404);
      }
      if (request.method !== "POST") return json({ error: "Metode tidak tersedia" }, 405);
      if (!await rateLimit(env, request, "admin-mfa", 15, 3600) ||
          !await rateLimit(env, request, "admin-mfa-account", 25, 3600, active.email)) {
        return json({ error: "Batas percobaan verifikasi tercapai" }, 429);
      }

      if (action === "mfa_enroll") {
        if (active.totp_enabled) return json({ error: "Autentikator sudah aktif" }, 409);
        let secret = active.totp_secret;
        if (!secret) {
          secret = newTotpSecret();
          await env.DB.prepare(
            "UPDATE jp_admin_users SET totp_secret=? WHERE id=? AND totp_enabled=0"
          ).bind(secret, active.id).run();
        }
        const label = encodeURIComponent("Joki Pelaihari:" + active.email);
        const issuer = encodeURIComponent("Joki Pelaihari");
        const uri = "otpauth://totp/" + label + "?secret=" + secret + "&issuer=" + issuer + "&algorithm=SHA1&digits=6&period=30";
        return json({ factor_id: "totp", secret, otpauth_uri: uri });
      }

      if (action === "mfa_verify") {
        const body = await parseBody(request, 1000);
        const factor = str(body.factor_id, 80);
        const code = str(body.code, 8);
        if (factor !== "totp" || !/^\d{6}$/.test(code) || !active.totp_secret) {
          return json({ error: "Kode autentikator tidak valid" }, 400);
        }
        if (!await verifyTotp(active.totp_secret, code)) {
          return json({ error: "Kode autentikator salah atau kedaluwarsa" }, 401);
        }
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE jp_admin_users SET totp_enabled=1,last_login=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?"
          ).bind(active.id),
          env.DB.prepare(
            "UPDATE jp_sessions SET mfa_level=2,expires_at=unixepoch()+604800 WHERE id=?"
          ).bind(active.session_id)
        ]);
        await audit(env, active.id, "mfa_login", "session", active.session_id);
        return json({ ok: true, user: { email: active.email, role: active.role } });
      }
      return json({ error: "Aksi MFA tidak tersedia" }, 404);
    }

    if (!active) return json({ error: "Login admin diperlukan" }, 401);
    if (active.mfa_level !== 2) {
      return json({
        error: "Verifikasi MFA diperlukan",
        mfa_required: true,
        step: active.totp_enabled ? "challenge" : "enroll"
      }, 403);
    }

    const user = { id: active.id, email: active.email, role: active.role };
    if (action === "session") {
      if (request.method !== "GET") return json({ error: "Metode tidak tersedia" }, 405);
      return json({ configured: true, user });
    }

    if (request.method === "GET") {
      if (resource === "orders") {
        const result = await env.DB.prepare(
          "SELECT * FROM jp_orders ORDER BY created_at DESC LIMIT 100"
        ).all();
        return json({ rows: result.results || [] });
      }
      if (resource === "reviews") {
        const result = await env.DB.prepare(
          "SELECT * FROM jp_reviews ORDER BY created_at DESC LIMIT 100"
        ).all();
        return json({ rows: result.results || [] });
      }
      if (resource === "prices") {
        const row = await env.DB.prepare(
          "SELECT data,version,updated_at FROM jp_settings WHERE id='pricing' LIMIT 1"
        ).first();
        return json({
          data: row ? JSON.parse(row.data) : null,
          version: row ? row.version : 0,
          updated_at: row?.updated_at || null
        });
      }
      if (resource === "dashboard" || resource === "analytics") {
        const [orders, reviews, events, recent] = await Promise.all([
          env.DB.prepare(
            "SELECT COUNT(*) AS orders," +
            "SUM(CASE WHEN status='baru' THEN 1 ELSE 0 END) AS newOrders," +
            "SUM(CASE WHEN status='selesai' THEN 1 ELSE 0 END) AS completedOrders," +
            "SUM(CASE WHEN payment_status='lunas' THEN total ELSE 0 END) AS paidRevenue " +
            "FROM jp_orders"
          ).first(),
          env.DB.prepare(
            "SELECT SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pendingReviews," +
            "SUM(CASE WHEN status='approved' THEN 1 ELSE 0 END) AS approvedReviews FROM jp_reviews"
          ).first(),
          env.DB.prepare(
            "SELECT event_type,COUNT(*) AS count FROM jp_events " +
            "WHERE created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days') GROUP BY event_type"
          ).all(),
          env.DB.prepare(
            "SELECT id,code,customer_name,service,level,total,status,payment_status,created_at " +
            "FROM jp_orders ORDER BY created_at DESC LIMIT 8"
          ).all()
        ]);
        const eventCounts = {};
        for (const row of events.results || []) eventCounts[row.event_type] = Number(row.count);
        return json({
          orders: Number(orders?.orders || 0),
          newOrders: Number(orders?.newOrders || 0),
          completedOrders: Number(orders?.completedOrders || 0),
          paidRevenue: Number(orders?.paidRevenue || 0),
          pendingReviews: Number(reviews?.pendingReviews || 0),
          approvedReviews: Number(reviews?.approvedReviews || 0),
          events30days: eventCounts,
          recentOrders: recent.results || []
        });
      }
      if (resource === "audit") {
        if (user.role !== "owner") return json({ error: "Hanya pemilik" }, 403);
        const result = await env.DB.prepare(
          "SELECT action,entity,entity_id,created_at FROM jp_audit_logs ORDER BY created_at DESC LIMIT 100"
        ).all();
        return json({ rows: result.results || [] });
      }
      return json({ error: "Kategori admin tidak tersedia" }, 404);
    }

    if (resource === "orders" && request.method === "PATCH") {
      const body = await parseBody(request);
      const id = str(body.id, 80);
      if (!isUuid(id)) return json({ error: "ID pesanan tidak valid" }, 400);
      const fields = [];
      const values = [];
      if (body.status !== undefined) {
        if (!validOrderStatus.has(body.status)) return json({ error: "Status tidak valid" }, 400);
        fields.push("status=?"); values.push(body.status);
      }
      if (body.payment_status !== undefined) {
        if (!validPaymentStatus.has(body.payment_status)) return json({ error: "Status pembayaran tidak valid" }, 400);
        fields.push("payment_status=?"); values.push(body.payment_status);
      }
      if (body.total !== undefined) {
        if (!Number.isFinite(body.total) || body.total < 0 || body.total > 1000000000) {
          return json({ error: "Nominal tidak valid" }, 400);
        }
        fields.push("total=?"); values.push(Math.round(body.total));
      }
      if (body.admin_note !== undefined) {
        fields.push("admin_note=?"); values.push(str(body.admin_note, 2500));
      }
      if (!fields.length) return json({ error: "Tidak ada perubahan" }, 400);
      fields.push("updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      values.push(id);
      const row = await env.DB.prepare(
        "UPDATE jp_orders SET " + fields.join(",") +
        " WHERE id=? RETURNING id,status,payment_status,total,updated_at"
      ).bind(...values).first();
      if (!row) return json({ error: "Pesanan tidak ditemukan" }, 404);
      await audit(env, user.id, "update", "orders", id);
      return json({ ok: true, row });
    }

    if (resource === "orders" && request.method === "POST") {
      const body = await parseBody(request);
      const name = str(body.customer_name, 120);
      const service = str(body.service, 120);
      const level = str(body.level, 50);
      const deadline = str(body.deadline, 20);
      if (name.length < 2 || !service) return json({ error: "Nama dan layanan diperlukan" }, 400);
      if (deadline && !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return json({ error: "Tanggal tidak valid" }, 400);
      const id = crypto.randomUUID();
      const code = "JP-M" + Date.now().toString(36).toUpperCase() + "-" +
        String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000).padStart(5, "0");
      await env.DB.prepare(
        "INSERT INTO jp_orders(id,code,customer_name,level,service,deadline,kesepakatan,status,payment_status,source) " +
        "VALUES(?,?,?,?,?,?,?,'baru','belum_bayar','admin')"
      ).bind(id, code, name, level, service, deadline || null, str(body.kesepakatan, 3000)).run();
      await audit(env, user.id, "create", "orders", id);
      return json({ ok: true, row: { id, code } }, 201);
    }

    if (resource === "reviews" && request.method === "PATCH") {
      const body = await parseBody(request);
      const id = str(body.id, 80);
      if (!isUuid(id) || !validReviewStatus.has(body.status)) {
        return json({ error: "Review atau status tidak valid" }, 400);
      }
      const old = await env.DB.prepare(
        "SELECT order_id FROM jp_reviews WHERE id=? LIMIT 1"
      ).bind(id).first();
      if (!old) return json({ error: "Review tidak ditemukan" }, 404);
      let verified = 0;
      if (body.verified === true) {
        if (!old.order_id) return json({ error: "Verifikasi memerlukan pesanan asli yang terhubung" }, 400);
        const order = await env.DB.prepare(
          "SELECT id,status FROM jp_orders WHERE id=? LIMIT 1"
        ).bind(old.order_id).first();
        if (!order || order.status !== "selesai") {
          return json({ error: "Pesanan terkait belum selesai" }, 400);
        }
        if (body.status !== "approved") return json({ error: "Review terverifikasi harus disetujui" }, 400);
        verified = 1;
      }
      const row = await env.DB.prepare(
        "UPDATE jp_reviews SET status=?,verified=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
        "reviewed_by=? WHERE id=? RETURNING id,status,verified"
      ).bind(body.status, verified, user.id, id).first();
      await audit(env, user.id, "moderate", "reviews", id);
      return json({ ok: true, row });
    }

    if (resource === "prices" && request.method === "POST") {
      if (user.role !== "owner") return json({ error: "Hanya pemilik dapat mengubah harga" }, 403);
      const body = await parseBody(request, 65000);
      const prices = body.data;
      if (!prices || typeof prices !== "object" || Array.isArray(prices)) {
        return json({ error: "Format harga tidak valid" }, 400);
      }
      const expected = [
        "express","general","academic","proposal","internship","spss",
        "spssPackages","qualitative","transcript","formatting","proofreading","ppt","consultation"
      ];
      if (expected.some(key => !(key in prices))) return json({ error: "Kategori harga belum lengkap" }, 400);
      const serialized = JSON.stringify(prices);
      if (serialized.length > 50000 || /("__proto__"|"constructor"|"prototype")/.test(serialized)) {
        return json({ error: "Data tidak diizinkan" }, 400);
      }
      const amounts = [];
      const walk = (value, depth = 0) => {
        if (depth > 7) throw new Error("Data harga terlalu dalam");
        if (value && typeof value === "object") {
          for (const [key, item] of Object.entries(value)) {
            if (typeof item === "number") amounts.push(item);
            else walk(item, depth + 1);
          }
        }
      };
      walk(prices);
      if (amounts.length < 40 || amounts.some(value => !Number.isFinite(value) || value < 0 || value > 1e10)) {
        return json({ error: "Nilai harga tidak valid" }, 400);
      }
      const version = Number(body.version);
      if (!Number.isInteger(version) || version < 0) return json({ error: "Versi harga tidak valid" }, 400);
      const current = await env.DB.prepare(
        "SELECT version FROM jp_settings WHERE id='pricing' LIMIT 1"
      ).first();
      if (Number(current?.version || 0) !== version) {
        return json({ error: "Data harga berubah, muat ulang sebelum menyimpan" }, 409);
      }
      let saved;
      if (current) {
        saved = await env.DB.prepare(
          "UPDATE jp_settings SET data=?,version=version+1,updated_by=?," +
          "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='pricing' AND version=? RETURNING version"
        ).bind(serialized, user.id, version).first();
      } else if (version === 0) {
        saved = await env.DB.prepare(
          "INSERT INTO jp_settings(id,data,version,updated_by) VALUES('pricing',?,1,?) RETURNING version"
        ).bind(serialized, user.id).first();
      }
      if (!saved) return json({ error: "Konflik versi, muat ulang" }, 409);
      await audit(env, user.id, "update", "prices", null);
      return json({ ok: true, version: Number(saved.version) });
    }

    return json({ error: "Metode tidak tersedia" }, 405);
  } catch (error) {
    console.error(JSON.stringify({ message: "admin_api_error", error: String(error) }));
    return fail(error);
  }
}
