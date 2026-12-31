import difflib
import os
import re
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import jieba
from opencc import OpenCC
from pypinyin import Style, pinyin

from .db import save_segments, update_video_status

cc_t2s = OpenCC("t2s")
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
PUNCT_RE = re.compile(r"[^\u4e00-\u9fffa-zA-Z0-9]")

_model_lock = threading.Lock()
_whisper_models: Dict[str, Any] = {}
_active_device_info: Dict[str, str] = {"device": "auto", "compute_type": "auto"}


def get_device_info() -> Dict[str, str]:
    return dict(_active_device_info)


def get_whisper_model(model_size: str = "medium"):
    """Load faster-whisper model with automatic CUDA -> CPU fallback."""
    global _active_device_info
    with _model_lock:
        if model_size in _whisper_models:
            return _whisper_models[model_size]

        from faster_whisper import WhisperModel

        # Try CUDA first (RTX GPU), fallback cleanly to multi-threaded CPU int8
        for device, compute_type in [("cuda", "float16"), ("cpu", "int8")]:
            try:
                kwargs: Dict[str, Any] = {
                    "device": device,
                    "compute_type": compute_type,
                }
                if device == "cpu":
                    kwargs["cpu_threads"] = min(12, os.cpu_count() or 4)
                model = WhisperModel(model_size, **kwargs)
                # Quick smoke-test check: CUDA errors often trigger only at inference if cuDNN is missing,
                # so we store device info and also guard inference below.
                _whisper_models[model_size] = model
                _active_device_info = {"device": device, "compute_type": compute_type}
                return model
            except Exception:
                continue
        raise RuntimeError("Không thể khởi tạo mô hình Whisper trên cả GPU và CPU.")


def _transcribe_safe(audio_path: str, model_size: str, **kwargs):
    """Run transcription, falling back to CPU if CUDA runtime library (e.g. cuDNN) fails."""
    global _active_device_info
    model = get_whisper_model(model_size)
    try:
        segments_gen, info = model.transcribe(audio_path, **kwargs)
        segments = list(segments_gen)
        return segments, info
    except Exception as exc:
        if _active_device_info.get("device") == "cuda":
            from faster_whisper import WhisperModel

            with _model_lock:
                cpu_model = WhisperModel(
                    model_size,
                    device="cpu",
                    compute_type="int8",
                    cpu_threads=min(12, os.cpu_count() or 4),
                )
                _whisper_models[model_size] = cpu_model
                _active_device_info = {"device": "cpu", "compute_type": "int8"}
            segments_gen, info = cpu_model.transcribe(audio_path, **kwargs)
            return list(segments_gen), info
        raise exc


def tokenize_with_pinyin(text: str) -> Tuple[str, List[Dict[str, Any]]]:
    """
    Segment Chinese text with jieba and align accurate contextual Pinyin.
    Returns (full_pinyin_string, tokens_list).
    """
    text = text.strip()
    if not text:
        return "", []

    # Compute contextual pinyin for the whole sentence first for accurate polyphones
    char_pinyins = [item[0] for item in pinyin(text, style=Style.TONE, errors="default")]
    words = list(jieba.cut(text))

    tokens: List[Dict[str, Any]] = []
    full_py_parts: List[str] = []
    cursor = 0

    for w in words:
        w_len = len(w)
        # Slice contextual pinyin if alignment matches, else fallback to word-level pypinyin
        w_pys = char_pinyins[cursor : cursor + w_len]
        cursor += w_len

        has_cjk = bool(CJK_RE.search(w))
        if has_cjk:
            # Join pinyin of CJK chars inside this word
            cjk_pys = []
            for idx, ch in enumerate(w):
                if CJK_RE.match(ch):
                    py_val = w_pys[idx] if idx < len(w_pys) else pinyin(ch, style=Style.TONE)[0][0]
                    cjk_pys.append(py_val)
            word_py = " ".join(cjk_pys)
            tokens.append({"text": w, "pinyin": word_py, "is_cjk": True})
            full_py_parts.append(word_py)
        else:
            tokens.append({"text": w, "pinyin": "", "is_cjk": False})
            if w.strip():
                full_py_parts.append(w.strip())

    full_pinyin = " ".join(full_py_parts)
    # Clean spaces before punctuation
    full_pinyin = re.sub(r"\s+([，。！？、；：,.!?;:])", r"\1", full_pinyin)
    return full_pinyin, tokens


def translate_batch_vi(texts: List[str]) -> List[str]:
    """Batch-translate Chinese lines to Vietnamese via GoogleTranslator (hybrid online step)."""
    if not texts:
        return []
    try:
        from deep_translator import GoogleTranslator

        translator = GoogleTranslator(source="zh-CN", target="vi")
    except Exception:
        return ["" for _ in texts]

    results: List[str] = []
    batch_size = 15
    for i in range(0, len(texts), batch_size):
        chunk = texts[i : i + batch_size]
        joined = "\n".join(t.replace("\n", " ") for t in chunk)
        try:
            translated = translator.translate(joined)
            lines = translated.split("\n") if translated else []
            if len(lines) == len(chunk):
                results.extend([l.strip() for l in lines])
            else:
                # Fallback line-by-line if separator count mismatched
                for item in chunk:
                    try:
                        res = translator.translate(item)
                        results.append(res.strip() if res else "")
                    except Exception:
                        results.append("")
        except Exception:
            results.extend(["" for _ in chunk])
    return results


def parse_srt_file(srt_content: str) -> List[Dict[str, Any]]:
    """Parse standard SRT or WebVTT content into timed segments."""
    content = srt_content.replace("\r\n", "\n").strip()
    if content.startswith("WEBVTT"):
        content = content.split("\n", 1)[-1].strip()
    blocks = re.split(r"\n\s*\n", content)
    time_re = re.compile(
        r"(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{3})"
    )
    parsed = []
    for block in blocks:
        lines = [l.strip() for l in block.split("\n") if l.strip()]
        if not lines:
            continue
        time_line_idx = -1
        m = None
        for idx, line in enumerate(lines):
            m = time_re.search(line)
            if m:
                time_line_idx = idx
                break
        if m is None:
            continue

        def to_sec(h, mi, s, ms):
            hours = int(h.rstrip(":")) if h else 0
            return hours * 3600 + int(mi) * 60 + int(s) + int(ms) / 1000.0

        start = to_sec(m.group(1), m.group(2), m.group(3), m.group(4))
        end = to_sec(m.group(5), m.group(6), m.group(7), m.group(8))
        text_lines = lines[time_line_idx + 1 :]
        text = " ".join(text_lines).strip()
        text = re.sub(r"<[^>]+>", "", text)
        if text:
            parsed.append({"start_time": start, "end_time": end, "text": cc_t2s.convert(text)})
    return parsed


def process_video_task(
    video_id: str,
    video_path: Path,
    model_size: str = "medium",
    srt_content: Optional[str] = None,
    translate_online: bool = True,
) -> None:
    """Background worker: ASR (or SRT) -> Pinyin/Jieba -> Vietnamese translation -> SQLite."""
    try:
        raw_segments: List[Dict[str, Any]] = []
        duration = 0.0

        if srt_content:
            update_video_status(video_id, "processing", 25, "Đang đọc file phụ đề SRT/VTT...")
            raw_segments = parse_srt_file(srt_content)
            if raw_segments:
                duration = raw_segments[-1]["end_time"]
        else:
            update_video_status(
                video_id,
                "processing",
                10,
                f"Đang tải mô hình Whisper ({model_size}) và tách phụ đề tiếng Trung...",
            )
            whisper_segs, info = _transcribe_safe(
                str(video_path),
                model_size=model_size,
                language="zh",
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 400},
                beam_size=5,
                initial_prompt="以下是普通话的对话，请使用简体中文和标准标点符号。",
            )
            duration = float(getattr(info, "duration", 0.0) or 0.0)
            for seg in whisper_segs:
                txt = cc_t2s.convert(seg.text.strip())
                if txt:
                    raw_segments.append(
                        {
                            "start_time": round(float(seg.start), 2),
                            "end_time": round(float(seg.end), 2),
                            "text": txt,
                        }
                    )

        if not raw_segments:
            update_video_status(
                video_id,
                "error",
                0,
                "Không tìm thấy lời thoại tiếng Trung trong video.",
                duration=duration,
            )
            return

        update_video_status(
            video_id,
            "processing",
            65,
            f"Đang tạo Pinyin và tách từ cho {len(raw_segments)} câu...",
            duration=duration,
        )
        processed: List[Dict[str, Any]] = []
        for idx, seg in enumerate(raw_segments):
            py_str, tokens = tokenize_with_pinyin(seg["text"])
            processed.append(
                {
                    "idx": idx,
                    "start_time": seg["start_time"],
                    "end_time": seg["end_time"],
                    "text": seg["text"],
                    "pinyin": py_str,
                    "tokens": tokens,
                    "translation": "",
                }
            )

        if translate_online:
            update_video_status(
                video_id,
                "processing",
                80,
                f"Đang dịch {len(processed)} câu sang tiếng Việt...",
                duration=duration,
            )
            translations = translate_batch_vi([s["text"] for s in processed])
            for s, tr in zip(processed, translations):
                s["translation"] = tr

        save_segments(video_id, processed)
        update_video_status(
            video_id,
            "ready",
            100,
            f"Hoàn tất! Đã tạo {len(processed)} câu phụ đề.",
            duration=duration,
        )
    except Exception as exc:
        update_video_status(video_id, "error", 0, f"Lỗi xử lý: {exc}")


def _clean_chinese(text: str) -> str:
    return "".join(ch for ch in cc_t2s.convert(text) if CJK_RE.match(ch))


def evaluate_shadowing(
    audio_path: str, reference_text: str, model_size: str = "small"
) -> Dict[str, Any]:
    """Transcribe user's shadowing recording offline and grade against reference."""
    # Reuse already-loaded model if available for instant response
    chosen_model = next(iter(_whisper_models.keys()), model_size)

    whisper_segs, _ = _transcribe_safe(
        audio_path,
        model_size=chosen_model,
        language="zh",
        beam_size=5,
        vad_filter=False,
        initial_prompt=reference_text,
    )
    spoken_raw = "".join(s.text.strip() for s in whisper_segs).strip()
    spoken_simp = cc_t2s.convert(spoken_raw)
    spoken_py, _ = tokenize_with_pinyin(spoken_simp)

    ref_chars = list(_clean_chinese(reference_text))
    spk_chars = list(_clean_chinese(spoken_simp))

    ref_py_tone = [p[0] for p in pinyin("".join(ref_chars), style=Style.TONE)] if ref_chars else []
    ref_py_plain = [p[0] for p in pinyin("".join(ref_chars), style=Style.NORMAL)] if ref_chars else []
    spk_py_tone = [p[0] for p in pinyin("".join(spk_chars), style=Style.TONE)] if spk_chars else []
    spk_py_plain = [p[0] for p in pinyin("".join(spk_chars), style=Style.NORMAL)] if spk_chars else []

    if not ref_chars:
        return {
            "score": 100.0,
            "spoken_text": spoken_simp,
            "spoken_pinyin": spoken_py,
            "char_diffs": [],
            "feedback": "Câu này không có chữ Hán để chấm điểm.",
        }

    # Align by syllable (plain pinyin) so homophones and tone errors are accurately mapped
    matcher = difflib.SequenceMatcher(None, ref_py_plain, spk_py_plain)
    char_diffs: List[Dict[str, Any]] = []
    points = 0.0

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for offset in range(i2 - i1):
                r_idx = i1 + offset
                s_idx = j1 + offset
                if ref_chars[r_idx] == spk_chars[s_idx] or ref_py_tone[r_idx] == spk_py_tone[s_idx]:
                    char_diffs.append(
                        {
                            "char": ref_chars[r_idx],
                            "pinyin": ref_py_tone[r_idx],
                            "status": "correct",
                            "spoken": spk_chars[s_idx],
                        }
                    )
                    points += 1.0
                else:
                    # Same syllable, different tone
                    char_diffs.append(
                        {
                            "char": ref_chars[r_idx],
                            "pinyin": ref_py_tone[r_idx],
                            "status": "tone",
                            "spoken": spk_chars[s_idx],
                            "spoken_pinyin": spk_py_tone[s_idx],
                        }
                    )
                    points += 0.65
        elif tag == "replace":
            for r_idx in range(i1, i2):
                char_diffs.append(
                    {
                        "char": ref_chars[r_idx],
                        "pinyin": ref_py_tone[r_idx],
                        "status": "wrong",
                        "spoken": "".join(spk_chars[j1:j2]),
                    }
                )
        elif tag == "delete":
            for r_idx in range(i1, i2):
                char_diffs.append(
                    {
                        "char": ref_chars[r_idx],
                        "pinyin": ref_py_tone[r_idx],
                        "status": "missing",
                        "spoken": "",
                    }
                )

    score = round((points / len(ref_chars)) * 100, 1)
    if not spk_chars:
        feedback = "Chưa nghe rõ giọng nói của bạn. Hãy kiểm tra micro và đọc to hơn nhé."
    elif score >= 90:
        feedback = "Xuất sắc! Phát âm và thanh điệu rất chuẩn."
    elif score >= 75:
        feedback = "Khá tốt! Chú ý các chữ màu vàng (lệch thanh điệu) hoặc màu đỏ."
    elif score >= 50:
        feedback = "Tạm ổn. Hãy nghe chậm lại (0.75x) và nhại lại từng cụm từ."
    else:
        feedback = "Cần luyện thêm câu này. Thử lặp lại câu gốc 2-3 lần rồi đọc theo nhé."

    return {
        "score": score,
        "spoken_text": spoken_simp,
        "spoken_pinyin": spoken_py,
        "char_diffs": char_diffs,
        "feedback": feedback,
    }
