import gzip
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests
from pypinyin import Style, pinyin

from .db import DICT_DIR, get_cached_vi_meaning, set_cached_vi_meaning

CEDICT_PATH = DICT_DIR / "cedict_ts.u8"
HANVIET_PATH = DICT_DIR / "hanviet.json"

CEDICT_URL = "https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz"
# Open-source Sino-Vietnamese (Hán-Việt) readings dataset
HANVIET_URLS = [
    "https://raw.githubusercontent.com/catusf/tudien/master/data/phienam.txt",
    "https://raw.githubusercontent.com/minhnh2107/han-viet-dictionary/master/hanviet.json",
]

CJK_RE = re.compile(r"[\u4e00-\u9fff]")


class OfflineDictionary:
    def __init__(self) -> None:
        self.cedict: Dict[str, List[Dict[str, str]]] = {}
        self.hanviet: Dict[str, str] = {}
        self.loaded = False

    def ensure_downloaded(self) -> Dict[str, bool]:
        DICT_DIR.mkdir(parents=True, exist_ok=True)
        status = {"cedict": CEDICT_PATH.exists(), "hanviet": HANVIET_PATH.exists()}

        if not CEDICT_PATH.exists():
            try:
                resp = requests.get(CEDICT_URL, timeout=30)
                if resp.status_code == 200:
                    data = gzip.decompress(resp.content)
                    CEDICT_PATH.write_bytes(data)
                    status["cedict"] = True
            except Exception:
                pass

        if not HANVIET_PATH.exists():
            hv_map: Dict[str, str] = {}
            for url in HANVIET_URLS:
                try:
                    resp = requests.get(url, timeout=20)
                    if resp.status_code != 200:
                        continue
                    text = resp.text.strip()
                    if url.endswith(".json"):
                        parsed = json.loads(text)
                        if isinstance(parsed, dict):
                            for k, v in parsed.items():
                                if len(k) == 1 and isinstance(v, str):
                                    hv_map[k] = v.strip()
                    else:
                        # Format: 汉字=hán tự or 汉\thán
                        for line in text.splitlines():
                            line = line.strip()
                            if not line or line.startswith("#"):
                                continue
                            sep = "=" if "=" in line else ("\t" if "\t" in line else ":")
                            if sep in line:
                                ch, reading = line.split(sep, 1)
                                ch = ch.strip()
                                reading = reading.strip()
                                if len(ch) == 1 and reading:
                                    hv_map[ch] = reading
                    if len(hv_map) > 1000:
                        break
                except Exception:
                    continue

            if hv_map:
                HANVIET_PATH.write_text(
                    json.dumps(hv_map, ensure_ascii=False), encoding="utf-8"
                )
                status["hanviet"] = True

        return status

    def load(self) -> None:
        if self.loaded:
            return
        if HANVIET_PATH.exists():
            try:
                self.hanviet = json.loads(HANVIET_PATH.read_text(encoding="utf-8"))
            except Exception:
                self.hanviet = {}

        if CEDICT_PATH.exists():
            line_re = re.compile(r"^(\S+)\s+(\S+)\s+\[([^\]]+)\]\s+/(.+)/\s*$")
            try:
                with CEDICT_PATH.open("r", encoding="utf-8") as f:
                    for line in f:
                        if not line or line.startswith("#"):
                            continue
                        m = line_re.match(line.strip())
                        if not m:
                            continue
                        trad, simp, py, defs = m.groups()
                        entry = {"pinyin": py, "en": defs.replace("/", "; ")}
                        self.cedict.setdefault(simp, []).append(entry)
                        if trad != simp:
                            self.cedict.setdefault(trad, []).append(entry)
            except Exception:
                pass
        self.loaded = True

    def get_han_viet(self, text: str) -> str:
        self.load()
        parts: List[str] = []
        for ch in text:
            if CJK_RE.match(ch):
                hv = self.hanviet.get(ch)
                if hv:
                    # Take primary reading if comma/slash separated
                    primary = re.split(r"[,;/]", hv)[0].strip()
                    parts.append(primary.upper())
                else:
                    parts.append("?")
        return " ".join(parts)

    def lookup(self, word: str, allow_online_vi: bool = True) -> Dict[str, Any]:
        self.load()
        word = word.strip()
        if not word:
            return {}

        py_list = pinyin(word, style=Style.TONE, heteronym=False)
        py_str = " ".join(item[0] for item in py_list)
        han_viet = self.get_han_viet(word)

        cedict_entries = self.cedict.get(word, [])
        meanings_en = [e["en"] for e in cedict_entries[:4]]

        # Check local SQLite Vietnamese cache first (100% offline)
        meaning_vi = get_cached_vi_meaning(word)

        # If not cached and online allowed, translate once and cache forever
        if not meaning_vi and allow_online_vi:
            try:
                from deep_translator import GoogleTranslator

                translated = GoogleTranslator(source="zh-CN", target="vi").translate(word)
                if translated:
                    meaning_vi = translated.strip()
                    set_cached_vi_meaning(word, meaning_vi)
            except Exception:
                meaning_vi = None

        # Character-by-character breakdown
        chars = []
        for ch in word:
            if CJK_RE.match(ch):
                ch_py = pinyin(ch, style=Style.TONE)[0][0]
                ch_hv = self.hanviet.get(ch, "")
                ch_en = ""
                if ch in self.cedict:
                    ch_en = self.cedict[ch][0]["en"]
                chars.append(
                    {
                        "char": ch,
                        "pinyin": ch_py,
                        "han_viet": ch_hv.upper() if ch_hv else "",
                        "en": ch_en,
                    }
                )

        return {
            "word": word,
            "pinyin": py_str,
            "han_viet": han_viet,
            "meaning_vi": meaning_vi or "",
            "meanings_en": meanings_en,
            "chars": chars,
            "in_cedict": len(cedict_entries) > 0,
        }


dictionary = OfflineDictionary()
