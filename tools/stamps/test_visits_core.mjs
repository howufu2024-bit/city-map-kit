// 到場集章純函式測試（web/js/visits-core.js）：距離、半徑分級、精度門檻、時段判斷（含夜間跨午夜、台北時區）、
// 紀錄解析容錯、合併、路線進度與完成、路線加站後已完成保留、定位覆寫只在本機生效；並用真實資料（seed.json、itineraries.json）驗證路線與座標。
// 用法：node tools/stamps/test_visits_core.mjs          全部通過 exit 0，否則 exit 1
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VISIT } from "../../web/js/config.js";
import { checkStampRoutes } from "../routes/check_stamp_routes.mjs";
import {
  haversineM, radiusFor, judgeVisit, distanceParts, taipeiMinutesOf, visitDateText, slotForVisit, emptyVisits, parseVisits, serializeVisits,
  recordVisit, mergeVisits, routesFromItineraries, routesFromStampRoutes, buildRoutes, routeState, completeRoutes, routesOfPoi, parseGeoOverride, MIN_T, hasVisit, visitCount, visitsPayload, sameVisits, SYNC_MAX_VISITS, SYNC_MAX_ROUTES,
  contrastRatio, stampColor, STAMP_MIN_CONTRAST, STAMP_DEFAULT_COLOR,
} from "../../web/js/visits-core.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
let pass = 0;
const fails = [];
function t(name, fn) {
  try {
    fn();
    pass++;
  } catch (e) {
    fails.push(`${name}: ${e.message}`);
  }
}
const eq = (a, b, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} 期望 ${JSON.stringify(b)}，實際 ${JSON.stringify(a)}`);
};
const ok = (c, msg) => {
  if (!c) throw new Error(msg);
};
const near = (a, b, tol, msg = "") => ok(Math.abs(a - b) <= tol, `${msg} 期望 ${b}±${tol}，實際 ${a}`);

// 台北時間（UTC+8）→ 毫秒
const tp = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h - 8, mi);
const NOW = tp(2026, 10, 30, 12, 0);

// ── 距離 ──
t("距離：同點為 0", () => eq(haversineM(22.6, 120.3, 22.6, 120.3), 0));
t("距離：緯度差 0.001 度約 111 公尺", () => near(haversineM(22.6, 120.3, 22.601, 120.3), 111.2, 0.5));
t("距離：經度差在高雄緯度縮短（0.001 度約 102 公尺）", () => near(haversineM(22.6, 120.3, 22.6, 120.301), 102.7, 0.8));
t("距離：左營到小港約 20 公里內且對稱", () => {
  const a = haversineM(22.6, 120.3, 22.56, 120.35);
  near(a, haversineM(22.56, 120.35, 22.6, 120.3), 1e-6);
  ok(a > 6000 && a < 8000, String(a));
});

// ── 半徑與精度門檻 ──
const poiName = { lat: 22.6195, lng: 120.2816, geocode: { method: "name" } };
const poiRoad = { lat: 22.6195, lng: 120.2816, geocode: { method: "road" } };
const dLat = (m) => m / 111195; // 緯度方向位移 m 公尺所需的度數
t("半徑：road 400，其餘 150", () => {
  eq(radiusFor("road"), 400);
  for (const m of ["name", "override", "address", undefined]) eq(radiusFor(m), 150);
  eq(VISIT.maxAccuracyM, 200);
});
t("到場：名稱級 140 公尺內成功", () => {
  const r = judgeVisit({ lat: poiName.lat + dLat(140), lng: poiName.lng, accuracy: 20 }, poiName);
  ok(r.ok && r.radius === 150, JSON.stringify(r));
});
t("到場：名稱級 170 公尺太遠並回報距離", () => {
  const r = judgeVisit({ lat: poiName.lat + dLat(170), lng: poiName.lng, accuracy: 20 }, poiName);
  ok(!r.ok && r.reason === "far" && r.distance >= 168 && r.distance <= 172, JSON.stringify(r));
});
t("到場：路段級 170 公尺成功、420 公尺太遠", () => {
  ok(judgeVisit({ lat: poiRoad.lat + dLat(170), lng: poiRoad.lng, accuracy: 20 }, poiRoad).ok, "170");
  const r = judgeVisit({ lat: poiRoad.lat + dLat(420), lng: poiRoad.lng, accuracy: 20 }, poiRoad);
  ok(!r.ok && r.reason === "far" && r.radius === 400, JSON.stringify(r));
});
t("到場：恰在半徑上算成功（含等號）", () => {
  const pos = { lat: poiName.lat + dLat(150), lng: poiName.lng, accuracy: 10 };
  const r = judgeVisit(pos, poiName);
  ok(r.distance <= 150 ? r.ok : !r.ok, JSON.stringify(r));
});
t("精度：200 公尺可判斷，201 公尺拒絕（即使距離為 0）", () => {
  ok(judgeVisit({ lat: poiName.lat, lng: poiName.lng, accuracy: 200 }, poiName).ok, "200");
  const r = judgeVisit({ lat: poiName.lat, lng: poiName.lng, accuracy: 201 }, poiName);
  ok(!r.ok && r.reason === "accuracy", JSON.stringify(r));
});
t("精度：缺精度或負值拒絕", () => {
  for (const a of [undefined, NaN, -1, null]) eq(judgeVisit({ lat: poiName.lat, lng: poiName.lng, accuracy: a }, poiName).reason, "accuracy");
});
t("到場：座標壞值", () => {
  eq(judgeVisit({ lat: NaN, lng: 120, accuracy: 5 }, poiName).reason, "invalid");
  eq(judgeVisit({ lat: 91, lng: 120, accuracy: 5 }, poiName).reason, "invalid");
  eq(judgeVisit(null, poiName).reason, "invalid");
  eq(judgeVisit({ lat: 22.6, lng: 120.3, accuracy: 5 }, { geocode: {} }).reason, "nodata");
  eq(judgeVisit({ lat: 22.6, lng: 120.3, accuracy: 5 }, null).reason, "nodata");
});
t("距離顯示：公尺取 10 的倍數、公里一位小數", () => {
  eq(distanceParts(234), { value: 230, unit: "m" });
  eq(distanceParts(3), { value: 10, unit: "m" });
  eq(distanceParts(1234), { value: 1.2, unit: "km" });
  eq(distanceParts(NaN), { value: 0, unit: "m" });
});

// ── 時段（台北時區） ──
t("台北分鐘：UTC 04:00 為台北 12:00", () => eq(taipeiMinutesOf(Date.UTC(2026, 9, 30, 4, 0)), 720));
t("台北分鐘：UTC 16:30 為台北隔日 00:30", () => eq(taipeiMinutesOf(Date.UTC(2026, 9, 30, 16, 30)), 30));
t("日期文字用台北時區（UTC 16:30 已是台北隔天）", () => eq(visitDateText(Date.UTC(2026, 9, 30, 16, 30)), "2026-10-31"));
const nightMarket = { kind: "food", meal_slots: ["night", "dinner"] };
const museum = { kind: "spot", best_time: ["afternoon"] };
t("時段：夜間 21:00 起算（含）、20:59 屬晚餐", () => {
  eq(slotForVisit(tp(2026, 10, 30, 21, 0), nightMarket), "night");
  eq(slotForVisit(tp(2026, 10, 30, 20, 59), nightMarket), "dinner");
});
t("時段：夜間跨午夜 00:00、01:59 仍是夜間，02:00 不屬任何時段", () => {
  eq(slotForVisit(tp(2026, 10, 31, 0, 0), nightMarket), "night");
  eq(slotForVisit(tp(2026, 10, 31, 1, 59), nightMarket), "night");
  eq(slotForVisit(tp(2026, 10, 31, 2, 0), nightMarket), "");
});
t("時段：時段不在推薦內回傳空字串", () => {
  eq(slotForVisit(tp(2026, 10, 30, 12, 0), nightMarket), "");
  eq(slotForVisit(tp(2026, 10, 30, 15, 0), museum), "afternoon");
  eq(slotForVisit(tp(2026, 10, 30, 10, 0), museum), "");
});
t("補蓋時段章條件：只在目前處於推薦時段時 slotForVisit 非空", () => {
  const lunchOnly = { kind: "food", meal_slots: ["lunch", "afternoon"] };
  ok(slotForVisit(tp(2026, 10, 30, 12, 0), lunchOnly) !== "", "午餐內應非空");
  eq(slotForVisit(tp(2026, 10, 30, 19, 0), lunchOnly), "", "晚餐不在推薦內");
});
t("時段：不依執行環境時區（UTC 13:00 = 台北 21:00）", () => eq(slotForVisit(Date.UTC(2026, 9, 30, 13, 0), nightMarket), "night"));
t("時段：沒有推薦資料或空景點", () => {
  eq(slotForVisit(NOW, { kind: "food" }), "");
  eq(slotForVisit(NOW, null), "");
});

// ── 解析容錯 ──
const IDS = new Set(["kh-0001", "kh-0002", "kh-0003"]);
t("解析：null、空字串、壞 JSON、陣列、版本太新都回傳空紀錄", () => {
  for (const raw of [null, undefined, "", "{oops", "[]", "123", "null", '{"v":2,"visits":{"kh-0001":{"t":1790000000000,"s":""}}}', '{"visits":{}}']) {
    const r = parseVisits(raw, IDS, NOW);
    eq(r.data, emptyVisits(), String(raw));
  }
});
t("解析：丟掉未知景點、未來時間、太早時間、壞 id、非數字時間，保留合法項目", () => {
  const raw = JSON.stringify({
    v: 1,
    visits: {
      "kh-0001": { t: NOW - 1000, s: "lunch" },
      "kh-9999": { t: NOW - 1000, s: "" }, // 未知景點
      "kh-0002": { t: NOW + 2 * 86400000, s: "" }, // 未來
      "kh-0003": { t: MIN_T - 1, s: "" }, // 太早
      "bad id": { t: NOW - 1000, s: "" },
      "kh-0004": { t: "x", s: "" },
    },
    routes: { "day-a": NOW - 5, "day-b": NOW + 9 * 86400000, "bad id": NOW },
  });
  const r = parseVisits(raw, IDS, NOW);
  eq(Object.keys(r.data.visits), ["kh-0001"]);
  eq(r.data.visits["kh-0001"], { t: NOW - 1000, s: "lunch" });
  eq(r.data.routes, { "day-a": NOW - 5 });
  ok(r.changed, "有丟棄項目時 changed 應為 true");
});
t("解析：容許裝置時鐘超前不到一天", () => {
  const r = parseVisits(JSON.stringify({ v: 1, visits: { "kh-0001": { t: NOW + 3600000, s: "" } }, routes: {} }), IDS, NOW);
  eq(visitCount(r.data), 1);
});
t("解析：時段代號不合法改為空字串；乾淨資料 changed 為 false", () => {
  const bad = parseVisits(JSON.stringify({ v: 1, visits: { "kh-0001": { t: NOW - 1, s: "brunch" } }, routes: {} }), IDS, NOW);
  eq(bad.data.visits["kh-0001"].s, "");
  const d = recordVisit(emptyVisits(), "kh-0001", NOW - 1, "lunch").data;
  const clean = parseVisits(serializeVisits(d), IDS, NOW);
  eq(clean.data, d);
  ok(!clean.changed, "乾淨資料不應要求寫回");
});
t("解析：沒有合法 id 集合時只檢查格式", () => {
  const r = parseVisits(JSON.stringify({ v: 1, visits: { "kh-9999": { t: NOW - 1, s: "" } }, routes: {} }), null, NOW);
  ok(hasVisit(r.data, "kh-9999"), "應保留");
});
t("解析：原型污染鍵不會進入紀錄", () => {
  const r = parseVisits('{"v":1,"visits":{"__proto__":{"t":1790000000000,"s":""}},"routes":{"__proto__":1790000000000}}', null, NOW);
  eq(Object.keys(r.data.visits), []);
  eq(Object.keys(r.data.routes), []);
  ok(Object.getPrototypeOf(r.data.visits) === Object.prototype, "原型被改");
});

// ── 蓋章與合併 ──
t("蓋章：第一次新增，記時間與時段", () => {
  const r = recordVisit(emptyVisits(), "kh-0001", NOW, "lunch");
  ok(r.added && !r.upgraded);
  eq(r.data.visits["kh-0001"], { t: NOW, s: "lunch" });
});
t("蓋章：不改傳入的物件", () => {
  const a = emptyVisits();
  recordVisit(a, "kh-0001", NOW, "");
  eq(a, emptyVisits());
});
t("蓋章：時段外先蓋，之後時段內再蓋補上時段標記，t 保留最早", () => {
  const first = recordVisit(emptyVisits(), "kh-0001", NOW, "").data;
  const r = recordVisit(first, "kh-0001", NOW + 5000, "night");
  ok(!r.added && r.upgraded);
  eq(r.data.visits["kh-0001"], { t: NOW, s: "night" });
});
t("蓋章：已有時段標記不被覆蓋，也不被空字串清掉", () => {
  const first = recordVisit(emptyVisits(), "kh-0001", NOW, "lunch").data;
  const r1 = recordVisit(first, "kh-0001", NOW + 1000, "night");
  eq(r1.data.visits["kh-0001"], { t: NOW, s: "lunch" });
  ok(!r1.upgraded);
  const r2 = recordVisit(first, "kh-0001", NOW + 1000, "");
  eq(r2.data.visits["kh-0001"], { t: NOW, s: "lunch" });
});
t("蓋章：重複蓋章 t 取較早（時鐘調回去也不更晚）", () => {
  const first = recordVisit(emptyVisits(), "kh-0001", NOW, "").data;
  eq(recordVisit(first, "kh-0001", NOW - 9999, "").data.visits["kh-0001"].t, NOW - 9999);
  eq(recordVisit(first, "kh-0001", NOW + 9999, "").data.visits["kh-0001"].t, NOW);
});
t("蓋章：不合法時段代號視為空字串", () => eq(recordVisit(emptyVisits(), "kh-0001", NOW, "brunch").data.visits["kh-0001"].s, ""));
t("合併：聯集、t 取較早、時段取有值者、路線完成時間取較早", () => {
  const a = { v: 1, visits: { "kh-0001": { t: 200, s: "" }, "kh-0002": { t: 50, s: "dinner" } }, routes: { r1: 900 } };
  const b = { v: 1, visits: { "kh-0001": { t: 100, s: "night" }, "kh-0003": { t: 70, s: "" } }, routes: { r1: 800, r2: 700 } };
  const m = mergeVisits(a, b);
  eq(m.visits["kh-0001"], { t: 100, s: "night" });
  eq(m.visits["kh-0002"], { t: 50, s: "dinner" });
  eq(m.visits["kh-0003"], { t: 70, s: "" });
  eq(m.routes, { r1: 800, r2: 700 });
  const canon = (x) => ({ visits: Object.fromEntries(Object.entries(x.visits).sort()), routes: Object.fromEntries(Object.entries(x.routes).sort()) });
  eq(canon(mergeVisits(a, b)), canon(mergeVisits(b, a)), "交換律");
  eq(canon(mergeVisits(m, a)), canon(m), "冪等");
});
t("合併：兩邊都有時段時取較早那筆的時段", () => {
  const a = { v: 1, visits: { "kh-0001": { t: 100, s: "lunch" } }, routes: {} };
  const b = { v: 1, visits: { "kh-0001": { t: 200, s: "night" } }, routes: {} };
  eq(mergeVisits(a, b).visits["kh-0001"], { t: 100, s: "lunch" });
});

// ── 路線 ──
const itins = [
  { id: "day-x", name: "甲", name_en: "A", color: "#111", schedule: [{ poi: "kh-0001" }, { poi: "kh-0002" }, { poi: "kh-0001" }] },
  { id: "day-y", name: "乙", name_en: "B", color: "#222", schedule: [{ poi: "kh-0002" }, { poi: "kh-0003" }] },
  { id: "bad" },
  { id: "empty", schedule: [] },
];
const R = routesFromItineraries(itins);
t("路線：由行程產生，重複站去重、壞資料略過", () => {
  eq(R.map((r) => r.id), ["day-x", "day-y"]);
  eq(R[0].pois, ["kh-0001", "kh-0002"]);
  eq(routesFromItineraries(null), []);
});
t("路線進度：由已蓋章景點即時算出", () => {
  const d = recordVisit(emptyVisits(), "kh-0002", NOW, "").data;
  const s = routeState(R[0], d);
  eq([s.done, s.total, s.complete, s.next, s.earned], [1, 2, false, "kh-0001", false]);
  eq(routeState(R[1], d).done, 1);
});
t("路線完成：集滿才寫入完成時間，取最後蓋的那一筆時間", () => {
  let d = recordVisit(emptyVisits(), "kh-0001", NOW - 1000, "").data;
  let c = completeRoutes(d, R, NOW);
  eq(c.completed, []);
  d = recordVisit(d, "kh-0002", NOW - 500, "").data;
  c = completeRoutes(d, R, NOW);
  eq(c.completed, ["day-x"]);
  eq(c.data.routes["day-x"], NOW - 500);
  const s = routeState(R[0], c.data);
  ok(s.complete && s.earned && s.extra === 0, JSON.stringify(s));
  // 一個景點同時完成兩條路線
  d = recordVisit(c.data, "kh-0003", NOW, "").data;
  const c2 = completeRoutes(d, R, NOW);
  eq(c2.completed, ["day-y"]);
});
t("路線完成：第一次的完成日期不被之後覆寫", () => {
  let d = { v: 1, visits: { "kh-0001": { t: NOW - 100, s: "" }, "kh-0002": { t: NOW - 100, s: "" } }, routes: { "day-x": NOW - 100 } };
  const c = completeRoutes(d, R, NOW);
  eq(c.completed, []);
  eq(c.data.routes["day-x"], NOW - 100);
});
t("路線完成：完成時間不晚於 now", () => {
  const d = { v: 1, visits: { "kh-0001": { t: NOW + 3600000, s: "" }, "kh-0002": { t: NOW + 3600000, s: "" } }, routes: {} };
  eq(completeRoutes(d, R, NOW).data.routes["day-x"], NOW);
});
t("路線加站後已完成保留，顯示新增幾站，蓋完不重發", () => {
  let d = recordVisit(recordVisit(emptyVisits(), "kh-0001", NOW - 10, "").data, "kh-0002", NOW - 5, "").data;
  d = completeRoutes(d, R, NOW).data;
  const grown = [{ ...R[0], pois: [...R[0].pois, "kh-0003", "kh-0004"] }, R[1]];
  const s = routeState(grown[0], d);
  ok(!s.complete && s.earned && s.extra === 2 && s.done === 2 && s.total === 4 && s.next === "kh-0003", JSON.stringify(s));
  eq(completeRoutes(d, grown, NOW).completed, [], "未集滿不重發");
  d = recordVisit(recordVisit(d, "kh-0003", NOW, "").data, "kh-0004", NOW, "").data;
  const c = completeRoutes(d, grown, NOW);
  eq(c.completed, ["day-y"], "補完新站不重發 day-x 證書（day-y 是另一條新集滿的路線）");
  ok(!c.completed.includes("day-x"));
  eq(c.data.routes["day-x"], NOW - 5, "完成日期不變");
});
t("路線減站後以現有站計算，已完成保留", () => {
  const d = { v: 1, visits: { "kh-0001": { t: NOW - 1, s: "" } }, routes: { "day-x": NOW - 1 } };
  const shrunk = { ...R[0], pois: ["kh-0001"] };
  const s = routeState(shrunk, d);
  ok(s.complete && s.earned);
});
t("景點所屬路線", () => {
  eq(routesOfPoi("kh-0002", R).map((r) => r.id), ["day-x", "day-y"]);
  eq(routesOfPoi("kh-0001", R).map((r) => r.id), ["day-x"]);
  eq(routesOfPoi("kh-0777", R), []);
});

// ── 定位覆寫只在本機 ──
t("覆寫：本機三種主機可用，格式正確", () => {
  for (const h of ["localhost", "127.0.0.1", "[::1]"]) eq(parseGeoOverride("?__geo=22.6,120.3,15", h), { kind: "pos", lat: 22.6, lng: 120.3, accuracy: 15 });
  eq(parseGeoOverride("?__geo=22.6,120.3", "localhost"), { kind: "pos", lat: 22.6, lng: 120.3, accuracy: 10 });
  eq(parseGeoOverride("?__geo=deny", "localhost"), { kind: "deny" });
  eq(parseGeoOverride("?x=1&__geo=timeout", "127.0.0.1"), { kind: "timeout" });
  eq(parseGeoOverride("?__geo=unavailable", "localhost"), { kind: "unavailable" });
});
t("覆寫：正式網域與看似本機的網域一律無效", () => {
  for (const h of ["khmap.08009527.xyz", "example.com", "localhost.evil.com", "evil-localhost", "127.0.0.1.evil.com", ""]) {
    eq(parseGeoOverride("?__geo=22.6,120.3,15", h), null, h);
    eq(parseGeoOverride("?__geo=deny", h), null, h);
  }
});
t("覆寫：壞格式與越界回傳 null", () => {
  for (const q of ["?__geo=", "?__geo=abc", "?__geo=22.6", "?__geo=91,120,5", "?__geo=22,181,5", "?__geo=22,120,5,6", "?nothing=1"]) eq(parseGeoOverride(q, "localhost"), null, q);
});

// ── 真實資料 ──
const seed = JSON.parse(readFileSync(root + "data/poi/seed.json", "utf8"));
const itin = JSON.parse(readFileSync(root + "data/itineraries.json", "utf8")).itineraries;
t("真實資料：每筆景點都有座標與 geocode.method，road 與非 road 都有", () => {
  ok(seed.length >= 400, String(seed.length)); // 下限不綁死筆數：公開版範例資料淨化後筆數較少（456），私人版 460 以上
  const methods = new Set();
  for (const d of seed) {
    ok(Number.isFinite(d.lat) && Number.isFinite(d.lng), `${d.id} 缺座標`);
    ok(d.lat > 22 && d.lat < 23.5 && d.lng > 120 && d.lng < 121.2, `${d.id} 座標超出高雄範圍`);
    methods.add(d.geocode?.method);
  }
  ok(methods.has("road"), "應有 road 級景點");
  ok([...methods].some((m) => m && m !== "road"), "應有非 road 級景點");
});
t("真實資料：自己座標一定在半徑內（每筆景點都能在原地蓋章）", () => {
  for (const d of seed) ok(judgeVisit({ lat: d.lat, lng: d.lng, accuracy: 10 }, d).ok, d.id);
});
t("真實資料：9 條行程共 69 站，每站都在 seed 內，可集滿並完成", () => {
  const rs = routesFromItineraries(itin);
  eq(rs.length, 9);
  eq(rs.reduce((n, r) => n + r.pois.length, 0), 69);
  const ids = new Set(seed.map((d) => d.id));
  for (const r of rs) for (const id of r.pois) ok(ids.has(id), `${r.id} ${id}`);
  let d = emptyVisits();
  for (const r of rs) for (const id of r.pois) d = recordVisit(d, id, NOW, "").data;
  const c = completeRoutes(d, rs, NOW);
  eq(c.completed.length, 9);
  for (const r of rs) ok(routeState(r, c.data).complete, r.id);
});
t("真實資料：序列化後可無損解析（以全部景點為合法 id）", () => {
  const ids = new Set(seed.map((d) => d.id));
  let d = emptyVisits();
  for (const x of seed.slice(0, 50)) d = recordVisit(d, x.id, NOW - 1000, "dinner").data;
  const r = parseVisits(serializeVisits(d), ids, NOW);
  eq(r.data, d);
  ok(!r.changed);
});

// ── 雲端同步用 ──
t("visitsPayload：濾掉未知景點、壞 id、時間過早過晚與非整數，壞時段改為空字串", () => {
  const d = {
    v: 1,
    visits: { "kh-0001": { t: NOW - 10, s: "lunch" }, "kh-9999": { t: NOW - 10, s: "" }, "bad id": { t: NOW - 10, s: "" }, "kh-0002": { t: MIN_T - 1, s: "" }, "kh-0003": { t: NOW + 3 * 86400000, s: "" }, "kh-0004": { t: NOW - 1.5, s: "" }, "kh-0005": { t: NOW - 5, s: "brunch" } },
    routes: { "day-a": NOW - 1, Bad_Route: NOW - 1, "day-b": MIN_T - 1 },
  };
  const p = visitsPayload(d, NOW, new Set(["kh-0001", "kh-0002", "kh-0003", "kh-0004", "kh-0005"]));
  eq(p, { v: 1, visits: { "kh-0001": { t: NOW - 10, s: "lunch" }, "kh-0005": { t: NOW - 5, s: "" } }, routes: { "day-a": NOW - 1 } });
});
t("visitsPayload：超過單次上限的部分截掉；空或壞輸入回傳空紀錄；不改傳入物件", () => {
  const big = emptyVisits();
  for (let i = 0; i < SYNC_MAX_VISITS + 20; i++) big.visits["kh-" + i] = { t: NOW - 1, s: "" };
  for (let i = 0; i < SYNC_MAX_ROUTES + 5; i++) big.routes["r-" + i] = NOW - 1;
  const snap = JSON.stringify(big);
  const p = visitsPayload(big, NOW);
  eq(Object.keys(p.visits).length, SYNC_MAX_VISITS);
  eq(Object.keys(p.routes).length, SYNC_MAX_ROUTES);
  eq(JSON.stringify(big), snap);
  eq(visitsPayload(null, NOW), emptyVisits());
});
t("visitsPayload 與 mergeVisits：送出後雲端回傳的合併結果與本機再合併仍相同（冪等）", () => {
  const a = { v: 1, visits: { "kh-0001": { t: NOW - 100, s: "" } }, routes: { r: NOW - 50 } };
  const b = { v: 1, visits: { "kh-0001": { t: NOW - 200, s: "lunch" }, "kh-0002": { t: NOW - 10, s: "" } }, routes: { r: NOW - 90 } };
  const m = mergeVisits(a, b);
  eq(m, { v: 1, visits: { "kh-0001": { t: NOW - 200, s: "lunch" }, "kh-0002": { t: NOW - 10, s: "" } }, routes: { r: NOW - 90 } });
  ok(sameVisits(mergeVisits(m, b), m));
  ok(sameVisits(mergeVisits(a, m), m));
});
t("sameVisits：與鍵順序無關；內容不同為 false", () => {
  const a = { v: 1, visits: { x1: { t: NOW, s: "" }, x2: { t: NOW, s: "" } }, routes: {} };
  const b = { v: 1, visits: { x2: { t: NOW, s: "" }, x1: { t: NOW, s: "" } }, routes: {} };
  ok(sameVisits(a, b));
  ok(!sameVisits(a, { ...b, routes: { r: NOW } }));
});

// ── 主題路線（S4，data/stamp-routes.json） ──
const themeDoc = JSON.parse(readFileSync(root + "data/stamp-routes.json", "utf8"));
const themeRaw = themeDoc.routes;
const seedIds = new Set(seed.map((d) => d.id));
const dayRoutes = routesFromItineraries(itin);
const allRoutes = buildRoutes(itin, themeRaw);
const themeRoutes = allRoutes.filter((r) => r.theme);
t("主題路線：7 條共 43 站，轉成集章路線，保留 id、中英名稱、時間表與星期", () => {
  eq(themeRoutes.length, 7);
  eq(themeRoutes.reduce((n, r) => n + r.pois.length, 0), 43);
  for (const [i, r] of themeRoutes.entries()) {
    eq([r.id, r.name, r.name_en], [themeRaw[i].id, themeRaw[i].name, themeRaw[i].name_en]);
    eq(r.pois, themeRaw[i].schedule.map((x) => x.poi));
    eq(r.schedule.length, r.pois.length);
    ok(r.theme === true && Array.isArray(r.weekdays) && r.weekdays_note && r.weekdays_note_en && r.notes.length === r.notes_en.length, r.id);
  }
  eq(themeRoutes.find((r) => r.id === "route-mituo-ziguan-coast").weekdays, [5, 6]);
});
t("主題路線：與一日行程合併後 id 不衝突，一日行程在前且內容不變", () => {
  eq(allRoutes.length, 16);
  eq(new Set(allRoutes.map((r) => r.id)).size, 16);
  eq(allRoutes.slice(0, 9), dayRoutes);
  ok(dayRoutes.every((r) => !r.theme));
});
t("主題路線：id 與一日行程衝突、格式不合、重複、沒有站的項目被丟棄，一日行程不受影響", () => {
  const clash = { ...themeRaw[0], id: dayRoutes[0].id };
  const bad = { ...themeRaw[1], id: "Bad_ID" };
  const dup = themeRaw[2];
  const none = { ...themeRaw[3], schedule: [] };
  const rs = buildRoutes(itin, [clash, bad, themeRaw[2], dup, none, null, themeRaw[4]]);
  eq(rs.map((r) => r.id), [...dayRoutes.map((r) => r.id), themeRaw[2].id, themeRaw[4].id]);
  eq(rs.find((r) => r.id === dayRoutes[0].id).theme, undefined);
  eq(routesFromStampRoutes(null), []);
  eq(buildRoutes(null, themeRaw).length, 7);
  eq(buildRoutes(itin, null), dayRoutes);
});
t("主題路線進度：由已蓋章景點即時算出，最近未蓋站為路線順序第一個缺的", () => {
  const r = themeRoutes[0];
  let d = recordVisit(emptyVisits(), r.pois[1], NOW - 100, "").data;
  d = recordVisit(d, r.pois[3], NOW - 90, "").data;
  const s = routeState(r, d);
  eq([s.done, s.total, s.complete, s.next, s.earned], [2, 6, false, r.pois[0], false]);
  // 同一景點屬於多條路線時各自計算（鐵道館同時在一日行程與哈瑪星主題路線）
  const rail = "kh-0017";
  eq(routesOfPoi(rail, allRoutes).map((x) => x.id), ["day-yancheng", "route-hamasen-zoo"]);
  const d2 = recordVisit(emptyVisits(), rail, NOW - 50, "").data;
  eq(routeState(allRoutes.find((x) => x.id === "day-yancheng"), d2).done, 1);
  eq(routeState(allRoutes.find((x) => x.id === "route-hamasen-zoo"), d2).done, 1);
});
t("主題路線完成：集滿 7 條各寫入完成時間，一日行程不受影響；已完成不重發", () => {
  let d = emptyVisits();
  let n = 0;
  for (const r of themeRoutes) for (const id of r.pois) d = recordVisit(d, id, NOW - 1000 + n++, "").data;
  const c = completeRoutes(d, allRoutes, NOW);
  const themeIds = themeRoutes.map((r) => r.id);
  ok(themeIds.every((id) => c.completed.includes(id)), "7 條主題路線都應完成");
  // 鐵道館與蓮池潭龍虎塔同時屬於一日行程，但一日行程其餘站沒蓋，不會被誤判完成
  ok(c.completed.every((id) => themeIds.includes(id)), JSON.stringify(c.completed));
  for (const r of themeRoutes) eq(c.data.routes[r.id], Math.max(...r.pois.map((id) => d.visits[id].t)), r.id);
  eq(completeRoutes(c.data, allRoutes, NOW + 5000).completed, []);
});
t("主題路線完成：差一站不完成，補蓋最後一站才完成；完成後加站顯示新增、蓋完不重發", () => {
  const r = themeRoutes[2];
  let d = emptyVisits();
  for (const id of r.pois.slice(0, -1)) d = recordVisit(d, id, NOW - 500, "").data;
  eq(completeRoutes(d, [r], NOW).completed, []);
  d = recordVisit(d, r.pois[r.pois.length - 1], NOW - 100, "").data;
  const c = completeRoutes(d, [r], NOW);
  eq(c.completed, [r.id]);
  const grown = { ...r, pois: [...r.pois, "kh-0001"] };
  const st = routeState(grown, c.data);
  eq([st.complete, st.earned, st.extra], [false, true, 1]);
  const d2 = recordVisit(c.data, "kh-0001", NOW, "").data;
  eq(completeRoutes(d2, [grown], NOW + 10).completed, []);
  eq(d2.routes[r.id], c.data.routes[r.id]);
});
t("主題路線同步：完成紀錄與一日行程併在同一份紀錄，visitsPayload 與 mergeVisits 都保留，合併冪等", () => {
  const a = { v: 1, visits: { "kh-0001": { t: NOW - 100, s: "" } }, routes: { "day-yancheng": NOW - 50, "route-hamasen-zoo": NOW - 40 } };
  const b = { v: 1, visits: {}, routes: { "route-hamasen-zoo": NOW - 90, "route-lingya-art-harbor": NOW - 10 } };
  const m = mergeVisits(a, b);
  eq(m.routes, { "day-yancheng": NOW - 50, "route-hamasen-zoo": NOW - 90, "route-lingya-art-harbor": NOW - 10 });
  eq(visitsPayload(m, NOW).routes, m.routes);
  ok(sameVisits(mergeVisits(m, b), m));
  for (const r of themeRoutes) ok(/^[a-z0-9-]{1,40}$/.test(r.id), r.id);
  eq(parseVisits(serializeVisits(m), null, NOW).data.routes, m.routes);
});
t("主題路線：每站座標都在半徑內（每站都能在原地蓋章）", () => {
  const byId = new Map(seed.map((d) => [d.id, d]));
  for (const r of themeRoutes) for (const id of r.pois) ok(judgeVisit({ lat: byId.get(id).lat, lng: byId.get(id).lng, accuracy: 10 }, byId.get(id)).ok, id);
});
// 檢查工具：真實資料通過；變異資料（不存在的 poi、id 衝突等）會被擋下
const sceneIds = new Set(JSON.parse(readFileSync(root + "data/poi/poi-scene.json", "utf8")).pois.map((p) => p.id));
const takenIds = new Set([...itin.map((i) => i.id), ...JSON.parse(readFileSync(root + "data/routes.json", "utf8")).routes.map((r) => r.id)]);
const chk = (mut) => {
  const doc = JSON.parse(JSON.stringify(themeDoc));
  mut(doc.routes);
  return checkStampRoutes(doc, { seedIds, sceneIds, takenIds });
};
t("檢查工具：真實資料 0 錯誤", () => eq(chk(() => {}), []));
t("檢查工具：擋下不存在的 poi、重複站、id 與一日行程衝突、id 重複與格式、缺英文、英文含中文", () => {
  const has = (errs, re) => ok(errs.some((e) => re.test(e)), `應含 ${re}：${errs.join(" / ")}`);
  has(chk((rs) => (rs[0].schedule[2].poi = "kh-9999")), /kh-9999 不在 data\/poi\/seed\.json/);
  has(chk((rs) => (rs[0].schedule[2].poi = rs[0].schedule[1].poi)), /重複/);
  has(chk((rs) => (rs[0].id = "day-yancheng")), /衝突/);
  has(chk((rs) => (rs[1].id = rs[0].id)), /id 重複/);
  has(chk((rs) => (rs[0].id = "Bad_ID")), /id 格式/);
  has(chk((rs) => delete rs[0].name_en), /name_en 缺少/);
  has(chk((rs) => (rs[0].intro_en = "含中文字")), /intro_en 含中文字/);
  has(chk((rs) => delete rs[0].schedule[1].note_en), /note_en/);
  has(chk((rs) => rs[0].notes_en.pop()), /notes 與 notes_en/);
  has(chk((rs) => (rs[0].weekdays = [7])), /weekdays/);
});
t("檢查工具：擋下時間倒退、交通時間不夠、缺交通、壞交通方式、站數不足", () => {
  const has = (errs, re) => ok(errs.some((e) => re.test(e)), `應含 ${re}：${errs.join(" / ")}`);
  has(chk((rs) => (rs[0].schedule[2].time = "09:00")), /早於上一站離開/);
  has(chk((rs) => (rs[0].schedule[3].from.min = 600)), /早於上一站離開/);
  has(chk((rs) => delete rs[0].schedule[1].from), /缺 from/);
  has(chk((rs) => (rs[0].schedule[1].from.mode = "teleport")), /from\.mode/);
  has(chk((rs) => (rs[0].schedule = rs[0].schedule.slice(0, 2))), /至少 3 站/);
  has(chk((rs) => (rs[0].schedule[5].time = "23:30")), /跨午夜/);
});

// ── 章色（網頁與證書共用）──
t("章色：對比值計算（黑白 21、同色 1、已知值）", () => {
  eq(contrastRatio("#000000", "#ffffff").toFixed(2), "21.00");
  eq(contrastRatio("#ffffff", "#000000").toFixed(2), "21.00");
  eq(contrastRatio("#4a3b35", "#4a3b35"), 1);
  eq(contrastRatio("#d4a017", "#ffffff").toFixed(2), "2.38");
});
t("章色：已達標原樣回傳、太淺的加深到達標且色相不變", () => {
  eq(stampColor("#C2473F"), "#c2473f");
  const out = stampColor("#d4a017");
  ok(out !== "#d4a017" && contrastRatio(out, "#ffffff") >= STAMP_MIN_CONTRAST, out);
  ok(contrastRatio(stampColor("#ffffff"), "#ffffff") >= STAMP_MIN_CONTRAST);
  ok(contrastRatio(stampColor("#ffee00"), "#ffffff") >= STAMP_MIN_CONTRAST);
});
t("章色：壞格式退回預設章色，且同樣達標", () => {
  for (const bad of [undefined, null, "", "red", "#fff", "#12345g"]) eq(stampColor(bad), stampColor(STAMP_DEFAULT_COLOR));
  ok(contrastRatio(stampColor(STAMP_DEFAULT_COLOR), "#ffffff") >= STAMP_MIN_CONTRAST);
});
t("章色：真實資料每條路線（一日行程與主題路線）章色與白色對比 >= 3", () => {
  const its = JSON.parse(readFileSync(root + "data/itineraries.json", "utf8"));
  const sr = JSON.parse(readFileSync(root + "data/stamp-routes.json", "utf8"));
  const all = [...(its.itineraries ?? its), ...(sr.routes ?? sr)];
  ok(all.length >= 16, String(all.length));
  for (const r of all) ok(contrastRatio(stampColor(r.color), "#ffffff") >= STAMP_MIN_CONTRAST, r.id);
});

console.log(`通過 ${pass} 項，失敗 ${fails.length} 項`);
if (fails.length) {
  for (const f of fails) console.log("FAIL " + f);
  process.exit(1);
}
