# -*- coding: utf-8 -*-
"""從 Overpass API 抓取城市地理資料（由 city.config.json 組查詢），原始回應存 <data_dir>/raw/osm/*.json。
已存在的檔案會跳過；請求間隔至少 2 秒；失敗時輪換備用端點。
HTTP 一律透過 curl（本機 Python 的 urllib/hashlib 匯入會崩潰）。
用法：.venv/Scripts/python -X utf8 tools/geo/fetch_osm.py [--force]
      .venv/Scripts/python -X utf8 tools/geo/fetch_osm.py --print-queries   以 JSON 印出 {名稱: 查詢字串} 後結束（不連網）
      .venv/Scripts/python -X utf8 tools/geo/fetch_osm.py --only county,islands   只抓指定名稱（逗號分隔）
進度：每條查詢開始與結束各印一行到 stderr（純 ASCII，含耗時與嘗試次數），例：
          [fetch_osm] roads_main start (tries up to 6, per-try timeout 300s)
          [fetch_osm] roads_main done: ok, 2411 elements, 187.3s, tries=2
單條查詢逾時與失敗：每次嘗試最多等 OVERPASS_MAX_TIME 秒（預設 300），失敗後等候一段時間（指數退避，預設 5、15、30、60、60 秒）再輪換端點重試，最多 6 次；6 次都失敗即結束並印 giving up。
          端點立刻回錯（502、連線被拒）時，一條查詢約 3 分鐘就會放棄；端點每次都等滿逾時才失敗時，最長約 33 分鐘。
環境變數：OVERPASS_ENDPOINTS（逗號分隔的端點網址，依序輪換；未設用內建順序）、
          OVERPASS_MAX_TIME（單次 curl 逾時秒數，預設 300）、OVERPASS_GAP（請求間隔秒數，預設 2）、
          OVERPASS_BACKOFF（失敗後的等候秒數，逗號分隔，依序用於第 1、2、… 次失敗；用完後沿用最後一個值，預設 5,15,30,60,60）。
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city as C  # noqa: E402

RAW = C.RAW
TMP = os.path.join(RAW, '_query.txt')
from http_ua import http_ua  # noqa: E402
UA = http_ua()
# overpass-api.de 在本機會 TLS 握手失敗（curl exit 35），僅排最後備援
ENDPOINTS = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass-api.de/api/interpreter',
]
if os.environ.get('OVERPASS_ENDPOINTS'):
    ENDPOINTS = [e.strip() for e in os.environ['OVERPASS_ENDPOINTS'].split(',') if e.strip()]
MAX_TIME = os.environ.get('OVERPASS_MAX_TIME', '300')
GAP = float(os.environ.get('OVERPASS_GAP', '2'))
BACKOFF = [5.0, 15.0, 30.0, 60.0, 60.0]
if os.environ.get('OVERPASS_BACKOFF'):
    BACKOFF = [float(x) for x in os.environ['OVERPASS_BACKOFF'].split(',') if x.strip()] or BACKOFF
HDR = '[out:json][timeout:240];'
OSM = C.CFG['osm']
DEFAULT_QUERIES = ['coastline', 'water', 'roads_main', 'roads_tertiary', 'roads_num', 'rail_routes', 'stations', 'districts']


def build_queries():
    """由 city.config.json 的 osm、theme_roads、transit 區段組出查詢字串（名稱 → 字串，保持順序）。"""
    bb = ','.join(str(v) for v in OSM['bbox'])
    # 車站查詢北界可比核心 bbox 寬（osm.station_bbox），涵蓋核心範圍以北的車站
    bb_st = ','.join(str(v) for v in OSM.get('station_bbox', OSM['bbox']))
    road_classes = OSM.get('road_classes', '^(motorway|trunk|primary|secondary)$')
    num = '|'.join(C.CFG.get('theme_roads', {}).get('prefixes', []))
    networks = C.CFG.get('transit', {}).get('station_networks', [])
    all_q = {
        'coastline': HDR + 'way["natural"="coastline"](%s);out geom;' % bb,
        'water': HDR + '(way["natural"="water"](%s);way["waterway"="riverbank"](%s);'
                       'way["landuse"~"^(reservoir|basin)$"](%s);way["harbour"](%s);'
                       'rel["natural"="water"](%s);rel["waterway"="riverbank"](%s);'
                       'rel["landuse"~"^(reservoir|basin)$"](%s);rel["harbour"](%s););out geom;' % ((bb,) * 8),
        'roads_main': HDR + 'way["highway"~"%s"](%s);out geom;' % (road_classes, bb),
        'roads_tertiary': HDR + 'way["highway"~"^tertiary(_link)?$"](%s);out geom;' % bb,
        'roads_num': HDR + 'way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service)(_link)?$"]'
                           '["name"~"^(%s)"](%s);out geom;' % (num, bb),
        'rail_routes': HDR + 'rel["route"~"^(subway|light_rail)$"](%s);out geom;' % bb,
        'stations': HDR + '(node["railway"="station"]["station"="subway"](%s);node["railway"="station"]["station"="light_rail"](%s);'
                          'node["railway"="station"]["subway"="yes"](%s);node["railway"="station"]["light_rail"="yes"](%s);'
                          % ((bb_st,) * 4)
                          + ''.join('node["railway"="station"]["network"="%s"](%s);' % (n, bb_st) for n in networks)
                          + 'node["railway"="tram_stop"](%s);node["railway"="stop"](%s););out;' % ((bb_st,) * 2),
        # 查行政區：以城市層級（osm.city_level）的區域名 osm.area 為範圍，取 osm.district_level 的行政區界
        # 縣界（取 bounds 供算 osm.bbox 與 origin）：只輸出標籤與外框，不含幾何
        'county': HDR + 'rel["name"="%s"]["admin_level"="%s"]["boundary"="administrative"];out tags bb;'
                  % (OSM['area'], OSM['city_level']),
        # 區域內的島嶼（place=island|islet）：供分島與命名
        'islands': HDR + 'area["name"="%s"]["admin_level"="%s"]->.a;'
                         '(node["place"~"^(island|islet)$"](area.a);way["place"~"^(island|islet)$"](area.a);'
                         'rel["place"~"^(island|islet)$"](area.a););out tags center geom;'
                         % (OSM['area'], OSM['city_level']),
        'districts': HDR + 'area["name"="%s"]["admin_level"="%s"]->.a;'
                           'rel(area.a)["boundary"="administrative"]["admin_level"="%s"];out geom;'
                           % (OSM['area'], OSM['city_level'], OSM['district_level']),
    }
    names = OSM.get('queries', DEFAULT_QUERIES)
    missing = [n for n in names if n not in all_q]
    if missing:
        raise SystemExit('fetch_osm 尚未支援的查詢：%s' % ', '.join(missing))
    return {n: all_q[n] for n in names}


QUERIES = build_queries()


def post(endpoint, query):
    with open(TMP, 'w', encoding='utf-8') as f:
        f.write(query)
    r = subprocess.run(
        ['curl', '-s', '-S', '--max-time', MAX_TIME, '-A', UA, '-X', 'POST',
         '--data-urlencode', 'data@' + TMP, endpoint],
        capture_output=True)
    return r.returncode, r.stdout


def backoff_seconds(attempt):
    """第 attempt 次嘗試（從 0 起算）失敗後要等候的秒數：依 BACKOFF 取值，超出清單長度沿用最後一個，且不低於 GAP。"""
    return max(BACKOFF[min(attempt, len(BACKOFF) - 1)], GAP)


def progress(msg):
    """進度行寫 stderr 並立刻送出（setup 以 stderr 直通終端機，長時間等待時使用者看得到進度）。純 ASCII。"""
    sys.stderr.write('[fetch_osm] ' + msg + '\n')
    sys.stderr.flush()


def fetch(name, query):
    out = os.path.join(RAW, name + '.json')
    if os.path.exists(out) and '--force' not in sys.argv:
        print('skip', name)
        progress('%s skip (cache exists)' % name)
        return
    t0 = time.time()
    progress('%s start (tries up to 6, per-try timeout %ss)' % (name, MAX_TIME))
    for attempt in range(6):
        ep = ENDPOINTS[attempt % len(ENDPOINTS)]
        time.sleep(GAP)
        rc, body = post(ep, query)
        try:
            j = json.loads(body.decode('utf-8'))
            if 'elements' in j and not str(j.get('remark', '')).startswith('runtime error'):
                with open(out, 'w', encoding='utf-8') as f:
                    json.dump({'endpoint': ep, 'fetched_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
                               'osm3s': j.get('osm3s'), 'elements': j['elements']}, f, ensure_ascii=False)
                print('ok', name, len(j['elements']), 'elements via', ep)
                progress('%s done: ok, %d elements, %.1fs, tries=%d' % (name, len(j['elements']), time.time() - t0, attempt + 1))
                return
            print('bad response', name, ep, str(j.get('remark', ''))[:100])
        except Exception as ex:
            print('fail', name, ep, rc, str(ex)[:80], body[:100])
        if attempt < 5:
            wait = backoff_seconds(attempt)
            progress('%s try %d failed (%.1fs elapsed), waiting %ds then switching endpoint' % (name, attempt + 1, time.time() - t0, wait))
            time.sleep(wait)
        else:
            progress('%s try %d failed (%.1fs elapsed)' % (name, attempt + 1, time.time() - t0))
    progress('%s done: FAILED, %.1fs, tries=6' % (name, time.time() - t0))
    sys.exit('giving up on ' + name)


def main():
    if '--print-queries' in sys.argv:
        print(json.dumps(QUERIES, ensure_ascii=False, sort_keys=True))
        return
    os.makedirs(RAW, exist_ok=True)
    only = None
    if '--only' in sys.argv:
        only = sys.argv[sys.argv.index('--only') + 1].split(',')
    for name, q in QUERIES.items():
        if only is not None and name not in only:
            continue
        fetch(name, q)
    if os.path.exists(TMP):
        os.remove(TMP)


if __name__ == '__main__':
    main()
