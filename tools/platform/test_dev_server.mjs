// dev-server.mjs 的 ROOT 環境變數：指定目錄為根，路徑逃逸被擋下。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVER = path.join(ROOT, "tools", "dev-server.mjs");
const PORT = 8959;

const get = (p) => new Promise((resolve, reject) => {
  // 以 http.request 的 path 原樣送出，避免 URL 正規化吃掉 ..
  const req = http.request({ host: "127.0.0.1", port: PORT, path: p, method: "GET" }, (res) => {
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (c) => { body += c; });
    res.on("end", () => resolve({ status: res.statusCode, body }));
  });
  req.on("error", reject);
  req.end();
});

test("ROOT 指定暫存目錄：GET /a.txt 回 200 與內容；/../x 與 /%2e%2e/x 回 403 或 404", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-server-"));
  fs.writeFileSync(path.join(dir, "a.txt"), "hello-root");
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, ROOT: dir, PORT: String(PORT) }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("伺服器未在 10 秒內啟動")), 10000);
      child.stdout.on("data", (d) => { if (String(d).includes("dev server")) { clearTimeout(t); resolve(); } });
      child.on("exit", (c) => { clearTimeout(t); reject(new Error(`伺服器提早結束 ${c}`)); });
    });
    const ok = await get("/a.txt");
    assert.equal(ok.status, 200);
    assert.equal(ok.body, "hello-root");
    for (const p of ["/../x", "/%2e%2e/x", "/..%2fx"]) {
      const r = await get(p);
      assert.ok(r.status === 403 || r.status === 404, `${p} 回 ${r.status}`);
    }
    assert.equal((await get("/missing.txt")).status, 404);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
