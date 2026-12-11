// 一日行程（N3）的純函式（不依賴 Three.js、DOM；前端 panel.js、main.js 與 tools/routes/check_itineraries.mjs 共用）。
// 行程資料見 data/itineraries.json（由城市包 tools/ 的 build_itineraries.py 產生）。每個行程轉成與 routes.json 相同形狀的路線物件
// （id、name、name_en、intro、intro_en、time、minutes、color、stops），因此地圖上的路線、停靠點編號牌、導遊動物、鏡頭框選
// 全部沿用既有推薦路線（routes.js、route-core.js）；多出來的欄位（day、schedule、sources 等）只給面板的時間表使用。

// "HH:MM" → 分鐘；跨午夜可寫 24:00 以上
export function toMin(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

// 分鐘 → "HH:MM"（超過 24 小時時取餘數）
export function fmtMin(m) {
  const v = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
}

// 渡輪航段 id（data/geo/walknet.json 的 ferry）：鼓山輪渡站與旗津輪渡站之間
export const FERRY_ID = "gushan-qijin";

// 行程轉路線：停靠點依序為 schedule 的景點；站與站之間的交通是渡輪時，插入渡輪節點，地圖折線會走鼓山與旗津之間的航線
export function itineraryToRoute(it) {
  const stops = [];
  it.schedule.forEach((s, i) => {
    // 渡輪段的 from.route 指定 walknet.ferries 的航線 id；沒寫時沿用單一航段 FERRY_ID（walknet.ferry）
    if (i > 0 && s.from?.mode === "ferry") stops.push({ ferry: s.from.route ?? FERRY_ID });
    stops.push({ poi: s.poi });
  });
  return { ...it, day: true, stops };
}

// 搜尋別名：行程裡各站的英文名（schedule[].name_en，常與景點資料的英文名不同，例如 Cijin Lighthouse 對應旗後燈塔）加上中文俗稱，
// 讓搜尋用行程上看到的站名也找得到該景點。回傳 Map<景點 id, 別名字串（空白分隔）>
const STOP_ALIAS_ZH = { "kh-0005": ["旗津燈塔"] };
export function stopAliases(itineraries) {
  const m = new Map();
  const add = (id, t) => {
    if (!id || !t) return;
    const a = m.get(id) ?? [];
    if (!a.includes(t)) a.push(t);
    m.set(id, a);
  };
  for (const [id, list] of Object.entries(STOP_ALIAS_ZH)) for (const t of list) add(id, t);
  for (const it of Array.isArray(itineraries) ? itineraries : []) for (const s of it.schedule ?? []) add(s.poi, s.name_en);
  return new Map([...m].map(([id, a]) => [id, a.join(" | ")]));
}

// 每一站的離開時間（分鐘）
export const leaveMin = (s) => toMin(s.arrive) + s.stay;
