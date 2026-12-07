// 引擎參數：與城市、旅遊內容無關的可調值與色票（由 config.js 抽出，config.js 以 export * 轉出）。
// 世界單位：1 = 100 公尺；x 向東、z 向南、y 向上。engine/ 內的檔只准從這裡讀參數。

const DEG = Math.PI / 180;

export const SEED = 20261024;

export const TERRAIN = {
  // 島的局部座標：頂面 y = top，整座島再由 FLOAT 抬到海面上方
  top: 0.6,
  slab: 1.0,
  bevel: 0.14,
  // 同一座島內的區界拼縫線（白天、夜晚各一組顏色與不透明度）
  seam: { color: 0x8a6a5c, opacity: 0.45, nightColor: 0xfff1e0, nightOpacity: 0.35, halfWidth: 0.07 },
  bevelSegments: 3,
  landSide: 0xe8c7a4,
  sideDarken: 0.8,
  grain: { size: 256, repeat: 0.11, dots: 2600, strength: 0.07 },
  nightTint: 0.16,
  palette: [0xffcfda, 0xffe9ad, 0xc6edd7, 0xcfdef9, 0xdfd2f8, 0xffd8c2],
  // 區域島陸橋地帶（不屬於任何區）的中性底色：暖灰米色，與六種區色都分得開
  neutral: 0xe6dfd5,
  // 島面上的河道與湖面：水面比頂面低 0.2（凹下的河槽）；flow 為水紋貼圖（世界座標每單位 repeat 次、每秒漂移 speed）
  water: {
    top: 0.4,
    color: 0x7fd3ec,
    foam: 0xffffff,
    foamHalfWidth: 0.045,
    foamY: 0.406,
    flow: { size: 128, base: 0.9, streaks: 26, repeat: 0.35, speed: [0.018, 0.006] },
  },
  // 島底：暖棕土壤層（略內收）加倒錐形岩塊，深度約等效半徑的 0.6 倍，夾在 min 至 max 之間
  soil: { depth: 0.9, inset: 0.97, color: 0xc98e5f, dark: 0xa8714a },
  rock: { depthK: 0.6, minDepth: 3, maxDepth: 14, color: 0xb7a08e, dark: 0x8f7b6c, spikes: [2, 6], resample: 1.1 },
  shadow: { color: 0x1f5566, opacity: 0.38, scale: 1.1 },
  hills: { min: 4, max: 6, colors: [0xb5e3ab, 0xa3dba0, 0xc4e9b4], radius: [0.11, 0.19], maxCover: 0.4 },
};

// 浮動：基準抬升加 0 至 vary 的固定種子高低差，再以 amplitude 上下浮動（每座島不同週期與相位）
// sink：篩選時沒有符合項目的島下沉（顯示層位移，不改任何座標資料）。
//   drop 下沉距離（世界單位，島間高低差約 1.2，下沉 1.6 看得出落差又不會穿到海面）；
//   ms 下沉與恢復的動畫時間；desat 顏色往灰階靠的比例（0 至 1）；lighten 灰階再往白色提亮的比例；
//   labelOpacity 該島名牌的不透明度（CSS2D 名牌只調透明度，不用 scale 或 transform）。
//   不縮小島：內容項目、載具、名牌、角色等附著物分別在 JS 與 shader 兩處算位置，只有垂直位移能保證全部同步，水平縮放會讓它們錯位。
export const FLOAT = { lift: 12.0, vary: 1.2, amplitude: 0.15, period: [6, 9], fps: 20, sink: { drop: 1.6, ms: 500, desat: 0.75, lighten: 0.15, labelOpacity: 0.4 } };

export const SEA = {
  level: -6,
  radius: 1500,
  shallow: 0x7fd8e8,
  deep: 0x3d9cc6,
  near: 160,
  far: 700,
  shadowOpacity: 0.3,
  idleFps: 8,
};

export const CAMERA = {
  fov: 32,
  near: 0.5,
  far: 2400,
  minDist: 6,
  maxDist: 420,
  // 預設方位：只取水平方向（方位角約 17.6°，從南偏東看向北）；俯角由 NAV 依距離決定
  homeDir: [0.262, 0.5, 0.825],
  // 全景構圖：群島（核心 6 島加外圍 5 座區域島，以各島外框計算）在可用區域內的寬度比例；可用區域扣掉品牌卡、工具列、時段 HUD 與小地圖（px）。
  // 寬度填滿時群島若超出整個畫面上下緣（留 overflowPad px），改以高度為準
  homeFill: 0.85,
  homeSafe: { left: 24, right: 200, top: 96, bottom: 104 },
  // 手機：群島（含最遠的區域島）投影寬度約佔畫面寬 87%（可用寬度 = 畫面寬 - 左右各 14 px，再乘 homeFillMobile）；底部預留時間膠囊與收合的 sheet
  homeFillMobile: 0.94,
  homeSafeMobile: { left: 14, right: 14, top: 64, bottom: 180 },
  overflowPad: 6,
  // 平移邊界：target 限制在群島外框外擴這個距離以內
  targetPad: 15,
  flyMs: 800,
};

// 操作與觀看方式（docs/NAV-SPEC.md）：角度一律弧度
export const NAV = {
  // 方位角不限（可連續旋轉 360°）；指北針沿最短方向回正 500 ms
  compassMs: 500,
  // 自動俯角（鏡頭與鉛直線夾角）：全景距離時 48°，最近距離時 62°（較斜），中間依 log 距離平滑插值
  polarFar: 48 * DEG,
  polarNear: 62 * DEG,
  // 手動俯角的範圍；手動調整後，距離相對調整當時變化超過此倍數（大幅縮放）才回到自動俯角
  minPolar: 18 * DEG,
  maxPolar: 74 * DEG,
  manualResetZoom: 2.2,
  polarTau: 0.12,
  // 滾輪：一格（deltaY 100 px）縮放 7%，以時間常數 zoomTau 平滑趨近（約 3 倍 tau、240 ms 到位）
  wheelStep: 0.07,
  wheelPx: 100,
  wheelLinePx: 33,
  wheelPagePx: 800,
  wheelMaxSteps: 4,
  // 觸控板捏合（wheel 加 ctrlKey）每次事件的量很小，乘上此倍數
  pinchWheelK: 7,
  zoomTau: 0.08,
  // 雙擊朝點擊處拉近一級（距離乘 0.6，約 40%）
  dblZoom: 0.6,
  // 拖曳：超過 dragPx 才算拖曳（滑鼠 4 px，觸控手指抖動大，10 px）；旋轉每 px 的方位角與俯角變化
  dragPx: 4,
  dragPxTouch: 10,
  rotateSpeed: 0.0075,
  polarSpeed: 0.006,
  // 畫面上的放大、縮小按鈕：按一下縮放比例，按住 buttonHoldMs 後每 buttonRepeatMs 再縮放 buttonRepeatZoom
  buttonZoom: 0.8,
  buttonHoldMs: 350,
  buttonRepeatMs: 110,
  buttonRepeatZoom: 0.9,
  // 旋轉與傾斜按鈕：按一下方位角 15°、俯角 5°；按住 buttonHoldMs 後每 buttonRepeatMs 再轉 5°、傾 2°
  buttonRotate: 15 * DEG,
  buttonRepeatRotate: 5 * DEG,
  buttonTilt: 5 * DEG,
  buttonRepeatTilt: 2 * DEG,
  rotateTau: 0.08,
  // 慣性：放開時取最後 inertiaSampleMs 內的平均速度，指數衰減（tau 0.13 s，約 400 ms 停下）；
  // 放開前停住超過 inertiaIdleMs 就不滑；取樣時間至少以 inertiaMinSpanMs 計（避免極短取樣算出暴衝速度），速度上限為每秒 inertiaMax 倍距離
  inertiaTau: 0.13,
  inertiaSampleMs: 90,
  inertiaIdleMs: 70,
  // 低幀率時 pointermove 間隔長：放開前停住的門檻改為「最近 inertiaGapN 次移動間隔的最大值 x inertiaIdleK」，下限 inertiaIdleMs、上限 inertiaIdleMaxMs；時間一律取輸入事件的時間戳
  inertiaGapN: 3,
  inertiaIdleK: 1.5,
  inertiaIdleMaxMs: 200,
  inertiaMinSpanMs: 40,
  // 按下後微動、停住超過 inertiaIdleMs 再甩時，起點樣本的時間取再動起來那一筆往前 inertiaLeadMs（約一個輸入事件間隔），位置是拖曳前的 target
  inertiaLeadMs: 16,
  // 事件時間戳比處理當下早超過這麼久視為異常，退回目前時間。主執行緒極忙（每幀超過 0.7 秒，事件處理延遲 1 秒以上）時真實事件也會這麼舊，
  // 設太小會讓所有樣本都退回同一個「現在」，跨度變 0 而暴衝
  stampMaxAgeMs: 4000,
  inertiaMax: 1.6,
  // 鍵盤：方向鍵平移約 12% 距離（以慣性滑行），Shift 加方向鍵旋轉與俯角每次 5°，+ - 每次縮放 20%
  keyPan: 0.12,
  keyRotate: 5 * DEG,
  keyZoom: 0.8,
  // 對焦高度跟隨島頂面的時間常數
  focusTau: 0.25,
  // 鏡頭距離小於全景的 45% 時顯示上一島、下一島按鈕與島內換區按鈕
  arrowsBelow: 0.45,
  // 飛到某區時整座島（外接框）要落在的 NDC 範圍：左右留給上下區按鈕，上方留給品牌卡，下方留給時段 HUD
  districtFit: { x: 0.74, top: 0.6, bottom: -0.56 },
  districtFitMobile: { x: 0.68, top: 0.56, bottom: -0.5 },
};

// 對話泡泡（角色、站點、載具）：與視窗邊緣至少 margin px；與固定介面（UI_PANELS）至少 gap px。
// 候選位置的代價 = 與介面的加權重疊面積（px²，一般介面乘 majorK，minor 選擇器的輔助浮動件乘 1）+ 水平位移 px x moveCost + 往下位移 px x downCost，取最小者：
// 水平位移（位移後錨點仍落在泡泡尾巴可指的範圍內，離泡泡左右緣至少 tailInset px）比往下位移便宜，所以先水平移開，水平移不開才往下移（最多 maxDown px，泡泡底緣不超出視窗）；
// 往下移會蓋住錨點，所以輔助浮動件的小面積重疊不值得往下移。往下移超過 tailMaxDy px 就隱藏尾巴（泡泡已蓋住錨點）
export const SPEECH = { margin: 8, gap: 6, tailInset: 16, maxDown: 180, tailMaxDy: 4, moveCost: 10, downCost: 100, majorK: 5, minor: ".here,.here-sub,.nav-arrow" };

// 島面裝飾（data/geo/decor.json）：建築牆面粉彩、屋頂同一暖珊瑚色系；遠景只畫 farKeep 比例的建築與樹
export const DECOR = {
  floorH: 0.15,
  brightness: 1.12,
  farKeep: 0.5,
  // 鏡頭距離超過 scaleFrom 後，裝飾物依距離等比放大，上限 scaleMax
  scaleFrom: 170,
  scaleMax: 2.2,
  propScale: 1,
  boatScale: 1.6,
  boatLift: 0.12,
  body: [0xfffaf0, 0xfff1e0, 0xffe4ea, 0xfff0c4, 0xdff3e6, 0xe2ecfb, 0xefe4fb, 0xffe3d2],
  roof: [0xf08a6a, 0xe7735c, 0xf6a07e, 0xd96a58],
  leaf: [0x7cc47a, 0x95d17f, 0x67b98a, 0xa6d98c],
  flower: [0xff9fb5, 0xffe08a, 0xffffff, 0xffb26b],
  hull: [0xff8a7a, 0x63c7b2],
  fixed: {
    door: 0xc98e6a, window: 0xcfe9f4, tank: 0xf3efe8, arcade: 0x9b8277, roofTop: 0xeee4d8, trunk: 0xa77a5a, palmTrunk: 0xc9a27a,
    coconut: 0x8a6248, lampPost: 0x6d5a50, bulb: 0xfff3d0, planter: 0xd9b08c, cabin: 0xfffaf3, hullWhite: 0xfffaf3,
    containers: [0xffd36e, 0x7fb2e5, 0xff9fb5, 0xa8e6cf, 0xffb26b, 0xd8c8f6],
  },
  glow: { color: 0xffc777, intensity: 2.6 },
};

export const RENDER = {
  maxDt: 0.08,
  pixelRatio: 1.75,
  pixelRatioMobile: 1.4,
  mobileQuery: "(max-width: 800px)",
  shadowMap: 2048,
  exposure: 0.75,
  // 動物、列車與浮動持續更新時的 render 上限（fps）
  animFps: 30,
  // 陰影貼圖不逐幀更新（autoUpdate 關閉）：陰影相機或太陽改變、距上次更新超過 shadowIntervalMs 才重畫（動物、列車、雲、浮動會動）
  shadowIntervalMs: 500,
  // 動態解析度：連續 render 的實測 fps 每 adaptWindowMs 結算一次；連續 adaptDownWindows 次低於 adaptLowFps 降一級（每級 adaptStep，下限 1），
  // 連續 adaptUpWindows 次高於 adaptHighFps 回升一級（上限為原本的 pixelRatio）；調整後 adaptCooldownMs 內不結算，
  // 降級後 adaptHoldMs 內不回升（遲滯，避免來回抖動）；每窗至少 adaptMinFrames 個連續 render 的幀才算數
  adaptWindowMs: 1500,
  adaptMinFrames: 20,
  adaptLowFps: 24,
  adaptHighFps: 50,
  adaptDownWindows: 2,
  adaptUpWindows: 4,
  adaptStep: 0.25,
  adaptCooldownMs: 3000,
  adaptHoldMs: 30000,
};

// 日夜 keyframes：[分鐘, skyTop, horizon, sunColor, sunI, hemiSky, hemiGround, hemiI, night, water]
export const DAY_KEYS = [
  [0, 0x1e2c58, 0x3f4f80, 0xb4c2ff, 1.15, 0x94a2d8, 0x64566a, 1.85, 1, 0x5a88b2],
  [300, 0x26365f, 0x4c5688, 0xb8c4ff, 1.0, 0x96a4da, 0x66586c, 1.85, 1, 0x5c8ab4],
  // 清晨偏冷：粉紫天、淡金陽光、藍紫天光與冷色海
  [360, 0x93a5e0, 0xf6cde0, 0xffe6b4, 2.0, 0xe2dcfa, 0x8a86aa, 1.3, 0.22, 0x98bce6],
  [450, 0xa9d1ea, 0xfbe6d3, 0xffe2c4, 2.4, 0xeaf2f6, 0x8a7a68, 1.25, 0, 0x9fcfd6],
  [720, 0x9fd0ec, 0xf4eee3, 0xfff1de, 2.9, 0xeef6fa, 0x8f8270, 1.35, 0, 0xa9d8db],
  [960, 0xa6cfe6, 0xf8e7d2, 0xffe3c0, 2.5, 0xf1efe8, 0x8a7a66, 1.25, 0, 0x9fcbd2],
  // 黃昏偏暖：橘紅陽光、玫瑰色天光與暖色海
  [1080, 0x7a78b4, 0xffaa80, 0xff7e4e, 1.9, 0xffc4a6, 0x9a6a5c, 1.2, 0.2, 0xc4aaa2],
  [1140, 0x5a5e9e, 0xd99aa6, 0xff9a7a, 1.3, 0xc0b2e0, 0x655868, 1.35, 0.75, 0x6a7cab],
  [1260, 0x22325f, 0x445488, 0xc0ccff, 1.2, 0x98a8dc, 0x685a6e, 1.9, 1, 0x5a88b2],
  [1440, 0x1e2c58, 0x3f4f80, 0xb4c2ff, 1.15, 0x94a2d8, 0x64566a, 1.85, 1, 0x5a88b2],
];

export const NOON_WATER = 0xa9d8db;

export const ENV = {
  skyRadius: 900,
  sunDistance: 320,
  sunQuantize: 10,
  fill: { color: 0xbfd6ff, intensity: 0.35 },
  fog: { nearK: 1.25, nearAdd: 60, farK: 2.3, farAdd: 300 },
  shadow: { minHalf: 25, maxHalf: 260, distK: 0.62, bias: -0.0006, normalBias: 0.06, radius: 3 },
  glow: { road: 0.35, station: 1.6 },
  darkThemeNight: 0.6,
};

export const TIMEZONE = "Asia/Taipei";

export const ENGINE_LABELS = {
  districtMinDist: 30,
  // 名牌兩層的切換距離：鏡頭距離這個值以上顯示島名（核心 6 座島），以下顯示各區區名；與內容項目層的 lod.far 相同，
  // 遠層（島名附全島項目數）與中、近層（區名附該區項目數）一起切換
  islandNear: 220,
  hysteresis: 8,
  // 同時顯示的文字標籤上限（全部種類合計），以及區名牌上限：依畫面大小（sqrt(寬 × 高) / districtPx）計算，夾在 min 至 max，
  // 中距離再乘 midK；區名牌依島在螢幕上的面積排序
  maxVisible: 15,
  districtPx: 96,
  districtMin: 5,
  districtMax: 10,
  midK: 0.6,
  // 手機窄螢幕（寬 mobileWidth 以下）的全景：11 座島名牌之外，區名牌最多 farCapMobile 個，依「面積 x (1 + 項目數 / countK)」排序
  mobileWidth: 600,
  farCapMobile: 3,
  // 觸控點擊區：名牌至少 hitMin px 高、左右各延伸 hitSide px，與相鄰名牌之間只延伸到間距的一半
  // 島名牌（一定顯示）離自己的島外框最多這麼遠（px，名牌矩形到島外框的距離；壓在島面上為 0）；推不開時先在島附近另找位置，再縮小字級
  islandReach: 22,
  // 量測名牌到島外框的距離時，島外框每條邊在螢幕上每 edgeStep px 取一點（量測精度；只取名牌附近的點，成本與鏡頭距離無關），推不開時的位置搜尋也以此為格距
  edgeStep: 6,
  // 島名牌層級的防閃爍與效能：排法在邊界情況會因為位置差 1 px 就換一組層級。新排法比真正的規則收緊 islandSlack px（離島外框的上限少這麼多、與別的名牌多留這麼多），
  // 每幀只沿用上一幀的層級（沿用時逐步放鬆到真正的規則，上限 islandReach 與名牌間距都不放寬），沿用不成才完整重排。
  // 找更省的排法（較少疊兩列、縮小）每隔 improveEvery ms 開一輪，分攤到多幀做，每幀最多花 improveBudget ms
  islandSlack: 2,
  improveEvery: 500,
  improveBudget: 4,
  // 完整重排時，第一輪花不到這麼多 ms 才在同一幀再用真正的規則重排一次
  fullLooseBelow: 5,
  // 區名牌被面板、按鈕或其他名牌擋住、上下也放不下時，最多往旁邊平移這麼遠（px）找空位
  districtShift: 64,
  hitMin: 44,
  hitSide: 8,
  // 觸控裝置（pointer: coarse 或寬 800 px 以下）：任兩個名牌的視覺矩形至少相隔這麼多 px，手指才不易點錯；桌機不套用
  touchGap: 12,
  countK: 40,
  priority: { always: 1000, district: 400, satellite: 380 },
  // 側欄、詳情卡、HUD 這類面板的動畫（transition）進行中，島名牌沿用動畫開始前量到的面板位置排版（不跟著每幀移動的面板重排），動畫結束才依最終位置重排。
  // 逾時保險：偵測到動畫起算超過 freezeMax ms 仍沒收到結束事件就解除（後備，避免事件遺失而一直凍結）
  freezeMax: 700,
};

// 手機 bottom sheet 三段高度（佔畫面高度比例）與拖曳放開時直接切一段的速度門檻（px / ms）
export const SHEET = { levels: [0.14, 0.52, 0.92], flingSpeed: 0.5 };

// 雨雲天空的灰色（env.js 使用；config.js 的天氣參數 grayColor 引用同一常數）
export const SKY_GRAY = 0xb9bcc4;
