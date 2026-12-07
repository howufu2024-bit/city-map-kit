# -*- coding: utf-8 -*-
"""精選地標座標覆寫：產出 data/poi/overrides.json，格式 { id: { lat, lng, source, note } }。

每筆座標都從可追溯的資料取得，不手填：
  kh-0048 美麗島站：data/geo/stations-core.geojson 的美麗島站（紅線與橘線兩筆取平均）。
  kh-0102 蓮池潭龍虎塔：Overpass 以名稱查左營區內的 OSM 物件，取 center 平均。
Overpass 原始回應快取在 data/raw/osm/poi_lotus_pagodas.json，查詢字串相同就不重抓（--force 重抓）。
HTTP 一律透過 curl（本機 Python 的 urllib/hashlib 匯入會崩潰）。
另外合併 data/poi/manual-locations.json（由城市包 tools/ 的 build_manual_locations.py 產生：缺座標景點的人工定位，
以及座標稽核後差距超過 300 m 的修正座標），格式相同並多一個 method 欄位；與上面兩筆重複的 id 以上面兩筆為準。
用法：.venv/Scripts/python -X utf8 tools/poi/build_overrides.py [--force]
"""
import json
import os
import subprocess
import sys
import math
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
from http_ua import http_ua  # noqa: E402
RAW = os.path.join(ROOT, 'data', 'raw', 'osm')
OUT = os.path.join(ROOT, 'data', 'poi', 'overrides.json')
UA = http_ua()
ENDPOINTS = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
]
# 左營區的區界查詢（area）在公用 Overpass 上常逾時；改以蓮池潭周邊的 bbox（整塊落在左營區內）依名稱查，
# 落點是否在左營區島上，由 place_poi.py 與 check_poi.py 檢查
PAGODA_BBOX = (22.672, 120.284, 22.690, 120.300)
PAGODA_QUERY = ('[out:json][timeout:60];'
                'nwr["name"~"龍虎塔"](%s,%s,%s,%s);out center tags;' % PAGODA_BBOX)
# 同名的 YouBike 站等設施不是塔本身，排除
SKIP_AMENITY = {'bicycle_rental', 'parking', 'bus_station', 'toilets'}
PAGODA_CACHE = os.path.join(RAW, 'poi_lotus_pagodas.json')
LAT0, LNG0 = 22.6313, 120.3019
COS0 = math.cos(math.radians(LAT0))
M_LAT, M_LNG = 110574.0, 111320.0


def overpass(query, cache):
    if os.path.exists(cache) and '--force' not in sys.argv:
        with open(cache, encoding='utf-8') as f:
            data = json.load(f)
        if data.get('query') == query:
            return data
    # 查詢字串暫存給 curl --data-urlencode 讀取，結束（成功或失敗）都刪掉
    tmp = os.path.join(RAW, '_poi_query.txt')
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(query)
    try:
        return fetch(query, cache, tmp)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def fetch(query, cache, tmp):
    for attempt in range(int(os.environ.get('OVERPASS_TRIES', '12'))):
        ep = ENDPOINTS[attempt % len(ENDPOINTS)]
        if attempt:
            time.sleep(6)
        r = subprocess.run(['curl', '-s', '-S', '--max-time', '90', '-A', UA, '-X', 'POST',
                            '--data-urlencode', 'data@' + tmp, ep], capture_output=True)
        try:
            j = json.loads(r.stdout.decode('utf-8'))
        except ValueError:
            print('retry', ep, 'curl exit', r.returncode, r.stdout[:80], flush=True)
            continue
        if 'elements' not in j:
            print('retry', ep, str(j.get('remark', ''))[:80], flush=True)
            continue
        data = {'endpoint': ep, 'query': query, 'fetched_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
                'osm3s': j.get('osm3s'), 'elements': j['elements']}
        with open(cache, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        return data
    raise SystemExit('Overpass 查詢失敗：' + query)


def center(e):
    if e['type'] == 'node':
        return e['lat'], e['lon']
    return e['center']['lat'], e['center']['lon']


def orig_coord(s):
    """景點「覆寫前」的原座標（地理編碼或研究檔的結果），與 seed.json 是否已套用過覆寫（執行次數）無關：
    merge_poi 套用覆寫後 seed 的 lat/lng 已是覆寫值，原座標存在 override_from；地理編碼本來就沒有座標的景點
    （geocode.method == override 且沒有 override_from）沒有原座標，不可把 seed 的覆寫座標當原座標。
    回傳 (lat, lng) 或 None。"""
    o = s.get('override_from')
    if o:
        return o['lat'], o['lng']
    if (s.get('geocode') or {}).get('method') == 'override' or s.get('lat') is None:
        return None
    return s['lat'], s['lng']


def seed_note(seed, pid, lat, lng, src, changed):
    """依景點原座標與覆寫座標是否相同，寫出如實的說明。"""
    o = orig_coord(seed.get(pid, {}))
    if o is not None and round(o[0], 6) == lat and round(o[1], 6) == lng:
        return '以 %s 確認，與 seed 座標一致' % src
    return changed


def main():
    out = {}
    with open(os.path.join(ROOT, 'data', 'poi', 'seed.json'), encoding='utf-8') as f:
        seed = {it['id']: it for it in json.load(f)}

    with open(os.path.join(ROOT, 'data', 'geo', 'stations-core.geojson'), encoding='utf-8') as f:
        stations = [s for s in json.load(f)['features'] if s['properties'].get('name') == '美麗島']
    if not stations:
        raise SystemExit('stations-core.geojson 找不到美麗島站')
    # stations-core 是以 (22.6313, 120.3019) 為原點的局部公尺座標，反算回經緯度；同一 OSM 節點只算一次
    nodes = {}
    for s in stations:
        x, z = s['geometry']['coordinates']
        nodes[s['properties']['osm']] = (LAT0 - z / M_LAT, LNG0 + x / (COS0 * M_LNG))
    pts = list(nodes.values())
    lat = round(sum(p[0] for p in pts) / len(pts), 6)
    lng = round(sum(p[1] for p in pts) / len(pts), 6)
    out['kh-0048'] = {
        'lat': lat,
        'lng': lng,
        'source': 'data/geo/stations-core.geojson：name=美麗島（%s，OSM %s）' % (
            '、'.join(s['properties']['ref'] for s in stations), '、'.join(nodes)),
        'note': seed_note(seed, 'kh-0048', lat, lng, '捷運站點位 OSM ' + '、'.join(nodes),
                          'seed 原為中山一路路段級座標；改用捷運站點位（局部公尺座標反算經緯度）'),
    }

    data = overpass(PAGODA_QUERY, PAGODA_CACHE)
    els = [e for e in data['elements'] if (e['type'] == 'node' or 'center' in e)
           and e.get('tags', {}).get('amenity') not in SKIP_AMENITY and 'highway' not in e.get('tags', {})]
    if not els:
        raise SystemExit('Overpass 沒有回傳龍虎塔物件')
    cs = [center(e) for e in els]
    names = ['%s/%d %s' % (e['type'], e['id'], e.get('tags', {}).get('name', '')) for e in els]
    lat = round(sum(c[0] for c in cs) / len(cs), 6)
    lng = round(sum(c[1] for c in cs) / len(cs), 6)
    out['kh-0102'] = {
        'lat': lat,
        'lng': lng,
        'source': 'OSM Overpass（%s，%s）：%s' % (data['endpoint'].split('/')[2], data['fetched_at'][:10], '；'.join(names)),
        'note': seed_note(seed, 'kh-0102', lat, lng, 'OSM ' + '、'.join('%s %d' % (e['type'], e['id']) for e in els),
                          '改用 OSM 龍虎塔物件中心（與 seed 座標不同），%d 筆取平均' % len(els)),
    }

    ml_path = os.path.join(ROOT, 'data', 'poi', 'manual-locations.json')
    if os.path.exists(ml_path):
        with open(ml_path, encoding='utf-8') as f:
            manual = json.load(f)['locations']
        for pid, m in manual.items():
            if pid in out:
                print('skip（已有內建覆寫）', pid)
                continue
            if pid not in seed:
                raise SystemExit('manual-locations 的 id 不在 seed：' + pid)
            if not m.get('source'):
                raise SystemExit('manual-locations 缺 source：' + pid)
            s0 = seed[pid]
            note = m['note']
            o0 = orig_coord(s0)
            if o0 is not None:
                d = math.hypot((m['lat'] - o0[0]) * M_LAT, (m['lng'] - o0[1]) * COS0 * M_LNG)
                note += '（與 seed 原座標相距 %d m）' % round(d)
            out[pid] = {'lat': m['lat'], 'lng': m['lng'], 'source': m['source'], 'method': m['method'], 'note': note}

    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
        f.write('\n')
    for k, v in out.items():
        print(k, v['lat'], v['lng'], v['source'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
