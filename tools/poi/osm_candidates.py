# -*- coding: utf-8 -*-
"""OSM 候選景點：由 Overpass 抓縣內景點、美食、寺廟等具名要素，輸出 <data>/poi/candidates.json。
只含 OSM 標籤與座標，不含任何描述文字（summary 由人工或 AI 改寫）。

用法：CITY_DIR=cities/matsu python -X utf8 tools/poi/osm_candidates.py [--force]
快取：<data>/raw/osm/poi_candidates.json（存在即不連網，印 skip；--force 重抓）。
追加模式：--add <OSM 代號>:<category>（可重複，例 n5146823559:viewpoint）。不經 classify、不重排、不重抓：
  以 OSM API v0.6 取該物件（way 取節點外接框中心，與 Overpass out center 相同），存進 <data>/raw/osm/poi_candidates_add.json，
  讀現有 candidates.json，把尚未存在的代號附加在尾端後寫回；既有項目逐筆不變。一般模式重產時也把 _add 快取附加在尾端。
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


API = 'https://api.openstreetmap.org/api/0.6/'
ADD_KIND = {'cafe': 'food', 'restaurant': 'food'}


def parse_code(code):
    """'n123' -> ('node', 123)；way 為 w、relation 為 r（relation 不支援）。"""
    import re
    m = re.match(r'^([nw])(\d+)$', code)
    if not m:
        raise ValueError('不支援的 OSM 代號（只收 n、w 開頭）：%s' % code)
    return ('node' if m.group(1) == 'n' else 'way'), int(m.group(2))


def element_from_api(typ, oid, doc):
    """OSM API 回傳（node 的 .json 或 way 的 full.json）轉成 Overpass out center 形式的要素。"""
    els = doc.get('elements') or []
    if typ == 'node':
        for e in els:
            if e.get('type') == 'node' and e.get('id') == oid:
                return {'type': 'node', 'id': oid, 'lat': e['lat'], 'lon': e['lon'], 'tags': e.get('tags') or {}}
        raise ValueError('回傳中沒有 node %d' % oid)
    nodes = {e['id']: e for e in els if e.get('type') == 'node'}
    for e in els:
        if e.get('type') == 'way' and e.get('id') == oid:
            pts = [nodes[n] for n in e.get('nodes', []) if n in nodes]
            if not pts:
                raise ValueError('way %d 沒有節點座標' % oid)
            la = [p['lat'] for p in pts]
            lo = [p['lon'] for p in pts]
            return {'type': 'way', 'id': oid, 'center': {'lat': (min(la) + max(la)) / 2, 'lon': (min(lo) + max(lo)) / 2},
                    'tags': e.get('tags') or {}}
    raise ValueError('回傳中沒有 way %d' % oid)


def fetch_api_element(code, tries=3):
    typ, oid = parse_code(code)
    url = API + typ + '/' + str(oid) + ('/full.json' if typ == 'way' else '.json')
    for i in range(tries):
        time.sleep(1.2)
        r = subprocess.run(['curl', '-s', '-S', '--max-time', '60', '-A', UA, url], capture_output=True)
        try:
            return element_from_api(typ, oid, json.loads(r.stdout.decode('utf-8')))
        except Exception as ex:
            print('fail', url, str(ex)[:80])
            time.sleep(5 * (i + 1))
    sys.exit('giving up on ' + code)


def add_candidates(existing, add_elements, cats, townships):
    """把 add_elements 轉成候選並附加在 existing 尾端；已存在的 osm 代號不重複加入；既有項目不動。
    cats：{代號: category}。回傳新清單（existing 的物件原樣保留在前段）。"""
    out = list(existing)
    seen = {c.get('osm') for c in out}
    for e in add_elements:
        code = e['type'][0] + str(e['id'])
        if code in seen or code not in cats:
            continue
        pt = element_point(e)
        tags = e.get('tags') or {}
        if pt is None or not tags.get('name'):
            continue
        lat, lng = pt
        out.append({
            'osm': code,
            'name': tags['name'],
            'name_en': tags.get('name:en', ''),
            'kind': ADD_KIND.get(cats[code], 'spot'),
            'category': cats[code],
            'lat': round(lat, 6),
            'lng': round(lng, 6),
            'township': assign_township(lat, lng, townships),
            'tags': {k: tags[k] for k in TAG_KEYS if k in tags},
        })
        seen.add(code)
    return out


def load_add_cache(path):
    if not os.path.exists(path):
        return {'elements': [], 'cats': {}}
    with open(path, encoding='utf-8') as f:
        return json.load(f)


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


def main_add(C, specs):
    cats = {}
    for sp in specs:
        code, _, cat = sp.partition(':')
        if not cat:
            sys.exit('--add 格式為 <OSM 代號>:<category>：' + sp)
        parse_code(code)
        cats[code] = cat
    cp = os.path.join(C.RAW, 'poi_candidates_add.json')
    cache = load_add_cache(cp)
    have = {e['type'][0] + str(e['id']) for e in cache['elements']}
    for code in cats:
        if code not in have:
            cache['elements'].append(fetch_api_element(code))
    cache['cats'].update(cats)
    cache['fetched_at'] = time.strftime('%Y-%m-%dT%H:%M:%S%z')
    os.makedirs(C.RAW, exist_ok=True)
    with open(cp, 'w', encoding='utf-8') as f:
        json.dump(cache, f, ensure_ascii=False, indent=1)
    out = os.path.join(C.POI, 'candidates.json')
    with open(out, encoding='utf-8') as f:
        existing = json.load(f)
    with open(os.path.join(C.RAW, 'districts.json'), encoding='utf-8') as f:
        townships = township_polygons(json.load(f)['elements'])
    items = add_candidates(existing, cache['elements'], cache['cats'], townships)
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(items, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print('add candidates', len(existing), '->', len(items), out)


def main():
    import city as C
    if '--add' in sys.argv:
        specs = [sys.argv[i + 1] for i, a in enumerate(sys.argv[:-1]) if a == '--add']
        main_add(C, specs)
        return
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
    ac = load_add_cache(os.path.join(C.RAW, 'poi_candidates_add.json'))
    items = add_candidates(items, ac['elements'], ac['cats'], townships)
    os.makedirs(C.POI, exist_ok=True)
    out = os.path.join(C.POI, 'candidates.json')
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(items, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print('candidates', len(items), '->', out)


if __name__ == '__main__':
    main()
