import json
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
DICT_DIR = DATA_DIR / "dict"
DB_PATH = DATA_DIR / "studio.db"


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db() -> None:
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    DICT_DIR.mkdir(parents=True, exist_ok=True)
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS videos (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                filename TEXT NOT NULL,
                duration REAL DEFAULT 0,
                status TEXT DEFAULT 'queued',
                progress INTEGER DEFAULT 0,
                status_message TEXT DEFAULT '',
                model_size TEXT DEFAULT 'medium',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS segments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                video_id TEXT NOT NULL,
                idx INTEGER NOT NULL,
                start_time REAL NOT NULL,
                end_time REAL NOT NULL,
                text TEXT NOT NULL,
                pinyin TEXT NOT NULL,
                tokens_json TEXT NOT NULL,
                translation TEXT DEFAULT '',
                dictation_done INTEGER DEFAULT 0,
                shadowing_score REAL DEFAULT NULL,
                FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_segments_video ON segments(video_id, idx);

            CREATE TABLE IF NOT EXISTS vocab (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                word TEXT UNIQUE NOT NULL,
                pinyin TEXT DEFAULT '',
                han_viet TEXT DEFAULT '',
                meaning TEXT DEFAULT '',
                example TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS dict_cache (
                word TEXT PRIMARY KEY,
                meaning_vi TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )


def create_video(
    video_id: str, title: str, filename: str, model_size: str = "medium"
) -> None:
    now = datetime.now().isoformat(timespec="seconds")
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO videos (id, title, filename, status, progress, status_message, model_size, created_at)
            VALUES (?, ?, ?, 'queued', 0, 'Đang chờ xử lý...', ?, ?)
            """,
            (video_id, title, filename, model_size, now),
        )


def update_video_status(
    video_id: str,
    status: str,
    progress: int,
    status_message: str,
    duration: Optional[float] = None,
) -> None:
    with get_conn() as conn:
        if duration is not None:
            conn.execute(
                """
                UPDATE videos
                SET status = ?, progress = ?, status_message = ?, duration = ?
                WHERE id = ?
                """,
                (status, progress, status_message, duration, video_id),
            )
        else:
            conn.execute(
                """
                UPDATE videos
                SET status = ?, progress = ?, status_message = ?
                WHERE id = ?
                """,
                (status, progress, status_message, video_id),
            )


def save_segments(video_id: str, segments: List[Dict[str, Any]]) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM segments WHERE video_id = ?", (video_id,))
        conn.executemany(
            """
            INSERT INTO segments (video_id, idx, start_time, end_time, text, pinyin, tokens_json, translation)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    video_id,
                    s["idx"],
                    s["start_time"],
                    s["end_time"],
                    s["text"],
                    s["pinyin"],
                    json.dumps(s["tokens"], ensure_ascii=False),
                    s.get("translation", ""),
                )
                for s in segments
            ],
        )


def list_videos() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT v.*,
                   COUNT(s.id) AS segment_count,
                   SUM(CASE WHEN s.dictation_done = 1 THEN 1 ELSE 0 END) AS dictation_completed,
                   AVG(s.shadowing_score) AS avg_shadowing_score
            FROM videos v
            LEFT JOIN segments s ON s.video_id = v.id
            GROUP BY v.id
            ORDER BY v.created_at DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]


def get_video(video_id: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM videos WHERE id = ?", (video_id,)).fetchone()
        if not row:
            return None
        video = dict(row)
        seg_rows = conn.execute(
            "SELECT * FROM segments WHERE video_id = ? ORDER BY idx ASC", (video_id,)
        ).fetchall()
        segments = []
        for sr in seg_rows:
            d = dict(sr)
            d["tokens"] = json.loads(d.pop("tokens_json"))
            segments.append(d)
        video["segments"] = segments
        return video


def get_segment(segment_id: int) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM segments WHERE id = ?", (segment_id,)
        ).fetchone()
        if not row:
            return None
        d = dict(row)
        d["tokens"] = json.loads(d.pop("tokens_json"))
        return d


def update_segment(
    segment_id: int,
    text: Optional[str] = None,
    pinyin: Optional[str] = None,
    tokens: Optional[List[Dict[str, Any]]] = None,
    translation: Optional[str] = None,
    dictation_done: Optional[int] = None,
    shadowing_score: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    fields = []
    values: List[Any] = []
    if text is not None:
        fields.append("text = ?")
        values.append(text)
    if pinyin is not None:
        fields.append("pinyin = ?")
        values.append(pinyin)
    if tokens is not None:
        fields.append("tokens_json = ?")
        values.append(json.dumps(tokens, ensure_ascii=False))
    if translation is not None:
        fields.append("translation = ?")
        values.append(translation)
    if dictation_done is not None:
        fields.append("dictation_done = ?")
        values.append(dictation_done)
    if shadowing_score is not None:
        fields.append("shadowing_score = ?")
        values.append(shadowing_score)
    if not fields:
        return get_segment(segment_id)
    values.append(segment_id)
    with get_conn() as conn:
        conn.execute(
            f"UPDATE segments SET {', '.join(fields)} WHERE id = ?", tuple(values)
        )
    return get_segment(segment_id)


def delete_video(video_id: str) -> Optional[str]:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT filename FROM videos WHERE id = ?", (video_id,)
        ).fetchone()
        if not row:
            return None
        filename = row["filename"]
        conn.execute("DELETE FROM videos WHERE id = ?", (video_id,))
        return filename


def list_vocab() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM vocab ORDER BY created_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]


def save_vocab(
    word: str, pinyin: str, han_viet: str, meaning: str, example: str = ""
) -> Dict[str, Any]:
    now = datetime.now().isoformat(timespec="seconds")
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO vocab (word, pinyin, han_viet, meaning, example, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(word) DO UPDATE SET
                pinyin = excluded.pinyin,
                han_viet = excluded.han_viet,
                meaning = excluded.meaning,
                example = CASE WHEN excluded.example != '' THEN excluded.example ELSE vocab.example END
            """,
            (word, pinyin, han_viet, meaning, example, now),
        )
        row = conn.execute("SELECT * FROM vocab WHERE word = ?", (word,)).fetchone()
        return dict(row)


def delete_vocab(vocab_id: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM vocab WHERE id = ?", (vocab_id,))


def get_cached_vi_meaning(word: str) -> Optional[str]:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT meaning_vi FROM dict_cache WHERE word = ?", (word,)
        ).fetchone()
        return row["meaning_vi"] if row else None


def set_cached_vi_meaning(word: str, meaning_vi: str) -> None:
    now = datetime.now().isoformat(timespec="seconds")
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO dict_cache (word, meaning_vi, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(word) DO UPDATE SET meaning_vi = excluded.meaning_vi, updated_at = excluded.updated_at
            """,
            (word, meaning_vi, now),
        )
