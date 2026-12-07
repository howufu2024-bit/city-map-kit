# -*- coding: utf-8 -*-
"""高架軌道的實際幾何：與 web/js/rail.js 相同的 THREE.CatmullRomCurve3（centripetal）曲線、弧長參數與立柱位置。

scene.json 的軌道座標點很稀（一段可長達 15 單位），rail.js 以 Catmull-Rom 曲線畫圓管，彎道處曲線會偏離折線；
保留走廊、裝飾避讓、動物路網與驗收都改用這裡的曲線取樣，才與畫面上的軌道一致。
立柱：rail.js 取 n = floor(曲線長 / RAIL.pillar.spacing)，在 getPointAt(i / n)（i = 1 .. n - 1）各立一根。
曲線長與弧長參數都依 Three.js 預設的 arcLengthDivisions = 200 計算（與 rail.js 一致）。
"""
import bisect
import math

from shapely.geometry import LineString

PILLAR_SPACING = 1.6       # web/js/config.js RAIL.pillar.spacing
PILLAR_RADIUS = 0.045      # RAIL.pillar.radius（CylinderGeometry 底半徑為 1.3 倍）
RAIL_Y = 1.15              # RAIL.y
RAIL_RADIUS = 0.077        # RAIL.radius
TERRAIN_TOP = 0.6          # TERRAIN.top
PLATFORM_RADIUS = 0.3      # RAIL.platform.radius
DIVISIONS = 200


class Curve:
    def __init__(self, coords):
        self.p = [(float(x), float(z)) for x, z in coords]
        self._lengths = None

    def point(self, t):
        pts = self.p
        n = len(pts)
        p = (n - 1) * t
        i = math.floor(p)
        w = p - i
        if w == 0 and i == n - 1:
            i, w = n - 2, 1.0
        if i > 0:
            p0 = pts[i - 1]
        else:
            p0 = (2 * pts[0][0] - pts[1][0], 2 * pts[0][1] - pts[1][1])
        p1, p2 = pts[i], pts[i + 1]
        if i + 2 < n:
            p3 = pts[i + 2]
        else:
            p3 = (2 * pts[n - 1][0] - pts[n - 2][0], 2 * pts[n - 1][1] - pts[n - 2][1])
            if i == 0:
                # Three.js 兩端共用同一個暫存向量：只有兩點時 p0 也被改成 p3
                p0 = p3

        def d2(a, b):
            return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2

        dt0, dt1, dt2 = d2(p0, p1) ** 0.25, d2(p1, p2) ** 0.25, d2(p2, p3) ** 0.25
        if dt1 < 1e-4:
            dt1 = 1.0
        if dt0 < 1e-4:
            dt0 = dt1
        if dt2 < 1e-4:
            dt2 = dt1
        out = []
        for k in (0, 1):
            x0, x1, x2, x3 = p0[k], p1[k], p2[k], p3[k]
            t1 = ((x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1) * dt1
            t2 = ((x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2) * dt1
            c0, c1, c2, c3 = x1, t1, -3 * x1 + 3 * x2 - 2 * t1 - t2, 2 * x1 - 2 * x2 + t1 + t2
            out.append(c0 + c1 * w + c2 * w * w + c3 * w * w * w)
        return out[0], out[1]

    def lengths(self):
        if self._lengths is None:
            last = self.point(0)
            acc = [0.0]
            s = 0.0
            for k in range(1, DIVISIONS + 1):
                cur = self.point(k / DIVISIONS)
                s += math.hypot(cur[0] - last[0], cur[1] - last[1])
                acc.append(s)
                last = cur
            self._lengths = acc
        return self._lengths

    @property
    def length(self):
        return self.lengths()[-1]

    def u_to_t(self, u):
        L = self.lengths()
        target = u * L[-1]
        # 與 Three.js getUtoTmapping 相同的二分搜尋
        lo, hi = 0, len(L) - 1
        while lo <= hi:
            i = lo + (hi - lo) // 2
            c = L[i] - target
            if c < 0:
                lo = i + 1
            elif c > 0:
                hi = i - 1
            else:
                hi = i
                break
        i = hi
        if L[i] == target:
            return i / (len(L) - 1)
        seg = L[i + 1] - L[i]
        return (i + (target - L[i]) / seg) / (len(L) - 1)

    def point_at(self, u):
        return self.point(self.u_to_t(u))

    def tangent_at(self, u, h=1e-3):
        a = self.point_at(max(0.0, u - h))
        b = self.point_at(min(1.0, u + h))
        dx, dz = b[0] - a[0], b[1] - a[1]
        ln = math.hypot(dx, dz) or 1.0
        return dx / ln, dz / ln

    def pillars(self):
        n = math.floor(self.length / PILLAR_SPACING)
        return [self.point_at(i / n) for i in range(1, n)] if n > 0 else []

    def pillar_u(self):
        n = math.floor(self.length / PILLAR_SPACING)
        return [i / n for i in range(1, n)] if n > 0 else []

    def line(self, step=0.1):
        """依弧長每 step 取樣的折線（含兩端）"""
        k = max(2, int(math.ceil(self.length / step)) + 1)
        return LineString([self.point_at(i / (k - 1)) for i in range(k)])


_cache = {}


def rail_curves(scene):
    """scene.json 每條高架軌道（座標點至少兩個）的曲線：[(索引, rail 項目, Curve)]"""
    key = id(scene)
    if key not in _cache:
        _cache[key] = [(i, r, Curve(r['coords'])) for i, r in enumerate(scene['rail']) if len(r['coords']) >= 2]
    return _cache[key]


def rail_lines(scene, step=0.1):
    """每條高架軌道的曲線取樣折線：[(索引, rail 項目, LineString)]"""
    key = ('lines', id(scene), step)
    if key not in _cache:
        _cache[key] = [(i, r, c.line(step)) for i, r, c in rail_curves(scene)]
    return _cache[key]


def platforms(scene):
    """車站月台中心：與 rail.js 相同，同名車站（美麗島紅橘兩線）合成一座，位置逐一取平均。回傳 [(名稱, x, z)]"""
    by = {}
    order = []
    for s in scene['stations']:
        e = by.get(s['name'])
        if e:
            e[0], e[1] = (e[0] + s['pos'][0]) / 2, (e[1] + s['pos'][1]) / 2
        else:
            by[s['name']] = [s['pos'][0], s['pos'][1]]
            order.append(s['name'])
    return [(n, by[n][0], by[n][1]) for n in order]


def edge_cross_hits(a, b, ln):
    """線段 a→b 與軌道曲線 ln 的每個交點：[(交點 Point, 邊與軌道在交點處切線的夾角（度，0 到 90）)]。
    切線取交點前後弧長 0.05 的割線。build_walknet.py 移除穿越邊與 check_walkers.py 驗收共用此函式，
    且兩者都必須傳入「輸出到 walknet.json 的座標」（節點四捨五入到 0.01），否則短穿越邊的夾角會差 2 度以上。"""
    from shapely.geometry import LineString as _LS
    seg = _LS([(a[0], a[1]), (b[0], b[1])])
    ip = seg.intersection(ln)
    dx, dz = b[0] - a[0], b[1] - a[1]
    out = []
    for q in [g for g in getattr(ip, 'geoms', [ip]) if g.geom_type == 'Point']:
        s0 = ln.project(q)
        p0, p1 = ln.interpolate(max(0.0, s0 - 0.05)), ln.interpolate(min(ln.length, s0 + 0.05))
        tx, tz = p1.x - p0.x, p1.y - p0.y
        ang = math.degrees(math.acos(min(1.0, abs(dx * tx + dz * tz) / (math.hypot(dx, dz) * math.hypot(tx, tz) + 1e-12))))
        out.append((q, ang))
    return out
