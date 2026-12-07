# -*- coding: utf-8 -*-
"""Overpass 查詢輔助：osm_q.py <快取名> <查詢字串>；結果快取到 data/raw/osm/manual_<快取名>.json，印出摘要。HTTP 走 curl。"""
import json, os, subprocess, sys, time
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
from http_ua import http_ua  # noqa: E402
RAW = os.path.join(ROOT, 'data', 'raw', 'osm')
UA = http_ua()
# 前兩個為指定端點；兩者逾時時才輪到第三個（overpass.openstreetmap.fr，需 UA）
EPS = ['https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter',
       'https://overpass.openstreetmap.fr/api/interpreter']

_START = [0]


def run(name, query, tries=9):
    cache = os.path.join(RAW, 'manual_%s.json' % name)
    if os.path.exists(cache):
        d = json.load(open(cache, encoding='utf-8'))
        if d.get('query') == query:
            return d
    tmp = os.path.join(RAW, '_mq_%s.txt' % name)
    open(tmp, 'w', encoding='utf-8').write(query)
    try:
        for a in range(tries):
            ep = EPS[(_START[0] + a) % 3]
            if a: time.sleep(6)
            r = subprocess.run(['curl', '-s', '-S', '--max-time', '35', '-A', UA, '-X', 'POST', '--data-urlencode', 'data@' + tmp, ep], capture_output=True)
            try: j = json.loads(r.stdout.decode('utf-8'))
            except ValueError:
                print('retry', ep, r.returncode, r.stdout[:60], flush=True); continue
            if 'elements' not in j:
                print('retry', ep, str(j.get('remark', ''))[:80], flush=True); continue
            _START[0] = EPS.index(ep)  # 下一次先試上次成功的端點
            d = {'endpoint': ep, 'query': query, 'fetched_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'elements': j['elements']}
            json.dump(d, open(cache, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
            return d
    finally:
        if os.path.exists(tmp): os.remove(tmp)
    raise SystemExit('fail ' + name)

def center(e):
    if e['type'] == 'node': return e['lat'], e['lon']
    if 'center' in e: return e['center']['lat'], e['center']['lon']
    g = e.get('geometry')
    if g: return sum(p['lat'] for p in g)/len(g), sum(p['lon'] for p in g)/len(g)
    return None, None

if __name__ == '__main__':
    d = run(sys.argv[1], sys.argv[2])
    print(d['endpoint'], len(d['elements']))
    for e in d['elements']:
        t = e.get('tags', {})
        la, lo = center(e)
        print(e['type'], e['id'], '%.6f %.6f' % (la, lo) if la else '-', t.get('name'), t.get('highway') or t.get('amenity') or t.get('tourism') or t.get('historic') or t.get('leisure') or '', t.get('addr:housenumber', ''))
