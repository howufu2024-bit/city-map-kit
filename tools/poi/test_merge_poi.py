"""merge_poi.discover_areas 的單元測試：研究目錄不存在時回傳空清單（公開版不附 data/poi/research）。
執行：python -X utf8 tools/poi/test_merge_poi.py
"""
import sys
import tempfile
import types
import unittest
from pathlib import Path

for name in ("shapely", "shapely.geometry", "shapely.ops"):
    try:
        __import__(name)
    except ImportError:
        m = types.ModuleType(name)
        for a in ("Point", "shape", "unary_union", "LineString", "Polygon", "MultiPolygon", "mapping", "linemerge", "nearest_points", "transform"):
            setattr(m, a, object)
        sys.modules[name] = m
sys.path.insert(0, str(Path(__file__).resolve().parent))
import merge_poi as M  # noqa: E402


class T(unittest.TestCase):
    def test_missing_dir_returns_empty(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(M.discover_areas(str(Path(d) / "no-such-research")), [])

    def test_sorted_by_number(self):
        with tempfile.TemporaryDirectory() as d:
            for f in ("area10.json", "area2.json", "area1.json", "area3.txt", "notes.json", "areaX.json"):
                (Path(d) / f).write_text("{}", encoding="utf-8")
            self.assertEqual(M.discover_areas(d), ["area1", "area2", "area10"])

    def test_empty_dir(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(M.discover_areas(d), [])


if __name__ == "__main__":
    unittest.main()
