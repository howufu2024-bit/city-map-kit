// 通用內容卡的純函式：依內容 schema 把項目整理成卡片列（cardModel），再用注入的 document 建出節點（buildCardEl）。
// 不碰全域、不匯入任何檔，node 單元測試可直接載入。所有資料只經 textContent 與 setAttribute 寫入，不拼 HTML 字串。

const HTTP_URL = /^https?:\/\//i;
const IMAGE_URL = /^(https:\/\/|\.\/)/i;
const FLAG_TEXT = { zh: "是", en: "Yes" };

// link 只收 http、https；image 只收 https 與站內相對路徑 ./（與 check_items.mjs 的 image 規則一致）。不合格回傳 null
export const safeLinkUrl = (u) => (typeof u === "string" && HTTP_URL.test(u.trim()) ? u.trim() : null);
export const safeImageUrl = (u) => (typeof u === "string" && IMAGE_URL.test(u.trim()) ? u.trim() : null);

const isEmpty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const pick = (obj, en) => (obj && typeof obj === "object" ? (en ? obj.en : obj.zh) ?? obj.zh ?? obj.en : undefined);

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

// 單一值轉為顯示值；不合格回傳 undefined（該值被丟棄）
function oneValue(spec, x, en) {
  switch (spec.type) {
    case "link": {
      const raw = typeof x === "string" ? { url: x } : x;
      const url = safeLinkUrl(raw?.url);
      if (!url) return undefined;
      const label = (en && typeof raw.label_en === "string" && raw.label_en) || (typeof raw.label === "string" && raw.label) || hostOf(url);
      return { url, label };
    }
    case "image":
      return safeImageUrl(x) ?? undefined;
    case "tag":
      if (typeof x !== "string") return undefined;
      return pick(spec.valueLabels?.[x], en) ?? x;
    case "level": {
      const n = typeof x === "boolean" ? Number(x) : x;
      if (typeof n !== "number" || Number.isNaN(n)) return undefined;
      return spec.max === undefined ? String(n) : `${n} / ${spec.max}`;
    }
    case "flag":
      return x === true ? (en ? FLAG_TEXT.en : FLAG_TEXT.zh) : undefined;
    default: // text、longtext、date 與未知型態：只收原始型別的純量，轉成字串
      return typeof x === "string" ? x : typeof x === "number" || typeof x === "boolean" ? String(x) : undefined;
  }
}

// 回傳 { id, title, typeLabel, island, rows: [{ key, label, type, value }] }
// 只輸出 schema.types[item.type].card 列出的欄位，依列出順序；空值與不合格值整列省略。widget 不認得時一律依 type 顯示
export function cardModel(item, schema, { en = false, islandName = "" } = {}) {
  const def = schema?.types?.[item.type];
  const content = item.content ?? {};
  const rows = [];
  for (const key of def?.card ?? []) {
    const spec = schema.fields?.[key];
    if (!spec) continue;
    let raw = content[key];
    if (en && spec.i18n && !isEmpty(content[spec.i18n])) raw = content[spec.i18n];
    if (isEmpty(raw)) continue;
    let value;
    if (spec.type === "link") {
      const list = (Array.isArray(raw) ? raw : [raw]).map((x) => oneValue(spec, x, en)).filter((x) => x !== undefined);
      value = list;
    } else if (spec.list || Array.isArray(raw)) {
      value = (Array.isArray(raw) ? raw : [raw]).map((x) => oneValue(spec, x, en)).filter((x) => x !== undefined);
    } else {
      value = oneValue(spec, raw, en);
    }
    if (isEmpty(value)) continue;
    rows.push({ key, label: pick(spec.label, en) ?? key, type: spec.type, value });
  }
  return {
    id: item.id,
    title: (en && item.title_en) || item.title,
    typeLabel: pick(def?.label, en) ?? item.type,
    island: islandName,
    rows,
  };
}

// 以注入的 document 建出卡片內文節點（標題區加各列）。不拼 HTML 字串；網址已在 cardModel 驗證，這裡只做 setAttribute
export function buildCardEl(model, doc) {
  const el = (tag, cls, text) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const root = el("div", "ccard-content");
  const head = el("header", "ccard-head");
  const tags = el("p", "ccard-tags");
  tags.append(el("span", "ccard-type", model.typeLabel));
  if (model.island) tags.append(el("span", "ccard-island", model.island));
  const title = el("h2", "ccard-title", model.title);
  title.id = "ccard-title";
  head.append(tags, title);
  root.append(head);
  const list = el("dl", "ccard-rows");
  for (const r of model.rows) {
    const row = el("div", `ccard-row ccard-${r.type}`);
    row.append(el("dt", "ccard-label", r.label));
    const dd = el("dd", "ccard-value");
    if (r.type === "link") {
      const ul = el("ul", "ccard-links");
      for (const l of r.value) {
        const li = el("li");
        const a = el("a", "", l.label);
        a.setAttribute("href", l.url);
        a.setAttribute("rel", "noopener");
        a.setAttribute("target", "_blank");
        li.append(a);
        ul.append(li);
      }
      dd.append(ul);
    } else if (r.type === "image") {
      for (const u of [].concat(r.value)) {
        const img = el("img", "ccard-img");
        img.setAttribute("src", u);
        img.setAttribute("alt", "");
        img.setAttribute("loading", "lazy");
        dd.append(img);
      }
    } else if (Array.isArray(r.value)) {
      const ul = el("ul", r.type === "tag" ? "ccard-chips" : "ccard-bullets");
      for (const v of r.value) ul.append(el("li", "", v));
      dd.append(ul);
    } else if (r.type === "tag" || r.type === "flag") {
      dd.append(el("span", r.type === "flag" ? "ccard-badge" : "ccard-chip", r.value));
    } else {
      dd.append(el("span", "ccard-text", r.value));
    }
    row.append(dd);
    list.append(row);
  }
  root.append(list);
  return root;
}
