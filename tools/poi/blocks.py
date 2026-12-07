# -*- coding: utf-8 -*-
"""店家放置與檢查共用的幾何：地址路名解析、街廓區塊、道路折線（合併成路段鏈）、沿路投影與側別。

place_poi.py（放置）與 check_poi.py（檢查）都從這裡取資料，兩邊用同一份定義，檢查才不會與放置各說各話。
  - parse_road：地址 → 路名（含「一段、二段」的完整名與去掉段的名稱）。
  - Island.blocks：島頂面（所屬區的頂面厚片，已扣掉河道與湖面）減去畫出來的道路帶、高架軌道帶後的每一塊，即街廓區塊。
  - Island.chains：同名道路（同一島）以 linemerge 合併成的路段鏈；每條鏈有自己的弧長參數 t，沿路順序只在同一條鏈、同一側內比較。
  - Island.nearest_road：最近的畫出道路（任何一條，含無名小路）的名稱。
"""
import math
import os
import re
import sys

import numpy as np
import shapely
from shapely.geometry import LineString, Point
from shapely.ops import linemerge, nearest_points, unary_union
from shapely.strtree import STRtree

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import rail_geom as rg  # noqa: E402
import city as C  # noqa: E402  城市設定（地址前綴 address_prefix）
_PREFIX = C.CFG.get('address_prefix', '')

# 路寬須與 web/js/config.js 的 ROADS.widths、ROADS.numWidth 一致（與 tools/geo/build_decor.py 同值）
ROAD_WIDTHS = {'motorway': 0.22, 'trunk': 0.2, 'primary': 0.16, 'secondary': 0.12, 'tertiary': 0.08, 'other': 0.06}
NUM_WIDTH = 0.22
NUM_PREFIXES = ['一心', '二聖', '三多', '四維', '五福', '六合', '七賢', '八德', '九如', '十全']
RAIL_BAND = 0.15          # 高架軌道帶半寬（圓管半徑 0.077 加立柱），街廓區塊以此切開
BLOCK_MIN_AREA = 0.05     # 小於這個面積的碎片（路口三角、被道路帶夾出的細縫）不算街廓，座標落在其中時取最近的街廓
ADJ_SLACK = 0.6           # 相鄰街廓：邊界離道路中心線不超過路寬一半加這個值（道路旁有軌道帶時邊界退開，C1 上限約 0.5 至 0.6）
BLOCK_EPS = 0.02          # 顯示位置必須離區塊邊界至少這麼遠（在區塊內部），避免落在邊界上被判到隔壁
JUNCTION_R = 0.5          # C1b：路口這個範圍內，最近的路可以不是自己的地址路名
CHAIN_STEP = 0.05         # 沿路取樣間距

_NAME = re.compile(r'^[^\d（(、至之]*?(?:大道|路|街)')
_SEG = re.compile(r'^[一二三四五六七八九十]+段')


def road_half(r):
    """畫出來的道路半寬（世界單位）"""
    num = r.get('num') or any((r.get('name') or '').startswith(p) for p in NUM_PREFIXES)
    return (NUM_WIDTH if num else ROAD_WIDTHS.get(r['highway'], ROAD_WIDTHS['other'])) / 2


def parse_road(address, district):
    """地址 → 路名候選 [含段的完整名, 不含段的名稱]（沒有路名回傳 []）。
    去掉地址前綴（city.config.json 的 address_prefix）與區名後，取到第一個「路、街、大道」；「崗山里菩提二路」這類前綴里名去掉；後面接「一段、二段」的併入完整名。"""
    a = (address or '').replace(_PREFIX, '')
    if a.startswith(district):
        a = a[len(district):]
    m = _NAME.match(a)
    if not m:
        return []
    name = m.group(0)
    k = name.find('里')
    if 0 < k < len(name) - 2:
        name = name[k + 1:]
    seg = _SEG.match(a[m.end():])
    return [name + seg.group(0), name] if seg else [name]


_JUNC = re.compile(r'^(?:與|及|和)([^\d（(、至之]*?(?:大道|路|街))')


def parse_junction(address, district):
    """地址是「A 路與 B 路口」格式時，回傳另一條路名（B 路）的候選 [含段, 不含段]，否則 []"""
    a = (address or '').replace(_PREFIX, '')
    if a.startswith(district):
        a = a[len(district):]
    m = _NAME.match(a)
    if not m:
        return []
    rest = a[m.end():]
    seg = _SEG.match(rest)
    if seg:
        rest = rest[seg.end():]
    j = _JUNC.match(rest)
    if not j:
        return []
    name = j.group(1)
    seg2 = _SEG.match(rest[j.end():])
    return [name + seg2.group(0), name] if seg2 else [name]


class Chain:
    """同名道路（同一島）合併後的一段連續折線。t 為弧長（世界單位），side 為 +1 或 -1。"""

    def __init__(self, name, line, hw, cid):
        self.name, self.line, self.hw, self.id = name, line, hw, cid
        self.length = line.length
        self.junctions = []

    def tangent(self, t):
        a = self.line.interpolate(max(0.0, t - 0.05))
        b = self.line.interpolate(min(self.length, t + 0.05))
        dx, dz = b.x - a.x, b.y - a.y
        n = math.hypot(dx, dz) or 1.0
        return dx / n, dz / n

    def project(self, x, z):
        """回傳 (t, 距離, side)：side 取真實座標相對於道路行進方向的左右側（+1 為 (-tz, tx) 方向）"""
        p = Point(x, z)
        t = self.line.project(p)
        q = self.line.interpolate(t)
        tx, tz = self.tangent(t)
        cross = tx * (z - q.y) - tz * (x - q.x)
        return t, p.distance(q), (1 if cross >= 0 else -1)

    def sides(self, xs, zs):
        """向量化的側別（與 project 相同定義）"""
        xs, zs = np.asarray(xs, dtype=float), np.asarray(zs, dtype=float)
        pts = shapely.points(np.column_stack([xs, zs]))
        t = shapely.line_locate_point(self.line, pts)
        q = shapely.line_interpolate_point(self.line, t)
        qa = shapely.line_interpolate_point(self.line, np.clip(t - 0.05, 0.0, self.length))
        qb = shapely.line_interpolate_point(self.line, np.clip(t + 0.05, 0.0, self.length))
        dx, dz = shapely.get_x(qb) - shapely.get_x(qa), shapely.get_y(qb) - shapely.get_y(qa)
        n = np.hypot(dx, dz)
        n[n == 0] = 1.0
        cross = (dx / n) * (zs - shapely.get_y(q)) - (dz / n) * (xs - shapely.get_x(q))
        return np.where(cross >= 0, 1, -1)

    def point(self, t, off, side):
        q = self.line.interpolate(min(max(t, 0.0), self.length))
        tx, tz = self.tangent(min(max(t, 0.0), self.length))
        return q.x - tz * off * side, q.y + tx * off * side

    def points(self, ts, off, side):
        """向量化的 point：ts 為 numpy 陣列"""
        ts = np.clip(ts, 0.0, self.length)
        q = shapely.line_interpolate_point(self.line, ts)
        qa = shapely.line_interpolate_point(self.line, np.clip(ts - 0.05, 0.0, self.length))
        qb = shapely.line_interpolate_point(self.line, np.clip(ts + 0.05, 0.0, self.length))
        dx, dz = shapely.get_x(qb) - shapely.get_x(qa), shapely.get_y(qb) - shapely.get_y(qa)
        n = np.hypot(dx, dz)
        n[n == 0] = 1.0
        tx, tz = dx / n, dz / n
        return shapely.get_x(q) - tz * off * side, shapely.get_y(q) + tx * off * side

    def near_junction(self, x, z):
        return any(math.hypot(x - jx, z - jz) < JUNCTION_R for jx, jz in self.junctions)


class Island:
    """一個區（island_id）的街廓與道路資料"""

    def __init__(self, name, geom, face, roads, rails):
        self.name, self.geom, self.face = name, geom, face
        rs = [r for r in roads if len(r['coords']) >= 2]
        self.road_lines = [LineString(r['coords']) for r in rs]
        self.road_names = [r['name'] or '' for r in rs]
        self.road_tree = STRtree(self.road_lines) if self.road_lines else None
        bands = [ln.buffer(road_half(r), cap_style='flat', join_style='mitre', mitre_limit=2.2) for r, ln in zip(rs, self.road_lines)]
        reach = geom.buffer(4.0)
        self.rail = rails.intersection(reach) if rails is not None else None
        self.rail_band = self.rail.buffer(RAIL_BAND) if self.rail is not None and not self.rail.is_empty else None
        cut = unary_union(bands + ([self.rail_band] if self.rail_band is not None else []))
        left = face.difference(cut)
        self.blocks = [g for g in getattr(left, 'geoms', [left]) if g.geom_type == 'Polygon' and g.area >= BLOCK_MIN_AREA]
        self.block_tree = STRtree(self.blocks)
        self.inner = [b.buffer(-BLOCK_EPS) for b in self.blocks]
        # 同名道路合併成路段鏈
        by = {}
        for r, ln in zip(rs, self.road_lines):
            if r['name']:
                by.setdefault(r['name'], []).append((ln, road_half(r)))
        self.chains = {}
        for nm in sorted(by):
            merged = linemerge([ln for ln, _ in by[nm]])
            lines = list(getattr(merged, 'geoms', [merged]))
            hw = max(h for _, h in by[nm])
            lines.sort(key=lambda g: (round(g.coords[0][0], 3), round(g.coords[0][1], 3), round(g.length, 3)))
            self.chains[nm] = [Chain(nm, g, hw, k) for k, g in enumerate(lines)]
        self._junctions_done = False

    def _compute_junctions(self):
        """每條路段鏈與其他路（名稱不同）的交點；最近路判定的路口例外用。以 STRtree 查詢相交候選"""
        for nm, cs in self.chains.items():
            for c in cs:
                pts = []
                for k in self.road_tree.query(c.line, predicate='intersects'):
                    if self.road_names[int(k)] == nm:
                        continue
                    ip = self.road_lines[int(k)].intersection(c.line)
                    pts += [(g.x, g.y) for g in getattr(ip, 'geoms', [ip]) if g.geom_type == 'Point']
                c.junctions = sorted(set((round(x, 3), round(z, 3)) for x, z in pts))
        self._junctions_done = True

    def chains_ready(self):
        if not self._junctions_done:
            self._compute_junctions()
        return self.chains

    def block_of(self, x, z):
        """座標所在的區塊編號；落在道路帶、軌道帶、水上或島外時取最近的區塊（決定性：距離相同取編號小者）"""
        p = Point(x, z)
        hit = self.block_tree.query(p, predicate='intersects')
        if len(hit):
            return int(min(hit))
        d = shapely.distance(self.blocks, p)
        return int(np.argmin(d))

    def block_ids(self, xs, zs):
        return [self.block_of(x, z) for x, z in zip(xs, zs)]

    def nearest_road_name(self, x, z):
        if self.road_tree is None:
            return None
        i = int(self.road_tree.query_nearest(Point(x, z))[0])
        return self.road_names[i]

    def nearest_roads(self, xs, zs):
        """向量化：每個點最近的畫出道路名稱"""
        if self.road_tree is None:
            return [None] * len(xs)
        pts = shapely.points(np.column_stack([xs, zs]))
        res = self.road_tree.query_nearest(pts, all_matches=False)
        out = [None] * len(xs)
        for a, b in zip(res[0], res[1]):
            out[int(a)] = self.road_names[int(b)]
        return out

    def near_junction_any(self, names, xs, zs):
        """向量化：各點是否離 names 任一條路的任一路口不到 JUNCTION_R（回傳布林陣列）"""
        xs, zs = np.atleast_1d(np.asarray(xs, dtype=float)), np.atleast_1d(np.asarray(zs, dtype=float))
        self.chains_ready()
        out = np.zeros(len(xs), dtype=bool)
        for nm in names:
            for c in self.chains.get(nm, []):
                for jx, jz in c.junctions:
                    out |= np.hypot(xs - jx, zs - jz) < JUNCTION_R
        return out

    def address_road(self, address, district, x, z, reach):
        """地址對應的道路：先依地址路名（含段的完整名優先）、再依「A 路與 B 路口」的另一條路，取第一個同島有畫出的名稱；
        離座標最近的路段鏈離座標在 reach 以內才算。回傳 (路段鏈, 可接受的最近路名集合, 距離)，不合回傳 None"""
        self.chains_ready()
        names, partner = parse_road(address, district), parse_junction(address, district)
        p = Point(x, z)
        for group in (names, partner):
            for nm in group:
                cs = self.chains.get(nm)
                if cs:
                    c = min(cs, key=lambda c: (c.line.distance(p), c.id))
                    d = c.line.distance(p)
                    return (c, {c.name} | {n for n in partner if n in self.chains}, d) if d <= reach else None
        return None

    def best_chain_of(self, names, x, z):
        """names（依優先序）中，同島有畫出的路裡離座標最近的路段鏈；都沒有回傳 None"""
        p = Point(x, z)
        best = None
        for rank, nm in enumerate(names):
            for c in self.chains.get(nm, []):
                k = (c.line.distance(p), rank, c.id)
                if best is None or k < best[0]:
                    best = (k, c)
        return best[1] if best else None

    def adjacent_blocks(self, chain, side, x, z):
        """沿 chain 兩側、緊貼道路帶（側別在放置點逐點檢查）（街廓邊界離中心線不超過路寬一半加 ADJ_SLACK）的街廓編號，依離 (x, z) 由近到遠"""
        key = (chain.name, chain.id)
        cache = self.__dict__.setdefault('_adj', {})
        if key not in cache:
            ids = []
            for i, b in enumerate(self.blocks):
                if b.distance(chain.line) > chain.hw + ADJ_SLACK:
                    continue
                ids.append(i)
            cache[key] = ids
        p = Point(x, z)
        return sorted(cache[key], key=lambda i: (self.blocks[i].distance(p), i))

    def best_chain(self, name, x, z):
        """同名道路中離座標最近的路段鏈；沒有此路名回傳 None"""
        cs = self.chains.get(name)
        if not cs:
            return None
        p = Point(x, z)
        return min(cs, key=lambda c: (c.line.distance(p), c.id))


def build_islands(scene, roads, isl_geoms):
    """isl_geoms：{island_id: {'geom','face','isl', ...}}（place_poi.islands_from_scene 的輸出，以 id 為鍵）。回傳 {island_id: Island}"""
    rails = unary_union([ln for _, _, ln in rg.rail_lines(scene)])
    by_isl = {}
    for r in roads:
        by_isl.setdefault(r['isl'], []).append(r)
    out = {}
    for iid, g in isl_geoms.items():
        out[iid] = Island(iid, g['geom'], g['face'], by_isl.get(g['isl'], []), rails)
    return out
