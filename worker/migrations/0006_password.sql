-- 第 3 階段：帳號密碼登入（設計見 doc/plan-phase3-password-login-20261127.md 第二節）。
-- 重建 users 表：provider CHECK 加入 'password'，新增 role 欄位。既有資料原值複製，id 不變，子表外鍵不需改動。
-- 套用正式 D1 前必須先備份（wrangler d1 export），本階段只在本機套用。

-- D1 強制外鍵：延後到交易結束才檢查（重建表的標準做法；部署前再對照 Cloudflare 官方文件原文）
PRAGMA defer_foreign_keys = true;

-- 與計畫第二節的差異（實測結果）：計畫寫「建 users_new、複製、DROP users、RENAME」，但 SQLite 的 DROP TABLE 會對子表
-- 產生延後違規計數，而 RENAME 不會抵銷它，交易結束時 COMMIT 失敗（FOREIGN KEY constraint failed）。
-- 改為「暫存舊資料、DROP、重建 users、從暫存表寫回」：寫回父列時計數歸零，COMMIT 通過，結果表結構與計畫相同。
CREATE TABLE users_old AS SELECT * FROM users;
DROP TABLE users;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('line', 'google', 'mock', 'password')),
  provider_sub TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  UNIQUE (provider, provider_sub)
);

INSERT INTO users (id, provider, provider_sub, display_name, avatar_url, created_at, deleted_at, role)
SELECT id, provider, provider_sub, display_name, avatar_url, created_at, deleted_at, 'member' FROM users_old;

DROP TABLE users_old;
CREATE INDEX idx_users_role ON users (role);

-- 帳密憑證：一個使用者最多一組。hash、salt 為 base64url；algo 與 iterations 每筆各自記錄，之後可升級
CREATE TABLE password_credentials (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  username TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  algo TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 管理員產生的一次性重設碼：只存 SHA-256（十六進位），用過即刪
CREATE TABLE password_resets (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_password_resets_user ON password_resets (user_id);

-- 登入方式與註冊方式設定：單列（id 固定為 1）
CREATE TABLE auth_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  methods TEXT NOT NULL DEFAULT '["password","line","google"]',
  registration TEXT NOT NULL DEFAULT 'turnstile' CHECK (registration IN ('closed', 'turnstile', 'open')),
  setup_done INTEGER NOT NULL DEFAULT 0 CHECK (setup_done IN (0, 1)),
  updated_at INTEGER NOT NULL
);
INSERT INTO auth_settings (id, updated_at) VALUES (1, 0);
