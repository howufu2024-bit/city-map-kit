// 詳情卡的模型縮圖：把單一景點的類別模型（或精選地標）在小場景裡離屏 render 到 render target，讀回像素畫進 canvas。
// 每個景點只算一次，結果以 dataURL 快取（上限 CARD.thumb.maxCache 筆）。不動主場景，也不觸發主迴圈 render。
import * as THREE from "three";
import { CARD, POI, SEED } from "./config.js";
import { createKit } from "./engine/kit.js";
import { buildModel, buildSign } from "./poi-models.js";
import { buildLandmark } from "./landmarks.js";
import { mulberry32 } from "./engine/geo.js";

export function createThumbs(renderer) {
  const T = CARD.thumb;
  const w = T.w * T.scale;
  const h = T.h * T.scale;
  const cache = new Map();
  let rt = null;
  let scene = null;
  let camera = null;
  let mats = null;
  let canvas = null;
  // render target 輸出線性色彩：讀回後以查表轉 sRGB
  const toSrgb = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    toSrgb[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  }

  function setup() {
    rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true });
    scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xfff6ee, 0xc9b6a8, 1.55));
    const sun = new THREE.DirectionalLight(0xfff1de, 1.35);
    sun.position.set(3, 6, 4);
    scene.add(sun);
    camera = new THREE.PerspectiveCamera(30, w / h, 0.05, 200);
    mats = {
      solid: new THREE.MeshStandardMaterial({ roughness: 0.85 }),
      glow: new THREE.MeshStandardMaterial({ roughness: 0.5, emissive: 0xffc777, emissiveIntensity: 0.25 }),
      depth: new THREE.MeshDepthMaterial(),
    };
    canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
  }

  function build(p) {
    const kit = createKit();
    kit.setOwner(0, 0);
    if (p.featured) {
      const k = 1;
      buildLandmark(p.landmark_key, kit.at(0, 0, 0, 0, k));
    } else {
      const b = kit.at(0, 0, 0, -0.35, POI.modelSizeBy[p.model] ?? POI.modelSize);
      buildSign(b, p.kind, buildModel(p.model, b, mulberry32(SEED + 2 + p.index)));
    }
    const group = new THREE.Group();
    kit.build(group, mats);
    return group;
  }

  function render(p) {
    if (!rt) setup();
    const group = build(p);
    scene.add(group);
    const box = new THREE.Box3();
    for (const m of group.children) {
      m.computeBoundingBox();
      box.union(m.boundingBox);
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dir = new THREE.Vector3(0.62, 0.55, 1).normalize();
    const dist = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 0.92;
    camera.position.copy(sphere.center).addScaledVector(dir, dist);
    camera.lookAt(sphere.center);
    camera.updateMatrixWorld();

    const prevTarget = renderer.getRenderTarget();
    const prevColor = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    const prevShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    const px = new Uint8Array(w * h * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevColor, prevAlpha);
    renderer.shadowMap.autoUpdate = prevShadow;

    scene.remove(group);
    for (const m of group.children) {
      m.geometry.dispose();
      m.dispose();
    }
    // 上下翻轉（WebGL 原點在左下）並轉 sRGB
    const g = canvas.getContext("2d");
    const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const src = (h - 1 - y) * w * 4;
      const dst = y * w * 4;
      for (let x = 0; x < w * 4; x += 4) {
        img.data[dst + x] = toSrgb[px[src + x]];
        img.data[dst + x + 1] = toSrgb[px[src + x + 1]];
        img.data[dst + x + 2] = toSrgb[px[src + x + 2]];
        img.data[dst + x + 3] = px[src + x + 3];
      }
    }
    g.putImageData(img, 0, 0);
    return canvas.toDataURL("image/png");
  }

  return {
    // 回傳 dataURL；render 失敗（例如 WebGL context 遺失）時回傳 null，卡片改顯示類別圖示
    get(p) {
      if (cache.has(p.id)) return cache.get(p.id);
      let url = null;
      try {
        url = render(p);
      } catch {
        url = null;
      }
      if (cache.size >= T.maxCache) cache.delete(cache.keys().next().value);
      cache.set(p.id, url);
      return url;
    },
  };
}
