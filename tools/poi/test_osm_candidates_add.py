# -*- coding: utf-8 -*-
"""osm_candidates.py --add 的單元測試（合成資料，不連網）。"""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'geo'))
os.environ.setdefault('CITY_DIR', os.path.join(HERE, '..', '..', 'cities', 'matsu'))
import osm_candidates as O  # noqa: E402
from shapely.geometry import box  # noqa: E402

TOWNS = [('甲鄉', box(0, 0, 1, 1)), ('乙鄉', box(1, 0, 2, 1))]
EXIST = [{'osm': 'n1', 'name': 'A', 'category': 'beach', 'lat': 0.5, 'lng': 0.5, 'township': '甲鄉'},
         {'osm': 'w2', 'name': 'B', 'category': 'temple', 'lat': 0.1, 'lng': 0.1, 'township': '甲鄉'}]


class T(unittest.TestCase):
    def test_append_tail_existing_unchanged(self):
        import copy
        before = copy.deepcopy(EXIST)
        els = [{'type': 'node', 'id': 9, 'lat': 0.5, 'lon': 1.5, 'tags': {'name': '灣', 'name:en': 'Bay', 'natural': 'bay'}}]
        out = O.add_candidates(EXIST, els, {'n9': 'viewpoint'}, TOWNS)
        self.assertEqual(out[:2], before)
        self.assertEqual(len(out), 3)
        self.assertEqual(out[2]['osm'], 'n9')
        self.assertEqual(out[2]['township'], '乙鄉')
        self.assertEqual(out[2]['category'], 'viewpoint')
        self.assertEqual(out[2]['tags'], {'natural': 'bay'})

    def test_duplicate_not_added(self):
        els = [{'type': 'node', 'id': 1, 'lat': 0.5, 'lon': 0.5, 'tags': {'name': 'A'}}]
        self.assertEqual(O.add_candidates(EXIST, els, {'n1': 'beach'}, TOWNS), EXIST)
        els2 = [{'type': 'node', 'id': 9, 'lat': 0.5, 'lon': 0.5, 'tags': {'name': 'C'}}] * 2
        self.assertEqual(len(O.add_candidates(EXIST, els2, {'n9': 'beach'}, TOWNS)), 3)

    def test_way_bbox_center(self):
        doc = {'elements': [
            {'type': 'node', 'id': 1, 'lat': 0.0, 'lon': 0.0}, {'type': 'node', 'id': 2, 'lat': 0.2, 'lon': 0.1},
            {'type': 'node', 'id': 3, 'lat': 0.1, 'lon': 0.6},
            {'type': 'way', 'id': 7, 'nodes': [1, 2, 3, 1], 'tags': {'name': 'W'}}]}
        e = O.element_from_api('way', 7, doc)
        self.assertAlmostEqual(e['center']['lat'], 0.1)
        self.assertAlmostEqual(e['center']['lon'], 0.3)
        out = O.add_candidates([], [e], {'w7': 'beach'}, TOWNS)
        self.assertEqual((out[0]['lat'], out[0]['lng']), (0.1, 0.3))

    def test_node_and_codes(self):
        e = O.element_from_api('node', 5, {'elements': [{'type': 'node', 'id': 5, 'lat': 1, 'lon': 2, 'tags': {'name': 'N'}}]})
        self.assertEqual((e['lat'], e['lon']), (1, 2))
        self.assertEqual(O.parse_code('w12'), ('way', 12))
        with self.assertRaises(ValueError):
            O.parse_code('r12')

    def test_unlisted_or_nameless_skipped(self):
        els = [{'type': 'node', 'id': 9, 'lat': 0.5, 'lon': 0.5, 'tags': {}},
               {'type': 'node', 'id': 8, 'lat': 0.5, 'lon': 0.5, 'tags': {'name': 'X'}}]
        self.assertEqual(O.add_candidates(EXIST, els, {'n9': 'beach'}, TOWNS), EXIST)


if __name__ == '__main__':
    unittest.main()
