# -*- coding: utf-8 -*-
"""研究檔檢查：欄位、型別、列舉值、數量與分布、個資、來源網址。
用法：CITY_DIR=cities/matsu python -X utf8 tools/poi/check_research.py [--draft] <研究檔.json>
違規逐行印出並 exit 1；全部通過 exit 0。
--draft：草稿模式（新城市先以少量景點看到地圖用）。保留逐筆檢查（欄位、型別、個資、摘要長度、來源網址），
略過數量與分布檢查（總數、景點與美食最低筆數、每鄉最低筆數、各塊覆蓋），並印出「草稿模式：略過數量與分布檢查」。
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

SPOT_CATS = {'landmark', 'museum', 'art', 'park', 'temple', 'historic', 'beach', 'viewpoint',
             'market', 'nightmarket', 'shopping', 'nature'}
FOOD_CATS = {'breakfast', 'snack', 'noodle', 'rice', 'seafood', 'hotpot', 'dessert', 'ice',
             'cafe', 'drink', 'bakery', 'restaurant'}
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


def check(records, env, draft=False):
    """env: districts、pieces(list of {name, township, area_km2})、aliases、address_prefix、bounds。回傳錯誤字串清單。
    draft 為 True 時略過數量與分布檢查（總數、景點與美食最低筆數、每鄉最低筆數、各塊覆蓋）。"""
    errs = []
    if not isinstance(records, list):
        return ['研究檔最外層必須是陣列']
    districts = env['districts']
    pieces = [p['name'] for p in env['pieces']]
    aliases = env.get('aliases', {})
    n = len(records)
    if not draft and not (MIN_TOTAL <= n <= MAX_TOTAL):
        errs.append('總數 %d 不在 %d 至 %d' % (n, MIN_TOTAL, MAX_TOTAL))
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
            if cat not in (SPOT_CATS if kind == 'spot' else FOOD_CATS):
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
        if r.get('featured') is True:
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
        for k, v in _strings(r):
            for label, rx in PII:
                m = rx.search(v)
                if m:
                    errs.append('%s：%s 疑含%s「%s」' % (tag, k, label, m.group(0)))
    if draft:
        return errs
    if kinds['spot'] < MIN_SPOT:
        errs.append('景點（spot）%d 筆，至少 %d' % (kinds['spot'], MIN_SPOT))
    if kinds['food'] < MIN_FOOD:
        errs.append('美食（food）%d 筆，至少 %d' % (kinds['food'], MIN_FOOD))
    for d, c in per_dist.items():
        if c < MIN_PER_DISTRICT:
            errs.append('%s 只有 %d 筆，至少 %d' % (d, c, MIN_PER_DISTRICT))
    by_town = {}
    for p in env['pieces']:
        by_town.setdefault(p.get('township'), []).append(p)
    for town, ps in by_town.items():
        if len(ps) < 2:
            continue
        for p in ps:
            if p.get('area_km2', 0) >= COVER_MIN_AREA_KM2 and per_piece[p['name']] < 1:
                errs.append('%s 的「%s」塊（%.2f km2）沒有任何筆' % (town, p['name'], p['area_km2']))
    return errs


def load_env():
    import city as C
    gp = os.path.join(C.GEO, 'groups.json')
    if not os.path.exists(gp):
        raise SystemExit('找不到 groups.json：%s（先執行 propose_groups.py）' % gp)
    with open(gp, encoding='utf-8') as f:
        g = json.load(f)
    return {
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
