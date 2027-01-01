/**
 * IndexedDB storage layer for 100% offline persistence on GitHub Pages.
 * Stores videos (including Blob), segments, dictation/shadowing progress, vocab, and dictionary cache.
 */
const DB_NAME = "NhaiVideoStudioDB";
const DB_VERSION = 3;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("videos")) {
        db.createObjectStore("videos", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("media")) {
        db.createObjectStore("media", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("vocab")) {
        db.createObjectStore("vocab", { keyPath: "word" });
      }
      if (!db.objectStoreNames.contains("dictCache")) {
        db.createObjectStore("dictCache", { keyPath: "word" });
      }
      if (!db.objectStoreNames.contains("mistakes")) {
        db.createObjectStore("mistakes", { keyPath: "word" });
      }
      if (!db.objectStoreNames.contains("handles")) {
        db.createObjectStore("handles", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    const result = fn(store);
    transaction.oncomplete = () => resolve(result?.result);
    transaction.onerror = () => reject(transaction.error);
  });
}

export const StudioDB = {
  async saveVideo(videoRecord, mediaBlob) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(["videos", "media"], "readwrite");
      transaction.objectStore("videos").put(videoRecord);
      if (mediaBlob) {
        transaction.objectStore("media").put({ id: videoRecord.id, blob: mediaBlob });
      }
      transaction.oncomplete = () => resolve(videoRecord);
      transaction.onerror = () => reject(transaction.error);
    });
  },

  async updateVideo(videoRecord) {
    return tx("videos", "readwrite", (s) => s.put(videoRecord));
  },

  async listVideos() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction("videos", "readonly").objectStore("videos").getAll();
      req.onsuccess = () => {
        const list = req.result || [];
        list.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async getVideo(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction("videos", "readonly").objectStore("videos").get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  async getMediaBlob(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction("media", "readonly").objectStore("media").get(id);
      req.onsuccess = () => resolve(req.result ? req.result.blob : null);
      req.onerror = () => reject(req.error);
    });
  },

  async deleteVideo(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(["videos", "media"], "readwrite");
      transaction.objectStore("videos").delete(id);
      transaction.objectStore("media").delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  },

  async listVocab() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction("vocab", "readonly").objectStore("vocab").getAll();
      req.onsuccess = () => {
        const list = req.result || [];
        list.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async saveVocab(item) {
    return tx("vocab", "readwrite", (s) => s.put(item));
  },

  async deleteVocab(word) {
    return tx("vocab", "readwrite", (s) => s.delete(word));
  },

  async getCachedVi(word) {
    const db = await openDB();
    return new Promise((resolve) => {
      const req = db.transaction("dictCache", "readonly").objectStore("dictCache").get(word);
      req.onsuccess = () => resolve(req.result ? req.result.meaningVi : null);
      req.onerror = () => resolve(null);
    });
  },

  async setCachedVi(word, meaningVi) {
    return tx("dictCache", "readwrite", (s) => s.put({ word, meaningVi }));
  },

  async recordMistake({ word, pinyin, typed, sentence, translation, videoId, videoTitle, segIdx }) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("mistakes", "readwrite");
      const store = transaction.objectStore("mistakes");
      const getReq = store.get(word);
      getReq.onsuccess = () => {
        const prev = getReq.result;
        const now = new Date().toISOString();
        const examples = prev?.examples ? [...prev.examples] : [];
        if (sentence && !examples.some((ex) => ex.sentence === sentence)) {
          examples.unshift({ sentence, translation: translation || "", videoId, videoTitle, segIdx });
          if (examples.length > 3) examples.pop();
        }
        // Track frequency AND exact video/segment occurrences for every distinct misheard variant
        const typedHistory = { ...(prev?.typedHistory || {}) };
        if (!Object.keys(typedHistory).length && prev?.lastTyped) {
          typedHistory[prev.lastTyped] = prev.wrongCount || 1;
        }
        const typedKey = (typed || "").trim() || "(không nghe được)";
        typedHistory[typedKey] = (typedHistory[typedKey] || 0) + 1;

        const variantSources = { ...(prev?.variantSources || {}) };
        const listForKey = Array.isArray(variantSources[typedKey])
          ? [...variantSources[typedKey]]
          : [];
        if (videoId) {
          const existingIdx = listForKey.findIndex(
            (s) => s.videoId === videoId && s.segIdx === segIdx
          );
          if (existingIdx !== -1) {
            listForKey[existingIdx] = {
              ...listForKey[existingIdx],
              count: (listForKey[existingIdx].count || 1) + 1,
            };
          } else {
            listForKey.unshift({
              videoId,
              videoTitle: videoTitle || "Video",
              segIdx: segIdx ?? 0,
              count: 1,
            });
          }
        }
        variantSources[typedKey] = listForKey;

        store.put({
          word,
          pinyin: pinyin || prev?.pinyin || "",
          lastTyped: typedKey,
          typedHistory,
          variantSources,
          wrongCount: (prev?.wrongCount || 0) + 1,
          correctCount: prev?.correctCount || 0,
          lastWrongAt: now,
          lastCorrectAt: prev?.lastCorrectAt || "",
          examples,
        });
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  },

  async recordMistakeCorrect(word) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      let updated = null;
      const transaction = db.transaction("mistakes", "readwrite");
      const store = transaction.objectStore("mistakes");
      const getReq = store.get(word);
      getReq.onsuccess = () => {
        const prev = getReq.result;
        if (!prev) return;
        updated = {
          ...prev,
          correctCount: (prev.correctCount || 0) + 1,
          lastCorrectAt: new Date().toISOString(),
        };
        store.put(updated);
      };
      transaction.oncomplete = () => resolve(updated);
      transaction.onerror = () => reject(transaction.error);
    });
  },

  async listMistakes() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction("mistakes", "readonly").objectStore("mistakes").getAll();
      req.onsuccess = () => {
        const list = req.result || [];
        list.sort((a, b) => (b.wrongCount - a.wrongCount) || (b.lastWrongAt || "").localeCompare(a.lastWrongAt || ""));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async deleteMistake(word) {
    return tx("mistakes", "readwrite", (s) => s.delete(word));
  },

  async clearMistakes() {
    return tx("mistakes", "readwrite", (s) => s.clear());
  },

  async putMistakeRaw(item) {
    return tx("mistakes", "readwrite", (s) => s.put(item));
  },

  async saveVocabFileHandle(handle) {
    return tx("handles", "readwrite", (s) => s.put({ key: "vocabFile", handle }));
  },

  async getVocabFileHandle() {
    const db = await openDB();
    return new Promise((resolve) => {
      const req = db.transaction("handles", "readonly").objectStore("handles").get("vocabFile");
      req.onsuccess = () => resolve(req.result ? req.result.handle : null);
      req.onerror = () => resolve(null);
    });
  },
};
