# -*- coding: utf-8 -*-
"""自動分島（第 5 階段計畫 2.7 節）：由行政區與陸地塊提出 groups.json。

用法：
    CITY_DIR=cities/<id> .venv/Scripts/python -X utf8 tools/geo/propose_groups.py [--force]

讀 C.GEO/districts.geojson、C.GEO/land-core.geojson、C.RAW/islands.json（群島模式），寫 C.GEO/groups.json。
  - layout.mode == "handmade"：一律 exit 1（手工分島的城市不跑）。
  - groups.json 已存在且未帶 --force：exit 1（保護站長的手工微調）。
  - layout.mode == "merge"：行政區相鄰合併成 4 至 12 座島（n <= 12 時一區一島）。
  - layout.mode == "archipelago"：一鄉一島，鄉內每塊真實島嶼（面積 >= layout.min_piece_km2）為一區。
座標單位為局部公尺（city.py 的 xy），面積換算 km2 時除以 1e6。純函式（propose_merge、propose_archipelago）不讀寫檔，供測試使用。
英文名：群島模式的塊英文名只取 layout.piece_en（不採 OSM name:en，OSM 有誤標）；未列者為「<鄉英文名> <面積排名>」。
"""
import json
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from shapely.geometry import Point, Polygon, box, shape  # noqa: E402

MERGE_MAX_ISLANDS = 12
MERGE_MIN_ISLANDS = 4
ADJ_BUFFER_M = 50.0


def km2(geom):
    return geom.area / 1e6


def strip_suffix(name, suffix):
    return name[:-len(suffix)] if suffix and name.endswith(suffix) and len(name) > len(suffix) else name


# ------------------------------------------------------------------ 合併模式
def merge_target(n):
    """目標島數：n <= 12 不合併，否則 min(12, max(4, ceil(n / 3)))。"""
    if n <= MERGE_MAX_ISLANDS:
        return n
    return min(MERGE_MAX_ISLANDS, max(MERGE_MIN_ISLANDS, math.ceil(n / 3)))


def adjacency(geoms):
    """兩區界外擴 50 公尺後相交即相鄰。回傳 list[set[int]]。"""
    buf = [g.buffer(ADJ_BUFFER_M / 2.0) for g in geoms]  # 各擴 25 公尺，兩者相交等價於相距 <= 50 公尺
    adj = [set() for _ in geoms]
    for i in range(len(geoms)):
        for j in range(i + 1, len(geoms)):
            if buf[i].intersects(buf[j]):
                adj[i].add(j)
                adj[j].add(i)
    return adj


def propose_merge(districts, suffix='', suffix_en=''):
    """districts: [{name, en, geom, area_km2}]。回傳 {"mode": "merge", "groups": [...], "exited": []}。"""
    n = len(districts)
    adj = adjacency([d['geom'] for d in districts])
    # 組 = {members: [區索引], area}
    groups = [{'m': [i], 'area': districts[i]['area_km2']} for i in range(n)]
    alive = set(range(n))
    owner = {i: i for i in range(n)}  # 區 -> 組 id

    def gname(g):
        return min(districts[i]['name'] for i in g['m'])

    k = merge_target(n)
    while len(alive) > k:
        order = sorted(alive, key=lambda gid: (groups[gid]['area'], gname(groups[gid])))
        merged = False
        for gid in order:
            nbrs = {owner[j] for i in groups[gid]['m'] for j in adj[i]} - {gid}
            if not nbrs:
                continue
            tgt = min(nbrs, key=lambda x: (groups[x]['area'], gname(groups[x])))
            groups[tgt]['m'].extend(groups[gid]['m'])
            groups[tgt]['area'] += groups[gid]['area']
            for i in groups[gid]['m']:
                owner[i] = tgt
            alive.discard(gid)
            merged = True
            break
        if not merged:  # 剩下的組都沒有鄰居，不再併
            break
    out = []
    for gid in alive:
        mem = sorted(groups[gid]['m'], key=lambda i: (-districts[i]['area_km2'], districts[i]['name']))
        big = districts[mem[0]]
        en = strip_suffix(big.get('en') or big['name'], suffix_en).strip() + ' Isle'
        out.append({
            'name': strip_suffix(big['name'], suffix) + '島',
            'en': en,
            'members': [districts[i]['name'] for i in mem],
            '_area': groups[gid]['area'],
        })
    out.sort(key=lambda g: (-g['_area'], g['name']))
    for g in out:
        del g['_area']
    return {'mode': 'merge', 'groups': out, 'exited': []}


# ------------------------------------------------------------------ 群島模式
def explode(geom):
    """多邊形、多重多邊形、集合 -> 多邊形清單（連通塊）。"""
    if geom.is_empty:
        return []
    if geom.geom_type == 'Polygon':
        return [geom]
    if hasattr(geom, 'geoms'):
        out = []
        for g in geom.geoms:
            out.extend(explode(g))
        return out
    return []


def pieces_of(townships, land, min_km2):
    """每個鄉：陸地塊 ∩ 鄉界，取連通塊，面積 < min_km2 捨棄。回傳 {鄉名: [{geom, area_km2}]}（面積大到小）。"""
    res = {}
    for t in townships:
        ps = []
        for lp in land:
            if not lp.intersects(t['geom']):
                continue
            for part in explode(lp.intersection(t['geom'])):
                a = km2(part)
                if a >= min_km2:
                    ps.append({'geom': part, 'area_km2': a})
        ps.sort(key=lambda p: (-p['area_km2'], p['geom'].representative_point().x))
        res[t['name']] = ps
    return res


def name_piece(piece, islands):
    """依 islands（[{osm, name, geom}]）為塊取名。回傳 (名稱或 None, osm 或 None)。

    候選：與塊的重疊面積大於 0，或點要素落在塊內。取重疊面積最大者，同則 OSM id（數字）最小。
    關係（relation）在 islands.json 只有外框，geom 為外框矩形，與塊的重疊面積因此是上界；
    實測各塊的最大重疊要素與島名一致（附錄 A.16）。
    """
    g = piece['geom']
    best = None
    for e in islands:
        eg = e['geom']
        if eg is None or not e.get('name'):
            continue
        if eg.geom_type == 'Point':
            if not g.contains(eg):
                continue
            ov = 0.0
        else:
            ov = eg.intersection(g).area
            if ov <= 0:
                continue
        key = (-ov, e['id'])
        if best is None or key < best[0]:
            best = (key, e)
    if best is None:
        return None, None
    return best[1]['name'], best[1]['osm']


def simple_island_name(name):
    """「東莒島」-> 「東莒」（去掉尾端「島」，剩餘至少 2 字時）。"""
    return name[:-1] if name.endswith('島') and len(name) - 1 >= 2 else name


def township_en(en, suffix_en=''):
    base = re.sub(r'\s+(Township|Town|District)$', '', en or '').strip()
    return base + (suffix_en if suffix_en.startswith(' ') else ' ' + (suffix_en or 'Township'))


def propose_archipelago(townships, land, islands, anchor, min_km2, piece_en=None, to_lnglat=None):
    """townships: [{name, en, geom}]；land: [Polygon]；islands: [{id, osm, name, geom}]。

    to_lnglat(x, z) -> (lng, lat)；未給時 seed 直接用局部座標。回傳計畫 2.7 節的輸出 dict。
    """
    piece_en = piece_en or {}
    per = pieces_of(townships, land, min_km2)
    tmap = {t['name']: t for t in townships}
    # 鄉序：錨點第一，其餘依主塊重心到錨點主塊重心的距離由近到遠（同距離依鄉名）
    live = [t['name'] for t in townships if per[t['name']]]
    skipped = [t['name'] for t in townships if not per[t['name']]]
    main_c = {n: per[n][0]['geom'].centroid for n in live}
    if anchor in main_c:
        a = main_c[anchor]
        order = [anchor] + sorted((n for n in live if n != anchor),
                                  key=lambda n: (math.hypot(main_c[n].x - a.x, main_c[n].y - a.y), n))
    else:
        order = sorted(live)
    groups, pieces, used = [], [], {}
    for tn in order:
        t = tmap[tn]
        tshort = strip_suffix(tn, '鄉')
        mem = []
        for rank, p in enumerate(per[tn], 1):
            raw, osm = name_piece(p, islands)
            name = simple_island_name(raw) if raw else '%s-%d' % (tshort, rank)
            cnt = used.get(name, 0) + 1  # 同名：第二塊起加 -2、-3
            used[name] = cnt
            final = name if cnt == 1 else '%s-%d' % (name, cnt)
            base_en = piece_en.get(name)
            if base_en:
                en = base_en if cnt == 1 else '%s %d' % (base_en, cnt)
            else:
                en = '%s %d' % (re.sub(r'\s+(Township|Town|District)$', '', t.get('en') or tn), rank)
            name = final
            rp = p['geom'].representative_point()
            if to_lnglat:
                lng, lat = to_lnglat(rp.x, rp.y)
            else:
                lng, lat = rp.x, rp.y
            mem.append(name)
            pieces.append({
                'name': name, 'en': en, 'township': tn,
                'seed': [round(lng, 5), round(lat, 5)],
                'area_km2': round(p['area_km2'], 2), 'osm': osm,
            })
        groups.append({'name': tn, 'en': township_en(t.get('en')), 'members': mem})
    out = {
        'mode': 'archipelago',
        'note': 'propose_groups.py 自動產生；可手改 groups[].members 與 pieces[].name',
        'groups': groups,
        'pieces': pieces,
        'exited': [],
    }
    if skipped:
        out['skipped_townships'] = skipped
    return out


# ------------------------------------------------------------------ 讀檔與主程式
def load_islands(path, xy):
    """islands.json（Overpass out geom）-> [{id, osm, name, geom}]；關係只有外框，geom 為外框矩形。"""
    with open(path, encoding='utf-8') as f:
        els = json.load(f)['elements']
    res = []
    for e in els:
        name = (e.get('tags') or {}).get('name')
        if not name:
            continue
        geom = None
        if e['type'] == 'node':
            x, z = xy(e['lat'], e['lon'])
            geom = Point(x, z)
        elif e.get('geometry'):
            pts = [xy(p['lat'], p['lon']) for p in e['geometry']]
            if len(pts) >= 4:
                geom = Polygon(pts)
                if not geom.is_valid:
                    geom = geom.buffer(0)
                if geom.is_empty or geom.area <= 0:
                    geom = None
        elif e.get('bounds'):
            b = e['bounds']
            x0, z0 = xy(b['minlat'], b['minlon'])
            x1, z1 = xy(b['maxlat'], b['maxlon'])
            geom = box(min(x0, x1), min(z0, z1), max(x0, x1), max(z0, z1))
        res.append({'id': e['id'], 'osm': e['type'][0] + str(e['id']), 'name': name, 'geom': geom})
    return res


def read_fc(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)['features']


def main(argv):
    import city as C
    force = '--force' in argv
    lay = C.CFG.get('layout', {})
    mode = lay.get('mode')
    out_path = os.path.join(C.GEO, 'groups.json')
    if mode not in ('merge', 'archipelago'):
        print('layout.mode 為 %r，不適用自動分島（handmade 城市請手工維護 groups.json）' % mode, file=sys.stderr)
        return 1
    if os.path.exists(out_path) and not force:
        print('groups.json 已存在，含手工調整時請勿覆寫；要重產請加 --force', file=sys.stderr)
        return 1
    adm = C.CFG.get('admin', {})
    feats = read_fc(os.path.join(C.GEO, 'districts.geojson'))
    dists = []
    for f in feats:
        pr = f['properties']
        g = shape(f['geometry'])
        dists.append({'name': pr['name'], 'en': pr.get('name:en', ''), 'geom': g,
                      'area_km2': pr.get('area_km2') if pr.get('area_km2') is not None else km2(g)})
    dists.sort(key=lambda d: d['name'])  # 輸入順序固定，結果不依賴檔案順序
    if mode == 'merge':
        res = propose_merge(dists, adm.get('district_suffix', ''), adm.get('district_suffix_en', ''))
    else:
        land = [shape(f['geometry']) for f in read_fc(os.path.join(C.GEO, 'land-core.geojson'))]
        islands = load_islands(os.path.join(C.RAW, 'islands.json'), C.xy)

        def to_lnglat(x, z):
            return x / (C.COS0 * 111320.0) + C.LNG0, C.LAT0 - z / 110574.0

        res = propose_archipelago(dists, land, islands, lay.get('anchor'), float(lay.get('min_piece_km2', 0.3)),
                                  lay.get('piece_en') or {}, to_lnglat)
    os.makedirs(C.GEO, exist_ok=True)
    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(res, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('groups.json：%d 組、%d 區 -> %s' % (len(res['groups']), sum(len(g['members']) for g in res['groups']), out_path))
    if res.get('skipped_townships'):
        print('警告：下列鄉沒有達門檻的陸地塊，未列入：%s' % '、'.join(res['skipped_townships']), file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
