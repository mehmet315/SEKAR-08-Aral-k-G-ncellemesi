import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Film,
  Loader2,
  Mic,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Square,
  Subtitles,
  Trash2,
  VolumeX,
  X,
} from "lucide-react";
import { buildProjectSrt, downloadTextFile } from "../utils/exportFormats";
import {
  DEFAULT_TTS_SPEED,
  MAX_TTS_SPEED,
  MIN_TTS_SPEED,
  NarrationSegment,
  TTS_SPEED_STEP,
  VideoScene,
  normalizeTtsSpeed,
} from "../data/episodePlan";
import {
  SceneAudioAsset,
  SceneVoiceDiagnostic,
  TimelineEntry,
  VideoExportTarget,
  getSceneSegmentTimings,
} from "../hooks/useVideoStudio";

export interface AudioTrackingPanelProps {
  scenes: VideoScene[];
  timeline: TimelineEntry[];
  audioAssets: Record<string, SceneAudioAsset>;
  sceneVoiceDiagnostics: Record<string, SceneVoiceDiagnostic>;
  voicingStatus: {
    isGenerating: boolean;
    activeSceneId: string | null;
    activeSegmentKey?: string | null;
    error: string | null;
  };
  draftVoiceMode: boolean;
  isExportingWebm: boolean;
  exportProgress?: number;
  activeExportTarget?: VideoExportTarget | null;
  isVoiceAndModelReady: boolean;
  ttsSpeed: number;
  applyGlobalTtsSpeed: (speed: number) => Promise<void>;
  playingPreviewId: string | null;
  toggleAudioPreview: (opts: {
    previewId: string;
    sceneId: string;
    segmentIndex?: number;
    startSecInScene?: number;
    endSecInScene?: number;
    fallbackText?: string;
    speedOverride?: number;
    forceBrowserVoice?: boolean;
  }) => void;
  updateSceneNarration: (sceneId: string, text: string) => void;
  updateSegmentNarration: (
    sceneId: string,
    segmentIndex: number,
    text: string
  ) => void;
  insertSegmentAfter: (sceneId: string, afterSegmentIndex: number) => number | null;
  deleteSegment: (sceneId: string, segmentIndex: number) => void;
  deleteSceneAudio?: (sceneId: string) => void;
  deleteSegmentAudio?: (sceneId: string, segmentIndex: number) => void;
  moveSceneOrder?: (sceneId: string, direction: "up" | "down") => void;
  revoiceSingleScene: (
    sceneId: string,
    options?: {
      bypassCache?: boolean;
      bypassSegmentIndex?: number;
      autoPlayAfter?: boolean;
      forceElevenLabs?: boolean;
    }
  ) => Promise<void>;
  revoiceSingleSegment: (
    sceneId: string,
    segmentIndex: number,
    options?: {
      bypassCache?: boolean;
      autoPlayAfter?: boolean;
      forceElevenLabs?: boolean;
    }
  ) => Promise<void>;
  applyBrowserWorkspaceToServer?: (opts?: { sceneId?: string }) => Promise<void>;
  exportVideoWebm?: (options?: {
    silent?: boolean;
    sceneId?: string;
    segmentIndex?: number;
  }) => void;
  cancelWebmExport?: () => void;
}

type TrackingViewMode = "scenes" | "segments";

function formatPreciseTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const totalTenths = Math.round(safe * 10);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function formatDurationLabel(seconds: number, isExact: boolean): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return isExact ? `${safe.toFixed(1)} sn` : `~${safe.toFixed(1)} sn`;
}

function formatSpeedLabel(speed: number): string {
  return `${normalizeTtsSpeed(speed).toFixed(2)}x`;
}

function formatVisualPhaseLabel(seg: NarrationSegment, segIdx: number): string {
  if (seg.customLabel?.trim()) return seg.customLabel.trim();
  if (seg.verseRef) return seg.verseRef;
  if (seg.visualPhase) {
    return seg.visualPhase
      .replace(/^s\d+-/, "")
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return seg.kind === "verse"
    ? `Ayet Bölümü ${segIdx + 1}`
    : `Anlatıcı Bölümü ${segIdx + 1}`;
}

interface StatusDisplay {
  label: string;
  textClass: string;
}

function resolveSceneStatus(
  sceneId: string,
  hasVoice: boolean,
  fromCache: boolean | undefined,
  diag: SceneVoiceDiagnostic | undefined,
  voicingStatus: AudioTrackingPanelProps["voicingStatus"],
  draftVoiceMode: boolean
): StatusDisplay {
  if (voicingStatus.isGenerating && voicingStatus.activeSceneId === sceneId) {
    return { label: "Seslendiriliyor…", textClass: "text-[#D99B26]" };
  }
  if (draftVoiceMode) {
    return { label: "Taslak (Tarayıcı)", textClass: "text-emerald-400" };
  }
  if (diag?.source === "error") {
    return {
      label:
        diag.errorCode === "QUOTA_EXCEEDED"
          ? "Kota Aşıldı (429)"
          : diag.errorCode === "AUTH_ERROR"
            ? "Yetki Hatası"
            : "Hata",
      textClass: "text-red-400",
    };
  }
  if (diag?.source === "local-mp3") {
    return { label: "Yerel MP3", textClass: "text-cyan-300" };
  }
  if (diag?.source === "cache-idb") {
    return { label: "Tarayıcı Belleği", textClass: "text-emerald-400" };
  }
  if (diag?.source === "cache-server") {
    return { label: "Sunucu Önbelleği", textClass: "text-emerald-400" };
  }
  if (diag?.source === "api-fresh") {
    return { label: "Yeni API Üretimi", textClass: "text-amber-300" };
  }
  if (diag?.source === "mixed") {
    return {
      label: `Kısmen API (${diag.apiSegments}/${diag.totalSegments})`,
      textClass: "text-sky-300",
    };
  }
  if (hasVoice) {
    return fromCache
      ? { label: "Önbellekte Hazır", textClass: "text-emerald-400" }
      : { label: "Hazır", textClass: "text-amber-300" };
  }
  return { label: "Bekliyor", textClass: "text-[#64748B]" };
}

function resolveSegmentStatus(
  sceneId: string,
  hasVoice: boolean,
  hasText: boolean,
  segmentSource: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh" | undefined,
  sceneFromCache: boolean | undefined,
  diag: SceneVoiceDiagnostic | undefined,
  voicingStatus: AudioTrackingPanelProps["voicingStatus"],
  draftVoiceMode: boolean,
  isTargetRevoicing: boolean
): StatusDisplay {
  if (!hasText) {
    return { label: "Bekliyor (Metin Boş)", textClass: "text-[#64748B]" };
  }
  if (isTargetRevoicing) {
    return { label: "Yeniden Seslendiriliyor…", textClass: "text-[#D99B26]" };
  }
  if (
    voicingStatus.isGenerating &&
    voicingStatus.activeSceneId === sceneId &&
    !voicingStatus.activeSegmentKey
  ) {
    return { label: "Sahne İşleniyor…", textClass: "text-[#D99B26]" };
  }
  if (draftVoiceMode) {
    return { label: "Taslak (Tarayıcı)", textClass: "text-emerald-400" };
  }
  if (diag?.source === "error") {
    return { label: "Hata", textClass: "text-red-400" };
  }
  if (!hasVoice) {
    return { label: "Bekliyor", textClass: "text-[#64748B]" };
  }
  if (segmentSource === "local-mp3") {
    return { label: "Yerel MP3", textClass: "text-cyan-300" };
  }
  if (segmentSource === "cache-idb") {
    return { label: "Tarayıcı Belleği", textClass: "text-emerald-400" };
  }
  if (segmentSource === "cache-server") {
    return { label: "Sunucu Önbelleği", textClass: "text-emerald-400" };
  }
  if (segmentSource === "api-fresh") {
    return { label: "Yeni API Üretimi", textClass: "text-amber-300" };
  }
  return sceneFromCache
    ? { label: "Önbellekte Hazır", textClass: "text-emerald-400" }
    : { label: "Hazır", textClass: "text-emerald-400" };
}

export function AudioTrackingPanel({
  scenes,
  timeline,
  audioAssets,
  sceneVoiceDiagnostics,
  voicingStatus,
  draftVoiceMode,
  isExportingWebm,
  isVoiceAndModelReady,
  ttsSpeed,
  applyGlobalTtsSpeed,
  playingPreviewId,
  toggleAudioPreview,
  updateSceneNarration,
  updateSegmentNarration,
  insertSegmentAfter,
  deleteSegment,
  deleteSceneAudio,
  deleteSegmentAudio,
  moveSceneOrder,
  revoiceSingleScene,
  revoiceSingleSegment,
  applyBrowserWorkspaceToServer,
  exportProgress = 0,
  activeExportTarget = null,
  exportVideoWebm,
  cancelWebmExport,
}: AudioTrackingPanelProps) {
  const [viewMode, setViewMode] = useState<TrackingViewMode>("segments");
  const [sceneFilterId, setSceneFilterId] = useState<string>("all");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftText, setDraftText] = useState<string>("");
  const [activeSegmentRevoiceKey, setActiveSegmentRevoiceKey] = useState<
    string | null
  >(null);
  const [savingTranscriptKey, setSavingTranscriptKey] = useState<string | null>(
    null
  );
  const [globalSpeedDraft, setGlobalSpeedDraft] = useState<number>(ttsSpeed);
  const [globalSpeedInputText, setGlobalSpeedInputText] = useState<string>(() =>
    normalizeTtsSpeed(ttsSpeed).toFixed(2)
  );
  const [isApplyingGlobalSpeed, setIsApplyingGlobalSpeed] =
    useState<boolean>(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setGlobalSpeedDraft(ttsSpeed);
    setGlobalSpeedInputText(normalizeTtsSpeed(ttsSpeed).toFixed(2));
  }, [ttsSpeed]);

  const totalSegmentsCount = useMemo(
    () =>
      scenes.reduce(
        (sum, scene) =>
          sum +
          (scene.segments && scene.segments.length > 0
            ? scene.segments.length
            : 1),
        0
      ),
    [scenes]
  );

  const segmentRows = useMemo(() => {
    const rows: {
      rowKey: string;
      scene: VideoScene;
      sceneIndex: number;
      sceneEntry: TimelineEntry;
      segmentIndex: number;
      hasSegmentsArray: boolean;
      label: string;
      text: string;
      effectiveSpeedOverride?: number;
      startSec: number;
      endSec: number;
      durationSec: number;
      startSecInScene: number;
      endSecInScene: number;
      hasVoice: boolean;
      hasElevenLabsAudio: boolean;
      segmentSource?: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh";
      speedUsed?: number;
      fromCache?: boolean;
    }[] = [];

    timeline.forEach((entry, sceneIdx) => {
      if (sceneFilterId !== "all" && entry.scene.id !== sceneFilterId) {
        return;
      }
      const asset = audioAssets[entry.scene.id];
      const spans = getSceneSegmentTimings(entry.scene, asset, ttsSpeed);
      const sceneHasVoice = draftVoiceMode ? true : Boolean(asset);
      const hasAnySegmentSource = Boolean(
        asset?.segmentSpans?.some((sp) => Boolean(sp.segmentSource))
      );
      const sceneDur = entry.durationSec;

      if (entry.scene.segments && entry.scene.segments.length > 0) {
        entry.scene.segments.forEach((seg, segIdx) => {
          const span = spans?.[segIdx];
          const startProgress = span
            ? span.startProgress
            : segIdx / entry.scene.segments!.length;
          const endProgress = span
            ? span.endProgress
            : (segIdx + 1) / entry.scene.segments!.length;
          const startSecInScene = startProgress * sceneDur;
          const endSecInScene = endProgress * sceneDur;
          const durSec = Math.max(0.1, endSecInScene - startSecInScene);
          const hasSegmentText = Boolean(seg.text.trim());
          const rowHasVoice = !hasSegmentText
            ? false
            : draftVoiceMode
              ? true
              : hasAnySegmentSource
                ? Boolean(span?.segmentSource)
                : sceneHasVoice;
          const hasElevenLabsAudio = !hasSegmentText
            ? false
            : Boolean(asset?.audioBuffer) &&
              !entry.scene.audioCleared &&
              !seg.audioCleared &&
              (hasAnySegmentSource ? Boolean(span?.segmentSource) : Boolean(asset));

          rows.push({
            rowKey: `${entry.scene.id}::seg-${segIdx}`,
            scene: entry.scene,
            sceneIndex: sceneIdx,
            sceneEntry: entry,
            segmentIndex: segIdx,
            hasSegmentsArray: true,
            label: formatVisualPhaseLabel(seg, segIdx),
            text: seg.text,
            effectiveSpeedOverride:
              seg.speedOverride ?? entry.scene.speedOverride,
            startSec: entry.startSec + startSecInScene,
            endSec: entry.startSec + endSecInScene,
            durationSec: durSec,
            startSecInScene,
            endSecInScene,
            hasVoice: rowHasVoice,
            hasElevenLabsAudio,
            segmentSource: span?.segmentSource,
            speedUsed: span?.speedUsed ?? asset?.speedUsed,
            fromCache: entry.fromCache,
          });
        });
      } else {
        const hasVoice = Boolean(entry.scene.narration.trim()) && sceneHasVoice;
        const hasElevenLabsAudio =
          Boolean(entry.scene.narration.trim()) &&
          Boolean(asset?.audioBuffer) &&
          !entry.scene.audioCleared;
        rows.push({
          rowKey: `${entry.scene.id}::seg-0`,
          scene: entry.scene,
          sceneIndex: sceneIdx,
          sceneEntry: entry,
          segmentIndex: 0,
          hasSegmentsArray: false,
          label: "Tam Sahne Metni",
          text: entry.scene.narration,
          effectiveSpeedOverride: entry.scene.speedOverride,
          startSec: entry.startSec,
          endSec: entry.endSec,
          durationSec: sceneDur,
          startSecInScene: 0,
          endSecInScene: sceneDur,
          hasVoice,
          hasElevenLabsAudio,
          speedUsed: asset?.speedUsed,
          fromCache: entry.fromCache,
        });
      }
    });

    return rows;
  }, [timeline, sceneFilterId, audioAssets, draftVoiceMode, ttsSpeed]);

  const startEditing = (key: string, currentText: string) => {
    setEditingKey(key);
    setDraftText(currentText);
  };

  const cancelEditing = () => {
    setEditingKey(null);
    setDraftText("");
  };

  const handleSaveTranscript = async (opts: {
    rowKey: string;
    sceneId: string;
    isSceneView: boolean;
    segmentIndex?: number;
    hasSegmentsArray?: boolean;
  }) => {
    const {
      rowKey,
      sceneId,
      isSceneView,
      segmentIndex = 0,
      hasSegmentsArray = false,
    } = opts;

    if (isSceneView) {
      if (!draftText.trim()) return;
      updateSceneNarration(sceneId, draftText);
    } else {
      if (!hasSegmentsArray && !draftText.trim()) return;
      if (hasSegmentsArray) {
        updateSegmentNarration(sceneId, segmentIndex, draftText);
      } else {
        updateSceneNarration(sceneId, draftText);
      }
    }

    setEditingKey(null);
    setDraftText("");

    if (applyBrowserWorkspaceToServer) {
      setSavingTranscriptKey(rowKey);
      try {
        await applyBrowserWorkspaceToServer({ sceneId });
      } finally {
        if (isMountedRef.current) {
          setSavingTranscriptKey((prev) => (prev === rowKey ? null : prev));
        }
      }
    }
  };

  const handleInsertSegmentAfter = (
    sceneId: string,
    afterSegmentIndex: number
  ) => {
    const insertedIdx = insertSegmentAfter(sceneId, afterSegmentIndex);
    if (typeof insertedIdx === "number") {
      setEditingKey(`${sceneId}::seg-${insertedIdx}`);
      setDraftText("");
    }
  };

  const handleDeleteSegment = (sceneId: string, segmentIndex: number) => {
    if (editingKey?.startsWith(`${sceneId}::`)) {
      setEditingKey(null);
      setDraftText("");
    }
    deleteSegment(sceneId, segmentIndex);
  };

  const handleSceneRevoice = async (
    sceneId: string,
    hasElevenLabsAudio: boolean
  ) => {
    await revoiceSingleScene(sceneId, {
      bypassCache: hasElevenLabsAudio,
      forceElevenLabs: true,
    });
  };

  const handleSegmentRevoice = async (
    rowKey: string,
    sceneId: string,
    segmentIndex: number,
    hasSegmentsArray: boolean
  ) => {
    setActiveSegmentRevoiceKey(rowKey);
    try {
      await revoiceSingleSegment(sceneId, hasSegmentsArray ? segmentIndex : 0, {
        bypassCache: true,
        forceElevenLabs: true,
      });
    } finally {
      if (isMountedRef.current) {
        setActiveSegmentRevoiceKey((prev) => (prev === rowKey ? null : prev));
      }
    }
  };

  const parseManualSpeedInput = (raw: string): number | null => {
    const cleaned = raw.trim().replace(",", ".").replace(/x$/i, "").trim();
    if (!cleaned || cleaned === "." || cleaned === "-") return null;
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return null;
    return normalizeTtsSpeed(parsed);
  };

  const handleGlobalSpeedInputChange = (raw: string) => {
    setGlobalSpeedInputText(raw);
    const parsed = parseManualSpeedInput(raw);
    if (parsed !== null) {
      setGlobalSpeedDraft(parsed);
    }
  };

  const commitGlobalSpeedInputFormat = () => {
    const parsed = parseManualSpeedInput(globalSpeedInputText);
    const nextVal =
      parsed !== null ? parsed : normalizeTtsSpeed(globalSpeedDraft);
    setGlobalSpeedDraft(nextVal);
    setGlobalSpeedInputText(nextVal.toFixed(2));
    return nextVal;
  };

  const handleApplyGlobalSpeed = async (overrideSpeed?: number) => {
    const normalizedDraft = normalizeTtsSpeed(
      overrideSpeed ?? globalSpeedDraft
    );
    setGlobalSpeedDraft(normalizedDraft);
    setGlobalSpeedInputText(normalizedDraft.toFixed(2));
    if (Math.abs(normalizedDraft - normalizeTtsSpeed(ttsSpeed)) < 0.005) return;
    setIsApplyingGlobalSpeed(true);
    try {
      await applyGlobalTtsSpeed(normalizedDraft);
    } finally {
      if (isMountedRef.current) {
        setIsApplyingGlobalSpeed(false);
      }
    }
  };

  const normalizedGlobalSpeedDraft = normalizeTtsSpeed(globalSpeedDraft);
  const hasGlobalSpeedPending =
    Math.abs(normalizedGlobalSpeedDraft - normalizeTtsSpeed(ttsSpeed)) >= 0.005;
  const isGlobalSpeedCustom =
    Math.abs(normalizedGlobalSpeedDraft - DEFAULT_TTS_SPEED) >= 0.005;

  return (
    <section
      id="ses-takip-paneli"
      className="space-y-4 sm:space-y-5 pt-2 scroll-mt-16"
    >
      <div className="border-b border-[#1E2534] pb-4 flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-semibold text-[#F3F1EC] text-balance">
            Ses ve Video Düzenleme Paneli
          </h2>
          <p className="text-xs sm:text-sm text-[#9CA3AF] mt-1">
            Sahneleri veya bölümleri sırayla izleyin; tek tıkla dinleyin,
            metni düzenleyin, yalnızca ilgili kısmı ElevenLabs ile seslendirin
            veya ayrı video oluşturun.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div
            role="tablist"
            aria-label="Görünüm seçimi"
            className="inline-flex items-center rounded-lg border border-[#222938] bg-[#0B0E14] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "scenes"}
              onClick={() => {
                setViewMode("scenes");
                cancelEditing();
              }}
              className={`min-h-[36px] px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                viewMode === "scenes"
                  ? "bg-[#1E2534] text-[#F3F1EC]"
                  : "text-[#9CA3AF] hover:text-[#F3F1EC]"
              }`}
            >
              Sahneler ({scenes.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "segments"}
              onClick={() => {
                setViewMode("segments");
                cancelEditing();
              }}
              className={`min-h-[36px] px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                viewMode === "segments"
                  ? "bg-[#1E2534] text-[#F3F1EC]"
                  : "text-[#9CA3AF] hover:text-[#F3F1EC]"
              }`}
            >
              Bölümler ({totalSegmentsCount})
            </button>
          </div>

          {viewMode === "segments" && (
            <label className="inline-flex items-center gap-2 text-xs text-[#9CA3AF]">
              <span className="sr-only">Sahne filtresi</span>
              <select
                value={sceneFilterId}
                onChange={(e) => {
                  setSceneFilterId(e.target.value);
                  cancelEditing();
                }}
                className="min-h-[38px] rounded-lg border border-[#222938] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#F3F1EC] focus:outline-none focus:border-[#D99B26] cursor-pointer"
              >
                <option value="all">
                  Tüm Sahneler ({totalSegmentsCount} bölüm)
                </option>
                {scenes.map((scene, idx) => (
                  <option key={scene.id} value={scene.id}>
                    Sahne {String(idx + 1).padStart(2, "0")} · {scene.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>

      {/* Global Reading Speed Bar */}
      <div
        className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
          hasGlobalSpeedPending
            ? "border-[#FBBF24] bg-[#241A09]"
            : isGlobalSpeedCustom
              ? "border-[#D99B26]/65 bg-[#1D160B]"
              : "border-[#1E2534] bg-[#131822]"
        }`}
      >
        <div className="space-y-0.5">
          <label
            htmlFor="global-tts-speed-slider"
            className="text-xs sm:text-sm font-medium text-[#F3F1EC]"
          >
            Genel Okuma Hızı
          </label>
          <p className="text-[11px] text-[#94A3B8]">
            {hasGlobalSpeedPending
              ? `Seçili hız (${formatSpeedLabel(normalizedGlobalSpeedDraft)}) kaydedilip sesler yeni hıza göre güncellenecek.`
              : "Tüm sahne ve bölümler için varsayılan ElevenLabs okuma hızını belirler."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums">
            {MIN_TTS_SPEED.toFixed(2)}x
          </span>
          <input
            id="global-tts-speed-slider"
            type="range"
            min={MIN_TTS_SPEED}
            max={MAX_TTS_SPEED}
            step={TTS_SPEED_STEP}
            value={normalizedGlobalSpeedDraft}
            disabled={
              voicingStatus.isGenerating ||
              isExportingWebm ||
              isApplyingGlobalSpeed
            }
            onChange={(e) => {
              const nextVal = normalizeTtsSpeed(Number(e.target.value));
              setGlobalSpeedDraft(nextVal);
              setGlobalSpeedInputText(nextVal.toFixed(2));
            }}
            className="w-36 sm:w-48 accent-[#D99B26] cursor-pointer disabled:opacity-50"
          />
          <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums">
            {MAX_TTS_SPEED.toFixed(2)}x
          </span>
          <div
            className={`inline-flex items-center min-h-[32px] rounded-lg border bg-[#0B0E14] px-2 transition-colors focus-within:border-[#D99B26] ${
              isGlobalSpeedCustom ? "border-[#D99B26]/60" : "border-[#222938]"
            }`}
          >
            <input
              id="global-tts-speed-input"
              type="text"
              inputMode="decimal"
              aria-label="Genel okuma hızı değeri"
              value={globalSpeedInputText}
              disabled={
                voicingStatus.isGenerating ||
                isExportingWebm ||
                isApplyingGlobalSpeed
              }
              onChange={(e) => handleGlobalSpeedInputChange(e.target.value)}
              onBlur={() => {
                commitGlobalSpeedInputFormat();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  const nextVal = commitGlobalSpeedInputFormat();
                  if (
                    Math.abs(nextVal - normalizeTtsSpeed(ttsSpeed)) >= 0.005 &&
                    !voicingStatus.isGenerating &&
                    !isExportingWebm &&
                    !isApplyingGlobalSpeed
                  ) {
                    void handleApplyGlobalSpeed(nextVal);
                  }
                } else if (e.key === "Escape") {
                  const reverted = normalizeTtsSpeed(ttsSpeed);
                  setGlobalSpeedDraft(reverted);
                  setGlobalSpeedInputText(reverted.toFixed(2));
                  e.currentTarget.blur();
                }
              }}
              className={`w-12 bg-transparent text-right font-mono text-xs sm:text-sm font-semibold tabular-nums focus:outline-none disabled:opacity-50 ${
                isGlobalSpeedCustom ? "text-[#FDE68A]" : "text-[#F3F1EC]"
              }`}
            />
            <span className="ml-0.5 font-mono text-xs text-[#94A3B8] select-none">
              x
            </span>
          </div>
          {isGlobalSpeedCustom && (
            <button
              type="button"
              disabled={
                voicingStatus.isGenerating ||
                isExportingWebm ||
                isApplyingGlobalSpeed
              }
              onClick={() => {
                setGlobalSpeedDraft(DEFAULT_TTS_SPEED);
                setGlobalSpeedInputText(DEFAULT_TTS_SPEED.toFixed(2));
              }}
              title="Genel okuma hızını 1.00x varsayılana getir"
              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-lg border border-[#D99B26]/50 bg-[#0B0E14] text-[11px] font-medium text-[#FDE68A] hover:border-[#D99B26] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45"
            >
              <RotateCcw className="w-3 h-3" />
              <span>1.00x</span>
            </button>
          )}
          <button
            type="button"
            disabled={
              !hasGlobalSpeedPending ||
              voicingStatus.isGenerating ||
              isExportingWebm ||
              isApplyingGlobalSpeed
            }
            onClick={() => void handleApplyGlobalSpeed()}
            className={`inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              hasGlobalSpeedPending &&
              !voicingStatus.isGenerating &&
              !isExportingWebm
                ? "bg-[#D99B26] text-[#0B0E14] hover:bg-[#E5A935] cursor-pointer"
                : "border border-[#2A3346] bg-[#0B0E14] text-[#64748B] opacity-55 cursor-not-allowed"
            }`}
          >
            {isApplyingGlobalSpeed ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>{isApplyingGlobalSpeed ? "Uygulanıyor…" : "Uygula"}</span>
          </button>
        </div>
      </div>

      {/* Main Scenes or Segments List */}
      <div className="rounded-2xl border border-[#1E2534] bg-[#131822] divide-y divide-[#1E2534]">
        {viewMode === "scenes"
          ? timeline.map((entry, idx) => {
              const rowKey = `scene::${entry.scene.id}`;
              const previewId = `preview::${rowKey}`;
              const isPlayingThis = playingPreviewId === previewId;
              const isEditingThis = editingKey === rowKey;
              const isSavingThis = savingTranscriptKey === rowKey;
              const isBusy =
                voicingStatus.isGenerating &&
                voicingStatus.activeSceneId === entry.scene.id;
              const statusMeta = resolveSceneStatus(
                entry.scene.id,
                entry.hasVoice,
                entry.fromCache,
                sceneVoiceDiagnostics[entry.scene.id],
                voicingStatus,
                draftVoiceMode
              );
              const asset = audioAssets[entry.scene.id];
              const hasElevenLabsAudio =
                Boolean(asset?.audioBuffer) && !entry.scene.audioCleared;
              const hasSceneText =
                Boolean(entry.scene.narration.trim()) ||
                Boolean(entry.scene.segments?.some((s) => Boolean(s.text.trim())));
              const canListen = hasElevenLabsAudio || hasSceneText;

              return (
                <div
                  key={entry.scene.id}
                  className="p-4 sm:p-5 space-y-3 hover:bg-[#161C28]/60 transition-colors"
                >
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                        <span className="font-mono text-xs font-semibold text-[#D99B26] tabular-nums">
                          Sahne {String(idx + 1).padStart(2, "0")}
                        </span>
                        {moveSceneOrder && (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => moveSceneOrder(entry.scene.id, "up")}
                              disabled={
                                idx === 0 ||
                                voicingStatus.isGenerating ||
                                isExportingWebm
                              }
                              aria-label={`${entry.scene.title} sahnesini yukarı taşı`}
                              title="Sahneyi bir sıra yukarı taşı"
                              className="inline-flex items-center justify-center w-6 h-6 rounded border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/60 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                moveSceneOrder(entry.scene.id, "down")
                              }
                              disabled={
                                idx === timeline.length - 1 ||
                                voicingStatus.isGenerating ||
                                isExportingWebm
                              }
                              aria-label={`${entry.scene.title} sahnesini aşağı taşı`}
                              title="Sahneyi bir sıra aşağı taşı"
                              className="inline-flex items-center justify-center w-6 h-6 rounded border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/60 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </span>
                        )}
                        <span className="font-semibold text-[#F3F1EC]">
                          {entry.scene.title}
                        </span>
                        <span className="text-xs text-[#64748B]">
                          {entry.scene.partLabel}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-[#94A3B8]">
                        <span className={statusMeta.textClass}>
                          {statusMeta.label}
                        </span>
                        <span className="text-[#475569]">·</span>
                        <span>
                          Süre:{" "}
                          <strong className="font-medium text-[#CBD5E1]">
                            {formatDurationLabel(
                              entry.durationSec,
                              entry.hasVoice && !draftVoiceMode
                            )}
                          </strong>
                        </span>
                        <span className="text-[#475569]">·</span>
                        <span>
                          Aralık:{" "}
                          <strong className="font-medium text-[#CBD5E1]">
                            {formatPreciseTimecode(entry.startSec)} –{" "}
                            {formatPreciseTimecode(entry.endSec)}
                          </strong>
                        </span>
                        {entry.hasVoice &&
                          !draftVoiceMode &&
                          typeof asset?.speedUsed === "number" && (
                            <>
                              <span className="text-[#475569]">·</span>
                              <span>
                                Hız:{" "}
                                <strong className="font-medium text-[#CBD5E1]">
                                  {formatSpeedLabel(asset.speedUsed)}
                                </strong>
                              </span>
                            </>
                          )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handleSceneRevoice(
                            entry.scene.id,
                            hasElevenLabsAudio
                          )
                        }
                        disabled={
                          voicingStatus.isGenerating ||
                          isExportingWebm ||
                          !hasSceneText ||
                          !isVoiceAndModelReady
                        }
                        title={
                          !isVoiceAndModelReady
                            ? "ElevenLabs ile seslendirme öncesinde model ve ses seçin"
                            : "Bu sahneyi ElevenLabs ile seslendir"
                        }
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#1A2130] hover:border-[#D99B26]/60 text-xs font-medium text-[#F3F1EC] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                        ) : (
                          <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                        )}
                        <span>
                          {isBusy
                            ? "Seslendiriliyor"
                            : "ElevenLabs ile Seslendir"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          toggleAudioPreview({
                            previewId,
                            sceneId: entry.scene.id,
                            fallbackText: entry.scene.narration,
                            speedOverride: entry.scene.speedOverride,
                          })
                        }
                        disabled={!canListen || isExportingWebm}
                        title={
                          canListen
                            ? isPlayingThis
                              ? "Önizleme sesini durdur"
                              : "Sahne sesini tek tıkla dinle"
                            : "Dinlemek için sahne metni boş olmamalı"
                        }
                        className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
                          isPlayingThis
                            ? "border-[#D99B26] bg-[#D99B26]/15 text-[#FDE68A]"
                            : "border-[#2A3346] bg-[#0B0E14] text-[#F3F1EC] hover:border-[#D99B26]/60"
                        }`}
                      >
                        {isPlayingThis ? (
                          <Square className="w-3.5 h-3.5 fill-current text-[#D99B26]" />
                        ) : (
                          <Play className="w-3.5 h-3.5 text-[#D99B26]" />
                        )}
                        <span>{isPlayingThis ? "Durdur" : "Dinle"}</span>
                      </button>

                      {exportVideoWebm &&
                        (() => {
                          const isExportingThisScene =
                            isExportingWebm &&
                            activeExportTarget?.kind === "scene" &&
                            activeExportTarget.sceneId === entry.scene.id;
                          return isExportingThisScene ? (
                            <button
                              type="button"
                              onClick={() => cancelWebmExport?.()}
                              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#D99B26]/70 bg-[#D99B26]/15 text-[#FDE68A] hover:bg-[#D99B26]/25 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums"
                            >
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                              <span>Video (%{exportProgress}) · İptal</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                exportVideoWebm({ sceneId: entry.scene.id })
                              }
                              disabled={
                                voicingStatus.isGenerating ||
                                isExportingWebm ||
                                draftVoiceMode ||
                                !entry.hasVoice
                              }
                              title={
                                draftVoiceMode
                                  ? "Sahne videosu oluşturmak için Taslak Ses modunu kapatın"
                                  : !entry.hasVoice
                                    ? "Video oluşturmak için önce bu sahneyi seslendirin"
                                    : "Bu sahneyi ayrı 9:16 MP4 video olarak dışa aktar"
                              }
                              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/60 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                              <Film className="w-3.5 h-3.5 text-[#D99B26]" />
                              <span>Video Yap</span>
                            </button>
                          );
                        })()}

                      <button
                        type="button"
                        onClick={() =>
                          isEditingThis
                            ? cancelEditing()
                            : startEditing(rowKey, entry.scene.narration)
                        }
                        disabled={voicingStatus.isGenerating || isExportingWebm}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#475569] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{isEditingThis ? "Kapat" : "Metni Düzenle"}</span>
                      </button>

                      {deleteSceneAudio && (
                        <button
                          type="button"
                          onClick={() => deleteSceneAudio(entry.scene.id)}
                          disabled={
                            voicingStatus.isGenerating ||
                            isExportingWebm ||
                            draftVoiceMode ||
                            !entry.hasVoice
                          }
                          title="Bu sahnenin sesini sil"
                          className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#94A3B8] hover:text-rose-300 hover:border-rose-500/50 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <VolumeX className="w-3.5 h-3.5" />
                          <span>Sesi Sil</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditingThis ? (
                    <div className="space-y-2.5 pt-1">
                      <textarea
                        aria-label={`${entry.scene.title} sahne metni`}
                        value={draftText}
                        onChange={(e) => setDraftText(e.target.value)}
                        rows={4}
                        placeholder="Sahne konuşma metnini yazın..."
                        className="w-full rounded-xl border border-[#2A3346] bg-[#0B0E14] px-3.5 py-2.5 text-sm text-[#F3F1EC] leading-relaxed focus:outline-none focus:border-[#D99B26] resize-y"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={cancelEditing}
                          className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-xs text-[#9CA3AF] hover:text-[#F3F1EC] cursor-pointer whitespace-nowrap"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Vazgeç</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleSaveTranscript({
                              rowKey,
                              sceneId: entry.scene.id,
                              isSceneView: true,
                            })
                          }
                          disabled={
                            isSavingThis ||
                            !draftText.trim() ||
                            draftText === entry.scene.narration
                          }
                          className="inline-flex items-center gap-1 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#D99B26] text-[#0B0E14] hover:bg-[#E5A935] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          {isSavingThis ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          <span>{isSavingThis ? "Kaydediliyor…" : "Kaydet"}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs sm:text-sm text-[#9CA3AF] leading-relaxed">
                      {entry.scene.narration}
                    </p>
                  )}
                </div>
              );
            })
          : segmentRows.map((row) => {
              const previewId = `preview::${row.rowKey}`;
              const isPlayingThis = playingPreviewId === previewId;
              const isEditingThis = editingKey === row.rowKey;
              const isSavingThis = savingTranscriptKey === row.rowKey;
              const isTargetRevoicing =
                activeSegmentRevoiceKey === row.rowKey ||
                (voicingStatus.isGenerating &&
                  voicingStatus.activeSegmentKey ===
                    `${row.scene.id}::${row.segmentIndex}`);
              const diag = sceneVoiceDiagnostics[row.scene.id];
              const hasRowText = Boolean(row.text.trim());
              const statusMeta = resolveSegmentStatus(
                row.scene.id,
                row.hasVoice,
                hasRowText,
                row.segmentSource,
                row.fromCache,
                diag,
                voicingStatus,
                draftVoiceMode,
                isTargetRevoicing
              );
              const canListen = row.hasElevenLabsAudio || hasRowText;

              return (
                <div
                  key={row.rowKey}
                  className="p-4 sm:p-5 space-y-2.5 hover:bg-[#161C28]/60 transition-colors"
                >
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                        <span className="font-mono text-xs font-semibold text-[#D99B26] tabular-nums">
                          {`Sahne ${String(row.sceneIndex + 1).padStart(2, "0")} - Bölüm ${String(row.segmentIndex + 1).padStart(2, "0")}`}
                        </span>
                        <span className="font-semibold text-[#F3F1EC]">
                          {row.label}
                        </span>
                        <span className="text-xs text-[#64748B]">
                          · {row.scene.partLabel}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-[#94A3B8]">
                        <span className={statusMeta.textClass}>
                          {statusMeta.label}
                        </span>
                        <span className="text-[#475569]">·</span>
                        <span>
                          Süre:{" "}
                          <strong className="font-medium text-[#CBD5E1]">
                            {formatDurationLabel(
                              row.durationSec,
                              row.hasVoice && !draftVoiceMode
                            )}
                          </strong>
                        </span>
                        <span className="text-[#475569]">·</span>
                        <span>
                          Aralık:{" "}
                          <strong className="font-medium text-[#CBD5E1]">
                            {formatPreciseTimecode(row.startSec)} –{" "}
                            {formatPreciseTimecode(row.endSec)}
                          </strong>
                        </span>
                        {row.hasVoice &&
                          !draftVoiceMode &&
                          typeof row.speedUsed === "number" && (
                            <>
                              <span className="text-[#475569]">·</span>
                              <span>
                                Hız:{" "}
                                <strong className="font-medium text-[#CBD5E1]">
                                  {formatSpeedLabel(row.speedUsed)}
                                </strong>
                              </span>
                            </>
                          )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handleSegmentRevoice(
                            row.rowKey,
                            row.scene.id,
                            row.segmentIndex,
                            row.hasSegmentsArray
                          )
                        }
                        disabled={
                          voicingStatus.isGenerating ||
                          isExportingWebm ||
                          !hasRowText ||
                          !isVoiceAndModelReady
                        }
                        title={
                          !hasRowText
                            ? "Seslendirmek için önce metin girin"
                            : !isVoiceAndModelReady
                              ? "ElevenLabs ile seslendirme öncesinde model ve ses seçin"
                              : "Yalnızca bu bölümü ElevenLabs ile seslendir"
                        }
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#1A2130] hover:border-[#D99B26]/60 text-xs font-medium text-[#F3F1EC] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {isTargetRevoicing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                        ) : (
                          <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                        )}
                        <span>
                          {isTargetRevoicing
                            ? "Seslendiriliyor"
                            : "ElevenLabs ile Seslendir"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          toggleAudioPreview({
                            previewId,
                            sceneId: row.scene.id,
                            segmentIndex: row.hasSegmentsArray
                              ? row.segmentIndex
                              : undefined,
                            startSecInScene: row.startSecInScene,
                            endSecInScene: row.endSecInScene,
                            fallbackText: row.text,
                            speedOverride: row.effectiveSpeedOverride,
                          })
                        }
                        disabled={!canListen || isExportingWebm}
                        title={
                          canListen
                            ? isPlayingThis
                              ? "Önizleme sesini durdur"
                              : "Bu bölümün sesini dinle"
                            : "Dinlemek için metin boş olmamalı"
                        }
                        className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
                          isPlayingThis
                            ? "border-[#D99B26] bg-[#D99B26]/15 text-[#FDE68A]"
                            : "border-[#2A3346] bg-[#0B0E14] text-[#F3F1EC] hover:border-[#D99B26]/60"
                        }`}
                      >
                        {isPlayingThis ? (
                          <Square className="w-3.5 h-3.5 fill-current text-[#D99B26]" />
                        ) : (
                          <Play className="w-3.5 h-3.5 text-[#D99B26]" />
                        )}
                        <span>{isPlayingThis ? "Durdur" : "Dinle"}</span>
                      </button>

                      {exportVideoWebm &&
                        (() => {
                          const isExportingThisSeg =
                            isExportingWebm &&
                            activeExportTarget?.kind === "segment" &&
                            activeExportTarget.sceneId === row.scene.id &&
                            activeExportTarget.segmentIndex === row.segmentIndex;
                          return isExportingThisSeg ? (
                            <button
                              type="button"
                              onClick={() => cancelWebmExport?.()}
                              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#D99B26]/70 bg-[#D99B26]/15 text-[#FDE68A] hover:bg-[#D99B26]/25 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums"
                            >
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                              <span>Video (%{exportProgress}) · İptal</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                exportVideoWebm({
                                  sceneId: row.scene.id,
                                  segmentIndex: row.segmentIndex,
                                })
                              }
                              disabled={
                                voicingStatus.isGenerating ||
                                isExportingWebm ||
                                draftVoiceMode ||
                                !row.hasVoice ||
                                !hasRowText
                              }
                              title={
                                draftVoiceMode
                                  ? "Bölüm videosu oluşturmak için Taslak Ses modunu kapatın"
                                  : !row.hasVoice
                                    ? "Video oluşturmak için önce bu bölümü seslendirin"
                                    : "Yalnızca bu bölümü ayrı 9:16 MP4 video olarak dışa aktar"
                              }
                              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/60 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                              <Film className="w-3.5 h-3.5 text-[#D99B26]" />
                              <span>Video Yap</span>
                            </button>
                          );
                        })()}

                      <button
                        type="button"
                        onClick={() =>
                          isEditingThis
                            ? cancelEditing()
                            : startEditing(row.rowKey, row.text)
                        }
                        disabled={voicingStatus.isGenerating || isExportingWebm}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#475569] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{isEditingThis ? "Kapat" : "Metni Düzenle"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          handleInsertSegmentAfter(row.scene.id, row.segmentIndex)
                        }
                        disabled={voicingStatus.isGenerating || isExportingWebm}
                        title="Bu bölümün hemen altına yeni boş bir bölüm ekle"
                        className="inline-flex items-center gap-1 min-h-[30px] px-2.5 py-1 rounded-md border border-[#2A3346] bg-[#0B0E14] text-[#FDE68A] hover:border-[#D99B26]/70 hover:bg-[#1E170A] text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Yeni bölüm ekle</span>
                      </button>

                      {deleteSegmentAudio && (
                        <button
                          type="button"
                          onClick={() =>
                            deleteSegmentAudio(row.scene.id, row.segmentIndex)
                          }
                          disabled={
                            voicingStatus.isGenerating ||
                            isExportingWebm ||
                            draftVoiceMode ||
                            !row.hasVoice
                          }
                          title="Bu bölümün sesini sil"
                          className="inline-flex items-center gap-1 min-h-[30px] px-2 py-1 rounded-md border border-[#2A3346] bg-[#0B0E14] text-[#94A3B8] hover:text-rose-300 hover:border-rose-500/50 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <VolumeX className="w-3 h-3" />
                          <span>Sesi Sil</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          handleDeleteSegment(row.scene.id, row.segmentIndex)
                        }
                        disabled={
                          voicingStatus.isGenerating ||
                          isExportingWebm ||
                          !row.hasSegmentsArray ||
                          (row.scene.segments?.length ?? 0) <= 1
                        }
                        title={
                          !row.hasSegmentsArray ||
                          (row.scene.segments?.length ?? 0) <= 1
                            ? "Sahnede en az bir bölüm kalmalıdır"
                            : "Bu bölümü tamamen çıkar"
                        }
                        className="inline-flex items-center gap-1 min-h-[30px] px-2 py-1 rounded-md border border-[#2A3346] bg-[#0B0E14] text-[#94A3B8] hover:text-rose-300 hover:border-rose-500/50 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Bölümü Sil</span>
                      </button>
                    </div>
                  </div>

                  {isEditingThis ? (
                    <div className="space-y-2.5 pt-1">
                      <textarea
                        aria-label={`${row.scene.title} - ${row.label} metni`}
                        value={draftText}
                        onChange={(e) => setDraftText(e.target.value)}
                        rows={3}
                        placeholder="Bu bölüm için konuşma metnini yazın..."
                        className="w-full rounded-xl border border-[#2A3346] bg-[#0B0E14] px-3.5 py-2.5 text-sm text-[#F3F1EC] leading-relaxed focus:outline-none focus:border-[#D99B26] resize-y"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={cancelEditing}
                          className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-xs text-[#9CA3AF] hover:text-[#F3F1EC] cursor-pointer whitespace-nowrap"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Vazgeç</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleSaveTranscript({
                              rowKey: row.rowKey,
                              sceneId: row.scene.id,
                              isSceneView: false,
                              segmentIndex: row.segmentIndex,
                              hasSegmentsArray: row.hasSegmentsArray,
                            })
                          }
                          disabled={
                            isSavingThis ||
                            (!row.hasSegmentsArray && !draftText.trim()) ||
                            draftText === row.text
                          }
                          className="inline-flex items-center gap-1 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#D99B26] text-[#0B0E14] hover:bg-[#E5A935] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          {isSavingThis ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          <span>{isSavingThis ? "Kaydediliyor…" : "Kaydet"}</span>
                        </button>
                      </div>
                    </div>
                  ) : hasRowText ? (
                    <p
                      dir={
                        /[\u0600-\u06FF]/.test(row.text) &&
                        !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(row.text)
                          ? "rtl"
                          : "ltr"
                      }
                      className="text-xs sm:text-sm text-[#9CA3AF] leading-relaxed"
                    >
                      {row.text}
                    </p>
                  ) : (
                    <p className="text-xs sm:text-sm text-[#64748B] italic leading-relaxed">
                      (Boş bölüm — Metni Düzenle ile transkript girin)
                    </p>
                  )}
                </div>
              );
            })}
      </div>

      {/* Transcript-wide YouTube/X SRT Subtitle Export Bar */}
      <div className="rounded-xl border border-[#1E2534] bg-[#131822] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="text-xs sm:text-sm font-medium text-[#F3F1EC]">
            Transkript Geneli Altyazı İndirme
          </div>
          <p className="text-[11px] text-[#94A3B8]">
            Tüm sahne ve bölümler için YouTube ve Twitter (X) uyumlu .srt
            altyazı dosyasını tek tıkla indirin.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              const srt = buildProjectSrt(timeline, audioAssets, ttsSpeed);
              downloadTextFile(
                "transkript-geneli-youtube-x-altyazi.srt",
                srt,
                "text/plain;charset=utf-8"
              );
            }}
            title="Tüm transkript için YouTube ve Twitter/X uyumlu altyazıyı (.srt) indir"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#34D399]/60 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Subtitles className="w-3.5 h-3.5 text-[#34D399]" />
            <span>Transkript Altyazı (.srt)</span>
          </button>
        </div>
      </div>
    </section>
  );
}
