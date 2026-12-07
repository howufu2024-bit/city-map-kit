# -*- coding: utf-8 -*-
"""把 data/poi/seed.json 的自由文字 hours 解析成結構化資料，輸出 data/poi/hours.json（N4「現在營業中」使用）。

用法（專案根目錄）：.venv/Scripts/python -u -X utf8 tools/poi/parse_hours.py
純規則解析，不連網；同一份 seed 連跑兩次，hours.json 去掉 generated_at 後逐位元組相同（項目依 seed 順序，無隨機性）。

輸出格式
  {"generated_at": ISO 時間, "tz": "Asia/Taipei", "time_format": ..., "items": {id: {status, week, note, src}}}
  week：7 個元素，索引 0 = 週一 ... 6 = 週日；每個元素是 [開始, 結束] 的陣列（可多段），空陣列 = 當天不營業或未載明。
  時間格式：「HH:MM」，24 小時制。
  跨午夜：採「單段、結束時間加 24 小時」表示，例如 18:00-02:00 記為 ["18:00","26:00"]，歸屬於「開始那一天」。
          結束時間 24:00 表示當天午夜。前端判斷時，須同時檢查「前一天的跨午夜段是否仍涵蓋現在」。
  status：
    parsed  原文時段可完整結構化，且 7 天都有交代（營業時段或公休）。
    partial 有時段但含不確定字樣（約、賣完為止、來源不一、不定休、預約…），或原文未交代某些天（note 會列出「原文未載明」）。
            此狀態下 week 的空陣列可能是公休，也可能是未知；以 note 為準。
    unknown 原文為 null、空字串，或沒有可結構化的時段（例如只有「依各店家社群公告」）。week 全為空陣列。
    always  原文明寫全天、24 小時開放。week 7 天皆為 [["00:00","24:00"]]。原文沒寫者一律不給 always。
  note：原文中無法結構化的補充（賣完為止、最後售票、除夕休館、國定假日等）。國定假日、除夕等特例只放 note，不進 week。
  src：原文（null 表示 seed 無此欄位或為 null）。
特殊處理
  「HH:MM 起，賣完為止」「HH:MM 至賣完為止」這類只有開始時間者，結束時間以 24:00 作為上限佔位，status 一律 partial。
  少數寫法不規則的筆數放在 OVERRIDES（以 id 指定，逐筆對照原文人工確認），表存放於城市包的 hours_overrides.py。
"""
import datetime
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
SEED_PATH = os.path.join(C.POI, 'seed.json')
OUT_PATH = os.path.join(C.POI, 'hours.json')

DAYS = '一二三四五六日'
DAY_NAMES = ['週一', '週二', '週三', '週四', '週五', '週六', '週日']
DAY = '[%s]' % DAYS
DAYSPEC = r'(?:週末假日|週末|平日|假日|每日|每天|週' + DAY + r'(?:[' + DAYS + r'、及和至週]*' + DAY + r')?)'
HOLI = r'(?:農曆)?(?:除夕|國定假日)'
RANGE = r'\d{1,2}:\d{2}-\d{1,2}:\d{2}'
OPEN_END = r'\d{1,2}:\d{2}(?:起,?賣完為止|起,?售完為止|至賣完為止|至售完為止|起,?賣完|起,?售完)'
UNCERTAIN = re.compile(r'約|賣完|售完|完為止|不定|來源|另有|另一|依各|各而異|各店|各異|未查到|先確認|略有差異|矛盾|第三方|不一|當日顯示|預約|較早資料|可能')
ALWAYS = re.compile(r'全天候|全天開放|全日開放|全天|24小時')

CLOSED_RE = re.compile(r'(?P<d>' + DAYSPEC + r')(?P<h>(?:[、及和]' + HOLI + r')*)(?:公休|休息|休館|休園|店休|休)(?:一天)?')
OPENONLY_RE = re.compile(r'僅?(?P<d>' + DAYSPEC + r')(?:營業|開放|開館|開園)')
CLOSEAT_RE = re.compile(r'(?:(?P<d>' + DAYSPEC + r')|(?<=[(,])(?P<b>[' + DAYS + r'](?:、[' + DAYS + r'])*))至(?P<t>\d{1,2}:\d{2})')
CLAUSE_RE = re.compile(r'(?P<d>' + DAYSPEC + r')?(?P<h>及?國定假日)?(?P<body>' + RANGE + r'(?:、' + RANGE + r')*|' + OPEN_END + r')')
MONTHLY_RE = re.compile(r'(?:農曆除夕及)?每月第.個週[%s]休[館園]?' % DAYS)
PAREN_RE = re.compile(r'\(([^()]*)\)')


def norm(s):
    s = s.replace('：', ':').replace('（', '(').replace('）', ')').replace('，', ',').replace('；', ';').replace('／', '/')
    s = re.sub(r'[–—－―]', '-', s)
    s = s.replace('周', '週').replace('星期', '週').replace('每週', '週').replace('凌晨', '')
    s = re.sub(r'[～〜]', '~', s)
    s = re.sub(r'(週[%s])\s*~\s*(週[%s])' % (DAYS, DAYS), r'\1至\2', s)
    s = s.replace('~', '-')
    s = re.sub(r'(\d)\s*至\s*(\d)', r'\1-\2', s)
    s = re.sub(r'(?<!\d)(\d{2})(\d{2})-(\d{2})(\d{2})(?!\d)', r'\1:\2-\3:\4', s)
    s = re.sub(r'(?<![A-Za-z])\s+|\s+(?![A-Za-z])', '', s)
    return s


def parse_days(spec):
    if spec in ('週末假日', '週末', '假日'):
        return {5, 6}
    if spec == '平日':
        return {0, 1, 2, 3, 4}
    if spec in ('每日', '每天'):
        return set(range(7))
    out = set()
    prev = None
    pending = False
    for ch in spec:
        if ch in DAYS:
            idx = DAYS.index(ch)
            if pending and prev is not None:
                i = prev
                while True:
                    out.add(i)
                    if i == idx:
                        break
                    i = (i + 1) % 7
                pending = False
            else:
                out.add(idx)
            prev = idx
        elif ch == '至':
            pending = True
    return out


def hm(h, m):
    return int(h) * 60 + int(m)


def fmt(mins):
    return '%02d:%02d' % (mins // 60, mins % 60)


def parse_range(txt):
    m = re.match(r'(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$', txt)
    a, b = hm(m.group(1), m.group(2)), hm(m.group(3), m.group(4))
    if b <= a:
        b += 1440
    return [fmt(a), fmt(b)]


def empty_week():
    return [[] for _ in range(7)]


def week_of(spec):
    """spec: [(天索引集合, [[開始, 結束], ...]), ...]"""
    w = empty_week()
    for days, rs in spec:
        for d in days:
            w[d] = [list(r) for r in rs]
    return w


ALL = set(range(7))
WEEKDAY = {0, 1, 2, 3, 4}
WEEKEND = {5, 6}

# 人工對照表（寫法不規則、規則解析會誤判者，逐筆對照原文人工確認）屬城市資料，放在城市包 <CITY_DIR>/hours_overrides.py；
# 檔內是 OVERRIDES = {id: (status, week, note)}，由 cities/<城市>/tools/recheck.py apply 改寫。城市沒有此檔時視為空表。
OVERRIDES_PATH = os.path.join(C.CITY_DIR, 'hours_overrides.py')


def load_overrides(path=OVERRIDES_PATH):
    """讀人工對照表檔，回傳 OVERRIDES 字典。檔內可直接用 empty_week、week_of、ALL、WEEKDAY、WEEKEND。"""
    if not os.path.exists(path):
        return {}
    ns = {'empty_week': empty_week, 'week_of': week_of, 'ALL': ALL, 'WEEKDAY': WEEKDAY, 'WEEKEND': WEEKEND}
    with open(path, 'rb') as f:
        code = compile(f.read().decode('utf-8'), path, 'exec')  # 不經 .pyc 快取，改檔後立即生效
    exec(code, ns)
    return ns['OVERRIDES']


OVERRIDES = load_overrides()


def mask(chars, m):
    for i in range(m.start(), m.end()):
        chars[i] = '\x00'


def residue(chars):
    txt = ''.join(chars)
    parts = [p for p in re.split(r'[\x00,;()/、]+', txt) if p and not re.fullmatch(r'[為止即至及和起]*|每日|每天', p)]
    return parts


def parse_one(src):
    """回傳 (status, week, note)。"""
    if src is None or not src.strip():
        return 'unknown', empty_week(), ''
    s = norm(src)
    chars = list(s)
    notes = []

    m = ALWAYS.search(s)
    if m:
        mask(chars, m)
        rest = [p for p in residue(chars)]
        txt = ';'.join(rest)
        if re.search(r'[\d:]|店家|另|管制|休', txt):
            notes.append(txt)
        return 'always', [[['00:00', '24:00']] for _ in range(7)], ';'.join(notes)

    for m in MONTHLY_RE.finditer(s):
        notes.append(m.group(0))
        mask(chars, m)

    cur = ''.join(chars)
    for m in PAREN_RE.finditer(cur):
        if re.search(RANGE, m.group(1)) and re.search(r'來源|另', m.group(1)):
            notes.append(m.group(1))
            mask(chars, m)

    closeat = []
    cur = ''.join(chars)
    for m in CLOSEAT_RE.finditer(cur):
        spec = m.group('d') or m.group('b')
        closeat.append((parse_days(spec), m.group('t')))
        mask(chars, m)

    open_only = None
    cur = ''.join(chars)
    for m in OPENONLY_RE.finditer(cur):
        open_only = (open_only or set()) | parse_days(m.group('d'))
        mask(chars, m)

    closed = set()
    cur = ''.join(chars)
    for m in CLOSED_RE.finditer(cur):
        closed |= parse_days(m.group('d'))
        if m.group('h'):
            notes.append(m.group(0))
        mask(chars, m)

    cur = ''.join(chars)
    clauses = []
    for m in CLAUSE_RE.finditer(cur):
        days = parse_days(m.group('d')) if m.group('d') else None
        body = m.group('body')
        if m.group('h'):
            notes.append('國定假日')
        if re.match(RANGE, body):
            rs = [parse_range(x) for x in body.split('、')]
        else:
            st = re.match(r'(\d{1,2}):(\d{2})', body)
            rs = [[fmt(hm(st.group(1), st.group(2))), '24:00']]
            notes.append('結束時間原文為賣完為止，24:00 為上限佔位')
        clauses.append((days, rs))
        mask(chars, m)

    if not clauses:
        return 'unknown', empty_week(), src.strip()

    base = (open_only if open_only is not None else ALL)
    week = empty_week()
    for days, rs in clauses:
        if days is None:
            for d in base:
                week[d] = [list(r) for r in rs]
    touched = set()
    for days, rs in clauses:
        if days is not None:
            for d in days:
                if d not in touched:
                    week[d] = []
                    touched.add(d)
                for r in rs:
                    if r not in week[d]:
                        week[d].append(list(r))
    for d in closed:
        week[d] = []
    for days, t in closeat:
        for d in days:
            if week[d]:
                a = hm(*week[d][-1][0].split(':'))
                b = hm(*t.split(':'))
                if b <= a:
                    b += 1440
                week[d][-1][1] = fmt(b)

    covered = set(d for d in range(7) if week[d]) | closed
    if open_only is not None:
        covered |= ALL
    if len(clauses) == 1 and clauses[0][0] is not None and not closed:
        covered |= ALL  # 單一「週X至週Y 時段」且無公休說明：未列的天視為不營業
    notes.extend(residue(chars))
    uncovered = sorted(ALL - covered)
    status = 'partial' if (UNCERTAIN.search(src) or uncovered) else 'parsed'
    if uncovered:
        notes.append('原文未載明：' + '、'.join(DAY_NAMES[d] for d in uncovered))
    seen = []
    for n in notes:
        if n and n not in seen:
            seen.append(n)
    return status, week, ';'.join(seen)


GMAPS_PATH = os.path.join(os.path.dirname(SEED_PATH), 'hours-gmaps.json')
GMAPS = json.load(open(GMAPS_PATH, encoding='utf-8'))['items'] if os.path.exists(GMAPS_PATH) else {}


def main():
    with open(SEED_PATH, encoding='utf-8') as f:
        seed = json.load(f)
    items = {}
    for o in seed:
        src = o.get('hours')
        if o['id'] in OVERRIDES:
            status, week, note = OVERRIDES[o['id']]
        elif o['id'] in GMAPS:
            # N8 Google 地圖查證（2026-11-16）：status 與 week 以查證結果為準，note 沿用原文解析的補充
            g = GMAPS[o['id']]
            status, week = g['status'], g['week']
            note = parse_one(src)[2] if src else ''
            if status == 'partial':
                note = ';'.join(x for x in (note, 'Google 地圖資訊未經店家認領，單一來源') if x)
        else:
            status, week, note = parse_one(src)
        # seed 標了「時間待確認」：時段照樣保留，但不當作確定的營業時間（前端顯示未確認）
        if status in ('parsed', 'always') and '時間待確認' in (o.get('tags') or []):
            status = 'partial'
            note = ';'.join(x for x in (note, '來源標記時間待確認') if x)
        items[o['id']] = {'status': status, 'week': week, 'note': note, 'src': src}
    gen = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    lines = ['{']
    lines.append(' "generated_at": %s,' % json.dumps(gen))
    lines.append(' "tz": "Asia/Taipei",')
    lines.append(' "time_format": %s,' % json.dumps(
        'HH:MM 24 小時制；week[0] 為週一；跨午夜以單段加 24 小時表示（18:00-02:00 記為 18:00,26:00，歸屬開始那一天）；24:00 為當天午夜', ensure_ascii=False))
    lines.append(' "items": {')
    ids = list(items)
    for i, k in enumerate(ids):
        lines.append('  %s: %s%s' % (json.dumps(k), json.dumps(items[k], ensure_ascii=False, separators=(',', ':')),
                                      ',' if i < len(ids) - 1 else ''))
    lines.append(' }')
    lines.append('}')
    with open(OUT_PATH, 'wb') as f:
        f.write(('\n'.join(lines) + '\n').encode('utf-8'))
    cnt = {}
    for v in items.values():
        cnt[v['status']] = cnt.get(v['status'], 0) + 1
    print('items=%d %s' % (len(items), json.dumps(cnt, sort_keys=True)))
    sys.exit(0)


if __name__ == '__main__':
    main()
