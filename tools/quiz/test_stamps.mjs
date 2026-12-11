// N5 闖關集章的純函式測試（web/js/stamps-core.js、stamp-art.js）：抽題、判定、紀錄序列化與版本升級、38 區全部可蓋章。
// 用法：node tools/quiz/test_stamps.mjs          全部通過 exit 0，否則 exit 1
//       STAMPS_BREAK=1 node tools/quiz/test_stamps.mjs   故意破壞資料，必須 exit 1（證明測試抓得到錯）
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DISTRICT_ORDER, STAMP_DISTRICTS, STAMPS } from "../../web/js/config.js";
import { emptyBook, parseBook, serializeBook, saveBook, hasStamp, award, stampCount, isCorrect, pickQuestion, validateQuiz, BOOK_VERSION, sanitizeNick, certDateText, certInfo, canDownloadCert, certFileName, certGrid, standaloneStampSvg, NICK_MAX } from "../../web/js/stamps-core.js";
import { writeKey, readKey } from "../../web/js/store.js";
import { STAMP_ICON, stampSvg } from "../../web/js/stamp-art.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const quiz = JSON.parse(readFileSync(root + "data/quiz/quiz.json", "utf8"));
const BREAK = process.env.STAMPS_BREAK === "1";
if (BREAK) quiz.districts[DISTRICT_ORDER[0]].questions[0].answer = 7;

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
// 固定種子的亂數
const lcg = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// ── 資料 ──
t("區數為 38", () => {
  eq(DISTRICT_ORDER.length, 38);
  eq(new Set(DISTRICT_ORDER).size, 38);
  eq(STAMPS.total, 38);
});
t("集章單位：高雄未設 stamps.districts，STAMP_DISTRICTS 與 DISTRICT_ORDER 相同，STAMPS.total 等於其長度", () => {
  eq(STAMP_DISTRICTS, DISTRICT_ORDER);
  eq(STAMPS.total, STAMP_DISTRICTS.length);
});
t("題庫 38 區各 3 題，格式完整", () => eq(validateQuiz(quiz, DISTRICT_ORDER), []));
t("每區都有章的圖示與造型", () => {
  for (const d of DISTRICT_ORDER) {
    ok(STAMP_ICON[d], `${d} 沒有圖示`);
    const svg = stampSvg(d, d.replace(/區$/, ""));
    ok(svg.startsWith("<svg") && svg.includes(d.replace(/區$/, "")), `${d} 章 SVG 不完整`);
  }
  eq(Object.keys(STAMP_ICON).length, 38);
});

// ── 驗證器本身要抓得到錯 ──
t("validateQuiz 抓得到缺區、答案越界、缺來源、選項不足", () => {
  const bad = structuredClone(quiz);
  delete bad.districts[DISTRICT_ORDER[1]];
  bad.districts[DISTRICT_ORDER[2]].questions[0].answer = 3;
  bad.districts[DISTRICT_ORDER[3]].questions[1].sources = [];
  bad.districts[DISTRICT_ORDER[4]].questions[2].options_en = ["a", "b"];
  const errs = validateQuiz(bad, DISTRICT_ORDER);
  ok(errs.length >= 4, `只抓到 ${errs.length} 個錯`);
});

// ── 判定 ──
t("isCorrect 只有正解 index 為真", () => {
  for (const d of DISTRICT_ORDER)
    for (const q of quiz.districts[d].questions) {
      for (let i = 0; i < 3; i++) eq(isCorrect(q, i), i === q.answer, q.id);
      ok(!isCorrect(q, -1) && !isCorrect(q, "1") && !isCorrect(q, undefined), `${q.id} 非整數輸入判為正確`);
    }
});

// ── 抽題 ──
t("三題輪流：同一輪三題各出現一次，下一輪重新開始", () => {
  const qs = quiz.districts["旗津區"].questions;
  const rand = lcg(7);
  let tried = [];
  for (let round = 0; round < 5; round++) {
    const seen = [];
    for (let k = 0; k < 3; k++) {
      const r = pickQuestion(qs, tried, rand);
      ok(!seen.includes(r.q.id), `同輪重複 ${r.q.id}`);
      seen.push(r.q.id);
      tried = r.tried;
    }
    eq([...seen].sort(), qs.map((q) => q.id).sort());
  }
});
t("新一輪的第一題不等於上一輪最後一題", () => {
  const qs = quiz.districts["旗津區"].questions;
  for (let seed = 1; seed < 50; seed++) {
    const rand = lcg(seed);
    let tried = [];
    let last = null;
    for (let k = 0; k < 3; k++) {
      const r = pickQuestion(qs, tried, rand);
      tried = r.tried;
      last = r.q.id;
    }
    const next = pickQuestion(qs, tried, rand);
    ok(next.q.id !== last, `種子 ${seed}：連續抽到 ${last}`);
  }
});
t("抽題涵蓋所有題目（隨機不偏）", () => {
  const qs = quiz.districts["美濃區"].questions;
  const hit = new Set();
  for (let seed = 1; seed < 40; seed++) hit.add(pickQuestion(qs, [], lcg(seed)).q.id);
  eq(hit.size, 3);
});
t("題數不足與空題庫不當機", () => {
  eq(pickQuestion([], [], Math.random), { q: null, tried: [] });
  const one = [{ id: "x" }];
  eq(pickQuestion(one, ["x"], Math.random).q.id, "x");
  eq(pickQuestion(quiz.districts["旗津區"].questions, ["不存在的 id"], () => 0.99).tried.length, 1);
});

// ── 蓋章與紀錄 ──
t("38 區全部可蓋章，計數 38，序列化往返後仍為 38", () => {
  let book = emptyBook();
  for (const d of DISTRICT_ORDER) {
    const q = quiz.districts[d].questions.find((x) => isCorrect(x, x.answer));
    book = award(book, d, q.id, 1000);
    ok(hasStamp(book, d), `${d} 未蓋上`);
  }
  eq(stampCount(book, DISTRICT_ORDER), 38);
  const { book: back, migrated } = parseBook(serializeBook(book), new Set(DISTRICT_ORDER));
  eq(migrated, false);
  eq(stampCount(back, DISTRICT_ORDER), 38);
  eq(back, book);
});
t("超過 32 區仍正確（不是 32 位元遮罩）", () => {
  let book = emptyBook();
  for (const d of DISTRICT_ORDER.slice(32)) book = award(book, d, "q", 1);
  eq(stampCount(book, DISTRICT_ORDER), 6);
  for (const d of DISTRICT_ORDER.slice(0, 32)) ok(!hasStamp(book, d), `${d} 被誤判有章`);
});
t("award 不改動原冊、重複蓋章保留最早紀錄", () => {
  const a = emptyBook();
  const b = award(a, "旗津區", "q1", 100);
  eq(a, emptyBook());
  const c = award(b, "旗津區", "q2", 200);
  eq(c.stamps["旗津區"], { t: 100, q: "q1" });
});
t("清除後為空冊", () => eq(stampCount(emptyBook(), DISTRICT_ORDER), 0));
t("版本 0（區名陣列）升級為版本 1，並濾掉不合法區名", () => {
  const r = parseBook(JSON.stringify(["旗津區", "美濃區", "不存在區", 5]), new Set(DISTRICT_ORDER));
  eq(r.migrated, true);
  eq(r.book.v, BOOK_VERSION);
  eq(Object.keys(r.book.stamps).sort(), ["旗津區", "美濃區"].sort());
});
t("損壞、未來版本、型別錯誤一律回空冊且不丟例外", () => {
  for (const raw of ["{壞掉", "", "null", "123", '"abc"', JSON.stringify({ v: 99, stamps: { 旗津區: { t: 1, q: "a" } } }), JSON.stringify({ v: 1 }), JSON.stringify({ v: 1, stamps: [] })]) {
    const r = parseBook(raw, new Set(DISTRICT_ORDER));
    eq(r.book, emptyBook(), raw);
    eq(r.migrated, false);
  }
});
t("版本 1 內容的欄位被清理（非數字時間、非字串題號）", () => {
  const r = parseBook(JSON.stringify({ v: 1, stamps: { 旗津區: { t: "x", q: 5 }, 假區: { t: 1, q: "a" }, 美濃區: null } }), new Set(DISTRICT_ORDER));
  eq(r.book.stamps, { 旗津區: { t: 0, q: "" } });
});

// ── 證書純函式（暱稱、日期、統計、檔名、版面、獨立 SVG）──
// 檢查寫成接受 api 的函式，另帶 4 個故意寫壞的版本，必須被抓到，否則這組測試本身無效
const certApi = { sanitizeNick, certDateText, certInfo, canDownloadCert, certFileName, certGrid, standaloneStampSvg };
function certChecks(api) {
  const bad = [];
  const chk = (name, fn) => {
    try {
      fn();
    } catch (e) {
      bad.push(`${name}: ${e.message}`);
    }
  };
  chk("暱稱最長 20 字", () => eq([...api.sanitizeNick("甲".repeat(50))].length, NICK_MAX));
  chk("暱稱以字元計不拆開代理對", () => eq([...api.sanitizeNick("😀".repeat(25))].length, NICK_MAX));
  chk("暱稱去頭尾空白、合併空白、移除控制與零寬字元", () => eq(api.sanitizeNick("  小\u200b明 \n\t 阿\u0007 "), "小明 阿"));
  chk("暱稱空值與非字串", () => eq([api.sanitizeNick(""), api.sanitizeNick(null), api.sanitizeNick(undefined), api.sanitizeNick(123)], ["", "", "", "123"]));
  chk("日期用台北時區（UTC 16:00 已是隔天）", () => eq([api.certDateText(Date.UTC(2026, 9, 28, 15, 59)), api.certDateText(Date.UTC(2026, 9, 28, 16, 0))], ["2026-10-28", "2026-10-29"]));
  const some = { v: 1, stamps: { 旗津區: { t: 1, q: "a" }, 美濃區: { t: 2, q: "b" } } };
  const all = { v: 1, stamps: Object.fromEntries(DISTRICT_ORDER.map((d) => [d, { t: 1, q: "x" }])) };
  const none = emptyBook();
  chk("證書統計：已集數、順序、未集滿", () => {
    const i = api.certInfo(some, DISTRICT_ORDER, STAMPS.total);
    eq([i.n, i.total, i.full], [2, 38, false]);
    eq(i.names, DISTRICT_ORDER.filter((d) => d === "旗津區" || d === "美濃區"));
  });
  chk("集滿 38 章才算 full", () => {
    eq(api.certInfo(all, DISTRICT_ORDER, 38).full, true);
    const almost = { v: 1, stamps: { ...all.stamps } };
    delete almost.stamps[DISTRICT_ORDER[37]];
    eq([api.certInfo(almost, DISTRICT_ORDER, 38).n, api.certInfo(almost, DISTRICT_ORDER, 38).full], [37, false]);
  });
  chk("0 章不可下載、1 章可下載", () => eq([api.canDownloadCert(api.certInfo(none, DISTRICT_ORDER, 38)), api.canDownloadCert(api.certInfo(some, DISTRICT_ORDER, 38))], [false, true]));
  chk("檔名：一般與全區制霸不同", () => eq([api.certFileName(api.certInfo(some, DISTRICT_ORDER, 38)), api.certFileName(api.certInfo(all, DISTRICT_ORDER, 38))], ["kaohsiung-stamps-2-of-38.png", "kaohsiung-stamps-all-38.png"]));
  chk("版面：1 至 38 枚章都在框內、不重疊、數量正確", () => {
    const box = { x: 100, y: 500, w: 1000, h: 700 };
    for (let n = 1; n <= 38; n++) {
      const g = api.certGrid(n, box, 12, 150);
      eq(g.cells.length, n, `n=${n} 格數`);
      ok(g.size > 0 && g.size <= 150, `n=${n} 邊長 ${g.size}`);
      for (const c of g.cells) ok(c.x >= box.x && c.y >= box.y && c.x + g.size <= box.x + box.w && c.y + g.size <= box.y + box.h, `n=${n} 超出框`);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) ok(Math.abs(g.cells[i].x - g.cells[j].x) >= g.size || Math.abs(g.cells[i].y - g.cells[j].y) >= g.size, `n=${n} 第 ${i} 與 ${j} 枚重疊`);
    }
    eq(api.certGrid(0, box).cells, []);
  });
  chk("獨立 SVG：補 xmlns、寬高、套色，不留 CSS 變數", () => {
    const svg = api.standaloneStampSvg(stampSvg("旗津區", "旗津"), "#e0517a", 160);
    ok(svg.includes('xmlns="http://www.w3.org/2000/svg"') && svg.includes('width="160"') && svg.includes("#e0517a"), "缺 xmlns、寬高或章色");
    ok(!svg.includes("var(--sc)"), "仍有 CSS 變數");
    ok(svg.includes(".f{fill:#e0517a"), "缺 .f 樣式");
  });
  return bad;
}
{
  const bad = certChecks(certApi);
  t("證書純函式", () => ok(bad.length === 0, bad.join("；")));
  const mutants = {
    "暱稱不截斷": { ...certApi, sanitizeNick: (s) => String(s ?? "").trim() },
    "0 章也可下載": { ...certApi, canDownloadCert: () => true },
    "集滿判定差一章": { ...certApi, certInfo: (b, d, tt) => ({ ...certInfo(b, d, tt), full: certInfo(b, d, tt).n >= tt - 1 }) },
    "版面最後一列溢出（多算一格）": { ...certApi, certGrid: (n, box, gap, mx) => certGrid(n + 1, box, gap, mx) },
  };
  for (const [name, api] of Object.entries(mutants)) t(`證書壞版本會被抓到：${name}`, () => ok(certChecks(api).length > 0, "壞版本沒被抓到，測試無效"));
}

// ── 清除後不留空冊：以記憶體版 localStorage 走 store.js 的 writeKey ──
t("清除集章後 localStorage 該鍵不存在（不留空冊）", () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  try {
    const key = "test.stamps";
    let book = award(emptyBook(), DISTRICT_ORDER[0], "q1", 1000);
    saveBook(book, key, writeKey);
    eq(parseBook(readKey(key), new Set(DISTRICT_ORDER)).book.stamps[DISTRICT_ORDER[0]].q, "q1", "蓋章後應存入");
    book = emptyBook();
    saveBook(book, key, writeKey);
    ok(!mem.has(key), "清除後該鍵仍在 localStorage");
    eq(readKey(key), null);
  } finally {
    delete globalThis.localStorage;
  }
});

if (fails.length) {
  console.error(`失敗 ${fails.length} 項（通過 ${pass} 項）：`);
  for (const f of fails) console.error(" - " + f);
  process.exit(1);
}
console.log(`全部通過（${pass} 項）`);
