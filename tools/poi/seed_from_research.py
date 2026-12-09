# -*- coding: utf-8 -*-
"""研究檔 → 種子檔：依研究檔順序編號（<前綴>-0001 起），寫 seed.json、poi-en.json、hours.json 到 <data>/poi/。
用法：CITY_DIR=cities/matsu python -X utf8 tools/poi/seed_from_research.py [研究檔.json]
未給研究檔時取 <data>/poi/research/ 下唯一的 *.json。
id 前綴：city.config.json 的 poi_id_prefix；未設時用 mz（計畫 2.10 節規定馬祖為 mz-0001 起）。
island、subcategory 只留在研究檔，不寫進 seed.json；model 依 subcategory（優先）或 category 查 categories.py 寫入；featured 為 true 的筆寫 landmark_key（research.landmark_keys 的對應，沒有則取 slug）。不寫時間戳記，同輸入重跑逐位元組相同。
"""
import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'geo'))
import city as C  # noqa: E402
sys.path.insert(0, HERE)
from categories import model_for  # noqa: E402

TIME_FORMAT = ('HH:MM 24 小時制；week[0] 為週一；跨午夜以單段加 24 小時表示'
               '（18:00-02:00 記為 18:00,26:00，歸屬開始那一天）；24:00 為當天午夜')
DEFAULT_PREFIX = 'mz'


def write_json(path, obj):
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write('\n')


def build(records, prefix, xy, tz, landmark_keys=None):
    seed, en = [], {}
    for i, r in enumerate(records, 1):
        pid = '%s-%04d' % (prefix, i)
        out = {'id': pid}
        for k, v in r.items():
            if k in ('island', 'name_en', 'name_en_source', 'subcategory'):
                continue
            out[k] = v
        out['model'] = model_for(r['category'], r.get('subcategory'))
        if r.get('featured'):
            # 同 merge_poi.py 的規則：research.landmark_keys 有對應用對應，否則取 slug
            out['landmark_key'] = (landmark_keys or {}).get(r['slug']) or r['slug']
        x, z = xy(r['lat'], r['lng'])
        out['x'] = round(x, 1)
        out['z'] = round(z, 1)
        out['geocode'] = {'method': 'research'}
        seed.append(out)
        if r.get('name_en'):
            en[pid] = {'name_en': r['name_en'], 'name_src': 'official'}
    hours = {'tz': tz, 'time_format': TIME_FORMAT, 'items': {}}
    return seed, {'version': 1, 'items': en}, hours


def main(argv):
    if len(argv) > 2:
        print('用法：seed_from_research.py [研究檔.json]')
        return 2
    if len(argv) == 2:
        src = argv[1]
    else:
        cand = sorted(glob.glob(os.path.join(C.POI, 'research', '*.json')))
        if len(cand) != 1:
            print('未指定研究檔，且 %s 下的 *.json 不是恰好 1 個（%d 個）' % (os.path.join(C.POI, 'research'), len(cand)))
            return 1
        src = cand[0]
    with open(src, encoding='utf-8') as f:
        records = json.load(f)
    prefix = C.CFG.get('poi_id_prefix', DEFAULT_PREFIX)
    lm = (C.CFG.get('research') or {}).get('landmark_keys') or {}
    seed, en, hours = build(records, prefix, C.xy, C.CFG.get('timezone', 'Asia/Taipei'), lm if isinstance(lm, dict) else {})
    os.makedirs(C.POI, exist_ok=True)
    write_json(os.path.join(C.POI, 'seed.json'), seed)
    write_json(os.path.join(C.POI, 'poi-en.json'), en)
    write_json(os.path.join(C.POI, 'hours.json'), hours)
    print('seed %d 筆（%s-0001 至 %s-%04d）、poi-en %d 筆' % (len(seed), prefix, prefix, len(seed), len(en['items'])))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
