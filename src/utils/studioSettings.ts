import {
  DEFAULT_TTS_SPEED,
  DEFAULT_VOICE_ID,
  EPISODE_1_SCENES,
  NarrationSegment,
  VerseLineItem,
  VideoScene,
  WordEmphasis,
  normalizeTtsSpeed,
  parseNarrationWithBullets,
} from "../data/episodePlan";
import type { ReviewAudioChangeRecord } from "./animationReviewAnalyzer";

export const STUDIO_SETTINGS_STORAGE_KEY = "sekar-studio-workspace-v1";
export const LEGACY_STUDIO_SETTINGS_STORAGE_KEY = "sekar-studio-settings-v1";

export type PersistedBackgroundPreset =
  | "stone-wall"
  | "dim-room"
  | "dark-library"
  | "none"
  | "custom";

export interface PersistedSegmentPatch {
  text?: string;
  voiceIdOverride?: string;
  speedOverride?: number;
  timingOffsetSec?: number;
  audioCleared?: boolean;
}

export interface PersistedSegmentTimingSnapshot {
  kind: "narrator" | "verse";
  startProgress: number;
  endProgress: number;
  startSec?: number;
  endSec?: number;
  visualPhase?: string;
  segmentSource?: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
  speedUsed?: number;
}

export interface PersistedScenePatch {
  narration?: string;
  voiceIdOverride?: string;
  speedOverride?: number;
  timingOffsetSec?: number;
  defaultDurationSec?: number;
  hideWatermark?: boolean;
  showCornerSekar?: boolean;
  audioCleared?: boolean;
  segments?: Record<number, PersistedSegmentPatch>;
  customSegments?: NarrationSegment[];
  lastGeneratedSignature?: string;
  lastGeneratedVoiceId?: string;
  lastGeneratedModel?: string;
  lastGeneratedSpeed?: number;
}

export interface PersistedCustomBackground {
  name: string;
  kind: "image" | "video";
  url: string;
}

export interface PersistedAnimationSettings {
  backgroundPreset: PersistedBackgroundPreset;
  customBackground?: PersistedCustomBackground;
  showSubtitles: boolean;
  highContrastPreview: boolean;
  draftVoiceMode: boolean;
  episodeNumber?: string;
}

export interface PersistedTimingOffsets {
  sceneOffsetsSec: Record<string, number>;
  segmentOffsetsSec: Record<string, number>;
  sceneDurationsSec: Record<string, number>;
  segmentSpansByScene: Record<string, PersistedSegmentTimingSnapshot[]>;
  rippleHistory?: ReviewAudioChangeRecord[];
}

export interface PersistedStudioSettings {
  version: 1;
  updatedAt: number;
  savedToGithubAt?: number | null;
  globalVoiceId: string;
  ttsModel: string;
  globalTtsSpeed: number;
  playbackSpeed?: number;
  backgroundPreset?: PersistedBackgroundPreset;
  animationSettings?: PersistedAnimationSettings;
  sceneOrder?: string[];
  timingOffsets?: PersistedTimingOffsets;
  scenes: Record<string, PersistedScenePatch>;
}

const VALID_MODELS = new Set([
  "eleven_multilingual_v2",
  "eleven_turbo_v2_5",
  "eleven_flash_v2_5",
]);

const VALID_BG_PRESETS = new Set<PersistedBackgroundPreset>([
  "stone-wall",
  "dim-room",
  "dark-library",
  "none",
  "custom",
]);

const VALID_PLAYBACK_SPEEDS = new Set([0.5, 1, 1.5, 2]);
const VALID_SEG_SOURCES = new Set([
  "local-mp3",
  "cache-idb",
  "cache-server",
  "api-fresh",
]);

function cleanVoiceString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : undefined;
}

function sanitizeFiniteNumber(
  raw: unknown,
  min = -3600,
  max = 3600
): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return Math.max(min, Math.min(max, Math.round(raw * 1000) / 1000));
}

function sanitizeNumberRecord(
  raw: unknown,
  min = -3600,
  max = 3600
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k) continue;
    const num = sanitizeFiniteNumber(v, min, max);
    if (num !== undefined) {
      out[k] = num;
    }
  }
  return out;
}

function sanitizeSegmentTimingSnapshotArray(
  raw: unknown
): PersistedSegmentTimingSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedSegmentTimingSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<PersistedSegmentTimingSnapshot>;
    const startProgress =
      typeof obj.startProgress === "number" && Number.isFinite(obj.startProgress)
        ? Math.max(0, Math.min(1, obj.startProgress))
        : null;
    const endProgress =
      typeof obj.endProgress === "number" && Number.isFinite(obj.endProgress)
        ? Math.max(0, Math.min(1, obj.endProgress))
        : null;
    if (startProgress === null || endProgress === null) continue;
    const snap: PersistedSegmentTimingSnapshot = {
      kind: obj.kind === "verse" ? "verse" : "narrator",
      startProgress,
      endProgress: Math.max(startProgress, endProgress),
    };
    const startSec = sanitizeFiniteNumber(obj.startSec, 0, 3600);
    const endSec = sanitizeFiniteNumber(obj.endSec, 0, 3600);
    if (startSec !== undefined) snap.startSec = startSec;
    if (endSec !== undefined) {
      snap.endSec = startSec !== undefined ? Math.max(startSec, endSec) : endSec;
    }
    if (typeof obj.visualPhase === "string" && obj.visualPhase.trim()) {
      snap.visualPhase = obj.visualPhase.trim();
    }
    if (
      typeof obj.segmentSource === "string" &&
      VALID_SEG_SOURCES.has(obj.segmentSource)
    ) {
      snap.segmentSource = obj.segmentSource as PersistedSegmentTimingSnapshot["segmentSource"];
    }
    if (typeof obj.speedUsed === "number" && Number.isFinite(obj.speedUsed)) {
      snap.speedUsed = normalizeTtsSpeed(obj.speedUsed);
    }
    out.push(snap);
  }
  return out;
}

function sanitizeRippleHistory(raw: unknown): ReviewAudioChangeRecord[] {
  if (!Array.isArray(raw)) return [];
  const validTypes = new Set([
    "revoice-segment",
    "revoice-scene",
    "edit-text",
    "delete-segment",
    "settings-change",
  ]);
  const out: ReviewAudioChangeRecord[] = [];
  for (const item of raw.slice(-50)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Partial<ReviewAudioChangeRecord>;
    if (
      typeof r.id !== "string" ||
      typeof r.type !== "string" ||
      !validTypes.has(r.type) ||
      typeof r.sceneId !== "string" ||
      typeof r.sceneIndex !== "number" ||
      typeof r.sceneTitle !== "string"
    ) {
      continue;
    }
    out.push({
      id: r.id,
      type: r.type as ReviewAudioChangeRecord["type"],
      sceneId: r.sceneId,
      sceneIndex: r.sceneIndex,
      sceneTitle: r.sceneTitle,
      ...(typeof r.segmentIndex === "number"
        ? { segmentIndex: r.segmentIndex }
        : {}),
      ...(typeof r.segmentLabel === "string"
        ? { segmentLabel: r.segmentLabel }
        : {}),
      ...(typeof r.oldText === "string" ? { oldText: r.oldText } : {}),
      ...(typeof r.newText === "string" ? { newText: r.newText } : {}),
      ...(typeof r.oldDurationSec === "number" &&
      Number.isFinite(r.oldDurationSec)
        ? { oldDurationSec: r.oldDurationSec }
        : {}),
      ...(typeof r.newDurationSec === "number" &&
      Number.isFinite(r.newDurationSec)
        ? { newDurationSec: r.newDurationSec }
        : {}),
      ...(typeof r.deltaSec === "number" && Number.isFinite(r.deltaSec)
        ? { deltaSec: r.deltaSec }
        : {}),
      ...(typeof r.rippleShiftedCount === "number" &&
      Number.isFinite(r.rippleShiftedCount)
        ? { rippleShiftedCount: r.rippleShiftedCount }
        : {}),
      timestamp:
        typeof r.timestamp === "number" && Number.isFinite(r.timestamp)
          ? r.timestamp
          : Date.now(),
    });
  }
  return out;
}

export function sanitizePersistedStudioSettings(
  raw: unknown
): PersistedStudioSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<PersistedStudioSettings>;
  if (obj.version !== 1) return null;

  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
      ? obj.updatedAt
      : Date.now();

  const savedToGithubAt =
    typeof obj.savedToGithubAt === "number" &&
    Number.isFinite(obj.savedToGithubAt)
      ? obj.savedToGithubAt
      : null;

  const rawGlobalVoice =
    typeof obj.globalVoiceId === "string" ? obj.globalVoiceId.trim() : "";
  const globalVoiceId = rawGlobalVoice || DEFAULT_VOICE_ID;

  const rawModel =
    typeof obj.ttsModel === "string" ? obj.ttsModel.trim() : "";
  const ttsModel = VALID_MODELS.has(rawModel)
    ? rawModel
    : "eleven_multilingual_v2";

  const globalTtsSpeed = normalizeTtsSpeed(
    typeof obj.globalTtsSpeed === "number"
      ? obj.globalTtsSpeed
      : DEFAULT_TTS_SPEED
  );

  const playbackSpeed =
    typeof obj.playbackSpeed === "number" &&
    VALID_PLAYBACK_SPEEDS.has(obj.playbackSpeed)
      ? obj.playbackSpeed
      : 1;

  const sanitizedScenes: Record<string, PersistedScenePatch> = {};
  if (obj.scenes && typeof obj.scenes === "object") {
    for (const [sceneId, rawPatch] of Object.entries(obj.scenes)) {
      if (!sceneId || !rawPatch || typeof rawPatch !== "object") continue;
      const p = rawPatch as PersistedScenePatch;
      const cleanPatch: PersistedScenePatch = {};

      if (
        typeof p.narration === "string" &&
        (p.narration.trim().length > 0 ||
          (Array.isArray(p.customSegments) && p.customSegments.length > 0))
      ) {
        cleanPatch.narration = p.narration;
      }
      const sceneVoice = cleanVoiceString(p.voiceIdOverride);
      if (sceneVoice) {
        cleanPatch.voiceIdOverride = sceneVoice;
      }
      if (
        typeof p.speedOverride === "number" &&
        Number.isFinite(p.speedOverride)
      ) {
        cleanPatch.speedOverride = normalizeTtsSpeed(p.speedOverride);
      }
      const sceneOffset = sanitizeFiniteNumber(p.timingOffsetSec, -600, 600);
      if (sceneOffset !== undefined && Math.abs(sceneOffset) >= 0.001) {
        cleanPatch.timingOffsetSec = sceneOffset;
      }
      const durOverride = sanitizeFiniteNumber(p.defaultDurationSec, 2, 600);
      if (durOverride !== undefined) {
        cleanPatch.defaultDurationSec = durOverride;
      }
      if (typeof p.hideWatermark === "boolean") {
        cleanPatch.hideWatermark = p.hideWatermark;
      }
      if (typeof p.showCornerSekar === "boolean") {
        cleanPatch.showCornerSekar = p.showCornerSekar;
      }
      if (p.audioCleared === true) {
        cleanPatch.audioCleared = true;
      }
      if (
        typeof p.lastGeneratedSignature === "string" &&
        p.lastGeneratedSignature.trim().length > 0
      ) {
        cleanPatch.lastGeneratedSignature = p.lastGeneratedSignature.trim();
      }
      const lastVoice = cleanVoiceString(p.lastGeneratedVoiceId);
      if (lastVoice) {
        cleanPatch.lastGeneratedVoiceId = lastVoice;
      }
      if (
        typeof p.lastGeneratedModel === "string" &&
        VALID_MODELS.has(p.lastGeneratedModel.trim())
      ) {
        cleanPatch.lastGeneratedModel = p.lastGeneratedModel.trim();
      }
      if (
        typeof p.lastGeneratedSpeed === "number" &&
        Number.isFinite(p.lastGeneratedSpeed)
      ) {
        cleanPatch.lastGeneratedSpeed = normalizeTtsSpeed(p.lastGeneratedSpeed);
      }

      if (p.segments && typeof p.segments === "object") {
        const cleanSegs: Record<number, PersistedSegmentPatch> = {};
        for (const [idxKey, rawSeg] of Object.entries(p.segments)) {
          const idx = Number(idxKey);
          if (
            !Number.isInteger(idx) ||
            idx < 0 ||
            !rawSeg ||
            typeof rawSeg !== "object"
          ) {
            continue;
          }
          const segPatch: PersistedSegmentPatch = {};
          if (typeof rawSeg.text === "string") {
            segPatch.text = rawSeg.text;
          }
          const segVoice = cleanVoiceString(rawSeg.voiceIdOverride);
          if (segVoice) {
            segPatch.voiceIdOverride = segVoice;
          }
          if (
            typeof rawSeg.speedOverride === "number" &&
            Number.isFinite(rawSeg.speedOverride)
          ) {
            segPatch.speedOverride = normalizeTtsSpeed(rawSeg.speedOverride);
          }
          const segOffset = sanitizeFiniteNumber(
            rawSeg.timingOffsetSec,
            -600,
            600
          );
          if (segOffset !== undefined && Math.abs(segOffset) >= 0.001) {
            segPatch.timingOffsetSec = segOffset;
          }
          if (rawSeg.audioCleared === true) {
            segPatch.audioCleared = true;
          }
          if (Object.keys(segPatch).length > 0) {
            cleanSegs[idx] = segPatch;
          }
        }
        if (Object.keys(cleanSegs).length > 0) {
          cleanPatch.segments = cleanSegs;
        }
      }

      if (Array.isArray(p.customSegments) && p.customSegments.length > 0) {
        const cleanCustom: NarrationSegment[] = [];
        for (const rawSeg of p.customSegments) {
          if (!rawSeg || typeof rawSeg !== "object") continue;
          const text = typeof rawSeg.text === "string" ? rawSeg.text : "";
          const seg: NarrationSegment = {
            kind: rawSeg.kind === "verse" ? "verse" : "narrator",
            text,
          };
          if (typeof rawSeg.customLabel === "string" && rawSeg.customLabel.trim()) {
            seg.customLabel = rawSeg.customLabel.trim();
          }
          const segVoice = cleanVoiceString(rawSeg.voiceIdOverride);
          if (segVoice) seg.voiceIdOverride = segVoice;
          if (
            typeof rawSeg.speedOverride === "number" &&
            Number.isFinite(rawSeg.speedOverride)
          ) {
            seg.speedOverride = normalizeTtsSpeed(rawSeg.speedOverride);
          }
          if (typeof rawSeg.verseRef === "string") seg.verseRef = rawSeg.verseRef;
          if (typeof rawSeg.verseArabic === "string") {
            seg.verseArabic = rawSeg.verseArabic;
          }
          if (typeof rawSeg.verseTurkish === "string") {
            seg.verseTurkish = rawSeg.verseTurkish;
          }
          if (typeof rawSeg.visualPhase === "string") {
            seg.visualPhase = rawSeg.visualPhase;
          }
          if (typeof rawSeg.keepTurkishDock === "boolean") {
            seg.keepTurkishDock = rawSeg.keepTurkishDock;
          }
          if (typeof rawSeg.compactInternalPauses === "boolean") {
            seg.compactInternalPauses = rawSeg.compactInternalPauses;
          }
          if (rawSeg.audioCleared === true) {
            seg.audioCleared = true;
          }
          if (
            typeof rawSeg.pauseBeforeSec === "number" &&
            Number.isFinite(rawSeg.pauseBeforeSec) &&
            rawSeg.pauseBeforeSec >= 0
          ) {
            seg.pauseBeforeSec = rawSeg.pauseBeforeSec;
          }
          if (
            typeof rawSeg.pauseAfterSec === "number" &&
            Number.isFinite(rawSeg.pauseAfterSec) &&
            rawSeg.pauseAfterSec >= 0
          ) {
            seg.pauseAfterSec = rawSeg.pauseAfterSec;
          }
          if (
            rawSeg.internalPauseAfterPhrase &&
            typeof rawSeg.internalPauseAfterPhrase === "object" &&
            typeof rawSeg.internalPauseAfterPhrase.phrase === "string" &&
            rawSeg.internalPauseAfterPhrase.phrase.trim() &&
            typeof rawSeg.internalPauseAfterPhrase.pauseSec === "number" &&
            Number.isFinite(rawSeg.internalPauseAfterPhrase.pauseSec) &&
            rawSeg.internalPauseAfterPhrase.pauseSec >= 0
          ) {
            seg.internalPauseAfterPhrase = {
              phrase: rawSeg.internalPauseAfterPhrase.phrase,
              pauseSec: rawSeg.internalPauseAfterPhrase.pauseSec,
            };
          }
          if (Array.isArray(rawSeg.verseLines)) {
            const lines: VerseLineItem[] = rawSeg.verseLines
              .filter(
                (vl) =>
                  vl &&
                  typeof vl === "object" &&
                  typeof vl.verseNumber === "string" &&
                  typeof vl.arabic === "string" &&
                  typeof vl.turkish === "string"
              )
              .map((vl) => ({
                verseNumber: vl.verseNumber,
                arabic: vl.arabic,
                turkish: vl.turkish,
                ...(typeof vl.neonNumber === "boolean"
                  ? { neonNumber: vl.neonNumber }
                  : {}),
              }));
            if (lines.length > 0) seg.verseLines = lines;
          }
          if (Array.isArray(rawSeg.emphasisWords)) {
            const emps: WordEmphasis[] = rawSeg.emphasisWords
              .filter(
                (ew) =>
                  ew &&
                  typeof ew === "object" &&
                  typeof ew.word === "string" &&
                  typeof ew.color === "string" &&
                  typeof ew.startRatio === "number" &&
                  typeof ew.endRatio === "number"
              )
              .map((ew) => ({
                word: ew.word,
                color: ew.color,
                startRatio: ew.startRatio,
                endRatio: ew.endRatio,
              }));
            if (emps.length > 0) seg.emphasisWords = emps;
          }
          cleanCustom.push(seg);
        }
        if (cleanCustom.length > 0) {
          cleanPatch.customSegments = cleanCustom;
        }
      }

      if (Object.keys(cleanPatch).length > 0) {
        sanitizedScenes[sceneId] = cleanPatch;
      }
    }
  }

  const rawBgCandidate =
    typeof obj.animationSettings?.backgroundPreset === "string"
      ? obj.animationSettings.backgroundPreset.trim()
      : typeof obj.backgroundPreset === "string"
        ? obj.backgroundPreset.trim()
        : "";
  const backgroundPreset: PersistedBackgroundPreset = VALID_BG_PRESETS.has(
    rawBgCandidate as PersistedBackgroundPreset
  )
    ? (rawBgCandidate as PersistedBackgroundPreset)
    : "stone-wall";

  const rawEpisodeNumber = obj.animationSettings?.episodeNumber;
  const episodeNumber =
    typeof rawEpisodeNumber === "string"
      ? rawEpisodeNumber.trim().slice(0, 12)
      : "1";

  const rawCustomBg = obj.animationSettings?.customBackground;
  const customBackground: PersistedCustomBackground | undefined =
    rawCustomBg &&
    typeof rawCustomBg === "object" &&
    typeof rawCustomBg.name === "string" &&
    rawCustomBg.name.trim().length > 0 &&
    (rawCustomBg.kind === "image" || rawCustomBg.kind === "video") &&
    typeof rawCustomBg.url === "string" &&
    (rawCustomBg.url.startsWith("/photos/") || rawCustomBg.url.startsWith("/videos/"))
      ? {
          name: rawCustomBg.name.trim().slice(0, 180),
          kind: rawCustomBg.kind,
          url: rawCustomBg.url.trim(),
        }
      : undefined;

  const resolvedBgPreset: PersistedBackgroundPreset =
    backgroundPreset === "custom" && !customBackground
      ? "stone-wall"
      : backgroundPreset;

  const animationSettings: PersistedAnimationSettings = {
    backgroundPreset: resolvedBgPreset,
    ...(customBackground ? { customBackground } : {}),
    showSubtitles:
      typeof obj.animationSettings?.showSubtitles === "boolean"
        ? obj.animationSettings.showSubtitles
        : false,
    highContrastPreview:
      typeof obj.animationSettings?.highContrastPreview === "boolean"
        ? obj.animationSettings.highContrastPreview
        : true,
    draftVoiceMode:
      typeof obj.animationSettings?.draftVoiceMode === "boolean"
        ? obj.animationSettings.draftVoiceMode
        : false,
    episodeNumber,
  };

  const sceneOrder = Array.isArray(obj.sceneOrder)
    ? Array.from(
        new Set(
          obj.sceneOrder
            .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
            .map((id) => id.trim())
        )
      )
    : undefined;

  const rawOffsets = obj.timingOffsets;
  const segmentSpansByScene: Record<string, PersistedSegmentTimingSnapshot[]> =
    {};
  if (
    rawOffsets?.segmentSpansByScene &&
    typeof rawOffsets.segmentSpansByScene === "object"
  ) {
    for (const [sid, arr] of Object.entries(rawOffsets.segmentSpansByScene)) {
      if (!sid) continue;
      const cleanArr = sanitizeSegmentTimingSnapshotArray(arr);
      if (cleanArr.length > 0) {
        segmentSpansByScene[sid] = cleanArr;
      }
    }
  }

  const timingOffsets: PersistedTimingOffsets = {
    sceneOffsetsSec: sanitizeNumberRecord(rawOffsets?.sceneOffsetsSec, -600, 600),
    segmentOffsetsSec: sanitizeNumberRecord(
      rawOffsets?.segmentOffsetsSec,
      -600,
      600
    ),
    sceneDurationsSec: sanitizeNumberRecord(
      rawOffsets?.sceneDurationsSec,
      0.5,
      1200
    ),
    segmentSpansByScene,
    rippleHistory: sanitizeRippleHistory(rawOffsets?.rippleHistory),
  };

  return {
    version: 1,
    updatedAt,
    savedToGithubAt,
    globalVoiceId,
    ttsModel,
    globalTtsSpeed,
    playbackSpeed,
    backgroundPreset: resolvedBgPreset,
    animationSettings,
    sceneOrder: sceneOrder && sceneOrder.length > 0 ? sceneOrder : undefined,
    timingOffsets,
    scenes: sanitizedScenes,
  };
}

export function readStudioSettingsFromLocalStorage(): PersistedStudioSettings | null {
  if (typeof window === "undefined") return null;
  try {
    const raw =
      window.localStorage.getItem(STUDIO_SETTINGS_STORAGE_KEY) ||
      window.localStorage.getItem(LEGACY_STUDIO_SETTINGS_STORAGE_KEY);
    if (!raw) return null;
    return sanitizePersistedStudioSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeStudioSettingsToLocalStorage(
  settings: PersistedStudioSettings
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      STUDIO_SETTINGS_STORAGE_KEY,
      JSON.stringify(settings)
    );
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export function clearLegacyLocalStorageWorkspace(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LEGACY_STUDIO_SETTINGS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export async function fetchProjectStateFromPublic(): Promise<PersistedStudioSettings | null> {
  try {
    const res = await fetch("/project-state.json", { cache: "no-store" });
    if (!res.ok) return null;
    const rawText = await res.text();
    if (!rawText.trim()) return null;
    const parsed = JSON.parse(rawText) as unknown;
    return sanitizePersistedStudioSettings(parsed);
  } catch {
    return null;
  }
}

export async function fetchStudioSettingsFromServer(): Promise<PersistedStudioSettings | null> {
  try {
    const res = await fetch("/api/studio/settings", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; settings?: unknown };
    if (!data?.ok || !data.settings) return null;
    return sanitizePersistedStudioSettings(data.settings);
  } catch {
    return null;
  }
}

export async function saveStudioSettingsToServer(
  settings: PersistedStudioSettings
): Promise<void> {
  try {
    await fetch("/api/studio/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
  } catch {
    // Non-fatal: localStorage temporary workspace already holds current state
  }
}

export async function saveProjectStateToServer(
  settings: PersistedStudioSettings
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch("/api/project-state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectState: settings }),
    });
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) errMsg = data.error;
      } catch {
        // Ignore JSON parse errors
      }
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Sunucuya bağlanılamadı.",
    };
  }
}

export function applyPersistedPatchesToScenes(
  baseScenes: VideoScene[],
  settings: PersistedStudioSettings | null
): VideoScene[] {
  if (!settings) return baseScenes;

  const patched = baseScenes.map((baseScene) => {
    const patch = settings.scenes?.[baseScene.id];
    if (!patch) return baseScene;

    let nextSegments = baseScene.segments
      ? baseScene.segments.map((seg) => ({ ...seg }))
      : undefined;
    let nextNarration = baseScene.narration;
    let nextSubtitle = baseScene.subtitleText;
    let segmentsWerePatched = false;

    if (patch.customSegments && patch.customSegments.length > 0) {
      nextSegments = patch.customSegments.map((seg) => ({ ...seg }));
      const nonEmptyTexts = nextSegments
        .map((s) => s.text)
        .filter((t) => t.trim().length > 0);
      nextNarration = nonEmptyTexts.join("\n");
      nextSubtitle = parseNarrationWithBullets(nextNarration).spokenText;
      segmentsWerePatched = true;
    } else if (nextSegments && patch.segments) {
      for (const [idxStr, segPatch] of Object.entries(patch.segments)) {
        const idx = Number(idxStr);
        if (!Number.isInteger(idx) || idx < 0 || idx >= nextSegments.length) {
          continue;
        }
        const cur = nextSegments[idx];
        nextSegments[idx] = {
          ...cur,
          text: segPatch.text ?? cur.text,
          voiceIdOverride: segPatch.voiceIdOverride ?? cur.voiceIdOverride,
          speedOverride:
            typeof segPatch.speedOverride === "number"
              ? normalizeTtsSpeed(segPatch.speedOverride)
              : cur.speedOverride,
          ...(segPatch.audioCleared ? { audioCleared: true } : {}),
        };
        if (segPatch.text !== undefined) {
          segmentsWerePatched = true;
        }
      }
      if (segmentsWerePatched) {
        const nonEmptyTexts = nextSegments
          .map((s) => s.text)
          .filter((t) => t.trim().length > 0);
        nextNarration = nonEmptyTexts.join("\n");
        nextSubtitle = parseNarrationWithBullets(nextNarration).spokenText;
      }
    }

    if (patch.narration && !segmentsWerePatched) {
      if (patch.narration !== baseScene.narration) {
        nextNarration = patch.narration;
        nextSubtitle = parseNarrationWithBullets(patch.narration).spokenText;
        nextSegments = undefined;
      }
    }

    return {
      ...baseScene,
      narration: nextNarration,
      subtitleText: nextSubtitle,
      voiceIdOverride: patch.voiceIdOverride ?? baseScene.voiceIdOverride,
      speedOverride:
        typeof patch.speedOverride === "number"
          ? normalizeTtsSpeed(patch.speedOverride)
          : baseScene.speedOverride,
      defaultDurationSec:
        typeof patch.defaultDurationSec === "number" &&
        Number.isFinite(patch.defaultDurationSec)
          ? patch.defaultDurationSec
          : baseScene.defaultDurationSec,
      hideWatermark:
        typeof patch.hideWatermark === "boolean"
          ? patch.hideWatermark
          : baseScene.hideWatermark,
      showCornerSekar:
        typeof patch.showCornerSekar === "boolean"
          ? patch.showCornerSekar
          : baseScene.showCornerSekar,
      ...(patch.audioCleared ? { audioCleared: true } : {}),
      segments: nextSegments,
    };
  });

  if (settings.sceneOrder && settings.sceneOrder.length > 0) {
    const byId = new Map(patched.map((s) => [s.id, s]));
    const ordered: VideoScene[] = [];
    const seen = new Set<string>();
    for (const id of settings.sceneOrder) {
      const sc = byId.get(id);
      if (sc && !seen.has(id)) {
        ordered.push(sc);
        seen.add(id);
      }
    }
    for (const sc of patched) {
      if (!seen.has(sc.id)) {
        ordered.push(sc);
        seen.add(sc.id);
      }
    }
    return ordered;
  }

  return patched;
}

export function buildPersistedStudioSettings(opts: {
  globalVoiceId: string;
  ttsModel: string;
  globalTtsSpeed: number;
  playbackSpeed?: number;
  backgroundPreset?: string;
  customBackground?: PersistedCustomBackground | null;
  showSubtitles?: boolean;
  highContrastPreview?: boolean;
  draftVoiceMode?: boolean;
  episodeNumber?: string;
  scenes: VideoScene[];
  timingOffsets?: Partial<PersistedTimingOffsets>;
  savedToGithubAt?: number | null;
  lastGeneratedMetaByScene: Record<
    string,
    {
      signature: string;
      voiceId?: string;
      modelUsed?: string;
      speedUsed?: number;
    }
  >;
  includeFullSceneData?: boolean;
}): PersistedStudioSettings {
  const baseById = new Map(EPISODE_1_SCENES.map((s) => [s.id, s]));
  const scenesRecord: Record<string, PersistedScenePatch> = {};

  for (const scene of opts.scenes) {
    const base = baseById.get(scene.id);
    const patch: PersistedScenePatch = {};

    if (scene.voiceIdOverride?.trim()) {
      patch.voiceIdOverride = scene.voiceIdOverride.trim();
    }
    if (typeof scene.speedOverride === "number") {
      patch.speedOverride = normalizeTtsSpeed(scene.speedOverride);
    }
    const sceneOffset = opts.timingOffsets?.sceneOffsetsSec?.[scene.id];
    if (
      typeof sceneOffset === "number" &&
      Number.isFinite(sceneOffset) &&
      Math.abs(sceneOffset) >= 0.001
    ) {
      patch.timingOffsetSec = Math.round(sceneOffset * 1000) / 1000;
    }
    if (scene.audioCleared) {
      patch.audioCleared = true;
    }
    if (opts.includeFullSceneData) {
      patch.defaultDurationSec = scene.defaultDurationSec;
      if (typeof scene.hideWatermark === "boolean") {
        patch.hideWatermark = scene.hideWatermark;
      }
      if (typeof scene.showCornerSekar === "boolean") {
        patch.showCornerSekar = scene.showCornerSekar;
      }
      patch.narration = scene.narration;
      if (scene.segments && scene.segments.length > 0) {
        patch.customSegments = scene.segments.map((seg) => ({ ...seg }));
      }
    } else if (
      scene.segments &&
      base?.segments &&
      scene.segments.length === base.segments.length &&
      scene.segments.every((seg, idx) => {
        const baseSeg = base.segments![idx];
        return (
          seg.kind === baseSeg.kind &&
          (seg.visualPhase || "") === (baseSeg.visualPhase || "") &&
          (seg.verseRef || "") === (baseSeg.verseRef || "") &&
          (seg.customLabel || "") === (baseSeg.customLabel || "")
        );
      })
    ) {
      const segPatches: Record<number, PersistedSegmentPatch> = {};
      scene.segments.forEach((seg, idx) => {
        const baseSeg = base.segments![idx];
        const sp: PersistedSegmentPatch = {};
        if (seg.text !== baseSeg.text) {
          sp.text = seg.text;
        }
        if (seg.voiceIdOverride?.trim()) {
          sp.voiceIdOverride = seg.voiceIdOverride.trim();
        }
        if (typeof seg.speedOverride === "number") {
          sp.speedOverride = normalizeTtsSpeed(seg.speedOverride);
        }
        if (seg.audioCleared) {
          sp.audioCleared = true;
        }
        const segOffset =
          opts.timingOffsets?.segmentOffsetsSec?.[`${scene.id}::seg-${idx}`];
        if (
          typeof segOffset === "number" &&
          Number.isFinite(segOffset) &&
          Math.abs(segOffset) >= 0.001
        ) {
          sp.timingOffsetSec = Math.round(segOffset * 1000) / 1000;
        }
        if (Object.keys(sp).length > 0) {
          segPatches[idx] = sp;
        }
      });
      if (Object.keys(segPatches).length > 0) {
        patch.segments = segPatches;
      }
    } else if (scene.segments && scene.segments.length > 0) {
      patch.customSegments = scene.segments.map((seg) => ({ ...seg }));
    } else if (!base || scene.narration !== base.narration) {
      patch.narration = scene.narration;
    }

    const genMeta = opts.lastGeneratedMetaByScene[scene.id];
    if (genMeta?.signature) {
      patch.lastGeneratedSignature = genMeta.signature;
      if (genMeta.voiceId) patch.lastGeneratedVoiceId = genMeta.voiceId;
      if (genMeta.modelUsed) patch.lastGeneratedModel = genMeta.modelUsed;
      if (typeof genMeta.speedUsed === "number") {
        patch.lastGeneratedSpeed = normalizeTtsSpeed(genMeta.speedUsed);
      }
    }

    if (Object.keys(patch).length > 0) {
      scenesRecord[scene.id] = patch;
    }
  }

  const validCustomBg =
    opts.customBackground &&
    (opts.customBackground.url.startsWith("/photos/") ||
      opts.customBackground.url.startsWith("/videos/"))
      ? opts.customBackground
      : undefined;

  const persistedBgPreset: PersistedBackgroundPreset =
    opts.backgroundPreset &&
    VALID_BG_PRESETS.has(opts.backgroundPreset as PersistedBackgroundPreset)
      ? opts.backgroundPreset === "custom" && !validCustomBg
        ? "stone-wall"
        : (opts.backgroundPreset as PersistedBackgroundPreset)
      : "stone-wall";

  const playbackSpeed =
    typeof opts.playbackSpeed === "number" &&
    VALID_PLAYBACK_SPEEDS.has(opts.playbackSpeed)
      ? opts.playbackSpeed
      : 1;

  const animationSettings: PersistedAnimationSettings = {
    backgroundPreset: persistedBgPreset,
    ...(validCustomBg ? { customBackground: validCustomBg } : {}),
    showSubtitles: Boolean(opts.showSubtitles),
    highContrastPreview:
      opts.highContrastPreview !== undefined ? opts.highContrastPreview : true,
    draftVoiceMode: Boolean(opts.draftVoiceMode),
    episodeNumber:
      typeof opts.episodeNumber === "string"
        ? opts.episodeNumber.trim().slice(0, 12)
        : "1",
  };

  const timingOffsets: PersistedTimingOffsets = {
    sceneOffsetsSec: { ...(opts.timingOffsets?.sceneOffsetsSec || {}) },
    segmentOffsetsSec: { ...(opts.timingOffsets?.segmentOffsetsSec || {}) },
    sceneDurationsSec: { ...(opts.timingOffsets?.sceneDurationsSec || {}) },
    segmentSpansByScene: {
      ...(opts.timingOffsets?.segmentSpansByScene || {}),
    },
    rippleHistory: (opts.timingOffsets?.rippleHistory || []).slice(-50),
  };

  return {
    version: 1,
    updatedAt: Date.now(),
    ...(opts.savedToGithubAt !== undefined
      ? { savedToGithubAt: opts.savedToGithubAt }
      : {}),
    globalVoiceId: opts.globalVoiceId || DEFAULT_VOICE_ID,
    ttsModel: opts.ttsModel || "eleven_multilingual_v2",
    globalTtsSpeed: normalizeTtsSpeed(opts.globalTtsSpeed),
    playbackSpeed,
    backgroundPreset: persistedBgPreset,
    animationSettings,
    sceneOrder: opts.scenes.map((s) => s.id),
    timingOffsets,
    scenes: scenesRecord,
  };
}
