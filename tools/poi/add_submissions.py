# -*- coding: utf-8 -*-
"""自動上架（P3）：把管理者核准的使用者投稿加進資料流程的輸入檔，不重跑 merge_poi.py（merge 會對全部景點連網地理編碼）。

輸入：GET /api/publish/pending 的回應 JSON（{"submissions": [{id, name, address, category, source_url, publish: {...}}]}）。
每筆投稿依序處理（互不影響），成功的寫入：
  data/poi/seed.json      新景點紀錄（id 接在所有已用 id 與 RETIRED 號碼之後，號碼不重用；格式同 merge_poi.py 的輸出）
  data/poi/poi-en.json    英文名、英文簡介、英文重點與 src_hash（check_en.py 會驗證）
  data/poi/hours.json     由 parse_hours.py 重新產生（同一份 seed 的結果決定性，只多新景點）
座標：管理者有填 lat/lng 就用（必須在所屬行政區多邊形內且在陸地上）；沒填則用 merge_poi.py 的 geocode（Nominatim，經 curl，需要連網）。
不合格的投稿（欄位錯誤、重複、座標不在所屬區或在海上、地理編碼失敗）不寫入任何檔案，原因逐條列在結果檔。
放置規則（沿自己那條路、同路順序不亂、不跨街廓）不在這裡判斷：由後續的 place_poi.py 放置與 check_poi.py（C1 至 C6）把關。

用法（專案根目錄）：
  .venv/Scripts/python -u -X utf8 tools/poi/add_submissions.py --input pending.json --result add-result.json [--no-network]
結果檔：{"results": [{"id": 投稿 id, "ok": true, "poi_id": "kh-0460", "slug": ..., "geocode_method": ...} | {"id": ..., "ok": false, "errors": [...]}]}
exit 0：至少處理完成（逐筆結果在結果檔，全部不合格也是 0）；exit 2：輸入檔或既有資料本身有問題（例如既有檔格式與寫回格式不一致）。
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys

from shapely.geometry import Point, shape
from shapely.ops import unary_union

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
import merge_poi as mp  # noqa: E402  只用它的純函式與常數（RETIRED、MODEL_MAP、xy、geocode…），不執行 main
from en_hash import compute_hashes, dump as en_dump  # noqa: E402

POI = C.POI
SEED = os.path.join(POI, 'seed.json')
EN = os.path.join(POI, 'poi-en.json')
HOURS = os.path.join(POI, 'hours.json')
GEO = C.GEO
PREFIX = C.CFG['address_prefix']   # 地址前綴（也當作城市名用在錯誤訊息）
BOUNDS = C.CFG['bounds']           # 座標範圍 [南, 西, 北, 東]

SLOTS = ['breakfast', 'lunch', 'afternoon', 'dinner', 'night']
CJK = re.compile('[⺀-⿟　-〿぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿豈-﫿＀-￯]')
LAND_TOL_M = 30.0  # 海岸線的容許誤差：座標離陸地多邊形超過這個距離才算在海上
LAND_COVER = 0.79  # 見 Geo.__init__


class Reject(Exception):
    def __init__(self, errors):
        super().__init__('; '.join(errors))
        self.errors = errors


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def today():
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=8)).strftime('%Y-%m-%d')


# ---------------------------------------------------------------- 欄位驗證（規則同 worker/src/publish.js，不信任資料庫內容）
def _text(errs, v, label, lo, hi, en=False):
    if not isinstance(v, str):
        errs.append('%s 缺漏' % label)
        return None
    s = re.sub(r'[\x00-\x1f\x7f-\x9f]', '', v).strip()
    if not (lo <= len(s) <= hi):
        errs.append('%s 長度必須在 %d 至 %d 字（目前 %d）' % (label, lo, hi, len(s)))
    if '<' in s or '>' in s:
        errs.append('%s 不可含 < 或 >' % label)
    if en and CJK.search(s):
        errs.append('%s 不可含中文字元' % label)
    return s


# 分類英文名（須與 web/js 的 CATEGORY_EN 一致，test_add_submissions.py 比對）
CATEGORY_EN = {
    'landmark': 'Landmark', 'museum': 'Museum', 'art': 'Arts park', 'park': 'Park', 'temple': 'Temple', 'historic': 'Historic site',
    'beach': 'Beach', 'viewpoint': 'Viewpoint', 'market': 'Market', 'nightmarket': 'Night market', 'shopping': 'Shopping', 'nature': 'Nature',
    'breakfast': 'Breakfast', 'snack': 'Snacks', 'noodle': 'Noodles', 'rice': 'Rice dishes', 'seafood': 'Seafood', 'hotpot': 'Hot pot',
    'dessert': 'Desserts', 'ice': 'Shaved ice', 'cafe': 'Cafe', 'drink': 'Drinks', 'bakery': 'Bakery', 'restaurant': 'Restaurant',
}


def default_summary_en(category, district):
    """英文簡介留空時的樣板句：「{分類英文} in {行政區英文}, {城市英文短名}.」，區英文名讀 city.config.json 的 names_en.districts。"""
    c, d = CATEGORY_EN.get(category), (C.CFG.get('names_en') or {}).get('districts', {}).get(district)
    if not c or not d:
        raise Reject(['英文簡介留空，但查不到分類或行政區的英文名（%r、%r），請手動填英文簡介' % (category, district)])
    return '%s in %s, %s.' % (c, d, C.NAME_SHORT_EN)


def validate(sub, district_names):
    """回傳正規化後的上架欄位 dict；有錯擲 Reject（列出全部錯誤）。"""
    errs = []
    pub = sub.get('publish')
    if not isinstance(pub, dict):
        raise Reject(['投稿沒有補齊上架欄位（publish）'])
    cat = pub.get('category') or sub.get('category')
    if cat not in mp.MODEL_MAP:
        errs.append('category 不是有效的分類：%r' % (cat,))
    district = pub.get('district')
    if district not in district_names:
        errs.append('district 不是%s的行政區：%r' % (PREFIX, district))
    out = {'category': cat, 'district': district, 'kind': 'food' if cat in mp.FOOD_CATS else 'spot'}
    out['name'] = _text(errs, pub.get('name') or sub.get('name'), '店名', 1, 60)
    out['name_en'] = _text(errs, pub.get('name_en'), '英文名', 1, 100, en=True)
    out['name_src'] = pub.get('name_src') or 'translit'
    if out['name_src'] not in ('translit', 'translated'):
        errs.append('name_src 必須是 translit 或 translated（official 需要人工補來源表）')
    out['address'] = _text(errs, pub.get('address') or sub.get('address'), '地址', 5, 100)
    if out['address'] and district and (PREFIX not in out['address'] or district not in out['address']):
        errs.append('地址必須包含「%s」與「%s」' % (PREFIX, district))
    out['summary'] = _text(errs, pub.get('summary'), '中文簡介', 1, 80)
    # 英文簡介、英文重點選填：留空時簡介由 default_summary_en 補樣板句，重點存空陣列（規則同 worker/src/publish.js）
    se = pub.get('summary_en')
    out['summary_en'] = '' if se in (None, '') else _text(errs, se, '英文簡介', 1, 200, en=True)
    hl, hle = pub.get('highlights'), pub.get('highlights_en')
    if not (isinstance(hl, list) and 2 <= len(hl) <= 3):
        errs.append('中文重點必須有 2 至 3 項')
        hl = []
    if hle is None:
        hle = []
    if not (isinstance(hle, list) and (len(hle) == 0 or len(hle) == len(hl))):
        errs.append('英文重點的項數必須與中文重點相同（或全部留空）')
        hle = []
    out['highlights'] = [_text(errs, x, '中文重點第 %d 項' % (i + 1), 1, 60) for i, x in enumerate(hl)]
    out['highlights_en'] = [_text(errs, x, '英文重點第 %d 項' % (i + 1), 1, 150, en=True) for i, x in enumerate(hle)]
    if not isinstance(pub.get('indoor'), bool):
        errs.append('indoor 必須是 true 或 false')
    out['indoor'] = pub.get('indoor')
    hours = pub.get('hours')
    out['hours'] = _text(errs, hours, '營業時間', 1, 200) if hours not in (None, '') else None

    def slots(key):
        v = pub.get(key)
        if not (isinstance(v, list) and 1 <= len(v) <= 5 and len(set(v)) == len(v) and all(x in SLOTS for x in v)):
            errs.append('%s 必須是 %s 的子集（至少 1 項）' % (key, '、'.join(SLOTS)))
            return []
        return [x for x in SLOTS if x in v]
    out['meal_slots'], out['best_time'], out['price_level'], out['operating_evidence'] = [], [], None, None
    if out['kind'] == 'food':
        out['meal_slots'] = slots('meal_slots')
        pl = pub.get('price_level')
        if not (isinstance(pl, int) and not isinstance(pl, bool) and 1 <= pl <= 4):
            errs.append('美食必須填 price_level（1 至 4）')
        out['price_level'] = pl
        out['operating_evidence'] = _text(errs, pub.get('operating_evidence') or '使用者投稿，管理者已核對來源仍在營業', '營業證據', 1, 120)
    else:
        out['best_time'] = slots('best_time')
    tags = pub.get('tags') or []
    if not isinstance(tags, list) or len(tags) > 5:
        errs.append('tags 最多 5 項')
        tags = []
    out['tags'] = [_text(errs, t, '標籤', 1, 12) for t in tags]
    lat, lng = pub.get('lat'), pub.get('lng')
    if (lat is None) != (lng is None):
        errs.append('座標必須同時有 lat 與 lng，或兩者都沒有')
    if lat is not None and lng is not None:
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (lat, lng)) or not (BOUNDS[0] <= lat <= BOUNDS[2] and BOUNDS[1] <= lng <= BOUNDS[3]):
            errs.append('座標不在%s範圍內：%r, %r' % (PREFIX, lat, lng))
            lat = lng = None
    out['lat'], out['lng'] = lat, lng
    src = sub.get('source_url')
    if not (isinstance(src, str) and re.match(r'^https://[^\s/]+\.[^\s/]+', src) and len(src) <= 500):
        errs.append('來源網址必須是 https 網址')
    out['source_url'] = src
    if errs:
        raise Reject(errs)
    return out


# ---------------------------------------------------------------- 空間資料
class Geo:
    def __init__(self):
        self.districts = {f['properties']['name']: shape(f['geometry']) for f in load(os.path.join(GEO, 'districts.geojson'))['features']}
        land = unary_union([shape(f['geometry']) for f in load(os.path.join(GEO, 'land-core.geojson'))['features']])
        self.land = land
        # land-core.geojson 只畫了市區本島：只有陸地覆蓋率 >= LAND_COVER 的行政區才做「在陸地上」檢查（既有 seed 在這些區全部通過）
        self.land_check = {n for n, p in self.districts.items() if land.intersection(p).area / p.area >= LAND_COVER}
        self.stations = mp.load_stations()

    def check_point(self, lat, lng, district):
        """座標必須在所屬行政區內；市區本島各區另要求在陸地上。回傳錯誤字串列表。"""
        errs = []
        x, z = mp.xy(lat, lng)
        pt = Point(x, z)
        if not self.districts[district].contains(pt):
            where = [n for n, p in self.districts.items() if p.contains(pt)]
            errs.append('座標（%.5f, %.5f）不在「%s」內%s' % (lat, lng, district, '，實際位於「%s」' % where[0] if where else '，不在任何%s行政區內（可能在海上或市界外）' % PREFIX))
        elif district in self.land_check and self.land.distance(pt) > LAND_TOL_M:
            errs.append('座標（%.5f, %.5f）離陸地 %.0f 公尺，位於海上或水域，不能放置店家' % (lat, lng, self.land.distance(pt)))
        return errs


def slugify(name_en, n, taken):
    base = re.sub(r'[^a-z0-9]+', '-', name_en.lower()).strip('-')[:40].strip('-') or 'place'
    slug = 'u-%s-%04d' % (base, n)
    assert slug not in taken, slug
    return slug


def find_duplicate(rec, seed):
    for s in seed:
        if s['district'] != rec['district']:
            continue
        if s['name'] == rec['name']:
            return s, '同區同名'
        why = mp.fuzzy_match(rec, s)
        if why:
            return s, why
        d1, d2 = mp.door_no(rec['address']), mp.door_no(s['address'])
        if d1 and d1 == d2 and mp.addr_trunk(rec['address']) == mp.addr_trunk(s['address']) and mp.names_similar(rec['name'], s['name']):
            return s, '同區同門牌且名稱相近'
    return None, None


def all_used_numbers(seed, en_items, hours_items):
    nums = [int(i[3:]) for i in list(en_items) + list(hours_items) + [s['id'] for s in seed] + list(mp.RETIRED.values())]
    return max(nums)


# ---------------------------------------------------------------- 主流程
def read_exact(path, dumper):
    """讀 JSON，並確認既有檔案內容等於寫回格式（忽略換行字元差異；Windows 的 autocrlf 檢出會是 CRLF），否則寫回會產生無關的格式差異。"""
    with open(path, encoding='utf-8', newline='') as f:
        text = f.read()
    data = json.loads(text)
    if dumper(data) != text.replace('\r\n', '\n'):
        print('既有檔案格式與寫回格式不一致，停止以免產生無關差異：%s' % path)
        sys.exit(2)
    return data


def write_like(path, text):
    """寫回時沿用原檔的換行字元（原檔是 CRLF 就寫 CRLF），git 差異才只有新增的內容。"""
    with open(path, encoding='utf-8', newline='') as f:
        crlf = '\r\n' in f.read()
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(text.replace('\n', '\r\n') if crlf else text)


def seed_dump(data):
    return json.dumps(data, ensure_ascii=False, indent=2) + '\n'


def process(subs, geo, network):
    seed = read_exact(SEED, seed_dump)
    en = read_exact(EN, en_dump)
    hours = load(HOURS)['items']  # 只用來取已用過的 id 號碼；hours.json 由 parse_hours.py 依 seed 整份重算
    gc = mp.Geocoder() if network else None
    results = []
    taken_slugs = {s['slug'] for s in seed}
    n = all_used_numbers(seed, en['items'], hours)
    added = 0
    for sub in subs:
        sid = sub.get('id')
        try:
            pub = validate(sub, set(geo.districts))
            rec = {'slug': 'tmp', 'name': pub['name'], 'district': pub['district'], 'address': pub['address']}
            dup, why = find_duplicate(rec, seed)
            if dup:
                raise Reject(['與既有景點 %s「%s」重複（%s），請改為更新既有景點，不新增' % (dup['id'], dup['name'], why)])
            if pub['lat'] is not None:
                errs = geo.check_point(pub['lat'], pub['lng'], pub['district'])
                if errs:
                    raise Reject(errs)
                lat, lng = pub['lat'], pub['lng']
                g = {'method': 'research', 'query': '管理者在後台填入的座標', 'display_name': '', 'in_district': True, 'precision': 'research'}
            else:
                if not network:
                    raise Reject(['沒有座標，且本次執行停用連網地理編碼（--no-network）'])
                lat, lng, g, tried = mp.geocode(rec, gc, geo.districts)
                if lat is None:
                    raise Reject(['地理編碼失敗：查不到「%s」在「%s」內的位置（試過 %d 組查詢）；請在後台填入座標後重試' % (pub['address'], pub['district'], len(tried))])
                errs = geo.check_point(lat, lng, pub['district'])
                if errs:
                    raise Reject(['地理編碼結果不可用：' + e for e in errs])
                g.setdefault('precision', {'address': 'address', 'name': 'poi', 'road': 'road', 'research': 'research'}[g['method']])
            n += 1
            pid = 'kh-%04d' % n
            slug = slugify(pub['name_en'], n, taken_slugs)
            x, z = mp.xy(lat, lng)
            item = {'id': pid, 'slug': slug, 'name': pub['name'], 'kind': pub['kind'], 'category': pub['category'], 'district': pub['district'],
                    'address': pub['address'], 'summary': pub['summary'], 'highlights': pub['highlights']}
            if pub['kind'] == 'food':
                item['meal_slots'] = pub['meal_slots']
            else:
                item['best_time'] = pub['best_time']
            if pub['hours']:
                item['hours'] = pub['hours']
            if pub['price_level']:
                item['price_level'] = pub['price_level']
            item.update({'indoor': pub['indoor'], 'featured': False, 'tags': pub['tags'],
                         'sources': [{'url': pub['source_url'], 'title': '使用者投稿的來源（管理者已審核）', 'accessed': today()}]})
            if pub['kind'] == 'food':
                item['operating_evidence'] = pub['operating_evidence']
            item.update({'confidence': 'medium', 'lat': round(lat, 6), 'lng': round(lng, 6), 'x': round(x, 1), 'z': round(z, 1), 'geocode': g,
                         'nearest_station': mp.nearest_station(x, z, geo.stations), 'model': mp.MODEL_MAP[pub['category']]})
            # 樣板句可能擲 Reject，必須在寫入 seed 之前產生，避免失敗的投稿殘留在 seed
            summary_en = pub['summary_en'] or default_summary_en(pub['category'], pub['district'])
            seed.append(item)
            taken_slugs.add(slug)
            en['items'][pid] = {'name_en': pub['name_en'], 'summary_en': summary_en, 'name_src': pub['name_src'],
                                'highlights_en': pub['highlights_en'], 'src_hash': compute_hashes(item)}
            results.append({'id': sid, 'ok': True, 'poi_id': pid, 'slug': slug, 'geocode_method': g['method'], 'district': pub['district']})
            added += 1
        except Reject as e:
            results.append({'id': sid, 'ok': False, 'errors': e.errors})
    if added:
        write_like(SEED, seed_dump(seed))
        write_like(EN, en_dump(en))
        r = subprocess.run([sys.executable, '-u', '-X', 'utf8', os.path.join(ROOT, 'tools', 'poi', 'parse_hours.py')], capture_output=True, cwd=ROOT)
        if r.returncode != 0:
            print(r.stdout.decode('utf-8', 'replace'), r.stderr.decode('utf-8', 'replace'))
            sys.exit(2)
    return results


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True)
    ap.add_argument('--result', required=True)
    ap.add_argument('--no-network', action='store_true')
    a = ap.parse_args()
    subs = load(a.input).get('submissions')
    if not isinstance(subs, list):
        print('輸入檔缺少 submissions 陣列')
        sys.exit(2)
    results = process(subs, Geo(), not a.no_network)
    with open(a.result, 'w', encoding='utf-8') as f:
        json.dump({'results': results}, f, ensure_ascii=False, indent=1)
    for r in results:
        print('%s %s %s' % (r['id'], 'OK ' + r['poi_id'] if r['ok'] else 'REJECT', '' if r['ok'] else ' | '.join(r['errors'])))
    sys.exit(0)


if __name__ == '__main__':
    main()
