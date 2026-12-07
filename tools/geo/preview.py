# -*- coding: utf-8 -*-
"""以純 Python 產生 data/geo/preview-core.svg（局部公尺座標）。
用法：.venv/Scripts/python -X utf8 tools/geo/preview.py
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
LAT0, LNG0 = C.LAT0, C.LNG0
COS0 = C.COS0
S, W, N, E = C.CFG['osm']['bbox']
X0, X1 = (W - LNG0) * COS0 * 111320, (E - LNG0) * COS0 * 111320
Z0, Z1 = -(N - LAT0) * 110574, -(S - LAT0) * 110574
SC = 0.1  # px / m
PAD = 40
NUM_PALETTE = ['#e6194b', '#f58231', '#9a6324', '#911eb4', '#d6336c', '#0b7285', '#1c7ed6', '#2b8a3e', '#c2255c', '#5f3dc4']
NUM_PREFIX = C.CFG.get('theme_roads', {}).get('prefixes', []) if C.feature('theme_roads') else []
NUM_COL = {p: NUM_PALETTE[i % len(NUM_PALETTE)] for i, p in enumerate(NUM_PREFIX)}  # 依設定的字首順序配色
NUM_RE = re.compile(r'^(%s)[一二三四五六七八九]?路$' % '|'.join(NUM_COL)) if NUM_COL else re.compile(r'(?!)')


def load(n):
    with open(os.path.join(GEO, n + '.geojson'), encoding='utf-8') as f:
        return json.load(f)['features']


def P(c):
    return '%.1f,%.1f' % ((c[0] - X0) * SC + PAD, (c[1] - Z0) * SC + PAD)


def ring_path(rings):
    return ' '.join('M' + ' L'.join(P(c) for c in r) + 'Z' for r in rings)


def poly_path(g):
    polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
    return ' '.join(ring_path(p) for p in polys)


def line_pts(g):
    return [g['coordinates']] if g['type'] == 'LineString' else g['coordinates']


def main():
    w = (X1 - X0) * SC + 2 * PAD
    h = (Z1 - Z0) * SC + 2 * PAD
    o = ['<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" font-family="Microsoft JhengHei, sans-serif">' % (w, h, w, h),
         '<rect width="100%%" height="100%%" fill="#cfe8f3"/>']
    o.append('<rect x="%d" y="%d" width="%d" height="%d" fill="#d6edf7" stroke="#889" stroke-dasharray="6 4"/>' % (PAD, PAD, (X1 - X0) * SC, (Z1 - Z0) * SC))
    for f in load('land-core'):
        o.append('<path d="%s" fill="#efe3c2" fill-rule="evenodd" stroke="#a89968" stroke-width="1"/>' % poly_path(f['geometry']))
    for f in load('water-core'):
        o.append('<path d="%s" fill="#8cc7e8" fill-rule="evenodd" stroke="#5aa0c8" stroke-width="0.5"/>' % poly_path(f['geometry']))
    for f in load('districts'):
        o.append('<path d="%s" fill="none" stroke="#b05" stroke-width="0.8" stroke-dasharray="3 3" opacity="0.5"/>' % poly_path(f['geometry']))
    roads = load('roads-core')
    wid = {'motorway': 2.2, 'trunk': 2.0, 'primary': 1.6, 'secondary': 1.2}
    for f in roads:
        p = f['properties']
        if p.get('num_road') and NUM_RE.match(p.get('name', '')):
            continue
        for l in line_pts(f['geometry']):
            o.append('<polyline points="%s" fill="none" stroke="#8a8a8a" stroke-width="%.1f" stroke-linecap="round"/>' % (' '.join(P(c) for c in l), wid.get(p.get('highway'), 1.2)))
    labels = {}
    for f in roads:
        p = f['properties']
        if p.get('num_road') and NUM_RE.match(p.get('name', '')):
            col = NUM_COL[p['num_road']]
            for l in line_pts(f['geometry']):
                o.append('<polyline points="%s" fill="none" stroke="%s" stroke-width="3" stroke-linecap="round"/>' % (' '.join(P(c) for c in l), col))
                ln = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(l[:-1], l[1:]))
                if ln > labels.get(p['name'], (0,))[0]:
                    labels[p['name']] = (ln, l[len(l) // 2], col)
    for name, (_, c, col) in labels.items():
        x, y = P(c).split(',')
        o.append('<text x="%s" y="%s" font-size="13" font-weight="bold" fill="%s" stroke="#fff" stroke-width="3" paint-order="stroke">%s</text>' % (x, y, col, name))
    rc = {'R': '#e03131', 'O': '#f08c00', 'C': '#51a34a'}
    for f in load('rail-core'):
        for l in line_pts(f['geometry']):
            o.append('<polyline points="%s" fill="none" stroke="%s" stroke-width="3.5" stroke-dasharray="%s"/>' % (' '.join(P(c) for c in l), rc[f['properties']['line']], '0' if f['properties']['line'] != 'C' else '8 3'))
    for f in load('stations-core'):
        p = f['properties']
        x, y = P(f['geometry']['coordinates']).split(',')
        o.append('<circle cx="%s" cy="%s" r="3.5" fill="#fff" stroke="%s" stroke-width="2"/>' % (x, y, rc[p['line']]))
        if p['line'] != 'C' or p['ref'].endswith('4'):
            o.append('<text x="%s" y="%s" font-size="8" fill="#222">%s</text>' % (float(x) + 5, float(y) - 4, p.get('ref', '')))
    o.append('<text x="%d" y="%d" font-size="16" fill="#333">%s核心區預覽（局部公尺，原點 %s, %s；%d 數字路上色並標名）  © OpenStreetMap contributors, ODbL</text>' % (PAD, 24, re.sub(r'[市縣]$', '', C.CFG['name']), LAT0, LNG0, len(NUM_COL)))
    o.append('</svg>')
    out = os.path.join(GEO, 'preview-core.svg')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(o))
    print('wrote', out, os.path.getsize(out))


if __name__ == '__main__':
    main()
