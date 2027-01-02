import { StudioDB } from "./db-idb.js?v=30";

/* ==================== State ==================== */
let currentVideo = null;
let currentMediaUrl = null;
let activeSegIdx = 0;
let activeMode = "shadowing"; // shadowing | dictation
let showPinyin = true;
let showVi = true;
let loopSegment = false;
let autoPause = false;
let videoHidden = false;

// HSK 3.0 Video Summary state
let hskFilterLevel = "ALL";
let hskFilterStatus = "all"; // all | new | seen
let vocabDataVersion = 0;
let cachedVideoHsk = { key: null, items: [] };
let hskFilteredCache = [];
let hskRenderedCount = 0;
const HSK_PAGE_SIZE = 100;
const libraryHskCache = new Map();
const zhSegmenter =
  typeof Intl !== "undefined" && Intl.Segmenter
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;
// Dictation state
let dictationInputMode = "hanzi"; // hanzi | pinyin
let dictationHintCount = 0;
let dictErrorCount = 0;
let dictReplayCount = 0;
let showDictHistory = true;
let filterDictHistoryMarked = false;
let filterTranscriptMarked = false;
let dictCtxBefore = 0; // 0..2 sentences before current
let dictCtxAfter = 0;  // 0..2 sentences after current

// Voice recorder (pure offline playback comparison)
let mediaRecorder = null;
let recordedChunks = [];
let recordedUrl = null;
let isRecording = false;

// Connected Manggo vocabulary-counter.json + HSK 3.0
let manggoVocab = {};
let hsk3Map = {};
let hsk3SimpMap = {};
let manggoVocabLoaded = false;
let manggoServerConnected = false;
const MANGGO_LS_KEY = "manggo_vocab_cache_v1";

// Library HSK Popup state
let libHskVideo = null;
let libHskLevel = "ALL";
let libHskStatus = "all";
let libHskFiltered = [];
let libHskRendered = 0;

// Global HSK 3.0 Tracker state
let trackerStatus = "practiced"; // practiced | unpracticed | all
let trackerLevel = "ALL";
let trackerItemsCache = null;
let trackerFiltered = [];
let trackerRendered = 0;

// GitHub Sync settings
const SYNC_LS_KEY = "github_sync_cfg_v1";
function loadSyncCfg() {
  try {
    const raw = localStorage.getItem(SYNC_LS_KEY);
    return {
      repo: "Niek311/chinese-shadowing-sync",
      token: "",
      lastLocalPush: "",
      lastRemoteUpdated: "",
      ...(raw ? JSON.parse(raw) : {}),
    };
  } catch {
    return { repo: "Niek311/chinese-shadowing-sync", token: "", lastLocalPush: "", lastRemoteUpdated: "" };
  }
}
function saveSyncCfg(cfg) {
  try {
    localStorage.setItem(SYNC_LS_KEY, JSON.stringify(cfg));
  } catch {}
}
function formatDateTimeVi(iso) {
  if (!iso) return "Chưa lưu lần nào";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  } catch {
    return iso;
  }
}

/* ==================== Helpers ==================== */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getPinyin(text, withTone = true) {
  if (!text) return "";
  if (window.pinyinPro && typeof window.pinyinPro.pinyin === "function") {
    return window.pinyinPro.pinyin(text, {
      toneType: withTone ? "symbol" : "none",
      nonZh: "consecutive",
    });
  }
  return "";
}

function speakChinese(text) {
  if (!("speechSynthesis" in window) || !text) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "zh-CN";
  u.rate = 0.9;
  window.speechSynthesis.speak(u);
}

/* ==================== Manggo vocabulary-counter.json & HSK 3.0 ==================== */
let savedVocabHandle = null;

function updateVocabBadge(customText = null) {
  const count = Object.keys(manggoVocab).length;
  const label = $("#vocab-sync-label");
  const refreshBtn = $("#btn-refresh-vocab");
  if (label) {
    label.textContent = customText || (count > 0 ? `Từ vựng: ${count}` : "Chọn file vocabulary");
  }
  if (refreshBtn) {
    refreshBtn.classList.toggle("hidden", !savedVocabHandle && !manggoServerConnected);
  }
}

function applyParsedVocabJson(rawText, persistCache = true) {
  const clean = String(rawText || "").replace(/^\uFEFF/, "");
  const parsed = JSON.parse(clean);
  const vocab = parsed.vocabulary || parsed;
  if (!vocab || typeof vocab !== "object") {
    throw new Error("File JSON không đúng định dạng vocabulary-counter.json.");
  }
  manggoVocab = vocab;
  manggoVocabLoaded = true;
  vocabDataVersion++;
  cachedVideoHsk = { key: null, items: [] };
  libraryHskCache.clear();
  if (persistCache) {
    try {
      localStorage.setItem(MANGGO_LS_KEY, JSON.stringify(vocab));
    } catch {}
  }
  updateVocabBadge();
  if ($("#view-library").classList.contains("active")) renderLibrary();
  if (currentVideo) {
    if (activeMode === "hsk") renderVideoHskSummary();
    else updateSubtitleVisibility();
  }
}

async function loadStaticHsk3() {
  try {
    if (Object.keys(hsk3Map).length === 0) {
      const resp = await fetch("./data/hsk3.json");
      if (resp.ok) {
        hsk3Map = await resp.json();
        vocabDataVersion++;
        cachedVideoHsk = { key: null, items: [] };
        libraryHskCache.clear();
        if ($("#view-library").classList.contains("active")) renderLibrary();
        if (currentVideo && activeMode === "hsk") renderVideoHskSummary();
      }
    }
    if (Object.keys(hsk3SimpMap).length === 0) {
      const r2 = await fetch("./data/hsk3-simp.json");
      if (r2.ok) {
        hsk3SimpMap = await r2.json();
        trackerItemsCache = null;
        if ($("#view-hsk-tracker").classList.contains("active")) renderHskTracker();
      }
    }
  } catch {}
}

async function readFromFileHandle(handle, requestPerm = false) {
  if (!handle) return false;
  try {
    const opts = { mode: "read" };
    let perm = await handle.queryPermission(opts);
    if (perm !== "granted" && requestPerm) {
      perm = await handle.requestPermission(opts);
    }
    if (perm !== "granted") return false;
    const file = await handle.getFile();
    applyParsedVocabJson(await file.text(), true);
    return true;
  } catch {
    return false;
  }
}

async function pickVocabularyFile() {
  if (typeof window.showOpenFilePicker === "function") {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [
          {
            description: "Vocabulary JSON (vocabulary-counter.json)",
            accept: { "application/json": [".json"] },
          },
        ],
      });
      if (!handle) return;
      savedVocabHandle = handle;
      await StudioDB.saveVocabFileHandle(handle).catch(() => {});
      await readFromFileHandle(handle, true);
      return;
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
  }
  // Fallback for Firefox / Safari / Mobile
  $("#manggo-json-input").click();
}

async function refreshVocabularyFile() {
  if (savedVocabHandle) {
    const ok = await readFromFileHandle(savedVocabHandle, true);
    if (ok) {
      updateVocabBadge("Đã cập nhật");
      setTimeout(() => updateVocabBadge(), 1000);
      return;
    }
  }
  if (manggoServerConnected) {
    const ok = await loadManggoVocab();
    if (ok) {
      updateVocabBadge("Đã cập nhật");
      setTimeout(() => updateVocabBadge(), 1000);
      return;
    }
  }
  pickVocabularyFile();
}

async function loadManggoVocab() {
  // Always load bundled static HSK 3.0 data (works on GitHub Pages offline!)
  loadStaticHsk3();

  // 1. Try local FastAPI backend if running on localhost
  try {
    const resp = await fetch("/api/manggo-vocab");
    if (resp.ok) {
      const data = await resp.json();
      if (data.hsk && Object.keys(data.hsk).length) hsk3Map = data.hsk;
      if (data.connected && data.vocabulary) {
        manggoVocab = data.vocabulary;
        manggoVocabLoaded = true;
        manggoServerConnected = true;
        vocabDataVersion++;
        cachedVideoHsk = { key: null, items: [] };
        libraryHskCache.clear();
        updateVocabBadge();
        if ($("#view-library").classList.contains("active")) renderLibrary();
        if (currentVideo && activeMode === "hsk") renderVideoHskSummary();
        return true;
      }
    }
  } catch {}

  // 2. Try saved FileSystemFileHandle (GitHub Pages on Chrome/Edge)
  try {
    savedVocabHandle = await StudioDB.getVocabFileHandle();
    if (savedVocabHandle) {
      const ok = await readFromFileHandle(savedVocabHandle, false);
      if (ok) return true;
    }
  } catch {}

  // 3. Fallback to cached vocabulary in localStorage
  try {
    const cached = localStorage.getItem(MANGGO_LS_KEY);
    if (cached) {
      applyParsedVocabJson(cached, false);
      return true;
    }
  } catch {}

  updateVocabBadge();
  return false;
}

function tokenizeWithDict(text) {
  const hasDictWord = (w) => Boolean(manggoVocab[w] || hsk3Map[w]);
  const runs = String(text || "").match(/[\u4e00-\u9fff]+/g) || [];
  const tokens = [];

  for (const run of runs) {
    const chars = Array.from(run);
    let i = 0;
    while (i < chars.length) {
      let matched = null;
      const maxLen = Math.min(4, chars.length - i);
      for (let len = maxLen; len >= 2; len--) {
        const cand = chars.slice(i, i + len).join("");
        if (hasDictWord(cand)) {
          matched = cand;
          break;
        }
      }
      if (matched) {
        tokens.push(matched);
        i += Array.from(matched).length;
      } else {
        const rest = chars.slice(i).join("");
        const segWords = segmentChineseWords(rest);
        const firstSeg = segWords[0] || chars[i];
        if (firstSeg.length >= 2 && hasDictWord(chars[i]) && !hasDictWord(firstSeg)) {
          tokens.push(chars[i]);
          i += 1;
        } else {
          tokens.push(firstSeg);
          i += Array.from(firstSeg).length;
        }
      }
    }
  }
  return tokens;
}

function analyzeSentenceVocab(text) {
  if (!manggoVocabLoaded || !Object.keys(manggoVocab).length) return [];
  const tokens = tokenizeWithDict(text);

  const items = [];
  const seenInSentence = new Set();
  for (const word of tokens) {
    if (!word || seenInSentence.has(word)) continue;
    seenInSentence.add(word);

    const entry = manggoVocab[word] || null;
    const hsk = hsk3Map[word] || entry?.hsk || "";
    items.push({
      word,
      seen: !!entry,
      count: entry?.count || 0,
      hsk: hsk && hsk !== "Non-HSK" ? hsk : "",
      pinyin: entry?.pinyin || getPinyin(word, true),
      han_viet: entry?.han_viet || "",
      meaning: entry?.meaning || "",
    });
  }
  return items;
}

function renderVocabMatchStrip(text) {
  const items = analyzeSentenceVocab(text);
  if (!items.length) return "";
  const seenCount = items.filter((it) => it.seen).length;
  const newCount = items.length - seenCount;

  return `
    <div class="vocab-match-box">
      <div class="vocab-match-title">Từ vựng trong câu · Đã gặp: ${seenCount} · Từ mới: ${newCount}</div>
      <div class="vocab-match-list">
        ${items
          .map((it) => {
            const tip = [
              it.hsk,
              it.pinyin,
              it.han_viet ? `[${it.han_viet.toUpperCase()}]` : "",
              it.meaning,
            ]
              .filter(Boolean)
              .join(" · ");
            const hskHtml = it.hsk
              ? `<span class="vchip-hsk">${escapeHtml(it.hsk)}</span>`
              : "";
            if (it.seen) {
              return `<span class="vchip seen" title="${escapeHtml(tip)}">
                <span>${escapeHtml(it.word)}</span>
                ${hskHtml}
                <span class="vchip-tag">Đã gặp ×${it.count}</span>
              </span>`;
            }
            return `<span class="vchip new-word" title="${escapeHtml(tip || it.pinyin)}">
              <span>${escapeHtml(it.word)}</span>
              ${hskHtml}
              <span class="vchip-tag">Từ mới</span>
            </span>`;
          })
          .join("")}
      </div>
    </div>`;
}

/* ==================== SRT / VTT Parser & Alignment ==================== */
function parseSrtOrVtt(content) {
  const text = (content || "").replace(/\r\n/g, "\n").replace(/^\uFEFF/, "").trim();
  const body = text.startsWith("WEBVTT") ? text.split("\n").slice(1).join("\n") : text;
  const blocks = body.split(/\n\s*\n/);
  const timeRe =
    /(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{3})/;

  const toSec = (h, m, s, ms) =>
    (h ? parseInt(h, 10) : 0) * 3600 +
    parseInt(m, 10) * 60 +
    parseInt(s, 10) +
    parseInt(ms, 10) / 1000;

  const segments = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const tIdx = lines.findIndex((l) => timeRe.test(l));
    if (tIdx === -1) continue;
    const m = lines[tIdx].match(timeRe);
    const lineText = lines
      .slice(tIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!lineText) continue;
    segments.push({
      start_time: Number(toSec(m[1], m[2], m[3], m[4]).toFixed(2)),
      end_time: Number(toSec(m[5], m[6], m[7], m[8]).toFixed(2)),
      text: lineText,
    });
  }
  return segments;
}

function alignZhAndVi(zhSegs, viSegs) {
  if (!viSegs || !viSegs.length) {
    return zhSegs.map((s, idx) => ({
      id: idx + 1,
      idx,
      start_time: s.start_time,
      end_time: s.end_time,
      text: s.text,
      pinyin: getPinyin(s.text, true),
      translation: "",
      dictation_done: false,
    }));
  }

  return zhSegs.map((s, idx) => {
    const tol = 0.35;
    const overlapping = viSegs.filter((v) => {
      const mid = (v.start_time + v.end_time) / 2;
      const overlap = Math.min(s.end_time, v.end_time) - Math.max(s.start_time, v.start_time);
      return overlap > 0.15 || (mid >= s.start_time - tol && mid <= s.end_time + tol);
    });

    let viText = overlapping.map((v) => v.text).join(" ").trim();
    if (!viText && viSegs.length === zhSegs.length) {
      viText = viSegs[idx].text;
    }

    return {
      id: idx + 1,
      idx,
      start_time: s.start_time,
      end_time: s.end_time,
      text: s.text,
      pinyin: getPinyin(s.text, true),
      translation: viText,
      dictation_done: false,
    };
  });
}

/* ==================== Navigation ==================== */
function switchView(viewName) {
  $$(".view").forEach((v) => v.classList.remove("active"));
  $(`#view-${viewName}`).classList.add("active");
  $$(".side-btn[data-view]").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === viewName)
  );
  if (viewName === "library") renderLibrary();
  if (viewName === "mistakes") renderMistakes();
  if (viewName === "hsk-tracker") renderHskTracker(true);
}

function countVideoHskStats(video) {
  if (!video || !Array.isArray(video.segments) || !Object.keys(hsk3Map).length) {
    return null;
  }
  const cacheKey = `${video.id}:${video.segments.length}:${vocabDataVersion}`;
  if (libraryHskCache.has(cacheKey)) {
    return libraryHskCache.get(cacheKey);
  }
  const unique = new Set();
  for (const seg of video.segments) {
    for (const w of tokenizeWithDict(seg.text)) {
      const lvl = hsk3Map[w];
      if (lvl && lvl !== "Non-HSK") unique.add(w);
    }
  }
  let newCount = 0;
  if (manggoVocabLoaded) {
    for (const w of unique) {
      if (!manggoVocab[w]) newCount++;
    }
  }
  const res = { total: unique.size, newCount };
  libraryHskCache.set(cacheKey, res);
  return res;
}

/* ==================== Library View ==================== */
async function renderLibrary() {
  const videos = await StudioDB.listVideos();
  const grid = $("#video-grid");
  const empty = $("#library-empty");

  if (!videos.length) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  grid.innerHTML = videos
    .map((v) => {
      const total = v.segments?.length || 0;
      const done = (v.segments || []).filter((s) => s.dictation_done).length;
      const pct = total ? Math.round((done / total) * 100) : 0;
      const hskStats = countVideoHskStats(v);
      const hskMeta = hskStats
        ? `<span>HSK 3.0: ${hskStats.total} từ${manggoVocabLoaded ? ` (${hskStats.newCount} mới)` : ""}</span>`
        : "";

      return `
      <div class="video-card" data-vid="${v.id}">
        <div class="video-card-head">
          <h3 class="video-card-title">${escapeHtml(v.title)}</h3>
          <span class="tag-badge">${total} câu</span>
        </div>
        <div class="video-meta">
          <span>
            <svg class="ico" style="width:14px;height:14px;" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>
            ${formatTime(v.duration)}
          </span>
          <span>Chính tả: ${done}/${total}</span>
          ${hskMeta}
        </div>
        <div class="progress-bar-wrap">
          <div class="progress-bar-fill" style="width:${pct}%"></div>
        </div>
        <div style="display:flex; gap:6px; margin-top:2px;">
          <button class="btn btn-primary btn-sm" style="flex:1; justify-content:center;" data-open-vid="${v.id}">Bắt đầu luyện</button>
          <button class="btn btn-sm" data-hsk-vid="${v.id}" title="Xem từ vựng HSK 3.0 của video này">
            <svg class="ico" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
            <span>Từ vựng</span>
          </button>
          <button class="btn btn-sm" data-rename-vid="${v.id}" title="Đổi tên video">
            <svg class="ico" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
          <button class="btn btn-danger btn-sm" data-del-vid="${v.id}" title="Xóa video">
            <svg class="ico" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
          </button>
        </div>
      </div>`;
    })
    .join("");

  grid.querySelectorAll("[data-open-vid]").forEach((btn) =>
    btn.addEventListener("click", () => openStudio(btn.dataset.openVid, "shadowing"))
  );
  grid.querySelectorAll("[data-hsk-vid]").forEach((btn) =>
    btn.addEventListener("click", () => openLibraryHskModal(btn.dataset.hskVid))
  );
  grid.querySelectorAll("[data-rename-vid]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const vid = await StudioDB.getVideo(btn.dataset.renameVid);
      if (!vid) return;
      const input = $("#rename-video-input");
      input.value = vid.title || "";
      input.dataset.vidId = vid.id;
      $("#modal-rename-video").classList.add("open");
      input.focus();
      input.select();
    })
  );
  grid.querySelectorAll("[data-del-vid]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      if (!confirm("Xóa bài video này khỏi thư viện?")) return;
      await StudioDB.deleteVideo(btn.dataset.delVid);
      if (currentVideo?.id === btn.dataset.delVid) {
        currentVideo = null;
        $("#studio-workspace").classList.add("hidden");
        $("#studio-empty").classList.remove("hidden");
      }
      renderLibrary();
    })
  );
}

/* ==================== Studio View ==================== */
async function openStudio(videoId, initialMode = "shadowing") {
  const video = await StudioDB.getVideo(videoId);
  if (!video) return;
  // Auto-mark any previously checked sentences that still have errors (unless explicitly unmarked)
  let migratedBookmarks = false;
  for (const s of video.segments || []) {
    if (
      s.bookmarked === undefined &&
      s.dictation_log &&
      Array.isArray(s.dictation_log.chars) &&
      s.dictation_log.chars.some((c) => !c.ok)
    ) {
      s.bookmarked = true;
      migratedBookmarks = true;
    }
  }
  if (migratedBookmarks) {
    StudioDB.updateVideo(video).catch(() => {});
  }

  currentVideo = video;
  activeSegIdx = 0;
  activeMode = initialMode;
  dictErrorCount = 0;
  dictReplayCount = 0;
  $("#dict-stat-errors").textContent = "0";
  $("#dict-stat-replays").textContent = "0";

  if (currentMediaUrl) URL.revokeObjectURL(currentMediaUrl);
  const blob = await StudioDB.getMediaBlob(videoId);
  const player = $("#video-player");
  if (blob) {
    currentMediaUrl = URL.createObjectURL(blob);
    player.src = currentMediaUrl;
  } else {
    player.removeAttribute("src");
  }

  $("#studio-empty").classList.add("hidden");
  $("#studio-workspace").classList.remove("hidden");
  $("#studio-video-title").textContent = video.title;

  $$(".seg-tab").forEach((t) => t.classList.toggle("active", t.dataset.mode === activeMode));
  const isHsk = activeMode === "hsk";
  $("#studio-grid").classList.toggle("hidden", isHsk);
  $("#mode-hsk").classList.toggle("hidden", !isHsk);
  $("#mode-shadowing").classList.toggle("hidden", activeMode !== "shadowing");
  $("#mode-dictation").classList.toggle("hidden", activeMode !== "dictation");

  switchView("studio");
  cachedVideoHsk = { key: null, items: [] };
  renderTranscript();
  renderDictationHistory();
  if (isHsk) renderVideoHskSummary();
  selectSegment(0, false);
}

/* ==================== Per-Video HSK 3.0 Vocabulary Summary ==================== */
const HSK_LEVEL_ORDER = ["HSK 1", "HSK 2", "HSK 3", "HSK 4", "HSK 5", "HSK 6", "HSK 7-9"];

function computeHskForVideo(video) {
  if (!video || !Array.isArray(video.segments) || !video.segments.length) return [];
  const cacheKey = `${video.id}:${video.segments.length}:${vocabDataVersion}`;
  if (cachedVideoHsk.key === cacheKey) {
    return cachedVideoHsk.items;
  }
  const map = new Map();

  video.segments.forEach((seg, segIdx) => {
    const tokens = tokenizeWithDict(seg.text);
    for (const w of tokens) {
      const lvl = hsk3Map[w];
      if (!lvl || lvl === "Non-HSK") continue;
      const existing = map.get(w);
      if (existing) {
        existing.videoCount += 1;
      } else {
        const entry = manggoVocab[w] || null;
        map.set(w, {
          word: w,
          hsk: lvl,
          pinyin: entry?.pinyin || getPinyin(w, true),
          han_viet: entry?.han_viet || "",
          meaning: entry?.meaning || "",
          seen: !!entry,
          vocabCount: entry?.count || 0,
          videoCount: 1,
          firstSegIdx: segIdx,
          example: seg.text,
        });
      }
    }
  });

  const items = Array.from(map.values());
  items.sort((a, b) => {
    const la = HSK_LEVEL_ORDER.indexOf(a.hsk);
    const lb = HSK_LEVEL_ORDER.indexOf(b.hsk);
    if (la !== lb) return la - lb;
    return b.videoCount - a.videoCount;
  });
  cachedVideoHsk = { key: cacheKey, items };
  return items;
}

function computeVideoHskSummary() {
  return computeHskForVideo(currentVideo);
}

async function openLibraryHskModal(videoId) {
  const video = await StudioDB.getVideo(videoId);
  if (!video) return;
  libHskVideo = video;
  libHskLevel = "ALL";
  libHskStatus = "all";
  $("#lib-hsk-title").textContent = `Từ vựng HSK 3.0 · ${video.title}`;
  $("#lib-hsk-search").value = "";
  $$("[data-lib-hsk-status]").forEach((b) =>
    b.classList.toggle("active", b.dataset.libHskStatus === "all")
  );
  $("#modal-lib-hsk").classList.add("open");
  renderLibraryHskModal();
}

function appendNextLibHskPage() {
  const grid = $("#lib-hsk-grid");
  const nextSlice = libHskFiltered.slice(libHskRendered, libHskRendered + HSK_PAGE_SIZE);
  if (!nextSlice.length) return;
  const oldMore = grid.querySelector(".hsk-more-wrap");
  if (oldMore) oldMore.remove();
  grid.insertAdjacentHTML("beforeend", nextSlice.map(buildHskCardHtml).join(""));
  libHskRendered += nextSlice.length;
  const remaining = libHskFiltered.length - libHskRendered;
  if (remaining > 0) {
    grid.insertAdjacentHTML(
      "beforeend",
      `<div class="hsk-more-wrap" style="grid-column:1/-1; text-align:center; padding:8px 0;">
        <button class="btn" data-lib-hsk-more="1">Hiện thêm ${Math.min(HSK_PAGE_SIZE, remaining)} từ (còn ${remaining} từ)</button>
      </div>`
    );
  }
}

function renderLibraryHskModal() {
  if (!libHskVideo) return;
  const allItems = computeHskForVideo(libHskVideo);
  const statusItems = allItems.filter((it) => {
    if (libHskStatus === "new" && it.seen) return false;
    if (libHskStatus === "seen" && !it.seen) return false;
    return true;
  });

  $("#lib-hsk-total-badge").textContent = `${statusItems.length} từ`;
  const levelCounts = {};
  for (const it of statusItems) {
    levelCounts[it.hsk] = (levelCounts[it.hsk] || 0) + 1;
  }
  if (libHskLevel !== "ALL" && !levelCounts[libHskLevel]) {
    libHskLevel = "ALL";
  }

  $("#lib-hsk-level-filters").innerHTML = [
    `<button class="toggle-chip ${libHskLevel === "ALL" ? "active" : ""}" data-lib-hsk-lvl="ALL">Tất cả (${statusItems.length})</button>`,
    ...HSK_LEVEL_ORDER.filter((lvl) => levelCounts[lvl] > 0).map(
      (lvl) =>
        `<button class="toggle-chip ${libHskLevel === lvl ? "active" : ""}" data-lib-hsk-lvl="${lvl}">${lvl} (${levelCounts[lvl]})</button>`
    ),
  ].join("");

  const q = ($("#lib-hsk-search").value || "").trim().toLowerCase();
  libHskFiltered = statusItems.filter((it) => {
    if (libHskLevel !== "ALL" && it.hsk !== libHskLevel) return false;
    if (
      q &&
      !it.word.includes(q) &&
      !(it.pinyin || "").toLowerCase().includes(q) &&
      !(it.meaning || "").toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  const grid = $("#lib-hsk-grid");
  const empty = $("#lib-hsk-empty");
  grid.innerHTML = "";
  libHskRendered = 0;

  if (!libHskFiltered.length) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  appendNextLibHskPage();
}

function buildHskCardHtml(it) {
  const detailParts = [
    it.han_viet ? `[${it.han_viet.toUpperCase()}]` : "",
    it.meaning || "Chưa có nghĩa trong file từ vựng",
  ]
    .filter(Boolean)
    .join(" · ");
  const statusHtml = manggoVocabLoaded
    ? it.seen
      ? `<span class="vchip-tag" style="color:var(--olive);">Đã gặp ×${it.vocabCount}</span>`
      : `<span class="vchip-tag" style="color:var(--terracotta);">Từ mới</span>`
    : "";
  return `<div class="hsk-word-card ${!it.seen && manggoVocabLoaded ? "is-new" : ""}" title="Bấm vào thẻ để xem/ẩn nghĩa">
    <div class="hsk-word-top">
      <div>
        <div class="hsk-word-text">${escapeHtml(it.word)}</div>
        <div style="font-size:0.82rem; font-weight:700; color:var(--ink-500);">${escapeHtml(it.pinyin)}</div>
      </div>
      <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-end;">
        <span class="tag-badge">${escapeHtml(it.hsk)}</span>
        ${statusHtml}
      </div>
    </div>
    <div class="hsk-word-meaning hidden">${escapeHtml(detailParts)}</div>
    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-top:auto; padding-top:2px;">
      <span style="font-size:0.75rem; font-weight:800; color:var(--ink-500);">Video: ×${it.videoCount}</span>
      <div style="display:flex; gap:5px;">
        <button class="btn btn-sm" data-hsk-speak="${escapeHtml(it.word)}" title="Nghe phát âm">Đọc</button>
        <button class="btn btn-sm" data-hsk-jump="${it.firstSegIdx}">Câu #${it.firstSegIdx + 1}</button>
      </div>
    </div>
  </div>`;
}

function appendNextHskPage() {
  const grid = $("#hsk-vocab-grid");
  const nextSlice = hskFilteredCache.slice(hskRenderedCount, hskRenderedCount + HSK_PAGE_SIZE);
  if (!nextSlice.length) return;
  const oldMore = grid.querySelector(".hsk-more-wrap");
  if (oldMore) oldMore.remove();

  grid.insertAdjacentHTML("beforeend", nextSlice.map(buildHskCardHtml).join(""));
  hskRenderedCount += nextSlice.length;

  const remaining = hskFilteredCache.length - hskRenderedCount;
  if (remaining > 0) {
    grid.insertAdjacentHTML(
      "beforeend",
      `<div class="hsk-more-wrap" style="grid-column:1/-1; text-align:center; padding:8px 0;">
        <button class="btn" data-hsk-load-more="1">Hiện thêm ${Math.min(HSK_PAGE_SIZE, remaining)} từ (còn ${remaining} từ)</button>
      </div>`
    );
  }
}

function renderVideoHskSummary() {
  if (!currentVideo) return;
  const allItems = computeVideoHskSummary();

  // Filter by status (all / new / seen) FIRST so HSK 1..7-9 counts update dynamically!
  const statusItems = allItems.filter((it) => {
    if (hskFilterStatus === "new" && it.seen) return false;
    if (hskFilterStatus === "seen" && !it.seen) return false;
    return true;
  });

  $("#hsk-total-badge").textContent = `${statusItems.length} từ`;

  const levelCounts = {};
  for (const it of statusItems) {
    levelCounts[it.hsk] = (levelCounts[it.hsk] || 0) + 1;
  }
  if (hskFilterLevel !== "ALL" && !levelCounts[hskFilterLevel]) {
    hskFilterLevel = "ALL";
  }

  const filtersEl = $("#hsk-level-filters");
  filtersEl.innerHTML = [
    `<button class="toggle-chip ${hskFilterLevel === "ALL" ? "active" : ""}" data-hsk-lvl="ALL">Tất cả (${statusItems.length})</button>`,
    ...HSK_LEVEL_ORDER.filter((lvl) => levelCounts[lvl] > 0).map(
      (lvl) =>
        `<button class="toggle-chip ${hskFilterLevel === lvl ? "active" : ""}" data-hsk-lvl="${lvl}">${lvl} (${levelCounts[lvl]})</button>`
    ),
  ].join("");

  // Filter by selected level & search query
  const q = ($("#hsk-search").value || "").trim().toLowerCase();
  hskFilteredCache = statusItems.filter((it) => {
    if (hskFilterLevel !== "ALL" && it.hsk !== hskFilterLevel) return false;
    if (
      q &&
      !it.word.includes(q) &&
      !(it.pinyin || "").toLowerCase().includes(q) &&
      !(it.meaning || "").toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  const grid = $("#hsk-vocab-grid");
  const empty = $("#hsk-vocab-empty");
  grid.innerHTML = "";
  hskRenderedCount = 0;

  if (!hskFilteredCache.length) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  appendNextHskPage();
}

/* ==================== Dictation History Panel (Under Left Player) ==================== */
function renderDictationHistoryHtml(chars) {
  if (!Array.isArray(chars) || !chars.length) return "";
  // Group contiguous ok chars and contiguous wrong chars for super clean inline diff
  const groups = [];
  for (const c of chars) {
    const prev = groups[groups.length - 1];
    if (prev && prev.ok === c.ok) {
      prev.items.push(c);
    } else {
      groups.push({ ok: c.ok, items: [c] });
    }
  }
  return groups
    .map((g) => {
      if (g.ok) {
        return `<span class="dh-ok">${escapeHtml(g.items.map((x) => x.char).join(""))}</span>`;
      }
      const typedStr = g.items.map((x) => x.typed || "_").join("");
      const rightStr = g.items.map((x) => x.char).join("");
      return `<span class="dh-wrong" title="Bạn gõ">${escapeHtml(typedStr)}</span><span class="dh-fix" title="Đáp án đúng">${escapeHtml(rightStr)}</span>`;
    })
    .join("");
}

function renderDictationHistory() {
  const card = $("#dict-history-card");
  if (!card) return;
  if (!currentVideo || activeMode !== "dictation") {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");

  const checkedSegs = currentVideo.segments
    .map((seg, idx) => ({ seg, idx }))
    .filter(({ seg }) =>
      filterDictHistoryMarked
        ? !!seg.bookmarked
        : Boolean(seg.dictation_log || seg.dictation_done)
    );

  $("#dict-history-count").textContent = String(checkedSegs.length);
  const listEl = $("#dict-history-list");
  $("#btn-toggle-dict-history").textContent = showDictHistory ? "Ẩn" : "Hiện";

  if (!showDictHistory) {
    listEl.classList.add("hidden");
    return;
  }
  listEl.classList.remove("hidden");

  if (!checkedSegs.length) {
    listEl.innerHTML = `<div style="font-size:0.84rem; color:var(--ink-500); font-weight:700; text-align:center; padding:14px 6px;">${
      filterDictHistoryMarked
        ? "Chưa có câu nào được đánh dấu cần nghe lại."
        : "Chưa có câu nào được kiểm tra chính tả."
    }</div>`;
    return;
  }

  listEl.innerHTML = checkedSegs
    .map(({ seg, idx }) => {
      const log = seg.dictation_log;
      let lineHtml = "";
      let statusLabel = "";
      if (log && Array.isArray(log.chars)) {
        lineHtml = renderDictationHistoryHtml(log.chars);
        const hasErr = log.chars.some((c) => !c.ok);
        statusLabel = !hasErr
          ? `<span style="color:var(--olive);">100%</span>`
          : seg.dictation_done
          ? `<span style="color:var(--olive);">Đã sửa đúng</span>`
          : `<span style="color:var(--terracotta);">Có lỗi</span>`;
      } else if (seg.dictation_done) {
        lineHtml = `<span class="dh-ok">${escapeHtml(seg.text)}</span>`;
        statusLabel = `<span style="color:var(--olive);">100%</span>`;
      } else {
        lineHtml = `<span style="color:var(--ink-700);">${escapeHtml(seg.text)}</span>`;
        statusLabel = `<span style="color:var(--ink-500);">Chưa chép</span>`;
      }

      return `
      <div class="dh-item ${idx === activeSegIdx ? "active" : ""}" data-dh-idx="${idx}">
        <div class="dh-meta">
          <div style="display:flex; align-items:center; gap:6px;">
            <span>Câu #${idx + 1}</span>
            ${seg.bookmarked ? `<span class="bookmark-tag">Nghe lại</span>` : ""}
          </div>
          ${statusLabel}
        </div>
        <div class="dh-sentence">${lineHtml}</div>
      </div>`;
    })
    .join("");

  listEl.querySelectorAll(".dh-item").forEach((el) =>
    el.addEventListener("click", () => selectSegment(Number(el.dataset.dhIdx), true))
  );
  const activeEl = listEl.querySelector(".dh-item.active");
  if (activeEl) {
    activeEl.scrollIntoView({ block: "nearest" });
  }
}

function updateBookmarkUI() {
  if (!currentVideo || !currentVideo.segments.length) return;
  const seg = currentVideo.segments[activeSegIdx];
  const isMarked = !!seg?.bookmarked;
  const markedCount = currentVideo.segments.filter((s) => s.bookmarked).length;

  for (const id of ["#btn-bookmark-seg", "#btn-dict-bookmark"]) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle("marked", isMarked);
    const span = btn.querySelector("span");
    if (span) span.textContent = isMarked ? "Đã đánh dấu" : "Nghe lại";
  }

  const dhBtn = $("#btn-filter-dh-marked");
  if (dhBtn) {
    dhBtn.textContent = `Cần nghe lại (${markedCount})`;
    dhBtn.classList.toggle("marked", filterDictHistoryMarked);
  }
  const trBtn = $("#btn-filter-tr-marked");
  if (trBtn) {
    trBtn.textContent = `Cần nghe lại (${markedCount})`;
    trBtn.classList.toggle("marked", filterTranscriptMarked);
  }
}

async function toggleBookmarkCurrentSeg() {
  if (!currentVideo || !currentVideo.segments.length) return;
  const seg = currentVideo.segments[activeSegIdx];
  seg.bookmarked = !seg.bookmarked;
  await StudioDB.updateVideo(currentVideo);
  updateBookmarkUI();
  renderTranscript();
  renderDictationHistory();
}

function renderTranscript() {
  if (!currentVideo) return;
  const list = $("#transcript-list");
  const rows = currentVideo.segments
    .map((seg, idx) => ({ seg, idx }))
    .filter(({ seg }) => !filterTranscriptMarked || seg.bookmarked);

  if (!rows.length) {
    list.innerHTML = `<div style="font-size:0.84rem; color:var(--ink-500); font-weight:700; text-align:center; padding:18px 8px;">Chưa có câu nào được đánh dấu cần nghe lại.</div>`;
    return;
  }

  list.innerHTML = rows
    .map(
      ({ seg, idx }) => `
      <div class="seg-item ${idx === activeSegIdx ? "active" : ""}" data-seg-idx="${idx}">
        <div class="seg-header">
          <span>#${idx + 1} · ${formatTime(seg.start_time)} – ${formatTime(seg.end_time)}</span>
          <div style="display:flex; gap:6px; align-items:center;">
            ${seg.bookmarked ? `<span class="bookmark-tag">Nghe lại</span>` : ""}
            ${seg.dictation_done ? `<span class="badge-done">Đã chép</span>` : ""}
          </div>
        </div>
        <div class="seg-hanzi">${escapeHtml(seg.text)}</div>
        ${showPinyin && seg.pinyin ? `<div class="seg-py">${escapeHtml(seg.pinyin)}</div>` : ""}
        ${showVi && seg.translation ? `<div class="seg-vi">${escapeHtml(seg.translation)}</div>` : ""}
      </div>`
    )
    .join("");

  list.querySelectorAll(".seg-item").forEach((el) => {
    el.addEventListener("click", () => selectSegment(Number(el.dataset.segIdx), true));
  });
}

function getActivePlayRange() {
  if (!currentVideo || !currentVideo.segments.length) {
    return { startIdx: 0, endIdx: 0, start: 0, end: 0 };
  }
  const maxIdx = currentVideo.segments.length - 1;
  const before = activeMode === "dictation" ? dictCtxBefore : 0;
  const after = activeMode === "dictation" ? dictCtxAfter : 0;
  const startIdx = Math.max(0, activeSegIdx - before);
  const endIdx = Math.min(maxIdx, activeSegIdx + after);
  return {
    startIdx,
    endIdx,
    start: currentVideo.segments[startIdx].start_time,
    end: currentVideo.segments[endIdx].end_time,
  };
}

function updateCtxRangeLabel() {
  const el = $("#dict-ctx-range");
  if (!el || !currentVideo || !currentVideo.segments.length) return;
  const r = getActivePlayRange();
  const count = r.endIdx - r.startIdx + 1;
  el.textContent =
    count > 1 ? `Câu #${r.startIdx + 1} → #${r.endIdx + 1} (${count} câu)` : "Chỉ câu hiện tại";
}

function updateSubtitleVisibility() {
  if (!currentVideo || !currentVideo.segments.length) return;
  const seg = currentVideo.segments[activeSegIdx];
  const hideSubInDict = activeMode === "dictation";
  $("#live-pinyin").textContent = !hideSubInDict && showPinyin ? seg.pinyin : "";
  $("#live-vi").textContent = showVi ? seg.translation || "" : "";
  $("#dict-vi-hint").textContent = showVi && seg.translation ? `Nghĩa gợi ý: ${seg.translation}` : "";
}

function selectSegment(idx, autoPlay = true) {
  if (!currentVideo || !currentVideo.segments.length) return;
  activeSegIdx = Math.max(0, Math.min(idx, currentVideo.segments.length - 1));
  const seg = currentVideo.segments[activeSegIdx];

  $("#studio-seg-counter").textContent = `(Câu ${activeSegIdx + 1}/${currentVideo.segments.length})`;

  const hideSubInDict = activeMode === "dictation";
  $("#live-hanzi").textContent = hideSubInDict ? "•••••" : seg.text;
  $("#live-pinyin").textContent = !hideSubInDict && showPinyin ? seg.pinyin : "";
  $("#live-vi").textContent = showVi ? seg.translation || "" : "";

  $$(".seg-item").forEach((el) => {
    const isAct = Number(el.dataset.segIdx) === activeSegIdx;
    el.classList.toggle("active", isAct);
    if (isAct && activeMode === "shadowing") {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  });

  // Dictation reset for current sentence
  dictationHintCount = 0;
  $("#dict-seg-label").textContent = `Câu ${activeSegIdx + 1} / ${currentVideo.segments.length}${seg.dictation_done ? " · Hoàn thành" : ""}`;
  const vocabStats = analyzeSentenceVocab(seg.text);
  if (vocabStats.length) {
    const sCnt = vocabStats.filter((x) => x.seen).length;
    const nCnt = vocabStats.length - sCnt;
    $("#dict-vocab-preview").textContent = `Kho từ vựng: ${sCnt} từ đã gặp · ${nCnt} từ mới`;
  } else {
    $("#dict-vocab-preview").textContent = "";
  }
  $("#dict-vi-hint").textContent = showVi && seg.translation ? `Nghĩa gợi ý: ${seg.translation}` : "";
  $("#dict-input").value = "";
  $("#dict-result").textContent = "Hãy bắt đầu nghe và gõ lại câu bạn nghe được.";
  const doneCount = currentVideo.segments.filter((s) => s.dictation_done).length;
  $("#dict-progress-text").textContent = `${doneCount} / ${currentVideo.segments.length} câu đã hoàn thành`;

  // Highlight active item in Dictation History
  updateBookmarkUI();
  if (activeMode === "dictation") {
    renderDictationHistory();
    updateCtxRangeLabel();
  }

  if (autoPlay) playCurrentSegment();
}

function playCurrentSegment(rateOverride = null, countReplay = false) {
  if (!currentVideo || !currentVideo.segments.length) return;
  const player = $("#video-player");
  const range = getActivePlayRange();
  player.playbackRate = rateOverride ?? Number($("#speed-select").value || 1);
  player.currentTime = Math.max(0, range.start);
  player.play().catch(() => {});
  if (countReplay || activeMode === "dictation") {
    dictReplayCount++;
    $("#dict-stat-replays").textContent = String(dictReplayCount);
  }
}

/* ==================== Video Sync & Scrubber ==================== */
function setupVideoSync() {
  const player = $("#video-player");
  const scrubber = $("#audio-scrubber");
  const timeLabel = $("#audio-time-label");
  const playBtn = $("#btn-strip-play");
  const playIco = $("#strip-play-ico");

  const setPlayIcon = (playing) => {
    playIco.innerHTML = playing
      ? '<rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none"/>'
      : '<polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/>';
  };

  player.addEventListener("play", () => setPlayIcon(true));
  player.addEventListener("pause", () => setPlayIcon(false));
  playBtn.addEventListener("click", () => (player.paused ? player.play() : player.pause()));

  scrubber.addEventListener("input", () => {
    if (player.duration) {
      player.currentTime = (Number(scrubber.value) / 100) * player.duration;
    }
  });

  player.addEventListener("timeupdate", () => {
    const dur = player.duration || currentVideo?.duration || 0;
    const t = player.currentTime || 0;
    timeLabel.textContent = `${formatTime(t)} / ${formatTime(dur)}`;
    if (dur > 0) scrubber.value = String((t / dur) * 100);

    if (!currentVideo || !currentVideo.segments.length) return;
    const range = getActivePlayRange();

    if (range.end > 0 && t >= range.end) {
      if (loopSegment) {
        player.currentTime = Math.max(0, range.start);
        player.play().catch(() => {});
        return;
      }
      if (autoPause || activeMode === "dictation") {
        player.pause();
        return;
      }
    }

    if (!loopSegment && activeMode === "shadowing") {
      const foundIdx = currentVideo.segments.findIndex(
        (s) => t >= s.start_time && t < s.end_time
      );
      if (foundIdx !== -1 && foundIdx !== activeSegIdx) {
        selectSegment(foundIdx, false);
      }
    }
  });
}

/* ==================== Shadowing Mic Recorder ==================== */
async function toggleRecording() {
  const btn = $("#btn-record");
  const label = $("#record-btn-label");
  const statusEl = $("#record-status");

  if (!isRecording) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordedChunks = [];
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordedChunks.push(e.data);
      };
      mediaRecorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || "audio/webm" });
        if (recordedUrl) URL.revokeObjectURL(recordedUrl);
        recordedUrl = URL.createObjectURL(blob);
        const audioEl = $("#user-audio-player");
        audioEl.src = recordedUrl;
        audioEl.classList.remove("hidden");
        statusEl.textContent = "Đã ghi âm xong. Bấm phát để nghe lại đối chiếu.";
      };
      mediaRecorder.start();
      isRecording = true;
      btn.classList.add("recording");
      label.textContent = "Dừng ghi âm";
      statusEl.textContent = "Đang ghi âm...";
      $("#video-player").pause();
    } catch (err) {
      statusEl.textContent = "Không truy cập được micro: " + err.message;
    }
  } else {
    mediaRecorder?.stop();
    isRecording = false;
    btn.classList.remove("recording");
    label.textContent = "Ghi âm đọc theo";
  }
}

/* ==================== Dictation Checking ==================== */
function normalizePlain(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

function lcsMatch(refArr, userArr) {
  const n = refArr.length;
  const m = userArr.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (refArr[i] === userArr[j]) dp[i][j] = 1 + dp[i + 1][j + 1];
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const refToUser = new Map();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (refArr[i] === userArr[j]) {
      refToUser.set(i, j);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return refToUser;
}

function segmentChineseWords(text) {
  if (zhSegmenter) {
    return Array.from(zhSegmenter.segment(text))
      .map((s) => Array.from(s.segment).filter((c) => /[\u4e00-\u9fff]/.test(c)).join(""))
      .filter(Boolean);
  }
  const only = Array.from(text).filter((c) => /[\u4e00-\u9fff]/.test(c)).join("");
  return only ? [only] : [];
}

async function checkDictation() {
  if (!currentVideo) return;
  const seg = currentVideo.segments[activeSegIdx];
  const userInput = $("#dict-input").value.trim();
  const resultEl = $("#dict-result");

  const refCjk = Array.from(seg.text).filter((c) => /[\u4e00-\u9fff]/.test(c));
  if (!refCjk.length) return;

  let correctCount = 0;
  let chipsHtml = "";
  const charStatus = []; // { char, ok, typed }

  if (dictationInputMode === "hanzi") {
    const userCjk = Array.from(userInput).filter((c) => /[\u4e00-\u9fff]/.test(c));
    const matches = lcsMatch(refCjk, userCjk);
    // Map unmatched user chars to nearest unmatched ref positions so misheard chars still display
    const usedUser = new Set(matches.values());
    const leftoverUser = userCjk.filter((_, idx) => !usedUser.has(idx));
    let leftoverIdx = 0;

    chipsHtml = refCjk
      .map((ch, i) => {
        const ok = matches.has(i);
        const py = getPinyin(ch, true);
        let typed = "";
        if (ok) {
          correctCount++;
          typed = ch;
        } else {
          // Only assign leftover user char if lengths roughly match; otherwise user skipped/couldn't hear it
          if (userCjk.length >= refCjk.length && leftoverIdx < leftoverUser.length) {
            typed = leftoverUser[leftoverIdx++];
          } else {
            typed = "";
          }
        }
        charStatus.push({ char: ch, ok, typed });
        return `<div class="diff-chip ${ok ? "correct" : "wrong"}">
          <span style="font-size:0.72rem;">${ok ? py : "?"}</span>
          <span style="font-size:1.2rem;">${ok ? ch : typed || "_"}</span>
        </div>`;
      })
      .join("");
  } else {
    const refSyllables = window.pinyinPro
      ? window.pinyinPro.pinyin(refCjk.join(""), { type: "array", toneType: "none" })
      : refCjk;
    const refNorm = refSyllables.map((s) => normalizePlain(s));
    const userWords = userInput
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z\s]/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((s) => normalizePlain(s));

    const matches = lcsMatch(refNorm, userWords);
    const usedUser = new Set(matches.values());
    const leftoverUser = userWords.filter((_, idx) => !usedUser.has(idx));
    let leftoverIdx = 0;

    chipsHtml = refCjk
      .map((ch, i) => {
        const ok = matches.has(i);
        const py = getPinyin(ch, true);
        let typed = "";
        if (ok) {
          correctCount++;
          typed = refNorm[i];
        } else if (userWords.length >= refNorm.length && leftoverIdx < leftoverUser.length) {
          typed = leftoverUser[leftoverIdx++];
        }
        charStatus.push({ char: ch, ok, typed });
        return `<div class="diff-chip ${ok ? "correct" : "wrong"}">
          <span style="font-size:0.76rem;">${ok ? py : typed || "_"}</span>
          <span style="font-size:1.15rem;">${ok ? ch : "?"}</span>
        </div>`;
      })
      .join("");
  }

  // Extract wrong words using the exact same dictionary-guided segmentation (HSK 3.0 + vocabulary-counter.json)
  const wrongPhrases = [];
  if (correctCount < refCjk.length) {
    const dictTokens = tokenizeWithDict(seg.text);
    const seenWrong = new Set();
    let cjkCursor = 0;

    for (const w of dictTokens) {
      const len = Array.from(w).length;
      const slice = charStatus.slice(cjkCursor, cjkCursor + len);
      cjkCursor += len;
      if (slice.some((s) => !s.ok) && !seenWrong.has(w)) {
        seenWrong.add(w);
        wrongPhrases.push({ word: w, slice });
      }
    }
  }

  const allCorrect = correctCount === refCjk.length;
  if (!allCorrect) {
    dictErrorCount += refCjk.length - correctCount;
    $("#dict-stat-errors").textContent = String(dictErrorCount);
  }

  // Check if user just correctly heard any phrase currently in the Mistakes list
  const existingMistakes = await StudioDB.listMistakes();
  const refStr = refCjk.join("");
  const wrongWordSet = new Set(wrongPhrases.map((p) => p.word));
  const recalledMistakes = [];

  for (const m of existingMistakes) {
    if (!m.word || wrongWordSet.has(m.word)) continue;
    let pos = refStr.indexOf(m.word);
    let matchedCorrectly = false;
    while (pos !== -1) {
      const slice = charStatus.slice(pos, pos + m.word.length);
      if (slice.length === m.word.length && slice.every((s) => s.ok)) {
        matchedCorrectly = true;
        break;
      }
      pos = refStr.indexOf(m.word, pos + 1);
    }
    if (matchedCorrectly) {
      const updated = await StudioDB.recordMistakeCorrect(m.word).catch(() => null);
      if (updated) recalledMistakes.push(updated);
    }
  }

  const saveMistakesHtml = wrongPhrases.length
    ? `<div class="save-mistake-bar">
        <span style="font-weight:800; color:var(--ink-500);">Thêm vào Từ sai:</span>
        ${wrongPhrases
          .map(
            (p, idx) =>
              `<button class="btn btn-sm" data-add-wrong-idx="${idx}">+ ${escapeHtml(p.word)} (${escapeHtml(getPinyin(p.word, true))})</button>`
          )
          .join("")}
      </div>`
    : "";

  const recallHtml = recalledMistakes.length
    ? `<div class="recall-banner" id="recall-banner">
        <div style="font-weight:800; color:#3f4b21; font-size:0.84rem;">
          Bạn đã nghe đúng từ từng sai — chọn giữ lại hay xóa khỏi danh sách Từ sai:
        </div>
        ${recalledMistakes
          .map(
            (rm) => `
          <div class="recall-row" data-recall-word="${escapeHtml(rm.word)}">
            <div>
              <strong style="font-size:1.05rem;">${escapeHtml(rm.word)}</strong>
              <span style="color:var(--ink-500); font-weight:700; margin-left:4px;">(${escapeHtml(rm.pinyin)})</span>
              <span style="color:#3f4b21; font-weight:800; margin-left:6px;">Đúng lại ${rm.correctCount} lần</span>
              <span style="color:var(--ink-500); font-weight:700;">/ Sai ${rm.wrongCount} lần</span>
            </div>
            <div style="display:flex; gap:6px;">
              <button class="btn btn-sm btn-primary" data-remove-recalled="${escapeHtml(rm.word)}">Xóa khỏi Từ sai</button>
              <button class="btn btn-sm" data-keep-recalled="${escapeHtml(rm.word)}">Giữ lại</button>
            </div>
          </div>`
          )
          .join("")}
      </div>`
    : "";

  const vocabStripHtml = renderVocabMatchStrip(seg.text);

  resultEl.innerHTML = `
    <div style="font-weight:800; color:${allCorrect ? "var(--olive)" : "var(--terracotta)"};">
      ${allCorrect ? "Chính xác 100%." : `Đúng ${correctCount} / ${refCjk.length} chữ`}
    </div>
    <div class="diff-chars">${chipsHtml}</div>
    ${vocabStripHtml}
    ${saveMistakesHtml}
    ${recallHtml}
  `;

  resultEl.querySelectorAll("[data-add-wrong-idx]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const p = wrongPhrases[Number(btn.dataset.addWrongIdx)];
      if (!p) return;
      const allBlank = p.slice.every((s) => !s.typed);
      const typedStr = allBlank
        ? "(không nghe được)"
        : dictationInputMode === "pinyin"
        ? p.slice.map((s) => s.typed || "_").join(" ")
        : p.slice.map((s) => s.typed || "_").join("");
      await StudioDB.recordMistake({
        word: p.word,
        pinyin: getPinyin(p.word, true),
        typed: typedStr,
        sentence: seg.text,
        translation: seg.translation || "",
        videoId: currentVideo.id,
        videoTitle: currentVideo.title,
        segIdx: activeSegIdx,
      });
      btn.disabled = true;
      btn.textContent = `Đã lưu ${p.word}`;
    })
  );

  resultEl.querySelectorAll("[data-remove-recalled]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const w = btn.dataset.removeRecalled;
      await StudioDB.deleteMistake(w);
      const row = resultEl.querySelector(`[data-recall-word="${CSS.escape(w)}"]`);
      if (row) {
        row.innerHTML = `<span style="color:#3f4b21; font-weight:700;">Đã xóa <strong>${escapeHtml(w)}</strong> khỏi danh sách Từ sai.</span>`;
      }
    })
  );
  resultEl.querySelectorAll("[data-keep-recalled]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const w = btn.dataset.keepRecalled;
      const row = resultEl.querySelector(`[data-recall-word="${CSS.escape(w)}"]`);
      if (row) {
        row.innerHTML = `<span style="color:var(--ink-500); font-weight:700;">Đã giữ lại <strong>${escapeHtml(w)}</strong> để tiếp tục ôn tập.</span>`;
      }
    })
  );

  // Always save the latest dictation attempt for this sentence (1 record per actual sentence)
  seg.dictation_log = {
    chars: charStatus.map((s) => ({ char: s.char, ok: s.ok, typed: s.typed })),
  };
  seg.dictation_done = allCorrect;
  if (!allCorrect) {
    seg.bookmarked = true;
  } else if (seg.bookmarked) {
    seg.bookmarked = false;
  }
  await StudioDB.updateVideo(currentVideo);
  updateBookmarkUI();
  renderTranscript();
  renderDictationHistory();
  const doneCount = currentVideo.segments.filter((s) => s.dictation_done).length;
  $("#dict-progress-text").textContent = `${doneCount} / ${currentVideo.segments.length} câu đã hoàn thành`;
  $("#dict-seg-label").textContent = `Câu ${activeSegIdx + 1} / ${currentVideo.segments.length}${allCorrect ? " · Hoàn thành" : ""}`;
}

/* ==================== Mistakes View (Từ nghe sai) ==================== */
async function renderMistakes() {
  const list = await StudioDB.listMistakes();
  $("#mistakes-count-badge").textContent = String(list.length);
  const q = ($("#mistakes-search").value || "").trim().toLowerCase();
  const filtered = list.filter(
    (m) =>
      !q ||
      m.word.includes(q) ||
      (m.pinyin || "").toLowerCase().includes(q) ||
      (m.examples || []).some(
        (ex) =>
          (ex.sentence || "").includes(q) ||
          (ex.translation || "").toLowerCase().includes(q)
      )
  );

  const grid = $("#mistakes-grid");
  const empty = $("#mistakes-empty");

  if (!filtered.length) {
    grid.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  const jumpToClip = async (videoId, segIdx) => {
    const vid = await StudioDB.getVideo(videoId);
    if (!vid) {
      alert("Video này đã bị xóa khỏi thư viện.");
      return;
    }
    await openStudio(videoId);
    selectSegment(segIdx, true);
  };

  grid.innerHTML = filtered
    .map((m, cardIdx) => {
      const hist = m.typedHistory || (m.lastTyped ? { [m.lastTyped]: m.wrongCount || 1 } : {});
      const variantEntries = Object.entries(hist).sort((a, b) => b[1] - a[1]);
      const variantsHtml = variantEntries.length
        ? `<div class="mistake-variants">
            ${variantEntries
              .map(([k, cnt], vIdx) => {
                const isMissed = k === "(không nghe được)";
                const label = isMissed ? "Không nghe được" : k;
                return `<button class="variant-chip ${isMissed ? "missed" : ""}" data-card-idx="${cardIdx}" data-var-key="${escapeHtml(k)}" title="Bấm để quay lại đoạn video nghe sai">${escapeHtml(label)} ×${cnt}</button>`;
              })
              .join("")}
          </div>
          <div class="variant-picker hidden" data-picker-for="${cardIdx}"></div>`
        : "";
      return `
      <div class="mistake-card">
        <div class="mistake-top">
          <div>
            <div class="mistake-word">${escapeHtml(m.word)}</div>
            <div style="color:var(--ink-500); font-weight:800; font-size:0.86rem; margin-top:2px;">${escapeHtml(m.pinyin)}</div>
          </div>
          <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-end;">
            <span class="mistake-count">Sai ${m.wrongCount} lần</span>
            <span class="mistake-correct-badge">Đúng lại ${m.correctCount || 0} lần</span>
          </div>
        </div>
        ${variantsHtml}
        <div style="display:flex; gap:6px; margin-top:2px;">
          <button class="btn btn-sm" data-speak-mistake="${escapeHtml(m.word)}">
            <svg class="ico" viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
            <span>Đọc</span>
          </button>
          <button class="btn btn-sm" style="margin-left:auto;" data-done-mistake="${escapeHtml(m.word)}">Đã thuộc</button>
        </div>
      </div>`;
    })
    .join("");

  grid.querySelectorAll("[data-speak-mistake]").forEach((b) =>
    b.addEventListener("click", () => speakChinese(b.dataset.speakMistake))
  );
  grid.querySelectorAll("[data-done-mistake]").forEach((b) =>
    b.addEventListener("click", async () => {
      await StudioDB.deleteMistake(b.dataset.doneMistake);
      renderMistakes();
    })
  );
  grid.querySelectorAll(".variant-chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      const cardIdx = Number(chip.dataset.cardIdx);
      const varKey = chip.dataset.varKey;
      const m = filtered[cardIdx];
      if (!m) return;

      // Get exact occurrences for this variant (fallback to legacy examples[0] for older entries)
      let sources = m.variantSources?.[varKey] || [];
      if (!sources.length && m.examples?.[0]?.videoId) {
        sources = [
          {
            videoId: m.examples[0].videoId,
            videoTitle: m.examples[0].videoTitle || "Video",
            segIdx: m.examples[0].segIdx ?? 0,
            count: 1,
          },
        ];
      }
      if (!sources.length) {
        alert("Mục này được thêm thủ công nên không gắn với đoạn video nào.");
        return;
      }

      // 1 clip -> jump straight back to that exact sentence!
      if (sources.length === 1) {
        jumpToClip(sources[0].videoId, sources[0].segIdx);
        return;
      }

      // Multiple videos / sentences -> toggle compact clip picker right under the chips
      const picker = grid.querySelector(`[data-picker-for="${cardIdx}"]`);
      if (!picker) return;
      if (!picker.classList.contains("hidden") && picker.dataset.activeKey === varKey) {
        picker.classList.add("hidden");
        return;
      }
      picker.dataset.activeKey = varKey;
      picker.innerHTML = sources
        .map(
          (s) =>
            `<button class="variant-picker-item" data-pick-vid="${escapeHtml(s.videoId)}" data-pick-seg="${s.segIdx}">
              <span>${escapeHtml(s.videoTitle)} · Câu #${s.segIdx + 1}</span>
              <span style="color:var(--ink-500);">×${s.count || 1}</span>
            </button>`
        )
        .join("");
      picker.classList.remove("hidden");
      picker.querySelectorAll(".variant-picker-item").forEach((item) =>
        item.addEventListener("click", () =>
          jumpToClip(item.dataset.pickVid, Number(item.dataset.pickSeg))
        )
      );
    })
  );
}

/* ==================== Upload Video + ZH/VI SRT ==================== */
async function handleCreateLesson() {
  const videoFile = $("#upload-video").files?.[0];
  const zhFile = $("#upload-srt-zh").files?.[0];
  const viFile = $("#upload-srt-vi").files?.[0];
  const errEl = $("#upload-error");
  errEl.textContent = "";

  if (!videoFile) {
    errEl.textContent = "Vui lòng chọn file video hoặc audio.";
    return;
  }
  if (!zhFile) {
    errEl.textContent = "Vui lòng chọn file phụ đề tiếng Trung (.srt hoặc .vtt).";
    return;
  }

  try {
    const zhSegs = parseSrtOrVtt(await zhFile.text());
    if (!zhSegs.length) {
      errEl.textContent = "Không đọc được nội dung từ file phụ đề tiếng Trung.";
      return;
    }

    const viSegs = viFile ? parseSrtOrVtt(await viFile.text()) : [];
    const segments = alignZhAndVi(zhSegs, viSegs);
    const duration = segments[segments.length - 1]?.end_time || 0;

    const id = "vid_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const title =
      $("#upload-title").value.trim() || videoFile.name.replace(/\.[^.]+$/, "");

    await StudioDB.saveVideo(
      {
        id,
        title,
        duration,
        createdAt: new Date().toISOString(),
        segments,
      },
      videoFile
    );

    $("#modal-upload").classList.remove("open");
    $("#upload-title").value = "";
    $("#upload-video").value = "";
    $("#upload-srt-zh").value = "";
    $("#upload-srt-vi").value = "";
    await renderLibrary();
    openStudio(id);
  } catch (err) {
    errEl.textContent = "Lỗi xử lý file: " + err.message;
  }
}

/* ==================== Global HSK 3.0 Listening Progress Tracker ==================== */
async function buildGlobalHskTrackerData(forceRefresh = false) {
  if (trackerItemsCache && !forceRefresh) return trackerItemsCache;
  if (!Object.keys(hsk3SimpMap).length) {
    await loadStaticHsk3();
  }
  const sourceMap = Object.keys(hsk3SimpMap).length ? hsk3SimpMap : hsk3Map;
  const videos = await StudioDB.listVideos();

  // Map word -> { practicedIn: [{videoId, title, segIdx, count}], availableIn: [{videoId, title, segIdx}] }
  const practicedMap = new Map();
  const availableMap = new Map();

  for (const v of videos) {
    const segs = Array.isArray(v.segments) ? v.segments : [];
    const seenPracticedInVid = new Map();
    const seenAvailInVid = new Map();

    for (let idx = 0; idx < segs.length; idx++) {
      const seg = segs[idx];
      const isPracticed = Boolean(seg.dictation_done || seg.dictation_log);
      const tokens = tokenizeWithDict(seg.text);
      for (const w of tokens) {
        if (!sourceMap[w]) continue;
        if (isPracticed) {
          if (!seenPracticedInVid.has(w)) {
            seenPracticedInVid.set(w, { videoId: v.id, title: v.title, segIdx: idx, count: 1 });
          } else {
            seenPracticedInVid.get(w).count += 1;
          }
        } else if (!seenAvailInVid.has(w)) {
          seenAvailInVid.set(w, { videoId: v.id, title: v.title, segIdx: idx });
        }
      }
    }

    for (const [w, info] of seenPracticedInVid.entries()) {
      if (!practicedMap.has(w)) practicedMap.set(w, []);
      practicedMap.get(w).push(info);
    }
    for (const [w, info] of seenAvailInVid.entries()) {
      if (!availableMap.has(w)) availableMap.set(w, []);
      availableMap.get(w).push(info);
    }
  }

  const items = [];
  for (const [word, hsk] of Object.entries(sourceMap)) {
    if (!hsk || hsk === "Non-HSK") continue;
    const practicedIn = practicedMap.get(word) || [];
    const availableIn = availableMap.get(word) || [];
    const entry = manggoVocab[word] || null;
    items.push({
      word,
      hsk,
      practiced: practicedIn.length > 0,
      practicedIn,
      availableIn,
      pinyin: entry?.pinyin || "",
      han_viet: entry?.han_viet || "",
      meaning: entry?.meaning || "",
    });
  }

  items.sort((a, b) => {
    const la = HSK_LEVEL_ORDER.indexOf(a.hsk);
    const lb = HSK_LEVEL_ORDER.indexOf(b.hsk);
    if (la !== lb) return la - lb;
    if (a.practiced !== b.practiced) return a.practiced ? -1 : 1;
    return b.availableIn.length - a.availableIn.length;
  });

  trackerItemsCache = items;
  return items;
}

function buildTrackerCardHtml(it) {
  const py = it.pinyin || getPinyin(it.word, true);
  const detailParts = [
    it.han_viet ? `[${it.han_viet.toUpperCase()}]` : "",
    it.meaning || "Chưa có nghĩa trong file từ vựng",
  ]
    .filter(Boolean)
    .join(" · ");

  let sourcesHtml = "";
  if (it.practicedIn.length) {
    sourcesHtml = `<div class="tracker-sources">
      ${it.practicedIn
        .slice(0, 3)
        .map(
          (s) =>
            `<button class="tracker-src-btn practiced" data-tr-vid="${escapeHtml(s.videoId)}" data-tr-seg="${s.segIdx}" title="Đã luyện ở ${escapeHtml(s.title)} (Câu #${s.segIdx + 1})">${escapeHtml(s.title)} · #${s.segIdx + 1}</button>`
        )
        .join("")}
    </div>`;
  } else if (it.availableIn.length) {
    sourcesHtml = `<div class="tracker-sources">
      ${it.availableIn
        .slice(0, 2)
        .map(
          (s) =>
            `<button class="tracker-src-btn" data-tr-vid="${escapeHtml(s.videoId)}" data-tr-seg="${s.segIdx}" title="Có trong video ${escapeHtml(s.title)} (chưa luyện câu #${s.segIdx + 1})">Có ở: ${escapeHtml(s.title)} · #${s.segIdx + 1}</button>`
        )
        .join("")}
    </div>`;
  }

  return `<div class="hsk-word-card ${it.practiced ? "" : "is-new"}" title="Bấm vào thẻ để xem/ẩn nghĩa">
    <div class="hsk-word-top">
      <div>
        <div class="hsk-word-text">${escapeHtml(it.word)}</div>
        <div style="font-size:0.82rem; font-weight:700; color:var(--ink-500);">${escapeHtml(py)}</div>
      </div>
      <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-end;">
        <span class="tag-badge">${escapeHtml(it.hsk)}</span>
        <span class="vchip-tag" style="color:${it.practiced ? "var(--olive)" : "var(--ink-500)"};">
          ${it.practiced ? "Đã luyện" : "Chưa luyện"}
        </span>
      </div>
    </div>
    ${sourcesHtml}
    <div class="hsk-word-meaning hidden">${escapeHtml(detailParts)}</div>
    <div style="display:flex; justify-content:flex-end; margin-top:auto; padding-top:2px;">
      <button class="btn btn-sm" data-tr-speak="${escapeHtml(it.word)}">Đọc</button>
    </div>
  </div>`;
}

function appendNextTrackerPage() {
  const grid = $("#hsk-tracker-grid");
  const nextSlice = trackerFiltered.slice(trackerRendered, trackerRendered + HSK_PAGE_SIZE);
  if (!nextSlice.length) return;
  const oldMore = grid.querySelector(".hsk-more-wrap");
  if (oldMore) oldMore.remove();
  grid.insertAdjacentHTML("beforeend", nextSlice.map(buildTrackerCardHtml).join(""));
  trackerRendered += nextSlice.length;
  const remaining = trackerFiltered.length - trackerRendered;
  if (remaining > 0) {
    grid.insertAdjacentHTML(
      "beforeend",
      `<div class="hsk-more-wrap" style="grid-column:1/-1; text-align:center; padding:8px 0;">
        <button class="btn" data-tr-load-more="1">Hiện thêm ${Math.min(HSK_PAGE_SIZE, remaining)} từ (còn ${remaining} từ)</button>
      </div>`
    );
  }
}

async function renderHskTracker(forceRefresh = false) {
  const allItems = await buildGlobalHskTrackerData(forceRefresh);
  const totalCount = allItems.length;
  const practicedCount = allItems.filter((it) => it.practiced).length;
  const unpracticedCount = totalCount - practicedCount;
  const pct = totalCount ? ((practicedCount / totalCount) * 100).toFixed(1) : "0";

  $("#tracker-progress-summary").textContent = `Đã luyện nghe: ${practicedCount.toLocaleString()} / ${totalCount.toLocaleString()} từ HSK 3.0`;
  $("#tracker-progress-pct").textContent = `${pct}%`;
  $("#tracker-progress-bar").style.width = `${Math.min(100, Number(pct))}%`;

  $("#tracker-tab-practiced").textContent = `Đã luyện (${practicedCount.toLocaleString()})`;
  $("#tracker-tab-unpracticed").textContent = `Chưa luyện (${unpracticedCount.toLocaleString()})`;
  $("#tracker-tab-all").textContent = `Tất cả (${totalCount.toLocaleString()})`;

  const statusItems = allItems.filter((it) => {
    if (trackerStatus === "practiced") return it.practiced;
    if (trackerStatus === "unpracticed") return !it.practiced;
    return true;
  });

  const levelCounts = {};
  for (const it of statusItems) {
    levelCounts[it.hsk] = (levelCounts[it.hsk] || 0) + 1;
  }
  if (trackerLevel !== "ALL" && !levelCounts[trackerLevel]) {
    trackerLevel = "ALL";
  }

  $("#tracker-level-filters").innerHTML = [
    `<button class="toggle-chip ${trackerLevel === "ALL" ? "active" : ""}" data-tr-lvl="ALL">Tất cả (${statusItems.length.toLocaleString()})</button>`,
    ...HSK_LEVEL_ORDER.filter((lvl) => levelCounts[lvl] > 0).map(
      (lvl) =>
        `<button class="toggle-chip ${trackerLevel === lvl ? "active" : ""}" data-tr-lvl="${lvl}">${lvl} (${levelCounts[lvl].toLocaleString()})</button>`
    ),
  ].join("");

  const q = ($("#tracker-search").value || "").trim().toLowerCase();
  trackerFiltered = statusItems.filter((it) => {
    if (trackerLevel !== "ALL" && it.hsk !== trackerLevel) return false;
    if (!q) return true;
    return (
      it.word.includes(q) ||
      (it.meaning || "").toLowerCase().includes(q) ||
      (it.pinyin || "").toLowerCase().includes(q) ||
      it.practicedIn.some((s) => (s.title || "").toLowerCase().includes(q)) ||
      it.availableIn.some((s) => (s.title || "").toLowerCase().includes(q))
    );
  });

  const grid = $("#hsk-tracker-grid");
  const empty = $("#hsk-tracker-empty");
  grid.innerHTML = "";
  trackerRendered = 0;

  if (!trackerFiltered.length) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  appendNextTrackerPage();
}

/* ==================== GitHub Cloud Sync ==================== */
function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64) {
  const clean = b64.replace(/\s/g, "");
  const bin = atob(clean);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  return arrayBufferToBase64(bytes.buffer);
}

function base64ToUtf8(b64) {
  return new TextDecoder("utf-8").decode(base64ToUint8Array(b64));
}

async function ghGetFile(repo, token, path) {
  const hdrs = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
  };
  const resp = await fetch(`https://api.github.com/repos/${repo}/contents/${path}?t=${Date.now()}`, {
    headers: hdrs,
  });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`GitHub (${resp.status}): ${err.slice(0, 140)}`);
  }
  const meta = await resp.json();
  if (meta.content && meta.encoding === "base64") {
    return { sha: meta.sha, base64: meta.content };
  }
  // Files > 1MB: fetch raw content via Git Blobs API
  if (meta.sha) {
    const blobResp = await fetch(
      `https://api.github.com/repos/${repo}/git/blobs/${meta.sha}`,
      { headers: hdrs }
    );
    if (!blobResp.ok) throw new Error(`Lỗi tải blob (${blobResp.status})`);
    const blobJson = await blobResp.json();
    return { sha: meta.sha, base64: blobJson.content };
  }
  return { sha: meta.sha, base64: "" };
}

async function ghPutFile(repo, token, path, base64Content, message, existingSha = null) {
  const hdrs = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };
  let sha = existingSha;
  if (sha === null) {
    const chk = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, { headers: hdrs });
    if (chk.ok) {
      const m = await chk.json();
      sha = m.sha;
    }
  }
  const body = { message, content: base64Content };
  if (sha) body.sha = sha;

  const resp = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
    method: "PUT",
    headers: hdrs,
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Lỗi lưu ${path} (${resp.status}): ${err.slice(0, 150)}`);
  }
  return await resp.json();
}

function getSyncInputs() {
  const repo = ($("#sync-repo-input").value || "").trim();
  const token = ($("#sync-token-input").value || "").trim();
  const cfg = loadSyncCfg();
  cfg.repo = repo || cfg.repo;
  cfg.token = token;
  saveSyncCfg(cfg);
  return { repo: cfg.repo, token: cfg.token, cfg };
}

async function checkRemoteSyncMeta() {
  const { repo, token, cfg } = getSyncInputs();
  const statusEl = $("#sync-status-msg");
  if (!repo || !token) {
    statusEl.textContent = "Vui lòng nhập Repository và GitHub Token.";
    return;
  }
  statusEl.textContent = "Đang kiểm tra bản mới nhất trên GitHub...";
  try {
    const file = await ghGetFile(repo, token, "sync-state.json");
    if (!file) {
      $("#sync-last-remote").textContent = "Chưa có dữ liệu trên GitHub";
      statusEl.textContent = "Repo sẵn sàng — bạn có thể bấm Lưu lên GitHub.";
      return;
    }
    const parsed = JSON.parse(base64ToUtf8(file.base64));
    cfg.lastRemoteUpdated = parsed.updatedAt || "";
    saveSyncCfg(cfg);
    $("#sync-last-remote").textContent = formatDateTimeVi(parsed.updatedAt);
    statusEl.textContent = `Trên GitHub đang có ${parsed.videos?.length || 0} video và ${parsed.mistakes?.length || 0} từ sai.`;
  } catch (err) {
    statusEl.textContent = "Lỗi kiểm tra: " + err.message;
  }
}

async function pushToGitHub() {
  const { repo, token, cfg } = getSyncInputs();
  const statusEl = $("#sync-status-msg");
  if (!repo || !token) {
    statusEl.textContent = "Vui lòng nhập Repository và GitHub Token trước.";
    return;
  }
  const includeMedia = $("#sync-include-media").checked;
  const includeVocab = $("#sync-include-vocab").checked;
  const pushBtn = $("#btn-sync-push");
  const pullBtn = $("#btn-sync-pull");
  pushBtn.disabled = true;
  pullBtn.disabled = true;

  try {
    const videos = await StudioDB.listVideos();
    const mistakes = await StudioDB.listMistakes();
    const mediaManifest = {};

    if (includeMedia) {
      for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        const blob = await StudioDB.getMediaBlob(v.id);
        if (!blob) continue;
        const sizeMB = blob.size / (1024 * 1024);
        if (sizeMB > 48) {
          statusEl.textContent = `Bỏ qua file video "${v.title}" (${sizeMB.toFixed(1)} MB > 48 MB)...`;
          continue;
        }
        const mediaPath = `media/${v.id}.bin`;
        mediaManifest[v.id] = { path: mediaPath, mimeType: blob.type || "video/mp4", size: blob.size };
        statusEl.textContent = `Đang kiểm tra video ${i + 1}/${videos.length}: ${v.title}...`;
        // Check if media file already exists on GitHub -> skip re-upload!
        const chk = await fetch(`https://api.github.com/repos/${repo}/contents/${mediaPath}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
        });
        if (chk.ok) continue;

        statusEl.textContent = `Đang tải video ${i + 1}/${videos.length} lên GitHub (${sizeMB.toFixed(1)} MB)...`;
        const b64 = arrayBufferToBase64(await blob.arrayBuffer());
        await ghPutFile(repo, token, mediaPath, b64, `Upload media ${v.id}`, "");
      }
    }

    const nowIso = new Date().toISOString();
    const payload = {
      version: 1,
      updatedAt: nowIso,
      videos,
      mistakes,
      mediaManifest,
      manggoVocab: includeVocab && manggoVocabLoaded ? manggoVocab : null,
    };

    statusEl.textContent = "Đang lưu tiến độ học, lịch sử chép & từ sai lên GitHub...";
    await ghPutFile(
      repo,
      token,
      "sync-state.json",
      utf8ToBase64(JSON.stringify(payload)),
      `Sync learning progress ${formatDateTimeVi(nowIso)}`
    );

    cfg.lastLocalPush = nowIso;
    cfg.lastRemoteUpdated = nowIso;
    saveSyncCfg(cfg);
    $("#sync-last-local").textContent = formatDateTimeVi(nowIso);
    $("#sync-last-remote").textContent = formatDateTimeVi(nowIso);
    statusEl.textContent = `Hoàn tất! Đã lưu lên GitHub lúc ${formatDateTimeVi(nowIso)}.`;
  } catch (err) {
    statusEl.textContent = "Lỗi lưu lên GitHub: " + err.message;
  } finally {
    pushBtn.disabled = false;
    pullBtn.disabled = false;
  }
}

async function pullFromGitHub() {
  const { repo, token, cfg } = getSyncInputs();
  const statusEl = $("#sync-status-msg");
  if (!repo || !token) {
    statusEl.textContent = "Vui lòng nhập Repository và GitHub Token trước.";
    return;
  }
  const includeMedia = $("#sync-include-media").checked;
  const pushBtn = $("#btn-sync-push");
  const pullBtn = $("#btn-sync-pull");
  pushBtn.disabled = true;
  pullBtn.disabled = true;

  try {
    statusEl.textContent = "Đang tải dữ liệu học từ GitHub...";
    const file = await ghGetFile(repo, token, "sync-state.json");
    if (!file) {
      statusEl.textContent = "Chưa có dữ liệu sync-state.json trên GitHub.";
      return;
    }
    const data = JSON.parse(base64ToUtf8(file.base64));
    const videos = Array.isArray(data.videos) ? data.videos : [];
    const mistakes = Array.isArray(data.mistakes) ? data.mistakes : [];
    const mediaManifest = data.mediaManifest || {};

    // Restore videos + missing media blobs
    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      let mediaBlob = await StudioDB.getMediaBlob(v.id);
      const mInfo = mediaManifest[v.id];
      if (includeMedia && !mediaBlob && mInfo?.path) {
        statusEl.textContent = `Đang tải video ${i + 1}/${videos.length}: ${v.title}...`;
        const mFile = await ghGetFile(repo, token, mInfo.path);
        if (mFile?.base64) {
          mediaBlob = new Blob([base64ToUint8Array(mFile.base64)], {
            type: mInfo.mimeType || "video/mp4",
          });
        }
      }
      await StudioDB.saveVideo(v, mediaBlob || null);
    }

    // Restore mistakes
    for (const m of mistakes) {
      if (m?.word) await StudioDB.putMistakeRaw(m);
    }

    // Restore vocabulary snapshot if present and not already live-connected locally
    if (data.manggoVocab && !manggoServerConnected) {
      manggoVocab = data.manggoVocab;
      manggoVocabLoaded = true;
      vocabDataVersion++;
      cachedVideoHsk = { key: null, items: [] };
      libraryHskCache.clear();
      try {
        localStorage.setItem(MANGGO_LS_KEY, JSON.stringify(manggoVocab));
      } catch {}
      updateVocabBadge();
    }

    cfg.lastRemoteUpdated = data.updatedAt || "";
    saveSyncCfg(cfg);
    $("#sync-last-remote").textContent = formatDateTimeVi(data.updatedAt);

    await renderLibrary();
    if ($("#view-mistakes").classList.contains("active")) renderMistakes();
    statusEl.textContent = `Đã nhập xong ${videos.length} video & ${mistakes.length} từ sai (bản lưu lúc ${formatDateTimeVi(data.updatedAt)}).`;
  } catch (err) {
    statusEl.textContent = "Lỗi tải từ GitHub: " + err.message;
  } finally {
    pushBtn.disabled = false;
    pullBtn.disabled = false;
  }
}

/* ==================== Wire Events & Boot ==================== */
function bindEvents() {
  $("#btn-home").addEventListener("click", () => switchView("library"));
  $("#btn-back-library").addEventListener("click", () => switchView("library"));
  $("#btn-open-sync").addEventListener("click", () => {
    const cfg = loadSyncCfg();
    $("#sync-repo-input").value = cfg.repo || "Niek311/chinese-shadowing-sync";
    $("#sync-token-input").value = cfg.token || "";
    $("#sync-last-local").textContent = formatDateTimeVi(cfg.lastLocalPush);
    $("#sync-last-remote").textContent = cfg.lastRemoteUpdated
      ? formatDateTimeVi(cfg.lastRemoteUpdated)
      : "Chưa kiểm tra";
    $("#sync-status-msg").textContent = "";
    $("#modal-sync").classList.add("open");
  });
  $("#btn-sync-check").addEventListener("click", checkRemoteSyncMeta);
  $("#btn-sync-push").addEventListener("click", pushToGitHub);
  $("#btn-sync-pull").addEventListener("click", pullFromGitHub);

  // Global HSK 3.0 Tracker controls
  let trackerSearchTimer = null;
  $("#tracker-search").addEventListener("input", () => {
    clearTimeout(trackerSearchTimer);
    trackerSearchTimer = setTimeout(() => renderHskTracker(false), 140);
  });
  $$("[data-tracker-status]").forEach((btn) =>
    btn.addEventListener("click", () => {
      trackerStatus = btn.dataset.trackerStatus;
      $$("[data-tracker-status]").forEach((b) =>
        b.classList.toggle("active", b.dataset.trackerStatus === trackerStatus)
      );
      renderHskTracker(false);
    })
  );
  $("#tracker-level-filters").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tr-lvl]");
    if (!btn) return;
    trackerLevel = btn.dataset.trLvl;
    renderHskTracker(false);
  });
  $("#hsk-tracker-grid").addEventListener("click", async (e) => {
    if (e.target.closest("[data-tr-load-more]")) {
      appendNextTrackerPage();
      return;
    }
    const speakBtn = e.target.closest("[data-tr-speak]");
    if (speakBtn) {
      speakChinese(speakBtn.dataset.trSpeak);
      return;
    }
    const srcBtn = e.target.closest("[data-tr-vid]");
    if (srcBtn) {
      const vidId = srcBtn.dataset.trVid;
      const segIdx = Number(srcBtn.dataset.trSeg || 0);
      await openStudio(vidId, "dictation");
      selectSegment(segIdx, true);
      return;
    }
    const card = e.target.closest(".hsk-word-card");
    if (card) {
      const m = card.querySelector(".hsk-word-meaning");
      if (m) m.classList.toggle("hidden");
    }
  });
  $("#btn-export-hsk-tracker").addEventListener("click", async () => {
    const items = trackerFiltered.length ? trackerFiltered : await buildGlobalHskTrackerData(false);
    if (!items.length) return;
    const csv = [
      "Word,HSK,Status,Videos,Pinyin,Meaning",
      ...items.map((it) => {
        const vids = it.practicedIn.map((s) => `${s.title} (#${s.segIdx + 1})`).join("; ");
        return [
          it.word,
          it.hsk,
          it.practiced ? "Đã luyện" : "Chưa luyện",
          vids,
          it.pinyin || getPinyin(it.word, true),
          it.meaning,
        ]
          .map((x) => `"${String(x || "").replace(/"/g, '""')}"`)
          .join(",");
      }),
    ].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hsk3-progress-${trackerStatus}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Library HSK 3.0 Popup controls
  let libHskSearchTimer = null;
  $("#lib-hsk-search").addEventListener("input", () => {
    clearTimeout(libHskSearchTimer);
    libHskSearchTimer = setTimeout(renderLibraryHskModal, 120);
  });
  $$("[data-lib-hsk-status]").forEach((btn) =>
    btn.addEventListener("click", () => {
      libHskStatus = btn.dataset.libHskStatus;
      $$("[data-lib-hsk-status]").forEach((b) =>
        b.classList.toggle("active", b.dataset.libHskStatus === libHskStatus)
      );
      renderLibraryHskModal();
    })
  );
  $("#lib-hsk-level-filters").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lib-hsk-lvl]");
    if (!btn) return;
    libHskLevel = btn.dataset.libHskLvl;
    renderLibraryHskModal();
  });
  $("#lib-hsk-grid").addEventListener("click", async (e) => {
    if (e.target.closest("[data-lib-hsk-more]")) {
      appendNextLibHskPage();
      return;
    }
    const speakBtn = e.target.closest("[data-hsk-speak]");
    if (speakBtn) {
      speakChinese(speakBtn.dataset.hskSpeak);
      return;
    }
    const jumpBtn = e.target.closest("[data-hsk-jump]");
    if (jumpBtn && libHskVideo) {
      const idx = Number(jumpBtn.dataset.hskJump || 0);
      const vidId = libHskVideo.id;
      $("#modal-lib-hsk").classList.remove("open");
      await openStudio(vidId, "shadowing");
      selectSegment(idx, true);
      return;
    }
    const card = e.target.closest(".hsk-word-card");
    if (card) {
      const m = card.querySelector(".hsk-word-meaning");
      if (m) m.classList.toggle("hidden");
    }
  });
  $("#btn-export-lib-hsk").addEventListener("click", () => {
    if (!libHskVideo) return;
    const items = computeHskForVideo(libHskVideo);
    if (!items.length) return;
    const csv = [
      "Word,HSK,Pinyin,VideoCount,Status,Meaning,Example",
      ...items.map((it) =>
        [
          it.word,
          it.hsk,
          it.pinyin,
          it.videoCount,
          it.seen ? `Đã gặp (x${it.vocabCount})` : "Từ mới",
          it.meaning,
          it.example,
        ]
          .map((x) => `"${String(x || "").replace(/"/g, '""')}"`)
          .join(",")
      ),
    ].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${libHskVideo.title || "video"}-hsk3.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });
  $("#btn-pick-vocab").addEventListener("click", pickVocabularyFile);
  $("#btn-refresh-vocab").addEventListener("click", refreshVocabularyFile);
  $("#manggo-json-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      applyParsedVocabJson(await file.text(), true);
    } catch (err) {
      alert("Lỗi đọc file từ vựng: " + err.message);
    }
    e.target.value = "";
  });
  $$(".side-btn[data-view]").forEach((b) =>
    b.addEventListener("click", () => switchView(b.dataset.view))
  );

  $$("[data-close-modal]").forEach((b) =>
    b.addEventListener("click", () =>
      $(`#${b.dataset.closeModal}`).classList.remove("open")
    )
  );
  $("#btn-open-upload").addEventListener("click", () => {
    $("#upload-error").textContent = "";
    $("#modal-upload").classList.add("open");
  });
  $("#hero-upload-btn").addEventListener("click", () => $("#btn-open-upload").click());
  $("#btn-open-shortcuts").addEventListener("click", () =>
    $("#modal-shortcuts").classList.add("open")
  );
  $("#btn-start-process").addEventListener("click", handleCreateLesson);

  // Rename video modal
  const submitRename = async () => {
    const input = $("#rename-video-input");
    const vidId = input.dataset.vidId;
    const newTitle = input.value.trim();
    if (!vidId || !newTitle) return;
    const vid = await StudioDB.getVideo(vidId);
    if (!vid) return;
    vid.title = newTitle;
    await StudioDB.updateVideo(vid);
    if (currentVideo?.id === vidId) {
      currentVideo.title = newTitle;
      $("#studio-video-title").textContent = newTitle;
    }
    $("#modal-rename-video").classList.remove("open");
    renderLibrary();
  };
  $("#btn-save-rename").addEventListener("click", submitRename);
  $("#rename-video-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitRename();
    }
  });

  // Hide/Show video
  $("#btn-toggle-video").addEventListener("click", () => {
    videoHidden = !videoHidden;
    $("#video-wrapper").classList.toggle("collapsed", videoHidden);
    $("#toggle-video-label").textContent = videoHidden ? "Hiện video" : "Ẩn video";
  });

  // Playback controls
  $("#btn-prev-seg").addEventListener("click", () => selectSegment(activeSegIdx - 1, true));
  $("#btn-next-seg").addEventListener("click", () => selectSegment(activeSegIdx + 1, true));
  $("#btn-replay-seg").addEventListener("click", () => playCurrentSegment(null, true));
  $("#shadow-slow-btn").addEventListener("click", () => playCurrentSegment(0.75));
  $("#speed-select").addEventListener("change", (e) => {
    $("#video-player").playbackRate = Number(e.target.value);
  });

  const syncLoopChips = () => {
    $("#toggle-loop").classList.toggle("active", loopSegment);
    $("#dict-ctx-loop").classList.toggle("active", loopSegment);
  };
  $("#toggle-loop").addEventListener("click", () => {
    loopSegment = !loopSegment;
    syncLoopChips();
  });
  $("#dict-ctx-loop").addEventListener("click", () => {
    loopSegment = !loopSegment;
    syncLoopChips();
  });
  $("#dict-ctx-before").addEventListener("change", (e) => {
    dictCtxBefore = Math.max(0, Math.min(2, Number(e.target.value) || 0));
    updateCtxRangeLabel();
  });
  $("#dict-ctx-after").addEventListener("change", (e) => {
    dictCtxAfter = Math.max(0, Math.min(2, Number(e.target.value) || 0));
    updateCtxRangeLabel();
  });
  $("#toggle-autopause").addEventListener("click", () => {
    autoPause = !autoPause;
    $("#autopause-label").textContent = autoPause ? "Tự ngắt câu: Bật" : "Tự ngắt câu: Tắt";
  });
  $("#toggle-pinyin").addEventListener("click", (e) => {
    showPinyin = !showPinyin;
    e.currentTarget.classList.toggle("active", showPinyin);
    renderTranscript();
    updateSubtitleVisibility();
  });
  $("#toggle-vi").addEventListener("click", (e) => {
    showVi = !showVi;
    e.currentTarget.classList.toggle("active", showVi);
    renderTranscript();
    updateSubtitleVisibility();
  });

  // Mode switcher
  $$(".seg-tab").forEach((tab) =>
    tab.addEventListener("click", () => {
      activeMode = tab.dataset.mode;
      $$(".seg-tab").forEach((t) => t.classList.toggle("active", t === tab));
      const isHsk = activeMode === "hsk";
      $("#studio-grid").classList.toggle("hidden", isHsk);
      $("#mode-hsk").classList.toggle("hidden", !isHsk);
      if (isHsk) {
        renderVideoHskSummary();
      } else {
        $("#mode-shadowing").classList.toggle("hidden", activeMode !== "shadowing");
        $("#mode-dictation").classList.toggle("hidden", activeMode !== "dictation");
        renderDictationHistory();
        selectSegment(activeSegIdx, false);
      }
    })
  );

  // HSK 3.0 Summary controls (single delegated listeners for instant performance)
  let hskSearchTimer = null;
  $("#hsk-search").addEventListener("input", () => {
    clearTimeout(hskSearchTimer);
    hskSearchTimer = setTimeout(renderVideoHskSummary, 120);
  });
  $("#hsk-level-filters").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-hsk-lvl]");
    if (!btn) return;
    hskFilterLevel = btn.dataset.hskLvl;
    renderVideoHskSummary();
  });
  $("#hsk-vocab-grid").addEventListener("click", (e) => {
    const moreBtn = e.target.closest("[data-hsk-load-more]");
    if (moreBtn) {
      appendNextHskPage();
      return;
    }
    const speakBtn = e.target.closest("[data-hsk-speak]");
    if (speakBtn) {
      speakChinese(speakBtn.dataset.hskSpeak);
      return;
    }
    const jumpBtn = e.target.closest("[data-hsk-jump]");
    if (jumpBtn) {
      const idx = Number(jumpBtn.dataset.hskJump || 0);
      activeMode = "shadowing";
      $$(".seg-tab").forEach((t) => t.classList.toggle("active", t.dataset.mode === "shadowing"));
      $("#studio-grid").classList.remove("hidden");
      $("#mode-hsk").classList.add("hidden");
      $("#mode-shadowing").classList.remove("hidden");
      $("#mode-dictation").classList.add("hidden");
      renderDictationHistory();
      selectSegment(idx, true);
      return;
    }
    const card = e.target.closest(".hsk-word-card");
    if (card) {
      const m = card.querySelector(".hsk-word-meaning");
      if (m) m.classList.toggle("hidden");
    }
  });
  $$("[data-hsk-status]").forEach((btn) =>
    btn.addEventListener("click", () => {
      hskFilterStatus = btn.dataset.hskStatus;
      $$("[data-hsk-status]").forEach((b) =>
        b.classList.toggle("active", b.dataset.hskStatus === hskFilterStatus)
      );
      renderVideoHskSummary();
    })
  );
  $("#btn-export-hsk").addEventListener("click", () => {
    if (!currentVideo) return;
    const items = computeVideoHskSummary();
    if (!items.length) return;
    const csv = [
      "Word,HSK,Pinyin,VideoCount,Status,Meaning,Example",
      ...items.map((it) =>
        [
          it.word,
          it.hsk,
          it.pinyin,
          it.videoCount,
          it.seen ? `Đã gặp (x${it.vocabCount})` : "Từ mới",
          it.meaning,
          it.example,
        ]
          .map((x) => `"${String(x || "").replace(/"/g, '""')}"`)
          .join(",")
      ),
    ].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${currentVideo.title || "video"}-hsk3.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Bookmark sentence (need to re-listen) & filters
  $("#btn-bookmark-seg").addEventListener("click", toggleBookmarkCurrentSeg);
  $("#btn-dict-bookmark").addEventListener("click", toggleBookmarkCurrentSeg);
  $("#btn-filter-dh-marked").addEventListener("click", () => {
    filterDictHistoryMarked = !filterDictHistoryMarked;
    updateBookmarkUI();
    renderDictationHistory();
  });
  $("#btn-filter-tr-marked").addEventListener("click", () => {
    filterTranscriptMarked = !filterTranscriptMarked;
    updateBookmarkUI();
    renderTranscript();
  });

  // Toggle & Reset Dictation History panel
  $("#btn-toggle-dict-history").addEventListener("click", () => {
    showDictHistory = !showDictHistory;
    renderDictationHistory();
  });
  $("#btn-reset-dict-history").addEventListener("click", async () => {
    if (!currentVideo) return;
    if (!confirm("Xóa toàn bộ lịch sử chép chính tả của bài này để làm lại từ Câu 1? (Danh sách Từ sai vẫn được giữ nguyên)")) {
      return;
    }
    currentVideo.segments.forEach((s) => {
      delete s.dictation_log;
      s.dictation_done = false;
    });
    dictErrorCount = 0;
    dictReplayCount = 0;
    $("#dict-stat-errors").textContent = "0";
    $("#dict-stat-replays").textContent = "0";
    await StudioDB.updateVideo(currentVideo);
    renderTranscript();
    selectSegment(0, false);
  });

  // Recorder
  $("#btn-record").addEventListener("click", toggleRecording);

  // Dictation
  $("#dict-mode-hanzi").addEventListener("click", () => {
    dictationInputMode = "hanzi";
    $("#dict-mode-hanzi").classList.add("active");
    $("#dict-mode-pinyin").classList.remove("active");
    $("#dict-input").placeholder = "Bấm BẮT ĐẦU nghe rồi gõ lại chữ Hán...";
  });
  $("#dict-mode-pinyin").addEventListener("click", () => {
    dictationInputMode = "pinyin";
    $("#dict-mode-pinyin").classList.add("active");
    $("#dict-mode-hanzi").classList.remove("active");
    $("#dict-input").placeholder = "Gõ Pinyin cách nhau bằng dấu cách (vd: ni hao ma)...";
  });
  $("#dict-play-btn").addEventListener("click", () => playCurrentSegment(null, true));
  $("#dict-slow-btn").addEventListener("click", () => playCurrentSegment(0.75, true));
  $("#dict-check-btn").addEventListener("click", checkDictation);
  $("#dict-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      checkDictation();
    }
  });
  $("#dict-hint-btn").addEventListener("click", () => {
    if (!currentVideo) return;
    const seg = currentVideo.segments[activeSegIdx];
    const cjk = Array.from(seg.text).filter((c) => /[\u4e00-\u9fff]/.test(c));
    dictationHintCount = Math.min(cjk.length, dictationHintCount + 1);
    if (dictationInputMode === "hanzi") {
      $("#dict-input").value = cjk.slice(0, dictationHintCount).join("");
    } else {
      const pys = window.pinyinPro
        ? window.pinyinPro.pinyin(cjk.slice(0, dictationHintCount).join(""), {
            type: "array",
            toneType: "none",
          })
        : [];
      $("#dict-input").value = pys.join(" ");
    }
    $("#dict-input").focus();
  });
  $("#dict-reveal-btn").addEventListener("click", () => {
    if (!currentVideo) return;
    const seg = currentVideo.segments[activeSegIdx];
    const words = Array.from(new Set(tokenizeWithDict(seg.text)));
    const vocabStripHtml = renderVocabMatchStrip(seg.text);
    const resultEl = $("#dict-result");
    resultEl.innerHTML = `
      <div style="padding:10px 12px; background:var(--paper-white); border-radius:8px; border:1.5px solid var(--ink-900);">
        <div style="font-size:1.25rem; font-weight:800;">${escapeHtml(seg.text)}</div>
        <div style="color:var(--ink-500); font-weight:700; margin-top:3px;">${escapeHtml(seg.pinyin)}</div>
        <div style="color:var(--ink-700); margin-top:3px; font-size:0.9rem;">${escapeHtml(seg.translation || "")}</div>
        ${vocabStripHtml}
        ${
          words.length
            ? `<div style="margin-top:10px; border-top:1px dashed var(--ink-300); padding-top:8px;">
                <div style="font-size:0.78rem; font-weight:800; color:var(--ink-500);">Bấm vào cụm từ không nghe được để lưu vào Từ sai:</div>
                <div class="reveal-chips">
                  ${words
                    .map(
                      (w) => `<button class="reveal-word-btn" data-reveal-save="${escapeHtml(w)}">
                        <span style="font-size:0.72rem; color:var(--ink-500); font-weight:700;">${escapeHtml(getPinyin(w, true))}</span>
                        <span style="font-size:1rem; font-weight:800;">+ ${escapeHtml(w)}</span>
                      </button>`
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
      </div>`;

    resultEl.querySelectorAll("[data-reveal-save]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const w = btn.dataset.revealSave;
        await StudioDB.recordMistake({
          word: w,
          pinyin: getPinyin(w, true),
          typed: "(không nghe được)",
          sentence: seg.text,
          translation: seg.translation || "",
          videoId: currentVideo.id,
          videoTitle: currentVideo.title,
          segIdx: activeSegIdx,
        });
        btn.classList.add("saved");
        btn.disabled = true;
        btn.querySelector("span:last-child").textContent = `Đã lưu ${w}`;
      })
    );
  });
  $("#dict-next-btn").addEventListener("click", () => selectSegment(activeSegIdx + 1, true));

  // Mistakes view actions
  $("#mistakes-search").addEventListener("input", renderMistakes);
  $("#btn-open-add-mistake").addEventListener("click", () => {
    $("#manual-mistake-word").value = "";
    $("#manual-mistake-sentence").value = "";
    $("#manual-mistake-vi").value = "";
    $("#modal-add-mistake").classList.add("open");
    $("#manual-mistake-word").focus();
  });
  $("#btn-save-manual-mistake").addEventListener("click", async () => {
    const word = $("#manual-mistake-word").value.trim();
    if (!word) return;
    await StudioDB.recordMistake({
      word,
      pinyin: getPinyin(word, true),
      typed: "",
      sentence: $("#manual-mistake-sentence").value.trim(),
      translation: $("#manual-mistake-vi").value.trim(),
      videoId: "",
      videoTitle: "",
      segIdx: 0,
    });
    $("#modal-add-mistake").classList.remove("open");
    renderMistakes();
  });
  $("#btn-clear-mistakes").addEventListener("click", async () => {
    if (!confirm("Xóa toàn bộ danh sách từ nghe sai?")) return;
    await StudioDB.clearMistakes();
    renderMistakes();
  });
  $("#btn-export-mistakes").addEventListener("click", async () => {
    const list = await StudioDB.listMistakes();
    if (!list.length) return;
    const csv = [
      "Word,Pinyin,WrongCount,CorrectCount,MistakeHistory,Example,Translation",
      ...list.map((m) => {
        const ex = m.examples?.[0] || {};
        const hist = m.typedHistory || (m.lastTyped ? { [m.lastTyped]: m.wrongCount || 1 } : {});
        const histStr = Object.entries(hist)
          .sort((a, b) => b[1] - a[1])
          .map(([k, c]) => `${k === "(không nghe được)" ? "Không nghe được" : k} (x${c})`)
          .join("; ");
        return [m.word, m.pinyin, m.wrongCount, m.correctCount || 0, histStr, ex.sentence || "", ex.translation || ""]
          .map((x) => `"${String(x || "").replace(/"/g, '""')}"`)
          .join(",");
      }),
    ].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "tu-nghe-sai.csv";
    a.click();
    URL.revokeObjectURL(url);
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (!$("#view-studio").classList.contains("active") || !currentVideo) return;
    const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
    if (inInput) {
      if (e.altKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        playCurrentSegment(null, true);
      } else if (e.altKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleBookmarkCurrentSeg();
      } else if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        selectSegment(activeSegIdx - 1, true);
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        selectSegment(activeSegIdx + 1, true);
      }
      return;
    }
    if (e.key.toLowerCase() === "r") {
      e.preventDefault();
      playCurrentSegment(null, true);
    } else if (e.key.toLowerCase() === "m") {
      e.preventDefault();
      toggleBookmarkCurrentSeg();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      selectSegment(activeSegIdx - 1, true);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      selectSegment(activeSegIdx + 1, true);
    } else if (e.key === " ") {
      e.preventDefault();
      const p = $("#video-player");
      p.paused ? p.play() : p.pause();
    }
  });
}

// Unregister any old Service Workers so Chrome always loads the latest UI immediately
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => regs.forEach((r) => r.unregister()))
    .catch(() => {});
}
if ("caches" in window) {
  caches.keys().then((keys) => keys.forEach((k) => caches.delete(k))).catch(() => {});
}

bindEvents();
setupVideoSync();
renderLibrary();
loadManggoVocab();
