# -*- coding: utf-8 -*-
"""合併 research 目錄下所有 area*.json（依數字排序）、地理編碼（Nominatim，經 curl）、產出 data/poi/seed.json 與 merge-report.md。
用法（專案根目錄）：.venv/Scripts/python -X utf8 tools/poi/merge_poi.py
地理編碼結果快取於 data/raw/geocode-cache.json，已快取的查詢不再發請求。
資料來源 © OpenStreetMap contributors, ODbL（Nominatim 地理編碼）。
"""
import collections
import json
import math
import os
import re
import subprocess
import sys
import time

from shapely.geometry import LineString, Point, shape
from shapely.ops import linemerge, unary_union

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
RESEARCH = os.path.join(C.POI, 'research')
GEO = C.GEO
CACHE_PATH = os.path.join(C.DATA, 'raw', 'geocode-cache.json')
SEED_PATH = os.path.join(C.POI, 'seed.json')
REPORT_PATH = os.path.join(C.POI, 'merge-report.md')
OVERRIDES_PATH = os.path.join(C.POI, 'overrides.json')
RESEARCH_CFG = C.CFG.get('research', {})   # city.config.json 的 research 區段：featured 地標代號與替代查詢詞

LAT0, LNG0 = C.LAT0, C.LNG0
COS0 = C.COS0
from http_ua import http_ua  # noqa: E402
UA = http_ua()
NOMINATIM = 'https://nominatim.openstreetmap.org/search'
MIN_INTERVAL = 1.1
MAX_REQUESTS = 400
STATION_MAX_M = 3000.0



def discover_areas(research=None):
    research = RESEARCH if research is None else research
    if not os.path.isdir(research):   # 公開版不附研究工作檔：目錄不存在時視為沒有分區
        return []
    names = [f[:-5] for f in os.listdir(research) if re.match(r'^area\d+\.json$', f)]
    return sorted(names, key=lambda n: int(n[4:]))


AREAS = discover_areas()

# category -> 3D 類別模型代碼（12 種：stall shop cafe icecart temple park tower museum market beach mountain oldstreet）
MODEL_MAP = {
    # food
    'breakfast': 'shop',
    'snack': 'stall',
    'noodle': 'stall',
    'rice': 'shop',
    'seafood': 'shop',
    'hotpot': 'shop',
    'dessert': 'cafe',
    'ice': 'icecart',
    'cafe': 'cafe',
    'drink': 'stall',
    'bakery': 'shop',
    'restaurant': 'shop',
    # spot
    'landmark': 'tower',
    'museum': 'museum',
    'art': 'museum',
    'park': 'park',
    'temple': 'temple',
    'historic': 'oldstreet',
    'beach': 'beach',
    'viewpoint': 'mountain',
    'market': 'market',
    'nightmarket': 'market',
    'shopping': 'shop',
    'nature': 'park',
}
FOOD_CATS = ['breakfast', 'snack', 'noodle', 'rice', 'seafood', 'hotpot', 'dessert', 'ice', 'cafe', 'drink', 'bakery', 'restaurant']
SPOT_CATS = ['landmark', 'museum', 'art', 'park', 'temple', 'historic', 'beach', 'viewpoint', 'market', 'nightmarket', 'shopping', 'nature']

# featured 地標的手工建模代號（slug 去掉 aN- 前綴後的預設值可被此表覆寫）
LANDMARK_KEYS = dict(RESEARCH_CFG.get('landmark_keys', {}))


# 店名查不到或只命中路名時的替代查詢詞（slug -> 查詢列表），僅用於 featured 地標，仍須通過同區驗證
ALT_QUERIES = dict(RESEARCH_CFG.get('alt_queries', {}))


# ------------------------------------------------------------ 模糊去重
NAME_SUFFIXES = ['休閒農場', '農場', '服務區', '園區', '公園', '老店', '本店', '總店', '遊憩區']

# 已下架：slug -> 原 id（維護者決定 D7，2026-10-27）。研究檔已刪除該筆；號碼保留不重用，不得出現在 seed
RETIRED = {
    'a7-yonshin-fengcha-tongmeng': 'kh-0343',
    # 2026-10-28 維護者決定：歇業和不確定是否歇業的店都移除；研究檔保留、merge 時排除
    'a5-fengyuan-xiaolongbao': 'kh-0233',  # 地圖平台標示永久歇業
    'a2-modou-solo-hotpot': 'kh-0078',     # 地圖平台標示永久歇業
    'a4-yezhuan-yakiniku': 'kh-0195',      # 地圖平台標示永久歇業
    'a1-pepper-fish-noodle': 'kh-0037',    # 原址已換店
    'a1-aihe-dumpling': 'kh-0041',         # 原址已換店
    'a12-yeh-ting-tea': 'kh-0447',         # 查無此店
    'a5-huayu-penghu-bbq': 'kh-0256',      # 查無此店
    # 2026-11-01 維護者決定（F28）：移除老牌周燒肉飯：興中二路 118 號白天是否為老牌周只有單一來源；投稿新增的店，號碼同樣不重用
    'u-lao-pai-zhou-shao-rou-fan-0500': 'kh-0500',
    # 2026-11-04 維護者決定（D16）：移除芙悅軒：麗尊酒店 8 月熄燈，原址停止營業，新址未公布
    'a2-fuyuexuan-dimsum': 'kh-0071',
}

# 明確對照表：規則抓不到、但經人工確認為同一地點的 (slug_a, slug_b, 理由)；目前無
DEDUP_PAIRS = []


def norm_name(s):
    """去掉括號內文字、空白、標點與常見後綴後的比對用名稱。"""
    s = re.sub(r'[（(][^）)]*[）)]', '', s)
    s = re.sub(r'[\s\W_]+', '', s).lower()
    for suf in NAME_SUFFIXES:
        s = s.replace(suf, '')
    return s


def addr_trunk(a):
    a = re.sub(r'[（(].*', '', a)
    m = re.match(r'^.*?[縣市].*?[區鄉鎮市](.*?[路街道](?:[一二三四五六七八九十]+段)?)', a)
    return m.group(1) if m else a


def door_no(a):
    m = re.search(r'(\d+(?:[之\-]\d+)?)號', re.sub(r'[（(].*', '', a))
    return m.group(1).replace('-', '之') if m else None


def fuzzy_match(r, s):
    """回傳判定為重複的理由，否則 None。r、s 同區才比。"""
    if r['district'] != s['district']:
        return None
    n1, n2 = norm_name(r['name']), norm_name(s['name'])
    if n1 and n1 == n2:
        return '正規化名稱相同（%s）' % n1
    d1, d2 = door_no(r['address']), door_no(s['address'])
    if (d1 and d1 == d2 and addr_trunk(r['address']) == addr_trunk(s['address'])
            and n1 and n2 and (n1 in n2 or n2 in n1)):
        return '同區同門牌且名稱互含'
    return None


def names_similar(a, b):
    """同址時要名稱相近才算重複；同門牌但店名完全不同者（例如同址不同攤）視為不同店。"""
    import difflib
    n1, n2 = norm_name(a), norm_name(b)
    if not n1 or not n2:
        return False
    return n1 in n2 or n2 in n1 or difflib.SequenceMatcher(None, n1, n2).ratio() >= 0.6


def completeness(r):
    return sum(1 for v in r.values() if v not in (None, '', [], {})) + len(r.get('sources', [])) + len(r.get('highlights', []))


def merge_sources(keep, drop):
    urls = {x['url'] for x in keep.get('sources', [])}
    add = [x for x in drop.get('sources', []) if x['url'] not in urls]
    if not add:
        return keep, 0
    k = dict(keep)
    k['sources'] = list(keep.get('sources', [])) + add
    return k, len(add)


def xy(lat, lng):
    return (lng - LNG0) * COS0 * 111320.0, -(lat - LAT0) * 110574.0


def load_json(path, default=None):
    if not os.path.exists(path):
        return default
    with open(path, encoding='utf-8') as f:
        return json.load(f)


# ------------------------------------------------------------ 地理編碼
class Geocoder:
    def __init__(self):
        self.cache = load_json(CACHE_PATH, {})
        self.requests = 0
        self.last = 0.0
        self.dirty = False

    def save(self):
        os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
        with open(CACHE_PATH, 'w', encoding='utf-8') as f:
            json.dump(self.cache, f, ensure_ascii=False, indent=1)
        self.dirty = False

    def search(self, q):
        if q in self.cache:
            return self.cache[q]
        if self.requests >= MAX_REQUESTS:
            raise SystemExit('Nominatim 請求數達上限 %d' % MAX_REQUESTS)
        for attempt in range(4):
            wait = MIN_INTERVAL - (time.time() - self.last)
            if wait > 0:
                time.sleep(wait)
            self.last = time.time()
            self.requests += 1
            r = subprocess.run(
                ['curl', '-s', '-S', '--max-time', '40', '-A', UA, '--get', NOMINATIM,
                 '--data', 'format=jsonv2', '--data', 'countrycodes=tw', '--data', 'limit=3',
                 '--data', 'accept-language=zh-TW', '--data-urlencode', 'q=' + q],
                capture_output=True)
            try:
                res = json.loads(r.stdout.decode('utf-8'))
                if isinstance(res, list):
                    self.cache[q] = [{'lat': float(x['lat']), 'lon': float(x['lon']),
                                      'display_name': x.get('display_name', ''),
                                      'osm_type': x.get('osm_type'), 'osm_id': x.get('osm_id'),
                                      'category': x.get('category'), 'type': x.get('type')} for x in res]
                    self.save()
                    return self.cache[q]
            except Exception:
                pass
            time.sleep(5)
        print('查詢失敗（不快取）：', q)
        return []


def queries_for(rec):
    """依序產生 (method, query)。"""
    addr = rec['address'].strip()
    out = [('address', addr)]
    out.append(('name', '%s %s' % (rec['name'], rec['district'])))
    m = re.match(r'^(.*?\d+(?:之\d+)?號)', addr)
    road_q = None
    if m:
        road_q = m.group(1)
    else:
        road_q = re.sub(r'[\s,，、(（].*$', '', addr)
    if road_q and road_q != addr:
        out.append(('road', road_q))
    # 末段備援：城市短名 + 店名（不限區，仍須通過同區驗證）
    out.append(('name', '%s %s' % (C.NAME_SHORT, rec['name'])))
    # 最後備援：只留區名加路名（去掉門牌號），位置為該路在同區內的路段，精度為路段級
    m2 = re.match(r'^(.*?[路街道段])(?:[\d一二三四五六七八九十]*巷)?', addr)
    if m2 and m2.group(1) != addr:
        out.append(('road', m2.group(1)))
    for alt in ALT_QUERIES.get(rec['slug'], []):
        out.insert(1, ('name', '%s %s' % (alt, rec['district'])))
    if not re.search(r'\d號', addr):
        # 景點地址常只有路名，address 查詢會命中同路其他 POI（學校、公會等），改為店名優先
        out = [o for o in out if o[0] == 'name'] + [o for o in out if o[0] != 'name']
    seen = set()
    res = []
    for meth, q in out:
        if q not in seen:
            seen.add(q)
            res.append((meth, q))
    return res


# ------------------------------------------------------------ 本地 OSM 道路備援
_ROADS = None


def local_roads():
    """讀 data/raw/osm 的道路原始檔（主幹道、tertiary、數字路），回傳 {路名: [LineString(局部公尺)]}。"""
    global _ROADS
    if _ROADS is None:
        _ROADS = collections.defaultdict(list)
        for n in ('roads_main', 'roads_tertiary', 'roads_num'):
            d = load_json(os.path.join(C.RAW, n + '.json'), {'elements': []})
            for e in d['elements']:
                nm = e.get('tags', {}).get('name')
                g = e.get('geometry') or []
                if nm and len(g) >= 2:
                    _ROADS[nm].append(LineString([xy(p['lat'], p['lon']) for p in g]))
    return _ROADS


def road_name_of(addr):
    m = re.match(r'^.*?[縣市].*?[區鄉鎮市](.*?[路街道])((?:[一二三四五六七八九十]+段)?)', addr)
    if not m:
        return []
    base, sec = m.group(1), m.group(2)
    return [base + sec, base] if sec else [base]


def road_fallback(rec, poly):
    """OSM 道路幾何與同區多邊形相交，取最長路段中點。精度為路段級，不含門牌。"""
    roads = local_roads()
    for nm in road_name_of(rec['address']):
        lines = roads.get(nm)
        if not lines:
            continue
        inter = unary_union(lines).intersection(poly)
        if inter.is_empty:
            continue
        m = linemerge(inter) if inter.geom_type == 'MultiLineString' else inter
        parts = list(m.geoms) if hasattr(m, 'geoms') else [m]
        parts = [q for q in parts if q.geom_type == 'LineString' and q.length > 0]
        if not parts:
            continue
        best = max(parts, key=lambda q: q.length)
        pt = best.interpolate(0.5, normalized=True)
        lat = LAT0 - pt.y / 110574.0
        lng = LNG0 + pt.x / (COS0 * 111320.0)
        return lat, lng, nm
    return None


def geocode(rec, gc, districts):
    poly = districts[rec['district']]
    tried = []
    if rec.get('lat') is not None and rec.get('lng') is not None:
        x, z = xy(rec['lat'], rec['lng'])
        tried.append('research:%s,%s' % (rec['lat'], rec['lng']))
        if poly.contains(Point(x, z)):
            return rec['lat'], rec['lng'], {'method': 'research', 'query': 'research lat/lng',
                                            'display_name': '', 'in_district': True}, tried
    for meth, q in queries_for(rec):
        tried.append(q)
        for c in gc.search(q):
            x, z = xy(c['lat'], c['lon'])
            if poly.contains(Point(x, z)):
                return c['lat'], c['lon'], {'method': meth, 'query': q,
                                            'display_name': c['display_name'], 'in_district': True}, tried
    rf = road_fallback(rec, poly)
    if rf:
        lat, lng, nm = rf
        q = 'OSM 道路幾何：%s（%s 內路段中點）' % (nm, rec['district'])
        tried.append(q)
        return lat, lng, {'method': 'road', 'query': q,
                          'display_name': '%s, %s, %s（OSM 道路中點，精度為路段級）' % (nm, rec['district'], C.CFG['address_prefix']),
                          'in_district': True, 'precision': 'road'}, tried
    return None, None, None, tried


# ------------------------------------------------------------ 其他
def load_stations():
    feats = load_json(os.path.join(GEO, 'stations-core.geojson'))['features']
    return [(f['properties'], f['geometry']['coordinates']) for f in feats]


def nearest_station(x, z, stations):
    best = None
    for p, (sx, sz) in stations:
        d = math.hypot(x - sx, z - sz)
        if best is None or d < best[0]:
            best = (d, p)
    if best is None or best[0] > STATION_MAX_M:
        return None
    d, p = best
    return {'name': p.get('name'), 'line': p.get('line'), 'ref': p.get('ref'),
            'distance_m': round(d), 'walk_min': math.ceil(d * 1.3 / 80)}


def landmark_key(slug):
    return LANDMARK_KEYS.get(slug) or re.sub(r'^a\d+-', '', slug)


CONF = {'high': 2, 'medium': 1}
BASELINE_N = 153  # 第一版 seed（area1~3）的筆數；報告以 id <= kh-0153 視為舊資料


def is_old(o):
    return int(o['id'][3:]) <= BASELINE_N


def main():
    for c in FOOD_CATS + SPOT_CATS:
        assert c in MODEL_MAP, c
    districts = {f['properties']['name']: shape(f['geometry'])
                 for f in load_json(os.path.join(GEO, 'districts.geojson'))['features']}
    stations = load_stations()

    # 0. 舊 seed 的 slug -> id（id 穩定：既有 id 不可改變）
    old_seed = load_json(SEED_PATH, [])
    old_id = {o['slug']: o['id'] for o in old_seed}
    # 已下架的 slug（D7）：id 號碼不重用，也不再要求出現在新 seed
    retired_ids = list(RETIRED.values())
    for sl in RETIRED:
        old_id.pop(sl, None)
    next_n = max([int(i[3:]) for i in old_id.values()] + [int(i[3:]) for i in retired_ids] + [0]) + 1

    # 1. 讀取與去重
    raw = []
    for a in AREAS:
        for r in load_json(os.path.join(RESEARCH, a + '.json')):
            if r['slug'] in RETIRED:  # 已下架：研究檔保留，但不進 merge
                continue
            raw.append((a, r))
    total_in = len(raw)
    dup_log = []
    same_addr_notes = []
    kept = []  # list of (area, rec)
    by_slug, by_name, by_addr = {}, {}, {}

    def norm_addr(x):
        return re.sub(r'[\s\W_]+', '', x)

    pair_tbl = {}
    for x, y, why in DEDUP_PAIRS:
        pair_tbl[y] = (x, why)
        pair_tbl[x] = (y, why)
    by_slug_rec = {}

    for a, r in raw:
        key_n = (r['name'], r['district'])
        key_a = norm_addr(r['address'])
        other = None
        why = None
        if r['slug'] in by_slug:
            other, why = by_slug[r['slug']], 'slug 重複'
        elif key_n in by_name:
            other, why = by_name[key_n], '同名且同區'
        elif r['slug'] in pair_tbl and pair_tbl[r['slug']][0] in by_slug:
            other, why = by_slug[pair_tbl[r['slug']][0]], '對照表：' + pair_tbl[r['slug']][1]
        else:
            for ka, kv in list(by_slug.items()):
                fz = fuzzy_match(r, kv[1])
                if fz:
                    other, why = kv, '模糊比對：' + fz
                    break
        if other is None and key_a in by_addr:
            o2 = by_addr[key_a]
            if re.search(r'\d號', r['address']) and o2[1]['name'] != r['name'] and names_similar(r['name'], o2[1]['name']):
                other, why = o2, '同地址（正規化後相同）'
            else:
                same_addr_notes.append('%s/%s 與 %s/%s 地址正規化後相同（%s），非門牌級地址、多攤位，或同址但店名不同，視為不同店，皆保留'
                                       % (a, r['slug'], o2[0], o2[1]['slug'], r['address']))
        if other is None:
            kept.append((a, r))
            by_slug[r['slug']] = (a, r)
            by_name[key_n] = (a, r)
            by_addr.setdefault(key_a, (a, r))
            continue
        oa, orec = by_slug[other[1]['slug']]  # 取最新（可能已合併 sources）的紀錄
        idx = next(i for i, kk in enumerate(kept) if kk[1]['slug'] == orec['slug'])
        # 舊 seed 已有 id 的紀錄一律保留（id 穩定），除非兩者皆為新資料才依 confidence、再依資料完整度擇優
        old_locked = orec['slug'] in old_id
        rc, oc = CONF.get(r['confidence'], 0), CONF.get(orec['confidence'], 0)
        better = rc > oc or (rc == oc and completeness(r) > completeness(orec))
        if better and not old_locked:
            merged, nadd = merge_sources(r, orec)
            kept[idx] = (a, merged)
            by_slug[orec['slug']] = (a, merged)  # 捨棄者的 slug 別名指向保留者
            by_slug[r['slug']] = (a, merged)
            by_name[(orec['name'], orec['district'])] = (a, merged)
            by_name[key_n] = (a, merged)
            by_addr[norm_addr(orec['address'])] = (a, merged)
            by_addr[key_a] = (a, merged)
            dup_log.append('%s：保留 %s/%s（%s，完整度 %d），捨棄 %s/%s（%s，完整度 %d）；sources 併入 %d 筆' % (
                why, a, r['slug'], r['confidence'], completeness(r), oa, orec['slug'], orec['confidence'], completeness(orec), nadd))
        else:
            merged, nadd = merge_sources(orec, r)
            kept[idx] = (oa, merged)
            by_slug[orec['slug']] = (oa, merged)
            by_slug[r['slug']] = (oa, merged)  # 捨棄者的 slug 別名指向保留者
            by_name[(orec['name'], orec['district'])] = (oa, merged)
            note = '（舊 seed 紀錄 id 鎖定）' if old_locked and better else ''
            dup_log.append('%s：保留 %s/%s（%s，完整度 %d），捨棄 %s/%s（%s，完整度 %d）%s；sources 併入 %d 筆' % (
                why, oa, orec['slug'], orec['confidence'], completeness(orec), a, r['slug'], r['confidence'], completeness(r), note, nadd))

    # id 指派：舊 slug 沿用舊 id，新資料依 area 順序從下一號起編
    ids = []
    for a, r in kept:
        if r['slug'] in old_id:
            ids.append(old_id[r['slug']])
        else:
            ids.append('kh-%04d' % next_n)
            next_n += 1
    assert len(set(ids)) == len(ids), 'id 重複'

    # 2. id 與地理編碼
    overrides = load_json(OVERRIDES_PATH, {})
    gc = Geocoder()
    seed = []
    manual = []
    for i, (a, r) in enumerate(kept, 1):
        rec = dict(r)
        out = {'id': ids[i - 1]}
        out.update(rec)
        lat, lng, g, tried = geocode(rec, gc, districts)
        # 手動覆寫（data/poi/overrides.json）優先於地理編碼；x、z 與 nearest_station 一律用覆寫後的座標計算
        ov = overrides.get(ids[i - 1])
        if ov:
            if lat is not None:
                out['override_from'] = {'lat': round(lat, 6), 'lng': round(lng, 6)}  # 地理編碼原座標，供覆寫稽核
            lat, lng = ov['lat'], ov['lng']
            ox, oz = xy(lat, lng)
            g = {'method': 'override', 'query': 'data/poi/overrides.json', 'display_name': ov.get('source', ''),
                 'in_district': bool(districts[rec['district']].contains(Point(ox, oz))), 'precision': 'override'}
        if lat is not None:
            x, z = xy(lat, lng)
            out['lat'] = round(lat, 6)
            out['lng'] = round(lng, 6)
            out['x'] = round(x, 1)
            out['z'] = round(z, 1)
            g.setdefault('precision', {'address': 'address', 'name': 'poi', 'road': 'road', 'research': 'research', 'override': 'override'}[g['method']])
            out['geocode'] = g
            out['nearest_station'] = nearest_station(x, z, stations)
        else:
            out['lat'] = None
            out['lng'] = None
            out['x'] = None
            out['z'] = None
            out['geocode'] = None
            out['nearest_station'] = None
            out['needs_manual_location'] = True
            manual.append((out, tried))
        out['model'] = MODEL_MAP[rec['category']]
        if rec.get('featured'):
            out['landmark_key'] = landmark_key(rec['slug'])
        out['_area'] = a
        seed.append(out)
    gc.save()
    areas_of = {o['id']: o.pop('_area') for o in seed}
    new_slugs = set()
    new_ids = {o['id'] for o in seed if o['slug'] not in old_id}
    # 斷言：舊 seed 每個 slug 的 id 在新 seed 不變
    new_map = {o['slug']: o['id'] for o in seed}
    missing = [sl for sl in old_id if sl not in new_map]
    assert not missing, '舊 slug 消失：%s' % missing
    for sl, i in old_id.items():
        assert new_map[sl] == i, 'id 變動：%s %s -> %s' % (sl, i, new_map[sl])
    print('ASSERT OK：舊 %d 筆 slug->id 全部不變' % len(old_id))

    with open(SEED_PATH, 'w', encoding='utf-8') as f:
        json.dump(seed, f, ensure_ascii=False, indent=2)
        f.write('\n')

    # 3. 報告
    n = len(seed)
    located = [o for o in seed if o['lat'] is not None]
    by_district = collections.Counter(o['district'] for o in seed)
    by_cat = collections.Counter((o['kind'], o['category']) for o in seed)
    by_method = collections.Counter(o['geocode']['method'] for o in located)
    no_station = [o for o in seed if o['nearest_station'] is None]
    L = []
    L.append('# POI 合併報告')
    L.append('')
    L.append('由 `tools/poi/merge_poi.py` 產生。座標來源 © OpenStreetMap contributors（Nominatim），ODbL。')
    L.append('')
    L.append('## 總覽')
    L.append('')
    L.append('- 研究檔總筆數：%d；去重捨棄：%d；seed 筆數：%d' % (total_in, total_in - n, n))
    L.append('- 精選地標（featured）：%d' % sum(1 for o in seed if o.get('featured')))
    L.append('- 地理編碼成功（in_district=true）：%d / %d（%.1f%%）' % (len(located), n, 100.0 * len(located) / n if n else 0))
    L.append('- 需人工定位：%d' % len(manual))
    L.append('- 本次執行 Nominatim 請求數：%d（快取查詢數：%d）' % (gc.requests, len(gc.cache)))
    L.append('- 讀取的研究檔：%s' % '、'.join(AREAS))
    L.append('')
    L.append('## 新舊分列')
    L.append('')
    L.append('舊資料 = 舊 seed 既有 id（kh-0001 至 kh-%04d，id 與 slug 對應不變，已斷言）；新資料 = 本次新增，依 area 順序編號。' % BASELINE_N)
    L.append('')
    L.append('| 類別 | 筆數 | 地理編碼成功（in_district） | 成功率 | 需人工定位 |')
    L.append('|---|---|---|---|---|')
    for label, grp in (('舊', [o for o in seed if is_old(o)]), ('新', [o for o in seed if not is_old(o)])):
        ok = sum(1 for o in grp if o['lat'] is not None)
        L.append('| %s | %d | %d | %.1f%% | %d |' % (label, len(grp), ok, 100.0 * ok / len(grp) if grp else 0, len(grp) - ok))
    L.append('')
    L.append('新資料依來源檔：')
    for a in AREAS:
        grp = [o for o in seed if areas_of[o['id']] == a and not is_old(o)]
        if grp:
            L.append('- %s：新增 %d 筆（成功 %d）' % (a, len(grp), sum(1 for o in grp if o['lat'] is not None)))
    L.append('')
    L.append('## 各區筆數')
    L.append('')
    L.append('| 區 | 筆數 |')
    L.append('|---|---|')
    for k, v in by_district.most_common():
        L.append('| %s | %d |' % (k, v))
    L.append('')
    L.append('## 各 category 筆數')
    L.append('')
    L.append('| kind | category | model | 筆數 |')
    L.append('|---|---|---|---|')
    for (k, c), v in sorted(by_cat.items()):
        L.append('| %s | %s | %s | %d |' % (k, c, MODEL_MAP[c], v))
    L.append('')
    L.append('## 地理編碼 method 分布')
    L.append('')
    for m, v in by_method.most_common():
        L.append('- %s：%d' % (m, v))
    L.append('')
    L.append('road 方法的座標只到路段級（Nominatim 路名結果，或 OSM 道路幾何在同區內的最長路段中點），不含門牌精度；前端可依 `geocode.precision` 判斷。')
    for m, v in collections.Counter(o['geocode']['precision'] for o in located).most_common():
        L.append('- precision=%s：%d' % (m, v))
    L.append('')
    L.append('## 需人工定位清單')
    L.append('')
    if not manual:
        L.append('無')
    for tag, isold in (('舊資料', True), ('新資料', False)):
        L.append('### ' + tag)
        L.append('')
        sub = [(o, t) for o, t in manual if (is_old(o)) == isold]
        if not sub:
            L.append('無')
        for o, tried in sub:
            L.append('- %s %s｜%s｜試過：%s' % (o['id'], o['name'], o['address'], ' ／ '.join(tried)))
        L.append('')
    L.append('')
    L.append('## 重複處理紀錄')
    L.append('')
    if not dup_log:
        L.append('無重複（slug 唯一，且無同名同區）。')
    for d in dup_log:
        L.append('- ' + d)
    if same_addr_notes:
        L.append('')
        L.append('同址但判定非重複（皆保留）：')
        L.append('')
        for d in same_addr_notes:
            L.append('- ' + d)
    L.append('')
    L.append('## nearest_station 為 null（距離超過 %d 公尺或無座標）' % STATION_MAX_M)
    L.append('')
    if not no_station:
        L.append('無')
    for o in no_station:
        L.append('- %s %s（%s）%s' % (o['id'], o['name'], o['district'], '無座標' if o['lat'] is None else ''))
    L.append('')
    with open(REPORT_PATH, 'w', encoding='utf-8') as f:
        f.write('\n'.join(L))

    print('seed=%d located=%d manual=%d 請求數=%d' % (n, len(located), len(manual), gc.requests))
    sys.exit(0)


if __name__ == '__main__':
    main()
