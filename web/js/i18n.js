// 中英雙語（docs/STAGE3-SPEC.md 第六節）：預設中文，網址 ?lang=en 切換英文。
// 固定介面文字寫在 HTML 的 data-en（文字）、data-en-label（aria-label）、data-en-title（title）、data-en-ph（placeholder）；
// 程式產生的文字用 tr(中文, 英文)。景點名稱有 name_en 就用，沒有就顯示中文名。
import { CATEGORY_ZH } from "./config.js";
import { SITE } from "./site.js";
import { CITY } from "./city.js";

// 語言核心（LANG、EN、tr、applyStatic、langUrl）在 engine/lang.js，這裡轉出，既有 import 照常可用
import { EN, tr } from "./engine/lang.js";
export { LANG, EN, tr, applyStatic, langUrl } from "./engine/lang.js";

// 捷運與輕軌車站資訊的資料來源標示：即時（交通部 TDX 到站看板）或依時刻表（取不到即時資料、或不是「台北現在」模式時）
export const TRANSIT_TXT = {
  live: tr("即時到站資訊（交通部 TDX）", "Live arrivals (MOTC TDX)"),
  schedule: tr("依時刻表推算，非即時", "From the timetable, not live"),
  mixed: tr("即時到站資訊（交通部 TDX），部分路線依時刻表", "Live arrivals (MOTC TDX); some lines from the timetable"),
  next: tr("下一班", "next train"),
  scheduleTag: tr("（時刻表）", " (timetable)"),
  positions: tr("列車位置依官方班表推算", "Train positions follow the official timetable"),
};

// 天氣資料來源標示：中央氣象署觀測時間與測站
export const WEATHER_TXT = {
  cwa: tr("中央氣象署", "CWA"),
  obsAt: (t) => tr(`觀測 ${t}`, `Observed ${t}`),
  station: (n, nearby) => (nearby ? tr(`鄰近測站：${n}`, `Nearby station: ${n}`) : tr(`測站：${n}`, `Station: ${n}`)),
  note: tr("中央氣象署即時天氣；也可手動切換為示範天氣。", "Live weather from the Central Weather Administration; you can also switch to demo weather by hand."),
};

// 串門子（地圖上的小島與小卡片，visit-islands.js、visit-card.js）：對方網站的站名、城市與網址是對方提供的文字，不在這裡
export const VISIT_TXT = {
  tag: tr("串門子", "Visiting neighbors"),
  dialog: tr("串門子小島", "Neighbor island"),
  close: tr("關閉串門子卡片", "Close neighbor card"),
  notice: tr("這是另一個網站，不是本站資料", "This is another website, not part of this site's data"),
  depart: tr("出發串門子", "Set off to visit"),
  departLabel: (n) => tr(`出發串門子，前往${n}`, `Set off to visit ${n}`),
  departing: tr("出發中…", "On the way…"),
  byBoat: tr("坐船出發中…", "Setting sail…"),
  byPlane: tr("搭飛機出發中…", "Taking off…"),
  arrived: (n) => tr(`抵達 ${n}`, `Arrived at ${n}`),
  enter: (n) => tr(`進入 ${n} 的網站`, `Go to the ${n} site`),
  enterLabel: (n) => tr(`進入 ${n} 的網站（在新分頁開啟）`, `Go to the ${n} site (opens in a new tab)`),
  opensNew: tr("會在新分頁開啟對方網站。", "Opens their site in a new tab."),
  islandLabel: (n) => tr(`串門子小島：${n}`, `Neighbor island: ${n}`),
  islandTitle: (n) => tr(`串門子：${n}`, `Visit ${n}`),
  nav: tr("串門子小島", "Neighbor islands"),
};

export const CATEGORY_EN = {
  landmark: "Landmark", museum: "Museum", art: "Arts park", park: "Park", temple: "Temple", historic: "Historic site",
  beach: "Beach", viewpoint: "Viewpoint", market: "Market", nightmarket: "Night market", shopping: "Shopping", nature: "Nature",
  breakfast: "Breakfast", snack: "Snacks", noodle: "Noodles", rice: "Rice dishes", seafood: "Seafood", hotpot: "Hot pot",
  dessert: "Desserts", ice: "Shaved ice", cafe: "Cafe", drink: "Drinks", bakery: "Bakery", restaurant: "Restaurant",
};
// 城市包另有的類別名 [中文, 英文]（港口與機場的 transport）。CATEGORY_ZH（config.js，後台的下拉選單會逐鍵列出）與 CATEGORY_EN 的鍵與值都不動，catName 在它們都沒有時才查這張表
const CATEGORY_MORE = { transport: ["交通", "Transport"] };
export const FOOD_CATS = ["breakfast", "snack", "noodle", "rice", "seafood", "hotpot", "dessert", "ice", "cafe", "drink", "bakery", "restaurant"];
export const SPOT_CATS = ["landmark", "museum", "art", "park", "temple", "historic", "beach", "viewpoint", "market", "nightmarket", "shopping", "nature"];

const SLOT = {
  breakfast: ["早餐", "Breakfast"],
  lunch: ["午餐", "Lunch"],
  afternoon: ["下午茶", "Afternoon tea"],
  dinner: ["晚餐", "Dinner"],
  night: ["宵夜", "Late night"],
};
export const SLOT_IDS = Object.keys(SLOT);

// 區名英文一律讀 CITY.names_en.districts（城市包設定；基準城市採市政府英文網站的官方拼法，題庫與景點英文資料都用同一套）

export const catName = (c) => (EN ? CATEGORY_EN[c] : CATEGORY_ZH[c]) ?? CATEGORY_MORE[c]?.[EN ? 1 : 0] ?? c;
export const slotName = (s) => (SLOT[s] ? SLOT[s][EN ? 1 : 0] : s);
export const kindName = (k) => (k === "food" ? tr("美食", "Food") : tr("景點", "Sights"));
// 核心島的英文名取自 scene.json islands[].en（data/geo/groups.json），載入場景時登記
const ISLAND_EN = {};
export function registerIslands(list) {
  for (const i of list) if (i.en) ISLAND_EN[i.name] = i.en;
}
// 區名與島名：英文版區名顯示短名（Sanmin），完整名加「District」；島名直接用英文全名（Harbor Old Town Isle）
export const districtName = (n, full = false) => (EN ? (CITY.names_en.districts[n] ? CITY.names_en.districts[n] + (full ? CITY.admin.district_suffix_en : "") : ISLAND_EN[n] ?? n) : n);
// 簡介：英文模式用 summary_en（F7），沒有就退回中文
export const summaryOf = (d) => (EN ? d?.summary_en || d?.summary : d?.summary);
export const poiName = (p, d) => (EN ? d?.name_en || p.name_en || p.name : p.name);

// 營業狀態文字（N4）：st 為 hours-core.js openStatus 的回傳；回傳 { cls, label, detail }
const WD_ZH = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"];
const WD_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// 星期名稱（0 = 週一 … 6 = 週日），模擬星期選單與時鐘標籤用
export const weekdayName = (d) => (EN ? WD_EN : WD_ZH)[d] ?? "";
export function openText(st) {
  switch (st?.state) {
    case "always":
      return { cls: "always", label: tr("全天開放", "Open 24 hours"), detail: "" };
    case "open":
    case "closing": {
      const label = st.state === "closing" ? tr("即將打烊", "Closing soon") : tr("營業中", "Open now");
      if (!st.closeAt) return { cls: st.state, label, detail: "" };
      const nextDay = st.closeDay >= 1;
      return { cls: st.state, label, detail: nextDay ? tr(`隔日 ${st.closeAt} 打烊`, `closes ${st.closeAt} next day`) : tr(`${st.closeAt} 打烊`, `closes ${st.closeAt}`) };
    }
    case "closed": {
      const n = st.next;
      if (!n) return { cls: "closed", label: tr("休息中", "Closed"), detail: tr("本週沒有營業時段", "No opening hours this week") };
      const when = n.day === 0 ? tr("今天", "today") : n.day === 1 ? tr("明天", "tomorrow") : (EN ? WD_EN : WD_ZH)[n.weekday];
      return { cls: "closed", label: tr("休息中", "Closed"), detail: EN ? `opens ${when} ${n.time}` : `${when} ${n.time} 開` };
    }
    default:
      // F44：partial 有時段但含不確定處，與 SEO 頁同用「部分時間待確認」
      if (st?.reason === "partial") return { cls: "unconfirmed", label: tr("部分時間待確認", "Some hours unconfirmed"), detail: "" };
      return { cls: "unconfirmed", label: tr("營業時間未確認", "Hours unconfirmed"), detail: "" };
  }
}

// 集章單位：數量與單位字（city.config.json 的 stamps.districts、stamps.unit；未設時為 order.districts 與「區」「district」）
const NDIST = (CITY.stamps?.districts ?? CITY.order.districts).length;
const UNIT = CITY.stamps?.unit ?? { zh: "區", en: "district" };
const UNIT_A = /^[aeiou]/i.test(UNIT.en) ? "an" : "a";
// N5 闖關集章的介面文字：[中文, 英文]；含 {n} 等佔位符的用 stText(key, {n: 3}) 帶入
const STAMP_TEXT = {
  btn: ["集章", "Stamps"],
  btnLabel: [`打開集章冊：到場打卡集章、主題路線與 ${NDIST} ${UNIT.zh}知識章`, `Open the stamp book: on-site check-in stamps, routes and ${NDIST} ${UNIT.en} quiz stamps`],
  title: [`${SITE.city.zh}集章冊`, `${SITE.city.en} stamp book`],
  count: ["已集 {n} / {total} 章", "{n} of {total} stamps"],
  hint: [`選一${UNIT.zh}答題，答對就蓋章。`, `Pick ${UNIT_A} ${UNIT.en} and answer a question to earn its stamp.`],
  close: ["關閉", "Close"],
  cellGot: ["{name}：已蓋章，點選可重溫題目", "{name}: stamped. Open to review the question."],
  cellNone: ["{name}：未蓋章，點選挑戰", "{name}: not stamped yet. Open to take the challenge."],
  clear: ["清除紀錄", "Clear progress"],
  clearAsk: ["確定要清除全部集章紀錄嗎？清除後無法復原。", "Clear all stamps? This cannot be undone."],
  clearYes: ["確定清除", "Yes, clear"],
  clearNo: ["取消", "Cancel"],
  cleared: ["已清除集章紀錄", "Stamps cleared"],
  noSave: ["這個瀏覽器無法儲存紀錄，集章只在這次瀏覽有效。", "This browser cannot save progress, so stamps only last for this visit."],
  back: ["回集章冊", "Back to stamp book"],
  challenge: ["{name}集章挑戰", "{name} stamp challenge"],
  question: ["題目", "Question"],
  right: ["答對了，蓋章！", "Correct! Stamp earned."],
  wrong: ["答錯了，換一題再試。", "Not quite. Try another question."],
  another: ["換一題", "Another question"],
  got: ["已蓋章", "Stamped"],
  replay: ["再抽一題", "Draw another question"],
  explain: ["解說", "Explanation"],
  sources: ["查證來源", "Sources"],
  showPoi: ["在地圖看看", "Show on map"],
  loading: ["題庫載入中…", "Loading questions…"],
  loadFail: ["題庫無法載入，請重新整理頁面。", "Questions could not be loaded. Please reload the page."],
  cardBtn: ["答題集章", "Quiz stamp"],
  cardBtnLabel: ["挑戰{name}集章", "Take the {name} stamp challenge"],
  hereBtn: ["答題集章", "Quiz"],
  hereBtnLabel: ["挑戰{name}集章", "Take the {name} stamp challenge"],
  certBtn: ["下載證書", "Download certificate"],
  certBtnLabel: ["下載集章證書（PNG 圖片）", "Download the stamp certificate as a PNG image"],
  certNick: ["暱稱（選填）", "Nickname (optional)"],
  certNickHint: ["暱稱只會畫在證書上，不會上傳或儲存。", "The nickname is only drawn on the certificate. It is never uploaded or saved."],
  certNeed: ["集到至少 1 章就能下載證書。", "Collect at least one stamp to download a certificate."],
  certDone: ["證書已產生，請查看下載項目", "Certificate created. Check your downloads."],
  certFail: ["這個瀏覽器無法產生證書圖片", "This browser could not create the certificate image."],
  certTitle: [`${SITE.city.zh}集章證書`, `${SITE.city.en} Stamp Certificate`],
  certTitleFull: [`全${UNIT.zh}制霸`, `All ${NDIST} ${UNIT.en}s conquered`],
  certName: ["{name} 的集章證書", "{name}'s stamp certificate"],
  certProgress: ["已集 {n} / {total} 章", "{n} / {total} stamps collected"],
  certDate: ["日期：{date}", "Date: {date}"],
  certSite: [SITE.name.zh, SITE.name.enCert],
};
// 模擬星期選單的文字
export const DAY_TEXT = {
  label: ["星期", "Day"],
  aria: ["模擬星期：用來預覽週末或公休日的營業狀態", "Simulated weekday: preview opening hours on weekends or closed days"],
  today: ["（今天）", " (today)"],
  sim: ["模擬", "simulated"],
};
export function stText(key, vars = {}) {
  const s = STAMP_TEXT[key]?.[EN ? 1 : 0] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}
// 到場集章（設計稿 doc/design-stamps-v2-20261030.md）的介面文字：[中文, 英文]；用法同 stText，用 vText(key, {n: 3}) 帶入
const VISIT_TEXT = {
  btn: ["我到了，蓋章", "I'm here, stamp it"],
  btnLabel: ["我到了，蓋章：用目前位置確認你在{name}附近", "I'm here, stamp it: use your current location to confirm you are near {name}"],
  btnAgain: ["補蓋時段章", "Re-stamp for time slot"],
  btnAgainLabel: ["補蓋時段章：在推薦時段內再蓋一次，補上時段標記", "Re-stamp: stamp again within the recommended time slot to add the time-slot mark"],
  locating: ["正在取得位置…", "Getting your location…"],
  visitedOn: ["已到訪 {date}", "Visited {date}"],
  slotMark: ["在「{slot}」時段蓋章", "Stamped during {slot}"],
  slotHint: ["推薦時段：{slots}。在推薦時段內蓋章會多一個時段標記。", "Recommended time: {slots}. Stamping within it adds a time-slot mark."],
  ok: ["蓋章成功！你距離這裡約 {dist}。", "Stamped! You are about {dist} away."],
  okSlot: ["蓋章成功，並取得「{slot}」時段標記！", "Stamped, with the \"{slot}\" time-slot mark!"],
  upgraded: ["已補上「{slot}」時段標記。", "Added the \"{slot}\" time-slot mark."],
  far: ["你距離這裡約 {dist}，再靠近一點（需在 {r} 公尺內）。", "You are about {dist} away. Get a little closer (within {r} m)."],
  seeMap: ["在地圖上看位置", "See it on the map"],
  accuracy: ["定位不夠準，請到室外或開啟精確位置後再試。", "Your location is not accurate enough. Go outdoors or turn on precise location, then try again."],
  denied: [
    "無法取得位置：瀏覽器已封鎖本網站的定位權限。請點網址列左側的網站設定圖示，把「位置」改成允許；手機請到系統設定的瀏覽器頁面開啟位置權限，然後重新整理頁面再試。其他功能不受影響。",
    "Location unavailable: your browser is blocking location access for this site. Tap the site settings icon next to the address bar and set Location to Allow; on a phone, also turn on location access for your browser in system settings. Then reload the page and try again. Everything else still works.",
  ],
  timeout: ["等了 15 秒還沒有取得位置，請到收訊較好的地方再試一次。", "Could not get your location within 15 seconds. Try again somewhere with a better signal."],
  unavailable: ["目前無法取得位置，請確認裝置的定位服務已開啟後再試。", "Your location is not available right now. Make sure location services are turned on, then try again."],
  unsupported: ["這個瀏覽器不支援定位，無法到場蓋章。仍可使用答題集章。", "This browser does not support location, so on-site stamping is unavailable. Quiz stamps still work."],
  insecure: [`定位只能在 https 加密連線下使用，目前的連線不支援，請改用 ${SITE.url.replace(/\/$/, "")} 開啟。`, `Location only works over an encrypted https connection, which this page is not using. Please open ${SITE.url.replace(/\/$/, "")} instead.`],
  invalid: ["取得的位置資料異常，請再試一次。", "The location data looked wrong. Please try again."],
  nodata: ["這個地點缺少座標資料，暫時無法到場蓋章。", "This place has no coordinates yet, so on-site stamping is unavailable."],
  noSave: ["這個瀏覽器無法儲存紀錄，到場章只在這次瀏覽有效。", "This browser cannot save progress, so on-site stamps only last for this visit."],
  inRoutes: ["所屬路線", "Part of routes"],
  routeChip: ["{name} {done}/{total}", "{name} {done}/{total}"],
  routeDoneToast: ["「{name}」路線集滿了！", "Route complete: {name}!"],
  // 集章冊
  tabs: ["集章分類", "Stamp categories"],
  tabRoutes: ["路線", "Routes"],
  tabFoot: ["我的足跡", "My footprints"],
  tabQuiz: ["知識章", "Quiz stamps"],
  routesHint: ["到路線上的景點與店家，按「我到了，蓋章」，集滿整條路線。", "Visit the places on a route and press \"I'm here, stamp it\" to complete it."],
  routesCount: ["已完成 {n} / {total} 條路線", "{n} of {total} routes completed"],
  routeItem: ["{name}：已到訪 {done} / {total} 處", "{name}: {done} of {total} places visited"],
  stops: ["{done} / {total} 處", "{done} / {total} places"],
  routeDone: ["已完成 {date}", "Completed {date}"],
  routeDoneExtra: ["已完成 {date}（新增 {n} 站）", "Completed {date} ({n} new stops added)"],
  routeNext: ["下一站：{name}", "Next stop: {name}"],
  routeBack: ["全部路線", "All routes"],
  stopVisited: ["已蓋章 {date}", "Stamped {date}"],
  stopNone: ["尚未到訪", "Not visited yet"],
  showMap: ["在地圖上看", "Show on map"],
  dayHead: ["一日行程", "Day plans"],
  themeHead: ["主題路線", "Themed routes"],
  weekdaysLine: ["建議出遊日：{days}", "Suggested days: {days}"],
  notesHead: ["注意事項", "Notes"],
  stopTime: ["建議 {time}，停留 {min} 分鐘", "Suggested {time}, stay {min} min"],
  legText: ["從上一站：{mode}約 {min} 分鐘（估計）", "From the previous stop: {mode}, about {min} min (estimate)"],
  routeNoData: ["路線資料無法載入，請重新整理頁面。", "Route data could not be loaded. Please reload the page."],
  footEmpty: ["還沒有足跡。到任何一家店或景點，打開它的介紹卡，按「我到了，蓋章」。", "No footprints yet. Visit any place, open its details card and press \"I'm here, stamp it\"."],
  footCount: ["已留下 {n} 處足跡", "{n} places visited"],
  footNoSeed: ["景點資料尚未載入，請稍候或重新整理頁面。", "Place data has not loaded yet. Please wait or reload the page."],
  footHint: ["蓋過章的景點與店家，最近的在最上面。", "Places you have stamped, newest first."],
  progress: ["集章進度 {done} / {total}", "Stamp progress {done} / {total}"],
  chip: ["已蓋 {done}/{total}", "Stamped {done}/{total}"],
  chipDone: ["已集滿", "Complete"],
  progressHint: ["到每一站按「我到了，蓋章」，也可以在集章冊的「路線」分頁查看。", "Press \"I'm here, stamp it\" at each stop. You can also check the Routes tab of the stamp book."],
  privacy: ["位置只在你的裝置上計算距離，不會儲存或上傳。", "Your location is only used on your device to measure distance. It is never saved or uploaded."],
  // 路線證書（route-cert.js）
  rcBtn: ["領取證書", "Get certificate"],
  rcBtnLabel: ["領取這條路線的證書（可預覽、下載或分享圖片）", "Get this route's certificate (preview, download or share the image)"],
  rcSee: ["看證書", "View certificate"],
  rcSeeLabel: ["查看「{name}」路線證書", "View the certificate for \"{name}\""],
  rcTitle: [`${SITE.city.zh}路線證書`, `${SITE.city.en} Route Certificate`],
  rcBy: ["{name} 完成了這條路線", "Awarded to {name}"],
  rcDate: ["完成日期 {date}", "Completed {date}"],
  rcHeading: ["路線證書：{name}", "Route certificate: {name}"],
  rcShareTitle: [`${SITE.city.zh}路線證書：{name}`, `${SITE.city.en} Route Certificate: {name}`],
  rcPreviewAlt: ["「{name}」路線證書預覽：完成於 {date}，共 {n} 站的章", "Preview of the \"{name}\" route certificate: completed {date}, with {n} stop stamps"],
  rcNick: ["暱稱（選填）", "Nickname (optional)"],
  rcNickHint: ["暱稱只會畫在證書上，不會上傳或儲存。", "The nickname is only drawn on the certificate. It is never uploaded or saved."],
  rcDownload: ["下載證書", "Download certificate"],
  rcDownloadLabel: ["下載路線證書（PNG 圖片）", "Download the route certificate as a PNG image"],
  rcShare: ["分享", "Share"],
  rcShareLabel: ["用系統分享面板分享路線證書圖片", "Share the route certificate image with the system share sheet"],
  rcDrawing: ["正在產生證書…", "Creating the certificate…"],
  rcShareText: [`我在${SITE.name.zh}集滿了「{name}」路線！{url}`, `I completed the "{name}" route on the ${SITE.name.en}! {url}`],
  rcShareFail: ["無法開啟分享，請改用下載。", "Could not open sharing. Please use download instead."],
  rcBack: ["回到路線", "Back to route"],
  rcNoStamps: ["這條路線還沒有蓋任何章，無法產生證書。", "This route has no stamps yet, so no certificate can be created."],
  certBrand: [SITE.name.zh, SITE.name.enCert],
};
export function vText(key, vars = {}) {
  const s = VISIT_TEXT[key]?.[EN ? 1 : 0] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}
// 章上的區名：中文去掉「區」，英文用短名
export const stampLabel = (n) => (EN ? districtName(n) : n.replace(/區$/, ""));
