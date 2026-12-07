# -*- coding: utf-8 -*-
"""OSM 候選景點：由 Overpass 抓縣內景點、美食、寺廟等具名要素，輸出 <data>/poi/candidates.json。
只含 OSM 標籤與座標，不含任何描述文字（summary 由人工或 AI 改寫）。

用法：CITY_DIR=cities/matsu python -X utf8 tools/poi/osm_candidates.py [--force]
快取：<data>/raw/osm/poi_candidates.json（存在即不連網，印 skip；--force 重抓）。
環境變數：OVERPASS_ENDPOINTS（逗號分隔，依序輪換）、OVERPASS_MAX_TIME（curl 逾時秒，預設 300）、OVERPASS_GAP（請求間隔秒，預設 2）。
HTTP 一律透過 curl 子行程（不用 urllib、ssl、hashlib）。
"""
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'geo'))

from http_ua import http_ua  # noqa: E402
UA = http_ua()
ENDPOINTS = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass-api.de/api/interpreter',
]
HDR = '[out:json][timeout:240];'

# 類別對照（依序比對，先中者勝）：(類別, 種類, 判定函式)
CATEGORY_RULES = [
    ('museum', 'spot', lambda t: t.get('tourism') == 'museum'),
    ('viewpoint', 'spot', lambda t: t.get('tourism') == 'viewpoint' or t.get('natural') in ('peak', 'cape')),
    ('beach', 'spot', lambda t: t.get('natural') == 'beach'),
    ('historic', 'spot', lambda t: 'historic' in t),
    ('temple', 'spot', lambda t: t.get('amenity') == 'place_of_worship'),
    ('landmark', 'spot', lambda t: t.get('tourism') in ('attraction', 'artwork', 'gallery')),
    ('cafe', 'food', lambda t: t.get('amenity') == 'cafe'),
    ('restaurant', 'food', lambda t: t.get('amenity') in ('restaurant', 'fast_food')),
]
TAG_KEYS = ('tourism', 'historic', 'amenity', 'natural')


def build_query(area, city_level):
    return (HDR + 'area["name"="%s"]["admin_level"="%s"]->.a;'
            '(nwr["tourism"~"^(attraction|museum|viewpoint|artwork|gallery)$"](area.a);'
            'nwr["historic"](area.a);'
            'nwr["amenity"~"^(restaurant|cafe|fast_food|place_of_worship)$"](area.a);'
            'nwr["natural"~"^(beach|peak|cape)$"]["name"](area.a););out tags center;') % (area, city_level)


def classify(tags):
    """回傳 (類別, 種類)，不屬任何類別回 None。"""
    for cat, kind, test in CATEGORY_RULES:
        if test(tags):
            return cat, kind
    return None


def element_point(e):
    """node 取 lat/lon，way、relation 取 center；沒有座標回 None。"""
    if e.get('type') == 'node' and 'lat' in e and 'lon' in e:
        return e['lat'], e['lon']
    c = e.get('center')
    if c and 'lat' in c and 'lon' in c:
        return c['lat'], c['lon']
    return None


def township_polygons(district_elements):
    """鄉 relation 的 outer 路段組成多邊形；回傳 [(鄉名, shapely 幾何)]，依鄉名排序。"""
    from shapely.geometry import LineString
    from shapely.ops import polygonize, unary_union
    out = []
    for e in district_elements:
        if e.get('type') != 'relation' or 'name' not in e.get('tags', {}):
            continue
        lines = []
        for m in e.get('members', []):
            if m.get('type') == 'way' and m.get('role', '') in ('outer', '') and m.get('geometry'):
                pts = [(p['lon'], p['lat']) for p in m['geometry']]
                if len(pts) >= 2:
                    lines.append(LineString(pts))
        if not lines:
            continue
        polys = list(polygonize(unary_union(lines)))
        if polys:
            out.append((e['tags']['name'], unary_union(polys)))
    out.sort(key=lambda x: x[0])
    return out


def assign_township(lat, lng, townships):
    """點在哪個鄉界內；都不在時取最近鄉。townships 為 [(鄉名, 幾何)]。"""
    from shapely.geometry import Point
    pt = Point(lng, lat)
    for name, geom in townships:
        if geom.contains(pt):
            return name
    best, best_d = None, None
    for name, geom in townships:
        d = geom.distance(pt)
        if best_d is None or d < best_d:
            best, best_d = name, d
    return best


def build_candidates(elements, townships):
    """OSM 要素清單轉候選清單；無 name 或無座標或不屬任何類別者略過。輸出依鄉、類別、名稱、osm 編號排序。"""
    items = []
    for e in elements:
        tags = e.get('tags') or {}
        name = tags.get('name')
        if not name:
            continue
        pt = element_point(e)
        if pt is None:
            continue
        cl = classify(tags)
        if cl is None:
            continue
        lat, lng = pt
        items.append({
            'osm': e['type'][0] + str(e['id']),
            'name': name,
            'name_en': tags.get('name:en', ''),
            'kind': cl[1],
            'category': cl[0],
            'lat': round(lat, 6),
            'lng': round(lng, 6),
            'township': assign_township(lat, lng, townships),
            'tags': {k: tags[k] for k in TAG_KEYS if k in tags},
        })
    items.sort(key=lambda x: (x['township'] or '', x['category'], x['name'], x['osm']))
    return items


def fetch_raw(query, endpoints, gap, max_time, tmp):
    for attempt in range(6):
        ep = endpoints[attempt % len(endpoints)]
        time.sleep(gap)
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(query)
        r = subprocess.run(['curl', '-s', '-S', '--max-time', max_time, '-A', UA, '-X', 'POST',
                            '--data-urlencode', 'data@' + tmp, ep], capture_output=True)
        try:
            j = json.loads(r.stdout.decode('utf-8'))
            if 'elements' in j and not str(j.get('remark', '')).startswith('runtime error'):
                return ep, j
            print('bad response', ep, str(j.get('remark', ''))[:100])
        except Exception as ex:
            print('fail', ep, r.returncode, str(ex)[:80], r.stdout[:100])
        time.sleep(max(5, gap))
    sys.exit('giving up on poi_candidates')


def main():
    import city as C
    cache = os.path.join(C.RAW, 'poi_candidates.json')
    osm = C.CFG['osm']
    force = '--force' in sys.argv
    if os.path.exists(cache) and not force:
        print('skip poi_candidates')
    else:
        os.makedirs(C.RAW, exist_ok=True)
        endpoints = ENDPOINTS
        if os.environ.get('OVERPASS_ENDPOINTS'):
            endpoints = [e.strip() for e in os.environ['OVERPASS_ENDPOINTS'].split(',') if e.strip()]
        tmp = os.path.join(C.RAW, '_query_poi.txt')
        ep, j = fetch_raw(build_query(osm['area'], osm['city_level']), endpoints,
                          float(os.environ.get('OVERPASS_GAP', '2')), os.environ.get('OVERPASS_MAX_TIME', '300'), tmp)
        with open(cache, 'w', encoding='utf-8') as f:
            json.dump({'endpoint': ep, 'fetched_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
                       'osm3s': j.get('osm3s'), 'elements': j['elements']}, f, ensure_ascii=False)
        if os.path.exists(tmp):
            os.remove(tmp)
        print('ok poi_candidates', len(j['elements']), 'elements via', ep)
    with open(cache, encoding='utf-8') as f:
        elements = json.load(f)['elements']
    with open(os.path.join(C.RAW, 'districts.json'), encoding='utf-8') as f:
        townships = township_polygons(json.load(f)['elements'])
    if not townships:
        sys.exit('districts.json 沒有可用的鄉界')
    items = build_candidates(elements, townships)
    os.makedirs(C.POI, exist_ok=True)
    out = os.path.join(C.POI, 'candidates.json')
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(items, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print('candidates', len(items), '->', out)


if __name__ == '__main__':
    main()
