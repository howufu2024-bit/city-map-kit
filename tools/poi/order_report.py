# -*- coding: utf-8 -*-
"""列出指定道路上店家的「真實順序」與「畫面順序」並排對照（驗收用）。
順序軸：該路店家真實座標的主方向（東西向由西到東、南北向由北到南）；真實順序依真實座標、畫面順序依顯示座標在同一軸上的投影；真實座標相同或相差 5 公尺內的視為同序，不標 *。
2026-10-27：A 類（沿畫出的道路）改以路段鏈的沿路位置 t 排序、依顯示側別分組（同 check_poi 的 C2；真實座標離路很遠的店，直線軸投影會誤判反序）；B 類維持主方向投影。
用法：.venv/Scripts/python -X utf8 tools/poi/order_report.py 七賢一路 五福四路 六合二路 新樂街
環境變數 KH_POI_SCENE 可指定其他 poi-scene.json。
"""
import json
import os
import sys

import numpy as np
from shapely.geometry import Point

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.dirname(__file__))
import layout as LY  # noqa: E402
import blocks as BL  # noqa: E402


def chain_report(nm, pois, ctxs):
    """A 類：依路段鏈沿路位置 t（真實座標投影 vs 顯示座標投影）列出，依 (島, 路段鏈, 顯示側別) 分組。回傳是否有反序"""
    ok = True
    by = {}
    for p in pois:
        if not p['featured'] and p.get('road') == nm and p.get('cls') == 'A':
            by.setdefault((p['island_id'], p['chain'], p['side']), []).append(p)
    for (iid, cid, side), v in sorted(by.items()):
        ch = next(c for c in ctxs[iid].chains[nm] if c.id == cid)
        tr = {p['id']: ch.project(p['rx'], p['rz'])[0] for p in v}
        td = {p['id']: ch.line.project(Point(p['wx'], p['wz'])) for p in v}
        dr = {p['id']: ch.project(p['rx'], p['rz'])[1] for p in v}
        real = sorted(v, key=lambda p: (tr[p['id']], p['id']))
        disp = sorted(v, key=lambda p: (round(td[p['id']], 3), p['id']))
        print('== %s（%s，路段鏈 %d 長 %d 公尺，顯示側別 %+d，%d 家，沿路 t 由路段起點算起）' % (nm, iid, cid, round(ch.length * 100), side, len(v)))
        print('  %-3s %-34s | %-34s' % ('序', '真實順序（t 公尺，離路公尺）', '畫面順序（t 公尺）'))
        for i in range(len(v)):
            a, b = real[i], disp[i]
            print('  %-3d %-24s %5.0f %5.0f | %-24s %6.0f%s' % (i + 1, a['name'][:12] + ('(組)' if a.get('group') else ''), tr[a['id']] * 100, dr[a['id']] * 100,
                  b['name'][:12] + ('(組)' if b.get('group') else ''), td[b['id']] * 100, '' if abs(tr[a['id']] - tr[b['id']]) <= LY.TIE else '  *'))
        bad = [(a['name'], b['name']) for i, a in enumerate(real) for b in real[i + 1:]
               if tr[b['id']] - tr[a['id']] > LY.TIE and td[a['id']] > td[b['id']] + 0.002]
        if bad:
            ok = False
            print('  反序：', bad)
    return ok


def main(names):
    path = os.environ.get('KH_POI_SCENE') or os.path.join(ROOT, 'data', 'poi', 'poi-scene.json')
    pois = json.load(open(path, encoding='utf-8'))['pois']
    ok = True
    ctxs = None
    for nm in names:
        if any(not p['featured'] and p.get('road') == nm and p.get('cls') == 'A' for p in pois):
            if ctxs is None:
                from place_poi import islands_from_scene
                scene = json.load(open(os.path.join(ROOT, 'data', 'geo', 'scene.json'), encoding='utf-8'))
                roads = json.load(open(os.path.join(ROOT, 'data', 'geo', 'scene-roads.json'), encoding='utf-8'))['roads']
                isl = {v['id']: v for v in islands_from_scene(scene).values()}
                ctxs = BL.build_islands(scene, roads, {iid: isl[iid] for iid in sorted({p['island_id'] for p in pois})})
                for c in ctxs.values():
                    c.chains_ready()
            ok = chain_report(nm, pois, ctxs) and ok
            continue
        by = {}
        for p in pois:
            if not p['featured'] and p.get('road') == nm:
                by.setdefault(p['island_id'], []).append(p)
        for iid, v in sorted(by.items()):
            c, ax = LY.street_axis([(p['rx'], p['rz']) for p in v])
            if abs(ax[1]) > abs(ax[0]):
                ax = ax if ax[1] > 0 else -ax
                lab = '由北到南'
            else:
                ax = ax if ax[0] > 0 else -ax
                lab = '由西到東'
            tr = {p['id']: (p['rx'] - c[0]) * ax[0] + (p['rz'] - c[1]) * ax[1] for p in v}
            td = {p['id']: (p['wx'] - c[0]) * ax[0] + (p['wz'] - c[1]) * ax[1] for p in v}
            real = sorted(v, key=lambda p: (tr[p['id']], p['id']))
            disp = sorted(v, key=lambda p: (round(td[p['id']], 3), p['id']))
            print('== %s（%s，%d 家，類別 %s，%s）' % (nm, iid, len(v), '/'.join(sorted({p['cls'] for p in v})), lab))
            print('  %-3s %-26s | %-26s' % ('序', '真實順序（t 公尺）', '畫面順序（t 公尺）'))
            for i in range(len(v)):
                a, b = real[i], disp[i]
                print('  %-3d %-24s %6.0f | %-24s %6.0f%s' % (i + 1, a['name'][:12] + ('(組)' if a.get('group') else ''), tr[a['id']] * 100,
                      b['name'][:12] + ('(組)' if b.get('group') else ''), td[b['id']] * 100, '' if abs(tr[a['id']] - tr[b['id']]) <= LY.TIE else '  *'))
            bad = [(a['name'], b['name']) for i, a in enumerate(real) for b in real[i + 1:]
                   if tr[b['id']] - tr[a['id']] > LY.TIE and td[a['id']] > td[b['id']] + 0.002]
            if bad:
                ok = False
                print('  反序：', bad)
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:] or ['七賢一路', '五福四路', '六合二路', '新樂街']))
