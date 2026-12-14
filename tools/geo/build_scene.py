# -*- coding: utf-8 -*-
"""階段 1 場景前處理：讀 data/geo/*.geojson，產出前端直接使用的 data/geo/scene.json 與 scene-roads.json。

場景是「分組合併群島」（docs/GROUP-SPEC.md、docs/REGION-ISLANDS-SPEC.md）：核心 18 區依生活圈合併成 6 座浮島（data/geo/groups.json），
外圍 20 區合併成 5 座區域島（groups.json 中 kind 為 region 的組；退出的區列在 exited，維持獨立漂浮小島，輸出在 satellites）。
座標一律換成世界單位（1 單位 = 100 公尺），[x, z]，x 向東、z 向南。
處理內容：
  1. 陸地 = land-core 海岸線陸地，加上核心區越過 bbox 的部分（用 OSM 原始海岸線切出海陸）。
  2. 水域分類：內陸水域（相連者聯集成一塊）以最大內切圓直徑當寬度；寬的湖面、河口以開運算（半徑 RIVER_MAX_WIDTH / 2）分出，
     其餘窄於 RIVER_MAX_WIDTH 的是島面河道（不切開島）。
  3. 核心島：同一座島各區的（區形 ∩（陸地 ∪ 窄河））聯集，區與區之間窄於 RIVER_MAX_WIDTH 的河面空隙（愛河在鹽埕、前金之間）以閉運算補起，
     只在島的外緣內縮 1.0 單位、圓化，扣除寬水域；保留 0.3 平方公里以上的塊。島形再依區形切回各區：區塊（含河道，岩塊外框用）與
     頂面厚片（扣掉河道與湖面）。河道與湖面輸出到 water（river 標記是否為窄河），前端畫成島面凹下的水面。
  4. 拼圖拆開：每座核心島整體平移（島形不變形、不縮放），以互斥推開加向中心吸引的迭代，讓相鄰島水道約 CORE_GAP + CORE_MARGIN 單位。
  5. 外圍 20 區：5 座區域島（REGION，2026-11-02）。每座島用一組 xform，成員區真實區形以同一 scale 縮放後聯集（真實地理不相鄰的兩塊以陸橋接起），
     只在外緣柔化圓角，依成員區切回各區（頂面厚片、岩塊外框、底色、名牌、拼縫，格式同核心區）；scale 起始值讓島面積等於成員區原外圍島面積總和，
     再乘 groups.json 的 scale_mult（店家不能變小時逐步加大）。退出的區維持原本的獨立外圍小島。區域島與獨立小島用同一套擺放演算法，
     依真實方位與壓縮距離圍在本島外圈；與核心島群至少 4、彼此至少 3 單位。
  6. 道路、軌道、車站先在原始位置依所屬區的頂面裁切（同一條路的各段先接成長線），再隨島平移。島與島之間：主要道路、數字路與軌道在斷點之間架拱橋；
     島面河道上：主要道路、數字路、軌道與一般道路都架小橋（river 標記）；同一座島相鄰兩區的區界不斷開。
  3b. ISLAND_RELAX（2026-11-01）：市中心島苓雅西北岸局部放寬島緣內縮（標準島形加沿岸一圈），島位置、外圍島與島間距仍用標準島形計算，其他島座標不變。細節見 docs/PLACEMENT-SPEC.md 第 8e 條。
  6b. ROAD_PULL（2026-11-01）：列在 ROAD_PULL 的道路（同盟二路），沒落在頂面但離頂面不超過上限的取樣點拉回頂面邊緣，道路沿島緣連續畫出；ROAD_SPLIT 列出的路所在的組依路名切開輸出。細節見 docs/PLACEMENT-SPEC.md 第 8d 條。
  島的編號 isl：核心島 0 至 5、區域島 6 至 10（皆在 islands，順序同 groups.json），獨立外圍小島接續（satellites 順序）；區、道路、軌道、車站、水域、橋都標上所屬島，
  前端依此讓它們跟著浮島一起上下浮動。每座島的轉換參數寫進 xform（同一座核心島的各區共用）：世界座標 = (原始座標 − origin) × scale + offset。
  另輸出 districts（核心各區的頂面厚片、岩塊外框、底色、名牌位置）與 seams（同一座島相鄰兩區的拼縫線）。
區英文名：一律取 city.config.json 的 names_en.districts（市政府通用拼音，單一來源），寫成「Fongshan District」；不用 OSM 的 name:en（漢語拼音）。
用法：.venv/Scripts/python -X utf8 tools/geo/build_scene.py
      .venv/Scripts/python -X utf8 tools/geo/build_scene.py --names-only   只把既有 scene.json 的區英文名換成通用拼音，其餘欄位原樣不動（不重算幾何）
"""
import json
import math
import os
import re
import sys
import time

import numpy as np
import shapely

from shapely import affinity
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon, box, shape
from shapely.ops import linemerge, nearest_points, polygonize, polylabel, unary_union

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city as C  # noqa: E402

ROOT = C.ROOT
GEO = C.GEO

UNIT = 100.0  # 公尺 / 世界單位
LAT0, LNG0 = C.LAT0, C.LNG0
COS0 = C.COS0

# 島
ISLAND_INSETS = [1.0, 0.6, 0.4]  # 單位：預設內縮 100 公尺讓邊緣圓潤；細長區依序退到較小值
# 局部放寬島緣內縮（2026-11-01，docs/PLACEMENT-SPEC.md 第 8e 條）：島名 → (中心 x, 中心 z, 內圈半徑, 外圈半徑, 內圈內縮量, 分段數)，座標為原始位置（未平移）。
# 苓雅區西北岸（苓雅一路與海岸之間，街廓 17）被標準內縮 1.0 削成寬 0.6 的細條（面積 4.03），7 家店放不下。這一帶的島形改為標準島形加上沿岸多出的一圈（真實陸地內縮 0.2），街廓 17 變成 6.4；
# 島的位置、外圍島位置、島間距的計算仍用標準島形，其他島與外圍島的座標與 HEAD 完全相同。
ISLAND_RELAX = {'市中心島': (-2.5, 15.0, 4.5, 8.5, 0.2, 4)}
ISLAND_MIN_AREA = 30.0    # 平方單位（0.3 平方公里）
ISLAND_ROUND = 0.6        # 開運算半徑：把切角與細長尖端捏圓
ISLAND_SIMPLIFY = 0.08
TOP_INSET = 0.16          # 島頂面內縮（擠出圓角 0.14 再留一點），道路裁在這個範圍內
# 內陸水域
WATER_MIN_AREA = 0.5
WATER_SIMPLIFY = 0.03
WATER_SKIP_KIND = {'sea', 'harbour'}
# 島面河道：最大內切圓直徑窄於 RIVER_MAX_WIDTH（單位）的水域不切開島，做成島頂面上凹下的河槽
RIVER_MAX_WIDTH = 3.5
RIVER_MIN_AREA = 0.2
RIVER_BRIDGE_MAX = 3.0     # 一般道路跨島面河道時架小橋的最大跨距
RIVER_SLIVER = 0.8        # 河道與島緣之間不到這麼大的岸邊碎塊併入河道（當水面），厚片不留零碎小塊
# 行政區
REMOTE_UNITS = 1500.0     # 距原點超過 150 公里的部分（東沙、南沙）不列入
NEIGHBOR_GAP = 6.0        # 外推後的島相距小於此值視為相鄰（著色用）
CORE_GAP = 3.8            # 核心島兩兩之間的最小水道（約 400 公尺）；迭代時多留 CORE_MARGIN
CORE_MARGIN = 0.2
CORE_ATTRACT = 0.25       # 每輪把島往核心中心吸的步長（不破壞最小水道才接受）
CORE_ITER = 250
PALETTE_SIZE = 6
# 外圍浮島
SAT_AREA_MIN = 260.0      # 平方單位；依真實面積開根號等比落在此範圍（全景時島身約 30 px 以上）
SAT_AREA_MAX = 420.0
SAT_GAP_CORE = 4.0        # 外圍島與核心島群（凸包）之間的最小水道（以實際多邊形距離檢查）
SAT_GAP_SAT = 3.0         # 外圍島彼此之間的最小水道
SAT_K = 0.3               # 壓縮距離 = SAT_K * sqrt(真實距離)
SAT_PUSH_ITER = 300
MOUNTAIN = {'茂林區', '桃源區', '那瑪夏區', '六龜區', '甲仙區'}
# 區域島（2026-11-02，docs/REGION-ISLANDS-SPEC.md）
REGION_JOIN = 0.15        # 成員區形之間相距不到 2 倍此值視為相連（OSM 區界的細縫），超過的才是需要陸橋的分離塊
REGION_BRIDGE_W = 3.2     # 陸橋寬度（世界單位，規格至少 3）
REGION_BRIDGE_EXT = 0.4   # 陸橋兩端各伸進區形的長度
REGION_SOFT_REQ = 10.4    # 柔化半徑的基準等效半徑：現行外圍島面積 260 至 420 的等效半徑為 9.1 至 11.6，取中間值，柔化量與現行外圍島相同
REGION_PIECE_MIN = 0.5    # 各區頂面碎塊低於此面積（平方單位）併入鄰區
REGION_SCALE_CAP = 2.0    # scale_mult 的上限（規格第四節：起始值的 2.0 倍）
# 道路與橋
NUM_PREFIX = C.CFG.get('theme_roads', {}).get('prefixes', []) if C.feature('theme_roads') else []
NUM_RE = re.compile(r'^(%s)' % '|'.join(NUM_PREFIX)) if NUM_PREFIX else re.compile(r'(?!)')  # 無字首時永不匹配
ROAD_SECTION = re.compile(r'[一二三四五六七八九十]+路$')  # 路名的段序（中正三路 → 中正路）
BRIDGE_CLASSES = {'motorway', 'trunk', 'primary'}
BRIDGE_MAX_LEN = 7.0      # 原始位置上超過此長度的空隙不是水道（例如出海段），不架橋
DENSIFY = 0.05            # 沿線取樣間距：依取樣點所在的島把路線分段
RIM_JOIN = 0.6            # 同一座島上、短於此長度的空隙（擦過島緣）直接接起來
RAIL_DUP = 1.0            # 同一條線的上下行路線相距小於此值視為重複，只畫一條
BRIDGE_MERGE = 0.2        # 20 公尺內的橋合併為一座
BRIDGE_PAIR = 0.6         # 雙向分隔道路的兩條同名平行線，60 公尺內合併
BRIDGE_OVERLAP = 0.35     # 橋頭伸進島面的長度
# 沿岸道路拉回島面（2026-11-01，docs/PLACEMENT-SPEC.md 第 8d 條）：路名 → 取樣點離島頂面不超過這個距離（世界單位）時，把它拉回頂面邊緣，
# 讓畫出的道路沿著島緣繼續畫下去，不在被島緣內縮切掉的地方斷開（島緣內縮 1.0，同盟二路沿愛河上游，真實位置離頂面最遠約 0.8）。順序不變，路只是往島內靠。
ROAD_PULL = {'同盟二路': 0.8}
PULL_INSET = 0.12         # 拉回的位置離頂面邊緣的內縮量（路面不超出頂面）
SPLIT_MIN = 0.15         # 一般道路依路名切開時，短於此長度的名稱段併入前一段
# 同一組（去掉段序的路名，如「自強路」）連成一條線時，依路名切開輸出的路名（2026-11-01）：只有這些路所在的組切，其他組維持原本以中點取名的做法，不動別區
ROAD_SPLIT = {'同盟二路'}
PULL_MIN = 1.0           # 拉回後，短於此長度的零碎段（路在島緣擦過的一小截）不輸出
PULL_DUP = 0.3           # 拉回後，雙向分隔道路的兩條線（或零碎短段）整條落在較長的同名線 0.3 以內者不重複輸出
PULL_JUMP = 0.6           # 拉回後相鄰取樣點相距超過這個值（最近點跳到另一段島緣），視為斷點


def relax_island(base, std, wide_water, cfg):
    """局部放寬島緣內縮（ISLAND_RELAX）：以 (cx, cz) 為中心，半徑 r_in 內只內縮 inset_in，r_in 到 r_out 之間內縮量分段回到標準值，
    取與標準島形的聯集（標準島形的頂點原樣保留，只多出沿岸的一圈）。回傳 (放寬後的島形, 多出的部分)"""
    cx, cz, r_in, r_out, inset_in, steps = cfg
    ctr = Point(cx, cz)
    parts = [std]
    for j in range(steps):
        inset = inset_in + (ISLAND_INSETS[0] - inset_in) * j / steps
        rad = r_in + (r_out - r_in) * j / steps
        land = round_off(clean(base.buffer(-inset, join_style='round'), 1.0), max(0.05, min(ISLAND_ROUND, inset)))
        parts.append(land.intersection(ctr.buffer(rad)))
    ext = round_off(unary_union(parts), 0.5).difference(wide_water)
    extra = clean(ext.difference(std), 0.01).simplify(ISLAND_SIMPLIFY, preserve_topology=True)
    # 多出的一圈沿標準島形的邊接上，加 1e-4 的重疊讓聯集不留縫
    return clean(unary_union([std, extra.buffer(1e-4, join_style='mitre')]), ISLAND_MIN_AREA), extra


def district_en_table():
    """讀 city.config.json 的 names_en.districts（區名 → 通用拼音短名），不另存第二份對照。"""
    table = dict(C.CFG.get('names_en', {}).get('districts', {}))
    want = len(C.CFG['admin']['districts'])
    if len(table) != want:
        raise SystemExit('city.config.json names_en.districts 應有 %d 區，讀到 %d' % (want, len(table)))
    return table


def district_en(table, name):
    if name not in table:
        raise SystemExit('names_en.districts 缺區名：%s' % name)
    return table[name] + C.CFG['admin'].get('district_suffix_en', ' District')


def rename_only():
    """只換 scene.json 內 districts、satellites 的 en，其餘位元組內容不變（同樣的緊湊 JSON 輸出）。"""
    path = os.path.join(GEO, 'scene.json')
    with open(path, encoding='utf-8') as f:
        scene = json.load(f)
    table = district_en_table()
    n = 0
    for key in ('districts', 'satellites'):
        for d in scene[key]:
            new = district_en(table, d['name'])
            if d['en'] != new:
                d['en'] = new
                n += 1
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(scene, f, ensure_ascii=False, separators=(',', ':'))
    print('scene.json 區英文名已更新 %d 筆' % n)
    return 0


def load(name):
    with open(os.path.join(GEO, name), encoding='utf-8') as f:
        return json.load(f)


def to_world(geom):
    return affinity.scale(geom, xfact=1 / UNIT, yfact=1 / UNIT, origin=(0, 0))


def shp(feature):
    return to_world(shape(feature['geometry']))


def polys(g):
    if g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    if isinstance(g, MultiPolygon):
        return list(g.geoms)
    return [p for p in getattr(g, 'geoms', []) if isinstance(p, Polygon)]


def lines(g):
    if g.is_empty:
        return []
    if isinstance(g, LineString):
        return [g]
    if isinstance(g, MultiLineString):
        return list(g.geoms)
    out = []
    for p in getattr(g, 'geoms', []):
        out.extend(lines(p))
    return out


def r2(v):
    return round(v, 2)


def ring_out(coords):
    pts = [[r2(x), r2(y)] for x, y in coords]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    return pts


def poly_out(p):
    return [ring_out(p.exterior.coords)] + [ring_out(h.coords) for h in p.interiors]


def line_out(l):
    return [[r2(x), r2(y)] for x, y in l.coords]


def clean(g, min_area):
    return unary_union([p for p in polys(g.buffer(0)) if p.area >= min_area])


def round_off(g, r):
    return g.buffer(-r, join_style='round').buffer(r, join_style='round')


def raw_coastlines(extend=40.0):
    """OSM 原始海岸線（比 land-core 稍超出 bbox），合併後兩端沿切線延長，用來切開 bbox 外的海陸。"""
    with open(os.path.join(C.RAW, 'coastline.json'), encoding='utf-8') as f:
        raw = json.load(f)
    segs = []
    for e in raw['elements']:
        g = e.get('geometry')
        if g and len(g) > 1:
            segs.append(LineString([((p['lon'] - LNG0) * COS0 * 111320 / UNIT, -(p['lat'] - LAT0) * 110574 / UNIT) for p in g]))
    out = []
    for l in lines(linemerge(segs)):
        c = list(l.coords)
        if c[0] == c[-1]:
            out.append(l)
            continue

        def ext(a, b):
            dx, dz = a[0] - b[0], a[1] - b[1]
            d = math.hypot(dx, dz) or 1
            return (a[0] + dx / d * extend, a[1] + dz / d * extend)
        out.append(LineString([ext(c[0], c[1])] + c + [ext(c[-1], c[-2])]))
    return unary_union(out)


def ray_exit(geom, c, ang, reach=2000.0):
    """從 c 沿方位角 ang 出發，回傳與 geom 最後一次相交的距離。"""
    end = (c[0] + math.cos(ang) * reach, c[1] + math.sin(ang) * reach)
    hit = LineString([c, end]).intersection(geom)
    best = 0.0
    for l in lines(hit):
        for x, y in l.coords:
            best = max(best, math.hypot(x - c[0], y - c[1]))
    return best


def label_point(g):
    big = max(polys(g), key=lambda q: q.area)
    p = polylabel(big, tolerance=0.2)
    return [r2(p.x), r2(p.y)]


def island_label(g, south=False, centroid=False):
    """核心島的島名牌位置：最大一塊的 polylabel；south 時只取最大一塊的南半部（z 大於外接框中線）；
    centroid 時取最大一塊的面積重心（落在島外則取島內最近點），用於南北狹長、polylabel 偏向一端的島"""
    if centroid:
        big = max(polys(g), key=lambda q: q.area)
        c = big.centroid
        if not big.contains(c):
            c = nearest_points(big.buffer(-1.0) if not big.buffer(-1.0).is_empty else big, c)[0]
        return [r2(c.x), r2(c.y)]
    if not south:
        return label_point(g)
    big = max(polys(g), key=lambda q: q.area)
    x0, z0, x1, z1 = big.bounds
    half = max(polys(big.intersection(box(x0, (z0 + z1) / 2, x1, z1))), key=lambda q: q.area)
    p = polylabel(half, tolerance=0.2)
    return [r2(p.x), r2(p.y)]


def region_geometry(members, s, c):
    """區域島（REGION）在比例 s 的島形：成員區真實區形縮放（local = (raw - c) * s，c 為成員區聯集的面積重心）後聯集，
    真實地理不相連的塊（高屏溪島的大樹與林園，中間隔著大寮）以最近點之間的線段向兩側外擴成陸橋，再柔化外緣（閉運算、開運算、簡化，參數比照現行外圍島）。
    回傳 (島形, 各區縮放後的區形, 陸橋多邊形清單)；島形是單一多邊形（無洞）。"""
    mat = [s, 0, 0, s, -c[0] * s, -c[1] * s]
    shapes = [affinity.affine_transform(d['geom'], mat) for d in members]
    u = unary_union(shapes)
    comps = [unary_union([q for q in polys(u) if q.distance(cp) < 1e-9]) for cp in polys(u.buffer(REGION_JOIN, join_style='round'))]
    bridges = []
    while len(comps) > 1:
        best = min(((comps[i].distance(comps[j]), i, j) for i in range(len(comps)) for j in range(i + 1, len(comps))))
        _, i, j = best
        p, q = nearest_points(comps[i], comps[j])
        dx, dz = q.x - p.x, q.y - p.y
        n = math.hypot(dx, dz) or 1.0
        a = (p.x - dx / n * REGION_BRIDGE_EXT, p.y - dz / n * REGION_BRIDGE_EXT)
        b = (q.x + dx / n * REGION_BRIDGE_EXT, q.y + dz / n * REGION_BRIDGE_EXT)
        bridges.append(LineString([a, b]).buffer(REGION_BRIDGE_W / 2, cap_style='flat'))
        comps[i] = unary_union([comps[i], comps[j], bridges[-1]])
        del comps[j]
    r = REGION_SOFT_REQ
    soft = unary_union(shapes + bridges)
    soft = soft.buffer(r * 0.22, join_style='round').buffer(-r * 0.22, join_style='round')
    soft = round_off(soft, r * 0.1)
    soft = Polygon(max(polys(soft), key=lambda q: q.area).exterior).simplify(0.06, preserve_topology=True)
    return soft, shapes, bridges


def region_scale(members, c, target):
    """二分搜尋 scale，讓柔化後的島面積等於 target（成員區現行外圍島面積總和）"""
    lo, hi = 0.01, 1.0
    for _ in range(40):
        mid = (lo + hi) / 2
        if region_geometry(members, mid, c)[0].area < target:
            lo = mid
        else:
            hi = mid
        if hi - lo < 1e-7:
            break
    return (lo + hi) / 2


def island_shape(raw, min_area):
    """群島模式：一塊真實島嶼的島形（沿用核心島的內縮 ISLAND_INSETS、圓化 ISLAND_ROUND、簡化 ISLAND_SIMPLIFY）。
    細小的島（亮島、大坵）內縮後會消失，依序退到較小的內縮量；全部消失時退回只簡化的原形。回傳 (島形, 實際內縮量)。"""
    for inset in ISLAND_INSETS:
        g = round_off(clean(raw.buffer(-inset, join_style='round'), 1.0), min(ISLAND_ROUND, inset))
        g = clean(g, min_area).simplify(ISLAND_SIMPLIFY, preserve_topology=True)
        g = clean(g, min_area)
        if not g.is_empty:
            return g, inset
    return clean(raw.simplify(ISLAND_SIMPLIFY, preserve_topology=True), 1e-6), 0.0


def bearing_deg(c, a):
    """從 a 到 c 的方位角（度，北為 0，順時針）；世界座標 x 東、z 南。"""
    return (math.degrees(math.atan2(c[0] - a[0], -(c[1] - a[1]))) + 360) % 360


def main_archipelago():
    """群島城市（layout.mode == "archipelago"）：一鄉一座浮島，鄉內每塊真實島嶼一個區。每塊只平移（海面壓縮，archipelago.compress），不縮放、不旋轉。
    輸出格式同核心城市的 scene.json、scene-roads.json；seams、water、bridges、rail、stations、satellites 為空陣列。"""
    import archipelago as A
    t0 = time.time()
    lay = C.CFG['layout']
    meta = load('meta.json')
    groups_def = load('groups.json')
    if groups_def.get('mode') != 'archipelago':
        raise SystemExit('groups.json 的 mode 不是 archipelago')
    townships = [{'name': f['properties']['name'], 'geom': shp(f).buffer(0)} for f in load('districts.geojson')['features']]
    land = [q for f in load('land-core.geojson')['features'] for q in polys(shp(f).buffer(0))]

    def seed_xy(lng, lat):
        return ((lng - LNG0) * COS0 * 111320 / UNIT, -(lat - LAT0) * 110574 / UNIT)

    raw = A.pieces_from_groups(land, townships, groups_def, seed_xy)
    min_area = float(lay.get('min_piece_km2', 0.3)) * 100.0 * 0.5
    pcs = []
    for r in raw:
        g, inset = island_shape(r['poly'], min_area)
        pcs.append({'name': r['name'], 'en': r['en'], 'township': r['township'], 'raw': r['poly'], 'shape0': g, 'inset': inset, 'poly': g,
                    'center': (r['poly'].centroid.x, r['poly'].centroid.y)})
    # 選用：layout.piece_scale {塊名: 倍率}，單塊以真實形心為中心等比放大（1.0 至 2.0）；未設的塊與整個鍵缺省時輸出與舊版逐位元組相同
    ps = lay.get('piece_scale') or {}
    names = {p['name'] for p in pcs}
    for k, v in ps.items():
        if k not in names:
            raise SystemExit('layout.piece_scale 的塊名不存在：%s' % k)
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not (1.0 <= float(v) <= 2.0):
            raise SystemExit('layout.piece_scale[%s] 必須介於 1.0 至 2.0：%r' % (k, v))
    for p in pcs:
        p['scale'] = float(ps.get(p['name'], 1.0))
        p['origin'] = (p['raw'].centroid.x, p['raw'].centroid.y)
        p['shape_u'] = p['shape0']  # 未放大的形狀（道路裁切用）
        p['tops0'] = p['shape0'].buffer(-TOP_INSET, join_style='round')
        if p['scale'] != 1.0:
            p['shape0'] = affinity.scale(p['shape0'], p['scale'], p['scale'], origin=p['origin'])
            p['poly'] = p['shape0']
    offs = A.compress(pcs, lay['anchor'], float(lay['sea_gap']), float(lay['min_ratio']))
    for p in pcs:
        p['offset'] = offs[p['name']]
        p['shape'] = affinity.translate(p['shape0'], *p['offset'])
    gen = {g['name']: g.get('en', '') for g in groups_def['groups']}
    by_piece = {p['name']: p for p in pcs}
    for gi, g in enumerate(groups_def['groups']):
        for m in g['members']:
            by_piece[m]['isl'] = gi

    # 著色：兩塊相距小於 NEIGHBOR_GAP 視為相鄰，固定順序 6 色圖著色（同核心島）
    nb = [set() for _ in pcs]
    for i in range(len(pcs)):
        for j in range(i + 1, len(pcs)):
            if pcs[i]['shape'].distance(pcs[j]['shape']) < NEIGHBOR_GAP:
                nb[i].add(j)
                nb[j].add(i)
    for i, p in enumerate(pcs):
        used = {pcs[j]['color'] for j in nb[i] if 'color' in pcs[j]}
        p['color'] = next(((i + k) % PALETTE_SIZE for k in range(PALETTE_SIZE) if (i + k) % PALETTE_SIZE not in used), i % PALETTE_SIZE)

    poi = {}
    seed_path = os.path.join(C.POI, 'seed.json')
    if os.path.exists(seed_path):
        with open(seed_path, encoding='utf-8') as f:
            for item in json.load(f):
                poi[item.get('district')] = poi.get(item.get('district'), 0) + 1
    area_km2 = {x['name']: x.get('area_km2') for x in groups_def['pieces']}

    def xf(p):
        # apply_xform：世界 = (真實 - origin) * scale + offset；放大塊以真實形心為 origin，offset = 形心 + 壓縮平移
        off = p['offset']
        if p['scale'] == 1.0:
            return {'origin': [0, 0], 'scale': 1, 'offset': [round(off[0], 6), round(off[1], 6)]}
        o = p['origin']
        return {'origin': [round(o[0], 6), round(o[1], 6)], 'scale': p['scale'], 'offset': [round(o[0] + off[0], 6), round(o[1] + off[1], 6)]}

    islands_out, districts_out = [], []
    for gi, g in enumerate(groups_def['groups']):
        ms = [by_piece[m] for m in g['members']]
        gg = unary_union([p['shape'] for p in ms])
        islands_out.append({'name': g['name'], 'en': gen[g['name']], 'isl': gi, 'districts': list(g['members']), 'color': ms[0]['color'],
                            'poi': poi.get(g['name'], 0) + sum(poi.get(p['name'], 0) for p in ms), 'xform': xf(ms[0]),
                            'polys': [poly_out(q) for q in polys(gg)], 'label': island_label(gg)})
        for p in ms:
            rocks = [q for q in polys(p['shape']) if q.area >= 0.5]
            districts_out.append({'name': p['name'], 'en': p['en'], 'area_km2': area_km2.get(p['name']), 'color': p['color'], 'poi': poi.get(p['name'], 0),
                                  'isl': gi, 'island': g['name'], 'xform': xf(p),
                                  'polys': [poly_out(q) for q in polys(p['shape'])], 'label': label_point(p['shape']),
                                  'rock': [ring_out(q.exterior.coords) for q in rocks],
                                  'anchors': [[r2(a.x), r2(a.y)] for a in (polylabel(q, tolerance=0.2) for q in rocks)]})

    # 道路：原始位置依所屬塊的頂面裁切，再隨該塊平移；不架橋
    roads = []
    for f in load('roads-core.geojson')['features']:
        pr = f['properties']
        for line in lines(shp(f)):
            for p in pcs:
                if not line.intersects(p['tops0']):
                    continue
                for seg in lines(line.intersection(p['tops0'])):
                    if seg.length < 0.15:
                        continue
                    sc, o = p['scale'], p['origin']
                    if sc == 1.0:
                        coords = [[r2(x + p['offset'][0]), r2(z + p['offset'][1])] for x, z in seg.simplify(0.02).coords]
                    else:
                        coords = [[r2((x - o[0]) * sc + o[0] + p['offset'][0]), r2((z - o[1]) * sc + o[1] + p['offset'][1])] for x, z in seg.simplify(0.02).coords]
                    roads.append({'name': pr.get('name', ''), 'highway': pr.get('highway', ''), 'ref': pr.get('ref', ''), 'num': None,
                                  'isl': p['isl'], 'district': p['name'], 'coords': coords})

    allu = unary_union([p['shape'] for p in pcs])
    minx, minz, maxx, maxz = allu.bounds
    center = ((minx + maxx) / 2, (minz + maxz) / 2)
    scene = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'osm_generated_at': meta.get('generated_at'),
        'license': meta.get('license'),
        'unit_m': UNIT,
        'core': {'center': [r2(center[0]), r2(center[1])], 'bounds': [r2(minx), r2(minz), r2(maxx), r2(maxz)],
                 'bbox': [r2(minx), r2(minz), r2(maxx), r2(maxz)], 'center0': [r2(center[0]), r2(center[1])]},
        'islands': islands_out,
        'districts': districts_out,
        'seams': [],
        'water': [],
        'satellites': [],
        'bridges': [],
        'rail': [],
        'stations': [],
        'palette_size': PALETTE_SIZE,
    }
    out1 = os.path.join(GEO, 'scene.json')
    out2 = os.path.join(GEO, 'scene-roads.json')
    with open(out1, 'w', encoding='utf-8') as f:
        json.dump(scene, f, ensure_ascii=False, separators=(',', ':'))
    with open(out2, 'w', encoding='utf-8') as f:
        json.dump({'generated_at': scene['generated_at'], 'license': scene['license'], 'unit_m': UNIT, 'roads': roads},
                  f, ensure_ascii=False, separators=(',', ':'))

    anchor = next(p for p in pcs if p['township'] == lay['anchor'])
    ac = anchor['center']
    rb = unary_union([p['shape_u'] for p in pcs]).bounds
    real_area = (rb[2] - rb[0]) * (rb[3] - rb[1])
    new_area = (maxx - minx) * (maxz - minz)
    print('scene.json %d bytes, scene-roads.json %d bytes, %.1fs' % (os.path.getsize(out1), os.path.getsize(out2), time.time() - t0))
    print('archipelago: 島 %d、區 %d、道路段 %d，錨點 %s（%s）' % (len(islands_out), len(districts_out), len(roads), lay['anchor'], anchor['name']))
    print('%-6s %-6s %10s %10s %7s %8s  偏移 (dx, dz)' % ('塊', '鄉', '真實距離', '壓縮距離', '比例', '方位差'))
    for p in pcs:
        c0 = p['center']
        c1 = (c0[0] + p['offset'][0], c0[1] + p['offset'][1])
        d0 = math.hypot(c0[0] - ac[0], c0[1] - ac[1])
        d1 = math.hypot(c1[0] - ac[0], c1[1] - ac[1])
        dang = abs(((bearing_deg(c1, ac) - bearing_deg(c0, ac) + 180) % 360) - 180) if d0 > 0 else 0.0
        print('%-6s %-6s %8.1f km %8.1f km %7.3f %7.3f度  (%.2f, %.2f) 內縮 %.1f' % (
            p['name'], p['township'], d0 / 10, d1 / 10, d1 / d0 if d0 else 1.0, dang, p['offset'][0], p['offset'][1], p['inset']))
    print('外接框面積：真實 %.0f，壓縮後 %.0f，比值 %.4f' % (real_area, new_area, new_area / real_area))
    return 0


def main():
    if C.CFG.get('layout', {}).get('mode') == 'archipelago':
        return main_archipelago()
    if '--names-only' in sys.argv:
        return rename_only()
    t0 = time.time()
    en_table = district_en_table()
    meta = load('meta.json')
    bb = meta['bbox_core']
    bx0 = (bb['west'] - LNG0) * COS0 * 111320 / UNIT
    bx1 = (bb['east'] - LNG0) * COS0 * 111320 / UNIT
    bz0 = -(bb['north'] - LAT0) * 110574 / UNIT
    bz1 = -(bb['south'] - LAT0) * 110574 / UNIT
    core_box = box(bx0, bz0, bx1, bz1)

    # ── 行政區 ──
    dists = []
    for f in load('districts.geojson')['features']:
        p = f['properties']
        g = shp(f).buffer(0)
        parts = [q for q in polys(g) if math.hypot(q.centroid.x, q.centroid.y) < REMOTE_UNITS]
        g = unary_union(parts)
        c = g.centroid
        dists.append({'name': p['name'], 'en': district_en(en_table, p['name']), 'area_km2': p.get('area_km2'),
                      'geom': g, 'centroid': (c.x, c.y), 'satellite': not core_box.contains(c),
                      'dropped_parts': len(polys(shp(f).buffer(0))) - len(parts)})
    core = [d for d in dists if not d['satellite']]
    sats = [d for d in dists if d['satellite']]
    core_union = unary_union([d['geom'] for d in core])

    # ── 陸地：land-core 只到 bbox，核心區越過 bbox 的部分用原始海岸線切開，與 bbox 內陸地共用邊的塊才算陸地 ──
    coast_land = unary_union([shp(f) for f in load('land-core.geojson')['features']])
    overflow = core_union.difference(core_box)
    cut = unary_union([overflow.boundary, raw_coastlines().intersection(overflow.buffer(1.0))])
    pieces = [q for q in polygonize(cut)
              if overflow.buffer(0.01).contains(q.representative_point()) and q.area >= 0.3
              and q.buffer(0.15).intersection(coast_land).area > 0.05]
    land = clean(unary_union([coast_land] + pieces), 0.3)

    # ── 內陸水域：不先裁到陸地（愛河、前鎮河下游在海岸線以外，裁掉後河兩岸會分成兩塊陸地），只裁到核心區範圍 ──
    water_geoms = []
    for f in load('water-core.geojson')['features']:
        p = f['properties']
        if p.get('kind') in WATER_SKIP_KIND:
            continue
        g = clean(shp(f).buffer(0).intersection(core_union).simplify(WATER_SIMPLIFY, preserve_topology=True), WATER_MIN_AREA)
        if not g.is_empty:
            water_geoms.append((p, g))
    water_all = unary_union([g for _, g in water_geoms])

    # ── 水域分類：每塊水域（相連的水域聯集成一塊）以最大內切圓直徑當寬度；窄於 RIVER_MAX_WIDTH 的是島面河道（不切開島，
    # 島頂面凹下成河槽），其餘是寬水域（照舊從島形挖掉）。名稱取重疊面積最大、有名稱的原始水域 ──
    # 一塊水域同時有寬的湖面（或河口）與窄的河段時（後勁溪），以開運算（半徑 RIVER_MAX_WIDTH / 2）分出寬的部分，其餘窄段仍當河道
    water_parts = []
    half = RIVER_MAX_WIDTH / 2
    for q0 in polys(water_all):
        opened = q0.buffer(-half, join_style='round').buffer(half, join_style='round').intersection(q0)
        split = [(q, False) for q in polys(clean(opened, WATER_MIN_AREA))]
        rest = q0.difference(unary_union([q for q, _ in split]).buffer(0.05)) if split else q0
        split += [(q, True) for q in polys(clean(rest, RIVER_MIN_AREA))]
        for q, _ in split:
            width = 2 * q.boundary.distance(polylabel(q, tolerance=0.02))
            named = sorted(((g.intersection(q).area, p.get('name', ''), p.get('kind', '')) for p, g in water_geoms if g.intersects(q)), reverse=True)
            name = next((n for _, n, _ in named if n), '')
            kind = named[0][2] if named else ''
            water_parts.append({'geom': q, 'width': width, 'name': name, 'kind': kind, 'river': width < RIVER_MAX_WIDTH})
    wide_water = unary_union([w['geom'] for w in water_parts if not w['river']])
    narrow_water = unary_union([w['geom'] for w in water_parts if w['river']])

    # ── 核心島：依 data/geo/groups.json 把同一生活圈的區（區形 ∩ 陸地）聯集成一座島，只在島的外緣內縮與圓化，
    # 組內區界不切水道；寬水域從島形挖掉，窄河留在島形內（另外輸出成河道）。島形再依區形切回各區（各區保留底色與名牌），
    # 同一座島的各區共用平移量（xform）、浮動與 isl 編號 ──
    by_name = {d['name']: d for d in core}
    groups = []
    link_water = []
    groups_def = load('groups.json')
    for gi, gdef in enumerate([g for g in groups_def['groups'] if g.get('kind') != 'region']):
        members = [by_name[n] for n in gdef['members'] if n in by_name]
        # 陸地加上窄河：河兩岸連成同一塊陸地，河道之後再挖成島面上的河槽
        base = unary_union([d['geom'].intersection(unary_union([land, narrow_water])) for d in members])
        # 區與區之間的窄河（愛河在鹽埕、前金之間的河面不在任何一區的區形內）：閉運算補起寬度不到 RIVER_MAX_WIDTH、且兩岸分屬不同區
        # （或連接兩塊不同陸地）的空隙，補起的部分也當作河道；同一區自己的港池、凹口不補
        comps = polys(base)
        own = [d['geom'].intersection(base) for d in members]
        links = []
        if len(members) > 1:
            r = RIVER_MAX_WIDTH / 2
            # 不裁到區形（OSM 區界在愛河段留有空隙，河面不屬於任何一區），只裁到陸地與內陸水域，港邊的海面不補
            closed = base.buffer(r, join_style='round').buffer(-r, join_style='round').intersection(unary_union([land, water_all]))
            for q in polys(closed.difference(base).buffer(0)):
                if q.area < RIVER_MIN_AREA:
                    continue
                if sum(1 for o in own if o.distance(q) < 0.05) >= 2 or sum(1 for c in comps if c.distance(q) < 0.05) >= 2:
                    links.append(q)
        if links:
            base = unary_union([base] + links)
            link_water.extend(links)
        # 細長的島（旗津）內縮 1.0 會整塊消失，依序退到較小的內縮量
        for inset in ISLAND_INSETS:
            g = round_off(clean(base.buffer(-inset, join_style='round'), 1.0), min(ISLAND_ROUND, inset))
            g = clean(g.difference(wide_water), ISLAND_MIN_AREA).simplify(ISLAND_SIMPLIFY, preserve_topology=True)
            g = clean(g, ISLAND_MIN_AREA)
            if not g.is_empty:
                break
        river = clean(unary_union([narrow_water] + links).intersection(g), RIVER_MIN_AREA)
        taken = Polygon()
        pieces_of = []
        for d in members:
            pc = g.intersection(d['geom']).difference(taken)
            pc = unary_union([q for q in polys(pc) if q.area >= 0.5])
            taken = taken.union(pc)
            pieces_of.append(pc)
        # 區形簡化造成的細縫與零碎塊：歸給共用邊界最長的區
        for q in polys(g.difference(taken).buffer(0)):
            if q.area < 1e-4:
                continue
            k = max(range(len(members)), key=lambda m: q.buffer(0.05).intersection(pieces_of[m]).area)
            pieces_of[k] = unary_union([pieces_of[k], q])
        for d, pc in zip(members, pieces_of):
            d['full0'] = clean(pc.buffer(0), 0.5)
            # 頂面厚片：區塊扣掉河道；太碎的岸邊小塊（不到 RIVER_SLIVER）併入河道一起當水面
            d['slab0'] = clean(d['full0'].difference(river), RIVER_SLIVER)
            d['inset'] = inset
            d['gid'] = gi
        g_std = g
        if gdef['name'] in ISLAND_RELAX:
            g, _extra = relax_island(base, g_std, wide_water, ISLAND_RELAX[gdef['name']])
            river = clean(unary_union([narrow_water] + links).intersection(g), RIVER_MIN_AREA)
            taken = Polygon()
            pieces_of = []
            for d in members:
                pc = g.intersection(d['geom']).difference(taken)
                pc = unary_union([q for q in polys(pc) if q.area >= 0.5])
                taken = taken.union(pc)
                pieces_of.append(pc)
            for q in polys(g.difference(taken).buffer(0)):
                if q.area < 1e-4:
                    continue
                k = max(range(len(members)), key=lambda m: q.buffer(0.05).intersection(pieces_of[m]).area)
                pieces_of[k] = unary_union([pieces_of[k], q])
            for d, pc in zip(members, pieces_of):
                d['full0'] = clean(pc.buffer(0), 0.5)
                d['slab0'] = clean(d['full0'].difference(river), RIVER_SLIVER)
        groups.append({'name': gdef['name'], 'en': gdef.get('en', ''), 'members': members, 'island0': g, 'island0_std': g_std, 'river0': river, 'label_south': bool(gdef.get('label_south')), 'label_centroid': bool(gdef.get('label_centroid'))})
    core = [d for d in core if 'gid' in d and not d['full0'].is_empty]
    for G in groups:
        G['members'] = [d for d in G['members'] if d in core]
        # 河道：島形扣掉各區頂面厚片（含併入的岸邊碎塊）
        G['river0'] = clean(G['island0'].difference(unary_union([d['slab0'] for d in G['members']])), 0.05)
    # 外推前的原始位置：道路、軌道、車站、水域都先在這裡依所屬區裁切與歸屬，再隨島平移。
    # 頂面只在島的外緣與河岸內縮，區與區相接處不內縮，道路與軌道跨區界時連續
    for G in groups:
        G['tops0'] = G['island0'].buffer(-TOP_INSET, join_style='round').difference(G['river0'].buffer(TOP_INSET))
        G['river_prep'] = G['river0'].buffer(0.02)
        shapely.prepare(G['river_prep'])
    for d in core:
        d['tops0'] = d['full0'].intersection(groups[d['gid']]['tops0'])
        shapely.prepare(d['tops0'])
    union0 = unary_union([G['island0_std'] for G in groups])  # 島位置與外圍島的計算一律用標準島形（ISLAND_RELAX 不影響其他島的座標）
    river_all0 = unary_union([G['river_prep'] for G in groups])
    shapely.prepare(river_all0)
    ux0, uz0, ux1, uz1 = union0.bounds
    center0 = ((ux0 + ux1) / 2, (uz0 + uz1) / 2)

    # ── 拼圖拆開：每座核心島整體平移。互斥：兩島距離小於 CORE_GAP 就沿中心連線各退一半；
    # 吸引：每座島試著往核心中心移一步，不會讓任何水道小於 CORE_GAP 才接受。用簡化輪廓迭代，最後以原輪廓複查 ──
    want = CORE_GAP + CORE_MARGIN
    simple = [G['island0_std'].simplify(0.25, preserve_topology=True) for G in groups]
    offs = [[0.0, 0.0] for _ in groups]
    pairs = [(i, j) for i in range(len(groups)) for j in range(i + 1, len(groups))]

    def moved_geom(geoms, i):
        return affinity.translate(geoms[i], offs[i][0], offs[i][1])

    def repel(geoms, rounds):
        for _ in range(rounds):
            hit = False
            for i, j in pairs:
                gi, gj = moved_geom(geoms, i), moved_geom(geoms, j)
                d = gi.distance(gj)
                if d >= want:
                    continue
                # 沿兩島中心連線推開：凹口互卡的島沿最近點方向推會來回彈，沿中心線一定分得開
                vx, vz = gj.centroid.x - gi.centroid.x, gj.centroid.y - gi.centroid.y
                n = math.hypot(vx, vz) or 1
                push = (want - d) / 2 + 0.02
                offs[i][0] -= vx / n * push
                offs[i][1] -= vz / n * push
                offs[j][0] += vx / n * push
                offs[j][1] += vz / n * push
                hit = True
            if not hit:
                return True
        return False

    spread_rounds = 0
    for spread_rounds in range(1, CORE_ITER + 1):
        repel(simple, 1)
        pulled = False
        for i in range(len(groups)):
            c = moved_geom(simple, i).centroid
            vx, vz = center0[0] - c.x, center0[1] - c.y
            n = math.hypot(vx, vz)
            if n < CORE_ATTRACT:
                continue
            offs[i][0] += vx / n * CORE_ATTRACT
            offs[i][1] += vz / n * CORE_ATTRACT
            gi = moved_geom(simple, i)
            if min(gi.distance(moved_geom(simple, j)) for j in range(len(groups)) if j != i) < want:
                offs[i][0] -= vx / n * CORE_ATTRACT
                offs[i][1] -= vz / n * CORE_ATTRACT
            else:
                pulled = True
        if not pulled and repel(simple, 1):
            break
    repel([G['island0_std'] for G in groups], 200)
    for G, o in zip(groups, offs):
        G['offset'] = (o[0], o[1])
        G['island'] = affinity.translate(G['island0'], *G['offset'])
        G['river'] = affinity.translate(G['river0'], *G['offset'])
    for d in core:
        d['offset'] = groups[d['gid']]['offset']
        d['full'] = affinity.translate(d['full0'], *d['offset'])
        d['slab'] = affinity.translate(d['slab0'], *d['offset'])
        d['island'] = d['full']
    islands_union = unary_union([affinity.translate(G['island0_std'], *G['offset']) for G in groups])

    def water_name(q0):
        hit = sorted(((w['geom'].intersection(q0).area, w['name'], w['kind'], w['width']) for w in water_parts if w['geom'].intersects(q0)), reverse=True)
        if hit and hit[0][1]:
            return hit[0][1], hit[0][2], hit[0][3]
        # 閉運算補起的河口段沒有原始水域：取 1.5 單位內最近、有名稱的水域名稱，寬度取本身的最大內切圓直徑
        near = sorted((w['geom'].distance(q0), w['name'], w['kind']) for w in water_parts if w['name'] and w['geom'].distance(q0) < 1.5)
        width = 2 * q0.boundary.distance(polylabel(q0, tolerance=0.02))
        return (near[0][1], near[0][2], width) if near else ('', '', width)

    # 水域輸出：寬水域只放在島的挖空處（島外框內），水道與海面不放；河道是島面上的凹槽。都歸屬所在的島、隨島平移
    water_out = []
    river_report = {}
    for gi, G in enumerate(groups):
        fill = unary_union([Polygon(q.exterior) for q in polys(G['island0'])])
        # 島內的寬水域（湖面）與河道合併輸出：前端都畫成島面凹下的水面（同一水位），湖心與湖邊窄段之間不留接縫
        allw = unary_union([wide_water.intersection(fill), G['river0']])
        for q in polys(clean(allw, 0.05)):
            name, kind, width = water_name(q)
            is_river = q.intersection(wide_water).area < 0.01
            water_out.append({'name': name, 'kind': kind, 'isl': gi, 'river': is_river, 'rings': poly_out(affinity.translate(q, *G['offset']))})
            if is_river:
                rr = river_report.setdefault((G['name'], name or '（無名）'), [0, 0.0, 0.0])
                rr[0] += 1
                rr[1] += q.area
                rr[2] = max(rr[2], width)
    minx, minz, maxx, maxz = islands_union.bounds
    center = ((minx + maxx) / 2, (minz + maxz) / 2)

    # ── 外圍區：先算每區現行外圍島的目標面積（依真實面積開根號等比落在 SAT_AREA_MIN 至 SAT_AREA_MAX），區域島的起始面積取成員區目標面積的總和 ──
    sq = [math.sqrt(d['geom'].area) for d in sats]
    sa0, sa1 = min(sq), max(sq)
    for d, s in zip(sats, sq):
        t = (s - sa0) / max(1e-6, sa1 - sa0)
        d['target'] = SAT_AREA_MIN + (SAT_AREA_MAX - SAT_AREA_MIN) * t
    sat_by_name = {d['name']: d for d in sats}
    exited = set(groups_def.get('exited', []))

    # ── 區域島：成員區（扣掉退出的）以同一 scale 聯集成一座島；剩不到 2 區的組不成島，成員維持獨立小島 ──
    regions = []
    for rdef in [g for g in groups_def['groups'] if g.get('kind') == 'region']:
        mem = [sat_by_name[n] for n in rdef['members'] if n in sat_by_name and n not in exited]
        if len(mem) < 2:
            continue
        mult = float(rdef.get('scale_mult', 1.0))
        if not 1.0 <= mult <= REGION_SCALE_CAP + 1e-9:
            raise SystemExit('%s scale_mult %.3f 超出 1.0 至 %.1f' % (rdef['name'], mult, REGION_SCALE_CAP))
        c = unary_union([d['geom'] for d in mem]).centroid
        target = sum(d['target'] for d in mem)
        s0 = region_scale(mem, (c.x, c.y), target)
        s = round(s0 * mult, 8)
        soft, shapes, bridges = region_geometry(mem, s, (c.x, c.y))
        # 島形依成員區切回各區：每區取（島形 ∩ 該區縮放後的區形），先到先得；零碎塊歸給共用邊界最長的區；
        # 陸橋地帶（接上陸橋的零碎塊）不屬於任何區，是中性底色
        taken = Polygon()
        pieces = []
        for sh in shapes:
            pc = unary_union([q for q in polys(soft.intersection(sh).difference(taken)) if q.area >= REGION_PIECE_MIN])
            taken = taken.union(pc)
            pieces.append(pc)
        band = unary_union(bridges).buffer(0.3) if bridges else Polygon()
        neutral = []
        for q in polys(soft.difference(taken).buffer(0)):
            if q.area < 1e-4:
                continue
            if not band.is_empty and q.intersects(band) and q.area >= 1.0:
                neutral.append(q)
                continue
            k = max(range(len(mem)), key=lambda m: q.buffer(0.05).intersection(pieces[m]).area)
            pieces[k] = unary_union([pieces[k], q])
        sc = soft.centroid
        rad = max(math.hypot(x - sc.x, y - sc.y) for x, y in soft.exterior.coords)

        def move(g, sc=sc):
            return affinity.translate(g, -sc.x, -sc.y)
        regions.append({'name': rdef['name'], 'en': rdef.get('en', ''), 'members': mem, 'mult': mult, 's0': s0, 'scale': s, 'target': target,
                        'origin': (c.x, c.y), 'sc': (sc.x, sc.y), 'shape': move(soft), 'pieces': [move(p) for p in pieces], 'neutral': [move(q) for q in neutral],
                        'bridges': [move(b) for b in bridges], 'radius': rad, 'centroid': (c.x, c.y), 'area': soft.area,
                        'label_south': bool(rdef.get('label_south')), 'label_centroid': bool(rdef.get('label_centroid'))})
    in_region = {d['name'] for R in regions for d in R['members']}
    sats = [d for d in sats if d['name'] not in in_region]

    # ── 獨立外圍浮島（退出區域島的區）：真實區形縮放柔化 ──
    for d in sats:
        target = d['target']
        g = max(polys(d['geom']), key=lambda q: q.area)
        k = math.sqrt(target / g.area)
        c = g.centroid
        shape0 = affinity.translate(affinity.scale(g, k, k, origin=c), -c.x, -c.y)
        r_eq = math.sqrt(target / math.pi)
        soft = shape0.buffer(r_eq * 0.22, join_style='round').buffer(-r_eq * 0.22, join_style='round')
        soft = round_off(soft, r_eq * 0.1)
        soft = max(polys(soft), key=lambda q: q.area).simplify(0.06, preserve_topology=True)
        k2 = math.sqrt(target / soft.area)
        s0 = soft.centroid
        soft = affinity.scale(soft, k2, k2, origin=s0)
        sc = soft.centroid
        soft = affinity.translate(soft, -sc.x, -sc.y)
        # 真實座標到浮島局部座標的仿射轉換（柔化本身不是仿射，中心附近近似恆等）：local = (p - c) * k * k2 + (s0 - sc) - s0 * k2
        d['xform_local'] = {'origin': (c.x, c.y), 'scale': k * k2,
                            'shift': (s0.x - sc.x - s0.x * k2, s0.y - sc.y - s0.y * k2)}
        rad = max(math.hypot(x, y) for x, y in soft.exterior.coords)
        d.update({'shape': soft, 'radius': rad})

    # ── 擺放：區域島與獨立小島用同一套演算法，依真實方位與壓縮距離圍在本島外圈 ──
    bodies = regions + sats
    for d in bodies:
        dx, dz = d['centroid'][0] - center[0], d['centroid'][1] - center[1]
        ang = math.atan2(dz, dx)
        dist = ray_exit(islands_union, center, ang) + SAT_GAP_CORE + d['radius'] + SAT_K * math.sqrt(math.hypot(dx, dz))
        d['pos'] = [center[0] + math.cos(ang) * dist, center[1] + math.sin(ang) * dist]

    for _ in range(SAT_PUSH_ITER):
        moved = False
        for a in range(len(bodies)):
            for b in range(a + 1, len(bodies)):
                A, B = bodies[a], bodies[b]
                dx, dz = B['pos'][0] - A['pos'][0], B['pos'][1] - A['pos'][1]
                dd = math.hypot(dx, dz) or 1e-6
                need = A['radius'] + B['radius'] + SAT_GAP_SAT
                if dd < need:
                    push = (need - dd) / 2
                    A['pos'][0] -= dx / dd * push
                    A['pos'][1] -= dz / dd * push
                    B['pos'][0] += dx / dd * push
                    B['pos'][1] += dz / dd * push
                    moved = True
        for S in bodies:
            dx, dz = S['pos'][0] - center[0], S['pos'][1] - center[1]
            ang = math.atan2(dz, dx)
            minr = ray_exit(islands_union, center, ang) + SAT_GAP_CORE + S['radius']
            if math.hypot(dx, dz) < minr:
                S['pos'] = [center[0] + math.cos(ang) * minr, center[1] + math.sin(ang) * minr]
                moved = True
        if not moved:
            break
    # 以實際多邊形距離複查：外圍島與核心島群的凸包至少 SAT_GAP_CORE（核心島外推後中間有大片水面，
    # 用凸包才不會讓外圍島被互推擠進核心群的空隙）、外圍島彼此至少 SAT_GAP_SAT，不足就沿方位外推或互推
    def placed(d):
        return affinity.translate(d['shape'], d['pos'][0], d['pos'][1])
    core_hull = islands_union.convex_hull
    for _ in range(800):
        moved = False
        for d in bodies:
            g = placed(d)
            gap = g.distance(core_hull)
            if gap < SAT_GAP_CORE:
                dx, dz = d['pos'][0] - center[0], d['pos'][1] - center[1]
                dd = math.hypot(dx, dz) or 1
                step = SAT_GAP_CORE - gap + 0.3
                d['pos'] = [d['pos'][0] + dx / dd * step, d['pos'][1] + dz / dd * step]
                moved = True
        for a in range(len(bodies)):
            for b in range(a + 1, len(bodies)):
                A, B = bodies[a], bodies[b]
                gap = placed(A).distance(placed(B))
                if gap < SAT_GAP_SAT:
                    dx, dz = B['pos'][0] - A['pos'][0], B['pos'][1] - A['pos'][1]
                    dd = math.hypot(dx, dz) or 1
                    step = (SAT_GAP_SAT - gap) / 2 + 0.2
                    A['pos'] = [A['pos'][0] - dx / dd * step, A['pos'][1] - dz / dd * step]
                    B['pos'] = [B['pos'][0] + dx / dd * step, B['pos'][1] + dz / dd * step]
                    moved = True
        if not moved:
            break
    for d in sats:
        d['island'] = placed(d)
    # 區域島各區：頂面厚片就是區塊（沒有河道與湖面）；isl 接在核心島之後依 groups.json 順序編號
    rdists = []
    for ri, R in enumerate(regions):
        R['isl'] = len(groups) + ri
        R['island'] = placed(R)
        for d, pc in zip(R['members'], R['pieces']):
            d['gid'] = R['isl']
            d['full'] = d['slab'] = d['island'] = affinity.translate(pc, R['pos'][0], R['pos'][1])
            d['mountain'] = d['name'] in MOUNTAIN
            rdists.append(d)

    # ── 著色：島與島相距小於 NEIGHBOR_GAP 視為相鄰，固定順序 6 色圖著色 ──
    allc = core + rdists + sats
    n = len(allc)
    nb = [set() for _ in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            if allc[i]['island'].distance(allc[j]['island']) < NEIGHBOR_GAP:
                nb[i].add(j)
                nb[j].add(i)
    for i, d in enumerate(allc):
        used = {allc[j]['color'] for j in nb[i] if 'color' in allc[j]}
        cidx = next(((i + k) % PALETTE_SIZE for k in range(PALETTE_SIZE) if (i + k) % PALETTE_SIZE not in used), i % PALETTE_SIZE)
        d['color'] = cidx
    for R in regions:
        R['color'] = R['members'][0]['color']

    # ── 道路與軌道：在原始位置依所屬島裁切，再隨該島平移；跨島的同一條線在兩島斷點之間架橋 ──
    hull0 = union0.convex_hull
    roads = []
    rail = []
    bridges = []

    def shift(xy, i):
        dx, dz = core[i]['offset']
        return [[r2(x + dx), r2(z + dz)] for x, z in xy]

    def run_len(xy, a, b):
        return float(np.hypot(*np.diff(xy[a:b + 1], axis=0).T).sum()) if b > a else 0.0

    last_riv = [None]  # 最近一次 pieces_along 的取樣點是否落在河道上（gaps_along 判斷跨河用）

    pull_geoms = {}

    def pull_samples(xy, lab, limit, ok_mask):
        """ROAD_PULL：沒落在任何島頂面的取樣點，離某區頂面不超過 limit 時拉回該區頂面內縮 PULL_INSET 的邊緣（取最近的區），改標為該區；
        拉回後與前一個取樣點相距超過 PULL_JUMP 的點標為島外（路在那裡斷開，不連到另一段島緣）。"""
        out = np.where((lab < 0) & ok_mask)[0]
        if not len(out):
            return
        pts = shapely.points(xy[out])
        best = np.full(len(out), np.inf)
        nxy = xy[out].copy()
        nlab = np.full(len(out), -1)
        for i in range(len(core)):
            if i not in pull_geoms:
                pull_geoms[i] = core[i]['tops0'].buffer(-PULL_INSET)
            g = pull_geoms[i]
            if g.is_empty:
                continue
            dist = shapely.distance(g, pts)
            upd = dist < best
            if upd.any():
                nxy[upd] = shapely.get_coordinates(shapely.shortest_line(g, pts[upd]))[0::2]
                nlab[upd] = i
                best[upd] = dist[upd]
        ok = best <= limit
        xy[out[ok]] = nxy[ok]
        lab[out[ok]] = nlab[ok]
        for k in out[ok]:
            if k > 0 and lab[k - 1] >= 0 and math.hypot(*(xy[k] - xy[k - 1])) > PULL_JUMP:
                lab[k] = -1

    def pieces_along(line, pull=0.0, pull_ok=None):
        """沿線每 DENSIFY 取樣，依取樣點所在的島頂面分段；回傳取樣座標與 [島, 起, 迄] 段落（同島短空隙已接起）。
        pull > 0（ROAD_PULL）時，沒落在頂面的取樣點先拉回附近的頂面邊緣。"""
        xy = np.asarray(shapely.segmentize(line, DENSIFY).coords)
        lab = np.full(len(xy), -1)
        for i, d in enumerate(core):
            lab[(lab < 0) & shapely.contains_xy(d['tops0'], xy[:, 0], xy[:, 1])] = i
        if pull > 0:
            pull_samples(xy, lab, pull, pull_ok(xy) if pull_ok else np.ones(len(xy), dtype=bool))
        # 環狀線（輕軌）若起點落在水上，把起點轉到第一個島上的取樣點，跨起點的那段水道才會架橋
        if line.is_closed and lab[0] < 0 and (lab >= 0).any():
            k = int(np.argmax(lab >= 0))
            xy = np.vstack([xy[k:-1], xy[:k + 1]])
            lab = np.concatenate([lab[k:-1], lab[:k + 1]])
        # 取樣點落在島面河道上：兩段之間跨過河道時不接起來，改架河上小橋
        riv = shapely.contains_xy(river_all0, xy[:, 0], xy[:, 1])
        runs = []
        for k, v in enumerate(lab):
            if runs and runs[-1][0] == v:
                runs[-1][2] = k
            else:
                runs.append([int(v), k, k])
        merged = []
        for r in runs:
            if r[0] < 0 or r[2] == r[1]:
                continue
            if merged and merged[-1][0] == r[0] and run_len(xy, merged[-1][2], r[1]) < RIM_JOIN and not riv[merged[-1][2]:r[1] + 1].any():
                merged[-1][2] = r[2]
            else:
                merged.append(r)
        # 同一座島相鄰兩區的區界：前一段直接延伸到下一段的起點（不架橋），兩段首尾相接，軌道可連續追蹤
        for a, b in zip(merged, merged[1:]):
            if a[0] != b[0] and core[a[0]]['gid'] == core[b[0]]['gid'] and b[1] - a[2] <= 3 and not riv[a[2]:b[1] + 1].any():
                a[2] = b[1]
        last_riv[0] = riv
        return xy, merged

    def piece_coords(xy, r):
        return shift(LineString(xy[r[1]:r[2] + 1]).simplify(0.02).coords, r[0])

    def gaps_along(xy, merged, limit=True):
        """相鄰兩段之間的水道，端點即兩段的斷點（平移後）。道路只在原始長度不超過 BRIDGE_MAX_LEN、中點在原始島群凸包內時架橋；
        軌道（limit=False）每個斷點都架，沿岸被內縮切斷的長段也用高架直接接上，線才連續。"""
        for a, b in zip(merged, merged[1:]):
            if a[2] >= b[1]:  # 同一座島的區界，已首尾相接
                continue
            if limit and (run_len(xy, a[2], b[1]) > BRIDGE_MAX_LEN or not hull0.contains(Point(xy[(a[2] + b[1]) // 2]))):
                continue
            yield core[a[0]]['gid'], core[b[0]]['gid'], shift([xy[a[2]]], a[0])[0], shift([xy[b[1]]], b[0])[0], a[2], bool(last_riv[0][a[2]:b[1] + 1].any())

    def extend(a, b, o):
        dx, dz = b[0] - a[0], b[1] - a[1]
        d = math.hypot(dx, dz) or 1
        return [r2(a[0] - dx / d * o), r2(a[1] - dz / d * o)], [r2(b[0] + dx / d * o), r2(b[1] + dz / d * o)]

    # 道路：同一條路的各段先接成長線，依取樣點所在的區分段，才找得到跨水道、跨河道的斷點。
    # 同一條路的各段（五福三路、五福四路）常在河上換段名：以去掉段序的路名（數字路以字首）分組，每段輸出時再取回原本的路名、等級與編號。
    # 主要道路與數字路在島與島之間、島面河道上都架橋；其他道路只在跨島面河道時架小橋（河道不超過 RIVER_BRIDGE_MAX）
    road_groups = {}
    for f in load('roads-core.geojson')['features']:
        p = f['properties']
        name = p.get('name', '')
        m = NUM_RE.match(name)
        num = m.group(1) if m else (name[:2] if p.get('num_road') else None)
        main = bool(num) or p.get('highway') in BRIDGE_CLASSES
        key = (main, num or ROAD_SECTION.sub('路', name))
        road_groups.setdefault(key, []).extend((l, (name, p.get('highway', ''), p.get('ref', ''), num)) for l in lines(shp(f)))
    SPLIT_KEYS = {ROAD_SECTION.sub('路', n) for n in ROAD_SPLIT}

    def split_by_name(xy, r, segs, seg_tree, main):
        """同一組（去掉段序的路名）連成一條線時，一段 piece 可能跨好幾個路名（自強一路、二路、三路相接）：一般道路依取樣點最近的路段名稱切開，
        各自以自己的路名輸出（前一版整段只取中點的名稱，苓雅二路因此被標成苓雅一路，店家的地址路名對不上畫出的路）。
        短於 SPLIT_MIN 的名稱段併入前一段，相鄰兩段共用交界取樣點，路線連續。主要道路與數字路不切（段序在河上換名的老規則）。"""
        if main or r[2] - r[1] < 2 or ROAD_SECTION.sub('路', segs[0][1][0]) not in SPLIT_KEYS:
            return [r]
        idx = np.asarray(seg_tree.nearest(shapely.points(xy[r[1]:r[2] + 1])))
        nm = [segs[int(i)][1][0] for i in idx]
        runs = []
        for k, n in enumerate(nm):
            if runs and runs[-1][0] == n:
                runs[-1][2] = k
            else:
                runs.append([n, k, k])
        if len(runs) == 1:
            return [r]
        out = []
        for n, a, b in runs:
            if out and run_len(xy, r[1] + a, r[1] + b) < SPLIT_MIN:
                out[-1][2] = r[1] + b
            else:
                out.append([r[0], r[1] + a, r[1] + b])
        if len(out) > 1 and run_len(xy, out[0][1], out[0][2]) < SPLIT_MIN:
            out[1][1] = out[0][1]
            del out[0]
        for a_, b_ in zip(out, out[1:]):
            a_[2] = b_[1]
        return out

    for (main, key), segs in sorted(road_groups.items()):
        seg_tree = shapely.STRtree([l for l, _ in segs])

        def attrs_at(x, z):
            # 原始座標上離這一點最近的路段的屬性（路名、等級、編號、數字路）
            return segs[int(seg_tree.nearest(Point(x, z)))][1]

        pull = max(ROAD_PULL.get(a[0], 0.0) for _, a in segs)
        # 同一組裡只有取樣點最近的路段是 ROAD_PULL 的路才拉回（同盟一路、三路不動）
        pull_ok = (lambda q: np.array([ROAD_PULL.get(segs[int(i)][1][0], 0.0) > 0 for i in seg_tree.nearest(shapely.points(q))])) if pull else None
        for line in lines(linemerge([l for l, _ in segs])):
            xy, merged = pieces_along(line, pull, pull_ok)
            for r in merged:
                if run_len(xy, r[1], r[2]) >= 0.15:
                    for r2_ in split_by_name(xy, r, segs, seg_tree, main):
                        mid = xy[(r2_[1] + r2_[2]) // 2]
                        name, highway, ref, num = attrs_at(*mid)
                        roads.append({'name': name, 'highway': highway, 'ref': ref, 'num': num, 'isl': core[r2_[0]]['gid'], 'district': core[r2_[0]]['name'],
                                      'coords': piece_coords(xy, r2_)})
            for ia, ib, a, b, k0, over_river in gaps_along(xy, merged):
                if not main and not (ia == ib and over_river and math.dist(a, b) <= RIVER_BRIDGE_MAX):
                    continue
                name, highway, ref, num = attrs_at(*xy[k0])
                a, b = extend(a, b, BRIDGE_OVERLAP)
                # river：兩端在同一座島且跨過島面河道的小橋（同一座島跨海岸凹口的橋不算，維持一般拱橋）；拱高一律依跨距計算
                bridges.append({'kind': 'road', 'highway': highway, 'num': bool(num), 'name': name, 'ia': ia, 'ib': ib, 'a': a, 'b': b, 'river': ia == ib and over_river})

    # ROAD_PULL 的道路被拉到同一段島緣後，上下行兩條線（與被切出的零碎短段）幾乎重合：整條落在較長同名線 PULL_DUP 以內的不重複輸出，
    # 同一條路只剩一條路段鏈，沿路順序（C2）才比得到同一條線上的店家
    for nm in ROAD_PULL:
        cand = sorted((r for r in roads if r['name'] == nm), key=lambda r: -LineString(r['coords']).length)
        keep, keep_ln = [], []
        for r in cand:
            dense = shapely.segmentize(LineString(r['coords']), 0.1)
            if any(k['isl'] == r['isl'] and all(kl.distance(Point(c)) < PULL_DUP for c in dense.coords) for k, kl in zip(keep, keep_ln)):
                continue
            keep.append(r)
            keep_ln.append(LineString(r['coords']))
        drop = {id(r) for r in cand} - {id(r) for r in keep}
        drop |= {id(r) for r in keep if LineString(r['coords']).length < PULL_MIN}
        roads[:] = [r for r in roads if id(r) not in drop]

    # 軌道：OSM 每條線有上下行兩條幾乎重疊的路線，只留一條（與較長路線的 Hausdorff 距離小於 RAIL_DUP 的視為重複），
    # 接成長線後分段，每個斷點都架橋，橋的兩端與軌道段端點完全相同，整條線可連續追蹤
    by_line = {}
    for f in load('rail-core.geojson')['features']:
        p = f['properties']
        by_line.setdefault(p['line'], {'name': p.get('name', ''), 'ls': []})['ls'].extend(lines(shp(f).intersection(core_box)))
    rail_pieces = {}
    for line_id, info in by_line.items():
        keep = []
        for l in sorted(info['ls'], key=lambda q: -q.length):
            if not any(l.length > 1.0 and k.hausdorff_distance(l) < RAIL_DUP for k in keep):
                keep.append(l)
        for line in lines(linemerge(keep)):
            xy, merged = pieces_along(line)
            for r in merged:
                rail.append({'line': line_id, 'name': info['name'], 'isl': core[r[0]]['gid'], 'coords': piece_coords(xy, r)})
                rail_pieces.setdefault(line_id, []).append((r[0], LineString(xy[r[1]:r[2] + 1])))
            for ia, ib, a, b, _, over_river in gaps_along(xy, merged, limit=False):
                bridges.append({'kind': 'rail', 'line': line_id, 'ia': ia, 'ib': ib, 'a': a, 'b': b, 'river': ia == ib and over_river})

    # 車站：吸附到同一條線最近的軌道段上（落在水道裡的也一樣），歸屬該段的島並隨島平移
    stations = []
    for f in load('stations-core.geojson')['features']:
        p = f['properties']
        pt = shp(f)
        if core_box.contains(pt) and p['line'] in rail_pieces:
            i, seg = min(rail_pieces[p['line']], key=lambda q: q[1].distance(pt))
            pt = seg.interpolate(seg.project(pt))
            stations.append({'name': p['name'], 'en': p.get('name:en', ''), 'line': p['line'], 'ref': p.get('ref', ''), 'isl': core[i]['gid'],
                             'pos': shift([(pt.x, pt.y)], i)[0]})

    # 道路橋合併：中點 20 公尺內只留一座（數字路與高等級優先）；雙向分隔的同名道路（平行、中點 60 公尺內）也算同一座。
    # 軌道橋不合併，每條線的每個斷點都要接上
    for b in bridges:
        b['mid'] = Point((b['a'][0] + b['b'][0]) / 2, (b['a'][1] + b['b'][1]) / 2)

    def same_crossing(k, b):
        if k.get('name') != b.get('name') or k['mid'].distance(b['mid']) >= BRIDGE_PAIR:
            return False
        v1 = (k['b'][0] - k['a'][0], k['b'][1] - k['a'][1])
        v2 = (b['b'][0] - b['a'][0], b['b'][1] - b['a'][1])
        n = (math.hypot(*v1) * math.hypot(*v2)) or 1
        return abs(v1[0] * v2[0] + v1[1] * v2[1]) / n > 0.9

    rank = {'motorway': 3, 'trunk': 2, 'primary': 1}
    bridges.sort(key=lambda b: (b['kind'] != 'rail', -(b.get('num') or 0), -rank.get(b.get('highway'), 0)))
    kept = []
    for b in bridges:
        if b['kind'] == 'road' and any(k['kind'] == 'road' and (k['mid'].distance(b['mid']) < BRIDGE_MERGE or same_crossing(k, b)) for k in kept):
            continue
        kept.append(b)
    bridges_out = [{k: v for k, v in b.items() if k != 'mid'} for b in kept]

    poi = {}
    with open(os.path.join(C.POI, 'seed.json'), encoding='utf-8') as f:
        for item in json.load(f):
            poi[item.get('district')] = poi.get(item.get('district'), 0) + 1
    # 拼縫線：同一座島相鄰兩區的共用區界（平移後，河道上不畫），前端畫成比底色深一階的細線；isl 為所在的島
    seams = []
    for gi, G in enumerate(groups):
        ms = G['members']
        river_pad = G['river'].buffer(0.05)
        for a in range(len(ms)):
            for b in range(a + 1, len(ms)):
                shared = ms[a]['full'].boundary.intersection(ms[b]['full'].buffer(0.05)).difference(river_pad)
                for l in lines(linemerge(lines(shared)) if not shared.is_empty else shared):
                    if l.length >= 0.3:
                        seams.append({'isl': gi, 'a': ms[a]['name'], 'b': ms[b]['name'], 'coords': line_out(l.simplify(0.03))})
    for R in regions:
        ms = R['members']
        for a in range(len(ms)):
            for b in range(a + 1, len(ms)):
                shared = ms[a]['full'].boundary.intersection(ms[b]['full'].buffer(0.05))
                for l in lines(linemerge(lines(shared)) if not shared.is_empty else shared):
                    if l.length >= 0.3:
                        seams.append({'isl': R['isl'], 'a': ms[a]['name'], 'b': ms[b]['name'], 'coords': line_out(l.simplify(0.03))})
    # islands：6 座核心島（isl 0 至 5）。polys 是島形（寬水域已挖掉、河道仍在島形內），xform 以島為單位；
    # districts：核心 18 區。polys 是頂面厚片（扣掉河道），rock 是岩塊外框（含河道下方，岩塊才連成一體），anchors 為岩塊收尖點
    islands_out = []
    for gi, G in enumerate(groups):
        g = G['island']
        islands_out.append({'name': G['name'], 'en': G['en'], 'isl': gi, 'districts': [d['name'] for d in G['members']],
                            'color': G['members'][0]['color'], 'poi': sum(poi.get(d['name'], 0) for d in G['members']),
                            'xform': {'origin': [0, 0], 'scale': 1, 'offset': [round(G['offset'][0], 6), round(G['offset'][1], 6)]},
                            'polys': [poly_out(q) for q in polys(g)], 'label': island_label(g, G.get('label_south', False), G.get('label_centroid', False))})
    districts_out = []
    for d in core:
        rocks = [q for q in polys(d['full']) if q.area >= 0.5]
        districts_out.append({'name': d['name'], 'en': d['en'], 'area_km2': d['area_km2'], 'color': d['color'], 'poi': poi.get(d['name'], 0),
                              'isl': d['gid'], 'island': groups[d['gid']]['name'],
                              'polys': [poly_out(q) for q in polys(d['slab'])], 'label': label_point(d['slab']),
                              'rock': [ring_out(q.exterior.coords) for q in rocks],
                              'anchors': [[r2(a.x), r2(a.y)] for a in (polylabel(q, tolerance=0.2) for q in rocks)]})
    # 區域島（kind: region，isl 接在核心島之後）。xform：世界座標 = (原始座標 - origin) * scale + offset，全島共用；neutral 是陸橋地帶（不屬於任何區，中性底色）；
    # 區域島的區與核心區同格式，另加 mountain（山區保留山的外觀）
    for R in regions:
        g = R['island']
        xform = {'origin': [round(R['origin'][0], 6), round(R['origin'][1], 6)], 'scale': R['scale'],
                 'offset': [round(R['pos'][0] - R['sc'][0], 6), round(R['pos'][1] - R['sc'][1], 6)]}
        neutral = [affinity.translate(q, R['pos'][0], R['pos'][1]) for q in R['neutral']]
        islands_out.append({'name': R['name'], 'en': R['en'], 'isl': R['isl'], 'kind': 'region', 'districts': [d['name'] for d in R['members']],
                            'color': R['color'], 'poi': sum(poi.get(d['name'], 0) for d in R['members']), 'xform': xform,
                            'polys': [poly_out(q) for q in polys(g)], 'label': island_label(g, R['label_south'], R['label_centroid']),
                            'neutral': [poly_out(q) for q in neutral]})
        for d in R['members']:
            rocks = [q for q in polys(d['full']) if q.area >= 0.5]
            districts_out.append({'name': d['name'], 'en': d['en'], 'area_km2': d['area_km2'], 'color': d['color'], 'poi': poi.get(d['name'], 0),
                                  'isl': d['gid'], 'island': R['name'], 'mountain': d['mountain'],
                                  'polys': [poly_out(q) for q in polys(d['slab'])], 'label': label_point(d['slab']),
                                  'rock': [ring_out(q.exterior.coords) for q in rocks],
                                  'anchors': [[r2(a.x), r2(a.y)] for a in (polylabel(q, tolerance=0.2) for q in rocks)]})
    sat_out = []
    for si, d in enumerate(sats):
        g = d['island']
        dx, dz = d['pos'][0] - center[0], d['pos'][1] - center[1]
        xf = d['xform_local']
        # 外圍區真實座標（世界單位）換到浮島位置：[x, z] -> (p - origin) * scale + offset；place_poi.py 用同一組參數
        xform = {'origin': [round(xf['origin'][0], 6), round(xf['origin'][1], 6)], 'scale': round(xf['scale'], 8),
                 'offset': [round(xf['shift'][0] + d['pos'][0], 6), round(xf['shift'][1] + d['pos'][1], 6)]}
        sat_out.append({'name': d['name'], 'en': d['en'], 'color': d['color'], 'mountain': d['name'] in MOUNTAIN, 'isl': len(groups) + len(regions) + si, 'xform': xform,
                        'rings': poly_out(g), 'center': [r2(d['pos'][0]), r2(d['pos'][1])], 'label': label_point(g),
                        'radius': r2(d['radius']), 'area': r2(g.area), 'poi': poi.get(d['name'], 0),
                        'bearing_deg': r2((math.degrees(math.atan2(dx, -dz)) + 360) % 360), 'dist': r2(math.hypot(dx, dz))})

    scene = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'osm_generated_at': meta.get('generated_at'),
        'license': meta.get('license'),
        'unit_m': UNIT,
        'core': {'center': [r2(center[0]), r2(center[1])], 'bounds': [r2(minx), r2(minz), r2(maxx), r2(maxz)],
                 'bbox': [r2(bx0), r2(bz0), r2(bx1), r2(bz1)], 'center0': [r2(center0[0]), r2(center0[1])]},
        'islands': islands_out,
        'districts': districts_out,
        'seams': seams,
        'water': water_out,
        'satellites': sat_out,
        'bridges': bridges_out,
        'rail': rail,
        'stations': stations,
        'palette_size': PALETTE_SIZE,
    }
    out1 = os.path.join(GEO, 'scene.json')
    out2 = os.path.join(GEO, 'scene-roads.json')
    with open(out1, 'w', encoding='utf-8') as f:
        json.dump(scene, f, ensure_ascii=False, separators=(',', ':'))
    with open(out2, 'w', encoding='utf-8') as f:
        json.dump({'generated_at': scene['generated_at'], 'license': scene['license'], 'unit_m': UNIT, 'roads': roads},
                  f, ensure_ascii=False, separators=(',', ':'))

    print('scene.json %d bytes, scene-roads.json %d bytes, %.1fs' % (os.path.getsize(out1), os.path.getsize(out2), time.time() - t0))
    print('core center', scene['core']['center'], 'bounds', scene['core']['bounds'], 'spread rounds %d' % spread_rounds)
    print('overflow land pieces %d (%.1f sq units)' % (len(pieces), sum(q.area for q in pieces)))
    print('core islands %d (polygons %d), districts %d, wide water %d, river pieces %d' % (
        len(islands_out), sum(len(i['polys']) for i in islands_out), len(districts_out),
        sum(1 for w in water_out if not w['river']), sum(1 for w in water_out if w['river'])))
    print('  ' + ' '.join('%s(%d)' % (i['name'], len(i['polys'])) for i in islands_out))
    print('water parts: river (width < %.1f) %d, wide %d' % (RIVER_MAX_WIDTH, sum(w['river'] for w in water_parts), sum(not w['river'] for w in water_parts)))
    for w in sorted(water_parts, key=lambda w: -w['width']):
        if w['width'] >= 1.0 or w['name']:
            print('  %-4s %-10s width %.2f area %.1f' % ('河道' if w['river'] else '挖空', w['name'] or '（無名）', w['width'], w['geom'].area))
    print('river troughs by island:')
    for (iname, wname), (n, area, width) in sorted(river_report.items()):
        print('  %s %s：%d 塊，面積 %.1f，最大寬度 %.2f' % (iname, wname, n, area, width))
    print('river bridges: road %d, rail %d' % (sum(1 for b in bridges_out if b['kind'] == 'road' and b['river']),
                                             sum(1 for b in bridges_out if b['kind'] == 'rail' and b['river'])))
    print('  smaller inset:', [(d['name'], d['inset']) for d in core if d['inset'] != ISLAND_INSETS[0]])
    for d in dists:
        if d['dropped_parts']:
            print('dropped remote parts:', d['name'], d['dropped_parts'])
    print('region islands %d (scale = 起始值 x scale_mult):' % len(regions))
    for R in regions:
        nb_area = sum(q.area for q in R['neutral'])
        print('  %s isl %d scale %.6f (起始 %.6f x %.3f) 面積 %.1f (目標 %.1f) 半徑 %.1f 陸橋地帶 %.1f 成員 %s' % (
            R['name'], R['isl'], R['scale'], R['s0'], R['mult'], R['area'], R['target'], R['radius'], nb_area, '、'.join(d['name'] for d in R['members'])))
        for d in R['members']:
            print('    %-4s 頂面面積 %.1f 景點 %d%s' % (d['name'], d['slab'].area, poi.get(d['name'], 0), ' 山區' if d['mountain'] else ''))
    print('standalone satellites %d (exited: %s):' % (len(sat_out), '、'.join(sorted(exited)) or '無'))
    for s in sat_out:
        print('  %s bearing %.0f dist %.1f area %.1f r %.1f%s' % (s['name'], s['bearing_deg'], s['dist'], s['area'], s['radius'],
                                                                 ' mountain' if s['mountain'] else ''))
    print('bridges road %d, rail %d' % (sum(1 for b in bridges_out if b['kind'] == 'road'), sum(1 for b in bridges_out if b['kind'] == 'rail')))
    print('roads %d (num %d), rail %d, stations %d' % (len(roads), sum(1 for r in roads if r['num']), len(rail), len(stations)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
