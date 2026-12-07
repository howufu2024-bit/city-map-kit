# -*- coding: utf-8 -*-
"""檢查 data/geo/scene.json 的群島間距與軌道連續性。
  1. 核心島兩兩最小間距 >= 2.8、各核心島到最近鄰的間距中位數 <= 5、外圍與核心 >= 4、外圍彼此 >= 3、所有島兩兩交集面積為 0。
  2. 每條捷運與輕軌：軌道段與軌道橋的端點距離小於 0.05 視為相接，所有段落與該線車站要在同一個連通塊。
用法：.venv/Scripts/python -X utf8 tools/geo/check_islands.py
"""
import json
import math
import os
import sys

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city as C  # noqa: E402

ROOT = C.ROOT
TOL = 0.05
NEED = {'core-core': 2.8, 'sat-core': 4.0, 'sat-sat': 3.0}
MEDIAN_MAX = 5.0


def main():
    with open(os.path.join(C.GEO, 'scene.json'), encoding='utf-8') as f:
        s = json.load(f)
    # 區域島（kind: region，2026-11-02）在 islands 內，但擺放規則同外圍島（與核心島群 >= 4、彼此 >= 3），歸入 sat 類；核心島只含 kind 不是 region 的島
    isl = [('sat' if i.get('kind') == 'region' else 'core', i['name'], unary_union([Polygon(r[0], r[1:]).buffer(0) for r in i['polys']])) for i in s['islands']]
    isl += [('sat', t['name'], Polygon(t['rings'][0], t['rings'][1:])) for t in s['satellites']]
    worst = {k: (math.inf, '') for k in NEED}
    inter = 0.0
    for a in range(len(isl)):
        for b in range(a + 1, len(isl)):
            ka, na, ga = isl[a]
            kb, nb, gb = isl[b]
            key = 'core-core' if ka == kb == 'core' else 'sat-sat' if ka == kb == 'sat' else 'sat-core'
            d = ga.distance(gb)
            inter += ga.intersection(gb).area
            if d < worst[key][0]:
                worst[key] = (d, '%s / %s' % (na, nb))
    ok = inter == 0
    for k, (d, pair) in worst.items():
        good = d >= NEED[k]
        ok &= good
        print('%-9s min gap %.3f (need %.0f) %s  [%s]' % (k, d, NEED[k], 'OK' if good else 'FAIL', pair))
    core = [g for k, n, g in isl if k == 'core']
    nn = sorted(min(g.distance(h) for h in core if h is not g) for g in core)
    med = (nn[len(nn) // 2] + nn[(len(nn) - 1) // 2]) / 2
    ok &= med <= MEDIAN_MAX
    print('core nearest-neighbour gap: median %.3f (need <= %.0f) %s, max %.3f, all %s' % (med, MEDIAN_MAX, 'OK' if med <= MEDIAN_MAX else 'FAIL', nn[-1], [round(v, 2) for v in nn]))
    print('pairwise intersection area total %.6f %s' % (inter, 'OK' if inter == 0 else 'FAIL'))

    for line in sorted({r['line'] for r in s['rail']}):
        segs = [r['coords'] for r in s['rail'] if r['line'] == line]
        segs += [[b['a'], b['b']] for b in s['bridges'] if b['kind'] == 'rail' and b['line'] == line]
        parent = list(range(len(segs)))

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x
        ends = [(i, p) for i, c in enumerate(segs) for p in (c[0], c[-1])]
        for x in range(len(ends)):
            for y in range(x + 1, len(ends)):
                (i, p), (j, q) = ends[x], ends[y]
                if math.hypot(p[0] - q[0], p[1] - q[1]) < TOL:
                    parent[find(i)] = find(j)
        comps = {}
        for i in range(len(segs)):
            comps.setdefault(find(i), []).append(i)
        lines = [LineString(c) for c in segs]
        st = [t for t in s['stations'] if t['line'] == line]
        st_comp = set()
        far = 0.0
        for t in st:
            p = Point(t['pos'])
            i = min(range(len(lines)), key=lambda k: lines[k].distance(p))
            far = max(far, lines[i].distance(p))
            st_comp.add(find(i))
        good = len(st_comp) == 1
        ok &= good
        sizes = sorted((len(v) for v in comps.values()), reverse=True)
        print('line %s: rail pieces %d, bridges %d, connected components %d (sizes %s), stations %d all in one component: %s, max station-to-track %.2f'
              % (line, sum(1 for r in s['rail'] if r['line'] == line), sum(1 for b in s['bridges'] if b['kind'] == 'rail' and b['line'] == line),
                 len(comps), sizes, len(st), 'OK' if good else 'FAIL', far))
    print('ALL OK' if ok else 'SOME CHECKS FAILED')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
