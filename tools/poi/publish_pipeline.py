# -*- coding: utf-8 -*-
"""自動上架的資料流程總控（GitHub Actions 與本機驗證共用）：逐筆投稿加入資料，跑放置與全部檢查，失敗就還原該筆的所有檔案變更。

整批流程：快照 data/ 與 exports/ → 每筆投稿 add_submissions.py（寫 seed、poi-en、hours；不合格的直接回報）→ place_poi → check_poi（C1 至 C6，放置規則的機器把關）
→ build_decor → build_walknet → check_walkers → check_routes → check_itineraries → check_en → check_hours → check_quiz。
整批一起跑一次流程（約 9 分鐘）；任何一步失敗就還原快照，若同批有多筆則逐筆隔離重跑找出不合格的那筆（不合格的完全不留痕跡，不影響其他投稿），結果記為 failed 並附失敗步驟與可讀原因。
每次最多處理 --max 筆（預設 5），超過的回報失敗請 User 在後台重試。
全部處理完、至少一筆成功時再跑 export_poi（KH_EXPORT_LOCAL_ONLY=1，只寫專案內 exports/）。
建置、SEO 測試與部署由 workflow 接著做（失敗時 workflow 會把成功的投稿也回寫為 failed，且不部署、不 push）。

用法（專案根目錄）：
  .venv/Scripts/python -u -X utf8 tools/poi/publish_pipeline.py --input pending.json --result publish-result.json [--no-network]
結果檔：{"results": [{"id", "ok", "poi_id"?, "error"?, "placement"?}], "added": 成功筆數}
exit 0：流程跑完（逐筆成敗看結果檔）；exit 2：總控本身出錯。結果檔與輸出不含任何金鑰（本程式不讀取金鑰）。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'geo'))
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
PY = [sys.executable, '-u', '-X', 'utf8', '-X', 'faulthandler']
NODE = ['node']
STEPS = [
    ('place_poi', PY + ['tools/poi/place_poi.py']),
    ('check_poi', PY + ['tools/poi/check_poi.py']),
    ('build_decor', PY + ['tools/geo/build_decor.py']),
    ('build_walknet', PY + ['tools/geo/build_walknet.py']),
    ('check_walkers', PY + ['tools/geo/check_walkers.py']),
    ('check_routes', NODE + ['tools/routes/check_routes.mjs']),
    ('check_itineraries', NODE + ['tools/routes/check_itineraries.mjs']),
    ('check_en', PY + ['tools/poi/check_en.py']),
    ('check_hours', PY + ['tools/poi/check_hours.py']),
    ('check_quiz', PY + ['tools/quiz/check_quiz.py']),
]
STEP_HINT = {
    'place_poi': '放置失敗（這個位置放不進該區的地圖）',
    'check_poi': '放置規則檢查未過（店家不在自己那條路上、同路順序被打亂，或跨街廓）',
    'build_decor': '裝飾物產生失敗（與景點佔地重疊）',
    'build_walknet': '步行路網建立失敗',
    'check_walkers': '步行路網檢查未過',
    'check_routes': '路線檢查未過',
    'check_itineraries': '一日行程檢查未過',
    'check_en': '英文資料檢查未過',
    'check_hours': '營業時間資料檢查未過',
    'check_quiz': '題庫檢查未過',
}
BAD_LINE = re.compile(r'violations [1-9]|FAIL|失敗|Error|Traceback|不合格|✗|錯誤|違反|unplaced|不在', re.I)
MAX_BATCH = 5
SECRET = re.compile(r'(ghp_|github_pat_|Bearer\s+\S+|[A-Za-z0-9_-]{32,})')


def run(cmd, env=None):
    e = dict(os.environ)
    e.update(env or {})
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, env=e)
    out = (r.stdout.decode('utf-8', 'replace') + '\n' + r.stderr.decode('utf-8', 'replace')).strip()
    return r.returncode, out


def summarize(out, limit=700):
    """從步驟輸出挑出可讀的失敗原因：優先含 violations／FAIL／Error 的行，否則取最後幾行；去掉可能像金鑰的長字串。"""
    lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
    bad = [ln for ln in lines if BAD_LINE.search(ln) and not ln.endswith(' OK')]
    pick = bad[:8] or lines[-6:]
    text = ' ／ '.join(pick)
    text = SECRET.sub('[已隱藏]', text)
    return text[:limit]


# 快照與還原的目錄：城市資料目錄（C.DATA，基準城市就是專案的 data/）與專案的 exports/（不存在時略過）
SNAP_DIRS = [('data', C.DATA), ('exports', os.path.join(ROOT, 'exports'))]


def snapshot(dest):
    for name, path in SNAP_DIRS:
        if os.path.isdir(path):
            shutil.copytree(path, os.path.join(dest, name))


def restore_to(src):
    for name, path in SNAP_DIRS:
        if os.path.isdir(os.path.join(src, name)):
            shutil.rmtree(path)
            shutil.copytree(os.path.join(src, name), path)


def placement_info(poi_id):
    with open(os.path.join(C.POI, 'poi-scene.json'), encoding='utf-8') as f:
        ps = json.load(f)
    p = next((x for x in ps['pois'] if x['id'] == poi_id), None)
    if p is None:
        return None
    return {'moved_m': p.get('moved_m'), 'scale': p.get('scale'), 'pin': bool(p.get('pin')), 'snapped': p.get('snapped')}


def add_one(sub, tmp, network):
    """加入一筆投稿的資料（只寫 seed、poi-en、hours）。回傳 (失敗結果或 None, 成功資訊或 None)。"""
    inp = os.path.join(tmp, 'one-in.json')
    out = os.path.join(tmp, 'one-out.json')
    with open(inp, 'w', encoding='utf-8') as f:
        json.dump({'submissions': [sub]}, f, ensure_ascii=False)
    cmd = PY + ['tools/poi/add_submissions.py', '--input', inp, '--result', out] + ([] if network else ['--no-network'])
    code, text = run(cmd)
    if code != 0:
        return {'id': sub.get('id'), 'ok': False, 'step': 'add_submissions', 'error': '加入資料失敗：' + summarize(text)}, None
    res = json.load(open(out, encoding='utf-8'))['results'][0]
    if not res['ok']:
        return {'id': sub.get('id'), 'ok': False, 'step': 'add_submissions', 'error': '投稿資料不合格：' + '；'.join(res['errors'])}, None
    return None, res


def run_steps():
    """跑放置與全部檢查。回傳 (失敗步驟名, 原因) 或 None。"""
    for name, cmd in STEPS:
        t0 = time.time()
        code, text = run(cmd)
        print('  [%s] %s（%d 秒）' % ('ok' if code == 0 else 'FAIL', name, time.time() - t0), flush=True)
        if code != 0:
            print(text[-1500:], flush=True)
            return name, '%s：%s' % (STEP_HINT[name], summarize(text))
    return None


def finish(sub, res, fail=None):
    if fail:
        return {'id': sub.get('id'), 'ok': False, 'step': fail[0], 'poi_id': res['poi_id'], 'error': fail[1]}
    info = placement_info(res['poi_id'])
    if info is None:
        return {'id': sub.get('id'), 'ok': False, 'step': 'place_poi', 'poi_id': res['poi_id'], 'error': '放置後的地圖資料找不到這個景點（未放上地圖）'}
    return {'id': sub.get('id'), 'ok': True, 'poi_id': res['poi_id'], 'slug': res['slug'], 'placement': info}


def process_batch(subs, tmp, network):
    """先把全部合格的投稿一起放進資料跑一次流程（一次約 9 分鐘）；整批通過就結束，失敗才還原並逐筆隔離重跑，找出是哪一筆不合格。"""
    results = {}
    ok = []
    for sub in subs:
        print('== 加入投稿 %s' % sub.get('id'), flush=True)
        fail, res = add_one(sub, tmp, network)
        if fail:
            results[sub.get('id')] = fail
            print('  不合格：%s' % fail['error'], flush=True)
        else:
            ok.append((sub, res))
    if ok:
        bad = run_steps()
        fins = [finish(sub, res) for sub, res in ok] if bad is None else []
        if bad is None and all(f['ok'] for f in fins):
            for (sub, _), f in zip(ok, fins):
                results[sub.get('id')] = f
        elif len(ok) == 1:
            restore_to(os.path.join(tmp, 'start'))
            results[ok[0][0].get('id')] = fins[0] if bad is None else finish(ok[0][0], ok[0][1], bad)
        else:
            print('整批未通過，還原後逐筆隔離重跑', flush=True)
            restore_to(os.path.join(tmp, 'start'))
            for sub in [s for s, _ in ok]:
                snap = os.path.join(tmp, 'one')
                snapshot(snap)
                fail, res = add_one(sub, tmp, network)
                bad = None if fail else run_steps()
                f = fail or finish(sub, res, bad)
                if not f['ok']:
                    restore_to(snap)
                results[sub.get('id')] = f
                shutil.rmtree(snap)
    return [results[s.get('id')] for s in subs]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True)
    ap.add_argument('--result', required=True)
    ap.add_argument('--no-network', action='store_true')
    ap.add_argument('--max', type=int, default=MAX_BATCH, help='每次最多處理幾筆（超過的直接回報失敗，請在後台逐筆重試）')
    a = ap.parse_args()
    subs = json.load(open(a.input, encoding='utf-8')).get('submissions')
    if not isinstance(subs, list):
        print('輸入檔缺少 submissions 陣列')
        sys.exit(2)
    over = subs[a.max:]
    subs = subs[:a.max]
    with tempfile.TemporaryDirectory(prefix='khpub-') as tmp:
        snapshot(os.path.join(tmp, 'start'))
        try:
            results = process_batch(subs, tmp, not a.no_network)
        except Exception as e:  # 總控自己的錯誤：全部還原，整批回報失敗
            restore_to(os.path.join(tmp, 'start'))
            msg = '資料流程執行錯誤：' + SECRET.sub('[已隱藏]', str(e))[:300]
            results = [{'id': s.get('id'), 'ok': False, 'step': 'pipeline', 'error': msg} for s in subs]
        added = sum(1 for r in results if r['ok'])
        if added:
            # 投稿成功後的收尾腳本：city.config.json 的 post_publish（路徑相對專案根目錄；未設時不跑）。任一支失敗就還原整批
            for script in C.CFG.get('post_publish', []):
                step = os.path.splitext(os.path.basename(script))[0]
                t0 = time.time()
                code, text = run(PY + [script], {'KH_EXPORT_LOCAL_ONLY': '1'})
                print('  [%s] %s（%d 秒）' % ('ok' if code == 0 else 'FAIL', step, time.time() - t0), flush=True)
                if code != 0:
                    restore_to(os.path.join(tmp, 'start'))
                    for r in results:
                        if r['ok']:
                            r.pop('placement', None)
                            r.update({'ok': False, 'step': step, 'error': '匯出資料包失敗：' + summarize(text)})
                    added = 0
                    break
    results += [{'id': s.get('id'), 'ok': False, 'step': 'batch_limit', 'error': '同一批投稿超過 %d 筆，這筆沒有處理，請在後台重試上架' % a.max} for s in over]
    with open(a.result, 'w', encoding='utf-8') as f:
        json.dump({'results': results, 'added': added}, f, ensure_ascii=False, indent=1)
    print('完成：成功 %d、失敗 %d' % (added, len(results) - added))
    sys.exit(0)


if __name__ == '__main__':
    main()
