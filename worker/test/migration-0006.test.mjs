// 遷移 0006（帳號密碼登入）演練：先套用 0001 至 0005 並寫入資料，再套用 0006，確認既有資料原封不動。
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { applyMigration, makeD1 } from "./d1.mjs";
import { setupApp, ORIGIN } from "./app-helpers.mjs";

const M6 = fileURLToPath(new URL("../migrations/0006_password.sql", import.meta.url));
const TABLES = ["users", "sessions", "submissions", "favorites", "stamps", "trips", "visits", "visit_routes"];

// 建出「0005 版本」的庫並寫入各子表資料
function seeded() {
  const d1 = makeD1("../migrations/", { upTo: "0005_visit_reconfirm" });
  const db = d1.raw;
  const u = db.prepare("INSERT INTO users (id, provider, provider_sub, display_name, avatar_url, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  u.run("u-line", "line", "Uline1", "阿明", "https://profile.line-scdn.net/abc", 1000, null);
  u.run("u-google", "google", "g-123", "小花", null, 2000, null);
  u.run("u-mock", "mock", "boss", "老闆", null, 3000, null);
  u.run("u-del", "line", "deleted:u-del", "已刪除的使用者", null, 4000, 5000);
  db.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)").run("sess-hash-1", "u-line", 1, 9e12, 1);
  db.prepare("INSERT INTO submissions (id, user_id, name, address, category, source_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("s1", "u-google", "某店", "高雄市某路 1 號", "cafe", "https://maps.google.com/?q=x", 1, 1);
  db.prepare("INSERT INTO favorites (user_id, poi_id, created_at) VALUES (?, ?, ?)").run("u-line", "kh-0001", 1);
  db.prepare("INSERT INTO stamps (user_id, district, t, q) VALUES (?, ?, ?, ?)").run("u-line", "新興區", 1, "q1");
  db.prepare("INSERT INTO trips (id, user_id, title, stops, share_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("t1", "u-google", "一日", "[]", "tok1", 1, 1);
  db.prepare("INSERT INTO visits (user_id, poi, t, s) VALUES (?, ?, ?, ?)").run("u-line", "kh-0001", 1, "");
  db.prepare("INSERT INTO visit_routes (user_id, route, t) VALUES (?, ?, ?)").run("u-line", "r1", 1);
  return d1;
}
const count = (db, t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;

test("M1 套用 0001 至 0005 並寫入各表資料後套用 0006：各表筆數不變，users 逐欄相等，foreign_key_check 為空", () => {
  const d1 = seeded();
  const db = d1.raw;
  const before = Object.fromEntries(TABLES.map((t) => [t, count(db, t)]));
  const usersBefore = db.prepare("SELECT * FROM users ORDER BY id").all();
  assert.equal(before.users, 4);
  applyMigration(db, M6);
  for (const t of TABLES) assert.equal(count(db, t), before[t], `${t} 筆數`);
  const usersAfter = db.prepare("SELECT * FROM users ORDER BY id").all();
  for (let i = 0; i < usersBefore.length; i++) {
    const { role, ...rest } = usersAfter[i];
    assert.deepEqual(rest, { ...usersBefore[i] });
    assert.equal(role, "member");
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  // 外鍵仍然有效：子表指向不存在的使用者會被擋
  assert.throws(() => db.prepare("INSERT INTO favorites (user_id, poi_id, created_at) VALUES ('nobody', 'kh-0009', 1)").run());
});

test("M2 0006 之後既有使用者 role 皆為 member，provider CHECK 接受 password、拒絕未知值", () => {
  const d1 = seeded();
  applyMigration(d1.raw, M6);
  assert.equal(d1.raw.prepare("SELECT COUNT(*) n FROM users WHERE role = 'member'").get().n, 4);
  const ins = (provider, role = "member") => d1.raw.prepare("INSERT INTO users (id, provider, provider_sub, display_name, created_at, role) VALUES (?, ?, ?, 'x', 1, ?)").run(crypto.randomUUID(), provider, "s", role);
  ins("password");
  assert.throws(() => ins("facebook"));
  assert.throws(() => ins("password", "superuser"));
  // 唯一鍵與索引保留
  assert.throws(() => d1.raw.prepare("INSERT INTO users (id, provider, provider_sub, display_name, created_at) VALUES ('dup', 'line', 'Uline1', 'x', 1)").run());
  assert.ok(d1.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_users_role'").get());
});

test("M3 0006 之後既有 LINE 使用者的工作階段 cookie 仍可讀 /api/me，is_admin 依 ADMIN_IDS 判定不變", async () => {
  const a = await setupApp();
  const line = await a.start("line");
  assert.equal(line.status, 302);
  // 以模擬登入建立 boss（ADMIN_IDS）與一般使用者，兩者的 role 欄位皆為預設 member
  const boss = await a.loginAs("boss", "老闆");
  const alice = await a.loginAs("alice", "愛麗絲");
  const rb = await a.call("GET", "/api/me", { cookie: boss });
  const ra = await a.call("GET", "/api/me", { cookie: alice });
  assert.equal(rb.json.is_admin, true);
  assert.equal(ra.json.is_admin, false);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin'").get().n, 0);
  // 從 0005 升級的庫：舊工作階段 cookie 值對應的雜湊列升級後仍可讀
  const d1 = makeD1("../migrations/", { upTo: "0005_visit_reconfirm" });
  const { sha256Hex } = await import("../src/util.js");
  d1.raw.prepare("INSERT INTO users (id, provider, provider_sub, display_name, created_at) VALUES ('u1', 'line', 'Ux', '阿明', 1)").run();
  d1.raw.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen) VALUES (?, 'u1', 1, ?, 1)").run(await sha256Hex("old-cookie-token"), a.now() + 1e9);
  applyMigration(d1.raw, M6);
  const { getSessionUser } = await import("../src/session.js");
  const req = new Request("https://worker.test/api/me", { headers: { cookie: "__Host-khmap_sid=old-cookie-token", origin: ORIGIN } });
  const u = await getSessionUser(d1, req, a.now());
  assert.equal(u.id, "u1");
  assert.equal(u.role, "member");
});

test("M4 auth_settings 預設一列：methods 含 password、line、google，registration 為 turnstile，setup_done 為 0", () => {
  const d1 = seeded();
  applyMigration(d1.raw, M6);
  const rows = d1.raw.prepare("SELECT * FROM auth_settings").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 1);
  assert.deepEqual(JSON.parse(rows[0].methods), ["password", "line", "google"]);
  assert.equal(rows[0].registration, "turnstile");
  assert.equal(rows[0].setup_done, 0);
  assert.throws(() => d1.raw.prepare("INSERT INTO auth_settings (id, updated_at) VALUES (2, 0)").run());
});
