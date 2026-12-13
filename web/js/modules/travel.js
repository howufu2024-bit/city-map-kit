// 旅遊包：景點與美食、動物與列車、側欄、詳情卡、集章、登入等全部站台內容。
// 原 main.js 的旅遊行段原樣搬入（閉包關係不變），引擎經由 engine/registry.js 的掛鉤呼叫。
// 與引擎共用的狀態經 ctx 取得；逐幀與時段掛鉤在 onSceneReady 內以 ctx.addRuntime 登錄。
import * as THREE from "three";
import { CAMERA, RENDER, ENV, WIDTH_SCALE, TERRAIN, FLOAT, POI, NIGHT_PRESET, DAY_PRESET, SEED_FILE, POI_EN_FILE, HOURS_FILE, HOURS, CARD, PANEL, ROUTES_FILE, ITINERARIES_FILE, STAMP_ROUTES_FILE, ROUTE, WEATHER, LABELS, RAIL, UI_PANELS, AUTH, DISTRICT_ORDER, STAMP_DISTRICTS, ISLAND_ORDER } from "../config.js";
import { CITY } from "../city.js";
import { railWidthScale } from "../engine/geo.js";
import { buildRail } from "../rail.js";
import { taipeiMinutes, formatMinutes, nightAt } from "../engine/env.js";
import { buildPoi } from "../poi.js";
import { createCard } from "../card.js";
import { createUI, createWeatherCard } from "../ui.js";
import { buildAnimals } from "../animals.js";
import { buildTrains } from "../trains.js";
import { buildVessels } from "../vessels.js";
import { airportLayouts, clearKeepout } from "../vessel-data.js";
import { noRail, noTrains, noVessels, noStamps } from "../stubs.js";
import { createSpeech } from "../engine/speech.js";
import { tr, EN, districtName, poiName, registerIslands, WEATHER_TXT } from "../i18n.js";
import { slotAt, slotsOf, haystack } from "../filter.js";
import { openStatus, taipeiWeekday } from "../hours-core.js";
import { yieldsToPoi } from "../transit-core.js";
import { createFavs, toast } from "../store.js";
import { createThumbs } from "../thumb.js";
import { createPanel } from "../panel.js";
import { createDraw } from "../draw.js";
import { createHelp } from "../help.js";
import { createStamps } from "../stamps.js";
import { createVisits } from "../visits.js";
import { createVisitBlock } from "../visits-ui.js";
import { createAuth } from "../auth.js";
import { createAuthUi } from "../auth-ui.js";
import { parseTripParam, tripToRoute } from "../auth-core.js";
import { createSheet, isMobile } from "../engine/sheet.js";
import { createRoutes } from "../routes.js";
import { routeStops } from "../route-core.js";
import { itineraryToRoute, stopAliases } from "../itinerary-core.js";
import { createWeather } from "../weather.js";
import { createWeatherSource, obsClock } from "../weather-source.js";
import { stationEn as wxStationEn } from "../weather-station-en.js";
import { registerModule } from "../engine/registry.js";
import { toPoiScene } from "./travel-items.js";


// 跨掛鉤共用的模組層狀態（onCamera 建立的集章與到場集章會在 onSceneReady 之後才用到 seed 與 poi）
let seedP = null;
let poiEnP = null;
let hoursP = null;
let routesP = null;
let itinP = null;
let stampRoutesP = null;
let visits = null;
let stamps = null;
let seed = null;
let poi = null;
let rail = null;
let visit = null;
let visitNight = 0;
// 數字路推薦路線的 id（routes.json）；features.theme_roads 關閉時略過
const THEME_ROAD_ROUTE = "number-roads";

registerModule({
  id: "travel",
  placeOrder: { districts: DISTRICT_ORDER, islands: ISLAND_ORDER },
  messages: { world: tr("正在鋪道路與捷運…", "Laying roads and metro…"), decor: tr("正在蓋小房子與種樹…", "Building houses and planting trees…") },
  labelOptions: {
    nameOf: (text, full) => districtName(text, full),
    lineColor: (l) => RAIL.colors[l] ?? 0xffffff,
    countText: (text, n) => tr(`${text}，${n} 個景點與美食`, `${districtName(text, true)}, ${n} places`),
    shortName: (text) => LABELS.islandShortEn?.[text],
    priority: LABELS.priority,
    panels: UI_PANELS,
    // 城市設定 labels.poi_offsets（布林，缺省 false）：景點名牌被擋時改試正上方、正下方
    altOffsets: CITY.labels?.poi_offsets === true,
  },

  // 序 2：同步送出旅遊資料的檔案請求（不得 await）
  preload() {
  seedP = fetch(SEED_FILE)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  poiEnP = EN
    ? fetch(POI_EN_FILE)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);
  // 營業時間（N4）：失敗時全部顯示「營業時間未確認」，「現在營業中」篩選不會隱藏任何景點
  hoursP = fetch(HOURS_FILE)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  // 推薦路線：失敗時「路線」分頁顯示提示，其餘功能照常
  // features.routes、itineraries、stamp_routes 為 false 的城市不 fetch 對應檔
  routesP = CITY.features?.routes
    ? fetch(ROUTES_FILE)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);
  // 一日行程（N3）：失敗時只是沒有「一日行程」區塊
  itinP = CITY.features?.itineraries
    ? fetch(ITINERARIES_FILE)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);
  // 集章主題路線（S4）：失敗時集章冊只有一日行程路線
  stampRoutesP = CITY.features?.stamp_routes
    ? fetch(STAMP_ROUTES_FILE)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);
  },

  // 序 4：還原 poi-scene 結構、登錄島名與區名，回報山區小丘要避開的景點
  onWorldStart(ctx) {
    const { data } = ctx;
    data.poi = toPoiScene(data.items); // 旅遊包沿用 poi-scene.json 的舊結構（見 modules/travel-items.js）
    registerIslands(data.scene.islands);
  // 山區小丘不蓋住景點：景點佔地半徑（有 footprint 取一半，其餘取一般模型的半寬）外加 0.3
  const hillAvoid = data.poi.pois.map((p) => ({ isl: p.isl, x: p.wx, z: p.wz, r: (p.footprint ?? POI.modelSize * 1.2) / 2 + 0.3 }));
    return { avoid: hillAvoid };
  },

  // 序 6：捷運與輕軌軌道；機場禁區交給引擎擺裝飾時避開
  onWorld(ctx) {
    const scene0 = ctx.data.scene;
    // features 關閉的選配模組改用 stubs.js 的空物件（全部開啟時走原本程式路徑）
    rail = CITY.features?.transit ? buildRail(ctx.scene, scene0) : noRail();
    ctx.addRuntime({
      onTime: (min, k) => rail.setNight(k.night, ENV.glow),
      onBeforeRender: (dist) => {
        railWidthScale.value = Math.min(WIDTH_SCALE.railMax, Math.max(1, dist / WIDTH_SCALE.railRefDist));
        rail.setScale(railWidthScale.value);
        rail.setDistance(dist);
      },
    });
    // 機場清空範圍：引擎的裝飾建置只收一個範圍，第一座機場的範圍交給引擎，其餘機場的範圍直接從裝飾資料清掉（單座機場時與改前相同）
    const boxes = CITY.features?.vessels ? airportLayouts(scene0).map((l) => l.keepout) : [];
    if (boxes.length > 1) ctx.data.decor = clearKeepout(ctx.data.decor, boxes.slice(1));
    return { labels: rail.labels, keepout: boxes.length ? boxes[0] : [] };
  },

  // 序 10：集章與到場集章（導覽的集章鈕在引擎建導覽時掛上）
  async onCamera(ctx) {
  // 到場集章：路線來自一日行程（itinP 在開機時就已送出，這裡通常早已載入完成）；景點完整資料（座標、時段）取自稍後才建立的 seed
  const itinForVisits = await itinP;
  const stampRoutesData = await stampRoutesP;
  visits = createVisits({ getSeed: () => seed, getItineraries: () => itinForVisits?.itineraries, getStampRoutes: () => stampRoutesData?.routes });
  // features.stamps 為 false：不建集章冊（空物件），導覽的「集章」鈕與詳情卡的集章鈕都不掛；quiz 關閉時沒有知識章，兩處同樣不掛
  stamps = CITY.features?.stamps ? createStamps({ onShowPoi: (id) => poi.selectById(id), visits, getSeed: () => seed }) : noStamps();
    return { guide: CITY.features?.stamps && CITY.features?.quiz ? { onStamp: (name) => stamps.show(name) } : {} };
  },

  // 序 12 至 23：景點層、動物、列車、路線、天氣、側欄、詳情卡、抽籤、快捷鍵、使用者行程
  async onSceneReady(ctx) {
    const { scene, camera, renderer, labels, float, nav, places, terrain, env, stage, data, markDirty, nextFrame, setLoading } = ctx;
    const scene0 = data.scene;
    const params = ctx.params;
    const STILL = ctx.still;
    const GROUND_Y = ctx.groundY;
    const guide = ctx.guide;
    // 逐幀與時段掛鉤（以下為函式宣告，會提升到這裡；引擎依登錄順序呼叫）
    ctx.addRuntime({ onTime, onFrameStart, onFloatSettled, onTick, onTickAlways, onBeforeRender, onCameraReady, onAfterRender, onReady });
    // 景點的飛行（給 target、鏡頭位置與所屬區）：保留目前方位角，距離取兩點距離，俯角依距離自動
    function cardOffset(target, dist) {
      if (isMobile() || !card.open) return target;
      const w = stage.clientWidth || window.innerWidth;
      const left = CARD.gap + CARD.width;
      // 右側有展開的側欄或抽籤卡時，可視區扣掉右側欄位寬
      const right = w - ((panel && panel.open) || (draw && draw.open) ? PANEL.width + CARD.gap * 2 : 0);
      const ndcX = (left + right) / w - 1;
      const half = dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
      const az = nav.state.az;
      return target.clone().add(new THREE.Vector3(Math.cos(az), 0, -Math.sin(az)).multiplyScalar(-ndcX * half));
    }
    function flyTo(toT, toP, district) {
      const dist = toT.distanceTo(toP);
      nav.flyTo({ target: cardOffset(toT, dist), dist });
      // 目前所在區直接設為景點所屬區（手機版的 target 可能偏到水道上）
      const d = district && places.byName.get(district);
      if (d) guide.setCurrent(d);
      markDirty();
    }
    const flyHome = () => {
      nav.flyTo({ target: ctx.home().target, dist: ctx.home().dist, az: ctx.homeAz });
      markDirty();
    };
    // ── 景點：類別模型、地標、分層顯示與點選；?stress=N 疊加 N 筆壓力測試假點 ──
    setLoading(tr("正在擺上景點與美食…", "Placing food and sights…"));
    await nextFrame();
    const seedList = await seedP;
    seed = Array.isArray(seedList) ? new Map(seedList.map((d) => [d.id, d])) : null;
    // F7：英文模式把 poi-en.json 併入 seed（name_en、summary_en），並讓地圖名牌與路線用同一份英文名
    const poiEn = (await poiEnP)?.items;
    if (poiEn) {
      if (seed) for (const [id, d] of seed) if (poiEn[id]) Object.assign(d, { name_en: poiEn[id].name_en, summary_en: poiEn[id].summary_en, highlights_en: poiEn[id].highlights_en });
      for (const p of data.poi.pois) if (poiEn[p.id]) p.name_en = poiEn[p.id].name_en;
    }
    // 營業狀態：依目前時間（即時或模擬，與 HUD 時鐘同一個 min）每分鐘重算一次；快取在 openCache，時間變了才清掉
    const hoursItems = (await hoursP)?.items ?? {};
    const openCache = new Map();
    let openKey = "";
    let openDay = taipeiWeekday();
    let openMin = 0;
    const getOpen = (id) => {
      let st = openCache.get(id);
      if (!st) openCache.set(id, (st = openStatus(hoursItems[id], openDay, openMin, HOURS.soonMin)));
      return st;
    };
    // 回傳營業狀態是否因時間改變而失效（星期取 taipeiWeekday()：有模擬星期時用模擬星期，否則為台北今天）
    function setOpenTime(min) {
      const day = taipeiWeekday();
      const key = `${day}:${min}`;
      if (key === openKey) return false;
      openKey = key;
      openDay = day;
      openMin = min;
      openCache.clear();
      return true;
    }
    const favs = createFavs();
    // 登入與使用者功能（N1）：背景呼叫 /api/me，後端沒有啟用（503）或連不上時所有登入介面都不顯示；不阻塞地圖
    const auth = createAuth({ stamps, favs, valid: new Set(STAMP_DISTRICTS), visits });
    const poiLookup = new Map(data.poi.pois.map((p) => [p.id, p]));
    const authUi = createAuthUi({ auth, favs, getPoi: (id) => poiLookup.get(id), onShowPoi: (id) => poi.selectById(id), onPreview: (t, owner) => showUserTrip(t, owner) });
    const thumbs = createThumbs(renderer);
    const stationEn = new Map(scene0.stations.map((st) => [st.ref, st.en]));
    let panel = null;
    let draw = null;
    const card = createCard({
      onClose: () => poi.select(-1),
      getSeed: () => seed,
      onStamp: CITY.features?.stamps && CITY.features?.quiz ? (name) => stamps.show(name) : null,
      visitBlock: createVisitBlock({ visits, onLocate: (id) => poi.selectById(id), onOpenRoute: (id) => stamps.openRoute(id), onOpenCert: (id) => stamps.openRouteCert(id) }),
      onFavToggle: (id, on) => auth.onFavToggle(id, on),
      tripAdd: authUi.tripAdd,
      getOpen,
      favs,
      thumbs,
      // scene.json 的 stations 沒有英文名的站（基準城市為岡山車站 Gangshan、橋頭火車站 Ciaotou 等，後者為捷運官方英文站名），補在 CITY.transit.station_en_fallback
      stationEn: (ref) => stationEn.get(ref) || CITY.transit?.station_en_fallback?.[ref],
      onStation: (name) => flyToStation(name),
      shareUrl: (id) => `${location.origin}${location.pathname}?poi=${encodeURIComponent(id)}${EN ? "&lang=en" : ""}`,
    });
    poi = buildPoi({
      scene,
      data: data.poi,
      scene0,
      float,
      labels,
      camera,
      canvas: renderer.domElement,
      card,
      mobile: matchMedia(RENDER.mobileQuery).matches,
      onFly: flyTo,
      onPickOther: (x, y, quiet) => pickOther(x, y, quiet),
      markDirty,
      stress: Math.max(0, Math.floor(Number(params.get("stress")) || 0)),
    });
    labels.float(float.Y);

    // ── 動物（島主、旅客、渡輪）與捷運輕軌列車；點島主、列車、車站出現對話泡泡 ──
    setLoading(tr("正在請動物們上島、列車進站…", "Inviting animals and trains…"));
    await nextFrame();
    const animals = buildAnimals({ scene, data, float, hills: terrain.hills, camera, rails: CITY.features?.transit ? scene0.rail : [] });
    const trains = CITY.features?.transit ? buildTrains({ scene, data, float }) : noTrains();
    const vessels = CITY.features?.vessels ? buildVessels({ scene, data: scene0, float, decor: ctx.data.decor }) : noVessels();
    const speech = createSpeech(scene, { panels: UI_PANELS });
    // ── 推薦路線（預設隱藏）與天氣效果 ──
    const routeData = await routesP;
    const itinData = await itinP;
    // features.theme_roads 為 false 的城市不顯示數字路推薦路線
    const baseRoutes = Array.isArray(routeData?.routes) ? routeData.routes.filter((r) => CITY.features?.theme_roads || r.id !== THEME_ROAD_ROUTE) : [];
    const dayRoutes = Array.isArray(itinData?.itineraries) ? itinData.itineraries.map(itineraryToRoute) : [];
    const routeList = baseRoutes.length || dayRoutes.length ? [...baseRoutes, ...dayRoutes] : null;
    const poiById = poiLookup;
    const routes = routeList ? createRoutes({ scene, routes: routeList, walknet: data.walknet, bridges: scene0.bridges, pois: poiById, onPick: (id) => poi.selectById(id) }) : null;
    const weather = createWeather({ scene, groundY: GROUND_Y });
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let talk = null;
    let talkAt = 0;
    function openTalk(info) {
      talk?.onClose?.();
      talk = info;
      talk.onOpen?.();
      talkAt = performance.now();
      speech.show(info.content(), info.anchor, info.key);
      markDirty();
    }
    const isDrawTalk = () => !!talk && String(talk.key).startsWith("draw:");
    function closeTalk() {
      if (!talk) return;
      talk.onClose?.();
      talk = null;
      speech.hide();
      markDirty();
    }
    // 景點點選之前先看是否點到島主、列車或車站；都沒有時關掉對話泡泡，交回景點點選（quiet：沒點到時不關泡泡，名牌延伸區的點擊用）
    function pickOther(clientX, clientY, quiet = false) {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const o = animals.pickOwner(raycaster);
      if (o) {
        animals.greet(o);
        const line = animals.ownerLine(o);
        openTalk({ kind: "owner", key: `owner:${o.district.name}`, content: () => ({ title: line.who, lines: [line.text] }), anchor: (out) => animals.ownerAnchor(o, out) });
        return true;
      }
      // 車站選取柱包住緊貼車站的景點時，射線穿過景點較深（較靠中心）就讓給景點；列車維持優先
      const t = trains.pick(raycaster);
      if (t && !(t.kind === "station" && yieldsToPoi(t.depth, poi.pickDepth(clientX, clientY)))) {
        openTalk(t);
        return true;
      }
      const v = vessels.pick(raycaster);
      if (v) {
        openTalk(v);
        return true;
      }
      const vi = visit && visit.pick(raycaster);
      if (vi) {
        closeTalk();
        visit.select(vi);
        return true;
      }
      if (!quiet) {
        closeTalk();
        if (visit) visit.close();
      }
      return false;
    }
    window.addEventListener("keydown", (e) => e.key === "Escape" && !(isDrawTalk()) && closeTalk());
    // 車站名牌也可以點
    for (const it of labels.items) {
      if (it.kind !== "station") continue;
      const st = trains.stationByName(it.text);
      if (!st) continue;
      it.el.classList.add("lb-link");
      it.el.setAttribute("role", "button");
      it.el.title = tr(`${it.text}站：下一班列車`, `${it.display ?? it.text} Station: next trains`);
      it.el.addEventListener("click", (e) => ctx.labelTap(it, e, () => openTalk(trains.stationPick(st))));
    }
    // 浮島物件的包圍球還停在抬升前的高度，近看時會被誤判在視野外；這些 mesh 一律不做視錐剔除
    scene.traverse((o) => {
      if (o.isMesh && o.geometry.getAttribute("aFloat")) o.frustumCulled = false;
    });
    // ── 時段 ──
    // ?time= 網址參數指定時刻，供分享與測試：HH:MM（例如 12:00、18:30）、時段按鈕的值（live、360、720…）或 0 至 1439 的分鐘數
    // 側欄清單的資料：地圖上的景點（poi-scene）配 seed.json 完整欄位，預先算好搜尋字串
    // 搜尋索引除了景點資料，也納入行程站名（中英文別名）；點選結果與點選行程站相同（都是 onPick(景點 id)）
    const aliases = stopAliases(itinData?.itineraries);
    const entries = seed ? poi.items.map((p) => ({ p, d: seed.get(p.id), hay: seed.get(p.id) ? haystack(seed.get(p.id), aliases.get(p.id) || "") : "" })).filter((e) => e.d) : [];
    let nowSlot = null;
    const help = createHelp();
    const ui = createUI({
      onTime: (m) => {
        ctx.time.set(m);
      },
      onHome: flyHome,
      onHelp: () => help.show(),
      onStamps: () => stamps.show(),
      onZoom: (dir, step) => {
        nav.zoomBy(dir > 0 ? step : 1 / step);
        markDirty();
      },
      onRotate: (d) => {
        nav.rotateBy(d);
        markDirty();
      },
      onTilt: (d) => {
        nav.tiltBy(d);
        markDirty();
      },
      onMeal: (s) => panel && panel.applySlot(s),
      onRoutes: (on) => {
        if (!routes) return;
        routes.setShowAll(on);
        ui.setRoutes(on);
        markDirty();
      },
      // 深色時按下：即時若是白天就回即時，否則跳到白天 12；亮色時按下：切到夜晚 21
      onTheme: (dark) => {
        ctx.time.set(dark ? (nightAt(taipeiMinutes()) > ENV.darkThemeNight ? DAY_PRESET : "live") : NIGHT_PRESET);
      },
    });
    // 時段掛鉤：引擎先換環境、地形、裝飾的夜晚程度，再呼叫這裡（道路與軌道各自在自己的模組）
    function onTime(min, k, mode) {
      poi.setNight(k.night);
      animals.setNight(k.night);
      trains.setNight(k.night);
      vessels.setNight(k.night);
      visitNight = k.night;
      if (visit) visit.setNight(k.night);
      trains.setMode(mode, min);
      ui.setMode(mode, formatMinutes(min));
      ui.setClock(formatMinutes(min), mode === "live");
      ui.setTheme(k.night > ENV.darkThemeNight);
      const slot = slotAt(min);
      const lit = new Set(slot && seed ? entries.filter((e) => slotsOf(e.d).includes(slot)).map((e) => e.p.id) : []);
      poi.setLit(lit);
      ui.setMeal(slot, lit.size);
      if (setOpenTime(min)) {
        if (panel) panel.refreshOpen();
        if (card.open) card.refreshOpen();
      }
      if (panel) panel.setNowSlot(slot);
      nowSlot = slot;
      markDirty();
    }
    ctx.time.apply(true);
    if (!routes) document.getElementById("btn-routes").hidden = true;
    else ui.setRoutes(false);
    if (!CITY.features?.stamps) document.getElementById("btn-stamps").hidden = true;

    // ── 天氣：DemoSource 預設（HUD 小卡標「示範天氣」，可手動切換五種）；CwaSource 由 config 開啟，失敗退回示範 ──
    const wxSource = createWeatherSource();
    const wxCard = createWeatherCard({
      onPick: (st) => {
        wxSource.pick(st);
        wxSource.get().then(applyWeather);
      },
    });
    // 中央氣象署資料：在來源標籤加觀測時間，並在提示文字說明測站（鄰近測站會標明）
    let wxNoteDemo = null;
    function labelWeatherSource(w) {
      const note0 = document.querySelector("#wx .wx-note");
      if (note0 && wxNoteDemo === null) wxNoteDemo = note0.textContent;
      if (w.source !== "cwa") {
        if (note0 && wxNoteDemo !== null) note0.textContent = wxNoteDemo;
        return;
      }
      const clock = obsClock(w.obsTime);
      const src = document.querySelector("#wx .wx-src");
      if (src) src.textContent = clock ? `${WEATHER_TXT.cwa} ${clock}` : WEATHER_TXT.cwa;
      const btn = document.querySelector("#wx .wx-btn");
      const parts = [WEATHER_TXT.cwa, clock && WEATHER_TXT.obsAt(clock), w.station && WEATHER_TXT.station(EN ? wxStationEn(w.station) : w.station, w.nearby)].filter(Boolean);
      if (btn) btn.title = parts.join(tr("，", ", "));
      const note = document.querySelector("#wx .wx-note");
      if (note) note.textContent = parts.join(tr("，", ", ")) + tr("。", ". ") + WEATHER_TXT.note;
    }
    function applyWeather(w) {
      const look = weather.set(w.state);
      env.setWeather({ gray: look.gray, dim: look.dim, sea: look.sea });
      env.setFlash(0);
      animals.setRain(weather.wet);
      if (panel) panel.setRain(weather.wet);
      wxCard.set(w);
      labelWeatherSource(w);
      ctx.time.apply(true);
    }
    // 先用示範天氣畫出來，氣象署回應（最長逾時 WEATHER.timeout 秒）到了再換，不擋住載入畫面
    if (wxSource.live) {
      applyWeather({ ...(await wxSource.demo.get()), fallback: false });
      wxSource.get().then(applyWeather);
    } else applyWeather(await wxSource.get());
    // 背景分頁不請求（回前景後最遲一個週期內更新）
    if (wxSource.live) setInterval(() => wxSource.live && !document.hidden && wxSource.get().then(applyWeather), WEATHER.refresh * 1000);
    // ── 側欄、今天吃什麼、詳情卡的手機 bottom sheet、快捷鍵 ──
    // 手機 sheet 高度寫到 #app（--sheet-h、data-sheet），時段 HUD、小地圖、上下區按鈕依此避讓或隱藏
    const app = document.getElementById("app");
    let sheetOwner = "panel";
    function setSheet(owner, level, h) {
      if (owner !== sheetOwner) return;
      app.dataset.sheet = String(level);
      app.style.setProperty("--sheet-h", `${h}px`);
    }
    const cardSheet = createSheet(card.el, { grab: card.el, start: 1, onChange: (l, h) => setSheet("card", l, h) });
    card.el.addEventListener("cardopen", () => {
      sheetOwner = "card";
      if (isMobile()) cardSheet.set(1);
    });
    card.el.addEventListener("cardopen", () => visit && visit.close());
    card.el.addEventListener("cardclose", () => {
      sheetOwner = "panel";
      setSheet("panel", panel.sheet.level, panel.sheet.height());
    });
    const districtCount = new Map(data.poi.districts.map((d) => [d.name, d.count]));
    panel = createPanel({
      entries,
      favs,
      getCenter: () => nav.target,
      onPick: (id) => poi.selectById(id),
      onHover: (id) => poi.hover(id),
      // 桌機：抽籤卡放在搜尋膠囊下方，先收合清單
      onDraw: () => {
        if (!isMobile()) panel.setOpen(false);
        draw.show();
      },
      onSheet: setSheet,
      onChange: () => applyMapFilter(),
      getOpen,
      routes: routeList,
      routeStops,
      visits,
      onRoute: (id) => selectRoute(id),
      islands: places.islands.map((i) => ({ name: i.name, single: i.single, districts: i.districts.map((d) => d.name) })),
    });
    // 到場蓋章後：一日行程面板的進度與每站標示即時更新（詳情卡與集章冊各自在 visits-ui.js、stamps.js 處理）
    visits.on(() => panel.refreshVisits());
    // 地圖淡化：選取路線時只亮路線上的景點，否則依側欄篩選結果；區名牌與區泡泡的計數只算符合的景點
    function applyMapFilter() {
      const r = panel.route;
      const ids = r ? new Set(routeStops(r).filter((s) => s.type === "poi").map((s) => s.id)) : panel.ids;
      poi.setFilter(ids);
      // 沒有任何符合景點的島下沉；篩選結果為空時不下沉（全部一起沉下去看不出差別）
      let sunk = null;
      if (ids && ids.size) {
        const alive = new Set(poi.items.filter((p) => ids.has(p.id)).map((p) => p.isl));
        sunk = new Set();
        for (let i = 0; i < float.islands.length; i++) if (!alive.has(i)) sunk.add(i);
      }
      float.setSunk(sunk, STILL.matches);
      if (STILL.matches) settleSink();
      if (!ids) labels.setCounts(districtCount);
      else {
        const m = new Map();
        for (const e of entries) if (ids.has(e.p.id)) m.set(e.p.district, (m.get(e.p.district) ?? 0) + 1);
        labels.setCounts(m);
      }
      markDirty();
    }
    // 下沉動畫到位或 reduced-motion 直接切換：名牌透明度與點選方塊同步
    function settleSink() {
      labels.sink(float.ease, FLOAT.sink.labelOpacity);
      labels.float(float.Y);
      poi.syncFloat();
      trains.refresh();
      if (trains.update(true)) markDirty();
      markDirty();
    }
    // 選取路線：顯示路線與停靠點編號、其他景點淡化、導遊動物沿路線走、鏡頭框住整條路線；id 為 null 時取消
    function selectRoute(id) {
      if (!routes) return;
      routes.select(id, ctx.anim.time);
      animals.setGuide(id ? routes.guideAt : null);
      applyMapFilter();
      if (id) {
        if (isMobile() && panel.sheet.level !== 1) panel.sheet.set(1);
        frameRoute(id);
      }
      markDirty();
    }
    // 鏡頭框住整條路線：路線點投影後落在可用區域內（扣掉品牌卡、HUD、展開的側欄或詳情卡；手機扣掉 bottom sheet）
    // 框選用的可用區域再扣掉固定在畫面上的介面（品牌卡、工具列、島嶼切換箭頭、桌機的搜尋膠囊與時段 HUD 等）：
    // 每個遮擋物從四邊中切掉面積損失最小的一邊（例如手機右上的工具列欄切右邊，島嶼切換箭頭切左右邊）。
    // 側欄與詳情卡的寬度、手機 bottom sheet 的高度已在呼叫端以設定值扣掉（開合動畫中量 DOM 會不準），這裡不重複量。
    function avoidChrome(safe, w, h, mobile) {
      const sel = mobile ? ROUTE.avoidMobile : ROUTE.avoid;
      for (const e of stage.parentElement.querySelectorAll(sel.join(","))) {
        if (!e.getClientRects().length || getComputedStyle(e).visibility === "hidden") continue;
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        const g = ROUTE.avoidGap;
        const S = { l: safe.left, r: w - safe.right, t: safe.top, b: h - safe.bottom };
        const x0 = r.left - g, x1 = r.right + g, y0 = r.top - g, y1 = r.bottom + g;
        if (x1 <= S.l || x0 >= S.r || y1 <= S.t || y0 >= S.b) continue;
        const W = S.r - S.l, H = S.b - S.t;
        // 各選項：切掉後的新邊界、損失面積；留下的寬或高不得低於原本的 avoidKeep 倍
        const opts = [
          { k: "left", v: x1, loss: (x1 - S.l) * H, ok: S.r - x1 >= W * ROUTE.avoidKeep, applies: x0 <= S.l + 1 },
          { k: "right", v: x0, loss: (S.r - x0) * H, ok: x0 - S.l >= W * ROUTE.avoidKeep, applies: x1 >= S.r - 1 },
          { k: "top", v: y1, loss: (y1 - S.t) * W, ok: S.b - y1 >= H * ROUTE.avoidKeep, applies: y0 <= S.t + 1 },
          { k: "bottom", v: y0, loss: (S.b - y0) * W, ok: y0 - S.t >= H * ROUTE.avoidKeep, applies: y1 >= S.b - 1 },
        ];
        // 遮擋物貼著某一邊才能只切那一邊；浮在中間（例如不貼邊的元件）時四邊都可選，取損失最小
        let cand = opts.filter((o) => o.ok && o.applies);
        if (!cand.length) cand = opts.filter((o) => o.ok);
        if (!cand.length) continue;
        const best = cand.reduce((a, o) => (o.loss < a.loss ? o : a));
        if (best.k === "left") safe.left = best.v;
        else if (best.k === "right") safe.right = w - best.v;
        else if (best.k === "top") safe.top = best.v;
        else safe.bottom = h - best.v;
      }
    }
    function frameRoute(id) {
      // 路線折線與各停靠點的編號牌都要落在可用區域內
      const pts = [...routes.framePoints(id), ...routes.stopPoints(id)];
      const w = stage.clientWidth || window.innerWidth;
      const h = stage.clientHeight || window.innerHeight;
      const mobile = isMobile();
      const safe = { ...(mobile ? ROUTE.safeMobile : ROUTE.safe) };
      if (mobile) safe.bottom += panel.sheet.height();
      else {
        if (panel.open) safe.right += PANEL.width + CARD.gap;
        if (card.open) safe.left += CARD.width + CARD.gap;
      }
      avoidChrome(safe, w, h, mobile);
      // 點是編號牌圓心：四邊再各留一個牌子的半徑
      safe.left += ROUTE.pinPad;
      safe.right += ROUTE.pinPad;
      safe.top += ROUTE.pinPad;
      safe.bottom += ROUTE.pinPad;
      const L = -1 + (2 * safe.left) / w;
      const R = 1 - (2 * safe.right) / w;
      const B = -1 + (2 * safe.bottom) / h;
      const T = 1 - (2 * safe.top) / h;
      const az = nav.state.az;
      const probe = camera.clone();
      const v = new THREE.Vector3();
      const span = (t, d) => {
        probe.position.copy(t).add(nav.offset(d, az, nav.autoPolar(d)));
        probe.lookAt(t);
        probe.updateMatrixWorld();
        let x0 = Infinity;
        let x1 = -Infinity;
        let y0 = Infinity;
        let y1 = -Infinity;
        for (const p of pts) {
          v.copy(p).project(probe);
          x0 = Math.min(x0, v.x);
          x1 = Math.max(x1, v.x);
          y0 = Math.min(y0, v.y);
          y1 = Math.max(y1, v.y);
        }
        return { w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
      };
      const target = pts.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(pts.length);
      const right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az));
      const fwd = new THREE.Vector3(-Math.sin(az), 0, -Math.cos(az));
      const maxD = ctx.home().dist * ROUTE.frameMax;
      let dist = maxD;
      for (let iter = 0; iter < 5; iter++) {
        let lo = CAMERA.minDist;
        let hi = maxD;
        for (let i = 0; i < 30; i++) {
          const m = (lo + hi) / 2;
          const s0 = span(target, m);
          if (s0.w <= R - L && s0.h <= T - B) hi = m;
          else lo = m;
        }
        dist = hi;
        const s0 = span(target, dist);
        const kx = span(target.clone().add(right), dist).cx - s0.cx;
        const ky = span(target.clone().add(fwd), dist).cy - s0.cy;
        if (Math.abs(kx) > 1e-9) target.addScaledVector(right, ((L + R) / 2 - s0.cx) / kx);
        if (Math.abs(ky) > 1e-9) target.addScaledVector(fwd, ((B + T) / 2 - s0.cy) / ky);
      }
      nav.flyTo({ target, dist, az });
    }
    panel.setNowSlot(nowSlot);
    panel.setRain(weather.wet);
    setSheet("panel", panel.sheet.level, panel.sheet.height());
    if (!seed) panel.el.classList.add("no-data");

    // 今天吃什麼：條件＝側欄篩選結果（panel.result）加上抽籤對話框內的起點、範圍、種類；候選的計算在 draw-core.js。
    // 沒有勾選時段 chips 時，再限定目前用餐時段（02:00 至 05:00 沒有時段，不限定）
    draw = createDraw({
      getContext: () => ({ entries, list: panel.result, filter: panel.filter, nowSlot, center: nav.target, getOpen }),
      onResult: (p) => {
        poi.selectById(p.id);
        announce(p);
      },
      onClearFilters: () => panel.clearFilters(),
      onClose: () => isDrawTalk() && closeTalk(),
    });
    // 抽到後，店附近的一隻旅客動物（附近沒有就由那一區的島主）冒出對話泡泡宣布結果
    function announce(p) {
      const name = poiName(p, seed?.get(p.id));
      const lines = [p.kind === "food" ? tr(`今天就吃「${name}」吧！`, `Let's eat at ${name} today!`) : tr(`今天就去「${name}」吧！`, `Let's go to ${name} today!`)];
      const w = animals.walkerNear(p.wx, p.wz, 3);
      if (w) {
        const who = EN ? "A passing traveler" : `路過的${w.name}`;
        openTalk({ kind: "owner", key: `draw:${p.id}`, content: () => ({ title: who, lines }), anchor: w.anchor });
        return;
      }
      const o = animals.owners.find((x) => x.district.name === p.district);
      if (!o) return;
      animals.greet(o);
      const who = animals.ownerLine(o).who;
      openTalk({ kind: "owner", key: `draw:${p.id}`, content: () => ({ title: who, lines }), anchor: (out) => animals.ownerAnchor(o, out) });
    }
    // 詳情卡的最近捷運站：飛到該站並打開下一班列車泡泡
    function flyToStation(name) {
      const it = labels.items.find((x) => x.kind === "station" && x.text === name);
      if (!it) return;
      const t = new THREE.Vector3(it.pos.x, TERRAIN.top + float.lift(it.isl), it.pos.z);
      const dist = 26;
      nav.flyTo({ target: cardOffset(t, dist), dist });
      const st = trains.stationByName(name);
      if (st) openTalk(trains.stationPick(st));
      markDirty();
    }
    const typing = (t) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t?.isContentEditable;
    // Esc 依序關閉：操作說明、抽籤、詳情卡、搜尋；「/」聚焦搜尋框
    window.addEventListener("keydown", (e) => {
      if (e.key === "/" && !typing(e.target) && !help.open && !stamps.open && !authUi.open && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        panel.focusSearch();
        return;
      }
      if (e.key !== "Escape") return;
      if (authUi.open) authUi.hide();
      else if (stamps.open) stamps.hide();
      else if (help.open) help.hide();
      else if (wxCard.open) wxCard.close();
      else if (draw.open) draw.hide();
      else if (visit && visit.open) visit.close();
      else if (card.open) poi.select(-1);
      else if (panel.route) panel.setRoute(null, true);
      else panel.escape();
    });

    // ── 使用者行程在地圖上的顯示：重用路線的折線、編號牌、導遊與路線卡（routes.js、panel.js）；同一時間只有一條，換內容時移除舊的 ──
    let userRoute = null;
    function showUserTrip(trip, owner) {
      if (!routes) {
        toast(tr("路線功能目前無法使用", "Routes are unavailable right now"), 4000);
        return false;
      }
      const stops = (trip.stops || []).filter((s) => poiById.has(s.poi));
      if (!stops.length) return false;
      if (panel.route?.user) panel.setRoute(null);
      dropUserRoute();
      // 只有 1 站沒有路線可畫：直接顯示該景點
      if (stops.length === 1) {
        poi.selectById(stops[0].poi);
        toast(tr("這個行程只有 1 站，已顯示該景點", "This trip has only 1 stop, so the place is shown"), 4000);
        return true;
      }
      // 手機：詳情卡開著時清單被蓋住，先關掉卡片才看得到路線卡
      if (isMobile() && card.open) poi.select(-1);
      const r = tripToRoute({ ...trip, stops }, { owner, color: AUTH.tripColor });
      routeList.push(r);
      userRoute = r;
      try {
        panel.setOpen(true);
        panel.setRoute(r.id, true);
      } catch {
        panel.setRoute(null);
        dropUserRoute();
        toast(tr("這個行程無法畫在地圖上", "This trip cannot be drawn on the map"), 4000);
        return false;
      }
      return true;
    }
    function dropUserRoute() {
      if (!userRoute) return;
      const i = routeList.indexOf(userRoute);
      if (i >= 0) routeList.splice(i, 1);
      routes.forget(userRoute.id);
      userRoute = null;
    }
    // ?trip=代碼：開啟別人分享的行程（不需登入）；讀不到時顯示提示
    function openSharedTrip(token) {
      auth
        .sharedTrip(token)
        .then((t) => {
          if (!showUserTrip({ title: t.title, stops: t.stops }, t.owner_name)) toast(tr("這個行程不存在或已刪除", "This trip does not exist or was deleted"), 6000);
        })
        .catch((e) => toast(e.status === 404 ? tr("這個行程不存在或已刪除", "This trip does not exist or was deleted") : tr("暫時無法讀取分享的行程", "The shared trip cannot be loaded right now"), 6000));
    }

    // ── 主迴圈的旅遊行段 ──
    function onFrameStart(rawDt) {
      poi.tick();
      return !!(visit && visit.animating && visit.step(rawDt * 1000));
    }
    function onFloatSettled() {
      poi.syncFloat();
    }
    function onTick(t) {
      vessels.tick(t);
      poi.bob(t);
      if (visit) visit.tick(t);
    }
    function onTickAlways(still) {
      let dirty = false;
      if (trains.update(still)) dirty = true;
      // 雷雨閃光（reduced-motion 時 weather.flash 永遠回傳 0）
      const fl = weather.flash(performance.now() / 1000, still);
      if (fl.changed) {
        env.setFlash(fl.k * WEATHER.flashBoost);
        dirty = true;
      }
      // 車站與列車泡泡每秒刷新（到站分鐘數、下一站）
      if (talk && talk.kind !== "owner" && performance.now() - talkAt > 1000) {
        talkAt = performance.now();
        speech.show(talk.content(), talk.anchor, talk.key);
      }
      return dirty;
    }
    function onBeforeRender(dist) {
      trains.setScale(railWidthScale.value);
      trains.setDistance(dist);
      animals.update(ctx.anim.time, ctx.anim.dt, dist);
      if (routes) routes.update(ctx.anim.time, dist);
      weather.update(ctx.anim.time, dist, nav.target, camera);
      speech.update();
    }
    function onCameraReady(dist) {
      poi.update(dist);
      if (visit) visit.update(camera);
      ctx.lodLayer = poi.layer;
    }
    function onAfterRender() {
      speech.clamp();
    }

    // 與引擎、其他模組共用的入口
    ctx.tapThrough = (x, y) => poi.tapThrough(x, y);
    if (CITY.features?.vessels) ctx.views.airport = () => [vessels.layout.cx, vessels.layout.cz, 38];
    ctx.exposeDebug = (b) => ({ float: b.float, poi, labels: b.labels, applyMapFilter, scene: b.scene, trains, rail, vessels, renderer: b.renderer, stamps, camera: b.camera, nav: b.nav, routes, panel, card, getOpen, THREE, frameRoute, home: b.home, visit: () => visit, limit: b.limit });
    ctx.services.set("travel", {
      cardOffset,
      vesselRoutePoints: () => Object.values(vessels.routes).flatMap((r) => r.pts),
      setVisit: (v) => {
        visit = v;
        v.setNight(visitNight);
      },
      onVisitOpen: () => {
        if (card.open) poi.select(-1);
        closeTalk();
      },
    });

    // 序 25：登入、?trip、?poi、?route，最後延遲顯示操作說明
    function onReady() {
    auth.on(() => card.refresh());
    auth.init();
    const sharedToken = parseTripParam(location.search);
    if (sharedToken) openSharedTrip(sharedToken);
    if (params.get("poi")) poi.selectById(params.get("poi"));
    // ?route=day-qijin：直接選取推薦路線或一日行程
    if (params.get("route") && routes) panel.setRoute(params.get("route"));
    setTimeout(() => help.maybeShow(), 650);
    }
  },
});
