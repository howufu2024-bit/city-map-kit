// 黏土零件庫：建模函式只推 {kind, matrix, color}，每種幾何最後合成一個 InstancedMesh、用 setColorAt 上色。
// 每個零件記住所屬內容項目（owner）與所在浮島（isl）：依 owner 整組換色（滑鼠停留、選取高亮），依 isl 跟著島上下浮動。
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

// 以固定雜訊把頂點往外推一點，做出手捏的不平整感（樹叢、泥岩）
function lumpy(geo, amount, seed) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  const key = new Map();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
    if (!key.has(k)) {
      const n = Math.sin(v.x * 71.3 + v.y * 37.9 + v.z * 19.7 + seed) * 43758.5453;
      key.set(k, 1 + (n - Math.floor(n) - 0.5) * amount);
    }
    v.multiplyScalar(key.get(k));
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// 三角柱（人字屋頂）：底面 y=0、屋脊 y=1，屋脊沿 x 軸
function gableGeometry() {
  const s = new THREE.Shape();
  s.moveTo(-0.5, 0);
  s.lineTo(0.5, 0);
  s.lineTo(0, 1);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false });
  g.translate(0, 0, -0.5);
  g.rotateY(Math.PI / 2);
  return g;
}

const up = (g) => g.translate(0, 0.5, 0);
// 稜柱（六角、八角）用平面法線，邊角才看得出是多邊形而不是圓柱
const faceted = (g) => {
  const f = g.toNonIndexed();
  f.computeVertexNormals();
  return f;
};

// 底面在 y=0 的幾何（box、cyl、cone…）用 y 表示底面高度；ball 用 y 表示球心
export const GEO = {
  rbox: up(new RoundedBoxGeometry(1, 1, 1, 2, 0.14)),
  box: up(new THREE.BoxGeometry(1, 1, 1)),
  cyl: up(new THREE.CylinderGeometry(0.5, 0.5, 1, 18)),
  cone: up(new THREE.ConeGeometry(0.5, 1, 18)),
  hex: faceted(up(new THREE.CylinderGeometry(0.5, 0.5, 1, 6))),
  oct: faceted(up(new THREE.CylinderGeometry(0.5, 0.5, 1, 8))),
  hip: up(new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4)),
  ball: new THREE.SphereGeometry(0.5, 18, 12),
  dome: new THREE.SphereGeometry(0.5, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 2, 1),
  leaf: lumpy(new THREE.IcosahedronGeometry(0.5, 1), 0.24, 3),
  crag: up(lumpy(new THREE.ConeGeometry(0.5, 1, 9, 4), 0.22, 11)),
  gable: gableGeometry(),
  torus: new THREE.TorusGeometry(0.5, 0.11, 8, 28).rotateX(Math.PI / 2),
  arch: new THREE.TorusGeometry(0.5, 0.12, 6, 14, Math.PI),
  glow: up(new THREE.BoxGeometry(1, 1, 1)),
  glowcyl: up(new THREE.CylinderGeometry(0.5, 0.5, 1, 18, 1, true)),
  bulb: new THREE.SphereGeometry(0.5, 10, 8),
};
const GLOW = new Set(["glow", "glowcyl", "bulb"]);
const NO_SHADOW = GLOW;

export function createKit() {
  const batches = new Map();
  let owner = -1;
  let island = 0;
  let tag = "";
  const e = new THREE.Euler();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();

  function part(kind, x, y, z, sx, sy, sz, color, ry = 0, rx = 0, rz = 0) {
    if (!batches.has(kind)) batches.set(kind, []);
    const m = new THREE.Matrix4().compose(p.set(x, y, z), q.setFromEuler(e.set(rx, ry, rz, "YXZ")), s.set(sx, sy, sz));
    batches.get(kind).push({ m, color, owner, isl: island, tag });
  }

  // 區域座標：原點 (cx, cy, cz)、朝向 rot、縮放 k；所有建模函式都在這個座標系裡擺零件
  function at(cx, cy, cz, rot = 0, k = 1) {
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    const W = (x, z) => [cx + (x * c + z * sn) * k, cz + (-x * sn + z * c) * k];
    const P = (kind) => (x, y, z, sx, sy, sz, color, ry = 0, rx = 0, rz = 0) => {
      const [wx, wz] = W(x, z);
      part(kind, wx, cy + y * k, wz, sx * k, sy * k, sz * k, color, ry + rot, rx, rz);
    };
    const rbox = P("rbox");
    const hbox = P("box");
    return {
      k,
      world: W,
      // 之後推入的零件標上 tag（彩蛋、立牌等可整組隱藏的部分）
      tag: (t) => {
        tag = t;
      },
      sub: (x, z, ry = 0, y = 0, s = 1) => {
        const [wx, wz] = W(x, z);
        return at(wx, cy + y * k, wz, rot + ry, k * s);
      },
      // 太薄的方塊用直角盒，圓角才不會變形
      box: (x, y, z, w, h, d, col, ry, rx, rz) => (Math.min(w, h, d) > 0.07 ? rbox : hbox)(x, y, z, w, h, d, col, ry, rx, rz),
      hbox,
      cyl: (x, y, z, r, h, col, rx = 0, rz = 0, ry = 0) => P("cyl")(x, y, z, r * 2, h, r * 2, col, ry, rx, rz),
      cone: (x, y, z, r, h, col, rx = 0, rz = 0, ry = 0) => P("cone")(x, y, z, r * 2, h, r * 2, col, ry, rx, rz),
      hex: (x, y, z, r, h, col, ry = 0) => P("hex")(x, y, z, r * 2, h, r * 2, col, ry),
      oct: (x, y, z, r, h, col, ry = 0) => P("oct")(x, y, z, r * 2, h, r * 2, col, ry),
      hip: (x, y, z, w, h, d, col, ry = 0) => P("hip")(x, y, z, w, h, d, col, ry),
      gable: (x, y, z, w, h, d, col, ry = 0) => P("gable")(x, y, z, w, h, d, col, ry),
      ball: (x, y, z, r, col, sy = 1) => P("ball")(x, y, z, r * 2, r * 2 * sy, r * 2, col),
      // 三軸各自縮放的橢球（y 為球心）、橢圓頂（y 為底面）、扁平橢圓環
      blob: (x, y, z, rx, ry, rz, col, ry2 = 0) => P("ball")(x, y, z, rx * 2, ry * 2, rz * 2, col, ry2),
      dome2: (x, y, z, rx, h, rz, col, ry2 = 0) => P("dome")(x, y, z, rx * 2, h, rz * 2, col, ry2),
      ring2: (x, y, z, rx, rz, col, thick = 1, ry2 = 0) => P("torus")(x, y, z, rx * 2, thick * 0.4, rz * 2, col, ry2),
      dome: (x, y, z, r, col, sy = 1) => P("dome")(x, y, z, r * 2, r * sy, r * 2, col),
      leaf: (x, y, z, r, col, sy = 1) => P("leaf")(x, y, z, r * 2, r * 2 * sy, r * 2, col, x * 7 + z * 3),
      crag: (x, y, z, r, h, col, ry = 0) => P("crag")(x, y, z, r * 2, h, r * 2, col, ry),
      torus: (x, y, z, r, col, rx = 0, ry = 0, thick = 1) => P("torus")(x, y, z, r * 2, r * 2 * thick, r * 2, col, ry, rx),
      arch: (x, y, z, r, col, ry = 0, depth = 1) => P("arch")(x, y, z, r * 2, r * 2, r * 2 * depth, col, ry),
      glow: (x, y, z, w, h, d, col, ry = 0) => P("glow")(x, y, z, w, h, d, col, ry),
      gcyl: (x, y, z, r, h, col) => P("glowcyl")(x, y, z, r * 2, h, r * 2, col),
      bulb: (x, y, z, r, col) => P("bulb")(x, y, z, r * 2, r * 2, r * 2, col),
      // 兩點之間的細桿（纜繩、燈串線、斜撐）
      rod: (a, b, r, col) => {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const dz = b[2] - a[2];
        const len = Math.hypot(dx, dy, dz);
        const yaw = Math.atan2(dx, dz);
        const pitch = Math.atan2(Math.hypot(dx, dz), dy);
        P("cyl")(a[0], a[1], a[2], r * 2, len, r * 2, col, yaw, pitch, 0);
      },
    };
  }

  function setOwner(i, isl) {
    owner = i;
    island = isl;
  }
  // 之後推入的零件標上 tag（例如立牌），build 後可依 owner 與 tag 整組隱藏
  function setTag(t) {
    tag = t;
  }

  function build(parent, mats) {
    const meshes = [];
    const owners = new Map();
    const tagged = new Map();
    const col = new THREE.Color();
    for (const [kind, items] of batches) {
      const geo = GEO[kind].clone();
      const flt = new Float32Array(items.length * 3);
      items.forEach((it, i) => flt.set([it.isl, it.isl, 0], i * 3));
      geo.setAttribute("aFloat", new THREE.InstancedBufferAttribute(flt, 3));
      const mesh = new THREE.InstancedMesh(geo, GLOW.has(kind) ? mats.glow : mats.solid, items.length);
      const ownerOf = new Int32Array(items.length);
      items.forEach((it, i) => {
        mesh.setMatrixAt(i, it.m);
        mesh.setColorAt(i, col.set(it.color));
        ownerOf[i] = it.owner;
        if (!owners.has(it.owner)) owners.set(it.owner, []);
        owners.get(it.owner).push(meshes.length, i, it.m);
        if (it.tag) {
          const key = `${it.owner}|${it.tag}`;
          if (!tagged.has(key)) tagged.set(key, []);
          tagged.get(key).push(meshes.length, i, it.m);
        }
      });
      mesh.castShadow = !NO_SHADOW.has(kind);
      if (mesh.castShadow) mesh.customDepthMaterial = mats.depth;
      mesh.receiveShadow = true;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.name = `kit-${kind}`;
      mesh.userData = { kind, ownerOf, base: mesh.instanceColor.array.slice() };
      parent.add(mesh);
      meshes.push(mesh);
    }
    batches.clear();
    const target = new THREE.Color();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const off = new Set();
    const mv = new THREE.Matrix4();
    const goneOwners = new Set();
    // 把某個 owner 的所有零件依序往 steps 的每個 [color, t] 混色（空陣列 = 原色）
    function mix(o, steps) {
      const list = owners.get(o);
      if (!list) return;
      for (let j = 0; j < list.length; j += 3) {
        const mesh = meshes[list[j]];
        const i = list[j + 1];
        const b = mesh.userData.base;
        col.setRGB(b[i * 3], b[i * 3 + 1], b[i * 3 + 2]);
        for (const [c, t] of steps) if (t > 0) col.lerp(target.set(c), t);
        mesh.setColorAt(i, col);
        mesh.instanceColor.needsUpdate = true;
      }
    }
    return {
      meshes,
      mix,
      // 把某個 owner 的所有零件往 color 混 t（0 = 原色）
      tint: (o, color, t) => mix(o, [[color, t]]),
      // 顯示或隱藏某個 owner 標了 tag 的零件（隱藏 = 縮放成 0，陰影一起消失）
      show(o, t, on) {
        const list = tagged.get(`${o}|${t}`);
        if (!list) return;
        if (on) off.delete(`${o}|${t}`);
        else off.add(`${o}|${t}`);
        for (let j = 0; j < list.length; j += 3) {
          const mesh = meshes[list[j]];
          mesh.setMatrixAt(list[j + 1], on && !goneOwners.has(o) ? list[j + 2] : zero);
          mesh.instanceMatrix.needsUpdate = true;
        }
      },
      // 把某個 owner 標了 tag 的零件整組往上抬 dy（彩蛋戰艦的浮動）；已隱藏的 tag 不處理
      lift(o, t, dy) {
        const key = `${o}|${t}`;
        const list = tagged.get(key);
        if (!list || off.has(key)) return;
        for (let j = 0; j < list.length; j += 3) {
          meshes[list[j]].setMatrixAt(list[j + 1], mv.makeTranslation(0, dy, 0).multiply(list[j + 2]));
          meshes[list[j]].instanceMatrix.needsUpdate = true;
        }
      },
      // 把某個 owner 的所有零件平移 (dx, dz)（相對於建模時的位置）；gone 為 true 時整組縮成 0（群組收合時的成員）。
      // 已用 show 隱藏的 tag 維持隱藏
      shift(o, dx, dz, gone = false) {
        const list = owners.get(o);
        if (!list) return;
        if (gone) goneOwners.add(o);
        else goneOwners.delete(o);
        const tagOf = new Map();
        for (const key of off) {
          const [oo, tg] = key.split("|");
          if (+oo === o) tagOf.set(tg, true);
        }
        const hiddenParts = new Set();
        for (const tg of tagOf.keys()) {
          const tl = tagged.get(`${o}|${tg}`);
          for (let j = 0; j < tl.length; j += 3) hiddenParts.add(`${tl[j]}|${tl[j + 1]}`);
        }
        for (let j = 0; j < list.length; j += 3) {
          const mesh = meshes[list[j]];
          const i = list[j + 1];
          if (gone || hiddenParts.has(`${list[j]}|${i}`)) mesh.setMatrixAt(i, zero);
          else mesh.setMatrixAt(i, mv.makeTranslation(dx, 0, dz).multiply(list[j + 2]));
          mesh.instanceMatrix.needsUpdate = true;
        }
      },
    };
  }

  return { at, setOwner, setTag, build };
}
