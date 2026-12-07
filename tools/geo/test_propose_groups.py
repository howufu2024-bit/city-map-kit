# -*- coding: utf-8 -*-
"""propose_groups.py 的測試（合併模式、群島模式、命令列保護）。
用法：.venv/Scripts/python -X utf8 tools/geo/test_propose_groups.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)

from shapely.geometry import Point, box, shape  # noqa: E402

import propose_groups as P  # noqa: E402

fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


def sq(x, z, w=1000.0, h=None):
    return box(x, z, x + w, z + (h if h is not None else w))


def d(name, geom, en=None):
    return {'name': name, 'en': en or name, 'geom': geom, 'area_km2': P.km2(geom)}


# 1. 目標島數
check('目標島數 n=5、12、13、38、60', [P.merge_target(n) for n in (5, 12, 13, 38, 60)] == [5, 12, 5, 12, 12], [P.merge_target(n) for n in (5, 12, 13, 38, 60)])
check('目標島數 n=14 為 5，n=40 為 12', [P.merge_target(14), P.merge_target(40)] == [5, 12])

# 2. 合併模式：高雄 38 區 -> 12 組
feats = P.read_fc(os.path.join(ROOT, 'data', 'geo', 'districts.geojson'))
kh = []
for f in feats:
    g = shape(f['geometry'])
    kh.append(d(f['properties']['name'], g, f['properties'].get('name:en')))
kh.sort(key=lambda x: x['name'])
check('高雄 districts.geojson 為 38 區', len(kh) == 38, len(kh))
r1 = P.propose_merge(kh, '區', ' District')
r2 = P.propose_merge(list(reversed(kh)), '區', ' District')
mem = [m for g in r1['groups'] for m in g['members']]
check('高雄合併得 12 組', len(r1['groups']) == 12, len(r1['groups']))
check('高雄每區恰出現一次', sorted(mem) == sorted(x['name'] for x in kh) and len(mem) == len(set(mem)))
adj = P.adjacency([x['geom'] for x in kh])
idx = {x['name']: i for i, x in enumerate(kh)}


def connected(members):
    ids = {idx[m] for m in members}
    seen, stack = set(), [next(iter(ids))]
    while stack:
        i = stack.pop()
        if i in seen:
            continue
        seen.add(i)
        stack.extend((adj[i] & ids) - seen)
    return seen == ids


bad = [g['name'] for g in r1['groups'] if not connected(g['members'])]
check('高雄每組成員在相鄰圖上連通', not bad, bad)
check('高雄跑兩次（含輸入順序相反）結果相同', json.dumps(r1, ensure_ascii=False) == json.dumps(r2, ensure_ascii=False))
check('合併模式輸出鍵為 mode、groups、exited', list(r1.keys()) == ['mode', 'groups', 'exited'] and r1['mode'] == 'merge' and r1['exited'] == [])
check('島名以組內最大區名加「島」，英文加 Isle', all(g['name'].endswith('島') and g['en'].endswith(' Isle') for g in r1['groups']), r1['groups'][0])
check('島名不重複', len({g['name'] for g in r1['groups']}) == 12)

# 3. 合併模式：5 區不合併
five = [d('甲區', sq(0, 0)), d('乙區', sq(1000, 0)), d('丙區', sq(2000, 0)), d('丁區', sq(3000, 0)), d('戊區', sq(4000, 0))]
r5 = P.propose_merge(five, '區', '')
check('5 區得 5 組（不合併）', len(r5['groups']) == 5 and all(len(g['members']) == 1 for g in r5['groups']), r5)

# 4. 合併模式：沒有鄰居的組不併（14 區，其中 2 區孤立）
chain = [d('區%02d' % i, sq(i * 1000, 0)) for i in range(12)] + [d('遠甲', sq(100000, 0)), d('遠乙', sq(200000, 0))]
r14 = P.propose_merge(chain, '區', '')
far = [g for g in r14['groups'] if g['members'] in (['遠甲'], ['遠乙'])]
check('孤立區不併入他組', len(far) == 2, [g['members'] for g in r14['groups']])
check('14 區目標 5 組：孤立 2 區加 3 組鏈', len(r14['groups']) == 5, len(r14['groups']))

# 5. 群島模式：兩個方形鄉，甲鄉含兩塊相隔的陸地加一塊低於門檻的礁
TA = {'name': '甲鄉', 'en': 'Jia Township', 'geom': box(0, 0, 40000, 20000)}
TB = {'name': '乙鄉', 'en': 'Yi Town', 'geom': box(60000, 0, 80000, 20000)}
land = [
    sq(1000, 1000, 2000),          # 4 km2，甲鄉主塊
    sq(20000, 1000, 1000),         # 1 km2，甲鄉第二塊
    sq(30000, 1000, 300),          # 0.09 km2，低於門檻
    sq(65000, 5000, 3000),         # 9 km2，乙鄉
]
isl = [
    {'id': 11, 'osm': 'w11', 'name': '同名島', 'geom': sq(900, 900, 2200)},
    {'id': 12, 'osm': 'w12', 'name': '同名島', 'geom': sq(19900, 900, 1200)},
    {'id': 13, 'osm': 'r13', 'name': '大島', 'geom': box(64000, 4000, 69000, 9000)},
    {'id': 14, 'osm': 'n14', 'name': '礁點', 'geom': Point(30100, 1100)},
]
ra = P.propose_archipelago([TA, TB], land, isl, '甲鄉', 0.3, {'同名': 'Same', '大島': 'Big'})
check('群島模式得 2 組，甲鄉第一', [g['name'] for g in ra['groups']] == ['甲鄉', '乙鄉'], ra['groups'])
check('甲鄉 2 塊（低於門檻的塊捨棄）', len(ra['groups'][0]['members']) == 2, ra['groups'][0])
check('同名塊第二塊加「-2」', ra['groups'][0]['members'] == ['同名', '同名-2'], ra['groups'][0])
check('塊英文名取 piece_en；同名第二塊加序號', [p['en'] for p in ra['pieces'][:2]] == ['Same', 'Same 2'], ra['pieces'][:2])
check('兩字島名「大島」去尾後不足 2 字，保留原名', ra['groups'][1]['members'] == ['大島'] and ra['pieces'][2]['en'] == 'Big', ra['groups'][1])
check('鄉英文名統一為 Township', [g['en'] for g in ra['groups']] == ['Jia Township', 'Yi Township'], ra['groups'])
check('pieces 欄位完整且 seed 在塊內', all(set(p) == {'name', 'en', 'township', 'seed', 'area_km2', 'osm'} for p in ra['pieces'])
      and all(any(Point(*p['seed']).within(l) for l in land) for p in ra['pieces']), ra['pieces'])
check('面積低於門檻的點要素不會讓礁入選', all(p['area_km2'] >= 0.3 for p in ra['pieces']))
ra2 = P.propose_archipelago([TB, TA], land, isl, '甲鄉', 0.3, {'同名': 'Same', '大島': 'Big'})
check('群島模式與輸入順序無關', json.dumps(ra, ensure_ascii=False) == json.dumps(ra2, ensure_ascii=False))
# 無島名時的退路
rb = P.propose_archipelago([TA, TB], land, [], '甲鄉', 0.3)
check('無島名：<鄉名去掉鄉>-<排名>，英文為鄉英文名加排名', rb['groups'][0]['members'] == ['甲-1', '甲-2'] and rb['pieces'][0]['en'] == 'Jia 1', rb['pieces'][:2])
# 鄉序：由近到遠
TC = {'name': '丙鄉', 'en': 'Bing', 'geom': box(30000, 40000, 50000, 60000)}
land3 = land + [sq(32000, 42000, 2000)]
rc = P.propose_archipelago([TB, TC, TA], land3, [], '乙鄉', 0.3)
check('島序：錨點鄉第一，其餘由近到遠', [g['name'] for g in rc['groups']] == ['乙鄉', '丙鄉', '甲鄉'], [g['name'] for g in rc['groups']])

# 6. 命令列：handmade、已存在無 --force、--force、產物穩定
PY = sys.executable


def run(cmd_args, env_extra):
    env = dict(os.environ)
    env.pop('CITY_DIR', None)
    env.update(env_extra)
    r = subprocess.run([PY, '-X', 'utf8', os.path.join(HERE, 'propose_groups.py')] + cmd_args, capture_output=True, env=env, cwd=ROOT)
    return r.returncode, r.stdout.decode('utf-8', 'replace'), r.stderr.decode('utf-8', 'replace')


rc_, out, err = run([], {})
check('handmade（基準城市）exit 1 且不寫檔', rc_ == 1 and 'handmade' in err, (rc_, err))

# 群島城市段需要馬祖的 OSM 原始檔（cities/*/data/raw 被忽略、公開版不附）：缺檔時略過並說明；KHMAP_REQUIRE_EXTERNAL=1 時改為失敗
ISLANDS_RAW = os.path.join(ROOT, 'cities', 'matsu', 'data', 'raw', 'osm', 'islands.json')
if not os.path.exists(ISLANDS_RAW):
    if os.environ.get('KHMAP_REQUIRE_EXTERNAL') == '1':
        check('群島城市段所需的原始檔存在（KHMAP_REQUIRE_EXTERNAL=1）', False, ISLANDS_RAW)
    else:
        print('SKIP 群島城市段：找不到 ' + ISLANDS_RAW + '（cities/*/data/raw 不隨公開版附，設 KHMAP_REQUIRE_EXTERNAL=1 可改為失敗）')
else:
    tmp = tempfile.mkdtemp(prefix='pg-')
    try:
        src = os.path.join(ROOT, 'cities', 'matsu')
        shutil.copy(os.path.join(src, 'city.config.json'), os.path.join(tmp, 'city.config.json'))
        for sub in ('geo', 'raw/osm'):
            os.makedirs(os.path.join(tmp, 'data', sub), exist_ok=True)
        for f in ('districts.geojson', 'land-core.geojson'):
            shutil.copy(os.path.join(src, 'data', 'geo', f), os.path.join(tmp, 'data', 'geo', f))
        shutil.copy(os.path.join(src, 'data', 'raw', 'osm', 'islands.json'), os.path.join(tmp, 'data', 'raw', 'osm', 'islands.json'))
        env = {'CITY_DIR': tmp}
        gp = os.path.join(tmp, 'data', 'geo', 'groups.json')
        rc_, out, err = run([], env)
        check('群島城市首次產生 exit 0', rc_ == 0 and os.path.exists(gp), (rc_, err))
        first = open(gp, 'rb').read()
        rc_, out, err = run([], env)
        check('檔案存在且無 --force：exit 1，訊息含「--force」，檔案不變', rc_ == 1 and '--force' in err and open(gp, 'rb').read() == first, (rc_, err))
        rc_, out, err = run(['--force'], env)
        check('--force 重產 exit 0 且逐位元組相同', rc_ == 0 and open(gp, 'rb').read() == first, (rc_, err))
        g = json.loads(first.decode('utf-8'))
        names = [x['name'] for x in g['groups']]
        check('群島城市：4 組、第 1 個為錨點鄉', len(names) == 4 and names[0] == '南竿鄉' and set(names) == {'南竿鄉', '北竿鄉', '莒光鄉', '東引鄉'}, names)
        cfg = json.load(open(os.path.join(tmp, 'city.config.json'), encoding='utf-8'))
        # merge 模式：改設定後以同一份資料跑（4 區 <= 12，一區一島）
        cfg['layout']['mode'] = 'merge'
        json.dump(cfg, open(os.path.join(tmp, 'city.config.json'), 'w', encoding='utf-8'), ensure_ascii=False)
        rc_, out, err = run(['--force'], env)
        gm = json.load(open(gp, encoding='utf-8')) if rc_ == 0 else {}
        check('merge 設定：4 區得 4 組（一區一島）', rc_ == 0 and gm.get('mode') == 'merge' and len(gm['groups']) == 4, (rc_, err))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

if fails:
    print('\n失敗 %d 項：%s' % (len(fails), '、'.join(fails)))
    sys.exit(1)
print('\n全部通過（OK）')
