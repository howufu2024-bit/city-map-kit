# -*- coding: utf-8 -*-
"""檢查 data/geo：十條數字路的路段數與長度、三條軌道長度與站數。任一數字路為 0 則 exit 1。
用法：.venv/Scripts/python -X utf8 tools/geo/check_geo.py
"""
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city as C  # noqa: E402

ROOT = C.ROOT
GEO = C.GEO
PREFIX = C.CFG.get('theme_roads', {}).get('prefixes', []) if C.feature('theme_roads') else []
NEED_DISTINCT = {'二聖': 1, '三多': 3, '五福': 3}  # 不同路名（一路、二路…）至少幾種
EXPECT_STATIONS = {'R': 38, 'O': 14, 'C': 38}
LINE_NAME = {'R': '紅線', 'O': '橘線', 'C': '環狀輕軌'}
NUM_RE = re.compile(r'^(%s)[一二三四五六七八九]?路$' % '|'.join(PREFIX)) if PREFIX else re.compile(r'(?!)')


def load(n):
    with open(os.path.join(GEO, n + '.geojson'), encoding='utf-8') as f:
        return json.load(f)['features']


def length(coords):
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(coords[:-1], coords[1:]))


def geom_length(g):
    if g['type'] == 'LineString':
        return length(g['coordinates'])
    return sum(length(c) for c in g['coordinates'])


def main():
    ok = True
    roads = load('roads-core') if PREFIX else []
    if PREFIX:
        print('== 十條數字路 ==')
    else:
        print('== theme_roads 關閉，略過 ==')
    for p in PREFIX:
        segs = [f for f in roads if NUM_RE.match(f['properties'].get('name', ''))
                and f['properties']['name'].startswith(p)]
        names = sorted(set(f['properties']['name'] for f in segs))
        total = sum(geom_length(f['geometry']) for f in segs)
        hw = sorted(set(f['properties'].get('highway', '') for f in segs))
        status = 'OK'
        if not segs:
            status = 'MISSING'
            ok = False
        elif len(names) < NEED_DISTINCT.get(p, 1):
            status = 'TOO_FEW_NAMES(need %d)' % NEED_DISTINCT[p]
            ok = False
        print('%s 路段數=%d 總長=%.0f m 路名=%s highway=%s [%s]' % (p, len(segs), total, '/'.join(names), '/'.join(hw), status))
    print('== 軌道與車站 ==')
    rails = load('rail-core') if C.feature('transit') else []
    stations = load('stations-core') if C.feature('transit') else []
    for code in (('R', 'O', 'C') if C.feature('transit') else ()):
        rl = [f for f in rails if f['properties'].get('line') == code]
        L = sum(geom_length(f['geometry']) for f in rl)
        st = [f for f in stations if f['properties'].get('line') == code]
        diff = len(st) - EXPECT_STATIONS[code]
        note = '' if abs(diff) <= 5 else ' (與預期 %d 站差 %+d，需說明)' % (EXPECT_STATIONS[code], diff)
        print('%s %s 軌道段數=%d 長度=%.0f m 車站數=%d%s' % (code, LINE_NAME[code], len(rl), L, len(st), note))
        if L <= 0:
            ok = False
    print('RESULT', 'PASS' if ok else 'FAIL')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
