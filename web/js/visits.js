// 到場集章（設計稿 doc/design-stamps-v2-20261030.md）：本機紀錄、取一次定位、判斷到場、蓋章與路線完成。純函式見 visits-core.js。
// 隱私：只在使用者按下按鈕時呼叫一次 getCurrentPosition，不持續追蹤；座標只用來算距離，不存、不傳、不寫 console，函式結束即丟棄。
// 紀錄讀寫一律走 store.js 的 readKey、writeKey（已含 try/catch）；localStorage 不可用時仍可蓋章，只是不保存。
import { STORAGE_KEYS, VISIT } from "./config.js";
import { readKey, writeKey } from "./store.js";
import {
  emptyVisits, parseVisits, serializeVisits, recordVisit, completeRoutes, buildRoutes, routeState, routesOfPoi, judgeVisit,
  slotForVisit, parseGeoOverride, hasVisit, sameVisits,
} from "./visits-core.js";

// 取一次定位。成功回傳 { lat, lng, accuracy }；失敗丟出 { code: "unsupported" | "insecure" | "denied" | "timeout" | "unavailable" }
export function getPosition() {
  const ov = parseGeoOverride(location.search, location.hostname);
  if (ov) {
    // 本機測試覆寫（?__geo=）：只在 localhost 生效，延遲一下模擬真實取得定位的等待
    return new Promise((res, rej) => setTimeout(() => (ov.kind === "pos" ? res({ lat: ov.lat, lng: ov.lng, accuracy: ov.accuracy }) : rej({ code: ov.kind === "deny" ? "denied" : ov.kind })), 250));
  }
  return new Promise((res, rej) => {
    if (!("geolocation" in navigator) || !navigator.geolocation) return rej({ code: "unsupported" });
    // 定位只在安全環境（https 或 localhost）可用
    if (window.isSecureContext === false) return rej({ code: "insecure" });
    try {
      navigator.geolocation.getCurrentPosition(
        (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
        (e) => rej({ code: e && e.code === 1 ? "denied" : e && e.code === 3 ? "timeout" : "unavailable" }),
        { enableHighAccuracy: true, timeout: VISIT.timeoutMs, maximumAge: VISIT.maxAgeMs }
      );
    } catch {
      rej({ code: "unsupported" });
    }
  });
}

// 這個環境能不能定位：回傳 null 表示可以，否則回傳原因代號（unsupported、insecure）
export function geoBlocker() {
  if (parseGeoOverride(location.search, location.hostname)) return null;
  if (!("geolocation" in navigator) || !navigator.geolocation) return "unsupported";
  if (window.isSecureContext === false) return "insecure";
  return null;
}

// getSeed：回傳景點完整資料 Map（seed.json，含 lat、lng、geocode.method、meal_slots、best_time）；getItineraries：一日行程陣列（路線來源）；
// getStampRoutes：主題路線陣列（data/stamp-routes.json，可省略）
export function createVisits({ getSeed, getItineraries, getStampRoutes = () => null }) {
  let data = null;
  let routes = null;
  let saved = true;
  const listeners = new Set();
  // 登入同步（auth.js）：新蓋章、補時段標記或路線完成時通知，參數為這次變動的部分紀錄 { v: 1, visits, routes }
  let onChange = () => {};

  function ensure() {
    if (data) return data;
    const seed = getSeed();
    const raw = readKey(STORAGE_KEYS.visits);
    const r = parseVisits(raw, seed ? new Set(seed.keys()) : null, Date.now());
    data = r.data;
    // 補算舊紀錄中已集滿卻沒有完成日期的路線（例如路線資料後來才載入）
    const c = completeRoutes(data, getRoutes(), Date.now());
    if (c.completed.length) data = c.data;
    if (r.changed || c.completed.length) saved = persist();
    return data;
  }
  function getRoutes() {
    if (!routes) {
      const list = getItineraries();
      const themes = getStampRoutes();
      // 行程與主題路線資料都還沒載入時不快取，下次再試
      if ((!Array.isArray(list) || !list.length) && (!Array.isArray(themes) || !themes.length)) return [];
      routes = buildRoutes(list, themes);
    }
    return routes;
  }
  function persist() {
    return writeKey(STORAGE_KEYS.visits, serializeVisits(data));
  }
  const notify = (info) => listeners.forEach((f) => f(info));

  // 蓋章主流程。回傳 { status, ... }：
  //   ok：{ added, upgraded, slot, distance, completed: [剛集滿的路線], saved }
  //   far：{ distance, radius }；accuracy：{ accuracy }；denied、timeout、unavailable、unsupported、insecure、invalid、nodata
  async function checkin(id) {
    const d = getSeed()?.get(id);
    if (!d) return { status: "nodata" };
    let pos;
    try {
      pos = await getPosition();
    } catch (e) {
      return { status: e?.code || "unavailable" };
    }
    const j = judgeVisit(pos, d);
    pos = null; // 座標用完即丟
    if (!j.ok) return { status: j.reason, distance: j.distance, radius: j.radius, accuracy: j.accuracy };
    ensure();
    const now = Date.now();
    const slot = slotForVisit(now, d);
    const r = recordVisit(data, id, now, slot);
    data = r.data;
    const c = completeRoutes(data, getRoutes(), now);
    data = c.data;
    saved = persist();
    const completed = getRoutes().filter((x) => c.completed.includes(x.id));
    notify({ id, added: r.added, upgraded: r.upgraded, completed });
    if (r.added || r.upgraded || completed.length) {
      const delta = emptyVisits();
      delta.visits[id] = { ...data.visits[id] };
      for (const x of completed) delta.routes[x.id] = data.routes[x.id];
      try {
        onChange(delta);
      } catch {
        // 同步失敗不影響蓋章結果
      }
    }
    return { status: "ok", added: r.added, upgraded: r.upgraded, slot: r.data.visits[id].s, distance: j.distance, completed, saved };
  }

  return {
    get data() {
      return ensure();
    },
    get routes() {
      return getRoutes();
    },
    get saved() {
      return saved;
    },
    has: (id) => hasVisit(ensure(), id),
    get: (id) => ensure().visits[id] ?? null,
    state: (route) => routeState(route, ensure()),
    routeById: (id) => getRoutes().find((r) => r.id === id) ?? null,
    routesOf: (id) => routesOfPoi(id, getRoutes()),
    emptyData: emptyVisits,
    // 目前合法的景點 id（Set）；景點資料還沒載入時回傳 null。送雲端前用來濾掉已下架的景點，避免整批被後端拒絕
    ids: () => {
      const seed = getSeed();
      return seed ? new Set(seed.keys()) : null;
    },
    // 以合併後的紀錄取代本機紀錄（登入同步用）：內容有變才寫回並通知畫面重畫
    setData(next) {
      ensure();
      if (sameVisits(data, next)) return false;
      data = next;
      saved = persist();
      notify({ sync: true });
      return true;
    },
    setOnChange(fn) {
      onChange = fn;
    },
    checkin,
    // 蓋章或路線進度變動時通知（面板、集章冊重畫用）
    on: (f) => listeners.add(f),
    off: (f) => listeners.delete(f),
  };
}
