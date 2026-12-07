# -*- coding: utf-8 -*-
"""check_en.py 的名稱來源檔選填行為測試。
用法：.venv/Scripts/python -X utf8 tools/poi/test_check_en.py
名稱來源檔（研究工作紀錄）不存在時：略過「名稱來源核對」並印出 skip 說明，其餘檢查照跑、exit 0；
KHMAP_REQUIRE_EXTERNAL=1 時缺檔改為失敗（exit 1）。
"""
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
TOOL = os.path.join(HERE, 'check_en.py')
EN = os.path.join(ROOT, 'data', 'poi', 'poi-en.json')
SEED = os.path.join(ROOT, 'data', 'poi', 'seed.json')

fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


def run(args, require):
    env = dict(os.environ)
    env.pop('KHMAP_REQUIRE_EXTERNAL', None)
    if require:
        env['KHMAP_REQUIRE_EXTERNAL'] = '1'
    r = subprocess.run([sys.executable, '-X', 'utf8', TOOL] + args, cwd=ROOT, capture_output=True, env=env)
    return r.returncode, r.stdout.decode('utf-8', 'replace'), r.stderr.decode('utf-8', 'replace')


tmp = tempfile.mkdtemp(prefix='ce-')
try:
    missing = os.path.join(tmp, 'no-such-sources.md')
    rc, out, err = run([EN, SEED, missing], False)
    check('名稱來源檔不存在：exit 0 且輸出含 skip 說明', rc == 0 and 'skip' in out and '名稱來源核對' in out, (rc, out[-300:], err[-300:]))
    check('名稱來源檔不存在：其餘檢查照跑（輸出含 items= 統計與 OK）', 'items=' in out and out.rstrip().endswith('OK'), out[-300:])
    rc, out, err = run([EN, SEED, missing], True)
    check('KHMAP_REQUIRE_EXTERNAL=1 且名稱來源檔不存在：exit 1 並指出缺檔', rc == 1 and '名稱來源檔不存在' in out, (rc, out[-300:]))
finally:
    os.rmdir(tmp)

if fails:
    print('\n失敗 %d 項：%s' % (len(fails), '、'.join(fails)))
    sys.exit(1)
print('\n全部通過（OK）')
