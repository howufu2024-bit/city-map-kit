# -*- coding: utf-8 -*-
"""城市載入器：以環境變數 CITY_DIR 選城市，讀 city.config.json，提供資料路徑與座標換算。

用法（腳本先把 tools/geo 加進 sys.path）：
    import city as C
    C.ROOT      專案根目錄
    C.CITY_DIR  環境變數 CITY_DIR（可為相對 ROOT 的路徑），未設時讀 site.config.json 的 id 對應 ROOT/cities/<id>
    C.CFG       city.config.json 內容（dict，保持鍵順序）
    C.DATA      CITY_DIR 與 data_dir 合成的絕對路徑；基準城市 = ROOT/data
    C.RAW       C.DATA/raw/osm
    C.GEO       C.DATA/geo
    C.POI       C.DATA/poi
    C.LAT0, C.LNG0, C.COS0
    C.NAME_SHORT, C.NAME_SHORT_EN   城市短名（中、英）
    C.xy(lat, lng)    局部公尺
    C.feature(name)   features 開關，缺鍵視為 False
不使用 hashlib、ssl、urllib（tools/geo/README.md）。
"""
import json
import math
import os
import re

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


def _resolve_dir():
    d = os.environ.get('CITY_DIR')
    if not d:
        # 未設 CITY_DIR：以 site.config.json 的 id 定基準城市
        site = os.path.join(ROOT, 'site.config.json')
        if not os.path.exists(site):
            raise SystemExit('未設 CITY_DIR 且找不到 site.config.json：%s' % site)
        with open(site, encoding='utf-8') as f:
            return os.path.join(ROOT, 'cities', json.load(f)['id'])
    return os.path.abspath(d if os.path.isabs(d) else os.path.join(ROOT, d))


CITY_DIR = _resolve_dir()
_CFG_PATH = os.path.join(CITY_DIR, 'city.config.json')
if not os.path.exists(_CFG_PATH):
    raise SystemExit('city.config.json 不存在：%s' % _CFG_PATH)
with open(_CFG_PATH, encoding='utf-8') as _f:
    CFG = json.load(_f)

DATA = os.path.abspath(os.path.join(CITY_DIR, CFG.get('data_dir', 'data')))
RAW = os.path.join(DATA, 'raw', 'osm')
GEO = os.path.join(DATA, 'geo')
POI = os.path.join(DATA, 'poi')

LAT0, LNG0 = CFG['origin']
COS0 = math.cos(math.radians(LAT0))
# 城市短名：由 name、name_en 去掉尾端「市、縣」與「 City、 County」（例：某某市 -> 某某、Foo City -> Foo）
NAME_SHORT = re.sub(r'[市縣]$', '', CFG.get('name', ''))
NAME_SHORT_EN = re.sub(r'\s+(City|County)$', '', CFG.get('name_en', ''))


def xy(lat, lng):
    """經緯度 → 局部公尺 (x 東, z 南)，公式同 build_geo.py。"""
    return ((lng - LNG0) * COS0 * 111320.0, -(lat - LAT0) * 110574.0)


def feature(name):
    return bool(CFG.get('features', {}).get(name, False))
