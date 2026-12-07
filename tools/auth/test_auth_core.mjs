// 登入與使用者功能純函式的測試（web/js/auth-core.js）：API 位址解析、登入回傳、集章合併前過濾與合併、投稿與行程驗證、分享網址、行程轉路線；
// 並與後端（worker/src）交叉比對：來源網址驗證規則、投稿分類清單、行程站點驗證要接受與拒絕相同的輸入。
// 用法：node tools/auth/test_auth_core.mjs          全部通過 exit 0，否則 exit 1
//       AUTH_BREAK=1 node tools/auth/test_auth_core.mjs   故意破壞一項輸入，必須 exit 1（證明測試抓得到錯）
import { CATEGORY_ZH, DISTRICT_ORDER } from "../../web/js/config.js";
import {
  resolveApi, parseLoginHash, parseTripParam, shareLink, returnTo, stampsPayload, mergeBooks, sameBook, validSourceUrl, validateSubmission,
  tripPayload, moveItem, addStop, draftFromTrip, tripToRoute, STAMP_T_MIN, LIMITS, normalizeUsername, validateCredentials,
} from "../../web/js/auth-core.js";
import { validSourceUrl as workerValidUrl, normalizeStops } from "../../worker/src/api-user.js";
import { CATEGORIES } from "../../worker/src/poi.js";
import { normalizeUsername as workerUsername, passwordError } from "../../worker/src/password.js";

const BREAK = process.env.AUTH_BREAK === "1";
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

const PROD = "https://khmap-api.08009527.xyz";
const NOW = Date.parse("2026-10-28T12:00:00Z");

t("resolveApi：本機頁面接受 ?api= 覆寫並去掉路徑", () => {
  eq(resolveApi("?api=http://localhost:8787/x/y", "localhost", PROD), "http://localhost:8787");
  eq(resolveApi("?api=http://127.0.0.1:8787", "127.0.0.1", PROD), "http://127.0.0.1:8787");
});
t("resolveApi：正式網域不接受覆寫", () => {
  eq(resolveApi("?api=http://evil.example", "khmap.08009527.xyz", PROD), PROD);
  eq(resolveApi("?api=http://localhost:8787", "demo-site.demo-account.workers.dev", PROD), PROD);
});
t("resolveApi：非 http(s) 或亂碼忽略、沒參數用預設", () => {
  eq(resolveApi("?api=javascript:alert(1)", "localhost", PROD), PROD);
  eq(resolveApi("?api=not a url", "localhost", PROD), PROD);
  eq(resolveApi("", "localhost", PROD), PROD);
  eq(resolveApi("", "khmap.08009527.xyz", PROD + "/"), PROD);
});
t("parseLoginHash", () => {
  eq(parseLoginHash("#login=ok"), { ok: true });
  eq(parseLoginHash("#login=error&reason=denied"), { ok: false, reason: "denied" });
  eq(parseLoginHash("#login=error&reason=state"), { ok: false, reason: "state" });
  eq(parseLoginHash("#login=error&reason=weird"), { ok: false, reason: "provider" });
  eq(parseLoginHash("#login=error"), { ok: false, reason: "provider" });
  eq(parseLoginHash("#other=1"), null);
  eq(parseLoginHash(""), null);
});
t("parseTripParam：只接受 10 至 64 字的 base64url", () => {
  eq(parseTripParam("?trip=47sSDXBqZlaCbUqYTOorAg"), "47sSDXBqZlaCbUqYTOorAg");
  eq(parseTripParam("?trip=short"), null);
  eq(parseTripParam("?trip=" + encodeURIComponent("<img src=x>aaaaaaaaaaaa")), null);
  eq(parseTripParam("?trip=" + "a".repeat(65)), null);
  eq(parseTripParam("?poi=kh-0001"), null);
});
t("shareLink 與 returnTo", () => {
  eq(shareLink("https://khmap.08009527.xyz", "/", "TOKEN12345678"), "https://khmap.08009527.xyz/?trip=TOKEN12345678");
  eq(shareLink("https://khmap.08009527.xyz", "/", "TOKEN12345678", { en: true }), "https://khmap.08009527.xyz/?trip=TOKEN12345678&lang=en");
  eq(shareLink("http://localhost:8940", "/web/index.html", "TOKEN12345678", { api: "http://localhost:8787" }), "http://localhost:8940/web/index.html?trip=TOKEN12345678&api=http%3A%2F%2Flocalhost%3A8787");
  eq(returnTo("https://khmap.08009527.xyz", "/", "?trip=ABCDEFGHIJKL&lang=en"), "https://khmap.08009527.xyz/?lang=en");
  eq(returnTo("http://localhost:8940", "/web/index.html", ""), "http://localhost:8940/web/index.html");
});

// ── 集章 ──
const D0 = DISTRICT_ORDER[0];
const D1 = DISTRICT_ORDER[1];
const D2 = DISTRICT_ORDER[2];
const valid = new Set(DISTRICT_ORDER);
t("stampsPayload：濾掉舊格式 t=0、未來時間、非整數、未知區名", () => {
  const book = {
    v: 1,
    stamps: {
      [D0]: { t: NOW - 1000, q: "q1" },
      [D1]: { t: 0, q: "" },
      [D2]: { t: NOW + 3 * 86400e3, q: "q3" },
      [DISTRICT_ORDER[3]]: { t: 1.5e12 + 0.5, q: "q4" },
      [DISTRICT_ORDER[4]]: { t: STAMP_T_MIN - 1, q: "q5" },
      火星區: { t: NOW, q: "x" },
    },
  };
  eq(stampsPayload(book, NOW, valid), { v: 1, stamps: { [D0]: { t: NOW - 1000, q: "q1" } } });
});
t("stampsPayload：邊界、q 截斷、空冊", () => {
  const out = stampsPayload({ v: 1, stamps: { [D0]: { t: STAMP_T_MIN, q: "x".repeat(60) }, [D1]: { t: NOW + 86400e3, q: 5 } } }, NOW, valid);
  eq(out.stamps[D0].q.length, 40);
  eq(out.stamps[D1], { t: NOW + 86400e3, q: "" });
  eq(stampsPayload(null, NOW), { v: 1, stamps: {} });
});
t("mergeBooks：同區取較早的 t，雲端有效時蓋過本機的舊格式", () => {
  const local = { v: 1, stamps: { [D0]: { t: 2000000000000, q: "L" }, [D1]: { t: 0, q: "" }, [D2]: { t: 1700000000000, q: "L2" } } };
  const cloud = { v: 1, stamps: { [D0]: { t: 1900000000000, q: "C" }, [D1]: { t: 1800000000000, q: "C1" } } };
  const m = mergeBooks(local, cloud, valid);
  eq(m.stamps[D0], { t: 1900000000000, q: "C" });
  eq(m.stamps[D1], { t: 1800000000000, q: "C1" });
  eq(m.stamps[D2], { t: 1700000000000, q: "L2" });
});
t("mergeBooks：本機的舊格式在雲端沒有時保留", () => {
  const m = mergeBooks({ v: 1, stamps: { [D1]: { t: 0, q: "" } } }, { v: 1, stamps: {} }, valid);
  eq(m.stamps[D1], { t: 0, q: "" });
  eq(mergeBooks(null, null), { v: 1, stamps: {} });
});
t("mergeBooks：未知區名丟掉、本機較早時保留本機", () => {
  const m = mergeBooks({ v: 1, stamps: { [D0]: { t: 1700000000000, q: "L" }, 火星區: { t: NOW, q: "" } } }, { v: 1, stamps: { [D0]: { t: 1900000000000, q: "C" } } }, valid);
  eq(Object.keys(m.stamps), [D0]);
  eq(m.stamps[D0].q, "L");
});
t("sameBook", () => {
  const a = { v: 1, stamps: { [D0]: { t: 1, q: "a" } } };
  ok(sameBook(a, { v: 1, stamps: { [D0]: { t: 1, q: "a" } } }), "相同");
  ok(!sameBook(a, { v: 1, stamps: { [D0]: { t: 2, q: "a" } } }), "t 不同");
  ok(!sameBook(a, { v: 1, stamps: {} }), "數量不同");
});

// ── 投稿 ──
t("validSourceUrl 與後端規則相同（交叉比對）", () => {
  const cases = [
    "https://maps.google.com/?q=x", "https://example.com", "http://example.com", "ftp://example.com", "https://localhost/a", "https://127.0.0.1/a", "https://[::1]/a",
    "https://user:pw@example.com/", "https://nodot/", "  https://example.com/a?x=<y>  ", "", "   ", "javascript:alert(1)", "https://" + "a".repeat(600) + ".com", "not a url", "https://goo.gl/maps/abc", null, 5,
  ];
  for (const c of cases) eq(validSourceUrl(c), workerValidUrl(c), `輸入 ${JSON.stringify(c)}`);
});
t("投稿分類：config 的 CATEGORY_ZH 鍵與後端清單相同（24 類）", () => {
  eq(Object.keys(CATEGORY_ZH).sort(), [...CATEGORIES].sort());
  eq(CATEGORIES.length, 24);
});
t("validateSubmission：必填、上限、網址、分類", () => {
  const good = { name: " 店名 ", address: "高雄市", category: "cafe", note: "", source_url: "https://example.com/a" };
  let r = validateSubmission(good, CATEGORIES);
  eq(r.errors, {});
  eq(r.values.name, "店名");
  r = validateSubmission({ name: "", address: "", category: "", note: "x".repeat(201), source_url: "http://x.com" }, CATEGORIES);
  eq(r.errors, { name: "required", address: "required", category: "badCategory", note: "tooLong", source_url: "badUrl" });
  r = validateSubmission({ ...good, name: "n".repeat(61), address: "a".repeat(101), source_url: "" }, CATEGORIES);
  eq(r.errors, { name: "tooLong", address: "tooLong", source_url: "required" });
  r = validateSubmission({ ...good, name: "<img src=x onerror=alert(1)>" }, CATEGORIES);
  eq(r.errors, {});
  eq(r.values.name, "<img src=x onerror=alert(1)>");
});

// ── 行程 ──
const IDS = new Set(["kh-0001", "kh-0002", "kh-0003"]);
t("tripPayload：整理 arrive、stay，空字串視為沒填", () => {
  const r = tripPayload({ title: " 行程 ", stops: [{ poi: "kh-0001", arrive: "10:00", stay: "60" }, { poi: "kh-0002", arrive: "", stay: "" }, { poi: "kh-0003" }] });
  ok(r.ok, "應通過");
  eq(r.body, { title: "行程", stops: [{ poi: "kh-0001", arrive: "10:00", stay: 60 }, { poi: "kh-0002" }, { poi: "kh-0003" }] });
});
t("tripPayload：錯誤情形", () => {
  eq(tripPayload({ title: "", stops: [{ poi: "kh-0001" }] }).errors.title, "required");
  eq(tripPayload({ title: "x".repeat(51), stops: [{ poi: "kh-0001" }] }).errors.title, "tooLong");
  eq(tripPayload({ title: "a", stops: [] }).errors.stops, "tooFew");
  eq(tripPayload({ title: "a", stops: Array.from({ length: 13 }, () => ({ poi: "kh-0001" })) }).errors.stops, "tooMany");
  eq(tripPayload({ title: "a", stops: [{ poi: "kh-0001", arrive: "25:00" }] }).errors.stopErrors, ["badTime"]);
  eq(tripPayload({ title: "a", stops: [{ poi: "kh-0001", stay: "4" }] }).errors.stopErrors, ["badStay"]);
  eq(tripPayload({ title: "a", stops: [{ poi: "kh-0001", stay: "601" }] }).errors.stopErrors, ["badStay"]);
  eq(tripPayload({ title: "a", stops: [{ poi: "kh-0001", stay: "12.5" }] }).errors.stopErrors, ["badStay"]);
  eq(tripPayload({ title: "a", stops: [{ poi: "../x" }] }).errors.stopErrors, ["badPoi"]);
});
t("tripPayload 與後端 normalizeStops 接受相同的站點", () => {
  const stops = [{ poi: "kh-0001", arrive: "09:05", stay: "5" }, { poi: "kh-0002", stay: "600" }, { poi: "kh-0003", arrive: "23:59" }];
  const r = tripPayload({ title: "a", stops });
  ok(r.ok, "前端應通過");
  eq(normalizeStops(r.body.stops, IDS), r.body.stops);
  for (const bad of [{ poi: "kh-0001", arrive: "24:00" }, { poi: "kh-0001", stay: "4" }, { poi: "kh-0001", stay: "601" }]) {
    ok(!tripPayload({ title: "a", stops: [bad] }).ok, "前端應拒絕 " + JSON.stringify(bad));
    let threw = false;
    try {
      normalizeStops([{ ...bad, stay: bad.stay === undefined ? undefined : Number(bad.stay) }], IDS);
    } catch {
      threw = true;
    }
    ok(threw, "後端應拒絕 " + JSON.stringify(bad));
  }
});
t("moveItem：上移、下移、越界", () => {
  eq(moveItem([1, 2, 3], 2, -1), [1, 3, 2]);
  eq(moveItem([1, 2, 3], 0, 1), [2, 1, 3]);
  eq(moveItem([1, 2, 3], 0, -1), [1, 2, 3]);
  eq(moveItem([1, 2, 3], 2, 1), [1, 2, 3]);
  const src = [1, 2];
  ok(moveItem(src, 0, 1) !== src, "要回傳複本");
});
t("addStop：上限 12 站", () => {
  let d = { title: "a", stops: [] };
  for (let i = 0; i < 12; i++) {
    const r = addStop(d, "kh-0001");
    ok(r.added, `第 ${i + 1} 站應加入`);
    d = r.draft;
  }
  const r = addStop(d, "kh-0002");
  ok(!r.added && r.draft.stops.length === 12, "第 13 站不加入");
});
t("draftFromTrip", () => {
  const d = draftFromTrip({ id: "i", title: "T", stops: [{ poi: "kh-0001", arrive: "10:00", stay: 30 }, { poi: "kh-0002" }] });
  eq(d, { id: "i", title: "T", stops: [{ poi: "kh-0001", arrive: "10:00", stay: "30" }, { poi: "kh-0002", arrive: "", stay: "" }] });
});
t("tripToRoute：形狀、作者、內容改變時 id 改變、標題 XSS 字串原樣保留", () => {
  const trip = { title: "<img src=x onerror=alert(1)>", stops: [{ poi: "kh-0001", arrive: "10:00", stay: 60 }, { poi: "kh-0002" }] };
  const r = tripToRoute(trip, { owner: "小明", color: "#e0517a" });
  ok(r.user === true && !r.day, "user 路線");
  eq(r.stops, [{ poi: "kh-0001" }, { poi: "kh-0002" }]);
  eq(r.userStops, [{ arrive: "10:00", stay: 60 }, { arrive: "", stay: 0 }]);
  eq(r.name, trip.title);
  eq(r.intro, "作者：小明");
  eq(r.minutes, 60);
  const r2 = tripToRoute({ ...trip, stops: [...trip.stops, { poi: "kh-0003" }] }, { owner: "小明" });
  ok(r.id !== r2.id, "站點變了 id 要變");
  eq(tripToRoute(trip, { owner: "小明" }).id, r.id);
  ok(LIMITS.stopsMax === 12, "站數上限");
});

t("normalizeUsername：NFKC 與小寫，只收 3 至 32 字元的英數與 _ . -", () => {
  eq(normalizeUsername("ＡＬＩＣＥ"), "alice");
  eq(normalizeUsername("Alice_01"), "alice_01");
  for (const bad of ["ab", "a".repeat(33), "小明小明", "a b c", "-abc", "a@b", "", null, 12]) eq(normalizeUsername(bad), null, String(bad));
  eq(normalizeUsername("a".repeat(32)), "a".repeat(32));
});
t("validateCredentials：錯誤代碼", () => {
  const pw = "password-1";
  eq(validateCredentials({ username: "alice", password: pw }).errors, {});
  eq(validateCredentials({ username: "a", password: pw }).errors, { username: "badUsername" });
  eq(validateCredentials({ username: "alice", password: "short" }).errors, { password: "pwShort" });
  eq(validateCredentials({ username: "alice", password: "a".repeat(129) }).errors, { password: "pwLong" });
  eq(validateCredentials({ username: "alice", password: "abcd\u0007efgh" }).errors, { password: "pwControl" });
  eq(validateCredentials({ username: "alice-user", password: "ALICE-user" }).errors, { password: "pwSameAsUser" });
  eq(validateCredentials({ username: "alice", password: "😀".repeat(128) }).errors, {});
  eq(validateCredentials({ username: "alice", password: "😀".repeat(129) }).errors, { password: "pwLong" });
  eq(validateCredentials({ username: "alice", password: pw, display_name: "x".repeat(61) }).errors, { display_name: "nameLong" });
});
t("帳密規則與後端交叉比對：前端與後端對同一組輸入的接受或拒絕相同", () => {
  for (const u of ["alice", "ＡＬＩＣＥ", "ab", "a".repeat(32), "a".repeat(33), "小明", "a b", "_abc", "a.b-c_d", "A1"]) eq(normalizeUsername(u), workerUsername(u), u);
  const cases = [["alice", "password-1"], ["alice", "short"], ["alice", "a".repeat(129)], ["alice", "😀".repeat(128)], ["alice", "ab\u0000cdefgh"], ["alice-user", "ALICE-USER"], ["alice", "ｐａｓｓｗｏｒｄ１"]];
  for (const [u, p] of cases) eq(Object.keys(validateCredentials({ username: u, password: p }).errors).length === 0, passwordError(p, u) === null, `${u}/${p.length}`);
});

if (BREAK) {
  // 破壞：在後端分類清單多放一個前端沒有的分類，交叉比對必須失敗
  CATEGORIES.push("hack");
  t("故意破壞", () => eq(Object.keys(CATEGORY_ZH).sort(), [...CATEGORIES].sort()));
}

if (fails.length) {
  console.error(`失敗 ${fails.length} 項（通過 ${pass} 項）：`);
  for (const f of fails) console.error(" - " + f);
  process.exit(1);
}
process.stdout.write(`全部通過（${pass} 項）\n`);
