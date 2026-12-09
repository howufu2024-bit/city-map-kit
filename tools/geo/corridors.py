# -*- coding: utf-8 -*-
"""保留走廊：每座島從橋頭（道路與軌道拱橋的島端、渡輪碼頭岸點）連到每個景點的步行走廊。

build_decor.py 先算走廊，裝飾物避開走廊帶（中心線兩側各 HALF）；build_walknet.py 把走廊中心線加進動物路網，
保證每個景點都有停靠點、同一座島（同一塊被高架軌道或水域切開的區域）內的橋頭與停靠點彼此連通。
走廊只依 scene.json、scene-roads.json 與 poi-scene.json 決定，不依 decor 或 walknet，避免循環相依；
每座島各自計算，某島的景點變動不影響其他島。

做法（每座島）：
  1. 可走範圍：島面內縮 EDGE，扣掉內陸水域（外擴 WATER）、高架軌道中心線兩側 RAIL、景點佔地（動物路網的佔地半徑再加 POI_PAD）。
  2. 在可走範圍鋪 STEP 間距的格點、八方向相連（與動物路網的格點小徑同一組格線：核心 0.6、外圍 0.9 都是 STEP 的整數倍）；
     落在道路帶上的格點邊成本乘 ROAD_FACTOR，走廊盡量沿既有道路走，少佔用空地。
  3. 終點：每個橋頭在 HUB_REACH 內、每個連通塊最近的格點；每個景點佔地外 POI_REACH 內的格點。
  4. 每個連通塊以貪婪 Steiner 樹串起所有終點：先以第一個橋頭（沒有橋頭時用第一個景點）為樹，
     每輪從整棵樹做多源 Dijkstra，接上最近的未連通終點，直到全部連上。
  5. 樹的邊合併成折線（只保留分岔與轉折點）。道路拱橋的橋頭另補一段接到橋端點本身。
島以浮島為單位（核心 6 座島、外圍 20 區）：同一座核心島相鄰兩區之間沒有水道，走廊直接跨過區界。島面河道與湖面（scene.json water）是障礙；
河道把走廊切成幾塊、兩塊之間又沒有道路小橋時，在兩岸最近的格點之間架河上人行小橋（select_footbridges，跨距不超過 FOOT_MAX），
小橋兩端當橋頭接上走廊，橋身不算走廊（輸出到 foot，build_walknet.py 接成橋邊，前端畫成小拱橋）。
SEA_FOOT 列出的島（旗津島，維護者 2026-11-01 決定 F10）島形分成多塊時，另在隔海的兩塊之間架跨海人行棧橋（select_sea_footbridges），同樣輸出到 foot。
軌道下方穿越點（crossing_candidates、select_crossings）：高架軌道（rail_geom.py 的 Catmull-Rom 曲線，與 rail.js 畫的圓管一致）
兩側各 RAIL 不可走，會把島面切成數塊。每條軌道在相鄰兩根立柱的正中間（立柱間距至少 1.6，離立柱至少 0.8）取候選點，
排除離軌道端點、車站月台、軌道拱橋端點、其他軌道太近或兩側不在島面內的位置。選用的穿越點以一條「穿越邊」連接軌道兩側
離探測點（中心線兩側 CROSS_PROBE）最近的格點：兩端格點離探測點不超過 0.75 × STEP，穿越邊與軌道夾角至少約 77°。
軌道帶本身仍不鋪格點，走廊只能從穿越邊過軌道。選用規則：
  a. 兩側分屬不同的重要連通塊（有橋頭、景點或格點夠多）且尚未接通時開口，同一條軌道相鄰開口至少相距 CROSS_SPACING；
     找不到合乎間距的候選點時，才放寬到相鄰兩根立柱間距（列為例外）；
  b. 兩側已接通、但繞路超過 CROSS_DETOUR，且附近（CROSS_NEAR 以內）有景點或橋頭時另開一處（同樣遵守間距）。
候選點依離最近景點或橋頭的距離排序，同距離依軌道與弧長排序。只依 scene.json 與該島景點計算（每島獨立）。
固定參數、無亂數，結果完全決定。
"""
import heapq
import math

import numpy as np
import shapely
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points, unary_union

import city as C
import rail_geom as rg

STEP = 0.15
HALF = 0.25                # 走廊帶半寬（裝飾物避開；走廊寬 0.5）
ROAD_HALF = 0.14           # 沿道路帶的走廊只需讓出這麼寬（道路帶本身已無裝飾；動物路網 CLEAR = 0.12），街邊的排屋不受影響
EDGE = 0.2                 # 走廊中心線離島緣至少這麼遠
WATER = 0.15
RAIL = 0.29                # 離高架軌道中心線至少這麼遠（動物路網 RAIL_UNDER + CLEAR = 0.27）
POI_PAD = 0.14             # 離景點佔地（動物路網半徑）至少這麼遠（動物路網 CLEAR = 0.12）
POI_REACH = (1.0, 1.45)    # 景點終點：佔地外這個距離內的格點（找不到時放寬到第二個值）
HUB_REACH = 1.2
HUB_FAR = 2.5              # 軌道拱橋端點、渡輪岸點附近只有零碎空地時，改接這個距離內有景點的連通塊
POI_SLACK = 0.45           # 景點終點格點：最近格點的距離再加這麼多以內
MAIN_CELLS = 200           # 景點優先接到有橋頭、且至少這麼多格點的連通塊
ROAD_FACTOR = 0.4
ROAD_PAD = 0.02            # 道路帶：道路半寬再加這麼多
MODEL_SIZE = 1.3           # 與 build_walknet.py、web/js/config.js 一致
MODEL_SIZE_BY = {'tower': 1.4, 'park': 1.45, 'market': 1.45, 'mountain': 1.6, 'beach': 1.45, 'oldstreet': 1.4, 'tunnel': 1.6, 'fort': 1.3, 'village': 1.4, 'monument': 1.45, 'lighthouse': 1.4, 'pier': 1.45, 'airport': 1.3}
POI_K = 0.5
LANDMARK_K = 0.525
ROAD_WIDTHS = {'motorway': 0.22, 'trunk': 0.2, 'primary': 0.16, 'secondary': 0.12, 'tertiary': 0.08, 'other': 0.06}
NUM_WIDTH = 0.22
NUM_PREFIXES = C.CFG.get('theme_roads', {}).get('prefixes', []) if C.feature('theme_roads') else []

# 渡輪（與 build_walknet.py 共用）：兩座碼頭（WGS84），由 city.config.json 的 ferries 讀入；沒有 ferries 時不選碼頭
FERRY = {k: (v['district'], v['lat'], v['lng']) for k, v in C.CFG.get('ferries', {}).items()}
LAT0, LNG0 = C.LAT0, C.LNG0
DOCK_OUT = 0.45
FERRY_NEAR = 8.0
FERRY_RAIL_GAP = 1.0
FERRY_CELLS = 400          # 碼頭岸點必須接得到至少這麼多格點的走廊連通塊

# 軌道下方穿越點
CROSS_HALF_NET = 0.36      # 動物路網的軌道障礙缺口半寬、驗收的穿越範圍半寬（沿軌道方向；穿越邊偏離中心不到 0.11，離缺口邊緣大於 CLEAR = 0.12）
CROSS_DEPTH = 0.6          # 缺口垂直軌道方向的半長（大於 RAIL）
CROSS_PROBE = 0.45         # 兩側探測點離軌道中心線的距離
CROSS_PILLAR = 0.3         # 穿越範圍離立柱至少這麼遠（缺口邊緣算起）
CROSS_END = 0.6            # 離軌道曲線端點（弧長）至少這麼遠
CROSS_STATION = 0.4        # 穿越範圍（沿軌道 ±CROSS_HALF_NET、垂直 ±CROSS_DEPTH 的矩形）離車站中心至少這麼遠（月台半徑 0.3，留 0.1）
CROSS_BRIDGE = 0.7         # 離軌道拱橋端點（拱橋從端點往水面延伸）至少這麼遠，穿越範圍邊緣離橋頭仍有 0.34
CROSS_OTHER = 0.45         # 穿越段離其他軌道至少這麼遠
CROSS_SPACING = 4.0        # 同一條軌道相鄰穿越點的最小弧長間距
CROSS_DETOUR = 12.0        # 兩側已接通但繞路超過這麼多（直線約 0.9）時另開一處
CROSS_NEAR = 5.0           # 繞路開口：附近這麼遠內要有景點或橋頭
CROSS_SIG = 40             # 重要連通塊：至少這麼多格點且碰得到景點或橋頭（或至少 MAIN_CELLS 格點）
# 景點佔地之間的空隙邊
GAP_MIN = 0.34             # 兩個景點佔地（動物路網半徑）空隙至少這麼寬才可穿過（2026-10-25 核准由 0.4 放寬：空隙中線離佔地 0.17，大於路網 CLEAR 0.12）
GAP_MAX = 0.4 + 2 * POI_PAD + 2 * STEP  # 空隙更寬（0.98 以上）時走廊格點本身就鋪得過去
GAP_CLEAR = 0.13           # 空隙邊離每個景點佔地至少這麼遠（動物路網 CLEAR = 0.12）
GAP_REACH = 2.0            # 空隙兩側找格點的最遠距離
GAP_SIG = 10               # 空隙邊：碰得到景點或橋頭、至少這麼多格點的連通塊就算重要（密集區被佔地圍出的區塊都很小）
# 河上人行小橋（島面河道把走廊切開、又沒有道路小橋時）
FOOT_MAX = 1.6             # 最大跨距
FOOT_BANK = 2 * STEP       # 岸邊格點：離水面（外擴 WATER）這麼近以內
FOOT_TRIES = 6             # 每對連通塊最多試幾個最短的候選
RAIL_BRIDGE_GAP = 0.6      # 離軌道拱橋至少這麼遠（與 build_walknet.py 相同：旅客過橋時頭頂不碰上方的軌道橋）
# 跨海人行棧橋（維護者 2026-11-01 決定 F10）：島形是多塊、其中一塊有景點卻與主塊隔海時，在兩塊之間架一座人行棧橋。
# 只套用在列出的島，其他多塊島形不受影響。旗津南北兩塊最窄處 4.67，但兩邊尖角各被一家店佔滿（海濱海產、錦記），
# 任何直線都會穿過店家模型，所以棧橋分兩跨、中間在海上立一座橋墩：橋墩在 STEP 格線上、離島緣至少 SEA_PIER_OFF，
# 兩跨各自不碰景點佔地與其他障礙，取兩跨總長最短者（總長不超過 SEA_FOOT_MAX）
SEA_FOOT = {'旗津島'}
SEA_FOOT_MAX = 12.0
SEA_PIER_OFF = 0.3
SEA_PIER_REACH = 6.0       # 橋墩離兩塊島都不超過這麼遠


def rings_poly(rings):
    return Polygon(rings[0], rings[1:]).buffer(0)


def island_polys(scene):
    """每座浮島（核心 6 座島、區域島 5 座、退出區域島的獨立外圍小島）：島形（核心島含島面河道，河道與湖面另以 scene['water'] 當障礙）、所含的區。
    core 為假的（區域島 kind: region、獨立小島）沒有道路，路網與裝飾比照外圍島"""
    out = {}
    for d in scene['islands']:
        out[d['isl']] = {'name': d['name'], 'poly': unary_union([rings_poly(r) for r in d['polys']]), 'core': d.get('kind') != 'region', 'label': d['label'], 'xform': d['xform'],
                         'districts': d['districts']}
    for s in scene['satellites']:
        out[s['isl']] = {'name': s['name'], 'poly': rings_poly(s['rings']), 'core': False, 'label': s['label'], 'xform': s['xform'],
                         'districts': [s['name']]}
    return out


def poi_radius(p):
    return p['footprint'] * LANDMARK_K if p.get('featured') else MODEL_SIZE_BY.get(p['model'], MODEL_SIZE) * POI_K * p.get('scale', 1)


def r2(v):
    return round(float(v), 2)


def to_world(lat, lng, xform):
    x = (lng - LNG0) * math.cos(math.radians(LAT0)) * 111320 / 100
    z = -(lat - LAT0) * 110574 / 100
    o, k, off = xform['origin'], xform['scale'], xform['offset']
    return ((x - o[0]) * k + off[0], (z - o[1]) * k + off[1])


def gap_rect(x, z, tx, tz, half, depth=CROSS_DEPTH):
    """穿越點的缺口矩形：沿軌道方向 (tx, tz) 半寬 half、垂直方向半長 depth"""
    nx, nz = -tz, tx
    return Polygon([(x + sx * tx * half + sn * nx * depth, z + sx * tz * half + sn * nz * depth) for sx, sn in ((-1, -1), (1, -1), (1, 1), (-1, 1))])


def island_rails(info, scene):
    """碰到這座島的高架軌道：[(軌道索引, rail 項目, 曲線, 曲線取樣折線)]"""
    poly = info['poly']
    curves = {i: c for i, _, c in rg.rail_curves(scene)}
    return [(i, r, curves[i], ln) for i, r, ln in rg.rail_lines(scene) if ln.buffer(RAIL).intersects(poly)]


def free_area(isl, info, scene, pois):
    """走廊可走範圍：島面內縮 EDGE，扣掉內陸水域、高架軌道與景點佔地。回傳 (範圍, 水域、軌道、景點的障礙清單)"""
    poly = info['poly']
    water = [rings_poly(w['rings']).buffer(WATER) for w in scene['water'] if w['isl'] == isl]
    rail = [ln.buffer(RAIL, quad_segs=4) for _, _, _, ln in island_rails(info, scene)]
    zones = [Point(p['wx'], p['wz']).buffer(poi_radius(p) + POI_PAD, quad_segs=10) for p in pois]
    blockers = unary_union(water + rail + zones)
    return poly.buffer(-EDGE).difference(blockers), blockers


def bridge_hub_points(isl, scene):
    """這座島的道路與軌道拱橋端點（不含渡輪；穿越點選址用，只依 scene）"""
    out = []
    for b in scene['bridges']:
        if b['ia'] == isl:
            out.append(tuple(b['a']))
        if b['ib'] == isl:
            out.append(tuple(b['b']))
    return out


def crossing_candidates(isl, info, scene, reasons=None):
    """軌道下方穿越點的候選位置：每條軌道相鄰兩根立柱（或曲線端點）的正中間，排除不合規則的位置。
    回傳 [{'rail', 'u', 's'（弧長）, 'x', 'z', 'tx', 'tz', 'pillar'（離最近立柱）}]，依軌道索引與弧長排序；reasons（list）收集排除原因"""
    def skip(why):
        if reasons is not None:
            reasons.append((i, round(s, 2), why))
    poly = info['poly']
    inner = poly.buffer(-EDGE)
    shapely.prepare(inner)
    water = unary_union([rings_poly(w['rings']).buffer(WATER) for w in scene['water'] if w['isl'] == isl])
    stations = [(px, pz) for _, px, pz in rg.platforms(scene)]
    rail_ends = [pt for b in scene['bridges'] if b['kind'] == 'rail' for pt in (tuple(b['a']), tuple(b['b']))]
    all_lines = rg.rail_lines(scene)
    out = []
    for i, r, curve, ln in island_rails(info, scene):
        L = curve.length
        pu = curve.pillar_u()
        pillars = curve.pillars()
        marks = [0.0] + pu + [1.0]
        others = unary_union([l2 for j, _, l2 in all_lines if j != i])
        for a, b in zip(marks, marks[1:]):
            u = (a + b) / 2
            s = u * L
            if s < CROSS_END or L - s < CROSS_END:
                skip('end')
                continue
            x, z = curve.point_at(u)
            tx, tz = curve.tangent_at(u)
            pd = min((math.hypot(px - x, pz - z) for px, pz in pillars), default=99.0)
            if pd < CROSS_PILLAR + CROSS_HALF_NET:
                skip('pillar')
                continue
            zone = gap_rect(x, z, tx, tz, CROSS_HALF_NET)
            if any(zone.distance(Point(sx, sz)) < CROSS_STATION for sx, sz in stations):
                skip('station')
                continue
            if any(math.hypot(bx - x, bz - z) < CROSS_BRIDGE for bx, bz in rail_ends):
                skip('bridge')
                continue
            nx, nz = -tz, tx
            strip = LineString([(x - nx * CROSS_DEPTH, z - nz * CROSS_DEPTH), (x + nx * CROSS_DEPTH, z + nz * CROSS_DEPTH)])
            if not inner.contains(strip) or strip.intersects(water):
                skip('edge/water')
                continue
            if not others.is_empty and strip.distance(others) < CROSS_OTHER:
                skip('other-rail')
                continue
            out.append({'rail': i, 'u': u, 's': s, 'x': x, 'z': z, 'tx': tx, 'tz': tz, 'pillar': pd})
    return out


def _components(adj, ok):
    n = len(adj)
    comp = np.full(n, -1, dtype=int)
    nc = 0
    for s0 in range(n):
        if comp[s0] >= 0 or not ok[s0]:
            continue
        comp[s0] = nc
        stack = [s0]
        while stack:
            u = stack.pop()
            for v, _ in adj[u]:
                if comp[v] < 0 and ok[v]:
                    comp[v] = nc
                    stack.append(v)
        nc += 1
    return comp, nc


def select_crossings(isl, info, scene, cg, pois):
    """挑選這座島的軌道下方穿越點（規則見檔頭）。cg 為不含穿越點的走廊格點圖。
    每個穿越點以一條「穿越邊」連接軌道兩側離探測點最近的格點（不在格線上，長約 2 × CROSS_PROBE，與軌道夾角至少約 77°）。
    回傳 (選用清單（含 cells = (a, b)）, 統計)"""
    cands = crossing_candidates(isl, info, scene)
    stat = {'candidates': len(cands), 'relaxed': 0, 'valid': 0, 'chosen': 0, 'invalid': []}
    if not cands:
        return [], stat
    X, Z, adj, comp, size, nc = cg['X'], cg['Z'], cg['adj'], cg['comp'], cg['size'], cg['nc']
    Xl, Zl = X.tolist(), Z.tolist()
    # 穿越邊不可碰到水域與景點佔地（軌道帶本身除外），且在島面內縮範圍內
    rail_band = unary_union([ln.buffer(RAIL, quad_segs=4) for _, _, _, ln in island_rails(info, scene)])
    others = cg['blockers'].difference(rail_band)
    inner = info['poly'].buffer(-EDGE)
    terms = [(p['wx'], p['wz'], poi_radius(p) + POI_REACH[-1]) for p in pois] + [(hx, hz, HUB_REACH) for hx, hz in bridge_hub_points(isl, scene)]
    sig = significant(isl, scene, cg, pois)
    valid = []
    for k, c in enumerate(cands):
        nx, nz = -c['tz'], c['tx']
        ends = []
        for sgn in (-1, 1):
            px, pz = c['x'] + sgn * nx * CROSS_PROBE, c['z'] + sgn * nz * CROSS_PROBE
            d = np.hypot(X - px, Z - pz)
            j = int(np.argmin(d))
            ends.append(j if d[j] <= STEP * 0.75 else -1)
        a, b = ends
        if a < 0 or b < 0:
            stat['invalid'].append((c['rail'], round(c['s'], 2), 'no-cell'))
            continue
        seg = LineString([(Xl[a], Zl[a]), (Xl[b], Zl[b])])
        if not inner.contains(seg) or seg.intersects(others):
            stat['invalid'].append((c['rail'], round(c['s'], 2), 'blocked'))
            continue
        ca, cb = int(comp[a]), int(comp[b])
        if ca not in sig or cb not in sig:
            stat['invalid'].append((c['rail'], round(c['s'], 2), 'minor-comp'))
            continue
        c['cells'] = (a, b)
        c['comps'] = (ca, cb)
        c['near'] = min((max(0.0, math.hypot(tx_ - c['x'], tz_ - c['z']) - reach + POI_REACH[-1]) for tx_, tz_, reach in terms), default=99.0)
        valid.append(k)
    stat['valid'] = len(valid)
    order = sorted(valid, key=lambda k: (round(cands[k]['near'], 3), cands[k]['rail'], cands[k]['s']))
    parent = list(range(nc))

    def find(c):
        while parent[c] != c:
            parent[c] = parent[parent[c]]
            c = parent[c]
        return c

    chosen = []

    def spaced(k, gap):
        return all(cands[j]['rail'] != cands[k]['rail'] or abs(cands[j]['s'] - cands[k]['s']) >= gap - 1e-6 for j in chosen)

    # a. 接通不同的重要連通塊（先守間距，再放寬到相鄰立柱間距）
    for gap, relaxed in ((CROSS_SPACING, False), (rg.PILLAR_SPACING, True)):
        for k in order:
            ca, cb = cands[k]['comps']
            if k in chosen or find(ca) == find(cb) or not spaced(k, gap):
                continue
            parent[find(ca)] = find(cb)
            chosen.append(k)
            cands[k]['why'] = 'relaxed' if relaxed else 'connect'
            stat['relaxed'] += int(relaxed)

    # b. 繞路太遠時另開（已選的穿越邊可走）
    def path_len(a, b, limit):
        return path_length(cg, [cands[j]['cells'] for j in chosen], a, b, limit)

    for k in order:
        c = cands[k]
        if k in chosen or c['near'] > CROSS_NEAR or not spaced(k, CROSS_SPACING):
            continue
        a, b = c['cells']
        if path_len(a, b, CROSS_DETOUR) > CROSS_DETOUR:
            chosen.append(k)
            c['why'] = 'detour'
    out = [cands[k] for k in sorted(chosen, key=lambda k: (cands[k]['rail'], cands[k]['s']))]
    stat['chosen'] = len(out)
    return out, stat


def select_gaps(isl, info, scene, cg, pois):
    """景點佔地之間的空隙：相鄰兩個景點佔地（動物路網半徑）的空隙至少 GAP_MIN、但走廊格點（離佔地 POI_PAD）鋪不過去時，
    沿兩圓心連線的垂直方向，以一條「空隙邊」連接空隙兩側最近的格點（空隙邊離每個景點佔地至少 GAP_CLEAR，不碰水域與軌道帶）。
    只在兩側分屬不同的重要連通塊、或兩側已接通但繞路超過 CROSS_DETOUR 時採用。回傳 (選用清單, 統計)"""
    X, Z, adj, comp, size, nc = cg['X'], cg['Z'], cg['adj'], cg['comp'], cg['size'], cg['nc']
    Xl, Zl = X.tolist(), Z.tolist()
    stat = {'candidates': 0, 'chosen': 0}
    if len(pois) < 2:
        return [], stat
    inner = info['poly'].buffer(-EDGE)
    hard = unary_union([rings_poly(w['rings']).buffer(WATER) for w in scene['water'] if w['isl'] == isl] + [ln.buffer(RAIL, quad_segs=4) for _, _, _, ln in island_rails(info, scene)])
    ps = sorted(pois, key=lambda q: q['id'])
    rad = [poi_radius(p) for p in ps]
    sig = significant(isl, scene, cg, pois, GAP_SIG)
    cands = []
    for i in range(len(ps)):
        for j in range(i + 1, len(ps)):
            A, B = ps[i], ps[j]
            dx, dz = B['wx'] - A['wx'], B['wz'] - A['wz']
            dd = math.hypot(dx, dz)
            g = dd - rad[i] - rad[j]
            if g < GAP_MIN or g > GAP_MAX:
                continue
            ux, uz = dx / dd, dz / dd
            mx, mz = A['wx'] + ux * (rad[i] + g / 2), A['wz'] + uz * (rad[i] + g / 2)
            near = np.nonzero(np.hypot(X - mx, Z - mz) <= GAP_REACH + STEP)[0]
            if not len(near):
                continue
            ends = []
            for sgn in (-1, 1):
                found = -1
                for t in np.arange(STEP, GAP_REACH + 1e-9, STEP / 2):
                    px, pz = mx - sgn * uz * t, mz + sgn * ux * t
                    d = np.hypot(X[near] - px, Z[near] - pz)
                    k = int(np.argmin(d))
                    if d[k] <= STEP * 0.75:
                        found = int(near[k])
                        break
                ends.append(found)
            a, b = ends
            if a < 0 or b < 0 or comp[a] < 0:
                continue
            seg = LineString([(Xl[a], Zl[a]), (Xl[b], Zl[b])])
            if not inner.contains(seg) or seg.intersects(hard):
                continue
            if any(seg.distance(Point(q['wx'], q['wz'])) < r + GAP_CLEAR for q, r in zip(ps, rad)):
                continue
            ca, cb = int(comp[a]), int(comp[b])
            if ca not in sig or cb not in sig:
                continue
            cands.append({'cells': (a, b), 'comps': (ca, cb), 'pois': (A['id'], B['id']), 'gap': g})
    stat['candidates'] = len(cands)
    cands.sort(key=lambda c: (-round(c['gap'], 3), c['pois']))
    parent = list(range(nc))

    def find(c):
        while parent[c] != c:
            parent[c] = parent[parent[c]]
            c = parent[c]
        return c

    chosen = []
    for c in cands:
        ca, cb = c['comps']
        if find(ca) != find(cb):
            parent[find(ca)] = find(cb)
            chosen.append(c)
            c['why'] = 'connect'
    for c in cands:
        if c in chosen:
            continue
        a, b = c['cells']
        if find(c['comps'][0]) == find(c['comps'][1]) and path_length(cg, [x['cells'] for x in chosen], a, b, CROSS_DETOUR) > CROSS_DETOUR:
            chosen.append(c)
            c['why'] = 'detour'
    stat['chosen'] = len(chosen)
    return chosen, stat


def significant(isl, scene, cg, pois, min_cells=None):
    """重要連通塊：至少 MAIN_CELLS 格點，或碰得到景點（佔地外 POI_REACH[-1] 內）、橋頭（HUB_REACH 內）且至少 min_cells（預設 CROSS_SIG）格點"""
    min_cells = CROSS_SIG if min_cells is None else min_cells
    X, Z, comp, size, nc = cg['X'], cg['Z'], cg['comp'], cg['size'], cg['nc']
    terms = [(p['wx'], p['wz'], poi_radius(p) + POI_REACH[-1]) for p in pois] + [(hx, hz, HUB_REACH) for hx, hz in bridge_hub_points(isl, scene)]
    sig = {c for c in range(nc) if size[c] >= MAIN_CELLS}
    for tx_, tz_, reach in terms:
        near = np.nonzero(np.hypot(X - tx_, Z - tz_) <= reach)[0]
        sig.update(int(c) for c in set(comp[near].tolist()) if size[c] >= min_cells)
    return sig


def path_length(cg, extra_edges, a, b, limit):
    """格點圖（加上 extra_edges）中 a 到 b 的最短幾何長度；超過 limit 時回傳 1e18"""
    X, Z, adj = cg['X'].tolist(), cg['Z'].tolist(), cg['adj']
    extra = {}
    for u, v in extra_edges:
        extra.setdefault(u, []).append(v)
        extra.setdefault(v, []).append(u)
    dist = {a: 0.0}
    heap = [(0.0, a)]
    while heap:
        du, u = heapq.heappop(heap)
        if u == b:
            return du
        if du > dist.get(u, 1e18) or du > limit:
            continue
        for v in [v for v, _ in adj[u]] + extra.get(u, []):
            dv = du + math.hypot(X[v] - X[u], Z[v] - Z[u])
            if dv < dist.get(v, 1e18):
                dist[v] = dv
                heapq.heappush(heap, (dv, v))
    return 1e18


def _add_edges(cg, pairs):
    X, Z, adj = cg['X'], cg['Z'], cg['adj']
    for a, b in pairs:
        L = float(math.hypot(X[b] - X[a], Z[b] - Z[a]))
        adj[a].append((b, L))
        adj[b].append((a, L))
    if pairs:
        comp, nc = _components(adj, np.ones(len(X), dtype=bool))
        cg.update(comp=comp, nc=nc, size=np.bincount(comp, minlength=nc))


def road_bridge_links(isl, scene, cg):
    """同一座島兩端都在島上的道路小橋（跨島面河道），動物路網會採用的（離軌道拱橋至少 RAIL_BRIDGE_GAP）：
    回傳橋兩端各自碰到的連通塊配對 [(ca, cb)]（HUB_REACH 以內最近的格點）"""
    X, Z, comp = cg['X'], cg['Z'], cg['comp']
    rails = [LineString([b['a'], b['b']]) for b in scene['bridges'] if b['kind'] == 'rail']
    out = []
    for b in scene['bridges']:
        if b['kind'] != 'road' or b['ia'] != isl or b['ib'] != isl:
            continue
        if rails and min(LineString([b['a'], b['b']]).distance(r) for r in rails) < RAIL_BRIDGE_GAP:
            continue
        ends = []
        for x, z in (b['a'], b['b']):
            d = np.hypot(X - x, Z - z)
            k = int(np.argmin(d)) if len(d) else -1
            ends.append(int(comp[k]) if k >= 0 and d[k] <= HUB_REACH else -1)
        if min(ends) >= 0:
            out.append(tuple(ends))
    return out


def select_footbridges(isl, info, scene, cg, pois):
    """島面河道上的人行小橋：河道（scene['water'] 中屬於這座島的水面）把走廊格點切成幾塊、兩塊之間又沒有道路小橋時，
    在兩岸最近的格點之間架一座小橋（跨距不超過 FOOT_MAX，橋身只跨過水面，不碰軌道、景點佔地，離軌道拱橋至少 RAIL_BRIDGE_GAP）。
    以最短者優先、併查集判斷是否已接通（道路小橋視為已接通）；只接重要連通塊（見 significant）。回傳 (選用清單, 統計)"""
    stat = {'candidates': 0, 'chosen': 0}
    water = [rings_poly(w['rings']) for w in scene['water'] if w['isl'] == isl]
    if not water or cg['nc'] < 2:
        return [], stat
    wu = unary_union(water)
    X, Z, comp, nc = cg['X'], cg['Z'], cg['comp'], cg['nc']
    pts = shapely.points(np.c_[X, Z])
    sig = significant(isl, scene, cg, pois, GAP_SIG)
    bank = np.nonzero((shapely.distance(wu, pts) <= WATER + FOOT_BANK) & np.isin(comp, sorted(sig)))[0]
    if len(bank) < 2:
        return [], stat
    tree = shapely.STRtree(pts[bank])
    ia, ib = tree.query(pts[bank], predicate='dwithin', distance=FOOT_MAX)
    a, b = bank[ia], bank[ib]
    keep = (a < b) & (comp[a] != comp[b])
    a, b = a[keep], b[keep]
    L = np.hypot(X[a] - X[b], Z[a] - Z[b])
    order = np.lexsort((b, a, L))
    others = cg['blockers'].difference(wu.buffer(WATER + 0.01))
    shapely.prepare(others)
    poly = info['poly'].buffer(1e-3)
    rails = unary_union([LineString([br['a'], br['b']]) for br in scene['bridges'] if br['kind'] == 'rail'])
    parent = list(range(nc))

    def find(c):
        while parent[c] != c:
            parent[c] = parent[parent[c]]
            c = parent[c]
        return c

    for ca, cb in road_bridge_links(isl, scene, cg):
        parent[find(ca)] = find(cb)
    tried = {}
    chosen = []
    for k in order:
        u, v = int(a[k]), int(b[k])
        cu, cv = find(int(comp[u])), find(int(comp[v]))
        if cu == cv:
            continue
        key = (min(cu, cv), max(cu, cv))
        # 每對連通塊最多試 FOOT_TRIES 個最短的候選
        if tried.get(key, 0) >= FOOT_TRIES:
            continue
        tried[key] = tried.get(key, 0) + 1
        seg = LineString([(float(X[u]), float(Z[u])), (float(X[v]), float(Z[v]))])
        stat['candidates'] += 1
        if not seg.intersects(wu) or seg.intersects(others) or not poly.contains(seg):
            continue
        if not rails.is_empty and seg.distance(rails) < RAIL_BRIDGE_GAP:
            continue
        parent[cu] = cv
        chosen.append({'cells': (u, v), 'len': float(L[k])})
    stat['chosen'] = len(chosen)
    return chosen, stat


def select_sea_footbridges(isl, info, scene, cg, pois):
    """跨海人行棧橋：SEA_FOOT 列出的島，島形每一塊裡的重要連通塊若與最大塊的不相通，架一座兩跨棧橋（主塊岸邊格點 → 海上橋墩 → 這一塊的岸邊格點）。
    兩跨都不碰景點佔地、內陸水域與軌道帶、不經過第三塊島，離軌道拱橋至少 RAIL_BRIDGE_GAP；取總長最短者，同長依格點與橋墩座標排序（結果完全決定）。
    回傳 (選用清單, 統計)；選用項目的 cells 是兩端格點、via 是橋墩座標"""
    stat = {'candidates': 0, 'chosen': 0}
    poly = info['poly']
    if info['name'] not in SEA_FOOT or poly.geom_type != 'MultiPolygon' or cg['nc'] < 2:
        return [], stat
    parts = sorted(poly.geoms, key=lambda g: -g.area)
    X, Z, comp = cg['X'], cg['Z'], cg['comp']
    pts = shapely.points(np.c_[X, Z])
    part_of = np.full(len(X), -1)
    for k, g in enumerate(parts):
        part_of[shapely.contains(g, pts)] = k
    sig = significant(isl, scene, cg, pois, GAP_SIG)
    rails = unary_union([LineString([br['a'], br['b']]) for br in scene['bridges'] if br['kind'] == 'rail'])
    blockers = cg['blockers']

    def clear(segs, k):
        good = ~shapely.intersects(blockers, segs)
        for n, g in enumerate(parts):
            if n not in (0, k):
                good &= ~shapely.intersects(g, segs)
        if not rails.is_empty:
            good &= shapely.distance(rails, segs) >= RAIL_BRIDGE_GAP
        return good

    chosen = []
    main = np.nonzero(np.isin(comp, sorted(sig)) & (part_of == 0))[0]
    for k in range(1, len(parts)):
        side = np.nonzero(np.isin(comp, sorted(sig)) & (part_of == k))[0]
        if not len(main) or not len(side):
            continue
        # 這一塊的重要連通塊已和主塊相通就不架橋
        if set(comp[side].tolist()) & set(comp[main].tolist()):
            continue
        # 橋墩候選：兩塊之間海面上的格線點
        x0, z0, x1, z1 = parts[0].buffer(SEA_PIER_REACH).intersection(parts[k].buffer(SEA_PIER_REACH)).bounds
        gi, gj = np.meshgrid(np.arange(math.floor(x0 / STEP), math.ceil(x1 / STEP) + 1), np.arange(math.floor(z0 / STEP), math.ceil(z1 / STEP) + 1), indexing='ij')
        PX, PZ = gi.ravel() * STEP, gj.ravel() * STEP
        pp = shapely.points(np.c_[PX, PZ])
        ok = (shapely.distance(poly, pp) >= SEA_PIER_OFF) & (shapely.distance(parts[0], pp) <= SEA_PIER_REACH) & (shapely.distance(parts[k], pp) <= SEA_PIER_REACH)
        best = None
        for px, pz in zip(PX[ok], PZ[ok]):
            spans = []
            for cells in (main, side):
                d = np.hypot(X[cells] - px, Z[cells] - pz)
                near = d <= SEA_FOOT_MAX
                if not near.any():
                    break
                c = cells[near]
                segs = shapely.linestrings(np.stack([np.c_[X[c], Z[c]], np.tile([px, pz], (len(c), 1))], axis=1))
                stat['candidates'] += len(c)
                good = clear(segs, k)
                if not good.any():
                    break
                L = np.where(good, d[near], np.inf)
                m = int(np.lexsort((c, L))[0])
                spans.append((float(L[m]), int(c[m])))
            if len(spans) < 2:
                continue
            key = (spans[0][0] + spans[1][0], spans[0][1], spans[1][1], float(px), float(pz))
            if key[0] <= SEA_FOOT_MAX and (best is None or key < best):
                best = key
        if best:
            chosen.append({'cells': (best[1], best[2]), 'via': (best[3], best[4]), 'len': best[0], 'sea': True})
    stat['chosen'] = len(chosen)
    return chosen, stat


def island_graph(isl, info, scene, roads, pois):
    """走廊格點圖，加上景點佔地之間的空隙邊、河上人行小橋與軌道下方穿越邊；回傳的 dict 另含 gaps、foot、crossings 與統計"""
    cg = cell_graph(isl, info, scene, roads, pois)
    if cg is None:
        return None
    gaps, gstat = select_gaps(isl, info, scene, cg, pois)
    _add_edges(cg, [g['cells'] for g in gaps])
    foot, fstat = select_footbridges(isl, info, scene, cg, pois)
    _add_edges(cg, [f['cells'] for f in foot])
    sea, sstat = select_sea_footbridges(isl, info, scene, cg, pois)
    _add_edges(cg, [f['cells'] for f in sea])
    foot += sea
    fstat['sea'] = sstat['chosen']
    crossings, stat = select_crossings(isl, info, scene, cg, pois)
    _add_edges(cg, [c['cells'] for c in crossings])
    cg['gaps'] = gaps
    cg['foot'] = foot
    cg['crossings'] = crossings
    cg['cross_stat'] = stat
    cg['gap_stat'] = gstat
    cg['foot_stat'] = fstat
    return cg


def ferry_geometry(scene, islands=None, pois=None, roads=None, graphs=None):
    """渡輪：兩島拼圖拆開後輪渡站已不相對，改取兩島最近處附近（FERRY_NEAR 以內）的岸線點配對；
    航線不可穿過任何島、離軌道拱橋至少 FERRY_RAIL_GAP，取最短的一條。輪渡站換算位置另存 station 供參考。
    給了 pois 時，岸點優先選在接得到大片走廊連通塊（至少 FERRY_CELLS 格點、HUB_REACH 以內）的位置，
    避免碼頭被貼著島緣的地標（旗後燈塔）隔在島角、走不到島上其他景點；兩岸都找不到時退回只看一岸、再退回不看。graphs 收集兩島的走廊格點圖供重用。"""
    if not FERRY:
        return {}
    islands = islands or island_polys(scene)
    by_name = {n: (k, v) for k, v in islands.items() for n in v['districts']}
    ia, A_info = by_name[FERRY['a'][0]]
    ib, B_info = by_name[FERRY['b'][0]]
    st_a = to_world(FERRY['a'][1], FERRY['a'][2], A_info['xform'])
    st_b = to_world(FERRY['b'][1], FERRY['b'][2], B_info['xform'])
    rail_lines = unary_union([LineString([br['a'], br['b']]) for br in scene['bridges'] if br['kind'] == 'rail'])
    shrunk = unary_union([v['poly'].buffer(-0.02) for v in islands.values()])
    # 岸點：輪渡站換算位置附近（FERRY_NEAR 以內）的岸線點；港灣老城島併成大島後，兩島最近處是鼓山西南的小岬角，不是碼頭所在。
    # 輪渡站附近沒有岸線點時才退回兩島最近處附近
    gap_a, gap_b = nearest_points(A_info['poly'], B_info['poly'])

    def shore(info, near):
        out = []
        for poly in getattr(info['poly'], 'geoms', [info['poly']]):
            ring = poly.exterior
            out += [q for q in (ring.interpolate(k * 0.3) for k in range(int(ring.length / 0.3))) if q.distance(near) < FERRY_NEAR]
        return out

    pts_a = shore(A_info, Point(st_a)) or shore(A_info, gap_a)
    pts_b = shore(B_info, Point(st_b)) or shore(B_info, gap_b)
    graphs = {} if graphs is None else graphs

    def reachable(isl, info, pts):
        cg = island_graph(isl, info, scene, roads, [p for p in pois if p['isl'] == isl])
        graphs[isl] = cg
        if cg is None:
            return pts
        big = np.isin(cg['comp'], np.nonzero(cg['size'] >= FERRY_CELLS)[0])
        X, Z = cg['X'][big], cg['Z'][big]
        return [q for q in pts if len(X) and np.min(np.hypot(X - q.x, Z - q.y)) <= HUB_REACH - STEP]

    def shortest(pa_list, pb_list):
        best = None
        for pa in pa_list:
            for q in pb_list:
                seg = LineString([(pa.x, pa.y), (q.x, q.y)])
                if best is not None and seg.length >= best.length:
                    continue
                if seg.intersects(shrunk) or seg.distance(rail_lines) < FERRY_RAIL_GAP:
                    continue
                best = seg
        return best

    best = None
    if pois is not None:
        fa, fb = reachable(ia, A_info, pts_a), reachable(ib, B_info, pts_b)
        # 依序嘗試：兩岸都接得到大片走廊、只有旗津側、只有鼓山側
        for la, lb in ((fa, fb), (pts_a, fb), (fa, pts_b)):
            best = shortest(la, lb)
            if best is not None:
                break
    if best is None:
        best = shortest(pts_a, pts_b)
    if best is None:
        raise SystemExit('找不到渡輪航線')
    (ax_, az_), (bx_, bz_) = best.coords
    ux, uz = (bx_ - ax_) / best.length, (bz_ - az_) / best.length
    return {
        'a': {'isl': ia, 'station': [r2(st_a[0]), r2(st_a[1])], 'shore': [r2(ax_), r2(az_)], 'dock': [r2(ax_ + ux * DOCK_OUT), r2(az_ + uz * DOCK_OUT)]},
        'b': {'isl': ib, 'station': [r2(st_b[0]), r2(st_b[1])], 'shore': [r2(bx_), r2(bz_)], 'dock': [r2(bx_ - ux * DOCK_OUT), r2(bz_ - uz * DOCK_OUT)]},
    }


def island_hubs(scene, ferry):
    """各島的橋頭：[(x, z, 標籤, 是否補接到端點本身)]。道路拱橋的端點在島上可直接接；軌道拱橋端點在軌道上，只接到旁邊。"""
    hubs = {}
    for i, b in enumerate(scene['bridges']):
        exact = b['kind'] == 'road'
        hubs.setdefault(b['ia'], []).append((b['a'][0], b['a'][1], f"{b['kind']}:{i}:a", exact))
        hubs.setdefault(b['ib'], []).append((b['b'][0], b['b'][1], f"{b['kind']}:{i}:b", exact))
    for side in ('a', 'b'):
        if side not in ferry:
            continue
        f = ferry[side]
        hubs.setdefault(f['isl'], []).append((f['shore'][0], f['shore'][1], f'ferry:{side}', False))
    return hubs


def num_key(road):
    if road.get('num'):
        return road['num']
    name = road.get('name') or ''
    return next((p for p in NUM_PREFIXES if name.startswith(p)), None)


def cell_graph(isl, info, scene, roads, pois):
    """走廊格點圖：可走範圍內 STEP 間距的格點、八方向相連；回傳 dict（free、blockers、I、J、X、Z、adj、comp、size），範圍為空時回傳 None"""
    S = STEP
    free, blockers = free_area(isl, info, scene, pois)
    if free.is_empty:
        return None
    shapely.prepare(free)
    x0, z0, x1, z1 = free.bounds
    I, J = np.meshgrid(np.arange(math.floor(x0 / S), math.ceil(x1 / S) + 1), np.arange(math.floor(z0 / S), math.ceil(z1 / S) + 1), indexing='ij')
    I, J = I.ravel(), J.ravel()
    ok = shapely.contains_xy(free, I * S, J * S)
    I, J = I[ok].astype(int), J[ok].astype(int)
    n = len(I)
    X, Z = I * S, J * S
    at = {(int(i), int(j)): k for k, (i, j) in enumerate(zip(I, J))}
    # 道路帶上的格點
    band = []
    for r in roads:
        if r['isl'] != isl or len(r['coords']) < 2:
            continue
        cls = r['highway'] if r['highway'] in ROAD_WIDTHS else 'other'
        hw = (NUM_WIDTH if num_key(r) else ROAD_WIDTHS[cls]) / 2
        band.append(LineString(r['coords']).buffer(hw + ROAD_PAD, cap_style='flat'))
    on_road = shapely.contains_xy(unary_union(band), X, Z) if band else np.zeros(n, dtype=bool)
    adj = [[] for _ in range(n)]
    for di, dj in ((1, 0), (0, 1), (1, 1), (1, -1)):
        L = S * math.hypot(di, dj)
        cand = [(k, at[(int(I[k]) + di, int(J[k]) + dj)]) for k in range(n) if (int(I[k]) + di, int(J[k]) + dj) in at]
        if not cand:
            continue
        A = np.array(cand)
        mid = shapely.contains_xy(free, (X[A[:, 0]] + X[A[:, 1]]) / 2, (Z[A[:, 0]] + Z[A[:, 1]]) / 2)
        for (a, b), m in zip(cand, mid):
            if m:
                c = L * (ROAD_FACTOR if on_road[a] and on_road[b] else 1.0)
                adj[a].append((b, c))
                adj[b].append((a, c))
    # 連通塊
    comp = [-1] * n
    nc = 0
    for s in range(n):
        if comp[s] >= 0:
            continue
        comp[s] = nc
        stack = [s]
        while stack:
            u = stack.pop()
            for v, _ in adj[u]:
                if comp[v] < 0:
                    comp[v] = nc
                    stack.append(v)
        nc += 1
    comp = np.array(comp, dtype=int)
    return {'free': free, 'blockers': blockers, 'I': I, 'J': J, 'X': X, 'Z': Z, 'adj': adj, 'comp': comp, 'on_road': on_road, 'size': np.bincount(comp, minlength=nc), 'nc': nc}


def corridor_island(isl, info, scene, roads, pois, hubs, cg=None):
    """單一島的走廊。回傳 {'lines': [[(x, z), ...]], 'hubs': [[x, z, 標籤, 區塊]], 'pois': {id: 區塊 或 [區塊, 停靠格點 x, z]}, 'regions': 區塊數, 'unreached': [id]}"""
    poly = info['poly']
    out = {'lines': [], 'road': [], 'hubs': [], 'pois': {}, 'regions': 0, 'unreached': [], 'crossings': [], 'gaps': [], 'foot': [], 'hubs_dropped': []}
    cg = cg or island_graph(isl, info, scene, roads, pois)
    if cg is None:
        out['unreached'] = [p['id'] for p in pois]
        return out
    blockers, I, J, X, Z, adj, comp, nc, on_road = (cg[k] for k in ('blockers', 'I', 'J', 'X', 'Z', 'adj', 'comp', 'nc', 'on_road'))
    # 穿越點：[x, z, 軌道切線 tx, tz, 軌道索引, 離最近立柱, 選用原因（connect 接通、relaxed 接通但放寬間距、detour 縮短繞路）]
    out['crossings'] = [[r2(c['x']), r2(c['z']), round(c['tx'], 4), round(c['tz'], 4), c['rail'], r2(c['pillar']), c['why']] for c in cg.get('crossings', [])]
    out['cross_stat'] = cg.get('cross_stat', {})
    # 景點佔地之間的空隙邊：[ax, az, bx, bz, 景點 A, 景點 B]
    out['gaps'] = [[r2(X[g['cells'][0]]), r2(Z[g['cells'][0]]), r2(X[g['cells'][1]]), r2(Z[g['cells'][1]]), g['pois'][0], g['pois'][1]] for g in cg.get('gaps', [])]
    # 河上人行小橋：[ax, az, bx, bz]（兩端為走廊格點；動物路網接成橋邊，前端畫成小拱橋）
    # 跨海人行棧橋（有 via）輸出成兩跨，兩跨在海上橋墩相接（動物路網在橋墩建節點接起兩跨）
    out['foot'] = []
    for f in cg.get('foot', []):
        (ax, az), (bx, bz) = (X[f['cells'][0]], Z[f['cells'][0]]), (X[f['cells'][1]], Z[f['cells'][1]])
        pts_ = [(ax, az), f['via'], (bx, bz)] if f.get('via') else [(ax, az), (bx, bz)]
        out['foot'] += [[r2(p[0]), r2(p[1]), r2(q[0]), r2(q[1])] for p, q in zip(pts_, pts_[1:])]
    # 終點：(區塊, 種類, 格點集合, 名稱, 橋端點)
    terms = []
    for hx, hz, label, exact in hubs:
        d = np.hypot(X - hx, Z - hz)
        near = np.nonzero(d <= HUB_REACH)[0]
        for c in sorted(set(comp[near].tolist())):
            ks = near[comp[near] == c]
            k = int(ks[np.argmin(d[ks])])
            terms.append({'comp': c, 'cells': {k}, 'name': label, 'hub': (hx, hz) if exact else None, 'kind': 'hub'})
    # 河上人行小橋的兩端也當橋頭（走廊一定接到橋頭，動物路網才接得上小橋）
    foot_edges = set()
    for fi, f in enumerate(cg.get('foot', [])):
        u, v = f['cells']
        foot_edges.add((min(u, v), max(u, v)))
        for side, k in (('a', u), ('b', v)):
            terms.append({'comp': int(comp[k]), 'cells': {k}, 'name': f'foot:{fi}:{side}', 'hub': None, 'kind': 'hub'})
    # 景點接到哪個連通塊：密集區的景點佔地彼此相連，會圍出很多小空隙；優先接到有橋頭的連通塊，其次是最大的連通塊，
    # 都在 POI_REACH 第一個值內找不到時才放寬到第二個值
    hub_comps = {t['comp'] for t in terms}
    comp_size = cg['size']
    for p in sorted(pois, key=lambda q: q['id']):
        rad = poi_radius(p)
        d = np.hypot(X - p['wx'], Z - p['wz'])
        near = np.array([], dtype=int)
        for reach in POI_REACH:
            near = np.nonzero(d <= rad + reach)[0]
            if len(near):
                break
        if not len(near):
            out['unreached'].append(p['id'])
            continue
        wide = np.nonzero(d <= rad + POI_REACH[-1])[0]
        c = min(sorted(set(comp[wide].tolist())), key=lambda cc: (not (cc in hub_comps and comp_size[cc] >= MAIN_CELLS), -int(comp_size[cc])))
        # 終點格點：該連通塊內離景點最近的格點再放寬 POI_SLACK，走廊盡量貼近景點、停靠點不會落在遠端
        ks = wide[comp[wide] == c]
        dmin = float(d[ks].min())
        terms.append({'comp': c, 'cells': set(int(k) for k in ks[d[ks] <= dmin + POI_SLACK]), 'name': p['id'], 'hub': None, 'kind': 'poi'})
        out['pois'][p['id']] = c
    # 橋頭若同時碰到有景點的連通塊，就不再接其他只有橋頭的小空隙（軌道拱橋端點兩側常夾著零碎空地）
    poi_comps = {t['comp'] for t in terms if t['kind'] == 'poi'}
    with_poi = {t['name'] for t in terms if t['kind'] == 'hub' and t['comp'] in poi_comps}
    terms = [t for t in terms if t['kind'] == 'poi' or t['comp'] in poi_comps or t['name'] not in with_poi]
    # 軌道拱橋端點與渡輪岸點（動物不從這裡上橋，只是路線的參考點）若在 HUB_REACH 內只碰到沒有景點的零碎空地，
    # 改接 HUB_FAR 以內、有景點的連通塊中最近的格點（同一座島的橋頭與停靠點才能落在同一個連通區）
    hub_xy = {label: (hx, hz, exact) for hx, hz, label, exact in hubs}
    hub_xy.update({t['name']: (float(X[min(t['cells'])]), float(Z[min(t['cells'])]), True) for t in terms if t['name'].startswith('foot:')})
    for name in sorted({t['name'] for t in terms if t['kind'] == 'hub'} - with_poi):
        hx, hz, exact = hub_xy[name]
        if exact:
            continue
        d = np.hypot(X - hx, Z - hz)
        near = np.nonzero((d <= HUB_FAR) & np.isin(comp, sorted(poi_comps)))[0]
        if not len(near):
            if name.startswith('rail:'):
                # 軌道拱橋端點夾在軌道與景點佔地之間的零碎空地、附近沒有景點：動物本來就不走軌道橋，不必接走廊
                terms = [t for t in terms if t['name'] != name]
                out['hubs_dropped'].append(name)
            continue
        k = int(near[np.argmin(d[near])])
        terms = [t for t in terms if t['name'] != name] + [{'comp': int(comp[k]), 'cells': {k}, 'name': name, 'hub': None, 'kind': 'hub'}]
    used = sorted({t['comp'] for t in terms})
    region_of = {c: r for r, c in enumerate(used)}
    out['regions'] = len(used)
    for p_id in list(out['pois']):
        out['pois'][p_id] = region_of[out['pois'][p_id]]
    poi_by_id = {p['id']: p for p in pois}
    tree_edges = set()
    for c in used:
        ts = [t for t in terms if t['comp'] == c]
        seed = min(ts[0]['cells'])
        tree = {seed}
        left = [t for t in ts if not (t['cells'] & tree)]
        while left:
            target = {}
            for ti, t in enumerate(left):
                for k in t['cells']:
                    target.setdefault(k, ti)
            dist = {k: 0.0 for k in tree}
            prev = {}
            heap = [(0.0, k) for k in sorted(tree)]
            heapq.heapify(heap)
            done = set()
            hit = None
            while heap:
                du, u = heapq.heappop(heap)
                if u in done:
                    continue
                done.add(u)
                if u in target:
                    hit = u
                    break
                for v, w in adj[u]:
                    dv = du + w
                    if dv < dist.get(v, 1e18):
                        dist[v] = dv
                        prev[v] = u
                        heapq.heappush(heap, (dv, v))
            if hit is None:
                # 同一連通塊內一定接得到；保險起見
                break
            v = hit
            while v in prev:
                u = prev[v]
                tree_edges.add((min(u, v), max(u, v)))
                tree.add(v)
                v = u
            tree.add(hit)
            left = [t for t in left if not (t['cells'] & tree)]
        if len(tree) == 1 and adj[seed]:
            # 只有一個終點（或終點共用同一格點）時補一條邊，動物路網才有節點可停
            v = min(adj[seed])[0]
            tree_edges.add((min(seed, v), max(seed, v)))
            tree.add(v)
        # 景點的停靠格點：樹上離景點中心最近的格點（樹只有一個格點時沒有邊，交給 build_walknet 的一般停靠點規則）
        tl = np.array(sorted(tree))
        for t in ts:
            if t['kind'] == 'poi' and len(tree) > 1:
                p = poi_by_id[t['name']]
                k = int(tl[np.argmin(np.hypot(X[tl] - p['wx'], Z[tl] - p['wz']))])
                out['pois'][t['name']] = [out['pois'][t['name']], r2(X[k]), r2(Z[k])]
        for t in ts:
            if t['kind'] == 'hub':
                k = min(t['cells'])
                out['hubs'].append([r2(X[k]), r2(Z[k]), t['name'], region_of[c]])
    # 樹的邊合併成折線：分岔點（度數不為 2）、轉折點與進出道路帶的點為折線端點；沿道路帶的折線另外標記（裝飾只需讓出較窄的 ROAD_HALF）
    tadj = {}
    for a, b in sorted(tree_edges):
        tadj.setdefault(a, []).append(b)
        tadj.setdefault(b, []).append(a)

    def dirn(a, b):
        return (int(I[b]) - int(I[a]), int(J[b]) - int(J[a]))

    def road_edge(a, b):
        return bool(on_road[a] and on_road[b])

    foot_nodes = {k for e in foot_edges for k in e}

    def is_key(k):
        nb = tadj[k]
        return k in foot_nodes or len(nb) != 2 or dirn(nb[0], k) != dirn(k, nb[1]) or road_edge(nb[0], k) != road_edge(k, nb[1])

    seen = set()
    for a in sorted(tadj):
        if not is_key(a):
            continue
        for b in sorted(tadj[a]):
            if (min(a, b), max(a, b)) in seen:
                continue
            chain = [a]
            u, v = a, b
            while True:
                seen.add((min(u, v), max(u, v)))
                if is_key(v):
                    chain.append(v)
                    break
                nxt = [w for w in tadj[v] if w != u][0]
                u, v = v, nxt
            # 河上人行小橋本身不是走廊（橋面另由 build_walknet.py 接成橋邊）
            if len(chain) == 2 and (min(chain), max(chain)) in foot_edges:
                continue
            out['lines'].append([(r2(X[k]), r2(Z[k])) for k in chain])
            out['road'].append(1 if road_edge(chain[0], chain[1]) else 0)
    # 道路拱橋：橋頭格點再接到橋端點本身（線段在島面內、離軌道與景點夠遠才接）
    inner = poly.buffer(1e-3)
    for t in terms:
        if t['kind'] != 'hub' or t['hub'] is None:
            continue
        k = min(t['cells'])
        seg = LineString([t['hub'], (X[k], Z[k])])
        if seg.length > 1e-3 and inner.contains(seg) and not seg.intersects(blockers):
            out['lines'].append([(r2(t['hub'][0]), r2(t['hub'][1])), (r2(X[k]), r2(Z[k]))])
            out['road'].append(0)
    return out


def build_corridors(scene, roads, pois, islands=None):
    """全部島的走廊：{isl: corridor_island(...) 的結果}"""
    islands = islands or island_polys(scene)
    graphs = {}
    ferry = ferry_geometry(scene, islands, pois, roads, graphs)
    hubs = island_hubs(scene, ferry)
    by_isl = {}
    for p in pois:
        by_isl.setdefault(p['isl'], []).append(p)
    out = {isl: corridor_island(isl, info, scene, roads, by_isl.get(isl, []), hubs.get(isl, []), graphs.get(isl)) for isl, info in sorted(islands.items())}
    return out, ferry
