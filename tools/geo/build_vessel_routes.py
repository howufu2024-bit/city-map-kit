# -*- coding: utf-8 -*-
"""船隻航線：讀 city.config.json 的 vessels.harbors、vessels.routes、vessels.boats，換算成世界座標折線並避開島面，
寫入 data/geo/decor.json 的新鍵 vessel_routes、vessel_boats（前端 web/js/vessel-data.js 的 buildRoutes、buildBoats 讀取）。

用法：CITY_DIR=cities/<id> python -X utf8 tools/geo/build_vessel_routes.py
需先跑過 build_scene.py（scene.json）與 build_decor.py（decor.json）。

啟用條件：features.vessels 開啟且 vessels.routes 至少一條。條件不成立時不寫新鍵（decor.json 已有這兩鍵時移除，讓重跑可還原）；
沿用內建航線的城市（基準城市）decor.json 不得出現這兩鍵。

設定格式（座標點可為 {lat, lng, district}、[lat, lng] 或世界座標 {x, z}；district 可為塊名或鄉名，群島模式各塊有各自的 xform）：
  vessels.harbors[]  {id, name: [中, 英], lat, lng, district}
  vessels.routes[]   {id, from: 港口代號, to: 港口代號（loop 時可省略）, loop: 布林, via: [座標點...], name: [中, 英]（可省略，預設取港名）}
  vessels.boats[]    {id, kind, route, speed, phase, name: [中, 英], tint（可省略）}
輸出：
  vessel_routes  {航線代號: {loop, port, portEn, pts: [[x, z]...]}}
  vessel_boats   [{id, kind, route, speed, phase, name}...]

航線演算法：島面聯集外擴 MARGIN（1.1，同 vessel-data.js）加餘裕後的區域當障礙，節點取障礙外圍頂點，A* 找最短折線；
港口與途經點落在障礙內時，推到最近的障礙外。折線再加密到相鄰點最長 DENSIFY，並以前端相同的 Catmull-Rom 取樣驗算離岸距離，不足時加大餘裕重算。
不使用 hashlib、ssl、urllib（tools/geo/README.md）。
"""
import heapq
import json
import math
import os
import sys

import numpy as np
import shapely
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points, unary_union

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city as C  # noqa: E402

MARGIN = 1.1            # 離最近岸線的下限，同 web/js/vessel-data.js 的 MARGIN
SLACKS = (0.03, 0.15, 0.3, 0.5, 0.8)   # 障礙再外擴的餘裕：取樣誤差與折線轉角的緩衝，驗算不過時依序加大
RING_EXTRA = 0.2        # 節點環比障礙再外一圈，避免節點正壓在障礙邊界上
DENSIFY = 2.0           # 折線加密後相鄰點最長距離（降低 Catmull-Rom 在轉角的過衝）
SPLINE_PER = 20         # 同 vessel-data.js splineDense 的 per
SAMPLES = 160           # 同 vessel-data.js sampleRoute 的 n


def r2(v):
    return round(float(v), 2)


def rings_poly(rings):
    return Polygon(rings[0], rings[1:]).buffer(0)


# ── 座標 ──
def to_world_raw(lat, lng, lat0, lng0):
    """經緯度 → 未縮放世界座標；同 corridors.py 的 to_world 去掉 xform 的部分"""
    x = (lng - lng0) * math.cos(math.radians(lat0)) * 111320 / 100
    z = -(lat - lat0) * 110574 / 100
    return x, z


def apply_xform(xf, x, z):
    s = xf['scale']
    return (x - xf['origin'][0]) * s + xf['offset'][0], (z - xf['origin'][1]) * s + xf['offset'][1]


def land_union(scene):
    """所有島頂面（同 vessel-data.js landRings：islands 的 polys 與 satellites 的 rings）"""
    geoms = []
    for d in scene['islands']:
        geoms += [rings_poly(r) for r in d['polys']]
    for s in scene.get('satellites', []):
        geoms.append(rings_poly(s['rings']))
    return unary_union(geoms)


def xform_index(scene):
    """名稱 → [(xform, 幾何)]：塊名對一組；鄉名對其下各塊（群島模式）；沒有塊的鄉與外圍小島各對自己"""
    by_district = {d['name']: (d.get('xform') or next(i['xform'] for i in scene['islands'] if i['isl'] == d['isl']), unary_union([rings_poly(r) for r in d['polys']])) for d in scene['districts']}
    out = {n: [v] for n, v in by_district.items()}
    for i in scene['islands']:
        pieces = [by_district[n] for n in i['districts'] if n in by_district]
        if i['name'] not in out:
            out[i['name']] = pieces or [(i['xform'], unary_union([rings_poly(r) for r in i['polys']]))]
    for s in scene.get('satellites', []):
        out.setdefault(s['name'], [(s['xform'], rings_poly(s['rings']))])
    return out


def locate(pt, scene, lat0, lng0, default_district=None, index=None):
    """座標點 → 世界座標 [x, z]。pt 為 {x, z}（世界座標）、{lat, lng, district?}、[lat, lng] 或 [lat, lng, district]"""
    if isinstance(pt, dict) and 'x' in pt and 'z' in pt:
        return float(pt['x']), float(pt['z'])
    if isinstance(pt, dict):
        lat, lng, district = pt['lat'], pt['lng'], pt.get('district') or default_district
    else:
        lat, lng = pt[0], pt[1]
        district = pt[2] if len(pt) > 2 else default_district
    index = index or xform_index(scene)
    if district not in index:
        raise ValueError('找不到區或鄉名「%s」（scene.json 的 districts、islands、satellites 名稱）' % district)
    raw = to_world_raw(lat, lng, lat0, lng0)
    best = None
    for xf, geom in index[district]:   # 鄉名對多塊時，落在塊內者勝，否則取離塊最近者（同 place_poi.pick_piece）
        w = apply_xform(xf, *raw)
        d = 0.0 if geom.contains(Point(*w)) else geom.distance(Point(*w))
        if best is None or d < best[0]:
            best = (d, w)
    return best[1]


# ── 路徑 ──
class Planner:
    def __init__(self, land, slack):
        self.slack = slack
        obst = land.buffer(MARGIN + slack, quad_segs=8)
        # 填掉障礙內的孔（被島圍住的海灣與島內水域）：港口在灣內時直接推到灣外，不會有走不出去的區域
        self.block = unary_union([Polygon(g.exterior) for g in getattr(obst, 'geoms', [obst])])
        shapely.prepare(self.block)
        ring = unary_union([Polygon(g.exterior) for g in getattr(land.buffer(MARGIN + slack + RING_EXTRA, quad_segs=4), 'geoms', [land.buffer(MARGIN + slack + RING_EXTRA, quad_segs=4)])])
        ring = ring.simplify(RING_EXTRA * 0.75)
        nodes = []
        for g in getattr(ring, 'geoms', [ring]):
            nodes += list(g.exterior.coords)[:-1]
        self.nodes = np.array(nodes, dtype=float) if nodes else np.zeros((0, 2))
        self.land = land

    def free_point(self, p):
        """落在障礙內的點推到最近的障礙外（再多 RING_EXTRA）；已在障礙外時原樣回傳"""
        pt = Point(*p)
        if not self.block.intersects(pt):
            return (float(p[0]), float(p[1]))
        q = nearest_points(self.block.boundary, pt)[0]
        v = np.array([q.x - p[0], q.y - p[1]])
        n = np.hypot(*v)
        if n < 1e-9:   # 點正好在邊界上：改取離島面最近點的反方向
            lp = nearest_points(self.land, pt)[0]
            v = np.array([p[0] - lp.x, p[1] - lp.y])
            n = np.hypot(*v) or 1.0
        out = np.array([q.x, q.y]) + v / n * RING_EXTRA
        # 推出去後仍在障礙內（例如相鄰島的障礙交疊）：沿同方向再推
        for _ in range(20):
            if not self.block.intersects(Point(*out)):
                break
            out = out + v / n * RING_EXTRA
        return (float(out[0]), float(out[1]))

    def visible(self, a, bs):
        """a 到 bs（N×2）每點的線段是否不碰障礙；回傳布林陣列"""
        if not len(bs):
            return np.zeros(0, dtype=bool)
        lines = shapely.linestrings(np.stack([np.broadcast_to(a, bs.shape), bs], axis=1))
        return ~shapely.intersects(self.block, lines)

    def path(self, a, b):
        """a 到 b 的最短折線（A*，節點為障礙外圍頂點；邊在展開時才驗算可視）。回傳點列，含 a、b"""
        pts = np.vstack([np.array([a, b], dtype=float), self.nodes])
        goal = 1
        if self.visible(pts[0], pts[goal:goal + 1])[0]:
            return [tuple(pts[0]), tuple(pts[1])]
        h = lambda i: float(np.hypot(*(pts[i] - pts[goal])))
        best = {0: 0.0}
        prev = {}
        heap = [(h(0), 0)]
        done = set()
        while heap:
            _, u = heapq.heappop(heap)
            if u in done:
                continue
            done.add(u)
            if u == goal:
                out = [goal]
                while out[-1] in prev:
                    out.append(prev[out[-1]])
                return [tuple(pts[i]) for i in reversed(out)]
            cand = np.array([i for i in range(len(pts)) if i != u and i not in done])
            if not len(cand):
                continue
            ok = self.visible(pts[u], pts[cand])
            for i in cand[ok]:
                g = best[u] + float(np.hypot(*(pts[u] - pts[i])))
                if g < best.get(int(i), float('inf')):
                    best[int(i)] = g
                    prev[int(i)] = u
                    heapq.heappush(heap, (g + h(int(i)), int(i)))
        raise ValueError('找不到避開島面的航線（起訖點被島圍住？）')


def densify(pts, closed):
    """相鄰點最長 DENSIFY；closed 時含最後一點接回第一點的那段（不重複第一點）"""
    seq = pts + [pts[0]] if closed else pts
    out = [seq[0]]
    for a, b in zip(seq, seq[1:]):
        n = max(1, math.ceil(math.hypot(b[0] - a[0], b[1] - a[1]) / DENSIFY))
        for k in range(1, n + 1):
            out.append((a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n))
    return out[:-1] if closed else out


def dedupe(pts, eps=1e-6):
    out = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > eps:
            out.append(p)
    return out


# ── 與前端相同的取樣（vessel-data.js splineDense、sampleRoute），用來驗算離岸距離 ──
def spline_dense(pts, closed):
    n = len(pts)
    P = np.array(pts, dtype=float)
    get = (lambda i: P[i % n]) if closed else (lambda i: P[max(0, min(n - 1, i))])
    out = []
    for s in range(n if closed else n - 1):
        p0, p1, p2, p3 = get(s - 1), get(s), get(s + 1), get(s + 2)
        for k in range(SPLINE_PER):
            t = k / SPLINE_PER
            t2, t3 = t * t, t * t * t
            out.append(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    if not closed:
        out.append(P[-1].copy())
    return np.array(out)


def sample_route(pts, closed):
    dense = spline_dense(pts, closed)
    if closed:
        dense = np.vstack([dense, dense[:1]])
    seg = np.hypot(*(dense[1:] - dense[:-1]).T)
    cum = np.concatenate([[0], np.cumsum(seg)])
    length = cum[-1]
    count = SAMPLES if closed else SAMPLES + 1
    d = np.arange(count) / SAMPLES * length
    return np.column_stack([np.interp(d, cum, dense[:, 0]), np.interp(d, cum, dense[:, 1])])


def check_route(pts, closed, land):
    """取樣點的 (落在島面的點數, 離島面最近距離)"""
    s = sample_route(pts, closed)
    ps = shapely.points(s)
    on_land = int(shapely.intersects(land, ps).sum())
    return on_land, float(shapely.distance(land, ps).min())


# ── 主流程 ──
def route_anchors(route, harbors, scene, lat0, lng0, index):
    src = harbors.get(route.get('from'))
    if src is None:
        raise ValueError('航線 %s 的 from「%s」不在 vessels.harbors' % (route['id'], route.get('from')))
    pts = [locate(src, scene, lat0, lng0, index=index)]
    for v in route.get('via', []):
        pts.append(locate(v, scene, lat0, lng0, default_district=src.get('district'), index=index))
    dst = None
    if route.get('to'):
        dst = harbors.get(route['to'])
        if dst is None:
            raise ValueError('航線 %s 的 to「%s」不在 vessels.harbors' % (route['id'], route['to']))
        pts.append(locate(dst, scene, lat0, lng0, index=index))
    if not route.get('loop') and dst is None:
        raise ValueError('航線 %s 不是 loop 時必須有 to' % route['id'])
    if len(pts) < 2:
        raise ValueError('航線 %s 至少要兩個點（from 加 via 或 to）' % route['id'])
    return pts, src, dst


def plan(cfg_vessels, scene, lat0, lng0):
    """回傳 (vessel_routes, vessel_boats)，無航線時回 (None, None)"""
    routes = cfg_vessels.get('routes') or []
    if not routes:
        return None, None
    harbors = {h['id']: h for h in cfg_vessels.get('harbors', [])}
    land = land_union(scene)
    index = xform_index(scene)
    shapely.prepare(land)
    out = {}
    for r in routes:
        closed = bool(r.get('loop'))
        anchors, src, dst = route_anchors(r, harbors, scene, lat0, lng0, index)
        done = None
        for slack in SLACKS:
            pl = Planner(land, slack)
            a = [pl.free_point(p) for p in anchors]
            legs = list(zip(a, a[1:] + ([a[0]] if closed else [])))
            line = []
            for p, q in legs:
                line += pl.path(p, q)[:-1]
            if not closed:
                line.append(a[-1])
            line = dedupe(line)
            if closed and len(line) > 1 and math.hypot(line[0][0] - line[-1][0], line[0][1] - line[-1][1]) < 1e-6:
                line = line[:-1]
            line = densify(line, closed)
            on_land, mn = check_route(line, closed, land)
            if on_land == 0 and mn >= MARGIN:
                done = line
                break
        if done is None:
            raise ValueError('航線 %s 在最大餘裕下仍離岸 %.2f（< %.1f）或碰島，請調整 via' % (r['id'], mn, MARGIN))
        names = r.get('name') or ([src['name'][0] if dst is None or dst is src else src['name'][0] + '・' + dst['name'][0],
                                   src['name'][1] if dst is None or dst is src else src['name'][1] + ' / ' + dst['name'][1]])
        out[r['id']] = {'loop': closed, 'port': names[0], 'portEn': names[1], 'pts': [[r2(x), r2(z)] for x, z in done]}
    boats = []
    for b in cfg_vessels.get('boats', []):
        if b.get('route') not in out:
            raise ValueError('船 %s 的 route「%s」不在 vessels.routes' % (b.get('id'), b.get('route')))
        boats.append(dict(b))
    return out, boats


def main():
    if not C.feature('vessels'):
        routes = boats = None
        print('vessels 未開啟：不寫 vessel_routes、vessel_boats')
    else:
        try:
            with open(os.path.join(C.GEO, 'scene.json'), encoding='utf-8') as f:
                scene = json.load(f)
            routes, boats = plan(C.CFG.get('vessels', {}), scene, C.LAT0, C.LNG0)
        except ValueError as e:
            raise SystemExit('build_vessel_routes：' + str(e))
        if routes is None:
            print('vessels.routes 未設定：不寫 vessel_routes、vessel_boats')
    path = os.environ.get('KH_DECOR_OUT') or os.path.join(C.GEO, 'decor.json')
    if not os.path.exists(path):
        if routes is None:
            return
        raise SystemExit('build_vessel_routes：decor.json 不存在（請先跑 build_decor.py）：%s' % path)
    with open(path, encoding='utf-8') as f:
        raw = f.read()
    decor = json.loads(raw)
    if routes is None:
        if 'vessel_routes' not in decor and 'vessel_boats' not in decor:
            return   # 不動檔案（沒有航線設定的城市逐位元組不變）
        decor.pop('vessel_routes', None)
        decor.pop('vessel_boats', None)
    else:
        decor['vessel_routes'] = routes
        decor['vessel_boats'] = boats
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(decor, f, ensure_ascii=False, separators=(',', ':'))
    if routes is not None:
        land = land_union(scene)
        print('vessel_routes：%d 條、vessel_boats：%d 艘' % (len(routes), len(boats)))
        for rid, r in routes.items():
            on_land, mn = check_route([tuple(p) for p in r['pts']], r['loop'], land)
            print('  %s：%d 點、%s、離岸最小 %.2f、碰島點 %d' % (rid, len(r['pts']), '環形' if r['loop'] else '往返', mn, on_land))


if __name__ == '__main__':
    main()
