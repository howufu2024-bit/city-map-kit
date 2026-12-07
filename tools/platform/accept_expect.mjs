// accept_city.mjs 的預期值斷言（純函式，不需瀏覽器，可單獨測試）。
// 回傳 [名稱, 預期, 實際] 清單，由 accept_city.mjs 逐項比對。

// 桌機全景（載入後的預設鏡頭）的名牌檢查。ov = { isle: [{text,inView}], sub: [...] }
// - expect.overviewIsles 有值（馬祖）：全景只顯示該數量的鄉名牌，名稱等於島名單，不顯示區名牌，且鄉名牌都在畫面內
// - expect.overviewIsles 未設（setup 為新城市產生的 expect.json）：全景落在鄉名牌或區名牌哪一層取決於場景尺寸，無法由 groups.json 推出，
//   只檢查「全景有名牌可看」「顯示的鄉名牌都屬於島名單且在畫面內」
export function overviewChecks(expect, ov) {
  const names = ov.isle.map((l) => l.text).sort();
  const islands = [...expect.islands].sort();
  if (expect.overviewIsles !== undefined) {
    return [
      ["桌機全景顯示的鄉名牌數", expect.overviewIsles, ov.isle.length],
      ["桌機全景顯示的鄉名牌名稱", islands, names],
      ["桌機全景不顯示區名牌", 0, ov.sub.length],
      ["桌機全景鄉名牌皆在畫面內", [], ov.isle.filter((l) => !l.inView).map((l) => l.text)],
    ];
  }
  return [
    ["桌機全景有名牌可看（鄉名牌或區名牌）", true, ov.isle.length + ov.sub.length > 0],
    ["桌機全景顯示的鄉名牌都在島名單內", [], names.filter((n) => !islands.includes(n))],
    ["桌機全景鄉名牌皆在畫面內", [], ov.isle.filter((l) => !l.inView).map((l) => l.text)],
  ];
}

// 鄉數與區數（選填，setup 產生的 expect.json 帶入）：由 scene.json 的島、區數量比對
export function countChecks(expect, scene) {
  const out = [];
  if (expect.islandCount !== undefined) out.push(["scene.json 島（鄉）數等於 islandCount", expect.islandCount, scene.islands.length]);
  if (expect.districtCount !== undefined) out.push(["scene.json 區（塊）數等於 districtCount", expect.districtCount, scene.districts.length]);
  return out;
}
