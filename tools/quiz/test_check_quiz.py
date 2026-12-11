"""check_quiz.py 測試：高雄原檔、合成馬祖題庫正例與各種反例。

用法: .venv/Scripts/python -u -X utf8 tools/quiz/test_check_quiz.py
"""
import copy
import datetime
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check_quiz as Q  # noqa: E402

ROOT = HERE.parents[1]
TODAY = datetime.date(2026, 12, 11)
PIECES = [("南竿", "Nangan"), ("北竿", "Beigan"), ("東莒", "Dongju"), ("東引", "Dongyin")]


def make_quiz():
    dists = {}
    for i, (zh, en) in enumerate(PIECES):
        qs = []
        for j in range(1, 4):
            qs.append({
                "id": "q-%s-%d" % (en.lower(), j),
                "q": "題目 %s %d" % (zh, j), "q_en": "Question %s %d" % (en, j),
                "options": ["甲", "乙", "丙"], "options_en": ["A", "B", "C"],
                "answer": (i + j) % 3,
                "explain": "解說", "explain_en": "Explanation",
                "poi": "mz-%04d" % (i + 1) if j == 1 else None,
                "sources": ["https://zh.wikipedia.org/wiki/%s" % en, "https://www.matsu-nsa.gov.tw/zh-TW/topics/11"],
                "checked": "2026-12-11",
            })
        dists[zh] = {"name_en": en, "questions": qs}
    return {"version": 1, "districts": dists}


def make_env(tmp):
    geo = Path(tmp) / "geo"
    geo.mkdir()
    groups = {"groups": [{"name": "南竿鄉", "members": ["南竿"]}, {"name": "北竿鄉", "members": ["北竿"]},
                         {"name": "莒光鄉", "members": ["東莒"]}, {"name": "東引鄉", "members": ["東引"]}]}
    (geo / "groups.json").write_text(json.dumps(groups, ensure_ascii=False), encoding="utf-8")
    seed = [{"id": "mz-%04d" % (i + 1), "district": z + "鄉"} for i, (z, _) in enumerate(PIECES)]
    seed.append({"id": "mz-0099", "district": "南竿鄉"})
    scene = {"pois": [{"id": "mz-%04d" % (i + 1), "district": z} for i, (z, _) in enumerate(PIECES)]}
    scene["pois"].append({"id": "mz-0099", "district": "南竿"})
    cfg = {"layout": {"piece_en": dict(PIECES)},
           "research": {"quiz": {"require_checked": True,
                                 "source_hosts": [".gov.tw", "taiwan.net.tw", "zh.wikipedia.org", "en.wikipedia.org", "culture.tw"]}}}
    return geo, seed, scene, cfg


def run(quiz, seed, cfg, geo, scene):
    errs, n, total = Q.validate(quiz, seed, cfg, geo, scene, TODAY)
    return errs, n, total


passed = 0
failed = []


def case(name, ok, detail=""):
    global passed
    if ok:
        passed += 1
        print("ok   - " + name)
    else:
        failed.append(name)
        print("FAIL - " + name + " " + detail)


def expect_err(name, mutate, needle, cfg_mut=None):
    with tempfile.TemporaryDirectory() as tmp:
        geo, seed, scene, cfg = make_env(tmp)
        quiz = make_quiz()
        mutate(quiz, seed, scene)
        if cfg_mut:
            cfg_mut(cfg)
        errs, _, _ = run(quiz, seed, cfg, geo, scene)
        case(name, any(needle in e for e in errs), "errs=%s" % errs[:3])


# 1. 高雄原檔通過（以子程序，與 CLI 路徑相同）
r = subprocess.run([sys.executable, "-X", "utf8", str(HERE / "check_quiz.py")], cwd=str(ROOT),
                   capture_output=True, text=True, encoding="utf-8")
case("高雄原檔通過", r.returncode == 0 and r.stdout.startswith("OK: 38 區、114 題"), r.stdout[:200])

# 2. 合成馬祖題庫正例（嚴格模式）
with tempfile.TemporaryDirectory() as tmp:
    geo, seed, scene, cfg = make_env(tmp)
    errs, n, total = run(make_quiz(), seed, cfg, geo, scene)
    case("馬祖合成題庫正例", not errs and n == 4 and total == 12, "errs=%s" % errs[:3])

# 3. 非嚴格模式（無 research.quiz）不要求 checked，且不查來源主機
with tempfile.TemporaryDirectory() as tmp:
    geo, seed, scene, cfg = make_env(tmp)
    cfg = {"layout": cfg["layout"]}
    quiz = make_quiz()
    for d in quiz["districts"].values():
        for q in d["questions"]:
            del q["checked"]
            q["sources"] = ["https://example.com/a"]
    errs, _, _ = run(quiz, seed, cfg, geo, None)
    case("無 research.quiz 時不啟用嚴格檢查", not errs, "errs=%s" % errs[:3])

# 4. 集章單位優先序：stamps.districts 優先於 order.districts 與 groups.json
with tempfile.TemporaryDirectory() as tmp:
    geo, seed, scene, cfg = make_env(tmp)
    cfg["stamps"] = {"districts": ["南竿", "北竿"]}
    cfg["order"] = {"districts": ["南竿", "北竿", "東莒"]}
    quiz = make_quiz()
    errs, _, _ = run(quiz, seed, cfg, geo, scene)
    case("stamps.districts 優先（多出區報錯）", any("多出" in e and "東莒" in e and "東引" in e for e in errs), "errs=%s" % errs[:3])
    del cfg["stamps"]
    errs, _, _ = run(quiz, seed, cfg, geo, scene)
    case("無 stamps 時用 order.districts", any("多出" in e and "東引" in e for e in errs) and not any("東莒" in e for e in errs), "errs=%s" % errs[:3])


def m_no_checked(q, s, sc):
    del q["districts"]["南竿"]["questions"][0]["checked"]


def m_bad_date_fmt(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["checked"] = "2026/12/11"


def m_future_date(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["checked"] = "2026-12-12"


def m_invalid_date(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["checked"] = "2026-13-40"


def m_google(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["sources"] = ["https://www.google.com/maps/place/x"]


def m_host(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["sources"] = ["https://www.example-blog.com/post"]


def m_poi_cross(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["poi"] = "mz-0002"


def m_poi_not_seed(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["poi"] = "mz-0500"


def m_poi_bad_fmt(q, s, sc):
    q["districts"]["南竿"]["questions"][0]["poi"] = "KH-1"


def m_missing(q, s, sc):
    del q["districts"]["東引"]


def m_extra(q, s, sc):
    q["districts"]["高登"] = copy.deepcopy(q["districts"]["南竿"])


def m_two_q(q, s, sc):
    q["districts"]["北竿"]["questions"].pop()


def m_name_en(q, s, sc):
    q["districts"]["北竿"]["name_en"] = "Peikan"


def m_poi_not_in_scene(q, s, sc):
    sc["pois"] = [p for p in sc["pois"] if p["id"] != "mz-0001"]


expect_err("反例：缺 checked", m_no_checked, "缺 checked")
expect_err("反例：checked 日期格式錯", m_bad_date_fmt, "checked 格式")
expect_err("反例：checked 晚於今天", m_future_date, "晚於今天")
expect_err("反例：checked 非有效日期", m_invalid_date, "不是有效日期")
expect_err("反例：Google 網址", m_google, "禁用 Google")
expect_err("反例：非白名單主機", m_host, "source_hosts")
expect_err("反例：poi 跨塊", m_poi_cross, "與題目所屬")
expect_err("反例：poi 不在 seed", m_poi_not_seed, "不存在於 seed")
expect_err("反例：poi 格式錯", m_poi_bad_fmt, "poi 格式錯誤")
expect_err("反例：poi 不在 poi-scene", m_poi_not_in_scene, "不在 poi-scene")
expect_err("反例：缺 1 塊", m_missing, "缺少行政區")
expect_err("反例：多 1 塊", m_extra, "多出")
expect_err("反例：某塊 2 題", m_two_q, "恰為 3 題")
expect_err("反例：name_en 與 piece_en 不同", m_name_en, "layout.piece_en")
expect_err("反例：source_hosts 空", lambda q, s, sc: None, "source_hosts 必須是非空",
           cfg_mut=lambda c: c["research"]["quiz"].update(source_hosts=[]))

print("\n通過 %d 案，失敗 %d 案" % (passed, len(failed)))
if failed:
    print("失敗: " + "、".join(failed))
    sys.exit(1)
