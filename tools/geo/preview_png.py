# -*- coding: utf-8 -*-
"""以 numpy + zlib 光柵化 data/geo 圖層成 PNG（無文字；文字標註見 preview-core.svg）。
用法：.venv/Scripts/python -X utf8 tools/geo/preview_png.py [輸出檔] [x0 z0 x1 z1 px_per_m]
預設輸出 data/geo/preview-core.png（全核心 bbox，0.07 px/m）。
"""
import json
import math
import os
import re
import struct
import sys
import zlib

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city as C  # noqa: E402

ROOT = C.ROOT
GEO = C.GEO
LAT0, LNG0 = C.LAT0, C.LNG0
COS0 = C.COS0
S, W, N, E = C.CFG['osm']['bbox']
NUM_PALETTE = [(230, 25, 75), (245, 130, 49), (154, 99, 36), (145, 30, 180), (214, 51, 108),
               (11, 114, 133), (28, 126, 214), (43, 138, 62), (194, 37, 92), (95, 61, 196)]
NUM_PREFIX = C.CFG.get('theme_roads', {}).get('prefixes', []) if C.feature('theme_roads') else []
NUM_COL = {p: NUM_PALETTE[i % len(NUM_PALETTE)] for i, p in enumerate(NUM_PREFIX)}  # 依設定的字首順序配色


def load(n):
    with open(os.path.join(GEO, n + '.geojson'), encoding='utf-8') as f:
        return json.load(f)['features']


class Canvas:
    def __init__(self, x0, z0, x1, z1, sc):
        self.x0, self.z0, self.sc = x0, z0, sc
        self.w = int((x1 - x0) * sc)
        self.h = int((z1 - z0) * sc)
        self.img = np.zeros((self.h, self.w, 3), np.uint8)
        self.img[:] = (207, 232, 243)

    def px(self, c):
        return ((c[0] - self.x0) * self.sc, (c[1] - self.z0) * self.sc)

    def fill(self, rings, col):
        mask = np.zeros((self.h, self.w), bool)
        for r in rings:
            pts = [self.px(c) for c in r]
            for (ax, ay), (bx, by) in zip(pts[:-1], pts[1:]):
                if ay == by:
                    continue
                if ay > by:
                    ax, ay, bx, by = bx, by, ax, ay
                ys = np.arange(max(0, math.ceil(ay - 0.5)), min(self.h, math.ceil(by - 0.5)))
                if len(ys) == 0:
                    continue
                xs = ax + (ys + 0.5 - ay) * (bx - ax) / (by - ay)
                xi = np.clip(np.ceil(xs - 0.5).astype(int), 0, self.w)
                # even-odd：在 xi 之後整列翻轉
                for y, x in zip(ys, xi):
                    if x < self.w:
                        mask[y, x:] ^= True
        self.img[mask] = col

    def line(self, pts, col, width=1):
        pts = [self.px(c) for c in pts]
        r = max(0, int(width // 2))
        for (ax, ay), (bx, by) in zip(pts[:-1], pts[1:]):
            n = int(max(abs(bx - ax), abs(by - ay))) + 1
            for t in np.linspace(0, 1, n + 1):
                x = int(round(ax + (bx - ax) * t))
                y = int(round(ay + (by - ay) * t))
                y0, y1, x0, x1 = max(0, y - r), min(self.h, y + r + 1), max(0, x - r), min(self.w, x + r + 1)
                if y0 < y1 and x0 < x1:
                    self.img[y0:y1, x0:x1] = col

    def dot(self, c, col, r):
        x, y = self.px(c)
        x, y = int(x), int(y)
        y0, y1, x0, x1 = max(0, y - r), min(self.h, y + r + 1), max(0, x - r), min(self.w, x + r + 1)
        if y0 < y1 and x0 < x1:
            self.img[y0:y1, x0:x1] = col

    def save(self, path):
        raw = b''.join(b'\x00' + self.img[y].tobytes() for y in range(self.h))

        def chunk(t, d):
            c = struct.pack('>I', len(d)) + t + d
            return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
        png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', self.w, self.h, 8, 2, 0, 0, 0)) \
            + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b'')
        with open(path, 'wb') as f:
            f.write(png)


def polys(g):
    return [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']


def lines(g):
    return [g['coordinates']] if g['type'] == 'LineString' else g['coordinates']


def main():
    X0, X1 = (W - LNG0) * COS0 * 111320, (E - LNG0) * COS0 * 111320
    Z0, Z1 = -(N - LAT0) * 110574, -(S - LAT0) * 110574
    out = os.path.join(GEO, 'preview-core.png')
    sc = 0.07
    if len(sys.argv) >= 7:
        out = sys.argv[1]
        X0, Z0, X1, Z1, sc = [float(v) for v in sys.argv[2:7]]
    c = Canvas(X0, Z0, X1, Z1, sc)
    for f in load('land-core'):
        c.fill([r for p in polys(f['geometry']) for r in p], (239, 227, 194))
    for f in load('water-core'):
        c.fill([r for p in polys(f['geometry']) for r in p], (140, 199, 232))
    lw = 1 if sc < 0.1 else 2
    for f in load('roads-core'):
        p = f['properties']
        if not p.get('num_road'):
            for l in lines(f['geometry']):
                c.line(l, (138, 138, 138), lw)
    for f in load('roads-core'):
        p = f['properties']
        if p.get('num_road'):
            for l in lines(f['geometry']):
                c.line(l, NUM_COL[p['num_road']], lw + 1)
    rc = {'R': (224, 49, 49), 'O': (240, 140, 0), 'C': (81, 163, 74)}
    for f in load('rail-core'):
        for l in lines(f['geometry']):
            c.line(l, rc[f['properties']['line']], lw + 1)
    for f in load('stations-core'):
        c.dot(f['geometry']['coordinates'], rc[f['properties']['line']], 2 if sc < 0.1 else 3)
    c.save(out)
    print('wrote', out, c.w, c.h, os.path.getsize(out))


if __name__ == '__main__':
    main()
