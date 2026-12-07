// 模組註冊：registerModule 登錄站台模組，activeModules 依註冊順序回傳 site.config.json 的 modules 啟用的模組，
// setReadyOrder 指定 onReady 的派送順序（不指定的模組依註冊順序排在後面）。
// 模組定義欄位（全部選填，id 必填）：
//   preload(ctx)        同步送出檔案請求，不得 await
//   messages            載入提示文字覆寫 { world, decor }
//   placeOrder          導覽清單排序 { districts, islands }；多個模組都有時取最後一個，全部沒有時依場景順序
//   labelOptions        名牌選項（nameOf、lineColor、countText、shortName、priority、panels）
//   onWorldStart(ctx)   回傳 { avoid }：地形小丘要避開的點
//   onWorld(ctx)        回傳 { labels, keepout }；依註冊順序執行
//   onCamera(ctx)       回傳 { guide: { onStamp } }
//   onSceneReady(ctx)   建立場景內容；可用 ctx.addRuntime 登錄 onTime、onFrameStart、onFloatSettled、onTick、onTickAlways、
//                       onBeforeRender、onCameraReady、onAfterRender、onReady
//   onReady(ctx)        主迴圈啟動與載入畫面隱藏之後
const defs = [];
let readyOrder = [];

export function registerModule(def) {
  if (!def || typeof def.id !== "string" || !def.id) throw new Error("registerModule：缺少 id");
  if (defs.some((d) => d.id === def.id)) throw new Error(`registerModule：模組 ${def.id} 重複註冊`);
  defs.push(def);
  return def;
}

// enabledIds 為 site.config.json 的 modules；未知的 id 忽略，順序依註冊順序
export function activeModules(enabledIds) {
  const on = new Set(enabledIds ?? []);
  return defs.filter((d) => on.has(d.id));
}

export function setReadyOrder(ids) {
  readyOrder = [...ids];
}

export function readyOrderOf(mods) {
  const rank = (m) => {
    const i = readyOrder.indexOf(m.id);
    return i < 0 ? readyOrder.length : i;
  };
  return mods.map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i).map((x) => x.m);
}

// 測試用：清空登錄
export function resetRegistry() {
  defs.length = 0;
  readyOrder = [];
}
