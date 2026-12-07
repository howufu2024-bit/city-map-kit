// 右側清單側欄（docs/STAGE3-SPEC.md 第二節）：預設收合成搜尋膠囊加「今天吃什麼？」，點搜尋或展開鈕才展開（桌機寬 318 px）；
// 手機是 bottom sheet。搜尋（120 ms 防抖）、篩選 chips（組內「或」、組間「且」）、三個分頁（全部、分區、精選地標）、
// 清單項目（類別圖示、名稱、區名、價位、summary、「現在適合」綠點），滑鼠停留時地圖高亮，點選時飛過去開詳情卡。
// 階段 4B：第四個分頁「路線」（推薦路線清單與路線卡，依序列出停靠點）；下雨時「全部」分頁室內景點排前面並顯示提示。
import { PANEL, DISTRICT_ORDER, RENDER } from "./config.js";
import { tr, EN, catName, slotName, SLOT_IDS, FOOD_CATS, SPOT_CATS, districtName, poiName, summaryOf, openText, vText as V } from "./i18n.js";
import { emptyFilter, isActive, matches, slotsOf } from "./filter.js";
import { isConfirmedOpen } from "./hours-core.js";
import { categoryIcon, UI_ICON } from "./icons.js";
import { createSheet, isMobile } from "./engine/sheet.js";
import { fmtMin, toMin, leaveMin } from "./itinerary-core.js";
import { visitDateText } from "./visits-core.js";

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function createPanel({ entries, favs, getCenter, onPick, onHover, onDraw, onChange, onSheet, routes = null, routeStops = null, onRoute = () => {}, islands = [], getOpen = () => null, visits = null }) {
  const app = document.getElementById("app");
  const f = emptyFilter();
  let nowSlot = null;
  let tab = "all";
  let open = false;
  let result = entries;
  let resultIds = null;
  let rain = false;
  let routeSel = null;
  const byId = new Map(entries.map((e) => [e.p.id, e]));

  // ── 結構 ──
  const box = el("section", "panel");
  box.id = "panel";
  box.setAttribute("aria-label", tr("搜尋美食與景點", "Search food and sights"));
  const grip = el("div", "sheet-grip");
  grip.setAttribute("aria-hidden", "true");
  const head = el("div", "panel-head");
  const search = el("label", "search");
  search.innerHTML = UI_ICON.search;
  const input = el("input");
  input.type = "search";
  input.id = "q";
  input.autocomplete = "off";
  input.enterKeyHint = "search";
  input.placeholder = tr("搜尋美食景點", "Search places");
  input.setAttribute("aria-label", tr("搜尋美食、景點、地址（快捷鍵 /）", "Search food, sights, address (shortcut /)"));
  input.setAttribute("aria-controls", "panel-list");
  const clear = el("button", "search-clear");
  clear.type = "button";
  clear.hidden = true;
  clear.setAttribute("aria-label", tr("清除搜尋", "Clear search"));
  clear.innerHTML = UI_ICON.close;
  search.append(input, clear);
  const draw = el("button", "draw-btn");
  draw.type = "button";
  draw.innerHTML = UI_ICON.dice;
  draw.append(el("span", "", tr("今天吃什麼？", "What to eat?")));
  draw.setAttribute("aria-label", tr("今天吃什麼？隨機抽一家美食", "What to eat today? Draw a random place"));
  const toggle = el("button", "panel-toggle");
  toggle.type = "button";
  toggle.innerHTML = UI_ICON.chevron;
  toggle.setAttribute("aria-controls", "panel-body");
  head.append(search, draw, toggle);

  const bodyEl = el("div", "panel-body");
  bodyEl.id = "panel-body";
  // 篩選 chips
  const chips = el("div", "chips");
  const chipBtns = [];
  function chip(label, isOn, flip, html = "") {
    const b = el("button", "chip");
    b.type = "button";
    b.innerHTML = html;
    b.append(el("span", "", label));
    b.addEventListener("click", () => {
      flip();
      apply();
    });
    chipBtns.push(() => {
      const on = isOn();
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
    return b;
  }
  // 以鍵名取目前的 Set（清除篩選時會換成新的 Set）
  const toggleIn = (key, v) => () => (f[key].has(v) ? f[key].delete(v) : f[key].add(v));
  const group = (title, nodes, cls = "") => {
    const g = el("div", `chip-group ${cls}`);
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", title);
    g.append(el("span", "chip-title", title), ...nodes);
    return g;
  };
  chips.append(
    group(tr("種類", "Type"), [
      chip(tr("美食", "Food"), () => f.kinds.has("food"), toggleIn("kinds", "food")),
      chip(tr("景點", "Sights"), () => f.kinds.has("spot"), toggleIn("kinds", "spot")),
      chip(tr("室內", "Indoor"), () => f.indoor, () => (f.indoor = !f.indoor), `<i class="chip-dot rain"></i>`),
      chip(tr("只看收藏", "Saved only"), () => f.favs, () => (f.favs = !f.favs), `<i class="chip-dot heart"></i>`),
    ]),
    group(tr("時段", "Time"), [
      chip(tr("現在營業中", "Open now"), () => f.openNow, () => (f.openNow = !f.openNow), `<i class="chip-dot open"></i>`),
      ...SLOT_IDS.map((s) => chip(slotName(s), () => f.slots.has(s), toggleIn("slots", s))),
    ])
  );
  const more = el("details", "chip-more");
  const moreSum = el("summary", "", tr("更多篩選：類別、價位", "More filters: category, price"));
  more.append(
    moreSum,
    group(tr("美食類別", "Food type"), FOOD_CATS.map((c) => chip(catName(c), () => f.cats.has(c), toggleIn("cats", c), categoryIcon(c, "ic sm"))), "cats"),
    group(tr("景點類別", "Sight type"), SPOT_CATS.map((c) => chip(catName(c), () => f.cats.has(c), toggleIn("cats", c), categoryIcon(c, "ic sm"))), "cats"),
    group(tr("價位", "Price"), [1, 2, 3, 4].map((n) => chip("$".repeat(n), () => f.prices.has(n), toggleIn("prices", n))))
  );
  chips.append(more);

  // 分頁
  const tabs = el("div", "tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", tr("清單分頁", "List tabs"));
  const TABS = [
    ["all", tr("全部", "All")],
    ["district", tr("分區", "Districts")],
    ["featured", tr("精選地標", "Landmarks")],
    ["routes", tr("路線", "Routes")],
  ];
  const tabBtns = TABS.map(([id, label]) => {
    const b = el("button", "tab", label);
    b.type = "button";
    b.id = `tab-${id}`;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-controls", "panel-list");
    b.addEventListener("click", () => {
      tab = id;
      renderList();
    });
    tabs.append(b);
    return b;
  });
  const status = el("div", "result-line");
  status.setAttribute("aria-live", "polite");
  const count = el("span", "result-count");
  const reset = el("button", "result-reset", tr("清除篩選", "Clear filters"));
  reset.type = "button";
  reset.addEventListener("click", () => clearAll());
  status.append(count, reset);
  const list = el("div", "list");
  list.id = "panel-list";
  list.setAttribute("role", "tabpanel");
  bodyEl.append(chips, tabs, status, list);
  box.append(grip, head, bodyEl);
  app.appendChild(box);

  // 手機：頁尾移進 sheet 最底部（不再浮在畫面底緣和 sheet、詳情卡重疊）；桌機移回 #app 維持浮動
  const foot = document.querySelector(".foot");
  const placeFoot = () => {
    if (!foot) return;
    const home = isMobile() ? box : app;
    if (foot.parentElement !== home) home.appendChild(foot);
  };
  placeFoot();
  matchMedia(RENDER.mobileQuery).addEventListener("change", placeFoot);

  // 手機：拉到第一段（18%）等於收合，拉高等於展開
  const sheet = createSheet(box, {
    grab: box,
    start: 0,
    onChange: (l, h) => {
      if (isMobile() && open !== l > 0) sync(l > 0);
      if (onSheet) onSheet("panel", l, h);
    },
  });

  // ── 開合 ──
  function sync(v) {
    open = v;
    box.classList.toggle("open", v);
    app.classList.toggle("panel-open", v);
    toggle.setAttribute("aria-expanded", String(v));
    const label = v ? tr("收合清單", "Collapse list") : tr("展開清單", "Expand list");
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
    bodyEl.inert = !v && !isMobile();
    if (v) renderList();
  }
  function setOpen(v) {
    sync(v);
    if (isMobile()) {
      if (v && sheet.level === 0) sheet.set(1);
      if (!v && sheet.level !== 0) sheet.set(0);
    }
  }
  toggle.addEventListener("click", () => setOpen(!open));
  input.addEventListener("focus", () => !open && setOpen(true));
  search.addEventListener("pointerdown", () => !open && setOpen(true));

  // ── 搜尋（防抖） ──
  let timer = 0;
  input.addEventListener("input", () => {
    if (!open) setOpen(true);
    clear.hidden = !input.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      f.q = input.value;
      apply();
    }, PANEL.debounceMs);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(timer);
      f.q = input.value;
      apply();
      list.querySelector(".item")?.focus();
    }
  });
  clear.addEventListener("click", () => {
    input.value = "";
    clear.hidden = true;
    f.q = "";
    apply();
    input.focus();
  });
  draw.addEventListener("click", () => onDraw());

  // ── 篩選套用 ──
  function apply() {
    const active = isActive(f);
    result = active ? entries.filter((e) => matches(e.d, f, favs.set, e.hay, getOpen(e.p.id))) : entries;
    resultIds = active ? new Set(result.map((e) => e.p.id)) : null;
    for (const s of chipBtns) s();
    const n = [f.kinds.size, f.cats.size, f.prices.size, f.indoor ? 1 : 0, f.slots.size, f.favs ? 1 : 0, f.openNow ? 1 : 0].reduce((a, b) => a + b, 0);
    moreSum.dataset.count = f.cats.size + f.prices.size ? String(f.cats.size + f.prices.size) : "";
    box.classList.toggle("filtered", active);
    reset.hidden = n === 0 && !f.q.trim();
    renderList();
    onChange(resultIds);
  }
  function clearAll() {
    Object.assign(f, emptyFilter());
    input.value = "";
    clear.hidden = true;
    apply();
  }

  // ── 清單 ──
  function item(e) {
    const { p, d } = e;
    const b = el("button", "item");
    b.type = "button";
    b.dataset.id = p.id;
    b.innerHTML = categoryIcon(p.category);
    const main = el("span", "it-main");
    const name = el("b", "it-name", poiName(p, d));
    const meta = el("span", "it-meta");
    meta.append(document.createTextNode(districtName(p.district)));
    if (d?.price_level) meta.append(el("span", "it-price", "$".repeat(d.price_level)));
    if (p.featured) meta.append(el("span", "it-badge", tr("地標", "Landmark")));
    main.append(name, meta);
    // 「現在營業中」篩選開啟時，每筆標示營業狀態（未確認的保留顯示但標示出來）
    if (f.openNow) {
      const t = openText(getOpen(p.id));
      meta.append(el("span", `it-open ${t.cls}`, t.detail ? `${t.label} · ${t.detail}` : t.label));
    }
    if (summaryOf(d)) main.append(el("span", "it-sum", summaryOf(d)));
    b.append(main);
    if (nowSlot && slotsOf(d).includes(nowSlot)) {
      const now = el("i", "now");
      now.title = tr("現在適合", "Good right now");
      b.append(now, el("span", "sr", tr("，現在適合", ", good right now")));
    }
    if (favs.has(p.id)) b.classList.add("fav");
    b.addEventListener("click", () => onPick(p.id));
    b.addEventListener("mouseenter", () => onHover(p.id));
    b.addEventListener("mouseleave", () => onHover(null));
    b.addEventListener("focus", () => onHover(p.id));
    b.addEventListener("blur", () => onHover(null));
    return b;
  }
  function empty() {
    const box = el("div", "empty");
    box.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="28" cy="28" r="17" fill="#fff3d6" stroke="#f3c65e" stroke-width="4"/><path d="m41 41 12 12" stroke="#f3c65e" stroke-width="6" stroke-linecap="round"/><circle cx="22" cy="26" r="2.4" fill="#6d5a50"/><circle cx="34" cy="26" r="2.4" fill="#6d5a50"/><path d="M23 35c3-2.4 7-2.4 10 0" stroke="#6d5a50" stroke-width="2.4" fill="none" stroke-linecap="round"/></svg>`;
    const q = f.q.trim();
    box.append(el("b", "", q ? tr(`找不到「${q}」`, `Nothing found for "${q}"`) : tr("沒有符合條件的地點", "No places match these filters")));
    box.append(el("p", "", tr("換個關鍵字，或清除部分篩選試試看。", "Try another keyword or clear some filters.")));
    const b = el("button", "chip on", tr("清除搜尋與篩選", "Clear search and filters"));
    b.type = "button";
    b.addEventListener("click", clearAll);
    box.append(b);
    return box;
  }
  let sortedAt = null;
  function renderList() {
    tabBtns.forEach((b, i) => {
      const on = TABS[i][0] === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    list.setAttribute("aria-labelledby", `tab-${tab}`);
    box.classList.toggle("tab-routes", tab === "routes");
    if (tab === "routes") {
      const nDay = routes ? routes.filter((r) => r.day).length : 0;
      const n = routes ? routes.filter((r) => !r.day && !r.user).length : 0;
      count.textContent = routeSel
        ? routeSel.user
          ? tr(`使用者行程：${routeSel.name}`, `User trip: ${routeSel.name_en}`)
          : tr(`${routeSel.day ? "一日行程" : "推薦路線"}：${routeSel.name}`, `${routeSel.day ? "Day plan" : "Route"}: ${routeSel.name_en}`)
        : nDay
          ? tr(`推薦路線 ${n} 條、一日行程 ${nDay} 條`, `${n} routes, ${nDay} day plans`)
          : tr(`推薦路線 ${n} 條`, `${n} recommended routes`);
      if (!open && !isMobile()) return;
      renderRoutes();
      return;
    }
    count.textContent = tr(`符合 ${result.length} 筆`, `${result.length} places`);
    count.dataset.n = String(result.length);
    if (!open && !isMobile()) return;
    list.replaceChildren();
    if (!result.length) {
      list.append(empty());
      return;
    }
    if (tab === "all") {
      const c = getCenter();
      sortedAt = { x: c.x, z: c.z };
      // 下雨時室內景點（indoor = true）排前面，同一組內依距離畫面中心由近到遠
      const wet = (e) => (rain && e.d?.indoor !== true ? 1 : 0);
      // 「現在營業中」開啟時，確定營業的排在營業時間未確認的前面
      const unc = (e) => (f.openNow && !isConfirmedOpen(getOpen(e.p.id)) ? 1 : 0);
      const sorted = result.slice().sort((a, b) => wet(a) - wet(b) || unc(a) - unc(b) || (a.p.wx - c.x) ** 2 + (a.p.wz - c.z) ** 2 - ((b.p.wx - c.x) ** 2 + (b.p.wz - c.z) ** 2));
      const frag = document.createDocumentFragment();
      if (rain) {
        const tip = el("p", "rain-tip");
        tip.setAttribute("role", "note");
        tip.innerHTML = `<i aria-hidden="true"></i>`;
        tip.append(el("span", "", tr("下雨了，推薦室內景點", "It is raining. Indoor places come first.")));
        frag.append(tip);
      }
      for (const e of sorted) frag.append(item(e));
      list.append(frag);
    } else if (tab === "district") {
      // 兩層：島 → 區（獨立小島只有一區，直接列出景點；目前 11 座島都有多區），各層顯示符合篩選的筆數；展開時才產生清單項目
      const by = new Map(DISTRICT_ORDER.map((n) => [n, []]));
      for (const e of result) by.get(e.p.district)?.push(e);
      const group = (cls, name, arr, fill) => {
        const det = el("details", cls);
        const sum = el("summary");
        sum.append(el("span", "", districtName(name)), el("b", "dcount", String(arr.length)));
        det.append(sum);
        if (!arr.length) det.classList.add("zero");
        det.addEventListener("toggle", () => {
          if (det.open && det.childElementCount === 1) fill(det);
        });
        return det;
      };
      for (const isl of islands) {
        const arr = isl.districts.flatMap((n) => by.get(n) ?? []);
        if (isl.single) {
          list.append(group("district", isl.name, arr, (det) => arr.forEach((e) => det.append(item(e)))));
          continue;
        }
        list.append(
          group("district island", isl.name, arr, (det) => {
            for (const n of isl.districts) {
              const sub = by.get(n) ?? [];
              det.append(group("district sub", n, sub, (d2) => sub.forEach((e) => d2.append(item(e)))));
            }
          })
        );
      }
    } else {
      const fe = result.filter((e) => e.p.featured);
      if (!fe.length) list.append(empty());
      for (const e of fe) list.append(item(e));
    }
  }
  // ── 路線分頁：推薦路線清單；選取後顯示路線卡（依序列出停靠點，點停靠點選取該景點） ──
  // 數字路英文名（通用拼音，與道路名牌 data/geo/road-en.json 一致）
  const ROAD_EN = { 一心: "Yisin", 二聖: "Ersheng", 三多: "Sanduo", 四維: "Sihwei", 五福: "Wufu", 六合: "Liouhe", 七賢: "Cisian", 八德: "Bade", 九如: "Jiouru", 十全: "Shihcyuan" };
  const roadName = (r) => (EN ? `${ROAD_EN[r.replace(/路$/, "")] ?? r} Rd.` : r);
  const hours = (m) => (m % 60 ? (m / 60).toFixed(1) : String(m / 60));
  function routeMeta(r, nStops) {
    const meta = el("span", "rt-meta");
    // 使用者行程（r.user）沒有用餐時段，停留時間有填才顯示總時數
    if (r.time.length) meta.append(el("span", "", r.time.map(slotName).join(tr("、", ", "))));
    if (!r.user || r.minutes) meta.append(el("span", "", tr(`約 ${hours(r.minutes)} 小時`, `About ${hours(r.minutes)} h`)));
    meta.append(el("span", "", tr(`${nStops} 站`, `${nStops} stops`)));
    return meta;
  }
  const stopCount = (r) => routeStops(r).filter((s) => s.type === "poi").length;
  function routeItem(r) {
    const b = el("button", "rt-item");
    b.type = "button";
    b.dataset.route = r.id;
    b.style.setProperty("--rc", r.color);
    b.append(el("i", "rt-bar"));
    const main = el("span", "rt-main");
    main.append(el("b", "rt-name", EN ? r.name_en : r.name), el("span", "rt-intro", EN ? r.intro_en : r.intro));
    if (r.day) main.append(el("span", "rt-aud", EN ? r.audience_en : r.audience));
    main.append(r.day ? dayMeta(r) : routeMeta(r, stopCount(r)));
    b.append(main);
    b.addEventListener("click", () => setRoute(r.id, true));
    return b;
  }
  function routeCard(r) {
    const card = el("div", "rt-card");
    card.style.setProperty("--rc", r.color);
    const back = el("button", "rt-back");
    back.type = "button";
    back.innerHTML = UI_ICON.back;
    back.append(el("span", "", tr("全部路線", "All routes")));
    back.setAttribute("aria-label", tr("結束這條路線，回到全部路線", "End this route and go back to all routes"));
    back.addEventListener("click", () => setRoute(null, true));
    const h = el("h3", "rt-title", EN ? r.name_en : r.name);
    h.tabIndex = -1;
    card.append(back, h, el("p", "rt-desc", EN ? r.intro_en : r.intro));
    if (r.day) return dayCard(card, r);
    card.append(routeMeta(r, stopCount(r)));
    const ol = el("ol", "rt-stops");
    let n = 0;
    for (const s of routeStops(r)) {
      const li = el("li");
      if (s.type === "poi") {
        n++;
        const e = byId.get(s.id);
        const b = el("button", "rt-stop");
        b.type = "button";
        b.dataset.id = s.id;
        b.append(el("span", "rt-no", String(n)));
        const txt = el("span", "rt-txt");
        txt.append(el("b", "", e ? poiName(e.p, e.d) : s.id));
        const sub = [e ? districtName(e.p.district) : "", s.road ? roadName(s.road) : "", e ? catName(e.p.category) : ""].filter(Boolean).join(" · ");
        txt.append(el("small", "", sub));
        // 使用者行程：有填建議抵達時間與停留分鐘時顯示
        const us = r.userStops?.[n - 1];
        if (us && (us.arrive || us.stay)) {
          const parts = [us.arrive && tr(`建議 ${us.arrive} 抵達`, `Arrive ${us.arrive}`), us.stay && tr(`停留 ${us.stay} 分鐘`, `stay ${us.stay} min`)].filter(Boolean);
          txt.append(el("small", "rt-user-time", parts.join(tr("，", ", "))));
        }
        b.append(txt);
        b.addEventListener("click", () => onPick(s.id));
        b.addEventListener("mouseenter", () => onHover(s.id));
        b.addEventListener("mouseleave", () => onHover(null));
        b.addEventListener("focus", () => onHover(s.id));
        b.addEventListener("blur", () => onHover(null));
        li.append(b);
      } else if (s.type === "ferry") {
        li.className = "rt-ferry";
        li.innerHTML = UI_ICON.ferry;
        li.append(el("span", "", tr("搭渡輪：鼓山輪渡站 → 旗津輪渡站（約 5 分鐘）", "Ferry: Gushan Pier → Cijin Pier (about 5 min)")));
      } else {
        li.className = "rt-pass";
        li.append(el("span", "rt-no", tr("過", "via")), el("span", "", tr(`路過 ${s.road}${s.note ? `：${s.note}` : ""}`, `Passing ${s.road ? roadName(s.road) : ""}${s.note ? `: ${s.note}` : ""}`)));
      }
      ol.append(li);
    }
    card.append(ol);
    return card;
  }
  // ── 一日行程（N3）：路線卡改成時間表（每站建議抵達、停留，站間交通方式與估計分鐘，用餐時段，營業時間狀態，參考來源） ──
  const MODE = {
    walk: ["步行", "Walk"], metro: ["捷運", "Metro"], lrt: ["輕軌", "Light rail"], ferry: ["渡輪", "Ferry"],
    drive: ["開車或計程車", "Drive or taxi"], bus: ["公車", "Bus"], hsr: ["高鐵", "High-speed rail"],
  };
  const modeName = (m) => (MODE[m] ? MODE[m][EN ? 1 : 0] : m);
  const mealName = (m) => (m === "snack" ? tr("點心", "Snack") : slotName(m));
  function dayMeta(r) {
    const meta = el("span", "rt-meta");
    const last = r.schedule[r.schedule.length - 1];
    meta.append(el("span", "", `${r.schedule[0].arrive}–${fmtMin(leaveMin(last))}`), el("span", "", tr(`約 ${hours(r.minutes)} 小時`, `About ${hours(r.minutes)} h`)), el("span", "", tr(`${r.schedule.length} 站`, `${r.schedule.length} stops`)));
    // 到場集章進度（visits.js）：集滿顯示「已集滿」，否則「已蓋 n/N」
    const vr = visits?.routeById(r.id);
    if (vr) {
      const st = visits.state(vr);
      meta.append(el("span", `rt-vis${st.earned || st.complete ? " done" : ""}`, st.earned || st.complete ? `✓ ${V("chipDone")}` : V("chip", { done: st.done, total: st.total })));
    }
    return meta;
  }
  function legLine(f, first) {
    const li = el("li", "rt-leg");
    const lab = f.label ? (EN ? f.label_en : f.label) : "";
    let txt;
    if (first) txt = f.min > 0 ? tr(`出發：${lab}，${modeName(f.mode)}約 ${f.min} 分鐘（估計）`, `Start: ${lab}, ${modeName(f.mode)} about ${f.min} min (estimate)`) : tr(`出發：${lab}`, `Start: ${lab}`);
    else txt = tr(`${modeName(f.mode)}約 ${f.min} 分鐘（估計）`, `${modeName(f.mode)} about ${f.min} min (estimate)`);
    li.dataset.mode = f.mode;
    if (f.mode === "ferry") li.innerHTML = UI_ICON.ferry;
    li.append(el("span", "", txt));
    return li;
  }
  function dayCard(card, r) {
    card.append(el("p", "rt-aud", EN ? r.audience_en : r.audience), dayMeta(r));
    card.append(el("p", "rt-wd", tr(`建議出遊日：${r.weekdays_note}`, `Suggested days: ${r.weekdays_note_en}`)));
    const vr = visits?.routeById(r.id);
    if (vr) {
      const st = visits.state(vr);
      const prog = el("div", "rt-prog");
      const top = el("p", "rt-prog-t");
      top.append(el("b", "", V("progress", { done: st.done, total: st.total })));
      if (st.earned) top.append(el("span", "rt-vis done", st.extra ? `✓ ${V("routeDoneExtra", { date: visitDateText(st.doneAt), n: st.extra })}` : `✓ ${V("routeDone", { date: visitDateText(st.doneAt) })}`));
      const bar = el("span", "rt-prog-bar");
      const fill = el("i");
      fill.style.width = `${st.total ? Math.round((st.done / st.total) * 100) : 0}%`;
      bar.append(fill);
      prog.append(top, bar);
      if (!st.earned) prog.append(el("p", "rt-prog-h", V("progressHint")));
      card.append(prog);
    }
    const ol = el("ol", "rt-stops rt-sched");
    r.schedule.forEach((s, i) => {
      if (s.from && (i > 0 || s.from.label)) ol.append(legLine(s.from, i === 0));
      const e = byId.get(s.poi);
      const li = el("li");
      const b = el("button", "rt-stop");
      b.type = "button";
      b.dataset.id = s.poi;
      b.append(el("span", "rt-no", String(i + 1)));
      const txt = el("span", "rt-txt");
      const t = el("span", "rt-time");
      t.append(el("b", "", `${s.arrive}–${fmtMin(leaveMin(s))}`), el("span", "", tr(`建議停留 ${s.stay} 分鐘`, `${s.stay} min suggested`)));
      txt.append(t);
      const nm = EN ? s.name_en || (e ? poiName(e.p, e.d) : s.poi) : e ? poiName(e.p, e.d) : s.poi;
      txt.append(el("b", "rt-sname", nm));
      txt.append(el("small", "", [e ? districtName(e.p.district) : "", e ? catName(e.p.category) : ""].filter(Boolean).join(" · ")));
      const tags = el("span", "rt-tags");
      if (visits) {
        const v = visits.get(s.poi);
        li.classList.toggle("stamped", !!v);
        tags.append(el("span", `rt-tag visit${v ? " on" : ""}`, v ? `✓ ${V("stopVisited", { date: visitDateText(v.t) })}` : V("stopNone")));
      }
      if (s.meal) {
        const m = toMin(s.arrive);
        tags.append(el("span", "rt-tag meal", `${mealName(s.meal)} ${fmtMin(m)}`));
      }
      if (s.hours !== "confirmed") tags.append(el("span", "rt-tag warn", tr("營業時間未確認", "Opening hours unconfirmed")));
      if (tags.childElementCount) txt.append(tags);
      if (s.tip) txt.append(el("span", "rt-tip", EN ? s.tip_en : s.tip));
      b.append(txt);
      b.addEventListener("click", () => onPick(s.poi));
      b.addEventListener("mouseenter", () => onHover(s.poi));
      b.addEventListener("mouseleave", () => onHover(null));
      b.addEventListener("focus", () => onHover(s.poi));
      b.addEventListener("blur", () => onHover(null));
      li.append(b);
      ol.append(li);
    });
    card.append(ol);
    const foot = el("div", "rt-foot");
    foot.append(el("p", "", tr("停留時間與交通時間都是估計值，實際依當天狀況調整；營業時間以店家公告為準。", "Stay and travel times are estimates; adjust on the day. Check opening hours with each venue.")));
    if (r.unmatched_note) foot.append(el("p", "", EN ? r.unmatched_note_en : r.unmatched_note));
    foot.append(el("h4", "", tr("參考來源", "Sources")));
    const ul = el("ul");
    for (const s of r.sources) {
      const a = el("a", "", EN ? s.name_en : s.name);
      a.href = s.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      const li = el("li");
      li.append(a);
      ul.append(li);
    }
    foot.append(ul);
    card.append(foot);
    return card;
  }
  function renderRoutes() {
    list.replaceChildren();
    if (!routes || !routeStops) {
      list.append(el("p", "rt-empty", tr("路線資料無法載入，請重新整理頁面", "Route data could not be loaded. Please reload.")));
      return;
    }
    if (routeSel) {
      list.append(routeCard(routeSel));
      return;
    }
    for (const r of routes) if (!r.day && !r.user) list.append(routeItem(r));
    const mine = routes.filter((r) => r.user);
    if (mine.length) {
      list.append(el("h3", "rt-sec", tr("使用者行程", "User trip")));
      for (const r of mine) list.append(routeItem(r));
    }
    const days = routes.filter((r) => r.day);
    if (days.length) {
      list.append(el("h3", "rt-sec", tr("一日行程（含時間表）", "Day plans (with timetable)")));
      for (const r of days) list.append(routeItem(r));
    }
  }
  // 選取或取消路線（user：由清單操作觸發時，焦點移到路線卡標題或回到清單）
  function setRoute(id, user = false) {
    const r = routes?.find((x) => x.id === id) || null;
    if (r === routeSel && !user) return;
    routeSel = r;
    if (r) tab = "routes";
    renderList();
    list.scrollTop = 0;
    onRoute(r ? r.id : null);
    if (user) (r ? list.querySelector(".rt-title") : list.querySelector(`.rt-item`))?.focus({ preventScroll: true });
  }

  // 「全部」分頁：鏡頭移動一段距離後重排（滑鼠停在清單上時不重排，避免項目跳動）
  setInterval(() => {
    const focusInList = list.contains(document.activeElement);
    if (!open || tab !== "all" || !sortedAt || box.matches(":hover") || focusInList) return;
    const c = getCenter();
    if (Math.hypot(c.x - sortedAt.x, c.z - sortedAt.z) > PANEL.resortDist) renderList();
  }, PANEL.resortMs);
  favs.on(() => {
    if (f.favs) apply();
    else renderList();
  });

  setOpen(false);
  renderList();

  return {
    el: box,
    sheet,
    get open() {
      return open;
    },
    setOpen,
    focusSearch() {
      setOpen(true);
      if (isMobile() && sheet.level < 2) sheet.set(2);
      input.focus();
      input.select();
    },
    // Esc：有文字先清除，沒有文字就收合並離開搜尋框
    escape() {
      if (input.value) {
        input.value = "";
        clear.hidden = true;
        f.q = "";
        apply();
        return true;
      }
      if (open) {
        setOpen(false);
        if (box.contains(document.activeElement)) document.activeElement.blur();
        return true;
      }
      return false;
    },
    // HUD「現在是：午餐時間」：在側欄套用該時段篩選
    applySlot(s) {
      f.slots = new Set([s]);
      apply();
      setOpen(true);
    },
    // 下雨：「全部」分頁室內景點排前面並顯示提示
    setRain(v) {
      if (v === rain) return;
      rain = v;
      if (tab === "all") renderList();
    },
    get rain() {
      return rain;
    },
    setRoute,
    // 到場蓋章後：路線分頁開著時重畫（保留捲動位置），進度與每站標示即時更新
    refreshVisits() {
      if (tab !== "routes") return;
      const keep = list.scrollTop;
      renderList();
      list.scrollTop = keep;
    },
    get route() {
      return routeSel;
    },
    get tab() {
      return tab;
    },
    showTab(id) {
      tab = id;
      renderList();
    },
    get ids() {
      return resultIds;
    },
    // 營業狀態重算後（每分鐘或模擬時間改變）：篩選開啟時重新篩選，否則什麼都不用做
    refreshOpen() {
      if (f.openNow) apply();
    },
    setNowSlot(s) {
      if (s === nowSlot) return;
      nowSlot = s;
      renderList();
    },
    get filter() {
      return f;
    },
    get result() {
      return result;
    },
    get active() {
      return isActive(f);
    },
    // 清除全部篩選與搜尋字（抽籤對話框的「清除篩選」走這裡，與結果列的「清除篩選」同一個機制）
    clearFilters: clearAll,
  };
}
