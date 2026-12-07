// 第一次進站的 3 步驟操作說明（docs/STAGE3-SPEC.md 第八節）：看過後以 localStorage 記住，右上「?」按鈕可重開。
import { STORAGE_KEYS } from "./config.js";
import { tr } from "./i18n.js";
import { readKey, writeKey } from "./store.js";

export const ART = [
  // 拖曳與滾輪：手指拖著小島、滑鼠滾輪
  `<svg viewBox="0 0 120 80" aria-hidden="true"><ellipse cx="60" cy="58" rx="44" ry="12" fill="#cfe9ee"/><path d="M26 46c4-12 22-18 34-16s30 4 34 16c-6 8-62 8-68 0z" fill="#ffcfda"/><path d="M26 46c6 8 62 8 68 0v5c-6 8-62 8-68 0z" fill="#e8c7a4"/><rect x="48" y="30" width="10" height="9" rx="2" fill="#fffaf3"/><path d="M46 31l7-6 7 6z" fill="#f08a6a"/><circle cx="74" cy="34" r="5" fill="#8fd18b"/><path d="M86 20h14M93 13v14" stroke="#ff8fab" stroke-width="3" stroke-linecap="round"/><path d="M14 22l10 0M14 22l4-4M14 22l4 4M34 22H24" stroke="#63c7b2" stroke-width="3" stroke-linecap="round"/></svg>`,
  // 點名牌：名牌膠囊與手指
  `<svg viewBox="0 0 120 80" aria-hidden="true"><ellipse cx="60" cy="60" rx="44" ry="11" fill="#cfe9ee"/><path d="M22 50c6-10 70-10 76 0-8 7-68 7-76 0z" fill="#ffe9ad"/><rect x="30" y="20" width="60" height="20" rx="10" fill="#fffaf3" stroke="#f1dcd0" stroke-width="2"/><circle cx="41" cy="30" r="4" fill="#ff8fab"/><rect x="49" y="27" width="32" height="6" rx="3" fill="#6d5a50" opacity=".7"/><path d="M78 44c0-4 6-4 6 0v8l3-2c3-1 5 2 3 5l-6 9h-9l-4-10c-1-3 3-5 5-2l2 3z" fill="#fffaf3" stroke="#6d5a50" stroke-width="2" stroke-linejoin="round"/></svg>`,
  // 搜尋與今天吃什麼：搜尋膠囊與骰子
  `<svg viewBox="0 0 120 80" aria-hidden="true"><rect x="10" y="16" width="64" height="22" rx="11" fill="#fffaf3" stroke="#f1dcd0" stroke-width="2"/><circle cx="24" cy="27" r="5" fill="none" stroke="#6d5a50" stroke-width="2.4"/><path d="m28 31 4 4" stroke="#6d5a50" stroke-width="2.6" stroke-linecap="round"/><rect x="38" y="24" width="28" height="6" rx="3" fill="#e9dfd2"/><rect x="80" y="12" width="30" height="30" rx="9" fill="#ff8fab"/><g fill="#fffaf3"><circle cx="88" cy="20" r="2.6"/><circle cx="102" cy="34" r="2.6"/><circle cx="95" cy="27" r="2.6"/><circle cx="102" cy="20" r="2.6"/><circle cx="88" cy="34" r="2.6"/></g><rect x="18" y="48" width="84" height="22" rx="8" fill="#fffaf3" stroke="#f1dcd0" stroke-width="2"/><circle cx="31" cy="59" r="6" fill="#ffe3ea"/><rect x="42" y="54" width="40" height="5" rx="2.5" fill="#6d5a50" opacity=".7"/><rect x="42" y="62" width="26" height="4" rx="2" fill="#c9b8ae"/></svg>`,
];

// 預設的 3 步驟（第一型站）；第二型站以 createHelp({ steps }) 注入自己的步驟
export function DEFAULT_STEPS() {
  return [
    { t: tr("拖曳旋轉、滾輪縮放", "Drag to rotate, scroll to zoom"), d: tr("滑鼠左鍵拖曳旋轉與調整俯角，右鍵或 Shift 加左鍵拖曳平移，滾輪縮放；手機單指拖曳平移、雙指捏合縮放、雙指轉動旋轉。也可以用工具列的放大、縮小與指北針按鈕；手機版的工具列收在右上角的選單按鈕內。", "Left-drag to rotate and tilt, right-drag or Shift-drag to pan, scroll to zoom. On a phone, drag with one finger to pan, pinch to zoom and twist two fingers to rotate. The zoom and compass buttons in the toolbar work too; on a phone the toolbar is tucked into the menu button at the top right.") },
    { t: tr("點名牌切換島與區", "Tap an island or district name"), d: tr("全景時點島名牌，鏡頭飛到整座島；拉近後點區名牌飛到那一區。左右箭頭換上一島、下一島，「目前」標籤下方的按鈕切換島上的各區。", "From the overview, tap an island label to see the whole island; zoom in and tap a district label to fly there. The side arrows switch islands, and the buttons under the Now tag switch districts on the island.") },
    { t: tr("搜尋或「今天吃什麼」", "Search or “What to eat?”"), d: tr("右上搜尋美食、景點；不知道吃什麼就按「今天吃什麼？」抽一家。", "Search food and sights at the top right, or press “What to eat?” to draw a random place.") },
  ];
}

// 說明視窗的內容標記；n 為步驟數（n = 3 時與改前的字串逐字元相同）
export function helpMarkup(n) {
  return `<div class="help-card"><button type="button" class="help-skip"></button><div class="help-art"></div><p class="help-step"></p><h2 id="help-title" tabindex="-1"></h2><p class="help-desc"></p><div class="help-dots" aria-hidden="true">${"<i></i>".repeat(n)}</div><div class="help-nav"><button type="button" class="help-prev"></button><button type="button" class="help-next"></button></div></div>`;
}

export function createHelp({ steps = DEFAULT_STEPS(), art = ART } = {}) {
  const app = document.getElementById("app");
  const box = document.createElement("div");
  box.className = "help";
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", "help-title");
  box.innerHTML = helpMarkup(steps.length);
  app.appendChild(box);
  const $ = (s) => box.querySelector(s);
  $(".help-skip").textContent = tr("略過", "Skip");
  $(".help-skip").setAttribute("aria-label", tr("略過操作說明", "Skip the guide"));
  $(".help-prev").textContent = tr("上一步", "Back");
  let i = 0;
  let returnTo = null;
  function render() {
    $(".help-art").innerHTML = art[i] ?? "";
    $(".help-step").textContent = tr(`第 ${i + 1} 步，共 ${steps.length} 步`, `Step ${i + 1} of ${steps.length}`);
    $("#help-title").textContent = steps[i].t;
    $(".help-desc").textContent = steps[i].d;
    box.querySelectorAll(".help-dots i").forEach((d, k) => d.classList.toggle("on", k === i));
    $(".help-prev").hidden = i === 0;
    $(".help-next").textContent = i === steps.length - 1 ? tr("開始逛逛", "Start exploring") : tr("下一步", "Next");
  }
  function show() {
    i = 0;
    const a = document.activeElement;
    returnTo = a && a !== document.body ? a : null;
    render();
    box.hidden = false;
    $("#help-title").focus({ preventScroll: true });
  }
  function hide() {
    if (box.hidden) return false;
    box.hidden = true;
    writeKey(STORAGE_KEYS.seenHelp, "1");
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    returnTo = null;
    return true;
  }
  $(".help-skip").addEventListener("click", hide);
  $(".help-prev").addEventListener("click", () => {
    i = Math.max(0, i - 1);
    render();
  });
  $(".help-next").addEventListener("click", () => {
    if (i === steps.length - 1) hide();
    else {
      i++;
      render();
    }
  });
  box.addEventListener("click", (e) => e.target === box && hide());
  // 對話框內的 Tab 焦點循環
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = [...box.querySelectorAll("button:not([hidden])")];
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  return {
    get open() {
      return !box.hidden;
    },
    show,
    hide,
    // 第一次進站才自動顯示
    maybeShow() {
      if (readKey(STORAGE_KEYS.seenHelp) !== "1") show();
    },
  };
}
