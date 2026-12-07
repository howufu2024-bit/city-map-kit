// 語言核心：?lang=en 切換英文；固定介面文字寫在 HTML 的 data-en、data-en-label、data-en-title、data-en-ph、data-en-href、data-en-content，
// 程式產生的文字用 tr(中文, 英文)。不依賴任何站台或內容檔，引擎與模組共用。
const params = new URLSearchParams(location.search);
export const LANG = params.get("lang") === "en" ? "en" : "zh";
export const EN = LANG === "en";

export const tr = (zh, en) => (EN ? en : zh);

// 套用 HTML 上的英文屬性，並切換 <html lang>
export function applyStatic(root = document) {
  document.documentElement.lang = EN ? "en" : "zh-Hant";
  if (!EN) return;
  for (const el of root.querySelectorAll("[data-en]")) el.textContent = el.dataset.en;
  for (const el of root.querySelectorAll("[data-en-label]")) el.setAttribute("aria-label", el.dataset.enLabel);
  for (const el of root.querySelectorAll("[data-en-title]")) el.title = el.dataset.enTitle;
  for (const el of root.querySelectorAll("[data-en-href]")) el.setAttribute("href", el.dataset.enHref);
  for (const el of root.querySelectorAll("[data-en-ph]")) el.placeholder = el.dataset.enPh;
  for (const el of root.querySelectorAll("meta[data-en-content]")) el.content = el.dataset.enContent;
}

// 切換語言：保留其他網址參數，重新載入
export function langUrl(to) {
  const u = new URL(location.href);
  if (to === "en") u.searchParams.set("lang", "en");
  else u.searchParams.delete("lang");
  return u.toString();
}
