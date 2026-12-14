# -*- coding: utf-8 -*-
"""視覺整理（docs/VISUAL-SPEC.md 第二節）：在島面上預先算好裝飾物件的位置，輸出 data/geo/decor.json。

前端（web/js/engine/decor.js）只負責 InstancedMesh，不做任何幾何判斷。全部以固定種子產生，重跑結果相同。
  1. 裝飾建築：依都市密度分配各島棟數；先沿道路挑幾段排成街廓（兩側各一排，密集區加第二排），其餘在空地排成小聚落。
     三種造型（斜屋頂、平頂公寓、街屋），2 至 3 層。
  2. 樹：島緣成排、內陸水域岸邊成排、空地成叢；山區外圍島多樹，旗津與海岸島多椰子樹。
  3. 島緣路燈與小花圃。
  4. 港口船隻：沿旗津外側（避開其他島）的往返航線。
所有物件都避開：道路帶、軌道帶（高架立柱）、景點與地標佔地、內陸水域、保留走廊（tools/geo/corridors.py：橋頭、渡輪碼頭連到各景點的
步行走廊，build_walknet.py 會把走廊中心線納入動物路網），以及島緣圓角。檢查結果印在 stdout，也寫進 decor.json 的 check；
有任何重疊就 exit 1。
用法：.venv/Scripts/python -X utf8 tools/geo/build_decor.py
"""
import json
import math
import os
import time
import zlib

import numpy as np
import shapely
import shapely.ops
from shapely import affinity
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import unary_union

import city as C
import corridors as cor
import rail_geom as rg

ROOT = C.ROOT
GEO = C.GEO
POI = C.POI

SEED = 20261024

HOUSE_STYLES = ('stone',)


def house_style(cfg):
    """讀城市設定 decor.house_style：未設定回 None（輸出不加鍵）；合法值回該字串；其餘值 SystemExit 並印出允許值。"""
    v = (cfg.get('decor') or {}).get('house_style')
    if v is None:
        return None
    if v not in HOUSE_STYLES:
        raise SystemExit('decor.house_style 值不合法：%r；允許值：%s' % (v, ', '.join(HOUSE_STYLES)))
    return v

# 道路與軌道的淨空半寬（世界單位）。路寬須與 web/js/config.js 的 ROADS.widths、ROADS.numWidth 一致
ROAD_WIDTHS = {'motorway': 0.22, 'trunk': 0.2, 'primary': 0.16, 'secondary': 0.12, 'tertiary': 0.08, 'other': 0.06}
NUM_WIDTH = 0.22
NUM_PREFIXES = C.CFG.get('theme_roads', {}).get('prefixes', []) if C.feature('theme_roads') else []
ROAD_MARGIN = 0.05
RAIL_HALF = 0.2            # 高架軌道圓管加立柱的淨空半寬
# 景點佔地：一般景點以模型佔地寬度（乘上 poi-scene.json 的擁擠縮放 scale）的 0.62 倍為半徑（涵蓋旋轉後的方角）；地標以 footprint 的 0.525 倍為半徑
MODEL_SIZE = 1.3
MODEL_SIZE_BY = {'tower': 1.4, 'park': 1.45, 'market': 1.45, 'mountain': 1.6, 'beach': 1.45, 'oldstreet': 1.4, 'tunnel': 1.6, 'fort': 1.3, 'village': 1.4, 'monument': 1.45, 'lighthouse': 1.4, 'pier': 1.45, 'airport': 1.3}
POI_K = 0.62
LANDMARK_K = 0.525
EDGE_INSET = 0.22          # 建築離島緣（頂面圓角）至少這麼遠
WATER_PAD = 0.1
FOOT_KEEP = 0.6            # 河上人行小橋兩端保留的半徑

# 建築：三種造型，寬 w、深 d（世界單位，玩具比例放大，約為一般景點模型的 0.4 倍）、樓層 2 至 3
HOUSE_TYPES = {
    0: {'name': 'gable', 'w': (0.54, 0.7), 'd': (0.5, 0.64)},
    1: {'name': 'flat', 'w': (0.6, 0.78), 'd': (0.56, 0.72)},
    2: {'name': 'shop', 'w': (0.4, 0.5), 'd': (0.6, 0.72)},
}
HOUSE_GAP = 0.05
FILL_TRIES = 300          # 補位階段每島最多嘗試次數
HOUSE_TOTAL = 2900         # 全圖建築總數目標（規格 1,500 至 3,000）
SAT_HOUSE_SHARE = 0.12     # 外圍島分到的比例
BODY_COLORS = 8            # 牆面色票數（前端 DECOR.body）
ROOF_COLORS = 4            # 屋頂色票數（前端 DECOR.roof，同一色系）
LEAF_COLORS = 4
FLOWER_COLORS = 4

# 都市密度：決定各島分到的建築數、街屋比例與第二排；未列出的外圍區用 OUTER_DENSITY，山區外圍島用 MOUNTAIN_DENSITY
DENSITY = {
    '鹽埕區': 1.0, '前金區': 1.0, '新興區': 1.0, '苓雅區': 1.0, '三民區': 1.0, '前鎮區': 0.9, '鼓山區': 0.8, '左營區': 0.85,
    '鳳山區': 0.85, '楠梓區': 0.7, '小港區': 0.6, '旗津區': 0.55, '仁武區': 0.5, '鳥松區': 0.45, '大社區': 0.45,
    '大寮區': 0.35, '橋頭區': 0.45, '梓官區': 0.45,
    '岡山區': 0.45, '路竹區': 0.35, '旗山區': 0.4, '美濃區': 0.35, '林園區': 0.35, '大樹區': 0.3,
}
OUTER_DENSITY = 0.25
MOUNTAIN_DENSITY = 0.1
# 沿路排屋時各道路等級的權重（高速公路不排屋）
ROAD_WEIGHT = {'num': 4.0, 'trunk': 2.0, 'primary': 3.0, 'secondary': 2.0, 'tertiary': 1.0, 'other': 1.0}
# 樹的配額加權：壽山（鼓山）、觀音山（大社、鳥松）等綠地多的區
# 樹的配額正規化（2026-11-02）：全圖樹數 TREE_TOTAL 依權重分配，分母原為全部島的權重總和。外圍 20 區合併成區域島後，外圍權重隨島面積改變，
# 若仍計入分母，核心 6 島的樹量會跟著變（規格第二節第 6 條：核心島不受合併影響）。分母固定為「核心各區權重 + 合併前外圍 20 區權重總和」，
# 核心島的配額與合併前完全相同；區域島用同一個分母，樹的密度與核心、舊外圍島一致。
TREE_OUTER_WEIGHT = 8263.505226000001
TREE_BONUS = {'鼓山區': 3.0, '大社區': 1.4, '鳥松區': 1.6, '仁武區': 1.2, '旗津區': 1.5, '左營區': 1.4, '楠梓區': 1.2}
# 椰子樹為主的海岸島
PALM_DISTRICTS = {'旗津區', '彌陀區', '永安區', '茄萣區', '林園區'}

# 樹
TREE_TOTAL = 8000
TREE_SCALE = (0.62, 0.95)   # 樹高約等於 scale（世界單位）；樹冠半徑約 0.24 × scale
TREE_CROWN = 0.24          # 樹冠半徑 = TREE_CROWN × scale
TREE_MIN_GAP = 0.34        # scale 1 時樹與樹的最小間距
TREE_EDGE_INSET = 0.3
HOUSE_TREE_PAD = 0.08
# 路燈、花圃：每座島各幾個（依島面積）
LAMP_PER_AREA = 0.02
# 船：鏡頭預設水平方向（web/js/config.js 的 CAMERA.homeDir 的 x、z）、海面到浮島頂面的高差、以此俯角計算視差、外海航線離旗津的距離
HOME_DIR = (0.262, 0.825)
SEA_DROP = 19.2
BOAT_POLAR = 55
BOAT_OFFSHORE = 5.0
FLOWER_PER_AREA = 0.014


def r2(v):
    return round(float(v), 2)


def mulberry32(seed):
    a = seed & 0xFFFFFFFF

    def rnd():
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = a
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    return rnd


def island_rng(name, phase):
    # 每座島、每個階段各自一條亂數序列（種子由區名與階段名的 CRC32 推導），某島的輸入不變時輸出就不變，
    # 不受其他島景點數量、處理順序影響
    return mulberry32(SEED ^ zlib.crc32(f'{name}|{phase}'.encode('utf-8')))


def num_key(road):
    if road.get('num'):
        return road['num']
    name = road.get('name') or ''
    for p in NUM_PREFIXES:
        if name.startswith(p):
            return p
    return None


def rings_poly(rings):
    return Polygon(rings[0], rings[1:]).buffer(0)


def parts(g):
    if g.is_empty:
        return []
    return [g] if isinstance(g, Polygon) else [p for p in getattr(g, 'geoms', []) if isinstance(p, Polygon) and not p.is_empty]


class Grid:
    """以格子雜湊記錄已放置的多邊形或圓，快速檢查重疊。"""

    def __init__(self, cell=1.0):
        self.cell = cell
        self.cells = {}

    def _keys(self, b):
        c = self.cell
        for i in range(int(math.floor(b[0] / c)), int(math.floor(b[2] / c)) + 1):
            for j in range(int(math.floor(b[1] / c)), int(math.floor(b[3] / c)) + 1):
                yield (i, j)

    def hit(self, geom):
        for k in self._keys(geom.bounds):
            for g in self.cells.get(k, ()):
                if g.intersects(geom):
                    return True
        return False

    def add(self, geom):
        for k in self._keys(geom.bounds):
            self.cells.setdefault(k, []).append(geom)


def rect(cx, cz, w, d, ry):
    # 本地 +z 為正面；ry 為繞 y 軸旋轉（與 Three.js 相同：本地 (0, 1) 轉成世界 (sin ry, cos ry)）。
    # shapely 的 rotate 以 (x, y) 逆時針為正，對應到本專案平面 (x, z) 的 Three.js 旋轉 ry 是 rotate(-ry)
    r = box(-w / 2, -d / 2, w / 2, d / 2)
    r = affinity.rotate(r, -ry, origin=(0, 0), use_radians=True)
    return affinity.translate(r, cx, cz)


def main():
    t0 = time.time()
    scene = json.load(open(os.path.join(GEO, 'scene.json'), encoding='utf-8'))
    roads = json.load(open(os.path.join(GEO, 'scene-roads.json'), encoding='utf-8'))['roads']
    poi_path = os.environ.get('KH_POI_SCENE') or os.path.join(POI, 'poi-scene.json')
    pois = json.load(open(poi_path, encoding='utf-8'))['pois']
    # 目前使用中的亂數序列與碰撞格（每座島、每個階段切換，見 island_rng）
    cur = {'rnd': None, 'hgrid': None, 'tgrid': None, 'pgrid': None}

    def rnd():
        return cur['rnd']()

    # ── 島 ──
    # 裝飾以「區」為單位分配密度與配額（核心區取頂面厚片，已扣掉河道與湖面）；isl 為所屬浮島，碰撞格以島為單位共用，
    # 同一座島相鄰兩區的建築、樹在區界兩側也不重疊。亂數以區名推導：某島的輸入不變時，該島各區的輸出都不變
    # 區域島（kind: region，2026-11-02）沒有道路，密度與配額比照外圍島（core 為假）；山區旗標取自 scene.json 區的 mountain；
    # 陸橋地帶（不屬於任何區，高屏溪島）另列一個「島名 + 陸橋」的項目，裝飾照常
    kind_of = {i['isl']: i.get('kind') for i in scene['islands']}
    islands = []
    for d in scene['districts']:
        islands.append({'name': d['name'], 'isl': d['isl'], 'poly': unary_union([rings_poly(r) for r in d['polys']]),
                        'mountain': bool(d.get('mountain', False)), 'core': kind_of[d['isl']] != 'region'})
    for d in scene['islands']:
        if d.get('neutral'):
            islands.append({'name': d['name'] + '陸橋', 'isl': d['isl'], 'poly': unary_union([rings_poly(r) for r in d['neutral']]), 'mountain': False, 'core': False})
    for s in scene['satellites']:
        islands.append({'name': s['name'], 'isl': s['isl'], 'poly': rings_poly(s['rings']), 'mountain': s['mountain'], 'core': False})
    island_poly = {d['isl']: unary_union([rings_poly(r) for r in d['polys']]) for d in scene['islands']}
    island_poly.update({s['isl']: rings_poly(s['rings']) for s in scene['satellites']})
    island_name = {d['isl']: d['name'] for d in scene['islands']}
    island_name.update({s['isl']: s['name'] for s in scene['satellites']})

    # ── 淨空帶 ──
    road_geoms = []
    road_lines = {}
    for r in roads:
        if len(r['coords']) < 2:
            continue
        cls = r['highway'] if r['highway'] in ROAD_WIDTHS else 'other'
        num = num_key(r)
        hw = (NUM_WIDTH if num else ROAD_WIDTHS[cls]) / 2
        line = LineString(r['coords'])
        road_geoms.append(line.buffer(hw + ROAD_MARGIN, cap_style='flat', join_style='mitre', mitre_limit=2.2))
        road_lines.setdefault(r.get('district'), []).append((line, hw, cls, bool(num)))
    road_band = unary_union(road_geoms)
    # 高架軌道帶：沿 rail.js 實際畫的 Catmull-Rom 曲線（tools/geo/rail_geom.py），彎道處與折線不同
    rail_band = unary_union([ln.buffer(RAIL_HALF) for _, _, ln in rg.rail_lines(scene)])
    poi_zones = []
    for p in pois:
        rad = p['footprint'] * LANDMARK_K if p.get('featured') else MODEL_SIZE_BY.get(p['model'], MODEL_SIZE) * POI_K * p.get('scale', 1)
        poi_zones.append(Point(p['wx'], p['wz']).buffer(rad, quad_segs=12))
    poi_band = unary_union(poi_zones)
    water_band = unary_union([rings_poly(w['rings']).buffer(WATER_PAD) for w in scene['water']])
    base_band = unary_union([road_band, rail_band, water_band])
    blocked = unary_union([base_band, poi_band])

    # 保留走廊：只依 scene 與景點決定（每島獨立），走廊帶內不放任何裝飾
    corridors, ferry = cor.build_corridors(scene, roads, pois)
    corridor_band = {}
    for k, c in corridors.items():
        bands = [LineString(l).buffer(cor.ROAD_HALF if rd else cor.HALF, quad_segs=6) for l, rd in zip(c['lines'], c['road']) if len(l) >= 2]
        # 河上人行小橋：橋身與兩端（半徑 FOOT_KEEP）保留，裝飾不可擋住橋頭，walknet 才接得上橋（橋頭不一定在走廊線上）
        for ax, az, bx, bz in c.get('foot', []):
            bands += [LineString([(ax, az), (bx, bz)]).buffer(cor.HALF, quad_segs=6), Point(ax, az).buffer(FOOT_KEEP, quad_segs=8), Point(bx, bz).buffer(FOOT_KEEP, quad_segs=8)]
        corridor_band[k] = unary_union(bands) if bands else Polygon()
    corridor_all = unary_union(list(corridor_band.values()))

    houses = []
    trees = []
    props = []
    grids = {}

    def use(isl, phase):
        cur['rnd'] = island_rng(isl['name'], phase)
        g = grids.setdefault(isl['isl'], {'hgrid': Grid(1.0), 'tgrid': Grid(1.0), 'pgrid': Grid(1.0)})
        cur.update(g)

    def density_of(isl):
        if isl['mountain']:
            return MOUNTAIN_DENSITY
        return DENSITY.get(isl['name'], OUTER_DENSITY)

    def pick_type(dens, street):
        u = rnd()
        if street and dens >= 0.8:
            return 2 if u < 0.42 else (1 if u < 0.78 else 0)
        if dens >= 0.6:
            return 1 if u < 0.35 else (2 if u < 0.6 else 0)
        return 0 if u < 0.72 else (2 if u < 0.86 else 1)

    def try_house(isl, allowed, cx, cz, ry, t, floors):
        T = HOUSE_TYPES[t]
        w = T['w'][0] + rnd() * (T['w'][1] - T['w'][0])
        d = T['d'][0] + rnd() * (T['d'][1] - T['d'][0])
        g = rect(cx, cz, w, d, ry)
        if not allowed.contains(g):
            return False
        pad = g.buffer(HOUSE_GAP / 2, join_style='mitre')
        if cur['hgrid'].hit(pad):
            return False
        cur['hgrid'].add(pad)
        houses.append([r2(cx), r2(cz), round(ry, 3), t, r2(w), r2(d), floors, int(rnd() * BODY_COLORS), int(rnd() * ROOF_COLORS), isl['isl']])
        return True

    def random_point(geom, tries=40):
        bx0, bz0, bx1, bz1 = geom.bounds
        for _ in range(tries):
            x = bx0 + rnd() * (bx1 - bx0)
            z = bz0 + rnd() * (bz1 - bz0)
            if geom.contains(Point(x, z)):
                return x, z
        return None

    # 各島的可用範圍：島面內縮、扣掉淨空帶（淨空帶先裁到島的外接框，差集才快；再多扣 0.01 避免共邊誤判）
    for isl in islands:
        local = unary_union([blocked.intersection(box(*isl['poly'].buffer(0.5).bounds)), corridor_band[isl['isl']]])
        isl['dens'] = density_of(isl)
        isl['blocked'] = local
        isl['allowed'] = isl['poly'].buffer(-EDGE_INSET).difference(local.buffer(0.01))
        shapely.prepare(isl['allowed'])
        # 配額權重用的面積不扣景點佔地：某島景點增減或重新排位，只影響該島的可用範圍，不會改變其他島分到的棟數
        base = base_band.intersection(box(*isl['poly'].buffer(0.5).bounds))
        isl['base_area'] = isl['poly'].buffer(-EDGE_INSET).difference(base.buffer(0.01)).area

    # 建築配額：核心區依「密度平方 × 可用面積」分配，外圍島依「密度 × 可用面積」分配
    core = [i for i in islands if i['core']]
    sats = [i for i in islands if not i['core']]
    for group, power, total in ((core, 2, HOUSE_TOTAL * (1 - SAT_HOUSE_SHARE)), (sats, 1, HOUSE_TOTAL * SAT_HOUSE_SHARE)):
        wmap = {i['name']: i['dens'] ** power * i['base_area'] for i in group}
        tw = sum(wmap.values()) or 1
        for i in group:
            i['quota'] = max(4, int(round(total * wmap[i['name']] / tw)))

    stats = {}
    for isl in islands:
        allowed = isl['allowed']
        if allowed.is_empty:
            continue
        dens = isl['dens']
        quota = isl['quota']
        n0 = len(houses)
        use(isl, 'houses')
        # 1. 街廓：隨機挑道路（依等級與長度加權），沿其中一段 2 至 7 單位排屋，兩側各一排，密集區加第二排
        lines = [l for l in road_lines.get(isl['name'], []) if l[2] != 'motorway']
        street_quota = int(quota * (0.85 if dens >= 0.6 else 0.6)) if lines else 0
        if lines:
            weights = np.array([ROAD_WEIGHT['num' if l[3] else l[2]] * l[0].length for l in lines])
            cum = np.cumsum(weights) / weights.sum()
            attempts = 0
            while len(houses) - n0 < street_quota and attempts < street_quota * 3:
                attempts += 1
                line, hw, cls, is_num = lines[min(len(lines) - 1, int(np.searchsorted(cum, rnd())))]
                L = line.length
                span = 2 + rnd() * 5
                s = rnd() * max(0.01, L - span)
                end = min(L, s + span)
                sides = (1, -1) if rnd() < 0.75 else ((1,) if rnd() < 0.5 else (-1,))
                while s < end and len(houses) - n0 < street_quota:
                    p = line.interpolate(s)
                    q = line.interpolate(min(L, s + 0.05))
                    dx, dz = q.x - p.x, q.y - p.y
                    ln = math.hypot(dx, dz)
                    if ln < 1e-6:
                        break
                    tx, tz = dx / ln, dz / ln
                    t = pick_type(dens, True)
                    for side in sides:
                        nx, nz = -tz * side, tx * side
                        for row in range(2 if dens >= 0.8 else 1):
                            if row and rnd() > 0.5:
                                continue
                            tt = t if not row else pick_type(dens, False)
                            floors = 3 if (tt == 1 and rnd() < 0.6) or rnd() < 0.2 else 2
                            dd = HOUSE_TYPES[tt]['d'][1]
                            off = hw + ROAD_MARGIN + 0.03 + dd / 2 + row * (dd + 0.1)
                            # 正面（本地 +z）朝向道路；第二排偶爾背對
                            ry = math.atan2(-nx, -nz) + (math.pi if row and rnd() < 0.3 else 0)
                            try_house(isl, allowed, p.x + nx * off, p.y + nz * off, ry, tt, floors)
                    s += HOUSE_TYPES[t]['w'][1] + HOUSE_GAP + 0.04 + rnd() * (0.05 + (1 - dens) * 0.5)
        # 2. 小聚落：其餘配額在空地排成幾棟一組的聚落（方位對齊聚落主軸）
        guard = 0
        while len(houses) - n0 < quota and guard < 60:
            guard += 1
            c = random_point(allowed)
            if not c:
                break
            cx, cz = c
            axis = rnd() * math.pi
            k = min(quota - (len(houses) - n0), 4 + int(rnd() * 7))
            for _ in range(k * 4):
                if k <= 0:
                    break
                u = (rnd() - 0.5) * 3.2
                v = (rnd() - 0.5) * 1.8
                hx = cx + u * math.cos(axis) - v * math.sin(axis)
                hz = cz + u * math.sin(axis) + v * math.cos(axis)
                t = pick_type(dens, False)
                floors = 3 if rnd() < 0.2 else 2
                ry = -axis + (math.pi / 2) * int(rnd() * 4)
                if try_house(isl, allowed, hx, hz, ry, t, floors):
                    k -= 1
        # 3. 補位：密集小島（景點佔地與保留走廊佔掉大半島面）常只剩貼著島緣的窄條空地，隨機方位的聚落放不進去；
        #    還沒達到配額時，在空地隨機取點、讓建築長邊順著最近的島緣再試（另用一條亂數序列，不影響前兩步）
        if len(houses) - n0 < quota:
            use(isl, 'houses-fill')
            edge = isl['poly'].boundary
            for _ in range(FILL_TRIES):
                if len(houses) - n0 >= quota:
                    break
                c = random_point(allowed, 10)
                if not c:
                    continue
                q = edge.interpolate(edge.project(Point(c)))
                dx, dz = c[0] - q.x, c[1] - q.y
                # 正面（本地 +z）朝向島內，背對最近的島緣
                ry = math.atan2(dx, dz) if math.hypot(dx, dz) > 1e-6 else rnd() * math.pi * 2
                t = pick_type(dens, False)
                floors = 3 if rnd() < 0.2 else 2
                # 放不下時改用最窄的街屋、再轉 90 度
                for tt, rr in ((t, ry), (2, ry), (2, ry + math.pi / 2)):
                    if try_house(isl, allowed, c[0], c[1], rr, tt, floors):
                        break
        stats[isl['name']] = len(houses) - n0

    # ── 樹：配額依「面積 ×（1.25 − 密度）」分配，山區加倍；島緣成排、水岸成排、空地成叢 ──
    wt = {i['name']: i['poly'].area * (1.25 - i['dens']) * (2.2 if i['mountain'] else 1) * TREE_BONUS.get(i['name'], 1) for i in islands}
    twt = sum(w for i, w in zip(islands, wt.values()) if i['core']) + TREE_OUTER_WEIGHT
    house_by_isl = {}
    for h in houses:
        house_by_isl.setdefault(h[-1], []).append(rect(h[0], h[1], h[4], h[5], h[2]))

    def tree_kind(isl):
        u = rnd()
        if isl['name'] in PALM_DISTRICTS:
            return 2 if u < 0.6 else (0 if u < 0.85 else 1)
        if isl['mountain']:
            return 1 if u < 0.55 else 0
        return 0 if u < 0.62 else (1 if u < 0.9 else 2)

    def add_tree(isl, ok, x, z):
        s = TREE_SCALE[0] + rnd() * (TREE_SCALE[1] - TREE_SCALE[0])
        pt = Point(x, z)
        if not ok.contains(pt):
            return False
        c = pt.buffer(TREE_MIN_GAP * s / 2, quad_segs=4)
        if cur['tgrid'].hit(c):
            return False
        cur['tgrid'].add(c)
        trees.append([r2(x), r2(z), tree_kind(isl), r2(s), int(rnd() * LEAF_COLORS), isl['isl']])
        return True

    tree_stats = {}
    for isl in islands:
        poly = isl['poly']
        hu = unary_union(house_by_isl[isl['isl']]).buffer(HOUSE_TREE_PAD) if isl['isl'] in house_by_isl else Polygon()
        isl['houses_pad'] = hu
        # 樹以樹幹點判斷，淨空帶與建築另外留出樹冠半徑
        ok = poly.buffer(-TREE_EDGE_INSET).difference(isl['blocked'].buffer(TREE_CROWN * TREE_SCALE[1] + 0.01)).difference(hu.buffer(0.12))
        if ok.is_empty:
            continue
        shapely.prepare(ok)
        use(isl, 'trees')
        quota = int(TREE_TOTAL * wt[isl['name']] / twt)
        n0 = len(trees)
        # 1. 島緣成排：沿內縮線取幾段，每段 3 至 9 棵
        rings = [g.exterior for g in parts(poly.buffer(-TREE_EDGE_INSET - 0.05))]
        total_len = sum(r.length for r in rings)
        edge_quota = int(quota * 0.35)
        guard = 0
        while rings and len(trees) - n0 < edge_quota and guard < 200:
            guard += 1
            s = rnd() * total_len
            ring = rings[-1]
            for r in rings:
                if s <= r.length:
                    ring = r
                    break
                s -= r.length
            for k in range(3 + int(rnd() * 7)):
                p = ring.interpolate((s + k * 0.42) % ring.length)
                add_tree(isl, ok, p.x, p.y)
        # 2. 內陸水域岸邊
        for w in scene['water']:
            if w['isl'] != isl['isl']:
                continue
            for g in parts(rings_poly(w['rings']).buffer(WATER_PAD + 0.3)):
                ring = g.exterior
                s = 0.0
                while s < ring.length:
                    p = ring.interpolate(s)
                    if rnd() < 0.6:
                        add_tree(isl, ok, p.x, p.y)
                    s += 0.5
        # 3. 空地成叢：每叢 4 至 11 棵
        guard = 0
        while len(trees) - n0 < quota and guard < quota:
            guard += 1
            c = random_point(ok, 10)
            if not c:
                continue
            for k in range(5 + int(rnd() * 10)):
                a = rnd() * math.pi * 2
                rr = math.sqrt(rnd()) * 1.2
                add_tree(isl, ok, c[0] + math.cos(a) * rr, c[1] + math.sin(a) * rr)
        tree_stats[isl['name']] = len(trees) - n0

    # ── 島緣路燈與花圃 ──
    for isl in islands:
        poly = isl['poly']
        ok = poly.buffer(-0.3).difference(isl['blocked'].buffer(0.05)).difference(isl['houses_pad'])
        rings = [g.exterior for g in parts(poly.buffer(-0.42))]
        if ok.is_empty or not rings:
            continue
        shapely.prepare(ok)
        use(isl, 'props')
        total = sum(r.length for r in rings)
        area = poly.area
        lamps = max(3, min(12, int(area * LAMP_PER_AREA)))
        flowers = max(2, min(8, int(area * FLOWER_PER_AREA)))
        for kind, n in ((0, lamps), (1, flowers)):
            got = 0
            for _ in range(n * 10):
                if got >= n:
                    break
                s = rnd() * total
                ring = rings[-1]
                for r in rings:
                    if s <= r.length:
                        ring = r
                        break
                    s -= r.length
                p = ring.interpolate(s)
                c = Point(p.x, p.y).buffer(0.2 if kind == 1 else 0.08, quad_segs=4)
                if not ok.contains(c) or cur['pgrid'].hit(c.buffer(0.4)) or cur['tgrid'].hit(c):
                    continue
                cur['pgrid'].add(c)
                props.append([r2(p.x), r2(p.y), kind, round(rnd() * math.pi * 2, 2), int(rnd() * FLOWER_COLORS), isl['isl']])
                got += 1

    # ── 港口船隻 ──
    # 海面在浮島下方約 SEA_DROP 單位，從斜上方看，海面上的物件會出現在它「往鏡頭方向」SEA_DROP × tan(俯角) 處的島縫裡。
    # 航線先在島面高度畫好（港口水道：旗津與本島之間的水道、略偏本島側；外海：旗津西南側），再往遠離鏡頭的方向平移這段視差，
    # 中距離俯視時船就落在水道與旗津外海。
    routes = []
    boats = []
    channel_island = C.CFG.get('placement', {}).get('decor_channel_island')
    if C.feature('vessels') and channel_island:   # 裝飾小船以 placement.decor_channel_island 與本島之間的水道為準；vessels 關閉或未設定時略過，routes、boats 為空陣列（資料航線另由 build_vessel_routes.py 寫入）
        qijin = next(i for i in islands if i['name'] == channel_island)
        mainland = unary_union([i['poly'] for i in islands if i['core'] and i['name'] != channel_island])
        qpoly = max(parts(qijin['poly']), key=lambda g: g.area)
        axis = np.array([0.55, 0.835])
        channel = []
        ring = qpoly.exterior
        d = 0.0
        while d < ring.length:
            p0 = ring.interpolate(d)
            q = shapely.ops.nearest_points(p0, mainland)[1]
            gap = p0.distance(q)
            # 只取朝向本島（東北側）且水道寬 1.5 至 9 單位的段落
            if 1.5 < gap < 9 and (q.x - p0.x) * axis[1] - (q.y - p0.y) * axis[0] > 0:
                channel.append((p0.x + (q.x - p0.x) * 0.62, p0.y + (q.y - p0.y) * 0.62))
            d += 1.0
        channel.sort(key=lambda c: c[0] * axis[0] + c[1] * axis[1])
        # 中線點來自不同的本島，會左右跳動：以 7 點移動平均抹平
        k = 3
        channel = [tuple(np.mean(channel[max(0, i - k):i + k + 1], axis=0)) for i in range(len(channel))]
        sea_side = qpoly.buffer(BOAT_OFFSHORE, quad_segs=8).exterior.difference(mainland.buffer(BOAT_OFFSHORE))
        sea_side = max(getattr(sea_side, 'geoms', [sea_side]), key=lambda g: g.length)
        shift = np.array([-HOME_DIR[0], -HOME_DIR[1]]) / math.hypot(*HOME_DIR) * SEA_DROP * math.tan(math.radians(BOAT_POLAR))
        routes = []
        for line in (LineString(channel).simplify(1.0) if len(channel) > 1 else None, sea_side.simplify(0.8)):
            if line is None or line.length < 6:
                continue
            routes.append([[r2(x + shift[0]), r2(z + shift[1])] for x, z in line.coords])
        boats = []
        cur['rnd'] = island_rng(channel_island, 'boats')
        for i, kind in enumerate([0, 1, 0]):
            boats.append({'route': i % len(routes), 'kind': kind, 'speed': r2(0.35 + rnd() * 0.25 if kind == 0 else 0.6 + rnd() * 0.3), 'phase': r2(rnd())})

    # ── 檢查：所有建築、樹、燈具與道路帶、軌道帶、景點佔地、內陸水域都不重疊，也都在所屬島面內 ──
    house_geoms = [rect(h[0], h[1], h[4], h[5], h[2]) for h in houses]
    tree_geoms = [Point(t[0], t[1]).buffer(TREE_CROWN * t[3], quad_segs=4) for t in trees]
    prop_geoms = [Point(p[0], p[1]).buffer(0.2 if p[2] == 1 else 0.08, quad_segs=4) for p in props]
    poly_by_isl = island_poly
    for g in (road_band, rail_band, poi_band, water_band, corridor_all):
        shapely.prepare(g)

    def count_hits(geoms, band):
        return int(sum(1 for g in geoms if band.intersects(g)))

    def count_out(geoms, items):
        return int(sum(1 for g, it in zip(geoms, items) if not poly_by_isl[it[-1]].contains(g)))

    check = {}
    for label, geoms, items in (('houses', house_geoms, houses), ('trees', tree_geoms, trees), ('props', prop_geoms, props)):
        check[label] = {
            'count': len(geoms),
            'road_overlap': count_hits(geoms, road_band),
            'rail_overlap': count_hits(geoms, rail_band),
            'poi_overlap': count_hits(geoms, poi_band),
            'water_overlap': count_hits(geoms, water_band),
            'corridor_overlap': count_hits(geoms, corridor_all),
            'outside_island': count_out(geoms, items),
        }
    # 建築彼此、樹幹與建築不重疊
    idx = shapely.STRtree(house_geoms)
    hx = 0
    for i, g in enumerate(house_geoms):
        for j in idx.query(g, predicate='intersects'):
            if j > i and g.intersection(house_geoms[j]).area > 1e-6:
                hx += 1
    check['houses']['house_overlap'] = hx
    check['trees']['house_overlap'] = int(sum(1 for t in trees if len(idx.query(Point(t[0], t[1]).buffer(0.1), predicate='intersects'))))

    style = house_style(C.CFG)
    out = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'seed': SEED,
        'note': 'houses: [x, z, ry, type(0 斜屋頂 1 平頂公寓 2 街屋), w, d, floors, body, roof, isl]；trees: [x, z, kind(0 球形 1 錐形 2 椰子), scale, leaf, isl]；props: [x, z, kind(0 路燈 1 花圃), ry, color, isl]；corridors: 每島保留走廊 {isl, lines: 折線 [x, z, x, z, ...], road: 各折線是否沿道路帶（1 時裝飾只讓出較窄的寬度）, hubs: [x, z, 橋頭標籤, 區塊], pois: 景點 id → 區塊, regions, unreached, crossings: 軌道下方穿越點 [x, z, 軌道切線 tx, tz, 軌道索引, 離最近立柱, 選用原因], hubs_dropped: 不接走廊的軌道拱橋端點, gaps: 景點佔地之間的空隙邊 [ax, az, bx, bz, 景點 A, 景點 B], foot: 河上人行小橋 [ax, az, bx, bz]}；ferry: 渡輪碼頭（build_walknet.py 沿用）',
        **({'house_style': style} if style else {}),
        'houses': houses,
        'trees': trees,
        'props': props,
        'routes': routes,
        'boats': boats,
        'corridors': [{'isl': k, 'lines': [[v for xz in l for v in xz] for l in c['lines']], 'road': c['road'], 'hubs': c['hubs'], 'pois': c['pois'], 'regions': c['regions'], 'unreached': c['unreached'], 'crossings': c['crossings'], 'gaps': c['gaps'], 'foot': c['foot'], 'hubs_dropped': c['hubs_dropped']} for k, c in sorted(corridors.items())],
        'ferry': ferry,
        'check': check,
    }
    path = os.environ.get('KH_DECOR_OUT') or os.path.join(GEO, 'decor.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'decor.json：建築 {len(houses)}、樹 {len(trees)}、路燈與花圃 {len(props)}、航線 {len(routes)}、船 {len(boats)}；{os.path.getsize(path) / 1024:.0f} KB；{time.time() - t0:.1f} 秒')
    print('各區建築：' + '、'.join(f'{k} {v}' for k, v in sorted(stats.items(), key=lambda kv: -kv[1])))
    print('各區樹：' + '、'.join(f'{k} {v}' for k, v in sorted(tree_stats.items(), key=lambda kv: -kv[1])))
    print(f'保留走廊：總長 {sum(LineString(l).length for c in corridors.values() for l in c["lines"] if len(l) >= 2):.0f} 單位、佔島面 {corridor_all.area:.0f}；接不到走廊的景點：' + ('、'.join(p for c in corridors.values() for p in c['unreached']) or '無'))
    names = island_name
    cross = {names[k]: len(c['crossings']) for k, c in sorted(corridors.items()) if c['crossings']}
    why = {}
    for c in corridors.values():
        for cr in c['crossings']:
            why[cr[6]] = why.get(cr[6], 0) + 1
    print(f'軌道下方穿越點 {sum(cross.values())} 處（' + '、'.join(f'{k} {v}' for k, v in sorted(why.items())) + '）：' + '、'.join(f'{k} {v}' for k, v in cross.items()))
    dropped = {names[k]: c['hubs_dropped'] for k, c in sorted(corridors.items()) if c['hubs_dropped']}
    print('不接走廊的軌道拱橋端點（夾在零碎空地、附近沒有景點）：' + ('、'.join(f'{k} {",".join(v)}' for k, v in dropped.items()) or '無'))
    gaps = {names[k]: len(c['gaps']) for k, c in sorted(corridors.items()) if c['gaps']}
    print(f'景點佔地之間的空隙邊 {sum(gaps.values())} 條：' + ('、'.join(f'{k} {v}' for k, v in gaps.items()) or '無'))
    foot = {names[k]: len(c['foot']) for k, c in sorted(corridors.items()) if c['foot']}
    print(f'河上人行小橋 {sum(foot.values())} 座：' + ('、'.join(f'{k} {v}' for k, v in foot.items()) or '無'))
    print('走廊區塊數不為 1 的島：' + ('、'.join(f'{names[k]} {c["regions"]}' for k, c in sorted(corridors.items()) if c['regions'] > 1) or '無'))
    print('檢查：' + json.dumps(check, ensure_ascii=False))
    bad = sum(v for c in check.values() for k, v in c.items() if k != 'count')
    if bad:
        raise SystemExit(f'有 {bad} 個裝飾物件與淨空帶重疊或超出島面')


if __name__ == '__main__':
    main()
