# -*- coding: utf-8 -*-
"""build_walknet.py 的 ferries（資料航線 vessel_routes → walknet.json 的 ferries）測試。
用法：.venv/Scripts/python -X utf8 tools/geo/test_walknet_ferries.py
檢查：
  1. 馬祖 walknet.json 有 nb、nj、nd 三鍵；pts 與 decor.json 的 vessel_routes 相同；a、b 的 dock 為航線兩端；
     shore 是對應浮島的 walknet 節點、且是該浮島上離 dock 最近的節點；a、b 在不同浮島；浮島與港口景點（福澳港、白沙港）所在島相符。
  2. 高雄 walknet.json 沒有 ferries 鍵（decor.json 沒有 vessel_routes）。
  3. 重跑馬祖 build_walknet（輸出到暫存檔，不寫 data）：與現檔逐項相同（不含 generated_at）。
  4. 以改過的 decor（nb 設為環形、另加只有 1 點的航線）重跑：兩者都不產生 ferries 項，nj、nd 不變。
"""
import json
import math
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
MZ = os.path.join(ROOT, 'cities', 'matsu', 'data')
fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


def load(p):
    with open(p, encoding='utf-8') as f:
        return json.load(f)


def nodes_of(w):
    n = w['nodes']
    return [(n[i], n[i + 1], n[i + 2]) for i in range(0, len(n), 3)]


def build(decor_path=None):
    out = os.path.join(tempfile.mkdtemp(prefix='wnf-'), 'walknet.json')
    env = dict(os.environ, CITY_DIR='cities/matsu', KH_WALKNET_OUT=out)
    if decor_path:
        env['KH_DECOR'] = decor_path
    r = subprocess.run([sys.executable, '-X', 'utf8', os.path.join(HERE, 'build_walknet.py')], capture_output=True, env=env, cwd=ROOT)
    return r.returncode, out, r.stderr.decode('utf-8', 'replace')[-400:]


def strip(w):
    return {k: v for k, v in w.items() if k != 'generated_at'}


w = load(os.path.join(MZ, 'geo', 'walknet.json'))
decor = load(os.path.join(MZ, 'geo', 'decor.json'))
scene = load(os.path.join(MZ, 'poi', 'poi-scene.json'))
isl_of = {p['id']: p['isl'] for p in scene['pois']}
fe = w.get('ferries') or {}
check('馬祖 ferries 為 nb、nd、nj 三鍵', sorted(fe) == ['nb', 'nd', 'nj'], sorted(fe))
nodes = nodes_of(w)
for rid, f in fe.items():
    vr = decor['vessel_routes'][rid]
    check(f'{rid} pts 與 vessel_routes 相同', f['pts'] == vr['pts'])
    check(f'{rid} a.dock、b.dock 為航線兩端', f['a']['dock'] == vr['pts'][0] and f['b']['dock'] == vr['pts'][-1])
    check(f'{rid} 兩端浮島不同', f['a']['isl'] != f['b']['isl'])
    for k in ('a', 'b'):
        e = f[k]
        on = [(x, z) for x, z, i in nodes if i == e['isl']]
        check(f'{rid}.{k} shore 是浮島 {e["isl"]} 的 walknet 節點', tuple(e['shore']) in on, e['shore'])
        best = min(on, key=lambda t: math.hypot(t[0] - e['dock'][0], t[1] - e['dock'][1]))
        d_best = math.hypot(best[0] - e['dock'][0], best[1] - e['dock'][1])
        d_shore = math.hypot(e['shore'][0] - e['dock'][0], e['shore'][1] - e['dock'][1])
        check(f'{rid}.{k} shore 是離 dock 最近的節點', abs(d_best - d_shore) < 1e-9, (d_best, d_shore))
check('nb 兩端浮島等於福澳港、白沙港所在島', fe['nb']['a']['isl'] == isl_of['mz-0097'] and fe['nb']['b']['isl'] == isl_of['mz-0056'], (fe['nb']['a']['isl'], fe['nb']['b']['isl']))

kh = load(os.path.join(ROOT, 'data', 'geo', 'walknet.json'))
check('高雄 walknet 沒有 ferries 鍵', 'ferries' not in kh)
check('高雄 decor 沒有 vessel_routes', 'vessel_routes' not in load(os.path.join(ROOT, 'data', 'geo', 'decor.json')))

rc, out, err = build()
check('重跑馬祖 build_walknet exit 0', rc == 0, err)
if rc == 0:
    check('重跑結果與現檔相同（不含 generated_at）', strip(load(out)) == strip(w))

d2 = json.loads(json.dumps(decor))
d2['vessel_routes']['nb']['loop'] = True
d2['vessel_routes']['x1'] = {'loop': False, 'port': 'x', 'portEn': 'x', 'pts': [[0, 0]]}
tmpd = os.path.join(tempfile.mkdtemp(prefix='wnf-decor-'), 'decor.json')
with open(tmpd, 'w', encoding='utf-8') as f:
    json.dump(d2, f, ensure_ascii=False)
rc, out, err = build(tmpd)
check('改過的 decor 重跑 exit 0', rc == 0, err)
if rc == 0:
    w2 = load(out)
    check('環形與單點航線不產生 ferries 項', sorted(w2.get('ferries', {})) == ['nd', 'nj'], sorted(w2.get('ferries', {})))
    check('其餘航線內容不變', w2['ferries']['nj'] == fe['nj'] and w2['ferries']['nd'] == fe['nd'])

print('\n全部通過' if not fails else '\n失敗 %d 項：%s' % (len(fails), '、'.join(fails)))
sys.exit(1 if fails else 0)
