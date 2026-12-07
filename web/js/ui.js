// HUD、右上工具列、手機時段選單、載入畫面與頁尾互動；HUD 時鐘旁的「現在是：午餐時間」用餐時段鈕。
import { TIME_PRESETS, WEATHER, NAV } from "./config.js";
import { SITE } from "./site.js";
import { tr, EN, slotName, langUrl, stText, weekdayName, DAY_TEXT } from "./i18n.js";
import { taipeiWeekday, setSimWeekday, parseDayParam, dayParamOf } from "./hours-core.js";
import { UI_ICON, WEATHER_ICON } from "./icons.js";

const $ = (s) => document.querySelector(s);

const ICONS = {
  moon: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="currentColor"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="currentColor"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></g></svg>`,
  clock: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
};

const presetLabel = (p) => (EN ? p.en : p.label);

export function setLoading(text) {
  const el = $("#loading-text");
  if (el) el.textContent = text;
}

export function showError(err) {
  const box = $("#loading");
  if (!box) return;
  box.classList.add("error");
  box.querySelector("h2").textContent = tr(`${SITE.city.zh}捏到一半出錯了`, `Something went wrong while building ${SITE.city.en}`);
  setLoading(err instanceof Error ? err.message : String(err));
  if (window.khFallback) window.khFallback.fail("error");
}

export function hideLoading() {
  document.documentElement.dataset.ready = "1";
  if (window.khFallback) window.khFallback.ready();
  const box = $("#loading");
  if (!box) return;
  box.classList.add("done");
  setTimeout(() => box.remove(), 700);
}

export function createUI({ onTime, onHome, onTheme, onHelp, onStamps, onMeal, onRoutes, onZoom, onRotate, onTilt }) {
  const seg = $("#time-seg");
  const toggle = $("#btn-time");
  // 手機的時間膠囊：圖示、時段名、台北時間合成一顆（桌機的時鐘卡仍獨立顯示）
  toggle.innerHTML = `${ICONS.clock}<span class="tt-label"></span><b class="tt-time"></b>`;
  const ttLabel = toggle.querySelector(".tt-label");
  const ttTime = toggle.querySelector(".tt-time");
  const segNote = document.createElement("p");
  segNote.className = "seg-note";
  segNote.textContent = tr("列車位置依官方班表推算", "Train positions follow the official timetable");
  // 放大縮小、旋轉、傾斜：按一下動一級；按住 buttonHoldMs 後連續動。鍵盤 Enter、空白鍵走 click（detail 為 0）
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
      h = {
        t: setTimeout(() => {
          h.i = setInterval(repeat, NAV.buttonRepeatMs);
        }, NAV.buttonHoldMs),
      };
    });
    for (const type of ["pointerup", "pointercancel", "pointerleave", "blur"]) b.addEventListener(type, stop);
    b.addEventListener("click", (e) => e.detail === 0 && first());
  };
  for (const [id, dir] of [["#btn-zoom-in", 1], ["#btn-zoom-out", -1]]) hold($(id), () => onZoom(dir, NAV.buttonZoom), () => onZoom(dir, NAV.buttonRepeatZoom));
  // 左轉為正（方位角加），右轉為負；傾斜上為正（視角更平）
  for (const [id, dir] of [["#btn-rot-left", 1], ["#btn-rot-right", -1]]) hold($(id), () => onRotate(dir * NAV.buttonRotate), () => onRotate(dir * NAV.buttonRepeatRotate));
  for (const [id, dir] of [["#btn-tilt-up", 1], ["#btn-tilt-down", -1]]) hold($(id), () => onTilt(dir * NAV.buttonTilt), () => onTilt(dir * NAV.buttonRepeatTilt));
  // 旋轉與傾斜群組：工具列的展開鈕開合
  const viewBtn = $("#btn-view");
  const viewPad = $("#view-pad");
  const setView = (open) => {
    viewPad.hidden = !open;
    viewBtn.setAttribute("aria-expanded", String(open));
  };
  viewBtn.addEventListener("click", () => setView(viewPad.hidden));
  document.addEventListener("keydown", (e) => e.key === "Escape" && !viewPad.hidden && setView(false));
  // 手機工具列：預設收合成一顆選單鈕（桌機該鈕隱藏、內容常駐）；每次載入都收合，不記憶
  const tools = $(".tools");
  const toolsBtn = $("#btn-tools-toggle");
  const toolsOpen = () => tools.dataset.open === "1";
  const setTools = (open) => {
    tools.dataset.open = open ? "1" : "0";
    toolsBtn.setAttribute("aria-expanded", String(open));
    if (!open) setView(false);
  };
  toolsBtn.addEventListener("click", () => setTools(!toolsOpen()));
  // 會開別的面板或移動鏡頭的按鈕按下後收合；放大縮小、旋轉傾斜、指北針、亮色、語言可連按，不收合
  const COLLAPSE_AFTER = new Set(["btn-home", "btn-routes", "btn-stamps", "btn-login", "btn-help"]);
  tools.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b && COLLAPSE_AFTER.has(b.id) && toolsOpen()) setTools(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !toolsOpen()) return;
    setTools(false);
    toolsBtn.focus();
  });
  // capture：不論地圖自己的 pointerdown 是否攔截，都先收合；不阻止事件，地圖拖曳照常
  $("#stage").addEventListener("pointerdown", () => toolsOpen() && setTools(false), true);
  const setOpen = (open) => {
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
      onTime(p.id);
      setOpen(false);
    });
    seg.appendChild(b);
  }
  // 模擬星期：預設今天；選別天時，營業判斷（hours-core.js 的 taipeiWeekday）改用該天，網址帶 ?day=1..7（1 為週一）可分享
  const dayT = (k) => DAY_TEXT[k][EN ? 1 : 0];
  const todayWd = taipeiWeekday(new Date());
  const dayWrap = document.createElement("label");
  dayWrap.className = "day-sel";
  const dayLab = document.createElement("span");
  dayLab.textContent = dayT("label");
  const daySel = document.createElement("select");
  daySel.id = "day-sel";
  daySel.setAttribute("aria-label", dayT("aria"));
  daySel.title = dayT("aria");
  for (let d = 0; d < 7; d++) {
    const o = document.createElement("option");
    o.value = dayParamOf(d);
    o.textContent = weekdayName(d) + (d === todayWd ? dayT("today") : "");
    daySel.appendChild(o);
  }
  daySel.value = dayParamOf(todayWd);
  dayWrap.append(dayLab, daySel);
  seg.appendChild(dayWrap);
  let curMode = "live";
  let simDay = null; // 模擬的星期（0 至 6）；null 為今天
  let lastClock = "";
  let baseLabel = "";
  // 手機時間膠囊放不下額外文字：模擬星期時，把時段名換成星期名（時間仍在右側）
  const paintLabel = () => (ttLabel.textContent = simDay === null ? baseLabel : weekdayName(simDay));
  let lastLive = true;
  const dayTag = () => (simDay === null ? "" : ` · ${weekdayName(simDay)}`);
  const paintClock = (text, live) => {
    $("#clock").textContent = text;
    ttTime.textContent = text;
    $("#clock-tag").textContent = (live && simDay === null ? tr("台北現在", "Taipei now") : tr("場景時間", "Scene time")) + dayTag();
  };
  const applyDay = (d, notify) => {
    simDay = d === todayWd ? null : d;
    setSimWeekday(simDay);
    daySel.value = dayParamOf(d);
    try {
      const u = new URL(location.href);
      if (simDay === null) u.searchParams.delete("day");
      else u.searchParams.set("day", dayParamOf(simDay));
      history.replaceState(null, "", u);
    } catch {}
    paintLabel();
    paintClock(lastClock || $("#clock").textContent, lastLive);
    if (notify) onTime(curMode);
  };
  {
    const d = parseDayParam(new URLSearchParams(location.search).get("day"));
    if (d !== null) applyDay(d, false);
  }
  daySel.addEventListener("change", () => applyDay(Number(daySel.value) - 1, true));
  seg.appendChild(segNote);
  // 手機：時段列收進「時間」按鈕，點開是直排的彈出選單
  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(!seg.classList.contains("open"));
  });
  document.addEventListener("pointerdown", (e) => {
    if (seg.classList.contains("open") && !seg.contains(e.target) && !toggle.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", (e) => e.key === "Escape" && setOpen(false));
  $("#btn-home").addEventListener("click", onHome);
  const theme = $("#btn-theme");
  theme.addEventListener("click", () => onTheme(theme.dataset.dark === "1"));
  // 語言切換：重新載入並保留其他網址參數
  const lang = $("#btn-lang");
  lang.href = langUrl(EN ? "zh" : "en");
  lang.hreflang = EN ? "zh-Hant" : "en";
  lang.querySelectorAll("b").forEach((b, i) => b.classList.toggle("lang-on", EN ? i === 1 : i === 0));
  const help = $("#btn-help");
  help.innerHTML = UI_ICON.help;
  help.addEventListener("click", onHelp);
  // HUD「路線」開關：一次顯示全部推薦路線
  const routesBtn = $("#btn-routes");
  routesBtn.innerHTML = `${UI_ICON.route}<span>${tr("路線", "Routes")}</span>`;
  routesBtn.addEventListener("click", () => onRoutes(routesBtn.getAttribute("aria-pressed") !== "true"));
  // 集章（N5）：打開集章冊
  const stampsBtn = $("#btn-stamps");
  stampsBtn.innerHTML = `${UI_ICON.stamp}<span>${stText("btn")}</span>`;
  stampsBtn.addEventListener("click", () => onStamps());
  const meal = $("#meal-now");
  meal.addEventListener("click", () => meal.dataset.slot && onMeal(meal.dataset.slot));

  return {
    // 「路線」開關的狀態
    setRoutes(on) {
      routesBtn.setAttribute("aria-pressed", String(on));
      routesBtn.classList.toggle("on", on);
      const label = on ? tr("隱藏全部路線", "Hide all routes") : tr("顯示全部推薦路線", "Show all recommended routes");
      routesBtn.setAttribute("aria-label", label);
      routesBtn.title = label;
    },
    // mode：live、時段按鈕的值，或網址 ?time= 指定的分鐘數（沒有對應按鈕時，時間按鈕顯示該時刻 clock）
    setMode(mode, clock = "") {
      curMode = mode;
      for (const b of seg.querySelectorAll("button")) {
        const on = b.dataset.time === mode;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      }
      const p = TIME_PRESETS.find((x) => x.id === mode);
      baseLabel = p ? presetLabel(p) : tr("場景時間", "Scene time");
      paintLabel();
    },
    setClock(text, live) {
      lastClock = text;
      paintClock(text, live);
      lastLive = live;
    },
    // 按鈕跟著實際主題：深色顯示太陽與「亮色」，亮色顯示月亮與「暗色」
    setTheme(dark) {
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      theme.dataset.dark = dark ? "1" : "0";
      theme.innerHTML = `${dark ? ICONS.sun : ICONS.moon}<span>${dark ? tr("亮色", "Light") : tr("暗色", "Dark")}</span>`;
      theme.setAttribute("aria-label", dark ? tr("切換為亮色", "Switch to light") : tr("切換為暗色（夜晚 21 時）", "Switch to dark (night 21:00)"));
    },
    // 用餐時段鈕：slot 為 null（02:00 至 05:00）時隱藏
    setMeal(slot, n) {
      meal.hidden = !slot;
      if (!slot) {
        delete meal.dataset.slot;
        return;
      }
      meal.dataset.slot = slot;
      meal.innerHTML = `<i class="meal-dot" aria-hidden="true"></i><span class="meal-txt"><span class="meal-pre">${tr("現在是：", "Now: ")}</span><b>${slotName(slot)}${tr("時間", "")}</b></span><em>${n}</em>`;
      meal.setAttribute("aria-label", tr(`現在是${slotName(slot)}時間，${n} 個地點亮燈，點一下在清單中篩選`, `It is ${slotName(slot).toLowerCase()} time. ${n} places are lit. Tap to filter the list.`));
      meal.title = tr("在清單中篩選這個時段", "Filter the list by this time");
    },
  };
}

// ── HUD 天氣小卡（docs/STAGE4-SPEC.md 第四節第 3 條）：圖示、溫度、降雨機率、資料來源；示範模式可點開手動切換五種狀態 ──
const WX_NAME = {
  sunny: ["晴", "Sunny"],
  cloudy: ["多雲", "Cloudy"],
  overcast: ["陰", "Overcast"],
  rain: ["雨", "Rain"],
  storm: ["雷雨", "Thunderstorm"],
};
export const weatherName = (s) => (WX_NAME[s] ? WX_NAME[s][EN ? 1 : 0] : s);

export function createWeatherCard({ onPick }) {
  const box = $("#wx");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "wx-btn";
  btn.setAttribute("aria-haspopup", "true");
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-controls", "wx-menu");
  const menu = document.createElement("div");
  menu.className = "wx-menu";
  menu.id = "wx-menu";
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", tr("切換示範天氣", "Switch demo weather"));
  menu.hidden = true;
  const note = document.createElement("p");
  note.className = "wx-note";
  note.textContent = tr("示範天氣：可手動切換。接上中央氣象署資料後會顯示即時天氣。", "Demo weather: switch it by hand. Live data from the Central Weather Administration will appear once connected.");
  const opts = WEATHER.states.map((st) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.state = st;
    b.innerHTML = `${WEATHER_ICON[st]}<span>${weatherName(st)}</span>`;
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => {
      onPick(st);
      setOpen(false);
    });
    return b;
  });
  menu.append(...opts, note);
  box.append(btn, menu);
  // 窄螢幕：選單超出視窗或蓋到小地圖時才調整——左緣夾在視窗內（邊界 10 px），右緣不蓋到小地圖（兩者垂直方向重疊時）
  const fitMenu = () => {
    menu.style.left = "";
    menu.style.width = "";
    if (menu.hidden || !matchMedia("(max-width: 800px)").matches) return;
    const edge = 10;
    const mm = document.querySelector(".minimap");
    const r = mm ? mm.getBoundingClientRect() : null;
    const hitsMap = (m) => r && r.width && r.top < m.bottom && r.bottom > m.top && m.right > r.left - edge;
    const m0 = menu.getBoundingClientRect();
    if (m0.left >= edge && m0.right <= innerWidth - edge && !hitsMap(m0)) return;
    const b0 = box.getBoundingClientRect();
    menu.style.left = `${edge - b0.left}px`;
    const m = menu.getBoundingClientRect();
    const cap = hitsMap(m) ? r.left - edge - m.left : Infinity;
    const w = Math.min(m.width, innerWidth - 2 * edge, cap);
    if (w < m.width) menu.style.width = `${Math.max(w, 220)}px`;
  };
  const setOpen = (v) => {
    menu.hidden = !v;
    btn.setAttribute("aria-expanded", String(v));
    fitMenu();
  };
  window.addEventListener("resize", fitMenu);
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(menu.hidden);
  });
  document.addEventListener("pointerdown", (e) => !menu.hidden && !box.contains(e.target) && setOpen(false));
  document.addEventListener("keydown", (e) => e.key === "Escape" && setOpen(false));
  return {
    get open() {
      return !menu.hidden;
    },
    close: () => setOpen(false),
    // w：weather-source 的資料（state、temp、pop、source、fallback）
    set(w) {
      const demo = w.source === "demo";
      const src = demo ? tr("示範天氣", "Demo weather") : tr("中央氣象署", "CWA");
      const temp = w.temp === null || w.temp === undefined ? "--" : Math.round(w.temp);
      const pop = w.pop === null || w.pop === undefined ? "--" : Math.round(w.pop);
      btn.innerHTML = `<i class="wx-ic">${WEATHER_ICON[w.state]}</i><span class="wx-main"><b>${temp}°</b><small class="wx-pop">${tr("降雨", "Rain")} ${pop}%</small></span><small class="wx-src${demo ? " demo" : ""}">${src}</small>`;
      btn.setAttribute("aria-label", tr(`天氣：${weatherName(w.state)}，${temp} 度，降雨機率 ${pop}%，資料來源：${src}。點一下切換示範天氣`, `Weather: ${weatherName(w.state)}, ${temp}°C, ${pop}% chance of rain, source: ${src}. Tap to switch demo weather`));
      btn.title = tr("切換示範天氣", "Switch demo weather");
      box.dataset.state = w.state;
      for (const b of opts) {
        const on = b.dataset.state === w.state;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      }
    },
  };
}
