# -*- coding: utf-8 -*-
"""階段 4A 動物旅客的步行路網：輸出 data/geo/walknet.json，前端 web/js/walk-core.js 直接讀取。

  1. 核心島：scene-roads.json 的道路依島分組，shapely 節點化（交叉處切開）後拆成邊；跨島道路拱橋（scene.json bridges，kind = road）
     接成橋邊，前端依 archBridgeGeometry 的公式算橋面高度。
  2. 格點小徑：外圍島沒有道路，核心島市區道路稀疏且常貼著景點，在島面空地以固定間距鋪格點、八方向相連，避開島緣圓角、
     內陸水域與障礙物，並接到附近的道路節點。前端尋路時小徑權重較高，旅客優先走道路。
  3. 障礙物：裝飾建築（矩形）、樹（樹冠縮小，只看樹幹附近）、景點與地標佔地（圓）、高架軌道正下方（沿 rail.js 的 Catmull-Rom 曲線，
     tools/geo/rail_geom.py）與立柱。邊與障礙物的距離小於 CLEAR 就移除，旅客身體（半寬約 0.12）不會穿過建築。
     軌道下方穿越點（decor.json corridors 的 crossings，tools/geo/corridors.py 選址）讓出沿軌道 ±cor.CROSS_HALF_NET 的缺口，
     只有從缺口穿過、且與軌道夾角至少 CROSS_ANGLE 的邊保留，其餘穿過軌道的邊一律移除。
  4. 保留走廊：decor.json 的 corridors（tools/geo/corridors.py，build_decor.py 產生、裝飾物已避開）是橋頭、渡輪碼頭連到每個景點的
     步行走廊，中心線沿格線細分後加進路網（小徑），並接到附近的道路節點。
  5. 景點停靠點：有走廊的景點用走廊上離景點最近的格點（距離佔地邊緣 MAX_STOP 以內）；其餘取佔地外、最近的路網節點。
  6. 連通區：保留每座島碰到它的最大連通區、節點數達 MIN_COMP 的連通區，以及含走廊或停靠點的連通區。
  7. 島主站位：每一區（核心各區、外圍各島）在區名牌附近、該區頂面內找一個離障礙物夠遠的空地。
  島以浮島為單位（核心 6 座島、外圍 20 區），同一座核心島相鄰兩區之間路網直接相連；島面河道與湖面不鋪格點，
  只能經由河上道路小橋（scene.json bridges，river）與河上人行小橋（decor.json corridors 的 foot）過河。
  8. 旗津渡輪：碼頭沿用 decor.json 的 ferry（corridors.ferry_geometry：兩島最近處附近的岸線點配對，岸點優先接得到大片走廊）。
固定參數、無亂數，重跑結果相同；檢查結果印在 stdout 並寫進 check，有不合格項目 exit 1。
用法：.venv/Scripts/python -X utf8 tools/geo/build_walknet.py
"""
import heapq
import json
import math
import os
import sys
import time

import numpy as np
import shapely

import city as C
import corridors as cor
import rail_geom as rg
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import nearest_points, unary_union

ROOT = C.ROOT
GEO = C.GEO
POI = C.POI

CLEAR = 0.12               # 路網邊離障礙物至少這麼遠（世界單位）
TREE_K = 0.6               # 樹冠半徑（0.24 × scale）乘上此值當障礙圓
MODEL_SIZE = 1.3           # 與 web/js/config.js 的 POI.modelSize、modelSizeBy 一致
MODEL_SIZE_BY = {'tower': 1.4, 'park': 1.45, 'market': 1.45, 'mountain': 1.6, 'beach': 1.45, 'oldstreet': 1.4, 'tunnel': 1.6, 'fort': 1.3, 'village': 1.4, 'monument': 1.45, 'lighthouse': 1.4, 'pier': 1.45, 'airport': 1.3}
POI_K = 0.5                # 一般景點佔地半徑 = 模型寬 × scale × POI_K
LANDMARK_K = 0.525         # 地標佔地半徑 = footprint × LANDMARK_K
MAX_STOP = 1.5             # 停靠點離景點佔地邊緣最遠距離
# 維護者 2026-10-28 決定：放寬停靠距離，讓動物停在最近可走到的路口。只有下列 8 筆放寬（值 = 實測距離 + 0.3 餘裕，上限 4.8），其他景點仍用 MAX_STOP。
# 這些景點的佔地被大型地標圈住，或四周被海岸、軌道、地標封成口袋，1.5 以內沒有主塊路網。
# 2026-11-07 F2 套用門牌坐標後渡輪鼓山碼頭西移（較接近真實渡輪站），kh-0336 永心浮島實測 2.96，依同一公式改為 3.3（原 2.9，實測 2.57）。
FAR_STOP = {'kh-0011': 3.6, 'kh-0017': 2.8, 'kh-0040': 2.7, 'kh-0077': 3.0,
            'kh-0336': 3.3, 'kh-0361': 2.8, 'kh-0367': 4.6, 'kh-0464': 2.7}
# 明確不給停靠點的景點（id → 理由）。kh-0240 錦記原列於此（2026-10-28 裁決，最近可走點 7.16）；
# 維護者 2026-11-01 決定 F10 在旗津南北兩塊之間加跨海人行棧橋（corridors.py SEA_FOOT），錦記改由棧橋接上路網，移出本表。
NO_STOP = {}
EDGE_INSET = 0.35          # 外圍島格點離島緣至少這麼遠
GRID_SAT = 0.9             # 外圍島格點間距
GRID_CORE = 0.6            # 核心島格點間距
GRID_NEAR = 6.0            # 核心島只在景點與區名牌這個距離內鋪格點
LINK_R = 0.65              # 格點接到道路節點的最遠距離
PATH = -2                  # 邊的種類：-1 道路、-2 格點小徑、0 以上為橋的索引
OWNER_CLEAR = 0.6          # 島主站位離障礙物至少這麼遠
OWNER_SEARCH = 6.0         # 島主站位離區名牌最遠距離
OWNER_POI_GAP = 0.8        # 島主站位離景點佔地（模型圓）至少這麼遠，避免被攤車、地標擋住
OWNER_FRONT = (3.0, 0.5)   # 站位往預設鏡頭方向長 3.0、半寬 0.5 的帶狀區內不可有景點模型（否則從預設視角被擋住）
FRONT_DIR = (0.262 / math.hypot(0.262, 0.825), 0.825 / math.hypot(0.262, 0.825))  # config.js CAMERA.homeDir 的水平分量
SNAP_T = 0.12             # 道路端點離另一條路這麼近就視為 T 字路口相接
BRIDGE_SNAP = 0.06        # 橋頭與道路端點視為同一點的距離
RAIL_UNDER = 0.15          # 高架軌道中心線兩側這個寬度視為障礙（加上 CLEAR）
RAIL_BRIDGE_GAP = 0.6       # 道路拱橋離軌道拱橋不到這個距離就不讓旅客走
BRIDGE_LINK = 0.8          # 橋頭找不到道路端點時，最遠接到這麼遠的路網節點
# 渡輪參數（輪渡站經緯度、碼頭外推距離等）移到 tools/geo/corridors.py
MIN_COMP = 40              # 節點數達此值的連通區一律保留
CROSS_ANGLE = 60           # 穿過高架軌道下方的邊與軌道的最小夾角（度）
RAIL_NEAR = 0.26           # 不穿過軌道的邊離軌道曲線至少這麼遠（check_walkers.py 以 0.25 判定「在軌道下方」）
REPAIR_STEP = 0.05         # 連通修補：細格點間距（座標皆為 0.01 的倍數，輸出四捨五入不改變離障礙物的距離）
REPAIR_SEED = 0.25         # 修補路徑兩端接到既有節點的最遠距離
REPAIR_MARGINS = (3.0, 6.0)  # 修補搜尋範圍：小連通塊外框外擴這麼遠（先小後大）
PILLAR_R = rg.PILLAR_RADIUS * 1.3  # 立柱底半徑（rail.js CylinderGeometry(1, 1.3) 乘 RAIL.pillar.radius）


def r2(v):
    return round(float(v), 2)


def rect(cx, cz, w, d, ry):
    r = box(-w / 2, -d / 2, w / 2, d / 2)
    r = affinity.rotate(r, -ry, origin=(0, 0), use_radians=True)
    return affinity.translate(r, cx, cz)


def rings_poly(rings):
    return Polygon(rings[0], rings[1:]).buffer(0)


class Graph:
    def __init__(self):
        self.nodes = []       # [x, z, isl]
        self.key = {}
        self.edges = {}       # (a, b) a < b -> bridge index 或 -1

    def node(self, x, z, isl):
        k = (round(x, 3), round(z, 3), isl)
        if k not in self.key:
            self.key[k] = len(self.nodes)
            self.nodes.append([x, z, isl])
        return self.key[k]

    def edge(self, a, b, bridge=-1):
        if a == b:
            return
        self.edges[(min(a, b), max(a, b))] = bridge


def main():
    t0 = time.time()
    scene = json.load(open(os.path.join(GEO, 'scene.json'), encoding='utf-8'))
    roads = json.load(open(os.path.join(GEO, 'scene-roads.json'), encoding='utf-8'))['roads']
    # 測試用：環境變數 KH_DECOR、KH_POI_SCENE 指定輸入，KH_WALKNET_OUT 指定輸出（預設為 data/ 下的正式檔案）
    decor = json.load(open(os.environ.get('KH_DECOR') or os.path.join(GEO, 'decor.json'), encoding='utf-8'))
    pois = json.load(open(os.environ.get('KH_POI_SCENE') or os.path.join(POI, 'poi-scene.json'), encoding='utf-8'))['pois']

    # 浮島（核心 6 座島、區域島 5 座、退出區域島的獨立外圍小島）：路網、連通區檢查都以島為單位；labels 為島上各區的區名牌位置（格點小徑、島主站位用）。
    # core 為假（區域島 kind: region、獨立小島）沒有道路，全島鋪格點小徑（GRID_SAT），不套核心島「只在景點附近鋪格點」的規則
    islands = {}
    dlabels = {}
    for d in scene['districts']:
        dlabels.setdefault(d['isl'], []).append((d['name'], d['label'], unary_union([rings_poly(r) for r in d['polys']])))
    for d in scene['islands']:
        islands[d['isl']] = {'name': d['name'], 'poly': unary_union([rings_poly(r) for r in d['polys']]), 'core': d.get('kind') != 'region', 'label': d['label'], 'xform': d['xform'],
                             'labels': dlabels.get(d['isl'], [])}
    for s in scene['satellites']:
        islands[s['isl']] = {'name': s['name'], 'poly': rings_poly(s['rings']), 'core': False, 'label': s['label'], 'xform': s['xform'],
                             'labels': [(s['name'], s['label'], rings_poly(s['rings']))]}

    # ── 障礙物 ──
    obstacles = [rect(h[0], h[1], h[4], h[5], h[2]) for h in decor['houses']]
    obstacles += [Point(t[0], t[1]).buffer(0.24 * t[3] * TREE_K, quad_segs=4) for t in decor['trees']]
    obstacles += [Point(p[0], p[1]).buffer(0.2 if p[2] == 1 else 0.06, quad_segs=4) for p in decor['props']]
    # 高架軌道正下方不走（旅客的頭會碰到軌道與立柱），穿越點讓出缺口；立柱另列為障礙
    crossings = []
    for c in decor.get('corridors', []):
        for cr in c.get('crossings', []):
            x, z, tx, tz, ri, pd = cr[:6]
            crossings.append({'x': x, 'z': z, 'tx': tx, 'tz': tz, 'rail': ri, 'pillar': pd, 'isl': c['isl']})
    rail_geoms = rg.rail_lines(scene)
    gaps_by_rail = {}
    for c in crossings:
        gaps_by_rail.setdefault(c['rail'], []).append(cor.gap_rect(c['x'], c['z'], c['tx'], c['tz'], cor.CROSS_HALF_NET))
    for ri, _, ln in rail_geoms:
        band = ln.buffer(RAIL_UNDER, quad_segs=4)
        if ri in gaps_by_rail:
            band = band.difference(unary_union(gaps_by_rail[ri]))
        obstacles.append(band)
    pillars = [pt for _, _, cv in rg.rail_curves(scene) for pt in cv.pillars()]
    obstacles += [Point(px, pz).buffer(PILLAR_R, quad_segs=4) for px, pz in pillars]
    rail_union = unary_union([ln for _, _, ln in rail_geoms])
    zone_union = unary_union([cor.gap_rect(c['x'], c['z'], c['tx'], c['tz'], cor.CROSS_HALF_NET) for c in crossings]) if crossings else Polygon()
    shapely.prepare(rail_union)
    poi_zone = {}
    for p in pois:
        rad = p['footprint'] * LANDMARK_K if p.get('featured') else MODEL_SIZE_BY.get(p['model'], MODEL_SIZE) * POI_K * p.get('scale', 1)
        poi_zone[p['id']] = (Point(p['wx'], p['wz']), rad)
        obstacles.append(Point(p['wx'], p['wz']).buffer(rad, quad_segs=10))
    obs_tree = shapely.STRtree(obstacles)
    water = unary_union([rings_poly(w['rings']) for w in scene['water']])
    shapely.prepare(water)

    def clearance(geom, pad=0.0):
        idx = obs_tree.query(geom.buffer(CLEAR + pad + 0.01))
        return min((obstacles[i].distance(geom) for i in idx), default=99.0)

    def blocked(geoms, dist=CLEAR):
        # 向量化：離任一障礙物不到 dist 的幾何為 True
        out = np.zeros(len(geoms), dtype=bool)
        if len(geoms):
            hit = obs_tree.query_nearest(geoms, max_distance=dist)
            out[hit[0]] = True
        return out

    for info in islands.values():
        shapely.prepare(info['poly'])

    g = Graph()
    removed = 0

    # ── 核心島：道路節點化 ──
    by_isl = {}
    for r in roads:
        if len(r['coords']) >= 2:
            by_isl.setdefault(r['isl'], []).append(LineString(r['coords']))
    for isl, lines in sorted(by_isl.items()):
        # T 字路口：道路端點離另一條路不到 SNAP_T 時，補一小段接到那條路上（略穿過去，節點化時才會切開）
        links = []
        ltree = shapely.STRtree(lines)
        for li, ln in enumerate(lines):
            for end in (Point(ln.coords[0]), Point(ln.coords[-1])):
                for j in ltree.query(end.buffer(SNAP_T)):
                    if j == li:
                        continue
                    other = lines[j]
                    d = other.distance(end)
                    if 1e-6 < d <= SNAP_T:
                        q = nearest_points(other, end)[0]
                        dx, dz = q.x - end.x, q.y - end.y
                        k = 1 + 0.002 / max(d, 1e-6)
                        links.append(LineString([(end.x, end.y), (end.x + dx * k, end.y + dz * k)]))
        merged = unary_union(lines + links)
        parts = list(getattr(merged, 'geoms', [merged]))
        pairs = []
        for ln in parts:
            c = list(ln.coords)
            for i in range(1, len(c)):
                (ax, az), (bx, bz) = c[i - 1], c[i]
                if math.hypot(bx - ax, bz - az) >= 1e-4:
                    pairs.append(((ax, az), (bx, bz)))
        segs = shapely.linestrings([list(pq) for pq in pairs]) if pairs else np.array([])
        bad = blocked(segs) | ~shapely.contains(islands[isl]['poly'], segs) if len(pairs) else []
        for (pa, pb), b in zip(pairs, bad):
            if b:
                removed += 1
                continue
            g.edge(g.node(pa[0], pa[1], isl), g.node(pb[0], pb[1], isl))

    # ── 保留走廊：中心線沿格線（間距 cor.STEP）細分成小徑邊，與格點小徑共用節點 ──
    corridor_nodes = set()
    corridor_removed = 0
    S = cor.STEP
    road_only = len(g.nodes)
    for c in decor.get('corridors', []):
        isl = c['isl']
        poly = islands[isl]['poly']
        pieces = []
        for flat in c['lines']:
            pts = [(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]
            for (ax, az), (bx, bz) in zip(pts, pts[1:]):
                ia, ja, ib, jb = round(ax / S), round(az / S), round(bx / S), round(bz / S)
                di, dj = ib - ia, jb - ja
                on_grid = max(abs(ax - ia * S), abs(az - ja * S), abs(bx - ib * S), abs(bz - jb * S)) < 1e-3
                k = max(abs(di), abs(dj))
                if on_grid and k and (di == 0 or dj == 0 or abs(di) == abs(dj)):
                    seq = [(float((ia + di * t // k) * S), float((ja + dj * t // k) * S)) for t in range(k + 1)]
                else:
                    seq = [(ax, az), (bx, bz)]
                pieces += list(zip(seq, seq[1:]))
        if not pieces:
            continue
        segs = shapely.linestrings([[a, b] for a, b in pieces])
        bad = blocked(segs) | ~shapely.contains(poly.buffer(1e-3), segs)
        for (a, b), bd in zip(pieces, bad):
            if bd:
                corridor_removed += 1
                continue
            na, nb = g.node(a[0], a[1], isl), g.node(b[0], b[1], isl)
            g.edge(na, nb, PATH)
            corridor_nodes.update((na, nb))
    # 走廊節點接到最近的道路節點（LINK_R 以內、路段離障礙物夠遠）
    corridor_links = 0
    if road_only and corridor_nodes:
        rtree0 = shapely.STRtree([Point(n[0], n[1]) for n in g.nodes[:road_only]])
        cn = sorted(corridor_nodes)
        hit = rtree0.query_nearest(shapely.points([g.nodes[i][:2] for i in cn]), max_distance=LINK_R, all_matches=False)
        cand = [(cn[int(a)], int(b)) for a, b in zip(hit[0], hit[1]) if g.nodes[cn[int(a)]][2] == g.nodes[int(b)][2]]
        if cand:
            segs = shapely.linestrings([[g.nodes[a][:2], g.nodes[b][:2]] for a, b in cand])
            # 島形含窄河道（河道不從島形挖掉），接線不可跨過水面（2026-10-26：格點與道路節點隔河相接，旅客走進水裡）
            good = ~blocked(segs) & ~shapely.intersects(water, segs) & np.array([shapely.contains(islands[g.nodes[a][2]]['poly'], sg) for (a, _), sg in zip(cand, segs)])
            for (a, b), gd in zip(cand, good):
                if gd and a != b and (min(a, b), max(a, b)) not in g.edges:
                    g.edge(a, b, PATH)
                    corridor_links += 1

    # ── 跨水道道路拱橋 ──
    bridges = [b for b in scene['bridges'] if b['kind'] == 'road']
    # 河上人行小橋（decor.json corridors 的 foot，tools/geo/corridors.py 選址）：兩端是走廊節點，與道路小橋一樣接成橋邊
    foot_count = 0
    for c in decor.get('corridors', []):
        for ax, az, bx, bz in c.get('foot', []):
            bridges.append({'kind': 'road', 'a': [ax, az], 'b': [bx, bz], 'ia': c['isl'], 'ib': c['isl'], 'num': False, 'foot': True})
            foot_count += 1
    bridge_out = []
    bridge_skipped = 0
    # 跨海人行棧橋的兩跨在海上橋墩相接：兩座人行小橋共用的端點先建節點，attach 時直接吸附
    foot_ends = {}
    for b in bridges:
        if b.get('foot'):
            for xz in (b['a'], b['b']):
                foot_ends[(r2(xz[0]), r2(xz[1]), b['ia'])] = foot_ends.get((r2(xz[0]), r2(xz[1]), b['ia']), 0) + 1
    for (x, z, isl), n in sorted(foot_ends.items()):
        if n > 1:
            g.node(x, z, isl)

    def attach(x, z, isl):
        best, bd = None, 1e9
        for i, (nx, nz, ni) in enumerate(g.nodes):
            if ni != isl:
                continue
            d = math.hypot(nx - x, nz - z)
            if d < bd:
                best, bd = i, d
        if best is None:
            return None
        if bd <= BRIDGE_SNAP:
            return best
        if bd <= BRIDGE_LINK:
            seg = LineString([(x, z), (g.nodes[best][0], g.nodes[best][1])])
            if clearance(seg) >= CLEAR:
                n = g.node(x, z, isl)
                g.edge(n, best)
                return n
        return None

    # 與軌道拱橋上下交疊的道路拱橋不走（旅客身高會碰到上方的軌道橋）
    rail_bridges = unary_union([LineString([r['a'], r['b']]) for r in scene['bridges'] if r['kind'] == 'rail'])
    bridge_under_rail = 0
    for b in bridges:
        if LineString([b['a'], b['b']]).distance(rail_bridges) < RAIL_BRIDGE_GAP:
            bridge_under_rail += 1
            continue
        na = attach(b['a'][0], b['a'][1], b['ia'])
        nb = attach(b['b'][0], b['b'][1], b['ib'])
        if na is None or nb is None:
            bridge_skipped += 1
            continue
        idx = len(bridge_out)
        bridge_out.append([r2(b['a'][0]), r2(b['a'][1]), r2(b['b'][0]), r2(b['b'][1]), b['ia'], b['ib'], 1 if b.get('num') else 0])
        g.edge(na, nb, idx)

    # ── 格點小徑：外圍島沒有道路，核心島市區道路稀疏且常貼著景點；島面空地鋪格點補成可散步的小徑（權重較高，旅客優先走道路） ──
    road_nodes = len(g.nodes)
    grid_of = {}
    grids = []
    water_pad = water.buffer(0.15)
    for isl, info in islands.items():
        GRID = GRID_CORE if info['core'] else GRID_SAT
        inner = info['poly'].buffer(-EDGE_INSET).difference(water_pad)
        if info['core']:
            # 核心島只在景點與區名牌附近鋪小徑，島內與島間的遠距離移動靠道路
            near = [Point(p['wx'], p['wz']).buffer(GRID_NEAR) for p in pois if p['isl'] == isl] + [Point(lb).buffer(GRID_NEAR) for _, lb, _ in info['labels']]
            inner = inner.intersection(unary_union(near))
        if inner.is_empty:
            continue
        gid = len(grids)
        grids.append({'isl': isl, 'step': GRID})
        shapely.prepare(inner)
        x0, z0, x1, z1 = inner.bounds
        I, J = np.meshgrid(np.arange(math.floor(x0 / GRID), math.ceil(x1 / GRID) + 1), np.arange(math.floor(z0 / GRID), math.ceil(z1 / GRID) + 1), indexing='ij')
        I, J = I.ravel(), J.ravel()
        ok = shapely.contains_xy(inner, I * GRID, J * GRID)
        I, J = I[ok], J[ok]
        free = ~blocked(shapely.points(np.c_[I * GRID, J * GRID]))
        cells = {}
        for i, j in zip(I[free], J[free]):
            n = g.node(float(i * GRID), float(j * GRID), isl)
            cells[(int(i), int(j))] = n
            grid_of[n] = (gid, int(i), int(j))
        cand = []
        for (i, j), n in cells.items():
            for di, dj in ((1, 0), (0, 1), (1, 1), (1, -1)):
                m = cells.get((i + di, j + dj))
                if m is not None:
                    cand.append((n, m, i, j, i + di, j + dj))
        if cand:
            C = np.array([c[2:] for c in cand], dtype=float) * GRID
            segs = shapely.linestrings(C.reshape(-1, 2, 2))
            # 兩端點都在 inner 內，再檢查中點（邊長不到 1.3 格），並離障礙物 CLEAR 以上
            mid_ok = shapely.contains_xy(inner, (C[:, 0] + C[:, 2]) / 2, (C[:, 1] + C[:, 3]) / 2)
            good = mid_ok & ~blocked(segs)
            for c, gd in zip(cand, good):
                if gd:
                    g.edge(c[0], c[1], PATH)
    # 格點接到附近的道路節點
    rtree = shapely.STRtree([Point(n[0], n[1]) for n in g.nodes[:road_nodes]])
    links = 0
    gpts = shapely.points([g.nodes[i][:2] for i in range(road_nodes, len(g.nodes))])
    near = rtree.query(gpts, predicate='dwithin', distance=LINK_R)
    cand = [(road_nodes + int(a), int(b)) for a, b in zip(near[0], near[1]) if g.nodes[road_nodes + int(a)][2] == g.nodes[int(b)][2]]
    if cand:
        segs = shapely.linestrings([[g.nodes[a][:2], g.nodes[b][:2]] for a, b in cand])
        inside = np.array([shapely.contains(islands[g.nodes[a][2]]['poly'], sg) for (a, _), sg in zip(cand, segs)])
        good = inside & ~blocked(segs) & ~shapely.intersects(water, segs)   # 不可跨過窄河道（島形含河道）
        for (a, b), gd in zip(cand, good):
            if gd:
                g.edge(a, b, PATH)
                links += 1

    # ── 穿過高架軌道下方的邊：必須在穿越點缺口內、與軌道夾角至少 CROSS_ANGLE，否則移除 ──
    rail_tree = shapely.STRtree([ln for _, _, ln in rail_geoms])
    cross_removed = 0
    cross_kept = []
    keys = [k for k, br in g.edges.items() if br < 0]

    def out_pos(n):
        # 輸出到 walknet.json 的座標：格點節點為 格×step 的原值（check_walkers 由 cells 還原），其餘節點四捨五入到 0.01
        return tuple(g.nodes[n][:2]) if n in grid_of else (r2(g.nodes[n][0]), r2(g.nodes[n][1]))
    segs = shapely.linestrings([[out_pos(a), out_pos(b)] for a, b in keys]) if keys else []
    hits = rail_tree.query(segs, predicate='intersects') if keys else np.zeros((2, 0), dtype=int)
    bad_edges = set()
    for ei, ri in sorted(set(zip(hits[0].tolist(), hits[1].tolist()))):
        a, b = keys[ei]
        ln = rail_geoms[ri][2]
        hl = rg.edge_cross_hits(out_pos(a), out_pos(b), ln)
        if not hl:
            bad_edges.add(keys[ei])
            continue
        ok = True
        for q, ang in hl:
            if ang < CROSS_ANGLE or not zone_union.contains(q):
                ok = False
            else:
                cross_kept.append(round(ang, 1))
        if not ok:
            bad_edges.add(keys[ei])
    # 邊上離軌道曲線不到 RAIL_NEAR 的每一點（每 0.04 取樣），與最近那條軌道在該處切線的夾角都要至少 CROSS_ANGLE：
    # 否則旅客會在軌道正下方斜著走（穿越邊在交點以外的部分也一樣檢查，彎道處切線會變），一併移除
    rail_lines_only = [ln for _, _, ln in rail_geoms]
    near = rail_tree.query(segs, predicate='dwithin', distance=RAIL_NEAR) if keys else np.zeros((2, 0), dtype=int)
    for ei in sorted(set(near[0].tolist())):
        if keys[ei] in bad_edges:
            continue
        a, b = keys[ei]
        pa, pb = out_pos(a), out_pos(b)
        dx, dz = pb[0] - pa[0], pb[1] - pa[1]
        dl = math.hypot(dx, dz)
        if dl < 1e-9:
            continue
        n = max(2, int(dl / 0.04) + 1)
        worst = 180.0
        for t in np.linspace(0.0, 1.0, n):
            p = Point(pa[0] + dx * t, pa[1] + dz * t)
            ln = min(rail_lines_only, key=lambda q: q.distance(p))
            if ln.distance(p) >= RAIL_NEAR:
                continue
            s0 = ln.project(p)
            p0, p1 = ln.interpolate(max(0.0, s0 - 0.05)), ln.interpolate(min(ln.length, s0 + 0.05))
            tx, tz = p1.x - p0.x, p1.y - p0.y
            worst = min(worst, math.degrees(math.acos(min(1.0, abs(dx * tx + dz * tz) / (dl * math.hypot(tx, tz) + 1e-12)))))
        if worst < CROSS_ANGLE:
            bad_edges.add(keys[ei])
    for k in bad_edges:
        g.edges.pop(k, None)
        cross_removed += 1

    # ── 連通修補：同一座島內，含景點停靠點或走廊節點（或達 MIN_COMP）的小連通塊，與最大連通塊之間若仍有離障礙物 CLEAR 以上的空隙，
    #    就用細格點（REPAIR_STEP）找最短路徑補一條小徑（路徑簡化成少數直線段）。空隙被景點佔地、建築或軌道堵死的維持分離，列在 repair_failed ──
    repair_added = []
    repair_failed = []
    inner_cache = {}
    RCLEAR = float(os.environ.get('KH_REPAIR_CLEAR') or (CLEAR + 0.005))

    def island_inner(isl):
        if isl not in inner_cache:
            inn = islands[isl]['poly'].buffer(-0.1).difference(water.buffer(0.1))
            shapely.prepare(inn)
            wide = islands[isl]['poly'].buffer(0.0)
            shapely.prepare(wide)
            inner_cache[isl] = (inn, wide)
        return inner_cache[isl]

    # 全圖並查集（所有邊，含跨島橋）：島內節點依所屬連通塊分組，最大的一組是「主塊」，其餘為待修補或待移除的小塊
    uf = {}

    def uf_find(x):
        uf.setdefault(x, x)
        while uf[x] != x:
            uf[x] = uf[uf[x]]
            x = uf[x]
        return x

    def uf_union(a, b):
        uf[uf_find(a)] = uf_find(b)
    for (a, b) in g.edges:
        uf_union(a, b)
    nodes_by_isl = {}
    for n in sorted({n for e in g.edges for n in e}):
        nodes_by_isl.setdefault(g.nodes[n][2], []).append(n)

    def island_comps(isl):
        out = {}
        for n in nodes_by_isl.get(isl, []):
            out.setdefault(uf_find(n), []).append(n)
        return sorted(out.values(), key=lambda m: (-len(m), m[0]))

    def seg_clear(sg, isl):
        # 整段離障礙物 RCLEAR 以上、不碰軌道、在島內（端點接既有節點的接線以島形判斷，其餘需在內縮島形內）
        return (len(obs_tree.query(sg, predicate='dwithin', distance=RCLEAR)) == 0) and (not sg.intersects(rail_union)) and island_inner(isl)[1].contains(sg) \
            and not sg.intersects(water)

    failed_keys = set()
    for isl in sorted(islands):
        inn, _ = island_inner(isl)
        while True:
            cl = island_comps(isl)
            todo = [m for m in cl[1:] if (len(m) >= MIN_COMP or any(n in corridor_nodes for n in m)) and m[0] not in failed_keys]
            if not todo:
                break
            main, small = cl[0], todo[0]
            added = None
            # 搜尋視窗：小塊與主塊最接近的一對節點，外擴 margin（大的小塊不必整塊鋪細格點）
            sm = np.array([g.nodes[n][:2] for n in small], dtype=float)
            mn = np.array([g.nodes[n][:2] for n in main], dtype=float)
            dmat = np.hypot(sm[:, None, 0] - mn[None, :, 0], sm[:, None, 1] - mn[None, :, 1])
            si, mi = np.unravel_index(int(np.argmin(dmat)), dmat.shape)
            near_pair = [tuple(sm[si]), tuple(mn[mi])]
            if len(small) >= MIN_COMP:
                near_pair += [(float(sm[:, 0].min()), float(sm[:, 1].min())), (float(sm[:, 0].max()), float(sm[:, 1].max()))]
            del dmat
            for margin in REPAIR_MARGINS:
                xs = [q[0] for q in near_pair]
                zs = [q[1] for q in near_pair]
                x0, x1, z0, z1 = min(xs) - margin, max(xs) + margin, min(zs) - margin, max(zs) + margin
                I0, I1 = math.floor(x0 / REPAIR_STEP), math.ceil(x1 / REPAIR_STEP)
                J0, J1 = math.floor(z0 / REPAIR_STEP), math.ceil(z1 / REPAIR_STEP)
                nI, nJ = I1 - I0 + 1, J1 - J0 + 1
                II, JJ = np.meshgrid(np.arange(I0, I1 + 1), np.arange(J0, J1 + 1), indexing='ij')
                px, pz = np.round(II.ravel() * REPAIR_STEP, 2), np.round(JJ.ravel() * REPAIR_STEP, 2)
                ok = shapely.contains_xy(inn, px, pz)
                idx_ok = np.flatnonzero(ok)
                if len(idx_ok):
                    pts_ok = shapely.points(np.c_[px[idx_ok], pz[idx_ok]])
                    bad_pt = blocked(pts_ok, RCLEAR) | (shapely.distance(rail_union, pts_ok) < RAIL_NEAR + 0.01)
                    ok[idx_ok[bad_pt]] = False
                valid = ok.reshape(nI, nJ)
                cand = []
                for di, dj in ((1, 0), (0, 1), (1, 1), (1, -1)):
                    ia = np.arange(max(0, -di), nI - max(0, di))
                    ja = np.arange(max(0, -dj), nJ - max(0, dj))
                    A, B = np.meshgrid(ia, ja, indexing='ij')
                    A, B = A.ravel(), B.ravel()
                    sel = valid[A, B] & valid[A + di, B + dj]
                    cand += [(int(a_i), int(a_j), int(a_i) + di, int(a_j) + dj) for a_i, a_j in zip(A[sel], B[sel])]
                adjl = {}
                if cand:
                    C = np.array(cand)
                    ends = np.stack([np.c_[(C[:, 0] + I0) * REPAIR_STEP, (C[:, 1] + J0) * REPAIR_STEP], np.c_[(C[:, 2] + I0) * REPAIR_STEP, (C[:, 3] + J0) * REPAIR_STEP]], axis=1)
                    segs = shapely.linestrings(np.round(ends, 2))
                    good = ~blocked(segs, RCLEAR) & ~shapely.intersects(rail_union, segs) & shapely.contains(inn, segs)
                    for c, gd in zip(cand, good):
                        if gd:
                            ua, ub = c[0] * nJ + c[1], c[2] * nJ + c[3]
                            w = math.hypot(c[2] - c[0], c[3] - c[1])
                            adjl.setdefault(ua, []).append((ub, w))
                            adjl.setdefault(ub, []).append((ua, w))

                def lattice_xy(k):
                    return (round((k // nJ + I0) * REPAIR_STEP, 2), round((k % nJ + J0) * REPAIR_STEP, 2))

                def seeds(members):
                    out = {}
                    r = int(REPAIR_SEED / REPAIR_STEP) + 1
                    for n in members:
                        nx_, nz_ = g.nodes[n][0], g.nodes[n][1]
                        if not (x0 <= nx_ <= x1 and z0 <= nz_ <= z1):
                            continue
                        ci, cj = round(nx_ / REPAIR_STEP) - I0, round(nz_ / REPAIR_STEP) - J0
                        near_k = []
                        for i in range(max(0, ci - r), min(nI, ci + r + 1)):
                            for j in range(max(0, cj - r), min(nJ, cj + r + 1)):
                                k = i * nJ + j
                                if k not in adjl:
                                    continue
                                qx, qz = lattice_xy(k)
                                d = math.hypot(qx - nx_, qz - nz_)
                                if d <= REPAIR_SEED:
                                    near_k.append((d, k))
                        # 每個既有節點只取最近的 3 個細格點當入口（接線之後還要驗證）
                        for d, k in sorted(near_k)[:3]:
                            if k not in out or (d, n) < out[k]:
                                out[k] = (d, n)
                    ks = sorted(out)
                    keep_ = [k for k in ks if seg_clear(LineString([tuple(g.nodes[out[k][1]][:2]), lattice_xy(k)]), isl)]
                    return {k: out[k] for k in keep_}
                src, dst = seeds(small), seeds(main)
                if os.environ.get('KH_REPAIR_DEBUG'):
                    print('REPAIR', islands[isl]['name'], len(small), margin, 'valid', int(valid.sum()), 'edges', sum(len(v) for v in adjl.values()) // 2, 'src', len(src), 'dst', len(dst))
                if not src or not dst:
                    continue
                dist = {k: v[0] / REPAIR_STEP for k, v in src.items()}
                prev = {}
                heap = [(d, k) for k, d in sorted(dist.items())]
                heapq.heapify(heap)
                best = None
                while heap:
                    d, u = heapq.heappop(heap)
                    if d > dist.get(u, 1e18):
                        continue
                    if best is not None and d > best[0]:
                        break
                    if u in dst:
                        tot = d + dst[u][0] / REPAIR_STEP
                        if best is None or tot < best[0]:
                            best = (tot, u)
                    for v, w in adjl.get(u, ()):
                        nd = d + w
                        if nd < dist.get(v, 1e18):
                            dist[v] = nd
                            prev[v] = u
                            heapq.heappush(heap, (nd, v))
                if best is None:
                    if os.environ.get('KH_REPAIR_DEBUG') and margin == REPAIR_MARGINS[0]:
                        reach = set(dist)
                        print('  reached', len(reach), 'of valid', int(valid.sum()))
                        for j in range(nJ - 1, -1, -2):
                            print('  ' + ''.join(('S' if (i * nJ + j) in src else 'D' if (i * nJ + j) in dst else '+' if (i * nJ + j) in reach else '.' if valid[i, j] else '#') for i in range(0, nI, 2)))
                    continue
                path = [best[1]]
                while path[-1] in prev:
                    path.append(prev[path[-1]])
                path.reverse()
                a_node, b_node = src[path[0]][1], dst[path[-1]][1]
                chain = [tuple(g.nodes[a_node][:2])] + [lattice_xy(k) for k in path] + [tuple(g.nodes[b_node][:2])]
                # 簡化：從目前點盡量往後接直線（整段需通過 seg_clear）
                keep_pts = [chain[0]]

                def simplify(i, j):
                    # 遞迴二分：整段 chain[i]→chain[j] 離障礙物夠遠就直接連，否則從中點切開（相鄰兩點必為有效邊）
                    if j - i <= 1 or seg_clear(LineString([chain[i], chain[j]]), isl):
                        keep_pts.append(chain[j])
                        return
                    m = (i + j) // 2
                    simplify(i, m)
                    simplify(m, j)
                simplify(0, len(chain) - 1)
                added = (a_node, b_node, keep_pts, best[0] * REPAIR_STEP)
                break
            if added is None:
                failed_keys.add(small[0])
                repair_failed.append(f'{islands[isl]["name"]}:{len(small)}節點@({g.nodes[small[0]][0]:.2f},{g.nodes[small[0]][1]:.2f})')
                continue
            a_node, b_node, kp, length = added
            ids = [a_node] + [g.node(round(x, 2), round(z, 2), isl) for x, z in kp[1:-1]] + [b_node]
            for u, v in zip(ids, ids[1:]):
                g.edge(u, v, PATH)
                uf_union(u, v)
                nodes_by_isl.setdefault(isl, [])
            nodes_by_isl[isl] = sorted(set(nodes_by_isl[isl]) | set(ids))
            repair_added.append(f'{islands[isl]["name"]}:{len(small)}節點 長度{length:.2f} {len(ids) - 1}段')

    # 修補不了的小塊（節點數不到 MIN_COMP，被景點佔地、海岸或軌道圍成的口袋）：留在路網裡當前端推薦路線「島內連接」的踏腳石（和舊版相同），
    # 但不給任何景點停靠點（旅客從停靠點出發，口袋裡沒有停靠點就不會有人被困）；原本接在口袋裡的景點改接主塊 1.5 以內最近的路網，沒有就不設停靠點。
    pocket_nodes = set()
    for isl in sorted(islands):
        cl = island_comps(isl)
        for m in cl[1:]:
            if len(m) < MIN_COMP:
                pocket_nodes.update(m)
    repair_dropped = len(pocket_nodes)

    # ── 景點停靠點：有走廊的景點用走廊上離景點最近的格點；其餘取佔地外、最近的路網邊上一點，切開該邊插入節點 ──
    stop_node = {}
    corridor_poi = {}
    for c in decor.get('corridors', []):
        for pid, v in c['pois'].items():
            if isinstance(v, list):
                k = (round(v[1], 3), round(v[2], 3), c['isl'])
                if k in g.key and g.key[k] in corridor_nodes and g.key[k] not in pocket_nodes:
                    corridor_poi[pid] = g.key[k]
    edge_by_isl = {}
    for k, br in g.edges.items():
        if br < 0 and k[0] not in pocket_nodes and k[1] not in pocket_nodes:
            edge_by_isl.setdefault(g.nodes[k[0]][2], []).append(k)
    for p in pois:
        c, rad = poi_zone[p['id']]
        if p['id'] in NO_STOP:
            continue
        if p['id'] in corridor_poi:
            stop_node[p['id']] = corridor_poi[p['id']]
            continue
        keys = [k for k in edge_by_isl.get(p['isl'], []) if k in g.edges]
        edge_by_isl[p['isl']] = keys
        if not keys:
            continue
        A = np.array([g.nodes[k[0]][:2] for k in keys], dtype=float)
        B = np.array([g.nodes[k[1]][:2] for k in keys], dtype=float)
        P = np.array([c.x, c.y])
        AB = B - A
        L2 = np.maximum((AB ** 2).sum(1), 1e-12)
        t = np.clip(((P - A) * AB).sum(1) / L2, 0, 1)
        Q = A + AB * t[:, None]
        d = np.hypot(*(Q - P).T)
        i = int(np.argmin(d))
        if d[i] > rad + FAR_STOP.get(p['id'], MAX_STOP):
            continue
        a, b = keys[i]
        if t[i] < 0.02 or math.hypot(*(Q[i] - A[i])) < 0.05:
            n = a
        elif t[i] > 0.98 or math.hypot(*(Q[i] - B[i])) < 0.05:
            n = b
        else:
            n = g.node(float(Q[i][0]), float(Q[i][1]), p['isl'])
            kind = g.edges.pop((a, b))
            g.edge(a, n, kind)
            g.edge(n, b, kind)
            edge_by_isl[p['isl']] += [(min(a, n), max(a, n)), (min(n, b), max(n, b))]
        stop_node[p['id']] = n

    # ── 連通區：每座島保留碰到它的最大連通區（核心島經由橋相連），另保留所有節點數達 MIN_COMP 的連通區 ──
    adj = [[] for _ in g.nodes]
    for (a, b) in g.edges:
        adj[a].append(b)
        adj[b].append(a)
    comp = [-1] * len(g.nodes)
    comps = []
    for s in range(len(g.nodes)):
        if comp[s] >= 0 or not adj[s]:
            continue
        stack, members = [s], []
        comp[s] = len(comps)
        while stack:
            u = stack.pop()
            members.append(u)
            for v in adj[u]:
                if comp[v] < 0:
                    comp[v] = comp[s]
                    stack.append(v)
        comps.append(members)
    keep_comp = {c for c in range(len(comps)) if len(comps[c]) >= MIN_COMP}
    touch = {}
    for c, members in enumerate(comps):
        for isl in {g.nodes[u][2] for u in members}:
            if isl not in touch or len(members) > len(comps[touch[isl]]):
                touch[isl] = c
    keep_comp.update(touch.values())
    keep_comp.update(comp[u] for u in corridor_nodes if comp[u] >= 0)
    keep_comp.update(comp[u] for u in stop_node.values() if comp[u] >= 0)
    keep = [comp[i] in keep_comp for i in range(len(g.nodes))]
    # 輸出順序：一般節點在前（座標明列），格點依格子排在後面（座標 = 格子編號 × 間距，相鄰小徑以位元遮罩表示，不另列邊）
    remap = {}
    nodes_out = []
    for i, n in enumerate(g.nodes):
        if keep[i] and i not in grid_of:
            remap[i] = len(nodes_out)
            nodes_out.append([r2(n[0]), r2(n[1]), n[2]])
    explicit_count = len(nodes_out)
    by_grid = {}
    for i, (gid, gi, gj) in grid_of.items():
        if keep[i]:
            by_grid.setdefault(gid, []).append((gi, gj, i))
    grids_out = []
    cell_at = {}
    for gid in sorted(by_grid):
        cells = sorted(by_grid[gid])
        step = grids[gid]['step']
        for gi, gj, i in cells:
            remap[i] = len(nodes_out)
            cell_at[i] = (len(grids_out), gi, gj)
            nodes_out.append([r2(gi * step), r2(gj * step), grids[gid]['isl']])
        grids_out.append({'isl': grids[gid]['isl'], 'step': step, 'cells': [(gi, gj) for gi, gj, _ in cells], 'mask': {}})
    DIRS = {(1, 0): 1, (0, 1): 2, (1, 1): 4, (1, -1): 8}
    edges_out = []
    implicit = []
    for (a, b), br in sorted(g.edges.items()):
        if not (keep[a] and keep[b]):
            continue
        ca, cb = cell_at.get(a), cell_at.get(b)
        if br == PATH and ca and cb and ca[0] == cb[0]:
            lo, hi = (ca, cb) if (ca[1], ca[2]) < (cb[1], cb[2]) else (cb, ca)
            bit = DIRS.get((hi[1] - lo[1], hi[2] - lo[2]))
            if bit:
                m = grids_out[lo[0]]['mask']
                m[(lo[1], lo[2])] = m.get((lo[1], lo[2]), 0) | bit
                implicit.append([remap[a], remap[b], PATH])
                continue
        edges_out.append([remap[a], remap[b], br])
    all_edges = edges_out + implicit
    used_bridges = sorted({e[2] for e in edges_out if e[2] >= 0})
    stops = {pid: remap[n] for pid, n in stop_node.items() if keep[n]}
    no_stop = [p['id'] for p in pois if p['id'] not in stops]
    n_comps = len(keep_comp)

    # ── 島主站位：每區一位，在區名牌附近、該區頂面內的空地（環狀搜尋，近者優先） ──
    owners = {}
    poi_area = unary_union([c.buffer(r, quad_segs=10) for c, r in poi_zone.values()])
    shapely.prepare(poi_area)
    for isl, name, (lx, lz), dpoly in [(k, n, lb, pg) for k, info in islands.items() for n, lb, pg in info['labels']]:
        inner = dpoly.buffer(-EDGE_INSET).difference(water.buffer(0.15))
        found = None
        # 先找寬敞的空地，找不到（市中心建築密集）再放寬到 CLEAR
        for need in (OWNER_CLEAR, CLEAR + 0.08):
            for ring in range(0, int(OWNER_SEARCH / 0.25) + 1):
                r = ring * 0.25
                steps = max(1, int(2 * math.pi * r / 0.25))
                for k in range(steps):
                    a = 2 * math.pi * k / steps + 0.4
                    x, z = lx + math.cos(a) * r, lz + math.sin(a) * r
                    p = Point(x, z)
                    front = LineString([(x, z), (x + FRONT_DIR[0] * OWNER_FRONT[0], z + FRONT_DIR[1] * OWNER_FRONT[0])]).buffer(OWNER_FRONT[1], cap_style='flat')
                    if inner.contains(p) and poi_area.distance(p) >= OWNER_POI_GAP and not poi_area.intersects(front) and clearance(p, need) >= need:
                        found = (x, z)
                        break
                if found:
                    break
            if found:
                break
        owners[name] = [r2(found[0]), r2(found[1]), isl] if found else None

    # ── 渡輪：沿用 decor.json 的碼頭（build_decor.py 以 corridors.ferry_geometry 算出，走廊的渡輪橋頭與此一致） ──
    ferry = decor.get('ferry') or cor.ferry_geometry(scene)
    route = LineString([ferry['a']['dock'], ferry['b']['dock']]) if ferry else None  # 設定無 ferries 時不畫航線
    crosses = [v['name'] for v in islands.values() if v['poly'].intersects(route)] if route is not None else []

    # ── 資料航線（decor.json 的 vessel_routes，build_vessel_routes.py 寫入）：往返航線（非環形）各寫一筆 ferries，供行程渡輪段使用 ──
    # a、b 為航線兩端：isl = 離端點最近的浮島，dock = 航線端點，shore = 該浮島上離 dock 最近的 walknet 節點（輸出節點）。pts 抄 vessel_routes。沒有 vessel_routes 時不寫 ferries。
    ferries = {}
    for rid, vr in (decor.get('vessel_routes') or {}).items():
        if vr.get('loop') or len(vr.get('pts', [])) < 2:
            continue
        ends = {}
        for key, dock in (('a', vr['pts'][0]), ('b', vr['pts'][-1])):
            dpt = Point(dock[0], dock[1])
            isl_ = min(islands, key=lambda k: (islands[k]['poly'].distance(dpt), k))
            near = [(math.hypot(nd[0] - dock[0], nd[1] - dock[1]), idx) for idx, nd in enumerate(nodes_out[:explicit_count]) if nd[2] == isl_]
            if not near:
                raise SystemExit('build_walknet：航線 %s 端點 %s 所在浮島 %s 沒有 walknet 節點' % (rid, key, islands[isl_]['name']))
            idx = min(near)[1]
            ends[key] = {'isl': isl_, 'dock': [dock[0], dock[1]], 'shore': [nodes_out[idx][0], nodes_out[idx][1]]}
        ends['pts'] = [[p[0], p[1]] for p in vr['pts']]
        ferries[rid] = ends

    # ── 檢查 ──
    check = {
        'nodes': len(nodes_out),
        'edges': len(all_edges),
        'explicit_edges': len(edges_out),
        'removed_segments': removed,
        'grid_road_links': links,
        'road_edges': sum(1 for e in edges_out if e[2] == -1),
        'path_edges': sum(1 for e in all_edges if e[2] == PATH),
        'components': n_comps,
        'bridges_used': len(used_bridges),
        'bridges_total': len(bridges),
        'footbridges': foot_count,
        'bridges_skipped': bridge_skipped,
        'bridges_under_rail': bridge_under_rail,
        'stops': len(stops),
        'pois_without_stop': len(no_stop),
        'owners_missing': [k for k, v in owners.items() if v is None],
        'owner_poi_gap_min': r2(min(poi_area.distance(Point(v[0], v[1])) for v in owners.values() if v)),
        'owners_poi_in_front': [k for k, v in owners.items() if v and poi_area.intersects(LineString([(v[0], v[1]), (v[0] + FRONT_DIR[0] * OWNER_FRONT[0], v[1] + FRONT_DIR[1] * OWNER_FRONT[0])]).buffer(OWNER_FRONT[1], cap_style='flat'))],
        'ferry_route_len': r2(route.length) if route is not None else 0,
        'ferry_route_crosses_islands': crosses,
    }
    # 每條邊的端點都在所屬島面內（橋邊除外）、離障礙物至少 CLEAR
    land = [e for e in all_edges if e[2] < 0]
    segs = shapely.linestrings([[nodes_out[ea][:2], nodes_out[eb][:2]] for ea, eb, _ in land])
    grown = {k: v['poly'].buffer(0.006) for k, v in islands.items()}
    for v in grown.values():
        shapely.prepare(v)
    bad_inside = int(sum(1 for (ea, _, _), sg in zip(land, segs) if not grown[nodes_out[ea][2]].contains(sg)))
    bad_clear = int(blocked(segs, CLEAR - 0.01).sum())
    check['edges_outside_island'] = bad_inside
    check['edges_too_close'] = bad_clear
    per_isl = {}
    for n in nodes_out:
        per_isl[islands[n[2]]['name']] = per_isl.get(islands[n[2]]['name'], 0) + 1
    check['nodes_per_island'] = per_isl
    # 每座島：橋頭（走廊的橋頭格點）與停靠點落在幾個連通區；同一走廊區塊（高架軌道、水域或相連的景點佔地切開的一塊）內必須同一連通區
    conn = {}
    split_detail = {}
    region_split = []
    stop_far = []
    pocket_terms = []

    def comp_of(n):
        return comp[n] if n is not None and keep[n] else -1

    for c in decor.get('corridors', []):
        isl = c['isl']
        name = islands[isl]['name']
        terms = {}
        for hx, hz, label, reg in c['hubs']:
            hn = g.key.get((round(hx, 3), round(hz, 3), isl))
            if hn in pocket_nodes:
                pocket_terms.append(f'{name}:{label}')
                continue
            terms.setdefault(reg, []).append((label, comp_of(hn)))
        for pid, v in c['pois'].items():
            reg = v[0] if isinstance(v, list) else v
            if isinstance(v, list) and g.key.get((round(v[1], 3), round(v[2], 3), isl)) in pocket_nodes:
                pocket_terms.append(f'{name}:{pid}')
                if pid not in stop_node:
                    continue
            terms.setdefault(reg, []).append((pid, comp_of(stop_node.get(pid))))
        comps_all = {cc for ts in terms.values() for _, cc in ts}
        for reg, ts in sorted(terms.items()):
            cs = {cc for _, cc in ts}
            if len(cs) > 1 or -1 in cs:
                region_split.append(f'{name}#{reg}:' + ','.join(f'{lab}={cc}' for lab, cc in ts))
        conn[name] = [len(comps_all), c['regions']]
        if len(comps_all) > 1:
            groups = {}
            for ts in terms.values():
                for lab, cc in ts:
                    groups.setdefault(cc, []).append(lab)
            split_detail[name] = [sorted(v) for _, v in sorted(groups.items(), key=lambda kv: -len(kv[1]))]
    dists = {}
    for pid, n in stop_node.items():
        if keep[n]:
            cpt, rad = poi_zone[pid]
            dists[pid] = cpt.distance(Point(g.nodes[n][0], g.nodes[n][1])) - rad
    stop_far = [(pid, r2(d)) for pid, d in dists.items() if d > FAR_STOP.get(pid, MAX_STOP) + 1e-6]
    check['corridor_edges_removed'] = corridor_removed
    check['corridor_road_links'] = corridor_links
    check['corridor_stops'] = sum(1 for pid in stops if pid in corridor_poi)
    check['stop_dist_max'] = r2(max(dists.values()))
    check['stops_too_far'] = stop_far
    check['region_split'] = region_split
    check['island_terminal_comps'] = conn
    check['crossings'] = len(crossings)
    check['cross_edges'] = len(cross_kept)
    check['cross_edges_removed'] = cross_removed
    check['cross_angle_min'] = min(cross_kept) if cross_kept else None
    check['islands_not_single'] = {k: v[0] for k, v in conn.items() if v[0] != 1}
    check['split_detail'] = split_detail
    # 每座島「全部節點」的連通區（陸上邊與同島橋邊；島與島之間的橋不算）：各塊節點數由大到小
    par = list(range(len(nodes_out)))

    def find_(x):
        while par[x] != x:
            par[x] = par[par[x]]
            x = par[x]
        return x
    for ea, eb, _ in all_edges:
        if nodes_out[ea][2] == nodes_out[eb][2]:
            par[find_(ea)] = find_(eb)
    sizes = {}
    for i, n in enumerate(nodes_out):
        sizes.setdefault(find_(i), [0, n[2]])[0] += 1
    node_comps = {}
    for sz, isl_ in sizes.values():
        node_comps.setdefault(islands[isl_]['name'], []).append(sz)
    check['island_node_comps'] = {k: sorted(v, reverse=True) for k, v in sorted(node_comps.items())}
    check['repair_added'] = repair_added
    check['repair_failed'] = repair_failed
    check['pocket_nodes'] = repair_dropped
    check['pocket_terminals'] = pocket_terms

    out = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'note': 'nodes：每 3 個數一組 [x, z, isl]；edges：每 3 個數一組 [a, b, kind]，kind -1 道路、-2 格點小徑、0 以上為 bridges 索引；bridges: [ax, az, bx, bz, ia, ib, num]（scene.json 的道路拱橋、河上小橋與 decor.json 的河上人行小橋，同一組端點）；stops: 景點 id → 停靠節點；owners: 區名 → [x, z, isl]',
        'clear': CLEAR,
        'nodes': [v for n in nodes_out[:explicit_count] for v in n],
        'grids': [{'isl': gr['isl'], 'step': gr['step'], 'cells': [v for gi, gj in gr['cells'] for v in (gi, gj, gr['mask'].get((gi, gj), 0))]} for gr in grids_out],
        'edges': [v for e in edges_out for v in e],
        'bridges': bridge_out,
        'stops': stops,
        'owners': owners,
        'ferry': ferry,
        **({'ferries': ferries} if ferries else {}),
        # 軌道下方穿越點：[x, z, 軌道切線 tx, tz, isl]；穿越範圍為沿軌道 ±cross_half、垂直軌道 ±cross_depth 的矩形（前端在此範圍內讓動物壓低身子）
        'crossings': [[r2(c['x']), r2(c['z']), round(c['tx'], 4), round(c['tz'], 4), c['isl']] for c in crossings],
        'cross_half': cor.CROSS_HALF_NET,
        'cross_depth': cor.CROSS_DEPTH,
        'check': check,
    }
    path = os.environ.get('KH_WALKNET_OUT') or os.path.join(GEO, 'walknet.json')
    prev = {}
    if os.path.exists(path):
        try:
            prev = json.load(open(path, encoding='utf-8')).get('check', {}).get('island_terminal_comps', {})
        except (ValueError, OSError):
            prev = {}
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'walknet.json：節點 {len(nodes_out)}、邊 {len(all_edges)}、橋 {len(used_bridges)} / {len(bridges)}；{os.path.getsize(path) / 1024:.0f} KB；{time.time() - t0:.1f} 秒')
    print('檢查：' + json.dumps({k: v for k, v in check.items() if k not in ('nodes_per_island', 'island_terminal_comps', 'split_detail')}, ensure_ascii=False))
    print('各島橋頭與停靠點的連通區數／走廊區塊數：' + '、'.join(f'{k} {v[0]}/{v[1]}' for k, v in conn.items()))
    if prev:
        print('連通區數與上次輸出對照（上次→本次）：' + '、'.join(f'{k} {prev[k][0]}→{v[0]}' for k, v in conn.items() if k in prev and prev[k][0] != v[0]) + '；其餘不變')
    cross_isl = {}
    for c in crossings:
        cross_isl[islands[c['isl']]['name']] = cross_isl.get(islands[c['isl']]['name'], 0) + 1
    print(f'軌道下方穿越點 {len(crossings)} 處（' + '、'.join(f'{k} {v}' for k, v in cross_isl.items()) + f'）；穿越邊 {len(cross_kept)} 條，最小夾角 {check["cross_angle_min"]}°，移除不合規的穿越邊 {cross_removed} 條')
    print('連通修補：新增 ' + (str(len(repair_added)) + ' 處（' + '；'.join(repair_added) + '）' if repair_added else '0 處') + '；無法修補 ' + (str(len(repair_failed)) + ' 處（' + '；'.join(repair_failed) + '）' if repair_failed else '0 處'))
    print(f'連通修補後留下 {repair_dropped} 個口袋節點（修補不了、沒有停靠點的小塊；其中的橋頭、走廊終點：' + ('、'.join(pocket_terms) or '無') + '）')
    print('各島全部節點的連通區（節點數）：' + '、'.join(f'{k} {v}' for k, v in check['island_node_comps'].items() if len(v) > 1) + '；其餘各島皆為單一連通區')
    print('連通區數不為 1 的島：' + ('、'.join(f'{k} {v}' for k, v in check['islands_not_single'].items()) or '無'))
    for k, groups in split_detail.items():
        print(f'  {k}：' + '｜'.join(('、'.join(g[:6]) + (f' 等 {len(g)} 個' if len(g) > 6 else '')) for g in groups))
    print('各島節點：' + '、'.join(f'{k} {v}' for k, v in sorted(per_isl.items(), key=lambda kv: -kv[1])))
    print('沒有停靠點的景點：' + ('、'.join(no_stop) or '無'))
    bad = bad_inside + bad_clear + len(check['owners_missing']) + len(check['owners_poi_in_front']) + len(crosses) + len(region_split) + len(stop_far)
    if bad:
        sys.exit(1)


if __name__ == '__main__':
    main()
