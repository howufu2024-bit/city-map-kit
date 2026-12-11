"""檢查 data/quiz/quiz.json 題庫結構與內容。

quiz.json 由城市包 tools/ 的 gen_quiz.py 產生（可重現），修改題目請改 gen_quiz.py 後重跑，不要手改 quiz.json。

用法:
  .venv/Scripts/python -u -X utf8 tools/quiz/check_quiz.py [quiz.json 路徑] [seed.json 路徑]
不合格時列出所有問題並以 exit code 1 結束。

應有區名 = 集章單位：city.config.json 的 stamps.districts，否則 order.districts，否則 groups.json 的 members（與 resolveCity 同序）。
city.config.json 有 research.quiz 時啟用嚴格檢查：每題 checked（YYYY-MM-DD 且不晚於今天）、sources 主機須符合 research.quiz.source_hosts
（以主機名結尾相符）、禁用 Google 網域、name_en 與 id 代號須符合 layout.piece_en、poi 須在 poi-scene.json 且所在塊等於題目所屬塊。
"""
import datetime
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "geo"))
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
CJK = re.compile(r"[㐀-䶿一-鿿　-〿＀-￯]")
ID_RE = re.compile(r"^q-[a-z]+-[123]$")
POI_RE = re.compile(r"^[a-z]{2,8}-\d{4}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
GOOGLE_RE = re.compile(r"(^|\.)(google\.[a-z.]+|goo\.gl|g\.page|g\.co)$")
REQUIRED = ["id", "q", "q_en", "options", "options_en", "answer",
            "explain", "explain_en", "poi", "sources"]


def valid_url(u):
    if not isinstance(u, str):
        return False
    p = urlparse(u)
    return p.scheme in ("http", "https") and bool(p.netloc) and "." in p.netloc and " " not in u


def nonempty_str(v):
    return isinstance(v, str) and v.strip() != ""


def expected_districts(cfg, geo_dir):
    """集章單位清單：stamps.districts、否則 order.districts、否則 groups.json 的 members（同 resolveCity 順序）。"""
    st = (cfg.get("stamps") or {}).get("districts")
    if st:
        return list(st)
    od = (cfg.get("order") or {}).get("districts")
    if od:
        return list(od)
    gp = Path(geo_dir) / "groups.json"
    if not gp.exists():
        return None
    g = json.loads(gp.read_text(encoding="utf-8"))
    return [m for grp in g.get("groups", []) for m in (grp.get("members") or [])]


def host_allowed(host, allowed):
    host = (host or "").lower()
    for h in allowed:
        h = h.lower().lstrip(".")
        if host == h or host.endswith("." + h):
            return True
    return False


def validate(data, seed, cfg, geo_dir, scene=None, today=None):
    """回傳 (errs, 區數, 題數)。scene 為 poi-scene.json 內容（嚴格模式用）。"""
    errs = []

    def err(msg):
        errs.append(msg)

    rq = (cfg.get("research") or {}).get("quiz")
    strict = isinstance(rq, dict)
    today = today or datetime.date.today()
    hosts = (rq or {}).get("source_hosts") or []
    require_checked = bool((rq or {}).get("require_checked", True)) if strict else False
    piece_en = (cfg.get("layout") or {}).get("piece_en") or {}
    scene_block = {}
    if strict:
        if not hosts:
            err("research.quiz.source_hosts 必須是非空陣列")
        for p in (scene or {}).get("pois", []):
            scene_block[p["id"]] = p.get("district")

    seed_ids = {p["id"] for p in seed}
    want = expected_districts(cfg, geo_dir)
    if want is None:
        err("找不到集章單位清單（stamps.districts、order.districts、groups.json 皆無）")
        want = []

    if data.get("version") != 1:
        err("version 必須為 1")
    dists = data.get("districts")
    if not isinstance(dists, dict):
        err("districts 必須是物件")
        dists = {}

    missing = [d for d in want if d not in dists]
    extra = [d for d in dists if d not in want]
    if missing:
        err("缺少行政區: " + "、".join(missing))
    if extra:
        err("多出不在集章單位的行政區: " + "、".join(extra))

    seen_ids = set()
    total = 0
    for dname, d in dists.items():
        if not isinstance(d, dict):
            err("%s: 區資料必須是物件" % dname)
            continue
        name_en = d.get("name_en")
        if not nonempty_str(name_en):
            err("%s: name_en 缺漏" % dname)
        elif CJK.search(name_en):
            err("%s: name_en 含中文字" % dname)
        elif strict and dname in piece_en and name_en != piece_en[dname]:
            err("%s: name_en 應為 layout.piece_en 的 %s（目前 %s）" % (dname, piece_en[dname], name_en))
        qs = d.get("questions")
        if not isinstance(qs, list) or len(qs) != 3:
            err("%s: questions 必須恰為 3 題（目前 %s）" % (dname, len(qs) if isinstance(qs, list) else "非陣列"))
            continue
        for q in qs:
            total += 1
            qid = q.get("id") if isinstance(q, dict) else None
            tag = "%s/%s" % (dname, qid)
            if not isinstance(q, dict):
                err("%s: 題目必須是物件" % dname)
                continue
            for k in REQUIRED:
                if k not in q:
                    err("%s: 缺欄位 %s" % (tag, k))
            if not (isinstance(qid, str) and ID_RE.match(qid)):
                err("%s: id 格式應為 q-<區英文代號>-1..3" % tag)
            elif qid in seen_ids:
                err("%s: id 重複" % tag)
            else:
                seen_ids.add(qid)
                if strict and dname in piece_en and not qid.startswith("q-%s-" % piece_en[dname].lower()):
                    err("%s: id 代號應為 q-%s-1..3" % (tag, piece_en[dname].lower()))
            for k in ("q", "q_en", "explain", "explain_en"):
                if k in q and not nonempty_str(q[k]):
                    err("%s: %s 必須是非空字串" % (tag, k))
            for k in ("q_en", "explain_en"):
                if nonempty_str(q.get(k)) and CJK.search(q[k]):
                    err("%s: %s 含中文字" % (tag, k))
            for k in ("options", "options_en"):
                o = q.get(k)
                if not (isinstance(o, list) and len(o) == 3 and all(nonempty_str(x) for x in o)):
                    err("%s: %s 必須是 3 個非空字串" % (tag, k))
                    continue
                if len(set(x.strip() for x in o)) != 3:
                    err("%s: %s 有重複選項" % (tag, k))
            if isinstance(q.get("options_en"), list):
                for x in q["options_en"]:
                    if isinstance(x, str) and CJK.search(x):
                        err("%s: options_en 含中文字: %s" % (tag, x))
            a = q.get("answer")
            if not (isinstance(a, int) and not isinstance(a, bool) and 0 <= a <= 2):
                err("%s: answer 必須是 0、1、2 的整數" % tag)
            poi = q.get("poi")
            if poi is not None:
                if not (isinstance(poi, str) and POI_RE.match(poi)):
                    err("%s: poi 格式錯誤: %r" % (tag, poi))
                elif poi not in seed_ids:
                    err("%s: poi %s 不存在於 seed" % (tag, poi))
                elif strict:
                    if poi not in scene_block:
                        err("%s: poi %s 不在 poi-scene.json" % (tag, poi))
                    elif scene_block[poi] != dname:
                        err("%s: poi %s 位於 %s，與題目所屬 %s 不同" % (tag, poi, scene_block[poi], dname))
            src = q.get("sources")
            if not (isinstance(src, list) and len(src) >= 1):
                err("%s: sources 至少 1 個網址" % tag)
            else:
                for u in src:
                    if not valid_url(u):
                        err("%s: 非法網址: %r" % (tag, u))
                    elif strict:
                        host = (urlparse(u).hostname or "").lower()
                        if GOOGLE_RE.search(host):
                            err("%s: 禁用 Google 網域: %s" % (tag, u))
                        elif not host_allowed(host, hosts):
                            err("%s: 來源主機不在 research.quiz.source_hosts: %s" % (tag, u))
                if len(set(src)) != len(src):
                    err("%s: sources 有重複網址" % tag)
            if strict:
                ck = q.get("checked")
                if ck is None:
                    if require_checked:
                        err("%s: 缺 checked（查證日期 YYYY-MM-DD）" % tag)
                elif not (isinstance(ck, str) and DATE_RE.match(ck)):
                    err("%s: checked 格式應為 YYYY-MM-DD: %r" % (tag, ck))
                else:
                    try:
                        dt = datetime.date.fromisoformat(ck)
                    except ValueError:
                        err("%s: checked 不是有效日期: %s" % (tag, ck))
                    else:
                        if dt > today:
                            err("%s: checked 晚於今天: %s" % (tag, ck))
    return errs, len(dists), total


def main():
    quiz_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(C.DATA) / "quiz" / "quiz.json"
    seed_path = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(C.POI) / "seed.json"
    seed = json.loads(seed_path.read_text(encoding="utf-8"))
    data = json.loads(quiz_path.read_text(encoding="utf-8"))
    scene = None
    sp = Path(C.POI) / "poi-scene.json"
    if (C.CFG.get("research") or {}).get("quiz") is not None:
        if sp.exists():
            scene = json.loads(sp.read_text(encoding="utf-8"))
    errs, n_dist, total = validate(data, seed, C.CFG, C.GEO, scene)
    if errs:
        print("FAIL: %d 個問題（共檢查 %d 題）" % (len(errs), total))
        for e in errs:
            print(" - " + e)
        return 1
    print("OK: %d 區、%d 題全部通過" % (n_dist, total))
    return 0


if __name__ == "__main__":
    sys.exit(main())
