// 所有可調參數與色票的單一來源。世界單位：1 = 100 公尺；x 向東、z 向南、y 向上。
// 站台身分（網址、API、站名）改讀 site.config.json 產生的 site.js。
import { SITE } from "./site.js";
import { CITY } from "./city.js";
import { ENGINE_LABELS, SHEET, SKY_GRAY } from "./engine/params.js";
// 引擎參數搬到 engine/params.js，這裡轉出，既有 import { X } from "./config.js" 照常可用
export * from "./engine/params.js";
import { CAMERA } from "./engine/params.js";
// 城市可選的全景距離下限（city.config.json 的 camera.homeMinDist）；沒有此欄的城市，CAMERA 維持原值
if (CITY.camera?.homeMinDist) CAMERA.homeMinDist = CITY.camera.homeMinDist;

export const DATA_FILES = {
  scene: "../data/geo/scene.json",
  roads: "../data/geo/scene-roads.json",
  meta: "../data/geo/meta.json",
  items: "../data/items.json",
  decor: "../data/geo/decor.json",
  walknet: "../data/geo/walknet.json",
  // 捷運輕軌時刻表：features.transit 為 false 的城市不載入
  ...(CITY.features?.transit ? { schedule: "../data/transit/schedule.json" } : {}),
};
// 推薦路線（docs/STAGE4-SPEC.md 第二節）：與 seed.json 平行載入，失敗時「路線」分頁顯示提示
// poi-scene.json 是資料管線的輸出，前端改讀 items.json（由 tools/platform/build_items.mjs 產生）；
// 但 Worker（worker/src/poi.js:12 的 POI_PATH）從正式站抓這個檔驗證投稿，所以保留此常數讓 build_dist 的 ../data/ 路徑掃描繼續帶進 dist/。
export const POI_SCENE_FILE = "../data/poi/poi-scene.json";
export const ROUTES_FILE = "../data/routes.json";
// 一日行程（N3）：建立在推薦路線之上，與 routes.json 平行載入；失敗時只是沒有「一日行程」區塊
export const ITINERARIES_FILE = "../data/itineraries.json";
// 集章主題路線（S4，doc/design-stamps-v2-20261030.md）：與一日行程一起成為集章路線；失敗時只是沒有「主題路線」那一組
export const STAMP_ROUTES_FILE = "../data/stamp-routes.json";
// 一日行程的用餐時段（分鐘，含頭尾，抵達時間須落在其中）與交通方式的圖示用 id；check_itineraries.mjs 與面板共用
export const ITINERARY = {
  mealWindows: { breakfast: [6 * 60, 10 * 60], lunch: [11 * 60, 14 * 60], dinner: [17 * 60, 20 * 60 + 30] },
  modes: ["walk", "metro", "lrt", "ferry", "drive", "bus", "hsr"],
};
// 景點詳細資料（介紹卡）：第一次點選景點時才載入
export const SEED_FILE = "../data/poi/seed.json";
// 景點英文名稱與簡介（F7）：僅 ?lang=en 時載入，載入後併入 seed 的 name_en、summary_en
export const POI_EN_FILE = "../data/poi/poi-en.json";
// 道路名牌英文對照（城市包 tools/ 的 build_road_en.py 產生）：僅 ?lang=en 時載入，鍵為中文路名，失敗時名牌退回中文
export const ROAD_EN_FILE = "../data/geo/road-en.json";
// 營業時間結構化資料（N4「現在營業中」，tools/poi/parse_hours.py 產生）；soonMin：距打烊不到這個分鐘數顯示「即將打烊」
export const HOURS_FILE = "../data/poi/hours.json";
export const HOURS = { soonMin: 30 };

export const UI_COLORS = {
  cream: "#fffaf2",
  ink: "#4a3b35",
  peach: "#ff8fab",
  mint: "#63c7b2",
  butter: "#ffe08a",
};

// 道路像模型上壓出的路痕：沒有描邊，顏色取所在島色再往白色混 tint（只亮一階）。
// 路寬須與 tools/geo/build_decor.py 的 ROAD_WIDTHS、NUM_WIDTH 一致（裝飾建築依此避開道路）
export const ROADS = {
  y: 0.6,
  widths: { motorway: 0.22, trunk: 0.2, primary: 0.16, secondary: 0.12, tertiary: 0.08, other: 0.06 },
  rank: { other: 0, tertiary: 1, secondary: 2, primary: 3, trunk: 4, motorway: 5 },
  tint: 0.42,
  opacity: 0.95,
  // 全景與中距離只畫 primary 以上與數字路；secondary 在近距離淡入，tertiary 與更小的路在距離 60 以內淡入（[完全不見, 完全顯示]）
  fade: { secondary: [80, 66], tertiary: [60, 46], other: [60, 46] },
  // 數字路：降低飽和的蜜桃粉
  numFill: 0xf4a3b6,
  numWidth: 0.22,
  numPrefixes: ["一心", "二聖", "三多", "四維", "五福", "六合", "七賢", "八德", "九如", "十全"],
  miterLimit: 2.2,
  // 一般路名在距離 25 以內才顯示；十條數字路的路名在中距離以內顯示
  labelMaxDist: 25,
  numLabelMaxDist: 220,
  labelClasses: ["motorway", "trunk", "primary", "secondary"],
  nightGlow: 0xffc777,
  bridge: { color: 0xfffaf0, width: 0.5, numWidth: 0.62, thick: 0.12 },
};

// 鏡頭拉遠時把道路、軌道、車站等比加寬，讓全景仍看得到
// 一般道路加寬上限較低，避免全景時路網蓋滿色塊；數字路與軌道各自有較大的上限
export const WIDTH_SCALE = { refDist: 90, max: 1.8, numRefDist: 60, numMax: 3.2, railRefDist: 60, railMax: 4 };

export const RAIL = {
  // 線寬約為整理前（0.11）的 70%
  radius: 0.077,
  y: 1.15,
  colors: { R: 0xff5c6c, O: 0xff9f2e, C: 0x4fd06a },
  pillar: { spacing: 1.6, radius: 0.045, color: 0xf3e6da },
  // 橋面寬度配合放大後的列車（車寬 TRAINS.width 加兩側餘裕）
  // 急彎處加寬：wide[橋識別碼 "線:起點x,起點z"] = [起點端半寬, 終點端半寬]（0 = 該端不加寬），離橋頭不到 flare 的橋段才加寬，其餘維持 width；
  // 數值由 node tools/transit/check_bridge_clearance.mjs --print 算出（車廂四角最大外突 + 0.05 餘裕），橋或車廂尺寸改了要重算
  bridge: { width: 0.72, thick: 0.12, flare: 1.5, clearance: 0.05, wide: { "C:-9.32,22.59": [0, 0.37], "C:-33.48,11.74": [0, 0.37] } },
  // 月台：白色圓台略帶線色；中距離以內才顯示（showDist 與 POI.lod.far 相同）
  platform: { radius: 0.52, height: 0.12, tint: 0.35, color: 0xffffff, showDist: 220 },
  labelMaxDist: 40,
  // 站名牌錨點高度（相對軌道頂）：放大後的列車與車頂乘客在其下方
  labelY: 1.45,
  alwaysShow: ["美麗島"],
  alwaysMaxDist: 220,
};

const DEG = Math.PI / 180;

// 兩層導覽的島順序：6 座核心島依地理繞一圈（港灣老城 → 市中心 → 北高 → 鳳山 → 南港 → 旗津），
// 接著 5 座外圍區域島（docs/REGION-ISLANDS-SPEC.md）依地理順時針（海線 → 大岡山 → 旗美 → 山林原鄉 → 高屏溪），最後回到港灣老城。
// 退出區域島的區（scene.json satellites，目前沒有）排在這些島之後，依 DISTRICT_ORDER 的名次
export const ISLAND_ORDER = CITY.order.islands;

// 區的順序（島內換區的排序依據）：從鼓山開始，核心區沿外圈順時針（鼓山、左營、楠梓、梓官、橋頭、大社、仁武、鳥松、鳳山、大寮、小港、前鎮、旗津），
// 再走內圈（鹽埕、前金、三民、新興、苓雅）；接著外圍區依相對市中心的方位順時針（從西北的彌陀開始，最後是東南的林園），各區域島內沿用這個順序
export const DISTRICT_ORDER = CITY.order.districts;
// 集章單位（city.config.json 的 stamps.districts，選填；須為 order.districts 的子集）：未設時等於 DISTRICT_ORDER。知識章、證書、集章同步都以此為準
export const STAMP_DISTRICTS = CITY.stamps?.districts ?? DISTRICT_ORDER;

// 小地圖：群島俯視縮圖（尺寸由 CSS 控制：桌機 168、手機 112 px）
export const MINIMAP = {
  pad: 0.04,
  outline: "rgba(120, 90, 80, 0.55)",
  // 島內區界細線
  seam: "rgba(120, 90, 80, 0.32)",
  seamWidth: 0.6,
  here: "#ff6f93",
  hereFill: "rgba(255, 143, 171, 0.55)",
  view: "#4a3b35",
  viewFill: "rgba(255, 255, 255, 0.28)",
  // 鏡頭距離小於全景的這個比例才畫視野框
  viewBelow: 0.7,
};

export const LABELS = {
  ...ENGINE_LABELS,
  // 旅遊專屬的名牌種類優先序（引擎只有 always、district、satellite 三級）
  priority: { ...ENGINE_LABELS.priority, visit: 390, landmark: 370, num: 300, poi: 250, station: 200, road: 100 },
  // 英文版島名牌的短名（key 為中文島名；英文全名在 scene.json islands[].en）：島名牌在標準、縮小字級都放不下時，先改用短名（單列），仍放不下才疊成兩列。
  // 只換名牌上的字：名牌的 aria-label 與 title、「目前」標籤、上一島與下一島按鈕、側欄、小地圖都維持完整英文名。中文版沒有短名，直接略過這一級
  islandShortEn: CITY.names_en.islands_short,
};

// 固定介面面板（CSS 選擇器）：島名牌（labels.js）與對話泡泡（speech.js）都當作障礙物避開；隱藏、收合（display none、visibility hidden、近乎透明）的不算
export const UI_PANELS = ".brand,.tools,.view-pad,.panel,.hud .seg,.hud .clock,.hud .time-toggle,.wx-btn,.wx-menu,.meal-now,.minimap,.foot,.tools-compass,.here,.here-sub,.nav-arrow,.card,.vcard";

// 景點系統：類別模型、精選地標、分層顯示與互動
export const POI = {
  // 類別模型在單位空間設計（底面 ±0.5、高 0 至 1.2），放上島面時縮放到這個佔地寬度
  modelSize: 1.3,
  modelSizeBy: { tower: 1.4, park: 1.45, market: 1.45, mountain: 1.6, beach: 1.45, oldstreet: 1.4, tunnel: 1.6, fort: 1.3, village: 1.4, monument: 1.45, lighthouse: 1.4, pier: 1.45, airport: 1.3 },
  // 圖釘（poi-scene.json 的 pin）：縮放倍率 size、點選方塊寬度 pick；群組（group）成員展開時圍成一圈，圈半徑至少 groupR、每家至少占 groupArc 弧長
  pin: { size: 0.85, pick: 0.7, groupR: 0.5, groupArc: 0.45 },
  // 精選地標在 ±1.2 的空間設計，依 poi-scene.json 的 footprint 縮放
  landmarkDesign: 2.4,
  // 三層顯示的鏡頭距離（鏡頭到 target），切換時上下各留 8% 避免邊界閃爍
  // 遠層只顯示地標與區名牌計數；中層與近層顯示類別模型與立牌；一般景點名稱只在距離 names 以內、滑鼠停留時顯示
  lod: { far: 220, near: 70, names: 30, hysteresis: 0.08 },
  hoverMix: 0.25,
  selectMix: 0.18,
  highlight: 0xff8fab,
  pickMovePx: 6,
  flyOffset: [6, 9, 11],
  landmarkFlyScale: 1.9,
  roughness: 0.8,
  brightness: 1.15,
  glow: { color: 0xffc777, intensity: 1.5 },
  sign: { food: 0xff8fab, spot: 0x63c7b2 },
  ring: { color: 0xff8fab, opacity: 0.85 },
  // 手機介紹卡從底部滑出：飛行時把景點放在畫面上方（target 往鏡頭方向移動距離的 mobileShift 倍）
  mobileShift: 0.22,
  stressMax: 5000,
};

// 詳情卡：價位等級、捷運線名與線色（docs/STAGE3-SPEC.md 第三節）
export const CARD = {
  price: { 1: "每人 100 元以下", 2: "每人 100 至 300 元", 3: "每人 300 至 800 元", 4: "每人 800 元以上" },
  priceEn: { 1: "Under NT$100 per person", 2: "NT$100 to 300 per person", 3: "NT$300 to 800 per person", 4: "Over NT$800 per person" },
  lines: { R: "紅線", O: "橘線", C: "環狀輕軌" },
  linesEn: { R: "Red Line", O: "Orange Line", C: "Circular LRT" },
  lineColors: { R: "#ff5c6c", O: "#ff9f2e", C: "#4fd06a" },
  note: "營業資訊可能變動，出發前請再確認",
  noteEn: "Hours and prices may change. Please check before you go.",
  mapsUrl: "https://www.google.com/maps/search/?api=1&query=",
  // 模型縮圖：顯示 160 × 120 px，以 2 倍解析度離屏 render
  thumb: { w: 160, h: 120, scale: 2, maxCache: 80 },
  // 鏡頭飛到景點時，桌機讓景點落在「卡片右緣到畫面右緣（側欄展開時扣掉側欄）」的中間
  width: 340,
  gap: 16,
};

// 用餐時段（分鐘，跨午夜的宵夜以 end < start 表示）與亮燈（docs/STAGE3-SPEC.md 第四節）
export const MEAL = {
  slots: [
    { id: "breakfast", start: 300, end: 630 },
    { id: "lunch", start: 630, end: 840 },
    { id: "afternoon", start: 840, end: 1050 },
    { id: "dinner", start: 1050, end: 1260 },
    { id: "night", start: 1260, end: 120 },
  ],
  litColor: 0xffe08a,
  litMix: 0.22,
  // 不符合篩選的景點往淡奶灰混色（降飽和），立牌隱藏
  dimColor: 0xeee8e2,
  dimMix: 0.62,
  // 立牌上方的小光點：半徑、離立牌頂的高度、上下跳動幅度與週期（秒）；鏡頭拉遠時放大 clamp(距離 / scaleDist, 1, scaleMax)
  dot: { radius: 0.1, lift: 0.2, bob: 0.07, period: 2.4, color: 0xffd04f, emissive: 0xffb72e, intensity: 0.75, scaleDist: 40, scaleMax: 2.6 },
};

// 側欄、搜尋、今天吃什麼、手機 bottom sheet（docs/STAGE3-SPEC.md 第二、五、七節）
export const PANEL = {
  width: 318,
  debounceMs: 120,
  // 「全部」分頁依距離畫面中心排序：鏡頭 target 移動超過 resortDist 才重排（每 resortMs 檢查一次，不觸發 render）
  resortDist: 3,
  resortMs: 700,
  flipMs: 900,
  // 手機 bottom sheet 三段高度與拖曳放開速度：引擎參數見 engine/params.js 的 SHEET
  sheet: SHEET.levels,
  flingSpeed: SHEET.flingSpeed,
};

// 今天吃什麼第二版（doc/design-draw-v2-20261125.md）：範圍選項（公尺，Infinity 為不限）、0 家時自動放寬的順序、定位點離最近景點或美食超過 outsideKm 公里視為不在本城市
export const DRAW = { ranges: [500, 1000, 3000, Infinity], relaxOrder: [500, 1000, 3000, Infinity], outsideKm: 30 };

export const STORAGE_KEYS = { favs: "khmap.favs", seenHelp: "khmap.help.v1", stamps: "khmap.stamps", tripDraft: "khmap.tripdraft", visits: "khmap.visits" };
// 登入與使用者功能（N1，後端見 worker/）：api 為資料代理的網址；只有本機頁面（localhost 等）接受網址參數 ?api= 覆寫（例如 ?api=http://localhost:8787 連本機後端），
// 正式網域不接受，避免被連結帶去假後端。/api/me 回 503（後端沒有啟用登入）或連不上時，所有登入介面都不顯示。
export const AUTH = { api: SITE.api, timeoutMs: 8000, tripColor: "#e0517a" };
// N5 闖關集章：題庫檔（每區 3 題，data/quiz/quiz.json）、總區數、章色（依區名順序輪流取色）。紀錄格式與版本見 stamps-core.js
export const QUIZ_FILE = "../data/quiz/quiz.json";
export const STAMPS = {
  total: STAMP_DISTRICTS.length,
  palette: ["#e0517a", "#2f9e8a", "#d9822b", "#4f78d0", "#8a62c9", "#b8901c", "#d1613b", "#3f9a55"],
};

// 到場集章（設計稿 doc/design-stamps-v2-20261030.md 第三節）：只在使用者按下「我到了，蓋章」時取一次定位。
// 半徑依景點座標精度分兩級：geocode.method 為 road（只到路段級）用 roadRadiusM，其餘用 radiusM；定位誤差大於 maxAccuracyM 不判斷。
// 座標只在瀏覽器內計算，不存、不傳、不寫 console。紀錄格式與純函式見 visits-core.js
// 網站網址（證書、分享文字用）
export const SITE_URL = SITE.url;
export const VISIT = { radiusM: 150, roadRadiusM: 400, maxAccuracyM: 200, timeoutMs: 15000, maxAgeMs: 0 };

// 景點模型與地標的黏土色票（粉彩、霧面；窗戶色在夜晚另加暖光）
export const CLAY = {
  white: 0xfffaf3, cream: 0xfbeedb, stone: 0xe9dfd2, stone2: 0xd6cabb, sand: 0xf7e2b5, ink: 0x5a4a44, metal: 0xc3c7cc,
  wood: 0xdcab7c, woodLight: 0xeccb9f, darkwood: 0x9c6b4e, trunk: 0xa77a5a, terracotta: 0xe39a7a,
  pink: 0xffc9d6, peach: 0xff9fb5, coral: 0xff8a7a, red: 0xec6a5e, brick: 0xd9826a, brickDark: 0xc06c58,
  butter: 0xffe08a, gold: 0xf3c65e, orange: 0xffb26b, mint: 0xa8e6cf, teal: 0x63c7b2, sky: 0xaed8f2, blue: 0x7fb2e5,
  lilac: 0xd8c8f6, purple: 0xb59ce8, grass: 0xb5e3a0, leaf: 0x8fd18b, leaf2: 0xa9dd8f, leafDark: 0x6dbd80,
  water: 0x8fd8ec, glass: 0xcfe9f4, glassBlue: 0x9cc6e4, roof: 0xf08a6a, roofDark: 0xc96e55, roofGray: 0x8f99a8,
  steam: 0xffffff, mud: 0xd9d4cc, mud2: 0xc4bfb8,
};

// 美麗島站光之穹頂：扁圓球冠（設計單位，依地標縮放），放射彩繪玻璃貼圖（同心圈 [外半徑比例, 格數]）
export const FORMOSA_DOME = {
  radius: 0.62,
  flat: 0.42,
  baseY: 0.035,
  opacity: 0.8,
  dayGlow: 0.22,
  nightGlow: 1.15,
  texture: 512,
  lead: "#27304d",
  rings: [[0.14, 6], [0.32, 12], [0.52, 20], [0.74, 28], [1.0, 36]],
  colors: ["#3f7fe8", "#5fb4ff", "#2f5fb8", "#ff5c6c", "#3f7fe8", "#ffd84a", "#5fb4ff", "#6fd36a", "#2f5fb8", "#b48cf2", "#ff9f2e", "#4fa8ff"],
};

export const CATEGORY_ZH = {
  landmark: "地標建築", museum: "博物館與美術館", art: "藝文園區", park: "公園綠地", temple: "廟宇", historic: "古蹟老街",
  beach: "海灘海岸", viewpoint: "觀景點", market: "市場商圈", nightmarket: "夜市", shopping: "百貨購物", nature: "自然景觀",
  breakfast: "早餐", snack: "小吃", noodle: "麵食", rice: "飯類便當", seafood: "海產", hotpot: "火鍋鍋物",
  dessert: "甜點豆花", ice: "冰品", cafe: "咖啡廳", drink: "飲料茶飲", bakery: "麵包糕餅", restaurant: "餐廳",
};

export const TIME_PRESETS = [
  { id: "live", label: "即時", en: "Live" },
  { id: "360", label: "清晨 06", en: "Dawn 06" },
  { id: "720", label: "白天 12", en: "Noon 12" },
  { id: "1080", label: "黃昏 18", en: "Dusk 18" },
  { id: "1260", label: "夜晚 21", en: "Night 21" },
];
export const NIGHT_PRESET = "1260";
export const DAY_PRESET = "720";

// 動物角色（docs/STAGE4-SPEC.md 第一節）：島主與旅客。高度 height（世界單位）；鏡頭拉遠時縮放乘 clamp(距離 / scaleDist, 1, scaleMax)，距離超過 hideDist 隱藏
export const ANIMALS = {
  height: 0.9,
  scaleDist: 20,
  scaleMax: 1.45,
  hideDist: 160,
  // 旅客：每島人數 = clamp(round(1 + 景點數 / 4), perIsland)，全圖上限 cap；速度（單位 / 秒）、到景點停留秒數、跨島目的地比例、單趟路徑上限
  cap: 120,
  perIsland: [2, 8],
  speed: [0.36, 0.5],
  stay: [2, 4],
  away: 0.45,
  maxPath: 70,
  // 走路動畫（政策島提示詞第 6 節）：ph = time × walkFreq + phase × 20；腿擺 ±0.55、手擺 ±0.45 在 shader；上下起伏 |sin ph| × bob（以身高 1 計）
  walkFreq: 9,
  bob: 0.035,
  // 島主：指定物種的區，其餘區依固定種子從 ownerPool 分配；每隔 idle 秒揮手或跳一下
  ownerSpecies: { 鼓山區: "macaque", 旗津區: "turtle", 岡山區: "goat", 美濃區: "rabbit", 茂林區: "butterfly" },
  ownerPool: ["spoonbill", "leopardcat", "shiba", "cat", "otter"],
  idle: [4, 9],
  // 島主面向鏡頭再側轉一點（弧度），耳朵、喙、尾巴的側面看得出來
  ownerTurn: 0.5,
  hop: 0.18,
  // 衣服色票（粉彩）
  clothes: [0xff9fb5, 0xffe08a, 0x9fd8c8, 0xaecdf2, 0xd6c3f5, 0xffc59e, 0xffffff, 0x8fd18b],
  // 腳下假影子、頭上類別泡泡
  shadow: { radius: 0.2, opacity: 0.22 },
  bubble: { size: 0.46, lift: 1.12, fade: 0.25 },
  // 旗津渡輪：實際航程約 5 分鐘縮放成單程 oneWay 秒，碼頭停 dwell 秒；船身 scale；載 riders 隻動物
  ferry: { oneWay: 40, dwell: 6, scale: 1.2, riders: 3 },
  // 推薦路線導遊的大小（相對一般動物）
  guideScale: 1.5,
  // 靠近高架軌道（穿越點，或鏡頭拉遠、軌道與列車加粗時的路網邊緣）時壓低身子：模型最高點（設計空間，兔耳約 1.28）、頭頂離軌道底部的餘裕；
  // 離軌道中心線「加粗後軌道半徑與列車半寬取大者 + 動物最大水平半徑（near × 身高，模型最大 0.52）」以內壓到最低，往外 ramp 內漸回原樣；
  // 寬度乘 sqrt(高度比例)（蹲低）。依此計算，鏡頭距離 6 至 160（動物顯示範圍）時水平重疊處頭頂離軌道底部至少 0.022
  underRail: { top: 1.3, margin: 0.03, near: 0.52, ramp: 0.4 },
};

// 推薦路線（docs/STAGE4-SPEC.md 第二節）：流動虛線 Tube（政策島提示詞第 6 節：u = vUv.x × 長度 × dash − time × flow，fract(u) > gap 為間隔）
export const ROUTE = {
  // Tube 半徑、離島面高度；鏡頭拉遠時半徑乘 clamp(距離 / scaleRef, 1, scaleMax)
  radius: 0.075,
  lift: 0.16,
  scaleRef: 36,
  scaleMax: 5,
  radial: 6,
  perUnit: 3,
  maxSegments: 1600,
  // 虛線：每單位幾段（拉遠時除以縮放倍數）、流動速度、間隔比例；間隔畫成奶油白（不透明），全景也看得清楚
  dash: 2.2,
  flow: 1.4,
  gap: 0.6,
  gapColor: 0xfffaf2,
  // 「顯示全部路線」時，未選取的路線變細、往白色混
  dimScale: 0.6,
  dimMix: 0.55,
  // 渡輪航段的高度（相對島頂面，船身甲板附近）
  ferryY: 0.25,
  // 導遊：走完全程的時間夾在 [最短, 最長] 秒；每個停靠點停 stopPause 秒、終點停 endPause 秒再從頭開始
  guideTime: [36, 80],
  stopPause: 1.4,
  endPause: 3,
  // 鏡頭框住整條路線：路線點投影後要落在的可用區域（px，扣掉品牌卡、上下區按鈕、HUD 與小地圖、側欄），距離上限為全景的 frameMax 倍
  safe: { left: 72, right: 72, top: 104, bottom: 172 },
  safeMobile: { left: 16, right: 16, top: 108, bottom: 24 },
  frameMax: 0.95,
  // 框選時再避開的固定介面（CSS 選擇器）：桌機含搜尋膠囊 .panel-head、時段 HUD、小地圖；手機的 HUD 與 sheet 位置隨 sheet 高度動畫變動，改由 sheet 高度扣除
  avoid: [".brand", ".tools", ".here", ".nav-arrow", ".panel-head", ".hud > *", ".minimap"],
  avoidMobile: [".brand", ".tools", ".here", ".nav-arrow"],
  // 避開距離（px）、遮擋物切掉一邊後至少要留下原寬或原高的比例、編號牌半徑（px）
  avoidGap: 8,
  avoidKeep: 0.4,
  pinPad: 14,
};

// 天氣（docs/STAGE4-SPEC.md 第四節）：五種狀態。示範模式預設 sunny；CwaSource 讀 url（Worker /api/weather，中央氣象署資料），失敗、逾時、過期退回示範
export const WEATHER = {
  // features.weather 為 false 或 SITE.api 為空字串的城市：固定示範天氣，不請求 Worker
  cwa: !!CITY.features?.weather && !!SITE.api,
  url: SITE.api ? SITE.api + SITE.endpoints.weather : "",
  district: CITY.weather?.default_district ?? "",
  refresh: 600,
  // 連線逾時（秒）、回應過期門檻（秒；updated 超過此值退回示範天氣）。本機位址預設不連線，網址加 ?live=1 才連
  timeout: 8,
  maxAge: 3600,
  states: ["sunny", "cloudy", "overcast", "rain", "storm"],
  // 示範天氣的溫度與降雨機率（只在「示範天氣」顯示，非實測）
  demo: { sunny: [29, 10], cloudy: [27, 20], overcast: [25, 40], rain: [23, 80], storm: [24, 90] },
  // 畫面效果：gray 天光往灰色混的比例、dim 太陽與天光強度倍數、sea 海面亮度倍數、clouds 雲朵數
  look: {
    sunny: { gray: 0, dim: 1, sea: 1, clouds: 3 },
    cloudy: { gray: 0.16, dim: 0.88, sea: 0.95, clouds: 8 },
    overcast: { gray: 0.62, dim: 0.66, sea: 0.82, clouds: 13 },
    rain: { gray: 0.66, dim: 0.58, sea: 0.72, clouds: 13 },
    storm: { gray: 0.74, dim: 0.5, sea: 0.64, clouds: 14 },
  },
  grayColor: SKY_GRAY,
  cloudColor: 0xffffff,
  cloudDark: 0xc9ccd6,
  maxClouds: 14,
  // 雲層（以鏡頭距離為單位）：左右半寬 span、離 target 前方 near 至 far、高度、雲朵大小、漂移速度（每秒繞一圈的比例）；鏡頭距離小於 hideBelow 時不畫雲
  cloudLayer: { span: 0.85, near: 0.2, far: 0.6, height: [0.05, 0.1], size: 0.036, drift: 0.004, hideBelow: 22 },
  // 雨滴：InstancedMesh（一個 draw call），在鏡頭 target 周圍的方塊內落下；方塊大小隨鏡頭距離縮放（距離 × boxK，夾在 boxMin 至 boxMax）
  drops: { count: 1400, stormCount: 2000, speed: 26, length: 0.9, width: 0.022, boxK: 0.9, boxMin: 30, boxMax: 380, height: 0.36, color: 0xdcecff, opacity: 0.55 },
  // 雷雨閃光：一次 flashMs 毫秒，間隔 flashGap 秒之間隨機；prefers-reduced-motion 時不閃
  flashMs: 120,
  flashGap: [7, 16],
  flashBoost: 2.2,
};

// 景點類別對應的泡泡圖示（canvas 繪製的圖示表索引，見 animals.js ICONS）
export const CATEGORY_ICON = {
  landmark: "star", museum: "art", art: "art", park: "tree", temple: "temple", historic: "temple", beach: "beach", viewpoint: "camera",
  market: "bag", nightmarket: "bag", shopping: "bag", nature: "tree", breakfast: "dumpling", snack: "dumpling", noodle: "bowl", rice: "bowl",
  seafood: "fish", hotpot: "pot", dessert: "icecream", ice: "icecream", cafe: "coffee", drink: "boba", bakery: "bread", restaurant: "pot",
};

// 捷運輕軌列車（docs/STAGE4-SPEC.md 第三節）：紅橘線 3 節、輕軌 2 節；車廂尺寸（世界單位）；鏡頭拉遠時放大 clamp(距離 / scaleRef, 1, scaleMax)
export const TRAINS = {
  cars: { R: 3, O: 3, C: 2 },
  // 車廂尺寸約為放大前（0.66 × 0.3 × 0.3）的 1.9 倍：近景（鏡頭距離 20）一節車廂約 40 px 長；橋面與月台同步加寬（RAIL.bridge、RAIL.platform）
  carLen: 1.25,
  gap: 0.08,
  // 轉向架位置（占車長一半的比例）：車廂位置取前後兩點中點、方向取連線；0.5 為車廂兩端剛好在軌道上，彎道銜接最緊但中段離軌最多
  bogie: 0.5,
  // 相鄰車廂足跡允許的穿插深度（占縮放後車廂的世界單位）；超過時該節往後退，急彎處車廂間距會暫時拉大
  overlapTol: 0.02,
  width: 0.56,
  height: 0.52,
  scaleRef: 60,
  scaleMax: 3,
  // 車頂觀光層：圓形座墊、欄杆（欄杆為線色）；top 為甲板頂面占車高的比例，座墊 seatZ 為沿車長的位置（占車長比例）
  roof: { top: 0.99, deckW: 0.64, deckL: 0.76, deckColor: 0xfffaf3, cushion: 0xffd9e3, cushionR: 0.11, cushionH: 0.05, railH: 0.17, railX: 0.3, seatZ: [0.2, -0.2] },
  // 車頂乘客（沿用 animal-models.js 的動物造型，每物種一個 InstancedMesh）：每節 perCar 隻，依班次與車廂編號固定分配物種；
  // scale 為動物身高（世界單位）；wave 為揮手比例；camera、hat 為帶相機、戴遮陽帽（只有戴得下帽子的物種）比例；sway 為身體晃動幅度（弧度）與速度
  riders: {
    perCar: { R: 2, O: 2, C: 2 },
    scale: 0.5,
    // 造型細節（動物球體等分段數比例，1 為完整）；鏡頭距離超過 maxDist 時不畫乘客（150 時乘客約 8 px；240 時距離 200 每幀多 21%，驗收超標）
    detail: 0.7,
    maxDist: 150,
    wave: 0.3,
    camera: 0.3,
    hat: 0.5,
    sway: 0.07,
    swaySpeed: 2.4,
    species: { R: ["shiba", "cat", "rabbit", "macaque"], O: ["otter", "turtle", "spoonbill", "goat"], C: ["leopardcat", "butterfly", "macaque", "cat"] },
    clothes: { R: [0xffc2cf, 0xfff0a8, 0xcfe9f4], O: [0xffd7a8, 0xbfe8d6, 0xfff0a8], C: [0xcdeccb, 0xe3d4ff, 0xfff0a8] },
  },
  // 非即時模式以平日（週三）班表推算；reduced-motion 時每 stillStep 秒跳一次位置
  sceneDow: 3,
  stillStep: 10,
  windowGlow: 2.6,
  // 資料來源：LiveSource 讀 liveUrl（Worker 代理 TDX 軌道到站看板）；只有車站資訊的下一班用即時資料，列車位置仍依班表推算。
  // 取不到、逾時、CORS 錯誤、資料超過 2 分鐘沒更新時自動退回班表。Worker 只放行站台設定與 Worker 白名單內的網址，本機位址預設不連線（加 ?live=1 才連）。
  // 按需讀取（2026-11-03，F40）：網站載入、平移、點店家與列車都不請求；只有車站泡泡開著時才請求該站所屬系統（?system=<系統代碼>），關掉就停。
  // 原因：TDX 免費會員每月約 4,500 次呼叫（每分鐘 5 次），用到 105% 全部 TDX 服務停用。Worker 另有每日 140、每月 4,200 次的上游額度保護（worker/src/budget.js），超過回舊資料或 503，前端退回班表。
  // 資料代理使用自有子網域（2026-10-28 綁定；workers.dev 在部分網路連線不穩）
  live: true,
  liveUrl: SITE.api + SITE.endpoints.transit,
  // 泡泡開著時的重新讀取間隔（秒），不得低於 Worker 的快取時間 30 秒（worker/src/transit.js TRANSIT_TTL）
  liveRefresh: 30,
};

// 機場與水面船隻（航線與機場布局在 vessel-data.js，繪製與動畫在 vessels.js）。
// GEO_ORIGIN 須與 tools/geo/corridors.py 的 LAT0、LNG0 一致：經緯度先換成公尺，再套所在島的 xform（原點、縮放、平移）
export const GEO_ORIGIN = { lat: CITY.origin[0], lng: CITY.origin[1] };
// 串門子小島（設計見 doc/design-chuanmenzi-20261116.md 第八節；後端、後台在 worker/src/visit.js、admin.js）。
// center 是本站名片的座標，tools/deploy/visit_card.mjs 建置時從這裡讀同一組值寫進 khmap-card.json，不要另外維護；
// 對方名片的 lat、lng 相對 center 的方向，決定小島放在群島外圍的哪個方向。
// 小島（以下尺寸皆為基準值，世界單位，1 = 100 公尺）：radius 為島面半徑，spacing 為兩座小島中心至少相隔，clear 為離任何島外框至少多遠，avoid 為離船隻航線取樣點至少多遠，hit 為點選命中半徑；
// 放大：實際倍率 = sizeK × 場景尺寸（全部島外框凸包的外接半徑）÷ radius，不小於 scaleMin、不大於 scaleMax，上述尺寸與出發動畫的模型、側向間距、開出距離同乘此倍率（visit-core.js 的 islandScale、scaleIsland）；
// 位置：小島放在「整個島群凸包」外，離凸包邊至少 radius + gapK × 場景尺寸（偏好）；全景畫面放不下時往內收到 radius + minGapK × 場景尺寸；
// 仍不行時，方向偏離對方實際方向（偏離 devFull 弧度內仍要偏好間隔，最多偏離 maxDev 弧度），都不行才以「在全景畫面內」為優先。bob 為上下浮動幅度。
// 同方向放不下就往外一圈圈排（每圈加 spacing）。
// 小島不隨鏡頭距離放大（遠處就是一個小點，拉近才看得到）；點選命中半徑至少 hit 世界單位、至少 hitPx 像素（取大者）。
// timeoutMs 為讀 status 的逾時；maxBytes 是回應大小上限（位元組，站數不限制，只防異常回應拖垮畫面）。
// trip：出發動畫總時間（毫秒）、飛機與船的模型比例、行程在小島之外再多開的距離（開出畫面）、與小島的側向間距（從小島旁邊經過，不穿過島）。
export const CHUANMENZI = {
  center: { lat: SITE.card.center.lat, lng: SITE.card.center.lng },
  timeoutMs: 5000,
  maxBytes: 1048576,
  neutral: "#d9d2c9",
  island: { radius: 4.5, spacing: 16, clear: 8, avoid: 8, hit: 7.5, hitPx: 22, bob: 0.15, sizeK: 0.045, scaleMin: 1.3, scaleMax: 3, gapK: 0.2, minGapK: 0.1, devFull: 0.45, maxDev: 1.75 },
  trip: { ms: 2000, plane: 2.5, boat: 2.8, overshoot: 120, side: 8 },
};

export const VESSELS = {
  // 機場（座標與所在區見 city.config.json 的 vessels.airport）：跑道中心的經緯度、所在區，跑道約東西向（09/27），長度與寬度為世界單位
  airport: CITY.vessels?.airport,
  // 飛機：scale 為模型比例；dwell 為停機坪停留秒數；planes 同時最多幾架，兩架的週期錯開 stagger（週期比例）
  plane: { scale: 1.1, planes: 2, dwell: 9, stagger: 0.5, groundLift: 0.04, hit: 1.9, bankGain: 2.2, bankMax: 0.5 },
  // 船：lift 為船底離海面高度，bob 為上下晃動幅度，kinds 為各船型的比例（模型船頭朝 +z）
  // far：遠景放大。鏡頭到船的距離超過 ref 時依 距離 / ref 放大，最多 max 倍；距離 20 到 ref 之間維持原尺寸
  boat: { lift: 0.1, bob: 0.03, hit: 1.9, turnSec: 2.5, dwell: 4, far: { ref: 190, max: 4.2 }, scale: { fishing: 1.35, ferry: 1.3, patrol: 1.35, cargo: 1.25, yacht: 1.35 } },
  // 夜間燈光：窗光與翼尖燈的發光強度；halo 為燈暈的光點（像素）與亮度
  night: { glow: 2.4, halo: 46, haloAlpha: 1 },
};
