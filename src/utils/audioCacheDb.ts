import type { NarratorVoiceOption, TimedWordSpan } from "../data/episodePlan";
import type { SceneSegmentSpan } from "../hooks/useVideoStudio";

const DB_NAME = "sekar-tts-browser-cache";
const STORE_NAME = "scene-audio";
const SEGMENT_STORE_NAME = "segment-audio";
const DB_VERSION = 2;

export interface CachedSegmentAudioRef {
  filename: string;
  wavBytes: ArrayBuffer;
  mp3Bytes?: ArrayBuffer;
  source?: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
  isPlaceholder?: boolean;
}

export interface CachedSceneAudioRecord {
  signature: string;
  rawWav: ArrayBuffer;
  rawDurationSec: number;
  playbackRate: number;
  gainMultiplier: number;
  durationSec: number;
  modelUsed: string;
  voiceUsed?: NarratorVoiceOption["id"];
  speedUsed?: number;
  segmentSpans?: SceneSegmentSpan[];
  segmentAudios?: CachedSegmentAudioRef[];
  alignmentWords?: TimedWordSpan[];
  savedAt: number;
}

export interface CachedSegmentAudioRecord {
  key: string;
  sceneId: string;
  filename: string;
  rawWav: ArrayBuffer;
  modelUsed: string;
  voiceUsed: string;
  speedUsed: number;
  words?: {
    word: string;
    startSec: number;
    endSec: number;
    startChar?: number;
    endChar?: number;
  }[];
  savedAt: number;
}

function openAudioCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "signature" });
        }
        if (!db.objectStoreNames.contains(SEGMENT_STORE_NAME)) {
          db.createObjectStore(SEGMENT_STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function readSceneAudioFromIdb(
  signature: string
): Promise<CachedSceneAudioRecord | null> {
  const db = await openAudioCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(signature);
      req.onsuccess = () => {
        const val = req.result as CachedSceneAudioRecord | undefined;
        resolve(val ?? null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function writeSceneAudioToIdb(
  record: CachedSceneAudioRecord
): Promise<void> {
  const db = await openAudioCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function readSegmentAudioFromIdb(
  key: string
): Promise<CachedSegmentAudioRecord | null> {
  const db = await openAudioCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(SEGMENT_STORE_NAME)) {
        resolve(null);
        return;
      }
      const tx = db.transaction(SEGMENT_STORE_NAME, "readonly");
      const store = tx.objectStore(SEGMENT_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result as CachedSegmentAudioRecord | undefined;
        resolve(val ?? null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function writeSegmentAudioToIdb(
  record: CachedSegmentAudioRecord
): Promise<void> {
  const db = await openAudioCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(SEGMENT_STORE_NAME)) {
        resolve();
        return;
      }
      const tx = db.transaction(SEGMENT_STORE_NAME, "readwrite");
      const store = tx.objectStore(SEGMENT_STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function readAllSegmentAudiosFromIdb(): Promise<
  CachedSegmentAudioRecord[]
> {
  const db = await openAudioCacheDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(SEGMENT_STORE_NAME)) {
        resolve([]);
        return;
      }
      const tx = db.transaction(SEGMENT_STORE_NAME, "readonly");
      const store = tx.objectStore(SEGMENT_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const val = req.result as CachedSegmentAudioRecord[] | undefined;
        resolve(Array.isArray(val) ? val : []);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function readAllSceneAudiosFromIdb(): Promise<
  CachedSceneAudioRecord[]
> {
  const db = await openAudioCacheDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        resolve([]);
        return;
      }
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const val = req.result as CachedSceneAudioRecord[] | undefined;
        resolve(Array.isArray(val) ? val : []);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function deleteSceneAudioFromIdb(
  signature: string
): Promise<void> {
  if (!signature) return;
  const db = await openAudioCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        resolve();
        return;
      }
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(signature);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteSegmentAudiosFromIdb(match: {
  keys?: string[];
  sceneId?: string;
  filename?: string;
}): Promise<void> {
  const db = await openAudioCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(SEGMENT_STORE_NAME)) {
        resolve();
        return;
      }
      const tx = db.transaction(SEGMENT_STORE_NAME, "readwrite");
      const store = tx.objectStore(SEGMENT_STORE_NAME);
      if (Array.isArray(match.keys) && match.keys.length > 0) {
        for (const k of match.keys) {
          if (k) store.delete(k);
        }
      }
      if (match.sceneId || match.filename) {
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const rec = cursor.value as CachedSegmentAudioRecord | undefined;
          const matchesScene = match.sceneId ? rec?.sceneId === match.sceneId : true;
          const matchesFile = match.filename ? rec?.filename === match.filename : true;
          if (rec && matchesScene && matchesFile) {
            cursor.delete();
          }
          cursor.continue();
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

