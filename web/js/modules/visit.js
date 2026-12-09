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
      // 全景（home）與縮放上限都不變，遠處的小島拉近才看得到。鏡頭平移範圍只放寬到涵蓋每座小島的中心（不含 targetPad），讓使用者平移得到、點得到
      for (const isl of v.islands) limit.expandByPoint(new THREE.Vector3(isl.x, GROUND_Y, isl.z));
      markDirty();
    })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
}