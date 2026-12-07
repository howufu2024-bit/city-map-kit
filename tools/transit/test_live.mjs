// 驗證即時到站看板的解析與退回（web/js/transit-live-core.js、transit-source.js；不 import three，零依賴，Node 18+）。
// 用法：node --test tools/transit/test_live.mjs（或 node tools/transit/test_live.mjs）
// 樣本 fixtures/transit-night-20261028.json 是 2026-10-28 01:36 從高雄站 Worker 的 /api/transit 取得的實際回應（營運時段外）。
// 營運時段內的樣本沒有真實回應可用：以真實樣本的站號與終點為骨架，另行合成分鐘數（下面 daytime()，標明為合成）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseLive, liveUsable, liveArrivals, isLocalHost, SYSTEM_OF, systemInService, loopOrientation } from "../../web/js/transit-live-core.js";
import { LiveSource, ScheduleSource, createTransitSource } from "../../web/js/transit-source.js";
import { buildTimetable, trainsAt, arrivalsAt } from "../../web/js/transit-core.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const real = JSON.parse(fs.readFileSync(path.join(here, "fixtures/transit-night-20261028.json"), "utf8"));
const sch = JSON.parse(fs.readFileSync(path.resolve(here, "../../data/transit/schedule.json"), "utf8"));
const tt = buildTimetable(sch);
const schedRefs = new Set(Object.values(sch.lines).flatMap((l) => l.stations.map((s) => s.ref)));
const LIVE_STALE_SEC = 120; // 規格值：2 分鐘，刻意不從模組匯入，改壞模組才驗得出來
const clock = { sec: 12 * 3600, dow: 3 };

// 合成的營運時段樣本：複製真實樣本，每個 KRTC 站的兩列分別給 3 與 9 分鐘，輕軌改為正常狀態 2、6 分鐘，TDX 時間設為與 Worker 時間相同
function daytime(t0 = 1_800_000_000_000) {
  const j = JSON.parse(JSON.stringify(real));
  j.updated = t0;
  const iso = new Date(t0).toISOString();
  const seen = new Map();
  for (const sys of ["KRTC", "KLRT"]) {
    for (const r of j.systems[sys]) {
      r.updated = iso;
      const k = `${r.station}>${r.dest}`;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      if (sys === "KLRT") {
        r.status = 0;
        r.min = n === 0 ? 2 : 6;
      } else if (r.status === 0) r.min = n === 0 ? 9 : 3; // 故意先 9 後 3，驗證排序
    }
  }
  return j;
}

test("真實樣本：站號全部對得上班表、線別只有 R / O / C", () => {
  const rows = [...real.systems.KRTC, ...real.systems.KLRT];
  assert.equal(real.systems.KRTC.length, 78);
  assert.equal(real.systems.KLRT.length, 76);
  for (const r of rows) assert.ok(schedRefs.has(r.station), `站號 ${r.station} 不在班表`);
  assert.deepEqual([...new Set(rows.map((r) => r.line))].sort(), ["C", "O", "R"]);
  assert.ok(real.systems.KLRT.every((r) => r.line === "C"));
  assert.ok(Object.keys(real.arrivals).every((k) => schedRefs.has(k)));
  // 站號前綴決定所屬系統
  assert.equal(SYSTEM_OF("C12"), "KLRT");
  assert.equal(SYSTEM_OF("R10"), "KRTC");
  assert.equal(SYSTEM_OF("O5"), "KRTC");
  assert.equal(SYSTEM_OF("OT1"), "KRTC");
  assert.equal(SYSTEM_OF("RK1"), "KRTC");
});

test("真實樣本（營運時段外）：紅橘線是 0 分鐘佔位值、輕軌全部未發車，兩者都不採用", () => {
  const p = parseLive(real, Date.now());
  assert.ok(p);
  assert.equal(p.systems.KRTC.ok, false);
  assert.equal(p.systems.KRTC.reason, "placeholder-zero");
  assert.ok(p.systems.KRTC.zeroRatio > 0.5);
  assert.equal(p.systems.KLRT.ok, false);
  assert.equal(p.systems.KLRT.reason, "no-usable-rows");
  for (const ref of ["R10", "O5", "O1", "C1", "C20"]) assert.equal(liveUsable(p, ref, Date.now()), false);
  assert.equal(liveArrivals(p, "O5", Date.now(), clock.sec), null);
});

test("合成營運時段樣本：每站每終點只留最近一班、依分鐘排序、欄位比照班表", () => {
  const j = daytime();
  const p = parseLive(j, j.updated);
  const now = j.updated + 1000;
  assert.equal(p.systems.KRTC.ok, true);
  assert.equal(p.systems.KLRT.ok, true);
  const o11 = liveArrivals(p, "O11", now, clock.sec);
  assert.equal(o11.length, 1);
  assert.equal(o11[0].line, "O");
  assert.equal(o11[0].toward, "大寮");
  assert.equal(o11[0].wait, 3 * 60 - 1); // 取較小的 3 分鐘，扣掉收到後經過的 1 秒
  assert.equal(o11[0].dwelling, false);
  assert.equal(o11[0].live, true);
  for (const k of ["line", "dir", "label", "toward", "wait", "dwelling", "at"]) assert.ok(k in o11[0], `缺欄位 ${k}`);
  // 美麗島兩個站號各自有兩個方向
  assert.deepEqual(liveArrivals(p, "O5", now, clock.sec).map((a) => a.toward).sort(), ["哈瑪星", "大寮"]);
  assert.ok(liveArrivals(p, "R10", now, clock.sec).length >= 1);
  // 輕軌沒有方向資訊：最多兩班，不帶 toward
  const c = liveArrivals(p, "C5", now, clock.sec);
  assert.equal(c.length, 2);
  assert.ok(c.every((a) => a.line === "C" && a.toward === "" && a.dir === "" && a.label === ""));
  assert.ok(c[0].wait <= c[1].wait);
  // 每個班表車站都有即時資料或明確判為沒有（不會拋錯）
  for (const ref of schedRefs) assert.doesNotThrow(() => liveArrivals(p, ref, now, clock.sec));
});

test("min = 0 為停靠中；其餘最短顯示 1 分鐘；進站狀態不受經過秒數影響", () => {
  const j = daytime();
  // 讓 O7 往大寮其中一班為 0
  const rows = j.systems.KRTC.filter((r) => r.station === "O7" && r.dest === "OT1");
  rows[0].min = 0;
  const p = parseLive(j, j.updated);
  const a = liveArrivals(p, "O7", j.updated + 20_000, clock.sec).find((x) => x.toward === "大寮");
  assert.equal(a.dwelling, true);
  assert.equal(a.wait, 0);
  const q = parseLive(daytime(), j.updated);
  const b = liveArrivals(q, "O11", j.updated + 100_000, clock.sec)[0]; // 3 分鐘預估，過了 100 秒
  assert.equal(b.wait, 80);
  const j1 = daytime();
  j1.systems.KRTC.filter((r) => r.station === "O11").forEach((r) => (r.min = 1));
  const c = liveArrivals(parseLive(j1, j1.updated), "O11", j1.updated + 100_000, clock.sec)[0]; // 預估 1 分鐘已過，最短 60 秒，不出現 0 或負數
  assert.equal(c.wait, 60);
  assert.equal(c.dwelling, false);
});

test("過期：看板 TDX 時間比 Worker 時間舊 2 分鐘以上、或收到後本機超過 2 分鐘，都退回", () => {
  const j = daytime();
  const t0 = j.updated;
  const old = new Date(t0 - (LIVE_STALE_SEC + 5) * 1000).toISOString();
  for (const r of j.systems.KRTC) r.updated = old;
  const p = parseLive(j, t0);
  assert.equal(p.systems.KRTC.ok, false);
  assert.equal(p.systems.KRTC.reason, "stale");
  assert.equal(liveUsable(p, "O11", t0), false);
  assert.equal(liveUsable(p, "C5", t0), true); // 輕軌的時間是新的，不受紅橘線影響
  const q = parseLive(daytime(), t0);
  assert.equal(liveUsable(q, "O11", t0 + (LIVE_STALE_SEC - 1) * 1000), true);
  assert.equal(liveUsable(q, "O11", t0 + (LIVE_STALE_SEC + 1) * 1000), false);
  // 使用者裝置時鐘快慢不影響：收到時間以 receivedAt 為準，只看收到後經過多久
  const skew = parseLive(daytime(), t0 + 3_600_000);
  assert.equal(liveUsable(skew, "O11", t0 + 3_600_000 + 1000), true);
});

test("格式不符一律回傳 null", () => {
  for (const bad of [null, undefined, 1, "x", [], {}, { updated: "no" }, { updated: 1 }, { updated: NaN, systems: {} }, { updated: 1, systems: { KRTC: "x" } }]) {
    assert.equal(parseLive(bad, 0), null, JSON.stringify(bad));
  }
  // 列內容壞掉：略過壞列、不拋錯
  const j = daytime();
  j.systems.KRTC.push(null, 5, { station: 7 }, { station: "O1", status: 0, min: "8" });
  assert.doesNotThrow(() => parseLive(j, j.updated));
  // 只有 Worker 已轉好的 arrivals 也能用
  const only = parseLive({ updated: 5, arrivals: { O5: [{ line: "O", toward: "大寮", wait: 120 }] } }, 5);
  assert.equal(liveArrivals(only, "O5", 5, 0)[0].wait, 120);
});

// ── LiveSource：假的 fetch ──
const stubFallback = () => {
  const s = new ScheduleSource(tt);
  return s;
};
const resp = (obj, ok = true, status = 200) => ({ ok, status, json: async () => obj });
// 兩個系統都讀一次（假 fetch 回傳同一份兩系統資料）
const loadAll = async (src) => (await src.load("KRTC"), await src.load("KLRT"));
const quiet = () => {
  const calls = [];
  const orig = { error: console.error, warn: console.warn };
  console.error = (...a) => calls.push(a);
  console.warn = (...a) => calls.push(a);
  return { calls, restore: () => Object.assign(console, orig) };
};

test("LiveSource：成功後採用即時資料，列車位置仍用班表", async () => {
  const j = daytime();
  const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl: async () => resp(j), now: () => j.updated + 500 });
  assert.equal(await src.load("KRTC"), true);
  assert.equal(src.isLive("O11", true), true);
  assert.equal(src.isLive("O11", false), false); // 模擬時刻不採用
  const live = src.getArrivals("O11", clock, true);
  assert.equal(live[0].live, true);
  const sched = src.getArrivals("O11", clock, false);
  assert.ok(sched.every((a) => !a.live));
  assert.deepEqual(src.getTrains(clock), src.fallback.getTrains(clock));
});

test("LiveSource：失敗、逾時、CORS、壞格式、過期都退回班表，不拋錯、不寫主控台", async () => {
  const q = quiet();
  try {
    const cases = {
      "HTTP 500": async () => resp({}, false, 500),
      "HTTP 503 含錯誤內文": async () => resp({ error: "TDX 金鑰未設定" }, false, 503),
      "CORS（fetch 拋 TypeError）": async () => {
        throw new TypeError("Failed to fetch");
      },
      "逾時（AbortError）": async () => {
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      },
      "JSON 壞掉": async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token"); } }),
      "格式不符": async () => resp({ hello: "world" }),
      "營運時段外佔位值": async () => resp(real),
    };
    for (const [name, fetchImpl] of Object.entries(cases)) {
      const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl, now: () => real.updated });
      assert.equal(await src.load("KRTC"), false, name);
      assert.equal(src.isLive("O11", true), false, name);
      assert.deepEqual(src.getArrivals("O11", clock, true), src.fallback.getArrivals("O11", clock), name);
    }
    // 先成功、之後過期：同一個物件退回
    const j = daytime();
    let t = j.updated;
    const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl: async () => resp(j), now: () => t });
    await src.load("KRTC");
    assert.equal(src.isLive("O11"), true);
    t += (LIVE_STALE_SEC + 1) * 1000;
    assert.equal(src.isLive("O11"), false);
    assert.deepEqual(src.getArrivals("O11", clock, true), src.fallback.getArrivals("O11", clock));
    // 成功後下一次失敗：不立刻丟掉舊資料（2 分鐘內仍可用），超過就過期
    t = j.updated + 10_000;
    src.fetchImpl = async () => {
      throw new TypeError("Failed to fetch");
    };
    await src.load("KRTC");
    assert.equal(src.isLive("O11"), true);
  } finally {
    q.restore();
  }
  assert.deepEqual(q.calls, [], "不得寫主控台 error / warn");
});

test("LiveSource：連續失敗時重試間隔加倍、最長 10 倍，成功後復原；沒有 fetch 也不拋錯", async () => {
  const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl: async () => { throw new TypeError("x"); } });
  assert.equal(src.nextDelay("KRTC"), 30_000);
  const seen = [];
  for (let i = 0; i < 7; i++) {
    await src.load("KRTC");
    seen.push(src.nextDelay("KRTC") / 1000);
  }
  assert.deepEqual(seen, [60, 120, 240, 300, 300, 300, 300]);
  assert.equal(src.nextDelay("KLRT"), 30_000, "退避各系統分開算");
  const j = daytime();
  src.fetchImpl = async () => resp(j);
  src.now = () => j.updated;
  await src.load("KRTC");
  assert.equal(src.nextDelay("KRTC"), 30_000);
  const none = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl: null });
  const g = globalThis.fetch;
  globalThis.fetch = undefined;
  try {
    assert.equal(await none.load("KRTC"), false);
  } finally {
    globalThis.fetch = g;
  }
});

test("createTransitSource：config 關閉用班表；本機預設不連線；?live=1 才連；liveUrl 覆寫只限本機", async () => {
  const urls = [];
  const g = globalThis.fetch;
  globalThis.fetch = async (u) => {
    urls.push(u);
    throw new TypeError("Failed to fetch");
  };
  const cfg = { live: true, liveUrl: "https://khmap-api.08009527.xyz/api/transit", liveRefresh: 30 };
  const made = [];
  try {
    assert.equal(createTransitSource(tt, { ...cfg, live: false }, { hostname: "khmap.08009527.xyz", search: "" }).kind, "schedule");
    assert.equal(createTransitSource(tt, cfg, { hostname: "localhost", search: "" }).kind, "schedule");
    assert.equal(createTransitSource(tt, cfg, { hostname: "127.0.0.1", search: "?debug=1" }).kind, "schedule");
    assert.equal(urls.length, 0);
    const a = createTransitSource(tt, cfg, { hostname: "localhost", search: "?live=1&liveUrl=http://localhost:8976/ok" });
    const b = createTransitSource(tt, cfg, { hostname: "khmap.08009527.xyz", search: "?live=1&liveUrl=https://evil.example/x" });
    const c = createTransitSource(tt, cfg, { hostname: "demo-site.demo-account.workers.dev", search: "" });
    made.push(a, b, c);
    assert.deepEqual([a.kind, b.kind, c.kind], ["live", "live", "live"]);
    // 建立後不發出任何請求（F40：不在載入時輪詢）；泡泡開啟（watch）才請求，且帶 system 參數
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(urls, []);
    for (const x of made) x.watch(["KRTC"]);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(urls.sort(), ["http://localhost:8976/ok?system=KRTC", `${cfg.liveUrl}?system=KRTC`, `${cfg.liveUrl}?system=KRTC`].sort());
  } finally {
    for (const s of made) s.stop();
    globalThis.fetch = g;
  }
  assert.ok(isLocalHost("localhost") && isLocalHost("a.localhost") && !isLocalHost("khmap.08009527.xyz"));
});

test("config：liveRefresh 不低於 Worker 快取 30 秒、liveUrl 為 Worker 位址", async () => {
  const src = fs.readFileSync(path.resolve(here, "../../web/js/config.js"), "utf8");
  const block = src.slice(src.indexOf("export const TRAINS"));
  assert.match(block, /live: true,/);
  const site = JSON.parse(fs.readFileSync(path.resolve(here, "../../site.config.json"), "utf8"));
  const { TRAINS } = await import("../../web/js/config.js");
  assert.equal(TRAINS.liveUrl, site.api + "/api/transit");
  assert.match(block, /liveUrl: SITE\.api \+ SITE\.endpoints\.transit,/);
  const m = block.match(/liveRefresh: (\d+),/);
  assert.ok(m && Number(m[1]) >= 30);
});

// ── 新增：status 過濾、最低有效列數、營運時段、計時器 ──
const WED0 = Date.UTC(2027, 0, 12, 16, 0, 0); // 2027-01-13（週三）台北 00:00
const wedAt = (sec) => WED0 + sec * 1000;

test("status 過濾：status 不為 0 的列即使有 min 也不採用", () => {
  const j = daytime();
  // 讓 O11 往大寮兩列都變成「尚未發車」(status 1) 但保留 min
  for (const r of j.systems.KRTC) if (r.station === "O11") r.status = 1;
  const p = parseLive(j, j.updated);
  assert.equal(liveUsable(p, "O11", j.updated), false);
  assert.equal(liveArrivals(p, "O11", j.updated, clock.sec), null);
  // 其他站不受影響
  assert.equal(liveUsable(p, "O12", j.updated), true);
  // 全系統 status 1 → 沒有有效列
  const k = daytime();
  for (const r of k.systems.KLRT) r.status = 1;
  assert.equal(parseLive(k, k.updated).systems.KLRT.reason, "no-usable-rows");
});

test("最低有效列數：少於 5 列的全 0 不判定為佔位值（只採用有效列）；5 列以上全 0 仍判定為佔位值", () => {
  const mk = (n) => {
    const j = daytime();
    j.systems.KRTC = j.systems.KRTC.filter((r) => r.status === 0 && r.line === "O").slice(0, n);
    for (const r of j.systems.KRTC) r.min = 0;
    return j;
  };
  const few = parseLive(mk(4), mk(4).updated);
  assert.equal(few.systems.KRTC.ok, true);
  assert.equal(few.systems.KRTC.rows, 4);
  assert.ok(Object.keys(few.byStation).length >= 1);
  const many = parseLive(mk(6), mk(6).updated);
  assert.equal(many.systems.KRTC.ok, false);
  assert.equal(many.systems.KRTC.reason, "placeholder-zero");
});

test("營運時段：首班前（超過 15 分鐘）與末班後不採用即時資料，營運中採用", () => {
  const first = Math.min(...["R", "O"].flatMap((id) => tt.lines[id].dirs.map((d) => d.departures.weekday[0])));
  const inSvc = (sec) => systemInService(tt, "KRTC", { sec, dow: 3 }, trainsAt, arrivalsAt);
  assert.equal(inSvc(12 * 3600), true);
  assert.equal(inSvc(first - 16 * 60), false);
  assert.equal(inSvc(first - 10 * 60), true);
  assert.equal(inSvc(3 * 3600), false);
  assert.equal(systemInService(tt, "KLRT", { sec: 3 * 3600, dow: 3 }, trainsAt, arrivalsAt), false);
  // LiveSource：資料新、格式正確、但在深夜 → 不採用；中午 → 採用
  for (const [sec, want] of [[3 * 3600, false], [12 * 3600, true]]) {
    const t0 = wedAt(sec);
    const j = daytime(t0);
    const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl: async () => resp(j), now: () => t0 + 500 });
    src.parsedBy = { KRTC: parseLive(j, t0), KLRT: parseLive(j, t0) };
    assert.equal(src.isLive("O11", true), want, `sec ${sec}`);
    assert.equal(src.isLive("C5", true), want, `sec ${sec} C5`);
    if (!want) assert.deepEqual(src.getArrivals("O11", { sec, dow: 3 }, true), src.fallback.getArrivals("O11", { sec, dow: 3 }));
  }
});

// 假計時器：記錄所有尚未執行或取消的計時器
function fakeTimers() {
  let id = 0;
  const pending = new Map();
  return {
    set: (f, ms) => (pending.set(++id, { f, ms }), id),
    clear: (h) => pending.delete(h),
    pending,
    async fire() {
      const [h, t] = [...pending.entries()][0] ?? [];
      if (!t) return false;
      pending.delete(h);
      await t.f();
      return true;
    },
  };
}
function fakeDoc() {
  const ls = new Set();
  return { hidden: false, adds: 0, addEventListener(_, f) { this.adds++; ls.add(f); }, removeEventListener: (_, f) => ls.delete(f), ls, emit() { for (const f of [...ls]) f(); } };
}

test("計時器：任何時刻最多一個待執行計時器、最多一個進行中的請求（重複 watch、成功失敗交錯、切換分頁）", async () => {
  const j = daytime();
  let t = j.updated;
  let calls = 0;
  let inflight = 0;
  let maxInflight = 0;
  let ok = true;
  const fetchImpl = async () => {
    calls++;
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    await new Promise((r) => setImmediate(r));
    inflight--;
    if (!ok) throw new TypeError("x");
    return resp(j);
  };
  const tm = fakeTimers();
  const doc = fakeDoc();
  const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl, now: () => t, timers: tm, doc });
  assert.equal(tm.pending.size, 0, "建立後、泡泡未開之前沒有計時器");
  src.watch(["KRTC"]);
  src.watch(["KRTC"]);
  src.watch(["KRTC"]);
  assert.equal(tm.pending.size, 1);
  assert.equal(doc.ls.size, 1, "visibilitychange 只註冊一次");
  assert.equal(doc.adds, 1, "重複 watch 不重複註冊");
  // 計時器在背景被瀏覽器拖延、超過一個週期才回到前景：補打的計時器取代等待中的，不疊加
  t += 100_000;
  doc.emit();
  doc.emit();
  assert.equal(tm.pending.size, 1);
  assert.equal([...tm.pending.values()][0].ms, 0);
  for (let i = 0; i < 40; i++) {
    ok = i % 3 !== 0;
    t += 31_000;
    // 在請求進行中與計時器等待中，反覆切換分頁
    const run = tm.fire();
    doc.hidden = false;
    doc.emit();
    doc.emit();
    assert.ok(tm.pending.size <= 1, `進行中 pending=${tm.pending.size}`);
    await run;
    doc.hidden = true;
    doc.emit();
    doc.hidden = false;
    doc.emit();
    assert.ok(tm.pending.size <= 1, `完成後 pending=${tm.pending.size}`);
    assert.ok(maxInflight <= 1, `同時請求數 ${maxInflight}`);
  }
  assert.ok(tm.pending.size === 1);
  // 沒有經過一個週期就切回前景：不補打
  const before = calls;
  doc.emit();
  doc.emit();
  assert.equal(calls, before);
  // 背景分頁：tick 不打請求，但仍排下一輪
  doc.hidden = true;
  await tm.fire();
  assert.equal(calls, before);
  assert.equal(tm.pending.size, 1);
  src.stop();
  assert.equal(tm.pending.size, 0);
  assert.equal(doc.ls.size, 0);
  doc.emit();
  assert.equal(tm.pending.size, 0);
});

test("計時器：load() 進行中重複呼叫共用同一個請求", async () => {
  let calls = 0;
  const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), timers: fakeTimers(), doc: fakeDoc(), fetchImpl: async () => (calls++, await new Promise((r) => setImmediate(r)), resp(daytime())) });
  await Promise.all([src.load("KRTC"), src.load("KRTC"), src.load("KRTC")]);
  assert.equal(calls, 1);
  await src.load("KRTC");
  assert.equal(calls, 2);
  await Promise.all([src.load("KRTC"), src.load("KLRT")]);
  assert.equal(calls, 4, "不同系統各自一個請求");
});

// ── 真實白天樣本（2026-10-28，Worker /api/transit 的回應；0630 為輕軌首次有資料、0710 為早晨尖峰前）──
const day0630 = JSON.parse(fs.readFileSync(path.join(here, "fixtures/transit-day-20261028-0630.json"), "utf8"));
const day0710 = JSON.parse(fs.readFileSync(path.join(here, "fixtures/transit-day-20261028-0710.json"), "utf8"));
const ring = tt.lines.C.dirs.find((d) => d.id === "cw").order;
const slotsOfSample = (j) => {
  const m = {};
  for (const r of j.systems.KLRT) (m[r.station] ||= []).push(r.min);
  return m;
};

test("真實白天樣本：紅橘線 0 分鐘比例遠低於佔位值門檻，兩系統都判為即時（營運中不誤判）", () => {
  for (const j of [day0630, day0710]) {
    const p = parseLive(j, j.updated);
    assert.equal(p.systems.KRTC.ok, true);
    assert.equal(p.systems.KLRT.ok, true);
    assert.ok(p.systems.KRTC.zeroRatio < 0.4, `0 比例 ${p.systems.KRTC.zeroRatio}`);
  }
  // 對照：營運時段外的佔位值 0 比例約 90%，與白天最高 36% 之間隔著門檻 0.5
  assert.ok(parseLive(real, real.updated).systems.KRTC.zeroRatio > 0.85);
  // 美麗島 R10 白天兩個方向都有資料（F6 的「只有往小港」是深夜樣本造成）
  const p = parseLive(day0710, day0710.updated);
  assert.deepEqual(p.byStation.R10.map((a) => a.toward).sort(), ["小港", "岡山車站"]);
});

test("輕軌方向：真實樣本第一列是逆行、第二列是順行（相鄰站分鐘數遞增遞減的證據）", () => {
  for (const j of [day0630, day0710]) {
    const o = loopOrientation(slotsOfSample(j), ring);
    assert.equal(o.firstDir, "ccw");
    assert.ok(o.normal >= 30, `正常票 ${o.normal}`);
    assert.ok(o.reversed <= 2, `相反票 ${o.reversed}`);
  }
  // 0710 逐站：第一列（逆行）隨站號遞增而遞減、第二列（順行）隨站號遞增而遞增
  const m = slotsOfSample(day0710);
  assert.deepEqual(["C2", "C3", "C4", "C5"].map((r) => m[r][0]), [7, 5, 3, 1]);
  assert.deepEqual(["C2", "C3", "C4", "C5"].map((r) => m[r][1]), [2, 4, 6, 8]);
  assert.deepEqual(["C11", "C12", "C13"].map((r) => m[r][1]), [2, 4, 6]);
  assert.deepEqual(["C18", "C17", "C16"].map((r) => m[r][0]), [2, 4, 7]);
});

test("輕軌方向：兩列對調則判為第一列順行；順序打亂、站太少、兩列相同、壞輸入都不標方向", () => {
  const swapped = Object.fromEntries(Object.entries(slotsOfSample(day0710)).map(([k, v]) => [k, [v[1], v[0]]]));
  assert.equal(loopOrientation(swapped, ring).firstDir, "cw");
  // 把站號對應打亂（相鄰站不再是相鄰）：沒有方向證據
  const keys = Object.keys(slotsOfSample(day0710));
  const m = slotsOfSample(day0710);
  const shuffled = Object.fromEntries(keys.map((k, i) => [k, m[keys[(i * 7 + 3) % keys.length]]]));
  assert.equal(loopOrientation(shuffled, ring).firstDir, null);
  // 只有幾站有資料：票數不足
  const few = Object.fromEntries(["C2", "C3", "C4", "C5", "C6"].map((k) => [k, m[k]]));
  assert.equal(loopOrientation(few, ring).firstDir, null);
  // 每站兩列相同（合成樣本）：兩個方向都符合，不計票
  const same = Object.fromEntries(keys.map((k) => [k, [m[k][0], m[k][0]]]));
  assert.equal(loopOrientation(same, ring).firstDir, null);
  for (const bad of [null, undefined, {}, "x"]) assert.equal(loopOrientation(bad, ring).firstDir, null);
  for (const badRing of [null, [], ["C1", "C2"]]) assert.equal(loopOrientation(m, badRing).firstDir, null);
});

test("輕軌方向：站號對應隨機打亂 1000 次（固定種子，兩份真實樣本）誤判率低於 0.1%，舊規則（80% 同向）則超過 0.3%", () => {
  let a = 20261028;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const oldRule = (o) => o.normal + o.reversed >= 10 && Math.max(o.normal, o.reversed) / (o.normal + o.reversed) >= 0.8;
  let total = 0;
  let wrong = 0;
  let wrongOld = 0;
  for (const j of [day0630, day0710]) {
    const m = slotsOfSample(j);
    const keys = Object.keys(m);
    for (let k = 0; k < 1000; k++) {
      const vals = keys.map((key) => m[key]);
      for (let i = vals.length - 1; i > 0; i--) {
        const r = Math.floor(rnd() * (i + 1));
        [vals[i], vals[r]] = [vals[r], vals[i]];
      }
      const o = loopOrientation(Object.fromEntries(keys.map((key, i) => [key, vals[i]])), ring);
      total++;
      if (o.firstDir !== null) wrong++;
      if (oldRule(o)) wrongOld++;
    }
  }
  assert.equal(total, 2000);
  assert.ok(wrong / total < 0.001, `新規則誤判 ${wrong} / ${total}`);
  assert.ok(wrongOld / total > 0.003, `舊規則誤判 ${wrongOld} / ${total}，打亂測試沒有鑑別力`);
});

test("輕軌方向：parseLive 有站序才標方向；每站兩列各帶方向，缺一列的站不標；沒給站序維持舊行為", () => {
  const p = parseLive(day0710, day0710.updated, { loopRing: ring });
  assert.equal(p.systems.KLRT.firstDir, "ccw");
  assert.deepEqual(p.byStation.C5.map((a) => [a.dir, a.min]), [["ccw", 1], ["cw", 8]]);
  assert.deepEqual(p.byStation.C2.map((a) => [a.dir, a.min]), [["ccw", 7], ["cw", 2]]);
  const noRing = parseLive(day0710, day0710.updated);
  assert.equal(noRing.systems.KLRT.firstDir, null);
  assert.deepEqual(noRing.byStation.C5.map((a) => [a.dir, a.min]), [["", 1], ["", 8]]);
  // C5 其中一列變成尚未發車：該站只剩單列，不猜方向；其他站不受影響
  const j = JSON.parse(JSON.stringify(day0710));
  j.systems.KLRT.filter((r) => r.station === "C5")[1].status = 1;
  const q = parseLive(j, j.updated, { loopRing: ring });
  assert.deepEqual(q.byStation.C5.map((a) => [a.dir, a.min]), [["", 1]]);
  assert.deepEqual(q.byStation.C6.map((a) => a.dir), ["ccw", "cw"]);
  // 方向證據相反的資料（兩列對調）：標成相反的方向，不照固定順序
  const k = JSON.parse(JSON.stringify(day0710));
  const rows = k.systems.KLRT;
  for (let i = 0; i < rows.length; i += 2) [rows[i], rows[i + 1]] = [rows[i + 1], rows[i]];
  const r = parseLive(k, k.updated, { loopRing: ring });
  assert.equal(r.systems.KLRT.firstDir, "cw");
  assert.deepEqual(r.byStation.C5.map((a) => [a.dir, a.min]), [["cw", 8], ["ccw", 1]]);
});

test("輕軌方向：LiveSource 以班表站序判定，getArrivals 依分鐘排序並帶方向；模擬時刻仍用班表", async () => {
  const t0 = day0710.updated;
  const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl: async () => resp(day0710), now: () => t0 + 500 });
  assert.equal(await src.load("KLRT"), true);
  const c5 = src.getArrivals("C5", { sec: 7 * 3600 + 600, dow: 3 }, true);
  assert.deepEqual(c5.map((a) => [a.dir, a.live]), [["ccw", true], ["cw", true]]);
  assert.ok(c5[0].wait < c5[1].wait);
  assert.ok(src.getArrivals("C5", clock, false).every((a) => !a.live));
});

test("F15 回前景門檻：距上次請求未滿一個週期不補打，滿一個週期（含剛好）才補打；背景與已停止時不動", async () => {
  const j = daytime();
  let t = j.updated;
  const tm = fakeTimers();
  const doc = fakeDoc();
  const src = new LiveSource({ url: "x", refresh: 30, fallback: stubFallback(), fetchImpl: async () => resp(j), now: () => t, timers: tm, doc });
  src.watch(["KRTC"]);
  await tm.fire(); // 第一次請求（lastStart = t），排下一輪 30 秒
  assert.equal(src.lastStart.KRTC, t);
  const waiting = () => [...tm.pending.values()][0].ms;
  assert.equal(waiting(), 30_000);
  t += 29_999;
  doc.emit();
  assert.equal(waiting(), 30_000, "29.999 秒：不補打，維持原排程");
  doc.hidden = true;
  t += 60_000;
  doc.emit();
  assert.equal(waiting(), 30_000, "仍在背景：不補打");
  doc.hidden = false;
  t = src.lastStart.KRTC + 30_000;
  doc.emit();
  assert.equal(tm.pending.size, 1);
  assert.equal(waiting(), 0, "剛好滿 30 秒：立刻補打");
  src.stop();
  t += 120_000;
  doc.emit();
  assert.equal(tm.pending.size, 0, "停止後不排程");
});

// ── F40 按需讀取：只有泡泡開著才讀、只讀該站系統、關掉就停 ──
function demandSetup({ fetchImpl, t0 = 1_800_000_000_000, hidden = false } = {}) {
  const j = daytime(t0);
  const state = { t: t0, urls: [], status: 200, body: j };
  const f =
    fetchImpl ??
    (async (u) => {
      state.urls.push(u);
      return state.status === 200 ? resp(state.body) : resp({ error: "額度用完" }, false, state.status);
    });
  const tm = fakeTimers();
  const doc = fakeDoc();
  doc.hidden = hidden;
  const src = new LiveSource({ url: "https://api.test/api/transit", refresh: 30, fallback: stubFallback(), fetchImpl: f, now: () => state.t, timers: tm, doc });
  return { src, tm, doc, state, j };
}

test("按需讀取：建立後沒有計時器也沒有請求；watch 空陣列不動作", async () => {
  const { src, tm, doc, state } = demandSetup();
  assert.equal(tm.pending.size, 0);
  assert.equal(doc.ls.size, 0);
  assert.deepEqual(state.urls, []);
  src.watch([]);
  assert.equal(tm.pending.size, 0);
  assert.equal(doc.ls.size, 0);
  assert.equal(src.isLive("O11"), false, "沒讀過就用班表");
  assert.equal(new ScheduleSource(tt).watch(["KRTC"]), undefined, "ScheduleSource 同介面、不做事");
});

test("按需讀取：站號 C 開頭為 KLRT、其餘為 KRTC；同站多線取聯集（哈瑪星 C14 加 O1 兩個系統，美麗島 R10 加 O5 一個）", () => {
  const { src } = demandSetup();
  assert.deepEqual(src.systemsOf(["R10", "O5"]), ["KRTC"]);
  assert.deepEqual(src.systemsOf(["C5"]), ["KLRT"]);
  assert.deepEqual(src.systemsOf(["C14", "O1"]).sort(), ["KLRT", "KRTC"]);
  assert.deepEqual(src.systemsOf(["RK1", "R23"]), ["KRTC"]);
});

test("按需讀取：開泡泡立即請求帶 system；泡泡開著每 30 秒重讀；關掉就停（計時器清掉、不再請求）", async () => {
  const { src, tm, doc, state } = demandSetup();
  src.watch(["KRTC"]);
  assert.equal(tm.pending.size, 1);
  await tm.fire();
  assert.deepEqual(state.urls, ["https://api.test/api/transit?system=KRTC"]);
  assert.equal([...tm.pending.values()][0].ms, 30_000);
  state.t += 30_000;
  await tm.fire();
  assert.equal(state.urls.length, 2);
  assert.equal(src.isLive("O11"), true, "資料回來後該站採用即時");
  // 關閉泡泡
  src.watch([]);
  assert.equal(tm.pending.size, 0);
  assert.equal(doc.ls.size, 0, "沒有關注的系統時不聽 visibilitychange");
  state.t += 600_000;
  doc.emit();
  assert.equal(await tm.fire(), false);
  assert.equal(state.urls.length, 2, "關閉後不再請求");
});

test("按需讀取：請求進行中關閉泡泡，完成後不再排下一輪", async () => {
  const { src, tm } = demandSetup({
    fetchImpl: async () => {
      await new Promise((r) => setImmediate(r));
      return resp(daytime());
    },
  });
  src.watch(["KRTC"]);
  const run = tm.fire();
  src.watch([]);
  await run;
  assert.equal(tm.pending.size, 0);
});

test("按需讀取：距上次請求同系統不到 30 秒再開泡泡，等到期滿才讀；已滿 30 秒立刻讀；切換系統時舊系統的計時器清掉", async () => {
  const { src, tm, state } = demandSetup();
  src.watch(["KRTC"]);
  await tm.fire();
  src.watch([]);
  state.t += 10_000;
  src.watch(["KRTC"]); // 10 秒後再開同一個系統的泡泡
  assert.equal([...tm.pending.values()][0].ms, 20_000, "剩 20 秒才讀，不立刻打");
  src.watch([]);
  state.t += 25_000; // 距上次共 35 秒
  src.watch(["KRTC"]);
  assert.equal([...tm.pending.values()][0].ms, 0, "已超過 30 秒：立刻讀");
  // 另一個系統沒讀過：立刻讀，不受 KRTC 影響
  src.watch(["KLRT"]);
  assert.equal([...tm.pending.values()][0].ms, 0);
  assert.equal(tm.pending.size, 1, "切換系統時 KRTC 的計時器已清掉");
});

test("按需讀取：同站兩個系統（哈瑪星）各自一個請求與一個計時器；移走一個系統只停那一個", async () => {
  const { src, tm, state } = demandSetup();
  src.watch(src.systemsOf(["C14", "O1"]));
  assert.equal(tm.pending.size, 2);
  await tm.fire();
  await tm.fire();
  assert.deepEqual([...state.urls].sort(), ["https://api.test/api/transit?system=KLRT", "https://api.test/api/transit?system=KRTC"]);
  assert.equal(tm.pending.size, 2, "兩個系統各排下一輪");
  src.watch(["KRTC"]);
  assert.equal(tm.pending.size, 1);
  assert.equal(src.timer.KLRT, null);
});

test("按需讀取：分頁在背景時開泡泡不打請求，回到前景才補讀", async () => {
  const { src, tm, doc, state } = demandSetup({ hidden: true });
  src.watch(["KRTC"]);
  await tm.fire();
  assert.deepEqual(state.urls, []);
  assert.equal(tm.pending.size, 1, "背景只排程不請求");
  doc.hidden = false;
  state.t += 31_000;
  doc.emit();
  assert.equal([...tm.pending.values()][0].ms, 0);
  await tm.fire();
  assert.equal(state.urls.length, 1);
});

test("按需讀取：503 與 budget exceeded 視同失敗，退避加倍、該站退回班表、不拋錯不寫主控台", async () => {
  const q = quiet();
  try {
    const { src, tm, state } = demandSetup();
    state.status = 503;
    src.watch(["KRTC"]);
    await tm.fire();
    assert.equal(src.fails.KRTC, 1);
    assert.equal([...tm.pending.values()][0].ms, 60_000);
    assert.equal(src.isLive("O11"), false);
    assert.deepEqual(src.getArrivals("O11", clock, true), src.fallback.getArrivals("O11", clock));
    state.t += 60_000;
    await tm.fire();
    assert.equal([...tm.pending.values()][0].ms, 120_000);
    // 額度用完但有舊快取：200 且 budget exceeded，資料新就仍可顯示，但退避照樣加倍
    state.status = 200;
    state.body = { ...daytime(state.t), budget: "exceeded", cache: "stale" };
    state.t += 120_000;
    await tm.fire();
    assert.equal(src.fails.KRTC, 3);
    assert.equal([...tm.pending.values()][0].ms, 240_000);
    // 額度恢復
    state.body = daytime(state.t);
    state.t += 240_000;
    await tm.fire();
    assert.equal(src.fails.KRTC, 0);
    assert.equal([...tm.pending.values()][0].ms, 30_000);
  } finally {
    q.restore();
  }
  assert.deepEqual(q.calls, []);
});

test("按需讀取：失敗退避中切回前景，未達退避間隔不請求；達到後才請求（onVisible 沿用 nextDelay，不是固定 refresh 秒）", async () => {
  const q = quiet();
  try {
    const { src, tm, doc, state } = demandSetup();
    state.status = 503;
    src.watch(["KRTC"]);
    await tm.fire(); // 第 1 次失敗：退避 60 秒
    assert.equal(state.urls.length, 1);
    assert.equal(src.nextDelay("KRTC"), 60_000);
    const queued = [...tm.pending.keys()][0];
    // 距上次請求 31 秒（已過 refresh 30 秒、未達退避 60 秒）：切回前景不補讀、不動原排程
    state.t += 31_000;
    doc.emit();
    assert.equal([...tm.pending.keys()][0], queued, "原計時器沒有被換掉");
    assert.equal([...tm.pending.values()][0].ms, 60_000);
    assert.equal(state.urls.length, 1);
    // 反覆切換前景也不請求
    for (let i = 0; i < 5; i++) doc.emit();
    assert.equal(state.urls.length, 1);
    assert.equal(tm.pending.size, 1);
    // 距上次請求 59.999 秒：仍不補讀
    state.t += 28_999;
    doc.emit();
    assert.equal([...tm.pending.values()][0].ms, 60_000);
    // 剛好滿 60 秒：立刻補讀（排程改為 0 毫秒），並真的發出請求
    state.t += 1;
    doc.emit();
    assert.equal(tm.pending.size, 1);
    assert.equal([...tm.pending.values()][0].ms, 0);
    await tm.fire();
    assert.equal(state.urls.length, 2);
    assert.equal(src.nextDelay("KRTC"), 120_000, "第 2 次失敗：退避加倍");
    // 成功後退避歸零，回到一個 refresh 週期
    state.status = 200;
    state.t += 120_000;
    doc.emit();
    await tm.fire();
    assert.equal(state.urls.length, 3);
    assert.equal(src.nextDelay("KRTC"), 30_000);
    state.t += 30_000;
    doc.emit();
    assert.equal([...tm.pending.values()][0].ms, 0, "正常時滿 30 秒就補讀");
  } finally {
    q.restore();
  }
  assert.deepEqual(q.calls, []);
});

test("按需讀取：liveUrl 已帶查詢字串時用 & 接 system", () => {
  const { src } = demandSetup();
  src.url = "http://localhost:8976/ok?x=1";
  assert.equal(src.reqUrl("KLRT"), "http://localhost:8976/ok?x=1&system=KLRT");
});

test("按需讀取：stop 後 watch 不再動作；各系統年齡分開判斷", async () => {
  const { src, tm, state } = demandSetup();
  await loadAll(src);
  state.t += 100_000;
  state.body = daytime(state.t);
  await src.load("KRTC"); // 只更新 KRTC
  state.t += 30_000; // KLRT 已 130 秒
  assert.equal(src.isLive("O11"), true);
  assert.equal(src.isLive("C5"), false, "KLRT 資料超過 2 分鐘退回班表，不受 KRTC 新資料影響");
  src.stop();
  src.watch(["KRTC"]);
  assert.equal(tm.pending.size, 0);
});
