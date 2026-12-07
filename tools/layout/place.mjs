// 第二型抽象群島：內容驗證、島內項目擺放、items.json 組裝（純函式）。
import { hexOpts } from "./hex.mjs";
import { r3 } from "./scene.mjs";

// 項目模型：web/js/poi-models.js 的 12 種（測試以原始碼比對）
export const MODELS = ["shop", "stall", "cafe", "icecart", "market", "oldstreet", "museum", "tower", "park", "temple", "mountain", "beach"];
export const EVIDENCE = ["official", "thematic", "pending"];
export const ITEM_ID_RE = /^[a-z0-9-]{1,40}$/;
const CONTENT_KEYS = new Set(["version", "items", "links", "dayCycle"]);

const MAIN_OFFSET = [0, -0.58];
const MAIN_SCALE = 1.15;

// dayCycle 為保留鍵：回傳提示字串陣列（呼叫端印出後忽略）
export function contentNotices(content) {
  return content && content.dayCycle !== undefined ? ["content：dayCycle 第 4 階段不處理"] : [];
}

// 內容驗證：回傳錯誤字串陣列，格式「content：<欄位>：<原因>」。schema 選填，給定時檢查 type
export function validateContent(content, layout, schema = null) {
  const errs = [];
  const bad = (field, why) => errs.push(`content：${field}：${why}`);
  if (!content || typeof content !== "object" || Array.isArray(content)) return ["content：根：必須是物件"];
  if (content.version !== 1) bad("version", "必須等於 1");
  for (const k of Object.keys(content)) if (!CONTENT_KEYS.has(k)) bad(k, "未知的頂層鍵");
  const islandIds = new Set((layout.islands || []).map((i) => i.id));
  if (!Array.isArray(content.items)) {
    bad("items", "必須是陣列");
    return errs;
  }
  const ids = new Set();
  const perIsland = new Map();
  content.items.forEach((it, i) => {
    const p = `items[${i}]`;
    if (!it || typeof it !== "object") return bad(p, "必須是物件");
    if (typeof it.id !== "string" || !ITEM_ID_RE.test(it.id)) bad(`${p}.id`, "必須符合 ^[a-z0-9-]{1,40}$");
    else if (ids.has(it.id)) bad(`${p}.id`, `重複的 id「${it.id}」`);
    else ids.add(it.id);
    if (!islandIds.has(it.island)) bad(`${p}.island`, `找不到島 id「${it.island}」`);
    else perIsland.set(it.island, (perIsland.get(it.island) || 0) + 1);
    if (typeof it.title !== "string" || !it.title.trim()) bad(`${p}.title`, "必須是非空字串");
    if (it.title_en !== undefined && typeof it.title_en !== "string") bad(`${p}.title_en`, "必須是字串");
    if (typeof it.type !== "string" || !it.type) bad(`${p}.type`, "必須是非空字串");
    else if (schema && !(schema.types && it.type in schema.types)) bad(`${p}.type`, `schema 沒有型態「${it.type}」`);
    if (!MODELS.includes(it.model)) bad(`${p}.model`, `「${it.model}」不在 12 種模型內`);
    if (!it.content || typeof it.content !== "object" || Array.isArray(it.content)) bad(`${p}.content`, "必須是物件");
  });
  for (const id of islandIds) if (!perIsland.get(id)) bad("items", `島「${id}」至少要有 1 個項目`);
  if (content.links !== undefined) {
    if (!Array.isArray(content.links)) bad("links", "必須是陣列");
    else {
      const lids = new Set();
      content.links.forEach((l, i) => {
        const p = `links[${i}]`;
        if (!l || typeof l !== "object") return bad(p, "必須是物件");
        if (typeof l.id !== "string" || !l.id) bad(`${p}.id`, "必須是非空字串");
        else if (lids.has(l.id)) bad(`${p}.id`, `重複的 id「${l.id}」`);
        else lids.add(l.id);
        for (const side of ["from", "to"]) {
          const m = typeof l[side] === "string" ? /^(island|item):(.+)$/.exec(l[side]) : null;
          if (!m) bad(`${p}.${side}`, "格式必須是 island:<島 id> 或 item:<項目 id>");
          else if (m[1] === "island" ? !islandIds.has(m[2]) : !ids.has(m[2])) bad(`${p}.${side}`, `找不到「${l[side]}」`);
        }
        if (l.from !== undefined && l.from === l.to) bad(p, "兩端不得相同");
        if (!EVIDENCE.includes(l.evidence)) bad(`${p}.evidence`, "必須是 official、thematic、pending 之一");
        if (l.carry !== undefined && !(l.carry && typeof l.carry.zh === "string" && typeof l.carry.en === "string")) bad(`${p}.carry`, "必須是 { zh, en }");
      });
    }
  }
  return errs;
}

// 島內可用的項目半徑（未乘 scale 的單位）：hex 取 inner；free 取 0.75 × 外框最近點距離
function innerOf(sat, layout) {
  const scale = layout.scale ?? 10;
  if (layout.preset === "hex") return hexOpts(layout).inner / scale;
  const [cx, cz] = sat.center;
  return (0.75 * Math.min(...sat.rings[0].map((p) => Math.hypot(p[0] - cx, p[1] - cz)))) / scale;
}

// 擺放一座島的「其餘項目」格點。項目中心距島中心 ≤ inner（計畫原寫 inner − cell / 2，在 inner = 1.36 時只剩 2 格，容不下 7.1 節每島最多 4 個其餘項目；項目半尺寸 ≤ 0.25，仍在島外框內）。回傳依距離與角度排序的 [x, z]（未乘 scale、相對島中心）
function gridSlots(n, inner) {
  const cell = Math.max(0.46, 0.62 - 0.02 * Math.max(0, n - 6));
  const k = Math.ceil(inner / cell) + 2;
  const need = (MAIN_SCALE + cell) / 2;
  const slots = [];
  for (let r = -k; r <= k; r++) {
    for (let c = -k; c <= k; c++) {
      const x = (c + (Math.abs(r) % 2 ? 0.5 : 0)) * cell;
      const z = r * cell;
      const d = Math.hypot(x, z);
      if (d > inner + 1e-9) continue;
      if (Math.hypot(x - MAIN_OFFSET[0], z - MAIN_OFFSET[1]) < need - 1e-9) continue;
      let a = Math.atan2(z, x);
      if (a < 0) a += Math.PI * 2;
      slots.push({ x, z, d, a });
    }
  }
  slots.sort((p, q) => Math.round(p.d * 1e6) - Math.round(q.d * 1e6) || p.a - q.a);
  return { cell, slots };
}

// 擺放所有項目。回傳 { placed: [{ item, place }], errors }，placed 依 content.items 順序
export function placeItems(scene, layout, content) {
  const scale = layout.scale ?? 10;
  const errors = [];
  const byIsland = new Map(scene.satellites.map((s) => [s.id, []]));
  for (const it of content.items) byIsland.get(it.island)?.push(it);
  const where = new Map();
  for (const sat of scene.satellites) {
    const list = byIsland.get(sat.id);
    if (!list.length) continue;
    const [cx, cz] = sat.center;
    const main = list[0];
    where.set(main.id, { region: sat.name, island_id: sat.id, isl: sat.isl, x: r3(cx + MAIN_OFFSET[0] * scale), z: r3(cz + MAIN_OFFSET[1] * scale), scale: r3(MAIN_SCALE * scale), rot: 0, main: true });
    const rest = list.slice(1);
    if (!rest.length) continue;
    const { cell, slots } = gridSlots(rest.length, innerOf(sat, layout));
    if (slots.length < rest.length) {
      errors.push(`place：${sat.id}：項目 ${rest.length} 個，可用格點 ${slots.length} 個`);
      continue;
    }
    rest.forEach((it, i) => {
      where.set(it.id, { region: sat.name, island_id: sat.id, isl: sat.isl, x: r3(cx + slots[i].x * scale), z: r3(cz + slots[i].z * scale), scale: r3(cell * 0.8 * scale), rot: 0, main: false });
    });
  }
  const placed = content.items.filter((it) => where.has(it.id)).map((item) => ({ item, place: where.get(item.id) }));
  return { placed, errors };
}

// 組出 items.json。回傳 { items, errors }
export function buildItemsJson(scene, layout, content) {
  const { placed, errors } = placeItems(scene, layout, content);
  const items = placed.map(({ item, place }) => {
    const o = { id: item.id, title: item.title };
    if (item.title_en !== undefined) o.title_en = item.title_en;
    o.type = item.type;
    o.model = item.model;
    o.place = place;
    o.content = item.content;
    return o;
  });
  const regions = scene.satellites.map((s) => {
    const mine = items.filter((it) => it.place.island_id === s.id);
    const countByType = {};
    for (const it of mine) countByType[it.type] = (countByType[it.type] || 0) + 1;
    return { name: s.name, island_id: s.id, island: s.name, isl: s.isl, count: mine.length, bubble: [...s.center], countByType };
  });
  return {
    items: {
      schema: "content-schema.json",
      version: 1,
      meta: { generated_by: "tools/layout/abstract.mjs", counts: { items: items.length, islands: scene.satellites.length } },
      regions,
      groups: [],
      items,
    },
    errors,
  };
}
