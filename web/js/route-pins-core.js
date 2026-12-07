// 路線編號牌的純函式（不 import three、不碰 DOM）：標籤、螢幕座標分群（含遲滯與觸控範圍）、清單面板定位。
// 由 routes.js 使用，tools/routes/test_route_pins.mjs 在 node 下測試。
export const PIN_VIS = 27; // 視覺尺寸：牌 24 px 加白邊與一點間隙
export const PIN_TOUCH = 44; // 觸控範圍（pointer: coarse 時 ::before 擴到 44 px）
export const KEEP_PX = 8; // 已合併的牌要多分開這麼多像素才拆開（遲滯，避免縮放時閃爍）

// 站號陣列轉成標籤：連續 3 站以上用「3–5」，其餘用「1・2」
export function pinLabel(nums) {
  const a = [...nums].sort((x, y) => x - y);
  const parts = [];
  for (let i = 0; i < a.length; ) {
    let j = i;
    while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++;
    if (j - i >= 2) parts.push(`${a[i]}–${a[j]}`);
    else for (let k = i; k <= j; k++) parts.push(String(a[k]));
    i = j + 1;
  }
  return parts.join("・");
}

// 合併牌的寬度：觸控時再加兩側各 10 px 的擴大區，且至少 44 px
const clusterW = (n, label, px, touch) => (n === 1 ? px : Math.max(px + 10, label.length * 8.5 + 20 + (touch ? 20 : 0)));

// items：[{ i, x, y }]（螢幕像素）；prev：Map 站索引 → 上一幀的群組代表（遲滯用）；
// touch 為 true 時以 44 px 觸控範圍判斷（觸控範圍會重疊的牌就合併）。回傳 Map 站索引 → { lead, ids, label, dx, dy }
export function clusterPins(items, prev = new Map(), touch = false) {
  const px = touch ? PIN_TOUCH : PIN_VIS;
  let cl = items.map((it) => ({ ids: [it.i], x: it.x, y: it.y, w: px }));
  const keepOf = (a, b) => a.ids.some((i) => b.ids.some((j) => prev.has(i) && prev.get(i) >= 0 && prev.get(i) === prev.get(j)));
  for (let guard = 0; guard < 80; guard++) {
    let hit = null;
    for (let a = 0; a < cl.length && !hit; a++) {
      for (let b = a + 1; b < cl.length; b++) {
        const m = keepOf(cl[a], cl[b]) ? KEEP_PX : 0;
        if (Math.abs(cl[a].x - cl[b].x) < (cl[a].w + cl[b].w) / 2 + m && Math.abs(cl[a].y - cl[b].y) < px + m) {
          hit = [a, b];
          break;
        }
      }
    }
    if (!hit) break;
    const [a, b] = hit;
    const ids = [...cl[a].ids, ...cl[b].ids].sort((x, y) => x - y);
    const pts = items.filter((it) => ids.includes(it.i));
    const x = pts.reduce((t, p) => t + p.x, 0) / pts.length;
    const y = pts.reduce((t, p) => t + p.y, 0) / pts.length;
    cl = cl.filter((_, k) => k !== a && k !== b);
    cl.push({ ids, x, y, w: clusterW(ids.length, pinLabel(ids.map((i) => i + 1)), px, touch) });
  }
  const out = new Map();
  for (const c of cl) {
    const lead = c.ids[0];
    const me = items.find((it) => it.i === lead);
    const label = pinLabel(c.ids.map((i) => i + 1));
    for (const i of c.ids) out.set(i, { lead, ids: c.ids, label, dx: c.x - me.x, dy: c.y - me.y });
  }
  return out;
}

const overlapArea = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));

// 清單面板定位：anchor 為合併牌的螢幕矩形 { l, t, r, b }，size { w, h }，vp { w, h }，avoid 為要避開的矩形陣列。
// 依序試「上、下、右、左」，夾在可視區內（邊距 margin），選與介面元素重疊面積最小者（同分取先試的）。
// 回傳 { x, y, side, hit }：x、y 為面板左上角，hit 為與介面元素的重疊面積。
export function placePanel(anchor, size, vp, avoid = [], gap = 10, margin = 8) {
  const cx = (anchor.l + anchor.r) / 2;
  const cy = (anchor.t + anchor.b) / 2;
  const clampX = (x) => Math.min(Math.max(x, margin), Math.max(margin, vp.w - margin - size.w));
  const clampY = (y) => Math.min(Math.max(y, margin), Math.max(margin, vp.h - margin - size.h));
  const cands = [
    { side: "up", x: clampX(cx - size.w / 2), y: anchor.t - gap - size.h },
    { side: "down", x: clampX(cx - size.w / 2), y: anchor.b + gap },
    { side: "right", x: anchor.r + gap, y: clampY(cy - size.h / 2) },
    { side: "left", x: anchor.l - gap - size.w, y: clampY(cy - size.h / 2) },
  ];
  let best = null;
  for (const c of cands) {
    const rect = { l: c.x, t: c.y, r: c.x + size.w, b: c.y + size.h };
    const out = Math.max(0, margin - rect.l) + Math.max(0, margin - rect.t) + Math.max(0, rect.r - (vp.w - margin)) + Math.max(0, rect.b - (vp.h - margin));
    const hit = avoid.reduce((t, r) => t + overlapArea(rect, r), 0) + out * 10000;
    if (!best || hit < best.hit) best = { x: Math.round(c.x), y: Math.round(c.y), side: c.side, hit };
  }
  return best;
}
