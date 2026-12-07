# -*- coding: utf-8 -*-
"""階段 2 景點前處理：把 data/poi/seed.json 的景點放上階段 1 的群島，產出 data/poi/poi-scene.json。規格：docs/PLACEMENT-SPEC.md

seed.json 是唯一的資料來源，不修改；精選地標的座標覆寫在 data/poi/overrides.json（每筆附來源）。
處理內容（2026-10-26 重寫，原「互斥推開加吸附」造成店家被推到別條街、順序錯亂）：
  1. 座標換算：經緯度 → 局部公尺 → 世界單位（÷100），再套所屬島的 xform（scene.json 的 islands[].xform 為核心島外推的平移，
     satellites[].xform 為獨立外圍島的縮放加平移；kind 為 region 的區域島（2026-11-02，外圍 20 區合併成 5 座）同核心島，islands[].xform 為全島共用的縮放加平移，
     各區頂面厚片在 districts，id 沿用 core/ 前綴、頂面內縮 CORE_TOP_INSET）。這組參數由 build_scene.py 搬移島時一併輸出，兩邊用同一轉換。raw 即換算後的真實位置。
  2. 街廓區塊（blocks.py）：所屬區頂面減去畫出來的道路帶、高架軌道帶後的每一塊。每家店（含地標）的顯示位置必須留在 raw 所屬的區塊內
     （raw 落在道路上、水上或島外時取最近的區塊）。
  3. 地標：在自己的區塊內，離島緣、離軌道盡量有餘裕；地標佔地圓互相重疊時各退一半，區塊放不下就縮小地標佔地（下限 LANDMARK_MIN_RATIO）；
     大港橋仍貼齊島緣、朝外。
  4. 一般店家（layout.py）：A 類（地址路名有畫在地圖上）沿該路、原本那一側排列，依真實沿路位置排序；B 類在區塊內最小位移排開，
     同一條小街依主方向順序。放不下就降級：完整模型 → 0.7 → 0.5 → 圖釘，圖釘仍放不下合成群組（同一點）。
  5. 沒有座標、或所屬區沒有島的，列入 unplaced。
  6. D1（2026-10-27）：駁二、大港橋、流行音樂中心三座沿港岸線拉開，駁二與流行音樂中心維持原尺寸（solve_shore）；三座地標名單與尺寸改讀 city.config.json 的 placement。
  D3（2026-10-27）：A 類店家必須在真實側別，見 layout.py 的 pick_sides、merge、shrink_for_near。
用法：.venv/Scripts/python -X utf8 tools/poi/place_poi.py
環境變數 KH_POI_SCENE_OUT 可改輸出路徑（實驗用，預設 data/poi/poi-scene.json）。
"""
import json
import math
import os
import sys
import time

import numpy as np
import shapely

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points, unary_union

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import rail_geom as rg  # noqa: E402
import blocks as BL  # noqa: E402
import layout as LY  # noqa: E402
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
POI = C.POI
GEO = C.GEO
PL = C.CFG.get('placement', {})   # 地標調校表（city.config.json 的 placement 區段；未設時全部為空）

UNIT = 100.0
LAT0, LNG0 = C.LAT0, C.LNG0
COS0 = C.COS0
M_LAT, M_LNG = 110574.0, 111320.0

# 島頂面：核心島擠出圓角 0.14（config.js TERRAIN.bevel），build_scene.py 以 TOP_INSET 0.16 為頂面；
# 外圍浮島的圓角 0.3（config.js SATELLITE.bevel），頂面同樣內縮 0.3
CORE_TOP_INSET = 0.16
SAT_TOP_INSET = 0.3
SNAP_INWARD = 0.75        # 島面內縮（islands_from_scene 的 inner，其他工具沿用）
MIN_GAP = 1.5             # 舊檢查的最小間距（完整模型）；新規則見 layout.need
LANDMARK_CLEAR = 0.75     # 舊檢查的地標淨空（完整模型）
PUSH_ITER = 200
LM_STEP = 0.1             # 沿路地標候選中心點的格點間距
LM_REACH = 8.0            # 候選點離真實座標的最遠距離
LANDMARK_GAP = 0.1        # 地標彼此佔地圓之間至少留的間距
LANDMARK_EDGE = 0.85      # 地標中心離島頂面邊緣至少 footprint / 2 × 此值（區塊放得下時）
LANDMARK_MIN_RATIO = 0.55 # 地標為了留在自己的區塊、互不重疊，佔地最多縮到原本的這個比例
LANDMARK_STEP = 0.05
LANDMARK_ABS_MIN = 1.0     # 佔地的絕對下限（2026-10-27 加：避免兩座地標無解時一路縮到負值）
# 模型自帶水面、本來就在水邊的地標（龍虎塔在蓮池潭邊、大港橋跨水道、澄清湖），不套用離岸距離
WATERSIDE = {'lotus-pond-dragon-tiger-pagodas', 'dagang-bridge', 'cheng-ching-lake'}
RAIL_CLEAR = 0.45         # 地標佔地圓外緣離軌道曲線至少這麼遠（區塊放得下時）
MODEL_SIZE_BY = LY.MODEL_SIZE_BY
RAIL_POI_CLEAR = LY.RAIL_POI_CLEAR
# 本身就是軌道車站的地標，軌道本來就從站體經過，不移動
RAIL_EXEMPT = set(PL.get('rail_exempt', []))
# 臨岸地標：模型內含一段水道（設計空間 z 由 -1.2 到 +1.2，+z 端為開口），開口貼齊島緣、朝外，橋面沿 x 跨過水道
# 佔地矩形：x 為 ±half_x，z 由 z0 到 z1（設計單位）；水道開口在 +z 端
COASTAL = {'dagang-bridge': {'half_x': 1.15, 'z0': -0.55, 'z1': 1.2, 'search': 12.0, 'inside': 0.9}}

# D1（2026-10-27 維護者決定：把該路拉長）：沿港地標的地址道路沒有畫在地圖上，
# 以港岸線（所屬區頂面外緣）為沿線：三座各自維持原尺寸，圓心貼著岸線（離岸線 <= 半徑 + SHORE_HUG）沿岸前後拉開，可進入沿岸相鄰街廓，
# 沿岸順序與真實一致，佔地圓互不重疊。駁二、流行音樂中心不縮小（NO_SHRINK）。
SHORE_LMS = tuple(PL.get('shore_landmarks', []))
NO_SHRINK = set(PL.get('no_shrink', []))
SHORE_HUG = 1.0           # 圓心離岸線最遠：佔地半徑加這個值
SHORE_REACH = 8.0         # 圓心離真實座標最遠
SHORE_RAIL_PAD = None     # 大港橋佔地矩形離軌道的最小距離（None 不檢查：駁二、流行音樂中心本來就壓在軌道上，大港橋比照）
SHORE_GAP = 0.02          # 沿岸三座佔地圓之間至少留的間距（一般地標是 LANDMARK_GAP 0.1；check 的 C6e 只要求不重疊）。三座原尺寸擠在同一段岸線，0.1 會差 0.02 到 0.05 放不進
SHORE_DEDUP = 0.5         # 候選方案去重距離
SHORE_TRIES = 12          # 最多實際排版評分的方案數
SHORE_STEP = 0.05         # 候選格點間距
SHORE_C4_W = 0.5          # 候選成本：每有一家店的方向（以店的真實座標代理）與真實方向夾角餘弦 < LM_COS_MARGIN，加這麼多（單位同距離）

# 精選地標佔地直徑（世界單位），前端依此縮放手工模型
POI_DESIGN = 2.4          # 前端地標設計空間寬度（config.js POI.landmarkDesign）
LANDMARK_FOOTPRINT = dict(PL.get('landmark_footprint', {}))


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def to_world(lat, lng):
    return (lng - LNG0) * COS0 * M_LNG / UNIT, -(lat - LAT0) * M_LAT / UNIT


def apply_xform(xf, x, z):
    s = xf['scale']
    return (x - xf['origin'][0]) * s + xf['offset'][0], (z - xf['origin'][1]) * s + xf['offset'][1]


def rings_poly(rings):
    return Polygon(rings[0], rings[1:]).buffer(0)


def islands_from_scene(scene):
    # 核心區與區域島的區：景點放在所屬區的頂面厚片內（扣掉河道與湖面），座標轉換用所屬島的 xform（同一座島的各區共用）。
    # 區域島沒有道路（scene-roads.json 無該島路段），街廓只被高架軌道帶切開（區域島上沒有軌道），整區頂面就是一個街廓
    out = {}
    xf = {i['isl']: i['xform'] for i in scene['islands']}
    size = {i['isl']: len(i['districts']) for i in scene['islands']}
    for d in scene['districts']:
        g = unary_union([rings_poly(r) for r in d['polys']])
        out[d['name']] = {'id': 'core/' + d['name'], 'isl': d['isl'], 'island': d['island'], 'geom': g, 'face': g.buffer(-CORE_TOP_INSET, join_style='round'),
                          'label': d['label'], 'xform': d.get('xform') or xf[d['isl']], 'merged': size[d['isl']] > 1}
    for s in scene['satellites']:
        g = rings_poly(s['rings'])
        out[s['name']] = {'id': 'sat/' + s['name'], 'isl': s['isl'], 'island': s['name'], 'geom': g, 'face': g.buffer(-SAT_TOP_INSET, join_style='round'),
                          'label': s['label'], 'xform': s['xform']}
    for isl in out.values():
        inner = isl['face'].buffer(-SNAP_INWARD, join_style='round')
        isl['inner'] = inner if not inner.is_empty else isl['face']
    return out


ARCHIPELAGO = C.CFG.get('layout', {}).get('mode') == 'archipelago'


def pick_piece(township, lat, lng, scene, islands):
    """群島模式：鄉內各塊用各自的 xform 換算真實座標，點落在塊島形內者勝；皆不在時取離島形最近者。鄉內無塊回 None"""
    names = [d for i in scene['islands'] if i['name'] == township for d in i['districts'] if d in islands]
    best = None
    for n in names:
        isl = islands[n]
        pt = Point(*apply_xform(isl['xform'], *to_world(lat, lng)))
        d = 0.0 if isl['geom'].contains(pt) else isl['geom'].distance(pt)
        if best is None or d < best[0]:
            best = (d, n)
    return best[1] if best else None


def nearest_in(reg, x, z):
    if reg.contains(Point(x, z)):
        return x, z
    q = nearest_points(reg, Point(x, z))[0]
    return q.x, q.y


def lm_nearest(a, x, z):
    """地標中心可放位置中離 (x, z) 最近者：沿路地標（A）只能取候選點（最近的畫出道路是地址路名、與真實座標同側）"""
    c = a.get('cand')
    if c is None:
        return nearest_in(a['reg'], x, z)
    k = int(np.argmin((c[:, 0] - x) ** 2 + (c[:, 1] - z) ** 2))
    return float(c[k, 0]), float(c[k, 1])


def lm_candidates(a, ctx, reg):
    """沿路地標的候選中心點：格點（間距 LM_STEP、離真實座標 LM_REACH 以內）落在 reg 內，最近的畫出道路是地址路名之一
    （或離路口 0.5 內），且與真實座標在道路的同一側"""
    ch, okn, side = a['A']
    x0, z0 = a['raw']
    g = np.arange(-LM_REACH, LM_REACH + 1e-9, LM_STEP)
    xs, zs = np.meshgrid(x0 + g, z0 + g)
    xs, zs = xs.ravel(), zs.ravel()
    m = shapely.contains_xy(reg, xs, zs)
    xs, zs = xs[m], zs[m]
    if not len(xs):
        return None
    names = ctx.nearest_roads(xs, zs)
    ok = np.array([n in okn for n in names]) | ctx.near_junction_any(okn, xs, zs)
    ok &= ch.sides(xs, zs) == side
    return np.column_stack([xs[ok], zs[ok]]) if ok.any() else None


# ── 地標 ──
def landmark_region(a, ctx, isl, relax=0):
    """地標中心可放的範圍：自己的區塊內部；盡量離島緣（footprint / 2 × LANDMARK_EDGE）、離軌道（footprint / 2 + RAIL_CLEAR）有餘裕，放不下就逐項放寬。
    沿路地標（地址路名有畫在同島）另需有候選點；原街廓沒有就換到同路同側相鄰的街廓（alt）"""
    key, fp = a['landmark_key'], a['footprint']
    A = a.get('A')
    a.pop('nocand', None)
    stages = [[a['blk']]]
    if A:
        stages.append([b for b in ctx.adjacent_blocks(A[0], A[2], *a['raw']) if b != a['blk']])
    first = None
    for rl in (range(relax, 3) if A else [relax]):
        for stage, blks in enumerate(stages):
            if not blks:
                continue
            base = unary_union([ctx.inner[b] for b in blks])
            if key not in WATERSIDE and rl < 2:
                r = base.intersection(isl['face'].buffer(-fp / 2 * LANDMARK_EDGE, join_style='round'))
                if not r.is_empty and r.area > 0.01:
                    base = r
            reg = base
            if key not in RAIL_EXEMPT and key not in COASTAL and rl < 1 and ctx.rail is not None and not ctx.rail.is_empty:
                rr = base.difference(ctx.rail.buffer(fp / 2 + RAIL_CLEAR))
                if not rr.is_empty and rr.area > 0.01:
                    reg = rr
            if first is None:
                first = reg
            if not A:
                a['reg'], a['cand'], a['alt'] = reg, None, False
                return
            cand = lm_candidates(a, ctx, reg)
            if cand is not None:
                a['reg'], a['cand'], a['alt'] = reg, cand, stage == 1
                a['ok_blks'] = set(blks) | {a['blk']}
                a['relax'] = max(a.get('relax', 0), rl)
                return
    a['reg'], a['cand'], a['alt'] = first, None, False
    if A:
        a['nocand'] = True


def init_landmarks(lms, ctx, isl):
    for a in lms:
        landmark_region(a, ctx, isl)
        a['wx'], a['wz'] = lm_nearest(a, a['raw'][0], a['raw'][1])
        a['fp0'] = a['footprint']


def separate_landmarks(lms, ctx, isl):
    """地標彼此佔地圓重疊時（例如美麗島站與六合夜市相距不到 200 公尺），兩座各退一半到剛好不重疊，但都留在自己的區塊內；
    退不開就縮小較大那座的佔地（每次 LANDMARK_STEP，下限 LANDMARK_MIN_RATIO）。"""
    for _ in range(300):
        for _ in range(PUSH_ITER):
            moved = False
            for i, a in enumerate(lms):
                for b in lms[i + 1:]:
                    if a.get('shore') and b.get('shore'):
                        continue
                    need = (a['footprint'] + b['footprint']) / 2 + LANDMARK_GAP
                    dx, dz = b['wx'] - a['wx'], b['wz'] - a['wz']
                    d = math.hypot(dx, dz)
                    if d < 1e-4:
                        # 兩座地標圓心重合（例如旗山老街與旗山車站同址）：方向無定義，依 id 順序固定向東西錯開，保持決定性
                        dx, dz, d = 1.0, 0.0, 1.0
                    if d >= need:
                        continue
                    push = (need - d) / 2 + 1e-3
                    if a.get('fixed') or b.get('fixed'):
                        push = need - d + 2e-3
                    if not a.get('fixed'):
                        a['wx'], a['wz'] = lm_nearest(a, a['wx'] - dx / d * push, a['wz'] - dz / d * push)
                    if not b.get('fixed'):
                        b['wx'], b['wz'] = lm_nearest(b, b['wx'] + dx / d * push, b['wz'] + dz / d * push)
                    a['pushed'] = b['pushed'] = True
                    moved = True
            if not moved:
                break
        bad = [(a, b) for i, a in enumerate(lms) for b in lms[i + 1:]
               if not (a.get('shore') and b.get('shore')) and math.hypot(b['wx'] - a['wx'], b['wz'] - a['wz']) < (a['footprint'] + b['footprint']) / 2 + LANDMARK_GAP - 1e-6]
        if not bad:
            break
        a, b = bad[0]
        # 先放寬可放範圍（不避軌道、再不留島緣餘裕），仍放不下才縮小佔地
        lv = [x for x in (a, b) if x.get('relax', 0) < 2]
        if lv:
            for x in lv:
                x['relax'] = x.get('relax', 0) + 1
                landmark_region(x, ctx, isl, x['relax'])
            continue
        big = a if (a['footprint'], a['id']) >= (b['footprint'], b['id']) else b
        if big.get('fixed') or big['footprint'] - LANDMARK_STEP < big['fp0'] * LANDMARK_MIN_RATIO - 1e-9:
            big = b if big is a else a
        if big['footprint'] - LANDMARK_STEP < LANDMARK_ABS_MIN:
            raise SystemExit('地標 %s 與 %s 的佔地圓無法互不重疊（佔地已縮到絕對下限 %.1f）' % (a['landmark_key'], b['landmark_key'], LANDMARK_ABS_MIN))
        big['footprint'] = round(big['footprint'] - LANDMARK_STEP, 3)
        big['shrunk'] = True
        landmark_region(big, ctx, isl, big.get('relax', 0))
        if not big.get('fixed'):
            big['wx'], big['wz'] = lm_nearest(big, big['wx'], big['wz'])


def place_coastal(lms, ctx, isl):
    """臨岸地標：沿島頂面外緣取樣，模型佔地矩形（水道開口端貼齊島緣）大部分落在島面內、不壓軌道、
    且中心留在自己的區塊內，取離原座標最近者；放定後視為固定，其他地標讓開（separate_landmarks）。找不到時回傳該地標（呼叫端縮小佔地後重試）。"""
    for a in lms:
        spec = COASTAL.get(a['landmark_key'])
        if not spec:
            continue
        k = a['footprint'] / POI_DESIGN
        hx, z0, z1 = spec['half_x'] * k, spec['z0'] * k, spec['z1'] * k
        face = isl['face']
        polys = list(face.geoms) if face.geom_type == 'MultiPolygon' else [face]
        raw = Point(a['raw'])
        blk = ctx.inner[a['blk']]
        rails = ctx.rail
        best = None
        for poly in polys:
            ring = poly.exterior
            L = ring.length
            steps = int(L / 0.25)
            for i in range(steps):
                s0 = i * 0.25
                q = ring.interpolate(s0)
                if q.distance(raw) > spec['search']:
                    continue
                p1, p2 = ring.interpolate((s0 - 1.0) % L), ring.interpolate((s0 + 1.0) % L)
                tx, tz = p2.x - p1.x, p2.y - p1.y
                tl = math.hypot(tx, tz) or 1.0
                nx, nz = tz / tl, -tx / tl
                if poly.contains(Point(q.x + nx * 0.2, q.y + nz * 0.2)):
                    nx, nz = -nx, -nz
                rot = math.atan2(nx, nz)
                c, sn = math.cos(rot), math.sin(rot)
                cx, cz = q.x - nx * z1, q.y - nz * z1
                if not blk.contains(Point(cx, cz)):
                    continue
                W = lambda x, z: (cx + x * c + z * sn, cz - x * sn + z * c)
                rect = Polygon([W(-hx, z0), W(hx, z0), W(hx, z1), W(-hx, z1)])
                inland = Polygon([W(-hx, z0), W(hx, z0), W(hx, 0), W(-hx, 0)])
                if rect.intersection(face).area < spec['inside'] * rect.area or not face.contains(inland):
                    continue
                if rails is not None and not rails.is_empty and rect.buffer(0.2).intersects(rails):
                    continue
                d = math.hypot(cx - raw.x, cz - raw.y)
                if best is None or d < best[0]:
                    best = (d, cx, cz, rot)
        if best is None:
            return a
        a['wx'], a['wz'], a['rot'] = best[1], best[2], best[3]
        a['fixed'] = True


def coastal_cands(a, ctx, isl, blk, step=0.25, rail_pad=0.2):
    """臨岸地標的所有可行位置 [(cx, cz, rot)]：沿島頂面外緣每 0.25 取樣，模型佔地矩形（水道開口端貼齊島緣）大部分在島面內、不壓軌道、中心在 blk（幾何）內"""
    spec = COASTAL[a['landmark_key']]
    k = a['footprint'] / POI_DESIGN
    hx, z0, z1 = spec['half_x'] * k, spec['z0'] * k, spec['z1'] * k
    face = isl['face']
    polys = list(face.geoms) if face.geom_type == 'MultiPolygon' else [face]
    raw = Point(a['raw'])
    rails = ctx.rail
    out = []
    for poly in polys:
        ring = poly.exterior
        L = ring.length
        for i in range(int(L / step)):
            s0 = i * step
            q = ring.interpolate(s0)
            if q.distance(raw) > spec['search']:
                continue
            p1, p2 = ring.interpolate((s0 - 1.0) % L), ring.interpolate((s0 + 1.0) % L)
            tx, tz = p2.x - p1.x, p2.y - p1.y
            tl = math.hypot(tx, tz) or 1.0
            nx, nz = tz / tl, -tx / tl
            if poly.contains(Point(q.x + nx * 0.2, q.y + nz * 0.2)):
                nx, nz = -nx, -nz
            rot = math.atan2(nx, nz)
            c, sn = math.cos(rot), math.sin(rot)
            cx, cz = q.x - nx * z1, q.y - nz * z1
            if not blk.contains(Point(cx, cz)):
                continue
            W = lambda x, z: (cx + x * c + z * sn, cz - x * sn + z * c)
            rect = Polygon([W(-hx, z0), W(hx, z0), W(hx, z1), W(-hx, z1)])
            inland = Polygon([W(-hx, z0), W(hx, z0), W(hx, 0), W(-hx, 0)])
            if rect.intersection(face).area < spec['inside'] * rect.area or not face.contains(inland):
                continue
            if rail_pad is not None and rails is not None and not rails.is_empty and rect.buffer(rail_pad).intersects(rails):
                continue
            out.append((cx, cz, rot))
    return out


def shore_cands(a, ctx, isl, blk):
    """駁二、流行音樂中心的候選圓心（格點）：在 blk（沿岸街廓內部聯集）內、離真實座標 SHORE_REACH 以內、離岸線 <= 半徑 + SHORE_HUG"""
    ax, az = a['raw']
    g = np.arange(-SHORE_REACH, SHORE_REACH + 1e-9, SHORE_STEP)
    xs, zs = np.meshgrid(ax + g, az + g)
    xs, zs = xs.ravel(), zs.ravel()
    m = (xs - ax) ** 2 + (zs - az) ** 2 <= SHORE_REACH ** 2
    xs, zs = xs[m], zs[m]
    m = shapely.contains_xy(blk, xs, zs)
    xs, zs = xs[m], zs[m]
    if len(xs):
        d = shapely.distance(isl['face'].boundary, shapely.points(np.column_stack([xs, zs])))
        m = d <= a['footprint'] / 2 + SHORE_HUG
        xs, zs = xs[m], zs[m]
    return np.column_stack([xs, zs, np.zeros(len(xs))])


def solve_shore(lms, ctx, isl, items):
    """D1：沿岸三座地標（駁二、大港橋、流行音樂中心）的位置。依真實順序（沿三者真實座標的主軸）排列，佔地圓互不重疊，
    總成本（離真實座標的距離加方向代理違規）最小。中間那座枚舉候選，兩端各取與它相容的最佳者，再核對兩端互相相容。
    候選圓心須在沿岸帶（離岸線 <= 半徑 + SHORE_HUG）、自己的可放區（區塊內部，可進入相鄰街廓）。放定後三座皆 fixed。"""
    sh = [a for k in SHORE_LMS for a in lms if a['landmark_key'] == k]
    if len(sh) < 2:
        return None, []
    blk = unary_union([ctx.inner[b] for b in range(len(ctx.blocks))])
    cands = []
    for a in sh:
        c = coastal_cands(a, ctx, isl, blk, 0.05, SHORE_RAIL_PAD) if a['landmark_key'] in COASTAL else None
        c = np.array(c, dtype=float) if c else shore_cands(a, ctx, isl, blk)
        if a['landmark_key'] in COASTAL and len(c):
            d = shapely.distance(isl['face'].boundary, shapely.points(c[:, :2]))
            c = c[d <= a['footprint'] / 2 + SHORE_HUG]
        if not len(c):
            raise SystemExit('沿岸地標 %s 沒有候選位置' % a['landmark_key'])
        cands.append(c)
    # 沿岸順序：沿三者真實座標的主軸（岸線在這一帶的走向）排序，顯示圓心在同一軸上的順序不可反
    raws = np.array([a['raw'] for a in sh])
    ctr = raws.mean(axis=0)
    w, v = np.linalg.eigh(np.cov((raws - ctr).T))
    u = v[:, int(np.argmax(w))]
    order = [int(i) for i in np.argsort((raws - ctr) @ u, kind='stable')]
    near = []
    for a in sh:
        ax, az = a['raw']
        lst = []
        for r in items:
            if r is a or r['featured']:
                continue
            rx, rz = r['raw'][0] - ax, r['raw'][1] - az
            rd = math.hypot(rx, rz)
            if LY.TIE < rd <= LY.NEAR_REAL:
                lst.append((r['raw'][0], r['raw'][1], rx / rd, rz / rd))
        near.append(lst)
    costs = []
    for a, c, lst in zip(sh, cands, near):
        cost = np.hypot(c[:, 0] - a['raw'][0], c[:, 1] - a['raw'][1])
        for rx0, rz0, ux, uz in lst:
            vx, vz = rx0 - c[:, 0], rz0 - c[:, 1]
            n = np.hypot(vx, vz)
            cost = cost + SHORE_C4_W * ~((n > 1e-6) & ((vx * ux + vz * uz) >= LM_COS_MARGIN * n))
        costs.append(cost)
    pj = [c[:, :2] @ u for c in cands]

    def need(i, j):
        return (sh[i]['footprint'] + sh[j]['footprint']) / 2 + SHORE_GAP

    sols = []
    if len(sh) == 3:
        f, m, l = order
        allf, alll = np.arange(len(cands[f])), np.arange(len(cands[l]))
        for k in range(len(cands[m])):
            okf = allf[(np.hypot(cands[m][k, 0] - cands[f][:, 0], cands[m][k, 1] - cands[f][:, 1]) >= need(f, m)) & (pj[m][k] > pj[f])]
            okl = alll[(np.hypot(cands[l][:, 0] - cands[m][k, 0], cands[l][:, 1] - cands[m][k, 1]) >= need(m, l)) & (pj[l] > pj[m][k])]
            if not len(okf) or not len(okl):
                continue
            of = okf[np.argsort(costs[f][okf], kind='stable')][:60]
            ol = okl[np.argsort(costs[l][okl], kind='stable')][:60]
            hit = None
            for i in of:
                for j in ol:
                    tot = costs[m][k] + costs[f][i] + costs[l][j]
                    if hit is not None and tot >= hit[0]:
                        continue
                    if math.hypot(cands[l][j, 0] - cands[f][i, 0], cands[l][j, 1] - cands[f][i, 1]) >= need(f, l):
                        hit = (tot, {f: int(i), m: k, l: int(j)})
            if hit:
                sols.append(hit)
    else:
        f, l = order
        for i in range(len(cands[f])):
            ok = np.arange(len(cands[l]))
            ok = ok[(np.hypot(cands[l][:, 0] - cands[f][i, 0], cands[l][:, 1] - cands[f][i, 1]) >= need(f, l)) & (pj[l] > pj[f][i])]
            if len(ok):
                j = int(ok[np.argmin(costs[l][ok])])
                sols.append((costs[f][i] + costs[l][j], {f: i, l: j}))
    if not sols:
        raise SystemExit('沿岸地標 %s 找不到互不重疊且順序正確的位置' % ', '.join(a['landmark_key'] for a in sh))
    sols.sort(key=lambda q: (round(float(q[0]), 6), sorted(q[1].items())))
    # 空間去重：中間那座（兩座時取第一座）離已選方案 SHORE_DEDUP 以內、且兩端也近的略過
    pick = []
    for tot, asg in sols:
        pts = {idx: cands[idx][kk, :2] for idx, kk in asg.items()}
        if all(any(math.hypot(*(pts[idx] - q[2][idx])) >= SHORE_DEDUP for idx in pts) for q in pick):
            pick.append((tot, asg, pts))
            if len(pick) >= SHORE_TRIES:
                break
    return sh, [{idx: tuple(float(v) for v in cands[idx][kk]) for idx, kk in asg.items()} for _, asg, _ in pick]


def apply_shore(sh, sol, ctx):
    for idx, (x, z, rot) in sol.items():
        a = sh[idx]
        a['wx'], a['wz'] = x, z
        if a['landmark_key'] in COASTAL:
            a['rot'] = rot
        a['fixed'] = True
        a['shore'] = True
        a['relax'] = 2
        a['alt'] = ctx.block_of(x, z) != a['blk']


REPAIR_ROUNDS = 8
LM_COS_MARGIN = 0.3   # 代理篩選：真實方向與顯示方向夾角餘弦的下限（檢查本身的門檻是 > 0）
LM_SHRINK_STEP = 0.1
LM_ANGLE_OK = 45.0    # 修正結果的最大夾角（度）不超過這個值就不再找更好的
LM_SHRINK_W = 1.5     # 候選成本：佔地每縮小 1 單位，相當於圓心多離真實座標 1.5 單位
LM_DEDUP = 0.4        # 候選去重距離
LM_TRIES = 30         # 每座地標每輪最多試排幾個候選
NO_REPAIR = set(PL.get('no_repair', []))   # 尺寸維持現狀、不在修正流程內改動的地標（尺寸尚待 User 決定）


def landmark_c4_worst(lms, items):
    """地標相關配對（真實距離 TIE 到 NEAR_REAL）中，真實向量與顯示向量的最大夾角（度）"""
    w = 0.0
    for a in lms:
        for b in items:
            if b is a or (b['featured'] and b['id'] < a['id']):
                continue
            rx, rz = b['raw'][0] - a['raw'][0], b['raw'][1] - a['raw'][1]
            rd = math.hypot(rx, rz)
            dx, dz = b['wx'] - a['wx'], b['wz'] - a['wz']
            dd = math.hypot(dx, dz)
            if LY.TIE < rd <= LY.NEAR_REAL and dd > 1e-9:
                w = max(w, math.degrees(math.acos(max(-1.0, min(1.0, (rx * dx + rz * dz) / (rd * dd))))))
    return w


def landmark_c4_bad(lms, items, cos_min=0.0):
    """地標（以佔地圓心為參考點）與同區其他點（一般店家、其他地標）的 C4 違規：真實距離 TIE 到 NEAR_REAL 之間，真實向量與顯示向量夾角餘弦 <= cos_min（0 即夾角 >= 90 度，是 C4 的門檻）。cos_min > 0 用來挑修正結果的好壞"""
    bad = []
    for a in lms:
        for b in items:
            if b is a or (b['featured'] and b['id'] < a['id']):
                continue
            rx, rz = b['raw'][0] - a['raw'][0], b['raw'][1] - a['raw'][1]
            rd = math.hypot(rx, rz)
            if not (LY.TIE < rd <= LY.NEAR_REAL):
                continue
            dx, dz = b['wx'] - a['wx'], b['wz'] - a['wz']
            if rx * dx + rz * dz <= cos_min * rd * math.hypot(dx, dz):
                bad.append((a, b))
    return bad


def landmark_candidates(a, lms, items, ctx, isl, margin):
    """違反 C4 的地標的候選（佔地、放寬等級、圓心），依 (代理違規數, 成本) 由好到壞排序。
    候選：佔地由目前值起逐級縮小、可放範圍逐級放寬後，範圍內的點，須與其他地標不重疊、與其他地標方向正確。
    代理違規數：真實距離 400 公尺內的每家店，以店的真實座標代替尚未排定的顯示位置，由候選圓心看出去的方向與真實方向夾角餘弦 < margin 的家數。
    成本：圓心離真實座標的距離 + LM_SHRINK_W × 佔地縮小量。代理只是粗篩，實際好壞由呼叫端重排店家後以 C4 判定。"""
    ax, az = a['raw']
    near = []
    for r in items:
        rx, rz = r['raw'][0] - ax, r['raw'][1] - az
        rd = math.hypot(rx, rz)
        if r is not a and LY.TIE < rd <= LY.NEAR_REAL:
            near.append((r, rx / rd, rz / rd))
    cur = a['footprint']
    lo = a['fp0'] * LANDMARK_MIN_RATIO
    levels = [cur]
    f = cur
    while f - LM_SHRINK_STEP >= lo - 1e-9:
        f = round(f - LM_SHRINK_STEP, 3)
        levels.append(f)
    r0 = a.get('relax', 0)
    out = []
    for fp in levels:
        for rl in range(r0, 3):
            a['footprint'] = fp
            landmark_region(a, ctx, isl, rl)
            c = a.get('cand')
            if c is None:
                reg = a['reg']
                if reg is None or reg.is_empty:
                    continue
                g = np.arange(-LM_REACH, LM_REACH + 1e-9, LM_STEP)
                xs, zs = np.meshgrid(ax + g, az + g)
                xs, zs = xs.ravel(), zs.ravel()
                m = shapely.contains_xy(reg, xs, zs)
                c = np.column_stack([xs[m], zs[m]])
            else:
                c = c[(c[:, 0] - ax) ** 2 + (c[:, 1] - az) ** 2 <= LM_REACH ** 2]
            if not len(c):
                continue
            ok = np.ones(len(c), dtype=bool)
            for b in lms:
                if b is not a:
                    ok &= np.hypot(c[:, 0] - b['wx'], c[:, 1] - b['wz']) >= (fp + b['footprint']) / 2 + LANDMARK_GAP
            c = c[ok]
            if not len(c):
                continue
            nv = np.zeros(len(c), dtype=int)
            for r, ux, uz in near:
                if r['featured']:
                    vx, vz = r['wx'] - c[:, 0], r['wz'] - c[:, 1]
                else:
                    vx, vz = r['raw'][0] - c[:, 0], r['raw'][1] - c[:, 1]
                n = np.hypot(vx, vz)
                nv += ~((n > 1e-6) & ((vx * ux + vz * uz) >= margin * n))
            cost = np.hypot(c[:, 0] - ax, c[:, 1] - az) + LM_SHRINK_W * (cur - fp)
            for k in range(len(c)):
                out.append((int(nv[k]), round(float(cost[k]), 4), fp, rl, round(float(c[k, 0]), 4), round(float(c[k, 1]), 4)))
    a['footprint'] = cur
    landmark_region(a, ctx, isl, r0)
    out.sort()
    # 空間去重：同佔地、同放寬等級下，離已選候選 LM_DEDUP 以內的略過
    picked = []
    for o in out:
        if all(not (o[2] == q[2] and o[3] == q[3] and math.hypot(o[4] - q[4], o[5] - q[5]) < LM_DEDUP) for q in picked):
            picked.append(o)
            if len(picked) >= LM_TRIES:
                break
    return picked


def solve_district(name, items, isl, ctx, stats, groups, foreign=()):
    """一個區的放置：地標、臨岸地標、一般店家（分類、解算、輸出欄位）。結果寫回 items 的記錄，統計累加到 stats、groups。
    foreign：同一座實體浮島上、已先放好的其他區的記錄（位置固定）。群組選位與地標方向修正都要與它們通過 C4x（跨區方向，各區 xform 相同，真實向量可直接比）"""
    foreign = list(foreign)
    for r in items:
        r['blk'] = ctx.block_of(*r['raw'])
    lms = [r for r in items if r['featured']]
    for a in lms:
        ar = ctx.address_road(a['address'], name, a['raw'][0], a['raw'][1], LY.A_REACH) if a['landmark_key'] not in COASTAL else None
        if ar:
            ch, okn, _ = ar
            a['A'] = (ch, okn, ch.project(*a['raw'])[2])
    init_landmarks(lms, ctx, isl)
    shore_sh, shore_sols = solve_shore(lms, ctx, isl, items)
    if shore_sols:
        apply_shore(shore_sh, shore_sols[0], ctx)
    while True:
        a = place_coastal([a for a in lms if not a.get('shore')], ctx, isl)
        if a is None:
            break
        if a['footprint'] - 0.1 < a['fp0'] * LANDMARK_MIN_RATIO:
            print('WARN %s 找不到臨岸位置，改以一般地標放置（不貼岸、不轉向）' % a['landmark_key'])
            break
        a['footprint'] = round(a['footprint'] - 0.1, 3)
        a['shrunk'] = True
    separate_landmarks(lms, ctx, isl)
    def run_layout():
        gen = [LY.It(r, r['address'], name) for r in items if not r['featured']]
        LY.classify(gen, ctx)
        fixed = [LY.landmark_item(a, a['A'][0], a['A'][1], a['A'][2], a['A'][0].project(*a['raw'])[0], a['blk']) for a in lms if a.get('A')]
        lay = LY.Layout(ctx, lms, gen, fixed, foreign)
        lay.solve()
        for it in lay.items:
            r = it.rec
            x, z = it.pos()
            r['wx'], r['wz'] = x, z
            r['scale'] = LY.scale_of(it.tier)
            r['pin'] = it.pin
            r['cls'] = it.cls
            r['road'] = it.chain.name if it.cls == 'A' else it.key
            r['chain'] = it.chain.id if it.cls == 'A' else None
            r['side'] = it.side if it.cls == 'A' else None
            r['demoted'] = it.demoted
            r['alt'] = it.alt
            r['flip'] = it.flip
            r['group'] = None
        for it in lay.items:
            if it.members and len(it.members) > 1:
                for m in it.members:
                    m.rec['group'] = 'g-' + it.id
        return lay

    if len(shore_sols) > 1:
        # D1：沿岸三座有多個可行方案時，各自實際排版一次，取地標方向（C4）違規最少、最大夾角最小、其次店家未解決最少、再次總位移最小者
        best = None
        for n, sol in enumerate(shore_sols):
            apply_shore(shore_sh, sol, ctx)
            lay_t = run_layout()
            sc = (len(landmark_c4_bad(lms, items + foreign)), round(landmark_c4_worst(lms, items + foreign), 1), len(lay_t.unresolved) + len(lay_t.failed), n)
            if os.environ.get('KH_DEBUG'):
                print('shore sol', n, sc, {shore_sh[i]['landmark_key']: (round(v[0], 2), round(v[1], 2)) for i, v in sol.items()}, [(a['id'][-4:], b['id'][-4:]) for a, b in landmark_c4_bad(lms, items + foreign)])
            if best is None or sc < best[0]:
                best = (sc, sol)
        apply_shore(shore_sh, best[1], ctx)
    lay = run_layout()
    # 地標也要通過 C4（真實距離 400 公尺內的配對，真實向量與顯示向量夾角 < 90 度）：違規的地標改位置或縮小佔地後重排一般店家，最多 REPAIR_ROUNDS 輪
    for rnd in range(REPAIR_ROUNDS):
        bad = landmark_c4_bad(lms, items + foreign)
        if not bad:
            break
        movers = []
        for a, b in bad:
            for m in (a, b):
                if m in lms and m not in movers and not m.get('fixed') and m['landmark_key'] not in NO_REPAIR:
                    movers.append(m)
        if not movers:
            break
        for m in sorted(movers, key=lambda r: r['id']):
            base = (len(landmark_c4_bad(lms, items + foreign)), round(landmark_c4_worst(lms, items + foreign), 1), len(lay.unresolved), len(lay.failed))
            st = (m['footprint'], m.get('relax', 0), m['wx'], m['wz'], m.get('shrunk'))
            best = None
            for nv, cost, fp, rl, x, z in landmark_candidates(m, lms, items, ctx, isl, LM_COS_MARGIN):
                m['footprint'] = fp
                landmark_region(m, ctx, isl, rl)
                m['wx'], m['wz'] = x, z
                lay2 = run_layout()
                got = (len(landmark_c4_bad(lms, items + foreign)), round(landmark_c4_worst(lms, items + foreign), 1), len(lay2.unresolved), len(lay2.failed))
                if got[2] <= base[2] and got[3] <= base[3] and got[:2] < base[:2] and (best is None or got[:2] < best[0][:2]):
                    best = (got, fp, rl, x, z)
                    if got[0] == 0 and got[1] <= LM_ANGLE_OK:
                        break
            if best:
                _, fp, rl, x, z = best
                m['footprint'] = fp
                landmark_region(m, ctx, isl, rl)
                m['relax'] = max(m.get('relax', 0), rl)
                m['wx'], m['wz'] = x, z
                if fp < m['fp0'] - 1e-9:
                    m['shrunk'] = True
                m['repaired'] = True
            else:
                m['footprint'], m['relax'], m['wx'], m['wz'], m['shrunk'] = st
                landmark_region(m, ctx, isl, m['relax'])
            lay = run_layout()
    stats['unresolved'] += [(name, a, b) for a, b in lay.unresolved]
    stats['failed'] += [(name, i) for i in lay.failed]
    stats['nocand'] += [a['id'] for a in lms if a.get('nocand')]
    stats['c4_left'] += [(a['id'], b['id']) for a, b in landmark_c4_bad(lms, items + foreign)]
    for it in lay.items:
        stats[it.cls] += 1
        stats['demoted'] += 1 if it.demoted else 0
    for it in lay.items:
        if it.members and len(it.members) > 1:
            groups.append({'id': 'g-' + it.id, 'island_id': isl['id'], 'members': [m.id for m in it.members]})
    for r in lms:
        r['scale'] = 1.0
    return lay


def main():
    t0 = time.time()
    seed = load(os.path.join(POI, 'seed.json'))
    scene = load(os.path.join(GEO, 'scene.json'))
    roads = load(os.path.join(GEO, 'scene-roads.json'))['roads']
    ov_path = os.path.join(POI, 'overrides.json')
    overrides = load(ov_path) if os.path.exists(ov_path) else {}
    islands = islands_from_scene(scene)

    placed = []
    unplaced = []
    for it in seed:
        o = overrides.get(it['id'])
        lat, lng = (o['lat'], o['lng']) if o else (it.get('lat'), it.get('lng'))
        if lat is None or lng is None:
            unplaced.append({'id': it['id'], 'name': it['name'], 'district': it['district'], 'reason': '沒有座標（seed 待人工定位）'})
            continue
        isl = islands.get(it['district'])
        if isl is None and ARCHIPELAGO:
            # 群島模式：district 為鄉名，依真實座標落在鄉內哪一塊決定區（皆不在時取最近塊）；之後以塊名當區名
            piece = pick_piece(it['district'], lat, lng, scene, islands)
            if piece:
                it = dict(it, district=piece)
                isl = islands[piece]
        if isl is None:
            unplaced.append({'id': it['id'], 'name': it['name'], 'district': it['district'], 'reason': '所屬行政區沒有島'})
            continue
        x, z = apply_xform(isl['xform'], *to_world(lat, lng))
        rec = {'id': it['id'], 'name': it['name'], 'kind': it['kind'], 'category': it['category'], 'model': it.get('model'),
               'landmark_key': it.get('landmark_key'), 'featured': bool(it.get('featured')), 'district': it['district'],
               'island_id': isl['id'], 'isl': isl['isl'], 'wx': x, 'wz': z, 'snapped': not isl['face'].contains(Point(x, z)),
               'raw': (x, z), 'override': bool(o), 'address': it.get('address') or ''}
        if rec['featured']:
            rec['footprint'] = LANDMARK_FOOTPRINT[rec['landmark_key']]
        placed.append(rec)

    by_island = {}
    for r in placed:
        by_island.setdefault(r['district'], []).append(r)
    ctxs = BL.build_islands(scene, roads, {islands[n]['id']: islands[n] for n in by_island})
    stats = {'A': 0, 'B': 0, 'demoted': 0, 'unresolved': [], 'failed': [], 'nocand': [], 'c4_left': [], 'c4x_left': []}
    groups = []
    solved = {}      # 實體浮島（isl）-> 已放好的各區記錄；同浮島後面的區要與它們通過 C4x
    for name in sorted(by_island):
        isl_no = islands[name]['isl']
        solve_district(name, by_island[name], islands[name], ctxs[islands[name]['id']], stats, groups, solved.get(isl_no, []))
        solved.setdefault(isl_no, []).extend(by_island[name])
    # C4x 總檢查：同一座浮島、不同區的配對（各區 xform 相同，真實向量直接比），真實距離 TIE 到 NEAR_REAL 之間，真實向量與顯示向量夾角必須 < 90 度
    for isl_no, recs in solved.items():
        for i, a in enumerate(recs):
            for b in recs[i + 1:]:
                if a['district'] == b['district']:
                    continue
                rx, rz = b['raw'][0] - a['raw'][0], b['raw'][1] - a['raw'][1]
                if LY.TIE < math.hypot(rx, rz) <= LY.NEAR_REAL and rx * (b['wx'] - a['wx']) + rz * (b['wz'] - a['wz']) <= 0:
                    stats['c4x_left'].append((a['id'], b['id']))

    for r in placed:
        r['moved_m'] = round(math.hypot(r['wx'] - r['raw'][0], r['wz'] - r['raw'][1]) * UNIT, 1)
        r['wx'] = round(r['wx'], 3)
        r['wz'] = round(r['wz'], 3)
    for g in groups:
        g['wx'], g['wz'] = next((r['wx'], r['wz']) for r in placed if r['id'] == g['members'][0])

    districts = []
    for name, isl in islands.items():
        items = by_island.get(name, [])
        districts.append({'name': name, 'island_id': isl['id'], 'island': isl['island'], 'isl': isl['isl'], 'count': len(items),
                          'food': sum(1 for r in items if r['kind'] == 'food'), 'spot': sum(1 for r in items if r['kind'] == 'spot'),
                          'bubble': isl['label']})

    keys = ['id', 'name', 'kind', 'category', 'model', 'landmark_key', 'featured', 'district', 'island_id', 'isl', 'wx', 'wz', 'snapped', 'moved_m', 'scale']
    pois = []
    for r in placed:
        o = {k: r[k] for k in keys}
        o['rx'], o['rz'] = round(r['raw'][0], 3), round(r['raw'][1], 3)
        if r['featured']:
            o['footprint'] = r['footprint']
            if 'rot' in r:
                o['rot'] = round(r['rot'], 4)
            if r.get('alt'):
                o['alt'] = True
        else:
            o['cls'], o['road'], o['chain'], o['side'] = r['cls'], r['road'], r['chain'], r['side']
            if r['pin']:
                o['pin'] = True
            if r['group']:
                o['group'] = r['group']
            if r['demoted']:
                o['demoted'] = True
            if r['alt']:
                o['alt'] = True
            if r['flip']:
                o['flip'] = True
        pois.append(o)
    out = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'source': 'data/poi/seed.json + data/poi/overrides.json',
        'unit_m': UNIT,
        'counts': {'seed': len(seed), 'placed': len(pois), 'snapped': sum(1 for r in placed if r['snapped']),
                   'unplaced': len(unplaced), 'featured': sum(1 for r in placed if r['featured']),
                   'A': stats['A'], 'B': stats['B'], 'demoted': stats['demoted'], 'pin': sum(1 for r in placed if r.get('pin')), 'groups': len(groups)},
        'districts': districts,
        'groups': groups,
        'pois': pois,
        'unplaced': unplaced,
    }
    path = os.environ.get('KH_POI_SCENE_OUT') or os.path.join(POI, 'poi-scene.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))

    gen = [r for r in placed if not r['featured']]
    print('poi-scene.json %d bytes, %.1fs' % (os.path.getsize(path), time.time() - t0))
    print('seed %d, placed %d (featured %d), unplaced %d' % (len(seed), len(pois), out['counts']['featured'], len(unplaced)))
    print('A class %d (demoted from A to B: %d), B class %d' % (stats['A'], stats['demoted'], stats['B']))
    bins = [(0, 50), (50, 150), (150, 300), (300, 600), (600, 1e9)]
    print('displacement m:', ', '.join('%s %d' % ('<50' if lo == 0 else ('>=600' if hi > 1e8 else '%d-%d' % (lo, hi)), sum(1 for r in placed if lo <= r['moved_m'] < hi)) for lo, hi in bins))
    tiers = {}
    for r in gen:
        k = 'pin' if r['pin'] else ('full' if r['scale'] >= 1.0 else 'small %.2f' % r['scale'])
        tiers[k] = tiers.get(k, 0) + 1
    print('general model tiers:', ', '.join('%s %d' % kv for kv in sorted(tiers.items())), '; groups %d (members %d)' % (len(groups), sum(len(g['members']) for g in groups)))
    print('landmarks shrunk:', ', '.join('%s %.2f->%.2f' % (r['landmark_key'], r['fp0'], r['footprint']) for r in placed if r.get('shrunk')) or 'none')
    print('landmarks pushed apart:', ', '.join(r['id'] for r in placed if r.get('pushed')) or 'none')
    print('coastal landmarks:', ', '.join('%s rot %.1f deg' % (r['landmark_key'], math.degrees(r['rot'])) for r in placed if 'rot' in r) or 'none')
    print('overrides applied:', ', '.join(r['id'] for r in placed if r['override']))
    far = sorted((r for r in placed if r['moved_m'] > 600), key=lambda r: -r['moved_m'])
    print('moved > 600 m: %d' % len(far))
    for r in far:
        print('  %s %s（%s）moved %.1f m cls=%s' % (r['id'], r['name'], r['district'], r['moved_m'], r.get('cls', 'landmark')))
    if stats['unresolved']:
        print('ERROR: unresolved overlapping pairs: %s' % stats['unresolved'])
    if stats['failed']:
        print('ERROR: A 類店家放不進自己的路旁（已降為 B）: %s' % stats['failed'])
    if stats['nocand']:
        print('ERROR: 沿路地標找不到合格位置: %s' % stats['nocand'])
    if stats['c4_left']:
        print('ERROR: 地標方向（C4）修不好: %s' % stats['c4_left'])
    if stats['c4x_left']:
        print('ERROR: 跨區方向（C4x）修不好: %s' % stats['c4x_left'])
    print('A class on adjacent block (alt): general %d, landmarks %d' % (sum(1 for r in gen if r.get('alt')), sum(1 for r in placed if r['featured'] and r.get('alt'))))
    print('unplaced:')
    for u in unplaced:
        print('  %s %s（%s）：%s' % (u['id'], u['name'], u['district'], u['reason']))
    return 1 if (stats['unresolved'] or stats['failed'] or stats['nocand'] or stats['c4_left'] or stats['c4x_left']) else 0


if __name__ == '__main__':
    sys.exit(main())
