# -*- coding: utf-8 -*-
"""build_decor.py 的 house_style(cfg)（讀城市設定 decor.house_style）測試。
用法：.venv/Scripts/python -X utf8 tools/geo/test_decor_style.py
build_decor.py 在模組層級會整支執行，故以 ast 只取出 HOUSE_STYLES 與 house_style 兩個定義來測，不跑整支建置。
檢查：未設定回 None、stone 回 stone、非法值 SystemExit 且訊息含允許值。
"""
import ast
import os

HERE = os.path.dirname(os.path.abspath(__file__))
fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


with open(os.path.join(HERE, 'build_decor.py'), encoding='utf-8') as f:
    tree = ast.parse(f.read())
keep = [n for n in tree.body
        if (isinstance(n, ast.FunctionDef) and n.name == 'house_style')
        or (isinstance(n, ast.Assign) and any(getattr(t, 'id', None) == 'HOUSE_STYLES' for t in n.targets))]
check('取得 HOUSE_STYLES 與 house_style 定義', len(keep) == 2, len(keep))
ns = {}
exec(compile(ast.Module(body=keep, type_ignores=[]), 'build_decor.py', 'exec'), ns)
hs = ns['house_style']

check('未設定 decor：回 None', hs({}) is None)
check('decor 為空物件：回 None', hs({'decor': {}}) is None)
check('stone：回 stone', hs({'decor': {'house_style': 'stone'}}) == 'stone')
try:
    hs({'decor': {'house_style': 'brick'}})
    check('非法值：SystemExit', False, '未丟錯')
except SystemExit as e:
    msg = str(e)
    check('非法值：SystemExit 且訊息含值與允許值', 'brick' in msg and 'stone' in msg, msg)

print('全部通過' if not fails else 'FAIL %d 項：%s' % (len(fails), fails))
raise SystemExit(1 if fails else 0)
