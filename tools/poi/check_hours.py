# -*- coding: utf-8 -*-
"""檢查 data/poi/hours.json：涵蓋 seed 所有 id、時間格式合法、每段開始早於結束、status 與 week 一致。
用法：.venv/Scripts/python -u -X utf8 tools/poi/check_hours.py [hours.json 路徑] [seed.json 路徑]
不合格 exit 1，合格 exit 0。
"""
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
HOURS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(C.POI, 'hours.json')
SEED = sys.argv[2] if len(sys.argv) > 2 else os.path.join(C.POI, 'seed.json')
STATUSES = ('parsed', 'partial', 'unknown', 'always')
TIME_RE = re.compile(r'^(\d{2}):([0-5]\d)$')


def to_min(t):
    m = TIME_RE.match(t) if isinstance(t, str) else None
    return None if not m else int(m.group(1)) * 60 + int(m.group(2))


def main():
    with open(HOURS, encoding='utf-8') as f:
        data = json.load(f)
    with open(SEED, encoding='utf-8') as f:
        seed = json.load(f)
    errs = []
    if data.get('tz') != 'Asia/Taipei':
        errs.append('tz 不是 Asia/Taipei')
    items = data.get('items', {})
    seed_ids = [o['id'] for o in seed]
    for i in seed_ids:
        if i not in items:
            errs.append('%s：hours.json 缺少此 id' % i)
    for i in items:
        if i not in set(seed_ids):
            errs.append('%s：hours.json 有 seed 沒有的 id' % i)
    hours_of = {o['id']: o.get('hours') for o in seed}
    cnt = {s: 0 for s in STATUSES}
    for i, it in items.items():
        st = it.get('status')
        if st not in STATUSES:
            errs.append('%s：status 非法 %r' % (i, st))
            continue
        cnt[st] += 1
        if i in hours_of and it.get('src') != hours_of[i]:
            errs.append('%s：src 與 seed hours 不一致' % i)
        wk = it.get('week')
        if not isinstance(wk, list) or len(wk) != 7:
            errs.append('%s：week 不是 7 個元素' % i)
            continue
        nseg = 0
        for d, day in enumerate(wk):
            if not isinstance(day, list):
                errs.append('%s：week[%d] 不是陣列' % (i, d))
                continue
            last_end = None
            for seg in day:
                if not (isinstance(seg, list) and len(seg) == 2):
                    errs.append('%s：week[%d] 時段格式錯誤 %r' % (i, d, seg))
                    continue
                a, b = to_min(seg[0]), to_min(seg[1])
                if a is None or b is None:
                    errs.append('%s：week[%d] 時間格式不合法 %r' % (i, d, seg))
                    continue
                nseg += 1
                if a >= 24 * 60:
                    errs.append('%s：week[%d] 開始時間不得超過 23:59 %r' % (i, d, seg))
                if b > 31 * 60:
                    errs.append('%s：week[%d] 結束時間超過 31:00 %r' % (i, d, seg))
                if a >= b:
                    errs.append('%s：week[%d] 開始未早於結束 %r' % (i, d, seg))
                if last_end is not None and a < last_end:
                    errs.append('%s：week[%d] 時段重疊或未排序 %r' % (i, d, seg))
                last_end = b
        if st == 'unknown' and nseg != 0:
            errs.append('%s：status=unknown 但 week 有時段' % i)
        if st in ('parsed', 'partial') and nseg == 0:
            errs.append('%s：status=%s 但 week 沒有任何時段' % (i, st))
        if st == 'always' and wk != [[['00:00', '24:00']] for _ in range(7)]:
            errs.append('%s：status=always 但 week 不是 7 天全天' % i)
        if st == 'unknown' and not it.get('note') and it.get('src'):
            errs.append('%s：unknown 但有原文卻沒有 note' % i)
        if not isinstance(it.get('note'), str):
            errs.append('%s：note 必須是字串' % i)
    print('items=%d seed=%d' % (len(items), len(seed_ids)))
    print('parsed=%d partial=%d unknown=%d always=%d' % (cnt['parsed'], cnt['partial'], cnt['unknown'], cnt['always']))
    if errs:
        print('FAIL：%d 項錯誤' % len(errs))
        for e in errs[:50]:
            print(' -', e)
        sys.exit(1)
    print('OK')
    sys.exit(0)


if __name__ == '__main__':
    main()
