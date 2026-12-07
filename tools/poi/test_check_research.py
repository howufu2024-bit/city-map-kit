# -*- coding: utf-8 -*-
"""check_research.py 與 seed_from_research.py 的測試：以子行程執行 CLI，核對 exit code 與輸出。
用法：python -X utf8 tools/poi/test_check_research.py
每個案例在暫存城市包（複製馬祖的 city.config.json 與 groups.json）上跑，不動真實檔案。
"""
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
CHECK = os.path.join(HERE, 'check_research.py')
SEED = os.path.join(HERE, 'seed_from_research.py')
CITY_SRC = os.path.join(ROOT, 'cities', 'matsu')
RESEARCH = os.path.join(CITY_SRC, 'data', 'poi', 'research', 'matsu-20261130.json')


def run(script, args, city_dir):
    env = dict(os.environ, CITY_DIR=city_dir, PYTHONUTF8='1')
    p = subprocess.run([sys.executable, '-X', 'utf8', script] + args, env=env, cwd=ROOT,
                       capture_output=True, text=True, encoding='utf-8')
    return p.returncode, p.stdout + p.stderr


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='chk_research_')
        self.city = os.path.join(self.tmp, 'city')
        os.makedirs(os.path.join(self.city, 'data', 'geo'))
        shutil.copy(os.path.join(CITY_SRC, 'city.config.json'), self.city)
        shutil.copy(os.path.join(CITY_SRC, 'data', 'geo', 'groups.json'), os.path.join(self.city, 'data', 'geo'))
        with open(RESEARCH, encoding='utf-8') as f:
            self.recs = json.load(f)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def set_config(self, fn):
        p = os.path.join(self.city, 'city.config.json')
        with open(p, encoding='utf-8') as f:
            c = json.load(f)
        fn(c)
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(c, f, ensure_ascii=False)

    def check(self, recs=None):
        p = os.path.join(self.tmp, 'r.json')
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(self.recs if recs is None else recs, f, ensure_ascii=False)
        return run(CHECK, [p], self.city)


class CheckResearchTest(Base):
    def test_real_file_passes(self):
        code, out = self.check()
        self.assertEqual(code, 0, out)

    def test_missing_sources(self):
        r = copy.deepcopy(self.recs)
        del r[0]['sources']
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('sources', out)

    def test_empty_sources(self):
        r = copy.deepcopy(self.recs)
        r[0]['sources'] = []
        self.assertEqual(self.check(r)[0], 1)

    def test_source_not_https(self):
        r = copy.deepcopy(self.recs)
        r[0]['sources'][0]['url'] = 'http://example.com/x'
        self.assertEqual(self.check(r)[0], 1)

    def test_missing_island(self):
        r = copy.deepcopy(self.recs)
        del r[0]['island']
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('island', out)

    def test_island_not_a_piece(self):
        r = copy.deepcopy(self.recs)
        r[0]['island'] = '火星'
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('火星', out)

    def test_island_substring_and_containing_pass(self):
        r = copy.deepcopy(self.recs)
        r[0]['island'] = '南'          # 子字串
        r[1]['island'] = '南竿島'      # 含塊名
        self.assertEqual(self.check(r)[0], 0)

    def test_alias_passes_and_without_alias_fails(self):
        """研究檔含 island=西引：有 piece_aliases 通過，沒有時 exit 1。"""
        self.assertTrue(any(x['island'] == '西引' for x in self.recs))
        self.assertEqual(self.check()[0], 0)
        self.set_config(lambda c: c['layout'].pop('piece_aliases'))
        code, out = self.check()
        self.assertEqual(code, 1)
        self.assertIn('西引', out)

    def test_phone(self):
        for s in ('電話 0836222021', '請撥 08-3622021', '0912345678', '0836-22021'):
            r = copy.deepcopy(self.recs)
            r[0]['highlights'][0] = s
            code, out = self.check(r)
            self.assertEqual(code, 1, s)
            self.assertIn('電話', out)

    def test_email(self):
        r = copy.deepcopy(self.recs)
        r[0]['summary'] = '洽 abc@example.com'
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('電子郵件', out)

    def test_national_id(self):
        r = copy.deepcopy(self.recs)
        r[0]['highlights'][1] = '店主 A123456789'
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('身分證', out)

    def test_pii_in_address_and_tags(self):
        r = copy.deepcopy(self.recs)
        r[0]['tags'] = ['x@y.tw']
        self.assertEqual(self.check(r)[0], 1)

    def test_summary_41_chars(self):
        r = copy.deepcopy(self.recs)
        r[0]['summary'] = '字' * 41
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('41', out)
        r[0]['summary'] = '字' * 40
        self.assertEqual(self.check(r)[0], 0)

    def test_total_19(self):
        r = copy.deepcopy(self.recs)[:19]
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('總數 19', out)

    def test_total_31(self):
        r = copy.deepcopy(self.recs)
        for i in range(6):
            x = copy.deepcopy(r[0])
            x['slug'] = 'dup-%d' % i
            r.append(x)
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('總數 31', out)

    def test_district_with_two(self):
        """把某鄉的筆改到別鄉，使該鄉剩 2 筆。"""
        r = copy.deepcopy(self.recs)
        town = '東引鄉'
        mine = [x for x in r if x['district'] == town]
        self.assertGreaterEqual(len(mine), 3)
        for x in mine[2:]:
            x['district'] = '南竿鄉'
            x['address'] = x['address'].replace(town, '南竿鄉')
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('東引鄉 只有 2 筆', out)

    def test_west_ju_uncovered(self):
        r = copy.deepcopy(self.recs)
        for x in r:
            if x['island'] == '西莒':
                x['island'] = '東莒'
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('西莒', out)

    def test_spot_below_14(self):
        r = copy.deepcopy(self.recs)
        n = 0
        for x in r:
            if x['kind'] == 'spot' and n < 6:
                x['kind'] = 'food'
                x.update({'category': 'restaurant', 'meal_slots': ['lunch'], 'price_level': 1,
                          'operating_evidence': 'x'})
                x.pop('best_time', None)
                n += 1
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('景點', out)

    def test_food_missing_price_level(self):
        r = copy.deepcopy(self.recs)
        f = next(x for x in r if x['kind'] == 'food')
        del f['price_level']
        self.assertEqual(self.check(r)[0], 1)

    def test_bad_category_and_enum(self):
        r = copy.deepcopy(self.recs)
        r[0]['category'] = 'pizza'
        self.assertEqual(self.check(r)[0], 1)
        r = copy.deepcopy(self.recs)
        r[0]['best_time'] = ['midnight']
        self.assertEqual(self.check(r)[0], 1)

    def test_featured_true_rejected(self):
        r = copy.deepcopy(self.recs)
        r[0]['featured'] = True
        self.assertEqual(self.check(r)[0], 1)

    def test_highlights_count(self):
        r = copy.deepcopy(self.recs)
        r[0]['highlights'] = ['只有一條']
        self.assertEqual(self.check(r)[0], 1)

    def test_duplicate_slug(self):
        r = copy.deepcopy(self.recs)
        r[1]['slug'] = r[0]['slug']
        self.assertEqual(self.check(r)[0], 1)

    def test_latlng_out_of_bounds(self):
        r = copy.deepcopy(self.recs)
        r[0]['lat'] = 22.6
        self.assertEqual(self.check(r)[0], 1)

    # ---- 官方英文名與來源（第 6 階段計畫 2.13 節）
    SRC = {'url': 'https://www.matsu-nsa.gov.tw/en-US/trips/3017', 'title': 'Classic Route II',
           'publisher': 'Matsu National Scenic Area Administration', 'accessed': '2026-12-03'}

    def with_en(self, name_en='Jinsha Settlement', src=None):
        r = copy.deepcopy(self.recs)
        r[0]['name_en'] = name_en
        r[0]['name_en_source'] = copy.deepcopy(self.SRC if src is None else src)
        return r

    def test_name_en_with_source_passes(self):
        self.assertEqual(self.check(self.with_en())[0], 0)

    def test_name_en_without_source(self):
        r = self.with_en()
        del r[0]['name_en_source']
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('name_en_source', out)

    def test_name_en_source_not_https(self):
        r = self.with_en()
        r[0]['name_en_source']['url'] = 'http://www.matsu-nsa.gov.tw/x'
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('name_en_source.url', out)

    def test_name_en_source_bad_accessed(self):
        r = self.with_en()
        r[0]['name_en_source']['accessed'] = '2026/12/03'
        code, out = self.check(r)
        self.assertEqual(code, 1)
        self.assertIn('name_en_source.accessed', out)

    def test_name_en_cjk(self):
        code, out = self.check(self.with_en('Jinsha 津沙'))
        self.assertEqual(code, 1)
        self.assertIn('中日韓', out)

    def test_source_without_name_en(self):
        r = copy.deepcopy(self.recs)
        r[0]['name_en_source'] = copy.deepcopy(self.SRC)
        self.assertEqual(self.check(r)[0], 1)


class DraftTest(Base):
    """--draft：略過數量與分布檢查，逐筆檢查照舊。"""

    def run_check(self, recs, *flags):
        p = os.path.join(self.tmp, 'r.json')
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(recs, f, ensure_ascii=False)
        return run(CHECK, list(flags) + [p], self.city)

    def three(self):
        return copy.deepcopy(self.recs[:3])

    def test_three_records_normal_fails_draft_passes(self):
        recs = self.three()
        code, out = self.run_check(recs)
        self.assertEqual(code, 1, out)
        self.assertIn('總數 3', out)
        code, out = self.run_check(recs, '--draft')
        self.assertEqual(code, 0, out)
        self.assertIn('草稿模式：略過數量與分布檢查', out)
        self.assertIn('OK 3 筆', out)

    def test_draft_still_checks_phone(self):
        recs = self.three()
        recs[0]['summary'] = '電話 0836-22021'
        code, out = self.run_check(recs, '--draft')
        self.assertEqual(code, 1, out)
        self.assertIn('電話', out)

    def test_draft_still_checks_fields(self):
        recs = self.three()
        del recs[1]['district']
        code, out = self.run_check(recs, '--draft')
        self.assertEqual(code, 1, out)
        self.assertIn('缺少欄位 district', out)

    def test_draft_flag_position_free(self):
        code, out = self.run_check(self.three(), '--draft')
        self.assertEqual(code, 0, out)
        p = os.path.join(self.tmp, 'r.json')
        code, out = run(CHECK, [p, '--draft'], self.city)
        self.assertEqual(code, 0, out)


class SeedTest(Base):
    def seed(self):
        p = os.path.join(self.tmp, 'r.json')
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(self.recs, f, ensure_ascii=False)
        return run(SEED, [p], self.city)

    def read(self, name):
        with open(os.path.join(self.city, 'data', 'poi', name), 'rb') as f:
            return f.read()

    def test_seed_counts_ids_and_idempotent(self):
        for r in self.recs:  # 真實研究檔已有官方英文名，此案例只留第 3 筆
            r.pop('name_en', None)
            r.pop('name_en_source', None)
        self.recs[2]['name_en'] = 'Tiebao'
        self.recs[2]['name_en_source'] = {'url': 'https://example.gov/x', 'title': 't', 'publisher': 'p', 'accessed': '2026-12-03'}
        code, out = self.seed()
        self.assertEqual(code, 0, out)
        first = {n: self.read(n) for n in ('seed.json', 'poi-en.json', 'hours.json')}
        seed = json.loads(first['seed.json'])
        self.assertEqual(len(seed), len(self.recs))
        self.assertEqual([s['id'] for s in seed], ['mz-%04d' % i for i in range(1, len(seed) + 1)])
        self.assertEqual([s['slug'] for s in seed], [r['slug'] for r in self.recs])
        self.assertTrue(all('island' not in s for s in seed))
        self.assertTrue(all('name_en' not in s and 'name_en_source' not in s for s in seed))
        self.assertTrue(all(s['geocode'] == {'method': 'research'} for s in seed))
        self.assertTrue(all(isinstance(s['x'], float) and isinstance(s['z'], float) for s in seed))
        en = json.loads(first['poi-en.json'])
        self.assertEqual(en, {'version': 1, 'items': {'mz-0003': {'name_en': 'Tiebao', 'name_src': 'official'}}})
        hrs = json.loads(first['hours.json'])
        self.assertEqual(hrs['tz'], 'Asia/Taipei')
        self.assertEqual(hrs['items'], {})
        self.assertNotIn('generated_at', hrs)
        self.assertEqual(self.seed()[0], 0)
        for n, b in first.items():
            self.assertEqual(self.read(n), b, n)

    def test_xz_matches_origin(self):
        self.recs[0]['lat'], self.recs[0]['lng'] = 26.1281, 119.9414  # 設定的 origin
        self.assertEqual(self.seed()[0], 0)
        s = json.loads(self.read('seed.json'))[0]
        self.assertEqual((s['x'], s['z']), (0.0, 0.0))


if __name__ == '__main__':
    unittest.main(verbosity=1)
