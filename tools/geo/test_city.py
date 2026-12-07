# -*- coding: utf-8 -*-
"""城市載入器 city.py 與 fetch_osm.py --print-queries 的測試。
用法：.venv/Scripts/python -X utf8 tools/geo/test_city.py
"""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)

fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


def run_py(code, env_extra=None, unset=()):
    env = dict(os.environ)
    for k in unset:
        env.pop(k, None)
    env.update(env_extra or {})
    r = subprocess.run([sys.executable, '-X', 'utf8', '-c', code], capture_output=True, env=env, cwd=ROOT)
    return r.returncode, r.stdout.decode('utf-8', 'replace').strip(), r.stderr.decode('utf-8', 'replace').strip()


PRE = 'import sys; sys.path.insert(0, %r); import city as C; ' % HERE

# 1. 未設 CITY_DIR：DATA 等於 ROOT/data，原點換算為 (0, 0)
rc, out, err = run_py(PRE + 'import json; print(json.dumps([C.DATA, C.RAW, C.GEO, C.POI, list(C.xy(C.LAT0, C.LNG0))]))', unset=['CITY_DIR'])
data = json.loads(out) if rc == 0 else None
check('未設 CITY_DIR 可載入', rc == 0, err)
if data:
    norm = lambda p: os.path.normcase(os.path.normpath(p))
    check('C.DATA 等於 ROOT/data', norm(data[0]) == norm(os.path.join(ROOT, 'data')), data[0])
    check('C.RAW 為 DATA/raw/osm', norm(data[1]) == norm(os.path.join(ROOT, 'data', 'raw', 'osm')), data[1])
    check('C.GEO、C.POI', norm(data[2]) == norm(os.path.join(ROOT, 'data', 'geo')) and norm(data[3]) == norm(os.path.join(ROOT, 'data', 'poi')), data[2:4])
    check('C.xy(原點) 為 (0, 0)', abs(data[4][0]) < 1e-9 and abs(data[4][1]) < 1e-9, data[4])

# 2. 基準城市：原點、feature
rc, out, err = run_py(PRE + 'print(C.LAT0, C.LNG0, C.feature("transit"), C.feature("不存在"))', unset=['CITY_DIR'])
check('基準城市原點與 feature', out == '22.6313 120.3019 True False', out + err)

# 3. xy 公式：東向、南向的正負號
rc, out, err = run_py(PRE + 'x, z = C.xy(C.LAT0 - 0.01, C.LNG0 + 0.01); print(x > 0, z > 0)', unset=['CITY_DIR'])
check('C.xy 東為 +x、南為 +z', out == 'True True', out + err)

# 4. CITY_DIR 指向暫存設定：路徑隨之改變（相對 ROOT 與絕對路徑兩種）
with tempfile.TemporaryDirectory() as tmp:
    cfg = {'version': 1, 'id': 'demo', 'name': '示範縣', 'data_dir': 'data', 'origin': [25.0, 121.5],
           'features': {'weather': True}}
    with open(os.path.join(tmp, 'city.config.json'), 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False)
    rc, out, err = run_py(PRE + 'import json; print(json.dumps([C.DATA, C.GEO, C.LAT0, C.CFG["id"], C.feature("weather"), C.feature("transit"), list(C.xy(25.0, 121.5))]))',
                          env_extra={'CITY_DIR': tmp})
    check('CITY_DIR 絕對路徑可載入', rc == 0, err)
    if rc == 0:
        d = json.loads(out)
        check('C.DATA 隨 CITY_DIR 改變', os.path.normcase(os.path.normpath(d[0])) == os.path.normcase(os.path.normpath(os.path.join(tmp, 'data'))), d[0])
        check('C.GEO 在新 DATA 下', d[1].endswith('geo') and d[1].startswith(d[0]), d[1])
        check('原點與 id 取自新設定', d[2] == 25.0 and d[3] == 'demo', d[2:4])
        check('feature 依新設定', d[4] is True and d[5] is False, d[4:6])
        check('新原點 xy 為 (0, 0)', abs(d[6][0]) < 1e-9 and abs(d[6][1]) < 1e-9, d[6])

# 5. CITY_DIR 缺設定檔：以非 0 結束並說明
rc, out, err = run_py(PRE + 'pass', env_extra={'CITY_DIR': os.path.join(ROOT, 'cities', '__不存在__')})
check('CITY_DIR 缺 city.config.json 報錯', rc != 0 and 'city.config.json' in err, err)

# 6. fetch_osm --print-queries：8 條、不連網、含 bbox 與行政區層級
r = subprocess.run([sys.executable, '-X', 'utf8', os.path.join(HERE, 'fetch_osm.py'), '--print-queries'],
                   capture_output=True, cwd=ROOT, env={k: v for k, v in os.environ.items() if k != 'CITY_DIR'})
q = json.loads(r.stdout.decode('utf-8')) if r.returncode == 0 else {}
check('--print-queries exit 0 且 8 條', r.returncode == 0 and len(q) == 8, r.stderr.decode('utf-8', 'replace'))
check('查詢含設定的 bbox 與行政區層級', '22.53,120.24,22.76,120.42' in q.get('coastline', '') and '"admin_level"="7"' in q.get('districts', ''))

# 7. 換城市時查詢隨設定改變（osm.queries 子集、area、層級）
with tempfile.TemporaryDirectory() as tmp:
    cfg = {'version': 1, 'id': 'demo', 'name': '示範縣', 'data_dir': 'data', 'origin': [25.0, 121.5],
           'osm': {'area': '示範縣', 'city_level': 4, 'district_level': 8, 'bbox': [24.9, 121.4, 25.1, 121.6],
                   'queries': ['coastline', 'districts']},
           'features': {}}
    with open(os.path.join(tmp, 'city.config.json'), 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False)
    env = dict(os.environ)
    env['CITY_DIR'] = tmp
    r = subprocess.run([sys.executable, '-X', 'utf8', os.path.join(HERE, 'fetch_osm.py'), '--print-queries'], capture_output=True, cwd=ROOT, env=env)
    q = json.loads(r.stdout.decode('utf-8')) if r.returncode == 0 else {}
    check('osm.queries 只留指定的兩條', sorted(q) == ['coastline', 'districts'], r.stderr.decode('utf-8', 'replace'))
    check('bbox、area、層級隨設定', '24.9,121.4,25.1,121.6' in q.get('coastline', '') and 'area["name"="示範縣"]["admin_level"="4"]' in q.get('districts', '') and '["admin_level"="8"]' in q.get('districts', ''))

# 8. fetch_osm 進度行：每條查詢開始與結束各一行（stderr、純 ASCII、含耗時與嘗試次數）；第一次失敗、第二次成功時 tries=2；快取存在時印 skip
with tempfile.TemporaryDirectory() as tmp:
    code = (
        'import sys, os, json; sys.path.insert(0, %r); import fetch_osm as F; '
        'F.RAW = %r; F.GAP = 0; F.time.sleep = lambda s: None; '
        'seq = [(0, b"not json"), (0, json.dumps({"elements": [1, 2, 3]}).encode())]; '
        'F.post = lambda ep, q: seq.pop(0); '
        'F.fetch("demo_q", "q"); F.fetch("demo_q", "q")'
    ) % (HERE, tmp)
    rc, out, err = run_py(code, unset=['CITY_DIR'])
    lines = [l for l in err.splitlines() if l.startswith('[fetch_osm]')]
    check('進度：結束碼 0', rc == 0, err)
    check('進度：開始行含查詢名與逾時', any('demo_q start' in l and 'per-try timeout' in l for l in lines), lines)
    check('進度：結束行含耗時與嘗試次數 tries=2', any('demo_q done: ok, 3 elements' in l and 's, tries=2' in l for l in lines), lines)
    check('進度：第一次失敗有一行', any('try 1 failed' in l for l in lines), lines)
    check('進度：快取存在時印 skip', any('demo_q skip' in l for l in lines), lines)
    check('進度行純 ASCII', all(all(ord(c) < 128 for c in l) for l in lines), lines)

# 9. fetch_osm 退避：預設 5、15、30、60、60 秒，之後沿用最後一個；6 次都失敗時只在前 5 次失敗後等候（共 170 秒），並印 giving up
BACKOFF_CODE = '''
import sys, os, json
sys.path.insert(0, %r)
import fetch_osm as F
F.RAW = %r
F.GAP = 0
slept = []
F.time.sleep = lambda s: slept.append(s)
print(json.dumps([F.backoff_seconds(i) for i in range(8)]))
F.post = lambda ep, q: (0, b"not json")
try:
    F.fetch("demo_b", "q")
except SystemExit as e:
    print("EXIT", e)
print(json.dumps(slept))
'''
with tempfile.TemporaryDirectory() as tmp:
    rc, out, err = run_py(BACKOFF_CODE % (HERE, tmp), unset=['CITY_DIR'])
    out_lines = out.splitlines()
    check('退避：序列 5、15、30、60、60、60、60、60', '[5.0, 15.0, 30.0, 60.0, 60.0, 60.0, 60.0, 60.0]' in out_lines, out)
    check('退避：6 次失敗後以 giving up 結束', any(l.startswith('EXIT giving up on demo_b') for l in out_lines), out)
    check('退避：每次請求前等 GAP，前 5 次失敗後各等 5、15、30、60、60 秒，第 6 次失敗後不再等', bool(out_lines) and out_lines[-1] == json.dumps([0, 5.0, 0, 15.0, 0, 30.0, 0, 60.0, 0, 60.0, 0]), out)

print('失敗 %d 項' % len(fails))
sys.exit(1 if fails else 0)
