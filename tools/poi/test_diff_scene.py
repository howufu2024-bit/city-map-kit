# -*- coding: utf-8 -*-
"""diff_scene.py 的測試：--before <檔>（不依賴 git）與 --ref 對同一組輸入的輸出相同。
用法：.venv/Scripts/python -X utf8 tools/poi/test_diff_scene.py
需要 git 與專案已有一個含 data/poi/poi-scene.json 的 commit（只讀，不改任何檔）。
"""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
TOOL = os.path.join(HERE, 'diff_scene.py')
PATH = 'data/poi/poi-scene.json'

fails = []


def check(name, cond, detail=''):
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))
    if not cond:
        fails.append(name)


def run(args):
    r = subprocess.run([sys.executable, '-X', 'utf8', TOOL] + args, cwd=ROOT, capture_output=True)
    return r.returncode, r.stdout.decode('utf-8', 'replace'), r.stderr.decode('utf-8', 'replace')


def body(out):
    """去掉第一行（含 ref 或檔名標籤），其餘逐行比對。"""
    return out.split('\n', 1)[1] if '\n' in out else ''


tmp = tempfile.mkdtemp(prefix='ds-')
try:
    g = subprocess.run(['git', '-C', ROOT, 'show', 'HEAD:' + PATH], capture_output=True)
    check('git show HEAD 可讀到 poi-scene.json', g.returncode == 0, g.stderr.decode('utf-8', 'replace'))
    before = os.path.join(tmp, 'before.json')
    with open(before, 'wb') as f:
        f.write(g.stdout)

    rc1, out1, err1 = run(['--ref', 'HEAD'])
    rc2, out2, err2 = run(['--before', before])
    check('--ref HEAD 與 --before（同內容）exit 碼相同', rc1 == rc2, (rc1, rc2, err1, err2))
    check('--ref HEAD 與 --before（同內容）除標籤行外輸出逐行相同', body(out1) == body(out2), (out1, out2))
    check('--before 的標籤行為檔名', out2.startswith('比對 ' + before), out2[:80])

    # 改前檔把某筆縮成較大級別：工作區那筆就等於「變小」，exit 1 且列出該筆
    data = json.loads(g.stdout.decode('utf-8'))
    pid = data['pois'][0]['id']
    data['pois'][0]['scale'] = data['pois'][0]['scale'] + 1.0
    bigger = os.path.join(tmp, 'bigger.json')
    with open(bigger, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
    rc3, out3, err3 = run(['--before', bigger])
    check('--before 的改前版本較大：exit 1 並列出變小的景點', rc3 == 1 and pid in out3, (rc3, out3, err3))

    # 缺檔與壞檔：exit 2
    rc4, out4, err4 = run(['--before', os.path.join(tmp, 'missing.json')])
    check('--before 指向不存在的檔：exit 2', rc4 == 2, (rc4, err4))
    bad = os.path.join(tmp, 'bad.json')
    with open(bad, 'w', encoding='utf-8') as f:
        f.write('{不是 JSON')
    rc5, out5, err5 = run(['--before', bad])
    check('--before 指向壞 JSON：exit 2', rc5 == 2, (rc5, err5))
finally:
    for n in os.listdir(tmp):
        os.remove(os.path.join(tmp, n))
    os.rmdir(tmp)

if fails:
    print('\n失敗 %d 項：%s' % (len(fails), '、'.join(fails)))
    sys.exit(1)
print('\n全部通過（OK）')
