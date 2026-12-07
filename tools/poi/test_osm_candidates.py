# -*- coding: utf-8 -*-
"""osm_candidates 的單元測試（不連網，不讀城市包）。
執行：python -X utf8 tools/poi/test_osm_candidates.py
"""
import os
import sys
import unittest

os.environ.setdefault('CITY_DIR', 'cities/matsu')
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import osm_candidates as O  # noqa: E402


def way(ids, pts):
    return {'type': 'way', 'ref': ids, 'role': 'outer', 'geometry': [{'lat': la, 'lon': lo} for lo, la in pts]}


def square(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]


# 兩個鄉：甲在經度 0 至 1，乙在經度 2 至 3（緯度 0 至 1）
DISTRICTS = [
    {'type': 'relation', 'id': 1, 'tags': {'name': '乙鄉'}, 'members': [way(1, square(2, 0, 3, 1))]},
    {'type': 'relation', 'id': 2, 'tags': {'name': '甲鄉'}, 'members': [way(2, square(0, 0, 1, 1))]},
]


def node(i, lat, lon, **tags):
    return {'type': 'node', 'id': i, 'lat': lat, 'lon': lon, 'tags': tags}


class ClassifyTest(unittest.TestCase):
    CASES = [
        ({'tourism': 'museum'}, ('museum', 'spot')),
        ({'tourism': 'viewpoint'}, ('viewpoint', 'spot')),
        ({'natural': 'peak'}, ('viewpoint', 'spot')),
        ({'natural': 'cape'}, ('viewpoint', 'spot')),
        ({'natural': 'beach'}, ('beach', 'spot')),
        ({'historic': 'ruins'}, ('historic', 'spot')),
        ({'amenity': 'place_of_worship'}, ('temple', 'spot')),
        ({'tourism': 'attraction'}, ('landmark', 'spot')),
        ({'tourism': 'artwork'}, ('landmark', 'spot')),
        ({'tourism': 'gallery'}, ('landmark', 'spot')),
        ({'amenity': 'cafe'}, ('cafe', 'food')),
        ({'amenity': 'restaurant'}, ('restaurant', 'food')),
        ({'amenity': 'fast_food'}, ('restaurant', 'food')),
    ]

    def test_each_category(self):
        for tags, want in self.CASES:
            self.assertEqual(O.classify(tags), want, tags)

    def test_unknown(self):
        self.assertIsNone(O.classify({'tourism': 'hotel'}))
        self.assertIsNone(O.classify({}))

    def test_precedence(self):
        self.assertEqual(O.classify({'tourism': 'museum', 'historic': 'building'})[0], 'museum')
        self.assertEqual(O.classify({'historic': 'building', 'amenity': 'place_of_worship'})[0], 'historic')


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.towns = O.township_polygons(DISTRICTS)

    def test_townships_sorted(self):
        self.assertEqual([n for n, _ in self.towns], sorted(['甲鄉', '乙鄉']))

    def test_skip_without_name(self):
        els = [node(1, 0.5, 0.5, tourism='museum'), node(2, 0.5, 0.5, tourism='museum', name='館')]
        out = O.build_candidates(els, self.towns)
        self.assertEqual([c['name'] for c in out], ['館'])

    def test_skip_without_point_or_category(self):
        els = [{'type': 'way', 'id': 3, 'tags': {'name': '無中心', 'tourism': 'museum'}},
               node(4, 0.5, 0.5, name='旅館', tourism='hotel')]
        self.assertEqual(O.build_candidates(els, self.towns), [])

    def test_township_inside(self):
        els = [node(1, 0.5, 0.5, name='甲點', tourism='museum'), node(2, 0.5, 2.5, name='乙點', tourism='museum')]
        got = {c['name']: c['township'] for c in O.build_candidates(els, self.towns)}
        self.assertEqual(got, {'甲點': '甲鄉', '乙點': '乙鄉'})

    def test_township_nearest_when_outside(self):
        # 經度 1.8 在兩鄉之外，離乙鄉（2）較近；經度 -5 離甲鄉近
        self.assertEqual(O.assign_township(0.5, 1.8, self.towns), '乙鄉')
        self.assertEqual(O.assign_township(0.5, -5, self.towns), '甲鄉')

    def test_way_center_and_fields(self):
        e = {'type': 'way', 'id': 77, 'center': {'lat': 0.5, 'lon': 0.25},
             'tags': {'name': '海灘', 'name:en': 'Beach', 'natural': 'beach', 'surface': 'sand'}}
        c = O.build_candidates([e], self.towns)[0]
        self.assertEqual(c['osm'], 'w77')
        self.assertEqual(c['name_en'], 'Beach')
        self.assertEqual(c['tags'], {'natural': 'beach'})
        self.assertEqual((c['lat'], c['lng']), (0.5, 0.25))
        self.assertNotIn('summary', c)
        self.assertNotIn('description', c)

    def test_sorted_and_stable(self):
        els = [node(1, 0.5, 2.5, name='乙館', tourism='museum'),
               node(2, 0.5, 0.5, name='B咖啡', amenity='cafe'),
               node(3, 0.5, 0.5, name='A咖啡', amenity='cafe'),
               node(4, 0.5, 0.5, name='甲館', tourism='museum')]
        a = O.build_candidates(els, self.towns)
        b = O.build_candidates(list(reversed(els)), self.towns)
        self.assertEqual(a, b)
        self.assertEqual([c['name'] for c in a], ['乙館', 'A咖啡', 'B咖啡', '甲館'])

    def test_query_has_area(self):
        q = O.build_query('連江縣', '4')
        self.assertIn('area["name"="連江縣"]["admin_level"="4"]', q)
        self.assertTrue(q.endswith('out tags center;'))


if __name__ == '__main__':
    r = unittest.main(exit=False, verbosity=0)
    if r.result.wasSuccessful():
        print('OK', r.result.testsRun)
    sys.exit(0 if r.result.wasSuccessful() else 1)
