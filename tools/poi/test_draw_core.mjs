// 今天吃什麼第二版純函式測試：web/js/draw-core.js（規格 doc/design-draw-v2-20261125.md 第六節第 1、2 點）
// 涵蓋：起點（畫面中心最近點、行政區平均、定位點超出 outsideKm 退回）、範圍（500 m 邊界內外各一筆）、放寬（依序放寬、行政區模式不放寬）、
// 不重複（抽完前不重複、抽完重置、條件改變清空）、預設條件與舊版抽籤逐筆相同（真實 seed.json）。
// 自我驗證：另帶 4 個故意寫壞的版本，測試必須對它們回報失敗，否則這支測試本身無效。
// 用法：node tools/poi/test_draw_core.mjs（全部通過且壞版本都被抓到 exit 0，否則 exit 1）
//       node tools/poi/test_draw_core.mjs --mutant（只跑第一個壞版本，預期 exit 1，用來展示會抓到）
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as real from "../../web/js/draw-core.js";
import { haversineM } from "../../web/js/visits-core.js";
import { slotsOf } from "../../web/js/filter.js";
import { DRAW, MEAL } from "../../web/js/config.js";
import { mulberry32 } from "../../web/js/rand.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const seed = JSON.parse(readFileSync(root + "data/poi/seed.json", "utf8"));

// 世界座標只用在「最近點」測試：以經緯度線性換算即可
const entryOf = (d) => ({ p: { id: d.id, kind: d.kind, category: d.category, district: d.district, wx: (d.lng - 120.3) * 1000, wz: -(d.lat - 22.6) * 1000 }, d });
const mk = (id, kind, lat, lng, extra = {}) => entryOf({ id, kind, category: kind === "food" ? "snack" : "park", district: extra.district ?? "鹽埕區", lat, lng, meal_slots: extra.slots ?? [], best_time: extra.best ?? [], ...extra.d });
// 從原點往北 m 公尺的緯度（以同一個 haversineM 反推，確保邊界測試吃的是同一把尺）
const northOf = (lat, lng, m) => {
  let lo = lat;
  let hi = lat + 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (haversineM(lat, lng, mid, lng) < m) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
};
const O = { lat: 22.62, lng: 120.28 };

function run(api, label) {
  let fail = 0;
  let total = 0;
  const eq = (name, got, want) => {
    total++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) {
      fail++;
      console.log(`  失敗 [${label}] ${name}：預期 ${JSON.stringify(want)} 實得 ${JSON.stringify(got)}`);
    }
  };
  const near = (name, got, want, tol) => {
    total++;
    if (!(Math.abs(got - want) <= tol)) {
      fail++;
      console.log(`  失敗 [${label}] ${name}：預期 ${want}（誤差 ${tol} 內）實得 ${got}`);
    }
  };
  const ids = (l) => l.map((e) => e.p.id);

  // ── 起點：畫面中心最近點 ──
  {
    const a = mk("a", "food", 22.6, 120.3);
    const b = mk("b", "spot", 22.7, 120.4);
    const c = mk("c", "food", 22.65, 120.35);
    const es = [a, b, c];
    eq("最近點：靠近 b", api.nearestEntryTo(es, b.p.wx + 0.01, b.p.wz).p.id, "b");
    eq("最近點：靠近 a", api.nearestEntryTo(es, a.p.wx - 5, a.p.wz + 5).p.id, "a");
    eq("最近點：正中 c", api.nearestEntryTo(es, c.p.wx, c.p.wz).p.id, "c");
    eq("最近點：沒有條目回傳 null", api.nearestEntryTo([], 0, 0), null);
    const o = api.centerOrigin(es, c.p.wx, c.p.wz);
    eq("畫面中心起點：用最近點的經緯度", [o.kind, o.lat, o.lng, o.entry.p.id], ["center", 22.65, 120.35, "c"]);
    eq("畫面中心起點：最近點沒座標回傳 null", api.centerOrigin([{ p: { id: "x", kind: "food", wx: 0, wz: 0 }, d: { id: "x" } }], 0, 0), null);
  }

  // ── 起點：行政區平均 ──
  {
    const es = [mk("d1", "food", 22.6, 120.2, { district: "甲區" }), mk("d2", "spot", 22.8, 120.4, { district: "甲區" }), mk("d3", "food", 22.0, 121.0, { district: "乙區" })];
    const o = api.districtOrigin(es, "甲區");
    near("行政區平均：緯度", o.lat, 22.7, 1e-9);
    near("行政區平均：經度", o.lng, 120.3, 1e-9);
    eq("行政區平均：筆數與區名", [o.count, o.district, o.kind], [2, "甲區", "district"]);
    eq("行政區平均：沒有這個區回傳 null", api.districtOrigin(es, "丙區"), null);
    const full = seed.map(entryOf);
    const dist = api.districtOrigin(full, "鹽埕區");
    const inD = seed.filter((d) => d.district === "鹽埕區");
    near("真實資料：鹽埕區平均緯度", dist.lat, inD.reduce((s, d) => s + d.lat, 0) / inD.length, 1e-9);
    eq("真實資料：鹽埕區筆數", dist.count, inD.length);
  }

  // ── 起點：定位點超出 outsideKm 退回 ──
  {
    const es = [mk("p1", "food", 22.62, 120.28)];
    const inside = api.positionOrigin({ lat: northOf(22.62, 120.28, 29000), lng: 120.28 }, es, 30);
    eq("定位點 29 km：可用", [inside.ok, inside.origin?.kind], [true, "me"]);
    const outside = api.positionOrigin({ lat: northOf(22.62, 120.28, 31000), lng: 120.28 }, es, 30);
    eq("定位點 31 km：不在高雄，退回", [outside.ok, outside.reason], [false, "outside"]);
    near("定位點 31 km：回報距離", outside.km, 31, 0.01);
    eq("定位點異常（NaN）", api.positionOrigin({ lat: NaN, lng: 120 }, es, 30).reason, "invalid");
    eq("定位點異常（沒有物件）", api.positionOrigin(null, es, 30).reason, "invalid");
    eq("沒有任何條目：視為不在高雄", api.positionOrigin({ lat: 22.6, lng: 120.3 }, [], 30).reason, "outside");
    eq("預設 outsideKm 取自 DRAW", api.positionOrigin({ lat: northOf(22.62, 120.28, (DRAW.outsideKm + 1) * 1000), lng: 120.28 }, es).reason, "outside");
  }

  // ── 範圍：500 m 邊界內外各一筆 ──
  const origin = { kind: "center", lat: O.lat, lng: O.lng };
  const inN = mk("in499", "food", northOf(O.lat, O.lng, 499), O.lng);
  const outN = mk("out501", "food", northOf(O.lat, O.lng, 501), O.lng);
  const base = { origin, kind: "food", nowSlot: null, explicit: false };
  {
    eq("500 m：499 m 在內、501 m 在外", ids(api.pickCandidates([inN, outN], { ...base, range: 500 })), ["in499"]);
    eq("1 km：兩筆都在內", ids(api.pickCandidates([inN, outN], { ...base, range: 1000 })), ["in499", "out501"]);
    eq("不限：兩筆都在內", ids(api.pickCandidates([inN, outN], { ...base, range: Infinity })), ["in499", "out501"]);
    const noCoord = { p: { id: "nc", kind: "food", wx: 0, wz: 0 }, d: { id: "nc" } };
    eq("有距離限制時沒座標的不入選", ids(api.pickCandidates([noCoord, inN], { ...base, range: 500 })), ["in499"]);
    eq("不限時沒座標的仍入選", ids(api.pickCandidates([noCoord], { ...base, range: Infinity })), ["nc"]);
    eq("distanceFrom 與 haversineM 一致", api.distanceFrom(origin, inN), haversineM(O.lat, O.lng, inN.d.lat, inN.d.lng));
    eq("distanceFrom 沒座標回傳 null", api.distanceFrom(origin, noCoord), null);
  }

  // ── 種類與時段 ──
  {
    const f = mk("f", "food", O.lat, O.lng, { slots: ["lunch"] });
    const s = mk("s", "spot", O.lat, O.lng, { best: ["lunch", "dinner"] });
    const s2 = mk("s2", "spot", O.lat, O.lng, { best: ["dinner"] });
    const all = [f, s, s2];
    eq("種類：美食", ids(api.pickCandidates(all, { ...base, kind: "food", range: Infinity })), ["f"]);
    eq("種類：景點", ids(api.pickCandidates(all, { ...base, kind: "spot", range: Infinity })), ["s", "s2"]);
    eq("種類：都抽", ids(api.pickCandidates(all, { ...base, kind: "both", range: Infinity })), ["f", "s", "s2"]);
    eq("時段：目前午餐，景點看 best_time", ids(api.pickCandidates(all, { ...base, kind: "both", nowSlot: "lunch", range: Infinity })), ["f", "s"]);
    eq("時段：側欄已勾時段（explicit）不再限定", ids(api.pickCandidates(all, { ...base, kind: "both", nowSlot: "lunch", explicit: true, range: Infinity })), ["f", "s", "s2"]);
    eq("時段：沒有目前時段（凌晨）不限定", ids(api.pickCandidates(all, { ...base, kind: "both", nowSlot: null, range: Infinity })), ["f", "s", "s2"]);
  }

  // ── 行政區：只抽這一區 ──
  const dOrigin = { kind: "district", district: "甲區", lat: O.lat, lng: O.lng };
  {
    const x1 = mk("x1", "food", 23.5, 121.5, { district: "甲區" });
    const x2 = mk("x2", "food", O.lat, O.lng, { district: "乙區" });
    eq("只抽這一區：不看距離、只留該區", ids(api.pickCandidates([x1, x2], { origin: dOrigin, kind: "food", nowSlot: null, explicit: false, range: api.DISTRICT_ONLY })), ["x1"]);
  }

  // ── 放寬：依序放寬、行政區模式不放寬 ──
  {
    const m800 = mk("m800", "food", northOf(O.lat, O.lng, 800), O.lng);
    const m2000 = mk("m2000", "food", northOf(O.lat, O.lng, 2000), O.lng);
    const m5000 = mk("m5000", "food", northOf(O.lat, O.lng, 5000), O.lng);
    eq("放寬順序取自 DRAW", DRAW.relaxOrder, [500, 1000, 3000, Infinity]);
    eq("放寬步驟：從 500 m 起", api.relaxSteps(500), [500, 1000, 3000, Infinity]);
    eq("放寬步驟：從 3 km 起", api.relaxSteps(3000), [3000, Infinity]);
    eq("放寬步驟：不限只有自己", api.relaxSteps(Infinity), [Infinity]);
    const r1 = api.resolveCandidates([m800, m2000, m5000], { ...base, range: 500 });
    eq("500 m 內沒有：放寬到 1 km", [ids(r1.list), r1.range, r1.relaxed, r1.empty], [["m800"], 1000, true, null]);
    const r2 = api.resolveCandidates([m2000, m5000], { ...base, range: 500 });
    eq("500 m、1 km 都沒有：放寬到 3 km", [ids(r2.list), r2.range, r2.relaxed], [["m2000"], 3000, true]);
    const r3 = api.resolveCandidates([m5000], { ...base, range: 500 });
    eq("放寬到不限", [ids(r3.list), r3.range, r3.relaxed], [["m5000"], Infinity, true]);
    const r4 = api.resolveCandidates([m800], { ...base, range: 1000 });
    eq("原範圍有結果就不放寬", [ids(r4.list), r4.range, r4.relaxed, r4.requested], [["m800"], 1000, false, 1000]);
    const r5 = api.resolveCandidates([], { ...base, range: 500 });
    eq("不限仍 0 家：empty 為 all", [r5.list.length, r5.empty, r5.relaxed], [0, "all", false]);
    const r6 = api.resolveCandidates([mk("sp", "spot", O.lat, O.lng)], { ...base, kind: "food", range: 500 });
    eq("種類不符不會因放寬而變多", [r6.list.length, r6.empty], [0, "all"]);
    const far = mk("far", "food", 23.5, 121.5, { district: "乙區" });
    const r7 = api.resolveCandidates([far], { origin: dOrigin, kind: "food", nowSlot: null, explicit: false, range: api.DISTRICT_ONLY });
    eq("行政區模式 0 家：不跨區放寬", [r7.list.length, r7.range, r7.relaxed, r7.empty], [0, api.DISTRICT_ONLY, false, "district"]);
    const near1 = mk("near1", "food", O.lat, O.lng, { district: "乙區" });
    const r8 = api.resolveCandidates([near1], { origin: dOrigin, kind: "food", nowSlot: null, explicit: false, range: api.DISTRICT_ONLY });
    eq("行政區模式：鄰區就在附近也不抽", r8.list.length, 0);
    const r9 = api.resolveCandidates([mk("z", "food", northOf(O.lat, O.lng, 700), O.lng, { district: "乙區" })], { origin: dOrigin, kind: "food", nowSlot: null, explicit: false, range: 500 });
    eq("行政區起點搭配距離範圍：可放寬", [r9.range, r9.relaxed], [1000, true]);
  }

  // ── 不重複 ──
  {
    const list = ["n1", "n2", "n3", "n4"].map((id) => mk(id, "food", O.lat, O.lng));
    const rand = mulberry32(7);
    const nr = api.createNoRepeat();
    const got = [];
    for (let i = 0; i < 4; i++) {
      const r = nr.pick(list, "k1", rand);
      got.push(r.entry.p.id);
      eq(`不重複：第 ${i + 1} 次不是重新開始`, r.restarted, false);
    }
    eq("不重複：抽完前 4 次全部不同", new Set(got).size, 4);
    const r5 = nr.pick(list, "k1", rand);
    eq("抽完後再抽：重新開始並仍可抽到", [r5.restarted, list.some((e) => e.p.id === r5.entry.p.id)], [true, true]);
    eq("重置後記憶只剩剛抽的 1 筆", nr.size, 1);
    const after = [r5.entry.p.id];
    for (let i = 0; i < 3; i++) after.push(nr.pick(list, "k1", rand).entry.p.id);
    eq("重置後下一輪同樣不重複", new Set(after).size, 4);

    const nr2 = api.createNoRepeat();
    nr2.pick(list, "A", rand);
    nr2.pick(list, "A", rand);
    eq("同條件累積 2 筆", nr2.size, 2);
    nr2.pick(list, "B", rand);
    eq("條件改變：清空後只剩新抽的 1 筆", nr2.size, 1);
    const first = nr2.pick(list.slice(0, 1), "C", rand);
    const again = nr2.pick(list.slice(0, 1), "C", rand);
    eq("只有一家：第二次視為抽完重來", [first.restarted, again.restarted, again.entry.p.id], [false, true, "n1"]);
    eq("空候選：沒有結果也不算重新開始", api.createNoRepeat().pick([], "x", rand), { entry: null, restarted: false });
    nr2.reset();
    eq("reset 清空", nr2.size, 0);
    const ka = api.conditionKey(["center", "a", Infinity, "food", null, [""]]);
    eq("conditionKey：相同內容相同", ka, api.conditionKey(["center", "a", Infinity, "food", null, [""]]));
    eq("conditionKey：種類不同就不同", ka === api.conditionKey(["center", "a", Infinity, "spot", null, [""]]), false);
  }
  return { fail, total };
}

// 預設條件（畫面中心、不限、美食、無側欄篩選）下，候選與舊版抽籤逐筆相同。舊版：panel.result 中 kind === "food" 且（有勾時段或沒有目前時段或符合目前時段）
function runDefault(api, label) {
  let fail = 0;
  let total = 0;
  const entries = seed.map(entryOf);
  const center = api.centerOrigin(entries, 0, 0);
  const slots = [null, ...MEAL.slots.map((s) => s.id)];
  for (const explicit of [false, true]) {
    for (const nowSlot of slots) {
      const oldList = entries.filter((e) => e.p.kind === "food" && (explicit || !nowSlot || slotsOf(e.d).includes(nowSlot)));
      const res = api.resolveCandidates(entries, { origin: center, kind: "food", nowSlot, explicit, range: Infinity });
      total++;
      const same = res.list.length === oldList.length && res.list.every((e, i) => e.p.id === oldList[i].p.id) && !res.relaxed;
      if (!same) {
        fail++;
        console.log(`  失敗 [${label}] 預設條件與舊邏輯不同（explicit=${explicit}、時段=${nowSlot}）：新 ${res.list.length} 筆、舊 ${oldList.length} 筆`);
      }
    }
  }
  return { fail, total };
}

const mutants = {
  "500 m 範圍多算 2 m": { ...real, pickCandidates: (l, o) => real.pickCandidates(l, { ...o, range: o.range === Infinity || o.range === real.DISTRICT_ONLY ? o.range : o.range + 2 }) },
  "放寬時直接跳到不限": { ...real, relaxSteps: (r) => (r === Infinity ? [Infinity] : [r, Infinity]) },
  "行政區模式也放寬": { ...real, resolveCandidates: (l, o) => real.resolveCandidates(l, o.range === real.DISTRICT_ONLY ? { ...o, range: Infinity } : o) },
  "條件改變不清空紀錄": {
    ...real,
    createNoRepeat: () => {
      const inner = real.createNoRepeat();
      return { ...inner, pick: (l, _k, r) => inner.pick(l, "same", r), get size() { return inner.size; } };
    },
  },
};

if (process.argv.includes("--mutant")) {
  const m = Object.values(mutants)[0];
  const r = run(m, "壞版本");
  console.log(`壞版本失敗 ${r.fail} 項（預期大於 0，exit 1）`);
  process.exit(r.fail > 0 ? 1 : 0);
}
console.log("正式版本");
const a = run(real, "正式");
const b = runDefault(real, "正式");
const total = a.total + b.total;
const fail = a.fail + b.fail;
console.log(`  斷言 ${total} 項，通過 ${total - fail} 項，失敗 ${fail} 項`);
console.log("故意寫壞的版本（必須被抓到）");
let missed = 0;
for (const [name, api] of Object.entries(mutants)) {
  const f = run(api, name).fail;
  console.log(`  ${name}：抓到 ${f} 項失敗${f ? "" : "（沒抓到，測試無效）"}`);
  if (!f) missed++;
}
const ok = fail === 0 && missed === 0 && total > 0;
console.log(ok ? `通過（${total - fail}/${total} 項）` : `未通過：正式版失敗 ${fail} 項、壞版本漏抓 ${missed} 個`);
process.exit(ok ? 0 : 1);
