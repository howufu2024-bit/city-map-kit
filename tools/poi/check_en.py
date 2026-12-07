"""F7 檢查：data/poi/poi-en.json 的完整性與格式。

檢查項目：
1. seed.json 的所有 id 都有對應項目，且沒有多餘 id
2. 每筆有 name_en、summary_en、name_src，且為非空字串
3. name_en、summary_en 不含中日韓字元（CJK）
4. name_src 只能是 official、translit、translated
5. name_src 為 official 的 id 必須出現在 f7-name-sources.md 的表格中且來源欄非空
6. highlights_en 必須是陣列（選填，可為空陣列）；非空時長度與 seed 的 highlights 一致，每項為非空字串且不含中日韓字元
7. data/geo/road-en.json（通用拼音，不得出現 Zh、Q、X 開頭的字，白名單見 HANYU_WHITELIST）：scene-roads.json 中會畫名牌的每條道路（motorway、trunk、primary、secondary 的 name，加十條數字路的「X路」）
   都要有對應，值為非空字串且不含中日韓字元；沒有多餘的鍵

用法：python check_en.py [poi-en.json] [seed.json] [f7-name-sources.md] [road-en.json] [scene-roads.json]
8. src_hash（F19）：每筆的 src_hash 必須與 seed 目前的 name、summary、highlights 雜湊一致，不一致列出 id 與欄位
   （seed 中文改了、英文尚未更新）。人工更新英文後用 tools/poi/en_hash.py 重算寫回

不合格時 exit 1。
"""
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from en_hash import diff_fields  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "geo"))
import city as C  # noqa: E402  城市設定（CITY_DIR；未設時讀 site.config.json 的 id）
CJK = re.compile(r"[⺀-⿟　-〿぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿豈-﫿＀-￯]")
SRC_OK = {"official", "translit", "translated"}


# 路名用通用拼音（與當地路牌、OSM、區名一致）。漢語拼音特有的 Zh、Q、X 開頭音節在通用拼音裡不存在
# （通用拼音寫成 Jh、Ci、Si 等），出現就代表混入漢語拼音。以「字」為單位比對開頭。
# 例外白名單：目前為空；若遇到非拼音的合法英文字（例如專有名詞），在這裡逐字列出並註明理由。
HANYU_WHITELIST = set()
NUM_PREFIXES = ["一心", "二聖", "三多", "四維", "五福", "六合", "七賢", "八德", "九如", "十全"]
LABEL_CLASSES = ("motorway", "trunk", "primary", "secondary")


def road_label_names(roads_path):
    """與 web/js/roads.js 相同規則：有 num 或名稱以數字路開頭的併成「X路」，其餘取 labelClasses 的 name。"""
    roads = json.loads(roads_path.read_text(encoding="utf-8"))["roads"]
    num_re = re.compile("^(" + "|".join(NUM_PREFIXES) + ")")
    names = {f"{p}路" for p in NUM_PREFIXES}
    for r in roads:
        if r.get("num") or num_re.match(r.get("name") or ""):
            continue
        if r.get("name") and r.get("highway") in LABEL_CLASSES:
            names.add(r["name"])
    return names


def check_roads(road_path, roads_path, errors):
    d = json.loads(road_path.read_text(encoding="utf-8"))
    names = d.get("names", {})
    need = road_label_names(roads_path)
    for n in sorted(need):
        v = names.get(n)
        if not isinstance(v, str) or not v.strip():
            errors.append(f"road-en: {n} 缺英文名")
        elif CJK.search(v):
            errors.append(f"road-en: {n} 的英文名含中文字元: {v}")
        else:
            for w in re.split(r"[\s\-']+", v):
                if re.match(r"(Zh|Q|X)", w) and w not in HANYU_WHITELIST:
                    errors.append(f"road-en: {n} 的英文名含漢語拼音特有的 Zh、Q、X 開頭音節 {w}: {v}")
    for n in names:
        if n not in need:
            errors.append(f"road-en: 多餘的鍵 {n}")
    print(f"road-en names={len(names)} need={len(need)}")


def main(argv):
    en_path = Path(argv[1]) if len(argv) > 1 else Path(C.POI) / "poi-en.json"
    seed_path = Path(argv[2]) if len(argv) > 2 else Path(C.POI) / "seed.json"
    src_path = Path(argv[3]) if len(argv) > 3 else ROOT / "doc/research-20261027/f7-name-sources.md"
    road_path = Path(argv[4]) if len(argv) > 4 else Path(C.GEO) / "road-en.json"
    roads_path = Path(argv[5]) if len(argv) > 5 else Path(C.GEO) / "scene-roads.json"
    errors = []
    data = json.loads(en_path.read_text(encoding="utf-8"))
    seed = json.loads(seed_path.read_text(encoding="utf-8"))
    items = data.get("items", {})
    if data.get("version") != 1:
        errors.append("version 不是 1")
    seed_ids = [p["id"] for p in seed]
    seed_hl = {p["id"]: p.get("highlights", []) for p in seed}
    seed_by_id = {p["id"]: p for p in seed}
    for pid in seed_ids:
        if pid not in items:
            errors.append(f"{pid}: 缺項目")
    for pid in items:
        if pid not in set(seed_ids):
            errors.append(f"{pid}: seed 中不存在的多餘 id")

    # 名稱來源檔（研究工作紀錄）為選填：不存在時略過「名稱來源核對」一段，其餘英文資料檢查照跑；
    # KHMAP_REQUIRE_EXTERNAL=1 時缺檔改為失敗。
    sourced = set()
    check_sources = src_path.exists()
    if check_sources:
        for line in src_path.read_text(encoding="utf-8").splitlines():
            m = re.match(r"\|\s*(kh-\d{4})\s*\|(.*)\|\s*$", line)
            if m:
                cells = [c.strip() for c in m.group(2).split("|")]
                if cells and cells[-1]:
                    sourced.add(m.group(1))
    elif os.environ.get("KHMAP_REQUIRE_EXTERNAL") == "1":
        errors.append(f"名稱來源檔不存在：{src_path}（KHMAP_REQUIRE_EXTERNAL=1 時不得略過）")
    else:
        print(f"skip：名稱來源核對（找不到 {src_path}；此檔屬研究工作紀錄，公開版不附；設 KHMAP_REQUIRE_EXTERNAL=1 可改為失敗）")

    counts = {k: 0 for k in SRC_OK}
    for pid in seed_ids:
        it = items.get(pid)
        if it is None:
            continue
        for f in ("name_en", "summary_en", "name_src"):
            v = it.get(f)
            if not isinstance(v, str) or not v.strip():
                errors.append(f"{pid}: 欄位 {f} 缺漏或為空")
        for f in ("name_en", "summary_en"):
            v = it.get(f)
            if isinstance(v, str) and CJK.search(v):
                errors.append(f"{pid}: {f} 含中文字元: {v[:40]}")
        hl, hl_en = seed_hl.get(pid, []), it.get("highlights_en")
        if not isinstance(hl_en, list):
            errors.append(f"{pid}: highlights_en 缺漏或不是陣列")
        else:
            if hl_en and len(hl_en) != len(hl):
                errors.append(f"{pid}: highlights_en 長度 {len(hl_en)} 與 highlights {len(hl)} 不一致")
            for i, h in enumerate(hl_en):
                if not isinstance(h, str) or not h.strip():
                    errors.append(f"{pid}: highlights_en[{i}] 為空")
                elif CJK.search(h):
                    errors.append(f"{pid}: highlights_en[{i}] 含中文字元: {h[:40]}")
        stale = diff_fields(seed_by_id[pid], it.get("src_hash"))
        if stale:
            errors.append(f"{pid}: 中文來源已變更但英文未確認，欄位 {', '.join(stale)}（人工更新英文後執行 en_hash.py）")
        s = it.get("name_src")
        if s not in SRC_OK:
            errors.append(f"{pid}: name_src 不合法: {s!r}")
        else:
            counts[s] += 1
            if check_sources and s == "official" and pid not in sourced:
                errors.append(f"{pid}: official 但 f7-name-sources.md 無來源")

    check_roads(road_path, roads_path, errors)
    print(f"items={len(items)} seed={len(seed_ids)} counts={counts}")
    if errors:
        print(f"FAIL: {len(errors)} 項問題")
        for e in errors[:50]:
            print("  " + e)
        return 1
    print("OK")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
