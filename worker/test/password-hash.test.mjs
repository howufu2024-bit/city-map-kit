// password.js 單元測試：雜湊格式、驗證、常數時間比較、升級判定、次數覆寫。
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ITERATIONS, hashPassword, needsRehash, targetIterations, timingSafeEqual, verifyPassword } from "../src/password.js";
import { b64urlDecode } from "../src/util.js";

test("H1 hashPassword 產生 16 bytes 鹽、32 bytes 雜湊、algo 為 pbkdf2-sha256、記錄 iterations；同一密碼兩次雜湊結果不同", async () => {
  const a = await hashPassword("correct horse battery", 1000);
  const b = await hashPassword("correct horse battery", 1000);
  assert.equal(a.algo, "pbkdf2-sha256");
  assert.equal(a.iterations, 1000);
  assert.equal(b64urlDecode(a.salt).length, 16);
  assert.equal(b64urlDecode(a.hash).length, 32);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
});

test("H2 verifyPassword 正確密碼為真、錯一個字元為假、NFKC 等價寫法（全形與半形）為真", async () => {
  const rec = await hashPassword("password123", 1000);
  assert.equal(await verifyPassword("password123", rec), true);
  assert.equal(await verifyPassword("password124", rec), false);
  assert.equal(await verifyPassword("", rec), false);
  assert.equal(await verifyPassword("ｐａｓｓｗｏｒｄ１２３", rec), true);
  assert.equal(await verifyPassword("password123", { ...rec, algo: "unknown" }), false);
  assert.equal(await verifyPassword("password123", { ...rec, salt: "!!!" }), false);
});

test("H3 timingSafeEqual：相同為真、長度不同為假、最後一個位元組不同為假", () => {
  assert.equal(timingSafeEqual(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 3)), true);
  assert.equal(timingSafeEqual(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2)), false);
  assert.equal(timingSafeEqual(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 4)), false);
  assert.equal(timingSafeEqual(Uint8Array.of(), Uint8Array.of()), true);
});

test("H4 needsRehash：次數低於目標或 algo 不同為真，相同為假", () => {
  assert.equal(needsRehash({ algo: "pbkdf2-sha256", iterations: 1000 }, 2000), true);
  assert.equal(needsRehash({ algo: "other", iterations: 5000 }, 1000), true);
  assert.equal(needsRehash({ algo: "pbkdf2-sha256", iterations: 2000 }, 2000), false);
  assert.equal(needsRehash({ algo: "pbkdf2-sha256", iterations: 3000 }, 2000), false);
});

test("H5 預設次數 100,000 可完成雜湊與驗證（Node 環境，只驗功能，不當效能依據）", async () => {
  assert.equal(DEFAULT_ITERATIONS, 100000);
  const rec = await hashPassword("some long passphrase", DEFAULT_ITERATIONS);
  assert.equal(rec.iterations, 100000);
  assert.equal(await verifyPassword("some long passphrase", rec), true);
  assert.equal(await verifyPassword("some long passphrasE", rec), false);
});

test("H6 PBKDF2_ITERATIONS 超出 10,000 至 100,000 範圍時忽略並使用預設值", () => {
  assert.equal(targetIterations({}), 100000);
  assert.equal(targetIterations({ PBKDF2_ITERATIONS: "50000" }), 50000);
  assert.equal(targetIterations({ PBKDF2_ITERATIONS: "10000" }), 10000);
  assert.equal(targetIterations({ PBKDF2_ITERATIONS: "9999" }), 100000);
  assert.equal(targetIterations({ PBKDF2_ITERATIONS: "100001" }), 100000);
  assert.equal(targetIterations({ PBKDF2_ITERATIONS: "abc" }), 100000);
  assert.equal(targetIterations({ PBKDF2_ITERATIONS: "50000" }, { pbkdf2Iterations: 1000 }), 1000, "測試注入優先");
});
