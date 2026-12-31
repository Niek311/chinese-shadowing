import json
import mimetypes
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .db import (
    BASE_DIR,
    UPLOADS_DIR,
    create_video,
    delete_video,
    delete_vocab,
    get_segment,
    get_video,
    init_db,
    list_videos,
    list_vocab,
    save_vocab,
    update_segment,
    update_video_status,
)
from .dictionary import CEDICT_PATH, HANVIET_PATH, dictionary
from .processor import (
    evaluate_shadowing,
    get_device_info,
    process_video_task,
    tokenize_with_pinyin,
    translate_batch_vi,
)

app = FastAPI(title="NhaiVideo Studio — Offline Chinese Shadowing & Dictation")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def no_cache_middleware(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response

STATIC_DIR = BASE_DIR / "docs"


@app.on_event("startup")
def on_startup() -> None:
    init_db()
    # Load dictionary into memory asynchronously so startup is instant
    threading.Thread(target=dictionary.load, daemon=True).start()


class SegmentUpdate(BaseModel):
    text: Optional[str] = None
    translation: Optional[str] = None
    dictation_done: Optional[int] = None


class VocabCreate(BaseModel):
    word: str
    pinyin: str = ""
    han_viet: str = ""
    meaning: str = ""
    example: str = ""


MANGGO_VOCAB_PATHS = [
    Path(r"D:\Manggo\Data\vocabulary-counter.json"),
    Path(
        r"C:\Users\kinta\AppData\Roaming\Manggo\Manggo\plugins\cache\plugin.com.pot-app.vocabularycounter\vocabulary-counter.json"
    ),
]
HSK3_PATH = Path(r"D:\Manggo\Data\HSK3.0\hsk3.0_all.json")
_cached_hsk_map: Optional[dict] = None


def load_hsk3_map() -> dict:
    global _cached_hsk_map
    if _cached_hsk_map is not None:
        return _cached_hsk_map
    hsk_map: dict = {}
    if not HSK3_PATH.exists():
        _cached_hsk_map = hsk_map
        return hsk_map
    try:
        parsed = json.loads(HSK3_PATH.read_text(encoding="utf-8-sig"))
        level_order = {"1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7-9": 7}
        ranks: dict = {}
        for items in (parsed.get("data") or {}).values():
            if not isinstance(items, list):
                continue
            for it in items:
                lvl = str(it.get("level") or "").strip()
                if not lvl:
                    continue
                label = f"HSK {lvl}"
                rank = level_order.get(lvl, 99)
                for form in (it.get("simplified"), it.get("traditional")):
                    w = str(form or "").strip()
                    if not w:
                        continue
                    if w not in ranks or rank < ranks[w]:
                        ranks[w] = rank
                        hsk_map[w] = label
    except Exception:
        pass
    _cached_hsk_map = hsk_map
    return hsk_map


@app.get("/api/manggo-vocab")
def api_manggo_vocab():
    target = next((p for p in MANGGO_VOCAB_PATHS if p.exists()), None)
    hsk_map = load_hsk3_map()
    if not target:
        return {"connected": False, "count": 0, "vocabulary": {}, "hsk": hsk_map}
    try:
        data = json.loads(target.read_text(encoding="utf-8-sig"))
        vocab = data.get("vocabulary", {}) if isinstance(data, dict) else {}
        return {
            "connected": True,
            "source": str(target),
            "count": len(vocab),
            "hsk_count": len(hsk_map),
            "vocabulary": vocab,
            "hsk": hsk_map,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi đọc vocabulary-counter.json: {exc}")


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "device": get_device_info(),
        "dictionary": {
            "cedict_ready": CEDICT_PATH.exists(),
            "hanviet_ready": HANVIET_PATH.exists(),
        },
    }


@app.get("/api/videos")
def api_list_videos():
    return {"videos": list_videos()}


@app.post("/api/videos/upload")
async def api_upload_video(
    file: UploadFile = File(...),
    title: str = Form(""),
    model_size: str = Form("medium"),
    translate_online: bool = Form(True),
    srt_file: Optional[UploadFile] = File(None),
):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Chưa chọn file video/audio.")

    ext = Path(file.filename).suffix.lower() or ".mp4"
    video_id = uuid.uuid4().hex[:12]
    saved_filename = f"{video_id}{ext}"
    saved_path = UPLOADS_DIR / saved_filename

    with saved_path.open("wb") as out:
        while chunk := await file.read(1024 * 1024):
            out.write(chunk)

    srt_content: Optional[str] = None
    if srt_file and srt_file.filename:
        raw_bytes = await srt_file.read()
        for enc in ("utf-8-sig", "utf-8", "gb18030", "latin-1"):
            try:
                srt_content = raw_bytes.decode(enc)
                break
            except Exception:
                continue

    display_title = title.strip() or Path(file.filename).stem
    if model_size not in ("small", "medium", "large-v3-turbo", "base"):
        model_size = "medium"

    create_video(video_id, display_title, saved_filename, model_size=model_size)

    worker = threading.Thread(
        target=process_video_task,
        args=(video_id, saved_path, model_size, srt_content, translate_online),
        daemon=True,
    )
    worker.start()

    return {"id": video_id, "title": display_title, "status": "queued"}


@app.get("/api/videos/{video_id}")
def api_get_video(video_id: str):
    video = get_video(video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Không tìm thấy video.")
    return video


@app.get("/api/videos/{video_id}/stream")
def api_stream_video(video_id: str):
    video = get_video(video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Không tìm thấy video.")
    path = UPLOADS_DIR / video["filename"]
    if not path.exists():
        raise HTTPException(status_code=404, detail="File video không tồn tại trên ổ cứng.")
    mime, _ = mimetypes.guess_type(str(path))
    return FileResponse(path, media_type=mime or "video/mp4")


@app.delete("/api/videos/{video_id}")
def api_delete_video(video_id: str):
    filename = delete_video(video_id)
    if not filename:
        raise HTTPException(status_code=404, detail="Không tìm thấy video.")
    path = UPLOADS_DIR / filename
    if path.exists():
        try:
            path.unlink()
        except Exception:
            pass
    return {"deleted": video_id}


@app.post("/api/videos/{video_id}/retranslate")
def api_retranslate_video(video_id: str):
    video = get_video(video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Không tìm thấy video.")
    segments = video["segments"]
    missing = [s for s in segments if not s.get("translation")]
    if not missing:
        return {"updated": 0}
    translated = translate_batch_vi([s["text"] for s in missing])
    updated_count = 0
    for seg, tr in zip(missing, translated):
        if tr:
            update_segment(seg["id"], translation=tr)
            updated_count += 1
    return {"updated": updated_count}


@app.patch("/api/segments/{segment_id}")
def api_update_segment(segment_id: int, payload: SegmentUpdate):
    seg = get_segment(segment_id)
    if not seg:
        raise HTTPException(status_code=404, detail="Không tìm thấy câu phụ đề.")
    new_py = None
    new_tokens = None
    if payload.text is not None and payload.text.strip() != seg["text"]:
        new_py, new_tokens = tokenize_with_pinyin(payload.text.strip())
    updated = update_segment(
        segment_id,
        text=payload.text.strip() if payload.text is not None else None,
        pinyin=new_py,
        tokens=new_tokens,
        translation=payload.translation,
        dictation_done=payload.dictation_done,
    )
    return updated


@app.post("/api/shadowing/evaluate")
async def api_evaluate_shadowing(
    segment_id: int = Form(...),
    audio: UploadFile = File(...),
):
    seg = get_segment(segment_id)
    if not seg:
        raise HTTPException(status_code=404, detail="Không tìm thấy câu phụ đề.")

    suffix = Path(audio.filename or "rec.webm").suffix or ".webm"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        content = await audio.read()
        tmp.write(content)
        tmp_path = Path(tmp.name)

    try:
        result = evaluate_shadowing(str(tmp_path), seg["text"])
        prev_best = seg.get("shadowing_score")
        if prev_best is None or result["score"] > prev_best:
            update_segment(segment_id, shadowing_score=result["score"])
        return result
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass


@app.post("/api/shadowing/evaluate-text")
async def api_evaluate_shadowing_text(
    reference_text: str = Form(...),
    audio: UploadFile = File(...),
):
    suffix = Path(audio.filename or "rec.wav").suffix or ".wav"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        content = await audio.read()
        tmp.write(content)
        tmp_path = Path(tmp.name)
    try:
        return evaluate_shadowing(str(tmp_path), reference_text)
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass


@app.get("/api/dict/lookup")
def api_dict_lookup(word: str, online: bool = True):
    if not word.strip():
        raise HTTPException(status_code=400, detail="Thiếu từ cần tra.")
    return dictionary.lookup(word, allow_online_vi=online)


@app.get("/api/vocab")
def api_list_vocab():
    return {"vocab": list_vocab()}


@app.post("/api/vocab")
def api_save_vocab(payload: VocabCreate):
    if not payload.word.strip():
        raise HTTPException(status_code=400, detail="Từ vựng không được để trống.")
    item = save_vocab(
        word=payload.word.strip(),
        pinyin=payload.pinyin.strip(),
        han_viet=payload.han_viet.strip(),
        meaning=payload.meaning.strip(),
        example=payload.example.strip(),
    )
    return item


@app.delete("/api/vocab/{vocab_id}")
def api_delete_vocab(vocab_id: int):
    delete_vocab(vocab_id)
    return {"deleted": vocab_id}


app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")
