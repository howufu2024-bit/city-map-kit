# -*- coding: utf-8 -*-
"""研究檔檢查：欄位、型別、列舉值、數量與分布、個資、來源網址。
用法：CITY_DIR=cities/matsu python -X utf8 tools/poi/check_research.py [--draft] <研究檔.json>
違規逐行印出並 exit 1；全部通過 exit 0。
--draft：草稿模式（新城市先以少量景點看到地圖用）。保留逐筆檢查（欄位、型別、個資、摘要長度、來源網址），
略過數量與分布檢查（總數、景點與美食最低筆數、每鄉最低筆數、各塊覆蓋），並印出「草稿模式：略過數量與分布檢查」。
城市設定 research 區段（選填）：research.limits 覆寫數量與分布下限（min_total、max_total、min_spot、min_food、min_per_district、
min_per_piece、cover_min_area_km2）；research.landmark_keys 為允許 featured: true 的 slug 清單（需 features.landmarks 為 true）。
設有 research 區段的城市啟用嚴格欄位檢查（coord_source、coord_ref、subcategory、Google 網域、OSM 唯一來源、transport 類別）；
未設時行為與舊版完全相同。
城市資訊（鄉名、塊名、塊面積、別名、座標範圍、地址前綴）讀自 city.config.json 與 <data>/geo/groups.json。
塊別名：city.config.json 的 layout.piece_aliases = {塊名: [來源原文島名, ...]}，island 欄位只收來源事實，
不改研究檔；island 須為塊名或別名的子字串，或含有塊名或別名。
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'geo'))

MIN_TOTAL, MAX_TOTAL = 20, 30
MIN_SPOT, MIN_FOOD, MIN_PER_DISTRICT = 14, 4, 3
SUMMARY_MAX = 40
# 同鄉有 2 塊以上時，面積達此值（km2）的每塊至少 1 筆（以 island 判定）
COVER_MIN_AREA_KM2 = 2.0

from categories import SPOT_CATS as _SPOT, FOOD_CATS as _FOOD, SUBCATEGORY_MODEL as _SUBCAT  # noqa: E402
SPOT_CATS = set(_SPOT)
FOOD_CATS = set(_FOOD)
# 嚴格模式（城市設定有 research 區段）才開放的項目
STRICT_SPOT_CATS = SPOT_CATS | {'transport'}
SUBCATEGORIES = set(_SUBCAT)
COORD_SOURCES = ('osm', 'official')
COORD_TOL_M = 50.0
OSM_REF_RE = re.compile(r'^[nwr][0-9]+$')
GOOGLE_HOST_RE = re.compile(r'(^|\.)(google\.[a-z.]+|goo\.gl|g\.page|g\.co)$')
SLOTS = {'breakfast', 'lunch', 'afternoon', 'dinner', 'night'}
# 基準城市 seed.json 的 best_time 實際另有 morning（7 筆），SCHEMA 未列；best_time 容許之，meal_slots 不容許
BEST_TIME_SLOTS = SLOTS | {'morning'}
PII = [
    ('電話', re.compile(r'0\d{1,3}-?\d{5,8}')),  # 含 4 位區碼（例 0836-22021）
    ('電子郵件', re.compile(r'[\w.]+@[\w-]+\.\w')),
    ('身分證字號', re.compile(r'[A-Z][12]\d{8}')),
]
SLUG_RE = re.compile(r'^[a-z0-9]+(-[a-z0-9]+)*$')
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
CJK = re.compile(r"[⺀-⿟　-〿぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿豈-﫿＀-￯]")


def _host(url):
    m = re.match(r'^https?://([^/:?#]+)', url or '', re.I)
    return m.group(1).lower() if m else ''


def is_google_url(url):
    """主機名含 google.、goo.gl、g.page、g.co 即視為 Google 衍生網址。"""
    h = _host(url)
    return bool(h) and (bool(GOOGLE_HOST_RE.search(h)) or 'google.' in h)


def dist_m(lat1, lng1, lat2, lng2):
    import math
    return math.hypot((lat2 - lat1) * 111320.0, (lng2 - lng1) * 111320.0 * math.cos(math.radians((lat1 + lat2) / 2)))


def island_ok(island, names):
    """island 為任一名稱的子字串，或含有任一名稱。"""
    return any(n and (island in n or n in island) for n in names)


def island_piece(island, pieces, aliases):
    """回傳 island 對應的塊名；對不到回 None。先比完整相等（塊名、別名），再比子字串。"""
    for p in pieces:
        if island == p or island in aliases.get(p, []):
            return p
    for p in pieces:
        if island_ok(island, [p] + list(aliases.get(p, []))):
            return p
    return None


def _strings(rec):
    """取出要掃個資的文字欄位（不含 sources[].url）。"""
    out = []
    for k, v in rec.items():
        if k in ('coord_ref', 'coord_source'):  # OSM 代號與資料網址，不是文字內容
            continue
        if k == 'sources':
            for s in v if isinstance(v, list) else []:
                if isinstance(s, dict):
                    out.append(('sources.title', s.get('title')))
        elif isinstance(v, str):
            out.append((k, v))
        elif isinstance(v, list):
            for i, x in enumerate(v):
                if isinstance(x, str):
                    out.append(('%s[%d]' % (k, i), x))
    return [(k, v) for k, v in out if isinstance(v, str)]


def _strict_checks(tag, r, osm_coords, coord_exempt=False):
    """嚴格模式的逐筆檢查（計畫 2.4 節）：Google 網域、OSM 唯一來源、subcategory、coord_source、coord_ref、OSM 50 m。"""
    errs = []
    urls = []
    for j, so in enumerate(r.get('sources') if isinstance(r.get('sources'), list) else []):
        if isinstance(so, dict) and isinstance(so.get('url'), str):
            urls.append(('sources[%d].url' % j, so['url']))
    ns = r.get('name_en_source')
    if isinstance(ns, dict) and isinstance(ns.get('url'), str):
        urls.append(('name_en_source.url', ns['url']))
    if isinstance(r.get('coord_ref'), str):
        urls.append(('coord_ref', r['coord_ref']))
    for label, u in urls:
        if is_google_url(u):
            errs.append('%s：%s 為 Google 網域，禁止使用' % (tag, label))
    src_urls = [u for k, u in urls if k.startswith('sources[')]
    if src_urls and all('openstreetmap.org' in _host(u) for u in src_urls):
        errs.append('%s：sources 全部是 openstreetmap.org，OSM 頁不能當唯一來源' % tag)
    if 'subcategory' in r:
        sc = r['subcategory']
        if not (isinstance(sc, str) and sc in SUBCATEGORIES):
            errs.append('%s：subcategory 須為 %s' % (tag, '、'.join(sorted(SUBCATEGORIES))))
    cs = r.get('coord_source')
    cr = r.get('coord_ref')
    if coord_exempt:
        # 舊資料例外（research.legacy_coord_exempt）：略過 coord_source、coord_ref 必填與比對，其餘檢查照常
        return errs
    if 'coord_source' not in r:
        errs.append('%s：缺少欄位 coord_source' % tag)
    elif cs not in COORD_SOURCES:
        errs.append('%s：coord_source 須為 %s' % (tag, '或'.join(COORD_SOURCES)))
    if 'coord_ref' not in r:
        errs.append('%s：缺少欄位 coord_ref' % tag)
    elif not (isinstance(cr, str) and cr):
        errs.append('%s：coord_ref 須為非空字串' % tag)
    elif cs == 'osm':
        if not OSM_REF_RE.match(cr):
            errs.append('%s：coord_ref 須為 OSM 物件代號（例 n7543116185）' % tag)
        elif cr not in osm_coords:
            errs.append('%s：coord_ref %s 不在 candidates.json，無法比對座標' % (tag, cr))
        else:
            la, lo = r.get('lat'), r.get('lng')
            if isinstance(la, (int, float)) and isinstance(lo, (int, float)):
                d = dist_m(la, lo, osm_coords[cr][0], osm_coords[cr][1])
                if d > COORD_TOL_M:
                    errs.append('%s：座標與 OSM %s 相差 %.0f m，超過 %d m' % (tag, cr, d, COORD_TOL_M))
    elif cs == 'official':
        if not cr.startswith('https://'):
            errs.append('%s：coord_source 為 official 時 coord_ref 須為 https:// 官方資料網址' % tag)
    return errs


def check(records, env, draft=False):
    """env: districts、pieces(list of {name, township, area_km2})、aliases、address_prefix、bounds。回傳錯誤字串清單。
    draft 為 True 時略過數量與分布檢查（總數、景點與美食最低筆數、每鄉最低筆數、各塊覆蓋）。"""
    errs = []
    if not isinstance(records, list):
        return ['研究檔最外層必須是陣列']
    districts = env['districts']
    pieces = [p['name'] for p in env['pieces']]
    aliases = env.get('aliases', {})
    strict = bool(env.get('strict'))
    lim = env.get('limits') or {}
    min_total = lim.get('min_total', MIN_TOTAL)
    max_total = lim.get('max_total', MAX_TOTAL)
    min_spot = lim.get('min_spot', MIN_SPOT)
    min_food = lim.get('min_food', MIN_FOOD)
    min_per_district = lim.get('min_per_district', MIN_PER_DISTRICT)
    min_per_piece = lim.get('min_per_piece') or {}
    cover_min = lim.get('cover_min_area_km2', COVER_MIN_AREA_KM2)
    spot_cats = STRICT_SPOT_CATS if strict else SPOT_CATS
    landmark_keys = set(env.get('landmark_keys') or []) if env.get('landmarks_on') else set()
    osm_coords = env.get('osm_coords') or {}
    coord_exempt = set(env.get('coord_exempt') or []) if strict else set()
    if coord_exempt:
        have = {r.get('slug') for r in records if isinstance(r, dict)}
        for s in sorted(coord_exempt - have):
            errs.append('legacy_coord_exempt 名單的 slug %s 不存在於研究檔' % s)
    n = len(records)
    if not draft and not (min_total <= n <= max_total):
        errs.append('總數 %d 不在 %d 至 %d' % (n, min_total, max_total))
    slugs = set()
    kinds = {'spot': 0, 'food': 0}
    per_dist = {d: 0 for d in districts}
    per_piece = {p: 0 for p in pieces}
    for i, r in enumerate(records):
        tag = '第 %d 筆' % (i + 1)
        if not isinstance(r, dict):
            errs.append('%s：不是物件' % tag)
            continue
        if isinstance(r.get('slug'), str) and r['slug']:
            tag = '第 %d 筆 %s' % (i + 1, r['slug'])

        def need(k, typ):
            v = r.get(k)
            if k not in r:
                errs.append('%s：缺少欄位 %s' % (tag, k))
                return None
            if typ == 'num':
                ok = isinstance(v, (int, float)) and not isinstance(v, bool)
            elif typ is int:
                ok = isinstance(v, int) and not isinstance(v, bool)
            else:
                ok = isinstance(v, typ)
            if not ok:
                errs.append('%s：欄位 %s 型別錯誤' % (tag, k))
                return None
            if isinstance(v, (str, list)) and not v:
                errs.append('%s：欄位 %s 為空' % (tag, k))
                return None
            return v

        slug = need('slug', str)
        if slug is not None:
            if not SLUG_RE.match(slug):
                errs.append('%s：slug 格式錯誤' % tag)
            if slug in slugs:
                errs.append('%s：slug 重複' % tag)
            slugs.add(slug)
        need('name', str)
        kind = need('kind', str)
        if kind is not None and kind not in kinds:
            errs.append('%s：kind 必須是 spot 或 food' % tag)
            kind = None
        cat = need('category', str)
        if cat is not None and kind is not None:
            if cat not in (spot_cats if kind == 'spot' else FOOD_CATS):
                errs.append('%s：category %s 不屬於 %s' % (tag, cat, kind))
        dist = need('district', str)
        if dist is not None:
            if dist not in districts:
                errs.append('%s：district %s 不在 %s' % (tag, dist, '、'.join(districts)))
            else:
                per_dist[dist] += 1
        isl = need('island', str)
        if isl is not None:
            p = island_piece(isl, pieces, aliases)
            if p is None:
                errs.append('%s：island「%s」不是任一塊名或別名的子字串，也不含任一塊名或別名（塊：%s）' % (tag, isl, '、'.join(pieces)))
            else:
                per_piece[p] += 1
        addr = need('address', str)
        if addr is not None:
            if env['address_prefix'] not in addr:
                errs.append('%s：address 未含「%s」' % (tag, env['address_prefix']))
            if dist and dist in districts and dist not in addr:
                errs.append('%s：address 未含鄉名「%s」' % (tag, dist))
        b = env.get('bounds')
        for k in ('lat', 'lng'):
            v = need(k, 'num')
            if v is not None and b:
                lo, hi = (b[0], b[2]) if k == 'lat' else (b[1], b[3])
                if not (lo <= v <= hi):
                    errs.append('%s：%s %s 超出城市範圍' % (tag, k, v))
        s = need('summary', str)
        if s is not None and len(s) > SUMMARY_MAX:
            errs.append('%s：summary %d 字，上限 %d' % (tag, len(s), SUMMARY_MAX))
        h = need('highlights', list)
        if h is not None:
            if not (2 <= len(h) <= 3):
                errs.append('%s：highlights 須 2 至 3 條，實為 %d' % (tag, len(h)))
            if not all(isinstance(x, str) and x for x in h):
                errs.append('%s：highlights 每條須為非空字串' % tag)
        need('indoor', bool)
        need('featured', bool)
        if r.get('featured') is True and not (strict and slug in landmark_keys):
            errs.append('%s：featured 一律 false' % tag)
        conf = need('confidence', str)
        if conf is not None and conf not in ('high', 'medium'):
            errs.append('%s：confidence 必須是 high 或 medium' % tag)
        if 'name_en' in r and not (isinstance(r['name_en'], str) and r['name_en']):
            errs.append('%s：name_en 須為非空字串' % tag)
        elif 'name_en' in r:
            if CJK.search(r['name_en']):
                errs.append('%s：name_en 不得含中日韓字元' % tag)
            # 官方英文名必附來源（計畫 2.13 節）：url 以 https:// 開頭、accessed 為 YYYY-MM-DD
            ns = r.get('name_en_source')
            if not isinstance(ns, dict):
                errs.append('%s：有 name_en 時必須有 name_en_source（物件）' % tag)
            else:
                nu = ns.get('url')
                if not (isinstance(nu, str) and nu.startswith('https://')):
                    errs.append('%s：name_en_source.url 須以 https:// 開頭' % tag)
                for k in ('title', 'publisher'):
                    if not (isinstance(ns.get(k), str) and ns[k]):
                        errs.append('%s：name_en_source.%s 缺少' % (tag, k))
                if not (isinstance(ns.get('accessed'), str) and DATE_RE.match(ns['accessed'])):
                    errs.append('%s：name_en_source.accessed 須為 YYYY-MM-DD' % tag)
        elif 'name_en_source' in r:
            errs.append('%s：有 name_en_source 但沒有 name_en' % tag)
        if kind == 'spot':
            kinds['spot'] += 1
            bt = need('best_time', list)
            if bt is not None and not all(x in BEST_TIME_SLOTS for x in bt):
                errs.append('%s：best_time 含非法值（允許 %s）' % (tag, '、'.join(sorted(BEST_TIME_SLOTS))))
        elif kind == 'food':
            kinds['food'] += 1
            ms = need('meal_slots', list)
            if ms is not None and not all(x in SLOTS for x in ms):
                errs.append('%s：meal_slots 含非法值（允許 %s）' % (tag, '、'.join(sorted(SLOTS))))
            pl = need('price_level', int)
            if pl is not None and pl not in (1, 2, 3, 4):
                errs.append('%s：price_level 須為 1 至 4' % tag)
            need('operating_evidence', str)
        src = need('sources', list)
        if src is not None:
            for j, so in enumerate(src):
                if not isinstance(so, dict):
                    errs.append('%s：sources[%d] 不是物件' % (tag, j))
                    continue
                u = so.get('url')
                if not (isinstance(u, str) and u.startswith('https://')):
                    errs.append('%s：sources[%d].url 須以 https:// 開頭' % (tag, j))
                if not (isinstance(so.get('title'), str) and so['title']):
                    errs.append('%s：sources[%d].title 缺少' % (tag, j))
                if not (isinstance(so.get('accessed'), str) and DATE_RE.match(so['accessed'])):
                    errs.append('%s：sources[%d].accessed 須為 YYYY-MM-DD' % (tag, j))
        if strict:
            errs.extend(_strict_checks(tag, r, osm_coords, r.get('slug') in coord_exempt))
        for k, v in _strings(r):
            for label, rx in PII:
                m = rx.search(v)
                if m:
                    errs.append('%s：%s 疑含%s「%s」' % (tag, k, label, m.group(0)))
    if draft:
        return errs
    if kinds['spot'] < min_spot:
        errs.append('景點（spot）%d 筆，至少 %d' % (kinds['spot'], min_spot))
    if kinds['food'] < min_food:
        errs.append('美食（food）%d 筆，至少 %d' % (kinds['food'], min_food))
    for d, c in per_dist.items():
        if c < min_per_district:
            errs.append('%s 只有 %d 筆，至少 %d' % (d, c, min_per_district))
    for pn, need_n in min_per_piece.items():
        if per_piece.get(pn, 0) < need_n:
            errs.append('「%s」塊只有 %d 筆，至少 %d' % (pn, per_piece.get(pn, 0), need_n))
    by_town = {}
    for p in env['pieces']:
        by_town.setdefault(p.get('township'), []).append(p)
    for town, ps in by_town.items():
        if len(ps) < 2:
            continue
        for p in ps:
            if p.get('area_km2', 0) >= cover_min and per_piece[p['name']] < 1:
                errs.append('%s 的「%s」塊（%.2f km2）沒有任何筆' % (town, p['name'], p['area_km2']))
    return errs


def load_env():
    import city as C
    gp = os.path.join(C.GEO, 'groups.json')
    if not os.path.exists(gp):
        raise SystemExit('找不到 groups.json：%s（先執行 propose_groups.py）' % gp)
    with open(gp, encoding='utf-8') as f:
        g = json.load(f)
    research = C.CFG.get('research') if isinstance(C.CFG.get('research'), dict) else None
    osm_coords = {}
    cp = os.path.join(C.POI, 'candidates.json')
    if research is not None and os.path.exists(cp):
        with open(cp, encoding='utf-8') as f:
            for c in json.load(f):
                if isinstance(c, dict) and c.get('osm') and 'lat' in c and 'lng' in c:
                    osm_coords[c['osm']] = (c['lat'], c['lng'])
    return {
        'strict': research is not None,
        'limits': (research or {}).get('limits'),
        'landmarks_on': bool(C.CFG.get('features', {}).get('landmarks')),
        'landmark_keys': (research or {}).get('landmark_keys') or [],
        'osm_coords': osm_coords,
        'coord_exempt': (research or {}).get('legacy_coord_exempt') or [],
        'districts': C.CFG['admin']['districts'],
        'pieces': g['pieces'],
        'aliases': C.CFG.get('layout', {}).get('piece_aliases', {}),
        'address_prefix': C.CFG.get('address_prefix', ''),
        'bounds': C.CFG.get('bounds'),
    }


def main(argv):
    draft = '--draft' in argv
    args = [a for a in argv[1:] if a != '--draft']
    if len(args) != 1:
        print('用法：check_research.py [--draft] <研究檔.json>')
        return 2
    try:
        with open(args[0], encoding='utf-8') as f:
            recs = json.load(f)
    except (OSError, ValueError) as e:
        print('無法讀取研究檔：%s' % e)
        return 1
    if draft:
        print('草稿模式：略過數量與分布檢查')
    errs = check(recs, load_env(), draft=draft)
    for e in errs:
        print(e)
    if errs:
        print('違規 %d 項' % len(errs))
        return 1
    print('OK %d 筆' % len(recs))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
