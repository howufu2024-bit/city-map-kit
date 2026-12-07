// 今天吃什麼（docs/STAGE3-SPEC.md 第五節；第二版見 doc/design-draw-v2-20261125.md）：從側欄篩選結果中隨機抽 1 家（mulberry32，種子為時間戳）。
// 第二版在對話框內加起點（畫面中心、我的位置、行政區）、範圍（500 m、1 km、3 km、不限、只抽這一區）、種類（美食、景點、都抽）三組抽籤專屬條件，
// 其他條件一律沿用側欄篩選；抽之前顯示符合家數，0 家時只放寬距離，同一組條件下不重複。純函式在 draw-core.js。
// 演出是約 900 ms 的翻牌，翻完鏡頭飛過去並開詳情卡；reduced-motion 時直接顯示結果。抽到後可「再抽一次」。
// 隱私：定位只在使用者按下「我的位置」時取一次，座標只留在對話框開著的這段時間的記憶體，不存、不傳、不寫 console。
import { PANEL, DRAW, DISTRICT_ORDER } from "./config.js";
import { SITE } from "./site.js";
import { mulberry32 } from "./rand.js";
import { tr, catName, districtName, poiName, summaryOf, slotName, kindName, FOOD_CATS, SPOT_CATS } from "./i18n.js";
import { categoryIcon, UI_ICON } from "./icons.js";
import { isActive } from "./filter.js";
import { isConfirmedOpen } from "./hours-core.js";
import { distanceParts } from "./visits-core.js";
import { getPosition } from "./visits.js";
import { DISTRICT_ONLY, centerOrigin, districtOrigin, positionOrigin, distanceFrom, resolveCandidates, createNoRepeat, conditionKey } from "./draw-core.js";

const STILL = matchMedia("(prefers-reduced-motion: reduce)");

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const TITLES = {
  food: () => tr("今天吃什麼？", "What to eat today?"),
  spot: () => tr("今天去哪裡？", "Where to go today?"),
  both: () => tr("抽一個去處", "Pick a place"),
};
const KIND_WORD = {
  food: () => tr("美食", "food places"),
  spot: () => tr("景點", "sights"),
  both: () => tr("去處", "places"),
};
const GEO_FAIL = {
  denied: () => tr("瀏覽器封鎖了本網站的定位權限，請在網站設定把位置改成允許後再試。", "Your browser is blocking location access for this site. Allow Location in the site settings and try again."),
  timeout: () => tr("等了 15 秒還沒有取得位置，請到收訊較好的地方再試一次。", "Could not get your location within 15 seconds. Try again somewhere with a better signal."),
  insecure: () => tr("定位只能在 https 加密連線下使用。", "Location only works over an encrypted https connection."),
  unsupported: () => tr("這個瀏覽器不支援定位。", "This browser does not support location."),
  unavailable: () => tr("目前無法取得位置，請確認裝置的定位服務已開啟。", "Your location is not available right now. Make sure location services are turned on."),
};

const rangeText = (m) => (m === Infinity ? tr("不限", "Any distance") : m >= 1000 ? `${m / 1000} km` : `${m} m`);

// 篩選的比對字串（Set 排序後再比對），條件一變不重複紀錄就清空
function filterSig(f) {
  const s = (set) => [...set].sort();
  return [f.q.trim(), s(f.kinds), s(f.cats), s(f.prices), f.indoor, s(f.slots), f.favs, f.openNow];
}

// 目前套用的側欄篩選，一行文字（沒有篩選回傳空字串）
function filterSummary(f) {
  const parts = [];
  if (f.q.trim()) parts.push(`“${f.q.trim()}”`);
  for (const k of f.kinds) parts.push(kindName(k));
  for (const c of f.cats) parts.push(catName(c));
  for (const p of [...f.prices].sort()) parts.push("$".repeat(p));
  if (f.indoor) parts.push(tr("室內", "Indoor"));
  for (const s of f.slots) parts.push(slotName(s));
  if (f.favs) parts.push(tr("收藏", "Favorites"));
  if (f.openNow) parts.push(tr("現在營業中", "Open now"));
  return parts.join(tr("、", ", "));
}

// getContext()：{ entries（全部條目）, list（側欄篩選結果）, filter（側欄篩選狀態）, nowSlot, center（鏡頭 target 的 { x, z }）, getOpen（id → 營業狀態） }
export function createDraw({ getContext, onResult, onClearFilters, onClose }) {
  const app = document.getElementById("app");
  const box = el("section", "draw");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "false");
  box.setAttribute("aria-labelledby", "draw-title");
  box.hidden = true;
  const title = el("h2", "draw-title", TITLES.food());
  title.id = "draw-title";
  title.tabIndex = -1;
  const close = el("button", "draw-close");
  close.type = "button";
  close.setAttribute("aria-label", tr("關閉抽籤", "Close the draw"));
  close.innerHTML = UI_ICON.close;

  // ── 抽籤專屬條件 ──
  let originMode = "center";
  let district = null;
  let range = Infinity;
  let kind = "food";
  let myPos = null;
  let locating = false;
  let locateToken = 0;
  let geoNote = "";
  const noRepeat = createNoRepeat();
  const bound = [];

  const ctrl = el("div", "draw-ctrl");
  function group(label, items) {
    const row = el("div", "draw-row");
    const lab = el("span", "draw-lab", label);
    const seg = el("div", "dseg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", label);
    for (const it of items) {
      const b = el("button", "dbtn", it.text);
      b.type = "button";
      b.addEventListener("click", it.click);
      seg.append(b);
      bound.push(() => {
        b.setAttribute("aria-pressed", String(it.on()));
        if (it.hidden) b.hidden = it.hidden();
        if (it.disabled) b.disabled = it.disabled();
      });
    }
    row.append(lab, seg);
    ctrl.append(row);
    return { row, seg };
  }
  group(tr("起點", "Start"), [
    { text: tr("畫面中心", "Screen center"), on: () => originMode === "center", click: () => setOrigin("center") },
    { text: tr("我的位置", "My location"), on: () => originMode === "me", click: () => setOrigin("me"), disabled: () => locating },
    { text: tr("行政區", "District"), on: () => originMode === "district", click: () => setOrigin("district") },
  ]);
  const pickDistrict = el("select", "draw-district");
  pickDistrict.setAttribute("aria-label", tr("選擇行政區", "Choose a district"));
  pickDistrict.addEventListener("change", () => {
    district = pickDistrict.value;
    refresh();
  });
  const selectRow = el("div", "draw-row draw-row-select");
  selectRow.hidden = true;
  selectRow.append(pickDistrict);
  ctrl.append(selectRow);
  group(tr("範圍", "Range"), [
    ...DRAW.ranges.map((m) => ({ text: rangeText(m), on: () => range === m, click: () => setRange(m) })),
    { text: tr("只抽這一區", "This district only"), on: () => range === DISTRICT_ONLY, click: () => setRange(DISTRICT_ONLY), hidden: () => originMode !== "district" },
  ]);
  group(tr("種類", "Type"), [
    { text: kindName("food"), on: () => kind === "food", click: () => setKind("food") },
    { text: kindName("spot"), on: () => kind === "spot", click: () => setKind("spot") },
    { text: tr("都抽", "Both"), on: () => kind === "both", click: () => setKind("both") },
  ]);

  const filterRow = el("div", "draw-filter");
  const filterText = el("span", "draw-filter-text");
  const clearBtn = el("button", "draw-clear", tr("清除篩選", "Clear filters"));
  clearBtn.type = "button";
  clearBtn.addEventListener("click", () => {
    onClearFilters();
    refresh();
  });
  filterRow.append(filterText, clearBtn);
  const originLine = el("p", "draw-origin");
  const originText$ = el("span", "draw-origin-text");
  const repin = el("button", "draw-clear", tr("改用目前畫面", "Use current view"));
  repin.type = "button";
  repin.addEventListener("click", () => {
    pinCenter(getContext());
    refresh();
  });
  originLine.append(originText$, repin);
  // 手機寬度：起點、範圍、種類三列收成一行摘要，點了才展開（樣式在 style.css 800 px 以下）
  const toggle = el("button", "draw-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", () => setExpanded(!box.classList.contains("expanded")));
  function setExpanded(v) {
    box.classList.toggle("expanded", v);
    toggle.setAttribute("aria-expanded", String(v));
  }
  const count = el("p", "draw-count");
  count.setAttribute("aria-live", "polite");
  const notes = el("div", "draw-notes");
  notes.setAttribute("aria-live", "polite");
  const pool = el("p", "draw-pool");
  const flip = el("div", "flip");
  const front = el("div", "face front");
  front.setAttribute("aria-hidden", "true");
  const back = el("div", "face back");
  back.setAttribute("aria-live", "polite");
  flip.append(front, back);
  const again = el("button", "draw-again");
  again.type = "button";
  again.innerHTML = UI_ICON.dice;
  again.append(el("span", "", tr("再抽一次", "Draw again")));
  box.append(close, title, toggle, ctrl, originLine, filterRow, count, notes, pool, flip, again);
  app.appendChild(box);

  let timer = 0;
  let spin = 0;
  let poll = 0;
  let shown = null;
  let returnTo = null;
  let districts = null;
  let last = { list: null, slot: null };
  // 畫面中心起點：開啟對話框、按「畫面中心」或「改用目前畫面」時擷取並固定；抽籤造成的鏡頭飛行不改變起點
  let pinned = null;
  // 最近一次抽籤當下的條件字串；之後條件不同，舊結果卡就標示為過期
  let shownKey = null;
  const pinCenter = (ctx) => {
    pinned = { x: ctx.center.x, z: ctx.center.z };
  };

  function setKind(k) {
    kind = k;
    title.textContent = TITLES[k]();
    refresh();
  }
  function setRange(r) {
    range = r;
    refresh();
  }
  function setOrigin(mode) {
    geoNote = "";
    if (mode === "me") {
      locate();
      return;
    }
    originMode = mode;
    if (mode === "center") pinCenter(getContext());
    if (mode === "district") {
      if (!district) district = districtOf(getContext());
      range = DISTRICT_ONLY;
    } else if (range === DISTRICT_ONLY) {
      range = Infinity;
    }
    refresh();
  }

  // 目前畫面中心最近那筆所在的區（在選單裡才用），否則選單第一個
  function districtOf(ctx) {
    const c = centerOrigin(ctx.entries, (pinned ?? ctx.center).x, (pinned ?? ctx.center).z);
    const d = c?.entry.p.district;
    return districts.includes(d) ? d : districts[0];
  }

  // 按下才取一次定位；失敗或不在本城都退回畫面中心並說明原因
  async function locate() {
    const token = ++locateToken;
    locating = true;
    geoNote = tr("正在取得位置…", "Getting your location…");
    render();
    let note = "";
    let pos = null;
    try {
      pos = await getPosition();
    } catch (err) {
      note = (GEO_FAIL[err?.code] || GEO_FAIL.unavailable)();
    }
    if (token !== locateToken) return;
    locating = false;
    if (pos) {
      const r = positionOrigin(pos, getContext().entries);
      if (r.ok) {
        myPos = { lat: r.origin.lat, lng: r.origin.lng };
        originMode = "me";
        if (range === DISTRICT_ONLY) range = Infinity;
        noRepeat.reset();
        geoNote = "";
        refresh();
        return;
      }
      note = r.reason === "outside" ? tr(`你目前不在${SITE.city.zh}。`, `You do not seem to be in ${SITE.city.en}.`) : tr("取得的位置資料異常，請再試一次。", "The location data looked wrong. Please try again.");
    }
    myPos = null;
    originMode = "center";
    if (range === DISTRICT_ONLY) range = Infinity;
    geoNote = `${note}${tr("起點改用畫面中心。", " The start falls back to the screen center.")}`;
    refresh();
  }

  function originNow(ctx) {
    if (originMode === "me" && myPos) return { kind: "me", lat: myPos.lat, lng: myPos.lng };
    if (originMode === "district") return districtOrigin(ctx.entries, district);
    const c = pinned ?? ctx.center;
    return centerOrigin(ctx.entries, c.x, c.z);
  }

  function evaluate(ctx) {
    const origin = originNow(ctx);
    const explicit = ctx.filter.slots.size > 0;
    const res = resolveCandidates(ctx.list, { origin, kind, nowSlot: ctx.nowSlot, explicit, range });
    const key = conditionKey([origin?.kind, origin?.entry?.p.id ?? origin?.district ?? null, range, kind, explicit ? null : ctx.nowSlot, filterSig(ctx.filter)]);
    return { origin, explicit, res, key };
  }

  function originText(origin) {
    if (!origin) return "";
    if (origin.kind === "me") return tr("起點：你的位置", "Start: your location");
    if (origin.kind === "district") return tr(`起點：${districtName(origin.district)}中心`, `Start: center of ${districtName(origin.district, true)}`);
    const name = poiName(origin.entry.p, origin.entry.d);
    return tr(`起點：${name}附近`, `Start: near ${name}`);
  }
  function fromText(origin) {
    if (origin.kind === "me") return tr("離你", "from you");
    if (origin.kind === "district") return tr(`離${districtName(origin.district)}中心`, `from the center of ${districtName(origin.district, true)}`);
    return tr("離畫面中心", "from the screen center");
  }

  function render(ctx = getContext(), st = evaluate(ctx)) {
    selectRow.hidden = originMode !== "district";
    if (originMode === "district") pickDistrict.value = district;
    for (const fn of bound) fn();
    originText$.textContent = originText(st.origin);
    repin.hidden = originMode !== "center";
    const shortOrigin = originMode === "me" ? tr("我的位置", "My location") : originMode === "district" ? districtName(district) : tr("畫面中心", "Screen center");
    toggle.textContent = `${shortOrigin} · ${range === DISTRICT_ONLY ? tr("只抽這一區", "This district only") : rangeText(range)} · ${kind === "both" ? tr("都抽", "Both") : kindName(kind)}`;
    toggle.insertAdjacentHTML("beforeend", UI_ICON.chevron);
    const f = ctx.filter;
    filterText.textContent = tr(`篩選：${filterSummary(f) || "無"}`, `Filters: ${filterSummary(f) || "none"}`);
    clearBtn.hidden = !isActive(f);
    box.classList.toggle("no-filter", !isActive(f));
    const { res } = st;
    const n = res.list.length;
    count.textContent = tr(`符合 ${n} 家`, `${n} ${n === 1 ? "match" : "matches"}`);
    const lines = [];
    if (geoNote) lines.push(geoNote);
    const stale = shownKey !== null && st.key !== shownKey;
    // 放寬提示平常併在抽出說明句裡（poolText）；條件已改變、說明句還是舊的時才單獨顯示預告
    if (res.relaxed && stale) lines.push(tr(`${rangeText(res.requested)} 內沒有，已放寬到 ${rangeText(res.range)}`, `Nothing within ${rangeText(res.requested)}; widened to ${rangeText(res.range)}`));
    if (res.empty === "district") lines.push(tr("這一區目前沒有符合的店", "No matching place in this district right now"));
    else if (res.empty === "all") lines.push(tr("距離不限也沒有符合的結果，請清除部分篩選。", "Nothing matches even without a distance limit. Clear some filters."));
    if (f.prices.size && kind !== "food") lines.push(tr("價位篩選只適用於美食，景點不會被抽到。", "Price filters only apply to food, so sights are left out."));
    flip.classList.toggle("stale", stale);
    box.classList.toggle("is-stale", stale);
    // 手機收合時說明區只留第一行（style.css），所以「條件已改變」排最前面
    if (stale) lines.unshift(tr("條件已改變，按「再抽一次」依新條件抽", "Conditions changed. Press “Draw again” to draw with the new ones."));
    notes.replaceChildren(...lines.map((t) => el("p", "draw-note", t)));
    last = { list: ctx.list, slot: ctx.nowSlot };
    return st;
  }

  // 條件改變（使用者操作、側欄篩選或時段改變）：重算符合家數
  function refresh() {
    return render();
  }

  function hide() {
    if (box.hidden) return false;
    clearTimeout(timer);
    clearInterval(spin);
    clearInterval(poll);
    locateToken++;
    locating = false;
    myPos = null;
    if (originMode === "me") originMode = "center";
    geoNote = "";
    box.hidden = true;
    app.classList.remove("draw-open");
    const hadFocus = box.contains(document.activeElement);
    if (hadFocus && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    returnTo = null;
    onClose();
    return true;
  }
  close.addEventListener("click", hide);
  again.addEventListener("click", () => run());

  // 翻牌時正面的類別圖示依序輪播
  let face = 0;
  function fillFront() {
    const cats = kind === "food" ? FOOD_CATS : kind === "spot" ? SPOT_CATS : [...FOOD_CATS, ...SPOT_CATS];
    face = (face + 5) % cats.length;
    front.innerHTML = categoryIcon(cats[face], "ic big") + `<b>?</b>`;
  }

  function fillBack(e, extra) {
    back.replaceChildren();
    if (!e) {
      const msg = extra.empty === "district" ? tr("這一區目前沒有符合的店。", "No matching place in this district right now.") : tr(`目前的篩選與條件沒有符合的${KIND_WORD[kind]()}，清除部分篩選再抽一次。`, `No ${KIND_WORD[kind]()} match the current filters and conditions. Clear some filters and try again.`);
      back.append(el("b", "draw-name", tr("沒有可以抽的店", "Nothing to draw")), el("p", "draw-sum keep", msg));
      return;
    }
    const { p, d } = e;
    const icon = el("div", "draw-icon");
    icon.innerHTML = categoryIcon(p.category, "ic big");
    const meta = `${districtName(p.district)} · ${catName(p.category)}${d?.price_level ? " · " + "$".repeat(d.price_level) : ""}`;
    back.append(icon, el("b", "draw-name", poiName(p, d)), el("span", "draw-meta", meta));
    if (summaryOf(d)) back.append(el("p", "draw-sum", summaryOf(d)));
    // 距離與「營業時間未確認」併成一行，結果卡高度不隨說明增加
    const bits = [];
    if (extra.meters !== null) {
      const { value, unit } = distanceParts(extra.meters);
      bits.push(tr(`${fromText(extra.origin)} ${value} ${unit}（直線距離）`, `${value} ${unit} ${fromText(extra.origin)} (straight line)`));
    }
    if (extra.unconfirmed) bits.push(tr("營業時間未確認", "Opening hours unconfirmed"));
    if (bits.length) back.append(el("span", "draw-dist", bits.join(" · ")));
  }

  function poolText(st, n, slot) {
    const { res, explicit } = st;
    const lead = res.relaxed ? tr(`${rangeText(res.requested)} 內沒有，已放寬到 ${rangeText(res.range)}，`, `Nothing within ${rangeText(res.requested)}, widened to ${rangeText(res.range)}. `) : "";
    return lead + poolCore(st, n, slot, !!lead);
  }
  function poolCore(st, n, slot, relaxed) {
    const { res, explicit } = st;
    const scope = explicit ? tr("符合篩選的", "matching ") : slot ? tr(`${slotName(slot)}時段的`, `${slotName(slot).toLowerCase()} `) : "";
    const word = KIND_WORD[kind]();
    if (res.range === DISTRICT_ONLY) return tr(`從${districtName(district)}內 ${n} 家${scope}${word}中抽出`, `Drawn from ${n} ${scope}${word} in ${districtName(district, true)}`);
    if (res.range === Infinity) return tr(`從 ${n} 家${scope}${word}中抽出`, `Drawn from ${n} ${scope}${word}`);
    if (relaxed) return tr(`從 ${n} 家${scope}${word}中抽出`, `Drawn from ${n} ${scope}${word}`);
    return tr(`從 ${rangeText(res.range)} 內 ${n} 家${scope}${word}中抽出`, `Drawn from ${n} ${scope}${word} within ${rangeText(res.range)}`);
  }

  function run() {
    const ctx = getContext();
    const st = evaluate(ctx);
    const rand = mulberry32(Date.now());
    const { entry, restarted } = noRepeat.pick(st.res.list, st.key, rand);
    const restartText = restarted ? tr("這些都抽過了，重新開始。", "You have drawn them all. Starting over. ") : "";
    shownKey = st.key;
    render(ctx, st);
    shown = entry;
    const slot = st.explicit ? null : ctx.nowSlot;
    pool.textContent = entry ? restartText + poolText(st, st.res.list.length, slot) : "";
    box.classList.toggle("has-pick", !!entry);
    fillBack(entry, {
      empty: st.res.empty,
      origin: st.origin,
      meters: entry ? distanceFrom(st.origin, entry) : null,
      unconfirmed: !!entry && ctx.filter.openNow && !isConfirmedOpen(ctx.getOpen(entry.p.id)),
    });
    clearTimeout(timer);
    clearInterval(spin);
    again.disabled = true;
    const done = () => {
      clearInterval(spin);
      again.disabled = false;
      box.classList.remove("spinning");
      if (entry) onResult(entry.p);
    };
    if (STILL.matches) {
      flip.classList.add("flipped", "instant");
      done();
      return;
    }
    // 先瞬間翻回正面，再以 CSS transition 翻到背面
    flip.classList.add("instant");
    flip.classList.remove("flipped");
    fillFront();
    void flip.offsetWidth;
    flip.classList.remove("instant");
    box.classList.add("spinning");
    spin = setInterval(fillFront, 110);
    requestAnimationFrame(() => flip.classList.add("flipped"));
    timer = setTimeout(done, PANEL.flipMs);
  }

  return {
    el: box,
    get open() {
      return !box.hidden;
    },
    get shown() {
      return shown;
    },
    show() {
      if (box.hidden) {
        const a = document.activeElement;
        returnTo = a && a !== document.body ? a : null;
      }
      const ctx = getContext();
      if (!districts) {
        districts = DISTRICT_ORDER.filter((n) => districtOrigin(ctx.entries, n));
        pickDistrict.replaceChildren(...districts.map((n) => Object.assign(el("option"), { value: n, textContent: districtName(n) })));
      }
      pinCenter(ctx);
      if (originMode === "district" && !district) district = districtOf(ctx);
      setExpanded(false);
      box.hidden = false;
      app.classList.add("draw-open");
      title.focus({ preventScroll: true });
      // 開著時側欄篩選或目前時段改變，符合家數跟著更新（畫面中心起點已固定，鏡頭移動不影響）
      clearInterval(poll);
      poll = setInterval(() => {
        const c = getContext();
        if (c.list !== last.list || c.nowSlot !== last.slot) refresh();
      }, 500);
      run();
    },
    hide,
  };
}
