// N5 闖關集章的純函式（不碰 DOM、不碰 localStorage）：抽題、判定、紀錄序列化與版本升級。
// 由 tools/quiz/test_stamps.mjs 在 node 下測試，由 stamps.js 在瀏覽器使用。
// 紀錄格式（版本 1）：{ v: 1, stamps: { 區名: { t: 蓋章時間 ms, q: 題目 id } } }。
// 用區名當 key 的物件，不用位元遮罩（基準城市 38 區超過 32 位元）。版本 0 是早期「區名陣列」，讀取時升級為版本 1。
import { CITY } from "./city.js";

export const BOOK_VERSION = 1;

export const emptyBook = () => ({ v: BOOK_VERSION, stamps: {} });

// 解析儲存的字串；valid 為合法區名集合（可省略）。內容損壞、版本比目前新、或不是物件時回傳空冊。
// 回傳 { book, migrated }：migrated 為 true 表示讀到舊版並已升級，呼叫端應寫回。
export function parseBook(raw, valid = null) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { book: emptyBook(), migrated: false };
  }
  const ok = (name) => typeof name === "string" && (!valid || valid.has(name));
  if (Array.isArray(data)) {
    const book = emptyBook();
    for (const name of data) if (ok(name)) book.stamps[name] = { t: 0, q: "" };
    return { book, migrated: true };
  }
  if (!data || typeof data !== "object" || data.v !== BOOK_VERSION || !data.stamps || typeof data.stamps !== "object" || Array.isArray(data.stamps)) {
    return { book: emptyBook(), migrated: false };
  }
  const book = emptyBook();
  for (const [name, s] of Object.entries(data.stamps)) {
    if (!ok(name) || !s || typeof s !== "object") continue;
    book.stamps[name] = { t: Number.isFinite(s.t) ? s.t : 0, q: typeof s.q === "string" ? s.q : "" };
  }
  return { book, migrated: false };
}

export const serializeBook = (book) => JSON.stringify({ v: BOOK_VERSION, stamps: book.stamps });

// 存檔：空冊直接刪鍵（write(key, null)），不留 {"v":1,"stamps":{}}；write 為 store.js 的 writeKey，回傳是否成功
export const saveBook = (book, key, write) => write(key, Object.keys(book.stamps).length === 0 ? null : serializeBook(book));

export const hasStamp = (book, district) => Object.hasOwn(book.stamps, district);

// 蓋章：不改動傳入的冊子，回傳新冊。已有章時保留最早的紀錄。
export function award(book, district, questionId, now) {
  if (hasStamp(book, district)) return book;
  return { v: BOOK_VERSION, stamps: { ...book.stamps, [district]: { t: now, q: questionId } } };
}

export const stampCount = (book, districts) => districts.filter((d) => hasStamp(book, d)).length;

// 選項 index 是否為正解
export const isCorrect = (q, choice) => Number.isInteger(choice) && choice === q.answer;

// 抽題：從還沒試過的題目中隨機抽一題；全部試過就重新開始一輪（避開剛抽到的那題，題目超過 1 題時）。
// 回傳 { q, tried }，tried 為更新後的已試題 id 陣列。三題輪流：同一輪內每題恰好出現一次。
export function pickQuestion(questions, tried, rand) {
  if (!questions.length) return { q: null, tried: [] };
  let seen = tried.filter((id) => questions.some((q) => q.id === id));
  let pool = questions.filter((q) => !seen.includes(q.id));
  if (!pool.length) {
    const last = seen[seen.length - 1];
    pool = questions.length > 1 ? questions.filter((q) => q.id !== last) : questions;
    seen = [];
  }
  const q = pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];
  return { q, tried: [...seen, q.id] };
}

// 題庫檢查：回傳錯誤訊息陣列（空陣列代表通過）。districts 為應有的 38 區區名。
export function validateQuiz(quiz, districts, perDistrict = 3) {
  const errors = [];
  const all = quiz?.districts;
  if (!all || typeof all !== "object") return ["缺少 districts"];
  const ids = new Set();
  for (const name of districts) {
    const d = all[name];
    if (!d) {
      errors.push(`${name}: 缺區`);
      continue;
    }
    if (!d.questions || d.questions.length !== perDistrict) errors.push(`${name}: 題數不是 ${perDistrict}`);
    for (const q of d.questions || []) {
      if (ids.has(q.id)) errors.push(`${q.id}: id 重複`);
      ids.add(q.id);
      for (const k of ["q", "q_en", "explain", "explain_en"]) if (!q[k]) errors.push(`${q.id}: 缺 ${k}`);
      for (const k of ["options", "options_en"]) if (!Array.isArray(q[k]) || q[k].length !== 3 || q[k].some((o) => !o)) errors.push(`${q.id}: ${k} 不是 3 個選項`);
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 2) errors.push(`${q.id}: answer 超出範圍`);
      if (!Array.isArray(q.sources) || !q.sources.length) errors.push(`${q.id}: 缺來源`);
    }
  }
  return errors;
}

// ── 證書（下載 PNG）的純函式：暱稱清理、日期、統計、版面格子、獨立 SVG；繪圖本身在 stamps.js（需要 canvas） ──
export const NICK_MAX = 20;

// 暱稱：移除控制字元與零寬字元、空白合併、去頭尾空白，最多 NICK_MAX 個字（以 Unicode 字元計，不拆開表情或代理對）
export function sanitizeNick(s) {
  const t = String(s ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...t].slice(0, NICK_MAX).join("").trim();
}

// 證書日期（預設台北時區），格式 YYYY-MM-DD
export function certDateText(ms, tz = "Asia/Taipei") {
  const d = new Date(Number.isFinite(ms) ? ms : 0);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// 證書內容：已集章區名（依 districts 順序）、已集數、總數、是否集滿
export function certInfo(book, districts, total = districts.length) {
  const names = districts.filter((d) => hasStamp(book, d));
  return { names, n: names.length, total, full: total > 0 && names.length === total };
}

// 沒有章不能下載證書
export const canDownloadCert = (info) => info.n > 0;

export const certFileName = (info) => (info.full ? `${CITY.id}-stamps-all-${info.total}.png` : `${CITY.id}-stamps-${info.n}-of-${info.total}.png`);

// 章的版面：在 box（x, y, w, h）內排 n 枚正方形章，格子間距 gap；回傳 { cols, rows, size, cells: [{ x, y }] }，最後一列置中。
// 選擇「章最大」的欄數，章邊長不超過 maxSize。
export function certGrid(n, box, gap = 12, maxSize = 150) {
  if (n <= 0) return { cols: 0, rows: 0, size: 0, cells: [] };
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const size = Math.min(maxSize, Math.floor((box.w - gap * (cols - 1)) / cols), Math.floor((box.h - gap * (rows - 1)) / rows));
    if (size > 0 && (!best || size > best.size || (size === best.size && cols * rows - n < best.cols * best.rows - n))) best = { cols, rows, size };
  }
  if (!best) return { cols: 0, rows: 0, size: 0, cells: [] };
  const { cols, rows, size } = best;
  const cells = [];
  const totalH = rows * size + (rows - 1) * gap;
  const y0 = box.y + Math.floor((box.h - totalH) / 2);
  for (let r = 0; r < rows; r++) {
    const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
    const rowW = inRow * size + (inRow - 1) * gap;
    const x0 = box.x + Math.floor((box.w - rowW) / 2);
    for (let c = 0; c < inRow; c++) cells.push({ x: x0 + c * (size + gap), y: y0 + r * (size + gap) });
  }
  return { cols, rows, size, cells };
}

// 把 stampSvg 產生的章（用 CSS 變數與 class）改成可獨立畫進 canvas 的 SVG 字串：補 xmlns、寬高、套色與字型
export function standaloneStampSvg(svg, color, px = 200) {
  const css = `.f{fill:${color};fill-opacity:0.22}.s{fill:${color};stroke:none}text{font-family:'Noto Sans TC','Microsoft JhengHei','PingFang TC',sans-serif}`;
  return svg
    .replace(/var\(--sc\)/g, color)
    .replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" `)
    .replace(/(<svg[^>]*>)/, `$1<style>${css}</style>`);
}
