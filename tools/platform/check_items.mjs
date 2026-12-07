// 以內容 schema 驗證內容：items.json 的 items[].content（in: "items" 的欄位）與 seed.json（in: "seed" 的欄位）。
// 欄位型態：text、longtext、link、tag（可有 values 白名單、valueLabels）、level（min 至 max，布林視為 0 或 1）、
//           date（YYYY-MM-DD）、image（https:// 或 ./ 開頭）、flag（只接受 true 或 false）；list 表示陣列。
// 欄位的 i18n 宣告（例如 "i18n": "summary_en"）：content 內允許該鍵，以同一欄位規則驗證。
// 用法：node tools/platform/check_items.mjs [--items <檔>] [--seed <檔>] [--schema <檔>] [--no-seed]
//       有任何不符 exit 1。schema 沒有 in: "seed" 的欄位，或帶 --no-seed 時，不讀 seed。
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RESERVED_FILTERS = new Set(["region", "open_now"]); // region 代表所在區域；open_now 由營業時間即時計算，皆不需宣告於 fields

function checkValue(spec, v) {
  // structured: "object" 表示資料檔以物件存放（例如 nearest_station 含站名、路線、距離），內容由旅遊包元件解讀
  if (spec.structured === "object") return v && typeof v === "object" && !Array.isArray(v) ? null : "必須是物件";
  const one = (x) => {
    switch (spec.type) {
      case "text":
      case "longtext":
        return typeof x === "string" ? null : "必須是字串";
      case "tag":
        if (typeof x !== "string") return "必須是字串";
        return spec.values && !spec.values.includes(x) ? `不在允許值內：${x}` : null;
      case "level": {
        const n = typeof x === "boolean" ? Number(x) : x;
        if (typeof n !== "number" || Number.isNaN(n)) return "必須是數字或布林";
        return n < (spec.min ?? -Infinity) || n > (spec.max ?? Infinity) ? `超出範圍 ${spec.min} 至 ${spec.max}：${x}` : null;
      }
      case "flag":
        return typeof x === "boolean" ? null : "必須是 true 或 false";
      case "date":
        return typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(x)) && new Date(x).toISOString().slice(0, 10) === x ? null : `必須是有效日期 YYYY-MM-DD：${x}`;
      case "image":
        return typeof x === "string" && (x.startsWith("https://") || x.startsWith("./")) ? null : `必須是 https:// 或 ./ 開頭的字串：${x}`;
      case "link":
        return typeof x === "string" || (x && typeof x === "object" && typeof x.url === "string") ? null : "必須是網址字串或含 url 的物件";
      default:
        return `未知型態 ${spec.type}`;
    }
  };
  if (spec.list) {
    if (!Array.isArray(v)) return "必須是陣列";
    for (const x of v) { const e = one(x); if (e) return e; }
    return null;
  }
  return one(v);
}

// 驗證 schema 自身：欄位 in 必須明寫、型態在 fieldTypes、valueLabels 的鍵在 values 內、card 與 filters 的名稱存在於 fields。
export function checkSchema(schema) {
  const errors = [];
  const fields = schema.fields ?? {};
  for (const [k, spec] of Object.entries(fields)) {
    if (spec.in !== "items" && spec.in !== "seed") errors.push(`schema.fields.${k}：in 必須是 "items" 或 "seed"`);
    if (Array.isArray(schema.fieldTypes) && !schema.fieldTypes.includes(spec.type)) errors.push(`schema.fields.${k}：型態 ${spec.type} 不在 fieldTypes`);
    if (spec.valueLabels !== undefined) {
      if (spec.type !== "tag") errors.push(`schema.fields.${k}：valueLabels 只能用於 tag`);
      for (const lk of Object.keys(spec.valueLabels)) {
        if (!spec.values || !spec.values.includes(lk)) errors.push(`schema.fields.${k}：valueLabels 的鍵不在 values 內：${lk}`);
      }
    }
  }
  for (const [t, def] of Object.entries(schema.types ?? {})) {
    for (const n of def.card ?? []) if (!fields[n]) errors.push(`schema.types.${t}.card：欄位 ${n} 不在 fields`);
    for (const n of def.filters ?? []) if (!fields[n] && !RESERVED_FILTERS.has(n)) errors.push(`schema.types.${t}.filters：${n} 不在 fields`);
  }
  return errors;
}

export function checkItems({ schema, items, seed }) {
  const errors = checkSchema(schema);
  const fields = schema.fields;
  const i18nKeys = new Map(); // content 內允許的英文鍵 → 對應欄位規則
  for (const spec of Object.values(fields)) if (spec.in === "items" && spec.i18n) i18nKeys.set(spec.i18n, spec);
  for (const it of items?.items ?? []) {
    if (!schema.types[it.type]) errors.push(`${it.id}：type 不在 schema.types（${it.type}）`);
    const content = it.content ?? {};
    for (const [k, spec] of Object.entries(fields)) {
      if (spec.in !== "items") continue;
      if (spec.required && !(k in content)) errors.push(`${it.id}：缺少必填欄位 content.${k}`);
    }
    for (const [k, v] of Object.entries(content)) {
      const spec = fields[k] ?? i18nKeys.get(k);
      if (!spec || spec.in !== "items") { errors.push(`${it.id}：content.${k} 不在 schema 的 items 欄位內`); continue; }
      if (v === null) { if (spec.required && fields[k]) errors.push(`${it.id}：必填欄位 content.${k} 為 null`); continue; } // 管線以 null 表示「沒有」
      const e = checkValue(spec, v);
      if (e) errors.push(`${it.id}：content.${k} ${e}`);
    }
  }
  for (const s of seed ?? []) {
    for (const [k, spec] of Object.entries(fields)) {
      if (spec.in !== "seed" || !(k in s) || s[k] === null || s[k] === undefined) continue;
      const e = checkValue(spec, s[k]);
      if (e) errors.push(`${s.id}：seed.${k} ${e}`);
    }
    if (s.category !== undefined && fields.category?.values && !fields.category.values.includes(s.category)) errors.push(`${s.id}：seed.category 不在允許值內：${s.category}`);
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const schema = read(arg("--schema", join(ROOT, "data", "content-schema.json")));
  const items = read(arg("--items", join(ROOT, "data", "items.json")));
  const useSeed = !process.argv.includes("--no-seed") && Object.values(schema.fields ?? {}).some((f) => f.in === "seed");
  const seed = useSeed ? read(arg("--seed", join(ROOT, "data", "poi", "seed.json"))) : [];
  const errors = checkItems({ schema, items, seed });
  if (errors.length) { console.error(errors.slice(0, 50).join("\n")); console.error(`共 ${errors.length} 處不符`); process.exit(1); }
  console.log(useSeed
    ? `內容檢查通過：items ${items.items.length} 筆、seed ${seed.length} 筆符合 ${schema.pack} schema`
    : `內容檢查通過：items ${items.items.length} 筆符合 ${schema.pack} schema（未檢查 seed）`);
}
