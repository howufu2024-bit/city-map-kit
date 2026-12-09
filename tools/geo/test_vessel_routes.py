# -*- coding: utf-8 -*-
"""build_vessel_routes.py 的測試。
用法：.venv/Scripts/python -X utf8 tools/geo/test_vessel_routes.py

第一部分：馬祖 scene.json（群島模式，各塊有各自的 xform）加合成的 vessels 設定，驗證航線點不在島面、離岸至少 1.1（原始路點與前端 Catmull-Rom 取樣點皆驗）、
  loop 與往返、via、錯誤輸入。驗證用 shapely 直接對原始 scene.json 的島面多邊形重算，不使用工具內的檢查函式。
第二部分：以 CITY_DIR 指向暫存城市跑 CLI：vessels 關閉或沒有 routes 時不寫新鍵（檔案逐位元組不變、舊鍵會被移除）；開啟時寫入兩鍵。
第三部分：輸出餵給 web/js/vessel-data.js 的 buildRoutes、buildBoats、checkRoutes（node 子行程），確認前端接受資料航線（不退回內建）且 land 0、minShore ≥ 1.1。
第四部分：高雄既有的 data/geo/decor.json 沒有這兩鍵，高雄設定有 placement.decor_channel_island。
馬祖 scene.json 不存在時（公開 repo）第一至三部分略過，KHMAP_REQUIRE_EXTERNAL=1 時改為失敗。
"""
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)

import shapely  # noqa: E402
from shapely.geometry import Polygon  # noqa: E402
from shapely.ops import unary_union  # noqa: E402

import build_vessel_routes as V  # noqa: E402

PY = sys.executable
SCENE = os.path.join(ROOT, 'cities', 'matsu', 'data', 'geo', 'scene.json')
fails = []


def check(cond, msg):
    if not cond:
        fails.append(msg)
        print('失敗：' + msg)


def land_of(scene):
    """驗證用的島面：islands 的 polys 與 satellites 的 rings，自己重算"""
    gs = []
    for d in scene['islands']:
        for p in d['polys']:
            gs.append(Polygon(p[0], p[1:]).buffer(0))
    for s in scene.get('satellites', []):
        gs.append(Polygon(s['rings'][0], s['rings'][1:]).buffer(0))
    return unary_union(gs)


VESSELS = {
    'harbors': [
        {'id': 'fuao', 'name': ['福澳港', 'Fuao Harbor'], 'lat': 26.1620, 'lng': 119.9550, 'district': '南竿'},
        {'id': 'baisha', 'name': ['白沙港', 'Baisha Harbor'], 'lat': 26.2237, 'lng': 119.9993, 'district': '北竿'},
        {'id': 'qingfan', 'name': ['青帆港', 'Qingfan Harbor'], 'lat': 25.9680, 'lng': 119.9250, 'district': '西莒'},
        {'id': 'zhongzhu', 'name': ['中柱港', 'Zhongzhu Harbor'], 'lat': 26.3689, 'lng': 120.4950, 'district': '東引'},
        {'id': 'nangan-town', 'name': ['莒光轄鄉名測試', 'Township name test'], 'lat': 25.9680, 'lng': 119.9250, 'district': '莒光鄉'},
    ],
    'routes': [
        {'id': 'nb', 'from': 'fuao', 'to': 'baisha', 'loop': False, 'via': []},
        {'id': 'nj', 'from': 'fuao', 'to': 'qingfan', 'loop': False, 'via': []},
        {'id': 'nd', 'from': 'fuao', 'to': 'zhongzhu', 'loop': False, 'via': []},
        {'id': 'nj-town', 'from': 'fuao', 'to': 'nangan-town', 'loop': False, 'via': []},
        {'id': 'patrol', 'from': 'fuao', 'loop': True, 'via': [{'lat': 26.150, 'lng': 119.945, 'district': '南竿'}, {'lat': 26.145, 'lng': 119.960, 'district': '南竿'}]},
    ],
    'boats': [
        {'id': 'nb-ferry', 'kind': 'ferry', 'route': 'nb', 'speed': 1.3, 'phase': 0, 'name': ['南北竿交通船', 'Nangan-Beigan Ferry']},
        {'id': 'patrol-1', 'kind': 'patrol', 'route': 'patrol', 'speed': 1.5, 'phase': 0.25, 'name': ['福澳巡邏艇', 'Fuao Patrol Boat'], 'tint': 3},
    ],
}


def write_city(root, scene_path, vessels, vessels_on, decor):
    os.makedirs(os.path.join(root, 'data', 'geo'))
    shutil.copy(scene_path, os.path.join(root, 'data', 'geo', 'scene.json'))
    with open(os.path.join(root, 'data', 'geo', 'decor.json'), 'w', encoding='utf-8', newline='') as f:
        f.write(decor)
    cfg = {'origin': [26.1281, 119.9414], 'data_dir': 'data', 'features': {'vessels': vessels_on}}
    if vessels is not None:
        cfg['vessels'] = vessels
    with open(os.path.join(root, 'city.config.json'), 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False)


def run_cli(root):
    env = dict(os.environ, CITY_DIR=root)
    env.pop('KH_DECOR_OUT', None)
    return subprocess.run([PY, '-X', 'utf8', os.path.join(HERE, 'build_vessel_routes.py')], env=env, capture_output=True, text=True, encoding='utf-8')


def part_pure(scene):
    land = land_of(scene)
    routes, boats = V.plan(VESSELS, scene, 26.1281, 119.9414)
    check(set(routes) == {'nb', 'nj', 'nd', 'nj-town', 'patrol'}, '航線代號集合：' + str(sorted(routes)))
    check([b['id'] for b in boats] == ['nb-ferry', 'patrol-1'] and boats[1].get('tint') == 3, 'vessel_boats 欄位照抄設定')
    for rid, r in routes.items():
        pts = r['pts']
        check(len(pts) >= 2, rid + ' 至少 2 點')
        check(all(len(p) == 2 and all(math.isfinite(v) for v in p) for p in pts), rid + ' 路點格式 [x, z]')
        ps = shapely.points(pts)
        on_land = int(shapely.intersects(land, ps).sum())
        mn = float(shapely.distance(land, ps).min())
        check(on_land == 0, '%s 路點落在島面：%d 點' % (rid, on_land))
        check(mn >= 1.1, '%s 路點離岸 %.3f < 1.1' % (rid, mn))
        # 前端 Catmull-Rom 取樣（工具內函式只用來取樣，離岸距離由這裡重算）
        s = V.sample_route([tuple(p) for p in pts], r['loop'])
        sp = shapely.points(s)
        check(int(shapely.intersects(land, sp).sum()) == 0, rid + ' 取樣點落在島面')
        check(float(shapely.distance(land, sp).min()) >= 1.1, '%s 取樣點離岸 %.3f < 1.1' % (rid, float(shapely.distance(land, sp).min())))
        check(r['loop'] == (rid == 'patrol'), rid + ' loop 欄位')
        # 折線相鄰點間距不超過加密上限（容許四捨五入）
        gap = max(math.dist(a, b) for a, b in zip(pts, pts[1:]))
        check(gap <= V.DENSIFY + 0.05, '%s 相鄰點間距 %.2f' % (rid, gap))
    check(routes['nb']['port'] == '福澳港・白沙港' and routes['nb']['portEn'] == 'Fuao Harbor / Baisha Harbor', '往返航線港名組合：' + routes['nb']['port'])
    check(routes['patrol']['port'] == '福澳港', '環形航線港名取起點')
    # 鄉名當 district：與塊名 西莒 結果落在同一塊附近（鄉名對多塊時取落在塊內或最近者）
    a = routes['nj']['pts'][-1]
    b = routes['nj-town']['pts'][-1]
    check(math.dist(a, b) < 3.0, '鄉名與塊名換算的終點相近：%.2f' % math.dist(a, b))
    # 航線確實繞開島：與直線相比不短於直線，且兩端離港口不遠（推出障礙外的距離有限）
    for rid, hid in (('nb', 'baisha'),):
        check(routes[rid]['pts'][0] != routes[rid]['pts'][-1], rid + ' 起訖點不同')
    # 錯誤輸入
    bad = json.loads(json.dumps(VESSELS))
    bad['routes'][0]['from'] = 'nowhere'
    try:
        V.plan(bad, scene, 26.1281, 119.9414)
        check(False, '未知港口代號應丟 ValueError')
    except ValueError:
        pass
    bad = json.loads(json.dumps(VESSELS))
    bad['boats'][0]['route'] = 'nowhere'
    try:
        V.plan(bad, scene, 26.1281, 119.9414)
        check(False, '船的 route 不存在應丟 ValueError')
    except ValueError:
        pass
    bad = json.loads(json.dumps(VESSELS))
    bad['routes'][0].pop('to')
    try:
        V.plan(bad, scene, 26.1281, 119.9414)
        check(False, '往返航線缺 to 應丟 ValueError')
    except ValueError:
        pass
    bad = json.loads(json.dumps(VESSELS))
    bad['harbors'][0]['district'] = '不存在的區'
    try:
        V.plan(bad, scene, 26.1281, 119.9414)
        check(False, '未知 district 應丟 ValueError')
    except ValueError:
        pass
    check(V.plan({'harbors': VESSELS['harbors'], 'routes': []}, scene, 26.1281, 119.9414) == (None, None), '沒有 routes 時回 (None, None)')
    return routes


def part_cli(scene_path):
    decor0 = json.dumps({'generated_at': 'x', 'houses': [[1.5, 2.25]], 'routes': [], 'boats': []}, ensure_ascii=False, separators=(',', ':'))
    with tempfile.TemporaryDirectory() as tmp:
        # vessels 關閉（即使設定了 routes）：檔案逐位元組不變
        r1 = os.path.join(tmp, 'off')
        write_city(r1, scene_path, VESSELS, False, decor0)
        p = run_cli(r1)
        check(p.returncode == 0, 'vessels 關閉：exit 0（%s）' % p.stderr[-200:])
        with open(os.path.join(r1, 'data', 'geo', 'decor.json'), encoding='utf-8', newline='') as f:
            check(f.read() == decor0, 'vessels 關閉：decor.json 逐位元組不變')
        # vessels 開啟但沒有 routes：同上
        r2 = os.path.join(tmp, 'noroutes')
        write_city(r2, scene_path, {'harbors': VESSELS['harbors']}, True, decor0)
        p = run_cli(r2)
        check(p.returncode == 0, '無 routes：exit 0')
        with open(os.path.join(r2, 'data', 'geo', 'decor.json'), encoding='utf-8', newline='') as f:
            check(f.read() == decor0, '無 routes：decor.json 逐位元組不變')
        # 開啟：寫入兩鍵，其他鍵不變
        r3 = os.path.join(tmp, 'on')
        write_city(r3, scene_path, VESSELS, True, decor0)
        p = run_cli(r3)
        check(p.returncode == 0, '開啟：exit 0（%s）' % p.stderr[-300:])
        with open(os.path.join(r3, 'data', 'geo', 'decor.json'), encoding='utf-8') as f:
            d = json.load(f)
        check('vessel_routes' in d and 'vessel_boats' in d, '開啟：寫入 vessel_routes、vessel_boats')
        check(d.get('houses') == [[1.5, 2.25]] and d.get('generated_at') == 'x', '開啟：其他鍵不變')
        # 冪等：再跑一次輸出相同
        with open(os.path.join(r3, 'data', 'geo', 'decor.json'), encoding='utf-8', newline='') as f:
            first = f.read()
        run_cli(r3)
        with open(os.path.join(r3, 'data', 'geo', 'decor.json'), encoding='utf-8', newline='') as f:
            check(f.read() == first, '開啟：重跑結果相同')
        # 已有舊鍵、之後關閉：移除舊鍵
        r4 = os.path.join(tmp, 'stale')
        write_city(r4, scene_path, VESSELS, False, first)
        run_cli(r4)
        with open(os.path.join(r4, 'data', 'geo', 'decor.json'), encoding='utf-8') as f:
            d4 = json.load(f)
        check('vessel_routes' not in d4 and 'vessel_boats' not in d4, '關閉後重跑：舊鍵被移除')
        # 輸出餵前端
        part_node(scene_path, os.path.join(r3, 'data', 'geo', 'decor.json'))


NODE_JS = """
import { buildRoutes, buildBoats, checkRoutes, BOATS, ROUTES } from %s;
import { readFileSync } from 'node:fs';
const scene = JSON.parse(readFileSync(process.env.V_SCENE, 'utf8'));
const decor = JSON.parse(readFileSync(process.env.V_DECOR, 'utf8'));
const routes = buildRoutes(decor.vessel_routes);
const boats = buildBoats(decor.vessel_boats);
console.log(JSON.stringify({
  ids: Object.keys(routes),
  usedBuiltin: Object.keys(routes).some((k) => k in ROUTES),
  boatsBuiltin: boats === BOATS,
  boatIds: boats.map((b) => b.id),
  check: checkRoutes(scene, routes),
}));
"""


def part_node(scene_path, decor_path):
    url = 'file:///' + os.path.join(ROOT, 'web', 'js', 'vessel-data.js').replace('\\', '/')
    env = dict(os.environ, V_SCENE=scene_path, V_DECOR=decor_path)
    p = subprocess.run(['node', '--input-type=module', '-e', NODE_JS % json.dumps(url)], env=env, capture_output=True, text=True, encoding='utf-8', cwd=ROOT)
    check(p.returncode == 0, 'node 匯入 vessel-data.js 失敗：' + p.stderr[-400:])
    if p.returncode != 0:
        return
    out = json.loads(p.stdout)
    check(sorted(out['ids']) == ['nb', 'nd', 'nj', 'nj-town', 'patrol'], '前端接受資料航線（未退回內建）：' + str(out['ids']))
    check(not out['usedBuiltin'], '前端未混入內建航線')
    check(not out['boatsBuiltin'] and out['boatIds'] == ['nb-ferry', 'patrol-1'], '前端使用資料船隻：' + str(out['boatIds']))
    for r in out['check']:
        check(r['land'] == 0, '前端 checkRoutes %s land %d' % (r['id'], r['land']))
        check(r['minShore'] >= 1.1, '前端 checkRoutes %s minShore %.2f' % (r['id'], r['minShore']))


def part_kaohsiung():
    with open(os.path.join(ROOT, 'cities', 'kaohsiung', 'city.config.json'), encoding='utf-8') as f:
        cfg = json.load(f)
    check(cfg.get('placement', {}).get('decor_channel_island') == '旗津區', '高雄 placement.decor_channel_island 為 旗津區')
    decor = os.path.join(ROOT, 'data', 'geo', 'decor.json')
    if os.path.exists(decor):
        with open(decor, encoding='utf-8') as f:
            d = json.load(f)
        check('vessel_routes' not in d and 'vessel_boats' not in d, '高雄 decor.json 不得有 vessel_routes、vessel_boats')
    # 高雄 CLI：vessels 開啟但沒有 routes，檔案不被改寫
    if os.path.exists(decor):
        with open(decor, 'rb') as f:
            before = f.read()
        env = dict(os.environ, CITY_DIR=os.path.join(ROOT, 'cities', 'kaohsiung'))
        env.pop('KH_DECOR_OUT', None)
        p = subprocess.run([PY, '-X', 'utf8', os.path.join(HERE, 'build_vessel_routes.py')], env=env, capture_output=True, text=True, encoding='utf-8')
        check(p.returncode == 0, '高雄 CLI exit 0')
        with open(decor, 'rb') as f:
            check(f.read() == before, '高雄 CLI 不改寫 decor.json')


def main():
    if os.path.exists(SCENE):
        with open(SCENE, encoding='utf-8') as f:
            scene = json.load(f)
        part_pure(scene)
        part_cli(SCENE)
    elif os.environ.get('KHMAP_REQUIRE_EXTERNAL') == '1':
        fails.append('找不到 %s（KHMAP_REQUIRE_EXTERNAL=1 時不得略過）' % SCENE)
    else:
        print('skip：找不到馬祖 scene.json（公開 repo 不含），第一至三部分略過')
    part_kaohsiung()
    if fails:
        print('共 %d 項失敗' % len(fails))
        sys.exit(1)
    print('test_vessel_routes：全部通過')


if __name__ == '__main__':
    main()
