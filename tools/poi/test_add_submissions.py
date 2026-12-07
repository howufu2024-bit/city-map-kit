"""add_submissions.validate / default_summary_en 的單元測試（本機沒有 shapely 時以空模組代替，驗證邏輯不需要它）。
執行：python -X utf8 tools/poi/test_add_submissions.py
"""
import re
import sys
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
import add_submissions as A  # noqa: E402

DIST = ["前金區", "鹽埕區"]
SUB = {"name": "老王麵店", "address": "高雄市前金區中正四路 1 號", "category": "noodle", "source_url": "https://maps.app.goo.gl/abc123"}


def pub(**over):
    p = {"name": "老王麵店", "name_en": "Lao Wang Noodles", "name_src": "translit", "district": "前金區", "address": "高雄市前金區中正四路 1 號",
         "summary": "湯頭清甜的巷弄麵店", "summary_en": "A small noodle shop.", "highlights": ["招牌乾麵", "手工小菜"],
         "highlights_en": ["Dry noodles", "Side dishes"], "indoor": True, "meal_slots": ["lunch"], "price_level": 1}
    p.update(over)
    return p


def run(**over):
    return A.validate({**SUB, "publish": pub(**over)}, DIST)


def errors(**over):
    try:
        run(**over)
    except A.Reject as e:
        return e.errors
    return []


class T(unittest.TestCase):
    def test_summary_80(self):
        self.assertEqual(errors(summary="字" * 80), [])
        self.assertTrue(any("中文簡介" in e for e in errors(summary="字" * 81)))

    def test_en_optional(self):
        for v in (None, ""):
            self.assertEqual(run(summary_en=v)["summary_en"], "")
        self.assertEqual(run(highlights_en=[])["highlights_en"], [])
        self.assertEqual(run(highlights_en=None)["highlights_en"], [])

    def test_en_filled_rules_kept(self):
        self.assertTrue(any("項數" in e for e in errors(highlights_en=["Only one"])))
        self.assertTrue(any("中文字元" in e for e in errors(summary_en="含中文")))
        self.assertTrue(any("英文名" in e for e in errors(name_en="")))

    def test_template(self):
        s = A.default_summary_en("noodle", "前金區")
        self.assertEqual(s, "Noodles in Cianjin, Kaohsiung.")
        self.assertFalse(A.CJK.search(s))

    def test_category_en_matches_web(self):
        # add_submissions.CATEGORY_EN 須與前端 web/js 的 CATEGORY_EN 一致（前端是唯一來源，這裡只是 Python 端的副本）
        src = (Path(__file__).resolve().parents[2] / "web" / "js" / "i18n.js").read_text(encoding="utf-8")
        body = re.search(r"export const CATEGORY_EN = \{([\s\S]*?)\};", src).group(1)
        self.assertEqual(dict(re.findall(r'(\w+): "([^"]+)"', body)), A.CATEGORY_EN)


if __name__ == "__main__":
    unittest.main()
