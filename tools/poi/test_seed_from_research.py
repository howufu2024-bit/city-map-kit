# -*- coding: utf-8 -*-
"""seed_from_research.py 的 model 寫入測試與 categories.py 對應表測試。
用法：python -X utf8 tools/poi/test_seed_from_research.py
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
sys.path.insert(0, HERE)
import categories as K  # noqa: E402

SEED = os.path.join(HERE, 'seed_from_research.py')
CITY_SRC = os.path.join(ROOT, 'cities', 'matsu')
RESEARCH = os.path.join(CITY_SRC, 'data', 'poi', 'research', 'matsu-20261130.json')

# 舊 merge_poi.py（2026-12-07 前）內的 MODEL_MAP，逐字複本，用來證明抽出後內容不變
OLD_MODEL_MAP = {
    'breakfast': 'shop', 'snack': 'stall', 'noodle': 'stall', 'rice': 'shop', 'seafood': 'shop',
    'hotpot': 'shop', 'dessert': 'cafe', 'ice': 'icecart', 'cafe': 'cafe', 'drink': 'stall',
    'bakery': 'shop', 'restaurant': 'shop', 'landmark': 'tower', 'museum': 'museum', 'art': 'museum',
    'park': 'park', 'temple': 'temple', 'historic': 'oldstreet', 'beach': 'beach',
    'viewpoint': 'mountain', 'market': 'market', 'nightmarket': 'market', 'shopping': 'shop',
    'nature': 'park',
}


def rec(slug, category, kind, sub=None):
    r = {'slug': slug, 'name': slug, 'kind': kind, 'category': category, 'district': '南竿鄉',
         'island': '南竿', 'lat': 26.15, 'lng': 119.93}
    if sub:
        r['subcategory'] = sub
    return r


class CategoriesTest(unittest.TestCase):
    def test_old_map_unchanged(self):
        for k, v in OLD_MODEL_MAP.items():
            self.assertEqual(K.MODEL_MAP[k], v, k)
        self.assertEqual(set(K.MODEL_MAP) - set(OLD_MODEL_MAP), {'transport'})

    def test_cat_lists(self):
        self.assertEqual(len(K.FOOD_CATS), 12)
        self.assertEqual(len(K.SPOT_CATS), 12)
        for c in K.FOOD_CATS + K.SPOT_CATS:
            self.assertIn(c, K.MODEL_MAP)

    def test_merge_poi_source_has_no_local_map(self):
        with open(os.path.join(HERE, 'merge_poi.py'), encoding='utf-8') as f:
            s = f.read()
        self.assertNotIn('MODEL_MAP = {', s)
        self.assertIn('from categories import', s)

    def test_subcategory_wins(self):
        for sub, model in K.SUBCATEGORY_MODEL.items():
            self.assertEqual(K.model_for('historic', sub), model, sub)

    def test_no_subcategory_uses_category(self):
        for cat, model in K.MODEL_MAP.items():
            self.assertEqual(K.model_for(cat), model, cat)
        self.assertEqual(K.model_for('historic', 'unknown-sub'), 'oldstreet')


class SeedModelTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='seed_model_')
        self.city = os.path.join(self.tmp, 'city')
        os.makedirs(os.path.join(self.city, 'data', 'geo'))
        shutil.copy(os.path.join(CITY_SRC, 'city.config.json'), self.city)
        shutil.copy(os.path.join(CITY_SRC, 'data', 'geo', 'groups.json'), os.path.join(self.city, 'data', 'geo'))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def seed(self, recs):
        p = os.path.join(self.tmp, 'r.json')
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(recs, f, ensure_ascii=False)
        env = dict(os.environ, CITY_DIR=self.city, PYTHONUTF8='1')
        pr = subprocess.run([sys.executable, '-X', 'utf8', SEED, p], env=env, cwd=ROOT,
                            capture_output=True, text=True, encoding='utf-8')
        self.assertEqual(pr.returncode, 0, pr.stdout + pr.stderr)
        with open(os.path.join(self.city, 'data', 'poi', 'seed.json'), encoding='utf-8') as f:
            return json.load(f)

    def test_every_category_writes_model(self):
        recs = [rec('f-%s' % c, c, 'food') for c in K.FOOD_CATS] + [rec('s-%s' % c, c, 'spot') for c in K.SPOT_CATS]
        recs.append(rec('t-transport', 'transport', 'spot'))
        out = self.seed(recs)
        for r, o in zip(recs, out):
            self.assertEqual(o['model'], K.MODEL_MAP[r['category']], r['slug'])
            self.assertIsNotNone(o['model'])

    def test_every_subcategory_writes_model(self):
        recs = [rec('x-%s' % s, 'historic', 'spot', s) for s in K.SUBCATEGORY_MODEL]
        out = self.seed(recs)
        for r, o in zip(recs, out):
            self.assertEqual(o['model'], K.SUBCATEGORY_MODEL[r['subcategory']], r['slug'])
            self.assertNotIn('subcategory', o)

    def test_real_research_no_null_model_and_varied(self):
        with open(RESEARCH, encoding='utf-8') as f:
            recs = json.load(f)
        out = self.seed(recs)
        models = [o['model'] for o in out]
        self.assertNotIn(None, models)
        self.assertGreaterEqual(len(set(models)), 8)

    def test_featured_writes_landmark_key(self):
        a = rec('dongyong-lighthouse', 'landmark', 'spot', 'lighthouse')
        b = rec('dongju-lighthouse', 'landmark', 'spot', 'lighthouse')
        c = rec('not-featured', 'landmark', 'spot', 'lighthouse')
        a['featured'] = True
        b['featured'] = True
        c['featured'] = False
        out = self.seed([a, b, c])
        self.assertEqual(out[0]['landmark_key'], 'dongyong-lighthouse')
        self.assertEqual(out[1]['landmark_key'], 'dongju-lighthouse')
        self.assertNotIn('landmark_key', out[2])

    def test_real_research_featured_have_landmark_key(self):
        with open(RESEARCH, encoding='utf-8') as f:
            recs = json.load(f)
        out = self.seed(recs)
        feat = {o['name']: o.get('landmark_key') for o, r in zip(out, recs) if r.get('featured')}
        self.assertEqual(feat, {'東莒島燈塔': 'dongju-lighthouse', '東湧燈塔': 'dongyong-lighthouse', '媽祖巨神像': 'mazu-giant-statue', '芹壁聚落': 'qinbi-village', '南竿北海坑道': 'beihai-tunnel-nangan', '八八坑道': 'tunnel-88', '牛角聚落': 'niujiao-village', '津沙聚落': 'jinsha-village', '國之北疆': 'northern-frontier', '坤坵沙灘': 'kunqiu-beach', '一線天': 'yixiantian', '大坵島': 'daqiu-deer'})
        self.assertEqual(sum(1 for o in out if 'landmark_key' in o), 12)

    def test_idempotent(self):
        recs = [rec('a', 'beach', 'spot'), rec('b', 'historic', 'spot', 'fort')]
        a = self.seed(recs)
        b = self.seed(recs)
        self.assertEqual(a, b)


if __name__ == '__main__':
    unittest.main()
