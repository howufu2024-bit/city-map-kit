// /api/weather：代理中央氣象署開放資料，回傳前端 weather-source.js 使用的精簡 JSON。
// 官方文件（2026-10-25 查證）：
//   https://opendata.cwa.gov.tw/api/v1/rest/datastore/{dataid}?Authorization={授權碼}&format=JSON
//   https://opendata.cwa.gov.tw/devManual/insrtuction 、 https://opendata.cwa.gov.tw/apidoc/v1
//   鄉鎮天氣預報資料集（代號見 CITY.weather.cwa_dataset，縣市未來 3 天版；參數 LocationName、ElementName；ElementName 用中文：天氣現象、3小時降雨機率、溫度）
//     欄位：Locations → Location[] → LocationName、WeatherElement[] → ElementName、Time[] → DataTime 或 StartTime／EndTime、ElementValue[]
//     （資料集說明 PDF 在 https://opendata.cwa.gov.tw/opendatadoc/Forecast/ 底下，檔名含資料集代號）
//   O-A0001-001：氣象觀測站-全測站逐時氣象資料（參數 WeatherElement、GeoInfo；不帶 GeoInfo 才會回傳 Coordinates 座標，選站要用）
//     欄位：Station[] → StationName、StationId、ObsTime.DateTime、GeoInfo.CountyName／TownName、WeatherElement.Weather／AirTemperature
//     特殊值 -99 為缺值。https://opendata.cwa.gov.tw/opendatadoc/Observation/O-A0001-001.pdf
//   天氣描述代碼表：https://www.cwa.gov.tw/V8/assets/pdf/Weather_Icon.pdf
// 快取 10 分鐘。
import { cached } from "./cache.js";
import { HttpError } from "./transit.js";
import { CITY } from "./city.js";

export const CWA_BASE = "https://opendata.cwa.gov.tw/api/v1/rest/datastore";
export const FORECAST_ID = CITY.weather?.cwa_dataset ?? "";
export const OBS_ID = "O-A0001-001";
export const WEATHER_TTL = 600;
export const DISTRICTS = CITY.admin.districts;
// 天氣設定缺少（本站未啟用天氣）時的後備：縣市名取地址前綴，預設區取第一個行政區
const COUNTY = CITY.weather?.county ?? CITY.address_prefix;
const DEFAULT_DISTRICT = CITY.weather?.default_district ?? DISTRICTS[0] ?? "";

// 天氣描述代碼 → 五種狀態（依官方代碼表文字歸納：1–3 晴、4–6 多雲、7 陰、雷雨類為 storm、其餘降水為 rain、24–28 有霧視為陰）
const STORM = new Set([15, 16, 17, 18, 21, 22, 33, 34, 35, 36, 41]);
export function stateFromCode(code) {
  const c = Number(code);
  if (!Number.isFinite(c) || c <= 0) return null;
  if (c <= 3) return "sunny";
  if (c <= 6) return "cloudy";
  if (c === 7) return "overcast";
  if (STORM.has(c)) return "storm";
  if (c >= 24 && c <= 28) return "overcast";
  return "rain";
}
// 觀測站的天氣文字（雲量加天氣現象，例如「多雲有雷聲」「陰有雨」）→ 五種狀態
export function stateFromText(t) {
  const s = String(t || "");
  if (!s || s === "-99") return null;
  if (s.includes("雷")) return "storm";
  if (s.includes("雨")) return "rain";
  if (s.includes("陰")) return "overcast";
  if (s.includes("雲")) return "cloudy";
  if (s.includes("晴")) return "sunny";
  return null;
}

const pick = (o, ...keys) => {
  for (const k of keys) if (o && o[k] !== undefined) return o[k];
  return undefined;
};
const numOrNull = (v) => {
  const n = Number(v);
  return v === null || v === undefined || v === "" || !Number.isFinite(n) || n <= -90 ? null : n;
};

// 時間序列中涵蓋 now 的那一筆（StartTime ≤ now < EndTime），沒有就取 DataTime 最接近 now 的一筆
export function currentEntry(times, now) {
  if (!Array.isArray(times) || !times.length) return null;
  let best = null;
  let bd = Infinity;
  for (const t of times) {
    const s = Date.parse(pick(t, "StartTime", "startTime") ?? "");
    const e = Date.parse(pick(t, "EndTime", "endTime") ?? "");
    if (Number.isFinite(s) && Number.isFinite(e) && s <= now && now < e) return t;
    const d = Date.parse(pick(t, "DataTime", "dataTime") ?? pick(t, "StartTime", "startTime") ?? "");
    if (Number.isFinite(d) && Math.abs(d - now) < bd) {
      bd = Math.abs(d - now);
      best = t;
    }
  }
  return best ?? times[0];
}
const firstValue = (entry) => {
  const v = pick(entry, "ElementValue", "elementValue");
  return Array.isArray(v) ? v[0] || {} : v || {};
};

// 鄉鎮預報 JSON → { wx, code, pop, temp }
export function parseForecast(json, district, now) {
  const rec = json?.records ?? json?.Records ?? json;
  const locs = pick(rec, "Locations", "locations");
  const list = (Array.isArray(locs) ? locs : [locs]).flatMap((l) => pick(l, "Location", "location") || []);
  const loc = list.find((l) => pick(l, "LocationName", "locationName") === district);
  if (!loc) throw new HttpError(502, `預報資料找不到 ${district}`);
  const els = pick(loc, "WeatherElement", "weatherElement") || [];
  const el = (name) => els.find((e) => pick(e, "ElementName", "elementName") === name);
  const wxV = firstValue(currentEntry(pick(el("天氣現象"), "Time", "time"), now));
  const popV = firstValue(currentEntry(pick(el("3小時降雨機率"), "Time", "time"), now));
  const tV = firstValue(currentEntry(pick(el("溫度"), "Time", "time"), now));
  return {
    wx: String(pick(wxV, "Weather") ?? ""),
    code: numOrNull(pick(wxV, "WeatherCode")),
    pop: numOrNull(pick(popV, "ProbabilityOfPrecipitation")),
    temp: numOrNull(pick(tV, "Temperature")),
  };
}

// 各行政區中心座標（WGS84，約略值，只用來挑最近的測站；假設：公里級誤差不影響選站）
// 城市設定 weather.district_centers（{ 行政區: [緯度, 經度] }）優先；未設定時用下列後備表
const FALLBACK_DISTRICT_CENTERS = {
  三民區: [22.647, 120.32], 仁武區: [22.7, 120.35], 內門區: [22.945, 120.463], 六龜區: [22.997, 120.634], 前金區: [22.627, 120.294],
  前鎮區: [22.595, 120.32], 大寮區: [22.605, 120.395], 大樹區: [22.693, 120.43], 大社區: [22.73, 120.348], 小港區: [22.565, 120.355],
  岡山區: [22.796, 120.296], 左營區: [22.676, 120.295], 彌陀區: [22.783, 120.245], 新興區: [22.631, 120.306], 旗山區: [22.888, 120.484],
  旗津區: [22.612, 120.268], 杉林區: [23.0, 120.54], 林園區: [22.5, 120.395], 桃源區: [23.16, 120.76], 梓官區: [22.758, 120.262],
  楠梓區: [22.728, 120.326], 橋頭區: [22.757, 120.306], 永安區: [22.818, 120.226], 湖內區: [22.908, 120.215], 燕巢區: [22.795, 120.362],
  田寮區: [22.87, 120.36], 甲仙區: [23.083, 120.59], 美濃區: [22.9, 120.54], 苓雅區: [22.622, 120.32], 茂林區: [22.89, 120.665],
  茄萣區: [22.906, 120.182], 路竹區: [22.856, 120.263], 那瑪夏區: [23.25, 120.7], 阿蓮區: [22.884, 120.327], 鳥松區: [22.66, 120.363],
  鳳山區: [22.627, 120.358], 鹽埕區: [22.625, 120.283], 鼓山區: [22.65, 120.275],
};
export const DISTRICT_CENTERS = CITY.weather?.district_centers ?? FALLBACK_DISTRICT_CENTERS;

// 離島測站：東沙島、南沙島（太平島）行政上屬旗津區，但距本島數百公里，不能代表本島天氣
export const ISLAND_STATIONS = new Set(["東沙島", "南沙島", "太平島"]);
// 本島範圍（WGS84，來自 CITY.weather.mainland_bbox，缺少時用 CITY.bounds）；測站座標落在範圍外視為離島
const [MB_S, MB_W, MB_N, MB_E] = CITY.weather?.mainland_bbox ?? CITY.bounds;
const MAINLAND = { latMin: MB_S, latMax: MB_N, lonMin: MB_W, lonMax: MB_E };

// 測站座標：GeoInfo.Coordinates[]（優先 WGS84）→ [緯度, 經度]，沒有或無法解析回傳 null
export function stationCoords(g) {
  const list = Array.isArray(g?.Coordinates) ? g.Coordinates : [];
  const c = list.find((x) => /wgs/i.test(x?.CoordinateName ?? "")) ?? list[0];
  const lat = numOrNull(c?.StationLatitude);
  const lon = numOrNull(c?.StationLongitude);
  return lat === null || lon === null ? null : [lat, lon];
}
export function isIslandStation(name, coords) {
  if (ISLAND_STATIONS.has(String(name ?? ""))) return true;
  if (!coords) return false;
  const [la, lo] = coords;
  return la < MAINLAND.latMin || la > MAINLAND.latMax || lo < MAINLAND.lonMin || lo > MAINLAND.lonMax;
}
// 兩點約略距離（公里，equirectangular 近似，單一縣市範圍內誤差可忽略）
export function distKm(a, b) {
  const k = Math.PI / 180;
  const x = (b[1] - a[1]) * k * Math.cos(((a[0] + b[0]) / 2) * k);
  const y = (b[0] - a[0]) * k;
  return Math.sqrt(x * x + y * y) * 6371;
}

// 觀測 JSON → 該區測站 { station, temp, weather, time, nearby, distanceKm }，沒有回傳 null
// 規則：排除離島測站；優先選該區內的本島測站（多個時取離區中心最近者）；該區沒有就選離區中心最近的本島測站（nearby: true）
// centers 預設用本站的區中心表，測試可傳入其他表
export function parseObservation(json, district, centers = DISTRICT_CENTERS) {
  const rec = json?.records ?? json?.Records ?? json;
  const stations = pick(rec, "Station", "station") || [];
  const center = centers[district] ?? null;
  const own = [];
  const others = [];
  for (const s of stations) {
    const g = s.GeoInfo || {};
    if (g.CountyName !== COUNTY) continue;
    const w = s.WeatherElement || {};
    const temp = numOrNull(w.AirTemperature);
    if (temp === null) continue;
    const coords = stationCoords(g);
    if (isIslandStation(s.StationName, coords)) continue;
    const d = coords && center ? distKm(center, coords) : null;
    const item = {
      station: s.StationName ?? "",
      temp,
      weather: w.Weather && w.Weather !== "-99" ? String(w.Weather) : "",
      time: s.ObsTime?.DateTime ?? null,
      d,
    };
    (g.TownName === district ? own : others).push(item);
  }
  const nearest = (arr) => arr.filter((x) => x.d !== null).sort((a, b) => a.d - b.d)[0];
  const done = (x, nearby) => ({
    station: x.station,
    temp: x.temp,
    weather: x.weather,
    time: x.time,
    nearby,
    distanceKm: x.d === null ? null : Math.round(x.d * 10) / 10,
  });
  if (own.length) return done(nearest(own) ?? own[0], false);
  const n = nearest(others);
  return n ? done(n, true) : null;
}

async function cwa(dataid, params, env, deps) {
  if (!env.CWA_API_KEY) throw new HttpError(503, "氣象署授權碼未設定（CWA_API_KEY）");
  const q = new URLSearchParams({ format: "JSON", ...params });
  const r = await deps.fetchImpl(`${CWA_BASE}/${dataid}?${q}`, { headers: { Authorization: env.CWA_API_KEY, accept: "application/json" } });
  if (!r.ok) throw new HttpError(502, `氣象署 ${dataid} 失敗（${r.status}）`);
  const j = await r.json();
  if (j && j.success === "false") throw new HttpError(502, `氣象署 ${dataid} 回應 success=false`);
  return j;
}

// GET /api/weather?district=新興區
export async function handleWeather(url, env, deps) {
  const district = url.searchParams.get("district") || DEFAULT_DISTRICT;
  if (!DISTRICTS.includes(district)) throw new HttpError(400, `district 必須是${COUNTY}的行政區，例如 ${DEFAULT_DISTRICT}`);
  const now = deps.now ? deps.now() : Date.now();
  const r = await cached(
    env.CACHE,
    `weather:${district}`,
    WEATHER_TTL,
    async () => {
      const fc = parseForecast(await cwa(FORECAST_ID, { LocationName: district, ElementName: "天氣現象,3小時降雨機率,溫度" }, env, deps), district, now);
      // 觀測失敗不影響預報
      let obs = null;
      try {
        obs = parseObservation(await cwa(OBS_ID, { WeatherElement: "Weather,AirTemperature" }, env, deps), district);
      } catch {
        obs = null;
      }
      const state = stateFromText(obs?.weather) ?? stateFromCode(fc.code) ?? stateFromText(fc.wx);
      if (!state) throw new HttpError(502, "無法判斷天氣狀態");
      return { district, state, temp: obs?.temp ?? fc.temp, pop: fc.pop, desc: fc.wx, code: fc.code, obs, updated: new Date(now).toISOString(), source: "cwa" };
    },
    { now: deps.now }
  );
  return { ...r.data, cache: r.cache };
}
