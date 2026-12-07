# -*- coding: utf-8 -*-
"""讀 data/raw/osm/*.json，產出 data/geo/*.geojson 與 meta.json（局部公尺座標）。
用法：.venv/Scripts/python -X utf8 tools/geo/build_geo.py
"""
import json
import math
import os
import re
import sys
import time

from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon, box, mapping
from shapely.ops import linemerge, polygonize, unary_union

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city as C  # noqa: E402

ROOT = C.ROOT
RAW = C.RAW
OUT = C.GEO

LAT0, LNG0 = C.LAT0, C.LNG0
COS0 = C.COS0
S, W, N, E = C.CFG['osm']['bbox']
TOL_CORE = 5.0
TOL_DISTRICT = 30.0
MIN_WATER_AREA = 2000.0
MIN_LAND_AREA = 2000.0
NUM_PREFIX = C.CFG.get('theme_roads', {}).get('prefixes', []) if C.feature('theme_roads') else []
# 沒有主題道路時 NUM_RE 永不匹配（空字首的 ^()...$ 會匹配 '路'）
NUM_RE = re.compile(r'^(%s)[一二三四五六七八九]?路$' % '|'.join(NUM_PREFIX)) if NUM_PREFIX else re.compile(r'(?!)')
# 本島名：城市名去掉「市」「縣」尾字再加「本島」
MAINLAND_NAME = re.sub(r'[市縣]$', '', C.CFG['name']) + '本島'
LICENSE = '© OpenStreetMap contributors, ODbL'


def xy(lat, lon):
    return ((lon - LNG0) * COS0 * 111320.0, -(lat - LAT0) * 110574.0)


def load(name):
    with open(os.path.join(RAW, name + '.json'), encoding='utf-8') as f:
        return json.load(f)


def geom_pts(g):
    return [xy(p['lat'], p['lon']) for p in g]


BBOX = box(*[xy(S, W)[0], xy(N, W)[1], xy(S, E)[0], xy(S, W)[1]])  # minx, miny, maxx, maxy


def tag_props(t, extra=None):
    p = {}
    if t.get('name'):
        p['name'] = t['name']
    if t.get('name:en'):
        p['name:en'] = t['name:en']
    if extra:
        p.update(extra)
    return p


def osm_id(e):
    return '%s/%s' % (e['type'], e['id'])


def rings_from_members(e, roles):
    lines = []
    for m in e.get('members', []):
        if m['type'] == 'way' and m.get('role', '') in roles and m.get('geometry'):
            pts = geom_pts(m['geometry'])
            if len(pts) >= 2:
                lines.append(LineString(pts))
    return lines


def polys_from_lines(lines):
    if not lines:
        return []
    merged = unary_union(lines)
    return list(polygonize(merged))


def element_polygon(e):
    """way（閉合）或 multipolygon relation 轉 shapely 幾何，失敗回 None。"""
    try:
        if e['type'] == 'way':
            pts = geom_pts(e['geometry'])
            if len(pts) < 4 or pts[0] != pts[-1]:
                return None
            pg = Polygon(pts)
        else:
            outers = polys_from_lines(rings_from_members(e, ('outer', '')))
            inners = polys_from_lines(rings_from_members(e, ('inner',)))
            if not outers:
                return None
            pg = unary_union(outers)
            if inners:
                pg = pg.difference(unary_union(inners))
        if not pg.is_valid:
            pg = pg.buffer(0)
        return pg
    except Exception as ex:  # noqa
        print('polygon fail', osm_id(e), ex)
        return None


def polygon_parts(g):
    if g is None or g.is_empty:
        return []
    if g.geom_type == 'Polygon':
        return [g]
    if g.geom_type in ('MultiPolygon', 'GeometryCollection'):
        out = []
        for x in g.geoms:
            out.extend(polygon_parts(x))
        return out
    return []


def line_parts(g):
    if g is None or g.is_empty:
        return []
    if g.geom_type == 'LineString':
        return [g]
    if g.geom_type in ('MultiLineString', 'GeometryCollection'):
        out = []
        for x in g.geoms:
            out.extend(line_parts(x))
        return out
    return []


def rnd(v):
    return round(v + 0.0, 1)


def coords_round(c):
    if isinstance(c[0], (int, float)):
        return [rnd(c[0]), rnd(c[1])]
    return [coords_round(x) for x in c]


def feature(g, props):
    m = mapping(g)
    return {'type': 'Feature', 'properties': props,
            'geometry': {'type': m['type'], 'coordinates': coords_round(m['coordinates'])}}


def count_vertices(c):
    if isinstance(c[0], (int, float)):
        return 1
    return sum(count_vertices(x) for x in c)


def write_layer(name, features, note=''):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name + '.geojson')
    fc = {'type': 'FeatureCollection',
          'metadata': {'crs': 'local-meters', 'origin': {'lat0': LAT0, 'lng0': LNG0},
                       'x': '(lng-lng0)*cos(lat0)*111320', 'z': '-(lat-lat0)*110574',
                       'license': LICENSE},
          'features': features}
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(fc, f, ensure_ascii=False, separators=(',', ':'))
    verts = sum(count_vertices(x['geometry']['coordinates']) for x in features)
    return {'features': len(features), 'vertices': verts, 'bytes': os.path.getsize(path)}


def simp(g, tol):
    return g.simplify(tol, preserve_topology=True)


# ---------------------------------------------------------------- 水域
def build_water_geoms():
    data = load('water')['elements']
    items = []
    for e in data:
        t = e.get('tags', {})
        if t.get('water') == 'aquaculture' or t.get('landuse') == 'aquaculture':
            continue
        g = element_polygon(e)
        if g is None or g.is_empty:
            continue
        g = g.intersection(BBOX)
        is_sea = t.get('water') in ('sea', 'harbour') or 'harbour' in t or '港' in t.get('name', '')
        items.append((e, t, g, is_sea))
    return items


# ---------------------------------------------------------------- 陸地
def chain_coast(ways):
    by_start = {}
    for i, w in enumerate(ways):
        by_start.setdefault(w[0], []).append(i)
    ends = set(w[-1] for w in ways)
    used = set()
    chains = []

    def follow(i):
        pts = list(ways[i])
        used.add(i)
        while True:
            nxt = [j for j in by_start.get(pts[-1], []) if j not in used]
            if not nxt:
                break
            j = nxt[0]
            used.add(j)
            pts.extend(ways[j][1:])
            if pts[0] == pts[-1]:
                break
        return pts

    for i, w in enumerate(ways):
        if i not in used and w[0] not in ends:
            chains.append(follow(i))
    for i in range(len(ways)):
        if i not in used:
            chains.append(follow(i))
    return chains


def build_land(water_items):
    ways = []
    for e in load('coastline')['elements']:
        pts = geom_pts(e['geometry'])
        if len(pts) >= 2:
            ways.append(pts)
    chains = chain_coast(ways)
    lines = [LineString(c) for c in chains if len(c) >= 2]
    noded = unary_union(lines + [BBOX.exterior])
    faces = list(polygonize(noded))
    segs = []
    for c in chains:
        for a, b in zip(c[:-1], c[1:]):
            if a != b:
                segs.append((a, b))
    land = []
    for f in faces:
        if f.area < 1:
            continue
        votes = 0
        total = 0
        bd = f.boundary
        for a, b in segs:
            mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            if L < 3:
                continue
            if bd.distance(Point(mx, my)) > 0.05:
                continue
            dx, dy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
            # 局部公尺座標 z 向南，z = -north，故「地圖上的左側」(OSM 陸地側) 在 (x,z) 為右手側
            # OSM：陸地在前進方向左側（北為上）。北為 -z，左轉 = 向西/向北 -> (dy_north, -dx_east)
            # 以北向座標 (x, north=-z) 計算左法向 (-dn, dx)；換回 z：z' = -north'
            dn = -dy
            ln_x, ln_n = -dn, dx
            px, pz = mx + ln_x * 0.5, my - ln_n * 0.5
            total += 1
            if f.contains(Point(px, pz)):
                votes += 1
            if total >= 25:
                break
        if total and votes * 2 > total:
            land.append(f)
    land_u = unary_union(land)
    # 群島城市：海岸線陸地的面可能含鄉界以外的零碎陸地（例如對岸、外島），取陸地與鄉界聯集的交集
    if C.CFG['osm'].get('clip_land_to_districts'):
        geoms = [district_geom(e) for e in load('districts')['elements']]
        geoms = [g for g in geoms if g is not None]
        if geoms:
            land_u = land_u.intersection(unary_union(geoms))
    sea_water = [g for (_, _, g, is_sea) in water_items if is_sea]
    if sea_water:
        land_u = land_u.difference(unary_union(sea_water))
    return land_u


# ---------------------------------------------------------------- 道路
def build_roads():
    main = load('roads_main')['elements']
    # theme_roads 關閉的城市沒有 roads_num，略過
    num = load('roads_num')['elements'] if C.feature('theme_roads') else []
    seen = {}
    for e in main:
        seen[e['id']] = (e, False)
    # tertiary（含中正一路、建國二路等市區幹道）；核心 bbox 內全收；城市沒有此檔（查詢未列入）時略過
    if os.path.exists(os.path.join(RAW, 'roads_tertiary.json')):
        for e in load('roads_tertiary')['elements']:
            seen.setdefault(e['id'], (e, False))
    for e in num:
        name = e.get('tags', {}).get('name', '')
        if not NUM_RE.match(name):
            continue
        if e['id'] in seen:
            seen[e['id']] = (e, True)
        else:
            seen[e['id']] = (e, True)
    groups = {}
    for _, (e, is_num) in seen.items():
        t = e['tags']
        hw = t.get('highway', '')
        if hw.endswith('_link') and not is_num:
            continue
        pts = geom_pts(e['geometry'])
        if len(pts) < 2:
            continue
        key = (t.get('name', ''), hw, t.get('ref', ''), t.get('name:en', ''))
        groups.setdefault(key, []).append((LineString(pts), is_num))
    return groups


def merged_road_features(groups, tol):
    feats = []
    for (name, hw, ref, name_en), items in sorted(groups.items()):
        lines = [l for l, _ in items]
        is_num = any(n for _, n in items)
        m = linemerge(lines)
        for part in line_parts(m):
            part = part.intersection(BBOX)
            for p in line_parts(part):
                p = simp(p, tol)
                if p.length < 5:
                    continue
                props = {'name': name} if name else {}
                if name_en:
                    props['name:en'] = name_en
                props['highway'] = hw
                if ref:
                    props['ref'] = ref
                if is_num:
                    props['num_road'] = NUM_RE.match(name).group(1)
                feats.append(feature(p, props))
    return feats


# ---------------------------------------------------------------- 軌道與車站
def line_code(t):
    ref = t.get('ref', '')
    name = t.get('name', '')
    if ref in ('R', 'O', 'C'):
        return ref
    if '紅線' in name:
        return 'R'
    if '橘線' in name:
        return 'O'
    if '輕軌' in name:
        return 'C'
    return None


def build_rail(tol):
    if not C.feature('transit'):
        return []
    rel = load('rail_routes')['elements']
    per_line = {}
    names = {}
    for e in rel:
        if e['type'] != 'relation':
            continue
        t = e['tags']
        code = line_code(t)
        if not code:
            continue
        names.setdefault(code, t.get('name', '').split(' (')[0].split(' ')[0])
        for m in e.get('members', []):
            if m['type'] == 'way' and m.get('role', '') == '' and m.get('geometry'):
                per_line.setdefault(code, {})[m['ref']] = LineString(geom_pts(m['geometry']))
    feats = []
    for code in ('R', 'O', 'C'):
        ways = list(per_line.get(code, {}).values())
        if not ways:
            continue
        m = linemerge(ways)
        for part in line_parts(m):
            for p in line_parts(part):  # 軌道不裁切，紅線北端延伸到南岡山
                p = simp(p, tol)
                feats.append(feature(p, {'line': code, 'name': names.get(code, ''),
                                         'colour': {'R': '#FF0000', 'O': '#FFA500', 'C': '#80B352'}[code]}))
    return feats


STATION_REF = re.compile(r'^(R|RK|O|OT|C)\d+[A-Z]?$')


def build_stations():
    if not C.feature('transit'):
        return []
    els = load('stations')['elements']
    seen = {}
    # railway=station 優先於 railway=stop（同站號只留一個）
    els = sorted([e for e in els if e['type'] == 'node'],
                 key=lambda e: 0 if e.get('tags', {}).get('railway') == 'station' else 1)
    for e in els:
        t = e.get('tags', {})
        refs = [r.strip() for r in re.split(r'[;,/]', t.get('ref', '') + ';' + t.get('railway:ref', ''))]
        refs = [r for r in refs if STATION_REF.match(r)]
        if not refs:
            continue
        x, z = xy(e['lat'], e['lon'])
        for r in refs:
            code = r[0]  # OT1（大寮）歸橘線、RK1（岡山車站）歸紅線
            key = (code, r)
            if key in seen:
                continue
            props = {'name': t.get('name', '')}
            if t.get('name:en'):
                props['name:en'] = t['name:en']
            props['line'] = code
            props['ref'] = r
            props['osm'] = osm_id(e)
            seen[key] = feature(Point(x, z), props)
    feats = sorted(seen.values(), key=lambda f: (f['properties']['line'],
                                                 int(re.sub(r'\D', '', f['properties']['ref']) or 0),
                                                 f['properties']['ref']))
    return feats


# ---------------------------------------------------------------- 行政區
def district_geom(e):
    """行政區 relation 的原始（未簡化）幾何；沒有外環回 None。"""
    outers = polys_from_lines(rings_from_members(e, ('outer', '')))
    inners = polys_from_lines(rings_from_members(e, ('inner',)))
    if not outers:
        return None
    g = unary_union(outers)
    if inners:
        g = g.difference(unary_union(inners))
    if not g.is_valid:
        g = g.buffer(0)
    return g


def build_districts(tol):
    els = load('districts')['elements']
    feats = []
    for e in els:
        t = e.get('tags', {})
        g = district_geom(e)
        if g is None:
            print('district without geometry', t.get('name'))
            continue
        area_km2 = g.area / 1e6
        c = g.representative_point() if False else g.centroid
        g2 = simp(g, tol)
        if g2.is_empty:
            g2 = g
        props = tag_props(t, {'osm': osm_id(e), 'admin_level': t.get('admin_level'),
                              'centroid': [rnd(c.x), rnd(c.y)], 'area_km2': round(area_km2, 2)})
        feats.append(feature(g2, props))
    feats.sort(key=lambda f: f['properties'].get('name', ''))
    return feats


# ---------------------------------------------------------------- 主程式
def main():
    t0 = time.time()
    report = {}
    water_items = build_water_geoms()
    land = build_land(water_items)

    def poly_feats(parts, props_fn, tol, min_area):
        out = []
        for p in parts:
            s = simp(p, tol)
            if s.is_empty:
                continue
            for q in polygon_parts(s):
                if q.area >= min_area:
                    out.append(feature(q, props_fn(q)))
        return out

    # land：旗津判定（以簡化前的原始多邊形判斷，再簡化輸出）
    handmade = C.CFG.get('layout', {}).get('mode') == 'handmade'
    qijin_pt = Point(*xy(22.59, 120.28))
    parts = polygon_parts(land)
    big = max(parts, key=lambda p: p.area)
    land_feats = []
    for p in parts:
        if not handmade:
            # 群島城市：每塊陸地都是島，名稱由 propose_groups.py 依 OSM islands 決定
            props = {'kind': 'island', 'osm': 'derived/natural=coastline'}
        elif p is big:
            props = {'name': MAINLAND_NAME, 'kind': 'mainland', 'osm': 'derived/natural=coastline'}
        elif p.distance(qijin_pt) < 800:
            props = {'name': '旗津', 'name:en': 'Cijin', 'kind': 'island', 'osm': 'derived/natural=coastline'}
        else:
            props = {'kind': 'islet', 'osm': 'derived/natural=coastline'}
        if p.area < MIN_LAND_AREA:
            continue
        for q in polygon_parts(simp(p, TOL_CORE)):
            land_feats.append(feature(q, dict(props)))

    water_feats = []
    for e, t, g, is_sea in water_items:
        kind = t.get('water') or t.get('waterway') or t.get('landuse') or t.get('harbour') or 'water'
        for q in polygon_parts(g):
            s = simp(q, TOL_CORE)
            for r in polygon_parts(s):
                if q.area >= MIN_WATER_AREA and not r.is_empty:
                    water_feats.append(feature(r, tag_props(t, {'kind': kind, 'osm': osm_id(e)})))
    # 同一水體被 bbox 切成多塊時，每塊各自判面積；面積用原始（簡化前）幾何
    road_groups = build_roads()
    tol_roads = TOL_CORE
    road_feats = merged_road_features(road_groups, tol_roads)
    r_info = write_layer('roads-core', road_feats)
    while r_info['bytes'] > 4 * 1024 * 1024 and tol_roads < 20:
        tol_roads += 2.0
        road_feats = merged_road_features(road_groups, tol_roads)
        r_info = write_layer('roads-core', road_feats)
    report['roads-core'] = dict(r_info, tolerance_m=tol_roads)

    report['land-core'] = dict(write_layer('land-core', land_feats), tolerance_m=TOL_CORE)
    report['water-core'] = dict(write_layer('water-core', water_feats), tolerance_m=TOL_CORE,
                                min_area_m2=MIN_WATER_AREA)
    rail_feats = build_rail(TOL_CORE)
    report['rail-core'] = dict(write_layer('rail-core', rail_feats), tolerance_m=TOL_CORE)
    st_feats = build_stations()
    report['stations-core'] = write_layer('stations-core', st_feats)
    d_feats = build_districts(TOL_DISTRICT)
    report['districts'] = dict(write_layer('districts', d_feats), tolerance_m=TOL_DISTRICT)

    total = sum(v['bytes'] for v in report.values())
    endpoints = {}
    fetched = {}
    for fn in sorted(os.listdir(RAW)):
        if fn.endswith('.json'):
            d = load(fn[:-5])
            endpoints[fn[:-5]] = d.get('endpoint')
            fetched[fn[:-5]] = d.get('fetched_at')
    meta = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'osm_fetched_at': fetched,
        'overpass_endpoints': endpoints,
        'bbox_core': {'south': S, 'west': W, 'north': N, 'east': E},
        'coordinate_system': {
            'type': 'local-meters',
            'origin': {'lat0': LAT0, 'lng0': LNG0},
            'x': 'x = (lng - lng0) * cos(radians(lat0)) * 111320  (east +)',
            'z': 'z = -(lat - lat0) * 110574  (north is -z)',
            'rounding_m': 0.1,
            'note': '輸出檔只含局部公尺座標，不含 WGS84 原始座標；Feature 座標為 [x, z]。'},
        'notes': C.CFG.get('meta_notes') or [
            'districts 的 area_km2 為 OSM 行政區界多邊形面積（含海域部分），非純陸地面積。',
            'water-core 排除養殖魚塭（water=aquaculture）；港口、漁港（water=sea/harbour）同時從 land-core 扣除。',
        ],
        'layers': report,
        'total_bytes': total,
        'license': LICENSE,
    }
    with open(os.path.join(OUT, 'meta.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    print('layers:', {k: (v['features'], v['vertices'], v['bytes']) for k, v in report.items()})
    print('total bytes', total, 'elapsed %.1fs' % (time.time() - t0))


if __name__ == '__main__':
    main()
