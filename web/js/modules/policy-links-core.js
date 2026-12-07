// 協作線的純函式：端點所在島、依選取決定可見的線、路徑依島切段、虛線捨棄規則（與 policy-links.js 的 fragment shader 同公式）。
// 不碰全域、不匯入任何檔，node 單元測試可直接載入。

// 證據等級的虛線：null = 實線；數字 = 每個週期內保留的比例（thematic 0.6 為虛線，pending 0.3 為點線）
export const DASH = { official: null, thematic: 0.6, pending: 0.3 };

// 每個週期的長度為 scale / DASH_PER_SCALE（scale 為版面的世界單位倍率，layout.scale 預設 10，週期 2 個世界單位）
export const DASH_PER_SCALE = 5;
// 虛線沿線流動的速度（週期 / 秒）
export const DASH_SPEED = 0.15;

// 端點解析。ctx 需有 islandOfItem(itemId)（islands 服務的同名方法）。回傳島 id；格式不符或項目不存在回傳 null
export function endpointIsland(ep, ctx) {
  const m = typeof ep === "string" ? /^(island|item):(.+)$/.exec(ep) : null;
  if (!m) return null;
  return m[1] === "island" ? m[2] : ctx.islandOfItem(m[2]) ?? null;
}

// 回傳可見的 link id 陣列（依 links 順序）。sel = { island, item, all }
// 1. all 為真：全部；2. 選了項目 I：端點為 item:I，或端點為 island:<I 所在島>；3. 只選了島 S：任一端點所在島為 S；4. 都沒選：空
export function visibleLinks(links, sel, ctx) {
  if (sel.all) return links.map((l) => l.id);
  if (sel.item) {
    const home = ctx.islandOfItem(sel.item);
    return links.filter((l) => [l.from, l.to].some((ep) => ep === `item:${sel.item}` || (home !== null && ep === `island:${home}`))).map((l) => l.id);
  }
  if (sel.island) return links.filter((l) => endpointIsland(l.from, ctx) === sel.island || endpointIsland(l.to, ctx) === sel.island).map((l) => l.id);
  return [];
}

// 路徑 [[x, z, isl], ...] 依連續相同的 isl 切段。回傳依序的段：
// { kind: "island", isl, pts: [[x, z], ...] } 與跨島相鄰兩點之間的 { kind: "bridge", ia, ib, a: [x, z], b: [x, z] }
export function splitByIsland(path) {
  const out = [];
  let cur = null;
  for (let i = 0; i < path.length; i++) {
    const [x, z, isl] = path[i];
    if (cur && cur.isl === isl) {
      cur.pts.push([x, z]);
      continue;
    }
    if (cur) {
      const [px, pz, pisl] = path[i - 1];
      out.push({ kind: "bridge", ia: pisl, ib: isl, a: [px, pz], b: [x, z] });
    }
    cur = { kind: "island", isl, pts: [[x, z]] };
    out.push(cur);
  }
  return out;
}

const fract = (v) => v - Math.floor(v);

// true 表示該片段捨棄（不畫）。along 為沿線距離（世界單位）、time 為秒（reduced-motion 傳 0）、scale 為版面倍率
export function dashDiscard(evidence, along, time, scale) {
  const keep = DASH[evidence];
  if (keep === null || keep === undefined) return false;
  return fract((along / scale) * DASH_PER_SCALE - time * DASH_SPEED) > keep;
}
