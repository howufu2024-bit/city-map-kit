// 本機儲存（收藏、看過操作說明）：localStorage 在私密視窗或封鎖網站資料時可能讀不到或丟例外，讀寫一律包 try/catch，
// 讀不到時以空值運作，頁面照常顯示。
import { STORAGE_KEYS } from "./config.js";

export function readKey(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeKey(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function createFavs() {
  const set = new Set();
  try {
    const list = JSON.parse(readKey(STORAGE_KEYS.favs) || "[]");
    if (Array.isArray(list)) for (const id of list) if (typeof id === "string") set.add(id);
  } catch {
    /* 內容損壞時當作沒有收藏 */
  }
  const listeners = new Set();
  return {
    set,
    has: (id) => set.has(id),
    toggle(id) {
      if (set.has(id)) set.delete(id);
      else set.add(id);
      writeKey(STORAGE_KEYS.favs, JSON.stringify([...set]));
      listeners.forEach((f) => f(id));
      return set.has(id);
    },
    // 登入後把雲端的收藏併進本機：回傳新增幾個；通知監聽者時 id 為 null
    addMany(ids) {
      let n = 0;
      for (const id of ids) {
        if (typeof id === "string" && !set.has(id)) {
          set.add(id);
          n++;
        }
      }
      if (n) {
        writeKey(STORAGE_KEYS.favs, JSON.stringify([...set]));
        listeners.forEach((f) => f(null));
      }
      return n;
    },
    on: (f) => listeners.add(f),
  };
}

// 複製文字到剪貼簿：優先用 Clipboard API，不可用時退回隱藏 textarea 加 execCommand
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

// 畫面下方的小提示（複製成功等），aria-live 讓螢幕閱讀器念出
let toastEl = null;
let toastTimer = 0;
export function toast(text, ms = 1800) {
  if (!toastEl) {
    toastEl = document.createElement("div");
    toastEl.className = "toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    document.getElementById("app").appendChild(toastEl);
  }
  toastEl.textContent = text;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("on"), ms);
}
