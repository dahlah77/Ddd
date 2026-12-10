-- Joki Pelaihari V2 — Cloudflare D1 / SQLite schema
CREATE TABLE IF NOT EXISTS jp_admin_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (totp_enabled IN (0,1)),
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner','staff')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login TEXT
);
CREATE TABLE IF NOT EXISTS jp_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES jp_admin_users(id) ON DELETE CASCADE,
  mfa_level INTEGER NOT NULL DEFAULT 1 CHECK (mfa_level IN (1,2)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at INTEGER NOT NULL,
  last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS jp_orders (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL CHECK (length(customer_name) BETWEEN 2 AND 120),
  level TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL,
  deadline TEXT,
  kesepakatan TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'baru' CHECK (status IN ('baru','diproses','revisi','selesai','dibatalkan')),
  payment_status TEXT NOT NULL DEFAULT 'belum_bayar' CHECK (payment_status IN ('belum_bayar','dp','lunas')),
  total INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
  admin_note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'website',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS jp_reviews (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  institution TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 10 AND 1200),
  order_id TEXT REFERENCES jp_orders(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0,1)),
  reviewed_by TEXT REFERENCES jp_admin_users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS jp_settings (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by TEXT REFERENCES jp_admin_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS jp_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL CHECK (event_type IN ('page_view','whatsapp_click','instagram_click','calculator_use','order_open','order_submit','review_submit','price_view')),
  source TEXT NOT NULL DEFAULT 'website',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS jp_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT REFERENCES jp_admin_users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS jp_rate_limits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL DEFAULT 1,
  reset_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jp_sessions_expiry_idx ON jp_sessions(expires_at);
CREATE INDEX IF NOT EXISTS jp_sessions_user_idx ON jp_sessions(user_id);
CREATE INDEX IF NOT EXISTS jp_orders_created_idx ON jp_orders(created_at DESC);
CREATE INDEX IF NOT EXISTS jp_orders_status_idx ON jp_orders(status,payment_status);
CREATE INDEX IF NOT EXISTS jp_reviews_status_idx ON jp_reviews(status,created_at DESC);
CREATE INDEX IF NOT EXISTS jp_events_type_idx ON jp_events(event_type,created_at DESC);
CREATE INDEX IF NOT EXISTS jp_audit_created_idx ON jp_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS jp_rate_limits_reset_idx ON jp_rate_limits(reset_at);
