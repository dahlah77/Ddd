const encoder = new TextEncoder();
const COOKIE_NAME = "__Host-jp-session";

export function json(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin"
  });
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  if (status === 204 || status === 304) return new Response(null, { status, headers });
  return new Response(JSON.stringify(data), { status, headers });
}

export function text(value, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff"
  });
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  return new Response(value, { status, headers });
}

export function str(value, max = 300) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function isUuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export async function parseBody(request, maxBytes = 16000) {
  const contentType = request.headers.get("Content-Type") || "";
  if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
    throw Object.assign(new Error("JSON diperlukan"), { status: 415 });
  }
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > maxBytes) throw Object.assign(new Error("Data terlalu besar"), { status: 413 });
  const raw = await request.text();
  if (raw.length > maxBytes) throw Object.assign(new Error("Data terlalu besar"), { status: 413 });
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Format JSON tidak valid"), { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Format data tidak valid"), { status: 400 });
  }
  return body;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function base64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function base64url(bytes) {
  return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function constantTimeEqual(left, right) {
  const [a, b] = await Promise.all([sha256Hex(String(left || "")), sha256Hex(String(right || ""))]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0 && String(left || "").length === String(right || "").length;
}

export async function rateLimit(env, request, action, max, seconds, identity = null) {
  if (!env.RATE_LIMIT_SECRET) throw Object.assign(new Error("Rate limit belum dikonfigurasi"), { status: 503 });
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const scope = identity
    ? "identity:" + action + ":" + String(identity).toLowerCase().slice(0, 254)
    : "ip:" + action + ":" + ip;
  const key = await hmacHex(env.RATE_LIMIT_SECRET, scope);
  const row = await env.DB.prepare(
    "INSERT INTO jp_rate_limits(key,hits,reset_at) VALUES(?,1,unixepoch()+?) " +
    "ON CONFLICT(key) DO UPDATE SET " +
    "hits=CASE WHEN jp_rate_limits.reset_at<=unixepoch() THEN 1 ELSE jp_rate_limits.hits+1 END, " +
    "reset_at=CASE WHEN jp_rate_limits.reset_at<=unixepoch() THEN unixepoch()+? ELSE jp_rate_limits.reset_at END " +
    "RETURNING hits"
  ).bind(key, seconds, seconds).first();
  return Number(row?.hits || 0) <= max;
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const iterations = 120000;
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    256
  );
  return "pbkdf2$" + iterations + "$" + base64(salt) + "$" + base64(new Uint8Array(bits));
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 250000) return false;
  let salt, expected;
  try {
    salt = fromBase64(parts[2]);
    expected = fromBase64(parts[3]);
  } catch {
    return false;
  }
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    256
  ));
  if (bits.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
  return diff === 0;
}

function base32Encode(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = String(input || "").toUpperCase().replace(/=+$/g, "").replace(/\s/g, "");
  let bits = 0;
  let value = 0;
  const output = [];
  for (const char of clean) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error("Secret TOTP tidak valid");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(output);
}

export function newTotpSecret() {
  return base32Encode(randomBytes(20));
}

async function totpAt(secret, counter) {
  const key = await crypto.subtle.importKey(
    "raw",
    base32Decode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const buffer = new ArrayBuffer(8);
  new DataView(buffer).setBigUint64(0, BigInt(counter), false);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, buffer));
  const offset = mac[mac.length - 1] & 15;
  const binary = ((mac[offset] & 127) << 24) |
    ((mac[offset + 1] & 255) << 16) |
    ((mac[offset + 2] & 255) << 8) |
    (mac[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, "0");
}

export async function verifyTotp(secret, suppliedCode) {
  if (!/^\d{6}$/.test(String(suppliedCode || ""))) return false;
  const counter = Math.floor(Date.now() / 30000);
  for (const drift of [-1, 0, 1]) {
    const expected = await totpAt(secret, counter + drift);
    if (await constantTimeEqual(expected, suppliedCode)) return true;
  }
  return false;
}

function readCookies(header) {
  const cookies = {};
  for (const item of String(header || "").split(";")) {
    const index = item.indexOf("=");
    if (index < 1) continue;
    const name = item.slice(0, index).trim();
    const value = item.slice(index + 1).trim();
    cookies[name] = value;
  }
  return cookies;
}

export function sessionCookie(token, maxAge) {
  return COOKIE_NAME + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + maxAge;
}

export function clearSessionCookie() {
  return COOKIE_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
}

export async function createSession(env, userId, mfaLevel = 1) {
  const token = base64url(randomBytes(32));
  const id = await sha256Hex(token);
  const lifetime = mfaLevel === 2 ? 7 * 86400 : 10 * 60;
  await env.DB.prepare(
    "INSERT INTO jp_sessions(id,user_id,mfa_level,expires_at) VALUES(?,?,?,unixepoch()+?)"
  ).bind(id, userId, mfaLevel, lifetime).run();
  return { token, id, lifetime };
}

export async function getSession(request, env) {
  const token = readCookies(request.headers.get("Cookie"))[COOKIE_NAME];
  if (!token || token.length < 32 || token.length > 128) return null;
  const id = await sha256Hex(token);
  const row = await env.DB.prepare(
    "SELECT s.id AS session_id,s.mfa_level,s.expires_at,u.id,u.email,u.role,u.active,u.totp_secret,u.totp_enabled " +
    "FROM jp_sessions s JOIN jp_admin_users u ON u.id=s.user_id " +
    "WHERE s.id=? AND s.expires_at>unixepoch() AND u.active=1 LIMIT 1"
  ).bind(id).first();
  return row || null;
}

export async function removeSession(env, sessionId) {
  if (sessionId) await env.DB.prepare("DELETE FROM jp_sessions WHERE id=?").bind(sessionId).run();
}

export async function audit(env, actorId, action, entity, entityId = null) {
  try {
    await env.DB.prepare(
      "INSERT INTO jp_audit_logs(actor_id,action,entity,entity_id) VALUES(?,?,?,?)"
    ).bind(actorId || null, action, entity, entityId || null).run();
  } catch (error) {
    console.error(JSON.stringify({ message: "audit_write_failed", error: String(error) }));
  }
}

export function fail(error) {
  const status = [400,401,403,404,405,409,413,415,429,503].includes(error?.status) ? error.status : 500;
  const message = status === 500 ? "Terjadi kesalahan server" : (error?.message || "Permintaan gagal");
  return json({ error: message }, status);
}

export const validOrderStatus = new Set(["baru","diproses","revisi","selesai","dibatalkan"]);
export const validPaymentStatus = new Set(["belum_bayar","dp","lunas"]);
export const validReviewStatus = new Set(["pending","approved","rejected"]);
