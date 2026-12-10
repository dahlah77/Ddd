import {
  json, parseBody, sameOrigin, str, rateLimit, fail
} from "./_lib.js";

const allowedEvents = new Set([
  "page_view","whatsapp_click","instagram_click","calculator_use",
  "order_open","order_submit","review_submit","price_view"
]);

export async function onRequest({ request, env }) {
  try {
    const url = new URL(request.url);
    const resource = url.searchParams.get("resource") || "status";

    if (!env.DB) return json({ database: false, enabled: false }, 503);

    if (request.method === "GET") {
      if (resource === "status") {
        return json({
          database: true,
          enabled: env.JP_PUBLIC_WRITE_ENABLED === "true"
        });
      }
      if (resource === "prices") {
        const row = await env.DB.prepare(
          "SELECT data,version FROM jp_settings WHERE id='pricing' LIMIT 1"
        ).first();
        if (!row) return json(null, 204);
        return json({ prices: JSON.parse(row.data), version: row.version });
      }
      if (resource === "reviews") {
        const result = await env.DB.prepare(
          "SELECT id,name,institution,level,service,rating,text,verified,created_at " +
          "FROM jp_reviews WHERE status='approved' ORDER BY created_at DESC LIMIT 60"
        ).all();
        return json({ rows: result.results || [] });
      }
      return json({ error: "Tidak ditemukan" }, 404);
    }

    if (request.method !== "POST") return json({ error: "Metode tidak tersedia" }, 405);
    if (!sameOrigin(request)) return json({ error: "Permintaan lintas situs ditolak" }, 403);
    if (env.JP_PUBLIC_WRITE_ENABLED !== "true") {
      return json({ error: "Penerimaan data online belum diaktifkan" }, 503);
    }

    const body = await parseBody(request, 10000);

    if (resource === "event") {
      if (!allowedEvents.has(body.event_type)) return json({ error: "Kategori aktivitas tidak dikenal" }, 400);
      if (!await rateLimit(env, request, "public-events", 100, 3600)) {
        return json({ error: "Terlalu banyak aktivitas" }, 429);
      }
      await env.DB.prepare(
        "INSERT INTO jp_events(event_type,source) VALUES(?,?)"
      ).bind(body.event_type, str(body.source, 30) || "website").run();
      return json({ ok: true }, 201);
    }

    if (resource === "reviews") {
      if (!await rateLimit(env, request, "public-reviews", 3, 86400)) {
        return json({ error: "Batas pengiriman review tercapai" }, 429);
      }
      const name = str(body.name, 100);
      const institution = str(body.institution, 120);
      const level = str(body.level, 40);
      const service = str(body.service, 100);
      const reviewText = str(body.text, 1200);
      const rating = Number(body.rating);
      if (name.length < 2 || reviewText.length < 10 ||
          !Number.isInteger(rating) || rating < 1 || rating > 5) {
        return json({ error: "Lengkapi nama, rating, dan review minimal 10 karakter" }, 400);
      }
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO jp_reviews(id,name,institution,level,service,rating,text,status,verified) " +
        "VALUES(?,?,?,?,?,?,?,'pending',0)"
      ).bind(id, name, institution, level, service, rating, reviewText).run();
      return json({ ok: true, id, status: "pending" }, 201);
    }

    if (resource === "orders") {
      if (!await rateLimit(env, request, "public-orders", 6, 3600)) {
        return json({ error: "Terlalu banyak permintaan" }, 429);
      }
      const name = str(body.name, 120);
      const level = str(body.level, 50);
      const service = str(body.service, 120);
      const agreement = str(body.kesepakatan, 3000);
      const deadline = str(body.deadline, 20);
      if (name.length < 2 || !service || agreement.length < 8 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(deadline) ||
          Number.isNaN(new Date(deadline + "T00:00:00Z").getTime())) {
        return json({ error: "Data pesanan perlu dilengkapi" }, 400);
      }
      const requestedCode = str(body.code, 30);
      const code = /^JP-\d{4}-\d{5}$/.test(requestedCode)
        ? requestedCode
        : "JP-" + new Date().getFullYear() + "-" + String(crypto.getRandomValues(new Uint32Array(1))[0] % 90000 + 10000);
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO jp_orders(id,code,customer_name,level,service,deadline,kesepakatan,status,payment_status,source) " +
        "VALUES(?,?,?,?,?,?,?,'baru','belum_bayar','website')"
      ).bind(id, code, name, level, service, deadline, agreement).run();
      return json({ ok: true, id, code }, 201);
    }

    return json({ error: "Kategori tidak dikenal" }, 404);
  } catch (error) {
    console.error(JSON.stringify({ message: "public_api_error", error: String(error) }));
    return fail(error);
  }
}
