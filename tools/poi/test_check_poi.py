# -*- coding: utf-8 -*-
"""check_poi.py 群島模式測試：以子行程執行，核對 exit code 與輸出。
用法：python -X utf8 tools/poi/test_check_poi.py
馬祖案例讀 cities/matsu/data 的已提交資料；高雄案例讀 data/（非群島模式，行為不變）。
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
CHECK = os.path.join(HERE, 'check_poi.py')
MATSU = os.path.join(ROOT, 'cities', 'matsu')


def run(city_dir=None, scene=None):
    env = dict(os.environ, PYTHONUTF8='1')
    env.pop('CITY_DIR', None)
    env.pop('KH_POI_SCENE', None)
    if city_dir:
        env['CITY_DIR'] = city_dir
    if scene:
        env['KH_POI_SCENE'] = scene
    p = subprocess.run([sys.executable, '-X', 'utf8', CHECK], env=env, cwd=ROOT, capture_output=True, text=True, encoding='utf-8')
    return p.returncode, p.stdout + p.stderr


class ArchipelagoMode(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='chk_poi_')
        self.city = os.path.join(self.tmp, 'matsu')
        shutil.copytree(MATSU, self.city, ignore=shutil.ignore_patterns('research', '*.bak*'))
        self.seed_path = os.path.join(self.city, 'data', 'poi', 'seed.json')
        with open(self.seed_path, encoding='utf-8') as f:
            self.seed = json.load(f)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_township_district_maps_to_piece(self):
        # 回歸：seed 的 district 是鄉名（南竿鄉），原本以鄉名查塊名鍵的 islands 拋 KeyError
        self.assertTrue(any(s['district'].endswith('鄉') for s in self.seed))
        rc, out = run(self.city)
        self.assertNotIn('KeyError', out)
        self.assertEqual(rc, 0, out)
        self.assertIn('ALL OK', out)
        for code in ('C1 ', 'C1b', 'C2 ', 'C2b', 'C3 ', 'C4 ', 'C4x'):
            self.assertIn(code, out)
        self.assertIn('placed %d' % len(self.seed), out)

    def test_piece_name_district_still_works(self):
        # seed 的 district 已是塊名時原樣使用，結果與鄉名版相同
        with open(os.path.join(self.city, 'data', 'poi', 'poi-scene.json'), encoding='utf-8') as f:
            pieces = {p['id']: p['district'] for p in json.load(f)['pois']}
        rc0, out0 = run(self.city)
        for s in self.seed:
            s['district'] = pieces[s['id']]
        with open(self.seed_path, 'w', encoding='utf-8') as f:
            json.dump(self.seed, f, ensure_ascii=False)
        rc1, out1 = run(self.city)
        self.assertEqual(rc1, 0, out1)
        self.assertEqual(out0, out1)

    def test_c3_still_detects_violation(self):
        # 不為求不崩潰而跳過檢查：把一筆顯示位置移到遠處，C3 與 C6 必須報違規
        path = os.path.join(self.city, 'data', 'poi', 'poi-scene.json')
        with open(path, encoding='utf-8') as f:
            ps = json.load(f)
        ps['pois'][0]['wx'] += 8.0
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(ps, f, ensure_ascii=False)
        rc, out = run(self.city)
        self.assertEqual(rc, 1, out)
        self.assertIn('SOME CHECKS FAILED', out)


class NonArchipelagoUnchanged(unittest.TestCase):
    def test_kaohsiung_district_used_as_is(self):
        # 高雄（非群島模式）：district 為區名，直接當 islands 鍵，行為不變
        rc, out = run()
        self.assertNotIn('Traceback', out)
        self.assertIn('C4x', out)
        self.assertEqual(rc, 0, out)
        self.assertIn('ALL OK', out)

    def test_resolve_district_passthrough(self):
        sys.path.insert(0, HERE)
        import check_poi as K
        s = {'id': 'x', 'district': '鼓山區'}
        self.assertIs(K.resolve_district(s, 22.6, 120.28, {}, {'鼓山區': {}}), s)
        # 非群島模式：未知區原樣回傳（維持原有行為，由後續查表報錯）
        if not K.ARCHIPELAGO:
            s2 = {'id': 'y', 'district': '不存在區'}
            self.assertIs(K.resolve_district(s2, 22.6, 120.28, {}, {}), s2)


if __name__ == '__main__':
    unittest.main()
