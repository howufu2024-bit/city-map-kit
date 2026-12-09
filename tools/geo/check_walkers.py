# -*- coding: utf-8 -*-
"""驗收：旅客位置都在島頂面或道路拱橋橋面上，且不穿過建築與景點模型；只在指定的軌道下方穿越點從高架軌道下方穿過。

先呼叫 node tools/geo/sample_walkers.mjs（與前端同一套步行模擬）抽樣 N 個旅客位置，再用 shapely 檢查：
  - 不在橋上的點：落在所屬島的頂面多邊形內，離裝飾建築、景點與地標佔地至少 BODY（旅客腳下的身體半徑）；
    在高架軌道下方（離軌道曲線不到 RAIL_GAP，曲線與 web/js/rail.js 相同，見 rail_geom.py）時，必須落在 walknet.json 的穿越範圍內
    （沿軌道 ±cross_half、垂直軌道 ±cross_depth 的矩形），且正在走的旅客面向與軌道夾角至少 CROSS_ANGLE；
  - 在橋上的點：落在該座道路拱橋的橋面矩形內（橋寬依 web/js/config.js 的 ROADS.bridge.width、numWidth）。
另做兩項靜態檢查（不靠抽樣）：
  - 穿越點清單：每處離最近立柱（扣掉穿越範圍半寬）至少 CROSS_PILLAR、穿越範圍離車站月台中心至少 cor.CROSS_STATION、
    離軌道拱橋端點至少 cor.CROSS_BRIDGE；
  - walknet 每條穿過軌道曲線的陸上邊：交點在穿越範圍內、與軌道夾角至少 CROSS_ANGLE。
另做連通區檢查：每座浮島的路網節點（所有邊含跨島橋，節點依所屬連通塊分組）中，含景點停靠點的連通塊（旅客從停靠點出發，
只有這種塊裡的動物會走動）不得超過 MAX_ISLAND_COMPS；沒有停靠點的小口袋（被景點佔地、海岸或軌道圍住，前端推薦路線當踏腳石）只列出不計入。
港灣老城島、市中心島、旗津島與全部區域島（scene.json islands 的 kind 為 region）固定印出各塊節點數與停靠點數；環境變數 KH_WALKNET 可指定另一份 walknet.json（故意失敗測試用）。
任一項不合格 exit 1。
用法：.venv/Scripts/python -X utf8 tools/geo/check_walkers.py [樣本數，預設 2000]
"""
import json
import math
import os
import subprocess
import sys
import tempfile

import shapely
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_walknet as bw  # noqa: E402
import city as C  # noqa: E402
import corridors as cor  # noqa: E402
import rail_geom as rg  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
BODY = 0.1
RAIL_GAP = 0.25
CROSS_ANGLE = 60
CROSS_PILLAR = 0.3
BRIDGE_WIDTH = {0: 0.5, 1: 0.62}
MAX_ISLAND_COMPS = 1         # 每座浮島路網的連通塊數上限
WATCH_ISLANDS = ('港灣老城島', '市中心島', '旗津島')  # 固定印出連通塊明細的島
MODEL_SIZE_BY = {'tower': 1.4, 'park': 1.45, 'market': 1.45, 'mountain': 1.6, 'beach': 1.45, 'oldstreet': 1.4, 'tunnel': 1.6, 'fort': 1.3, 'village': 1.4, 'monument': 1.45, 'lighthouse': 1.4, 'pier': 1.45, 'airport': 1.3}


def rect(cx, cz, w, d, ry):
    r = box(-w / 2, -d / 2, w / 2, d / 2)
    return affinity.translate(affinity.rotate(r, -ry, origin=(0, 0), use_radians=True), cx, cz)


def walknet_points(w):
    n = w['nodes']
    pts = [(n[i], n[i + 1], n[i + 2]) for i in range(0, len(n), 3)]
    for g in w['grids']:
        c = g['cells']
        pts += [(c[i] * g['step'], c[i + 1] * g['step'], g['isl']) for i in range(0, len(c), 3)]
    return pts


def walknet_land_edges(w, pts):
    """陸上邊（道路、小徑，不含橋）：[(a, b)]，含格點遮罩表示的隱含邊"""
    out = []
    e = w['edges']
    for i in range(0, len(e), 3):
        if e[i + 2] < 0:
            out.append((pts[e[i]], pts[e[i + 1]]))
    dirs = {1: (1, 0), 2: (0, 1), 4: (1, 1), 8: (1, -1)}
    for g in w['grids']:
        c, st = g['cells'], g['step']
        for i in range(0, len(c), 3):
            for bit, (di, dj) in dirs.items():
                if c[i + 2] & bit:
                    out.append(((c[i] * st, c[i + 1] * st), ((c[i] + di) * st, (c[i + 1] + dj) * st)))
    return out


def island_components(w, pts, names):
    """每座島的連通塊：以全部邊（陸上、橋、格點遮罩）並查，島內節點依所屬連通塊分組。回傳 {島名: [(節點數, 停靠點數)]}，節點數由大到小"""
    return _components(w, pts, names)[0]


def _components(w, pts, names):
    par = list(range(len(pts)))

    def find(x):
        while par[x] != x:
            par[x] = par[par[x]]
            x = par[x]
        return x
    e = w['edges']
    for i in range(0, len(e), 3):
        par[find(e[i])] = find(e[i + 1])
    base = len(w['nodes']) // 3
    for g in w['grids']:
        c = g['cells']
        idx = {(c[i], c[i + 1]): base + i // 3 for i in range(0, len(c), 3)}
        for i in range(0, len(c), 3):
            for bit, (di, dj) in ((1, (1, 0)), (2, (0, 1)), (4, (1, 1)), (8, (1, -1))):
                if c[i + 2] & bit:
                    par[find(idx[(c[i], c[i + 1])])] = find(idx[(c[i] + di, c[i + 1] + dj)])
        base += len(c) // 3
    cnt = {}
    for i, (_, _, isl) in enumerate(pts):
        cnt.setdefault((isl, find(i)), [0, 0])[0] += 1
    for node in set(w['stops'].values()):
        cnt[(pts[node][2], find(node))][1] += 1
    out = {}
    for (isl, _), v in cnt.items():
        out.setdefault(names[isl], []).append(tuple(v))
    return {k: sorted(v, reverse=True) for k, v in out.items()}, find, cnt


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 2000
    tmp = os.path.join(tempfile.gettempdir(), 'kh_walker_samples.json')
    subprocess.run(['node', os.path.join(ROOT, 'tools', 'geo', 'sample_walkers.mjs'), tmp, str(n)], check=True)
    data = json.load(open(tmp, encoding='utf-8'))
    os.remove(tmp)
    scene = json.load(open(os.path.join(C.GEO, 'scene.json'), encoding='utf-8'))
    decor = json.load(open(os.path.join(C.GEO, 'decor.json'), encoding='utf-8'))
    pois = json.load(open(os.path.join(C.POI, 'poi-scene.json'), encoding='utf-8'))['pois']
    walknet = json.load(open(os.environ.get('KH_WALKNET') or os.path.join(C.GEO, 'walknet.json'), encoding='utf-8'))
    names = {d['isl']: d['name'] for d in scene['islands']}
    names.update({s['isl']: s['name'] for s in scene['satellites']})

    # 島頂面：核心島的島形扣掉島面上的河道與湖面（旅客不可走進水裡，只能從河上小橋過）
    tops = {}
    for d in scene['islands']:
        water = [Polygon(w['rings'][0], w['rings'][1:]).buffer(0) for w in scene['water'] if w['isl'] == d['isl']]
        tops[d['isl']] = unary_union([Polygon(r[0], r[1:]).buffer(0) for r in d['polys']]).difference(unary_union(water))
    for s in scene['satellites']:
        tops[s['isl']] = Polygon(s['rings'][0], s['rings'][1:]).buffer(0)
    for p in tops.values():
        shapely.prepare(p)
    blocks = [rect(h[0], h[1], h[4], h[5], h[2]) for h in decor['houses']]
    for p in pois:
        rad = p['footprint'] * 0.525 if p.get('featured') else MODEL_SIZE_BY.get(p['model'], 1.3) * 0.5 * p.get('scale', 1)
        blocks.append(Point(p['wx'], p['wz']).buffer(rad, quad_segs=10))
    tree = shapely.STRtree(blocks)
    rail_lines = rg.rail_lines(scene)
    rail = unary_union([ln for _, _, ln in rail_lines])
    shapely.prepare(rail)
    decks = [LineString([(b[0], b[1]), (b[2], b[3])]).buffer(BRIDGE_WIDTH[b[6]] / 2, cap_style='flat') for b in walknet['bridges']]

    # ── 穿越點清單 ──
    half, depth = walknet['cross_half'], walknet['cross_depth']
    crossings = walknet.get('crossings', [])
    zones = [cor.gap_rect(c[0], c[1], c[2], c[3], half, depth) for c in crossings]
    zone_union = unary_union(zones) if zones else Polygon()
    shapely.prepare(zone_union)
    pillars = [pt for _, _, cv in rg.rail_curves(scene) for pt in cv.pillars()]
    plats = rg.platforms(scene)
    rail_ends = [pt for b in scene['bridges'] if b['kind'] == 'rail' for pt in (tuple(b['a']), tuple(b['b']))]
    bad_cross = []
    by_isl = {}
    print(f'軌道下方穿越點 {len(crossings)} 處（穿越範圍：沿軌道 ±{half}、垂直軌道 ±{depth}）：')
    for c, zone in zip(crossings, zones):
        x, z, tx, tz, isl = c
        pd = min(math.hypot(px - x, pz - z) for px, pz in pillars) - half
        sd, sname = min((zone.distance(Point(px, pz)), nm) for nm, px, pz in plats)
        bd = min(math.hypot(bx - x, bz - z) for bx, bz in rail_ends)
        ok = pd >= CROSS_PILLAR and sd >= cor.CROSS_STATION and bd >= cor.CROSS_BRIDGE
        by_isl[names[isl]] = by_isl.get(names[isl], 0) + 1
        print(f'  {names[isl]} ({x:.2f}, {z:.2f})：穿越範圍離最近立柱 {pd:.2f}、離月台中心 {sd:.2f}（{sname}）、離軌道拱橋端點 {bd:.2f}' + ('' if ok else ' ← 不合格'))
        if not ok:
            bad_cross.append((x, z))
    print('各島穿越點：' + '、'.join(f'{k} {v}' for k, v in by_isl.items()))

    # ── walknet 穿過軌道的邊 ──
    pts = walknet_points(walknet)
    edges = walknet_land_edges(walknet, pts)
    segs = shapely.linestrings([[a[:2], b[:2]] for a, b in edges])
    rtree = shapely.STRtree([ln for _, _, ln in rail_lines])
    hit = rtree.query(segs, predicate='intersects')
    bad_edge = []
    angles = []
    for ei, ri in sorted(set(zip(hit[0].tolist(), hit[1].tolist()))):
        (a, b), ln = edges[ei], rail_lines[ri][2]
        for q, ang in rg.edge_cross_hits(a, b, ln):
            angles.append(ang)
            if ang < CROSS_ANGLE or not zone_union.contains(q):
                bad_edge.append((round(q.x, 2), round(q.y, 2), round(ang, 1)))
    print(f'walknet 穿過軌道的陸上邊 {len(angles)} 條：最小夾角 {min(angles):.1f}°，不在穿越範圍或夾角不足 {len(bad_edge)} 條' if angles else 'walknet 沒有穿過軌道的邊')

    # ── 每座島的連通塊 ──
    comps_by_island, uf_find, comp_cnt = _components(walknet, pts, names)
    walk_comps = {k: [v for v in vs if v[1] > 0] for k, vs in comps_by_island.items()}
    bad_comp = {k: v for k, v in walk_comps.items() if len(v) > MAX_ISLAND_COMPS}
    for nm in WATCH_ISLANDS + tuple(i['name'] for i in scene['islands'] if i.get('kind') == 'region'):
        v = comps_by_island.get(nm, [])
        print(f'連通區 {nm}：含停靠點的 {len(walk_comps.get(nm, []))} 塊（上限 {MAX_ISLAND_COMPS}）；全部 {len(v)} 塊，（節點數, 停靠點數）{v}')
    pockets = {k: [v for v in vs if v[1] == 0] for k, vs in comps_by_island.items()}
    print(f'全部 {len(comps_by_island)} 座島含停靠點的連通塊數超過 {MAX_ISLAND_COMPS} 的：' + ('、'.join(f'{k} {len(v)} 塊{v}' for k, v in bad_comp.items()) or '無')
          + '；無停靠點的口袋：' + ('、'.join(f'{k} {v}' for k, v in pockets.items() if v) or '無'))

    # ── 景點停靠點：除 NO_STOP 外都要有；停靠距離不超過 MAX_STOP，FAR_STOP 例外且停靠點要在主連通塊（節點數 100 以上）──
    stops = walknet['stops']
    poi_by_id = {p['id']: p for p in pois}
    node_xz = {}
    bad_stop = []
    missing = [pid for pid in poi_by_id if pid not in stops and pid not in bw.NO_STOP]
    has_nostop = [pid for pid in bw.NO_STOP if pid in stops]
    far_too = []
    far_pocket = []
    far_dists = {}
    for pid, node in stops.items():
        p = poi_by_id[pid]
        rad = p['footprint'] * 0.525 if p.get('featured') else MODEL_SIZE_BY.get(p['model'], 1.3) * 0.5 * p.get('scale', 1)
        d = math.hypot(pts[node][0] - p['wx'], pts[node][1] - p['wz']) - rad
        if pid in bw.FAR_STOP:
            far_dists[pid] = round(d, 2)
            if d > bw.FAR_STOP[pid] + 1e-6 or bw.FAR_STOP[pid] > 4.8:
                far_too.append((pid, round(d, 2)))
            if comp_cnt[(pts[node][2], uf_find(node))][0] < 100:
                far_pocket.append(pid)
        elif d > bw.MAX_STOP + 1e-6:
            far_too.append((pid, round(d, 2)))
    for pid in bw.FAR_STOP:
        if pid not in stops:
            missing.append(pid)
    print(f'停靠點：{len(stops)} 筆；缺停靠點（NO_STOP 以外）{len(missing)} {missing}；NO_STOP 卻有停靠點 {has_nostop}；超過距離上限 {len(far_too)} {far_too}；FAR_STOP 停靠點落在口袋 {far_pocket}')
    print('FAR_STOP 實際停靠距離（離佔地邊緣）：' + '、'.join(f'{k} {v}' for k, v in sorted(far_dists.items())))
    bad_stop = missing + has_nostop + far_too + far_pocket

    # ── 抽樣旅客 ──
    bad_top, bad_block, bad_bridge, bad_rail, bad_angle = [], [], [], [], []
    on_bridge = 0
    under = 0
    under_angles = []
    for x, z, isl, br, t, heading, moving in data['samples']:
        pt = Point(x, z)
        if br >= 0:
            on_bridge += 1
            if not decks[br].buffer(1e-3).contains(pt):
                bad_bridge.append((x, z, br))
            continue
        if not tops[isl].contains(pt):
            bad_top.append((x, z, isl))
        hit = tree.query_nearest(pt, max_distance=BODY)
        if len(hit):
            bad_block.append((x, z, isl))
        if rail.distance(pt) < RAIL_GAP:
            under += 1
            if not zone_union.contains(pt):
                bad_rail.append((x, z, isl))
            elif moving:
                # 面向與軌道切線的夾角
                best = min(rail_lines, key=lambda r: r[2].distance(pt))[2]
                s0 = best.project(pt)
                p0, p1 = best.interpolate(max(0.0, s0 - 0.05)), best.interpolate(min(best.length, s0 + 0.05))
                tx, tz = p1.x - p0.x, p1.y - p0.y
                hx, hz = math.sin(heading), math.cos(heading)
                ang = math.degrees(math.acos(min(1.0, abs(hx * tx + hz * tz) / (math.hypot(tx, tz) + 1e-12))))
                under_angles.append(ang)
                if ang < CROSS_ANGLE:
                    bad_angle.append((x, z, round(ang, 1)))
    total = len(data['samples'])
    print(f'樣本 {total}：島頂面上 {total - on_bridge}、道路拱橋上 {on_bridge}；模擬 {data["simulated"]} 秒、旅客 {data["walkers"]} 位、跨島過橋 {data["crossings"]} 次')
    print(f'在高架軌道下方（離軌道曲線不到 {RAIL_GAP}）{under} 個，其中不在穿越範圍內 {len(bad_rail)} 個；穿越時面向與軌道夾角最小 '
          + (f'{min(under_angles):.1f}°' if under_angles else '（無樣本）') + f'、不足 {CROSS_ANGLE}° {len(bad_angle)} 個')
    print(f'不在島頂面 {len(bad_top)}；離建築或景點模型不到 {BODY} {len(bad_block)}；不在橋面 {len(bad_bridge)}；穿越點位置不合格 {len(bad_cross)}；穿過軌道的邊不合格 {len(bad_edge)}；連通塊過多的島 {len(bad_comp)}；停靠點不合格 {len(bad_stop)}')
    for label, arr in (('不在島頂面', bad_top), ('貼近建築', bad_block), ('軌道下方（不在穿越範圍）', bad_rail), ('穿越角度不足', bad_angle),
                       ('不在橋面', bad_bridge), ('穿越點位置', bad_cross), ('穿過軌道的邊', bad_edge)):
        if arr:
            print(label, arr[:5])
    sys.exit(1 if bad_top or bad_block or bad_bridge or bad_rail or bad_angle or bad_cross or bad_edge or bad_comp or bad_stop else 0)


if __name__ == '__main__':
    main()
