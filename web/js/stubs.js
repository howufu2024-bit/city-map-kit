// 選配模組關閉時的空物件（city.config.json 的 features）：方法齊全、全部不做事、帶 stub: true。
// 方法清單以 modules/travel.js 實際呼叫的名稱為準，tools/platform/test_stubs.mjs 以正規式比對。
const noop = () => {};
const nul = () => null;

// 捷運輕軌軌道（rail.js 的 buildRail 回傳）
export function noRail() {
  return { stub: true, labels: [], setNight: noop, setScale: noop, setDistance: noop };
}

// 列車與車站（trains.js 的 buildTrains 回傳）
export function noTrains() {
  return {
    stub: true,
    pick: nul,
    stationByName: nul,
    stationPick: nul,
    setNight: noop,
    setMode: noop,
    refresh: noop,
    update: () => false,
    setScale: noop,
    setDistance: noop,
  };
}

// 船隻與機場（vessels.js 的 buildVessels 回傳）
export function noVessels() {
  return { stub: true, pick: nul, setNight: noop, tick: noop, layout: { cx: 0, cz: 0, keepout: [] }, routes: {} };
}

// 集章冊（stamps.js 的 createStamps 回傳；features.stamps 為 false 時使用）
export function noStamps() {
  return {
    stub: true,
    show: noop,
    hide: () => false,
    open: false,
    count: 0,
    has: () => false,
    getBook: () => ({ v: 1, stamps: {} }),
    setBook: noop,
    setOnAward: noop,
    openRoute: noop,
    openRouteCert: noop,
  };
}
