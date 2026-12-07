// 測試替身：用 node:sqlite（記憶體資料庫）實作 D1 的介面（prepare().bind().first()/all()/run()、batch），並套用 migrations/ 下的 SQL。
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 套用單一遷移檔：包在交易內（D1 的遷移也是一個交易；PRAGMA defer_foreign_keys 只在交易內有效）
export function applyMigration(db, path) {
  db.exec("BEGIN");
  try {
    db.exec(readFileSync(path, "utf8"));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// migrationsDir：預設是高雄站庫（migrations/）；名冊庫用 "../migrations-directory/"
// opts.upTo：只套用檔名（不含副檔名）小於等於此值的遷移，例如 "0005_visit_reconfirm"；預設全部套用
export function makeD1(migrationsDir = "../migrations/", opts = {}) {
  const dir = fileURLToPath(new URL(migrationsDir, import.meta.url));
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    if (opts.upTo && f.replace(/\.sql$/, "") > opts.upTo) continue;
    applyMigration(db, dir + f);
  }
  const wrap = (sql, params = []) => ({
    bind: (...p) => wrap(sql, p),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: db.prepare(sql).run(...params).changes } }),
  });
  return {
    prepare: (sql) => wrap(sql),
    // D1 的 batch 是一個交易：任何一句失敗全部回滾
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    raw: db,
  };
}
