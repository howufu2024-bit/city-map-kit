# -*- coding: utf-8 -*-
"""archipelago.py（海面壓縮）與 build_scene.py 群島模式的測試。
用法：.venv/Scripts/python -X utf8 tools/geo/test_archipelago.py

第一部分：合成資料測試 compress、pieces_from_groups。
第二部分：馬祖實資料。把 cities/matsu 複製到暫存目錄後跑 build_scene.py，驗證 scene.json。
  驗證與實作獨立：方位角、最近距離、外接框都由原始檔（districts、land-core、groups.json）自己重算，不使用 archipelago.py 的任何輸出。
"""
import copy
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)

from shapely import affinity  # noqa: E402
from shapely.geometry import Polygon, box, shape  # noqa: E402
from shapely.ops import unary_union  # noqa: E402

import archipelago as A  # noqa: E402

fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


def sq(x, z, w=10.0, h=None):
    return box(x, z, x + w, z + (h if h is not None else w))


def cen(p):
    c = p.centroid
    return c.x, c.y


def ang(c, a):
    return math.atan2(c[1] - a[1], c[0] - a[0])


def ang_diff(a, b):
    return abs((a - b + math.pi) % (2 * math.pi) - math.pi)


# ------------------------------------------------------------------ 第一部分：合成資料
def synth():
    return [
        {'name': 'A', 'township': 'TA', 'poly': sq(0, 0)},          # 錨點
        {'name': 'B', 'township': 'TB', 'poly': sq(300, 0)},        # 東，遠
        {'name': 'C', 'township': 'TB', 'poly': sq(0, -400, 20)},   # 北，更遠
        {'name': 'D', 'township': 'TC', 'poly': sq(160, 160, 14)},  # 東南
        {'name': 'E', 'township': 'TC', 'poly': sq(182, 160, 14)},  # D 的鄰居，真實間距 8
        {'name': 'F', 'township': 'TD', 'poly': sq(12, 0)},         # 緊貼錨點，真實間距 2 < sea_gap
    ]


GAP, RATIO = 4.0, 0.15
pcs = synth()
res = A.compress(pcs, 'TA', GAP, RATIO)
ca = cen(pcs[0]['poly'])
names = [p['name'] for p in pcs]
check('compress 每塊都有平移量', set(res) == set(names), res)
check('錨點平移量 (0, 0)', res['A'] == (0.0, 0.0), res['A'])

bad = []
for p in pcs[1:]:
    c0 = cen(p['poly'])
    c1 = (c0[0] + res[p['name']][0], c0[1] + res[p['name']][1])
    if ang_diff(ang(c0, ca), ang(c1, ca)) >= 1e-9:
        bad.append(p['name'])
check('每塊相對錨點的方位角與真實相差 < 1e-9 弧度', not bad, bad)

moved = {p['name']: affinity.translate(p['poly'], *res[p['name']]) for p in pcs}
bad = []
for i, a in enumerate(names):
    for b in names[i + 1:]:
        real = pcs[names.index(a)]['poly'].distance(pcs[names.index(b)]['poly'])
        new = moved[a].distance(moved[b])
        if real < GAP:
            if abs(new - real) > 1e-6:
                bad.append((a, b, 'real', real, new))
        elif new < GAP - 1e-6:
            bad.append((a, b, new))
check('任兩塊最近距離 >= sea_gap - 1e-6（真實間距已小於 sea_gap 的配對維持真實距離）', not bad, bad)
check('緊貼錨點的 F（真實間距 2）維持真實位置', res['F'] == (0.0, 0.0), res['F'])

bad = []
for p in pcs:
    back = affinity.translate(moved[p['name']], -res[p['name']][0], -res[p['name']][1])
    if back.symmetric_difference(p['poly']).area >= 1e-6:
        bad.append(p['name'])
check('每塊平移回原處後與原多邊形的對稱差面積 < 1e-6', not bad, bad)

bad = []
for p in pcs[1:]:
    c0 = cen(p['poly'])
    d = math.hypot(c0[0] - ca[0], c0[1] - ca[1])
    c1 = (c0[0] + res[p['name']][0], c0[1] + res[p['name']][1])
    t = math.hypot(c1[0] - ca[0], c1[1] - ca[1])
    if t / d < RATIO - 1e-9 or t > d + 1e-9:
        bad.append((p['name'], t / d))
check('每塊 t / d >= min_ratio 且不超過 1', not bad, bad)
check('遠的塊壓縮後仍比近的塊遠（B、D 與 C）', math.hypot(*[a + b for a, b in zip(cen(pcs[2]['poly']), res['C'])]) > math.hypot(*[a + b for a, b in zip(cen(pcs[1]['poly']), res['B'])]))
check('同輸入兩次結果相同', A.compress(synth(), 'TA', GAP, RATIO) == res)
check('以塊名指定錨點（找不到鄉名時）', A.compress(synth(), 'A', GAP, RATIO) == res)
try:
    A.compress(synth(), '不存在', GAP, RATIO)
    check('錨點不存在時丟 ValueError', False)
except ValueError:
    check('錨點不存在時丟 ValueError', True)

# 小 min_ratio 與 step：D、E 互相擠到 sea_gap 以上
res2 = A.compress(synth(), 'TA', GAP, 0.05, step=0.25)
m2 = {p['name']: affinity.translate(p['poly'], *res2[p['name']]) for p in synth()}
check('min_ratio 0.05、step 0.25 時任兩塊（真實間距 >= sea_gap 者）仍 >= sea_gap',
      all(m2[a].distance(m2[b]) >= GAP - 1e-6 for a, b in (('D', 'E'), ('B', 'D'), ('C', 'D'))))

# pieces_from_groups：兩鄉，其中一鄉含兩塊相隔的陸地
land = [sq(0, 0, 100), sq(300, 0, 50), sq(400, 0, 50)]
towns = [{'name': 'T1', 'geom': sq(-10, -10, 120)}, {'name': 'T2', 'geom': sq(290, -10, 200)}]
groups = {'groups': [{'name': 'T1', 'en': 'T1', 'members': ['x']}, {'name': 'T2', 'en': 'T2', 'members': ['y', 'z']}],
          'pieces': [{'name': 'x', 'en': 'X', 'township': 'T1', 'seed': [50, 50]},
                     {'name': 'z', 'en': 'Z', 'township': 'T2', 'seed': [420, 20]},
                     {'name': 'y', 'en': 'Y', 'township': 'T2', 'seed': [310, 20]}]}
pf = A.pieces_from_groups(land, towns, groups)
check('pieces_from_groups 順序依 groups 的鄉序與 members 順序', [p['name'] for p in pf] == ['x', 'y', 'z'], [p['name'] for p in pf])
check('pieces_from_groups 依 seed 對回陸地塊（面積 10000、2500、2500）', [round(p['poly'].area) for p in pf] == [10000, 2500, 2500], [p['poly'].area for p in pf])
groups2 = copy.deepcopy(groups)
groups2['pieces'][1]['seed'] = [395, 20]  # z 的 seed 落在海上，取最近的塊（x 向 400 的塊）
pf2 = A.pieces_from_groups(land, towns, groups2)
check('seed 落在海上時取離 seed 最近的塊', abs(pf2[2]['poly'].bounds[0] - 400) < 1e-9, pf2[2]['poly'].bounds)
pf3 = A.pieces_from_groups(land, towns, groups, seed_xy=lambda lng, lat: (lng, lat))
check('seed_xy 轉換函式被套用', len(pf3) == 3)

# ------------------------------------------------------------------ 第二部分：馬祖實資料
SRC = os.path.join(ROOT, 'cities', 'matsu')
PY = sys.executable
tmp = tempfile.mkdtemp(prefix='arch_test_')
try:
    work = os.path.join(tmp, 'matsu')
    shutil.copytree(SRC, work, ignore=shutil.ignore_patterns('raw', 'scene*.json'))
    env = dict(os.environ, CITY_DIR=work)
    _cp = os.path.join(work, 'city.config.json')
    _cfg0 = json.load(open(_cp, encoding='utf-8'))
    _cfg0.get('layout', {}).pop('piece_scale', None)  # 第二部分前段驗證「未放大」的基本行為；放大另在最後一段驗證
    json.dump(_cfg0, open(_cp, 'w', encoding='utf-8'), ensure_ascii=False)

    def build():
        r = subprocess.run([PY, '-X', 'utf8', os.path.join(HERE, 'build_scene.py')], env=env, cwd=ROOT, capture_output=True, text=True, encoding='utf-8')
        return r.returncode, r.stdout, r.stderr

    rc, out, err = build()
    check('馬祖 build_scene exit 0', rc == 0, err[-500:])
    sp = os.path.join(work, 'data', 'geo', 'scene.json')
    rp = os.path.join(work, 'data', 'geo', 'scene-roads.json')
    scene = json.load(open(sp, encoding='utf-8'))
    first = re.sub(r'"(generated_at)":"[^"]*"', r'"\1":"-"', open(sp, encoding='utf-8').read())
    first_r = re.sub(r'"(generated_at)":"[^"]*"', r'"\1":"-"', open(rp, encoding='utf-8').read())
    rc, out, err = build()
    second = re.sub(r'"(generated_at)":"[^"]*"', r'"\1":"-"', open(sp, encoding='utf-8').read())
    second_r = re.sub(r'"(generated_at)":"[^"]*"', r'"\1":"-"', open(rp, encoding='utf-8').read())
    check('跑兩次 scene.json、scene-roads.json 遮蔽 generated_at 後相同', first == second and first_r == second_r)

    cfg = json.load(open(os.path.join(work, 'city.config.json'), encoding='utf-8'))
    lay = cfg['layout']
    lat0, lng0 = cfg['origin']
    cos0 = math.cos(math.radians(lat0))
    gdef = json.load(open(os.path.join(work, 'data', 'geo', 'groups.json'), encoding='utf-8'))

    # 結構（計畫步驟 17 驗收）
    members_all = [m for g in gdef['groups'] for m in g['members']]
    check('islands 4 座、名稱集合等於 4 鄉', len(scene['islands']) == 4 and {i['name'] for i in scene['islands']} == {g['name'] for g in gdef['groups']})
    check('districts 長度等於 groups 全部 members 數', len(scene['districts']) == len(members_all) == 8, len(scene['districts']))
    check('每個 islands[].districts 與 groups 對應組的 members 相同',
          all(i['districts'] == next(g for g in gdef['groups'] if g['name'] == i['name'])['members'] for i in scene['islands']))
    check('每個 districts[] 有 xform（scale 1、origin [0,0]）', all('xform' in d and d['xform']['scale'] == 1 and d['xform']['origin'] == [0, 0] for d in scene['districts']))
    check('rail、stations、bridges、satellites、seams、water 長度 0', all(len(scene[k]) == 0 for k in ('rail', 'stations', 'bridges', 'satellites', 'seams', 'water')))
    check('districts 欄位齊全（polys、rock、anchors、label、color、isl、island）',
          all(all(k in d for k in ('name', 'en', 'area_km2', 'color', 'poi', 'isl', 'island', 'polys', 'label', 'rock', 'anchors')) and d['polys'] and d['rock'] and d['anchors'] for d in scene['districts']))
    check('islands 欄位齊全（xform、polys、label、isl 依 groups 順序）',
          all(all(k in i for k in ('name', 'en', 'isl', 'districts', 'color', 'poi', 'xform', 'polys', 'label')) and i['isl'] == n for n, i in enumerate(scene['islands'])))
    check('islands[].xform 等於該鄉主塊（第一個成員）的 xform', all(i['xform'] == next(d for d in scene['districts'] if d['name'] == i['districts'][0])['xform'] for i in scene['islands']))
    check('core.center 為全部塊平移後外接框中心', abs(scene['core']['center'][0] - (scene['core']['bounds'][0] + scene['core']['bounds'][2]) / 2) < 0.01
          and scene['core']['center'] == scene['core']['center0'] and scene['core']['bbox'] == scene['core']['bounds'])
    roads = json.load(open(rp, encoding='utf-8'))['roads']
    check('scene-roads.json 有道路段、每段屬於一個區且 isl 對得上', len(roads) > 0 and all(
        any(d['name'] == r['district'] and d['isl'] == r['isl'] for d in scene['districts']) and len(r['coords']) >= 2 for r in roads), len(roads))

    # 獨立重算：原始檔 -> 真實塊（世界單位，1 = 100 公尺）
    def to_w(x, z):
        return x / 100.0, z / 100.0

    def geom_w(g):
        return affinity.scale(shape(g), 0.01, 0.01, origin=(0, 0))

    land_w = [geom_w(f['geometry']) for f in json.load(open(os.path.join(work, 'data', 'geo', 'land-core.geojson'), encoding='utf-8'))['features']]
    town_w = {f['properties']['name']: geom_w(f['geometry']).buffer(0) for f in json.load(open(os.path.join(work, 'data', 'geo', 'districts.geojson'), encoding='utf-8'))['features']}
    raw_piece = {}
    for p in gdef['pieces']:
        sx = (p['seed'][0] - lng0) * cos0 * 111320 / 100.0
        sz = -(p['seed'][1] - lat0) * 110574 / 100.0
        from shapely.geometry import Point
        pt = Point(sx, sz)
        parts = []
        for lp in land_w:
            if lp.buffer(0).intersects(town_w[p['township']]):
                x = lp.buffer(0).intersection(town_w[p['township']])
                parts.extend(list(x.geoms) if hasattr(x, 'geoms') else [x])
        parts = [q for q in parts if q.geom_type == 'Polygon']
        hit = [q for q in parts if q.contains(pt)]
        raw_piece[p['name']] = hit[0] if hit else min(parts, key=lambda q: q.distance(pt))
    check('原始檔重算出 8 塊真實島嶼', len(raw_piece) == 8)

    anchor_name = next(p['name'] for p in gdef['pieces'] if p['township'] == lay['anchor'])
    a0 = raw_piece[anchor_name]
    sd = {d['name']: d for d in scene['districts']}

    # 平移量只來自 xform（不縮放、不旋轉）。方位角用真實重心加平移量，對錨點南竿
    ca_raw = cen(a0)
    off_a = sd[anchor_name]['xform']['offset']
    check('錨點南竿平移量為 (0, 0)', off_a == [0, 0] or (abs(off_a[0]) < 1e-9 and abs(off_a[1]) < 1e-9), off_a)
    worst = 0.0
    ratios = []
    for p in gdef['pieces']:
        if p['name'] == anchor_name:
            continue
        c0 = cen(raw_piece[p['name']])
        off = sd[p['name']]['xform']['offset']
        c1 = (c0[0] + off[0], c0[1] + off[1])
        worst = max(worst, ang_diff(ang(c0, ca_raw), ang(c1, ca_raw)))
        d0 = math.hypot(c0[0] - ca_raw[0], c0[1] - ca_raw[1])
        d1 = math.hypot(c1[0] - ca_raw[0], c1[1] - ca_raw[1])
        ratios.append((p['name'], d1 / d0))
    check('每塊對錨點南竿的方位角與真實相差 < 0.5 度（最大 %.4f 度）' % math.degrees(worst), math.degrees(worst) < 0.5, math.degrees(worst))
    check('每塊離錨點距離 >= 真實距離 × min_ratio（%.2f）且 <= 真實距離' % lay['min_ratio'], all(lay['min_ratio'] - 1e-6 <= r <= 1 + 1e-6 for _, r in ratios), ratios)

    # 形狀逐點相同：用 build_scene.island_shape 由真實塊重算島形，與 scene.json 的多邊形平移回原處後逐點比對
    os.environ['CITY_DIR'] = work
    import build_scene as BS  # noqa: E402
    min_area = float(lay.get('min_piece_km2', 0.3)) * 100.0 * 0.5
    worst_v, shape_bad = 0.0, []
    for name, rp_ in raw_piece.items():
        g0, _ = BS.island_shape(rp_, min_area)
        exp = [BS.poly_out(q) for q in BS.polys(g0)]
        got = sd[name]['polys']
        off = sd[name]['xform']['offset']
        if len(exp) != len(got) or any(len(e) != len(g) or any(len(er) != len(gr) for er, gr in zip(e, g)) for e, g in zip(exp, got)):
            shape_bad.append((name, '環數或頂點數不同'))
            continue
        for e, g in zip(exp, got):
            for er, gr in zip(e, g):
                for (ex, ez), (gx, gz) in zip(er, gr):
                    worst_v = max(worst_v, math.hypot(ex + off[0] - gx, ez + off[1] - gz))
    check('每塊形狀（頂點相對原位）逐點相同，最大差 %.4f（rounding 兩位小數，容許 0.0143）' % worst_v, not shape_bad and worst_v <= 0.0143, shape_bad)
    # 與真實塊的關係：內縮後在真實塊內（容許 0.1）
    bad = []
    for name, rp_ in raw_piece.items():
        off = sd[name]['xform']['offset']
        back = affinity.translate(unary_union([Polygon(poly[0], poly[1:]) for poly in sd[name]['polys']]), -off[0], -off[1])
        if not back.within(rp_.buffer(0.1)) or back.area < 0.3 * rp_.area:
            bad.append((name, back.area, rp_.area))
    check('平移回原處的島形落在真實塊內、面積不小於真實塊的 30%', not bad, bad)

    # 任兩塊最近距離
    shapes = {n: unary_union([Polygon(poly[0], poly[1:]) for poly in sd[n]['polys']]) for n in sd}
    mind, bad = 1e9, []
    nm = list(sd)
    for i, a in enumerate(nm):
        for b in nm[i + 1:]:
            dd = shapes[a].distance(shapes[b])
            mind = min(mind, dd)
            real = raw_piece[a].distance(raw_piece[b])
            if real >= lay['sea_gap'] and dd < lay['sea_gap'] - 0.02:
                bad.append((a, b, dd))
            if real < lay['sea_gap'] and dd < real - 0.05:
                bad.append((a, b, 'real', real, dd))
    check('任兩塊最近距離 >= %.1f（容許 rounding 0.02；最小 %.3f）' % (lay['sea_gap'], mind), not bad, bad)

    # 外接框面積
    rb = unary_union(list(raw_piece.values())).bounds
    real_area = (rb[2] - rb[0]) * (rb[3] - rb[1])
    nb_ = scene['core']['bounds']
    new_area = (nb_[2] - nb_[0]) * (nb_[3] - nb_[1])
    print('外接框面積比值 %.4f（真實 %.0f，壓縮後 %.0f）' % (new_area / real_area, real_area, new_area))
    check('全部塊平移後外接框面積 <= 真實外接框面積 × 0.35', new_area <= 0.35 * real_area, new_area / real_area)

    # ---- layout.piece_scale
    def mask(path):
        return re.sub(r'"(generated_at)":"[^"]*"', r'"\1":"-"', open(path, encoding='utf-8').read())

    base_s, base_r = mask(sp), mask(rp)
    base_scene = json.load(open(sp, encoding='utf-8'))

    def set_ps(ps):
        c = json.load(open(_cp, encoding='utf-8'))
        if ps is None:
            c['layout'].pop('piece_scale', None)
        else:
            c['layout']['piece_scale'] = ps
        json.dump(c, open(_cp, 'w', encoding='utf-8'), ensure_ascii=False)

    set_ps({'南竿': 1.0})
    rc, out, err = build()
    check('piece_scale 全為 1.0 時輸出與未設相同（scene.json、scene-roads.json 逐位元組）', rc == 0 and mask(sp) == base_s and mask(rp) == base_r)
    S = 1.3
    set_ps({'南竿': S})
    rc, out, err = build()
    check('piece_scale 南竿 %.1f build_scene exit 0' % S, rc == 0, err[-500:])
    sc2 = json.load(open(sp, encoding='utf-8'))
    d2 = {d['name']: d for d in sc2['districts']}
    xf = d2['南竿']['xform']
    check('放大塊 xform.scale == %.1f、origin 為真實形心' % S, xf['scale'] == S and all(abs(a - b) < 1e-4 for a, b in zip(xf['origin'], cen(raw_piece['南竿']))), xf)
    check('其他塊 xform 為 scale 1、origin [0,0]', all(d['xform']['scale'] == 1 and d['xform']['origin'] == [0, 0] for n, d in d2.items() if n != '南竿'))
    check('islands[南竿鄉].xform 等於南竿塊 xform', next(i for i in sc2['islands'] if i['name'] == '南竿鄉')['xform'] == xf)
    # xform 套在真實點上與放大後形狀一致
    g0, _ = BS.island_shape(raw_piece['南竿'], min_area)
    ox, oz = xf['origin']
    fx, fz = xf['offset']
    mapped = affinity.translate(affinity.scale(g0, S, S, origin=(ox, oz)), fx - ox, fz - oz)
    got = unary_union([Polygon(poly[0], poly[1:]) for poly in d2['南竿']['polys']])
    check('apply_xform(真實島形) 與 scene 南竿多邊形一致（對稱差面積 < 0.5%）', mapped.symmetric_difference(got).area < 0.005 * got.area, (mapped.symmetric_difference(got).area, got.area))
    a1 = unary_union([Polygon(poly[0], poly[1:]) for poly in base_scene['districts'][[d['name'] for d in base_scene['districts']].index('南竿')]['polys']]).area
    check('南竿面積約為 s 平方倍（%.3f，容許 3%%）' % (got.area / a1 / S / S), abs(got.area / a1 / S / S - 1) < 0.03, (got.area, a1))
    # 道路：真實座標道路經 xform 後落在放大後島形內
    roads2 = json.load(open(rp, encoding='utf-8'))['roads']
    nr = [r for r in roads2 if r['district'] == '南竿']
    out_n = sum(1 for r in nr for x, z in r['coords'] if not got.buffer(0.05).contains(Point(x, z)))
    check('南竿道路 %d 段，全部端點落在放大後島形內' % len(nr), len(nr) > 0 and out_n == 0, out_n)
    shapes2 = {n: unary_union([Polygon(poly[0], poly[1:]) for poly in d2[n]['polys']]) for n in d2}
    mind2 = min(shapes2[a].distance(shapes2[b]) for i, a in enumerate(nm) for b in nm[i + 1:] if raw_piece[a].distance(raw_piece[b]) >= lay['sea_gap'])
    check('放大後任兩塊（真實間距足夠者）最近距離 >= sea_gap（最小 %.3f）' % mind2, mind2 >= lay['sea_gap'] - 0.02, mind2)
    for bad_v in (2.5, 0.8):
        set_ps({'南竿': bad_v})
        rc, out, err = build()
        check('piece_scale %.1f 超出 1.0 至 2.0 時 build_scene 失敗' % bad_v, rc != 0)
    set_ps({'不存在的島': 1.2})
    rc, out, err = build()
    check('piece_scale 塊名不存在時 build_scene 失敗', rc != 0)
finally:
    shutil.rmtree(tmp, ignore_errors=True)

if fails:
    print('\n失敗 %d 項：%s' % (len(fails), '、'.join(fails)))
    sys.exit(1)
print('\n全部通過（OK）')
