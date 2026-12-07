# -*- coding: utf-8 -*-
"""對外 HTTP 請求（Overpass、Nominatim）的 User-Agent，單一來源。

預設為 city-map-kit/<版本>，版本取根目錄 package.json 的 version，未設時用 0.1。
環境變數 KHMAP_HTTP_UA 可整串覆寫（例如在 UA 加上自己的聯絡方式，Overpass 與 Nominatim 的使用規範建議這麼做）。
用法（腳本先把 tools/geo 加進 sys.path）：
    from http_ua import http_ua
    UA = http_ua()
不匯入 city.py，沒有任何讀設定檔的副作用。
"""
import json
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


def http_ua():
    v = os.environ.get('KHMAP_HTTP_UA')
    if v:
        return v
    ver = '0.1'
    try:
        with open(os.path.join(ROOT, 'package.json'), encoding='utf-8') as f:
            pv = json.load(f).get('version')
        if isinstance(pv, str) and pv:
            ver = pv
    except (OSError, ValueError, AttributeError):
        pass
    return 'city-map-kit/' + ver
