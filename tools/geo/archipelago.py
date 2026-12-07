# -*- coding: utf-8 -*-
"""一鄉多島與海面壓縮（第 5 階段計畫 2.8 節）。純函式模組：不讀寫檔、不依賴 build_scene.py，座標單位由呼叫端決定（build_scene 傳世界單位，1 = 100 公尺）。

    pieces_from_groups(land, townships, groups, seed_xy=None)
        依 groups.json 的 pieces[].seed 把每塊真實島嶼對回陸地塊，回傳 [{name, en, township, poly}]（順序：groups 的鄉序，鄉內依 members 順序）。
    compress(pieces, anchor_name, sea_gap, min_ratio, step=0.5)
        回傳 {塊名: (dx, dz)}，每塊只平移，不縮放、不旋轉。

compress 演算法（固定、可重現）：
  （重心取 pieces[].center，未給時取 poly 的重心；poly 只用來量間距。）
  1. 錨點 = 錨點鄉的主塊（pieces 中第一個 township 等於 anchor_name 的塊；找不到時以塊名比對），平移量 (0, 0)。
  2. 其餘塊依真實重心到錨點重心的距離 d 由近到遠處理（同距離依名稱）。方向 u = (重心 - 錨點重心) / d。
  3. 第 i 塊自 t = min_ratio * d 起以 step 遞增，取第一個「平移到 錨點重心 + t * u 後，與所有已放置塊的最近距離 >= sea_gap」的 t；
     t 達到 d 仍不符時取 t = d（保持真實位置，例如真實海峽本來就窄於 sea_gap）。
  4. 平移量 = (t - d) * u。
結果：每塊相對錨點重心的方位角與真實相同；任兩塊間距 >= sea_gap（或維持真實位置）；任一塊到錨點的距離不小於真實距離的 min_ratio 倍。
"""
import math

from shapely import affinity
from shapely.geometry import Point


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


def pieces_from_groups(land, townships, groups, seed_xy=None):
    """land: [Polygon]；townships: [{name, geom}]；groups: groups.json（archipelago，含 groups[].members 與 pieces[]）。

    seed_xy(lng, lat) -> (x, z)：把 seed 換成與 land 相同的座標；未給時 seed 視為已是該座標。
    每塊 = 該鄉鄉界 ∩ 陸地的連通塊中，包含 seed 的那一塊；seed 不在任何塊內時取離 seed 最近的塊。
    """
    tmap = {t['name']: t['geom'] for t in townships}
    pmap = {p['name']: p for p in groups['pieces']}
    parts_by_township = {}
    out = []
    for g in groups['groups']:
        for mname in g['members']:
            p = pmap[mname]
            tn = p['township']
            if tn not in parts_by_township:
                parts = []
                tg = tmap[tn]
                for lp in land:
                    if lp.intersects(tg):
                        parts.extend(explode(lp.intersection(tg)))
                parts_by_township[tn] = parts
            parts = parts_by_township[tn]
            if not parts:
                raise ValueError('%s 沒有陸地塊' % tn)
            sx, sz = seed_xy(*p['seed']) if seed_xy else p['seed']
            pt = Point(sx, sz)
            hit = [q for q in parts if q.contains(pt)]
            poly = hit[0] if hit else min(parts, key=lambda q: q.distance(pt))
            out.append({'name': p['name'], 'en': p.get('en', ''), 'township': tn, 'poly': poly})
    return out


def center_of(p):
    """塊的真實重心：p['center']（呼叫端傳入真實島嶼的重心）優先，未給時取 poly 的重心。
    build_scene 的 poly 是內縮圓化後的島形（用來量間距），重心卻要取真實島嶼的，方位角與距離比例才與真實一致。"""
    if p.get('center') is not None:
        return tuple(p['center'])
    c = p['poly'].centroid
    return c.x, c.y


def compress(pieces, anchor_name, sea_gap, min_ratio, step=0.5):
    """pieces: [{name, township, poly, center?}]（poly 為 shapely Polygon 或 MultiPolygon，用來量間距；center 為真實重心，可省略）。回傳 {name: (dx, dz)}。"""
    anchor = next((p for p in pieces if p.get('township') == anchor_name), None)
    if anchor is None:
        anchor = next((p for p in pieces if p['name'] == anchor_name), None)
    if anchor is None:
        raise ValueError('找不到錨點：%s' % anchor_name)
    ca = center_of(anchor)
    res = {anchor['name']: (0.0, 0.0)}
    placed = [anchor['poly']]
    rest = []
    for p in pieces:
        if p is anchor:
            continue
        c = center_of(p)
        rest.append((math.hypot(c[0] - ca[0], c[1] - ca[1]), p['name'], p, c))
    rest.sort(key=lambda r: (r[0], r[1]))
    for d, _name, p, c in rest:
        if d <= 0:
            res[p['name']] = (0.0, 0.0)
            placed.append(p['poly'])
            continue
        ux, uz = (c[0] - ca[0]) / d, (c[1] - ca[1]) / d
        t0 = min_ratio * d
        k = 0
        chosen = d
        while True:
            t = t0 + k * step
            if t >= d:
                break
            moved = affinity.translate(p['poly'], ca[0] + t * ux - c[0], ca[1] + t * uz - c[1])
            if all(moved.distance(q) >= sea_gap for q in placed):
                chosen = t
                break
            k += 1
        dx, dz = (chosen - d) * ux, (chosen - d) * uz
        res[p['name']] = (dx, dz)
        placed.append(affinity.translate(p['poly'], dx, dz))
    return res
