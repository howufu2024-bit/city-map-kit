// 第二型（抽象群島）工具列與說明：綁定範本 HTML 既有的按鈕（放大縮小、飛回全景、時段、說明、手機工具列展開），
// 並以 createHelp 注入 3 步驟說明。指北針與語言鈕由引擎的導覽與 applyStatic 處理，不在這裡綁。
import { registerModule } from "../engine/registry.js";
import { NAV } from "../engine/params.js";
import { EN, tr } from "../engine/lang.js";
import { TIME_PRESETS } from "../config.js";
import { UI_ICON } from "../icons.js";
import { ART, DEFAULT_STEPS, createHelp } from "../help.js";

const $ = (s) => document.querySelector(s);
const presetLabel = (p) => (EN ? p.en : p.label);

// 說明 3 步：第 1 步沿用第一型站第 1 步原文，第 2、3 步改為群島的操作
export function islandsHelpSteps() {
  return [
    DEFAULT_STEPS()[0],
    { t: tr("點島名牌，看島上的細項", "Tap an island label"), d: tr("全景時點島名牌，鏡頭飛到那座島，看島上的細項。左右箭頭換上一島、下一島。", "From the overview, tap an island label to fly to that island and see the items on it. The side arrows switch islands.") },
    { t: tr("點細項看內容，按「協作線」看合作", "Tap an item, or show collaboration links"), d: tr("點細項看內容卡；按「協作線」看島與島、項目與項目之間的合作，實線、虛線、點線代表不同的證據等級。", "Tap an item to read its card. Press “Links” to see collaboration between islands and items; solid, dashed and dotted lines mark different evidence levels.") },
  ];
}

registerModule({
  id: "islands-ui",
  onSceneReady(ctx) {
    const { nav } = ctx;
    // 放大縮小：按一下動一級；按住 buttonHoldMs 後連續動。鍵盤 Enter、空白鍵走 click（detail 為 0）
    const hold = (b, first, repeat) => {
      let h = null;
      const stop = () => {
        clearTimeout(h?.t);
        clearInterval(h?.i);
        h = null;
      };
      b.addEventListener("pointerdown", (e) => {
        if (e.button > 0) return;
        stop();
        first();
        h = { t: setTimeout(() => (h.i = setInterval(repeat, NAV.buttonRepeatMs)), NAV.buttonHoldMs) };
      });
      for (const type of ["pointerup", "pointercancel", "pointerleave", "blur"]) b.addEventListener(type, stop);
      b.addEventListener("click", (e) => e.detail === 0 && first());
    };
    const zoom = (step) => () => {
      nav.zoomBy(step);
      ctx.markDirty();
    };
    hold($("#btn-zoom-in"), zoom(NAV.buttonZoom), zoom(NAV.buttonRepeatZoom));
    hold($("#btn-zoom-out"), zoom(1 / NAV.buttonZoom), zoom(1 / NAV.buttonRepeatZoom));

    // 飛回全景：比照 travel.js 的 flyHome
    $("#btn-home").addEventListener("click", () => {
      nav.flyTo({ target: ctx.home().target, dist: ctx.home().dist, az: ctx.homeAz });
      ctx.markDirty();
    });

    // 時段：以 TIME_PRESETS 產生按鈕；手機的 #btn-time 開合彈出選單
    const seg = $("#time-seg");
    const toggle = $("#btn-time");
    const setSegOpen = (open) => {
      seg.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
    };
    for (const p of TIME_PRESETS) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.time = p.id;
      b.textContent = presetLabel(p);
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () => {
        ctx.time.set(p.id);
        setSegOpen(false);
      });
      seg.appendChild(b);
    }
    const paintTime = (mode) => {
      for (const b of seg.querySelectorAll("button")) {
        const on = b.dataset.time === mode;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      }
      const p = TIME_PRESETS.find((x) => x.id === mode);
      toggle.textContent = p ? presetLabel(p) : tr("場景時間", "Scene time");
    };
    paintTime(ctx.time.mode);
    ctx.addRuntime({ onTime: (min, k, mode) => paintTime(mode) });
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      setSegOpen(!seg.classList.contains("open"));
    });
    document.addEventListener("pointerdown", (e) => {
      if (seg.classList.contains("open") && !seg.contains(e.target) && !toggle.contains(e.target)) setSegOpen(false);
    });

    // 說明
    const helpBtn = $("#btn-help");
    helpBtn.innerHTML = UI_ICON.help;
    const help = createHelp({ steps: islandsHelpSteps(), art: [ART[0], ART[1], ART[1]] });
    helpBtn.addEventListener("click", () => help.show());

    // 手機工具列：預設收合成一顆選單鈕；會開面板或移動鏡頭的按鈕按下後收合
    const tools = $(".tools");
    const toolsBtn = $("#btn-tools-toggle");
    const toolsOpen = () => tools.dataset.open === "1";
    const setTools = (open) => {
      tools.dataset.open = open ? "1" : "0";
      toolsBtn.setAttribute("aria-expanded", String(open));
    };
    toolsBtn.addEventListener("click", () => setTools(!toolsOpen()));
    const COLLAPSE_AFTER = new Set(["btn-home", "btn-links", "btn-help"]);
    tools.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (b && COLLAPSE_AFTER.has(b.id) && toolsOpen()) setTools(false);
    });
    $("#stage").addEventListener("pointerdown", () => toolsOpen() && setTools(false), true);

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (help.open) help.hide();
      else if (seg.classList.contains("open")) setSegOpen(false);
      else if (toolsOpen()) {
        setTools(false);
        toolsBtn.focus();
      }
    });
  },
});
