// 到場集章的介面元件：景點卡片的「我到了，蓋章」區塊、章圖，以及集章冊的「路線」「我的足跡」兩個分頁。
// 資料與定位流程在 visits.js，判斷與計算在 visits-core.js；這裡只負責畫面與文字（文字表見 i18n.js 的 vText）。
import { EN, tr, vText as V, slotName, districtName, catName } from "./i18n.js";
import { slotsOf } from "./filter.js";
import { visitDateText, distanceParts, slotForVisit, stampColor } from "./visits-core.js";
import { geoBlocker } from "./visits.js";
import { toast } from "./store.js";
import { stampGlyph, categoryGlyph } from "./icons.js";

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// 時段標記字：中文單字、英文單一大寫字母（章圖角落的小圓章用）
const SLOT_MARK = { breakfast: ["早", "B"], lunch: ["午", "L"], afternoon: ["茶", "T"], dinner: ["晚", "D"], night: ["夜", "N"] };

// 到場章圖：雙圈加打勾；有時段標記時右下角多一個小圓章（夜間用月亮色）。slot 為空字串表示沒有時段標記
// color：章所屬路線的顏色；不屬於任何路線（足跡、景點卡片）傳空字串，用原本的粉紅。已蓋章的章實際用色是 stampColor(color)（與白色對比至少 3:1，證書同一函式）
export function visitStampEl(slot = "", cls = "", category = "", color = "") {
  const s = el("span", `visit-stamp ${cls}`.trim());
  const none = /none/.test(cls);
  if (!none) s.style.setProperty("--sc", stampColor(color));
  const rings = '<circle cx="32" cy="32" r="29" class="vs-ring"/><circle cx="32" cy="32" r="23" class="vs-dash"/>';
  if (category) {
    // 中心為景點分類圖示（24 座標放大到 45.6，圖形本體約占內圈直徑 62%）；已蓋章（不含 none）時右上角加小勾徽記，避開右下的時段小圓章
    const badge = /none/.test(cls) ? "" : '<circle cx="51" cy="13" r="9" class="vs-badge"/><path d="M46.5 13.2l3.2 3.2 5.2-6" class="vs-badge-check"/>';
    s.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true">${rings}${none ? "" : '<circle cx="32" cy="32" r="21" class="vs-disc"/>'}<g transform="translate(9.2 9.2) scale(1.9)">${none ? categoryGlyph(category) : stampGlyph(category)}</g>${badge}</svg>`;
  } else {
    s.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true">${rings}<path d="M19.5 33.5l8.5 8.5 16.5-18.5" class="vs-check"/></svg>`;
  }
  if (slot && SLOT_MARK[slot]) {
    const m = el("i", `vs-slot vs-${slot}`, SLOT_MARK[slot][EN ? 1 : 0]);
    m.setAttribute("aria-hidden", "true");
    s.append(m);
  }
  return s;
}

export const fmtDist = (m) => {
  const { value, unit } = distanceParts(m);
  return unit === "km" ? `${value} ${tr("公里", "km")}` : `${value} ${tr("公尺", "m")}`;
};

const nameOf = (d) => (EN ? d.name_en || d.name : d.name);

// ── 景點卡片區塊 ──
// visits：visits.js 控制器；onLocate(id)：在地圖上看位置；onOpenRoute(routeId)：打開集章冊的該路線；onOpenCert(routeId)：打開該路線的證書畫面。回傳 (p, d) => 區塊元素
export function createVisitBlock({ visits, onLocate = () => {}, onOpenRoute = () => {}, onOpenCert = () => {} }) {
  return function build(p, d) {
    const block = el("section", "card-visit");
    block.setAttribute("aria-label", tr("到場集章", "On-site stamp"));
    const body = el("div", "cv-body");
    const msg = el("div", "cv-msg");
    msg.setAttribute("role", "status");
    msg.setAttribute("aria-live", "polite");
    block.append(body, msg);
    const slots = d ? slotsOf(d) : [];
    let busy = false;

    function paint() {
      body.replaceChildren();
      const v = visits.get(p.id);
      // 補蓋時段章只在「現在正處於這家店的推薦時段」時提供；每次重畫重新判斷
      const canAgain = !!v && !v.s && !!d && !!slotForVisit(Date.now(), d);
      const showBtn = !v || canAgain;
      const row = el("div", "cv-row");
      if (v) {
        row.append(visitStampEl(v.s, "", d?.category || p.category || "landmark"));
        const t = el("div", "cv-text");
        t.append(el("b", "", V("visitedOn", { date: visitDateText(v.t) })));
        if (v.s) t.append(el("small", "", V("slotMark", { slot: slotName(v.s) })));
        else if (slots.length) t.append(el("small", "", V("slotHint", { slots: slots.map(slotName).join(tr("、", ", ")) })));
        row.append(t);
      }
      // 沒蓋過：主按鈕；蓋過但沒有時段標記且這家店有推薦時段：次要按鈕補蓋；其餘不顯示按鈕
      if (showBtn) {
        const b = el("button", `cv-btn${v ? " again" : ""}`);
        b.type = "button";
        b.dataset.act = v ? "visit-again" : "visit";
        const nm = EN ? d?.name_en || p.name_en || p.name : p.name;
        b.setAttribute("aria-label", v ? V("btnAgainLabel") : V("btnLabel", { name: nm }));
        b.append(el("span", "", v ? V("btnAgain") : V("btn")));
        b.disabled = busy;
        b.addEventListener("click", onClick);
        row.append(b);
      }
      body.append(row);
      // 這個環境不能定位時，按鈕仍在，但先說明原因
      const blocker = geoBlocker();
      if (blocker && showBtn) body.append(el("p", "cv-note warn", V(blocker)));
      else if (!v) body.append(el("p", "cv-note", V("privacy")));
      const rs = visits.routesOf(p.id);
      if (rs.length) {
        const wrap = el("div", "cv-routes");
        wrap.append(el("span", "cv-routes-h", V("inRoutes")));
        for (const r of rs) {
          const st = visits.state(r);
          const chip = el("button", `cv-chip${st.complete ? " done" : ""}`);
          chip.type = "button";
          chip.style.setProperty("--rc", r.color || "#e0517a");
          chip.append(el("i"), el("span", "", V("routeChip", { name: EN ? r.name_en || r.name : r.name, done: st.done, total: st.total })));
          chip.addEventListener("click", () => onOpenRoute(r.id));
          wrap.append(chip);
        }
        body.append(wrap);
      }
    }

    async function onClick() {
      if (busy) return;
      busy = true;
      paint();
      msg.className = "cv-msg";
      msg.replaceChildren(el("p", "cv-info", V("locating")));
      let r;
      try {
        r = await visits.checkin(p.id);
      } catch {
        r = { status: "unavailable" };
      }
      busy = false;
      paint();
      showResult(r);
    }

    function showResult(r) {
      msg.replaceChildren();
      if (r.status === "ok") {
        msg.className = "cv-msg ok";
        const slotName_ = r.slot ? slotName(r.slot) : "";
        msg.append(el("p", "", r.added ? (r.slot ? V("okSlot", { slot: slotName_ }) : V("ok", { dist: fmtDist(r.distance) })) : V("upgraded", { slot: slotName_ })));
        for (const c of r.completed) {
          const nm = EN ? c.name_en || c.name : c.name;
          msg.append(el("p", "cv-route-done", V("routeDoneToast", { name: nm })));
          toast(V("routeDoneToast", { name: nm }), 2600);
          const see = el("button", "cv-link");
          see.type = "button";
          see.dataset.act = "route-cert";
          see.dataset.route = c.id;
          see.textContent = V("rcSee");
          see.setAttribute("aria-label", V("rcSeeLabel", { name: nm }));
          see.addEventListener("click", () => onOpenCert(c.id));
          msg.append(see);
        }
        if (!r.saved) msg.append(el("p", "cv-note warn", V("noSave")));
        body.querySelector(".visit-stamp")?.classList.add("pop");
        return;
      }
      msg.className = "cv-msg bad";
      if (r.status === "far") {
        msg.append(el("p", "", V("far", { dist: fmtDist(r.distance), r: r.radius })));
        const go = el("button", "cv-link");
        go.type = "button";
        go.dataset.act = "locate";
        go.textContent = V("seeMap");
        go.addEventListener("click", () => onLocate(p.id));
        msg.append(go);
        return;
      }
      msg.append(el("p", "", V(["accuracy", "denied", "timeout", "unavailable", "unsupported", "insecure", "invalid", "nodata"].includes(r.status) ? r.status : "unavailable")));
    }

    paint();
    // 登入同步把雲端紀錄併進本機時（info.sync），這張卡若還在畫面上就重畫；卡片已被移除就取消監聽
    const onSync = (info) => {
      if (!block.isConnected) return visits.off(onSync);
      if (info?.sync && !busy) paint();
    };
    visits.on(onSync);
    return block;
  };
}

// ── 集章冊分頁 ──

const pct = (done, total) => (total ? Math.round((done / total) * 100) : 0);

function progressBar(done, total, color) {
  const bar = el("span", "vr-bar");
  bar.style.setProperty("--rc", color || "#e0517a");
  const fill = el("i");
  fill.style.width = `${pct(done, total)}%`;
  bar.append(fill);
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", V("stops", { done, total }));
  return bar;
}

function routeStatusText(st) {
  if (st.earned) return st.extra ? V("routeDoneExtra", { date: visitDateText(st.doneAt), n: st.extra }) : V("routeDone", { date: visitDateText(st.doneAt) });
  return V("stops", { done: st.done, total: st.total });
}

// 路線分頁的列表；ctx：{ visits, onOpenRoute(id) }
export function renderRoutesTab(box, ctx) {
  const { visits } = ctx;
  const routes = visits.routes;
  box.append(el("p", "stamps-hint", V("routesHint")));
  if (!routes.length) {
    box.append(el("p", "stamps-warn", V("routeNoData")));
    return;
  }
  const hasTheme = routes.some((r) => r.theme);
  let list = el("div", "vr-list");
  // 有主題路線時，列表分成「一日行程」與「主題路線」兩組，各自有標題
  const group = (title) => {
    if (list.childElementCount) box.append(list);
    box.append(el("h3", "vr-sec", title));
    list = el("div", "vr-list");
  };
  let section = null;
  for (const r of routes) {
    if (hasTheme && section !== !!r.theme) {
      section = !!r.theme;
      group(r.theme ? V("themeHead") : V("dayHead"));
    }
    const st = visits.state(r);
    const b = el("button", `vr-item${st.earned ? " done" : ""}`);
    b.type = "button";
    b.dataset.route = r.id;
    b.style.setProperty("--rc", r.color || "#e0517a");
    b.setAttribute("aria-label", V("routeItem", { name: EN ? r.name_en || r.name : r.name, done: st.done, total: st.total }) + (st.earned ? `，${routeStatusText(st)}` : ""));
    const main = el("span", "vr-main");
    main.append(el("b", "vr-name", EN ? r.name_en || r.name : r.name));
    main.append(progressBar(st.done, st.total, r.color));
    main.append(el("small", "vr-status", st.earned ? `✓ ${routeStatusText(st)}` : V("stops", { done: st.done, total: st.total })));
    b.append(main);
    b.addEventListener("click", () => ctx.onOpenRoute(r.id));
    list.append(b);
  }
  box.append(list);
}

// 主題路線的交通說明：「步行約 5 分鐘（估計）」「計程車（含候車 5 分鐘）約 10 分鐘（估計）」
const MODE_NAME = { walk: ["步行", "Walk"], drive: ["開車或計程車", "Drive or taxi"] };
function legText(f) {
  if (!f || !Number.isFinite(f.min)) return "";
  const note = EN ? f.note_en || f.note : f.note;
  const mode = note || (MODE_NAME[f.mode] ? MODE_NAME[f.mode][EN ? 1 : 0] : f.mode);
  return V("legText", { mode, min: f.min });
}
const hhmm = (t) => (typeof t === "string" ? t : "");
const endTime = (t, min) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m || !Number.isFinite(min)) return "";
  const v = (Number(m[1]) * 60 + Number(m[2]) + min) % 1440;
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
};

// 路線詳情：每站蓋章狀態、下一站、在地圖上看；ctx：{ visits, getSeed, onBack(), onShowPoi(id) }
export function renderRouteDetail(box, route, ctx) {
  const { visits } = ctx;
  const seed = ctx.getSeed();
  const st = visits.state(route);
  const head = el("div", "vr-detail-head");
  head.style.setProperty("--rc", route.color || "#e0517a");
  const back = el("button", "stamps-back", `‹ ${V("routeBack")}`);
  back.type = "button";
  back.dataset.act = "route-back";
  back.addEventListener("click", ctx.onBack);
  const h = el("h3", "vr-title", EN ? route.name_en || route.name : route.name);
  h.id = "vr-title";
  h.tabIndex = -1;
  head.append(back, h, progressBar(st.done, st.total, route.color));
  head.append(el("p", `vr-status big${st.earned ? " done" : ""}`, st.earned ? `✓ ${routeStatusText(st)}` : V("stops", { done: st.done, total: st.total })));
  if (st.next && seed?.get(st.next)) head.append(el("p", "vr-next", V("routeNext", { name: nameOf(seed.get(st.next)) })));
  // 完成過的路線可領證書（路線後來加站、目前還沒集滿時，證書只畫已蓋章的站）
  if (st.earned && ctx.onCert) {
    const cert = el("button", "vr-cert-btn", V("rcBtn"));
    cert.type = "button";
    cert.dataset.act = "route-cert";
    cert.setAttribute("aria-label", V("rcBtnLabel"));
    cert.addEventListener("click", () => ctx.onCert(route.id));
    head.append(cert);
  }
  // 主題路線：建議出遊星期與注意事項
  const wd = EN ? route.weekdays_note_en : route.weekdays_note;
  if (route.theme && wd) head.append(el("p", "vr-wd", V("weekdaysLine", { days: wd })));
  const notes = route.theme ? (EN ? route.notes_en : route.notes) : null;
  if (notes?.length) {
    const ul = el("ul", "vr-notes");
    ul.setAttribute("aria-label", V("notesHead"));
    for (const n of notes) ul.append(el("li", "", n));
    head.append(el("h4", "vr-notes-h", V("notesHead")), ul);
  }
  box.append(head);
  const ol = el("ol", "vr-stops");
  // 主題路線依時間表逐站顯示建議時間、停留、備註與交通；同一景點在時間表出現多次時取第一次
  const sched = new Map();
  for (const s of route.schedule ?? []) if (!sched.has(s.poi)) sched.set(s.poi, s);
  route.pois.forEach((id, i) => {
    const d = seed?.get(id);
    const v = visits.get(id);
    const li = el("li", v ? "got" : "none");
    li.style.setProperty("--rc", route.color || "#e0517a");
    li.dataset.id = id;
    li.append(el("span", "vr-no", String(i + 1)));
    const txt = el("span", "vr-txt");
    txt.append(el("b", "", d ? nameOf(d) : id));
    if (d) txt.append(el("small", "", [districtName(d.district), catName(d.category)].filter(Boolean).join(" · ")));
    const sc = route.theme ? sched.get(id) : null;
    if (sc) {
      const leg = i > 0 ? legText(sc.from) : "";
      if (leg) txt.append(el("small", "vr-leg", leg));
      txt.append(el("small", "vr-time", V("stopTime", { time: `${hhmm(sc.time)}–${endTime(sc.time, sc.minutes)}`, min: sc.minutes })));
      const nt = EN ? sc.note_en : sc.note;
      if (nt) txt.append(el("small", "vr-note", nt));
    }
    txt.append(el("small", `vr-when${v ? " on" : ""}`, v ? V("stopVisited", { date: visitDateText(v.t) }) : V("stopNone")));
    li.append(txt);
    li.append(visitStampEl(v ? v.s : "", v ? "sm" : "sm none", d?.category || "landmark", route.color));
    const go = el("button", "vr-go", V("showMap"));
    go.type = "button";
    go.dataset.act = "show-poi";
    go.setAttribute("aria-label", `${V("showMap")}：${d ? nameOf(d) : id}`);
    go.addEventListener("click", () => ctx.onShowPoi(id));
    li.append(go);
    ol.append(li);
  });
  box.append(ol);
}

// 我的足跡：所有蓋過的到場章，最近的在上面；ctx：{ visits, getSeed, onShowPoi(id) }
export function renderFootprints(box, ctx) {
  const { visits } = ctx;
  const seed = ctx.getSeed();
  box.append(el("p", "stamps-hint", V("footHint")));
  if (!seed) {
    box.append(el("p", "stamps-warn", V("footNoSeed")));
    return;
  }
  const items = Object.entries(visits.data.visits)
    .filter(([id]) => seed.has(id))
    .sort((a, b) => b[1].t - a[1].t);
  if (!items.length) {
    box.append(el("p", "vf-empty", V("footEmpty")));
    return;
  }
  const ul = el("ul", "vf-list");
  for (const [id, v] of items) {
    const d = seed.get(id);
    const li = el("li");
    const b = el("button", "vf-item");
    b.type = "button";
    b.dataset.id = id;
    b.setAttribute("aria-label", `${V("showMap")}：${nameOf(d)}`);
    b.append(visitStampEl(v.s, "sm", d.category || "landmark"));
    const txt = el("span", "vr-txt");
    txt.append(el("b", "", nameOf(d)));
    txt.append(el("small", "", [districtName(d.district), catName(d.category)].filter(Boolean).join(" · ")));
    const when = el("small", "vr-when on", visitDateText(v.t) + (v.s ? ` · ${slotName(v.s)}` : ""));
    txt.append(when);
    b.append(txt);
    b.addEventListener("click", () => ctx.onShowPoi(id));
    li.append(b);
    ul.append(li);
  }
  box.append(ul);
}
