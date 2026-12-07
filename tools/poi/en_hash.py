"""F19：poi-en.json 的翻譯來源雜湊（src_hash）。

poi-en.json 每筆的英文對應 seed.json 的三個中文欄位：
  name -> name_en；summary -> summary_en；highlights -> highlights_en
src_hash 是 {"name": h, "summary": h, "highlights": h}，h 為正規化後 sha1 的前 12 碼。
check_en.py 比對 seed 目前內容與 src_hash，不一致就列出 id 與欄位並 exit 1。

重算（人工確認英文已隨中文更新後才跑；只寫 src_hash，其餘內容不動）：
  python tools/poi/en_hash.py                      重算並寫回 data/poi/poi-en.json
  python tools/poi/en_hash.py --check              只比對不寫入（有差異 exit 1）
  python tools/poi/en_hash.py [poi-en.json] [seed.json]   可指定路徑；--check 可放在任意位置
格式：json indent=1、ensure_ascii=False、檔尾無換行（與既有檔位元組一致）。
目前 repo 內沒有產生 poi-en.json 的腳本（英文為人工與查證產出）；若日後新增產生器，
寫出每筆時須呼叫 compute_hashes(seed_item) 填入 src_hash。
"""
import json
import re
import sys
import unicodedata
from pathlib import Path

try:  # 本機 venv（Python 3.14）import hashlib 會 stack overflow 閃退，直接用 C 模組 _sha1
    from _sha1 import sha1 as _sha1
except ImportError:  # pragma: no cover
    from hashlib import sha1 as _sha1

ROOT = Path(__file__).resolve().parents[2]
FIELDS = ("name", "summary", "highlights")


def _norm(s):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", str(s))).strip()


def field_hash(seed_item, field):
    v = seed_item.get(field)
    if field == "highlights":
        v = [_norm(x) for x in (v or [])]
    else:
        v = _norm(v or "")
    return _sha1(json.dumps(v, ensure_ascii=False).encode("utf-8")).hexdigest()[:12]


def compute_hashes(seed_item):
    return {f: field_hash(seed_item, f) for f in FIELDS}


def diff_fields(seed_item, stored):
    """回傳 seed 目前內容與 stored（src_hash）不一致的欄位清單；stored 缺漏則回傳 ['src_hash 缺漏']。"""
    if not isinstance(stored, dict):
        return ["src_hash 缺漏"]
    cur = compute_hashes(seed_item)
    return [f for f in FIELDS if stored.get(f) != cur[f]]


def dump(data):
    return json.dumps(data, ensure_ascii=False, indent=1)


def main(argv):
    check_only = "--check" in argv
    args = [a for a in argv[1:] if a != "--check"]
    en_path = Path(args[0]) if len(args) > 0 else ROOT / "data/poi/poi-en.json"
    seed_path = Path(args[1]) if len(args) > 1 else ROOT / "data/poi/seed.json"
    data = json.loads(en_path.read_text(encoding="utf-8"))
    seed = {p["id"]: p for p in json.loads(seed_path.read_text(encoding="utf-8"))}
    changed = 0
    for pid, it in data["items"].items():
        if pid not in seed:
            print(f"略過 {pid}：seed 中不存在")
            continue
        bad = diff_fields(seed[pid], it.get("src_hash"))
        if bad:
            changed += 1
            if check_only:
                print(f"{pid}: {', '.join(bad)}")
            it["src_hash"] = compute_hashes(seed[pid])
    print(f"需更新 {changed} 筆" if check_only else f"已更新 {changed} 筆")
    if check_only:
        return 1 if changed else 0
    if changed:
        en_path.write_text(dump(data), encoding="utf-8", newline="")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
