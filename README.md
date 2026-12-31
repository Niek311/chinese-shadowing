# NhaiVideo Studio — Luyện Shadowing & Dictation Tiếng Trung (GitHub Pages + Local AI)

Nền tảng học tiếng Trung qua **video của chính bạn**, chạy trực tiếp trên **GitHub Pages** (không cần server) hoặc kết nối **Local Python Server (GPU)**.

## Tính năng chính
- **Tải video/audio bất kỳ** (MP4, WebM, MKV, MP3, WAV...) hoặc nhập kèm phụ đề `.srt`/`.vtt` có sẵn.
- **4 tùy chọn AI Engine linh hoạt** (đổi ngay trong phần ⚙️ Cài đặt):
  1. **Cloud API — Google Gemini (`gemini-2.5-flash`)**: Tách phụ đề tiếng Trung + dịch tiếng Việt + chấm phát âm trong 1 bước.
  2. **Cloud API — Groq / OpenAI Whisper API**: Tốc độ siêu nhanh (`whisper-large-v3-turbo`).
  3. **Local AI ngay trên trình duyệt (WebGPU / WASM)**: Chạy `Whisper` offline qua `Transformers.js`, không cần API Key.
  4. **Local Python Server (RTX GPU)**: Chạy `start.bat` trên máy tính để dùng `faster-whisper` trên GPU.
- **Shadowing AI**: Lặp câu, chỉnh tốc độ (`0.5x`–`1.5x`), ghi âm giọng đọc, nghe lại song song với bản gốc và chấm điểm từng chữ (xanh: chuẩn, vàng: lệch thanh điệu, đỏ: sai/thiếu).
- **Dictation (Chép chính tả)**: Gõ chữ Hán hoặc Pinyin (có/không dấu đều chấm được), gợi ý từng chữ, lưu tiến độ.
- **Từ điển Hán-Việt & Trung-Anh offline**: Bấm vào bất kỳ chữ Hán nào để xem Pinyin, âm Hán-Việt (9.298 chữ Giản + Phồn thể), nghĩa và lưu vào **Sổ từ vựng** (xuất CSV nhập Anki).
- **100% Offline sau khi xử lý**: Video, phụ đề, sổ từ vựng lưu trực tiếp trong IndexedDB của trình duyệt + Service Worker.

## Cách chạy trên GitHub Pages (1 phút)
1. Tạo một repository mới trên GitHub (ví dụ `nhaivideo-studio`).
2. Đẩy thư mục này lên GitHub:
   ```bash
   git remote add origin https://github.com/<TEN-CUA-BAN>/nhaivideo-studio.git
   git branch -M main
   git push -u origin main
   ```
3. Trên GitHub, vào **Settings → Pages**:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` — Folder: **`/docs`** → bấm **Save**.
4. Sau ~1 phút, mở link `https://<TEN-CUA-BAN>.github.io/nhaivideo-studio/` là dùng được ngay!

## Cách chạy Local trên Windows (tận dụng GPU RTX)
Nhấp đúp vào file `start.bat` — ứng dụng sẽ tự mở tại `http://127.0.0.1:8765`.
Trong phần ⚙️ Cài đặt AI, bạn có thể chọn **Local Python Server** để dùng GPU máy tính.
