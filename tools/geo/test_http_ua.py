# -*- coding: utf-8 -*-
"""http_ua.py 的測試：預設 city-map-kit/<版本>、環境變數 KHMAP_HTTP_UA 整串覆寫、舊字串不再出現在腳本。
用法：.venv/Scripts/python -X utf8 tools/geo/test_http_ua.py
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


def ua(env_extra):
    env = dict(os.environ)
    env.pop('KHMAP_HTTP_UA', None)
    env.update(env_extra)
    code = "import sys; sys.path.insert(0, %r); from http_ua import http_ua; print(http_ua())" % HERE
    r = subprocess.run([sys.executable, '-X', 'utf8', '-c', code], capture_output=True, env=env)
    return r.stdout.decode('utf-8').strip()


with open(os.path.join(ROOT, 'package.json'), encoding='utf-8') as f:
    ver = json.load(f).get('version') or '0.1'
check('預設為 city-map-kit/<版本>', ua({}) == 'city-map-kit/' + ver, ua({}))
check('KHMAP_HTTP_UA 整串覆寫', ua({'KHMAP_HTTP_UA': 'x'}) == 'x', ua({'KHMAP_HTTP_UA': 'x'}))
check('KHMAP_HTTP_UA 空字串視為未設', ua({'KHMAP_HTTP_UA': ''}) == 'city-map-kit/' + ver)
for rel in ('tools/geo/fetch_osm.py', 'tools/poi/build_overrides.py', 'tools/poi/merge_poi.py', 'tools/poi/osm_candidates.py', 'tools/poi/osm_q.py'):
    with open(os.path.join(ROOT, rel), encoding='utf-8') as f:
        t = f.read()
    check(rel + ' 使用共用函式、不含舊 UA 字串', 'http_ua()' in t and 'kh-travel-map/0.1' not in t)

if fails:
    print('\n失敗 %d 項：%s' % (len(fails), '、'.join(fails)))
    sys.exit(1)
print('\n全部通過（OK）')
