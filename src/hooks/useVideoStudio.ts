import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ARABIC_VERSE_STYLE_PROMPT,
  ActiveVerseDisplay,
  CharacterAlignment,
  DEFAULT_TTS_SPEED,
  DEFAULT_VOICE_ID,
  ENV_VOICE_ID_TOKEN,
  EPISODE_1_SCENES,
  NarrationSegment,
  NarratorVoiceOption,
  TimedWordSpan,
  VERSE_RECITATION_STYLE_PROMPT,
  VideoScene,
  WordEmphasis,
  normalizeTtsSpeed,
  parseNarrationWithBullets,
  resolveVerseVoice,
} from "../data/episodePlan";
import {
  deleteSceneAudioFromIdb,
  deleteSegmentAudiosFromIdb,
  readAllSceneAudiosFromIdb,
  readAllSegmentAudiosFromIdb,
  readSceneAudioFromIdb,
  readSegmentAudioFromIdb,
  writeSceneAudioToIdb,
  writeSegmentAudioToIdb,
} from "../utils/audioCacheDb";
import { renderVideoFrame } from "../utils/videoCanvasRenderer";
import {
  StitchedWavSpan,
  audioBufferToPcm16Wav,
  base64ToUint8Array,
  createSilenceWav,
  findActiveSpeechWindowSec,
  isAudioBufferSilent,
  isPcm16WavSilent,
  replaceSegmentInMergedWav,
  sliceWavBySeconds,
  stitchSegmentedWavs,
  timeStretchPcm16MonoWav,
} from "../utils/wavUtils";
import { ReviewAudioChangeRecord } from "../utils/animationReviewAnalyzer";
import {
  buildAndDownloadAudioZip,
  buildDescriptiveAudioFilename,
  buildDescriptiveVideoFilename,
  buildSceneVideoFilename,
  encodePcm16WavToMp3,
  getSegmentAudioFilename,
  isValidStudioAudioFilename,
  parseAudioSlotFromFilename,
  remapAudioFilenameSlot,
} from "../utils/mp3ZipExport";
import { normalizeNumbersForTts } from "../utils/turkishNumberNormalizer";
import {
  PersistedCustomBackground,
  PersistedSegmentTimingSnapshot,
  PersistedStudioSettings,
  PersistedTimingOffsets,
  applyPersistedPatchesToScenes,
  buildPersistedStudioSettings,
  clearLegacyLocalStorageWorkspace,
  fetchProjectStateFromPublic,
  fetchStudioSettingsFromServer,
  readStudioSettingsFromLocalStorage,
  saveProjectStateToServer,
  writeStudioSettingsToLocalStorage,
} from "../utils/studioSettings";
import {
  BackgroundPresetId,
  CanvasBackgroundLayer,
  CustomBackgroundInfo,
  DEFAULT_BACKGROUND_PRESET,
  bakeSoftenedBackgroundCanvas,
  clearBakedBackgroundCacheEntry,
  getPresetOptionById,
  isValidPersistedBackgroundPreset,
  preloadBackgroundNunLogo,
  reloadBackgroundNunLogo,
} from "../utils/backgroundDepth";

export type VideoAspectRatio = "9:16";
export type PlaybackSpeed = 1 | 2;
export const PLAYBACK_SPEEDS: PlaybackSpeed[] = [1, 2];
export type Mp4ConvertStage = "audio" | "upload" | "transcode" | "download";

export type VideoExportTarget =
  | { kind: "full"; silent?: boolean }
  | { kind: "scene"; sceneId: string; silent?: boolean }
  | { kind: "segment"; sceneId: string; segmentIndex: number; silent?: boolean };

export type AudioChangeRecord = ReviewAudioChangeRecord;

export interface AudioUpdateNoticeState {
  visible: boolean;
  lastUpdatedAt: number | null;
  changes: AudioChangeRecord[];
}

export interface SceneSegmentSpan {
  kind: "narrator" | "verse";
  text?: string;
  startProgress: number;
  endProgress: number;
  startSec?: number;
  endSec?: number;
  verseRef?: string;
  verseArabic?: string;
  verseTurkish?: string;
  verseLines?: NarrationSegment["verseLines"];
  emphasisWords?: NarrationSegment["emphasisWords"];
  wordTimings?: TimedWordSpan[];
  keepTurkishDock?: boolean;
  visualPhase?: string;
  segmentSource?: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
  speedUsed?: number;
}

export interface SelectedSegmentAnchor {
  sceneId: string;
  segmentIndex: number;
  startSec: number;
}

export function resolveActiveSegmentFlatIndex<
  T extends {
    sceneId: string;
    segmentIndex: number;
    startSec: number;
    endSec?: number;
  },
>(
  flat: T[],
  currentTime: number,
  anchor: SelectedSegmentAnchor | null,
  isPlaying: boolean
): number {
  if (flat.length === 0) return 0;

  if (anchor) {
    const anchorIdx = flat.findIndex(
      (item) =>
        item.sceneId === anchor.sceneId &&
        item.segmentIndex === anchor.segmentIndex
    );
    if (anchorIdx >= 0) {
      const anchored = flat[anchorIdx];
      const tol = isPlaying ? 0.04 : 0.12;
      if (Math.abs(currentTime - anchored.startSec) <= tol) {
        return anchorIdx;
      }
      if (
        typeof anchored.endSec === "number" &&
        anchored.endSec > anchored.startSec + 0.02 &&
        currentTime >= anchored.startSec - 0.03 &&
        currentTime < anchored.endSec - 0.01
      ) {
        return anchorIdx;
      }
    }
  }

  let activeIdx = 0;
  for (let i = 0; i < flat.length; i++) {
    if (currentTime >= flat[i].startSec - 0.03) {
      activeIdx = i;
    }
  }
  return activeIdx;
}

export type SceneVoiceSource =
  | "idle"
  | "voicing"
  | "local-mp3"
  | "cache-idb"
  | "cache-server"
  | "api-fresh"
  | "mixed"
  | "error";

export interface SceneVoiceDiagnostic {
  source: SceneVoiceSource;
  modelUsed?: string;
  voiceUsed?: NarratorVoiceOption["id"];
  totalSegments: number;
  apiSegments: number;
  cachedSegments: number;
  durationSec?: number;
  updatedAt?: number;
  errorMessage?: string;
  errorCode?: "QUOTA_EXCEEDED" | "AUTH_ERROR" | "TTS_ERROR";
}

export interface ApiKeyStatusState {
  checked: boolean;
  isCheckingApiKey: boolean;
  apiKeyConfigured: boolean;
  keySource: string | null;
  voiceIdConfigured: boolean;
  serverVoiceId: string | null;
  defaultModel: string;
  cacheFileCount: number;
  lastCallResult: "none" | "ok" | "quota-exceeded" | "auth-error" | "error";
  lastModelUsed: string | null;
  lastUpdatedAt: number | null;
  lastErrorMessage: string | null;
}

export interface SceneSegmentAudioData {
  filename: string;
  wavBytes: Uint8Array;
  mp3Bytes?: Uint8Array;
  source: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
  gainMultiplier?: number;
  words?: ServerWordTiming[];
  modelUsed?: string;
  voiceId?: string;
  speedUsed?: number;
  baseWavBytes?: Uint8Array;
  baseSpeedUsed?: number;
  isPlaceholder?: boolean;
}

export interface SceneAudioAsset {
  rawWav: Uint8Array;
  audioBuffer: AudioBuffer;
  rawDurationSec: number;
  playbackRate: number;
  gainMultiplier: number;
  durationSec: number;
  modelUsed: string;
  voiceUsed: NarratorVoiceOption["id"];
  speedUsed?: number;
  voicedAt?: number;
  fromCache?: boolean;
  sourceKind?: SceneVoiceSource;
  segmentSpans?: SceneSegmentSpan[];
  segmentAudios?: SceneSegmentAudioData[];
  alignmentWords?: TimedWordSpan[];
}

export interface DeletedSegmentUndoEntry {
  sceneId: string;
  sceneIndex: number;
  segmentIndex: number;
  segment: NarrationSegment;
  prevSegOffsetSec?: number;
  prevSegmentSpan?: SceneSegmentSpan;
  prevSegmentAudio?: SceneSegmentAudioData;
}

export interface GithubSyncFileEntry {
  path: string;
  folder: string;
  action: "added" | "modified" | "deleted";
  bytes?: number;
  changedSinceAppLoad?: boolean;
}

export interface GithubSyncReport {
  repo: string;
  branch: string;
  commitSha?: string;
  commitUrl?: string;
  noChanges?: boolean;
  totalCommittedFiles: number;
  unchangedFileCount: number;
  syncedFiles: GithubSyncFileEntry[];
  syncedFolders: string[];
  timestamp: number;
}

export interface GithubDiffReport {
  repo: string;
  branch: string;
  changedFiles: GithubSyncFileEntry[];
  changedFolders: string[];
  unchangedCount: number;
  checkedAt: number;
}

export type MediaCategory = "photos" | "videos" | "documents";

export interface MediaAssetItem {
  name: string;
  category: MediaCategory;
  url: string;
  ext: string;
  sizeBytes: number;
  updatedAtMs: number;
}

export interface MediaLibraryState {
  photos: MediaAssetItem[];
  videos: MediaAssetItem[];
  documents: MediaAssetItem[];
  resolvedLogo: {
    name: string;
    url: string;
    sizeBytes: number;
    updatedAtMs: number;
  } | null;
}

export interface GithubAudioUploadNotification {
  type: "success" | "error";
  message: string;
  fileCount?: number;
  branch?: string;
  commitSha?: string;
  commitUrl?: string;
  syncedFiles?: GithubSyncFileEntry[];
  syncedFolders?: string[];
  unchangedFileCount?: number;
  noChanges?: boolean;
  timestamp: number;
}

interface DraftSpeechChunk {
  kind: "narrator" | "verse";
  text: string;
  verseRef?: string;
  verseArabic?: string;
  verseTurkish?: string;
  verseLines?: NarrationSegment["verseLines"];
  emphasisWords?: NarrationSegment["emphasisWords"];
  keepTurkishDock?: boolean;
  visualPhase?: string;
  pauseBeforeSec?: number;
  pauseAfterSec?: number;
  verseGroupIndex: number;
  startWeight: number;
  endWeight: number;
}

export type TtsModelId =
  | "eleven_multilingual_v2"
  | "eleven_turbo_v2_5"
  | "eleven_flash_v2_5";

export const TTS_MODEL_OPTIONS: { id: TtsModelId; label: string }[] = [
  {
    id: "eleven_multilingual_v2",
    label: "Eleven Multilingual v2 — Türkçe & Arapça En Yüksek Kalite",
  },
  {
    id: "eleven_turbo_v2_5",
    label: "Eleven Turbo v2.5 — Dengeli & Hızlı",
  },
  {
    id: "eleven_flash_v2_5",
    label: "Eleven Flash v2.5 — Çok Düşük Gecikme",
  },
];

const TARGET_CHARS_PER_SEC = 12.2;
const TARGET_RMS = 0.16;
const DEFAULT_TTS_MODEL: TtsModelId = "eleven_multilingual_v2";
const INTER_SCENE_DELAY_MS = 500;
const INTER_BLOCK_DELAY_MS = 250;

interface ServerWordTiming {
  word: string;
  startSec: number;
  endSec: number;
  startChar?: number;
  endChar?: number;
}

function buildSegmentIdbKey(
  modelId: string,
  voiceId: string,
  speed: number,
  cleanText: string
): string {
  return `seg-v1::${modelId || DEFAULT_TTS_MODEL}::${voiceId || DEFAULT_VOICE_ID}::${normalizeTtsSpeed(speed).toFixed(2)}::${cleanText.trim()}`;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function compareSegmentAudioFilename(a: string, b: string): number {
  const sa = parseAudioSlotFromFilename(a);
  const sb = parseAudioSlotFromFilename(b);
  if (sa && sb) {
    if (sa.sceneIndex !== sb.sceneIndex) return sa.sceneIndex - sb.sceneIndex;
    if (sa.segmentIndexZeroBased !== sb.segmentIndexZeroBased) {
      return sa.segmentIndexZeroBased - sb.segmentIndexZeroBased;
    }
  }
  return a.localeCompare(b);
}

function buildSceneNarrationFromSegments(segments: NarrationSegment[]): {
  narration: string;
  subtitleText: string;
} {
  const nonEmpty = segments
    .map((seg) => seg.text)
    .filter((t) => t.trim().length > 0);
  const narration = nonEmpty.join("\n");
  const subtitleText = parseNarrationWithBullets(narration).spokenText;
  return { narration, subtitleText };
}

function buildInsertedSegmentMeta(
  prevSeg: NarrationSegment | undefined,
  prevIndex: number,
  existingSegments: NarrationSegment[],
  sceneIndex: number
): { customLabel: string; visualPhase: string } {
  const rawBaseLabel =
    prevSeg?.customLabel?.trim() ||
    prevSeg?.verseRef?.trim() ||
    (prevSeg?.visualPhase
      ? prevSeg.visualPhase
          .replace(/^s\d+-/, "")
          .replace(/-/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase())
      : "") ||
    `Bölüm ${prevIndex + 1}`;
  const baseLabel =
    rawBaseLabel.replace(/\s*·\s*Ek\s*\d+$/i, "").trim() ||
    `Bölüm ${prevIndex + 1}`;

  const usedLabels = new Set(
    existingSegments.map((s) => (s.customLabel || s.verseRef || "").trim())
  );
  let ekNum = 1;
  let candidateLabel = `${baseLabel} · Ek ${ekNum}`;
  while (usedLabels.has(candidateLabel)) {
    ekNum += 1;
    candidateLabel = `${baseLabel} · Ek ${ekNum}`;
  }

  const rawBasePhase =
    prevSeg?.visualPhase?.trim() || `s${sceneIndex}-bolum-${prevIndex + 1}`;
  const basePhase = rawBasePhase.replace(/-ek-\d+$/i, "");
  const usedPhases = new Set(
    existingSegments.map((s) => (s.visualPhase || "").trim())
  );
  let phaseNum = ekNum;
  let candidatePhase = `${basePhase}-ek-${phaseNum}`;
  while (usedPhases.has(candidatePhase)) {
    phaseNum += 1;
    candidatePhase = `${basePhase}-ek-${phaseNum}`;
  }

  return {
    customLabel: candidateLabel,
    visualPhase: candidatePhase,
  };
}

function computeKeepAudioFilenames(
  currentScenes: VideoScene[],
  knownServerFiles: string[] = []
): string[] {
  const out: string[] = [];
  const filesBySlot = new Map<string, string[]>();
  for (const name of knownServerFiles) {
    const slot = parseAudioSlotFromFilename(name);
    if (!slot) continue;
    const key = `${slot.sceneIndex}-${slot.segmentIndexZeroBased}`;
    const list = filesBySlot.get(key) || [];
    list.push(name);
    filesBySlot.set(key, list);
  }

  const pushSlotKeep = (sceneIndex: number, segIdx: number, rawText: string) => {
    out.push(buildDescriptiveAudioFilename(sceneIndex, segIdx, rawText));
    out.push(getSegmentAudioFilename(sceneIndex, segIdx));
    const existing = filesBySlot.get(`${sceneIndex}-${segIdx}`);
    if (existing) {
      for (const f of existing) out.push(f);
    }
  };

  for (const sc of currentScenes) {
    if (sc.audioCleared) continue;
    if (sc.segments && sc.segments.length > 0) {
      sc.segments.forEach((seg, segIdx) => {
        if (seg.audioCleared) return;
        const spoken = parseNarrationWithBullets(seg.text || "").spokenText;
        if (spoken.trim() || (seg.text || "").trim()) {
          pushSlotKeep(sc.index, segIdx, spoken || seg.text || "");
        }
      });
    } else {
      const spoken = parseNarrationWithBullets(sc.narration || "").spokenText;
      if (spoken.trim() || (sc.narration || "").trim()) {
        pushSlotKeep(sc.index, 0, spoken || sc.narration || "");
      }
    }
  }
  return Array.from(new Set(out)).sort(compareSegmentAudioFilename);
}

function estimateWordTimingsFromAudio(
  rawText: string,
  wavBytes: Uint8Array
): ServerWordTiming[] {
  const clean = rawText.trim();
  if (!clean) return [];
  const isArabic = isPureArabicText(clean);
  const spokenText = isArabic ? clean : normalizeNumbersForTts(clean);
  const words = spokenText.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const active = findActiveSpeechWindowSec(wavBytes);
  const activeSpan = Math.max(0.05, active.endSec - active.startSec);
  const weights = words.map((w) => Math.max(1, w.length) + 1.2);
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || words.length;

  let acc = 0;
  let charCursor = 0;
  return words.map((word, idx) => {
    const startRatio = acc / totalWeight;
    acc += weights[idx];
    const endRatio = acc / totalWeight;
    const startSec = active.startSec + startRatio * activeSpan;
    const endSec = Math.max(startSec + 0.02, active.startSec + endRatio * activeSpan);
    const startChar = charCursor;
    const endChar = charCursor + word.length - 1;
    charCursor += word.length + 1;
    return {
      word,
      startSec,
      endSec,
      startChar,
      endChar,
    };
  });
}

async function tryLoadLocalSegmentMp3(
  filenameOrCandidates: string | string[],
  rawText: string,
  ctx: AudioContext,
  computeGain: (buf: AudioBuffer) => number,
  signal?: AbortSignal
): Promise<{
  filename: string;
  wavBytes: Uint8Array;
  mp3Bytes: Uint8Array;
  decodedBuffer: AudioBuffer;
  gainMultiplier: number;
  words: ServerWordTiming[];
} | null> {
  const candidates = Array.from(
    new Set(
      (Array.isArray(filenameOrCandidates)
        ? filenameOrCandidates
        : [filenameOrCandidates]
      ).filter(Boolean)
    )
  );
  for (const filename of candidates) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    try {
      const res = await fetch(`/audio/${encodeURIComponent(filename)}`, {
        method: "GET",
        cache: "no-store",
        signal,
      });
      if (!res.ok) continue;
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      if (
        contentType.includes("text/html") ||
        contentType.includes("application/json")
      ) {
        continue;
      }
      const arrayBuffer = await res.arrayBuffer();
      if (arrayBuffer.byteLength <= 128) continue;
      const mp3Bytes = new Uint8Array(arrayBuffer);
      const decodedBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
      if (
        !decodedBuffer ||
        decodedBuffer.duration <= 0.05 ||
        isAudioBufferSilent(decodedBuffer)
      ) {
        continue;
      }
      const wavBytes = audioBufferToPcm16Wav(decodedBuffer);
      if (isPcm16WavSilent(wavBytes)) {
        continue;
      }
      const gainMultiplier = computeGain(decodedBuffer);
      const words = estimateWordTimingsFromAudio(rawText, wavBytes);
      return {
        filename,
        wavBytes,
        mp3Bytes,
        decodedBuffer,
        gainMultiplier,
        words,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
    }
  }
  return null;
}

function sortPreferredSlotFilenames(
  files: string[],
  preferredDescriptive?: string
): string[] {
  return [...files].sort((a, b) => {
    if (preferredDescriptive) {
      if (a === preferredDescriptive && b !== preferredDescriptive) return -1;
      if (b === preferredDescriptive && a !== preferredDescriptive) return 1;
    }
    const aCanon = /^Sahne \d{2} - Bölüm \d{2}/.test(a);
    const bCanon = /^Sahne \d{2} - Bölüm \d{2}/.test(b);
    if (aCanon !== bCanon) return aCanon ? -1 : 1;
    return a.localeCompare(b);
  });
}

function mapSegmentWordsToScene(
  rawWords: ServerWordTiming[] | undefined,
  span: StitchedWavSpan
): TimedWordSpan[] {
  if (!rawWords || rawWords.length === 0) return [];
  const segDur = Math.max(0.01, span.endSec - span.startSec);
  const rawDur = Math.max(0.01, span.trimmedRawDurSec);
  const scale = segDur / rawDur;

  return rawWords
    .filter((w) => w && typeof w.word === "string" && w.word.trim().length > 0)
    .map((w) => {
      const relStart = Math.max(0, w.startSec - span.trimStartSec);
      const relEnd = Math.max(relStart, w.endSec - span.trimStartSec);
      const sceneStartSec =
        span.startSec + Math.min(segDur, relStart * scale);
      const sceneEndSec =
        span.startSec + Math.min(segDur, relEnd * scale);
      const startRatio = Math.min(
        1,
        Math.max(0, (sceneStartSec - span.startSec) / segDur)
      );
      const endRatio = Math.min(
        1,
        Math.max(startRatio, (sceneEndSec - span.startSec) / segDur)
      );
      return {
        word: w.word,
        startSec: sceneStartSec,
        endSec: sceneEndSec,
        startRatio,
        endRatio,
        startChar: w.startChar,
        endChar: w.endChar,
      };
    });
}

function normalizeTokenForMatch(token: string): string {
  return token
    .toLocaleLowerCase("tr-TR")
    .replace(/[.,!?;:"'()“”│…]/g, "")
    .trim();
}

function calibrateEmphasisWords(
  emphasisWords: WordEmphasis[] | undefined,
  wordTimings: TimedWordSpan[]
): WordEmphasis[] | undefined {
  if (!emphasisWords || emphasisWords.length === 0) return emphasisWords;
  if (wordTimings.length === 0) return emphasisWords;

  return emphasisWords.map((ew) => {
    const target = normalizeTokenForMatch(ew.word);
    if (!target) return ew;
    const matched = wordTimings.find((wt) =>
      normalizeTokenForMatch(wt.word).includes(target)
    );
    if (!matched) return ew;
    return {
      ...ew,
      startRatio: matched.startRatio,
      endRatio: Math.min(1, Math.max(matched.startRatio + 0.04, matched.endRatio)),
    };
  });
}

const SCENE_ARRIVAL_CUES: Record<string, number[]> = {
  "scene-1": [0.42, 0.72, 0.92],
  "scene-2": [0.24, 0.56, 0.86],
  "scene-3": [0.22, 0.54, 0.84],
  "scene-4": [0.22, 0.5, 0.78],
  "scene-5": [0.22, 0.5, 0.8],
  "scene-6": [0.24, 0.56, 0.84],
  "scene-7": [0.22, 0.5, 0.82],
  "scene-8": [0.28, 0.58, 0.88],
  "scene-9": [0.26, 0.68],
  "scene-10": [0.24, 0.52, 0.78],
};

function getSceneArrivalCues(
  sceneId: string,
  asset?: SceneAudioAsset
): number[] {
  if (sceneId === "scene-1" && asset?.segmentSpans?.length) {
    const turkishSeg = asset.segmentSpans.find(
      (s) => s.visualPhase === "s1-turkish-trans"
    );
    const wisdomSeg = asset.segmentSpans.find(
      (s) => s.visualPhase === "s1-wisdom"
    );
    const explainSeg = asset.segmentSpans.find(
      (s) => s.visualPhase === "s1-explain-360-114"
    );
    const div24Seg = asset.segmentSpans.find(
      (s) => s.visualPhase === "s1-div24-19"
    );
    const div129Seg = asset.segmentSpans.find(
      (s) => s.visualPhase === "s1-div129-19"
    );
    const name19Seg = asset.segmentSpans.find(
      (s) => s.visualPhase === "s1-name-19"
    );
    const transSeg = asset.segmentSpans.find(
      (s) =>
        s.visualPhase === "s1-trans-q1" ||
        s.visualPhase === "s1-transition-part2"
    );
    const cues: number[] = [];
    if (turkishSeg) cues.push(turkishSeg.endProgress);
    if (wisdomSeg) {
      const wSpan = wisdomSeg.endProgress - wisdomSeg.startProgress;
      cues.push(wisdomSeg.startProgress + wSpan * 0.48);
      cues.push(wisdomSeg.startProgress + wSpan * 0.88);
    }
    if (explainSeg) {
      const eSpan = explainSeg.endProgress - explainSeg.startProgress;
      cues.push(explainSeg.startProgress + eSpan * (div24Seg ? 0.54 : 0.24));
    }
    if (div24Seg) {
      cues.push(div24Seg.startProgress);
    }
    if (div129Seg) {
      cues.push(div129Seg.startProgress);
    } else if (explainSeg && name19Seg) {
      const cyclicStart =
        explainSeg.startProgress +
        (explainSeg.endProgress - explainSeg.startProgress) * 0.45;
      cues.push(cyclicStart + (name19Seg.startProgress - cyclicStart) * 0.56);
    }
    if (transSeg) cues.push(transSeg.startProgress);
    if (cues.length > 0) return cues;
  }
  return SCENE_ARRIVAL_CUES[sceneId] || [];
}

function computeClipGainMultiplier(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0);
  if (data.length === 0) return 1;
  let sumSq = 0;
  const step = Math.max(1, Math.floor(data.length / 24000));
  let samples = 0;
  for (let i = 0; i < data.length; i += step) {
    const v = data[i];
    sumSq += v * v;
    samples++;
  }
  const rms = samples > 0 ? Math.sqrt(sumSq / samples) : TARGET_RMS;
  if (rms < 0.005) return 1;
  return Math.min(1.55, Math.max(0.72, TARGET_RMS / rms));
}

function isPureArabicText(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text) && !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(text);
}

function splitByScriptBoundaries(paragraph: string): string[] {
  const hasArabic = /[\u0600-\u06FF]/.test(paragraph);
  const hasLatin = /[A-Za-zÇĞİÖŞÜçğıöşü]/.test(paragraph);
  if (!hasArabic || !hasLatin) {
    return [paragraph];
  }

  const parts = paragraph
    .split(/([\u0600-\u06FF][\u0600-\u06FF\s،؛؟ـ0-9\u064B-\u065F\u0670]*)/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [paragraph];
}

function splitOnlyArabicAndTurkish(text: string): string[] {
  const clean = text.trim();
  if (!clean) return [];

  const paragraphs = clean
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const rawBlocks: string[] = [];
  for (const para of paragraphs) {
    rawBlocks.push(...splitByScriptBoundaries(para));
  }

  const merged: string[] = [];
  for (const blk of rawBlocks) {
    const blkIsArabic = isPureArabicText(blk);
    const prev = merged[merged.length - 1];
    if (prev !== undefined && !isPureArabicText(prev) && !blkIsArabic) {
      merged[merged.length - 1] = `${prev}\n${blk}`;
    } else {
      merged.push(blk);
    }
  }
  return merged.length > 0 ? merged : [clean];
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timerId = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function splitLongClause(clause: string, maxLen: number): string[] {
  if (clause.length <= maxLen) return [clause];

  const subClauses = clause
    .split(/(?<=[,;:])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = "";

  const pushWordSplit = (text: string) => {
    const words = text.split(/\s+/).filter(Boolean);
    const numPieces = Math.max(2, Math.ceil(text.length / maxLen));
    const targetLen = Math.ceil(text.length / numPieces);
    let piece = "";
    for (const w of words) {
      const next = piece ? `${piece} ${w}` : w;
      if (next.length > maxLen && piece) {
        chunks.push(piece);
        piece = w;
      } else if (piece && piece.length >= targetLen && next.length > targetLen + 15) {
        chunks.push(piece);
        piece = w;
      } else {
        piece = next;
      }
    }
    if (piece) chunks.push(piece);
  };

  for (const sub of subClauses) {
    if (sub.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      pushWordSplit(sub);
      continue;
    }
    const next = current ? `${current} ${sub}` : sub;
    if (next.length > maxLen && current) {
      chunks.push(current);
      current = sub;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function splitTextForSpeech(text: string, maxLen = 165): string[] {
  const clean = text.trim();
  if (!clean) return [];

  const paragraphs = clean
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];

  for (const para of paragraphs) {
    const scriptBlocks = splitByScriptBoundaries(para);
    for (const block of scriptBlocks) {
      const sentences = block
        .split(/(?<=[.!?…;:])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);

      let pending = "";
      for (const s of sentences) {
        if (s.length > maxLen) {
          if (pending) {
            chunks.push(pending);
            pending = "";
          }
          chunks.push(...splitLongClause(s, maxLen));
          continue;
        }
        const combined = pending ? `${pending} ${s}` : s;
        if (combined.length > maxLen && pending) {
          chunks.push(pending);
          pending = s;
        } else {
          pending = combined;
        }
      }
      if (pending) {
        chunks.push(pending);
      }
    }
  }

  return chunks;
}

function splitInternalPauseSegment(
  rawText: string,
  internalPause?: NarrationSegment["internalPauseAfterPhrase"]
): { part1: string; part2: string; pauseSec: number } | null {
  if (!internalPause?.phrase || !(internalPause.pauseSec > 0)) return null;
  const escaped = internalPause.phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(${escaped}[.,!?;:]?)\\s+`, "i").exec(rawText);
  if (!match || match.index === undefined) return null;
  const splitAt = match.index + match[0].length;
  const part1 = rawText.slice(0, match.index + match[1].length).trim();
  const part2 = rawText.slice(splitAt).trim();
  if (!part1 || !part2) return null;
  return { part1, part2, pauseSec: internalPause.pauseSec };
}

function buildDraftSpeechQueue(scene: VideoScene): {
  chunks: DraftSpeechChunk[];
  estimatedSec: number;
} {
  const rawSegments: NarrationSegment[] =
    scene.segments && scene.segments.length > 0
      ? scene.segments
      : [{ kind: "narrator", text: parseNarrationWithBullets(scene.narration).spokenText }];

  const prelim: Omit<DraftSpeechChunk, "startWeight" | "endWeight">[] = [];
  let verseGroupCounter = 0;

  for (const seg of rawSegments) {
    const cleanSpeech = parseNarrationWithBullets(seg.text).spokenText;
    if (!cleanSpeech) continue;
    const groupIdx = seg.kind === "verse" ? ++verseGroupCounter : 0;
    const finalPauseAfter =
      seg.pauseAfterSec ?? (seg.kind === "verse" ? 1.25 : 0.6);
    const splitPause = splitInternalPauseSegment(
      cleanSpeech,
      seg.internalPauseAfterPhrase
    );
    const subBlocks = splitPause
      ? [
          {
            text: splitPause.part1,
            pauseBefore: seg.pauseBeforeSec ?? 0,
            pauseAfter: splitPause.pauseSec,
          },
          {
            text: splitPause.part2,
            pauseBefore: 0,
            pauseAfter: finalPauseAfter,
          },
        ]
      : [
          {
            text: cleanSpeech,
            pauseBefore: seg.pauseBeforeSec ?? 0,
            pauseAfter: finalPauseAfter,
          },
        ];

    subBlocks.forEach((blk) => {
      const parts = splitTextForSpeech(blk.text, 165);
      parts.forEach((part, pIdx) => {
        const isLastPart = pIdx === parts.length - 1;
        prelim.push({
          kind: seg.kind,
          text: part,
          verseRef: seg.verseRef,
          verseArabic: seg.verseArabic,
          verseTurkish: seg.verseTurkish,
          verseLines: seg.verseLines,
          emphasisWords: seg.emphasisWords,
          keepTurkishDock: seg.keepTurkishDock,
          visualPhase: seg.visualPhase,
          pauseBeforeSec: pIdx === 0 ? blk.pauseBefore : 0,
          pauseAfterSec: isLastPart ? blk.pauseAfter : 0,
          verseGroupIndex: groupIdx,
        });
      });
    });
  }

  const chunkDurations = prelim.map(
    (c) =>
      (c.pauseBeforeSec ?? 0) +
      Math.max(6, c.text.length) / TARGET_CHARS_PER_SEC +
      (c.pauseAfterSec ?? 0)
  );
  const totalSecEst = chunkDurations.reduce((sum, d) => sum + d, 0);
  let acc = 0;
  const chunks: DraftSpeechChunk[] = prelim.map((c, idx) => {
    const d = chunkDurations[idx];
    const startWeight = totalSecEst > 0 ? acc / totalSecEst : 0;
    acc += d;
    const endWeight = totalSecEst > 0 ? acc / totalSecEst : 1;
    return { ...c, startWeight, endWeight };
  });

  const estimatedSec = Math.max(6, Math.min(360, totalSecEst));
  return { chunks, estimatedSec };
}

function sanitizeDurationSec(rawSec: number, fallbackSec: number): number {
  const safeFallback =
    Number.isFinite(fallbackSec) && fallbackSec > 0
      ? Math.min(360, Math.max(4, fallbackSec))
      : 20;
  if (!Number.isFinite(rawSec) || rawSec <= 0) {
    return safeFallback;
  }
  if (rawSec > 600) {
    const asSeconds = rawSec / 1000;
    if (asSeconds >= 3 && asSeconds <= 360) {
      return asSeconds;
    }
    return Math.min(360, Math.max(safeFallback, 10));
  }
  return Math.max(2, Math.min(360, rawSec));
}

function getActiveVerseAtProgress(
  scene: VideoScene,
  localProgress: number,
  asset?: SceneAudioAsset
): ActiveVerseDisplay | null {
  if (!scene.segments || scene.segments.length === 0) return null;
  const p = Math.min(1, Math.max(0, localProgress));

  if (asset?.segmentSpans && asset.segmentSpans.length > 0) {
    for (let i = 0; i < asset.segmentSpans.length; i++) {
      const span = asset.segmentSpans[i];
      const nextSpan = asset.segmentSpans[i + 1];
      const slotEnd = nextSpan ? nextSpan.startProgress : 1.0;
      const inSpan =
        i < asset.segmentSpans.length - 1
          ? p >= span.startProgress && p < slotEnd
          : p >= span.startProgress && p <= 1.0;

      if (inSpan) {
        const hasVersePayload =
          Boolean(span.verseRef) &&
          (Boolean(span.verseTurkish) || Boolean(span.verseLines?.length));

        if (span.kind === "verse" && hasVersePayload) {
          const spanLen = Math.max(0.0001, slotEnd - span.startProgress);
          const hasArabic =
            Boolean(span.verseArabic?.trim()) ||
            Boolean(span.verseLines?.some((l) => Boolean(l.arabic?.trim())));
          return {
            verseRef: span.verseRef!,
            verseArabic: span.verseArabic,
            verseTurkish:
              span.verseTurkish ||
              span.verseLines?.map((l) => l.turkish).join(" ") ||
              "",
            verseLines: span.verseLines,
            emphasisWords: span.emphasisWords,
            wordTimings: span.wordTimings,
            segmentProgress: Math.min(
              1,
              Math.max(0, (p - span.startProgress) / spanLen)
            ),
            hasArabicAudio: hasArabic,
            keepTurkishDock: span.keepTurkishDock,
            visualPhase: span.visualPhase,
          };
        }
        if (span.visualPhase) {
          return {
            verseRef: "",
            verseTurkish: "",
            segmentProgress: 0,
            hasArabicAudio: false,
            visualPhase: span.visualPhase,
          };
        }
        return null;
      }
    }
    return null;
  }

  const segSpeechTexts = scene.segments.map((seg) =>
    parseNarrationWithBullets(seg.text).spokenText
  );
  const segDurs = scene.segments.map(
    (seg, idx) =>
      (seg.pauseBeforeSec ?? 0) +
      Math.max(1, segSpeechTexts[idx].length) / TARGET_CHARS_PER_SEC +
      (seg.pauseAfterSec ?? (seg.kind === "verse" ? 1.25 : 0.6))
  );
  const totalSec = segDurs.reduce((sum, d) => sum + d, 0);
  if (totalSec <= 0) return null;
  let acc = 0;
  for (let i = 0; i < scene.segments.length; i++) {
    const seg = scene.segments[i];
    const slotStartP = acc / totalSec;
    const startP = (acc + (seg.pauseBeforeSec ?? 0)) / totalSec;
    acc += segDurs[i];
    const slotEndP = acc / totalSec;
    const inSlot =
      i < scene.segments.length - 1
        ? p >= slotStartP && p < slotEndP
        : p >= slotStartP && p <= 1.0;
    if (inSlot) {
      const hasVersePayload =
        Boolean(seg.verseRef) &&
        (Boolean(seg.verseTurkish) || Boolean(seg.verseLines?.length));
      if (seg.kind === "verse" && hasVersePayload) {
        const spanLen = Math.max(0.0001, slotEndP - startP);
        const hasArabic =
          Boolean(seg.verseArabic?.trim()) ||
          Boolean(seg.verseLines?.some((l) => Boolean(l.arabic?.trim())));
        return {
          verseRef: seg.verseRef!,
          verseArabic: seg.verseArabic,
          verseTurkish:
            seg.verseTurkish ||
            seg.verseLines?.map((l) => l.turkish).join(" ") ||
            "",
          verseLines: seg.verseLines,
          emphasisWords: seg.emphasisWords,
          segmentProgress: Math.min(1, Math.max(0, (p - startP) / spanLen)),
          hasArabicAudio: hasArabic,
          keepTurkishDock: seg.keepTurkishDock,
          visualPhase: seg.visualPhase,
        };
      }
      if (seg.visualPhase) {
        return {
          verseRef: "",
          verseTurkish: "",
          segmentProgress: 0,
          hasArabicAudio: false,
          visualPhase: seg.visualPhase,
        };
      }
      return null;
    }
  }
  return null;
}

export function getSceneSegmentTimings(
  scene: VideoScene,
  asset?: SceneAudioAsset,
  globalSpeed = DEFAULT_TTS_SPEED,
  savedSegmentSpans?: PersistedSegmentTimingSnapshot[]
): SceneSegmentSpan[] | undefined {
  if (asset?.segmentSpans && asset.segmentSpans.length > 0) {
    if (scene.segments && asset.segmentSpans.length === scene.segments.length) {
      return asset.segmentSpans.map((sp, idx) => ({
        ...sp,
        text: sp.text ?? scene.segments![idx].text,
        visualPhase: scene.segments![idx].visualPhase ?? sp.visualPhase,
      }));
    }
    return asset.segmentSpans;
  }
  if (
    savedSegmentSpans &&
    savedSegmentSpans.length > 0 &&
    scene.segments &&
    savedSegmentSpans.length === scene.segments.length
  ) {
    return savedSegmentSpans.map((sp, idx) => {
      const seg = scene.segments![idx];
      return {
        kind: seg.kind,
        text: seg.text,
        startProgress: sp.startProgress,
        endProgress: sp.endProgress,
        startSec: sp.startSec,
        endSec: sp.endSec,
        verseRef: seg.verseRef,
        verseArabic: seg.verseArabic,
        verseTurkish: seg.verseTurkish,
        verseLines: seg.verseLines,
        emphasisWords: seg.emphasisWords,
        keepTurkishDock: seg.keepTurkishDock,
        visualPhase: seg.visualPhase ?? sp.visualPhase,
        segmentSource: sp.segmentSource,
        speedUsed: sp.speedUsed,
      };
    });
  }
  if (!scene.segments || scene.segments.length === 0) return undefined;
  const segSpeechMeta = scene.segments.map((seg) => {
    const rawSpoken = parseNarrationWithBullets(seg.text).spokenText;
    const isAr =
      /[\u0600-\u06FF]/.test(rawSpoken) &&
      !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(rawSpoken);
    const effSpeed = normalizeTtsSpeed(
      seg.speedOverride ?? scene.speedOverride ?? globalSpeed
    );
    const splitPause = splitInternalPauseSegment(
      rawSpoken,
      seg.internalPauseAfterPhrase
    );
    if (splitPause) {
      const p1Norm = isAr ? splitPause.part1 : normalizeNumbersForTts(splitPause.part1);
      const p2Norm = isAr ? splitPause.part2 : normalizeNumbersForTts(splitPause.part2);
      const p1Dur = Math.max(1, p1Norm.length) / (TARGET_CHARS_PER_SEC * effSpeed);
      const p2Dur = Math.max(1, p2Norm.length) / (TARGET_CHARS_PER_SEC * effSpeed);
      const totalSegDur = p1Dur + splitPause.pauseSec + p2Dur;
      return { dur: totalSegDur, p1Norm, p2Norm, p1Dur, p2Dur, pauseSec: splitPause.pauseSec };
    }
    const spokenForTiming = isAr ? rawSpoken : normalizeNumbersForTts(rawSpoken);
    return {
      dur: Math.max(1, spokenForTiming.length) / (TARGET_CHARS_PER_SEC * effSpeed),
      p1Norm: null as string | null,
      p2Norm: null as string | null,
      p1Dur: 0,
      p2Dur: 0,
      pauseSec: 0,
    };
  });
  const segSpeechDurs = segSpeechMeta.map((m) => m.dur);
  const segPauseBeforeDurs = scene.segments.map(
    (seg) => seg.pauseBeforeSec ?? 0
  );
  const segPauseDurs = scene.segments.map(
    (seg) => seg.pauseAfterSec ?? (seg.kind === "verse" ? 1.25 : 0.6)
  );
  const totalSec = segSpeechDurs.reduce(
    (sum, d, idx) => sum + segPauseBeforeDurs[idx] + d + segPauseDurs[idx],
    0
  );
  if (totalSec <= 0) return undefined;
  let acc = 0;
  return scene.segments.map((seg, idx) => {
    acc += segPauseBeforeDurs[idx];
    const segStartSec = acc;
    const startProgress = acc / totalSec;
    const endProgress = (acc + segSpeechDurs[idx]) / totalSec;
    const meta = segSpeechMeta[idx];
    let estimatedWords: TimedWordSpan[] | undefined;
    if (meta.p1Norm && meta.p2Norm) {
      const buildWordsForBlock = (
        txt: string,
        blockStartSec: number,
        blockDur: number
      ): TimedWordSpan[] => {
        const ws = txt.split(/\s+/).filter(Boolean);
        const weights = ws.map((w) => Math.max(1, w.length) + 1.2);
        const sumW = weights.reduce((s, w) => s + w, 0) || ws.length || 1;
        let wAcc = 0;
        return ws.map((word, wi) => {
          const sSec = blockStartSec + (wAcc / sumW) * blockDur;
          wAcc += weights[wi];
          const eSec = blockStartSec + (wAcc / sumW) * blockDur;
          return {
            word,
            startSec: sSec,
            endSec: Math.max(sSec + 0.02, eSec),
            startRatio: (sSec - segStartSec) / Math.max(0.01, meta.dur),
            endRatio: (Math.max(sSec + 0.02, eSec) - segStartSec) / Math.max(0.01, meta.dur),
          };
        });
      };
      estimatedWords = [
        ...buildWordsForBlock(meta.p1Norm, segStartSec, meta.p1Dur),
        ...buildWordsForBlock(
          meta.p2Norm,
          segStartSec + meta.p1Dur + meta.pauseSec,
          meta.p2Dur
        ),
      ];
    }
    acc += segSpeechDurs[idx] + segPauseDurs[idx];
    return {
      kind: seg.kind,
      text: seg.text,
      startProgress,
      endProgress,
      wordTimings: estimatedWords,
      verseRef: seg.verseRef,
      verseArabic: seg.verseArabic,
      verseTurkish: seg.verseTurkish,
      verseLines: seg.verseLines,
      emphasisWords: seg.emphasisWords,
      keepTurkishDock: seg.keepTurkishDock,
      visualPhase: seg.visualPhase,
    };
  });
}

export interface TimelineEntry {
  scene: VideoScene;
  startSec: number;
  endSec: number;
  durationSec: number;
  hasVoice: boolean;
  fromCache?: boolean;
}

function buildTimeline(
  scenes: VideoScene[],
  assets: Record<string, SceneAudioAsset>,
  draftVoiceMode: boolean,
  draftDurations: Record<string, number>,
  globalTtsSpeed = DEFAULT_TTS_SPEED,
  savedSceneDurations?: Record<string, number>
): TimelineEntry[] {
  let cursor = 0;
  return scenes.map((scene) => {
    const asset = assets[scene.id];
    const effFallbackSpeed = normalizeTtsSpeed(
      scene.speedOverride ?? globalTtsSpeed
    );
    const persistedDur = savedSceneDurations?.[scene.id];
    const fallbackSec = sanitizeDurationSec(
      typeof persistedDur === "number" && persistedDur > 0
        ? persistedDur
        : scene.defaultDurationSec / effFallbackSpeed,
      20
    );
    const rawDur = draftVoiceMode
      ? (draftDurations[scene.id] ?? fallbackSec)
      : asset
        ? asset.durationSec
        : fallbackSec;
    const dur = sanitizeDurationSec(rawDur, fallbackSec);
    const entry: TimelineEntry = {
      scene,
      startSec: cursor,
      endSec: cursor + dur,
      durationSec: dur,
      hasVoice: draftVoiceMode ? true : Boolean(asset),
      fromCache: draftVoiceMode ? undefined : asset?.fromCache,
    };
    cursor += dur;
    return entry;
  });
}

export function useVideoStudio() {
  const [projectStateLoaded, setProjectStateLoaded] = useState(false);
  const projectStateLoadedRef = useRef(false);

  const [scenes, setScenes] = useState<VideoScene[]>(() => EPISODE_1_SCENES);
  const [voice, setVoiceState] = useState<NarratorVoiceOption["id"] | "">(
    () => DEFAULT_VOICE_ID
  );
  const [ttsModel, setTtsModelState] = useState<TtsModelId | "">(
    () => DEFAULT_TTS_MODEL
  );
  const [draftVoiceMode, setDraftVoiceModeState] = useState<boolean>(false);
  const [draftDurations, setDraftDurationsState] = useState<
    Record<string, number>
  >({});
  const [showSubtitles, setShowSubtitlesState] = useState(false);
  const [highContrastPreview, setHighContrastPreviewState] = useState(true);
  const [episodeNumber, setEpisodeNumberState] = useState("1");
  const [savedTimingState, setSavedTimingState] =
    useState<PersistedTimingOffsets>({
      sceneOffsetsSec: {},
      segmentOffsetsSec: {},
      sceneDurationsSec: {},
      segmentSpansByScene: {},
      rippleHistory: [],
    });
  const aspectRatio: VideoAspectRatio = "9:16";
  const [audioAssets, setAudioAssetsState] = useState<
    Record<string, SceneAudioAsset>
  >({});
  const [voicingStatus, setVoicingStatus] = useState<{
    isGenerating: boolean;
    completed: number;
    total: number;
    activeSceneId: string | null;
    activeSegmentKey: string | null;
    error: string | null;
  }>({
    isGenerating: false,
    completed: 0,
    total: EPISODE_1_SCENES.length,
    activeSceneId: null,
    activeSegmentKey: null,
    error: null,
  });

  const [audioUpdateNotice, setAudioUpdateNotice] =
    useState<AudioUpdateNoticeState>({
      visible: false,
      lastUpdatedAt: null,
      changes: [],
    });

  const timingOffsetsRef = useRef<PersistedTimingOffsets>({
    sceneOffsetsSec: {},
    segmentOffsetsSec: {},
    sceneDurationsSec: {},
    segmentSpansByScene: {},
    rippleHistory: [],
  });

  const recordAudioChange = useCallback(
    (entry: Omit<AudioChangeRecord, "id" | "timestamp">) => {
      const now = Date.now();
      const fullRecord: AudioChangeRecord = {
        ...entry,
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        timestamp: now,
      };
      const nextHistory = [
        ...(timingOffsetsRef.current.rippleHistory || []).slice(-49),
        fullRecord,
      ];
      timingOffsetsRef.current = {
        ...timingOffsetsRef.current,
        rippleHistory: nextHistory,
      };
      setSavedTimingState(timingOffsetsRef.current);
      setAudioUpdateNotice((prev) => ({
        visible: true,
        lastUpdatedAt: now,
        changes: [...prev.changes.slice(-49), fullRecord],
      }));
    },
    []
  );

  const dismissAudioUpdateNotice = useCallback(() => {
    setAudioUpdateNotice((prev) => ({
      ...prev,
      visible: false,
    }));
  }, []);

  const [apiKeyStatus, setApiKeyStatus] = useState<ApiKeyStatusState>({
    checked: false,
    isCheckingApiKey: false,
    apiKeyConfigured: false,
    keySource: null,
    voiceIdConfigured: false,
    serverVoiceId: null,
    defaultModel: DEFAULT_TTS_MODEL,
    cacheFileCount: 0,
    lastCallResult: "none",
    lastModelUsed: null,
    lastUpdatedAt: null,
    lastErrorMessage: null,
  });

  const [sceneVoiceDiagnostics, setSceneVoiceDiagnostics] = useState<
    Record<string, SceneVoiceDiagnostic>
  >({});

  const [isPlaying, setIsPlaying] = useState(false);
  const [playingPreviewId, setPlayingPreviewId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackSpeed, setPlaybackSpeedState] = useState<PlaybackSpeed>(1);
  const [ttsSpeed, setTtsSpeedState] = useState<number>(DEFAULT_TTS_SPEED);
  const [isExportingWebm, setIsExportingWebm] = useState(false);
  const [isExportingSilent, setIsExportingSilent] = useState(false);
  const [activeExportTarget, setActiveExportTarget] =
    useState<VideoExportTarget | null>(null);
  const [isConvertingMp4, setIsConvertingMp4] = useState(false);
  const [mp4ConvertStage, setMp4ConvertStage] = useState<Mp4ConvertStage | null>(
    null
  );
  const [bgAssetVersion, setBgAssetVersion] = useState<number>(() => Date.now());
  const [exportProgress, setExportProgress] = useState(0);
  const [isExportingAudioZip, setIsExportingAudioZip] = useState(false);
  const [audioZipProgress, setAudioZipProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [isUploadingToGithub, setIsUploadingToGithub] = useState(false);
  const [githubUploadProgress, setGithubUploadProgress] = useState<{
    phase: "encoding" | "uploading" | "committing";
    done: number;
    total: number;
  } | null>(null);
  const [githubUploadNotification, setGithubUploadNotification] =
    useState<GithubAudioUploadNotification | null>(null);
  const [lastGithubSyncReport, setLastGithubSyncReport] =
    useState<GithubSyncReport | null>(() => {
      if (typeof window === "undefined") return null;
      try {
        const raw = window.localStorage.getItem("sekar-github-last-sync-v1");
        if (!raw) return null;
        const parsed = JSON.parse(raw) as GithubSyncReport;
        if (parsed && Array.isArray(parsed.syncedFiles)) return parsed;
      } catch {
        // Ignore invalid localStorage sync history
      }
      return null;
    });
  const [pendingGithubDiff, setPendingGithubDiff] =
    useState<GithubDiffReport | null>(null);
  const [isCheckingGithubDiff, setIsCheckingGithubDiff] = useState(false);
  const [githubDiffError, setGithubDiffError] = useState<string | null>(null);

  const dismissGithubUploadNotification = useCallback(() => {
    setGithubUploadNotification(null);
  }, []);
  const [backgroundPreset, setBackgroundPresetState] =
    useState<BackgroundPresetId>(DEFAULT_BACKGROUND_PRESET);
  const [customBackgroundInfo, setCustomBackgroundInfo] =
    useState<CustomBackgroundInfo | null>(null);
  const [customBackgroundError, setCustomBackgroundError] = useState<
    string | null
  >(null);
  const [mediaLibrary, setMediaLibrary] = useState<MediaLibraryState>({
    photos: [],
    videos: [],
    documents: [],
    resolvedLogo: null,
  });
  const [isLoadingMediaLibrary, setIsLoadingMediaLibrary] = useState(false);
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const [mediaLibraryNotice, setMediaLibraryNotice] = useState<string | null>(
    null
  );

  const canvasWidth = 1080;
  const canvasHeight = 1920;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterInputRef = useRef<AudioNode | null>(null);
  const masterOutputRef = useRef<AudioNode | null>(null);
  const audioUnlockedRef = useRef<boolean>(false);

  const assetsBySignatureRef = useRef<Record<string, SceneAudioAsset>>({});
  const serverAudioFilesRef = useRef<string[]>([]);
  const [serverAudioFiles, setServerAudioFiles] = useState<string[]>([]);
  const serverAudioVoiceByFileRef = useRef<Record<string, string>>({});
  const [serverAudioVoiceByFile, setServerAudioVoiceByFile] = useState<
    Record<string, string>
  >({});
  const serverAudioSpeedByFileRef = useRef<Record<string, number>>({});
  const serverVideoFilesRef = useRef<string[]>([]);
  const [serverVideoFiles, setServerVideoFiles] = useState<string[]>([]);
  const deletedSegmentsStackRef = useRef<DeletedSegmentUndoEntry[]>([]);
  const [deletedSegmentsCount, setDeletedSegmentsCount] = useState<number>(0);
  const pinnedModelByVoiceRef = useRef<Record<string, string>>({});
  const activeVoiceRef = useRef<NarratorVoiceOption["id"] | "">(DEFAULT_VOICE_ID);
  const prevVoiceRef = useRef<NarratorVoiceOption["id"] | "">(DEFAULT_VOICE_ID);
  const activeTtsModelRef = useRef<TtsModelId | "">(DEFAULT_TTS_MODEL);
  const ttsSpeedRef = useRef<number>(DEFAULT_TTS_SPEED);
  const highContrastPreviewRef = useRef<boolean>(true);
  const episodeNumberRef = useRef<string>("1");
  const lastGeneratedMetaRef = useRef<
    Record<
      string,
      {
        signature: string;
        voiceId?: string;
        modelUsed?: string;
        speedUsed?: number;
      }
    >
  >({});
  const pendingRowRevoiceScenesRef = useRef<Set<string>>(new Set());
  const serverVoiceIdRef = useRef<string | null>(null);
  const voiceEpochRef = useRef<number>(0);
  const voicingAbortRef = useRef<AbortController | null>(null);

  const draftVoiceModeRef = useRef<boolean>(false);
  const draftDurationsRef = useRef<Record<string, number>>({});
  const draftSpeechEpochRef = useRef<number>(0);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const draftFallbackTimerRef = useRef<number | null>(null);
  const draftStateRef = useRef<{
    sceneIndex: number;
    estimatedSec: number;
    chunks: DraftSpeechChunk[];
    activeChunkIndex: number;
    virtualSceneElapsedMs: number;
    virtualChunkElapsedMs: number;
    lastTickPerfMs: number;
  } | null>(null);

  const scenesRef = useRef<VideoScene[]>(scenes);
  const audioAssetsRef = useRef<Record<string, SceneAudioAsset>>({});
  const showSubtitlesRef = useRef<boolean>(false);
  const playbackSpeedRef = useRef<PlaybackSpeed>(1);
  const activeClipBaseRateRef = useRef<number>(1);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const activeGainRef = useRef<GainNode | null>(null);
  const playbackHtmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackHtmlAudioUrlRef = useRef<string | null>(null);
  const htmlAudioUnlockedRef = useRef<boolean>(false);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const previewGainRef = useRef<GainNode | null>(null);
  const previewAudioElRef = useRef<HTMLAudioElement | null>(null);
  const previewAudioUrlRef = useRef<string | null>(null);
  const previewHtmlAudioUnlockedRef = useRef<boolean>(false);
  const previewEpochRef = useRef<number>(0);
  const previewSpeechTimerRef = useRef<number | null>(null);
  const playingPreviewIdRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const playEpochRef = useRef<number>(0);
  const playStartCtxTimeRef = useRef<number>(0);
  const playStartPerfTimeRef = useRef<number>(0);
  const playStartOffsetRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(false);
  const currentTimeRef = useRef<number>(0);
  const [selectedSegmentAnchor, setSelectedSegmentAnchorState] =
    useState<SelectedSegmentAnchor | null>(null);
  const selectedSegmentAnchorRef = useRef<SelectedSegmentAnchor | null>(null);
  const setSelectedSegmentAnchor = useCallback(
    (next: SelectedSegmentAnchor | null) => {
      selectedSegmentAnchorRef.current = next;
      setSelectedSegmentAnchorState(next);
    },
    []
  );
  const exportRecorderRef = useRef<MediaRecorder | null>(null);
  const exportDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const exportSilentCleanupRef = useRef<(() => void) | null>(null);
  const exportWorkerCleanupRef = useRef<(() => void) | null>(null);
  const exportSilentOnlyRef = useRef<boolean>(false);
  const bgAssetVersionRef = useRef<number>(bgAssetVersion);
  const refreshApiStatusRef = useRef<((manual?: boolean) => Promise<void>) | null>(
    null
  );
  const isExportingRef = useRef<boolean>(false);
  const isConvertingMp4Ref = useRef<boolean>(false);
  const activeMp4JobIdRef = useRef<string | null>(null);
  const exportCancelledRef = useRef<boolean>(false);
  const mp4ConvertAbortRef = useRef<AbortController | null>(null);
  const exportEndStopTimerRef = useRef<number | null>(null);
  const isScrubbingRef = useRef<boolean>(false);
  const wasPlayingBeforeScrubRef = useRef<boolean>(false);
  const scrubRafRef = useRef<number | null>(null);
  const lastSelfDrawnTimeRef = useRef<number | null>(null);
  const triggeredCuesRef = useRef<Set<string>>(new Set());
  const lastActiveVerseKeyRef = useRef<string | null>(null);
  const backgroundPresetRef = useRef<BackgroundPresetId>(backgroundPreset);
  const lastNonCustomBgPresetRef = useRef<Exclude<BackgroundPresetId, "custom">>(
    DEFAULT_BACKGROUND_PRESET
  );
  const backgroundLayerRef = useRef<CanvasBackgroundLayer | null>(null);
  const bgVideoElRef = useRef<HTMLVideoElement | null>(null);
  const customBgUrlRef = useRef<string | null>(null);
  const customBgInfoRef = useRef<CustomBackgroundInfo | null>(null);

  const serverStateSaveTimerRef = useRef<number | null>(null);
  const serverStateSaveSeqRef = useRef<number>(0);
  const syncServerQueueRef = useRef<Promise<void>>(Promise.resolve());
  const sceneAudioMutationSeqRef = useRef<Record<string, number>>({});
  const inFlightSceneLoadsRef = useRef<
    Map<string, Promise<SceneAudioAsset | null>>
  >(new Map());

  scenesRef.current = scenes;
  showSubtitlesRef.current = showSubtitles;
  highContrastPreviewRef.current = highContrastPreview;
  episodeNumberRef.current = episodeNumber;
  draftVoiceModeRef.current = draftVoiceMode;
  backgroundPresetRef.current = backgroundPreset;

  const buildCurrentTimingOffsets = useCallback((): PersistedTimingOffsets => {
    const sceneDurationsSec: Record<string, number> = {
      ...timingOffsetsRef.current.sceneDurationsSec,
    };
    const segmentSpansByScene: Record<string, PersistedSegmentTimingSnapshot[]> = {
      ...timingOffsetsRef.current.segmentSpansByScene,
    };

    for (const sc of scenesRef.current) {
      const asset = audioAssetsRef.current[sc.id];
      if (!asset) continue;
      sceneDurationsSec[sc.id] = Math.round(asset.durationSec * 1000) / 1000;
      if (asset.segmentSpans && asset.segmentSpans.length > 0) {
        segmentSpansByScene[sc.id] = asset.segmentSpans.map((sp) => ({
          kind: sp.kind,
          startProgress: sp.startProgress,
          endProgress: sp.endProgress,
          ...(typeof sp.startSec === "number"
            ? { startSec: Math.round(sp.startSec * 1000) / 1000 }
            : {}),
          ...(typeof sp.endSec === "number"
            ? { endSec: Math.round(sp.endSec * 1000) / 1000 }
            : {}),
          ...(sp.visualPhase ? { visualPhase: sp.visualPhase } : {}),
          ...(sp.segmentSource ? { segmentSource: sp.segmentSource } : {}),
          ...(typeof sp.speedUsed === "number" ? { speedUsed: sp.speedUsed } : {}),
        }));
      }
    }

    const nextTiming: PersistedTimingOffsets = {
      sceneOffsetsSec: { ...timingOffsetsRef.current.sceneOffsetsSec },
      segmentOffsetsSec: { ...timingOffsetsRef.current.segmentOffsetsSec },
      sceneDurationsSec,
      segmentSpansByScene,
      rippleHistory: (timingOffsetsRef.current.rippleHistory || []).slice(-50),
    };
    timingOffsetsRef.current = nextTiming;
    return nextTiming;
  }, []);

  const buildCurrentProjectStatePayload = useCallback(
    (opts?: { includeFullSceneData?: boolean; savedToGithubAt?: number | null }) => {
      const timingOffsets = buildCurrentTimingOffsets();
      const curCustomBg = customBgInfoRef.current;
      const persistedCustomBg: PersistedCustomBackground | null =
        curCustomBg &&
        (curCustomBg.url.startsWith("/photos/") ||
          curCustomBg.url.startsWith("/videos/"))
          ? {
              name: curCustomBg.name,
              kind: curCustomBg.kind,
              url: curCustomBg.url,
            }
          : null;
      return buildPersistedStudioSettings({
        globalVoiceId: activeVoiceRef.current || DEFAULT_VOICE_ID,
        ttsModel: activeTtsModelRef.current || DEFAULT_TTS_MODEL,
        globalTtsSpeed: ttsSpeedRef.current,
        playbackSpeed: playbackSpeedRef.current,
        backgroundPreset:
          backgroundPresetRef.current === "custom" && !persistedCustomBg
            ? lastNonCustomBgPresetRef.current
            : backgroundPresetRef.current,
        customBackground: persistedCustomBg,
        showSubtitles: showSubtitlesRef.current,
        highContrastPreview: highContrastPreviewRef.current,
        draftVoiceMode: draftVoiceModeRef.current,
        episodeNumber: episodeNumberRef.current,
        scenes: scenesRef.current,
        timingOffsets,
        savedToGithubAt: opts?.savedToGithubAt,
        lastGeneratedMetaByScene: lastGeneratedMetaRef.current,
        includeFullSceneData: opts?.includeFullSceneData,
      });
    },
    [buildCurrentTimingOffsets]
  );

  const enqueueServerSyncTask = useCallback(
    (task: () => Promise<void>): Promise<void> => {
      const next = syncServerQueueRef.current
        .catch(() => undefined)
        .then(task);
      syncServerQueueRef.current = next;
      return next;
    },
    []
  );

  const persistCurrentStudioSettings = useCallback(
    (immediateServerSync = true) => {
      const payload = buildCurrentProjectStatePayload({
        includeFullSceneData: true,
      });
      writeStudioSettingsToLocalStorage(payload);
      if (!projectStateLoadedRef.current) return;

      const seq = ++serverStateSaveSeqRef.current;
      if (serverStateSaveTimerRef.current !== null) {
        clearTimeout(serverStateSaveTimerRef.current);
        serverStateSaveTimerRef.current = null;
      }

      const dispatchSave = () => {
        void enqueueServerSyncTask(async () => {
          if (seq !== serverStateSaveSeqRef.current) return;
          const freshPayload = buildCurrentProjectStatePayload({
            includeFullSceneData: true,
          });
          await saveProjectStateToServer(freshPayload);
        });
      };

      if (immediateServerSync) {
        dispatchSave();
      } else {
        serverStateSaveTimerRef.current = window.setTimeout(() => {
          serverStateSaveTimerRef.current = null;
          dispatchSave();
        }, 180);
      }
    },
    [buildCurrentProjectStatePayload, enqueueServerSyncTask]
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      const [pubState, serverState] = await Promise.all([
        fetchProjectStateFromPublic(),
        fetchStudioSettingsFromServer(),
      ]);
      const localState = readStudioSettingsFromLocalStorage();
      const candidates = [pubState, serverState, localState].filter(
        (s): s is PersistedStudioSettings => Boolean(s)
      );
      let initialState: PersistedStudioSettings | null = null;
      for (const cand of candidates) {
        if (!initialState || cand.updatedAt > initialState.updatedAt) {
          initialState = cand;
        }
      }
      const needsServerCatchup = Boolean(
        initialState &&
          (!pubState || initialState.updatedAt > pubState.updatedAt)
      );
      if (!active) return;

      if (initialState) {
        const nextScenes = applyPersistedPatchesToScenes(
          EPISODE_1_SCENES,
          initialState
        );
        scenesRef.current = nextScenes;
        setScenes(nextScenes);

        const nextVoice = initialState.globalVoiceId || DEFAULT_VOICE_ID;
        activeVoiceRef.current = nextVoice;
        prevVoiceRef.current = nextVoice;
        setVoiceState(nextVoice);

        const nextModel =
          (initialState.ttsModel as TtsModelId) || DEFAULT_TTS_MODEL;
        activeTtsModelRef.current = nextModel;
        setTtsModelState(nextModel);

        const nextSpeed = normalizeTtsSpeed(initialState.globalTtsSpeed);
        ttsSpeedRef.current = nextSpeed;
        setTtsSpeedState(nextSpeed);

        const nextPlaySpeed = (
          PLAYBACK_SPEEDS.includes(initialState.playbackSpeed as PlaybackSpeed)
            ? initialState.playbackSpeed
            : 1
        ) as PlaybackSpeed;
        playbackSpeedRef.current = nextPlaySpeed;
        setPlaybackSpeedState(nextPlaySpeed);

        const bgCandidate =
          initialState.animationSettings?.backgroundPreset ??
          initialState.backgroundPreset;
        const savedCustomBg = initialState.animationSettings?.customBackground;
        if (savedCustomBg) {
          customBgUrlRef.current = savedCustomBg.url;
          customBgInfoRef.current = savedCustomBg;
          setCustomBackgroundInfo(savedCustomBg);
        }
        if (bgCandidate === "custom" && savedCustomBg) {
          backgroundPresetRef.current = "custom";
          setBackgroundPresetState("custom");
        } else if (
          isValidPersistedBackgroundPreset(bgCandidate) &&
          backgroundPresetRef.current !== "custom"
        ) {
          lastNonCustomBgPresetRef.current = bgCandidate;
          backgroundPresetRef.current = bgCandidate;
          setBackgroundPresetState(bgCandidate);
        }

        const nextShowSubtitles = Boolean(
          initialState.animationSettings?.showSubtitles
        );
        showSubtitlesRef.current = nextShowSubtitles;
        setShowSubtitlesState(nextShowSubtitles);

        const nextHighContrast =
          initialState.animationSettings?.highContrastPreview !== undefined
            ? initialState.animationSettings.highContrastPreview
            : true;
        highContrastPreviewRef.current = nextHighContrast;
        setHighContrastPreviewState(nextHighContrast);

        const nextDraftMode = Boolean(
          initialState.animationSettings?.draftVoiceMode
        );
        draftVoiceModeRef.current = nextDraftMode;
        setDraftVoiceModeState(nextDraftMode);

        const nextEpisodeNumber =
          typeof initialState.animationSettings?.episodeNumber === "string"
            ? initialState.animationSettings.episodeNumber
            : "1";
        episodeNumberRef.current = nextEpisodeNumber;
        setEpisodeNumberState(nextEpisodeNumber);

        const nextTimingOffsets: PersistedTimingOffsets = {
          sceneOffsetsSec: {
            ...(initialState.timingOffsets?.sceneOffsetsSec || {}),
          },
          segmentOffsetsSec: {
            ...(initialState.timingOffsets?.segmentOffsetsSec || {}),
          },
          sceneDurationsSec: {
            ...(initialState.timingOffsets?.sceneDurationsSec || {}),
          },
          segmentSpansByScene: {
            ...(initialState.timingOffsets?.segmentSpansByScene || {}),
          },
          rippleHistory: initialState.timingOffsets?.rippleHistory || [],
        };
        timingOffsetsRef.current = nextTimingOffsets;
        setSavedTimingState(nextTimingOffsets);

        const nextMeta: Record<
          string,
          {
            signature: string;
            voiceId?: string;
            modelUsed?: string;
            speedUsed?: number;
          }
        > = {};
        for (const [sid, patch] of Object.entries(initialState.scenes)) {
          if (patch.lastGeneratedSignature) {
            nextMeta[sid] = {
              signature: patch.lastGeneratedSignature,
              voiceId: patch.lastGeneratedVoiceId,
              modelUsed: patch.lastGeneratedModel,
              speedUsed: patch.lastGeneratedSpeed,
            };
          }
        }
        lastGeneratedMetaRef.current = nextMeta;

        clearLegacyLocalStorageWorkspace();
        writeStudioSettingsToLocalStorage(initialState);
      }

      projectStateLoadedRef.current = true;
      setProjectStateLoaded(true);
      if (initialState && needsServerCatchup) {
        const catchupState = initialState;
        void enqueueServerSyncTask(async () => {
          await saveProjectStateToServer(catchupState);
        });
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const setAudioAssets = useCallback(
    (
      updater:
        | Record<string, SceneAudioAsset>
        | ((
            prev: Record<string, SceneAudioAsset>
          ) => Record<string, SceneAudioAsset>)
    ) => {
      setAudioAssetsState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        audioAssetsRef.current = next;
        return next;
      });
    },
    []
  );

  const buildAudioSignature = useCallback(
    (
      scene: VideoScene,
      voiceId: NarratorVoiceOption["id"],
      modelId = ""
    ) => {
      const modelKey = modelId || DEFAULT_TTS_MODEL;
      const effectiveVoiceKey =
        voiceId === ENV_VOICE_ID_TOKEN && serverVoiceIdRef.current
          ? `env:${serverVoiceIdRef.current}`
          : voiceId;
      const sceneOverride = scene.voiceIdOverride?.trim() || "";
      const globalSpeed = normalizeTtsSpeed(ttsSpeedRef.current);
      if (!scene.segments || scene.segments.length === 0) {
        const cleanNarration = parseNarrationWithBullets(scene.narration).spokenText;
        const resolvedVoice = sceneOverride || effectiveVoiceKey;
        const effSpeed = normalizeTtsSpeed(scene.speedOverride ?? globalSpeed);
        const speedSuffix =
          Math.abs(effSpeed - DEFAULT_TTS_SPEED) >= 0.005
            ? `::spd=${effSpeed.toFixed(2)}`
            : "";
        return `sig-eleven-v1::${modelKey}::${resolvedVoice}::${cleanNarration}${speedSuffix}`;
      }
      const verseVoiceId = resolveVerseVoice(effectiveVoiceKey);
      const serialized = scene.segments
        .map((sg) => {
          const segOverride = sg.voiceIdOverride?.trim() || sceneOverride;
          const voiceTag = segOverride ? `:vid=${segOverride}` : "";
          const effSpeed = normalizeTtsSpeed(
            sg.speedOverride ?? scene.speedOverride ?? globalSpeed
          );
          const speedTag =
            Math.abs(effSpeed - DEFAULT_TTS_SPEED) >= 0.005
              ? `:spd=${effSpeed.toFixed(2)}`
              : "";
          const ipTag = sg.internalPauseAfterPhrase
            ? `:ip=${sg.internalPauseAfterPhrase.phrase}:${sg.internalPauseAfterPhrase.pauseSec}`
            : "";
          return `${sg.kind}${voiceTag}${speedTag}:${sg.pauseAfterSec ?? ""}${sg.pauseBeforeSec ? `:pb${sg.pauseBeforeSec}` : ""}${ipTag}${sg.compactInternalPauses ? ":cp" : ""}:${parseNarrationWithBullets(sg.text).spokenText}`;
        })
        .join("|");
      return `sig-eleven-v1::${modelKey}::${effectiveVoiceKey}::${verseVoiceId}::${serialized}`;
    },
    []
  );

  const timeline = useMemo<TimelineEntry[]>(
    () =>
      buildTimeline(
        scenes,
        audioAssets,
        draftVoiceMode,
        draftDurations,
        ttsSpeed,
        savedTimingState.sceneDurationsSec
      ),
    [
      scenes,
      audioAssets,
      draftVoiceMode,
      draftDurations,
      ttsSpeed,
      savedTimingState.sceneDurationsSec,
    ]
  );

  const totalDuration = useMemo(() => {
    if (timeline.length === 0) return 0;
    return timeline[timeline.length - 1].endSec;
  }, [timeline]);

  const voicedCount = useMemo(
    () =>
      draftVoiceMode
        ? scenes.length
        : scenes.filter((s) => Boolean(audioAssets[s.id])).length,
    [scenes, audioAssets, draftVoiceMode]
  );

  const allVoiced = draftVoiceMode
    ? scenes.length > 0
    : voicedCount === scenes.length && scenes.length > 0;

  const ensureAudioContext = useCallback(() => {
    if (!audioCtxRef.current) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new Ctx();
      audioCtxRef.current = ctx;

      const lowShelf = ctx.createBiquadFilter();
      lowShelf.type = "lowshelf";
      lowShelf.frequency.value = 155;
      lowShelf.gain.value = 3.0;

      const presence = ctx.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 2700;
      presence.Q.value = 1.0;
      presence.gain.value = 1.4;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 12;
      compressor.ratio.value = 3.5;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.18;

      lowShelf.connect(presence);
      presence.connect(compressor);
      compressor.connect(ctx.destination);

      masterInputRef.current = lowShelf;
      masterOutputRef.current = compressor;
    }

    if (audioCtxRef.current.state === "suspended") {
      void audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const SILENT_UNLOCK_WAV_URI =
    "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

  const unlockAudioContext = useCallback(
    (target: "both" | "playback" | "preview" = "both") => {
      try {
        const ctx = ensureAudioContext();
        if (!audioUnlockedRef.current) {
          const silentBuf = ctx.createBuffer(1, 1, 22050);
          const src = ctx.createBufferSource();
          src.buffer = silentBuf;
          src.connect(ctx.destination);
          src.start(0);
          audioUnlockedRef.current = true;
        }
        if (ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }
      } catch {
        // Ignore if audio context is unavailable
      }

      const primeElement = (
        elRef: { current: HTMLAudioElement | null },
        unlockedRef: { current: boolean },
        activeUrlRef: { current: string | null },
        isActivelyPlaying: () => boolean
      ) => {
        try {
          if (!elRef.current) {
            const a = new Audio();
            a.preload = "auto";
            elRef.current = a;
          }
          const el = elRef.current;
          if (!unlockedRef.current && !activeUrlRef.current && !isActivelyPlaying()) {
            const curSrc = el.getAttribute("src") || "";
            if (!curSrc || curSrc === SILENT_UNLOCK_WAV_URI) {
              el.src = SILENT_UNLOCK_WAV_URI;
              const p = el.play();
              if (p && typeof p.then === "function") {
                void p
                  .then(() => {
                    unlockedRef.current = true;
                    if (
                      el.getAttribute("src") === SILENT_UNLOCK_WAV_URI &&
                      !activeUrlRef.current &&
                      !isActivelyPlaying()
                    ) {
                      el.pause();
                      el.removeAttribute("src");
                    }
                  })
                  .catch(() => {});
              } else {
                unlockedRef.current = true;
              }
            }
          }
        } catch {
          // Ignore HTMLAudio unlock failure
        }
      };

      if (target === "both" || target === "playback") {
        primeElement(
          playbackHtmlAudioRef,
          htmlAudioUnlockedRef,
          playbackHtmlAudioUrlRef,
          () => isPlayingRef.current
        );
      }
      if (target === "both" || target === "preview") {
        primeElement(
          previewAudioElRef,
          previewHtmlAudioUnlockedRef,
          previewAudioUrlRef,
          () => Boolean(playingPreviewIdRef.current)
        );
      }
    },
    [ensureAudioContext]
  );

  const awaitAudioContextReady = useCallback(
    async (ctx: AudioContext, timeoutMs = 150): Promise<boolean> => {
      if (ctx.state === "running") return true;
      try {
        await Promise.race([
          ctx.resume().catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
        ]);
      } catch {
        // Ignore resume failure
      }
      return (ctx.state as AudioContextState) === "running";
    },
    []
  );

  const stopDraftSpeech = useCallback(() => {
    draftSpeechEpochRef.current += 1;
    draftStateRef.current = null;
    activeUtteranceRef.current = null;
    if (draftFallbackTimerRef.current !== null) {
      clearTimeout(draftFallbackTimerRef.current);
      draftFallbackTimerRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }, []);

  const stopAudioSource = useCallback(() => {
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.onended = null;
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {
        // Ignore already stopped source
      }
      activeSourceRef.current = null;
    }
    if (activeGainRef.current) {
      try {
        activeGainRef.current.disconnect();
      } catch {
        // Ignore
      }
      activeGainRef.current = null;
    }
    if (playbackHtmlAudioRef.current) {
      try {
        const el = playbackHtmlAudioRef.current;
        const curSrc = el.getAttribute("src") || "";
        const isSilentProbe =
          !playbackHtmlAudioUrlRef.current && curSrc === SILENT_UNLOCK_WAV_URI;
        el.onloadedmetadata = null;
        el.oncanplay = null;
        el.onended = null;
        el.onerror = null;
        if (!isSilentProbe && curSrc) {
          el.pause();
          el.removeAttribute("src");
          el.load();
        }
      } catch {
        // Ignore HTMLAudio cleanup errors
      }
    }
    if (playbackHtmlAudioUrlRef.current) {
      URL.revokeObjectURL(playbackHtmlAudioUrlRef.current);
      playbackHtmlAudioUrlRef.current = null;
    }
  }, []);

  const stopAudioPreview = useCallback(() => {
    previewEpochRef.current += 1;
    if (previewSpeechTimerRef.current !== null) {
      clearTimeout(previewSpeechTimerRef.current);
      previewSpeechTimerRef.current = null;
    }
    if (previewAudioElRef.current) {
      try {
        const el = previewAudioElRef.current;
        const curSrc = el.getAttribute("src") || "";
        const isSilentProbe =
          !previewAudioUrlRef.current && curSrc === SILENT_UNLOCK_WAV_URI;
        el.onloadedmetadata = null;
        el.oncanplay = null;
        el.onended = null;
        el.onerror = null;
        if (!isSilentProbe && curSrc) {
          el.pause();
          el.removeAttribute("src");
          el.load();
        }
      } catch {
        // Ignore
      }
    }
    if (previewAudioUrlRef.current) {
      URL.revokeObjectURL(previewAudioUrlRef.current);
      previewAudioUrlRef.current = null;
    }
    if (previewSourceRef.current) {
      try {
        previewSourceRef.current.onended = null;
        previewSourceRef.current.stop();
        previewSourceRef.current.disconnect();
      } catch {
        // Ignore already stopped preview
      }
      previewSourceRef.current = null;
    }
    if (previewGainRef.current) {
      try {
        previewGainRef.current.disconnect();
      } catch {
        // Ignore
      }
      previewGainRef.current = null;
    }
    if (
      playingPreviewIdRef.current !== null &&
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      !isPlayingRef.current
    ) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    playingPreviewIdRef.current = null;
    setPlayingPreviewId(null);
  }, []);

  const playPageTurnSound = useCallback(() => {
    try {
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime + 0.01;
      const duration = 0.34;
      const sampleCount = Math.floor(ctx.sampleRate * duration);
      const noiseBuffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);

      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < sampleCount; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.099046;
        b1 = 0.963 * b1 + white * 0.2965164;
        b2 = 0.57 * b2 + white * 1.0526913;
        data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.22;
      }

      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(520, now);

      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.setValueAtTime(1.35, now);
      bp.frequency.setValueAtTime(1020, now);
      bp.frequency.exponentialRampToValueAtTime(2450, now + 0.14);
      bp.frequency.exponentialRampToValueAtTime(1320, now + 0.32);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.085, now + 0.045);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.11);
      gain.gain.linearRampToValueAtTime(0.105, now + 0.175);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.33);

      src.connect(hp);
      hp.connect(bp);
      bp.connect(gain);
      gain.connect(ctx.destination);
      if (isExportingRef.current && exportDestRef.current) {
        gain.connect(exportDestRef.current);
      }

      src.start(now);
      src.stop(now + duration);
    } catch {
      // Ignore if audio scheduling fails
    }
  }, [ensureAudioContext]);

  const playArrivalPop = useCallback(
    (pitchFactor = 1) => {
      try {
        const ctx = ensureAudioContext();
        if (ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }
        const now = ctx.currentTime + 0.005;
        const osc = ctx.createOscillator();
        const overtone = ctx.createOscillator();
        const overtoneGain = ctx.createGain();
        const gain = ctx.createGain();
        const filter = ctx.createBiquadFilter();

        osc.type = "sine";
        osc.frequency.setValueAtTime(690 * pitchFactor, now);
        osc.frequency.exponentialRampToValueAtTime(
          285 * pitchFactor,
          now + 0.046
        );

        overtone.type = "sine";
        overtone.frequency.setValueAtTime(1380 * pitchFactor, now);
        overtone.frequency.exponentialRampToValueAtTime(
          640 * pitchFactor,
          now + 0.036
        );
        overtoneGain.gain.setValueAtTime(0.22, now);

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2200, now);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.055, now + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.062);

        osc.connect(filter);
        overtone.connect(overtoneGain);
        overtoneGain.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        if (isExportingRef.current && exportDestRef.current) {
          gain.connect(exportDestRef.current);
        }

        osc.start(now);
        overtone.start(now);
        osc.stop(now + 0.068);
        overtone.stop(now + 0.068);
      } catch {
        // Ignore if audio scheduling fails
      }
    },
    [ensureAudioContext]
  );

  const getLiveTimeline = useCallback(() => {
    const useDraftTimings = draftVoiceModeRef.current;
    const live = buildTimeline(
      scenesRef.current,
      audioAssetsRef.current,
      useDraftTimings,
      draftDurationsRef.current,
      ttsSpeedRef.current,
      useDraftTimings ? undefined : timingOffsetsRef.current.sceneDurationsSec
    );
    const liveTotal = live.length > 0 ? live[live.length - 1].endSec : 0;
    return { live, liveTotal };
  }, []);

  const findSceneAtTimeLive = useCallback(
    (timeSec: number): { entry: TimelineEntry; index: number; total: number } => {
      const { live, liveTotal } = getLiveTimeline();
      for (let i = 0; i < live.length; i++) {
        if (timeSec < live[i].endSec || i === live.length - 1) {
          return { entry: live[i], index: i, total: liveTotal };
        }
      }
      return { entry: live[0], index: 0, total: liveTotal };
    },
    [getLiveTimeline]
  );

  const drawFrameAt = useCallback(
    (timeSec: number, overrideVerse?: ActiveVerseDisplay | null) => {
      const canvas = canvasRef.current;
      if (!canvas || scenesRef.current.length === 0) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const { entry, total } = findSceneAtTimeLive(timeSec);
      const localProgress =
        entry.durationSec > 0
          ? (timeSec - entry.startSec) / entry.durationSec
          : 0;
      const useDraftAssets = draftVoiceModeRef.current;
      const asset = useDraftAssets
        ? undefined
        : audioAssetsRef.current[entry.scene.id];
      const activeVerse =
        overrideVerse !== undefined
          ? overrideVerse
          : getActiveVerseAtProgress(entry.scene, localProgress, asset);
      const segmentTimings = getSceneSegmentTimings(
        entry.scene,
        asset,
        ttsSpeedRef.current
      );

      ctx.save();
      try {
        renderVideoFrame(
          ctx,
          canvas.width,
          canvas.height,
          entry.scene,
          localProgress,
          timeSec,
          total,
          showSubtitlesRef.current,
          activeVerse,
          segmentTimings,
          entry.durationSec,
          backgroundLayerRef.current,
          episodeNumberRef.current
        );
      } catch (err) {
        console.error("[drawFrameAt]", err);
      } finally {
        ctx.restore();
      }
    },
    [findSceneAtTimeLive]
  );

  const syncBackgroundVideoPlayback = useCallback(
    (playing: boolean, targetTimeSec?: number, speed?: number) => {
      const video = bgVideoElRef.current;
      if (!video) return;
      try {
        if (typeof speed === "number" && Number.isFinite(speed) && speed > 0) {
          video.playbackRate = Math.max(0.25, Math.min(4, speed));
        }
        if (
          typeof targetTimeSec === "number" &&
          Number.isFinite(targetTimeSec) &&
          video.readyState >= 1 &&
          Number.isFinite(video.duration) &&
          video.duration > 0.1
        ) {
          const loopedTime =
            ((targetTimeSec % video.duration) + video.duration) % video.duration;
          if (Math.abs(video.currentTime - loopedTime) > 0.25) {
            video.currentTime = loopedTime;
          }
        }
        if (playing) {
          if (video.paused) {
            void video.play().catch(() => {});
          }
        } else if (!video.paused) {
          video.pause();
        }
      } catch {
        // Ignore background video sync failures before metadata is ready
      }
    },
    []
  );

  useEffect(() => {
    let cancelled = false;

    const detachBgVideo = () => {
      const prevVid = bgVideoElRef.current;
      if (prevVid) {
        try {
          prevVid.pause();
          prevVid.removeAttribute("src");
          prevVid.load();
        } catch {
          // Ignore
        }
        bgVideoElRef.current = null;
      }
    };

    if (backgroundPreset === "none") {
      detachBgVideo();
      backgroundLayerRef.current = null;
      drawFrameAt(currentTimeRef.current);
      return;
    }

    if (backgroundPreset === "custom") {
      if (!customBackgroundInfo) {
        detachBgVideo();
        backgroundLayerRef.current = null;
        drawFrameAt(currentTimeRef.current);
        return;
      }

      if (customBackgroundInfo.kind === "video") {
        detachBgVideo();
        const video = document.createElement("video");
        video.src = customBackgroundInfo.url;
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = "auto";
        video.crossOrigin = "anonymous";

        const onReady = () => {
          if (cancelled) return;
          backgroundLayerRef.current = {
            presetId: "custom",
            kind: "video",
            source: video,
            naturalWidth: video.videoWidth || 1080,
            naturalHeight: video.videoHeight || 1920,
            opacity: 0.3,
          };
          if (isPlayingRef.current) {
            syncBackgroundVideoPlayback(
              true,
              currentTimeRef.current,
              isExportingRef.current ? 1 : playbackSpeedRef.current
            );
          } else {
            drawFrameAt(currentTimeRef.current);
          }
        };

        const onSeeked = () => {
          if (!cancelled && !isPlayingRef.current) {
            drawFrameAt(currentTimeRef.current);
          }
        };

        const onError = () => {
          if (cancelled) return;
          setCustomBackgroundError(
            "Video dosyası tarayıcıda çözümlenemedi. MP4 veya WebM biçiminde bir video deneyin."
          );
        };

        video.addEventListener("loadeddata", onReady);
        video.addEventListener("seeked", onSeeked);
        video.addEventListener("error", onError);
        bgVideoElRef.current = video;
        video.load();

        return () => {
          cancelled = true;
          video.removeEventListener("loadeddata", onReady);
          video.removeEventListener("seeked", onSeeked);
          video.removeEventListener("error", onError);
          if (bgVideoElRef.current === video) {
            detachBgVideo();
          }
        };
      }

      detachBgVideo();
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        const baked = bakeSoftenedBackgroundCanvas(
          `custom::${customBackgroundInfo.url}`,
          img
        );
        backgroundLayerRef.current = {
          presetId: "custom",
          kind: "image",
          source: baked,
          naturalWidth: baked.width,
          naturalHeight: baked.height,
          opacity: 0.3,
        };
        drawFrameAt(currentTimeRef.current);
      };
      img.onerror = () => {
        if (cancelled) return;
        setCustomBackgroundError(
          "Görsel dosyası yüklenemedi. JPG, PNG veya WebP biçiminde bir dosya seçin."
        );
      };
      img.src = customBackgroundInfo.url;

      return () => {
        cancelled = true;
      };
    }

    detachBgVideo();
    const presetOpt = getPresetOptionById(backgroundPreset);
    if (!presetOpt || !presetOpt.previewUrl) {
      backgroundLayerRef.current = null;
      drawFrameAt(currentTimeRef.current);
      return;
    }

    const diskUrl = `/api/background/image/${encodeURIComponent(presetOpt.id)}?v=${bgAssetVersion}`;
    const cacheKey = `preset::${presetOpt.id}`;
    clearBakedBackgroundCacheEntry(cacheKey);

    let fellBackToBundle = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const baked = bakeSoftenedBackgroundCanvas(cacheKey, img);
      backgroundLayerRef.current = {
        presetId: presetOpt.id,
        kind: "image",
        source: baked,
        naturalWidth: baked.width,
        naturalHeight: baked.height,
        opacity: presetOpt.opacity,
      };
      drawFrameAt(currentTimeRef.current);
    };
    img.onerror = () => {
      if (cancelled || fellBackToBundle || !presetOpt.previewUrl) return;
      fellBackToBundle = true;
      img.src = presetOpt.previewUrl;
    };
    img.src = diskUrl;

    return () => {
      cancelled = true;
    };
  }, [
    backgroundPreset,
    customBackgroundInfo,
    bgAssetVersion,
    drawFrameAt,
    syncBackgroundVideoPlayback,
  ]);

  useEffect(() => {
    if (!isPlaying && !isScrubbingRef.current) {
      const clampedTime =
        totalDuration > 0
          ? Math.min(currentTime, totalDuration)
          : currentTime;
      if (clampedTime !== currentTime) {
        currentTimeRef.current = clampedTime;
        setCurrentTime(clampedTime);
      }
      if (
        lastSelfDrawnTimeRef.current !== null &&
        Math.abs(lastSelfDrawnTimeRef.current - clampedTime) < 1e-4
      ) {
        lastSelfDrawnTimeRef.current = null;
        return;
      }
      lastSelfDrawnTimeRef.current = null;
      drawFrameAt(clampedTime);
    }
  }, [
    currentTime,
    isPlaying,
    drawFrameAt,
    showSubtitles,
    episodeNumber,
    scenes,
    timeline,
    audioAssets,
    totalDuration,
  ]);

  useEffect(() => {
    let cancelled = false;
    preloadBackgroundNunLogo(() => {
      if (!cancelled && !isPlayingRef.current) {
        drawFrameAt(currentTimeRef.current);
      }
    });

    if (typeof document === "undefined" || !document.fonts?.load) {
      return () => {
        cancelled = true;
      };
    }

    const sample = "مَاذَا أَرَادَ اللَّهُ بِهَٰذَا مَثَلًا";
    void Promise.allSettled([
      document.fonts.load('700 72px "Amiri"', sample),
      document.fonts.load('700 72px "Noto Naskh Arabic"', sample),
      document.fonts.load('600 72px "Noto Sans Arabic"', "بِهَٰذَا"),
      document.fonts.ready,
    ]).then(() => {
      if (!cancelled && !isPlayingRef.current) {
        drawFrameAt(currentTimeRef.current);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [drawFrameAt]);

  const startAudioForOffset = useCallback(
    (offsetSec: number, connectToExport = false) => {
      stopAudioSource();
      if (exportSilentOnlyRef.current) return;
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      const { entry } = findSceneAtTimeLive(offsetSec);
      const asset = audioAssetsRef.current[entry.scene.id];

      if (!asset) return;

      const offsetInScene = Math.max(0, offsetSec - entry.startSec);
      if (offsetInScene >= asset.durationSec) return;

      const bufferOffset = Math.min(
        Math.max(0, asset.audioBuffer.duration - 0.02),
        offsetInScene * asset.playbackRate
      );

      const speed = connectToExport ? 1 : playbackSpeedRef.current;
      activeClipBaseRateRef.current = asset.playbackRate;

      // In sandboxed iframes or before AudioContext resumes, fall back to HTMLAudioElement for live preview
      if (!connectToExport && ctx.state !== "running" && asset.rawWav.byteLength > 44) {
        try {
          const wavCopy = asset.rawWav.slice();
          const blob = new Blob([wavCopy], { type: "audio/wav" });
          const url = URL.createObjectURL(blob);
          const audio = playbackHtmlAudioRef.current || new Audio();
          audio.preload = "auto";
          playbackHtmlAudioRef.current = audio;
          playbackHtmlAudioUrlRef.current = url;
          audio.playbackRate = Math.max(0.5, Math.min(2.5, asset.playbackRate * speed));
          const targetAudioTime = Math.max(0, offsetInScene * asset.playbackRate);
          let started = false;

          const cleanupUrl = () => {
            if (playbackHtmlAudioUrlRef.current === url) {
              URL.revokeObjectURL(url);
              playbackHtmlAudioUrlRef.current = null;
            }
          };

          const beginPlay = () => {
            if (
              started ||
              playbackHtmlAudioRef.current !== audio ||
              playbackHtmlAudioUrlRef.current !== url
            ) {
              return;
            }
            if (targetAudioTime > 0.02 && audio.readyState < 1) {
              return;
            }
            started = true;
            audio.onloadedmetadata = null;
            audio.oncanplay = null;
            try {
              if (targetAudioTime > 0.02 && Number.isFinite(audio.duration)) {
                audio.currentTime = Math.min(
                  Math.max(0, audio.duration - 0.04),
                  targetAudioTime
                );
              }
            } catch {
              // Ignore seek errors
            }
            const p = audio.play();
            if (p && typeof p.then === "function") {
              p.then(() => {
                htmlAudioUnlockedRef.current = true;
              }).catch(() => {
                if (
                  playbackHtmlAudioRef.current === audio &&
                  playbackHtmlAudioUrlRef.current === url
                ) {
                  cleanupUrl();
                  if (
                    ctx.state === "running" &&
                    isPlayingRef.current &&
                    !activeSourceRef.current
                  ) {
                    startAudioForOffset(currentTimeRef.current, false);
                  }
                }
              });
            }
          };

          audio.onended = cleanupUrl;
          audio.onerror = () => {
            if (
              playbackHtmlAudioRef.current === audio &&
              playbackHtmlAudioUrlRef.current === url
            ) {
              cleanupUrl();
              if (
                ctx.state === "running" &&
                isPlayingRef.current &&
                !activeSourceRef.current
              ) {
                startAudioForOffset(currentTimeRef.current, false);
              }
            }
          };
          audio.onloadedmetadata = beginPlay;
          audio.oncanplay = beginPlay;
          audio.src = url;
          if (targetAudioTime <= 0.02 || audio.readyState >= 1) {
            beginPlay();
          }
          return;
        } catch {
          // Fall through to WebAudio source
        }
      }

      const source = ctx.createBufferSource();
      source.buffer = asset.audioBuffer;
      source.playbackRate.value = asset.playbackRate * speed;

      const clipGain = ctx.createGain();
      clipGain.gain.value = asset.gainMultiplier;
      source.connect(clipGain);

      if (masterInputRef.current) {
        clipGain.connect(masterInputRef.current);
      } else {
        clipGain.connect(ctx.destination);
      }

      if (connectToExport && exportDestRef.current && masterOutputRef.current) {
        try {
          masterOutputRef.current.connect(exportDestRef.current);
        } catch {
          // Ignore duplicate connection
        }
      }

      source.onended = () => {
        if (activeSourceRef.current === source) {
          activeSourceRef.current = null;
          activeGainRef.current = null;
        }
      };

      source.start(0, bufferOffset);
      activeSourceRef.current = source;
      activeGainRef.current = clipGain;
    },
    [ensureAudioContext, findSceneAtTimeLive, stopAudioSource]
  );

  const pausePlayback = useCallback(() => {
    playEpochRef.current += 1;
    isPlayingRef.current = false;
    setIsPlaying(false);
    stopAudioSource();
    stopDraftSpeech();
    stopAudioPreview();
    syncBackgroundVideoPlayback(false);
    lastActiveVerseKeyRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, [
    stopAudioSource,
    stopDraftSpeech,
    stopAudioPreview,
    syncBackgroundVideoPlayback,
  ]);

  const toggleAudioPreview = useCallback(
    (opts: {
      previewId: string;
      sceneId: string;
      segmentIndex?: number;
      startSecInScene?: number;
      endSecInScene?: number;
      fallbackText?: string;
      speedOverride?: number;
      forceBrowserVoice?: boolean;
    }) => {
      if (playingPreviewIdRef.current === opts.previewId) {
        stopAudioPreview();
        return;
      }

      pausePlayback();
      unlockAudioContext("preview");

      const epoch = previewEpochRef.current + 1;
      previewEpochRef.current = epoch;
      playingPreviewIdRef.current = opts.previewId;
      setPlayingPreviewId(opts.previewId);

      const playHtmlAudioUrl = (
        url: string,
        rate = 1,
        isObjectUrl = false
      ): Promise<boolean> =>
        new Promise((resolve) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            resolve(ok);
          };
          const revokeIfCurrent = () => {
            if (isObjectUrl && previewAudioUrlRef.current === url) {
              URL.revokeObjectURL(url);
              previewAudioUrlRef.current = null;
            }
          };
          try {
            const audio = previewAudioElRef.current || new Audio();
            audio.preload = "auto";
            previewAudioElRef.current = audio;
            audio.onloadedmetadata = null;
            audio.oncanplay = null;
            audio.onended = null;
            audio.onerror = null;
            if (previewAudioUrlRef.current && previewAudioUrlRef.current !== url) {
              URL.revokeObjectURL(previewAudioUrlRef.current);
              previewAudioUrlRef.current = null;
            }
            previewAudioUrlRef.current = isObjectUrl ? url : null;
            const clampedRate = Math.max(0.5, Math.min(2.5, rate));
            const applyPitchAndRate = () => {
              audio.defaultPlaybackRate = clampedRate;
              audio.playbackRate = clampedRate;
              const pitchAudio = audio as HTMLAudioElement & {
                preservesPitch?: boolean;
                mozPreservesPitch?: boolean;
                webkitPreservesPitch?: boolean;
              };
              pitchAudio.preservesPitch = true;
              pitchAudio.mozPreservesPitch = true;
              pitchAudio.webkitPreservesPitch = true;
            };
            applyPitchAndRate();
            audio.onloadedmetadata = () => {
              if (previewEpochRef.current === epoch) {
                applyPitchAndRate();
              }
            };
            audio.onended = () => {
              revokeIfCurrent();
              if (previewEpochRef.current === epoch) {
                playingPreviewIdRef.current = null;
                setPlayingPreviewId(null);
              }
            };
            audio.onerror = () => {
              revokeIfCurrent();
              if (previewEpochRef.current === epoch && !settled) {
                finish(false);
              } else if (previewEpochRef.current === epoch) {
                playingPreviewIdRef.current = null;
                setPlayingPreviewId(null);
              }
            };
            audio.src = url;
            applyPitchAndRate();
            const p = audio.play();
            if (p && typeof p.then === "function") {
              p.then(() => {
                previewHtmlAudioUnlockedRef.current = true;
                if (previewEpochRef.current !== epoch) {
                  try {
                    audio.pause();
                  } catch {
                    // Ignore
                  }
                  revokeIfCurrent();
                  finish(false);
                  return;
                }
                applyPitchAndRate();
                finish(true);
              }).catch(() => {
                revokeIfCurrent();
                finish(false);
              });
            } else {
              previewHtmlAudioUnlockedRef.current = true;
              finish(true);
            }
          } catch {
            revokeIfCurrent();
            finish(false);
          }
        });

      const runSpeechFallback = () => {
        if (previewEpochRef.current !== epoch) return;
        const targetScene = scenesRef.current.find((s) => s.id === opts.sceneId);
        const targetSeg =
          opts.segmentIndex !== undefined
            ? targetScene?.segments?.[opts.segmentIndex]
            : undefined;
        if (typeof window === "undefined" || !("speechSynthesis" in window)) {
          if (previewEpochRef.current === epoch) stopAudioPreview();
          return;
        }

        const fallbackBaseScene: VideoScene = {
          id: opts.sceneId,
          index: 0,
          title: "",
          kicker: "",
          partLabel: "",
          defaultDurationSec: 10,
          narration: "",
          subtitleText: "",
          highlightMetric: "",
          stylePrompt: "",
          visualPreset: "verse-hook-26-31",
        };

        const synthScene: VideoScene =
          opts.segmentIndex !== undefined
            ? {
                ...(targetScene ?? fallbackBaseScene),
                segments: [
                  {
                    ...(targetSeg ?? { kind: "narrator", text: "" }),
                    text: opts.fallbackText ?? targetSeg?.text ?? "",
                  },
                ],
              }
            : targetScene &&
                (targetScene.narration.trim() ||
                  targetScene.segments?.some((s) => s.text.trim()))
              ? targetScene
              : {
                  ...fallbackBaseScene,
                  narration: opts.fallbackText || "",
                };

        const { chunks } = buildDraftSpeechQueue(synthScene);
        if (chunks.length === 0) {
          if (previewEpochRef.current === epoch) stopAudioPreview();
          return;
        }

        try {
          const synth = window.speechSynthesis;
          synth.cancel();
          const startedAtMs = performance.now();

          const effectiveSpeed = normalizeTtsSpeed(
            opts.speedOverride ??
              targetSeg?.speedOverride ??
              targetScene?.speedOverride ??
              ttsSpeedRef.current
          );
          const rate = Math.min(
            2.0,
            Math.max(0.45, effectiveSpeed * playbackSpeedRef.current)
          );

          const pickTurkishVoice = () => {
            const voices = synth.getVoices();
            return (
              voices.find((v) => v.lang.toLowerCase() === "tr-tr") ||
              voices.find((v) => v.lang.toLowerCase().startsWith("tr")) ||
              null
            );
          };

          const pickArabicVoice = () => {
            const voices = synth.getVoices();
            return (
              voices.find((v) => v.lang.toLowerCase() === "ar-sa") ||
              voices.find((v) => v.lang.toLowerCase().startsWith("ar")) ||
              null
            );
          };

          const finishPreview = () => {
            if (previewEpochRef.current !== epoch) return;
            if (previewSpeechTimerRef.current !== null) {
              clearTimeout(previewSpeechTimerRef.current);
              previewSpeechTimerRef.current = null;
            }
            const curAsset = audioAssetsRef.current[opts.sceneId];
            if (opts.segmentIndex === undefined && !curAsset) {
              const elapsedSec = (performance.now() - startedAtMs) / 1000;
              if (Number.isFinite(elapsedSec) && elapsedSec >= 2) {
                const clampedDur = sanitizeDurationSec(elapsedSec, elapsedSec);
                draftDurationsRef.current = {
                  ...draftDurationsRef.current,
                  [opts.sceneId]: clampedDur,
                };
                setDraftDurationsState((prev) => ({
                  ...prev,
                  [opts.sceneId]: clampedDur,
                }));
              }
            }
            playingPreviewIdRef.current = null;
            setPlayingPreviewId(null);
          };

          const speakChunkAt = (chunkIdx: number) => {
            if (previewEpochRef.current !== epoch) return;
            if (chunkIdx >= chunks.length) {
              finishPreview();
              return;
            }

            const chunk = chunks[chunkIdx];
            const isAr = isPureArabicText(chunk.text);
            const utter = new SpeechSynthesisUtterance(
              isAr ? chunk.text : normalizeNumbersForTts(chunk.text)
            );
            const picked = isAr ? pickArabicVoice() : pickTurkishVoice();
            if (picked) utter.voice = picked;
            utter.lang = isAr ? "ar-SA" : "tr-TR";
            utter.rate =
              chunk.kind === "verse"
                ? Math.min(2.0, Math.max(0.45, rate * 0.92))
                : rate;
            if (chunk.kind === "verse") {
              utter.pitch = 0.88;
            }

            let settled = false;
            const advance = () => {
              if (settled || previewEpochRef.current !== epoch) return;
              settled = true;
              if (previewSpeechTimerRef.current !== null) {
                clearTimeout(previewSpeechTimerRef.current);
                previewSpeechTimerRef.current = null;
              }
              const nextChunk = chunks[chunkIdx + 1];
              if (!nextChunk) {
                finishPreview();
                return;
              }
              const pauseAfterMs = Math.round(
                ((chunk.pauseAfterSec ?? 0) * 1000) / Math.max(0.5, rate)
              );
              if (pauseAfterMs > 0) {
                previewSpeechTimerRef.current = window.setTimeout(() => {
                  previewSpeechTimerRef.current = null;
                  speakChunkAt(chunkIdx + 1);
                }, pauseAfterMs);
              } else {
                speakChunkAt(chunkIdx + 1);
              }
            };

            utter.onend = advance;
            utter.onerror = advance;

            const startChunk = () => {
              if (previewEpochRef.current !== epoch) return;
              const maxWaitMs = Math.round(
                Math.max(5000, Math.min(28000, (chunk.text.length / 5.5) * 1000)) /
                  Math.max(0.5, rate)
              );
              previewSpeechTimerRef.current = window.setTimeout(
                advance,
                maxWaitMs
              );
              try {
                synth.speak(utter);
              } catch {
                if (previewSpeechTimerRef.current !== null) {
                  clearTimeout(previewSpeechTimerRef.current);
                  previewSpeechTimerRef.current = null;
                }
                advance();
              }
            };

            const pauseBeforeMs = Math.round(
              ((chunk.pauseBeforeSec ?? 0) * 1000) / Math.max(0.5, rate)
            );
            if (pauseBeforeMs > 0) {
              previewSpeechTimerRef.current = window.setTimeout(() => {
                previewSpeechTimerRef.current = null;
                startChunk();
              }, pauseBeforeMs);
            } else {
              startChunk();
            }
          };

          speakChunkAt(0);
        } catch {
          stopAudioPreview();
        }
      };

      void (async () => {
        try {
          if (!opts.forceBrowserVoice && !draftVoiceModeRef.current) {
            const targetScene = scenesRef.current.find((s) => s.id === opts.sceneId);
            const targetSeg =
              opts.segmentIndex !== undefined
                ? targetScene?.segments?.[opts.segmentIndex]
                : undefined;

            if (
              targetScene &&
              !targetScene.audioCleared &&
              !(opts.segmentIndex !== undefined && targetSeg?.audioCleared) &&
              !audioAssetsRef.current[opts.sceneId]
            ) {
              await ensureSceneAudioLoadedRef.current?.(opts.sceneId);
              if (previewEpochRef.current !== epoch) return;
            }

            const asset = audioAssetsRef.current[opts.sceneId];
            const hasSegmentLevelSpans = Boolean(
              asset?.segmentSpans?.some((sp) => Boolean(sp.segmentSource))
            );
            const targetSpan =
              opts.segmentIndex !== undefined
                ? asset?.segmentSpans?.[opts.segmentIndex]
                : undefined;

            let startOffset = 0;
            let endOffset = 0;
            let clipDuration = 0;
            if (asset?.audioBuffer) {
              const buf = asset.audioBuffer;
              if (opts.segmentIndex !== undefined && targetSpan) {
                const spanStart =
                  typeof targetSpan.startSec === "number"
                    ? targetSpan.startSec
                    : targetSpan.startProgress * buf.duration;
                const spanEnd =
                  typeof targetSpan.endSec === "number"
                    ? targetSpan.endSec
                    : targetSpan.endProgress * buf.duration;
                startOffset = Math.max(0, Math.min(buf.duration - 0.04, spanStart));
                endOffset = Math.max(startOffset, Math.min(buf.duration, spanEnd));
              } else {
                startOffset = Math.max(
                  0,
                  Math.min(buf.duration - 0.05, opts.startSecInScene ?? 0)
                );
                endOffset =
                  opts.endSecInScene !== undefined
                    ? Math.max(
                        startOffset,
                        Math.min(buf.duration, opts.endSecInScene)
                      )
                    : buf.duration;
              }
              clipDuration = Math.max(0, endOffset - startOffset);
            }

            const baseAssetRate = asset?.playbackRate || 1;
            const segAudioForPreview =
              opts.segmentIndex !== undefined
                ? asset?.segmentAudios?.[opts.segmentIndex]
                : undefined;
            const recordedSpeed = normalizeTtsSpeed(
              opts.segmentIndex !== undefined
                ? (segAudioForPreview?.speedUsed ??
                    targetSpan?.speedUsed ??
                    asset?.speedUsed ??
                    DEFAULT_TTS_SPEED)
                : (asset?.speedUsed ?? DEFAULT_TTS_SPEED)
            );
            const requestedSpeed =
              typeof opts.speedOverride === "number"
                ? normalizeTtsSpeed(opts.speedOverride)
                : undefined;
            const effectivePreviewRate = requestedSpeed
              ? Math.max(
                  0.5,
                  Math.min(2.5, (requestedSpeed / recordedSpeed) * baseAssetRate)
                )
              : baseAssetRate;
            const needsPitchPreservedRate =
              Math.abs(effectivePreviewRate - baseAssetRate) > 0.005;

            const hasElevenLabsAudio = Boolean(
              asset?.audioBuffer &&
                !targetScene?.audioCleared &&
                (opts.segmentIndex === undefined
                  ? clipDuration > 0.04
                  : !targetSeg?.audioCleared &&
                    (!hasSegmentLevelSpans || Boolean(targetSpan?.segmentSource)) &&
                    clipDuration > 0.04)
            );

            if (hasElevenLabsAudio && asset?.audioBuffer && !needsPitchPreservedRate) {
              const ctx = ensureAudioContext();
              if (ctx.state !== "running") {
                await awaitAudioContextReady(ctx, 120);
              }
              if (previewEpochRef.current !== epoch) return;

              if (ctx.state === "running") {
                const buf = asset.audioBuffer;
                const playDur = Math.max(0.05, clipDuration);
                const source = ctx.createBufferSource();
                source.buffer = buf;
                source.playbackRate.value = effectivePreviewRate;

                const gain = ctx.createGain();
                gain.gain.value = asset.gainMultiplier ?? 1;

                source.connect(gain);
                if (masterInputRef.current) {
                  gain.connect(masterInputRef.current);
                } else {
                  gain.connect(ctx.destination);
                }

                source.onended = () => {
                  if (previewEpochRef.current === epoch) {
                    previewSourceRef.current = null;
                    previewGainRef.current = null;
                    playingPreviewIdRef.current = null;
                    setPlayingPreviewId(null);
                  }
                };

                previewSourceRef.current = source;
                previewGainRef.current = gain;
                source.start(0, startOffset, playDur);
                return;
              }
            }

            // In-memory HTMLAudio fallback (also used when speed preview differs so preservesPitch keeps voice natural)
            if (
              asset &&
              targetScene &&
              !targetScene.audioCleared &&
              !(opts.segmentIndex !== undefined && targetSeg?.audioCleared)
            ) {
              const rate = effectivePreviewRate;
              if (opts.segmentIndex !== undefined) {
                const segAudio = asset.segmentAudios?.[opts.segmentIndex];
                if (
                  segAudio &&
                  !segAudio.isPlaceholder &&
                  segAudio.mp3Bytes &&
                  segAudio.mp3Bytes.byteLength > 128
                ) {
                  const blobUrl = URL.createObjectURL(
                    new Blob([segAudio.mp3Bytes.slice()], { type: "audio/mpeg" })
                  );
                  const ok = await playHtmlAudioUrl(blobUrl, rate, true);
                  if (ok || previewEpochRef.current !== epoch) return;
                } else if (
                  segAudio &&
                  !segAudio.isPlaceholder &&
                  segAudio.wavBytes &&
                  segAudio.wavBytes.byteLength > 44 &&
                  !isPcm16WavSilent(segAudio.wavBytes)
                ) {
                  const blobUrl = URL.createObjectURL(
                    new Blob([segAudio.wavBytes.slice()], { type: "audio/wav" })
                  );
                  const ok = await playHtmlAudioUrl(blobUrl, rate, true);
                  if (ok || previewEpochRef.current !== epoch) return;
                } else if (
                  asset.rawWav.byteLength > 44 &&
                  clipDuration > 0.04
                ) {
                  const sliced = sliceWavBySeconds(
                    asset.rawWav,
                    startOffset,
                    endOffset
                  );
                  if (sliced.byteLength > 44 && !isPcm16WavSilent(sliced)) {
                    const blobUrl = URL.createObjectURL(
                      new Blob([sliced.slice()], { type: "audio/wav" })
                    );
                    const ok = await playHtmlAudioUrl(blobUrl, rate, true);
                    if (ok || previewEpochRef.current !== epoch) return;
                  }
                }
              } else if (
                asset.rawWav.byteLength > 44 &&
                !isPcm16WavSilent(asset.rawWav)
              ) {
                const fullWav =
                  opts.startSecInScene !== undefined ||
                  opts.endSecInScene !== undefined
                    ? sliceWavBySeconds(asset.rawWav, startOffset, endOffset)
                    : asset.rawWav;
                if (fullWav.byteLength > 44 && !isPcm16WavSilent(fullWav)) {
                  const blobUrl = URL.createObjectURL(
                    new Blob([fullWav.slice()], { type: "audio/wav" })
                  );
                  const ok = await playHtmlAudioUrl(blobUrl, rate, true);
                  if (ok || previewEpochRef.current !== epoch) return;
                }
              }
            }

            // Direct HTMLAudioElement fallback from /audio/<matchedFile> if WebAudio wasn't available or scene wasn't stitched
            if (
              targetScene &&
              !targetScene.audioCleared &&
              !(opts.segmentIndex !== undefined && targetSeg?.audioCleared)
            ) {
              if (serverAudioFilesRef.current.length === 0) {
                try {
                  const stRes = await fetch("/api/audio/status", {
                    cache: "no-store",
                  });
                  if (stRes.ok) {
                    const stData = (await stRes.json().catch(() => null)) as {
                      ok?: boolean;
                      files?: string[];
                      speedByFile?: Record<string, number>;
                    } | null;
                    if (stData?.ok && Array.isArray(stData.files)) {
                      serverAudioFilesRef.current = stData.files;
                      setServerAudioFiles(stData.files);
                    }
                    if (stData?.ok && stData.speedByFile && typeof stData.speedByFile === "object") {
                      serverAudioSpeedByFileRef.current = stData.speedByFile;
                    }
                  }
                } catch {
                  // Ignore status fetch failure
                }
                if (previewEpochRef.current !== epoch) return;
              }

              const segIdx = opts.segmentIndex ?? 0;
              const segTextForName =
                parseNarrationWithBullets(
                  targetSeg?.text ?? opts.fallbackText ?? targetScene.narration ?? ""
                ).spokenText ||
                targetSeg?.text ||
                opts.fallbackText ||
                "";
              const descriptiveCandidate = buildDescriptiveAudioFilename(
                targetScene.index,
                segIdx,
                segTextForName
              );
              const legacyCandidate = getSegmentAudioFilename(
                targetScene.index,
                segIdx
              );
              const serverMatches = sortPreferredSlotFilenames(
                serverAudioFilesRef.current.filter((name) => {
                  const slot = parseAudioSlotFromFilename(name);
                  return (
                    slot !== null &&
                    slot.sceneIndex === targetScene.index &&
                    slot.segmentIndexZeroBased === segIdx
                  );
                }),
                descriptiveCandidate
              );
              const candidates = Array.from(
                new Set(
                  [...serverMatches, descriptiveCandidate, legacyCandidate].filter(
                    Boolean
                  )
                )
              );
              for (const candidate of candidates) {
                if (previewEpochRef.current !== epoch) return;
                const fileRecordedSpeed =
                  serverAudioSpeedByFileRef.current[candidate] ??
                  recordedSpeed ??
                  DEFAULT_TTS_SPEED;
                const filePreviewRate = requestedSpeed
                  ? Math.max(
                      0.5,
                      Math.min(
                        2.5,
                        (requestedSpeed / Math.max(0.5, fileRecordedSpeed)) *
                          baseAssetRate
                      )
                    )
                  : baseAssetRate;
                const ok = await playHtmlAudioUrl(
                  `/audio/${encodeURIComponent(candidate)}?t=${Date.now()}`,
                  filePreviewRate,
                  false
                );
                if (ok || previewEpochRef.current !== epoch) return;
              }
            }
          }

          runSpeechFallback();
        } catch {
          if (previewEpochRef.current === epoch) {
            stopAudioPreview();
          }
        }
      })();
    },
    [
      unlockAudioContext,
      awaitAudioContextReady,
      stopAudioPreview,
      pausePlayback,
      ensureAudioContext,
    ]
  );

  const speakDraftSceneFromIndex = useCallback(
    (sceneIdx: number, initialOffsetSec = 0) => {
      const allScenes = scenesRef.current;
      if (sceneIdx < 0 || sceneIdx >= allScenes.length) {
        pausePlayback();
        return;
      }

      stopDraftSpeech();
      const epoch = draftSpeechEpochRef.current;
      const scene = allScenes[sceneIdx];
      const { chunks, estimatedSec } = buildDraftSpeechQueue(scene);
      const clampedOffsetSec = Math.max(
        0,
        Math.min(Math.max(0, estimatedSec - 0.15), initialOffsetSec)
      );
      let startChunkIdx = 0;
      if (clampedOffsetSec > 0.05 && chunks.length > 0 && estimatedSec > 0) {
        const targetWeight = clampedOffsetSec / estimatedSec;
        const foundIdx = chunks.findIndex(
          (c) => targetWeight >= c.startWeight && targetWeight < c.endWeight
        );
        startChunkIdx =
          foundIdx >= 0
            ? foundIdx
            : Math.min(chunks.length - 1, Math.floor(targetWeight * chunks.length));
      }

      const nowPerf = performance.now();
      draftStateRef.current = {
        sceneIndex: sceneIdx,
        estimatedSec,
        chunks,
        activeChunkIndex: startChunkIdx,
        virtualSceneElapsedMs: clampedOffsetSec * 1000,
        virtualChunkElapsedMs: 0,
        lastTickPerfMs: nowPerf,
      };
      triggeredCuesRef.current.clear();

      const synth =
        typeof window !== "undefined" && "speechSynthesis" in window
          ? window.speechSynthesis
          : null;

      if (!synth || chunks.length === 0) {
        const currentSpeed = playbackSpeedRef.current;
        draftFallbackTimerRef.current = window.setTimeout(() => {
          if (
            !isPlayingRef.current ||
            draftSpeechEpochRef.current !== epoch
          ) {
            return;
          }
          if (sceneIdx + 1 < scenesRef.current.length) {
            speakDraftSceneFromIndex(sceneIdx + 1);
          } else {
            pausePlayback();
          }
        }, (estimatedSec * 1000) / currentSpeed);
        return;
      }

      const pickTurkishVoice = () => {
        const voices = synth.getVoices();
        return (
          voices.find((v) => v.lang.toLowerCase() === "tr-tr") ||
          voices.find((v) => v.lang.toLowerCase().startsWith("tr")) ||
          null
        );
      };

      const pickArabicVoice = () => {
        const voices = synth.getVoices();
        return (
          voices.find((v) => v.lang.toLowerCase() === "ar-sa") ||
          voices.find((v) => v.lang.toLowerCase().startsWith("ar")) ||
          null
        );
      };

      const speakChunk = (chunkIdx: number) => {
        if (
          !isPlayingRef.current ||
          draftSpeechEpochRef.current !== epoch
        ) {
          return;
        }
        if (chunkIdx >= chunks.length) {
          const st = draftStateRef.current;
          const rawActualSec = st
            ? st.virtualSceneElapsedMs / 1000
            : estimatedSec;
          const minSec = Math.max(4, estimatedSec * 0.55);
          const maxSec = Math.min(360, estimatedSec * 1.6);
          const actualSec = Math.min(
            maxSec,
            Math.max(minSec, sanitizeDurationSec(rawActualSec, estimatedSec))
          );

          draftDurationsRef.current = {
            ...draftDurationsRef.current,
            [scene.id]: actualSec,
          };
          setDraftDurationsState((prev) => ({
            ...prev,
            [scene.id]: actualSec,
          }));

          if (sceneIdx + 1 < scenesRef.current.length) {
            speakDraftSceneFromIndex(sceneIdx + 1);
          } else {
            const { liveTotal } = getLiveTimeline();
            currentTimeRef.current = liveTotal;
            setCurrentTime(liveTotal);
            drawFrameAt(liveTotal, null);
            pausePlayback();
          }
          return;
        }

        const chunk = chunks[chunkIdx];
        if (draftStateRef.current) {
          draftStateRef.current.activeChunkIndex = chunkIdx;
          draftStateRef.current.virtualChunkElapsedMs = 0;
        }

        const nextVerseKey =
          chunk.kind === "verse" && chunk.verseRef
            ? `${scene.id}:${chunk.verseGroupIndex}:${chunk.verseRef}`
            : null;
        if (
          nextVerseKey !== null &&
          nextVerseKey !== lastActiveVerseKeyRef.current
        ) {
          playPageTurnSound();
        }
        lastActiveVerseKeyRef.current = nextVerseKey;

        const utt = new SpeechSynthesisUtterance(chunk.text);
        const isArabicChunk =
          /[\u0600-\u06FF]/.test(chunk.text) &&
          !/[çğıöşüÇĞİÖŞÜ]/.test(chunk.text);
        if (isArabicChunk) {
          utt.lang = "ar-SA";
          const arVoice = pickArabicVoice();
          if (arVoice) utt.voice = arVoice;
        } else {
          utt.lang = "tr-TR";
          const trVoice = pickTurkishVoice();
          if (trVoice) utt.voice = trVoice;
        }

        const currentSpeed = playbackSpeedRef.current;
        if (chunk.kind === "verse") {
          utt.rate = Math.min(2.0, Math.max(0.45, 0.88 * currentSpeed));
          utt.pitch = 0.84;
        } else {
          utt.rate = Math.min(2.0, Math.max(0.45, 0.98 * currentSpeed));
          utt.pitch = 0.92;
        }

        activeUtteranceRef.current = utt;

        if (draftFallbackTimerRef.current !== null) {
          clearTimeout(draftFallbackTimerRef.current);
          draftFallbackTimerRef.current = null;
        }

        let settled = false;
        const advance = () => {
          if (settled) return;
          settled = true;
          if (draftFallbackTimerRef.current !== null) {
            clearTimeout(draftFallbackTimerRef.current);
            draftFallbackTimerRef.current = null;
          }
          if (
            !isPlayingRef.current ||
            draftSpeechEpochRef.current !== epoch
          ) {
            return;
          }
          const nextChunk = chunks[chunkIdx + 1];
          const isExplicitPause = typeof chunk.pauseAfterSec === "number";
          const isVerseEnd =
            chunk.kind === "verse" &&
            (!nextChunk ||
              nextChunk.kind !== "verse" ||
              nextChunk.verseGroupIndex !== chunk.verseGroupIndex);
          const basePauseMs = isExplicitPause
            ? Math.round((chunk.pauseAfterSec ?? 0) * 1000)
            : isVerseEnd
              ? 1250
              : 0;
          const pauseAfterMs = Math.round(
            basePauseMs / Math.max(0.5, playbackSpeedRef.current)
          );
          if (pauseAfterMs > 0) {
            draftFallbackTimerRef.current = window.setTimeout(() => {
              if (
                isPlayingRef.current &&
                draftSpeechEpochRef.current === epoch
              ) {
                speakChunk(chunkIdx + 1);
              }
            }, pauseAfterMs);
          } else {
            speakChunk(chunkIdx + 1);
          }
        };

        utt.onend = advance;
        utt.onerror = advance;

        const startSpeaking = () => {
          if (
            !isPlayingRef.current ||
            draftSpeechEpochRef.current !== epoch
          ) {
            return;
          }
          const baseWaitMs = Math.max(
            5000,
            Math.min(28000, (chunk.text.length / 5.5) * 1000)
          );
          const maxWaitMs = Math.round(
            baseWaitMs / Math.max(0.5, currentSpeed)
          );
          draftFallbackTimerRef.current = window.setTimeout(advance, maxWaitMs);

          try {
            synth.speak(utt);
          } catch {
            if (draftFallbackTimerRef.current !== null) {
              clearTimeout(draftFallbackTimerRef.current);
            }
            const fallbackMs =
              Math.max(1200, (chunk.text.length / 13) * 1000) /
              Math.max(0.5, currentSpeed);
            draftFallbackTimerRef.current = window.setTimeout(
              advance,
              fallbackMs
            );
          }
        };

        const pauseBeforeMs = Math.round(
          ((chunk.pauseBeforeSec ?? 0) * 1000) / Math.max(0.5, currentSpeed)
        );
        if (pauseBeforeMs > 0) {
          draftFallbackTimerRef.current = window.setTimeout(
            startSpeaking,
            pauseBeforeMs
          );
        } else {
          startSpeaking();
        }
      };

      speakChunk(startChunkIdx);
    },
    [
      drawFrameAt,
      getLiveTimeline,
      pausePlayback,
      playPageTurnSound,
      stopDraftSpeech,
    ]
  );

  const startDraftPlaybackFromScene = useCallback(
    (sceneIdx: number, offsetInSceneSec = 0) => {
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }

      stopAudioSource();
      stopAudioPreview();
      const { live } = getLiveTimeline();
      const clampedIdx = Math.max(0, Math.min(sceneIdx, live.length - 1));
      const entry = live[clampedIdx];
      const clampedOffsetInScene = entry
        ? Math.max(0, Math.min(Math.max(0, entry.durationSec - 0.1), offsetInSceneSec))
        : 0;
      const startSec = (entry?.startSec ?? 0) + clampedOffsetInScene;

      currentTimeRef.current = startSec;
      setCurrentTime(startSec);
      isPlayingRef.current = true;
      setIsPlaying(true);
      lastActiveVerseKeyRef.current = null;
      syncBackgroundVideoPlayback(
        true,
        startSec,
        playbackSpeedRef.current
      );

      speakDraftSceneFromIndex(clampedIdx, clampedOffsetInScene);

      const tickDraft = () => {
        if (!isPlayingRef.current || !draftVoiceModeRef.current) {
          return;
        }
        const st = draftStateRef.current;
        if (!st) return;

        const nowPerf = performance.now();
        const dtMs = Math.min(250, Math.max(0, nowPerf - st.lastTickPerfMs));
        st.lastTickPerfMs = nowPerf;
        const speed = playbackSpeedRef.current;
        st.virtualSceneElapsedMs += dtMs * speed;
        st.virtualChunkElapsedMs += dtMs * speed;

        const { live: liveEntries, liveTotal } = getLiveTimeline();
        const entry = liveEntries[st.sceneIndex];
        if (!entry) return;

        const chunk = st.chunks[st.activeChunkIndex];
        const est = Math.max(3, st.estimatedSec);
        const rawTimeProgress = Math.min(
          0.995,
          Math.max(0, st.virtualSceneElapsedMs / 1000 / est)
        );
        let localProgress = rawTimeProgress;
        if (chunk) {
          const pauseBeforeSec = chunk.pauseBeforeSec ?? 0;
          const pauseSec = chunk.pauseAfterSec ?? 0;
          const totalChunkDurSec = Math.max(
            0.25,
            (chunk.endWeight - chunk.startWeight) * est
          );
          const speechDurSec = Math.max(
            0.2,
            totalChunkDurSec - pauseBeforeSec - pauseSec
          );
          const chunkElSec = st.virtualChunkElapsedMs / 1000;
          const weightSpan = chunk.endWeight - chunk.startWeight;
          const speechStartWeight =
            chunk.startWeight + weightSpan * (pauseBeforeSec / totalChunkDurSec);
          const speechEndWeight =
            chunk.startWeight +
            weightSpan * ((pauseBeforeSec + speechDurSec) / totalChunkDurSec);
          if (pauseBeforeSec > 0.01 && chunkElSec <= pauseBeforeSec) {
            const preFrac = Math.min(1, Math.max(0, chunkElSec / pauseBeforeSec));
            localProgress =
              chunk.startWeight + (speechStartWeight - chunk.startWeight) * preFrac;
          } else if (chunkElSec <= pauseBeforeSec + speechDurSec) {
            const frac = Math.min(
              1,
              Math.max(0, (chunkElSec - pauseBeforeSec) / speechDurSec)
            );
            localProgress =
              speechStartWeight + (speechEndWeight - speechStartWeight) * frac;
          } else {
            const pauseFrac =
              pauseSec > 0.01
                ? Math.min(
                    1,
                    Math.max(
                      0,
                      (chunkElSec - pauseBeforeSec - speechDurSec) / pauseSec
                    )
                  )
                : 1;
            localProgress =
              speechEndWeight + (chunk.endWeight - speechEndWeight) * pauseFrac;
          }
          localProgress = Math.min(
            Math.max(chunk.startWeight, chunk.endWeight - 0.001),
            Math.max(chunk.startWeight, localProgress)
          );
        }

        let activeVerse: ActiveVerseDisplay | null = null;
        if (
          chunk &&
          chunk.kind === "verse" &&
          chunk.verseRef &&
          (chunk.verseTurkish || chunk.verseLines?.length)
        ) {
          const groupChunks = st.chunks.filter(
            (c) =>
              c.kind === "verse" && c.verseGroupIndex === chunk.verseGroupIndex
          );
          const idxInGroup = Math.max(0, groupChunks.indexOf(chunk));
          const chunkLenSec = Math.max(1.2, chunk.text.length / 12.5);
          const chunkEl = st.virtualChunkElapsedMs / 1000;
          const chunkLocal = Math.min(1, Math.max(0, chunkEl / chunkLenSec));
          const segProgress =
            groupChunks.length > 0
              ? (idxInGroup + chunkLocal) / groupChunks.length
              : chunkLocal;
          const hasArabic =
            Boolean(chunk.verseArabic?.trim()) ||
            Boolean(chunk.verseLines?.some((l) => Boolean(l.arabic?.trim())));
          activeVerse = {
            verseRef: chunk.verseRef,
            verseArabic: chunk.verseArabic,
            verseTurkish:
              chunk.verseTurkish ||
              chunk.verseLines?.map((l) => l.turkish).join(" ") ||
              "",
            verseLines: chunk.verseLines,
            emphasisWords: chunk.emphasisWords,
            segmentProgress: Math.min(0.95, Math.max(0.05, segProgress)),
            hasArabicAudio: hasArabic,
            keepTurkishDock: chunk.keepTurkishDock,
            visualPhase: chunk.visualPhase,
          };
        } else if (chunk?.visualPhase) {
          activeVerse = {
            verseRef: "",
            verseTurkish: "",
            segmentProgress: 0,
            hasArabicAudio: false,
            visualPhase: chunk.visualPhase,
          };
        }

        const cues = getSceneArrivalCues(
          entry.scene.id,
          audioAssetsRef.current[entry.scene.id]
        );
        cues.forEach((threshold, idx) => {
          const cueKey = `${entry.scene.id}:${idx}`;
          if (
            localProgress >= threshold &&
            localProgress <= threshold + 0.15 &&
            !triggeredCuesRef.current.has(cueKey)
          ) {
            triggeredCuesRef.current.add(cueKey);
            playArrivalPop(idx % 2 === 0 ? 1 : 1.12);
          }
        });

        const nextTime = entry.startSec + localProgress * entry.durationSec;
        if (
          selectedSegmentAnchorRef.current &&
          Math.abs(nextTime - selectedSegmentAnchorRef.current.startSec) > 0.06
        ) {
          setSelectedSegmentAnchor(null);
        }
        currentTimeRef.current = nextTime;
        setCurrentTime(nextTime);

        const canvas = canvasRef.current;
        if (canvas) {
          const cctx = canvas.getContext("2d");
          if (cctx) {
            const draftTimings = getSceneSegmentTimings(entry.scene);
            renderVideoFrame(
              cctx,
              canvas.width,
              canvas.height,
              entry.scene,
              localProgress,
              nextTime,
              liveTotal,
              showSubtitlesRef.current,
              activeVerse,
              draftTimings,
              entry.durationSec,
              backgroundLayerRef.current,
              episodeNumberRef.current
            );
          }
        }

        rafRef.current = requestAnimationFrame(tickDraft);
      };

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = requestAnimationFrame(tickDraft);
    },
    [
      ensureAudioContext,
      getLiveTimeline,
      playArrivalPop,
      speakDraftSceneFromIndex,
      stopAudioSource,
      stopAudioPreview,
      syncBackgroundVideoPlayback,
    ]
  );

  const startPlaybackFrom = useCallback(
    (startSec: number, recordingMode = false) => {
      if (draftVoiceModeRef.current && !recordingMode) {
        const { entry, index } = findSceneAtTimeLive(startSec);
        const offsetInScene = Math.max(0, startSec - entry.startSec);
        startDraftPlaybackFromScene(index, offsetInScene);
        return;
      }

      stopAudioPreview();
      const ctx = ensureAudioContext();
      playEpochRef.current += 1;
      const epoch = playEpochRef.current;

      const { liveTotal } = getLiveTimeline();
      const clampedStart = Math.max(0, Math.min(startSec, liveTotal));
      playStartOffsetRef.current = clampedStart;
      playStartCtxTimeRef.current = ctx.currentTime;
      playStartPerfTimeRef.current = performance.now();
      currentTimeRef.current = clampedStart;
      setCurrentTime(clampedStart);

      isPlayingRef.current = true;
      setIsPlaying(true);

      let lastSceneId = findSceneAtTimeLive(clampedStart).entry.scene.id;
      triggeredCuesRef.current.clear();
      lastActiveVerseKeyRef.current = null;

      const initialLookup = findSceneAtTimeLive(clampedStart);
      const initProgress =
        initialLookup.entry.durationSec > 0
          ? (clampedStart - initialLookup.entry.startSec) /
            initialLookup.entry.durationSec
          : 0;
      const initialCues = getSceneArrivalCues(
        lastSceneId,
        audioAssetsRef.current[lastSceneId]
      );
      initialCues.forEach((t, idx) => {
        if (initProgress > t + 0.04) {
          triggeredCuesRef.current.add(`${lastSceneId}:${idx}`);
        }
      });

      const preloadNextScene = (scId: string) => {
        if (draftVoiceModeRef.current || recordingMode) return;
        const curScenes = scenesRef.current;
        const curIdx = curScenes.findIndex((s) => s.id === scId);
        if (curIdx >= 0 && curIdx + 1 < curScenes.length) {
          const nextSc = curScenes[curIdx + 1];
          if (!nextSc.audioCleared && !audioAssetsRef.current[nextSc.id]) {
            void ensureSceneAudioLoadedRef.current?.(nextSc.id);
          }
        }
      };

      const maybeEnsureAndPlayScene = (scId: string, atTimeSec: number) => {
        preloadNextScene(scId);
        if (audioAssetsRef.current[scId]) {
          startAudioForOffset(atTimeSec, recordingMode);
          return;
        }
        stopAudioSource();
        if (draftVoiceModeRef.current || recordingMode) return;
        void ensureSceneAudioLoadedRef.current?.(scId).then((loadedAsset) => {
          if (
            !loadedAsset ||
            playEpochRef.current !== epoch ||
            !isPlayingRef.current
          ) {
            return;
          }
          const curLookup = findSceneAtTimeLive(currentTimeRef.current);
          if (
            curLookup.entry.scene.id === scId &&
            !activeSourceRef.current &&
            !playbackHtmlAudioUrlRef.current
          ) {
            startAudioForOffset(currentTimeRef.current, false);
          }
        });
      };

      preloadNextScene(lastSceneId);
      if (ctx.state === "suspended") {
        // Start immediately (HTMLAudio fallback handles suspended AudioContext), and switch to WebAudio once resumed if HTMLAudio isn't actively playing
        maybeEnsureAndPlayScene(lastSceneId, clampedStart);
        void ctx
          .resume()
          .then(() => {
            if (playEpochRef.current !== epoch || !isPlayingRef.current) return;
            const htmlPlaying = Boolean(
              playbackHtmlAudioUrlRef.current &&
                playbackHtmlAudioRef.current &&
                !playbackHtmlAudioRef.current.paused &&
                !playbackHtmlAudioRef.current.ended
            );
            if (!activeSourceRef.current && !htmlPlaying) {
              playStartOffsetRef.current = currentTimeRef.current;
              playStartCtxTimeRef.current = ctx.currentTime;
              playStartPerfTimeRef.current = performance.now();
              maybeEnsureAndPlayScene(
                findSceneAtTimeLive(currentTimeRef.current).entry.scene.id,
                currentTimeRef.current
              );
            }
          })
          .catch(() => {});
      } else {
        maybeEnsureAndPlayScene(lastSceneId, clampedStart);
      }

      syncBackgroundVideoPlayback(
        true,
        clampedStart,
        recordingMode ? 1 : playbackSpeedRef.current
      );

      const tick = () => {
        if (!isPlayingRef.current || playEpochRef.current !== epoch) return;
        try {
          const { liveTotal: currentTotal } = getLiveTimeline();
          const speed = isExportingRef.current ? 1 : playbackSpeedRef.current;
          const ctxDelta = ctx.currentTime - playStartCtxTimeRef.current;
          const perfDelta = (performance.now() - playStartPerfTimeRef.current) / 1000;
          const baseDelta =
            ctx.state === "running" && ctxDelta > 0.0005 ? ctxDelta : perfDelta;
          const nextTime = playStartOffsetRef.current + baseDelta * speed;

          if (nextTime >= currentTotal) {
            currentTimeRef.current = currentTotal;
            lastSelfDrawnTimeRef.current = currentTotal;
            setCurrentTime(currentTotal);
            drawFrameAt(currentTotal);
            pausePlayback();
            return;
          }

          currentTimeRef.current = nextTime;

          const { entry } = findSceneAtTimeLive(nextTime);
          if (entry.scene.id !== lastSceneId) {
            lastSceneId = entry.scene.id;
            lastActiveVerseKeyRef.current = null;
            maybeEnsureAndPlayScene(entry.scene.id, nextTime);
          }

          const localProgress =
            entry.durationSec > 0
              ? (nextTime - entry.startSec) / entry.durationSec
              : 0;

          const asset = audioAssetsRef.current[entry.scene.id];
          const activeVerse = getActiveVerseAtProgress(
            entry.scene,
            localProgress,
            asset
          );
          const activeVerseKey =
            activeVerse && activeVerse.verseRef
              ? `${entry.scene.id}:${activeVerse.verseRef}`
              : null;
          if (
            !exportSilentOnlyRef.current &&
            activeVerseKey !== null &&
            activeVerseKey !== lastActiveVerseKeyRef.current
          ) {
            playPageTurnSound();
          }
          lastActiveVerseKeyRef.current = activeVerseKey;

          const cues = getSceneArrivalCues(entry.scene.id, asset);
          cues.forEach((threshold, idx) => {
            const cueKey = `${entry.scene.id}:${idx}`;
            if (
              localProgress >= threshold &&
              localProgress <= threshold + 0.15 &&
              !triggeredCuesRef.current.has(cueKey)
            ) {
              triggeredCuesRef.current.add(cueKey);
              if (!exportSilentOnlyRef.current) {
                playArrivalPop(idx % 2 === 0 ? 1 : 1.12);
              }
            }
          });

          if (
            selectedSegmentAnchorRef.current &&
            Math.abs(nextTime - selectedSegmentAnchorRef.current.startSec) > 0.06
          ) {
            setSelectedSegmentAnchor(null);
          }
          setCurrentTime(nextTime);
          drawFrameAt(nextTime, activeVerse);
        } catch (err) {
          console.error("[tick]", err);
        }

        if (isPlayingRef.current && playEpochRef.current === epoch) {
          rafRef.current = requestAnimationFrame(tick);
        }
      };

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = requestAnimationFrame(tick);
    },
    [
      ensureAudioContext,
      getLiveTimeline,
      findSceneAtTimeLive,
      startDraftPlaybackFromScene,
      startAudioForOffset,
      drawFrameAt,
      pausePlayback,
      playPageTurnSound,
      playArrivalPop,
      stopAudioPreview,
      syncBackgroundVideoPlayback,
    ]
  );

  const setPlaybackSpeed = useCallback(
    (nextSpeed: PlaybackSpeed) => {
      if (isExportingRef.current || isConvertingMp4Ref.current) return;
      const prevSpeed = playbackSpeedRef.current;
      if (nextSpeed === prevSpeed) return;

      if (
        isPlayingRef.current &&
        !draftVoiceModeRef.current &&
        !isExportingRef.current &&
        audioCtxRef.current
      ) {
        const ctx = audioCtxRef.current;
        const nowCtx = ctx.currentTime;
        const nowPerf = performance.now();
        const ctxDelta = nowCtx - playStartCtxTimeRef.current;
        const perfDelta = (nowPerf - playStartPerfTimeRef.current) / 1000;
        const baseDelta =
          ctx.state === "running" && ctxDelta > 0.0005 ? ctxDelta : perfDelta;
        playStartOffsetRef.current += baseDelta * prevSpeed;
        playStartCtxTimeRef.current = nowCtx;
        playStartPerfTimeRef.current = nowPerf;
        if (activeSourceRef.current) {
          try {
            activeSourceRef.current.playbackRate.setValueAtTime(
              activeClipBaseRateRef.current * nextSpeed,
              nowCtx
            );
          } catch {
            // Ignore if source already ended
          }
        }
        if (playbackHtmlAudioRef.current && playbackHtmlAudioUrlRef.current) {
          try {
            playbackHtmlAudioRef.current.playbackRate = Math.max(
              0.5,
              Math.min(2.5, activeClipBaseRateRef.current * nextSpeed)
            );
          } catch {
            // Ignore if HTMLAudio rate update fails
          }
        }
      }

      if (draftStateRef.current) {
        draftStateRef.current.lastTickPerfMs = performance.now();
      }

      playbackSpeedRef.current = nextSpeed;
      setPlaybackSpeedState(nextSpeed);
      if (isPlayingRef.current && !isExportingRef.current) {
        syncBackgroundVideoPlayback(true, undefined, nextSpeed);
      }
      persistCurrentStudioSettings();
    },
    [syncBackgroundVideoPlayback, persistCurrentStudioSettings]
  );

  const setShowSubtitles = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      setShowSubtitlesState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        showSubtitlesRef.current = next;
        return next;
      });
      setTimeout(() => {
        persistCurrentStudioSettings();
      }, 0);
    },
    [persistCurrentStudioSettings]
  );

  const setHighContrastPreview = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      setHighContrastPreviewState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        highContrastPreviewRef.current = next;
        return next;
      });
      setTimeout(() => {
        persistCurrentStudioSettings();
      }, 0);
    },
    [persistCurrentStudioSettings]
  );

  const setEpisodeNumber = useCallback(
    (value: string) => {
      const clean = value.slice(0, 12);
      episodeNumberRef.current = clean;
      setEpisodeNumberState(clean);
      if (!isPlayingRef.current) {
        drawFrameAt(currentTimeRef.current);
      }
      setTimeout(() => {
        persistCurrentStudioSettings();
      }, 0);
    },
    [drawFrameAt, persistCurrentStudioSettings]
  );

  const refreshMediaLibrary = useCallback(async () => {
    setIsLoadingMediaLibrary(true);
    try {
      const res = await fetch("/api/media/library", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<MediaLibraryState> & {
        ok?: boolean;
        backgroundUpdatedAtMs?: number;
      };
      if (!data?.ok) return;
      const nextLib: MediaLibraryState = {
        photos: Array.isArray(data.photos) ? data.photos : [],
        videos: Array.isArray(data.videos) ? data.videos : [],
        documents: Array.isArray(data.documents) ? data.documents : [],
        resolvedLogo: data.resolvedLogo ?? null,
      };
      setMediaLibrary(nextLib);
      if (
        typeof data.backgroundUpdatedAtMs === "number" &&
        data.backgroundUpdatedAtMs > bgAssetVersionRef.current
      ) {
        bgAssetVersionRef.current = data.backgroundUpdatedAtMs;
        clearBakedBackgroundCacheEntry(`preset::${backgroundPresetRef.current}`);
        setBgAssetVersion(data.backgroundUpdatedAtMs);
      }
      if (nextLib.resolvedLogo?.url) {
        reloadBackgroundNunLogo(
          () => {
            if (!isPlayingRef.current) {
              drawFrameAt(currentTimeRef.current);
            }
          },
          nextLib.resolvedLogo.url
        );
      }
    } catch {
      // Non-fatal
    } finally {
      setIsLoadingMediaLibrary(false);
    }
  }, [drawFrameAt]);

  useEffect(() => {
    void refreshMediaLibrary();
    const onFocus = () => {
      void refreshMediaLibrary();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshMediaLibrary]);

  const setBackgroundPreset = useCallback(
    (nextPreset: BackgroundPresetId) => {
      if (nextPreset === "custom" && !customBgUrlRef.current) return;
      setCustomBackgroundError(null);
      if (nextPreset !== "custom") {
        lastNonCustomBgPresetRef.current = nextPreset;
      }
      backgroundPresetRef.current = nextPreset;
      setBackgroundPresetState(nextPreset);
      persistCurrentStudioSettings();
    },
    [persistCurrentStudioSettings]
  );

  const selectMediaAsBackground = useCallback(
    (item: MediaAssetItem) => {
      if (item.category !== "photos" && item.category !== "videos") return;
      setCustomBackgroundError(null);
      if (customBgUrlRef.current && customBgUrlRef.current.startsWith("blob:")) {
        clearBakedBackgroundCacheEntry(`custom::${customBgUrlRef.current}`);
        URL.revokeObjectURL(customBgUrlRef.current);
      }
      const nextInfo: CustomBackgroundInfo = {
        name: item.name,
        kind: item.category === "videos" ? "video" : "image",
        url: item.url,
      };
      customBgUrlRef.current = item.url;
      customBgInfoRef.current = nextInfo;
      setCustomBackgroundInfo(nextInfo);
      backgroundPresetRef.current = "custom";
      setBackgroundPresetState("custom");
      persistCurrentStudioSettings();
    },
    [persistCurrentStudioSettings]
  );

  const uploadMediaFiles = useCallback(
    async (
      files: FileList | File[],
      opts?: { setAsBackgroundIfMedia?: boolean; folder?: string }
    ) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      setIsUploadingMedia(true);
      setCustomBackgroundError(null);
      setMediaLibraryNotice(null);

      const requestedFolder = opts?.folder?.trim();

      try {
        let lastUploadedMedia: MediaAssetItem | null = null;
        let lastRepoPath = "";
        let uploadedCount = 0;
        let latestBgTimestamp: number | undefined;
        let touchedAudioFolder = false;

        for (const file of list) {
          const query = new URLSearchParams({ filename: file.name });
          if (requestedFolder) {
            query.set("folder", requestedFolder);
          }
          const headers: Record<string, string> = {
            "Content-Type": "application/octet-stream",
            "x-filename": encodeURIComponent(file.name),
            "x-mime-type": file.type || "",
          };
          if (requestedFolder) {
            headers["x-target-folder"] = requestedFolder;
          }
          const uploadRes = await fetch(`/api/media/upload?${query.toString()}`, {
            method: "POST",
            headers,
            body: file,
          });
          const data = (await uploadRes.json().catch(() => null)) as {
            ok?: boolean;
            category?: MediaCategory;
            targetFolder?: string;
            repoPath?: string;
            name?: string;
            url?: string;
            sizeBytes?: number;
            library?: MediaLibraryState;
            backgroundUpdatedAtMs?: number;
            error?: string;
          } | null;

          if (!uploadRes.ok || !data?.ok || !data.name) {
            throw new Error(
              data?.error || `${file.name} yüklenemedi.`
            );
          }

          uploadedCount++;
          lastRepoPath = data.repoPath || requestedFolder || `public/${data.category || "photos"}/${data.name}`;
          if (
            typeof data.backgroundUpdatedAtMs === "number" &&
            data.backgroundUpdatedAtMs > bgAssetVersionRef.current
          ) {
            latestBgTimestamp = data.backgroundUpdatedAtMs;
          }
          if (
            (data.targetFolder && data.targetFolder.startsWith("public/audio")) ||
            (requestedFolder && requestedFolder.startsWith("public/audio"))
          ) {
            touchedAudioFolder = true;
          }
          if (data.library) {
            setMediaLibrary(data.library);
            if (
              data.category === "photos" ||
              (data.targetFolder && data.targetFolder.startsWith("public/photos"))
            ) {
              reloadBackgroundNunLogo(
                () => {
                  if (!isPlayingRef.current) {
                    drawFrameAt(currentTimeRef.current);
                  }
                },
                data.library.resolvedLogo?.url
              );
            }
          }

          if (
            data.url &&
            (data.category === "photos" || data.category === "videos")
          ) {
            lastUploadedMedia = {
              name: data.name,
              category: data.category,
              url: data.url,
              ext: "",
              sizeBytes: data.sizeBytes || file.size,
              updatedAtMs: Date.now(),
            };
          }
        }

        if (latestBgTimestamp && latestBgTimestamp > bgAssetVersionRef.current) {
          bgAssetVersionRef.current = latestBgTimestamp;
          clearBakedBackgroundCacheEntry(`preset::${backgroundPresetRef.current}`);
          setBgAssetVersion(latestBgTimestamp);
        }

        if (touchedAudioFolder) {
          void refreshApiStatusRef.current?.();
        }

        if (opts?.setAsBackgroundIfMedia && lastUploadedMedia) {
          selectMediaAsBackground(lastUploadedMedia);
        }

        if (uploadedCount > 0) {
          setMediaLibraryNotice(
            uploadedCount === 1
              ? `Dosya kaydedildi: ${lastRepoPath}`
              : `${uploadedCount} dosya hedef klasöre (${requestedFolder || "public"}) kaydedildi.`
          );
        }
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Dosya hedef klasöre aktarılamadı.";
        setCustomBackgroundError(msg);
      } finally {
        setIsUploadingMedia(false);
      }
    },
    [drawFrameAt, selectMediaAsBackground]
  );

  const uploadCustomBackground = useCallback(
    (file: File) => {
      const mime = (file.type || "").toLowerCase();
      const isImg =
        mime.startsWith("image/") ||
        /\.(jpe?g|png|webp|gif|bmp|avif|svg)$/i.test(file.name);
      const isVid =
        mime.startsWith("video/") ||
        /\.(mp4|webm|mov|m4v|ogv)$/i.test(file.name);

      if (!isImg && !isVid) {
        setCustomBackgroundError(
          "Yalnızca görsel (JPG, PNG, WebP) veya video (MP4, WebM) dosyası yükleyebilirsiniz."
        );
        return;
      }

      setCustomBackgroundError(null);
      if (customBgUrlRef.current && customBgUrlRef.current.startsWith("blob:")) {
        clearBakedBackgroundCacheEntry(`custom::${customBgUrlRef.current}`);
        URL.revokeObjectURL(customBgUrlRef.current);
      }

      const objectUrl = URL.createObjectURL(file);
      const tempInfo: CustomBackgroundInfo = {
        name: file.name,
        kind: isVid ? "video" : "image",
        url: objectUrl,
      };
      customBgUrlRef.current = objectUrl;
      customBgInfoRef.current = tempInfo;
      setCustomBackgroundInfo(tempInfo);
      backgroundPresetRef.current = "custom";
      setBackgroundPresetState("custom");

      void uploadMediaFiles([file], { setAsBackgroundIfMedia: true });
    },
    [uploadMediaFiles]
  );

  const deleteMediaAsset = useCallback(
    async (category: MediaCategory, filename: string) => {
      try {
        const res = await fetch("/api/media/file", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ category, filename }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          library?: MediaLibraryState;
          error?: string;
        } | null;
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || "Dosya silinemedi.");
        }
        if (data.library) {
          setMediaLibrary(data.library);
          if (category === "photos") {
            reloadBackgroundNunLogo(
              () => {
                if (!isPlayingRef.current) {
                  drawFrameAt(currentTimeRef.current);
                }
              },
              data.library.resolvedLogo?.url
            );
          }
        }
        const curBg = customBgInfoRef.current;
        if (
          curBg &&
          curBg.name === filename &&
          ((category === "photos" && curBg.kind === "image") ||
            (category === "videos" && curBg.kind === "video"))
        ) {
          customBgUrlRef.current = null;
          customBgInfoRef.current = null;
          setCustomBackgroundInfo(null);
          const fallback = lastNonCustomBgPresetRef.current || DEFAULT_BACKGROUND_PRESET;
          backgroundPresetRef.current = fallback;
          setBackgroundPresetState(fallback);
          persistCurrentStudioSettings();
        }
      } catch (err) {
        setCustomBackgroundError(
          err instanceof Error ? err.message : "Dosya silinemedi."
        );
      }
    },
    [drawFrameAt, persistCurrentStudioSettings]
  );

  const clearCustomBackground = useCallback(
    (fallbackPreset?: Exclude<BackgroundPresetId, "custom">) => {
      setCustomBackgroundError(null);
      if (customBgUrlRef.current && customBgUrlRef.current.startsWith("blob:")) {
        clearBakedBackgroundCacheEntry(`custom::${customBgUrlRef.current}`);
        URL.revokeObjectURL(customBgUrlRef.current);
      }
      customBgUrlRef.current = null;
      customBgInfoRef.current = null;
      setCustomBackgroundInfo(null);
      const targetPreset =
        fallbackPreset ??
        lastNonCustomBgPresetRef.current ??
        DEFAULT_BACKGROUND_PRESET;
      lastNonCustomBgPresetRef.current = targetPreset;
      backgroundPresetRef.current = targetPreset;
      setBackgroundPresetState(targetPreset);
      persistCurrentStudioSettings();
    },
    [persistCurrentStudioSettings]
  );

  const setDraftVoiceMode = useCallback(
    (next: boolean) => {
      if (next === draftVoiceModeRef.current) return;
      pausePlayback();
      voicingAbortRef.current?.abort();
      voicingAbortRef.current = null;
      voiceEpochRef.current += 1;
      draftVoiceModeRef.current = next;
      draftDurationsRef.current = {};
      setDraftDurationsState({});
      setDraftVoiceModeState(next);
      setVoicingStatus((prev) => ({
        ...prev,
        isGenerating: false,
        activeSceneId: null,
        error: null,
      }));
      currentTimeRef.current = 0;
      setCurrentTime(0);
      persistCurrentStudioSettings();
    },
    [pausePlayback, persistCurrentStudioSettings]
  );

  const setVoice = useCallback(
    (nextVoice: NarratorVoiceOption["id"] | "") => {
      const trimmed = nextVoice.trim();
      const normalizedVoice = trimmed || ENV_VOICE_ID_TOKEN;
      if (normalizedVoice === activeVoiceRef.current) return;
      activeVoiceRef.current = normalizedVoice;
      setVoicingStatus((prev) => ({
        ...prev,
        error: null,
      }));
      setVoiceState(normalizedVoice);
      persistCurrentStudioSettings();
    },
    [persistCurrentStudioSettings]
  );

  const setTtsModel = useCallback(
    (nextModel: TtsModelId | "") => {
      if (nextModel === activeTtsModelRef.current) return;
      activeTtsModelRef.current = nextModel;
      pinnedModelByVoiceRef.current = {};
      setVoicingStatus((prev) => ({
        ...prev,
        error: null,
      }));
      setTtsModelState(nextModel);
      persistCurrentStudioSettings();
    },
    [persistCurrentStudioSettings]
  );

  const cancelVoicing = useCallback(() => {
    voicingAbortRef.current?.abort();
    voicingAbortRef.current = null;
    voiceEpochRef.current += 1;
    setVoicingStatus((prev) => ({
      ...prev,
      isGenerating: false,
      activeSceneId: null,
      activeSegmentKey: null,
      error: null,
    }));
  }, []);

  const togglePlay = useCallback(() => {
    if (isExportingRef.current || isConvertingMp4Ref.current) return;
    if (isPlayingRef.current) {
      pausePlayback();
      return;
    }
    unlockAudioContext("playback");
    const { liveTotal } = getLiveTimeline();
    const startFrom =
      currentTimeRef.current >= liveTotal - 0.15 ? 0 : currentTimeRef.current;
    if (draftVoiceModeRef.current) {
      startPlaybackFrom(startFrom, false);
      return;
    }
    const { entry } = findSceneAtTimeLive(startFrom);
    const targetScene = entry.scene;
    const ctx = ensureAudioContext();
    const alreadyLoaded = Boolean(
      targetScene.audioCleared || audioAssetsRef.current[targetScene.id]
    );
    if (alreadyLoaded && ctx.state === "running") {
      startPlaybackFrom(startFrom, false);
      return;
    }
    const epoch = playEpochRef.current + 1;
    playEpochRef.current = epoch;
    void (async () => {
      await Promise.all([
        awaitAudioContextReady(ctx, 120),
        alreadyLoaded
          ? Promise.resolve(null)
          : ensureSceneAudioLoadedRef.current?.(targetScene.id),
      ]);
      if (
        playEpochRef.current !== epoch ||
        isPlayingRef.current ||
        isExportingRef.current ||
        isConvertingMp4Ref.current
      ) {
        return;
      }
      const { liveTotal: freshTotal } = getLiveTimeline();
      const resumeAt = Math.max(0, Math.min(startFrom, freshTotal));
      startPlaybackFrom(resumeAt, false);
    })();
  }, [
    unlockAudioContext,
    awaitAudioContextReady,
    ensureAudioContext,
    pausePlayback,
    getLiveTimeline,
    findSceneAtTimeLive,
    startPlaybackFrom,
  ]);

  const playFromStart = useCallback(() => {
    if (isExportingRef.current || isConvertingMp4Ref.current) return;
    pausePlayback();
    unlockAudioContext("playback");
    currentTimeRef.current = 0;
    lastSelfDrawnTimeRef.current = 0;
    setCurrentTime(0);
    drawFrameAt(0);
    if (draftVoiceModeRef.current) {
      startPlaybackFrom(0, false);
      return;
    }
    const firstScene = scenesRef.current[0];
    const ctx = ensureAudioContext();
    const alreadyLoaded = Boolean(
      !firstScene ||
        firstScene.audioCleared ||
        audioAssetsRef.current[firstScene.id]
    );
    if (alreadyLoaded && ctx.state === "running") {
      startPlaybackFrom(0, false);
      return;
    }
    const epoch = playEpochRef.current + 1;
    playEpochRef.current = epoch;
    void (async () => {
      await Promise.all([
        awaitAudioContextReady(ctx, 120),
        alreadyLoaded
          ? Promise.resolve(null)
          : ensureSceneAudioLoadedRef.current?.(firstScene.id),
      ]);
      if (
        playEpochRef.current !== epoch ||
        isPlayingRef.current ||
        isExportingRef.current ||
        isConvertingMp4Ref.current
      ) {
        return;
      }
      startPlaybackFrom(0, false);
    })();
  }, [
    unlockAudioContext,
    awaitAudioContextReady,
    ensureAudioContext,
    pausePlayback,
    drawFrameAt,
    startPlaybackFrom,
  ]);

  const beginScrub = useCallback(() => {
    if (isExportingRef.current || isConvertingMp4Ref.current) return;
    unlockAudioContext("playback");
    if (isScrubbingRef.current) return;
    setSelectedSegmentAnchor(null);
    isScrubbingRef.current = true;
    wasPlayingBeforeScrubRef.current = isPlayingRef.current;
    if (isPlayingRef.current) {
      pausePlayback();
    }
  }, [unlockAudioContext, pausePlayback, setSelectedSegmentAnchor]);

  const scrubTo = useCallback(
    (targetSec: number) => {
      if (isExportingRef.current || isConvertingMp4Ref.current) return;
      const { liveTotal } = getLiveTimeline();
      const clamped = Math.max(
        0,
        Math.min(Number.isFinite(targetSec) ? targetSec : 0, liveTotal)
      );
      setSelectedSegmentAnchor(null);
      currentTimeRef.current = clamped;
      lastSelfDrawnTimeRef.current = clamped;
      setCurrentTime(clamped);
      syncBackgroundVideoPlayback(false, clamped);
      if (scrubRafRef.current === null) {
        scrubRafRef.current = requestAnimationFrame(() => {
          scrubRafRef.current = null;
          drawFrameAt(currentTimeRef.current);
        });
      }
    },
    [
      getLiveTimeline,
      syncBackgroundVideoPlayback,
      drawFrameAt,
      setSelectedSegmentAnchor,
    ]
  );

  const endScrub = useCallback(
    (finalSec?: number) => {
      if (!isScrubbingRef.current) return;
      isScrubbingRef.current = false;
      if (scrubRafRef.current !== null) {
        cancelAnimationFrame(scrubRafRef.current);
        scrubRafRef.current = null;
      }
      const { liveTotal } = getLiveTimeline();
      const rawTarget =
        typeof finalSec === "number" && Number.isFinite(finalSec)
          ? finalSec
          : currentTimeRef.current;
      const clamped = Math.max(0, Math.min(rawTarget, liveTotal));
      setSelectedSegmentAnchor(null);
      currentTimeRef.current = clamped;
      lastSelfDrawnTimeRef.current = clamped;
      setCurrentTime(clamped);
      drawFrameAt(clamped);
      const shouldResume = wasPlayingBeforeScrubRef.current;
      wasPlayingBeforeScrubRef.current = false;
      if (
        shouldResume &&
        !isExportingRef.current &&
        !isConvertingMp4Ref.current
      ) {
        unlockAudioContext("playback");
        const ctx = ensureAudioContext();
        if (draftVoiceModeRef.current || ctx.state === "running") {
          startPlaybackFrom(clamped, false);
        } else {
          const epoch = playEpochRef.current + 1;
          playEpochRef.current = epoch;
          void awaitAudioContextReady(ctx, 100).then(() => {
            if (
              playEpochRef.current !== epoch ||
              isPlayingRef.current ||
              isExportingRef.current ||
              isConvertingMp4Ref.current
            ) {
              return;
            }
            startPlaybackFrom(clamped, false);
          });
        }
      } else {
        syncBackgroundVideoPlayback(false, clamped);
      }
    },
    [
      getLiveTimeline,
      drawFrameAt,
      unlockAudioContext,
      ensureAudioContext,
      awaitAudioContextReady,
      startPlaybackFrom,
      syncBackgroundVideoPlayback,
      setSelectedSegmentAnchor,
    ]
  );

  const seekTo = useCallback(
    (targetSec: number) => {
      if (isExportingRef.current || isConvertingMp4Ref.current) return;
      if (isScrubbingRef.current) {
        scrubTo(targetSec);
        return;
      }
      const { live, liveTotal } = getLiveTimeline();
      const clamped = Math.max(
        0,
        Math.min(Number.isFinite(targetSec) ? targetSec : 0, liveTotal)
      );
      if (clamped <= 0.001 && live.length > 0) {
        setSelectedSegmentAnchor({
          sceneId: live[0].scene.id,
          segmentIndex: 0,
          startSec: 0,
        });
      } else {
        setSelectedSegmentAnchor(null);
      }
      currentTimeRef.current = clamped;
      lastSelfDrawnTimeRef.current = clamped;
      setCurrentTime(clamped);
      syncBackgroundVideoPlayback(isPlayingRef.current, clamped);
      drawFrameAt(clamped);
      if (isPlayingRef.current) {
        startPlaybackFrom(clamped, false);
      }
    },
    [
      scrubTo,
      getLiveTimeline,
      syncBackgroundVideoPlayback,
      drawFrameAt,
      startPlaybackFrom,
      setSelectedSegmentAnchor,
    ]
  );

  const jumpToScene = useCallback(
    (sceneId: string, autoPlay = true) => {
      if (isExportingRef.current || isConvertingMp4Ref.current) return;
      pausePlayback();
      if (autoPlay) unlockAudioContext("playback");
      const { live } = getLiveTimeline();
      const idx = live.findIndex((t) => t.scene.id === sceneId);
      if (idx < 0) return;
      const entry = live[idx];
      setSelectedSegmentAnchor({
        sceneId: entry.scene.id,
        segmentIndex: 0,
        startSec: entry.startSec,
      });
      currentTimeRef.current = entry.startSec;
      lastSelfDrawnTimeRef.current = entry.startSec;
      setCurrentTime(entry.startSec);
      syncBackgroundVideoPlayback(autoPlay, entry.startSec);
      drawFrameAt(entry.startSec);
      if (!autoPlay) return;

      if (draftVoiceModeRef.current) {
        startDraftPlaybackFromScene(idx, 0);
        return;
      }

      const ctx = ensureAudioContext();
      const targetScene = scenesRef.current.find((s) => s.id === sceneId);
      const alreadyLoaded = Boolean(
        targetScene?.audioCleared || audioAssetsRef.current[sceneId]
      );
      if (alreadyLoaded && ctx.state === "running") {
        startPlaybackFrom(entry.startSec, false);
        return;
      }

      const epoch = playEpochRef.current + 1;
      playEpochRef.current = epoch;
      void (async () => {
        await Promise.all([
          awaitAudioContextReady(ctx, 120),
          alreadyLoaded
            ? Promise.resolve(audioAssetsRef.current[sceneId] ?? null)
            : ensureSceneAudioLoadedRef.current?.(sceneId),
        ]);
        if (playEpochRef.current !== epoch || isExportingRef.current) return;
        const { live: freshLive } = getLiveTimeline();
        const freshIdx = freshLive.findIndex((t) => t.scene.id === sceneId);
        const startAt = freshIdx >= 0 ? freshLive[freshIdx].startSec : entry.startSec;
        currentTimeRef.current = startAt;
        lastSelfDrawnTimeRef.current = startAt;
        setCurrentTime(startAt);
        drawFrameAt(startAt);
        startPlaybackFrom(startAt, false);
      })();
    },
    [
      pausePlayback,
      unlockAudioContext,
      awaitAudioContextReady,
      ensureAudioContext,
      getLiveTimeline,
      syncBackgroundVideoPlayback,
      drawFrameAt,
      startDraftPlaybackFromScene,
      startPlaybackFrom,
    ]
  );

  const getFlatSegmentTimeline = useCallback(() => {
    const { live } = getLiveTimeline();
    const flat: {
      scene: VideoScene;
      sceneIndex: number;
      segmentIndex: number;
      startSec: number;
      endSec: number;
    }[] = [];

    live.forEach((entry, sIdx) => {
      const segs = entry.scene.segments;
      if (!segs || segs.length === 0) {
        flat.push({
          scene: entry.scene,
          sceneIndex: sIdx,
          segmentIndex: 0,
          startSec: entry.startSec,
          endSec: entry.endSec,
        });
        return;
      }
      const spans =
        getSceneSegmentTimings(
          entry.scene,
          audioAssetsRef.current[entry.scene.id],
          ttsSpeedRef.current,
          timingOffsetsRef.current.segmentSpansByScene[entry.scene.id]
        ) || [];
      for (let i = 0; i < segs.length; i++) {
        const sp = spans[i];
        const localStart = sp
          ? typeof sp.startSec === "number"
            ? sp.startSec
            : sp.startProgress * entry.durationSec
          : (i / segs.length) * entry.durationSec;
        const localEnd = sp
          ? typeof sp.endSec === "number"
            ? sp.endSec
            : sp.endProgress * entry.durationSec
          : ((i + 1) / segs.length) * entry.durationSec;
        flat.push({
          scene: entry.scene,
          sceneIndex: sIdx,
          segmentIndex: i,
          startSec: entry.startSec + localStart,
          endSec: entry.startSec + localEnd,
        });
      }
    });

    return { live, flat };
  }, [getLiveTimeline]);

  const jumpToSegment = useCallback(
    (sceneId: string, segmentIndex: number, autoPlay = true) => {
      if (isExportingRef.current || isConvertingMp4Ref.current) return;
      pausePlayback();
      if (autoPlay) unlockAudioContext("playback");
      const { live, flat } = getFlatSegmentTimeline();
      const target =
        flat.find(
          (item) =>
            item.scene.id === sceneId && item.segmentIndex === segmentIndex
        ) || flat.find((item) => item.scene.id === sceneId);
      if (!target) return;

      const startSec = target.startSec;
      setSelectedSegmentAnchor({
        sceneId: target.scene.id,
        segmentIndex: target.segmentIndex,
        startSec,
      });
      currentTimeRef.current = startSec;
      lastSelfDrawnTimeRef.current = startSec;
      setCurrentTime(startSec);
      syncBackgroundVideoPlayback(autoPlay, startSec);
      drawFrameAt(startSec);
      if (!autoPlay) return;

      if (draftVoiceModeRef.current) {
        const sceneEntry = live[target.sceneIndex];
        const localOffset = Math.max(
          0,
          startSec - (sceneEntry ? sceneEntry.startSec : 0)
        );
        startDraftPlaybackFromScene(target.sceneIndex, localOffset);
        return;
      }

      const ctx = ensureAudioContext();
      const targetScene = scenesRef.current.find((s) => s.id === sceneId);
      const alreadyLoaded = Boolean(
        targetScene?.audioCleared || audioAssetsRef.current[sceneId]
      );
      if (alreadyLoaded && ctx.state === "running") {
        startPlaybackFrom(startSec, false);
        return;
      }

      const epoch = playEpochRef.current + 1;
      playEpochRef.current = epoch;
      void (async () => {
        await Promise.all([
          awaitAudioContextReady(ctx, 120),
          alreadyLoaded
            ? Promise.resolve(audioAssetsRef.current[sceneId] ?? null)
            : ensureSceneAudioLoadedRef.current?.(sceneId),
        ]);
        if (playEpochRef.current !== epoch || isExportingRef.current) return;
        const { flat: freshFlat } = getFlatSegmentTimeline();
        const freshTarget =
          freshFlat.find(
            (item) =>
              item.scene.id === sceneId && item.segmentIndex === segmentIndex
          ) || target;
        const freshStart = freshTarget.startSec;
        setSelectedSegmentAnchor({
          sceneId: freshTarget.scene.id,
          segmentIndex: freshTarget.segmentIndex,
          startSec: freshStart,
        });
        currentTimeRef.current = freshStart;
        lastSelfDrawnTimeRef.current = freshStart;
        setCurrentTime(freshStart);
        drawFrameAt(freshStart);
        startPlaybackFrom(freshStart, false);
      })();
    },
    [
      pausePlayback,
      unlockAudioContext,
      getFlatSegmentTimeline,
      syncBackgroundVideoPlayback,
      drawFrameAt,
      startDraftPlaybackFromScene,
      ensureAudioContext,
      awaitAudioContextReady,
      startPlaybackFrom,
      setSelectedSegmentAnchor,
    ]
  );

  const goToAdjacentScene = useCallback(
    (delta: -1 | 1) => {
      if (isExportingRef.current || isConvertingMp4Ref.current) return;
      const { live } = getLiveTimeline();
      if (live.length === 0) return;
      const { index } = findSceneAtTimeLive(currentTimeRef.current);
      const targetIdx = Math.max(0, Math.min(live.length - 1, index + delta));
      jumpToScene(live[targetIdx].scene.id, isPlayingRef.current);
    },
    [getLiveTimeline, findSceneAtTimeLive, jumpToScene]
  );

  const goToAdjacentSegment = useCallback(
    (delta: -1 | 1) => {
      if (isExportingRef.current || isConvertingMp4Ref.current) return;
      const { flat } = getFlatSegmentTimeline();
      if (flat.length === 0) return;
      const activeIdx = resolveActiveSegmentFlatIndex(
        flat.map((f) => ({
          sceneId: f.scene.id,
          segmentIndex: f.segmentIndex,
          startSec: f.startSec,
          endSec: f.endSec,
        })),
        currentTimeRef.current,
        selectedSegmentAnchorRef.current,
        isPlayingRef.current
      );
      const targetIdx = Math.max(0, Math.min(flat.length - 1, activeIdx + delta));
      const target = flat[targetIdx];
      jumpToSegment(target.scene.id, target.segmentIndex, isPlayingRef.current);
    },
    [getFlatSegmentTimeline, jumpToSegment]
  );

  const refreshApiStatus = useCallback(async (manual = false) => {
    setApiKeyStatus((prev) => ({
      ...prev,
      isCheckingApiKey: true,
    }));
    const minFeedbackDelay = manual
      ? new Promise((resolve) => setTimeout(resolve, 300))
      : Promise.resolve();
    try {
      const [res, audioStatusRes, videoStatusRes] = await Promise.all([
        fetch("/api/health", { cache: "no-store" }),
        fetch("/api/audio/status", { cache: "no-store" }).catch(() => null),
        fetch("/api/videos/status", { cache: "no-store" }).catch(() => null),
        minFeedbackDelay,
      ]);
      if (audioStatusRes && audioStatusRes.ok) {
        const audioData = (await audioStatusRes.json().catch(() => null)) as {
          ok?: boolean;
          files?: string[];
          voiceByFile?: Record<string, string>;
          speedByFile?: Record<string, number>;
        } | null;
        if (audioData?.ok && Array.isArray(audioData.files)) {
          serverAudioFilesRef.current = audioData.files;
          setServerAudioFiles(audioData.files);
        }
        if (audioData?.ok && audioData.voiceByFile && typeof audioData.voiceByFile === "object") {
          serverAudioVoiceByFileRef.current = audioData.voiceByFile;
          setServerAudioVoiceByFile(audioData.voiceByFile);
        }
        if (audioData?.ok && audioData.speedByFile && typeof audioData.speedByFile === "object") {
          serverAudioSpeedByFileRef.current = audioData.speedByFile;
        }
      }
      if (videoStatusRes && videoStatusRes.ok) {
        const videoData = (await videoStatusRes.json().catch(() => null)) as {
          ok?: boolean;
          files?: string[];
        } | null;
        if (videoData?.ok && Array.isArray(videoData.files)) {
          serverVideoFilesRef.current = videoData.files;
          setServerVideoFiles(videoData.files);
        }
      }
      if (!res.ok) {
        setApiKeyStatus((prev) => ({
          ...prev,
          checked: true,
          isCheckingApiKey: false,
        }));
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        hasApiKey?: boolean;
        keySource?: string | null;
        hasVoiceId?: boolean;
        voiceId?: string | null;
        defaultModel?: string;
        cacheFileCount?: number;
      };
      serverVoiceIdRef.current = data.voiceId ?? null;
      setApiKeyStatus((prev) => ({
        ...prev,
        checked: true,
        isCheckingApiKey: false,
        apiKeyConfigured: Boolean(data.hasApiKey),
        keySource: data.keySource ?? null,
        voiceIdConfigured: Boolean(data.hasVoiceId),
        serverVoiceId: data.voiceId ?? null,
        defaultModel: data.defaultModel || prev.defaultModel,
        cacheFileCount:
          typeof data.cacheFileCount === "number"
            ? data.cacheFileCount
            : prev.cacheFileCount,
      }));
    } catch {
      await minFeedbackDelay;
      setApiKeyStatus((prev) => ({
        ...prev,
        checked: true,
        isCheckingApiKey: false,
      }));
    }
  }, []);

  refreshApiStatusRef.current = refreshApiStatus;

  useEffect(() => {
    void refreshApiStatus();
  }, [refreshApiStatus]);

  const generateVoiceForScene = useCallback(
    async (
      scene: VideoScene,
      voiceId: NarratorVoiceOption["id"],
      options: {
        cacheOnly?: boolean;
        bypassCache?: boolean;
        bypassSegmentIndex?: number;
        preferredModel?: string;
        signal?: AbortSignal;
        forceElevenLabs?: boolean;
      } = {}
    ): Promise<{ asset: SceneAudioAsset; fromCache: boolean } | null> => {
      if (draftVoiceModeRef.current && !options.forceElevenLabs) return null;

      const {
        cacheOnly = false,
        bypassCache = false,
        bypassSegmentIndex,
        preferredModel,
        signal,
      } = options;
      if (cacheOnly && scene.audioCleared) return null;
      const targetModelForRun =
        preferredModel || activeTtsModelRef.current || DEFAULT_TTS_MODEL;
      const effectiveVoiceForSig = voiceId || DEFAULT_VOICE_ID;
      const hasUsableCredentialsOrSelection = Boolean(voiceId && (preferredModel || activeTtsModelRef.current));

      const sig = buildAudioSignature(scene, effectiveVoiceForSig, targetModelForRun);
      const segTotal =
        scene.segments && scene.segments.length > 0 ? scene.segments.length : 1;

      const ctx = ensureAudioContext();
      let chosenModel = targetModelForRun;

      const validSegmentsForLocalProbe =
        scene.segments && scene.segments.length > 0
          ? scene.segments
              .map((seg, origSegIndex) => ({
                origSegIndex,
                audioCleared: Boolean(seg.audioCleared),
                cleanSegText: parseNarrationWithBullets(seg.text).spokenText,
              }))
              .filter(
                (item) =>
                  Boolean(item.cleanSegText) && !(cacheOnly && item.audioCleared)
              )
          : [
              {
                origSegIndex: 0,
                audioCleared: Boolean(scene.audioCleared),
                cleanSegText:
                  parseNarrationWithBullets(scene.narration).spokenText ||
                  scene.narration.trim(),
              },
            ];

      const localMp3BySegIndex = new Map<
        number,
        {
          filename: string;
          wavBytes: Uint8Array;
          mp3Bytes: Uint8Array;
          decodedBuffer: AudioBuffer;
          gainMultiplier: number;
          words: ServerWordTiming[];
        }
      >();

      await Promise.all(
        validSegmentsForLocalProbe.map(async (item) => {
          if (
            item.audioCleared ||
            bypassCache ||
            bypassSegmentIndex === item.origSegIndex
          ) {
            return;
          }
          const descriptiveFilename = buildDescriptiveAudioFilename(
            scene.index,
            item.origSegIndex,
            item.cleanSegText
          );
          const legacyFilename = getSegmentAudioFilename(
            scene.index,
            item.origSegIndex
          );
          const serverSlotMatches = sortPreferredSlotFilenames(
            serverAudioFilesRef.current.filter((name) => {
              const slot = parseAudioSlotFromFilename(name);
              return (
                slot !== null &&
                slot.sceneIndex === scene.index &&
                slot.segmentIndexZeroBased === item.origSegIndex
              );
            }),
            descriptiveFilename
          );
          const loadedLocal = await tryLoadLocalSegmentMp3(
            [...serverSlotMatches, descriptiveFilename, legacyFilename],
            item.cleanSegText,
            ctx,
            computeClipGainMultiplier,
            signal
          );
          if (loadedLocal) {
            localMp3BySegIndex.set(item.origSegIndex, loadedLocal);
          }
        })
      );

      const hasAnyLocalMp3 = localMp3BySegIndex.size > 0;
      const allSegmentsHaveLocalMp3 =
        validSegmentsForLocalProbe.length > 0 &&
        localMp3BySegIndex.size === validSegmentsForLocalProbe.length;

      if (!hasAnyLocalMp3 && !bypassCache && typeof bypassSegmentIndex !== "number") {
        const cachedAsset = assetsBySignatureRef.current[sig];
        if (
          cachedAsset &&
          (!preferredModel || cachedAsset.modelUsed === preferredModel)
        ) {
          const cachedSource: SceneVoiceSource =
            cachedAsset.sourceKind || "cache-idb";
          setSceneVoiceDiagnostics((prev) => ({
            ...prev,
            [scene.id]: {
              source: cachedSource,
              modelUsed: cachedAsset.modelUsed,
              voiceUsed: cachedAsset.voiceUsed || effectiveVoiceForSig,
              totalSegments: segTotal,
              apiSegments: 0,
              cachedSegments: segTotal,
              durationSec: cachedAsset.durationSec,
              updatedAt:
                cachedAsset.voicedAt ??
                prev[scene.id]?.updatedAt ??
                Date.now(),
            },
          }));
          if (!cacheOnly) {
            lastGeneratedMetaRef.current[scene.id] = {
              signature: sig,
              voiceId: cachedAsset.voiceUsed || effectiveVoiceForSig,
              modelUsed: cachedAsset.modelUsed,
              speedUsed: cachedAsset.speedUsed,
            };
            pendingRowRevoiceScenesRef.current.delete(scene.id);
            persistCurrentStudioSettings();
          }
          return {
            asset: { ...cachedAsset, fromCache: true },
            fromCache: true,
          };
        }

        const idbRecord = await readSceneAudioFromIdb(sig);
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (
          idbRecord &&
          idbRecord.rawWav?.byteLength > 44 &&
          (!preferredModel || idbRecord.modelUsed === preferredModel)
        ) {
          try {
            const rawWav = new Uint8Array(idbRecord.rawWav);
            if (isPcm16WavSilent(rawWav)) {
              throw new Error("Silent cached scene WAV in IDB");
            }
            const decoded = await ctx.decodeAudioData(rawWav.slice().buffer);
            if (isAudioBufferSilent(decoded)) {
              throw new Error("Silent decoded scene buffer in IDB");
            }
            const restoredRawDur = idbRecord.rawDurationSec || decoded.duration;
            const syncedSegmentSpans =
              idbRecord.segmentSpans &&
              scene.segments &&
              idbRecord.segmentSpans.length === scene.segments.length
                ? idbRecord.segmentSpans.map((sp, idx) => ({
                    ...sp,
                    startSec: sp.startSec ?? sp.startProgress * restoredRawDur,
                    endSec: sp.endSec ?? sp.endProgress * restoredRawDur,
                    text: sp.text ?? scene.segments![idx].text,
                    visualPhase: scene.segments![idx].visualPhase ?? sp.visualPhase,
                  }))
                : idbRecord.segmentSpans;
            const restoredSegmentAudios: SceneSegmentAudioData[] | undefined =
              Array.isArray(idbRecord.segmentAudios) && idbRecord.segmentAudios.length > 0
                ? idbRecord.segmentAudios.map((sa) => {
                    const saWav = new Uint8Array(sa.wavBytes);
                    const saIsPlaceholder =
                      Boolean(sa.isPlaceholder) ||
                      (saWav.byteLength > 44 && isPcm16WavSilent(saWav));
                    return {
                      filename: sa.filename,
                      wavBytes: saIsPlaceholder ? new Uint8Array(0) : saWav,
                      mp3Bytes:
                        !saIsPlaceholder && sa.mp3Bytes
                          ? new Uint8Array(sa.mp3Bytes)
                          : undefined,
                      source: sa.source ?? "cache-idb",
                      ...(saIsPlaceholder ? { isPlaceholder: true } : {}),
                    };
                  })
                : undefined;
            const hasIncompleteSegments =
              Boolean(scene.segments && scene.segments.length > 0) &&
              (syncedSegmentSpans?.some((sp) => !sp.segmentSource) ||
                restoredSegmentAudios?.some((sa) => sa.isPlaceholder));
            if (hasIncompleteSegments) {
              throw new Error("Incomplete or placeholder segment audio in IDB");
            }
            const resolvedVoiceUsed = idbRecord.voiceUsed || effectiveVoiceForSig;
            const resolvedVoicedAt = idbRecord.savedAt || Date.now();
            const loadedAsset: SceneAudioAsset = {
              rawWav,
              audioBuffer: decoded,
              rawDurationSec: idbRecord.rawDurationSec || decoded.duration,
              playbackRate: idbRecord.playbackRate || 1,
              gainMultiplier: idbRecord.gainMultiplier || 1,
              durationSec:
                idbRecord.durationSec ||
                decoded.duration / (idbRecord.playbackRate || 1),
              modelUsed: idbRecord.modelUsed || targetModelForRun,
              voiceUsed: resolvedVoiceUsed,
              speedUsed: idbRecord.speedUsed,
              voicedAt: resolvedVoicedAt,
              fromCache: true,
              sourceKind: "cache-idb",
              segmentSpans: syncedSegmentSpans,
              segmentAudios: restoredSegmentAudios,
              alignmentWords: idbRecord.alignmentWords,
            };
            assetsBySignatureRef.current[sig] = loadedAsset;
            pinnedModelByVoiceRef.current[effectiveVoiceForSig] = loadedAsset.modelUsed;
            setSceneVoiceDiagnostics((prev) => ({
              ...prev,
              [scene.id]: {
                source: "cache-idb",
                modelUsed: loadedAsset.modelUsed,
                voiceUsed: resolvedVoiceUsed,
                totalSegments: segTotal,
                apiSegments: 0,
                cachedSegments: segTotal,
                durationSec: loadedAsset.durationSec,
                updatedAt: resolvedVoicedAt,
              },
            }));
            if (!cacheOnly) {
              lastGeneratedMetaRef.current[scene.id] = {
                signature: sig,
                voiceId: resolvedVoiceUsed,
                modelUsed: loadedAsset.modelUsed,
                speedUsed: loadedAsset.speedUsed,
              };
              pendingRowRevoiceScenesRef.current.delete(scene.id);
              persistCurrentStudioSettings();
            }
            return { asset: loadedAsset, fromCache: true };
          } catch {
            // Ignore corrupted IDB entry and fall through to segment IDB / API
          }
        }
      }

      if (!allSegmentsHaveLocalMp3 && !hasUsableCredentialsOrSelection && !cacheOnly) {
        throw new Error(
          "Seslendirme öncesinde lütfen bir TTS modeli ve ses seçin."
        );
      }

      const fetchTtsChunk = async (
        chunkText: string,
        chunkVoice: NarratorVoiceOption["id"],
        _defaultStyle: string,
        modelToUse: string,
        chunkBypassCache = bypassCache,
        chunkSpeed = DEFAULT_TTS_SPEED,
        segmentIndex = 0,
        internalPause?: NarrationSegment["internalPauseAfterPhrase"]
      ): Promise<{
        filename: string;
        wavBytes: Uint8Array;
        mp3Bytes?: Uint8Array;
        decodedBuffer: AudioBuffer;
        gainMultiplier: number;
        cached: boolean;
        source: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
        modelUsed?: string;
        voiceId?: string;
        speed?: number;
        alignment?: CharacterAlignment | null;
        normalizedAlignment?: CharacterAlignment | null;
        words?: ServerWordTiming[];
      } | null> => {
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const filename = buildDescriptiveAudioFilename(
          scene.index,
          segmentIndex,
          chunkText
        );

        if (!chunkBypassCache) {
          const localHit = localMp3BySegIndex.get(segmentIndex);
          if (localHit) {
            const segOverrideVoice =
              scene.segments?.[segmentIndex]?.voiceIdOverride?.trim() ||
              scene.voiceIdOverride?.trim();
            const metaVoice = lastGeneratedMetaRef.current[scene.id]?.voiceId;
            const resolvedLocalVoice =
              (segOverrideVoice && segOverrideVoice !== ENV_VOICE_ID_TOKEN
                ? segOverrideVoice
                : undefined) ||
              serverAudioVoiceByFileRef.current[localHit.filename] ||
              (metaVoice && metaVoice !== "public/audio" && metaVoice !== ENV_VOICE_ID_TOKEN
                ? metaVoice
                : undefined) ||
              (chunkVoice && chunkVoice !== ENV_VOICE_ID_TOKEN
                ? chunkVoice
                : undefined) ||
              serverVoiceIdRef.current ||
              "";
            return {
              filename: localHit.filename,
              wavBytes: localHit.wavBytes,
              mp3Bytes: localHit.mp3Bytes,
              decodedBuffer: localHit.decodedBuffer,
              gainMultiplier: localHit.gainMultiplier,
              cached: true,
              source: "local-mp3",
              modelUsed: "local-mp3",
              voiceId: resolvedLocalVoice,
              speed:
                serverAudioSpeedByFileRef.current[localHit.filename] ??
                DEFAULT_TTS_SPEED,
              words: localHit.words,
            };
          }
        }

        const splitPause = splitInternalPauseSegment(chunkText, internalPause);
        if (splitPause) {
          const r1 = await fetchTtsChunk(
            splitPause.part1,
            chunkVoice,
            _defaultStyle,
            modelToUse,
            chunkBypassCache,
            chunkSpeed,
            segmentIndex
          );
          if (!r1) return null;
          const r2 = await fetchTtsChunk(
            splitPause.part2,
            chunkVoice,
            _defaultStyle,
            modelToUse,
            chunkBypassCache,
            chunkSpeed,
            segmentIndex
          );
          if (!r2) return null;
          const subStitched = stitchSegmentedWavs(
            [
              {
                wavBytes: r1.wavBytes,
                gainMultiplier: r1.gainMultiplier,
                pauseAfterSec: splitPause.pauseSec,
              },
              {
                wavBytes: r2.wavBytes,
                gainMultiplier: r2.gainMultiplier,
                pauseAfterSec: 0,
              },
            ],
            splitPause.pauseSec,
            0
          );
          const decodedMerged = await ctx.decodeAudioData(
            subStitched.mergedWav.slice().buffer
          );
          const shiftSubWords = (
            ws: ServerWordTiming[] | undefined,
            sp: StitchedWavSpan
          ): ServerWordTiming[] =>
            (ws || []).map((w) => ({
              ...w,
              startSec: Math.max(
                sp.startSec,
                sp.startSec + (w.startSec - sp.trimStartSec)
              ),
              endSec: Math.min(
                sp.endSec,
                Math.max(
                  sp.startSec + 0.02,
                  sp.startSec + (w.endSec - sp.trimStartSec)
                )
              ),
            }));
          return {
            filename,
            wavBytes: subStitched.mergedWav,
            decodedBuffer: decodedMerged,
            gainMultiplier: 1,
            cached: r1.cached && r2.cached,
            source: !r1.cached || !r2.cached ? "api-fresh" : r1.source,
            modelUsed: r1.modelUsed || modelToUse,
            voiceId: r1.voiceId || chunkVoice,
            speed: r1.speed ?? normalizeTtsSpeed(chunkSpeed),
            words: [
              ...shiftSubWords(r1.words, subStitched.spans[0]),
              ...shiftSubWords(r2.words, subStitched.spans[1]),
            ],
          };
        }

        const isArabicChunk = isPureArabicText(chunkText);
        const ttsTextPayload = isArabicChunk
          ? chunkText
          : normalizeNumbersForTts(chunkText);
        const normalizedSpeed = normalizeTtsSpeed(chunkSpeed);
        const effectiveChunkVoice =
          chunkVoice === ENV_VOICE_ID_TOKEN && serverVoiceIdRef.current
            ? serverVoiceIdRef.current
            : chunkVoice;
        const segIdbKey = buildSegmentIdbKey(
          modelToUse,
          effectiveChunkVoice || chunkVoice,
          normalizedSpeed,
          ttsTextPayload
        );

        if (!chunkBypassCache) {
          const segIdbHit = await readSegmentAudioFromIdb(segIdbKey);
          if (signal?.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          if (segIdbHit && segIdbHit.rawWav?.byteLength > 44) {
            try {
              const wavBytes = new Uint8Array(segIdbHit.rawWav);
              if (!isPcm16WavSilent(wavBytes)) {
                const decodedChunk = await ctx.decodeAudioData(wavBytes.slice().buffer);
                if (!isAudioBufferSilent(decodedChunk)) {
                  const gainMultiplier = computeClipGainMultiplier(decodedChunk);
                  return {
                    filename,
                    wavBytes,
                    decodedBuffer: decodedChunk,
                    gainMultiplier,
                    cached: true,
                    source: "cache-idb",
                    modelUsed: segIdbHit.modelUsed || modelToUse,
                    voiceId: segIdbHit.voiceUsed || effectiveChunkVoice,
                    speed: segIdbHit.speedUsed ?? normalizedSpeed,
                    words: Array.isArray(segIdbHit.words) ? segIdbHit.words : [],
                  };
                }
              }
            } catch {
              // Ignore corrupted segment IDB record and fall through
            }
          }
        }

        if (!hasUsableCredentialsOrSelection && cacheOnly) {
          return null;
        }

        const response = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({
            text: ttsTextPayload,
            voiceId: chunkVoice,
            preferredModel: modelToUse,
            speed: normalizedSpeed,
            cacheOnly,
            bypassCache: chunkBypassCache,
          }),
        });

        const payload = (await response.json()) as {
          audioBase64?: string;
          modelUsed?: string;
          voiceId?: string;
          speed?: number;
          alignment?: CharacterAlignment | null;
          normalizedAlignment?: CharacterAlignment | null;
          words?: ServerWordTiming[];
          cached?: boolean;
          error?: string;
          errorCode?: "QUOTA_EXCEEDED" | "AUTH_ERROR" | "TTS_ERROR";
        };

        if (cacheOnly && (!response.ok || !payload.audioBase64)) {
          return null;
        }

        if (!response.ok || !payload.audioBase64) {
          const errCode =
            payload.errorCode ||
            (response.status === 429
              ? "QUOTA_EXCEEDED"
              : response.status === 401 || response.status === 403
                ? "AUTH_ERROR"
                : "TTS_ERROR");
          const rawErrMsg =
            payload.error || "ElevenLabs seslendirme servisi yanıt vermedi.";
          const chunkSnippet = ttsTextPayload
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 60);
          const errMsg = rawErrMsg.includes("metin:")
            ? rawErrMsg
            : `${rawErrMsg} (metin: "${chunkSnippet}${ttsTextPayload.trim().length > 60 ? "..." : ""}")`;
          setApiKeyStatus((prev) => ({
            ...prev,
            checked: true,
            lastCallResult:
              errCode === "QUOTA_EXCEEDED"
                ? "quota-exceeded"
                : errCode === "AUTH_ERROR"
                  ? "auth-error"
                  : "error",
            lastUpdatedAt: Date.now(),
            lastErrorMessage: errMsg,
          }));
          throw Object.assign(new Error(errMsg), { errorCode: errCode });
        }

        const wavBytes = base64ToUint8Array(payload.audioBase64);
        const decodedChunk = await ctx.decodeAudioData(wavBytes.slice().buffer);
        const gainMultiplier = computeClipGainMultiplier(decodedChunk);
        const resolvedSegWords = Array.isArray(payload.words) ? payload.words : [];
        const resolvedSegModel = payload.modelUsed || modelToUse;
        const resolvedSegVoice = payload.voiceId || effectiveChunkVoice || chunkVoice;
        const resolvedSegSpeed = payload.speed ?? normalizedSpeed;

        void writeSegmentAudioToIdb({
          key: buildSegmentIdbKey(
            resolvedSegModel,
            resolvedSegVoice,
            resolvedSegSpeed,
            ttsTextPayload
          ),
          sceneId: scene.id,
          filename,
          rawWav: wavBytes.slice().buffer,
          modelUsed: resolvedSegModel,
          voiceUsed: resolvedSegVoice,
          speedUsed: resolvedSegSpeed,
          words: resolvedSegWords,
          savedAt: Date.now(),
        });
        if (segIdbKey !== buildSegmentIdbKey(resolvedSegModel, resolvedSegVoice, resolvedSegSpeed, ttsTextPayload)) {
          void writeSegmentAudioToIdb({
            key: segIdbKey,
            sceneId: scene.id,
            filename,
            rawWav: wavBytes.slice().buffer,
            modelUsed: resolvedSegModel,
            voiceUsed: resolvedSegVoice,
            speedUsed: resolvedSegSpeed,
            words: resolvedSegWords,
            savedAt: Date.now(),
          });
        }

        return {
          filename,
          wavBytes,
          decodedBuffer: decodedChunk,
          gainMultiplier,
          cached: Boolean(payload.cached),
          source: payload.cached ? "cache-server" : "api-fresh",
          modelUsed: payload.modelUsed,
          voiceId: payload.voiceId,
          speed: payload.speed,
          alignment: payload.alignment ?? null,
          normalizedAlignment: payload.normalizedAlignment ?? null,
          words: resolvedSegWords,
        };
      };

      if (scene.segments && scene.segments.length > 0) {
        const verseVoiceId = resolveVerseVoice(effectiveVoiceForSig);

        const validSegments = scene.segments
          .map((seg, origSegIndex) => ({
            seg,
            origSegIndex,
            cleanSegText: parseNarrationWithBullets(seg.text).spokenText,
          }))
          .filter(
            (item) =>
              Boolean(item.cleanSegText) && !(cacheOnly && item.seg.audioCleared)
          );

        if (validSegments.length === 0) {
          return null;
        }

        type TtsFetchGroup = {
          origSegIndex: number;
          isArabic: boolean;
          voice: NarratorVoiceOption["id"];
          speed: number;
          style: string;
          text: string;
          segments: NarrationSegment[];
          pauseBeforeSec?: number;
          pauseAfterSec?: number;
          internalPauseAfterPhrase?: NarrationSegment["internalPauseAfterPhrase"];
          compactInternalPauses?: boolean;
        };

        const globalSpeedForScene = normalizeTtsSpeed(ttsSpeedRef.current);
        const fetchGroups: TtsFetchGroup[] = validSegments.map((item) => {
          const itemIsArabic = isPureArabicText(item.cleanSegText);
          const defaultSegVoice = itemIsArabic ? verseVoiceId : effectiveVoiceForSig;
          const customSegVoice =
            item.seg.voiceIdOverride?.trim() || scene.voiceIdOverride?.trim();
          const segSpeed = normalizeTtsSpeed(
            item.seg.speedOverride ?? scene.speedOverride ?? globalSpeedForScene
          );
          return {
            origSegIndex: item.origSegIndex,
            isArabic: itemIsArabic,
            voice: customSegVoice || defaultSegVoice,
            speed: segSpeed,
            style: itemIsArabic
              ? ARABIC_VERSE_STYLE_PROMPT
              : scene.stylePrompt,
            text: item.cleanSegText,
            segments: [item.seg],
            pauseBeforeSec: item.seg.pauseBeforeSec,
            pauseAfterSec: item.seg.pauseAfterSec,
            internalPauseAfterPhrase: item.seg.internalPauseAfterPhrase,
            compactInternalPauses: item.seg.compactInternalPauses,
          };
        });

        const groupResults: {
          group: TtsFetchGroup;
          filename: string;
          wavBytes: Uint8Array;
          mp3Bytes?: Uint8Array;
          decodedBuffer: AudioBuffer;
          gainMultiplier: number;
          cached: boolean;
          source: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
          modelUsed?: string;
          voiceId?: string;
          speed?: number;
          words?: ServerWordTiming[];
        }[] = [];

        if (cacheOnly) {
          const parallel = await Promise.all(
            fetchGroups.map(async (grp) => {
              const res = await fetchTtsChunk(
                grp.text,
                grp.voice,
                grp.style,
                chosenModel,
                false,
                grp.speed,
                grp.origSegIndex,
                grp.internalPauseAfterPhrase
              );
              return res ? { group: grp, ...res } : null;
            })
          );
          if (parallel.some((r) => r === null)) {
            return null;
          }
          for (const r of parallel) {
            if (r) groupResults.push(r);
          }
        } else {
          for (let gIdx = 0; gIdx < fetchGroups.length; gIdx++) {
            const grp = fetchGroups[gIdx];
            const shouldBypassSeg =
              bypassCache ||
              (typeof bypassSegmentIndex === "number" &&
                grp.origSegIndex === bypassSegmentIndex);
            const res = await fetchTtsChunk(
              grp.text,
              grp.voice,
              grp.style,
              chosenModel,
              shouldBypassSeg,
              grp.speed,
              grp.origSegIndex,
              grp.internalPauseAfterPhrase
            );
            if (!res) return null;
            if (res.modelUsed && res.modelUsed !== "local-mp3") {
              chosenModel = res.modelUsed;
            }
            groupResults.push({ group: grp, ...res });
            if (!res.cached && gIdx < fetchGroups.length - 1) {
              await waitWithAbort(INTER_BLOCK_DELAY_MS, signal);
            }
          }
        }

        const localSegmentsCount = groupResults.filter(
          (r) => r.source === "local-mp3"
        ).length;
        const apiSegmentsCount = groupResults.filter(
          (r) => r.source === "api-fresh"
        ).length;
        const idbSegmentsCount = groupResults.filter(
          (r) => r.source === "cache-idb"
        ).length;
        const cachedSegmentsCount = groupResults.length - apiSegmentsCount;
        const anyFreshFromApi = apiSegmentsCount > 0;
        const allLocalMp3 =
          groupResults.length > 0 && localSegmentsCount === groupResults.length;
        const allIdb =
          groupResults.length > 0 && idbSegmentsCount === groupResults.length;
        const resolvedModel = allLocalMp3
          ? "Yerel MP3"
          : groupResults.find((r) => r.modelUsed && r.modelUsed !== "local-mp3")
              ?.modelUsed ||
            chosenModel ||
            DEFAULT_TTS_MODEL;
        const resolvedVoiceId =
          groupResults.find(
            (r) => r.voiceId && r.voiceId !== "public/audio" && r.voiceId !== ENV_VOICE_ID_TOKEN
          )?.voiceId ||
          (lastGeneratedMetaRef.current[scene.id]?.voiceId &&
          lastGeneratedMetaRef.current[scene.id]?.voiceId !== "public/audio" &&
          lastGeneratedMetaRef.current[scene.id]?.voiceId !== ENV_VOICE_ID_TOKEN
            ? lastGeneratedMetaRef.current[scene.id]?.voiceId
            : undefined) ||
          (effectiveVoiceForSig !== ENV_VOICE_ID_TOKEN
            ? effectiveVoiceForSig
            : serverVoiceIdRef.current || "");

        const lastSegPause =
          scene.segments[scene.segments.length - 1]?.pauseAfterSec;
        const hasAnyVerse = scene.segments.some((s) => s.kind === "verse");
        const endsWithVerse =
          scene.segments[scene.segments.length - 1]?.kind === "verse";
        const trailingPauseSec =
          typeof lastSegPause === "number"
            ? lastSegPause
            : endsWithVerse
              ? 1.5
              : hasAnyVerse
                ? 1.2
                : 1.0;

        const stitched = stitchSegmentedWavs(
          groupResults.map((r) => ({
            wavBytes: r.wavBytes,
            gainMultiplier: r.gainMultiplier,
            pauseBeforeSec: r.group.pauseBeforeSec,
            pauseAfterSec:
              typeof r.group.pauseAfterSec === "number"
                ? r.group.pauseAfterSec
                : r.group.isArabic
                  ? 0.45
                  : 0.65,
            compactInternalPauses: r.group.compactInternalPauses,
          })),
          0.45,
          trailingPauseSec
        );
        const mergedBuffer = await ctx.decodeAudioData(
          stitched.mergedWav.slice().buffer
        );
        const playbackRate = 1;
        const totalSec = Math.max(0.01, stitched.totalSec);
        const groupResultByOrigIdx = new Map<
          number,
          { result: (typeof groupResults)[number]; span: StitchedWavSpan }
        >();
        groupResults.forEach((r, idx) => {
          groupResultByOrigIdx.set(r.group.origSegIndex, {
            result: r,
            span: stitched.spans[idx],
          });
        });

        const alignmentWords: TimedWordSpan[] = [];
        let lastKnownEndSec = 0;
        const segmentSpans: SceneSegmentSpan[] = scene.segments.map(
          (seg, origIdx) => {
            const matched = groupResultByOrigIdx.get(origIdx);
            if (matched) {
              const { result: r, span: sp } = matched;
              lastKnownEndSec = sp.endSec;
              const wordTimings = mapSegmentWordsToScene(r.words, sp);
              alignmentWords.push(...wordTimings);
              const calibratedEmphasis = calibrateEmphasisWords(
                seg.emphasisWords,
                wordTimings
              );
              return {
                kind: seg.kind,
                text: seg.text,
                startProgress: sp.startSec / totalSec,
                endProgress: sp.endSec / totalSec,
                startSec: sp.startSec,
                endSec: sp.endSec,
                verseRef: seg.verseRef,
                verseArabic: seg.verseArabic,
                verseTurkish: seg.verseTurkish,
                verseLines: seg.verseLines,
                emphasisWords: calibratedEmphasis,
                wordTimings: wordTimings.length > 0 ? wordTimings : undefined,
                keepTurkishDock: seg.keepTurkishDock,
                visualPhase: seg.visualPhase,
                segmentSource: r.source,
                speedUsed: r.speed ?? r.group.speed,
              };
            }

            let nextStartSec = totalSec;
            for (let k = origIdx + 1; k < scene.segments!.length; k++) {
              const nextMatched = groupResultByOrigIdx.get(k);
              if (nextMatched) {
                nextStartSec = nextMatched.span.startSec;
                break;
              }
            }
            const gapSec =
              lastKnownEndSec < nextStartSec
                ? Math.min(totalSec, (lastKnownEndSec + nextStartSec) * 0.5)
                : Math.min(totalSec, lastKnownEndSec);
            return {
              kind: seg.kind,
              text: seg.text,
              startProgress: gapSec / totalSec,
              endProgress: gapSec / totalSec,
              startSec: gapSec,
              endSec: gapSec,
              verseRef: seg.verseRef,
              verseArabic: seg.verseArabic,
              verseTurkish: seg.verseTurkish,
              verseLines: seg.verseLines,
              emphasisWords: seg.emphasisWords,
              keepTurkishDock: seg.keepTurkishDock,
              visualPhase: seg.visualPhase,
              segmentSource: undefined,
            };
          }
        );

        const segmentAudios: SceneSegmentAudioData[] = scene.segments.map(
          (segDef, origIdx) => {
            const matched = groupResultByOrigIdx.get(origIdx);
            if (matched) {
              const r = matched.result;
              return {
                filename: r.filename,
                wavBytes: r.wavBytes,
                mp3Bytes: r.mp3Bytes,
                source: r.source,
                gainMultiplier: r.gainMultiplier,
                words: r.words,
                modelUsed: r.modelUsed,
                voiceId: r.voiceId,
                speedUsed: r.speed ?? r.group.speed,
              };
            }
            const spokenSeg =
              parseNarrationWithBullets(segDef.text || "").spokenText ||
              segDef.text ||
              "";
            return {
              filename: buildDescriptiveAudioFilename(
                scene.index,
                origIdx,
                spokenSeg
              ),
              wavBytes: new Uint8Array(0),
              source: "cache-idb",
              isPlaceholder: true,
            };
          }
        );
        const modelUsed = resolvedModel;
        if (!allLocalMp3) {
          pinnedModelByVoiceRef.current[effectiveVoiceForSig] = modelUsed;
        }
        const resolvedSceneSpeed = normalizeTtsSpeed(
          scene.speedOverride ?? globalSpeedForScene
        );

        const fromCache = !anyFreshFromApi;
        const completedAt = Date.now();
        const diagSource: SceneVoiceSource = allLocalMp3
          ? "local-mp3"
          : apiSegmentsCount === 0 && localSegmentsCount === 0
            ? allIdb
              ? "cache-idb"
              : "cache-server"
            : cachedSegmentsCount === 0
              ? "api-fresh"
              : "mixed";
        const asset: SceneAudioAsset = {
          rawWav: stitched.mergedWav,
          audioBuffer: mergedBuffer,
          rawDurationSec: mergedBuffer.duration,
          playbackRate,
          gainMultiplier: 1,
          durationSec: mergedBuffer.duration / playbackRate,
          modelUsed,
          voiceUsed: resolvedVoiceId,
          speedUsed: resolvedSceneSpeed,
          voicedAt: completedAt,
          fromCache,
          sourceKind: diagSource,
          segmentSpans,
          segmentAudios,
          alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
        };
        assetsBySignatureRef.current[sig] = asset;
        setSceneVoiceDiagnostics((prev) => ({
          ...prev,
          [scene.id]: {
            source: diagSource,
            modelUsed,
            voiceUsed: resolvedVoiceId,
            totalSegments: groupResults.length,
            apiSegments: apiSegmentsCount,
            cachedSegments: cachedSegmentsCount,
            durationSec: asset.durationSec,
            updatedAt: completedAt,
          },
        }));
        if (anyFreshFromApi) {
          setApiKeyStatus((prev) => ({
            ...prev,
            checked: true,
            apiKeyConfigured: true,
            voiceIdConfigured: true,
            lastCallResult: "ok",
            lastModelUsed: modelUsed,
            lastUpdatedAt: completedAt,
            lastErrorMessage: null,
          }));
          void refreshApiStatus();
        }
        const hasCompleteSegmentCache =
          segmentSpans.every((sp) => Boolean(sp.segmentSource)) &&
          !segmentAudios.some(
            (sa) =>
              sa.isPlaceholder ||
              (sa.wavBytes.byteLength > 44 && isPcm16WavSilent(sa.wavBytes))
          );
        if (!allLocalMp3 && hasCompleteSegmentCache && !isAudioBufferSilent(mergedBuffer)) {
          void writeSceneAudioToIdb({
            signature: sig,
            rawWav: stitched.mergedWav.slice().buffer,
            rawDurationSec: mergedBuffer.duration,
            playbackRate,
            gainMultiplier: 1,
            durationSec: mergedBuffer.duration / playbackRate,
            modelUsed,
            voiceUsed: resolvedVoiceId,
            speedUsed: resolvedSceneSpeed,
            segmentSpans,
            segmentAudios: segmentAudios.map((sa) => ({
              filename: sa.filename,
              wavBytes: sa.wavBytes.slice().buffer,
              mp3Bytes: sa.mp3Bytes ? sa.mp3Bytes.slice().buffer : undefined,
              source: sa.source,
              ...(sa.isPlaceholder ? { isPlaceholder: true } : {}),
            })),
            alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
            savedAt: completedAt,
          });
        }
        if (!cacheOnly) {
          lastGeneratedMetaRef.current[scene.id] = {
            signature: sig,
            voiceId: resolvedVoiceId,
            modelUsed,
            speedUsed: resolvedSceneSpeed,
          };
          pendingRowRevoiceScenesRef.current.delete(scene.id);
          persistCurrentStudioSettings();
        }
        return { asset, fromCache };
      }

      const narrationWithBreaks = scene.narration
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/^\s*\[madde\]\s*/i, "").trim())
        .filter(Boolean)
        .join("\n");
      const spokenNarration =
        parseNarrationWithBullets(scene.narration).spokenText ||
        scene.narration.trim();

      const textChunks = hasAnyLocalMp3
        ? [spokenNarration]
        : splitOnlyArabicAndTurkish(narrationWithBreaks || spokenNarration);
      const chunksToFetch =
        textChunks.length > 0 ? textChunks : [spokenNarration];

      const chunkResults: {
        filename: string;
        wavBytes: Uint8Array;
        mp3Bytes?: Uint8Array;
        decodedBuffer: AudioBuffer;
        gainMultiplier: number;
        cached: boolean;
        source: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
        modelUsed?: string;
        voiceId?: string;
        speed?: number;
        words?: ServerWordTiming[];
      }[] = [];

      const effectiveSingleVoice = scene.voiceIdOverride?.trim() || effectiveVoiceForSig;
      const effectiveSingleSpeed = normalizeTtsSpeed(
        scene.speedOverride ?? ttsSpeedRef.current
      );

      if (cacheOnly) {
        const parallel = await Promise.all(
          chunksToFetch.map((chunkText, idx) =>
            fetchTtsChunk(
              chunkText,
              effectiveSingleVoice,
              scene.stylePrompt,
              chosenModel,
              false,
              effectiveSingleSpeed,
              idx
            )
          )
        );
        if (parallel.some((r) => r === null)) {
          return null;
        }
        for (const r of parallel) {
          if (r) chunkResults.push(r);
        }
      } else {
        for (let cIdx = 0; cIdx < chunksToFetch.length; cIdx++) {
          const chunkText = chunksToFetch[cIdx];
          const chunkRes = await fetchTtsChunk(
            chunkText,
            effectiveSingleVoice,
            scene.stylePrompt,
            chosenModel,
            bypassCache,
            effectiveSingleSpeed,
            cIdx
          );
          if (!chunkRes) return null;
          if (chunkRes.modelUsed && chunkRes.modelUsed !== "local-mp3") {
            chosenModel = chunkRes.modelUsed;
          }
          chunkResults.push(chunkRes);
          if (!chunkRes.cached && cIdx < chunksToFetch.length - 1) {
            await waitWithAbort(INTER_BLOCK_DELAY_MS, signal);
          }
        }
      }

      let rawWav: Uint8Array;
      let gainMultiplier = 1;
      const alignmentWords: TimedWordSpan[] = [];
      if (chunkResults.length === 1) {
        rawWav = chunkResults[0].wavBytes;
        gainMultiplier = chunkResults[0].gainMultiplier;
        const singleDur = Math.max(0.01, chunkResults[0].decodedBuffer.duration);
        for (const w of chunkResults[0].words || []) {
          alignmentWords.push({
            word: w.word,
            startSec: w.startSec,
            endSec: Math.max(w.startSec, w.endSec),
            startRatio: Math.min(1, Math.max(0, w.startSec / singleDur)),
            endRatio: Math.min(
              1,
              Math.max(w.startSec / singleDur, w.endSec / singleDur)
            ),
            startChar: w.startChar,
            endChar: w.endChar,
          });
        }
      } else {
        const stitchedChunks = stitchSegmentedWavs(
          chunkResults.map((r) => ({
            wavBytes: r.wavBytes,
            gainMultiplier: r.gainMultiplier,
            pauseAfterSec: 0.45,
          })),
          0.45,
          0.8
        );
        rawWav = stitchedChunks.mergedWav;
        gainMultiplier = 1;
        stitchedChunks.spans.forEach((sp, idx) => {
          alignmentWords.push(
            ...mapSegmentWordsToScene(chunkResults[idx].words, sp)
          );
        });
      }

      const decoded = await ctx.decodeAudioData(rawWav.slice().buffer);
      const playbackRate = 1;
      const localChunksCount = chunkResults.filter(
        (r) => r.source === "local-mp3"
      ).length;
      const allLocalSingle =
        chunkResults.length > 0 && localChunksCount === chunkResults.length;
      const modelUsed = allLocalSingle
        ? "Yerel MP3"
        : chunkResults.find((r) => r.modelUsed && r.modelUsed !== "local-mp3")
            ?.modelUsed ||
          chosenModel ||
          DEFAULT_TTS_MODEL;
      const resolvedVoiceId =
        chunkResults.find(
          (r) => r.voiceId && r.voiceId !== "public/audio" && r.voiceId !== ENV_VOICE_ID_TOKEN
        )?.voiceId ||
        (lastGeneratedMetaRef.current[scene.id]?.voiceId &&
        lastGeneratedMetaRef.current[scene.id]?.voiceId !== "public/audio" &&
        lastGeneratedMetaRef.current[scene.id]?.voiceId !== ENV_VOICE_ID_TOKEN
          ? lastGeneratedMetaRef.current[scene.id]?.voiceId
          : undefined) ||
        (effectiveSingleVoice !== ENV_VOICE_ID_TOKEN
          ? effectiveSingleVoice
          : serverVoiceIdRef.current || "");

      if (!allLocalSingle) {
        pinnedModelByVoiceRef.current[effectiveSingleVoice] = modelUsed;
      }

      const apiChunksCount = chunkResults.filter((r) => r.source === "api-fresh").length;
      const cachedChunksCount = chunkResults.length - apiChunksCount;
      const allIdbSingle =
        chunkResults.length > 0 &&
        chunkResults.every((r) => r.source === "cache-idb");
      const fromCache = apiChunksCount === 0;
      const completedAt = Date.now();
      const diagSource: SceneVoiceSource = allLocalSingle
        ? "local-mp3"
        : apiChunksCount === 0 && localChunksCount === 0
          ? allIdbSingle
            ? "cache-idb"
            : "cache-server"
          : cachedChunksCount === 0
            ? "api-fresh"
            : "mixed";
      const singleFallbackFilename = buildDescriptiveAudioFilename(
        scene.index,
        0,
        parseNarrationWithBullets(scene.narration || "").spokenText ||
          scene.narration ||
          ""
      );
      const segmentAudiosSingle: SceneSegmentAudioData[] =
        chunkResults.length === 1
          ? [
              {
                filename: chunkResults[0].filename || singleFallbackFilename,
                wavBytes: chunkResults[0].wavBytes,
                mp3Bytes: chunkResults[0].mp3Bytes,
                source: chunkResults[0].source,
                voiceId: chunkResults[0].voiceId || resolvedVoiceId,
                speedUsed: chunkResults[0].speed ?? effectiveSingleSpeed,
              },
            ]
          : [
              {
                filename: singleFallbackFilename,
                wavBytes: rawWav,
                source:
                  diagSource === "local-mp3" ||
                  diagSource === "cache-idb" ||
                  diagSource === "cache-server" ||
                  diagSource === "api-fresh"
                    ? diagSource
                    : "api-fresh",
              },
            ];
      const asset: SceneAudioAsset = {
        rawWav,
        audioBuffer: decoded,
        rawDurationSec: decoded.duration,
        playbackRate,
        gainMultiplier,
        durationSec: decoded.duration / playbackRate,
        modelUsed,
        voiceUsed: resolvedVoiceId,
        speedUsed: effectiveSingleSpeed,
        voicedAt: completedAt,
        fromCache,
        sourceKind: diagSource,
        segmentAudios: segmentAudiosSingle,
        alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
      };
      assetsBySignatureRef.current[sig] = asset;
      setSceneVoiceDiagnostics((prev) => ({
        ...prev,
        [scene.id]: {
          source: diagSource,
          modelUsed,
          voiceUsed: resolvedVoiceId,
          totalSegments: chunkResults.length,
          apiSegments: apiChunksCount,
          cachedSegments: cachedChunksCount,
          durationSec: asset.durationSec,
          updatedAt: completedAt,
        },
      }));
      if (!fromCache) {
        setApiKeyStatus((prev) => ({
          ...prev,
          checked: true,
          apiKeyConfigured: true,
          voiceIdConfigured: true,
          lastCallResult: "ok",
          lastModelUsed: modelUsed,
          lastUpdatedAt: completedAt,
          lastErrorMessage: null,
        }));
        void refreshApiStatus();
      }
      if (!allLocalSingle && !isAudioBufferSilent(decoded) && !isPcm16WavSilent(rawWav)) {
        void writeSceneAudioToIdb({
          signature: sig,
          rawWav: rawWav.slice().buffer,
          rawDurationSec: decoded.duration,
          playbackRate,
          gainMultiplier,
          durationSec: decoded.duration / playbackRate,
          modelUsed,
          voiceUsed: resolvedVoiceId,
          speedUsed: effectiveSingleSpeed,
          segmentAudios: segmentAudiosSingle.map((sa) => ({
            filename: sa.filename,
            wavBytes: sa.wavBytes.slice().buffer,
            mp3Bytes: sa.mp3Bytes ? sa.mp3Bytes.slice().buffer : undefined,
            source: sa.source,
            ...(sa.isPlaceholder ? { isPlaceholder: true } : {}),
          })),
          alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
          savedAt: completedAt,
        });
      }
      if (!cacheOnly) {
        lastGeneratedMetaRef.current[scene.id] = {
          signature: sig,
          voiceId: resolvedVoiceId,
          modelUsed,
          speedUsed: effectiveSingleSpeed,
        };
        pendingRowRevoiceScenesRef.current.delete(scene.id);
        persistCurrentStudioSettings();
      }
      return { asset, fromCache };
    },
    [
      buildAudioSignature,
      ensureAudioContext,
      refreshApiStatus,
      persistCurrentStudioSettings,
    ]
  );

  const reconcileServerAudioFiles = useCallback(
    (renames: { from: string; to: string }[] = []) => {
      return enqueueServerSyncTask(async () => {
        try {
          if (serverAudioFilesRef.current.length === 0) {
            try {
              const stRes = await fetch("/api/audio/status", { cache: "no-store" });
              if (stRes.ok) {
                const stData = (await stRes.json().catch(() => null)) as {
                  ok?: boolean;
                  files?: string[];
                } | null;
                if (stData?.ok && Array.isArray(stData.files)) {
                  serverAudioFilesRef.current = stData.files;
                  setServerAudioFiles(stData.files);
                }
              }
            } catch {
              // Non-fatal status fetch failure
            }
          }
          const keepFilenames = computeKeepAudioFilenames(
            scenesRef.current,
            serverAudioFilesRef.current
          );
          const res = await fetch("/api/audio/reconcile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              keepFilenames,
              ...(renames.length > 0 ? { renames } : {}),
            }),
          });
          if (res.ok) {
            const data = (await res.json().catch(() => null)) as {
              keptFiles?: string[];
            } | null;
            if (Array.isArray(data?.keptFiles)) {
              serverAudioFilesRef.current = data.keptFiles;
              setServerAudioFiles(data.keptFiles);
            }
          }
          void refreshApiStatus();
        } catch {
          // Non-fatal server reconcile failure
        }
      });
    },
    [enqueueServerSyncTask, refreshApiStatus]
  );

  const syncAssetSegmentsToServer = useCallback(
    (sceneId: string, onlySegIndex?: number) => {
      return enqueueServerSyncTask(async () => {
        const scene = scenesRef.current.find((s) => s.id === sceneId);
        const asset = audioAssetsRef.current[sceneId];
        if (!scene || !asset || scene.audioCleared) return;

        const ctx = ensureAudioContext();
        const segCount =
          scene.segments && scene.segments.length > 0 ? scene.segments.length : 1;
        const indices =
          typeof onlySegIndex === "number"
            ? [onlySegIndex]
            : Array.from({ length: segCount }, (_, i) => i);

        let anyUploaded = false;
        const updatedSegAudios = asset.segmentAudios
          ? [...asset.segmentAudios]
          : undefined;

        for (const segIdx of indices) {
          if (segIdx < 0 || segIdx >= segCount) continue;
          if (scene.segments?.[segIdx]?.audioCleared) continue;
          const rawSegText = scene.segments
            ? scene.segments[segIdx]?.text ?? ""
            : scene.narration ?? "";
          if (!rawSegText.trim()) continue;
          const spokenSegText =
            parseNarrationWithBullets(rawSegText).spokenText || rawSegText;

          const filename = buildDescriptiveAudioFilename(
            scene.index,
            segIdx,
            spokenSegText
          );
          const segAudio = asset.segmentAudios?.[segIdx];
          if (segAudio?.isPlaceholder) continue;
          if (segAudio?.source === "local-mp3") continue;
          if (segCount > 1 && !asset.segmentSpans?.[segIdx]?.segmentSource) {
            continue;
          }

          let mp3Bytes = segAudio?.mp3Bytes;
          if (mp3Bytes && mp3Bytes.byteLength > 0) {
            try {
              const decodedMp3 = await ctx.decodeAudioData(mp3Bytes.slice().buffer);
              if (isAudioBufferSilent(decodedMp3)) {
                mp3Bytes = undefined;
                continue;
              }
            } catch {
              mp3Bytes = undefined;
            }
          }
          if (!mp3Bytes || mp3Bytes.byteLength === 0) {
            let wavBytes = segAudio?.wavBytes;
            if (wavBytes && wavBytes.byteLength > 44 && isPcm16WavSilent(wavBytes)) {
              continue;
            }
            if ((!wavBytes || wavBytes.byteLength <= 44) && asset.rawWav.byteLength > 44) {
              if (segCount === 1) {
                wavBytes = asset.rawWav;
              } else {
                const sp = asset.segmentSpans?.[segIdx];
                if (sp && sp.segmentSource && sp.segmentSource !== "local-mp3") {
                  wavBytes = sliceWavBySeconds(
                    asset.rawWav,
                    sp.startSec ?? sp.startProgress * asset.rawDurationSec,
                    sp.endSec ?? sp.endProgress * asset.rawDurationSec
                  );
                }
              }
            }
            if (!wavBytes || wavBytes.byteLength <= 44 || isPcm16WavSilent(wavBytes)) {
              continue;
            }
            mp3Bytes = await encodePcm16WavToMp3(wavBytes, ctx, 128);
          }

          if (!mp3Bytes || mp3Bytes.byteLength === 0) continue;

          const segVoiceRaw =
            segAudio?.voiceId ||
            scene.segments?.[segIdx]?.voiceIdOverride?.trim() ||
            scene.voiceIdOverride?.trim() ||
            asset.voiceUsed ||
            (activeVoiceRef.current !== ENV_VOICE_ID_TOKEN
              ? activeVoiceRef.current
              : serverVoiceIdRef.current || undefined);
          const segVoiceResolved =
            segVoiceRaw &&
            segVoiceRaw !== "public/audio" &&
            segVoiceRaw !== ENV_VOICE_ID_TOKEN
              ? segVoiceRaw
              : undefined;
          const segSpeedResolved = normalizeTtsSpeed(
            segAudio?.speedUsed ??
              scene.segments?.[segIdx]?.speedOverride ??
              scene.speedOverride ??
              asset.speedUsed ??
              ttsSpeedRef.current
          );

          const res = await fetch("/api/audio/sync-file", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filename,
              base64: uint8ArrayToBase64(mp3Bytes),
              ...(segVoiceResolved ? { voiceId: segVoiceResolved } : {}),
              speed: segSpeedResolved,
            }),
          });
          if (res.ok) {
            anyUploaded = true;
            const replacedNames: string[] = [];
            const nextServerFiles = [
              ...serverAudioFilesRef.current.filter((existingName) => {
                const slot = parseAudioSlotFromFilename(existingName);
                const isSameSlot =
                  slot &&
                  slot.sceneIndex === scene.index &&
                  slot.segmentIndexZeroBased === segIdx;
                if (isSameSlot) replacedNames.push(existingName);
                return !isSameSlot;
              }),
              filename,
            ];
            serverAudioFilesRef.current = nextServerFiles;
            setServerAudioFiles(nextServerFiles);
            if (segVoiceResolved) {
              const nextVoiceMap = { ...serverAudioVoiceByFileRef.current };
              for (const oldName of replacedNames) {
                delete nextVoiceMap[oldName];
              }
              nextVoiceMap[filename] = segVoiceResolved;
              serverAudioVoiceByFileRef.current = nextVoiceMap;
              setServerAudioVoiceByFile(nextVoiceMap);
            }
            const nextSpeedMap = { ...serverAudioSpeedByFileRef.current };
            for (const oldName of replacedNames) {
              delete nextSpeedMap[oldName];
            }
            nextSpeedMap[filename] = segSpeedResolved;
            serverAudioSpeedByFileRef.current = nextSpeedMap;
            if (updatedSegAudios && updatedSegAudios[segIdx]) {
              updatedSegAudios[segIdx] = {
                ...updatedSegAudios[segIdx],
                filename,
                mp3Bytes,
                ...(segVoiceResolved ? { voiceId: segVoiceResolved } : {}),
                speedUsed: segSpeedResolved,
              };
            }
          }
        }

        if (anyUploaded) {
          if (updatedSegAudios && audioAssetsRef.current[sceneId]) {
            const nextMap = {
              ...audioAssetsRef.current,
              [sceneId]: {
                ...audioAssetsRef.current[sceneId],
                segmentAudios: updatedSegAudios,
              },
            };
            audioAssetsRef.current = nextMap;
            setAudioAssetsState(nextMap);
          }
          const keepFilenames = computeKeepAudioFilenames(
            scenesRef.current,
            serverAudioFilesRef.current
          );
          const recRes = await fetch("/api/audio/reconcile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keepFilenames }),
          });
          if (recRes.ok) {
            const recData = (await recRes.json().catch(() => null)) as {
              keptFiles?: string[];
            } | null;
            if (Array.isArray(recData?.keptFiles)) {
              serverAudioFilesRef.current = recData.keptFiles;
              setServerAudioFiles(recData.keptFiles);
            }
          }
          void refreshApiStatus();
        }
      });
    },
    [enqueueServerSyncTask, ensureAudioContext, refreshApiStatus]
  );

  const applyBrowserWorkspaceToServer = useCallback(
    async (opts?: { sceneId?: string }) => {
      persistCurrentStudioSettings(true);
      const targetScenes = opts?.sceneId
        ? scenesRef.current.filter((s) => s.id === opts.sceneId)
        : scenesRef.current;

      for (const sc of targetScenes) {
        if (sc.audioCleared) continue;
        if (audioAssetsRef.current[sc.id]) {
          await syncAssetSegmentsToServer(sc.id);
        }
      }
      await reconcileServerAudioFiles();
      drawFrameAt(currentTimeRef.current);
    },
    [
      persistCurrentStudioSettings,
      syncAssetSegmentsToServer,
      reconcileServerAudioFiles,
      drawFrameAt,
    ]
  );

  const ensureSceneAudioLoadedRef = useRef<
    ((sceneId: string) => Promise<SceneAudioAsset | null>) | null
  >(null);

  const ensureSceneAudioLoaded = useCallback(
    async (
      sceneId: string,
      signal?: AbortSignal
    ): Promise<SceneAudioAsset | null> => {
      if (audioAssetsRef.current[sceneId]) {
        return audioAssetsRef.current[sceneId];
      }
      const sc = scenesRef.current.find((s) => s.id === sceneId);
      if (!sc || sc.audioCleared || draftVoiceModeRef.current) {
        return null;
      }

      const existingLoad = inFlightSceneLoadsRef.current.get(sceneId);
      if (existingLoad) {
        const res = await existingLoad;
        if (signal?.aborted || draftVoiceModeRef.current) return null;
        return audioAssetsRef.current[sceneId] ?? res;
      }

      const loadPromise = (async (): Promise<SceneAudioAsset | null> => {
        if (serverAudioFilesRef.current.length === 0) {
          try {
            const audioStatusRes = await fetch("/api/audio/status", {
              cache: "no-store",
            });
            if (audioStatusRes.ok) {
              const audioData = (await audioStatusRes
                .json()
                .catch(() => null)) as { ok?: boolean; files?: string[] } | null;
              if (audioData?.ok && Array.isArray(audioData.files)) {
                serverAudioFilesRef.current = audioData.files;
                setServerAudioFiles(audioData.files);
              }
            }
          } catch {
            // Ignore status fetch failure
          }
        }

        const targetVoice = activeVoiceRef.current || DEFAULT_VOICE_ID;
        const targetModel = activeTtsModelRef.current || DEFAULT_TTS_MODEL;

        try {
          const loaded = await generateVoiceForScene(sc, targetVoice, {
            cacheOnly: true,
            preferredModel: targetModel,
          });
          if (loaded && !draftVoiceModeRef.current) {
            if (!audioAssetsRef.current[sc.id]) {
              const nextMap = {
                ...audioAssetsRef.current,
                [sc.id]: loaded.asset,
              };
              audioAssetsRef.current = nextMap;
              setAudioAssetsState(nextMap);
            }
            return audioAssetsRef.current[sc.id];
          }
        } catch {
          // Fall through to lastGeneratedMetaRef check
        }

        const lastMeta = lastGeneratedMetaRef.current[sc.id];
        if (lastMeta?.signature) {
          const memLast = assetsBySignatureRef.current[lastMeta.signature];
          const memSegMatches =
            !sc.segments ||
            !memLast?.segmentSpans ||
            memLast.segmentSpans.length === sc.segments.length;
          if (memLast && memSegMatches) {
            if (!audioAssetsRef.current[sc.id]) {
              const restoredMem = { ...memLast, fromCache: true };
              const nextMap = {
                ...audioAssetsRef.current,
                [sc.id]: restoredMem,
              };
              audioAssetsRef.current = nextMap;
              setAudioAssetsState(nextMap);
            }
            return audioAssetsRef.current[sc.id];
          }
          try {
            const idbLast = await readSceneAudioFromIdb(lastMeta.signature);
            if (draftVoiceModeRef.current) return null;
            const idbSegMatches =
              !sc.segments ||
              !idbLast?.segmentSpans ||
              idbLast.segmentSpans.length === sc.segments.length;
            if (idbLast && idbLast.rawWav?.byteLength > 44 && idbSegMatches) {
              const ctx = ensureAudioContext();
              const rawWav = new Uint8Array(idbLast.rawWav);
              if (!isPcm16WavSilent(rawWav)) {
                const decoded = await ctx.decodeAudioData(rawWav.slice().buffer);
                if (draftVoiceModeRef.current) return null;
                if (!isAudioBufferSilent(decoded)) {
                  const restoredRawDur = idbLast.rawDurationSec || decoded.duration;
                  const syncedSegmentSpans =
                    idbLast.segmentSpans &&
                    sc.segments &&
                    idbLast.segmentSpans.length === sc.segments.length
                      ? idbLast.segmentSpans.map((sp, idx) => ({
                          ...sp,
                          startSec: sp.startSec ?? sp.startProgress * restoredRawDur,
                          endSec: sp.endSec ?? sp.endProgress * restoredRawDur,
                          text: sp.text ?? sc.segments![idx].text,
                          visualPhase: sc.segments![idx].visualPhase ?? sp.visualPhase,
                        }))
                      : idbLast.segmentSpans;
                  const restoredSegAudios: SceneSegmentAudioData[] | undefined =
                    Array.isArray(idbLast.segmentAudios) &&
                    idbLast.segmentAudios.length > 0
                      ? idbLast.segmentAudios.map((sa) => {
                          const saWav = new Uint8Array(sa.wavBytes);
                          const saIsPlaceholder =
                            Boolean(sa.isPlaceholder) ||
                            (saWav.byteLength > 44 && isPcm16WavSilent(saWav));
                          return {
                            filename: sa.filename,
                            wavBytes: saIsPlaceholder ? new Uint8Array(0) : saWav,
                            mp3Bytes:
                              !saIsPlaceholder && sa.mp3Bytes
                                ? new Uint8Array(sa.mp3Bytes)
                                : undefined,
                            source: sa.source ?? "cache-idb",
                            ...(saIsPlaceholder ? { isPlaceholder: true } : {}),
                          };
                        })
                      : undefined;
                  const hasIncompleteSegments =
                    Boolean(sc.segments && sc.segments.length > 0) &&
                    (syncedSegmentSpans?.some((sp) => !sp.segmentSource) ||
                      restoredSegAudios?.some((sa) => sa.isPlaceholder));
                  if (!hasIncompleteSegments) {
                    const segTotal =
                      sc.segments && sc.segments.length > 0 ? sc.segments.length : 1;
                    const resolvedVoiceUsed =
                      idbLast.voiceUsed || lastMeta.voiceId || targetVoice;
                    const resolvedVoicedAt = idbLast.savedAt || Date.now();
                    const loadedAsset: SceneAudioAsset = {
                      rawWav,
                      audioBuffer: decoded,
                      rawDurationSec: idbLast.rawDurationSec || decoded.duration,
                      playbackRate: idbLast.playbackRate || 1,
                      gainMultiplier: idbLast.gainMultiplier || 1,
                      durationSec:
                        idbLast.durationSec ||
                        decoded.duration / (idbLast.playbackRate || 1),
                      modelUsed: idbLast.modelUsed || lastMeta.modelUsed || targetModel,
                      voiceUsed: resolvedVoiceUsed,
                      speedUsed: idbLast.speedUsed ?? lastMeta.speedUsed,
                      voicedAt: resolvedVoicedAt,
                      fromCache: true,
                      sourceKind: "cache-idb",
                      segmentSpans: syncedSegmentSpans,
                      segmentAudios: restoredSegAudios,
                      alignmentWords: idbLast.alignmentWords,
                    };
                    assetsBySignatureRef.current[lastMeta.signature] = loadedAsset;
                    setSceneVoiceDiagnostics((prev) => ({
                      ...prev,
                      [sc.id]: {
                        source: "cache-idb",
                        modelUsed: loadedAsset.modelUsed,
                        voiceUsed: resolvedVoiceUsed,
                        totalSegments: segTotal,
                        apiSegments: 0,
                        cachedSegments: segTotal,
                        durationSec: loadedAsset.durationSec,
                        updatedAt: resolvedVoicedAt,
                      },
                    }));
                    if (!audioAssetsRef.current[sc.id]) {
                      const nextMap = {
                        ...audioAssetsRef.current,
                        [sc.id]: loadedAsset,
                      };
                      audioAssetsRef.current = nextMap;
                      setAudioAssetsState(nextMap);
                    }
                    return audioAssetsRef.current[sc.id] ?? loadedAsset;
                  }
                }
              }
            }
          } catch {
            // Ignore corrupted fallback IDB
          }
        }
        return null;
      })();

      inFlightSceneLoadsRef.current.set(sceneId, loadPromise);
      try {
        const res = await loadPromise;
        if (signal?.aborted || draftVoiceModeRef.current) return null;
        return audioAssetsRef.current[sceneId] ?? res;
      } finally {
        if (inFlightSceneLoadsRef.current.get(sceneId) === loadPromise) {
          inFlightSceneLoadsRef.current.delete(sceneId);
        }
      }
    },
    [ensureAudioContext, generateVoiceForScene]
  );

  ensureSceneAudioLoadedRef.current = ensureSceneAudioLoaded;

  const ensureAllScenesAudioLoaded = useCallback(async () => {
    const pending = scenesRef.current.filter(
      (sc) => !sc.audioCleared && !audioAssetsRef.current[sc.id]
    );
    for (let i = 0; i < pending.length; i += 2) {
      if (exportCancelledRef.current) return;
      await Promise.all(
        pending.slice(i, i + 2).map((sc) => ensureSceneAudioLoaded(sc.id))
      );
    }
  }, [ensureSceneAudioLoaded]);

  useEffect(() => {
    if (!projectStateLoaded) return;
    if (draftVoiceMode) return;
    if (!apiKeyStatus.checked) return;

    let cancelled = false;
    const targetVoice = voice || DEFAULT_VOICE_ID;
    prevVoiceRef.current = targetVoice;

    const controller = new AbortController();
    void (async () => {
      for (let i = 0; i < scenes.length; i += 2) {
        if (cancelled || controller.signal.aborted || draftVoiceModeRef.current) {
          return;
        }
        const batch = scenes.slice(i, i + 2);
        await Promise.all(
          batch.map(async (sc) => {
            if (cancelled || draftVoiceModeRef.current || sc.audioCleared) return;
            if (audioAssetsRef.current[sc.id]) return;
            await ensureSceneAudioLoaded(sc.id, controller.signal);
          })
        );
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    projectStateLoaded,
    scenes,
    voice,
    ttsModel,
    ttsSpeed,
    draftVoiceMode,
    apiKeyStatus.checked,
    apiKeyStatus.serverVoiceId,
    ensureSceneAudioLoaded,
  ]);

  const voiceAllScenes = useCallback(
    async (
      autoPlayAfter = false,
      overrideVoice?: NarratorVoiceOption["id"],
      forceBypassCache = false
    ) => {
      unlockAudioContext();

      if (draftVoiceModeRef.current) {
        pausePlayback();
        currentTimeRef.current = 0;
        setCurrentTime(0);
        drawFrameAt(0);
        if (autoPlayAfter) {
          startDraftPlaybackFromScene(0);
        }
        return;
      }

      const chosenVoice = overrideVoice || activeVoiceRef.current;
      const chosenModel = activeTtsModelRef.current;
      if (!chosenVoice || !chosenModel) {
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          activeSceneId: null,
          error:
            !chosenVoice && !chosenModel
              ? "Seslendirme öncesinde lütfen bir TTS modeli ve ses seçin."
              : !chosenVoice
                ? "Seslendirme öncesinde lütfen bir ses seçin."
                : "Seslendirme öncesinde lütfen bir TTS modeli seçin.",
        }));
        return;
      }

      voicingAbortRef.current?.abort();
      const controller = new AbortController();
      voicingAbortRef.current = controller;

      voiceEpochRef.current += 1;
      const runEpoch = voiceEpochRef.current;
      pausePlayback();

      if (autoPlayAfter || forceBypassCache) {
        currentTimeRef.current = 0;
        setCurrentTime(0);
        drawFrameAt(0);
      }

      const currentScenes = scenesRef.current;

      if (forceBypassCache) {
        delete pinnedModelByVoiceRef.current[chosenVoice];
        for (const sc of currentScenes) {
          delete assetsBySignatureRef.current[
            buildAudioSignature(sc, chosenVoice, chosenModel)
          ];
        }
      }

      const preExistingDone = forceBypassCache
        ? 0
        : currentScenes.filter(
            (sc) =>
              Boolean(audioAssetsRef.current[sc.id]) &&
              !pendingRowRevoiceScenesRef.current.has(sc.id)
          ).length;

      setVoicingStatus({
        isGenerating: true,
        completed: preExistingDone,
        total: currentScenes.length,
        activeSceneId: currentScenes[0]?.id ?? null,
        activeSegmentKey: null,
        error: null,
      });

      try {
        for (let i = 0; i < currentScenes.length; i++) {
          if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
            return;
          }

          let sc = currentScenes[i];

          if (
            !forceBypassCache &&
            audioAssetsRef.current[sc.id] &&
            !pendingRowRevoiceScenesRef.current.has(sc.id)
          ) {
            setVoicingStatus((prev) => ({
              ...prev,
              completed: Math.max(prev.completed, i + 1),
            }));
            continue;
          }

          if (sc.audioCleared || sc.segments?.some((s) => s.audioCleared)) {
            const clearedScene: VideoScene = {
              ...sc,
              audioCleared: undefined,
              segments: sc.segments?.map((seg) =>
                seg.audioCleared ? { ...seg, audioCleared: undefined } : seg
              ),
            };
            const updatedAll = scenesRef.current.map((s) =>
              s.id === sc.id ? clearedScene : s
            );
            scenesRef.current = updatedAll;
            setScenes(updatedAll);
            sc = clearedScene;
          }

          setVoicingStatus((prev) => ({
            ...prev,
            activeSceneId: sc.id,
          }));

          const result = await generateVoiceForScene(sc, chosenVoice, {
            cacheOnly: false,
            bypassCache: forceBypassCache,
            preferredModel: activeTtsModelRef.current,
            signal: controller.signal,
          });

          if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
            return;
          }

          if (result) {
            pinnedModelByVoiceRef.current[chosenVoice] = result.asset.modelUsed;
            const nextMap = {
              ...audioAssetsRef.current,
              [sc.id]: result.asset,
            };
            audioAssetsRef.current = nextMap;
            setAudioAssetsState(nextMap);
            void syncAssetSegmentsToServer(sc.id);
          }

          setVoicingStatus((prev) => ({
            ...prev,
            completed: Math.max(prev.completed, i + 1),
          }));

          if (result && !result.fromCache && i < currentScenes.length - 1) {
            await waitWithAbort(INTER_SCENE_DELAY_MS, controller.signal);
          }
        }

        if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
          return;
        }

        voicingAbortRef.current = null;
        setVoicingStatus({
          isGenerating: false,
          completed: currentScenes.length,
          total: currentScenes.length,
          activeSceneId: null,
          activeSegmentKey: null,
          error: null,
        });

        if (autoPlayAfter) {
          currentTimeRef.current = 0;
          setCurrentTime(0);
          drawFrameAt(0);
          requestAnimationFrame(() => {
            if (voiceEpochRef.current === runEpoch) {
              startPlaybackFrom(0, false);
            }
          });
        }
      } catch (err: unknown) {
        if (
          voiceEpochRef.current !== runEpoch ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : "Seslendirme sırasında beklenmeyen bir hata oluştu.";
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          activeSceneId: null,
          activeSegmentKey: null,
          error: message,
        }));
      }
    },
    [
      unlockAudioContext,
      pausePlayback,
      drawFrameAt,
      startDraftPlaybackFromScene,
      buildAudioSignature,
      generateVoiceForScene,
      startPlaybackFrom,
      syncAssetSegmentsToServer,
    ]
  );

  const revoiceSingleScene = useCallback(
    async (
      sceneId: string,
      options?: {
        bypassCache?: boolean;
        bypassSegmentIndex?: number;
        autoPlayAfter?: boolean;
        forceElevenLabs?: boolean;
      }
    ) => {
      unlockAudioContext();
      if (draftVoiceModeRef.current && !options?.forceElevenLabs) {
        jumpToScene(sceneId, true);
        return;
      }

      const rawTarget = scenesRef.current.find((s) => s.id === sceneId);
      if (!rawTarget) return;
      let target = rawTarget;
      if (
        rawTarget.audioCleared ||
        rawTarget.segments?.some((s) => s.audioCleared)
      ) {
        target = {
          ...rawTarget,
          audioCleared: undefined,
          segments: rawTarget.segments?.map((seg) =>
            seg.audioCleared ? { ...seg, audioCleared: undefined } : seg
          ),
        };
        const updatedScenes = scenesRef.current.map((s) =>
          s.id === sceneId ? target : s
        );
        scenesRef.current = updatedScenes;
        setScenes(updatedScenes);
      }

      const targetVoice = activeVoiceRef.current;
      const targetModel = activeTtsModelRef.current;
      if (!targetVoice || !targetModel) {
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          activeSceneId: null,
          error:
            !targetVoice && !targetModel
              ? "Seslendirme öncesinde lütfen bir TTS modeli ve ses seçin."
              : !targetVoice
                ? "Seslendirme öncesinde lütfen bir ses seçin."
                : "Seslendirme öncesinde lütfen bir TTS modeli seçin.",
        }));
        return;
      }

      voicingAbortRef.current?.abort();
      const controller = new AbortController();
      voicingAbortRef.current = controller;

      voiceEpochRef.current += 1;
      const runEpoch = voiceEpochRef.current;
      const alreadyHasVoice = Boolean(audioAssetsRef.current[sceneId]);
      const isRowPending = pendingRowRevoiceScenesRef.current.has(sceneId);
      const shouldBypassCache =
        options?.bypassCache ??
        (typeof options?.bypassSegmentIndex === "number"
          ? false
          : alreadyHasVoice && !isRowPending);

      const expectedBlockTotal =
        target.segments && target.segments.length > 0
          ? target.segments.length
          : 1;

      pausePlayback();
      setSceneVoiceDiagnostics((prev) => ({
        ...prev,
        [sceneId]: {
          source: "voicing",
          modelUsed: prev[sceneId]?.modelUsed,
          totalSegments: expectedBlockTotal,
          apiSegments: 0,
          cachedSegments: 0,
          updatedAt: Date.now(),
        },
      }));
      setVoicingStatus((prev) => ({
        ...prev,
        isGenerating: true,
        completed: 0,
        total: expectedBlockTotal,
        activeSceneId: sceneId,
        activeSegmentKey: null,
        error: null,
      }));

      const prevDurationSec = audioAssetsRef.current[sceneId]?.durationSec;

      try {
        const result = await generateVoiceForScene(target, targetVoice, {
          cacheOnly: false,
          bypassCache: shouldBypassCache,
          bypassSegmentIndex: options?.bypassSegmentIndex,
          preferredModel: activeTtsModelRef.current,
          signal: controller.signal,
          forceElevenLabs: options?.forceElevenLabs,
        });
        if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
          return;
        }
        if (result) {
          const nextMap = {
            ...audioAssetsRef.current,
            [sceneId]: result.asset,
          };
          audioAssetsRef.current = nextMap;
          setAudioAssetsState(nextMap);

          if (options?.forceElevenLabs && draftVoiceModeRef.current) {
            draftVoiceModeRef.current = false;
            draftDurationsRef.current = {};
            setDraftDurationsState({});
            setDraftVoiceModeState(false);
          }

          const scenePos = scenesRef.current.findIndex((s) => s.id === sceneId);
          const subsequentScenes =
            scenePos >= 0 ? Math.max(0, scenesRef.current.length - 1 - scenePos) : 0;
          const deltaSec =
            typeof prevDurationSec === "number"
              ? result.asset.durationSec - prevDurationSec
              : undefined;
          recordAudioChange({
            type: "revoice-scene",
            sceneId: target.id,
            sceneIndex: target.index,
            sceneTitle: target.title,
            oldDurationSec: prevDurationSec,
            newDurationSec: result.asset.durationSec,
            deltaSec,
            rippleShiftedCount:
              deltaSec !== undefined && Math.abs(deltaSec) >= 0.01
                ? subsequentScenes
                : 0,
          });
          persistCurrentStudioSettings(true);
          try {
            await syncAssetSegmentsToServer(sceneId);
          } catch {
            // Non-fatal server sync failure
          }
          if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
            return;
          }
        }
        voicingAbortRef.current = null;
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          completed: expectedBlockTotal,
          total: expectedBlockTotal,
          activeSceneId: null,
          activeSegmentKey: null,
          error: null,
        }));
        if (options?.autoPlayAfter) {
          requestAnimationFrame(() => {
            if (voiceEpochRef.current === runEpoch) {
              jumpToScene(sceneId, true);
            }
          });
        }
      } catch (err: unknown) {
        if (
          voiceEpochRef.current !== runEpoch ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Sahne seslendirilemedi.";
        const errorCode =
          typeof err === "object" && err !== null && "errorCode" in err
            ? ((err as { errorCode?: SceneVoiceDiagnostic["errorCode"] }).errorCode ??
              "TTS_ERROR")
            : "TTS_ERROR";
        setSceneVoiceDiagnostics((prev) => ({
          ...prev,
          [sceneId]: {
            source: "error",
            totalSegments: expectedBlockTotal,
            apiSegments: 0,
            cachedSegments: 0,
            updatedAt: Date.now(),
            errorMessage: message,
            errorCode,
          },
        }));
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          activeSceneId: null,
          activeSegmentKey: null,
          error: message,
        }));
      }
    },
    [
      unlockAudioContext,
      jumpToScene,
      pausePlayback,
      generateVoiceForScene,
      recordAudioChange,
      persistCurrentStudioSettings,
      syncAssetSegmentsToServer,
    ]
  );

  const revoiceSingleSegment = useCallback(
    async (
      sceneId: string,
      segmentIndex: number,
      options?: {
        bypassCache?: boolean;
        autoPlayAfter?: boolean;
        forceElevenLabs?: boolean;
      }
    ) => {
      unlockAudioContext();
      if (draftVoiceModeRef.current && !options?.forceElevenLabs) {
        jumpToScene(sceneId, true);
        return;
      }

      const rawTarget = scenesRef.current.find((s) => s.id === sceneId);
      if (!rawTarget) return;
      let target = rawTarget;
      if (
        rawTarget.audioCleared ||
        rawTarget.segments?.[segmentIndex]?.audioCleared
      ) {
        target = {
          ...rawTarget,
          audioCleared: undefined,
          segments: rawTarget.segments?.map((item, idx) =>
            idx === segmentIndex ? { ...item, audioCleared: undefined } : item
          ),
        };
        const updatedScenes = scenesRef.current.map((s) =>
          s.id === sceneId ? target : s
        );
        scenesRef.current = updatedScenes;
        setScenes(updatedScenes);
      }

      const rowKey = `${sceneId}::seg-${segmentIndex}`;
      const seg = target.segments?.[segmentIndex];
      if (!target.segments || target.segments.length === 0 || !seg) {
        const targetVoice = activeVoiceRef.current;
        const targetModel = activeTtsModelRef.current;
        if (!targetVoice || !targetModel) {
          setVoicingStatus((prev) => ({
            ...prev,
            isGenerating: false,
            activeSceneId: null,
            activeSegmentKey: null,
            error: "Seslendirme öncesinde lütfen bir TTS modeli ve ses seçin.",
          }));
          return;
        }
        voicingAbortRef.current?.abort();
        const controller = new AbortController();
        voicingAbortRef.current = controller;
        voiceEpochRef.current += 1;
        const runEpoch = voiceEpochRef.current;
        pausePlayback();
        stopAudioPreview();

        const prevDur = audioAssetsRef.current[sceneId]?.durationSec;
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: true,
          activeSceneId: null,
          activeSegmentKey: rowKey,
          error: null,
        }));

        try {
          const result = await generateVoiceForScene(target, targetVoice, {
            cacheOnly: false,
            bypassCache: options?.bypassCache ?? true,
            preferredModel: activeTtsModelRef.current,
            signal: controller.signal,
            forceElevenLabs: options?.forceElevenLabs,
          });
          if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
            return;
          }
          if (result) {
            const nextMap = {
              ...audioAssetsRef.current,
              [sceneId]: result.asset,
            };
            audioAssetsRef.current = nextMap;
            setAudioAssetsState(nextMap);
            if (options?.forceElevenLabs && draftVoiceModeRef.current) {
              draftVoiceModeRef.current = false;
              draftDurationsRef.current = {};
              setDraftDurationsState({});
              setDraftVoiceModeState(false);
            }
            const scenePos = scenesRef.current.findIndex((s) => s.id === sceneId);
            const subsequentScenes =
              scenePos >= 0 ? Math.max(0, scenesRef.current.length - 1 - scenePos) : 0;
            const deltaSec =
              typeof prevDur === "number"
                ? result.asset.durationSec - prevDur
                : undefined;
            recordAudioChange({
              type: "revoice-segment",
              sceneId: target.id,
              sceneIndex: target.index,
              sceneTitle: target.title,
              segmentIndex: 0,
              segmentLabel: "Tam Sahne Metni",
              newText: target.narration,
              oldDurationSec: prevDur,
              newDurationSec: result.asset.durationSec,
              deltaSec,
              rippleShiftedCount:
                deltaSec !== undefined && Math.abs(deltaSec) >= 0.01
                  ? subsequentScenes
                  : 0,
            });
            persistCurrentStudioSettings(true);
            try {
              await syncAssetSegmentsToServer(sceneId, 0);
            } catch {
              // Non-fatal server sync failure
            }
            if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
              return;
            }
          }
          voicingAbortRef.current = null;
          setVoicingStatus((prev) => ({
            ...prev,
            isGenerating: false,
            activeSceneId: null,
            activeSegmentKey: null,
            error: null,
          }));
        } catch (err: unknown) {
          if (
            voiceEpochRef.current !== runEpoch ||
            (err instanceof DOMException && err.name === "AbortError")
          ) {
            return;
          }
          const message =
            err instanceof Error ? err.message : "Bölüm seslendirilemedi.";
          setVoicingStatus((prev) => ({
            ...prev,
            isGenerating: false,
            activeSceneId: null,
            activeSegmentKey: null,
            error: message,
          }));
        }
        return;
      }

      const targetVoice = activeVoiceRef.current;
      const targetModel = activeTtsModelRef.current;
      if (!targetVoice || !targetModel) {
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          activeSceneId: null,
          activeSegmentKey: null,
          error:
            !targetVoice && !targetModel
              ? "Seslendirme öncesinde lütfen bir TTS modeli ve ses seçin."
              : !targetVoice
                ? "Seslendirme öncesinde lütfen bir ses seçin."
                : "Seslendirme öncesinde lütfen bir TTS modeli seçin.",
        }));
        return;
      }

      voicingAbortRef.current?.abort();
      const controller = new AbortController();
      voicingAbortRef.current = controller;
      voiceEpochRef.current += 1;
      const runEpoch = voiceEpochRef.current;
      pausePlayback();
      stopAudioPreview();

      setVoicingStatus((prev) => ({
        ...prev,
        isGenerating: true,
        completed: 0,
        total: 1,
        activeSceneId: null,
        activeSegmentKey: rowKey,
        error: null,
      }));

      try {
        const ctx = ensureAudioContext();
        const signal = controller.signal;
        const cleanSegText = parseNarrationWithBullets(seg.text).spokenText;
        if (!cleanSegText) {
          throw new Error("Seslendirilecek metin boş olamaz.");
        }

        const segIsArabic = isPureArabicText(cleanSegText);
        const ttsTextPayload = segIsArabic
          ? cleanSegText
          : normalizeNumbersForTts(cleanSegText);
        const verseVoiceId = resolveVerseVoice(targetVoice);
        const defaultSegVoice = segIsArabic ? verseVoiceId : targetVoice;
        const customSegVoice =
          seg.voiceIdOverride?.trim() || target.voiceIdOverride?.trim();
        const segVoice = customSegVoice || defaultSegVoice;
        const segSpeed = normalizeTtsSpeed(
          seg.speedOverride ?? target.speedOverride ?? ttsSpeedRef.current
        );
        const modelToUse = targetModel || DEFAULT_TTS_MODEL;
        const filename = buildDescriptiveAudioFilename(
          target.index,
          segmentIndex,
          cleanSegText
        );
        const legacyFilename = getSegmentAudioFilename(
          target.index,
          segmentIndex
        );
        const bypassCache = options?.bypassCache ?? true;

        const effectiveSegVoice =
          segVoice === ENV_VOICE_ID_TOKEN && serverVoiceIdRef.current
            ? serverVoiceIdRef.current
            : segVoice;
        const segIdbKey = buildSegmentIdbKey(
          modelToUse,
          effectiveSegVoice || segVoice,
          segSpeed,
          ttsTextPayload
        );

        let newSegResult: {
          filename: string;
          wavBytes: Uint8Array;
          mp3Bytes?: Uint8Array;
          decodedBuffer: AudioBuffer;
          gainMultiplier: number;
          cached: boolean;
          source: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
          modelUsed: string;
          voiceId: string;
          speed: number;
          words: ServerWordTiming[];
        } | null = null;

        if (!bypassCache) {
          const serverSlotMatches = sortPreferredSlotFilenames(
            serverAudioFilesRef.current.filter((name) => {
              const slot = parseAudioSlotFromFilename(name);
              return (
                slot !== null &&
                slot.sceneIndex === target.index &&
                slot.segmentIndexZeroBased === segmentIndex
              );
            }),
            filename
          );
          const localHit = await tryLoadLocalSegmentMp3(
            [...serverSlotMatches, filename, legacyFilename],
            cleanSegText,
            ctx,
            computeClipGainMultiplier,
            signal
          );
          if (localHit) {
            const metaVoice = lastGeneratedMetaRef.current[target.id]?.voiceId;
            const resolvedSegLocalVoice =
              (effectiveSegVoice && effectiveSegVoice !== ENV_VOICE_ID_TOKEN
                ? effectiveSegVoice
                : undefined) ||
              serverAudioVoiceByFileRef.current[localHit.filename] ||
              (metaVoice && metaVoice !== "public/audio" && metaVoice !== ENV_VOICE_ID_TOKEN
                ? metaVoice
                : undefined) ||
              serverVoiceIdRef.current ||
              "";
            newSegResult = {
              filename: localHit.filename,
              wavBytes: localHit.wavBytes,
              mp3Bytes: localHit.mp3Bytes,
              decodedBuffer: localHit.decodedBuffer,
              gainMultiplier: localHit.gainMultiplier,
              cached: true,
              source: "local-mp3",
              modelUsed: "local-mp3",
              voiceId: resolvedSegLocalVoice,
              speed:
                serverAudioSpeedByFileRef.current[localHit.filename] ??
                DEFAULT_TTS_SPEED,
              words: localHit.words,
            };
          }
        }

        if (!newSegResult && !bypassCache) {
          const segIdbHit = await readSegmentAudioFromIdb(segIdbKey);
          if (signal.aborted) throw new DOMException("Aborted", "AbortError");
          if (segIdbHit && segIdbHit.rawWav?.byteLength > 44) {
            try {
              const wavBytes = new Uint8Array(segIdbHit.rawWav);
              if (!isPcm16WavSilent(wavBytes)) {
                const decodedChunk = await ctx.decodeAudioData(wavBytes.slice().buffer);
                if (!isAudioBufferSilent(decodedChunk)) {
                  newSegResult = {
                    filename,
                    wavBytes,
                    decodedBuffer: decodedChunk,
                    gainMultiplier: computeClipGainMultiplier(decodedChunk),
                    cached: true,
                    source: "cache-idb",
                    modelUsed: segIdbHit.modelUsed || modelToUse,
                    voiceId: segIdbHit.voiceUsed || effectiveSegVoice,
                    speed: segIdbHit.speedUsed ?? segSpeed,
                    words: Array.isArray(segIdbHit.words) ? segIdbHit.words : [],
                  };
                }
              }
            } catch {
              // Fall through to single API request
            }
          }
        }

        if (!newSegResult) {
          const synthSingleTtsClip = async (payloadText: string) => {
            const response = await fetch("/api/tts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal,
              body: JSON.stringify({
                text: payloadText,
                voiceId: segVoice,
                preferredModel: modelToUse,
                speed: segSpeed,
                cacheOnly: false,
                bypassCache,
              }),
            });

            const payload = (await response.json()) as {
              audioBase64?: string;
              modelUsed?: string;
              voiceId?: string;
              speed?: number;
              words?: ServerWordTiming[];
              cached?: boolean;
              error?: string;
              errorCode?: "QUOTA_EXCEEDED" | "AUTH_ERROR" | "TTS_ERROR";
            };

            if (!response.ok || !payload.audioBase64) {
              const errCode =
                payload.errorCode ||
                (response.status === 429
                  ? "QUOTA_EXCEEDED"
                  : response.status === 401 || response.status === 403
                    ? "AUTH_ERROR"
                    : "TTS_ERROR");
              const rawErrMsg =
                payload.error || "ElevenLabs seslendirme servisi yanıt vermedi.";
              setApiKeyStatus((prev) => ({
                ...prev,
                checked: true,
                lastCallResult:
                  errCode === "QUOTA_EXCEEDED"
                    ? "quota-exceeded"
                    : errCode === "AUTH_ERROR"
                      ? "auth-error"
                      : "error",
                lastUpdatedAt: Date.now(),
                lastErrorMessage: rawErrMsg,
              }));
              throw Object.assign(new Error(rawErrMsg), { errorCode: errCode });
            }

            const wavBytes = base64ToUint8Array(payload.audioBase64);
            const decodedChunk = await ctx.decodeAudioData(wavBytes.slice().buffer);
            const resolvedSegModel = payload.modelUsed || modelToUse;
            const resolvedSegVoice =
              payload.voiceId || effectiveSegVoice || segVoice;
            const resolvedSegSpeed = payload.speed ?? segSpeed;
            const resolvedSegWords = Array.isArray(payload.words)
              ? payload.words
              : [];

            void writeSegmentAudioToIdb({
              key: buildSegmentIdbKey(
                resolvedSegModel,
                resolvedSegVoice,
                resolvedSegSpeed,
                payloadText
              ),
              sceneId: target.id,
              filename,
              rawWav: wavBytes.slice().buffer,
              modelUsed: resolvedSegModel,
              voiceUsed: resolvedSegVoice,
              speedUsed: resolvedSegSpeed,
              words: resolvedSegWords,
              savedAt: Date.now(),
            });

            return {
              wavBytes,
              decodedChunk,
              gainMultiplier: computeClipGainMultiplier(decodedChunk),
              cached: Boolean(payload.cached),
              source: (payload.cached ? "cache-server" : "api-fresh") as
                | "cache-server"
                | "api-fresh",
              modelUsed: resolvedSegModel,
              voiceId: resolvedSegVoice,
              speed: resolvedSegSpeed,
              words: resolvedSegWords,
            };
          };

          const splitPause = splitInternalPauseSegment(
            cleanSegText,
            seg.internalPauseAfterPhrase
          );
          if (splitPause) {
            const p1Text = segIsArabic
              ? splitPause.part1
              : normalizeNumbersForTts(splitPause.part1);
            const p2Text = segIsArabic
              ? splitPause.part2
              : normalizeNumbersForTts(splitPause.part2);
            const r1 = await synthSingleTtsClip(p1Text);
            const r2 = await synthSingleTtsClip(p2Text);
            const subStitched = stitchSegmentedWavs(
              [
                {
                  wavBytes: r1.wavBytes,
                  gainMultiplier: r1.gainMultiplier,
                  pauseAfterSec: splitPause.pauseSec,
                },
                {
                  wavBytes: r2.wavBytes,
                  gainMultiplier: r2.gainMultiplier,
                  pauseAfterSec: 0,
                },
              ],
              splitPause.pauseSec,
              0
            );
            const decodedMerged = await ctx.decodeAudioData(
              subStitched.mergedWav.slice().buffer
            );
            const shiftSubWords = (
              ws: ServerWordTiming[],
              sp: StitchedWavSpan
            ): ServerWordTiming[] =>
              ws.map((w) => ({
                ...w,
                startSec: Math.max(
                  sp.startSec,
                  sp.startSec + (w.startSec - sp.trimStartSec)
                ),
                endSec: Math.min(
                  sp.endSec,
                  Math.max(
                    sp.startSec + 0.02,
                    sp.startSec + (w.endSec - sp.trimStartSec)
                  )
                ),
              }));
            newSegResult = {
              filename,
              wavBytes: subStitched.mergedWav,
              decodedBuffer: decodedMerged,
              gainMultiplier: 1,
              cached: r1.cached && r2.cached,
              source: !r1.cached || !r2.cached ? "api-fresh" : r1.source,
              modelUsed: r1.modelUsed,
              voiceId: r1.voiceId,
              speed: r1.speed,
              words: [
                ...shiftSubWords(r1.words, subStitched.spans[0]),
                ...shiftSubWords(r2.words, subStitched.spans[1]),
              ],
            };
          } else {
            const r = await synthSingleTtsClip(ttsTextPayload);
            newSegResult = {
              filename,
              wavBytes: r.wavBytes,
              decodedBuffer: r.decodedChunk,
              gainMultiplier: r.gainMultiplier,
              cached: r.cached,
              source: r.source,
              modelUsed: r.modelUsed,
              voiceId: r.voiceId,
              speed: r.speed,
              words: r.words,
            };
          }
        }

        if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
          return;
        }

        const existingAsset = audioAssetsRef.current[sceneId];
        const segPauseAfter =
          typeof seg.pauseAfterSec === "number"
            ? seg.pauseAfterSec
            : segIsArabic
              ? 0.45
              : 0.65;

        let nextAsset: SceneAudioAsset;
        let oldSegDurationSec = 0;
        let newSegDurationSec = 0;
        let deltaSec = 0;

        if (
          existingAsset &&
          existingAsset.rawWav.byteLength > 44 &&
          existingAsset.segmentSpans &&
          existingAsset.segmentSpans.length === target.segments.length
        ) {
          const oldTotalRawDur =
            existingAsset.rawDurationSec || existingAsset.audioBuffer.duration;
          const oldSpan = existingAsset.segmentSpans[segmentIndex];
          const oldStartSec =
            typeof oldSpan.startSec === "number"
              ? oldSpan.startSec
              : oldSpan.startProgress * oldTotalRawDur;
          const oldEndSec =
            typeof oldSpan.endSec === "number"
              ? oldSpan.endSec
              : oldSpan.endProgress * oldTotalRawDur;
          oldSegDurationSec = Math.max(0, oldEndSec - oldStartSec);

          const spliced = replaceSegmentInMergedWav({
            existingMergedWav: existingAsset.rawWav,
            oldStartSec,
            oldEndSec,
            newSegInput: {
              wavBytes: newSegResult.wavBytes,
              gainMultiplier: newSegResult.gainMultiplier,
              pauseBeforeSec: seg.pauseBeforeSec,
              pauseAfterSec: segPauseAfter,
              compactInternalPauses: seg.compactInternalPauses,
            },
          });

          const mergedBuffer = await ctx.decodeAudioData(
            spliced.mergedWav.slice().buffer
          );
          if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
            return;
          }

          deltaSec = spliced.deltaSec;
          newSegDurationSec = Math.max(
            0,
            spliced.newSpeechEndSec - spliced.newSpeechStartSec
          );
          const newTotalSec = Math.max(0.01, spliced.totalSec);

          const alignmentWords: TimedWordSpan[] = [];
          const nextSpans: SceneSegmentSpan[] = existingAsset.segmentSpans.map(
            (sp, idx) => {
              const segDef = target.segments![idx];
              if (idx < segmentIndex) {
                const sSec =
                  typeof sp.startSec === "number"
                    ? sp.startSec
                    : sp.startProgress * oldTotalRawDur;
                const eSec =
                  typeof sp.endSec === "number"
                    ? sp.endSec
                    : sp.endProgress * oldTotalRawDur;
                if (sp.wordTimings) alignmentWords.push(...sp.wordTimings);
                return {
                  ...sp,
                  startSec: sSec,
                  endSec: eSec,
                  startProgress: Math.min(1, Math.max(0, sSec / newTotalSec)),
                  endProgress: Math.min(1, Math.max(0, eSec / newTotalSec)),
                };
              }

              if (idx === segmentIndex) {
                const stitchedSpan: StitchedWavSpan = {
                  startSec: spliced.newSpeechStartSec,
                  endSec: spliced.newSpeechEndSec,
                  trimStartSec: spliced.trimStartSec,
                  trimmedRawDurSec: spliced.trimmedRawDurSec,
                };
                const wordTimings = mapSegmentWordsToScene(
                  newSegResult.words,
                  stitchedSpan
                );
                alignmentWords.push(...wordTimings);
                const calibratedEmphasis = calibrateEmphasisWords(
                  segDef.emphasisWords,
                  wordTimings
                );
                return {
                  kind: segDef.kind,
                  text: segDef.text,
                  startSec: spliced.newSpeechStartSec,
                  endSec: spliced.newSpeechEndSec,
                  startProgress: Math.min(
                    1,
                    Math.max(0, spliced.newSpeechStartSec / newTotalSec)
                  ),
                  endProgress: Math.min(
                    1,
                    Math.max(0, spliced.newSpeechEndSec / newTotalSec)
                  ),
                  verseRef: segDef.verseRef,
                  verseArabic: segDef.verseArabic,
                  verseTurkish: segDef.verseTurkish,
                  verseLines: segDef.verseLines,
                  emphasisWords: calibratedEmphasis,
                  wordTimings: wordTimings.length > 0 ? wordTimings : undefined,
                  keepTurkishDock: segDef.keepTurkishDock,
                  visualPhase: segDef.visualPhase,
                  segmentSource: newSegResult.source,
                  speedUsed: newSegResult.speed,
                };
              }

              const prevStartSec =
                typeof sp.startSec === "number"
                  ? sp.startSec
                  : sp.startProgress * oldTotalRawDur;
              const prevEndSec =
                typeof sp.endSec === "number"
                  ? sp.endSec
                  : sp.endProgress * oldTotalRawDur;
              const shiftedStartSec = Math.max(0, prevStartSec + deltaSec);
              const shiftedEndSec = Math.max(
                shiftedStartSec + 0.01,
                prevEndSec + deltaSec
              );
              const shiftedWords = sp.wordTimings?.map((wt) => ({
                ...wt,
                startSec: Math.max(0, wt.startSec + deltaSec),
                endSec: Math.max(0, wt.endSec + deltaSec),
              }));
              if (shiftedWords) alignmentWords.push(...shiftedWords);
              return {
                ...sp,
                startSec: shiftedStartSec,
                endSec: shiftedEndSec,
                startProgress: Math.min(
                  1,
                  Math.max(0, shiftedStartSec / newTotalSec)
                ),
                endProgress: Math.min(
                  1,
                  Math.max(0, shiftedEndSec / newTotalSec)
                ),
                wordTimings: shiftedWords,
              };
            }
          );

          const nextSegmentAudios: SceneSegmentAudioData[] =
            existingAsset.segmentAudios &&
            existingAsset.segmentAudios.length === target.segments.length
              ? existingAsset.segmentAudios.map((sa, idx) =>
                  idx === segmentIndex
                    ? {
                        filename: newSegResult!.filename,
                        wavBytes: newSegResult!.wavBytes,
                        mp3Bytes: newSegResult!.mp3Bytes,
                        source: newSegResult!.source,
                        gainMultiplier: newSegResult!.gainMultiplier,
                        words: newSegResult!.words,
                        modelUsed: newSegResult!.modelUsed,
                        voiceId: newSegResult!.voiceId,
                        speedUsed: newSegResult!.speed,
                      }
                    : sa
                )
              : target.segments.map((_, idx) =>
                  idx === segmentIndex
                    ? {
                        filename: newSegResult!.filename,
                        wavBytes: newSegResult!.wavBytes,
                        mp3Bytes: newSegResult!.mp3Bytes,
                        source: newSegResult!.source,
                        gainMultiplier: newSegResult!.gainMultiplier,
                        words: newSegResult!.words,
                        modelUsed: newSegResult!.modelUsed,
                        voiceId: newSegResult!.voiceId,
                        speedUsed: newSegResult!.speed,
                      }
                    : {
                        filename: getSegmentAudioFilename(target.index, idx),
                        wavBytes: new Uint8Array(0),
                        source: existingAsset.segmentSpans?.[idx]?.segmentSource ?? "cache-idb",
                        ...(!existingAsset.segmentSpans?.[idx]?.segmentSource
                          ? { isPlaceholder: true }
                          : {}),
                      }
                );

          const completedAt = Date.now();
          nextAsset = {
            ...existingAsset,
            rawWav: spliced.mergedWav,
            audioBuffer: mergedBuffer,
            rawDurationSec: mergedBuffer.duration,
            durationSec: mergedBuffer.duration / (existingAsset.playbackRate || 1),
            voicedAt: completedAt,
            fromCache: newSegResult.cached,
            sourceKind: newSegResult.source === "api-fresh" ? "mixed" : existingAsset.sourceKind,
            segmentSpans: nextSpans,
            segmentAudios: nextSegmentAudios,
            alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
          };
        } else {
          const headerView = new DataView(
            newSegResult.wavBytes.buffer,
            newSegResult.wavBytes.byteOffset,
            Math.min(44, newSegResult.wavBytes.byteLength)
          );
          const baseRate =
            newSegResult.wavBytes.byteLength >= 28
              ? headerView.getUint32(24, true) || 24000
              : 24000;
          const globalSpd = normalizeTtsSpeed(ttsSpeedRef.current);

          const siblingInputs = await Promise.all(
            target.segments.map(async (sDef, idx) => {
              if (idx === segmentIndex) {
                return {
                  wavBytes: newSegResult!.wavBytes,
                  gainMultiplier: newSegResult!.gainMultiplier,
                  pauseBeforeSec: sDef.pauseBeforeSec,
                  pauseAfterSec: segPauseAfter,
                  compactInternalPauses: sDef.compactInternalPauses,
                  source: newSegResult!.source,
                  speedUsed: newSegResult!.speed,
                  words: newSegResult!.words,
                  mp3Bytes: newSegResult!.mp3Bytes,
                  isPlaceholder: false,
                };
              }
              const sClean = parseNarrationWithBullets(sDef.text).spokenText;
              const sAr = isPureArabicText(sClean);
              const sPayload = sAr ? sClean : normalizeNumbersForTts(sClean);
              const sVoice =
                sDef.voiceIdOverride?.trim() ||
                target.voiceIdOverride?.trim() ||
                (sAr ? verseVoiceId : targetVoice);
              const effSVoice =
                sVoice === ENV_VOICE_ID_TOKEN && serverVoiceIdRef.current
                  ? serverVoiceIdRef.current
                  : sVoice;
              const sSpd = normalizeTtsSpeed(
                sDef.speedOverride ?? target.speedOverride ?? globalSpd
              );
              const sFilename = buildDescriptiveAudioFilename(
                target.index,
                idx,
                sClean
              );
              const sLegacyFilename = getSegmentAudioFilename(target.index, idx);
              const sServerSlotMatches = sortPreferredSlotFilenames(
                serverAudioFilesRef.current.filter((name) => {
                  const slot = parseAudioSlotFromFilename(name);
                  return (
                    slot !== null &&
                    slot.sceneIndex === target.index &&
                    slot.segmentIndexZeroBased === idx
                  );
                }),
                sFilename
              );
              const sLocal = await tryLoadLocalSegmentMp3(
                [...sServerSlotMatches, sFilename, sLegacyFilename],
                sClean,
                ctx,
                computeClipGainMultiplier,
                signal
              );
              if (sLocal) {
                const sMetaVoice = lastGeneratedMetaRef.current[target.id]?.voiceId;
                const sResolvedVoice =
                  (effSVoice && effSVoice !== ENV_VOICE_ID_TOKEN
                    ? effSVoice
                    : undefined) ||
                  serverAudioVoiceByFileRef.current[sLocal.filename] ||
                  (sMetaVoice && sMetaVoice !== "public/audio" && sMetaVoice !== ENV_VOICE_ID_TOKEN
                    ? sMetaVoice
                    : undefined) ||
                  serverVoiceIdRef.current ||
                  "";
                return {
                  filename: sLocal.filename,
                  wavBytes: sLocal.wavBytes,
                  mp3Bytes: sLocal.mp3Bytes,
                  gainMultiplier: sLocal.gainMultiplier,
                  pauseBeforeSec: sDef.pauseBeforeSec,
                  pauseAfterSec:
                    typeof sDef.pauseAfterSec === "number"
                      ? sDef.pauseAfterSec
                      : sAr
                        ? 0.45
                        : 0.65,
                  compactInternalPauses: sDef.compactInternalPauses,
                  source: "local-mp3" as const,
                  voiceId: sResolvedVoice,
                  speedUsed: sSpd,
                  words: sLocal.words,
                  isPlaceholder: false,
                };
              }
              const sIdb = await readSegmentAudioFromIdb(
                buildSegmentIdbKey(modelToUse, effSVoice || sVoice, sSpd, sPayload)
              );
              if (sIdb && sIdb.rawWav?.byteLength > 44) {
                try {
                  const wBytes = new Uint8Array(sIdb.rawWav);
                  if (!isPcm16WavSilent(wBytes)) {
                    const dBuf = await ctx.decodeAudioData(wBytes.slice().buffer);
                    if (!isAudioBufferSilent(dBuf)) {
                      return {
                        wavBytes: wBytes,
                        gainMultiplier: computeClipGainMultiplier(dBuf),
                        pauseBeforeSec: sDef.pauseBeforeSec,
                        pauseAfterSec:
                          typeof sDef.pauseAfterSec === "number"
                            ? sDef.pauseAfterSec
                            : sAr
                              ? 0.45
                              : 0.65,
                        compactInternalPauses: sDef.compactInternalPauses,
                        source: "cache-idb" as const,
                        speedUsed: sIdb.speedUsed ?? sSpd,
                        words: Array.isArray(sIdb.words) ? sIdb.words : [],
                        isPlaceholder: false,
                      };
                    }
                  }
                } catch {
                  // Ignore corrupted segment IDB record
                }
              }
              const estDur = Math.max(
                0.5,
                Math.max(1, sPayload.length) / (TARGET_CHARS_PER_SEC * sSpd)
              );
              return {
                wavBytes: createSilenceWav(estDur, baseRate),
                gainMultiplier: 1,
                pauseBeforeSec: sDef.pauseBeforeSec,
                pauseAfterSec:
                  typeof sDef.pauseAfterSec === "number"
                    ? sDef.pauseAfterSec
                    : sAr
                      ? 0.45
                      : 0.65,
                compactInternalPauses: false,
                source: undefined,
                speedUsed: sSpd,
                words: [] as ServerWordTiming[],
                isPlaceholder: true,
              };
            })
          );

          const lastSegPause =
            target.segments[target.segments.length - 1]?.pauseAfterSec;
          const trailingPauseSec =
            typeof lastSegPause === "number" ? lastSegPause : 1.0;

          const stitched = stitchSegmentedWavs(
            siblingInputs.map((s) => ({
              wavBytes: s.wavBytes,
              gainMultiplier: s.gainMultiplier,
              pauseBeforeSec: s.pauseBeforeSec,
              pauseAfterSec: s.pauseAfterSec,
              compactInternalPauses: s.compactInternalPauses,
            })),
            0.45,
            trailingPauseSec
          );
          const mergedBuffer = await ctx.decodeAudioData(
            stitched.mergedWav.slice().buffer
          );
          const totalSec = Math.max(0.01, stitched.totalSec);
          const alignmentWords: TimedWordSpan[] = [];
          const nextSpans: SceneSegmentSpan[] = stitched.spans.map((sp, idx) => {
            const segDef = target.segments![idx];
            const wordTimings = mapSegmentWordsToScene(
              siblingInputs[idx].words,
              sp
            );
            alignmentWords.push(...wordTimings);
            return {
              kind: segDef.kind,
              text: segDef.text,
              startSec: sp.startSec,
              endSec: sp.endSec,
              startProgress: sp.startSec / totalSec,
              endProgress: sp.endSec / totalSec,
              verseRef: segDef.verseRef,
              verseArabic: segDef.verseArabic,
              verseTurkish: segDef.verseTurkish,
              verseLines: segDef.verseLines,
              emphasisWords: calibrateEmphasisWords(
                segDef.emphasisWords,
                wordTimings
              ),
              wordTimings: wordTimings.length > 0 ? wordTimings : undefined,
              keepTurkishDock: segDef.keepTurkishDock,
              visualPhase: segDef.visualPhase,
              segmentSource: siblingInputs[idx].source,
              speedUsed: siblingInputs[idx].speedUsed,
            };
          });

          const targetSpan = stitched.spans[segmentIndex];
          newSegDurationSec = targetSpan
            ? Math.max(0, targetSpan.endSec - targetSpan.startSec)
            : newSegResult.decodedBuffer.duration;
          const estOld = Math.max(
            0.5,
            Math.max(1, ttsTextPayload.length) / (TARGET_CHARS_PER_SEC * segSpeed)
          );
          oldSegDurationSec = estOld;
          deltaSec = newSegDurationSec - estOld;

          const completedAt = Date.now();
          nextAsset = {
            rawWav: stitched.mergedWav,
            audioBuffer: mergedBuffer,
            rawDurationSec: mergedBuffer.duration,
            playbackRate: 1,
            gainMultiplier: 1,
            durationSec: mergedBuffer.duration,
            modelUsed: newSegResult.modelUsed,
            voiceUsed: newSegResult.voiceId,
            speedUsed: segSpeed,
            voicedAt: completedAt,
            fromCache: newSegResult.cached,
            sourceKind: newSegResult.source === "api-fresh" ? "mixed" : "cache-idb",
            segmentSpans: nextSpans,
            segmentAudios: siblingInputs.map((si, idx) => ({
              filename:
                ("filename" in si && typeof si.filename === "string"
                  ? si.filename
                  : undefined) ||
                buildDescriptiveAudioFilename(
                  target.index,
                  idx,
                  parseNarrationWithBullets(target.segments![idx].text || "")
                    .spokenText ||
                    target.segments![idx].text ||
                    ""
                ),
              wavBytes: si.isPlaceholder ? new Uint8Array(0) : si.wavBytes,
              mp3Bytes: si.isPlaceholder ? undefined : si.mp3Bytes,
              source: si.source ?? "cache-idb",
              ...("voiceId" in si && typeof si.voiceId === "string" && si.voiceId
                ? { voiceId: si.voiceId }
                : idx === segmentIndex && newSegResult?.voiceId
                  ? { voiceId: newSegResult.voiceId }
                  : {}),
              speedUsed: si.speedUsed,
              ...(si.isPlaceholder ? { isPlaceholder: true } : {}),
              gainMultiplier: si.gainMultiplier,
              words: si.words,
            })),
            alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
          };
        }

        const sig = buildAudioSignature(target, targetVoice, modelToUse);
        assetsBySignatureRef.current[sig] = nextAsset;
        const nextMap = {
          ...audioAssetsRef.current,
          [sceneId]: nextAsset,
        };
        audioAssetsRef.current = nextMap;
        setAudioAssetsState(nextMap);
        if (options?.forceElevenLabs && draftVoiceModeRef.current) {
          draftVoiceModeRef.current = false;
          draftDurationsRef.current = {};
          setDraftDurationsState({});
          setDraftVoiceModeState(false);
        }

        const completedAt = Date.now();
        const totalSegs = target.segments.length;
        const freshCount = (nextAsset.segmentSpans || []).filter(
          (s) => s.segmentSource === "api-fresh"
        ).length;
        setSceneVoiceDiagnostics((prev) => ({
          ...prev,
          [sceneId]: {
            source:
              newSegResult!.source === "api-fresh"
                ? totalSegs === 1
                  ? "api-fresh"
                  : "mixed"
                : prev[sceneId]?.source && prev[sceneId]?.source !== "voicing"
                  ? prev[sceneId].source
                  : "cache-idb",
            modelUsed: nextAsset.modelUsed,
            voiceUsed: nextAsset.voiceUsed,
            totalSegments: totalSegs,
            apiSegments: Math.max(freshCount, newSegResult!.source === "api-fresh" ? 1 : 0),
            cachedSegments: Math.max(0, totalSegs - Math.max(freshCount, newSegResult!.source === "api-fresh" ? 1 : 0)),
            durationSec: nextAsset.durationSec,
            updatedAt: completedAt,
          },
        }));

        if (!newSegResult.cached) {
          setApiKeyStatus((prev) => ({
            ...prev,
            checked: true,
            apiKeyConfigured: true,
            voiceIdConfigured: true,
            lastCallResult: "ok",
            lastModelUsed: newSegResult!.modelUsed,
            lastUpdatedAt: completedAt,
            lastErrorMessage: null,
          }));
          void refreshApiStatus();
        }

        if (Math.abs(deltaSec) >= 0.001) {
          const segOffsetKey = `${sceneId}::seg-${segmentIndex}`;
          const prevSegOffset =
            timingOffsetsRef.current.segmentOffsetsSec[segOffsetKey] ?? 0;
          const prevSceneOffset =
            timingOffsetsRef.current.sceneOffsetsSec[sceneId] ?? 0;
          timingOffsetsRef.current = {
            ...timingOffsetsRef.current,
            segmentOffsetsSec: {
              ...timingOffsetsRef.current.segmentOffsetsSec,
              [segOffsetKey]:
                Math.round((prevSegOffset + deltaSec) * 1000) / 1000,
            },
            sceneOffsetsSec: {
              ...timingOffsetsRef.current.sceneOffsetsSec,
              [sceneId]: Math.round((prevSceneOffset + deltaSec) * 1000) / 1000,
            },
          };
          setSavedTimingState(timingOffsetsRef.current);
        }

        const allSpansHaveSource =
          nextAsset.segmentSpans?.every((sp) => Boolean(sp.segmentSource)) ?? false;
        if (allSpansHaveSource) {
          lastGeneratedMetaRef.current[sceneId] = {
            signature: sig,
            voiceId: nextAsset.voiceUsed,
            modelUsed: nextAsset.modelUsed,
            speedUsed: nextAsset.speedUsed,
          };
          pendingRowRevoiceScenesRef.current.delete(sceneId);
        }
        persistCurrentStudioSettings(true);
        const hasNoPlaceholders =
          !nextAsset.segmentAudios?.some(
            (sa) =>
              sa.isPlaceholder ||
              (sa.wavBytes.byteLength > 44 && isPcm16WavSilent(sa.wavBytes))
          );
        if (
          nextAsset.sourceKind !== "local-mp3" &&
          allSpansHaveSource &&
          hasNoPlaceholders &&
          !isAudioBufferSilent(nextAsset.audioBuffer)
        ) {
          void writeSceneAudioToIdb({
            signature: sig,
            rawWav: nextAsset.rawWav.slice().buffer,
            rawDurationSec: nextAsset.rawDurationSec,
            playbackRate: nextAsset.playbackRate,
            gainMultiplier: nextAsset.gainMultiplier,
            durationSec: nextAsset.durationSec,
            modelUsed: nextAsset.modelUsed,
            voiceUsed: nextAsset.voiceUsed,
            speedUsed: nextAsset.speedUsed,
            segmentSpans: nextAsset.segmentSpans,
            segmentAudios: nextAsset.segmentAudios?.map((sa) => ({
              filename: sa.filename,
              wavBytes: sa.wavBytes.slice().buffer,
              mp3Bytes: sa.mp3Bytes ? sa.mp3Bytes.slice().buffer : undefined,
              source: sa.source,
              ...(sa.isPlaceholder ? { isPlaceholder: true } : {}),
            })),
            alignmentWords: nextAsset.alignmentWords,
            savedAt: completedAt,
          });
        }

        const scenePos = scenesRef.current.findIndex((s) => s.id === sceneId);
        const subsequentScenes =
          scenePos >= 0 ? Math.max(0, scenesRef.current.length - 1 - scenePos) : 0;
        const subsequentSegs = Math.max(0, target.segments.length - 1 - segmentIndex);
        recordAudioChange({
          type: "revoice-segment",
          sceneId: target.id,
          sceneIndex: target.index,
          sceneTitle: target.title,
          segmentIndex,
          segmentLabel: seg.verseRef || seg.visualPhase || `Bölüm ${segmentIndex + 1}`,
          newText: seg.text,
          oldDurationSec: oldSegDurationSec,
          newDurationSec: newSegDurationSec,
          deltaSec,
          rippleShiftedCount:
            Math.abs(deltaSec) >= 0.01 ? subsequentSegs + subsequentScenes : 0,
        });
        persistCurrentStudioSettings(true);
        try {
          await syncAssetSegmentsToServer(sceneId, segmentIndex);
        } catch {
          // Non-fatal server sync failure
        }
        if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
          return;
        }

        voicingAbortRef.current = null;
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          completed: 1,
          total: 1,
          activeSceneId: null,
          activeSegmentKey: null,
          error: null,
        }));

        if (options?.autoPlayAfter) {
          requestAnimationFrame(() => {
            if (voiceEpochRef.current === runEpoch) {
              jumpToScene(sceneId, true);
            }
          });
        }
      } catch (err: unknown) {
        if (
          voiceEpochRef.current !== runEpoch ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        const message =
          err instanceof Error ? err.message : "Parça seslendirilemedi.";
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          activeSceneId: null,
          activeSegmentKey: null,
          error: message,
        }));
      }
    },
    [
      unlockAudioContext,
      jumpToScene,
      pausePlayback,
      stopAudioPreview,
      ensureAudioContext,
      buildAudioSignature,
      refreshApiStatus,
      persistCurrentStudioSettings,
      generateVoiceForScene,
      recordAudioChange,
      syncAssetSegmentsToServer,
    ]
  );

  const updateSceneNarration = useCallback(
    (sceneId: string, text: string) => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      const changed = existing ? existing.narration !== text : true;
      const oldText = existing?.narration;
      const spokenSubtitle = parseNarrationWithBullets(text).spokenText;
      const hadAudioBeforeEdit = Boolean(
        changed &&
          (audioAssetsRef.current[sceneId] ||
            lastGeneratedMetaRef.current[sceneId] ||
            timingOffsetsRef.current.sceneDurationsSec[sceneId] !== undefined ||
            timingOffsetsRef.current.segmentSpansByScene[sceneId] !== undefined ||
            (existing && !existing.audioCleared))
      );
      const nextScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              narration: text,
              subtitleText: spokenSubtitle,
              segments: undefined,
              ...(changed ? { audioCleared: true } : {}),
            }
          : s
      );
      scenesRef.current = nextScenes;
      setScenes(nextScenes);
      if (changed) {
        stopAudioPreview();
        const lastMeta = lastGeneratedMetaRef.current[sceneId];
        if (existing) {
          const activeV = activeVoiceRef.current || DEFAULT_VOICE_ID;
          const activeM = activeTtsModelRef.current || DEFAULT_TTS_MODEL;
          const oldSig = buildAudioSignature(existing, activeV, activeM);
          delete assetsBySignatureRef.current[oldSig];
          void deleteSceneAudioFromIdb(oldSig);
        }
        if (lastMeta?.signature) {
          delete assetsBySignatureRef.current[lastMeta.signature];
          void deleteSceneAudioFromIdb(lastMeta.signature);
        }
        void deleteSegmentAudiosFromIdb({ sceneId });
        delete lastGeneratedMetaRef.current[sceneId];
        pendingRowRevoiceScenesRef.current.add(sceneId);

        const nextSceneDurations = {
          ...timingOffsetsRef.current.sceneDurationsSec,
        };
        delete nextSceneDurations[sceneId];
        const nextSegSpans = {
          ...timingOffsetsRef.current.segmentSpansByScene,
        };
        delete nextSegSpans[sceneId];
        timingOffsetsRef.current = {
          ...timingOffsetsRef.current,
          sceneDurationsSec: nextSceneDurations,
          segmentSpansByScene: nextSegSpans,
        };
        setSavedTimingState(timingOffsetsRef.current);

        if (audioAssetsRef.current[sceneId]) {
          const next = { ...audioAssetsRef.current };
          delete next[sceneId];
          audioAssetsRef.current = next;
          setAudioAssetsState(next);
        }
        if (draftDurationsRef.current[sceneId] !== undefined) {
          const nextDraft = { ...draftDurationsRef.current };
          delete nextDraft[sceneId];
          draftDurationsRef.current = nextDraft;
          setDraftDurationsState(nextDraft);
        }
        setSceneVoiceDiagnostics((prev) => {
          if (!prev[sceneId]) return prev;
          const next = { ...prev };
          delete next[sceneId];
          return next;
        });
        if (existing) {
          recordAudioChange({
            type: "edit-text",
            sceneId: existing.id,
            sceneIndex: existing.index,
            sceneTitle: existing.title,
            oldText,
            newText: text,
          });
        }
        drawFrameAt(currentTimeRef.current);
        persistCurrentStudioSettings(true);
        if (hadAudioBeforeEdit) {
          void reconcileServerAudioFiles();
        }
      }
    },
    [
      stopAudioPreview,
      buildAudioSignature,
      drawFrameAt,
      persistCurrentStudioSettings,
      recordAudioChange,
      reconcileServerAudioFiles,
    ]
  );

  const updateSegmentNarration = useCallback(
    (sceneId: string, segmentIndex: number, text: string) => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      if (!existing?.segments || !existing.segments[segmentIndex]) {
        updateSceneNarration(sceneId, text);
        return;
      }
      const oldSeg = existing.segments[segmentIndex];
      const changed = oldSeg.text !== text;
      const nextSegments = existing.segments.map((seg, idx) =>
        idx === segmentIndex
          ? {
              ...seg,
              text,
              ...(changed ? { audioCleared: true } : {}),
            }
          : seg
      );
      const allCleared = nextSegments.every((seg) => Boolean(seg.audioCleared));
      const { narration: nextNarration, subtitleText: nextSubtitle } =
        buildSceneNarrationFromSegments(nextSegments);

      const nextScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              narration: nextNarration,
              subtitleText: nextSubtitle,
              ...(allCleared ? { audioCleared: true } : { audioCleared: undefined }),
              segments: nextSegments,
            }
          : s
      );
      scenesRef.current = nextScenes;
      setScenes(nextScenes);

      if (changed) {
        stopAudioPreview();
        const existingAsset = audioAssetsRef.current[sceneId];
        const lastMeta = lastGeneratedMetaRef.current[sceneId];
        const activeV = activeVoiceRef.current || DEFAULT_VOICE_ID;
        const activeM = activeTtsModelRef.current || DEFAULT_TTS_MODEL;
        const oldSig = buildAudioSignature(existing, activeV, activeM);
        delete assetsBySignatureRef.current[oldSig];
        void deleteSceneAudioFromIdb(oldSig);
        if (lastMeta?.signature && lastMeta.signature !== oldSig) {
          delete assetsBySignatureRef.current[lastMeta.signature];
          void deleteSceneAudioFromIdb(lastMeta.signature);
        }
        const filename = getSegmentAudioFilename(existing.index, segmentIndex);
        const existingSegFilename = existingAsset?.segmentAudios?.[segmentIndex]?.filename;
        const oldDescriptiveFilename = buildDescriptiveAudioFilename(
          existing.index,
          segmentIndex,
          parseNarrationWithBullets(oldSeg.text || "").spokenText || oldSeg.text || ""
        );
        void deleteSegmentAudiosFromIdb({ sceneId, filename });
        if (existingSegFilename && existingSegFilename !== filename) {
          void deleteSegmentAudiosFromIdb({ sceneId, filename: existingSegFilename });
        }
        if (
          oldDescriptiveFilename !== filename &&
          oldDescriptiveFilename !== existingSegFilename
        ) {
          void deleteSegmentAudiosFromIdb({
            sceneId,
            filename: oldDescriptiveFilename,
          });
        }

        delete lastGeneratedMetaRef.current[sceneId];
        pendingRowRevoiceScenesRef.current.add(sceneId);

        const nextSceneDurations = {
          ...timingOffsetsRef.current.sceneDurationsSec,
        };
        delete nextSceneDurations[sceneId];
        const nextSegSpans = {
          ...timingOffsetsRef.current.segmentSpansByScene,
        };
        delete nextSegSpans[sceneId];
        timingOffsetsRef.current = {
          ...timingOffsetsRef.current,
          sceneDurationsSec: nextSceneDurations,
          segmentSpansByScene: nextSegSpans,
        };
        setSavedTimingState(timingOffsetsRef.current);

        const otherHasVoice = Boolean(
          !allCleared &&
            existingAsset &&
            nextSegments.some(
              (seg, idx) =>
                idx !== segmentIndex &&
                !seg.audioCleared &&
                Boolean(
                  existingAsset.segmentSpans?.[idx]?.segmentSource ||
                    (existingAsset.segmentAudios?.[idx] &&
                      !existingAsset.segmentAudios[idx].isPlaceholder &&
                      existingAsset.segmentAudios[idx].wavBytes?.byteLength > 44)
                )
            )
        );

        if (
          otherHasVoice &&
          existingAsset &&
          existingAsset.rawWav.byteLength > 44 &&
          existingAsset.segmentSpans &&
          existingAsset.segmentSpans.length === existing.segments.length
        ) {
          const mutationEpoch =
            (sceneAudioMutationSeqRef.current[sceneId] || 0) + 1;
          sceneAudioMutationSeqRef.current[sceneId] = mutationEpoch;
          const oldRawDur = Math.max(
            0.01,
            existingAsset.rawDurationSec || existingAsset.audioBuffer.duration
          );
          const spans = existingAsset.segmentSpans;
          const delSpan = spans[segmentIndex];
          const spanStart =
            typeof delSpan.startSec === "number"
              ? delSpan.startSec
              : delSpan.startProgress * oldRawDur;
          const spanEnd =
            typeof delSpan.endSec === "number"
              ? delSpan.endSec
              : delSpan.endProgress * oldRawDur;

          let delStartSec = spanStart;
          let delEndSec = spanEnd;
          if (spanEnd - spanStart < 0.01) {
            delEndSec = delStartSec;
          } else if (segmentIndex < spans.length - 1) {
            const nextSpan = spans[segmentIndex + 1];
            const nextStart =
              typeof nextSpan.startSec === "number"
                ? nextSpan.startSec
                : nextSpan.startProgress * oldRawDur;
            delEndSec = Math.max(spanEnd, nextStart);
          } else if (segmentIndex > 0) {
            const prevSpan = spans[segmentIndex - 1];
            const prevEnd =
              typeof prevSpan.endSec === "number"
                ? prevSpan.endSec
                : prevSpan.endProgress * oldRawDur;
            delStartSec = Math.min(spanStart, prevEnd);
          }

          const spliced = replaceSegmentInMergedWav({
            existingMergedWav: existingAsset.rawWav,
            oldStartSec: delStartSec,
            oldEndSec: delEndSec,
            newSegInput: {
              wavBytes: new Uint8Array(0),
              gainMultiplier: 1,
            },
          });

          const deltaSec = spliced.deltaSec;
          const newTotalSec = Math.max(0.01, spliced.totalSec);
          const alignmentWords: TimedWordSpan[] = [];
          const nextSpans: SceneSegmentSpan[] = spans.map((sp, idx) => {
            if (idx === segmentIndex) {
              const gapSec = Math.max(0, Math.min(newTotalSec, delStartSec));
              return {
                ...sp,
                text,
                startSec: gapSec,
                endSec: gapSec,
                startProgress: gapSec / newTotalSec,
                endProgress: gapSec / newTotalSec,
                wordTimings: undefined,
                segmentSource: undefined,
              };
            }
            const prevS =
              typeof sp.startSec === "number"
                ? sp.startSec
                : sp.startProgress * oldRawDur;
            const prevE =
              typeof sp.endSec === "number"
                ? sp.endSec
                : sp.endProgress * oldRawDur;
            const shift = idx > segmentIndex ? deltaSec : 0;
            const nextS = Math.max(0, Math.min(newTotalSec, prevS + shift));
            const nextE = Math.max(nextS, Math.min(newTotalSec, prevE + shift));
            const shiftedWords = sp.wordTimings?.map((wt) => ({
              ...wt,
              startSec: Math.max(0, wt.startSec + shift),
              endSec: Math.max(0, wt.endSec + shift),
            }));
            if (shiftedWords) alignmentWords.push(...shiftedWords);
            return {
              ...sp,
              startSec: nextS,
              endSec: nextE,
              startProgress: nextS / newTotalSec,
              endProgress: nextE / newTotalSec,
              wordTimings: shiftedWords,
            };
          });

          const nextSegmentAudios: SceneSegmentAudioData[] =
            existingAsset.segmentAudios &&
            existingAsset.segmentAudios.length === existing.segments.length
              ? existingAsset.segmentAudios.map((sa, idx) =>
                  idx === segmentIndex
                    ? {
                        filename,
                        wavBytes: new Uint8Array(0),
                        source: "cache-idb",
                        isPlaceholder: true,
                      }
                    : sa
                )
              : existing.segments.map((_, idx) => ({
                  filename: getSegmentAudioFilename(existing.index, idx),
                  wavBytes: new Uint8Array(0),
                  source:
                    idx === segmentIndex
                      ? "cache-idb"
                      : nextSpans[idx]?.segmentSource ?? "cache-idb",
                  ...(idx === segmentIndex ? { isPlaceholder: true } : {}),
                }));

          const updatedAsset: SceneAudioAsset = {
            ...existingAsset,
            rawWav: spliced.mergedWav,
            rawDurationSec: newTotalSec,
            durationSec: newTotalSec / (existingAsset.playbackRate || 1),
            segmentSpans: nextSpans,
            segmentAudios: nextSegmentAudios,
            alignmentWords:
              alignmentWords.length > 0 ? alignmentWords : undefined,
          };

          const nextMap = {
            ...audioAssetsRef.current,
            [sceneId]: updatedAsset,
          };
          audioAssetsRef.current = nextMap;
          setAudioAssetsState(nextMap);

          if (spliced.mergedWav.byteLength > 44) {
            try {
              const ctx = ensureAudioContext();
              void ctx
                .decodeAudioData(spliced.mergedWav.slice().buffer)
                .then((decodedBuf) => {
                  if (
                    sceneAudioMutationSeqRef.current[sceneId] !== mutationEpoch
                  ) {
                    return;
                  }
                  const cur = audioAssetsRef.current[sceneId];
                  if (!cur) return;
                  const patchedAsset: SceneAudioAsset = {
                    ...cur,
                    audioBuffer: decodedBuf,
                    rawDurationSec: decodedBuf.duration,
                    durationSec: decodedBuf.duration / (cur.playbackRate || 1),
                  };
                  const latestMap = {
                    ...audioAssetsRef.current,
                    [sceneId]: patchedAsset,
                  };
                  audioAssetsRef.current = latestMap;
                  setAudioAssetsState(latestMap);
                })
                .catch(() => undefined);
            } catch {
              // Ignore decode error
            }
          }
        } else {
          if (audioAssetsRef.current[sceneId]) {
            const next = { ...audioAssetsRef.current };
            delete next[sceneId];
            audioAssetsRef.current = next;
            setAudioAssetsState(next);
          }
          if (draftDurationsRef.current[sceneId] !== undefined) {
            const nextDraft = { ...draftDurationsRef.current };
            delete nextDraft[sceneId];
            draftDurationsRef.current = nextDraft;
            setDraftDurationsState(nextDraft);
          }
          setSceneVoiceDiagnostics((prev) => {
            if (!prev[sceneId]) return prev;
            const next = { ...prev };
            delete next[sceneId];
            return next;
          });
        }

        recordAudioChange({
          type: "edit-text",
          sceneId: existing.id,
          sceneIndex: existing.index,
          sceneTitle: existing.title,
          segmentIndex,
          segmentLabel:
            oldSeg.customLabel ||
            oldSeg.verseRef ||
            oldSeg.visualPhase ||
            `Bölüm ${segmentIndex + 1}`,
          oldText: oldSeg.text,
          newText: text,
        });
        const { flat: updatedFlat } = getFlatSegmentTimeline();
        const editedFlatEntry = updatedFlat.find(
          (item) =>
            item.scene.id === sceneId && item.segmentIndex === segmentIndex
        );
        const curSceneHit = findSceneAtTimeLive(currentTimeRef.current);
        if (
          editedFlatEntry &&
          (selectedSegmentAnchorRef.current?.sceneId === sceneId &&
          selectedSegmentAnchorRef.current?.segmentIndex === segmentIndex ||
            curSceneHit.entry.scene.id === sceneId)
        ) {
          setSelectedSegmentAnchor({
            sceneId,
            segmentIndex,
            startSec: editedFlatEntry.startSec,
          });
          currentTimeRef.current = editedFlatEntry.startSec;
          lastSelfDrawnTimeRef.current = editedFlatEntry.startSec;
          setCurrentTime(editedFlatEntry.startSec);
        }

        drawFrameAt(currentTimeRef.current);
        persistCurrentStudioSettings(true);
        void enqueueServerSyncTask(async () => {
          try {
            await fetch("/api/audio/delete-files", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ filenames: [filename] }),
            });
            void refreshApiStatus();
          } catch {
            // Non-fatal
          }
        });
      }
    },
    [
      stopAudioPreview,
      updateSceneNarration,
      buildAudioSignature,
      ensureAudioContext,
      getFlatSegmentTimeline,
      findSceneAtTimeLive,
      setSelectedSegmentAnchor,
      drawFrameAt,
      persistCurrentStudioSettings,
      recordAudioChange,
      enqueueServerSyncTask,
      refreshApiStatus,
    ]
  );

  const insertSegmentAfter = useCallback(
    (sceneId: string, afterSegmentIndex: number): number | null => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      if (!existing) return null;

      const hadSegmentsArray = Boolean(
        existing.segments && existing.segments.length > 0
      );
      const baseSegments: NarrationSegment[] = hadSegmentsArray
        ? existing.segments!.map((seg) => ({ ...seg }))
        : [
            {
              kind: "narrator",
              text: existing.narration,
              customLabel: "Tam Sahne Metni",
              visualPhase: `s${existing.index}-bolum-1`,
            },
          ];

      const clampedAfter = Math.max(
        0,
        Math.min(baseSegments.length - 1, afterSegmentIndex)
      );
      const insertIndex = clampedAfter + 1;
      const prevSeg = baseSegments[clampedAfter];
      const { customLabel, visualPhase } = buildInsertedSegmentMeta(
        prevSeg,
        clampedAfter,
        baseSegments,
        existing.index
      );

      const newSegment: NarrationSegment = {
        kind: "narrator",
        text: "",
        customLabel,
        visualPhase,
      };

      const nextSegments = [
        ...baseSegments.slice(0, insertIndex),
        newSegment,
        ...baseSegments.slice(insertIndex),
      ];
      const { narration: nextNarration, subtitleText: nextSubtitle } =
        buildSceneNarrationFromSegments(nextSegments);

      const nextScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              narration: nextNarration,
              subtitleText: nextSubtitle,
              segments: nextSegments,
            }
          : s
      );
      scenesRef.current = nextScenes;
      setScenes(nextScenes);

      stopAudioPreview();
      delete lastGeneratedMetaRef.current[sceneId];
      pendingRowRevoiceScenesRef.current.add(sceneId);

      // Shift persisted segment timing offsets above insertIndex
      const nextSegOffsets: Record<string, number> = {};
      const segPrefix = `${sceneId}::seg-`;
      for (const [key, val] of Object.entries(
        timingOffsetsRef.current.segmentOffsetsSec
      )) {
        if (!key.startsWith(segPrefix)) {
          nextSegOffsets[key] = val;
          continue;
        }
        const oldIdx = Number(key.slice(segPrefix.length));
        if (Number.isInteger(oldIdx) && oldIdx >= insertIndex) {
          nextSegOffsets[`${segPrefix}${oldIdx + 1}`] = val;
        } else {
          nextSegOffsets[key] = val;
        }
      }
      const nextSceneDurationsInsert = {
        ...timingOffsetsRef.current.sceneDurationsSec,
      };
      delete nextSceneDurationsInsert[sceneId];
      const nextSegSpansInsert = {
        ...timingOffsetsRef.current.segmentSpansByScene,
      };
      delete nextSegSpansInsert[sceneId];
      timingOffsetsRef.current = {
        ...timingOffsetsRef.current,
        segmentOffsetsSec: nextSegOffsets,
        sceneDurationsSec: nextSceneDurationsInsert,
        segmentSpansByScene: nextSegSpansInsert,
      };
      setSavedTimingState(timingOffsetsRef.current);

      const existingAsset = audioAssetsRef.current[sceneId];
      if (existingAsset && existingAsset.rawWav.byteLength > 44) {
        const rawDur = Math.max(
          0.01,
          existingAsset.rawDurationSec || existingAsset.audioBuffer.duration
        );
        const oldSpans: SceneSegmentSpan[] =
          existingAsset.segmentSpans &&
          existingAsset.segmentSpans.length === baseSegments.length
            ? existingAsset.segmentSpans
            : [
                {
                  kind: baseSegments[0].kind,
                  text: baseSegments[0].text,
                  startProgress: 0,
                  endProgress: Math.max(0.01, (rawDur - 0.5) / rawDur),
                  startSec: 0,
                  endSec: Math.max(0, rawDur - 0.5),
                  visualPhase: baseSegments[0].visualPhase,
                  segmentSource:
                    existingAsset.segmentAudios?.[0]?.source ??
                    (existingAsset.sourceKind === "local-mp3"
                      ? "local-mp3"
                      : "cache-idb"),
                  speedUsed: existingAsset.speedUsed,
                },
              ];

        const prevSpan = oldSpans[clampedAfter];
        const nextSpan = oldSpans[clampedAfter + 1];
        const prevEndSec =
          typeof prevSpan?.endSec === "number"
            ? prevSpan.endSec
            : (prevSpan?.endProgress ?? 0) * rawDur;
        const nextStartSec = nextSpan
          ? typeof nextSpan.startSec === "number"
            ? nextSpan.startSec
            : nextSpan.startProgress * rawDur
          : rawDur;
        const midGapSec = nextSpan
          ? Math.max(prevEndSec, Math.min(nextStartSec, (prevEndSec + nextStartSec) * 0.5))
          : Math.min(rawDur, prevEndSec + Math.min(0.45, Math.max(0, (rawDur - prevEndSec) * 0.45)));

        const insertedSpan: SceneSegmentSpan = {
          kind: "narrator",
          text: "",
          startProgress: midGapSec / rawDur,
          endProgress: midGapSec / rawDur,
          startSec: midGapSec,
          endSec: midGapSec,
          visualPhase,
          segmentSource: undefined,
        };

        const nextSpans = [
          ...oldSpans.slice(0, insertIndex),
          insertedSpan,
          ...oldSpans.slice(insertIndex),
        ];

        const baseSegAudios: SceneSegmentAudioData[] =
          existingAsset.segmentAudios &&
          existingAsset.segmentAudios.length === baseSegments.length
            ? existingAsset.segmentAudios
            : baseSegments.map((_, idx) => ({
                filename: getSegmentAudioFilename(existing.index, idx),
                wavBytes: idx === 0 && !hadSegmentsArray ? existingAsset.rawWav : new Uint8Array(0),
                source:
                  existingAsset.sourceKind === "local-mp3"
                    ? "local-mp3"
                    : "cache-idb",
              }));

        const insertedAudioPlaceholder: SceneSegmentAudioData = {
          filename: getSegmentAudioFilename(existing.index, insertIndex),
          wavBytes: new Uint8Array(0),
          source: "cache-idb",
          isPlaceholder: true,
        };

        const nextSegAudios = [
          ...baseSegAudios.slice(0, insertIndex),
          insertedAudioPlaceholder,
          ...baseSegAudios.slice(insertIndex),
        ].map((sa, idx) => ({
          ...sa,
          filename: remapAudioFilenameSlot(
            sa.filename,
            existing.index,
            idx,
            nextSegments[idx]?.text || ""
          ),
        }));

        const nextMap = {
          ...audioAssetsRef.current,
          [sceneId]: {
            ...existingAsset,
            segmentSpans: nextSpans,
            segmentAudios: nextSegAudios,
          },
        };
        audioAssetsRef.current = nextMap;
        setAudioAssetsState(nextMap);
      }

      const renames: { from: string; to: string }[] = [];
      for (let idx = insertIndex; idx < baseSegments.length; idx++) {
        const currentServerName =
          serverAudioFilesRef.current.find((name) => {
            const slot = parseAudioSlotFromFilename(name);
            return (
              slot !== null &&
              slot.sceneIndex === existing.index &&
              slot.segmentIndexZeroBased === idx
            );
          }) ||
          existingAsset?.segmentAudios?.[idx]?.filename ||
          getSegmentAudioFilename(existing.index, idx);
        renames.push({
          from: currentServerName,
          to: remapAudioFilenameSlot(
            currentServerName,
            existing.index,
            idx + 1,
            baseSegments[idx]?.text || ""
          ),
        });
      }

      recordAudioChange({
        type: "edit-text",
        sceneId: existing.id,
        sceneIndex: existing.index,
        sceneTitle: existing.title,
        segmentIndex: insertIndex,
        segmentLabel: customLabel,
        oldText: "",
        newText: "(Yeni boş bölüm eklendi)",
      });

      persistCurrentStudioSettings(true);
      void reconcileServerAudioFiles(renames);

      return insertIndex;
    },
    [
      stopAudioPreview,
      persistCurrentStudioSettings,
      recordAudioChange,
      reconcileServerAudioFiles,
    ]
  );

  const deleteSegment = useCallback(
    (sceneId: string, segmentIndex: number) => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      if (!existing?.segments || existing.segments.length <= 1) return;
      if (segmentIndex < 0 || segmentIndex >= existing.segments.length) return;
      const removedSeg = existing.segments[segmentIndex];
      const oldSegCount = existing.segments.length;
      const existingAsset = audioAssetsRef.current[sceneId];
      const undoPrevOffsetSec =
        timingOffsetsRef.current.segmentOffsetsSec[`${sceneId}::seg-${segmentIndex}`];
      const undoPrevSpan = existingAsset?.segmentSpans?.[segmentIndex]
        ? { ...existingAsset.segmentSpans[segmentIndex] }
        : undefined;
      let undoPrevSegAudio: SceneSegmentAudioData | undefined =
        existingAsset?.segmentAudios?.[segmentIndex]
          ? {
              ...existingAsset.segmentAudios[segmentIndex],
              wavBytes: existingAsset.segmentAudios[segmentIndex].wavBytes.slice(),
              mp3Bytes: existingAsset.segmentAudios[segmentIndex].mp3Bytes
                ? existingAsset.segmentAudios[segmentIndex].mp3Bytes!.slice()
                : undefined,
            }
          : undefined;
      if (
        existingAsset &&
        existingAsset.rawWav.byteLength > 44 &&
        undoPrevSpan &&
        (!undoPrevSegAudio || undoPrevSegAudio.wavBytes.byteLength <= 44)
      ) {
        const oldRawDur = Math.max(
          0.01,
          existingAsset.rawDurationSec || existingAsset.audioBuffer.duration
        );
        const spS =
          typeof undoPrevSpan.startSec === "number"
            ? undoPrevSpan.startSec
            : undoPrevSpan.startProgress * oldRawDur;
        const spE =
          typeof undoPrevSpan.endSec === "number"
            ? undoPrevSpan.endSec
            : undoPrevSpan.endProgress * oldRawDur;
        if (spE - spS > 0.05) {
          const slicedBackup = sliceWavBySeconds(existingAsset.rawWav, spS, spE);
          if (slicedBackup.byteLength > 44) {
            undoPrevSegAudio = {
              filename:
                undoPrevSegAudio?.filename ||
                getSegmentAudioFilename(existing.index, segmentIndex),
              wavBytes: slicedBackup.slice(),
              mp3Bytes: undoPrevSegAudio?.mp3Bytes,
              source: undoPrevSegAudio?.source || undoPrevSpan.segmentSource || "cache-server",
              gainMultiplier: undoPrevSegAudio?.gainMultiplier ?? 1,
              words: undoPrevSegAudio?.words,
              modelUsed: undoPrevSegAudio?.modelUsed,
              voiceId: undoPrevSegAudio?.voiceId,
              speedUsed: undoPrevSegAudio?.speedUsed,
            };
          }
        }
      }

      deletedSegmentsStackRef.current = [
        ...deletedSegmentsStackRef.current,
        {
          sceneId: existing.id,
          sceneIndex: existing.index,
          segmentIndex,
          segment: { ...removedSeg },
          prevSegOffsetSec: undoPrevOffsetSec,
          prevSegmentSpan: undoPrevSpan,
          prevSegmentAudio: undoPrevSegAudio,
        },
      ];
      setDeletedSegmentsCount(deletedSegmentsStackRef.current.length);

      const nextSegments = existing.segments.filter(
        (_, idx) => idx !== segmentIndex
      );
      const { narration: nextNarration, subtitleText: nextSubtitle } =
        buildSceneNarrationFromSegments(nextSegments);

      const nextScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              narration: nextNarration,
              subtitleText: nextSubtitle,
              segments: nextSegments,
            }
          : s
      );
      scenesRef.current = nextScenes;
      setScenes(nextScenes);

      stopAudioPreview();
      delete lastGeneratedMetaRef.current[sceneId];
      pendingRowRevoiceScenesRef.current.add(sceneId);

      // Shift persisted segment timing offsets below deleted index
      const nextSegOffsets: Record<string, number> = {};
      const segPrefix = `${sceneId}::seg-`;
      for (const [key, val] of Object.entries(
        timingOffsetsRef.current.segmentOffsetsSec
      )) {
        if (!key.startsWith(segPrefix)) {
          nextSegOffsets[key] = val;
          continue;
        }
        const oldIdx = Number(key.slice(segPrefix.length));
        if (!Number.isInteger(oldIdx)) {
          nextSegOffsets[key] = val;
          continue;
        }
        if (oldIdx === segmentIndex) continue;
        if (oldIdx > segmentIndex) {
          nextSegOffsets[`${segPrefix}${oldIdx - 1}`] = val;
        } else {
          nextSegOffsets[key] = val;
        }
      }
      const nextSceneDurationsDel = {
        ...timingOffsetsRef.current.sceneDurationsSec,
      };
      delete nextSceneDurationsDel[sceneId];
      const nextSegSpansDel = {
        ...timingOffsetsRef.current.segmentSpansByScene,
      };
      delete nextSegSpansDel[sceneId];
      timingOffsetsRef.current = {
        ...timingOffsetsRef.current,
        segmentOffsetsSec: nextSegOffsets,
        sceneDurationsSec: nextSceneDurationsDel,
        segmentSpansByScene: nextSegSpansDel,
      };
      setSavedTimingState(timingOffsetsRef.current);

      const mutationEpoch =
        (sceneAudioMutationSeqRef.current[sceneId] || 0) + 1;
      sceneAudioMutationSeqRef.current[sceneId] = mutationEpoch;

      if (
        existingAsset &&
        existingAsset.rawWav.byteLength > 44 &&
        existingAsset.segmentSpans &&
        existingAsset.segmentSpans.length === oldSegCount
      ) {
        const oldRawDur = Math.max(
          0.01,
          existingAsset.rawDurationSec || existingAsset.audioBuffer.duration
        );
        const spans = existingAsset.segmentSpans;
        const delSpan = spans[segmentIndex];
        const spanStart =
          typeof delSpan.startSec === "number"
            ? delSpan.startSec
            : delSpan.startProgress * oldRawDur;
        const spanEnd =
          typeof delSpan.endSec === "number"
            ? delSpan.endSec
            : delSpan.endProgress * oldRawDur;

        let delStartSec = spanStart;
        let delEndSec = spanEnd;
        if (spanEnd - spanStart < 0.01) {
          delEndSec = delStartSec;
        } else if (segmentIndex < spans.length - 1) {
          const nextSpan = spans[segmentIndex + 1];
          const nextStart =
            typeof nextSpan.startSec === "number"
              ? nextSpan.startSec
              : nextSpan.startProgress * oldRawDur;
          delEndSec = Math.max(spanEnd, nextStart);
        } else if (segmentIndex > 0) {
          const prevSpan = spans[segmentIndex - 1];
          const prevEnd =
            typeof prevSpan.endSec === "number"
              ? prevSpan.endSec
              : prevSpan.endProgress * oldRawDur;
          delStartSec = Math.min(spanStart, prevEnd);
        }

        const spliced = replaceSegmentInMergedWav({
          existingMergedWav: existingAsset.rawWav,
          oldStartSec: delStartSec,
          oldEndSec: delEndSec,
          newSegInput: {
            wavBytes: new Uint8Array(0),
            gainMultiplier: 1,
          },
        });

        const deltaSec = spliced.deltaSec;
        const newTotalSec = Math.max(0.01, spliced.totalSec);
        const alignmentWords: TimedWordSpan[] = [];
        const nextSpans: SceneSegmentSpan[] = [];

        spans.forEach((sp, idx) => {
          if (idx === segmentIndex) return;
          const prevS =
            typeof sp.startSec === "number"
              ? sp.startSec
              : sp.startProgress * oldRawDur;
          const prevE =
            typeof sp.endSec === "number"
              ? sp.endSec
              : sp.endProgress * oldRawDur;
          const shift = idx > segmentIndex ? deltaSec : 0;
          const nextS = Math.max(0, Math.min(newTotalSec, prevS + shift));
          const nextE = Math.max(nextS, Math.min(newTotalSec, prevE + shift));
          const shiftedWords = sp.wordTimings?.map((wt) => ({
            ...wt,
            startSec: Math.max(0, wt.startSec + shift),
            endSec: Math.max(0, wt.endSec + shift),
          }));
          if (shiftedWords) alignmentWords.push(...shiftedWords);
          nextSpans.push({
            ...sp,
            startSec: nextS,
            endSec: nextE,
            startProgress: nextS / newTotalSec,
            endProgress: nextE / newTotalSec,
            wordTimings: shiftedWords,
          });
        });

        const nextSegmentAudios = existingAsset.segmentAudios
          ? existingAsset.segmentAudios
              .filter((_, idx) => idx !== segmentIndex)
              .map((sa, newIdx) => ({
                ...sa,
                filename: remapAudioFilenameSlot(
                  sa.filename,
                  existing.index,
                  newIdx,
                  nextSegments[newIdx]?.text || ""
                ),
              }))
          : undefined;

        const updatedAsset: SceneAudioAsset = {
          ...existingAsset,
          rawWav: spliced.mergedWav,
          rawDurationSec: newTotalSec,
          durationSec: newTotalSec / (existingAsset.playbackRate || 1),
          segmentSpans: nextSpans,
          segmentAudios: nextSegmentAudios,
          alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
        };

        const nextAssetsMap = {
          ...audioAssetsRef.current,
          [sceneId]: updatedAsset,
        };
        audioAssetsRef.current = nextAssetsMap;
        setAudioAssetsState(nextAssetsMap);

        if (spliced.mergedWav.byteLength > 44) {
          try {
            const ctx = ensureAudioContext();
            void ctx
              .decodeAudioData(spliced.mergedWav.slice().buffer)
              .then((decodedBuf) => {
                if (sceneAudioMutationSeqRef.current[sceneId] !== mutationEpoch) {
                  return;
                }
                const cur = audioAssetsRef.current[sceneId];
                if (!cur) return;
                const patchedAsset: SceneAudioAsset = {
                  ...cur,
                  audioBuffer: decodedBuf,
                  rawDurationSec: decodedBuf.duration,
                  durationSec: decodedBuf.duration / (cur.playbackRate || 1),
                };
                const latestMap = {
                  ...audioAssetsRef.current,
                  [sceneId]: patchedAsset,
                };
                audioAssetsRef.current = latestMap;
                setAudioAssetsState(latestMap);
              })
              .catch(() => undefined);
          } catch {
            // Keep existing buffer reference if AudioContext is unavailable
          }
        }
      } else {
        if (audioAssetsRef.current[sceneId]) {
          const next = { ...audioAssetsRef.current };
          delete next[sceneId];
          audioAssetsRef.current = next;
          setAudioAssetsState(next);
        }
        if (draftDurationsRef.current[sceneId] !== undefined) {
          const nextDraft = { ...draftDurationsRef.current };
          delete nextDraft[sceneId];
          draftDurationsRef.current = nextDraft;
          setDraftDurationsState(nextDraft);
        }
        setSceneVoiceDiagnostics((prev) => {
          if (!prev[sceneId]) return prev;
          const next = { ...prev };
          delete next[sceneId];
          return next;
        });
      }

      const renames: { from: string; to: string }[] = [];
      for (let idx = segmentIndex + 1; idx < oldSegCount; idx++) {
        const currentServerName =
          serverAudioFilesRef.current.find((name) => {
            const slot = parseAudioSlotFromFilename(name);
            return (
              slot !== null &&
              slot.sceneIndex === existing.index &&
              slot.segmentIndexZeroBased === idx
            );
          }) ||
          existingAsset?.segmentAudios?.[idx]?.filename ||
          getSegmentAudioFilename(existing.index, idx);
        renames.push({
          from: currentServerName,
          to: remapAudioFilenameSlot(
            currentServerName,
            existing.index,
            idx - 1,
            existing.segments[idx]?.text || ""
          ),
        });
      }

      recordAudioChange({
        type: "delete-segment",
        sceneId: existing.id,
        sceneIndex: existing.index,
        sceneTitle: existing.title,
        segmentIndex,
        segmentLabel:
          removedSeg.customLabel ||
          removedSeg.verseRef ||
          removedSeg.visualPhase ||
          `Bölüm ${segmentIndex + 1}`,
        oldText: removedSeg.text,
      });
      persistCurrentStudioSettings(true);
      void reconcileServerAudioFiles(renames);
    },
    [
      stopAudioPreview,
      ensureAudioContext,
      persistCurrentStudioSettings,
      recordAudioChange,
      reconcileServerAudioFiles,
    ]
  );

  const undoDeleteSegment = useCallback(async () => {
    const stack = deletedSegmentsStackRef.current;
    if (stack.length === 0) return;
    const entry = stack[stack.length - 1];
    deletedSegmentsStackRef.current = stack.slice(0, -1);
    setDeletedSegmentsCount(deletedSegmentsStackRef.current.length);

    const existing = scenesRef.current.find((s) => s.id === entry.sceneId);
    if (!existing) return;

    const currentSegments = existing.segments ? [...existing.segments] : [];
    const insertIdx = Math.max(
      0,
      Math.min(entry.segmentIndex, currentSegments.length)
    );
    const nextSegments = [
      ...currentSegments.slice(0, insertIdx),
      entry.segment,
      ...currentSegments.slice(insertIdx),
    ];
    const { narration: nextNarration, subtitleText: nextSubtitle } =
      buildSceneNarrationFromSegments(nextSegments);

    const nextScenes = scenesRef.current.map((s) =>
      s.id === entry.sceneId
        ? {
            ...s,
            narration: nextNarration,
            subtitleText: nextSubtitle,
            segments: nextSegments,
          }
        : s
    );
    scenesRef.current = nextScenes;
    setScenes(nextScenes);

    stopAudioPreview();

    // Shift persisted segment timing offsets back down for segments >= insertIdx
    const nextSegOffsets: Record<string, number> = {};
    const segPrefix = `${entry.sceneId}::seg-`;
    for (const [key, val] of Object.entries(
      timingOffsetsRef.current.segmentOffsetsSec
    )) {
      if (!key.startsWith(segPrefix)) {
        nextSegOffsets[key] = val;
        continue;
      }
      const oldIdx = Number(key.slice(segPrefix.length));
      if (!Number.isInteger(oldIdx)) {
        nextSegOffsets[key] = val;
        continue;
      }
      if (oldIdx >= insertIdx) {
        nextSegOffsets[`${segPrefix}${oldIdx + 1}`] = val;
      } else {
        nextSegOffsets[key] = val;
      }
    }
    if (typeof entry.prevSegOffsetSec === "number") {
      nextSegOffsets[`${segPrefix}${insertIdx}`] = entry.prevSegOffsetSec;
    }
    const nextSceneDurations = {
      ...timingOffsetsRef.current.sceneDurationsSec,
    };
    delete nextSceneDurations[entry.sceneId];
    const nextSegSpans = {
      ...timingOffsetsRef.current.segmentSpansByScene,
    };
    delete nextSegSpans[entry.sceneId];
    timingOffsetsRef.current = {
      ...timingOffsetsRef.current,
      segmentOffsetsSec: nextSegOffsets,
      sceneDurationsSec: nextSceneDurations,
      segmentSpansByScene: nextSegSpans,
    };
    setSavedTimingState(timingOffsetsRef.current);

    // Rename shifted server audio files in descending order to avoid slot collisions
    const renames: { from: string; to: string }[] = [];
    for (let oldIdx = currentSegments.length - 1; oldIdx >= insertIdx; oldIdx--) {
      const currentServerName = serverAudioFilesRef.current.find((name) => {
        const slot = parseAudioSlotFromFilename(name);
        return (
          slot !== null &&
          slot.sceneIndex === existing.index &&
          slot.segmentIndexZeroBased === oldIdx
        );
      });
      if (!currentServerName) continue;
      renames.push({
        from: currentServerName,
        to: remapAudioFilenameSlot(
          currentServerName,
          existing.index,
          oldIdx + 1,
          nextSegments[oldIdx + 1]?.text || ""
        ),
      });
    }

    const existingAsset = audioAssetsRef.current[entry.sceneId];
    const restoredWav = entry.prevSegmentAudio?.wavBytes;
    let shouldSyncRestoredSegment = false;

    if (
      existingAsset &&
      existingAsset.rawWav.byteLength > 44 &&
      existingAsset.segmentSpans &&
      existingAsset.segmentSpans.length === currentSegments.length &&
      restoredWav &&
      restoredWav.byteLength > 44
    ) {
      const oldRawDur = Math.max(
        0.01,
        existingAsset.rawDurationSec || existingAsset.audioBuffer.duration
      );
      const insertAtSec =
        insertIdx === 0
          ? 0
          : insertIdx < existingAsset.segmentSpans.length
            ? existingAsset.segmentSpans[insertIdx].startSec ??
              existingAsset.segmentSpans[insertIdx].startProgress * oldRawDur
            : oldRawDur;
      const segCleanText =
        parseNarrationWithBullets(entry.segment.text).spokenText ||
        entry.segment.text;
      const segIsArabic = isPureArabicText(segCleanText);
      const spliced = replaceSegmentInMergedWav({
        existingMergedWav: existingAsset.rawWav,
        oldStartSec: insertAtSec,
        oldEndSec: insertAtSec,
        newSegInput: {
          wavBytes: restoredWav,
          gainMultiplier: entry.prevSegmentAudio?.gainMultiplier ?? 1,
          pauseBeforeSec: entry.segment.pauseBeforeSec,
          pauseAfterSec:
            typeof entry.segment.pauseAfterSec === "number"
              ? entry.segment.pauseAfterSec
              : segIsArabic
                ? 0.45
                : 0.65,
          compactInternalPauses: entry.segment.compactInternalPauses,
        },
      });
      const newTotalSec = Math.max(0.01, spliced.totalSec);
      const deltaSec = spliced.deltaSec;
      const restoredSpanBase = entry.prevSegmentSpan;
      const stitchedSpan: StitchedWavSpan = {
        startSec: spliced.newSpeechStartSec,
        endSec: spliced.newSpeechEndSec,
        trimStartSec: spliced.trimStartSec,
        trimmedRawDurSec: spliced.trimmedRawDurSec,
      };
      const restoredWords =
        entry.prevSegmentAudio?.words && entry.prevSegmentAudio.words.length > 0
          ? mapSegmentWordsToScene(entry.prevSegmentAudio.words, stitchedSpan)
          : [];
      const insertedSpan: SceneSegmentSpan = {
        kind: entry.segment.kind,
        text: entry.segment.text,
        startSec: spliced.newSpeechStartSec,
        endSec: spliced.newSpeechEndSec,
        startProgress: Math.min(1, Math.max(0, spliced.newSpeechStartSec / newTotalSec)),
        endProgress: Math.min(1, Math.max(0, spliced.newSpeechEndSec / newTotalSec)),
        verseRef: entry.segment.verseRef,
        verseArabic: entry.segment.verseArabic,
        verseTurkish: entry.segment.verseTurkish,
        verseLines: entry.segment.verseLines,
        emphasisWords: entry.segment.emphasisWords,
        wordTimings:
          restoredWords.length > 0
            ? restoredWords
            : restoredSpanBase?.wordTimings?.map((wt) => {
                const origStart = restoredSpanBase.startSec ?? 0;
                const shift = spliced.newSpeechStartSec - origStart;
                return {
                  ...wt,
                  startSec: Math.max(0, wt.startSec + shift),
                  endSec: Math.max(0, wt.endSec + shift),
                };
              }),
        keepTurkishDock: entry.segment.keepTurkishDock,
        visualPhase: entry.segment.visualPhase,
        segmentSource:
          restoredSpanBase?.segmentSource ||
          entry.prevSegmentAudio?.source ||
          "cache-server",
        speedUsed:
          entry.prevSegmentAudio?.speedUsed ??
          restoredSpanBase?.speedUsed ??
          entry.segment.speedOverride,
      };

      const alignmentWords: TimedWordSpan[] = [];
      const rebuiltSpans: SceneSegmentSpan[] = [];
      existingAsset.segmentSpans.forEach((sp, idx) => {
        if (idx === insertIdx) {
          if (insertedSpan.wordTimings) alignmentWords.push(...insertedSpan.wordTimings);
          rebuiltSpans.push(insertedSpan);
        }
        const prevS =
          typeof sp.startSec === "number"
            ? sp.startSec
            : sp.startProgress * oldRawDur;
        const prevE =
          typeof sp.endSec === "number" ? sp.endSec : sp.endProgress * oldRawDur;
        const shift = idx >= insertIdx ? deltaSec : 0;
        const nextS = Math.max(0, Math.min(newTotalSec, prevS + shift));
        const nextE = Math.max(nextS, Math.min(newTotalSec, prevE + shift));
        const shiftedWords = sp.wordTimings?.map((wt) => ({
          ...wt,
          startSec: Math.max(0, wt.startSec + shift),
          endSec: Math.max(0, wt.endSec + shift),
        }));
        if (shiftedWords) alignmentWords.push(...shiftedWords);
        rebuiltSpans.push({
          ...sp,
          startSec: nextS,
          endSec: nextE,
          startProgress: nextS / newTotalSec,
          endProgress: nextE / newTotalSec,
          wordTimings: shiftedWords,
        });
      });
      if (insertIdx === existingAsset.segmentSpans.length) {
        if (insertedSpan.wordTimings) alignmentWords.push(...insertedSpan.wordTimings);
        rebuiltSpans.push(insertedSpan);
      }

      const restoredSegAudioEntry: SceneSegmentAudioData = {
        ...(entry.prevSegmentAudio || {
          filename: buildDescriptiveAudioFilename(
            existing.index,
            insertIdx,
            segCleanText
          ),
          wavBytes: restoredWav,
          source: "cache-server",
        }),
        filename: buildDescriptiveAudioFilename(
          existing.index,
          insertIdx,
          segCleanText
        ),
        wavBytes: restoredWav,
        source:
          entry.prevSegmentAudio?.source === "local-mp3"
            ? "api-fresh"
            : entry.prevSegmentAudio?.source || "api-fresh",
      };
      const baseSegAudios = existingAsset.segmentAudios
        ? [...existingAsset.segmentAudios]
        : currentSegments.map((sDef, idx) => ({
            filename: getSegmentAudioFilename(existing.index, idx),
            wavBytes: new Uint8Array(0),
            source:
              existingAsset.segmentSpans?.[idx]?.segmentSource ?? "cache-idb",
          }));
      const nextSegmentAudios = [
        ...baseSegAudios.slice(0, insertIdx),
        restoredSegAudioEntry,
        ...baseSegAudios.slice(insertIdx),
      ].map((sa, idx) => ({
        ...sa,
        filename: remapAudioFilenameSlot(
          sa.filename,
          existing.index,
          idx,
          nextSegments[idx]?.text || ""
        ),
      }));

      try {
        const ctx = ensureAudioContext();
        const decodedBuf = await ctx.decodeAudioData(
          spliced.mergedWav.slice().buffer
        );
        const restoredAsset: SceneAudioAsset = {
          ...existingAsset,
          rawWav: spliced.mergedWav,
          audioBuffer: decodedBuf,
          rawDurationSec: decodedBuf.duration,
          durationSec: decodedBuf.duration / (existingAsset.playbackRate || 1),
          segmentSpans: rebuiltSpans,
          segmentAudios: nextSegmentAudios,
          alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
        };
        const nextAssetsMap = {
          ...audioAssetsRef.current,
          [entry.sceneId]: restoredAsset,
        };
        audioAssetsRef.current = nextAssetsMap;
        setAudioAssetsState(nextAssetsMap);
        shouldSyncRestoredSegment = true;
      } catch {
        // Fallback: drop cached scene asset so user/refresh can re-stitch
        const next = { ...audioAssetsRef.current };
        delete next[entry.sceneId];
        audioAssetsRef.current = next;
        setAudioAssetsState(next);
      }
    } else {
      delete lastGeneratedMetaRef.current[entry.sceneId];
      pendingRowRevoiceScenesRef.current.add(entry.sceneId);
      if (audioAssetsRef.current[entry.sceneId]) {
        const next = { ...audioAssetsRef.current };
        delete next[entry.sceneId];
        audioAssetsRef.current = next;
        setAudioAssetsState(next);
      }
    }

    recordAudioChange({
      type: "insert-segment",
      sceneId: existing.id,
      sceneIndex: existing.index,
      sceneTitle: existing.title,
      segmentIndex: insertIdx,
      segmentLabel:
        entry.segment.customLabel ||
        entry.segment.verseRef ||
        entry.segment.visualPhase ||
        `Bölüm ${insertIdx + 1}`,
      newText: entry.segment.text,
    });
    persistCurrentStudioSettings(true);
    await reconcileServerAudioFiles(renames);
    if (shouldSyncRestoredSegment) {
      await syncAssetSegmentsToServer(entry.sceneId, insertIdx);
    }
  }, [
    stopAudioPreview,
    ensureAudioContext,
    persistCurrentStudioSettings,
    recordAudioChange,
    reconcileServerAudioFiles,
    syncAssetSegmentsToServer,
  ]);

  const refreshMediaInventoryForSegment = useCallback(
    async (sceneId: string, segmentIndex: number) => {
      const target = scenesRef.current.find((s) => s.id === sceneId);
      if (!target) return;

      await refreshApiStatus(true);

      const serverFiles = serverAudioFilesRef.current;
      const hasServerSlotAudio = serverFiles.some((name) => {
        const slot = parseAudioSlotFromFilename(name);
        return (
          slot !== null &&
          slot.sceneIndex === target.index &&
          slot.segmentIndexZeroBased === segmentIndex
        );
      });

      const currentAsset = audioAssetsRef.current[sceneId];
      const currentSpanHasAudio = Boolean(
        currentAsset?.segmentSpans?.[segmentIndex]?.segmentSource
      );

      if (hasServerSlotAudio && !currentSpanHasAudio) {
        const nextMap = { ...audioAssetsRef.current };
        delete nextMap[sceneId];
        audioAssetsRef.current = nextMap;
        setAudioAssetsState(nextMap);
        if (lastGeneratedMetaRef.current[sceneId]?.signature) {
          delete assetsBySignatureRef.current[
            lastGeneratedMetaRef.current[sceneId].signature
          ];
        }
        await ensureSceneAudioLoaded(sceneId);
      }
    },
    [refreshApiStatus, ensureSceneAudioLoaded]
  );

  const deleteSceneAudio = useCallback(
    (sceneId: string) => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      if (!existing) return;

      stopAudioPreview();
      if (isPlayingRef.current) {
        pausePlayback();
      }

      const existingAsset = audioAssetsRef.current[sceneId];
      const prevDur = existingAsset?.durationSec;
      const lastMeta = lastGeneratedMetaRef.current[sceneId];
      const activeV = activeVoiceRef.current || DEFAULT_VOICE_ID;
      const activeM = activeTtsModelRef.current || DEFAULT_TTS_MODEL;
      const curSig = buildAudioSignature(existing, activeV, activeM);

      delete assetsBySignatureRef.current[curSig];
      if (lastMeta?.signature) {
        delete assetsBySignatureRef.current[lastMeta.signature];
      }
      delete lastGeneratedMetaRef.current[sceneId];
      pendingRowRevoiceScenesRef.current.add(sceneId);

      const clearedScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              audioCleared: true,
              segments: s.segments?.map((seg) => ({
                ...seg,
                audioCleared: true,
              })),
            }
          : s
      );
      scenesRef.current = clearedScenes;
      setScenes(clearedScenes);

      if (audioAssetsRef.current[sceneId]) {
        const nextAssets = { ...audioAssetsRef.current };
        delete nextAssets[sceneId];
        audioAssetsRef.current = nextAssets;
        setAudioAssetsState(nextAssets);
      }
      if (draftDurationsRef.current[sceneId] !== undefined) {
        const nextDraft = { ...draftDurationsRef.current };
        delete nextDraft[sceneId];
        draftDurationsRef.current = nextDraft;
        setDraftDurationsState(nextDraft);
      }
      setSceneVoiceDiagnostics((prev) => {
        if (!prev[sceneId]) return prev;
        const next = { ...prev };
        delete next[sceneId];
        return next;
      });

      void deleteSceneAudioFromIdb(curSig);
      if (lastMeta?.signature && lastMeta.signature !== curSig) {
        void deleteSceneAudioFromIdb(lastMeta.signature);
      }
      void deleteSegmentAudiosFromIdb({ sceneId });

      const maxSegs = Math.max(
        existing.segments?.length ?? 1,
        existingAsset?.segmentAudios?.length ?? 0,
        1
      );
      const filenames = Array.from({ length: maxSegs }, (_, idx) =>
        getSegmentAudioFilename(existing.index, idx)
      );

      recordAudioChange({
        type: "settings-change",
        sceneId: existing.id,
        sceneIndex: existing.index,
        sceneTitle: existing.title,
        oldDurationSec: prevDur,
        newDurationSec: 0,
        deltaSec: typeof prevDur === "number" ? -prevDur : undefined,
      });

      persistCurrentStudioSettings(true);
      void enqueueServerSyncTask(async () => {
        try {
          await fetch("/api/audio/delete-files", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ filenames }),
          });
          void refreshApiStatus();
        } catch {
          // Non-fatal
        }
      });
    },
    [
      stopAudioPreview,
      pausePlayback,
      buildAudioSignature,
      recordAudioChange,
      persistCurrentStudioSettings,
      enqueueServerSyncTask,
      refreshApiStatus,
    ]
  );

  const deleteSegmentAudio = useCallback(
    (sceneId: string, segmentIndex: number) => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      if (!existing) return;
      if (
        !existing.segments ||
        existing.segments.length <= 1 ||
        segmentIndex < 0 ||
        segmentIndex >= existing.segments.length
      ) {
        deleteSceneAudio(sceneId);
        return;
      }

      stopAudioPreview();
      const targetSeg = existing.segments[segmentIndex];
      const existingAsset = audioAssetsRef.current[sceneId];
      const lastMeta = lastGeneratedMetaRef.current[sceneId];
      const activeV = activeVoiceRef.current || DEFAULT_VOICE_ID;
      const activeM = activeTtsModelRef.current || DEFAULT_TTS_MODEL;
      const oldSig = buildAudioSignature(existing, activeV, activeM);

      delete assetsBySignatureRef.current[oldSig];
      if (lastMeta?.signature) {
        delete assetsBySignatureRef.current[lastMeta.signature];
      }
      delete lastGeneratedMetaRef.current[sceneId];
      pendingRowRevoiceScenesRef.current.add(sceneId);

      const nextSegments = existing.segments.map((seg, idx) =>
        idx === segmentIndex ? { ...seg, audioCleared: true } : seg
      );
      const allCleared = nextSegments.every((seg) => Boolean(seg.audioCleared));

      const nextScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              ...(allCleared ? { audioCleared: true } : { audioCleared: undefined }),
              segments: nextSegments,
            }
          : s
      );
      scenesRef.current = nextScenes;
      setScenes(nextScenes);

      const filename = getSegmentAudioFilename(existing.index, segmentIndex);
      const segFileNameFromAsset =
        existingAsset?.segmentAudios?.[segmentIndex]?.filename;
      const segDescFilename = buildDescriptiveAudioFilename(
        existing.index,
        segmentIndex,
        parseNarrationWithBullets(targetSeg.text || "").spokenText ||
          targetSeg.text ||
          ""
      );
      void deleteSceneAudioFromIdb(oldSig);
      if (lastMeta?.signature && lastMeta.signature !== oldSig) {
        void deleteSceneAudioFromIdb(lastMeta.signature);
      }
      void deleteSegmentAudiosFromIdb({ sceneId, filename });
      if (segFileNameFromAsset && segFileNameFromAsset !== filename) {
        void deleteSegmentAudiosFromIdb({
          sceneId,
          filename: segFileNameFromAsset,
        });
      }
      if (
        segDescFilename !== filename &&
        segDescFilename !== segFileNameFromAsset
      ) {
        void deleteSegmentAudiosFromIdb({ sceneId, filename: segDescFilename });
      }

      const otherHasVoice = Boolean(
        !allCleared &&
          existingAsset &&
          nextSegments.some(
            (seg, idx) =>
              idx !== segmentIndex &&
              !seg.audioCleared &&
              Boolean(
                existingAsset.segmentSpans?.[idx]?.segmentSource ||
                  (existingAsset.segmentAudios?.[idx] &&
                    !existingAsset.segmentAudios[idx].isPlaceholder &&
                    existingAsset.segmentAudios[idx].wavBytes?.byteLength > 44)
              )
          )
      );

      let oldSegDur: number | undefined;
      if (
        otherHasVoice &&
        existingAsset &&
        existingAsset.rawWav.byteLength > 44 &&
        existingAsset.segmentSpans &&
        existingAsset.segmentSpans.length === existing.segments.length
      ) {
        const mutationEpoch =
          (sceneAudioMutationSeqRef.current[sceneId] || 0) + 1;
        sceneAudioMutationSeqRef.current[sceneId] = mutationEpoch;
        const oldRawDur = Math.max(
          0.01,
          existingAsset.rawDurationSec || existingAsset.audioBuffer.duration
        );
        const spans = existingAsset.segmentSpans;
        const delSpan = spans[segmentIndex];
        const spanStart =
          typeof delSpan.startSec === "number"
            ? delSpan.startSec
            : delSpan.startProgress * oldRawDur;
        const spanEnd =
          typeof delSpan.endSec === "number"
            ? delSpan.endSec
            : delSpan.endProgress * oldRawDur;
        oldSegDur = Math.max(0, spanEnd - spanStart);

        let delStartSec = spanStart;
        let delEndSec = spanEnd;
        if (spanEnd - spanStart < 0.01) {
          delEndSec = delStartSec;
        } else if (segmentIndex < spans.length - 1) {
          const nextSpan = spans[segmentIndex + 1];
          const nextStart =
            typeof nextSpan.startSec === "number"
              ? nextSpan.startSec
              : nextSpan.startProgress * oldRawDur;
          delEndSec = Math.max(spanEnd, nextStart);
        } else if (segmentIndex > 0) {
          const prevSpan = spans[segmentIndex - 1];
          const prevEnd =
            typeof prevSpan.endSec === "number"
              ? prevSpan.endSec
              : prevSpan.endProgress * oldRawDur;
          delStartSec = Math.min(spanStart, prevEnd);
        }

        const spliced = replaceSegmentInMergedWav({
          existingMergedWav: existingAsset.rawWav,
          oldStartSec: delStartSec,
          oldEndSec: delEndSec,
          newSegInput: {
            wavBytes: new Uint8Array(0),
            gainMultiplier: 1,
          },
        });

        const deltaSec = spliced.deltaSec;
        const newTotalSec = Math.max(0.01, spliced.totalSec);
        const alignmentWords: TimedWordSpan[] = [];
        const nextSpans: SceneSegmentSpan[] = spans.map((sp, idx) => {
          if (idx === segmentIndex) {
            const gapSec = Math.max(0, Math.min(newTotalSec, delStartSec));
            return {
              ...sp,
              startSec: gapSec,
              endSec: gapSec,
              startProgress: gapSec / newTotalSec,
              endProgress: gapSec / newTotalSec,
              wordTimings: undefined,
              segmentSource: undefined,
            };
          }
          const prevS =
            typeof sp.startSec === "number"
              ? sp.startSec
              : sp.startProgress * oldRawDur;
          const prevE =
            typeof sp.endSec === "number"
              ? sp.endSec
              : sp.endProgress * oldRawDur;
          const shift = idx > segmentIndex ? deltaSec : 0;
          const nextS = Math.max(0, Math.min(newTotalSec, prevS + shift));
          const nextE = Math.max(nextS, Math.min(newTotalSec, prevE + shift));
          const shiftedWords = sp.wordTimings?.map((wt) => ({
            ...wt,
            startSec: Math.max(0, wt.startSec + shift),
            endSec: Math.max(0, wt.endSec + shift),
          }));
          if (shiftedWords) alignmentWords.push(...shiftedWords);
          return {
            ...sp,
            startSec: nextS,
            endSec: nextE,
            startProgress: nextS / newTotalSec,
            endProgress: nextE / newTotalSec,
            wordTimings: shiftedWords,
          };
        });

        const nextSegmentAudios: SceneSegmentAudioData[] =
          existingAsset.segmentAudios &&
          existingAsset.segmentAudios.length === existing.segments.length
            ? existingAsset.segmentAudios.map((sa, idx) =>
                idx === segmentIndex
                  ? {
                      filename,
                      wavBytes: new Uint8Array(0),
                      source: "cache-idb",
                      isPlaceholder: true,
                    }
                  : sa
              )
            : existing.segments.map((_, idx) => ({
                filename: getSegmentAudioFilename(existing.index, idx),
                wavBytes: new Uint8Array(0),
                source:
                  idx === segmentIndex
                    ? "cache-idb"
                    : nextSpans[idx]?.segmentSource ?? "cache-idb",
                ...(idx === segmentIndex ? { isPlaceholder: true } : {}),
              }));

        const updatedAsset: SceneAudioAsset = {
          ...existingAsset,
          rawWav: spliced.mergedWav,
          rawDurationSec: newTotalSec,
          durationSec: newTotalSec / (existingAsset.playbackRate || 1),
          segmentSpans: nextSpans,
          segmentAudios: nextSegmentAudios,
          alignmentWords: alignmentWords.length > 0 ? alignmentWords : undefined,
        };

        const nextAssetsMap = {
          ...audioAssetsRef.current,
          [sceneId]: updatedAsset,
        };
        audioAssetsRef.current = nextAssetsMap;
        setAudioAssetsState(nextAssetsMap);

        if (spliced.mergedWav.byteLength > 44) {
          try {
            const ctx = ensureAudioContext();
            void ctx
              .decodeAudioData(spliced.mergedWav.slice().buffer)
              .then((decodedBuf) => {
                if (sceneAudioMutationSeqRef.current[sceneId] !== mutationEpoch) {
                  return;
                }
                const cur = audioAssetsRef.current[sceneId];
                if (!cur) return;
                const patchedAsset: SceneAudioAsset = {
                  ...cur,
                  audioBuffer: decodedBuf,
                  rawDurationSec: decodedBuf.duration,
                  durationSec: decodedBuf.duration / (cur.playbackRate || 1),
                };
                const latestMap = {
                  ...audioAssetsRef.current,
                  [sceneId]: patchedAsset,
                };
                audioAssetsRef.current = latestMap;
                setAudioAssetsState(latestMap);
              })
              .catch(() => undefined);
          } catch {
            // Ignore decode error
          }
        }
      } else {
        if (audioAssetsRef.current[sceneId]) {
          const next = { ...audioAssetsRef.current };
          delete next[sceneId];
          audioAssetsRef.current = next;
          setAudioAssetsState(next);
        }
        if (draftDurationsRef.current[sceneId] !== undefined) {
          const nextDraft = { ...draftDurationsRef.current };
          delete nextDraft[sceneId];
          draftDurationsRef.current = nextDraft;
          setDraftDurationsState(nextDraft);
        }
        setSceneVoiceDiagnostics((prev) => {
          if (!prev[sceneId]) return prev;
          const next = { ...prev };
          delete next[sceneId];
          return next;
        });
      }

      recordAudioChange({
        type: "settings-change",
        sceneId: existing.id,
        sceneIndex: existing.index,
        sceneTitle: existing.title,
        segmentIndex,
        segmentLabel:
          targetSeg.customLabel ||
          targetSeg.verseRef ||
          targetSeg.visualPhase ||
          `Bölüm ${segmentIndex + 1}`,
        oldDurationSec: oldSegDur,
        newDurationSec: 0,
        deltaSec: typeof oldSegDur === "number" ? -oldSegDur : undefined,
      });

      persistCurrentStudioSettings(true);
      void enqueueServerSyncTask(async () => {
        try {
          await fetch("/api/audio/delete-files", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ filenames: [filename] }),
          });
          void refreshApiStatus();
        } catch {
          // Non-fatal
        }
      });
    },
    [
      deleteSceneAudio,
      stopAudioPreview,
      buildAudioSignature,
      ensureAudioContext,
      recordAudioChange,
      persistCurrentStudioSettings,
      enqueueServerSyncTask,
      refreshApiStatus,
    ]
  );

  const normalizeVoiceIdOverride = useCallback((rawVoiceId: string): string | undefined => {
    const trimmed = rawVoiceId.trim();
    if (!trimmed) return undefined;
    const lower = trimmed.toLowerCase();
    if (lower === "default" || lower === ENV_VOICE_ID_TOKEN) {
      return undefined;
    }
    const effectiveAppDefault =
      activeVoiceRef.current && activeVoiceRef.current !== ENV_VOICE_ID_TOKEN
        ? activeVoiceRef.current.trim()
        : serverVoiceIdRef.current?.trim() || "";
    if (effectiveAppDefault && trimmed === effectiveAppDefault) {
      return undefined;
    }
    return trimmed;
  }, []);

  const applySceneSettings = useCallback(
    async (
      sceneId: string,
      patch: {
        rawVoiceId?: string;
        hasVoiceIdChange?: boolean;
        speedOverride?: number | null;
        hasSpeedChange?: boolean;
        skipAutoRevoice?: boolean;
      }
    ) => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      if (!existing) return;

      const nextVoiceOverride = patch.hasVoiceIdChange
        ? normalizeVoiceIdOverride(patch.rawVoiceId ?? "")
        : existing.voiceIdOverride;
      const nextSpeedOverride = patch.hasSpeedChange
        ? patch.speedOverride === null || patch.speedOverride === undefined
          ? undefined
          : normalizeTtsSpeed(patch.speedOverride)
        : existing.speedOverride;

      const voiceChanged =
        (existing.voiceIdOverride ?? undefined) !== nextVoiceOverride;
      const speedChanged =
        (existing.speedOverride ?? undefined) !== nextSpeedOverride;

      if (!voiceChanged && !speedChanged) return;

      const nextScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              voiceIdOverride: nextVoiceOverride,
              speedOverride: nextSpeedOverride,
            }
          : s
      );
      scenesRef.current = nextScenes;
      setScenes(nextScenes);
      pendingRowRevoiceScenesRef.current.add(sceneId);
      persistCurrentStudioSettings();

      const updatedScene = nextScenes.find((s) => s.id === sceneId);
      if (!updatedScene) return;

      if (
        speedChanged &&
        !patch.skipAutoRevoice &&
        !draftVoiceModeRef.current &&
        activeVoiceRef.current &&
        activeTtsModelRef.current
      ) {
        stopAudioPreview();
        await revoiceSingleScene(sceneId, { bypassCache: false });
        return;
      }

      recordAudioChange({
        type: "settings-change",
        sceneId: updatedScene.id,
        sceneIndex: updatedScene.index,
        sceneTitle: updatedScene.title,
      });

      if (
        voiceChanged &&
        !draftVoiceModeRef.current &&
        activeVoiceRef.current &&
        activeTtsModelRef.current
      ) {
        try {
          const cached = await generateVoiceForScene(
            updatedScene,
            activeVoiceRef.current,
            {
              cacheOnly: true,
              preferredModel: activeTtsModelRef.current,
            }
          );
          if (cached) {
            const targetSig = buildAudioSignature(
              updatedScene,
              activeVoiceRef.current,
              activeTtsModelRef.current
            );
            lastGeneratedMetaRef.current[sceneId] = {
              signature: targetSig,
              voiceId: cached.asset.voiceUsed || activeVoiceRef.current,
              modelUsed: cached.asset.modelUsed,
              speedUsed: cached.asset.speedUsed,
            };
            pendingRowRevoiceScenesRef.current.delete(sceneId);
            setAudioAssets((prev) => ({ ...prev, [sceneId]: cached.asset }));
            persistCurrentStudioSettings(true);
            void syncAssetSegmentsToServer(sceneId);
          }
        } catch {
          // Keep existing audio untouched
        }
      }
    },
    [
      normalizeVoiceIdOverride,
      persistCurrentStudioSettings,
      stopAudioPreview,
      revoiceSingleScene,
      generateVoiceForScene,
      buildAudioSignature,
      setAudioAssets,
      recordAudioChange,
      syncAssetSegmentsToServer,
    ]
  );

  const applySegmentSettings = useCallback(
    async (
      sceneId: string,
      segmentIndex: number,
      patch: {
        rawVoiceId?: string;
        hasVoiceIdChange?: boolean;
        speedOverride?: number | null;
        hasSpeedChange?: boolean;
        skipAutoRevoice?: boolean;
      }
    ) => {
      const existing = scenesRef.current.find((s) => s.id === sceneId);
      if (!existing) return;
      if (!existing.segments || !existing.segments[segmentIndex]) {
        await applySceneSettings(sceneId, patch);
        return;
      }

      const currentSeg = existing.segments[segmentIndex];
      const currentEffectiveVoice =
        currentSeg.voiceIdOverride?.trim() ||
        existing.voiceIdOverride?.trim() ||
        undefined;
      const currentEffectiveSpeed =
        currentSeg.speedOverride ?? existing.speedOverride;

      const nextSegVoiceOverride = patch.hasVoiceIdChange
        ? normalizeVoiceIdOverride(patch.rawVoiceId ?? "")
        : currentSeg.voiceIdOverride;
      const nextSegSpeedOverride = patch.hasSpeedChange
        ? patch.speedOverride === null || patch.speedOverride === undefined
          ? undefined
          : normalizeTtsSpeed(patch.speedOverride)
        : currentSeg.speedOverride;

      const voiceChanged =
        patch.hasVoiceIdChange &&
        currentEffectiveVoice !== nextSegVoiceOverride;
      const speedChanged =
        patch.hasSpeedChange &&
        currentEffectiveSpeed !== nextSegSpeedOverride;

      if (!voiceChanged && !speedChanged) return;

      const pushDownSceneVoice =
        voiceChanged &&
        nextSegVoiceOverride === undefined &&
        Boolean(existing.voiceIdOverride?.trim());
      const pushDownSceneSpeed =
        speedChanged &&
        nextSegSpeedOverride === undefined &&
        existing.speedOverride !== undefined;

      const nextSegments = existing.segments.map((seg, idx) => {
        if (idx === segmentIndex) {
          return {
            ...seg,
            voiceIdOverride: patch.hasVoiceIdChange
              ? nextSegVoiceOverride
              : seg.voiceIdOverride,
            speedOverride: patch.hasSpeedChange
              ? nextSegSpeedOverride
              : seg.speedOverride,
          };
        }
        return {
          ...seg,
          voiceIdOverride:
            pushDownSceneVoice && !seg.voiceIdOverride
              ? existing.voiceIdOverride
              : seg.voiceIdOverride,
          speedOverride:
            pushDownSceneSpeed && seg.speedOverride === undefined
              ? existing.speedOverride
              : seg.speedOverride,
        };
      });

      const nextScenes = scenesRef.current.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              voiceIdOverride: pushDownSceneVoice
                ? undefined
                : s.voiceIdOverride,
              speedOverride: pushDownSceneSpeed ? undefined : s.speedOverride,
              segments: nextSegments,
            }
          : s
      );
      scenesRef.current = nextScenes;
      setScenes(nextScenes);
      pendingRowRevoiceScenesRef.current.add(sceneId);
      persistCurrentStudioSettings();

      const updatedScene = nextScenes.find((s) => s.id === sceneId);
      if (!updatedScene) return;

      if (speedChanged && !patch.skipAutoRevoice) {
        stopAudioPreview();
        const nextSpeed = normalizeTtsSpeed(
          nextSegSpeedOverride ?? updatedScene.speedOverride ?? ttsSpeedRef.current
        );
        if (!audioAssetsRef.current[sceneId] && !draftVoiceModeRef.current) {
          await ensureSceneAudioLoaded(sceneId);
        }
        const existingAsset = audioAssetsRef.current[sceneId];
        const existingSegAudio = existingAsset?.segmentAudios?.[segmentIndex];
        const existingSpan = existingAsset?.segmentSpans?.[segmentIndex];
        const hasAudioToStretch = Boolean(
          existingAsset &&
            ((existingSegAudio &&
              !existingSegAudio.isPlaceholder &&
              existingSegAudio.wavBytes.byteLength > 44) ||
              (existingAsset.rawWav.byteLength > 44 && existingSpan))
        );

        if (existingAsset && hasAudioToStretch) {
          try {
            const ctx = ensureAudioContext();
            const oldTotalRawDur = Math.max(
              0.01,
              existingAsset.rawDurationSec || existingAsset.audioBuffer.duration
            );
            const oldStartSec = existingSpan
              ? typeof existingSpan.startSec === "number"
                ? existingSpan.startSec
                : existingSpan.startProgress * oldTotalRawDur
              : 0;
            const oldEndSec = existingSpan
              ? typeof existingSpan.endSec === "number"
                ? existingSpan.endSec
                : existingSpan.endProgress * oldTotalRawDur
              : oldTotalRawDur;

            let baseWav =
              existingSegAudio?.baseWavBytes &&
              existingSegAudio.baseWavBytes.byteLength > 44
                ? existingSegAudio.baseWavBytes
                : existingSegAudio?.wavBytes &&
                    existingSegAudio.wavBytes.byteLength > 44
                  ? existingSegAudio.wavBytes
                  : sliceWavBySeconds(
                      existingAsset.rawWav,
                      oldStartSec,
                      oldEndSec
                    );
            if (!baseWav || baseWav.byteLength <= 44) {
              baseWav = existingAsset.rawWav;
            }
            const baseSpeed = normalizeTtsSpeed(
              existingSegAudio?.baseSpeedUsed ??
                existingSegAudio?.speedUsed ??
                existingSpan?.speedUsed ??
                existingAsset.speedUsed ??
                DEFAULT_TTS_SPEED
            );
            const stretchFactor = nextSpeed / Math.max(0.5, baseSpeed);
            const stretchedWav =
              Math.abs(stretchFactor - 1) < 0.004
                ? baseWav.slice()
                : timeStretchPcm16MonoWav(baseWav, stretchFactor);

            const segCleanText =
              parseNarrationWithBullets(currentSeg.text || "").spokenText ||
              currentSeg.text ||
              "";
            const segIsArabic = isPureArabicText(segCleanText);
            const segPauseAfter =
              typeof currentSeg.pauseAfterSec === "number"
                ? currentSeg.pauseAfterSec
                : segIsArabic
                  ? 0.45
                  : 0.65;

            const spliced = replaceSegmentInMergedWav({
              existingMergedWav: existingAsset.rawWav,
              oldStartSec,
              oldEndSec,
              newSegInput: {
                wavBytes: stretchedWav,
                gainMultiplier: existingSegAudio?.gainMultiplier ?? 1,
                pauseBeforeSec: currentSeg.pauseBeforeSec,
                pauseAfterSec: segPauseAfter,
                compactInternalPauses: currentSeg.compactInternalPauses,
              },
            });

            const mergedBuffer = await ctx.decodeAudioData(
              spliced.mergedWav.slice().buffer
            );
            const deltaSec = spliced.deltaSec;
            const newTotalSec = Math.max(0.01, spliced.totalSec);
            const oldSegSpanDur = Math.max(0.01, oldEndSec - oldStartSec);
            const newSegSpanDur = Math.max(
              0.01,
              spliced.newSpeechEndSec - spliced.newSpeechStartSec
            );

            const alignmentWords: TimedWordSpan[] = [];
            const nextSpans: SceneSegmentSpan[] | undefined =
              existingAsset.segmentSpans?.map((sp, idx) => {
                if (idx < segmentIndex) {
                  const sSec =
                    typeof sp.startSec === "number"
                      ? sp.startSec
                      : sp.startProgress * oldTotalRawDur;
                  const eSec =
                    typeof sp.endSec === "number"
                      ? sp.endSec
                      : sp.endProgress * oldTotalRawDur;
                  if (sp.wordTimings) alignmentWords.push(...sp.wordTimings);
                  return {
                    ...sp,
                    startSec: sSec,
                    endSec: eSec,
                    startProgress: Math.min(1, Math.max(0, sSec / newTotalSec)),
                    endProgress: Math.min(1, Math.max(0, eSec / newTotalSec)),
                  };
                }
                if (idx === segmentIndex) {
                  const scaledWords = sp.wordTimings?.map((wt) => {
                    const relStart = Math.max(
                      0,
                      Math.min(1, (wt.startSec - oldStartSec) / oldSegSpanDur)
                    );
                    const relEnd = Math.max(
                      relStart,
                      Math.min(1, (wt.endSec - oldStartSec) / oldSegSpanDur)
                    );
                    return {
                      ...wt,
                      startSec:
                        spliced.newSpeechStartSec + relStart * newSegSpanDur,
                      endSec:
                        spliced.newSpeechStartSec + relEnd * newSegSpanDur,
                    };
                  });
                  if (scaledWords) alignmentWords.push(...scaledWords);
                  return {
                    ...sp,
                    startSec: spliced.newSpeechStartSec,
                    endSec: spliced.newSpeechEndSec,
                    startProgress: Math.min(
                      1,
                      Math.max(0, spliced.newSpeechStartSec / newTotalSec)
                    ),
                    endProgress: Math.min(
                      1,
                      Math.max(0, spliced.newSpeechEndSec / newTotalSec)
                    ),
                    wordTimings: scaledWords,
                    speedUsed: nextSpeed,
                  };
                }
                const prevStartSec =
                  typeof sp.startSec === "number"
                    ? sp.startSec
                    : sp.startProgress * oldTotalRawDur;
                const prevEndSec =
                  typeof sp.endSec === "number"
                    ? sp.endSec
                    : sp.endProgress * oldTotalRawDur;
                const shiftedStartSec = Math.max(0, prevStartSec + deltaSec);
                const shiftedEndSec = Math.max(
                  shiftedStartSec + 0.01,
                  prevEndSec + deltaSec
                );
                const shiftedWords = sp.wordTimings?.map((wt) => ({
                  ...wt,
                  startSec: Math.max(0, wt.startSec + deltaSec),
                  endSec: Math.max(0, wt.endSec + deltaSec),
                }));
                if (shiftedWords) alignmentWords.push(...shiftedWords);
                return {
                  ...sp,
                  startSec: shiftedStartSec,
                  endSec: shiftedEndSec,
                  startProgress: Math.min(
                    1,
                    Math.max(0, shiftedStartSec / newTotalSec)
                  ),
                  endProgress: Math.min(
                    1,
                    Math.max(0, shiftedEndSec / newTotalSec)
                  ),
                  wordTimings: shiftedWords,
                };
              });

            const segDescriptiveFilename = buildDescriptiveAudioFilename(
              updatedScene.index,
              segmentIndex,
              segCleanText
            );
            const nextSegmentAudios: SceneSegmentAudioData[] =
              existingAsset.segmentAudios &&
              existingAsset.segmentAudios.length === updatedScene.segments!.length
                ? existingAsset.segmentAudios.map((sa, idx) =>
                    idx === segmentIndex
                      ? {
                          ...sa,
                          filename: sa.filename || segDescriptiveFilename,
                          wavBytes: stretchedWav,
                          mp3Bytes: undefined,
                          baseWavBytes: baseWav,
                          baseSpeedUsed: baseSpeed,
                          speedUsed: nextSpeed,
                        }
                      : sa
                  )
                : updatedScene.segments!.map((sDef, idx) =>
                    idx === segmentIndex
                      ? {
                          filename: segDescriptiveFilename,
                          wavBytes: stretchedWav,
                          source: existingSpan?.segmentSource ?? "cache-server",
                          gainMultiplier: existingSegAudio?.gainMultiplier ?? 1,
                          words: existingSegAudio?.words,
                          modelUsed: existingSegAudio?.modelUsed,
                          voiceId: existingSegAudio?.voiceId,
                          baseWavBytes: baseWav,
                          baseSpeedUsed: baseSpeed,
                          speedUsed: nextSpeed,
                        }
                      : {
                          filename: getSegmentAudioFilename(
                            updatedScene.index,
                            idx
                          ),
                          wavBytes: new Uint8Array(0),
                          source:
                            existingAsset.segmentSpans?.[idx]?.segmentSource ??
                            "cache-idb",
                          speedUsed:
                            sDef.speedOverride ??
                            updatedScene.speedOverride ??
                            ttsSpeedRef.current,
                          ...(!existingAsset.segmentSpans?.[idx]?.segmentSource
                            ? { isPlaceholder: true }
                            : {}),
                        }
                  );

            const completedAt = Date.now();
            const nextAsset: SceneAudioAsset = {
              ...existingAsset,
              rawWav: spliced.mergedWav,
              audioBuffer: mergedBuffer,
              rawDurationSec: mergedBuffer.duration,
              durationSec:
                mergedBuffer.duration / (existingAsset.playbackRate || 1),
              voicedAt: completedAt,
              speedUsed: nextSpeed,
              segmentSpans: nextSpans,
              segmentAudios: nextSegmentAudios,
              alignmentWords:
                alignmentWords.length > 0 ? alignmentWords : undefined,
            };

            const nextMap = {
              ...audioAssetsRef.current,
              [sceneId]: nextAsset,
            };
            audioAssetsRef.current = nextMap;
            setAudioAssetsState(nextMap);

            const activeV = activeVoiceRef.current || DEFAULT_VOICE_ID;
            const activeM = activeTtsModelRef.current || DEFAULT_TTS_MODEL;
            const sig = buildAudioSignature(updatedScene, activeV, activeM);
            assetsBySignatureRef.current[sig] = nextAsset;
            const allSpansHaveSource =
              nextAsset.segmentSpans?.every((sp) =>
                Boolean(sp.segmentSource)
              ) ?? false;
            if (allSpansHaveSource) {
              lastGeneratedMetaRef.current[sceneId] = {
                signature: sig,
                voiceId: nextAsset.voiceUsed,
                modelUsed: nextAsset.modelUsed,
                speedUsed: nextAsset.speedUsed,
              };
              pendingRowRevoiceScenesRef.current.delete(sceneId);
            }
            persistCurrentStudioSettings(true);

            recordAudioChange({
              type: "settings-change",
              sceneId: updatedScene.id,
              sceneIndex: updatedScene.index,
              sceneTitle: updatedScene.title,
              segmentIndex,
              segmentLabel:
                currentSeg.verseRef ||
                currentSeg.visualPhase ||
                `Bölüm ${segmentIndex + 1}`,
              oldDurationSec: oldSegSpanDur,
              newDurationSec: newSegSpanDur,
              deltaSec: newSegSpanDur - oldSegSpanDur,
            });

            await syncAssetSegmentsToServer(sceneId, segmentIndex);
            return;
          } catch {
            // Fall through to revoice/settings change if stretching failed
          }
        }

        if (
          !draftVoiceModeRef.current &&
          activeVoiceRef.current &&
          activeTtsModelRef.current
        ) {
          await revoiceSingleSegment(sceneId, segmentIndex, {
            bypassCache: false,
          });
          return;
        }
      }

      recordAudioChange({
        type: "settings-change",
        sceneId: updatedScene.id,
        sceneIndex: updatedScene.index,
        sceneTitle: updatedScene.title,
        segmentIndex,
        segmentLabel:
          currentSeg.verseRef ||
          currentSeg.visualPhase ||
          `Bölüm ${segmentIndex + 1}`,
      });
    },
    [
      applySceneSettings,
      normalizeVoiceIdOverride,
      persistCurrentStudioSettings,
      stopAudioPreview,
      ensureSceneAudioLoaded,
      ensureAudioContext,
      buildAudioSignature,
      syncAssetSegmentsToServer,
      revoiceSingleSegment,
      recordAudioChange,
    ]
  );

  const updateSceneVoiceId = useCallback(
    (sceneId: string, rawVoiceId: string) => {
      void applySceneSettings(sceneId, {
        rawVoiceId,
        hasVoiceIdChange: true,
      });
    },
    [applySceneSettings]
  );

  const updateSegmentVoiceId = useCallback(
    (sceneId: string, segmentIndex: number, rawVoiceId: string) => {
      void applySegmentSettings(sceneId, segmentIndex, {
        rawVoiceId,
        hasVoiceIdChange: true,
      });
    },
    [applySegmentSettings]
  );

  const applyGlobalTtsSpeed = useCallback(
    async (nextSpeed: number) => {
      const normalized = normalizeTtsSpeed(nextSpeed);
      if (Math.abs(ttsSpeedRef.current - normalized) < 0.001) return;
      ttsSpeedRef.current = normalized;
      setTtsSpeedState(normalized);

      const affectedScenes = scenesRef.current.filter((sc) => {
        if (sc.segments && sc.segments.length > 0) {
          return sc.segments.some(
            (seg) => seg.speedOverride === undefined && sc.speedOverride === undefined
          );
        }
        return sc.speedOverride === undefined;
      });

      for (const sc of affectedScenes) {
        pendingRowRevoiceScenesRef.current.add(sc.id);
      }
      persistCurrentStudioSettings();

      if (
        draftVoiceModeRef.current ||
        !activeVoiceRef.current ||
        !activeTtsModelRef.current
      ) {
        return;
      }

      const scenesToRevoice = affectedScenes.filter((sc) =>
        Boolean(audioAssetsRef.current[sc.id])
      );
      if (scenesToRevoice.length === 0) return;

      unlockAudioContext();
      voicingAbortRef.current?.abort();
      const controller = new AbortController();
      voicingAbortRef.current = controller;
      voiceEpochRef.current += 1;
      const runEpoch = voiceEpochRef.current;
      pausePlayback();
      stopAudioPreview();

      setVoicingStatus({
        isGenerating: true,
        completed: 0,
        total: scenesToRevoice.length,
        activeSceneId: scenesToRevoice[0]?.id ?? null,
        activeSegmentKey: null,
        error: null,
      });

      try {
        for (let i = 0; i < scenesToRevoice.length; i++) {
          if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
            return;
          }
          const sc = scenesToRevoice[i];
          const prevDur = audioAssetsRef.current[sc.id]?.durationSec;
          setVoicingStatus((prev) => ({
            ...prev,
            activeSceneId: sc.id,
          }));
          const result = await generateVoiceForScene(
            sc,
            activeVoiceRef.current,
            {
              cacheOnly: false,
              bypassCache: false,
              preferredModel: activeTtsModelRef.current,
              signal: controller.signal,
            }
          );
          if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
            return;
          }
          if (result) {
            const nextMap = {
              ...audioAssetsRef.current,
              [sc.id]: result.asset,
            };
            audioAssetsRef.current = nextMap;
            setAudioAssetsState(nextMap);
            void syncAssetSegmentsToServer(sc.id);
            recordAudioChange({
              type: "revoice-scene",
              sceneId: sc.id,
              sceneIndex: sc.index,
              sceneTitle: sc.title,
              oldDurationSec: prevDur,
              newDurationSec: result.asset.durationSec,
              deltaSec:
                typeof prevDur === "number"
                  ? result.asset.durationSec - prevDur
                  : undefined,
            });
          }
          setVoicingStatus((prev) => ({
            ...prev,
            completed: i + 1,
          }));
          if (result && !result.fromCache && i < scenesToRevoice.length - 1) {
            await waitWithAbort(INTER_SCENE_DELAY_MS, controller.signal);
          }
        }
        if (voiceEpochRef.current !== runEpoch || controller.signal.aborted) {
          return;
        }
        voicingAbortRef.current = null;
        setVoicingStatus({
          isGenerating: false,
          completed: scenesToRevoice.length,
          total: scenesToRevoice.length,
          activeSceneId: null,
          activeSegmentKey: null,
          error: null,
        });
      } catch (err: unknown) {
        if (
          voiceEpochRef.current !== runEpoch ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : "Okuma hızı güncellenirken seslendirme hatası oluştu.";
        setVoicingStatus((prev) => ({
          ...prev,
          isGenerating: false,
          activeSceneId: null,
          activeSegmentKey: null,
          error: message,
        }));
      }
    },
    [
      persistCurrentStudioSettings,
      unlockAudioContext,
      pausePlayback,
      stopAudioPreview,
      generateVoiceForScene,
      syncAssetSegmentsToServer,
      recordAudioChange,
    ]
  );

  const setTtsSpeed = useCallback(
    (nextSpeed: number) => {
      void applyGlobalTtsSpeed(nextSpeed);
    },
    [applyGlobalTtsSpeed]
  );

  const updateSceneSpeed = useCallback(
    (sceneId: string, speed?: number) => {
      void applySceneSettings(sceneId, {
        speedOverride: speed ?? null,
        hasSpeedChange: true,
      });
    },
    [applySceneSettings]
  );

  const updateSegmentSpeed = useCallback(
    (sceneId: string, segmentIndex: number, speed?: number) => {
      return applySegmentSettings(sceneId, segmentIndex, {
        speedOverride: speed ?? null,
        hasSpeedChange: true,
      });
    },
    [applySegmentSettings]
  );

  const exportAllAudioZip = useCallback(async () => {
    if (isExportingAudioZip) return;
    setIsExportingAudioZip(true);
    setAudioZipProgress(null);

    try {
      const ctx = ensureAudioContext();
      const idbSegments = await readAllSegmentAudiosFromIdb();
      const idbByFilename = new Map<string, Uint8Array>();
      for (const rec of idbSegments) {
        if (rec.filename && rec.rawWav?.byteLength > 44 && !idbByFilename.has(rec.filename)) {
          idbByFilename.set(rec.filename, new Uint8Array(rec.rawWav));
        }
      }

      const buildDescriptiveZipFilename = (
        sceneOrderOneBased: number,
        segIndexZeroBased: number,
        rawSpokenText: string,
        usedNames: Set<string>
      ): string => {
        const { spokenText } = parseNarrationWithBullets(rawSpokenText || "");
        const canonical = buildDescriptiveAudioFilename(
          sceneOrderOneBased,
          segIndexZeroBased,
          spokenText || rawSpokenText || ""
        );
        const baseTitle = canonical.replace(/\.mp3$/i, "");

        let candidate = `${baseTitle}.mp3`;
        let dupIndex = 2;
        while (usedNames.has(candidate)) {
          candidate = `${baseTitle} (${dupIndex}).mp3`;
          dupIndex++;
        }
        usedNames.add(candidate);
        return candidate;
      };

      type PendingEntry =
        | { filename: string; mp3Bytes: Uint8Array }
        | { filename: string; wavBytes: Uint8Array };
      const pending: PendingEntry[] = [];
      const usedZipNames = new Set<string>();

      for (let sceneIdx = 0; sceneIdx < scenesRef.current.length; sceneIdx++) {
        const scene = scenesRef.current[sceneIdx];
        const asset = audioAssetsRef.current[scene.id];
        const segCount =
          scene.segments && scene.segments.length > 0 ? scene.segments.length : 1;

        for (let segIdx = 0; segIdx < segCount; segIdx++) {
          const cacheFilename = getSegmentAudioFilename(scene.index, segIdx);
          const rawSegmentText =
            scene.segments?.[segIdx]?.text ?? scene.narration ?? "";
          const zipFilename = buildDescriptiveZipFilename(
            sceneIdx + 1,
            segIdx,
            rawSegmentText,
            usedZipNames
          );

          const segAudio = asset?.segmentAudios?.[segIdx];
          if (segAudio && !segAudio.isPlaceholder) {
            if (segAudio.mp3Bytes && segAudio.mp3Bytes.byteLength > 0) {
              pending.push({ filename: zipFilename, mp3Bytes: segAudio.mp3Bytes });
              continue;
            }
            if (
              segAudio.wavBytes &&
              segAudio.wavBytes.byteLength > 44 &&
              !isPcm16WavSilent(segAudio.wavBytes)
            ) {
              pending.push({ filename: zipFilename, wavBytes: segAudio.wavBytes });
              continue;
            }
          }

          if (asset && asset.rawWav.byteLength > 44) {
            if (segCount === 1 && !isPcm16WavSilent(asset.rawWav)) {
              pending.push({ filename: zipFilename, wavBytes: asset.rawWav });
              continue;
            }
            const span = asset.segmentSpans?.[segIdx];
            if (span && span.segmentSource) {
              const sliced = sliceWavBySeconds(
                asset.rawWav,
                span.startProgress * asset.rawDurationSec,
                span.endProgress * asset.rawDurationSec
              );
              if (sliced.byteLength > 44 && !isPcm16WavSilent(sliced)) {
                pending.push({ filename: zipFilename, wavBytes: sliced });
                continue;
              }
            }
          }

          const idbWav = idbByFilename.get(cacheFilename);
          if (idbWav && idbWav.byteLength > 44 && !isPcm16WavSilent(idbWav)) {
            pending.push({ filename: zipFilename, wavBytes: idbWav });
          }
        }
      }

      if (pending.length === 0) {
        setVoicingStatus((prev) => ({
          ...prev,
          error:
            "ZIP olarak indirilecek ses bulunamadı. Önce en az bir sahneyi seslendirin.",
        }));
        return;
      }

      const zipEntries: { filename: string; mp3Bytes: Uint8Array }[] = [];
      setAudioZipProgress({ done: 0, total: pending.length });

      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        if ("mp3Bytes" in item) {
          zipEntries.push({ filename: item.filename, mp3Bytes: item.mp3Bytes });
        } else {
          const mp3Bytes = await encodePcm16WavToMp3(item.wavBytes, ctx, 128);
          zipEntries.push({ filename: item.filename, mp3Bytes });
        }
        setAudioZipProgress({ done: i + 1, total: pending.length });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      await buildAndDownloadAudioZip(zipEntries, "sekar-sesler-mp3.zip");
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Sesler ZIP olarak paketlenirken bir hata oluştu.";
      setVoicingStatus((prev) => ({
        ...prev,
        error: message,
      }));
    } finally {
      setIsExportingAudioZip(false);
      setAudioZipProgress(null);
    }
  }, [ensureAudioContext, isExportingAudioZip]);

  const moveSceneOrder = useCallback(
    (sceneId: string, direction: "up" | "down") => {
      const current = scenesRef.current;
      const idx = current.findIndex((s) => s.id === sceneId);
      if (idx < 0) return;
      const targetIdx = direction === "up" ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= current.length) return;

      pausePlayback();
      stopAudioPreview();
      const next = [...current];
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      scenesRef.current = next;
      setScenes(next);
      persistCurrentStudioSettings();
    },
    [pausePlayback, stopAudioPreview, persistCurrentStudioSettings]
  );

  const uploadAudioToGithub = useCallback(async () => {
    if (isUploadingToGithub) return;
    setIsUploadingToGithub(true);
    setGithubUploadProgress(null);
    setGithubUploadNotification(null);

    try {
      const ctx = ensureAudioContext();
      const [idbSegments, idbScenes] = await Promise.all([
        readAllSegmentAudiosFromIdb(),
        readAllSceneAudiosFromIdb(),
      ]);

      const sortedIdbSegments = [...idbSegments].sort(
        (a, b) => (b.savedAt || 0) - (a.savedAt || 0)
      );
      const sortedIdbScenes = [...idbScenes].sort(
        (a, b) => (b.savedAt || 0) - (a.savedAt || 0)
      );

      type PendingUploadItem =
        | { filename: string; mp3Bytes: Uint8Array }
        | { filename: string; wavBytes: Uint8Array };
      const byFilename = new Map<string, PendingUploadItem>();
      const coveredSlotKeys = new Set<string>();
      const markSlot = (fname: string) => {
        const slot = parseAudioSlotFromFilename(fname);
        if (slot) {
          coveredSlotKeys.add(`${slot.sceneIndex}-${slot.segmentIndexZeroBased}`);
        }
      };
      const hasSlot = (fname: string): boolean => {
        const slot = parseAudioSlotFromFilename(fname);
        return slot
          ? coveredSlotKeys.has(`${slot.sceneIndex}-${slot.segmentIndexZeroBased}`)
          : false;
      };

      for (const scene of scenesRef.current) {
        const asset = audioAssetsRef.current[scene.id];
        if (!asset) continue;
        const segCount =
          scene.segments && scene.segments.length > 0 ? scene.segments.length : 1;

        for (let segIdx = 0; segIdx < segCount; segIdx++) {
          const segText = scene.segments
            ? scene.segments[segIdx]?.text ?? ""
            : scene.narration ?? "";
          const spokenSeg =
            parseNarrationWithBullets(segText).spokenText || segText;
          const segAudio = asset.segmentAudios?.[segIdx];
          const preferredName =
            segAudio?.filename && isValidStudioAudioFilename(segAudio.filename)
              ? segAudio.filename
              : buildDescriptiveAudioFilename(scene.index, segIdx, spokenSeg);
          if (byFilename.has(preferredName) || hasSlot(preferredName)) continue;

          if (segAudio && !segAudio.isPlaceholder && segAudio.source !== "local-mp3") {
            if (segAudio.mp3Bytes && segAudio.mp3Bytes.byteLength > 0) {
              byFilename.set(preferredName, {
                filename: preferredName,
                mp3Bytes: segAudio.mp3Bytes,
              });
              markSlot(preferredName);
              continue;
            }
            if (
              segAudio.wavBytes &&
              segAudio.wavBytes.byteLength > 44 &&
              !isPcm16WavSilent(segAudio.wavBytes)
            ) {
              byFilename.set(preferredName, {
                filename: preferredName,
                wavBytes: segAudio.wavBytes,
              });
              markSlot(preferredName);
              continue;
            }
          }

          if (asset.sourceKind !== "local-mp3" && asset.rawWav.byteLength > 44) {
            if (segCount === 1 && !isPcm16WavSilent(asset.rawWav)) {
              byFilename.set(preferredName, {
                filename: preferredName,
                wavBytes: asset.rawWav,
              });
              markSlot(preferredName);
              continue;
            }
            const span = asset.segmentSpans?.[segIdx];
            if (span && span.segmentSource && span.segmentSource !== "local-mp3") {
              const sliced = sliceWavBySeconds(
                asset.rawWav,
                span.startProgress * asset.rawDurationSec,
                span.endProgress * asset.rawDurationSec
              );
              if (sliced.byteLength > 44 && !isPcm16WavSilent(sliced)) {
                byFilename.set(preferredName, {
                  filename: preferredName,
                  wavBytes: sliced,
                });
                markSlot(preferredName);
              }
            }
          }
        }
      }

      for (const rec of sortedIdbSegments) {
        const filename = rec.filename?.trim();
        if (
          !filename ||
          !isValidStudioAudioFilename(filename) ||
          byFilename.has(filename) ||
          hasSlot(filename)
        ) {
          continue;
        }
        if (rec.rawWav && rec.rawWav.byteLength > 44) {
          const wBytes = new Uint8Array(rec.rawWav);
          if (!isPcm16WavSilent(wBytes)) {
            byFilename.set(filename, {
              filename,
              wavBytes: wBytes,
            });
            markSlot(filename);
          }
        }
      }

      for (const rec of sortedIdbScenes) {
        if (!Array.isArray(rec.segmentAudios)) continue;
        for (const sa of rec.segmentAudios) {
          const filename = sa.filename?.trim();
          if (
            !filename ||
            !isValidStudioAudioFilename(filename) ||
            sa.isPlaceholder ||
            sa.source === "local-mp3" ||
            byFilename.has(filename) ||
            hasSlot(filename)
          ) {
            continue;
          }
          if (sa.mp3Bytes && sa.mp3Bytes.byteLength > 0) {
            byFilename.set(filename, {
              filename,
              mp3Bytes: new Uint8Array(sa.mp3Bytes),
            });
            markSlot(filename);
          } else if (sa.wavBytes && sa.wavBytes.byteLength > 44) {
            const wBytes = new Uint8Array(sa.wavBytes);
            if (!isPcm16WavSilent(wBytes)) {
              byFilename.set(filename, {
                filename,
                wavBytes: wBytes,
              });
              markSlot(filename);
            }
          }
        }
      }

      const items = Array.from(byFilename.values()).sort((a, b) =>
        compareSegmentAudioFilename(a.filename, b.filename)
      );

      const statusRes = await fetch("/api/github/status?includeTree=1", {
        cache: "no-store",
      });
      const statusData = (await statusRes.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        localAudioFiles?: string[];
        remoteTreeShas?: Record<string, string>;
      } | null;
      if (!statusRes.ok || !statusData?.ok) {
        throw new Error(
          statusData?.error ||
            "GitHub bağlantısı veya GITHUB_TOKEN yetkisi doğrulanamadı."
        );
      }

      const localAudioFiles = Array.isArray(statusData.localAudioFiles)
        ? statusData.localAudioFiles
        : [];
      const remoteTreeShas = statusData.remoteTreeShas || {};
      const additionalLocalCount = localAudioFiles.filter(
        (name) => !byFilename.has(name)
      ).length;
      const totalAudioToCommit = items.length + additionalLocalCount;

      const computeBrowserGitBlobSha = async (
        bytes: Uint8Array
      ): Promise<string | null> => {
        if (typeof crypto === "undefined" || !crypto.subtle) return null;
        try {
          const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
          const combined = new Uint8Array(header.byteLength + bytes.byteLength);
          combined.set(header, 0);
          combined.set(bytes, header.byteLength);
          const digest = await crypto.subtle.digest("SHA-1", combined);
          return Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
        } catch {
          return null;
        }
      };

      const uploadedBlobs: { filename: string; sha: string }[] = [];

      if (items.length > 0) {
        const mp3Entries: { filename: string; mp3Bytes: Uint8Array }[] = [];
        setGithubUploadProgress({
          phase: "encoding",
          done: 0,
          total: items.length,
        });

        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if ("mp3Bytes" in item) {
            mp3Entries.push({
              filename: item.filename,
              mp3Bytes: item.mp3Bytes,
            });
          } else {
            const mp3Bytes = await encodePcm16WavToMp3(item.wavBytes, ctx, 128);
            mp3Entries.push({ filename: item.filename, mp3Bytes });
          }
          setGithubUploadProgress({
            phase: "encoding",
            done: i + 1,
            total: items.length,
          });
          await new Promise((resolve) => setTimeout(resolve, 0));
        }

        const blobsToUpload: { filename: string; mp3Bytes: Uint8Array }[] = [];
        for (const entry of mp3Entries) {
          const localSha = await computeBrowserGitBlobSha(entry.mp3Bytes);
          const remoteSha = remoteTreeShas[`public/audio/${entry.filename}`];
          if (localSha && remoteSha === localSha) {
            // Identical on GitHub: pass matching SHA so commit-audio skips re-uploading
            uploadedBlobs.push({ filename: entry.filename, sha: localSha });
          } else {
            blobsToUpload.push(entry);
          }
        }

        if (blobsToUpload.length > 0) {
          setGithubUploadProgress({
            phase: "uploading",
            done: 0,
            total: blobsToUpload.length,
          });

          const batchBlobs: { filename: string; sha: string }[] = new Array(
            blobsToUpload.length
          );
          let completedUploads = 0;
          let cursor = 0;
          const concurrency = Math.min(3, blobsToUpload.length);

          const uploadWorker = async () => {
            while (true) {
              const idx = cursor++;
              if (idx >= blobsToUpload.length) break;
              const entry = blobsToUpload[idx];
              const blobRes = await fetch("/api/github/upload-blob", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  filename: entry.filename,
                  base64: uint8ArrayToBase64(entry.mp3Bytes),
                }),
              });
              const blobData = (await blobRes.json().catch(() => null)) as {
                ok?: boolean;
                sha?: string;
                error?: string;
              } | null;

              if (!blobRes.ok || !blobData?.ok || !blobData.sha) {
                throw new Error(
                  blobData?.error ||
                    `${entry.filename} dosyası GitHub'a yüklenemedi.`
                );
              }

              batchBlobs[idx] = { filename: entry.filename, sha: blobData.sha };
              completedUploads++;
              setGithubUploadProgress({
                phase: "uploading",
                done: completedUploads,
                total: blobsToUpload.length,
              });
            }
          };

          await Promise.all(
            Array.from({ length: concurrency }, () => uploadWorker())
          );
          uploadedBlobs.push(...batchBlobs);
        }
      }

      const savedTimestamp = Date.now();
      const projectStatePayload = buildCurrentProjectStatePayload({
        includeFullSceneData: true,
        savedToGithubAt: savedTimestamp,
      });

      setGithubUploadProgress({
        phase: "committing",
        done: totalAudioToCommit + 1,
        total: totalAudioToCommit + 1,
      });

      const commitRes = await fetch("/api/github/commit-audio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files: uploadedBlobs,
          includeLocalPublicAudio: true,
          includeProjectSourceFiles: true,
          projectState: projectStatePayload,
        }),
      });
      const commitData = (await commitRes.json().catch(() => null)) as {
        ok?: boolean;
        noChanges?: boolean;
        repo?: string;
        branch?: string;
        fileCount?: number;
        sourceFileCount?: number;
        totalCommittedFiles?: number;
        unchangedFileCount?: number;
        cacheFileCount?: number;
        localFileCount?: number;
        projectStateCommitted?: boolean;
        syncedFiles?: GithubSyncFileEntry[];
        syncedFolders?: string[];
        commitSha?: string;
        commitUrl?: string;
        error?: string;
      } | null;

      if (!commitRes.ok || !commitData?.ok) {
        throw new Error(
          commitData?.error || "GitHub senkronizasyon işlemi tamamlanamadı."
        );
      }

      const syncedFiles = Array.isArray(commitData.syncedFiles)
        ? commitData.syncedFiles
        : [];
      const syncedFolders = Array.isArray(commitData.syncedFolders)
        ? commitData.syncedFolders
        : [];
      const unchangedFileCount = commitData.unchangedFileCount ?? 0;
      const targetRepo = commitData.repo || "mehmet315/SEKAR";
      const targetBranch = commitData.branch || "main";

      if (commitData.noChanges) {
        setGithubUploadNotification({
          type: "success",
          noChanges: true,
          fileCount: 0,
          branch: targetBranch,
          syncedFiles: [],
          syncedFolders: [],
          unchangedFileCount,
          message: `Değişiklik yapılan dosya bulunamadı; ${targetRepo} (${targetBranch}) deposu zaten güncel (${unchangedFileCount} dosya aynı).`,
          timestamp: savedTimestamp,
        });
        return;
      }

      if (!commitData.commitSha) {
        throw new Error("GitHub commit SHA alınamadı.");
      }

      writeStudioSettingsToLocalStorage(projectStatePayload);

      const syncReport: GithubSyncReport = {
        repo: targetRepo,
        branch: targetBranch,
        commitSha: commitData.commitSha,
        commitUrl: commitData.commitUrl,
        noChanges: false,
        totalCommittedFiles:
          commitData.totalCommittedFiles ?? syncedFiles.length,
        unchangedFileCount,
        syncedFiles,
        syncedFolders,
        timestamp: savedTimestamp,
      };
      setLastGithubSyncReport(syncReport);
      setPendingGithubDiff(null);
      try {
        window.localStorage.setItem(
          "sekar-github-last-sync-v1",
          JSON.stringify(syncReport)
        );
      } catch {
        // Ignore quota error
      }

      const uploadedCount = commitData.fileCount ?? 0;
      const summaryText = `${syncReport.totalCommittedFiles} değişen dosya (${syncedFolders.length} klasör) ${targetRepo} (${targetBranch}) deposuna gönderildi; ${unchangedFileCount} değişmeyen dosya atlandı.`;

      setGithubUploadNotification({
        type: "success",
        fileCount: uploadedCount,
        branch: targetBranch,
        commitSha: commitData.commitSha,
        commitUrl: commitData.commitUrl,
        syncedFiles,
        syncedFolders,
        unchangedFileCount,
        message: summaryText,
        timestamp: savedTimestamp,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Değişiklikler GitHub'a gönderilirken beklenmeyen bir hata oluştu.";
      setGithubUploadNotification({
        type: "error",
        message,
        timestamp: Date.now(),
      });
    } finally {
      setIsUploadingToGithub(false);
      setGithubUploadProgress(null);
    }
  }, [ensureAudioContext, isUploadingToGithub, buildCurrentProjectStatePayload]);

  const inspectPendingGithubChanges = useCallback(async () => {
    setIsCheckingGithubDiff(true);
    setGithubDiffError(null);
    try {
      const res = await fetch("/api/github/diff", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        repo?: string;
        branch?: string;
        changedFiles?: GithubSyncFileEntry[];
        changedFolders?: string[];
        unchangedCount?: number;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "Bekleyen değişiklikler alınamadı.");
      }
      setPendingGithubDiff({
        repo: data.repo || "mehmet315/SEKAR",
        branch: data.branch || "main",
        changedFiles: Array.isArray(data.changedFiles) ? data.changedFiles : [],
        changedFolders: Array.isArray(data.changedFolders)
          ? data.changedFolders
          : [],
        unchangedCount: data.unchangedCount ?? 0,
        checkedAt: Date.now(),
      });
    } catch (err) {
      setGithubDiffError(
        err instanceof Error
          ? err.message
          : "GitHub değişiklik listesi kontrol edilemedi."
      );
    } finally {
      setIsCheckingGithubDiff(false);
    }
  }, []);

  const renderOfflineMasterAudioWav = useCallback(
    async (
      liveEntries: TimelineEntry[],
      liveTotal: number,
      assets: Record<string, SceneAudioAsset>,
      range?: { startSec: number; endSec: number }
    ): Promise<Uint8Array | null> => {
      if (liveTotal <= 0 || liveEntries.length === 0) return null;
      const rangeStart = range
        ? Math.max(0, Math.min(liveTotal, range.startSec))
        : 0;
      const rangeEnd = range
        ? Math.max(rangeStart + 0.05, Math.min(liveTotal, range.endSec))
        : liveTotal;
      const clipDuration = Math.max(0.05, rangeEnd - rangeStart);

      const OfflineCtx =
        typeof window !== "undefined"
          ? window.OfflineAudioContext ||
            (
              window as unknown as {
                webkitOfflineAudioContext?: typeof OfflineAudioContext;
              }
            ).webkitOfflineAudioContext
          : undefined;
      if (!OfflineCtx) return null;

      const sampleRate = 24000;
      const totalFrames = Math.max(1, Math.ceil((clipDuration + 0.35) * sampleRate));
      const offlineCtx = new OfflineCtx(1, totalFrames, sampleRate);

      const lowShelf = offlineCtx.createBiquadFilter();
      lowShelf.type = "lowshelf";
      lowShelf.frequency.value = 155;
      lowShelf.gain.value = 3.0;

      const presence = offlineCtx.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 2700;
      presence.Q.value = 1.0;
      presence.gain.value = 1.4;

      const compressor = offlineCtx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 12;
      compressor.ratio.value = 3.5;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.18;

      lowShelf.connect(presence);
      presence.connect(compressor);
      compressor.connect(offlineCtx.destination);

      const scheduleOfflinePageTurnSound = (atSec: number) => {
        try {
          const duration = 0.34;
          const sampleCount = Math.floor(sampleRate * duration);
          const noiseBuffer = offlineCtx.createBuffer(1, sampleCount, sampleRate);
          const data = noiseBuffer.getChannelData(0);
          let b0 = 0;
          let b1 = 0;
          let b2 = 0;
          for (let i = 0; i < sampleCount; i++) {
            const white = Math.random() * 2 - 1;
            b0 = 0.99765 * b0 + white * 0.099046;
            b1 = 0.963 * b1 + white * 0.2965164;
            b2 = 0.57 * b2 + white * 1.0526913;
            data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.22;
          }
          const src = offlineCtx.createBufferSource();
          src.buffer = noiseBuffer;
          const hp = offlineCtx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.setValueAtTime(520, atSec);
          const bp = offlineCtx.createBiquadFilter();
          bp.type = "bandpass";
          bp.Q.setValueAtTime(1.35, atSec);
          bp.frequency.setValueAtTime(1020, atSec);
          bp.frequency.exponentialRampToValueAtTime(2450, atSec + 0.14);
          bp.frequency.exponentialRampToValueAtTime(1320, atSec + 0.32);
          const gain = offlineCtx.createGain();
          gain.gain.setValueAtTime(0.0001, atSec);
          gain.gain.linearRampToValueAtTime(0.085, atSec + 0.045);
          gain.gain.linearRampToValueAtTime(0.045, atSec + 0.11);
          gain.gain.linearRampToValueAtTime(0.105, atSec + 0.175);
          gain.gain.exponentialRampToValueAtTime(0.0001, atSec + 0.33);
          src.connect(hp);
          hp.connect(bp);
          bp.connect(gain);
          gain.connect(offlineCtx.destination);
          src.start(atSec);
          src.stop(atSec + duration);
        } catch {
          // Ignore sound scheduling error
        }
      };

      const scheduleOfflineArrivalPop = (atSec: number, pitchFactor: number) => {
        try {
          const osc = offlineCtx.createOscillator();
          const overtone = offlineCtx.createOscillator();
          const overtoneGain = offlineCtx.createGain();
          const gain = offlineCtx.createGain();
          const filter = offlineCtx.createBiquadFilter();
          osc.type = "sine";
          osc.frequency.setValueAtTime(690 * pitchFactor, atSec);
          osc.frequency.exponentialRampToValueAtTime(
            285 * pitchFactor,
            atSec + 0.046
          );
          overtone.type = "sine";
          overtone.frequency.setValueAtTime(1380 * pitchFactor, atSec);
          overtone.frequency.exponentialRampToValueAtTime(
            640 * pitchFactor,
            atSec + 0.036
          );
          overtoneGain.gain.setValueAtTime(0.22, atSec);
          filter.type = "lowpass";
          filter.frequency.setValueAtTime(2200, atSec);
          gain.gain.setValueAtTime(0.0001, atSec);
          gain.gain.linearRampToValueAtTime(0.055, atSec + 0.005);
          gain.gain.exponentialRampToValueAtTime(0.0001, atSec + 0.062);
          osc.connect(filter);
          overtone.connect(overtoneGain);
          overtoneGain.connect(filter);
          filter.connect(gain);
          gain.connect(offlineCtx.destination);
          osc.start(atSec);
          overtone.start(atSec);
          osc.stop(atSec + 0.068);
          overtone.stop(atSec + 0.068);
        } catch {
          // Ignore sound scheduling error
        }
      };

      let hasAnyAudio = false;
      for (const entry of liveEntries) {
        if (entry.endSec <= rangeStart || entry.startSec >= rangeEnd) {
          continue;
        }
        const asset = assets[entry.scene.id];
        if (asset && asset.audioBuffer) {
          const winStart = Math.max(entry.startSec, rangeStart);
          const winEnd = Math.min(entry.endSec, rangeEnd);
          const whenInOffline = Math.max(0, winStart - rangeStart);
          const offsetInScene = Math.max(0, winStart - entry.startSec);
          const rate = Math.max(0.25, Math.min(4, asset.playbackRate || 1));
          const bufferOffset = offsetInScene * rate;
          const naturalRemainingSec = Math.max(
            0,
            (asset.audioBuffer.duration - bufferOffset) / rate
          );
          const windowDur = Math.max(0, winEnd - winStart);

          if (naturalRemainingSec > 0.02 && windowDur > 0.02) {
            hasAnyAudio = true;
            const src = offlineCtx.createBufferSource();
            src.buffer = asset.audioBuffer;
            src.playbackRate.value = rate;
            const clipGain = offlineCtx.createGain();
            clipGain.gain.value = asset.gainMultiplier ?? 1;
            src.connect(clipGain);
            clipGain.connect(lowShelf);
            src.start(whenInOffline, bufferOffset);
            if (naturalRemainingSec > windowDur + 0.02 || winEnd < entry.endSec) {
              src.stop(whenInOffline + windowDur);
            }
          }
        }

        const cues = getSceneArrivalCues(entry.scene.id, asset);
        cues.forEach((threshold, idx) => {
          const atSec =
            entry.startSec +
            Math.max(0, Math.min(1, threshold)) * entry.durationSec;
          if (atSec >= rangeStart && atSec < rangeEnd) {
            scheduleOfflineArrivalPop(
              Math.max(0, atSec - rangeStart),
              idx % 2 === 0 ? 1 : 1.12
            );
          }
        });

        let lastVerseKey: string | null = null;
        const steps = Math.max(8, Math.ceil(entry.durationSec * 20));
        for (let s = 0; s < steps; s++) {
          const localProgress = s / steps;
          const activeVerse = getActiveVerseAtProgress(
            entry.scene,
            localProgress,
            asset
          );
          const nextKey =
            activeVerse && activeVerse.verseRef
              ? `${entry.scene.id}:${activeVerse.verseRef}`
              : null;
          if (nextKey !== null && nextKey !== lastVerseKey) {
            const atSec = entry.startSec + localProgress * entry.durationSec;
            if (atSec >= rangeStart && atSec < rangeEnd) {
              scheduleOfflinePageTurnSound(Math.max(0, atSec - rangeStart));
            }
          }
          lastVerseKey = nextKey;
        }
      }

      if (!hasAnyAudio) return null;
      const rendered = await offlineCtx.startRendering();
      return audioBufferToPcm16Wav(rendered);
    },
    []
  );

  const convertRecordedBlobToMp4Chunked = useCallback(
    async (params: {
      recordedBlob: Blob;
      mp4BaseFilename: string;
      serverSaveFilename?: string;
      fallbackExt: string;
      masterAudioWav?: Uint8Array | null;
      durationSec?: number;
    }) => {
      const {
        recordedBlob,
        mp4BaseFilename,
        serverSaveFilename,
        fallbackExt,
        masterAudioWav,
        durationSec,
      } = params;
      const triggerFileDownload = (blob: Blob, filename: string) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      };

      const abortController = new AbortController();
      mp4ConvertAbortRef.current = abortController;
      isConvertingMp4Ref.current = true;
      setIsConvertingMp4(true);
      setExportProgress(0);
      let jobId: string | null = null;

      try {
        setMp4ConvertStage("upload");
        const hasSeparateAudio = Boolean(
          masterAudioWav && masterAudioWav.byteLength > 44
        );
        const initRes = await fetch("/api/video/mp4/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoExt: fallbackExt === "mp4" ? "mp4" : "webm",
            hasSeparateAudio,
            durationSec:
              typeof durationSec === "number" &&
              Number.isFinite(durationSec) &&
              durationSec > 0
                ? durationSec
                : undefined,
          }),
          signal: abortController.signal,
        });
        if (!initRes.ok) {
          const errPayload = (await initRes
            .json()
            .catch(() => null)) as { error?: string } | null;
          throw new Error(
            errPayload?.error ||
              `MP4 oturumu başlatılamadı (HTTP ${initRes.status})`
          );
        }
        const initData = (await initRes.json()) as {
          ok?: boolean;
          jobId?: string;
        };
        if (!initData.jobId) {
          throw new Error("MP4 iş kimliği alınamadı.");
        }
        jobId = initData.jobId;
        activeMp4JobIdRef.current = jobId;

        const CHUNK_SIZE = 4 * 1024 * 1024;
        const totalUploadBytes =
          recordedBlob.size +
          (hasSeparateAudio && masterAudioWav ? masterAudioWav.byteLength : 0);
        let uploadedBytes = 0;

        for (let offset = 0; offset < recordedBlob.size; offset += CHUNK_SIZE) {
          if (exportCancelledRef.current) {
            throw new DOMException("Aborted", "AbortError");
          }
          const slice = recordedBlob.slice(
            offset,
            Math.min(recordedBlob.size, offset + CHUNK_SIZE)
          );
          const chunkRes = await fetch(
            `/api/video/mp4/chunk/${encodeURIComponent(jobId)}?kind=video`,
            {
              method: "POST",
              headers: { "Content-Type": "application/octet-stream" },
              body: slice,
              signal: abortController.signal,
            }
          );
          if (!chunkRes.ok) {
            const errPayload = (await chunkRes
              .json()
              .catch(() => null)) as { error?: string } | null;
            throw new Error(
              errPayload?.error ||
                `Video parçası yüklenemedi (HTTP ${chunkRes.status})`
            );
          }
          uploadedBytes += slice.size;
          setExportProgress(
            Math.min(60, Math.round((uploadedBytes / Math.max(1, totalUploadBytes)) * 60))
          );
        }

        if (hasSeparateAudio && masterAudioWav) {
          for (
            let offset = 0;
            offset < masterAudioWav.byteLength;
            offset += CHUNK_SIZE
          ) {
            if (exportCancelledRef.current) {
              throw new DOMException("Aborted", "AbortError");
            }
            const end = Math.min(masterAudioWav.byteLength, offset + CHUNK_SIZE);
            const sliceBytes = masterAudioWav.slice(offset, end);
            const sliceBlob = new Blob([sliceBytes], { type: "audio/wav" });
            const chunkRes = await fetch(
              `/api/video/mp4/chunk/${encodeURIComponent(jobId)}?kind=audio`,
              {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body: sliceBlob,
                signal: abortController.signal,
              }
            );
            if (!chunkRes.ok) {
              const errPayload = (await chunkRes
                .json()
                .catch(() => null)) as { error?: string } | null;
              throw new Error(
                errPayload?.error ||
                  `Ses parçası yüklenemedi (HTTP ${chunkRes.status})`
              );
            }
            uploadedBytes += sliceBytes.byteLength;
            setExportProgress(
              Math.min(
                62,
                Math.round((uploadedBytes / Math.max(1, totalUploadBytes)) * 60)
              )
            );
          }
        }

        setMp4ConvertStage("transcode");
        const startConvertRes = await fetch(
          `/api/video/mp4/convert/${encodeURIComponent(jobId)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              durationSec:
                typeof durationSec === "number" &&
                Number.isFinite(durationSec) &&
                durationSec > 0
                  ? durationSec
                  : undefined,
            }),
            signal: abortController.signal,
          }
        );
        if (!startConvertRes.ok) {
          const errPayload = (await startConvertRes
            .json()
            .catch(() => null)) as { error?: string } | null;
          throw new Error(
            errPayload?.error ||
              `MP4 dönüşümü başlatılamadı (HTTP ${startConvertRes.status})`
          );
        }

        let totalMp4Bytes = 0;
        while (true) {
          if (exportCancelledRef.current) {
            throw new DOMException("Aborted", "AbortError");
          }
          await new Promise<void>((resolve, reject) => {
            const t = window.setTimeout(resolve, 900);
            const onAbort = () => {
              clearTimeout(t);
              reject(new DOMException("Aborted", "AbortError"));
            };
            if (abortController.signal.aborted) {
              clearTimeout(t);
              reject(new DOMException("Aborted", "AbortError"));
              return;
            }
            abortController.signal.addEventListener("abort", onAbort, {
              once: true,
            });
          });

          const statusRes = await fetch(
            `/api/video/mp4/status/${encodeURIComponent(jobId)}`,
            { signal: abortController.signal }
          );
          if (!statusRes.ok) {
            const errPayload = (await statusRes
              .json()
              .catch(() => null)) as { error?: string } | null;
            throw new Error(
              errPayload?.error ||
                `MP4 durum sorgusu başarısız (HTTP ${statusRes.status})`
            );
          }
          const st = (await statusRes.json()) as {
            status: "uploading" | "converting" | "ready" | "error";
            progressPct?: number;
            totalBytes?: number;
            error?: string | null;
          };
          if (st.status === "error") {
            throw new Error(st.error || "FFmpeg MP4 dönüşümünde hata oluştu.");
          }
          if (st.status === "ready") {
            totalMp4Bytes = st.totalBytes ?? 0;
            setExportProgress(90);
            break;
          }
          const pct = Math.max(0, Math.min(100, st.progressPct ?? 0));
          setExportProgress(62 + Math.round((pct / 100) * 28));
        }

        if (totalMp4Bytes < 1024) {
          throw new Error("Dönüştürülen MP4 dosyası boş görünüyor.");
        }

        if (serverSaveFilename) {
          try {
            const saveRes = await fetch(
              `/api/video/mp4/save/${encodeURIComponent(jobId)}`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ filename: serverSaveFilename }),
                signal: abortController.signal,
              }
            );
            if (saveRes.ok) {
              const saveData = (await saveRes.json().catch(() => null)) as {
                ok?: boolean;
                files?: string[];
              } | null;
              if (saveData?.ok && Array.isArray(saveData.files)) {
                serverVideoFilesRef.current = saveData.files;
                setServerVideoFiles(saveData.files);
              } else {
                void refreshApiStatus();
              }
            }
          } catch (saveErr) {
            if (
              saveErr instanceof DOMException &&
              saveErr.name === "AbortError"
            ) {
              throw saveErr;
            }
          }
        }

        setMp4ConvertStage("download");
        const mp4Parts: ArrayBuffer[] = [];
        for (let offset = 0; offset < totalMp4Bytes; offset += CHUNK_SIZE) {
          if (exportCancelledRef.current) {
            throw new DOMException("Aborted", "AbortError");
          }
          const len = Math.min(CHUNK_SIZE, totalMp4Bytes - offset);
          const dlRes = await fetch(
            `/api/video/mp4/download/${encodeURIComponent(jobId)}?offset=${offset}&length=${len}`,
            { signal: abortController.signal }
          );
          if (!dlRes.ok) {
            throw new Error(
              `MP4 indirilemedi (HTTP ${dlRes.status})`
            );
          }
          const buf = await dlRes.arrayBuffer();
          if (buf.byteLength === 0) break;
          mp4Parts.push(buf);
          setExportProgress(
            90 + Math.round(((offset + buf.byteLength) / totalMp4Bytes) * 10)
          );
        }

        const mp4Blob = new Blob(mp4Parts, { type: "video/mp4" });
        if (mp4Blob.size < 1024) {
          throw new Error("İndirilen MP4 dosyası eksik görünüyor.");
        }
        triggerFileDownload(mp4Blob, `${mp4BaseFilename}.mp4`);
      } catch (err: unknown) {
        if (
          exportCancelledRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : "MP4 dönüştürme tamamlanamadı.";
        setVoicingStatus((prev) => ({
          ...prev,
          error: `MP4 dönüşümü başarısız oldu (${message}); ham .${fallbackExt} kaydı indirildi.`,
        }));
        triggerFileDownload(recordedBlob, `${mp4BaseFilename}.${fallbackExt}`);
      } finally {
        if (jobId) {
          void fetch(`/api/video/mp4/${encodeURIComponent(jobId)}`, {
            method: "DELETE",
            keepalive: true,
          }).catch(() => {});
        }
        if (activeMp4JobIdRef.current === jobId) {
          activeMp4JobIdRef.current = null;
        }
        if (mp4ConvertAbortRef.current === abortController) {
          mp4ConvertAbortRef.current = null;
        }
        isConvertingMp4Ref.current = false;
        setIsConvertingMp4(false);
        setMp4ConvertStage(null);
        setExportProgress(0);
        setActiveExportTarget(null);
      }
    },
    [refreshApiStatus]
  );

  const exportVideoWebm = useCallback(
    (options?: { silent?: boolean; sceneId?: string; segmentIndex?: number }) => {
      const silentMode = options?.silent ?? draftVoiceModeRef.current;
      const targetSceneId = options?.sceneId;
      const targetSegmentIndex =
        typeof options?.segmentIndex === "number" ? options.segmentIndex : undefined;
      const exportTarget: VideoExportTarget = targetSceneId
        ? typeof targetSegmentIndex === "number"
          ? {
              kind: "segment",
              sceneId: targetSceneId,
              segmentIndex: targetSegmentIndex,
              silent: silentMode,
            }
          : { kind: "scene", sceneId: targetSceneId, silent: silentMode }
        : { kind: "full", silent: silentMode };

      unlockAudioContext();
      const canvas = canvasRef.current;
      if (!canvas || isExportingRef.current || isConvertingMp4Ref.current) return;

      if (
        typeof MediaRecorder === "undefined" ||
        typeof canvas.captureStream !== "function"
      ) {
        setVoicingStatus((prev) => ({
          ...prev,
          error:
            "Bu mobil tarayıcı doğrudan video kaydını desteklemiyor; masaüstü tarayıcı üzerinden video çıktısı alabilirsiniz.",
        }));
        return;
      }

      const candidates = [
        { mime: "video/webm;codecs=vp9,opus", ext: "webm" },
        { mime: "video/webm;codecs=vp8,opus", ext: "webm" },
        { mime: "video/webm", ext: "webm" },
        { mime: "video/mp4", ext: "mp4" },
      ];
      const picked = candidates.find((c) => MediaRecorder.isTypeSupported(c.mime));

      if (!picked) {
        setVoicingStatus((prev) => ({
          ...prev,
          error:
            "Tarayıcınız desteklenen bir video kayıt formatı sunmuyor. Masaüstü Chrome/Edge üzerinden dışa aktarabilirsiniz.",
        }));
        return;
      }

      pausePlayback();
      exportCancelledRef.current = false;
      exportSilentOnlyRef.current = silentMode;
      isExportingRef.current = true;
      setActiveExportTarget(exportTarget);
      setIsExportingWebm(true);
      setIsExportingSilent(silentMode);
      setExportProgress(0);

      const cleanupWorker = () => {
        if (exportWorkerCleanupRef.current) {
          exportWorkerCleanupRef.current();
          exportWorkerCleanupRef.current = null;
        }
      };

      void (async () => {
        try {
          if (!silentMode && !draftVoiceModeRef.current) {
            if (targetSceneId) {
              await ensureSceneAudioLoaded(targetSceneId);
            } else {
              await ensureAllScenesAudioLoaded();
            }
            if (exportCancelledRef.current) {
              isExportingRef.current = false;
              exportSilentOnlyRef.current = false;
              setIsExportingWebm(false);
              setIsExportingSilent(false);
              setExportProgress(0);
              setActiveExportTarget(null);
              return;
            }
          }

          const { live: liveEntries, liveTotal } = getLiveTimeline();
          if (liveTotal <= 0) {
            throw new Error("Zaman çizelgesi süresi hesaplanamadı.");
          }

          let rangeStartSec = 0;
          let rangeEndSec = liveTotal;
          let baseFilename = silentMode
            ? "allah-bu-ornekle-ne-demek-istedi-9x16-sessiz"
            : "allah-bu-ornekle-ne-demek-istedi-9x16";
          let serverSaveFilename = `${baseFilename}.mp4`;

          if (targetSceneId) {
            const targetEntry = liveEntries.find(
              (e) => e.scene.id === targetSceneId
            );
            if (!targetEntry) {
              throw new Error("Dışa aktarılacak sahne bulunamadı.");
            }
            if (typeof targetSegmentIndex === "number") {
              const spans =
                getSceneSegmentTimings(
                  targetEntry.scene,
                  audioAssetsRef.current[targetEntry.scene.id],
                  ttsSpeedRef.current
                ) || [];
              const span = spans[targetSegmentIndex];
              if (!span) {
                throw new Error("Dışa aktarılacak bölüm zamanlaması bulunamadı.");
              }
              const segStart =
                targetEntry.startSec + span.startProgress * targetEntry.durationSec;
              const nextSpan = spans[targetSegmentIndex + 1];
              const rawSegEnd =
                targetEntry.startSec + span.endProgress * targetEntry.durationSec;
              const nextSegStart = nextSpan
                ? targetEntry.startSec +
                  nextSpan.startProgress * targetEntry.durationSec
                : targetEntry.endSec;
              const segPauseAfter =
                targetEntry.scene.segments?.[targetSegmentIndex]?.pauseAfterSec ?? 0;
              const tailSec = Math.max(0.15, segPauseAfter);
              const segEnd = nextSpan
                ? Math.min(nextSegStart, Math.max(segStart + 0.35, rawSegEnd + tailSec))
                : targetEntry.endSec;
              rangeStartSec = Math.max(0, segStart);
              rangeEndSec = Math.min(
                liveTotal,
                Math.max(rangeStartSec + 0.25, segEnd)
              );
              const rawSegText =
                targetEntry.scene.segments?.[targetSegmentIndex]?.text ||
                targetEntry.scene.segments?.[targetSegmentIndex]?.customLabel ||
                targetEntry.scene.segments?.[targetSegmentIndex]?.verseRef ||
                targetEntry.scene.segments?.[targetSegmentIndex]?.visualPhase ||
                targetEntry.scene.narration ||
                "";
              const cleanLabel =
                parseNarrationWithBullets(rawSegText).spokenText || rawSegText;
              serverSaveFilename = buildDescriptiveVideoFilename(
                targetEntry.scene.index,
                targetSegmentIndex,
                cleanLabel,
                silentMode
              );
              baseFilename = serverSaveFilename.replace(/\.mp4$/i, "");
            } else {
              rangeStartSec = Math.max(0, targetEntry.startSec);
              rangeEndSec = Math.min(
                liveTotal,
                Math.max(rangeStartSec + 0.25, targetEntry.endSec)
              );
              serverSaveFilename = buildSceneVideoFilename(
                targetEntry.scene.index,
                silentMode
              );
              baseFilename = serverSaveFilename.replace(/\.mp4$/i, "");
            }
          }

          const clipDuration = Math.max(0.1, rangeEndSec - rangeStartSec);

          let preRenderedMasterWav: Uint8Array | null = null;
          if (!silentMode) {
            try {
              preRenderedMasterWav = await renderOfflineMasterAudioWav(
                liveEntries,
                liveTotal,
                audioAssetsRef.current,
                targetSceneId
                  ? { startSec: rangeStartSec, endSec: rangeEndSec }
                  : undefined
              );
            } catch {
              preRenderedMasterWav = null;
            }
            if (exportCancelledRef.current) {
              isExportingRef.current = false;
              exportSilentOnlyRef.current = false;
              setIsExportingWebm(false);
              setIsExportingSilent(false);
              setExportProgress(0);
              setActiveExportTarget(null);
              return;
            }
          }

          const ctx = ensureAudioContext();
          if (ctx.state === "suspended") {
            await ctx.resume().catch(() => {});
          }
          const audioDest = ctx.createMediaStreamDestination();
          exportDestRef.current = audioDest;

          if (silentMode) {
            const osc = ctx.createOscillator();
            const silentGain = ctx.createGain();
            silentGain.gain.value = 0;
            osc.connect(silentGain);
            silentGain.connect(audioDest);
            osc.start();
            exportSilentCleanupRef.current = () => {
              try {
                osc.stop();
                osc.disconnect();
              } catch {
                // Ignore
              }
              try {
                silentGain.disconnect();
              } catch {
                // Ignore
              }
            };
          } else {
            exportSilentCleanupRef.current = null;
            if (masterOutputRef.current) {
              masterOutputRef.current.connect(audioDest);
            }
          }

          const videoStream = canvas.captureStream(30);
          const videoTrack = videoStream.getVideoTracks()[0] as
            | (MediaStreamTrack & { requestFrame?: () => void })
            | undefined;
          const combinedStream = new MediaStream([
            ...videoStream.getVideoTracks(),
            ...audioDest.stream.getAudioTracks(),
          ]);

          const recorder = new MediaRecorder(combinedStream, {
            mimeType: picked.mime,
            videoBitsPerSecond: 6_000_000,
          });
          const chunks: BlobPart[] = [];

          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
              chunks.push(e.data);
            }
          };

          recorder.onstop = () => {
            cleanupWorker();
            isExportingRef.current = false;
            exportSilentOnlyRef.current = false;
            isPlayingRef.current = false;
            setIsPlaying(false);
            setIsExportingWebm(false);
            setIsExportingSilent(false);
            setExportProgress(0);
            exportRecorderRef.current = null;
            stopAudioSource();
            syncBackgroundVideoPlayback(false);
            if (exportEndStopTimerRef.current !== null) {
              clearTimeout(exportEndStopTimerRef.current);
              exportEndStopTimerRef.current = null;
            }
            if (exportSilentCleanupRef.current) {
              exportSilentCleanupRef.current();
              exportSilentCleanupRef.current = null;
            }
            if (!silentMode && masterOutputRef.current && exportDestRef.current) {
              try {
                masterOutputRef.current.disconnect(exportDestRef.current);
              } catch {
                // Ignore
              }
            }
            exportDestRef.current = null;

            if (!exportCancelledRef.current && chunks.length > 0) {
              const blob = new Blob(chunks, { type: picked.mime });
              void convertRecordedBlobToMp4Chunked({
                recordedBlob: blob,
                mp4BaseFilename: baseFilename,
                serverSaveFilename,
                fallbackExt: picked.ext,
                masterAudioWav: preRenderedMasterWav,
                durationSec: clipDuration,
              });
            } else {
              setActiveExportTarget(null);
            }
          };

          exportRecorderRef.current = recorder;

          currentTimeRef.current = rangeStartSec;
          lastSelfDrawnTimeRef.current = rangeStartSec;
          setCurrentTime(rangeStartSec);
          drawFrameAt(rangeStartSec);
          if (typeof videoTrack?.requestFrame === "function") {
            videoTrack.requestFrame();
          }

          recorder.start(250);

          const initialLookup = findSceneAtTimeLive(rangeStartSec);
          let lastSceneId = initialLookup.entry.scene.id;
          lastActiveVerseKeyRef.current = null;
          triggeredCuesRef.current.clear();
          const initProgress =
            initialLookup.entry.durationSec > 0
              ? (rangeStartSec - initialLookup.entry.startSec) /
                initialLookup.entry.durationSec
              : 0;
          getSceneArrivalCues(
            lastSceneId,
            audioAssetsRef.current[lastSceneId]
          ).forEach((threshold, idx) => {
            if (initProgress > threshold + 0.04) {
              triggeredCuesRef.current.add(`${lastSceneId}:${idx}`);
            }
          });
          if (!silentMode) {
            startAudioForOffset(rangeStartSec, true);
          }
          syncBackgroundVideoPlayback(true, rangeStartSec, 1);

          const startPerfMs = performance.now();
          let lastUiUpdateMs = 0;
          let exportStopped = false;

          const stepExportFrame = () => {
            if (exportStopped || exportCancelledRef.current || !isExportingRef.current) {
              return;
            }
            const elapsed = (performance.now() - startPerfMs) / 1000;
            const t = rangeStartSec + elapsed;
            if (elapsed >= clipDuration) {
              exportStopped = true;
              cleanupWorker();
              currentTimeRef.current = rangeEndSec;
              lastSelfDrawnTimeRef.current = rangeEndSec;
              setCurrentTime(rangeEndSec);
              setExportProgress(100);
              drawFrameAt(rangeEndSec);
              if (typeof videoTrack?.requestFrame === "function") {
                videoTrack.requestFrame();
              }
              stopAudioSource();
              syncBackgroundVideoPlayback(false);
              if (exportEndStopTimerRef.current !== null) {
                clearTimeout(exportEndStopTimerRef.current);
              }
              exportEndStopTimerRef.current = window.setTimeout(() => {
                exportEndStopTimerRef.current = null;
                try {
                  if (recorder.state !== "inactive") {
                    recorder.stop();
                  }
                } catch {
                  // Ignore
                }
              }, 260);
              return;
            }

            try {
              const { entry } = findSceneAtTimeLive(t);
              if (entry.scene.id !== lastSceneId) {
                lastSceneId = entry.scene.id;
                lastActiveVerseKeyRef.current = null;
                if (!silentMode) {
                  startAudioForOffset(t, true);
                }
              }
              const localProgress =
                entry.durationSec > 0
                  ? (t - entry.startSec) / entry.durationSec
                  : 0;
              const asset = audioAssetsRef.current[entry.scene.id];
              const activeVerse = getActiveVerseAtProgress(
                entry.scene,
                localProgress,
                asset
              );
              const activeVerseKey =
                activeVerse && activeVerse.verseRef
                  ? `${entry.scene.id}:${activeVerse.verseRef}`
                  : null;
              if (
                !silentMode &&
                activeVerseKey !== null &&
                activeVerseKey !== lastActiveVerseKeyRef.current
              ) {
                playPageTurnSound();
              }
              lastActiveVerseKeyRef.current = activeVerseKey;

              const cues = getSceneArrivalCues(entry.scene.id, asset);
              cues.forEach((threshold, idx) => {
                const cueKey = `${entry.scene.id}:${idx}`;
                if (
                  localProgress >= threshold &&
                  localProgress <= threshold + 0.15 &&
                  !triggeredCuesRef.current.has(cueKey)
                ) {
                  triggeredCuesRef.current.add(cueKey);
                  if (!silentMode) {
                    playArrivalPop(idx % 2 === 0 ? 1 : 1.12);
                  }
                }
              });

              currentTimeRef.current = t;
              lastSelfDrawnTimeRef.current = t;
              drawFrameAt(t, activeVerse);
              if (typeof videoTrack?.requestFrame === "function") {
                videoTrack.requestFrame();
              }

              const nowMs = performance.now();
              if (nowMs - lastUiUpdateMs >= 250) {
                lastUiUpdateMs = nowMs;
                setCurrentTime(t);
                setExportProgress(
                  Math.min(99, Math.round((elapsed / clipDuration) * 100))
                );
              }
            } catch (err) {
              console.error("[exportStep]", err);
            }
          };

          // Web Worker interval avoids Chrome background-tab rAF suspension during 12-minute exports
          let worker: Worker | null = null;
          let workerBlobUrl: string | null = null;
          let fallbackTimerId: number | null = null;
          try {
            const workerSrc =
              "const id = setInterval(() => self.postMessage(1), 33); self.onmessage = () => clearInterval(id);";
            workerBlobUrl = URL.createObjectURL(
              new Blob([workerSrc], { type: "application/javascript" })
            );
            worker = new Worker(workerBlobUrl);
            worker.onmessage = stepExportFrame;
          } catch {
            fallbackTimerId = window.setInterval(stepExportFrame, 33);
          }

          exportWorkerCleanupRef.current = () => {
            if (worker) {
              try {
                worker.postMessage("stop");
                worker.terminate();
              } catch {
                // Ignore
              }
              worker = null;
            }
            if (workerBlobUrl) {
              URL.revokeObjectURL(workerBlobUrl);
              workerBlobUrl = null;
            }
            if (fallbackTimerId !== null) {
              clearInterval(fallbackTimerId);
              fallbackTimerId = null;
            }
          };
        } catch (err: unknown) {
          cleanupWorker();
          isExportingRef.current = false;
          exportSilentOnlyRef.current = false;
          setIsExportingWebm(false);
          setIsExportingSilent(false);
          setActiveExportTarget(null);
          if (exportSilentCleanupRef.current) {
            exportSilentCleanupRef.current();
            exportSilentCleanupRef.current = null;
          }
          setVoicingStatus((prev) => ({
            ...prev,
            error:
              err instanceof Error && err.message
                ? err.message
                : "Video dışa aktarma başlatılamadı.",
          }));
        }
      })();
    },
    [
      unlockAudioContext,
      pausePlayback,
      ensureSceneAudioLoaded,
      ensureAllScenesAudioLoaded,
      ensureAudioContext,
      getLiveTimeline,
      findSceneAtTimeLive,
      drawFrameAt,
      startAudioForOffset,
      stopAudioSource,
      syncBackgroundVideoPlayback,
      playPageTurnSound,
      playArrivalPop,
      renderOfflineMasterAudioWav,
      convertRecordedBlobToMp4Chunked,
    ]
  );

  const cancelWebmExport = useCallback(() => {
    exportCancelledRef.current = true;
    setActiveExportTarget(null);
    if (exportWorkerCleanupRef.current) {
      exportWorkerCleanupRef.current();
      exportWorkerCleanupRef.current = null;
    }
    if (exportEndStopTimerRef.current !== null) {
      clearTimeout(exportEndStopTimerRef.current);
      exportEndStopTimerRef.current = null;
    }
    if (mp4ConvertAbortRef.current) {
      mp4ConvertAbortRef.current.abort();
      mp4ConvertAbortRef.current = null;
    }
    if (activeMp4JobIdRef.current) {
      const abortJobId = activeMp4JobIdRef.current;
      activeMp4JobIdRef.current = null;
      void fetch(`/api/video/mp4/${encodeURIComponent(abortJobId)}`, {
        method: "DELETE",
        keepalive: true,
      }).catch(() => {});
    }
    if (isConvertingMp4Ref.current) {
      isConvertingMp4Ref.current = false;
      setIsConvertingMp4(false);
      setMp4ConvertStage(null);
      setExportProgress(0);
    }
    if (isExportingRef.current) {
      isExportingRef.current = false;
      exportSilentOnlyRef.current = false;
      setIsExportingWebm(false);
      setIsExportingSilent(false);
      setExportProgress(0);
      pausePlayback();
      if (exportRecorderRef.current) {
        try {
          if (exportRecorderRef.current.state !== "inactive") {
            exportRecorderRef.current.stop();
          }
        } catch {
          // Ignore
        }
      }
    }
  }, [pausePlayback]);

  useEffect(() => {
    return () => {
      voicingAbortRef.current?.abort();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (scrubRafRef.current !== null) cancelAnimationFrame(scrubRafRef.current);
      if (exportEndStopTimerRef.current !== null) {
        clearTimeout(exportEndStopTimerRef.current);
      }
      stopAudioSource();
      stopDraftSpeech();
      stopAudioPreview();
      if (bgVideoElRef.current) {
        try {
          bgVideoElRef.current.pause();
          bgVideoElRef.current.removeAttribute("src");
          bgVideoElRef.current.load();
        } catch {
          // Ignore
        }
        bgVideoElRef.current = null;
      }
      if (customBgUrlRef.current) {
        clearBakedBackgroundCacheEntry(`custom::${customBgUrlRef.current}`);
        URL.revokeObjectURL(customBgUrlRef.current);
        customBgUrlRef.current = null;
      }
    };
  }, [stopAudioSource, stopDraftSpeech, stopAudioPreview]);

  const currentSceneEntry = useMemo(() => {
    for (let i = 0; i < timeline.length; i++) {
      if (currentTime < timeline[i].endSec || i === timeline.length - 1) {
        return timeline[i];
      }
    }
    return timeline[0];
  }, [timeline, currentTime]);

  return {
    canvasRef,
    canvasWidth,
    canvasHeight,
    aspectRatio,
    playbackSpeed,
    setPlaybackSpeed,
    ttsSpeed,
    setTtsSpeed,
    applyGlobalTtsSpeed,
    scenes,
    timeline,
    totalDuration,
    currentTime,
    currentSceneEntry,
    isPlaying,
    playingPreviewId,
    voice,
    setVoice,
    ttsModel,
    setTtsModel,
    draftVoiceMode,
    setDraftVoiceMode,
    showSubtitles,
    setShowSubtitles,
    highContrastPreview,
    setHighContrastPreview,
    episodeNumber,
    setEpisodeNumber,
    savedTimingState,
    audioAssets,
    serverAudioFiles,
    serverAudioVoiceByFile,
    serverVideoFiles,
    voicedCount,
    allVoiced,
    voicingStatus,
    apiKeyStatus,
    sceneVoiceDiagnostics,
    refreshApiStatus,
    refreshMediaInventoryForSegment,
    isExportingWebm,
    isExportingSilent,
    activeExportTarget,
    isConvertingMp4,
    mp4ConvertStage,
    exportProgress,
    isExportingAudioZip,
    audioZipProgress,
    isUploadingToGithub,
    githubUploadProgress,
    githubUploadNotification,
    lastGithubSyncReport,
    pendingGithubDiff,
    isCheckingGithubDiff,
    githubDiffError,
    backgroundPreset,
    setBackgroundPreset,
    customBackgroundInfo,
    customBackgroundError,
    uploadCustomBackground,
    clearCustomBackground,
    mediaLibrary,
    isLoadingMediaLibrary,
    isUploadingMedia,
    mediaLibraryNotice,
    refreshMediaLibrary,
    uploadMediaFiles,
    selectMediaAsBackground,
    deleteMediaAsset,
    togglePlay,
    playFromStart,
    beginScrub,
    endScrub,
    seekTo,
    jumpToScene,
    jumpToSegment,
    selectedSegmentAnchor,
    goToAdjacentScene,
    goToAdjacentSegment,
    toggleAudioPreview,
    stopAudioPreview,
    voiceAllScenes,
    cancelVoicing,
    revoiceSingleScene,
    revoiceSingleSegment,
    audioUpdateNotice,
    dismissAudioUpdateNotice,
    updateSceneNarration,
    updateSegmentNarration,
    insertSegmentAfter,
    deleteSegment,
    undoDeleteSegment,
    deletedSegmentsCount,
    deleteSceneAudio,
    deleteSegmentAudio,
    moveSceneOrder,
    updateSceneVoiceId,
    updateSegmentVoiceId,
    updateSceneSpeed,
    updateSegmentSpeed,
    applySceneSettings,
    applySegmentSettings,
    applyBrowserWorkspaceToServer,
    exportAllAudioZip,
    uploadAudioToGithub,
    inspectPendingGithubChanges,
    dismissGithubUploadNotification,
    exportVideoWebm,
    cancelWebmExport,
  };
}
// === KODUN SONU ===