// 軌道拱橋橋面與車廂四角的餘裕驗算（純函式、不依賴 three.js，Node 與瀏覽器共用）。
// 與 trains.js 相同的路徑（島上軌道為 centripetal Catmull-Rom、拱橋為 a→b 直線）與車廂擺法（前後轉向架中點與連線、相鄰車廂足跡穿插時往後退），
// 掃過整條線的所有列車位置，量車廂四角相對橋面中線的橫向距離（只計最近的軌道取樣點在該橋上、且投影落在橋面長度內的角）。
// 橋面本身是 a→b 的直板，所以「外突」就是角點到橋面中線的橫向距離；餘裕 = 橋面半寬 − 外突。

// 拱橋的分段數：與 geo.js archBridgeGeometry 相同（每段一塊直板；加寬也以段為單位）
export const bridgeSegments = (b) => Math.min(48, Math.max(10, Math.round(Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]) / 1.2)));

// 橋面識別碼：線別＋起點座標（scene.json 的橋沒有 id）
export const bridgeKey = (b) => `${b.line}:${b.a[0]},${b.a[1]}`;

// 第 i 段橋面的半寬：基本半寬 base；離橋頭（起點端 / 終點端）不到 flare 的段，取 wide[橋] 的 [起點端, 終點端] 半寬與 base 的較大值（0 為不加寬）
export function segmentHalf(b, i, { base, flare, wide }) {
  const len = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
  const n = bridgeSegments(b);
  const w = wide?.[bridgeKey(b)];
  if (!w) return base;
  let h = base;
  if ((i / n) * len < flare) h = Math.max(h, w[0]);
  if ((1 - (i + 1) / n) * len < flare) h = Math.max(h, w[1]);
  return h;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// three.js CatmullRomCurve3 (centripetal) 的 XZ 版：getPointAt 依弧長等速（200 段查表）
function catmull(coords) {
  const pts = coords.map(([x, z]) => [x, z]);
  const n = pts.length;
  const poly = (x0, x1, x2, x3, dt0, dt1, dt2) => {
    let t1 = (x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1;
    let t2 = (x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2;
    t1 *= dt1;
    t2 *= dt1;
    return [x1, t1, -3 * x1 + 3 * x2 - 2 * t1 - t2, 2 * x1 - 2 * x2 + t1 + t2];
  };
  const getPoint = (t) => {
    const p = (n - 1) * t;
    let i = Math.floor(p);
    let w = p - i;
    if (w === 0 && i === n - 1) {
      i = n - 2;
      w = 1;
    }
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p0 = i > 0 ? pts[i - 1] : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
    const p3 = i + 2 < n ? pts[i + 2] : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
    let dt1 = dist(p1, p2) ** 0.5;
    let dt0 = dist(p0, p1) ** 0.5;
    let dt2 = dist(p2, p3) ** 0.5;
    if (dt1 < 1e-4) dt1 = 1;
    if (dt0 < 1e-4) dt0 = dt1;
    if (dt2 < 1e-4) dt2 = dt1;
    const px = poly(p0[0], p1[0], p2[0], p3[0], dt0, dt1, dt2);
    const pz = poly(p0[1], p1[1], p2[1], p3[1], dt0, dt1, dt2);
    return [px[0] + px[1] * w + px[2] * w * w + px[3] * w ** 3, pz[0] + pz[1] * w + pz[2] * w * w + pz[3] * w ** 3];
  };
  const DIV = 200;
  const arc = [0];
  let last = getPoint(0);
  let sum = 0;
  for (let d = 1; d <= DIV; d++) {
    const q = getPoint(d / DIV);
    sum += dist(q, last);
    arc.push(sum);
    last = q;
  }
  const getPointAt = (u) => {
    const target = u * sum;
    let lo = 0;
    let hi = arc.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      const c = arc[m] - target;
      if (c < 0) lo = m + 1;
      else if (c > 0) hi = m - 1;
      else {
        hi = m;
        break;
      }
    }
    const i = hi;
    let t;
    if (arc[i] === target) t = i / (arc.length - 1);
    else t = (i + (target - arc[i]) / (arc[i + 1] - arc[i])) / (arc.length - 1);
    return getPoint(t);
  };
  return { length: sum, getPointAt };
}

// 與 trains.js buildPath 相同的串接與取樣（只留 XZ 與橋面索引）
export function buildLinePath(scene, line, sample = 0.2) {
  const pieces = scene.rail.filter((r) => r.line === line && r.coords.length >= 2).map((r) => ({ kind: "piece", r, a: r.coords[0], b: r.coords[r.coords.length - 1] }));
  const bridges = scene.bridges.filter((b) => b.kind === "rail" && b.line === line).map((b) => ({ kind: "bridge", br: b, a: b.a, b: b.b }));
  const els = [...pieces, ...bridges];
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05;
  const linked = (el, end) => els.find((o) => o !== el && (near(o.a, end) || near(o.b, end)));
  const startEl = els.find((el) => !linked(el, el.a));
  let start = startEl ? { el: startEl, from: "a" } : null;
  if (!start) {
    const e = els.find((el) => !linked(el, el.b));
    start = e ? { el: e, from: "b" } : { el: els[0], from: "a" };
  }
  const order = [];
  const used = new Set();
  let cur = start.el;
  let from = start.from;
  while (cur && !used.has(cur)) {
    used.add(cur);
    order.push({ el: cur, rev: from === "b" });
    const exit = from === "a" ? cur.b : cur.a;
    const nx = els.find((o) => !used.has(o) && (near(o.a, exit) || near(o.b, exit)));
    if (!nx) break;
    from = near(nx.a, exit) ? "a" : "b";
    cur = nx;
  }
  const loop = order.length === els.length && near(order[0].rev ? order[0].el.b : order[0].el.a, order.at(-1).rev ? order.at(-1).el.a : order.at(-1).el.b);
  const X = [];
  const Z = [];
  const BR = [];
  const push = (x, z, br) => {
    const n = X.length;
    if (n && Math.hypot(X[n - 1] - x, Z[n - 1] - z) < 1e-4) return;
    X.push(x);
    Z.push(z);
    BR.push(br);
  };
  for (const { el, rev } of order) {
    if (el.kind === "piece") {
      const curve = catmull(el.r.coords);
      const n = Math.max(2, Math.ceil(curve.length / sample));
      for (let i = 0; i <= n; i++) {
        const p = curve.getPointAt(rev ? 1 - i / n : i / n);
        push(p[0], p[1], null);
      }
    } else {
      const b = el.br;
      const len = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
      const n = Math.max(2, Math.ceil(len / sample));
      for (let i = 0; i <= n; i++) {
        const t = rev ? 1 - i / n : i / n;
        push(b.a[0] + (b.b[0] - b.a[0]) * t, b.a[1] + (b.b[1] - b.a[1]) * t, b);
      }
    }
  }
  if (loop) push(X[0], Z[0], BR[0]);
  const S = [0];
  for (let i = 1; i < X.length; i++) S.push(S[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]));
  return { X, Z, S, BR, L: S[S.length - 1], loop };
}

function pointAt(p, s, out) {
  if (p.loop) s = ((s % p.L) + p.L) % p.L;
  else if (s < 0 || s > p.L) return false;
  let lo = 0;
  let hi = p.S.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (p.S[m] <= s) lo = m;
    else hi = m;
  }
  const seg = p.S[hi] - p.S[lo] || 1e-9;
  const k = (s - p.S[lo]) / seg;
  out[0] = p.X[lo] + (p.X[hi] - p.X[lo]) * k;
  out[1] = p.Z[lo] + (p.Z[hi] - p.Z[lo]) * k;
  return true;
}

// 兩車廂足跡矩形的穿插深度（分離軸法），與 trains.js footOverlap 相同
function footOverlap(a, c, f, hl, hw) {
  const fl = Math.hypot(f[0], f[1]) || 1;
  const bx = f[0] / fl;
  const bz = f[1] / fl;
  const al = Math.hypot(a.fx, a.fz) || 1;
  const ax = a.fx / al;
  const az = a.fz / al;
  const dx = c[0] - a.x;
  const dz = c[1] - a.z;
  let depth = Infinity;
  for (const [ux, uz] of [[ax, az], [-az, ax], [bx, bz], [-bz, bx]]) {
    const ra = hl * Math.abs(ax * ux + az * uz) + hw * Math.abs(-az * ux + ax * uz);
    const rb = hl * Math.abs(bx * ux + bz * uz) + hw * Math.abs(-bz * ux + bx * uz);
    depth = Math.min(depth, ra + rb - Math.abs(dx * ux + dz * uz));
  }
  return Math.max(0, depth);
}

// 掃過 line 的所有列車位置，回傳每座橋每段（bridgeSegments 段）的最大橫向外突，以及全線四角離中線取樣點的最大距離（trains.js scanCars 的 maxOut，供對照）
export function scanBridgeOverhang(scene, line, TR, step = 0.05) {
  const path = buildLinePath(scene, line);
  const bridges = scene.bridges.filter((b) => b.kind === "rail" && b.line === line);
  const stats = bridges.map((b) => {
    return { bridge: b, bins: new Array(bridgeSegments(b)).fill(0) };
  });
  const count = TR.cars[line];
  const pitch = TR.carLen + TR.gap;
  const bogie = TR.carLen * TR.bogie;
  const hl = TR.carLen / 2;
  const hw = TR.width / 2;
  const pc = [0, 0];
  const p0 = [0, 0];
  const p1 = [0, 0];
  const prev = { x: 0, z: 0, fx: 0, fz: 1 };
  let maxOut = 0;
  const pose = (sj) => {
    if (!pointAt(path, sj, pc)) return null;
    const okF = pointAt(path, sj + bogie, p1);
    const okB = pointAt(path, sj - bogie, p0);
    if (!okF) {
      p1[0] = pc[0];
      p1[1] = pc[1];
    }
    if (!okB) {
      p0[0] = pc[0];
      p0[1] = pc[1];
    }
    const f = sub(p1, p0);
    if (f[0] * f[0] + f[1] * f[1] < 1e-10) return null;
    if (okF && okB) {
      pc[0] = (p0[0] + p1[0]) / 2;
      pc[1] = (p0[1] + p1[1]) / 2;
    }
    return f;
  };
  for (let sN = 6; sN < path.L - 6; sN += step) {
    let have = false;
    for (let j = 0; j < count; j++) {
      const sj0 = sN - j * pitch;
      let f = null;
      for (let extra = 0, k = 0; k < 16; k++, extra += 0.05) {
        f = pose(sj0 - extra);
        if (!f || j === 0 || !have || footOverlap(prev, pc, f, hl, hw) <= TR.overlapTol) break;
      }
      if (!f) continue;
      const fl = Math.hypot(f[0], f[1]) || 1;
      const fx = f[0] / fl;
      const fz = f[1] / fl;
      for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const cx = pc[0] + fx * hl * a - fz * hw * b;
        const cz = pc[1] + fz * hl * a + fx * hw * b;
        let best = Infinity;
        let bi0 = -1;
        const lo = Math.max(0, path.S.findIndex((v) => v >= sj0 - 2));
        for (let i = lo; i < path.X.length && path.S[i] <= sj0 + 2; i++) {
          const d = Math.hypot(path.X[i] - cx, path.Z[i] - cz);
          if (d < best) {
            best = d;
            bi0 = i;
          }
        }
        if (best < Infinity) maxOut = Math.max(maxOut, best);
        for (const st of stats) {
          // 角點最近的路徑取樣點必須在這座橋上（轉到島上軌道的角不在橋面上，不計）
          if (bi0 < 0 || path.BR[bi0] !== st.bridge) continue;
          const [ax, az] = st.bridge.a;
          const dx = st.bridge.b[0] - ax;
          const dz = st.bridge.b[1] - az;
          const len = Math.hypot(dx, dz);
          const t = ((cx - ax) * dx + (cz - az) * dz) / (len * len);
          if (t < 0 || t > 1) continue;
          const lat = Math.abs(((cx - ax) * dz - (cz - az) * dx) / len);
          const bi = Math.min(bridgeSegments(st.bridge) - 1, Math.floor(t * bridgeSegments(st.bridge)));
          if (lat > st.bins[bi]) st.bins[bi] = lat;
        }
      }
      prev.x = pc[0];
      prev.z = pc[1];
      prev.fx = f[0];
      prev.fz = f[1];
      have = true;
    }
  }
  return { stats, maxOut };
}

// 依掃描結果算每座橋兩端需要的半寬（外突 + 餘裕，進位到 0.01）：只回傳需要加寬的橋；不需要加寬的那端為 0
export function neededEnds(stats, { base, flare, margin }) {
  const out = {};
  for (const { bridge, bins } of stats) {
    const len = Math.hypot(bridge.b[0] - bridge.a[0], bridge.b[1] - bridge.a[1]);
    const n = bins.length;
    const need = [0, 0];
    bins.forEach((v, i) => {
      const h = Math.ceil((v + margin) * 100 - 1e-9) / 100;
      if (h <= base) return;
      if ((i / n) * len < flare) need[0] = Math.max(need[0], h);
      if ((1 - (i + 1) / n) * len < flare) need[1] = Math.max(need[1], h);
    });
    if (need[0] || need[1]) out[bridgeKey(bridge)] = need;
  }
  return out;
}
