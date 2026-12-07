# -*- coding: utf-8 -*-
"""F32：比對 data/poi/poi-scene.json 與某個 git 版本（預設 HEAD）的放置結果，守住「沒有任何一家變小、群組不變」（維護者規則）。

放置演算法對衝突處理順序敏感，增刪一家店可能讓鄰居降級（2026-11-01 移除 kh-0500 時發生，L-147），check_poi 抓不到，要用本工具逐筆比對。
列出：消失與新增的景點、大小級別（scale）變小與變大、地標佔地（footprint）縮小與放大、cls 或 road 改變、群組改變；顯示位置移動超過 --move 公尺（預設 30）的只列出、不算失敗。

用法（專案根目錄）：
  .venv/Scripts/python -u -X utf8 tools/poi/diff_scene.py              與 HEAD 比對
  .venv/Scripts/python -u -X utf8 tools/poi/diff_scene.py --ref c8330de --move 50
  .venv/Scripts/python -u -X utf8 tools/poi/diff_scene.py --before <改前的 poi-scene.json>   不依賴 git：直接讀指定檔當改前版本（公開樹淨化流程用）
2026-11-07 加入地標 footprint 比對（L-169：地標縮小時 scale 仍是 1.0，只有 footprint 變小，原本抓不到）。
exit 0：沒有任何一家變小、沒有地標縮小、群組相同、cls 與 road 不變；exit 1：有違反（逐筆列出）；exit 2：讀不到檔案或 git 版本。
"""
import argparse
import json
import os
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PATH = 'data/poi/poi-scene.json'


def load_ref(ref):
    r = subprocess.run(['git', '-C', ROOT, 'show', f'{ref}:{PATH}'], capture_output=True)
    if r.returncode != 0:
        sys.exit(f'讀不到 {ref}:{PATH}：{r.stderr.decode("utf-8", "replace").strip()}')
    return json.loads(r.stdout.decode('utf-8'))


def load_file(path):
    try:
        return json.load(open(path, encoding='utf-8'))
    except (OSError, ValueError) as e:
        sys.exit(f'讀不到 --before {path}：{e}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ref', default='HEAD')
    ap.add_argument('--before', default=None, help='直接讀這個檔當改前版本（不呼叫 git show；給定時忽略 --ref）')
    ap.add_argument('--move', type=float, default=30.0, help='顯示位置離真實位置的距離改變超過幾公尺就列出（不算失敗）')
    a = ap.parse_args()
    try:
        old = load_file(a.before) if a.before else load_ref(a.ref)
        new = json.load(open(os.path.join(ROOT, PATH), encoding='utf-8'))
    except SystemExit as e:
        print(e, file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError) as e:  # 工作區檔案不存在或不是合法 JSON（JSONDecodeError 是 ValueError）
        print(f'讀不到工作區 {PATH}：{e}', file=sys.stderr)
        sys.exit(2)
    o = {p['id']: p for p in old['pois']}
    n = {p['id']: p for p in new['pois']}
    bad = []
    gone = sorted(set(o) - set(n))
    added = sorted(set(n) - set(o))
    label = a.before if a.before else a.ref
    print(f'比對 {label} 與工作區：{len(o)} 筆 → {len(n)} 筆；消失 {gone or "無"}；新增 {added or "無"}')
    smaller, bigger, moved = [], [], []
    for i in sorted(set(o) & set(n)):
        p, q = o[i], n[i]
        if q['scale'] < p['scale'] - 1e-9:
            smaller.append(f"{i} {q['name']} {p['scale']} → {q['scale']}")
        elif q['scale'] > p['scale'] + 1e-9:
            bigger.append(f"{i} {q['name']} {p['scale']} → {q['scale']}")
        fp, fq = p.get('footprint'), q.get('footprint')
        if fp is not None and fq is not None:
            if fq < fp - 1e-9:
                smaller.append(f"{i} {q['name']} 地標佔地 {fp} → {fq}")
            elif fq > fp + 1e-9:
                bigger.append(f"{i} {q['name']} 地標佔地 {fp} → {fq}")
        for k in ('cls', 'road'):
            if p.get(k) != q.get(k):
                bad.append(f"{i} {q['name']} {k} {p.get(k)} → {q.get(k)}")
        if abs(q.get('moved_m', 0) - p.get('moved_m', 0)) > a.move:
            moved.append(f"{i} {q['name']} 離真實位置 {p.get('moved_m')} → {q.get('moved_m')} m")
    bad += [f'變小：{s}' for s in smaller]
    og = {tuple(sorted(g['members'])) for g in old.get('groups', [])}
    ng = {tuple(sorted(g['members'])) for g in new.get('groups', [])}
    # 消失的景點從舊群組拿掉後再比，移除一家店本身不算群組改變
    og = {tuple(m for m in g if m not in gone) for g in og}
    og = {g for g in og if len(g) > 1}
    for g in sorted(og - ng):
        bad.append(f'群組不見或成員改變：{list(g)}')
    for g in sorted(ng - og):
        bad.append(f'新群組或成員改變：{list(g)}')
    print('變大：' + ('；'.join(bigger) or '無'))
    print(f'移動超過 {a.move:g} m（只列出）：' + ('；'.join(moved) or '無'))
    if bad:
        print('不合格：')
        for b in bad:
            print('  ' + b)
        sys.exit(1)
    print('OK：沒有任何一家變小，沒有地標縮小，群組相同，cls 與 road 不變')


if __name__ == '__main__':
    main()
