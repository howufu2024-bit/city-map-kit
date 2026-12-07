// 通用載入畫面：顯示進度文字、載入失敗訊息與隱藏載入畫面（不依賴站台設定，標題由呼叫端傳入）。
import { tr } from "./lang.js";

const $ = (s) => document.querySelector(s);

export function setLoading(text) {
  const el = $("#loading-text");
  if (el) el.textContent = text;
}

export function showError(err, title) {
  const box = $("#loading");
  if (!box) return;
  box.classList.add("error");
  box.querySelector("h2").textContent = tr(`${title}捏到一半出錯了`, `Something went wrong while building ${title}`);
  setLoading(err instanceof Error ? err.message : String(err));
  if (window.khFallback) window.khFallback.fail("error");
}

// 設 data-ready，smoke.mjs 與 probe_islands.mjs 依此判斷載入完成
export function hideLoading() {
  document.documentElement.dataset.ready = "1";
  if (window.khFallback) window.khFallback.ready();
  const box = $("#loading");
  if (!box) return;
  box.classList.add("done");
  setTimeout(() => box.remove(), 700);
}
