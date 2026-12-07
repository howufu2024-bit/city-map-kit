// 第二型（抽象群島）基礎模組：英文島名、島與島之間的拱橋、項目模型、點選與選取服務（ctx.services.get("islands")）、除錯欄位。
// 只匯入引擎、共用常數與模型庫，不匯入任何旅遊模組檔。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { registerModule } from "../engine/registry.js";
import { createKit } from "../engine/kit.js";
import { archBridgeGeometry, mulberry32, pointInRing } from "../engine/geo.js";
import { applyFloat, floatDepth } from "../engine/float.js";
import { NAV, SEED, TERRAIN } from "../engine/params.js";
import { buildModel } from "../poi-models.js";
import { POI } from "../config.js";
import { registerIslands, districtName, tr } from "../i18n.js";

const BRIDGE = { width: 1.2, thick: 0.3, maxRise: 1.2, color: 0xf3e6d3 };
const SELECT = { color: 0xff6f93, mix: 0.35 };

// 選取服務：只記選取狀態與監聽者，不碰畫面（畫面由各模組在 on 回呼內處理）
export function createSelection({ islands, items }) {
  const islandIndex = new Map(islands.map((i) => [i.id, i]));
  const itemIndex = new Map(items.map((it) => [it.id, it]));
  const listeners = [];
  const selection = { island: null, item: null };
  const notify = () => {
    for (const fn of listeners) fn(selection);
  };
  return {
    islands,
    items,
    itemById: (id) => itemIndex.get(id),
    islandById: (id) => islandIndex.get(id),
    islandOfItem: (itemId) => itemIndex.get(itemId)?.place.island_id ?? null,
    selection,
    // 選項目時 island 自動設為該項目所在島；不認得的 id 忽略
    select({ island = null, item = null } = {}) {
      if (item !== null && !itemIndex.has(item)) item = null;
      if (island !== null && !islandIndex.has(island)) island = null;
      if (item !== null) island = itemIndex.get(item).place.island_id;
      selection.island = island;
      selection.item = item;
      notify();
    },
    clear() {
      selection.island = null;
      selection.item = null;
      notify();
    },
    on(fn) {
      listeners.push(fn);
    },
  };
}

registerModule({
  id: "abstract-islands",
  labelOptions: {
    nameOf: (text, full) => districtName(text, full),
    countText: (text, n) => tr(`${text}，${n} 項`, `${text}, ${n} items`),
  },
  onWorldStart(ctx) {
    registerIslands(ctx.data.scene.satellites);
    return { avoid: [] };
  },
  onWorld(ctx) {
    const geos = archBridgeGeometry(ctx.data.scene.bridges, { width: BRIDGE.width, baseY: TERRAIN.top + 0.02, thick: BRIDGE.thick, maxRise: BRIDGE.maxRise });
    ctx.bridgeCount = ctx.data.scene.bridges.length;
    if (geos.length) {
      const deck = new THREE.Mesh(mergeGeometries(geos, false), applyFloat(new THREE.MeshStandardMaterial({ color: BRIDGE.color, roughness: 0.7 })));
      deck.name = "island-bridges";
      deck.castShadow = true;
      deck.receiveShadow = true;
      ctx.scene.add(deck);
    }
    return { labels: [], keepout: null };
  },
  onSceneReady(ctx) {
    const { scene, camera, stage, float, markDirty } = ctx;
    const scene0 = ctx.data.scene;
    const itemList = ctx.data.items.items;
    const islands = scene0.satellites.map((s) => ({ id: s.id, name: s.name, en: s.en, isl: s.isl, center: s.center }));
    const svc = createSelection({ islands, items: itemList });
    ctx.services.set("islands", svc);

    // 項目模型：每項一個 owner（項目序號），位置在島面上
    const top = TERRAIN.top;
    const rand = mulberry32(SEED + 3);
    const mats = {
      solid: applyFloat(new THREE.MeshStandardMaterial({ color: new THREE.Color().setScalar(POI.brightness), roughness: POI.roughness })),
      glow: applyFloat(new THREE.MeshStandardMaterial({ roughness: 0.45, emissive: POI.glow.color, emissiveIntensity: 0 })),
      depth: floatDepth(),
    };
    const kit = createKit();
    const heights = itemList.map((it, i) => {
      const p = it.place;
      kit.setOwner(i, p.isl);
      return buildModel(it.model, kit.at(p.x, top, p.z, p.rot ?? 0, p.scale), rand) * p.scale;
    });
    const group = new THREE.Group();
    group.name = "island-items";
    scene.add(group);
    const built = kit.build(group, mats);
    const rendered = new Set();
    for (const mesh of built.meshes) for (const o of mesh.userData.ownerOf) rendered.add(o);
    ctx.addRuntime({ onTime: (min, k) => (mats.glow.emissiveIntensity = k.night * POI.glow.intensity) });

    // 點選用的隱形方塊（每項一個實例），不加進場景，只拿來 raycast；高度含島的靜態浮起量
    const proxy = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshBasicMaterial(), itemList.length);
    const m4 = new THREE.Matrix4();
    itemList.forEach((it, i) => proxy.setMatrixAt(i, m4.makeScale(it.place.scale, heights[i], it.place.scale).setPosition(it.place.x, top + float.lift(it.place.isl), it.place.z)));
    proxy.computeBoundingSphere();

    // 選取項目時以換色高亮，取消時還原
    let tinted = -1;
    svc.on((sel) => {
      const k = sel.item === null ? -1 : itemList.findIndex((it) => it.id === sel.item);
      if (tinted >= 0) built.tint(tinted, SELECT.color, 0);
      if (k >= 0) built.tint(k, SELECT.color, SELECT.mix);
      tinted = k;
      markDirty();
    });

    // 衛星島名牌：除了引擎原本的飛行監聽，再加選取島
    for (const it of ctx.labels.items) {
      if (it.kind !== "satellite") continue;
      const isl = islands.find((s) => s.name === it.text);
      if (isl) it.el.addEventListener("click", () => svc.select({ island: isl.id }));
    }

    // 點擊：與 pointerdown 位移小於拖曳門檻才算；點到項目選項目，點到島外的水面清除選取
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -ctx.groundY);
    const hit = new THREE.Vector3();
    const rings = scene0.satellites.map((s) => s.rings[0]);
    let down = null;
    stage.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
    stage.addEventListener("pointerup", (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]);
      down = null;
      if (moved > (e.pointerType === "mouse" ? NAV.dragPx : NAV.dragPxTouch)) return;
      const r = ctx.renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(proxy);
      if (hits.length) return svc.select({ item: itemList[hits[0].instanceId].id });
      if (!raycaster.ray.intersectPlane(plane, hit)) return;
      if (!rings.some((ring) => pointInRing([hit.x, hit.z], ring))) svc.clear();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && (svc.selection.island !== null || svc.selection.item !== null)) svc.clear();
    });

    // 除錯欄位（?debug=1）：以串接方式擴充，不覆寫前一個模組
    const prev = ctx.exposeDebug;
    ctx.exposeDebug = (base) => ({
      ...(prev ? prev(base) : base),
      islands: { count: islands.length, ids: islands.map((s) => s.id), select: (id) => svc.select({ island: id }), selected: () => svc.selection.island, clear: () => svc.clear() },
      items: { count: itemList.length, rendered: rendered.size, open: (id) => svc.select({ item: id }) },
      bridges: { count: ctx.bridgeCount },
    });
  },
});
