// 串門子小島（設計見 doc/design-chuanmenzi-20261116.md）：地圖載入完成後才背景讀本站資料代理的 status；
// 沒打開、沒有加入任何站、請求失敗或逾時（CHUANMENZI.timeoutMs）時什麼都不畫、不顯示錯誤，不影響地圖其他功能。
// 需要旅遊模組提供的服務（船隻航線取樣點、小卡開啟時關閉詳情卡與泡泡），旅遊模組停用時不作用。
import * as THREE from "three";
import { registerModule } from "../engine/registry.js";
import { CHUANMENZI } from "../config.js";
import { CITY } from "../city.js";
import { toWorld } from "../vessel-data.js";
import { SITE } from "../site.js";

registerModule({
  id: "visit",
  onReady(ctx) {
    const svc = ctx.services.get("travel");
    if (!svc || !SITE.api) return; // 沒有後端的城市不請求 /api/visit/*
    loadVisitIslands(ctx, svc);
  },
});

function loadVisitIslands(ctx, svc) {
  const { scene, labels, nav, limit, markDirty } = ctx;
  const scene0 = ctx.data.scene;
  const satellites = ctx.satellites;
  const GROUND_Y = ctx.groundY;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), CHUANMENZI.timeoutMs);
  // 回應大小上限 CHUANMENZI.maxBytes：先看 content-length，再限制實際讀到的文字長度，超過就當作沒有（防異常回應拖垮畫面）
  fetch(SITE.api + SITE.endpoints.visitStatus, { signal: ctl.signal, credentials: "omit" })
    .then(async (r) => {
      if (!r.ok || Number(r.headers.get("content-length")) > CHUANMENZI.maxBytes) return null;
      const text = await r.text();
      return text.length > CHUANMENZI.maxBytes ? null : JSON.parse(text);
    })
    .then(async (st) => {
      if (!st || st.enabled !== true || !Array.isArray(st.joined) || !st.joined.length) return;
      const [core, mod] = await Promise.all([import("../visit-core.js"), import("../visit-islands.js")]);
      const sites = core.parseStatus(st);
      if (!sites.length) return;
      const rings = [...scene0.islands.flatMap((d) => d.polys.map((p) => p[0])), ...satellites.map((s) => s.rings[0])];
      // 群島版型：core.center 是各浮島外接框的中心（常在海上），方向卻是相對本站名片座標算的，所以改用本站名片座標所在浮島上的位置；其他版型維持 core.center
      const center = (CITY.layout?.mode === "archipelago" ? core.archipelagoCenter(scene0.islands, CHUANMENZI.center, toWorld) : null) ?? scene0.core.center;
      const v = mod.createVisitIslands({
        frame: homeFrame(ctx, core.islandScale(core.sceneRadius(rings)) * CHUANMENZI.island.radius, core.isAvoidUi),
        scene,
        labels,
        sites,
        center,
        rings,
        avoid: svc.vesselRoutePoints(),
        groundY: GROUND_Y,
        flyTo: (t, dist) => {
          nav.flyTo({ target: t, dist });
          markDirty();
        },
        markDirty,
        tap: ctx.labelTap,
        isStill: () => ctx.still.matches,
        onOpen: () => svc.onVisitOpen(),
      });
      if (!v) return;
      svc.setVisit(v);
      // 全景（home）鏡頭與縮放上限都不變：小島在配置時就被限制在全景畫面內（homeFrame）。鏡頭平移範圍只放寬到涵蓋每座小島的中心（不含 targetPad），讓使用者平移得到、點得到
      for (const isl of v.islands) limit.expandByPoint(new THREE.Vector3(isl.x, GROUND_Y, isl.z));
      markDirty();
    })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
}
// 全景（home）畫面範圍：回傳 (x, z) => 小島整座是否在全景畫面內且不壓到介面。
// 以全景鏡頭（ctx.home() 的位置與目標，不改動）把小島的地面位置投影到畫面，小島以螢幕上的圓表示（半徑 = 島面半徑的螢幕長度加小島下方岩塊與邊距），
// 名牌以島上方的矩形表示（寬 LABEL_W、離島中心上方 LABEL_UP0 至 LABEL_UP1 px，與 visit-islands.js 的名牌高度一致）。要求：
//   圓與名牌矩形都在畫面內（四邊各留 8 px）；都不與介面元件重疊：#app 內可見、絕對或固定定位、可點選的元件（品牌卡、工具列、時段 HUD、小地圖、面板等）的外框，圓外擴 12 px、名牌外擴 16 px（名牌排版另留空隙，太近會被名牌排版收起來）。
// 暫時的全螢幕遮罩與 modal 對話框（首次造訪的操作說明等）不算介面元件（core.isAvoidUi），否則說明開著時配置會全部失敗、小島被放到畫面外。
// 只在載入時算一次（視窗大小之後改變不重排）。回傳的範圍不一定是凸的
const LABEL_W = 160;
const LABEL_UP0 = 62;
const LABEL_UP1 = 22;
function homeFrame(ctx, islandRadius, isAvoidUi) {
  const { camera, stage } = ctx;
  const home = ctx.home();
  const w = stage.clientWidth || window.innerWidth;
  const h = stage.clientHeight || window.innerHeight;
  const probe = camera.clone();
  probe.aspect = w / h;
  probe.updateProjectionMatrix();
  probe.position.copy(home.pos);
  probe.lookAt(home.target);
  probe.updateMatrixWorld();
  probe.matrixWorldInverse.copy(probe.matrixWorld).invert();
  const ppu = h / (2 * home.dist * Math.tan(THREE.MathUtils.degToRad(probe.fov / 2)));
  const m = islandRadius * ppu * 1.15 + 8;
  const stageBox = stage.getBoundingClientRect();
  const keep = [];
  for (const e of document.querySelectorAll("#app *")) {
    if (e.closest("#stage, #labels") || e.id === "stage" || e.id === "labels") continue;
    const st = getComputedStyle(e);
    if ((st.position !== "absolute" && st.position !== "fixed") || st.visibility === "hidden" || st.display === "none" || st.pointerEvents === "none") continue;
    const b = e.getBoundingClientRect();
    const r = { left: b.left - stageBox.left, top: b.top - stageBox.top, right: b.right - stageBox.left, bottom: b.bottom - stageBox.top };
    if (isAvoidUi(r, w, h, !!e.closest('[aria-modal="true"]'))) keep.push([r.left, r.top, r.right, r.bottom]);
  }
  const v = new THREE.Vector3();
  return (x, z) => {
    v.set(x, ctx.groundY, z).project(probe);
    const px = ((v.x + 1) / 2) * w;
    const py = ((1 - v.y) / 2) * h;
    if (px < m || px > w - m || py < m || py > h - m) return false;
    const [ll, lt, lr, lb] = [px - LABEL_W / 2, py - LABEL_UP0, px + LABEL_W / 2, py - LABEL_UP1];
    if (ll < 8 || lr > w - 8 || lt < 8) return false;
    return keep.every(([l, t, r, b]) => Math.hypot(px - Math.min(Math.max(px, l), r), py - Math.min(Math.max(py, t), b)) >= m + 12 && (lr < l - 16 || ll > r + 16 || lb < t - 16 || lt > b + 16));
  };
}
