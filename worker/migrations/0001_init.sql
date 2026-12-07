-- 登入與使用者功能的 D1 結構（wrangler d1 migrations 格式）。
-- 時間欄位一律為毫秒時間戳（INTEGER）。不收 email（維護者決定 L4），所以 users 沒有 email 欄位。

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('line', 'google', 'mock')),
  provider_sub TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  UNIQUE (provider, provider_sub)
);

-- id 存工作階段 cookie 值的 SHA-256 雜湊（十六進位），資料庫外洩也無法冒用
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

-- OAuth 登入進行中的暫存：10 分鐘有效、用過即刪
CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  provider TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_oauth_states_created ON oauth_states (created_at);

CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  category TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'publishing', 'published', 'failed')),
  review_note TEXT,
  poi_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_at INTEGER
);
CREATE INDEX idx_submissions_user ON submissions (user_id, created_at);
CREATE INDEX idx_submissions_status ON submissions (status, created_at);

CREATE TABLE favorites (
  user_id TEXT NOT NULL REFERENCES users (id),
  poi_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, poi_id)
);

-- 集章：格式對應 web/js/stamps-core.js（區名、蓋章時間 t、題目 id q）
CREATE TABLE stamps (
  user_id TEXT NOT NULL REFERENCES users (id),
  district TEXT NOT NULL,
  t INTEGER NOT NULL,
  q TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, district)
);

CREATE TABLE trips (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  title TEXT NOT NULL,
  stops TEXT NOT NULL,
  share_token TEXT NOT NULL UNIQUE,
  visibility TEXT NOT NULL DEFAULT 'link' CHECK (visibility IN ('link', 'pending', 'public', 'rejected')),
  review_note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_trips_user ON trips (user_id, created_at);
CREATE INDEX idx_trips_visibility ON trips (visibility, updated_at);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_audit_created ON audit_log (created_at);

-- 速率限制計數（固定視窗）：key 例如 "w:使用者id"、"sub:使用者id:2026-10-28"
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
