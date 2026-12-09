# -*- coding: utf-8 -*-
"""以 shapely 檢查 data/poi/poi-scene.json（可用環境變數 KH_POI_SCENE 指定其他輸入，預設不變）。規格：docs/PLACEMENT-SPEC.md 第四節。
真實位置（raw）一律由 seed.json 與 overrides.json 重新換算，不信任 poi-scene.json 裡的 rx、rz；街廓與路段鏈與放置共用 blocks.py。

  C1   A 類店家顯示位置到地址路名道路的距離 <= 路寬一半 + 模型半徑 + 0.3
  C1b  A 類店家顯示位置最近的畫出道路就是自己的地址路名（路口 0.5 範圍內例外）
  C2   每條路鏈、每一側，顯示沿路順序與真實投影順序一致（真實相差 5 公尺內視為同序）
  C3   每筆（含地標）顯示位置與真實位置位於同一個街廓區塊
  C4   真實距離 400 公尺內的配對（含地標，地標以佔地圓心為參考點；不含同群組），真實向量與顯示向量夾角 < 90 度
  C4x  同一座浮島、不同區的配對，同 C4 的距離與夾角規則（各區 xform 相同，真實向量可直接比；詳見下方 C4x 區塊說明與 PLACEMENT-SPEC）
  C5   同一條小街（B 類同路名）的順序不反序
  C6   既有檢查：在所屬島多邊形與頂面內、模型互不重疊（同群組成員除外）、地標淨空與地標互不重疊、非圖釘模型的軌道淨空
另輸出統計（不設門檻）：顯示位移分布、模型級別、群組。任一項不合格 exit 1。
用法：.venv/Scripts/python -X utf8 tools/poi/check_poi.py
"""
import json
import math
import os
import sys

from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.dirname(__file__))
from place_poi import islands_from_scene, apply_xform, to_world, pick_piece, ARCHIPELAGO, LANDMARK_FOOTPRINT as LANDMARK_FP, SHORE_LMS, SHORE_HUG  # noqa: E402
import blocks as BL  # noqa: E402
import layout as LY  # noqa: E402
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import rail_geom as rg  # noqa: E402
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）

TOL = 0.01          # 長度比較的容許誤差（寫檔取整 0.001）
ORDER_TOL = 0.002   # 沿路順序比較的容許誤差


def load(*p):
    with open(os.path.join(C.DATA, *p), encoding='utf-8') as f:
        return json.load(f)


def resolve_district(s, lat, lng, scene, isl):
    """seed 的 district 直接是島名（區）時原樣使用（非群島模式城市）；群島模式下 district 是鄉名，與 place_poi 相同，
    依真實座標落在鄉內哪一塊決定區（pick_piece），回傳 district 改為塊名的 seed 副本（之後所有檢查以塊名當區名，與放置一致）"""
    if s['district'] in isl or not ARCHIPELAGO:
        return s
    piece = pick_piece(s['district'], lat, lng, scene, isl)
    return dict(s, district=piece) if piece else s


def main():
    scene = load('geo', 'scene.json')
    roads = load('geo', 'scene-roads.json')['roads']
    seed = {s['id']: s for s in load('poi', 'seed.json')}
    ovp = os.path.join(C.POI, 'overrides.json')
    overrides = json.load(open(ovp, encoding='utf-8')) if os.path.exists(ovp) else {}
    path = os.environ.get('KH_POI_SCENE') or os.path.join(C.POI, 'poi-scene.json')
    ps = json.load(open(path, encoding='utf-8'))
    pois = ps['pois']
    isl = islands_from_scene(scene)
    by_id = {v['id']: v for v in isl.values()}
    ctxs = BL.build_islands(scene, roads, {iid: by_id[iid] for iid in sorted({p['island_id'] for p in pois})})
    for c in ctxs.values():
        c.chains_ready()

    # 真實位置：由 seed 與 overrides 重新換算
    raw = {}
    for p in pois:
        s = seed[p['id']]
        o = overrides.get(p['id'])
        lat, lng = (o['lat'], o['lng']) if o else (s['lat'], s['lng'])
        s = resolve_district(s, lat, lng, scene, isl)
        seed[p['id']] = s
        raw[p['id']] = apply_xform(isl[s['district']]['xform'], *to_world(lat, lng))
    for p in pois:
        p['_raw'] = raw[p['id']]
        p['_S'] = p['footprint'] if p['featured'] else LY.poi_size(p)

    fails = []

    def report(code, label, n, bad, show=None):
        print('%-4s %-52s checked %4d, violations %d %s' % (code, label, n, len(bad), (show or bad)[:30] if bad else 'OK'))
        if bad:
            fails.append(code)

    print('placed %d, unplaced %d, snapped %d' % (len(pois), len(ps['unplaced']), sum(p['snapped'] for p in pois)))
    # A 類：所有（含地標、含放置時曾放不進的）地址路名在同一座島有畫出道路、真實座標離該路 A_REACH 以內的店家，由 seed 地址重新判定
    a_items = []
    for p in pois:
        ctx = ctxs[p['island_id']]
        s = seed[p['id']]
        r = ctx.address_road(s['address'], s['district'], p['_raw'][0], p['_raw'][1], LY.A_REACH)
        if r:
            p['_ch'], p['_okn'] = r[0], r[1]
            a_items.append(p)
    a_ids = {p['id'] for p in a_items}
    b_items = [p for p in pois if not p['featured'] and p['id'] not in a_ids]
    print('A class %d (landmarks %d), B class %d; A on adjacent block (alt) %d, A flagged flip by place_poi %d'
          % (len(a_items), sum(1 for p in a_items if p['featured']), len(b_items), sum(1 for p in a_items if p.get('alt')), sum(1 for p in a_items if p.get('flip'))))

    # D3：真實座標落在路面上（離道路中心線不超過 路寬一半 + ON_ROAD_SLACK）的店沒有真實側別；其餘一律檢查側別，沒有 flip 豁免
    for p in a_items:
        p['_d'] = min(c.line.distance(Point(*p['_raw'])) for c in ctxs[p['island_id']].chains[p['_ch'].name])
        p['_onroad'] = (not p['featured']) and p['_d'] <= p['_ch'].hw + LY.ON_ROAD_SLACK
    onroad = []        # 真實座標在路面上、且顯示在計算出的側別（雜訊）的另一側者：C2b 不套用，逐家列出
    for p in a_items:
        if p['_onroad']:
            sd = p['_ch'].sides([p['wx']], [p['wz']])[0]
            if sd != p['_ch'].project(*p['_raw'])[2]:
                onroad.append((p['id'], p['name'], p['_ch'].name, 'real d=%.3f m=%.0f, road half width %.2f' % (p['_d'], p['_d'] * 100, p['_ch'].hw), 'shown side %d' % sd))
    print('     real position on the road surface and shown on the other computed side (no real side, C2b not applied): %d %s' % (len(onroad), onroad))
    flips = [(p['id'], p['name'], p['_ch'].name) for p in a_items if p.get('flip')]
    if flips:
        print('     place_poi flagged flip (C2b has no exemption for them): %s' % flips)

    # ── C1、C1b ──
    bad1, bad1b = [], []
    for p in a_items:
        ctx = ctxs[p['island_id']]
        ch = p['_ch']
        pt = Point(p['wx'], p['wz'])
        d = min(c.line.distance(pt) for c in ctx.chains[ch.name])
        lim = ch.hw + p['_S'] / 2 + LY.C1_SLACK
        if d > lim + 1e-6:
            bad1.append((p['id'], p['name'], ch.name, round(d, 3), round(lim, 3)))
        nm = ctx.nearest_road_name(p['wx'], p['wz'])
        if nm not in p['_okn'] and not ctx.near_junction_any(p['_okn'], [p['wx']], [p['wz']])[0]:
            bad1b.append((p['id'], p['name'], ch.name, 'nearest=%s' % nm))
    report('C1', 'A: distance to own road <= half width + radius + 0.3', len(a_items), bad1)
    report('C1b', 'A: nearest drawn road is own road (junction 0.5 exempt)', len(a_items), bad1b)

    # ── C2、C2b ──
    groups = {}
    bad2b = []
    for p in a_items:
        ch = p['_ch']
        t, d, side = ch.project(*p['_raw'])
        td = ch.line.project(Point(p['wx'], p['wz']))
        sd = ch.sides([p['wx']], [p['wz']])[0]
        if p['_onroad'] and sd != side:
            side = sd              # 沒有真實側別：沿路順序依顯示側別分組
        elif sd != side:
            bad2b.append((p['id'], p['name'], ch.name))
        groups.setdefault((p['island_id'], ch.name, ch.id, side), []).append((t, td, p))
    n2, bad2 = 0, []
    for k, v in sorted(groups.items()):
        for i in range(len(v)):
            for j in range(i + 1, len(v)):
                (ta, da, pa), (tb, db, pb) = v[i], v[j]
                if abs(ta - tb) <= LY.TIE:
                    continue
                n2 += 1
                if (ta < tb and da > db + ORDER_TOL) or (tb < ta and db > da + ORDER_TOL):
                    bad2.append((k[1], k[3], pa['name'], pb['name']))
    report('C2', 'A: order along each road side (pairs)', n2, bad2)
    report('C2b', 'A: display on the same side as real position (no exemption; on-road excluded)', len(a_items) - len(onroad), bad2b)

    # ── C3 ──（放不進原街廓、改放在自己那條路旁相鄰街廓的 A 類店家（alt）：顯示街廓必須緊貼自己的道路）
    bad3 = []
    for p in pois:
        ctx = ctxs[p['island_id']]
        br = ctx.block_of(*p['_raw'])
        bd = ctx.block_of(p['wx'], p['wz'])
        inside = ctx.blocks[bd].contains(Point(p['wx'], p['wz']))
        if br != bd or not inside:
            ok = False
            if p.get('alt') and p['id'] in a_ids and inside:
                ch = p['_ch']
                ok = ctx.blocks[bd].distance(ch.line) <= ch.hw + BL.ADJ_SLACK
            elif p.get('alt') and p['featured'] and p.get('landmark_key') in SHORE_LMS and inside:
                ok = True      # D1：沿岸地標進入沿岸相鄰街廓，由下面的 C1s（沿岸帶與順序）把關
            if not ok:
                bad3.append((p['id'], p['name'], br, bd))
    report('C3', 'display and real position in the same block', len(pois), bad3)

    # ── C1s（D1）：沿岸地標（駁二、大港橋、流行音樂中心）以港岸線（所屬區頂面外緣）為沿線：圓心離岸線 <= 半徑 + SHORE_HUG，沿岸順序與真實一致 ──
    sh = [p for p in pois if p['featured'] and p.get('landmark_key') in SHORE_LMS]
    bad1s = []
    if sh:
        import numpy as np
        from shapely.geometry import Point as _P
        for p in sh:
            lim = p['footprint'] / 2 + SHORE_HUG
            dd = by_id[p['island_id']]['face'].boundary.distance(_P(p['wx'], p['wz']))
            if dd > lim + TOL:
                bad1s.append((p['name'], 'shore distance %.2f > %.2f' % (dd, lim)))
        raws = np.array([p['_raw'] for p in sh])
        w, v = np.linalg.eigh(np.cov((raws - raws.mean(axis=0)).T))
        u = v[:, int(np.argmax(w))]
        real = sorted(range(len(sh)), key=lambda i: (raws[i] - raws.mean(axis=0)) @ u)
        disp = [(sh[i]['wx'] * u[0] + sh[i]['wz'] * u[1]) for i in real]
        if any(disp[k] >= disp[k + 1] - 1e-9 for k in range(len(disp) - 1)):
            bad1s.append(('order', [sh[i]['name'] for i in real], [round(x, 2) for x in disp]))
    report('C1s', 'D1 shoreline landmarks: within shore band, order along shore = real order', len(sh), bad1s)

    # ── C4 ──
    n4, n4m, bad4 = 0, 0, []
    for i, a in enumerate(pois):
        for b in pois[i + 1:]:
            if a['island_id'] != b['island_id']:
                continue
            if a.get('group') and a.get('group') == b.get('group'):
                continue
            rx, rz = b['_raw'][0] - a['_raw'][0], b['_raw'][1] - a['_raw'][1]
            rd = math.hypot(rx, rz)
            if not (LY.TIE < rd <= LY.NEAR_REAL):
                continue
            n4 += 1
            if a['featured'] or b['featured']:
                n4m += 1
            if rx * (b['wx'] - a['wx']) + rz * (b['wz'] - a['wz']) <= 0:
                bad4.append((a['name'], b['name'], round(rd * 100)))
    report('C4', 'pairs within 400 m (landmarks included, %d landmark pairs): angle < 90 deg' % n4m, n4, bad4)

    # ── C4x（跨區）──
    # 核心島是多個區合併成的一座浮島（scene.json islands[].districts），同浮島的不同區在畫面上相鄰，旅客看得到彼此的相對方向，所以 C4 也要涵蓋。
    # 比法：同一座浮島（poi 的 isl 相同）、所屬區不同的配對，真實座標用「各自所屬區的 xform」換算（raw 已換算）。
    # 同一座浮島各區的 xform 相同（islands_from_scene 以 isl 取同一份 xform：origin、scale、offset 全同），所以 raw 向量落在同一個座標系，
    # 方向可直接與顯示向量比；區域島（scale < 1 的縮放島）同理，真實距離 400 公尺的門檻沿用 C4 的世界單位（LY.NEAR_REAL，換算後座標）。
    xf_ids = {}
    for p in pois:
        xf_ids.setdefault(isl[seed[p['id']]['district']]['isl'], set()).add(json.dumps(isl[seed[p['id']]['district']]['xform'], sort_keys=True))
    # 群島模式：同鄉的各塊是各自縮放平移的獨立浮島（xform 不同），真實座標換算後不在同一座標系，跨塊向量無法比方向；
    # 只比 xform 完全相同的配對，xform 不同的配對略過（place_poi 的 C4x 總檢查在群島模式同樣只有 xform 相同者有意義），不算違規。
    xf_mixed = [] if ARCHIPELAGO else [k for k, v in xf_ids.items() if len(v) > 1]
    xf_of = {p['id']: json.dumps(isl[seed[p['id']]['district']]['xform'], sort_keys=True) for p in pois}
    n4x, n4xm, bad4x = 0, 0, []
    for i, a in enumerate(pois):
        for b in pois[i + 1:]:
            if a['isl'] != b['isl'] or a['district'] == b['district']:
                continue
            if ARCHIPELAGO and xf_of[a['id']] != xf_of[b['id']]:
                continue
            rx, rz = b['_raw'][0] - a['_raw'][0], b['_raw'][1] - a['_raw'][1]
            rd = math.hypot(rx, rz)
            if not (LY.TIE < rd <= LY.NEAR_REAL):
                continue
            n4x += 1
            if a['featured'] or b['featured']:
                n4xm += 1
            dx, dz = b['wx'] - a['wx'], b['wz'] - a['wz']
            if rx * dx + rz * dz <= 0:
                cs = max(-1.0, min(1.0, (rx * dx + rz * dz) / (rd * math.hypot(dx, dz) + 1e-9)))
                bad4x.append((a['name'], a['district'], b['name'], b['district'], round(rd * 100), round(math.degrees(math.acos(cs)))))
    if xf_mixed:
        bad4x.append(('xform differs inside one island', xf_mixed))
    report('C4x', 'cross-district pairs on the same island within 400 m (%d landmark pairs): angle < 90 deg' % n4xm, n4x, bad4x)

    # ── C5 ──
    streets = {}
    for p in b_items:
        if p.get('road'):
            streets.setdefault((p['island_id'], p['road']), []).append(p)
    n5, bad5 = 0, []
    for k, v in sorted(streets.items()):
        if len(v) < 2:
            continue
        c, ax = LY.street_axis([p['_raw'] for p in v])
        tr = [(p['_raw'][0] - c[0]) * ax[0] + (p['_raw'][1] - c[1]) * ax[1] for p in v]
        pd = [(p['wx'] - c[0]) * ax[0] + (p['wz'] - c[1]) * ax[1] for p in v]
        for i in range(len(v)):
            for j in range(i + 1, len(v)):
                if abs(tr[i] - tr[j]) <= LY.TIE:
                    continue
                n5 += 1
                if (tr[i] < tr[j] and pd[i] > pd[j] + ORDER_TOL) or (tr[j] < tr[i] and pd[j] > pd[i] + ORDER_TOL):
                    bad5.append((k[1], v[i]['name'], v[j]['name']))
    report('C5', 'B: order along each small street (pairs)', n5, bad5)

    # ── C6 既有檢查 ──
    geom = {}
    for d in scene['districts']:
        g = unary_union([Polygon(r[0], r[1:]).buffer(0) for r in d['polys']])
        geom['core/' + d['name']] = (g, g.buffer(-0.16))
    for s in scene['satellites']:
        g = Polygon(s['rings'][0], s['rings'][1:]).buffer(0)
        geom['sat/' + s['name']] = (g, g.buffer(-0.3))
    out_isl = [p['id'] for p in pois if not geom[p['island_id']][0].contains(Point(p['wx'], p['wz']))]
    out_face = [p['id'] for p in pois if not geom[p['island_id']][1].contains(Point(p['wx'], p['wz']))]
    report('C6a', 'inside own island polygon', len(pois), out_isl)
    report('C6b', 'inside own island top face', len(pois), out_face)
    free = [p for p in pois if not p['featured']]
    marks = [p for p in pois if p['featured']]
    close = []
    for i, a in enumerate(free):
        for b in free[i + 1:]:
            if a['island_id'] != b['island_id'] or (a.get('group') and a.get('group') == b.get('group')):
                continue
            d = math.hypot(a['wx'] - b['wx'], a['wz'] - b['wz'])
            if d < LY.need(a['_S'], b['_S']) - TOL:
                close.append((a['id'], b['id'], round(d, 3)))
    report('C6c', 'general models not overlapping (gap = (S1+S2)/2 + 0.1)', len(free), close)
    clash = [(p['id'], m['id']) for p in free for m in marks if p['island_id'] == m['island_id']
             and math.hypot(p['wx'] - m['wx'], p['wz'] - m['wz']) < m['footprint'] / 2 + p['_S'] / 2 + LY.PAD - TOL]
    report('C6d', 'general points outside landmark footprint clearance', len(free), clash)
    lap = [(a['id'], b['id']) for i, a in enumerate(marks) for b in marks[i + 1:]
           if a['island_id'] == b['island_id'] and math.hypot(a['wx'] - b['wx'], a['wz'] - b['wz']) < (a['footprint'] + b['footprint']) / 2]
    report('C6e', 'landmark footprints not overlapping', len(marks), lap)
    curve = unary_union([ln for _, _, ln in rg.rail_lines(scene)])
    nonpin = [p for p in free if not p.get('pin')]
    rail_bad = [(p['id'], round(curve.distance(Point(p['wx'], p['wz'])) - p['_S'] / 2, 3)) for p in nonpin
                if curve.distance(Point(p['wx'], p['wz'])) - p['_S'] / 2 < LY.RAIL_POI_CLEAR - TOL]
    report('C6f', 'non-pin models: rail clearance >= %.2f' % LY.RAIL_POI_CLEAR, len(nonpin), rail_bad)
    low = sorted((round(curve.distance(Point(m['wx'], m['wz'])) - m['footprint'] / 2, 2), m['landmark_key']) for m in marks
                 if curve.distance(Point(m['wx'], m['wz'])) - m['footprint'] / 2 < LY.RAIL_POI_CLEAR)
    print('     landmarks with rail clearance < %.2f (station exempt or best effort): %s' % (LY.RAIL_POI_CLEAR, low or 'none'))

    # ── 統計（不設門檻）──
    bins = [(0, 50), (50, 150), (150, 300), (300, 600), (600, 1e9)]
    mv = [math.hypot(p['wx'] - p['_raw'][0], p['wz'] - p['_raw'][1]) * 100 for p in pois]
    print('displacement m: ' + ', '.join('%s %d' % ('<50' if lo == 0 else ('>=600' if hi > 1e8 else '%d-%d' % (lo, hi)), sum(1 for m in mv if lo <= m < hi)) for lo, hi in bins)
          + '; max %.0f' % max(mv))
    tiers = {}
    for p in free:
        k = 'pin' if p.get('pin') else ('full' if p['scale'] >= 1.0 else 'small %.2f' % p['scale'])
        tiers[k] = tiers.get(k, 0) + 1
    print('general model tiers: %s; groups %d (members %d)' % (', '.join('%s %d' % kv for kv in sorted(tiers.items())), len(ps.get('groups', [])), sum(len(g['members']) for g in ps.get('groups', []))))
    print('landmark footprints: ' + (', '.join('%s %.2f' % (m['landmark_key'], m['footprint']) for m in marks if m['footprint'] < LANDMARK_FP.get(m['landmark_key'], 0) - 1e-6) or 'all original'))

    pag = next((p for p in pois if p['id'] == 'kh-0102'), None)
    lakes = [Polygon(w['rings'][0], w['rings'][1:]).buffer(0) for w in scene['water'] if w['name'] == '蓮池潭']
    if lakes and pag:
        lake = unary_union(lakes)
        c = lake.centroid
        pt = Point(pag['wx'], pag['wz'])
        print('龍虎塔 final (%.2f, %.2f): distance to lake %.2f, %s of lake centroid by %.2f' % (pt.x, pt.y, pt.distance(lake), 'west' if pt.x < c.x else 'east', abs(pt.x - c.x)))
    print('ALL OK' if not fails else 'SOME CHECKS FAILED: %s' % ', '.join(fails))
    return 0 if not fails else 1


if __name__ == '__main__':
    sys.exit(main())
