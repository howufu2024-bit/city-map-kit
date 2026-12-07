// 中央氣象署測站英文名對照（英文模式的天氣面板用）：回傳英文名，查不到退回原中文名（不回傳空字串）。
// 對照表在城市設定（cities/<id>/city.config.json 的 weather.station_en，經 web/js/city.js 讀入），本檔只負責查表。
// 基準城市的拼法與區名一致（web/js/i18n.js 的 DISTRICT_EN，市政府通用拼音），範圍為本島測站（worker/src/weather.js 排除離島站）。未列入的測站退回中文。
// 沒有天氣模組的城市（features.weather 為 false）沒有 weather 區段，對照表為空。
import { CITY } from "./city.js";

const STATION_EN = CITY.weather?.station_en ?? {};

export function stationEn(name) {
  const n = String(name ?? "").trim();
  if (!n) return "";
  return STATION_EN[n] ?? STATION_EN[n.replace(/[區站]$/, "")] ?? n;
}
