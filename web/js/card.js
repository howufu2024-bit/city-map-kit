// 景點詳情卡（docs/STAGE3-SPEC.md 第三節，由視覺整理的簡易介紹卡擴充）：桌機在畫面左側，手機是 bottom sheet。
// 內容：模型縮圖、類別眉標、名稱、summary、重點磚、地址（複製、Google 地圖）、營業時間、價位、室內戶外、最近捷運站（點站名飛過去）、
// 用餐或推薦時段五格時間軸、資料來源與可信度、收藏、分享、關閉。role="dialog"，開卡時焦點移到標題，關卡時回到觸發元素。
import { CARD, STAMP_DISTRICTS } from "./config.js";
import { tr, EN, stText, catName, kindName, slotName, SLOT_IDS, districtName, poiName, summaryOf, openText } from "./i18n.js";
import { slotsOf } from "./filter.js";
import { categoryIcon, UI_ICON } from "./icons.js";
import { copyText, toast } from "./store.js";

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(cls, label, html) {
  const b = el("button", cls);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.title = label;
  b.innerHTML = html;
  return b;
}

// 重點磚：數字（含單位）放大
const NUM = /(\d[\d,.]*\s*(?:元|年|分鐘|小時|公尺|公里|層|樓|家|種|道|座|間|%|週年|多年|cm|m|km)?)/g;
// 英文版：NT$ 金額，或數字加完整單字單位（避免把 20 minutes 的 m 當成公尺）
const NUM_EN = /(NT\$\s?\d[\d,.]*|\d[\d,.]*(?:\s*(?:minutes?|mins?|hours?|hrs?|years?|floors?|stories|meters?|km|cm|m)\b|%)?)/g;
const CJK_RE = /[\u3400-\u9fff]/;
function tile(text) {
  const li = el("li", "card-tile");
  let last = 0;
  for (const m of text.matchAll(EN ? NUM_EN : NUM)) {
    if (m.index > last) li.append(document.createTextNode(text.slice(last, m.index)));
    li.append(el("b", "num", m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) li.append(document.createTextNode(text.slice(last)));
  return li;
}

export function createCard({ onClose, getSeed, favs, thumbs, stationEn, onStation, shareUrl, getOpen = () => null, onStamp = null, onFavToggle = () => {}, tripAdd = null, visitBlock = null }) {
  const app = document.getElementById("app");
  const box = el("aside", "card");
  box.id = "card";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "false");
  box.setAttribute("aria-label", tr("景點介紹", "Place details"));
  box.setAttribute("aria-hidden", "true");
  box.inert = true;
  const grip = el("div", "sheet-grip");
  grip.setAttribute("aria-hidden", "true");
  const close = button("card-close", tr("關閉介紹", "Close details"), UI_ICON.close);
  close.addEventListener("click", () => onClose());
  const body = el("div", "card-body");
  box.append(grip, close, body);
  app.appendChild(box);

  let current = null;
  let returnTo = null;
  let openEl = null;

  function row(label, ...value) {
    const r = el("div", "card-row");
    const dd = el("dd");
    dd.append(...value);
    r.append(el("dt", "", label), dd);
    return r;
  }

  function favButton(p) {
    const b = button("card-act fav", "", UI_ICON.heart);
    const sync = () => {
      const on = favs.has(p.id);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
      const label = on ? tr("取消收藏", "Remove from saved") : tr("收藏", "Save");
      b.setAttribute("aria-label", label);
      b.title = label;
      b.querySelector("span")?.remove();
      b.append(el("span", "", on ? tr("已收藏", "Saved") : tr("收藏", "Save")));
    };
    b.addEventListener("click", () => {
      favs.toggle(p.id);
      sync();
      toast(favs.has(p.id) ? tr("已加入收藏", "Saved to your list") : tr("已取消收藏", "Removed from saved"));
      onFavToggle(p.id, favs.has(p.id));
    });
    sync();
    return b;
  }

  // 營業狀態徽章：由 hours-core 判斷，文字見 i18n.openText；每分鐘由 refreshOpen 更新
  function fillOpen() {
    if (!openEl || !current) return;
    const t = openText(getOpen(current.id));
    openEl.className = `open-state ${t.cls}`;
    openEl.replaceChildren(el("b", "", t.label), ...(t.detail ? [document.createTextNode(` · ${t.detail}`)] : []));
  }

  function render(p, d) {
    body.replaceChildren();
    openEl = null;
    const head = el("header", "card-head");
    const thumb = el("div", `card-thumb ${p.kind}`);
    const url = thumbs.get(p);
    if (url) {
      const img = el("img");
      img.src = url;
      img.alt = "";
      img.width = CARD.thumb.w;
      img.height = CARD.thumb.h;
      thumb.appendChild(img);
    } else thumb.innerHTML = categoryIcon(p.category, "ic big");
    // 頂部：左縮圖；右側類別眉標、地標徽章、行政區、收藏與分享
    const side = el("div", "card-side");
    const tag = el("p", `card-tag ${p.kind}`);
    tag.append(el("i"), document.createTextNode(`${kindName(p.kind)} · ${catName(p.category)}`));
    side.append(tag);
    if (p.featured) side.append(el("span", "badge", tr("地標", "Landmark")));
    side.append(el("p", "card-district", districtName(p.district, true)));
    const acts = el("div", "card-acts");
    side.append(acts);
    head.append(thumb, side);
    body.appendChild(head);
    const title = el("h2", "card-title", poiName(p, d));
    title.id = "card-title";
    title.tabIndex = -1;
    box.setAttribute("aria-labelledby", "card-title");
    body.appendChild(title);
    const sub = EN ? (d?.name_en || p.name_en ? p.name : "") : d?.name_en || "";
    if (sub) {
      const subEl = el("p", "card-en", sub);
      if (EN) subEl.lang = "zh-Hant"; // 英文模式的副標是中文原名
      body.appendChild(subEl);
    }

    acts.append(favButton(p));
    const share = button("card-act", tr("分享：複製這個景點的網址", "Share: copy link to this place"), UI_ICON.share);
    share.append(el("span", "", tr("分享", "Share")));
    share.addEventListener("click", async () => {
      const ok = await copyText(shareUrl(p.id));
      toast(ok ? tr("已複製網址", "Link copied") : tr("無法複製，請手動複製網址列", "Copy failed. Please copy the address bar."));
    });
    acts.append(share);
    // 集章（N5）：進入該區的答題挑戰；該區不在集章單位（stamps.districts）時不掛
    if (onStamp && STAMP_DISTRICTS.includes(p.district)) {
      const dn = districtName(p.district, true);
      const stamp = button("card-act stamp-act", stText("cardBtnLabel", { name: dn }), UI_ICON.stamp);
      stamp.append(el("span", "", stText("cardBtn")));
      stamp.addEventListener("click", () => onStamp(p.district));
      acts.append(stamp);
    }
    // 使用者行程（登入功能啟用時才有）：加入目前編輯中的行程
    if (tripAdd?.enabled()) {
      const add = button("card-act trip-act", tr("加入我的行程", "Add to my trip"), UI_ICON.route);
      add.append(el("span", "", tr("加入行程", "Add to trip")));
      add.addEventListener("click", () => tripAdd.add(p.id));
      acts.append(add);
    }

    // 到場集章（visits-ui.js）：「我到了，蓋章」、已到訪狀態、所屬路線進度
    if (visitBlock) body.appendChild(visitBlock(p, d));

    if (!d) {
      body.appendChild(el("p", "card-summary", getSeed() ? tr("這個地點還沒有詳細介紹。", "No details for this place yet.") : tr("介紹資料無法載入，請重新整理頁面。", "Details could not be loaded. Please reload the page.")));
      return;
    }
    if (summaryOf(d)) body.appendChild(el("p", "card-summary", summaryOf(d)));
    // 重點磚：英文模式用 highlights_en（與 highlights 一一對應），選填，英文為空就不顯示重點（不退回中文）
    const highlights = EN ? d.highlights_en : d.highlights;
    if (highlights?.length) {
      const ul = el("ul", "card-tiles");
      for (const h of highlights.slice(0, 3)) ul.appendChild(tile(h));
      body.appendChild(ul);
    }

    const dl = el("dl", "card-facts");
    // 地址：複製、Google 地圖外連
    // 英文模式保留中文地址原文（給計程車司機看，複製的也是中文），標 lang=zh-Hant
    const addr = el("span", "addr", d.address || tr("資料未提供", "Not available"));
    if (EN && d.address) addr.lang = "zh-Hant";
    const tools = el("span", "addr-tools");
    if (d.address) {
      const copy = button("mini", tr("複製地址", "Copy address"), UI_ICON.copy);
      copy.addEventListener("click", async () => toast((await copyText(d.address)) ? tr("已複製地址", "Address copied") : tr("無法複製", "Copy failed")));
      tools.append(copy);
    }
    const gmap = el("a", "gmap");
    gmap.href = CARD.mapsUrl + encodeURIComponent(`${p.name} ${d.address || ""}`.trim());
    gmap.target = "_blank";
    gmap.rel = "noopener";
    gmap.innerHTML = UI_ICON.map;
    gmap.append(el("span", "", tr("在 Google 地圖開啟", "Open in Google Maps")));
    tools.append(gmap);
    dl.appendChild(row(tr("地址", "Address (Chinese)"), addr, tools));
    // 營業時間：原文；tags 有「時間待確認」時加標籤
    const hours = el("span", "card-hours-text", d.hours ? (EN ? `Original hours (Chinese): ${d.hours}` : d.hours) : tr("資料未提供", "Not available"));
    if (EN && d.hours) hours.lang = "zh-Hant";
    openEl = el("span", "open-state");
    fillOpen();
    const hourParts = [openEl, hours];
    if ((d.tags || []).includes("時間待確認")) hourParts.push(el("span", "warn", tr("時間待確認", "Hours unconfirmed")));
    dl.appendChild(row(tr("營業時間", "Hours"), ...hourParts));
    const price = (EN ? CARD.priceEn : CARD.price)[d.price_level];
    dl.appendChild(row(tr("價位", "Price"), price ? `${"$".repeat(d.price_level)}　${price}` : p.kind === "spot" ? tr("依現場公告", "See on-site notice") : tr("資料未提供", "Not available")));
    dl.appendChild(row(tr("室內戶外", "Setting"), d.indoor ? tr("室內，下雨也能去", "Indoor, good on rainy days") : tr("戶外或半戶外", "Outdoor or semi-outdoor")));
    body.appendChild(dl);

    // 最近捷運站
    const st = d.nearest_station;
    const stBox = el("div", "card-station");
    stBox.append(el("h3", "card-h", tr("最近捷運站", "Nearest metro station")));
    if (st) {
      const line = el("p", "station-line");
      const dot = el("i", "line-dot");
      dot.style.background = CARD.lineColors[st.line] ?? "#ccc";
      const name = EN ? stationEn(st.ref) || st.name : `${st.name}站`;
      const go = el("button", "station-go", name);
      go.type = "button";
      go.setAttribute("aria-label", tr(`飛到${st.name}站`, `Fly to ${name} station`));
      go.addEventListener("click", () => onStation(st.name));
      line.append(dot, go, el("span", "st-ref", `${(EN ? CARD.linesEn : CARD.lines)[st.line] ?? st.line} ${st.ref}`), el("span", "st-walk", tr(`步行約 ${st.walk_min} 分鐘`, `about ${st.walk_min} min walk`)));
      stBox.append(line);
    } else stBox.append(el("p", "muted", tr("步行範圍內沒有捷運或輕軌站", "No metro or LRT station within walking distance")));
    body.appendChild(stBox);

    // 時段時間軸
    const on = new Set(slotsOf(d));
    const tl = el("div", "card-time");
    tl.append(el("h3", "card-h", p.kind === "food" ? tr("用餐時段", "Meal times") : tr("推薦時段", "Best time to visit")));
    const cells = el("ol", "timeline");
    for (const s of SLOT_IDS) {
      const c = el("li", on.has(s) ? "on" : "", slotName(s));
      c.setAttribute("aria-label", `${slotName(s)}${on.has(s) ? tr("：適合", ": recommended") : ""}`);
      cells.append(c);
    }
    tl.append(cells);
    body.appendChild(tl);

    // 資料來源與可信度
    const src = el("div", "card-src");
    src.append(el("h3", "card-h", tr("資料來源", "Sources")));
    const links = el("ul", "src-list");
    let hasZhSrc = false;
    for (const s of (d.sources || []).slice(0, 4)) {
      const a = el("a", "", s.title || s.url);
      // 來源標題是網頁原名，不翻譯；中文標題標 lang=zh-Hant 讓螢幕閱讀器正確發音
      if (EN && CJK_RE.test(a.textContent)) {
        a.lang = "zh-Hant";
        hasZhSrc = true;
      }
      a.href = s.url;
      a.target = "_blank";
      a.rel = "noopener";
      const li = el("li");
      li.append(a);
      links.append(li);
    }
    src.append(links);
    // 來源標題是網頁原名不翻譯，英文模式有中文標題時加一行說明
    if (hasZhSrc) src.append(el("p", "src-note", "Source titles are shown in their original language."));
    const dates = (d.sources || []).map((s) => s.accessed).filter(Boolean).sort();
    const trust = el("p", `trust ${d.confidence}`);
    trust.append(
      // F44：confidence 不是 high 時依實際來源數標示，避免有多個來源卻寫「單一來源」
      el("span", "trust-badge", d.confidence === "high" ? tr("多來源確認", "Confirmed by multiple sources")
        : (d.sources || []).length >= 2 ? tr(`${d.sources.length} 個來源`, `${d.sources.length} sources`) : tr("單一來源", "Single source")),
      document.createTextNode(dates.length ? tr(`資料查證 ${dates[dates.length - 1]}`, `Checked ${dates[dates.length - 1]}`) : "")
    );
    src.append(trust);
    body.appendChild(src);
    body.appendChild(el("p", "card-note", EN ? CARD.noteEn : CARD.note));
  }

  return {
    el: box,
    get open() {
      return !!current;
    },
    get current() {
      return current;
    },
    show(p) {
      const wasOpen = !!current;
      current = p;
      render(p, getSeed()?.get(p.id));
      if (!wasOpen) {
        const a = document.activeElement;
        returnTo = a && a !== document.body && !box.contains(a) ? a : null;
      }
      box.classList.add("open");
      app.classList.add("card-open");
      box.setAttribute("aria-hidden", "false");
      box.inert = false;
      body.scrollTop = 0;
      box.dispatchEvent(new CustomEvent("cardopen"));
      document.getElementById("card-title")?.focus({ preventScroll: true });
    },
    hide() {
      if (!current) return;
      current = null;
      const hadFocus = box.contains(document.activeElement);
      box.classList.remove("open");
      app.classList.remove("card-open");
      box.setAttribute("aria-hidden", "true");
      box.inert = true;
      box.dispatchEvent(new CustomEvent("cardclose"));
      if (hadFocus && returnTo && returnTo.isConnected) returnTo.focus({ preventScroll: true });
      returnTo = null;
    },
    // 資料載入後重畫目前的卡片
    refresh() {
      if (current) render(current, getSeed()?.get(current.id));
    },
    // 只更新營業狀態徽章（不重畫整張卡，保留捲動位置）
    refreshOpen: fillOpen,
  };
}
