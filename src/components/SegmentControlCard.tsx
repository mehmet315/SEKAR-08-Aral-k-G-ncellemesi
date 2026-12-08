import { useEffect, useRef, useState } from "react";
import {
  Check,
  Film,
  Loader2,
  Mic,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  Undo2,
  Video,
  X,
} from "lucide-react";
import {
  ENV_VOICE_ID_TOKEN,
  MAX_TTS_SPEED,
  MIN_TTS_SPEED,
  NarrationSegment,
  TTS_SPEED_STEP,
  VideoScene,
  normalizeTtsSpeed,
} from "../data/episodePlan";
import {
  SceneAudioAsset,
  SceneSegmentSpan,
  SceneVoiceDiagnostic,
  TimelineEntry,
  VideoExportTarget,
  getSceneSegmentTimings,
} from "../hooks/useVideoStudio";
import {
  parseAudioSlotFromFilename,
  parseVideoSlotFromFilename,
  sortPreferredSlotFilenames,
  sortPreferredVideoFilenames,
} from "../utils/mp3ZipExport";
import { PersistedSegmentTimingSnapshot } from "../utils/studioSettings";

export interface SegmentRowModel {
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
}

export interface ServerVideoModalState {
  title: string;
  url: string;
  filename: string;
}

export interface StatusDisplay {
  label: string;
  textClass: string;
}

export function formatPreciseTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const totalTenths = Math.round(safe * 10);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function formatDurationLabel(seconds: number, isExact: boolean): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return isExact ? `${safe.toFixed(1)} sn` : `~${safe.toFixed(1)} sn`;
}

export function formatSpeedLabel(speed: number): string {
  return `${normalizeTtsSpeed(speed).toFixed(2)}x`;
}

export function formatVisualPhaseLabel(
  seg: NarrationSegment,
  segIdx: number
): string {
  if (seg.customLabel?.trim()) return seg.customLabel.trim();
  if (seg.verseRef) return seg.verseRef;
  if (seg.visualPhase) {
    return seg.visualPhase
      .replace(/^s\d+-/, "")
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return seg.kind === "verse"
    ? `Ayet BÖLÜMÜ ${segIdx + 1}`
    : `Anlatıcı BÖLÜMÜ ${segIdx + 1}`;
}

export function parseManualSpeedInput(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".").replace(/x$/i, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "-") return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  return normalizeTtsSpeed(parsed);
}

export function resolveSegmentElevenLabsVoiceCode(opts: {
  segment?: NarrationSegment;
  scene: VideoScene;
  asset?: SceneAudioAsset;
  segmentIndex: number;
  serverAudioFile?: string;
  serverAudioVoiceByFile: Record<string, string>;
  diag?: SceneVoiceDiagnostic;
  globalVoice?: string;
  serverVoiceId?: string | null;
  hasAnyAudio: boolean;
}): string {
  const candidates = [
    opts.segment?.voiceIdOverride?.trim(),
    opts.scene.voiceIdOverride?.trim(),
    opts.asset?.segmentAudios?.[opts.segmentIndex]?.voiceId?.trim(),
    opts.serverAudioFile
      ? opts.serverAudioVoiceByFile[opts.serverAudioFile]?.trim()
      : undefined,
    opts.asset?.voiceUsed?.trim(),
    opts.diag?.voiceUsed?.trim(),
    opts.hasAnyAudio &&
    opts.globalVoice &&
    opts.globalVoice !== ENV_VOICE_ID_TOKEN
      ? opts.globalVoice.trim()
      : undefined,
    opts.hasAnyAudio ? opts.serverVoiceId?.trim() : undefined,
  ];
  for (const cand of candidates) {
    if (
      cand &&
      cand !== "public/audio" &&
      cand !== ENV_VOICE_ID_TOKEN &&
      cand !== "default"
    ) {
      return cand;
    }
  }
  return "";
}

export function formatVoiceHeaderBadge(voiceCode: string): string | null {
  if (!voiceCode) return null;
  if (voiceCode.endsWith("7b1NI")) {
    return "ElevenLabs -Mehdi";
  }
  return `ElevenLabs (${voiceCode})`;
}

export function resolveSegmentStatus(
  sceneId: string,
  hasVoice: boolean,
  hasText: boolean,
  segmentSource: "local-mp3" | "cache-idb" | "cache-server" | "api-fresh" | undefined,
  sceneFromCache: boolean | undefined,
  diag: SceneVoiceDiagnostic | undefined,
  voicingStatus: {
    isGenerating: boolean;
    activeSceneId: string | null;
    activeSegmentKey?: string | null;
    error: string | null;
  },
  draftVoiceMode: boolean,
  isTargetRevoicing: boolean,
  hasServerAudio: boolean,
  voiceCode?: string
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
    return { label: "SAHNE İşleniyor…", textClass: "text-[#D99B26]" };
  }
  if (draftVoiceMode) {
    return { label: "Taslak (Tarayıcı)", textClass: "text-emerald-400" };
  }
  if (diag?.source === "error") {
    return { label: "Hata", textClass: "text-red-400" };
  }
  if (!hasVoice && !hasServerAudio) {
    return { label: "Bekliyor", textClass: "text-[#64748B]" };
  }
  const voiceBadge = voiceCode ? formatVoiceHeaderBadge(voiceCode) : null;
  if (segmentSource === "local-mp3" || (!segmentSource && hasServerAudio)) {
    return {
      label: voiceBadge || "ElevenLabs Kaydı",
      textClass: "text-cyan-300",
    };
  }
  if (segmentSource === "cache-idb") {
    return {
      label: voiceBadge || "Tarayıcı Belleği",
      textClass: "text-emerald-400",
    };
  }
  if (segmentSource === "cache-server") {
    return {
      label: voiceBadge || "Sunucu Önbelleği",
      textClass: "text-emerald-400",
    };
  }
  if (segmentSource === "api-fresh") {
    return {
      label: voiceBadge || "Yeni API Üretimi",
      textClass: "text-amber-300",
    };
  }
  return sceneFromCache
    ? { label: voiceBadge || "Önbellekte Hazır", textClass: "text-emerald-400" }
    : { label: voiceBadge || "Hazır", textClass: "text-emerald-400" };
}

export function buildSegmentRowsForEntry(opts: {
  entry: TimelineEntry;
  sceneIndex: number;
  asset?: SceneAudioAsset;
  draftVoiceMode: boolean;
  ttsSpeed: number;
  savedSegmentSpans?: SceneSegmentSpan[] | PersistedSegmentTimingSnapshot[];
}): SegmentRowModel[] {
  const {
    entry,
    sceneIndex,
    asset,
    draftVoiceMode,
    ttsSpeed,
    savedSegmentSpans,
  } = opts;
  const spans = getSceneSegmentTimings(
    entry.scene,
    asset,
    ttsSpeed,
    savedSegmentSpans
  );
  const sceneHasVoice = draftVoiceMode ? true : Boolean(asset);
  const hasAnySegmentSource = Boolean(
    asset?.segmentSpans?.some((sp) => Boolean(sp.segmentSource))
  );
  const sceneDur = entry.durationSec;

  if (entry.scene.segments && entry.scene.segments.length > 0) {
    return entry.scene.segments.map((seg, segIdx) => {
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

      return {
        rowKey: `${entry.scene.id}::seg-${segIdx}`,
        scene: entry.scene,
        sceneIndex,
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
      };
    });
  }

  const hasVoice = Boolean(entry.scene.narration.trim()) && sceneHasVoice;
  const hasElevenLabsAudio =
    Boolean(entry.scene.narration.trim()) &&
    Boolean(asset?.audioBuffer) &&
    !entry.scene.audioCleared;

  return [
    {
      rowKey: `${entry.scene.id}::seg-0`,
      scene: entry.scene,
      sceneIndex,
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
    },
  ];
}

export function ServerVideoPreviewModal({
  modal,
  onClose,
}: {
  modal: ServerVideoModalState | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modal, onClose]);

  if (!modal) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="server-video-modal-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-[#2A3346] bg-[#131822] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#1E2534] bg-[#0B0E14]">
          <h3
            id="server-video-modal-title"
            className="text-xs sm:text-sm font-semibold text-[#F3F1EC] truncate"
          >
            {modal.title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Videoyu kapat"
            className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1E2534] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 flex flex-col items-center gap-3 bg-[#06080D]">
          <video
            key={modal.url}
            src={modal.url}
            controls
            autoPlay
            playsInline
            className="w-full max-h-[70vh] rounded-xl bg-black aspect-[9/16] object-contain"
          />
          <div className="w-full flex items-center justify-between gap-2 text-[11px] font-mono text-[#94A3B8]">
            <span className="truncate">{modal.filename}</span>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded-lg border border-[#334155] bg-[#131822] text-xs font-sans font-medium text-[#CBD5E1] hover:text-white cursor-pointer shrink-0"
            >
              Kapat
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface SegmentControlCardProps {
  row: SegmentRowModel;
  audioAssets: Record<string, SceneAudioAsset>;
  sceneVoiceDiagnostics: Record<string, SceneVoiceDiagnostic>;
  serverAudioFiles: string[];
  serverAudioVoiceByFile: Record<string, string>;
  serverVideoFiles: string[];
  serverVoiceId?: string | null;
  globalVoice?: string;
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
  undoDeleteSegment?: () => Promise<void> | void;
  deletedSegmentsCount?: number;
  updateSegmentSpeed?: (
    sceneId: string,
    segmentIndex: number,
    speed?: number
  ) => void | Promise<void>;
  revoiceSingleSegment: (
    sceneId: string,
    segmentIndex: number,
    options?: {
      bypassCache?: boolean;
      autoPlayAfter?: boolean;
      forceElevenLabs?: boolean;
    }
  ) => Promise<void>;
  refreshMediaInventoryForSegment?: (
    sceneId: string,
    segmentIndex: number
  ) => Promise<void>;
  applyBrowserWorkspaceToServer?: (opts?: { sceneId?: string }) => Promise<void>;
  exportVideoWebm?: (options?: {
    silent?: boolean;
    sceneId?: string;
    segmentIndex?: number;
  }) => void;
  cancelWebmExport?: () => void;
  onOpenVideoModal: (modal: ServerVideoModalState) => void;
  /** Compact stacked layout for embedding inside the Player frame */
  compact?: boolean;
  /** Optional shared/controlled editing hooks (used by AudioTrackingPanel list) */
  controlledEditingKey?: string | null;
  controlledDraftText?: string;
  onControlledStartEditing?: (rowKey: string, text: string) => void;
  onControlledChangeDraftText?: (text: string) => void;
  onControlledCancelEditing?: () => void;
  controlledConfirmAudioKey?: string | null;
  onControlledSetConfirmAudioKey?: (key: string | null) => void;
  controlledConfirmVideoKey?: string | null;
  onControlledSetConfirmVideoKey?: (key: string | null) => void;
  onBeforeEditStart?: () => void;
  onSegmentEdited?: () => void;
  onSegmentInserted?: (sceneId: string, insertedIndex: number) => void;
  onSegmentDeleted?: (
    sceneId: string,
    deletedIndex: number,
    remainingCount: number
  ) => void;
}

export function SegmentControlCard({
  row,
  audioAssets,
  sceneVoiceDiagnostics,
  serverAudioFiles,
  serverAudioVoiceByFile,
  serverVideoFiles,
  serverVoiceId,
  globalVoice,
  voicingStatus,
  draftVoiceMode,
  isExportingWebm,
  exportProgress = 0,
  activeExportTarget = null,
  isVoiceAndModelReady,
  ttsSpeed,
  playingPreviewId,
  toggleAudioPreview,
  updateSceneNarration,
  updateSegmentNarration,
  insertSegmentAfter,
  deleteSegment,
  undoDeleteSegment,
  deletedSegmentsCount = 0,
  updateSegmentSpeed,
  revoiceSingleSegment,
  refreshMediaInventoryForSegment,
  applyBrowserWorkspaceToServer,
  exportVideoWebm,
  cancelWebmExport,
  onOpenVideoModal,
  compact = false,
  controlledEditingKey,
  controlledDraftText,
  onControlledStartEditing,
  onControlledChangeDraftText,
  onControlledCancelEditing,
  controlledConfirmAudioKey,
  onControlledSetConfirmAudioKey,
  controlledConfirmVideoKey,
  onControlledSetConfirmVideoKey,
  onBeforeEditStart,
  onSegmentEdited,
  onSegmentInserted,
  onSegmentDeleted,
}: SegmentControlCardProps) {
  const [localEditingKey, setLocalEditingKey] = useState<string | null>(null);
  const [localDraftText, setLocalDraftText] = useState<string>("");
  const [savingTranscriptKey, setSavingTranscriptKey] = useState<string | null>(
    null
  );
  const [activeSegmentRevoiceKey, setActiveSegmentRevoiceKey] = useState<
    string | null
  >(null);
  const [localConfirmAudioKey, setLocalConfirmAudioKey] = useState<
    string | null
  >(null);
  const [localConfirmVideoKey, setLocalConfirmVideoKey] = useState<
    string | null
  >(null);
  const [refreshingSegmentKey, setRefreshingSegmentKey] = useState<string | null>(
    null
  );
  const [isUndoingDelete, setIsUndoingDelete] = useState<boolean>(false);
  const [segmentSpeedDrafts, setSegmentSpeedDrafts] = useState<
    Record<string, string>
  >({});
  const [speedTimingWarningRows, setSpeedTimingWarningRows] = useState<
    Record<string, boolean>
  >({});
  const [applyingSpeedRowKey, setApplyingSpeedRowKey] = useState<string | null>(
    null
  );
  const baselineSpeedByRowRef = useRef<Record<string, number>>({});
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isEditingControlled = controlledEditingKey !== undefined;
  const activeEditingKey = isEditingControlled
    ? controlledEditingKey
    : localEditingKey;
  const activeDraftText =
    isEditingControlled && controlledDraftText !== undefined
      ? controlledDraftText
      : localDraftText;

  const isConfirmAudioControlled = controlledConfirmAudioKey !== undefined;
  const activeConfirmAudioKey = isConfirmAudioControlled
    ? controlledConfirmAudioKey
    : localConfirmAudioKey;
  const setActiveConfirmAudioKey = (
    updater: string | null | ((prev: string | null) => string | null)
  ) => {
    const nextVal =
      typeof updater === "function"
        ? updater(activeConfirmAudioKey ?? null)
        : updater;
    if (isConfirmAudioControlled && onControlledSetConfirmAudioKey) {
      onControlledSetConfirmAudioKey(nextVal);
    } else {
      setLocalConfirmAudioKey(nextVal);
    }
  };

  const isConfirmVideoControlled = controlledConfirmVideoKey !== undefined;
  const activeConfirmVideoKey = isConfirmVideoControlled
    ? controlledConfirmVideoKey
    : localConfirmVideoKey;
  const setActiveConfirmVideoKey = (
    updater: string | null | ((prev: string | null) => string | null)
  ) => {
    const nextVal =
      typeof updater === "function"
        ? updater(activeConfirmVideoKey ?? null)
        : updater;
    if (isConfirmVideoControlled && onControlledSetConfirmVideoKey) {
      onControlledSetConfirmVideoKey(nextVal);
    } else {
      setLocalConfirmVideoKey(nextVal);
    }
  };

  const startEditingRow = (targetRowKey: string, initialText: string) => {
    onBeforeEditStart?.();
    if (onControlledStartEditing) {
      onControlledStartEditing(targetRowKey, initialText);
    } else {
      setLocalEditingKey(targetRowKey);
      setLocalDraftText(initialText);
    }
  };

  const changeDraftText = (next: string) => {
    if (onControlledChangeDraftText) {
      onControlledChangeDraftText(next);
    } else {
      setLocalDraftText(next);
    }
  };

  const cancelEditingRow = () => {
    if (onControlledCancelEditing) {
      onControlledCancelEditing();
    } else {
      setLocalEditingKey(null);
      setLocalDraftText("");
    }
  };

  const previewId = `${compact ? "player-preview" : "preview"}::${row.rowKey}`;
  const isPlayingThis = playingPreviewId === previewId;
  const isEditingThis = activeEditingKey === row.rowKey;
  const isSavingThis = savingTranscriptKey === row.rowKey;
  const isRefreshingThis = refreshingSegmentKey === row.rowKey;
  const isTargetRevoicing =
    activeSegmentRevoiceKey === row.rowKey ||
    (voicingStatus.isGenerating &&
      voicingStatus.activeSegmentKey === `${row.scene.id}::${row.segmentIndex}`);
  const diag = sceneVoiceDiagnostics[row.scene.id];
  const hasRowText = Boolean(row.text.trim());
  const asset = audioAssets[row.scene.id];

  const matchedAudioFiles = sortPreferredSlotFilenames(
    serverAudioFiles.filter((fname) => {
      const slot = parseAudioSlotFromFilename(fname);
      return (
        slot !== null &&
        slot.sceneIndex === row.scene.index &&
        slot.segmentIndexZeroBased === row.segmentIndex
      );
    }),
    row.text
  );
  const matchedServerAudioFile = matchedAudioFiles[0];
  const hasServerAudio = Boolean(matchedServerAudioFile);
  const hasExistingAudio = hasServerAudio || row.hasElevenLabsAudio;

  const matchedVideoFiles = sortPreferredVideoFilenames(
    serverVideoFiles.filter((fname) => {
      const slot = parseVideoSlotFromFilename(fname);
      return (
        slot !== null &&
        slot.kind === "segment" &&
        slot.sceneIndex === row.scene.index &&
        slot.segmentIndexZeroBased === row.segmentIndex
      );
    })
  );
  const matchedServerVideoFile = matchedVideoFiles[0];

  const resolvedVoiceCode = resolveSegmentElevenLabsVoiceCode({
    segment: row.scene.segments?.[row.segmentIndex],
    scene: row.scene,
    asset,
    segmentIndex: row.segmentIndex,
    serverAudioFile: matchedServerAudioFile,
    serverAudioVoiceByFile,
    diag,
    globalVoice,
    serverVoiceId,
    hasAnyAudio: hasExistingAudio,
  });

  const statusMeta = resolveSegmentStatus(
    row.scene.id,
    row.hasVoice,
    hasRowText,
    row.segmentSource,
    row.fromCache,
    diag,
    voicingStatus,
    draftVoiceMode,
    isTargetRevoicing,
    hasServerAudio,
    resolvedVoiceCode
  );

  const currentSegSpeed = normalizeTtsSpeed(
    row.effectiveSpeedOverride ?? row.speedUsed ?? ttsSpeed
  );
  const baselineSegSpeed =
    baselineSpeedByRowRef.current[row.rowKey] ?? currentSegSpeed;
  const draftSegSpeedStr =
    segmentSpeedDrafts[row.rowKey] ?? currentSegSpeed.toFixed(2);
  const parsedDraftSpeed =
    parseManualSpeedInput(draftSegSpeedStr) ?? currentSegSpeed;
  const segSpeedDirty = Math.abs(parsedDraftSpeed - currentSegSpeed) >= 0.005;
  const isApplyingSpeedThis = applyingSpeedRowKey === row.rowKey;
  const hasSpeedTimingWarning = Boolean(
    speedTimingWarningRows[row.rowKey] &&
      Math.abs(currentSegSpeed - baselineSegSpeed) >= 0.005
  );

  const handleSaveTranscript = async () => {
    if (!row.hasSegmentsArray && !activeDraftText.trim()) return;
    const textChanged = activeDraftText !== row.text;
    if (row.hasSegmentsArray) {
      updateSegmentNarration(row.scene.id, row.segmentIndex, activeDraftText);
    } else {
      updateSceneNarration(row.scene.id, activeDraftText);
    }

    cancelEditingRow();
    if (textChanged) {
      onSegmentEdited?.();
    }

    if (applyBrowserWorkspaceToServer) {
      setSavingTranscriptKey(row.rowKey);
      try {
        await applyBrowserWorkspaceToServer({ sceneId: row.scene.id });
      } finally {
        if (isMountedRef.current) {
          setSavingTranscriptKey((prev) =>
            prev === row.rowKey ? null : prev
          );
        }
      }
    }
  };

  const handleSegmentRevoice = async () => {
    setActiveSegmentRevoiceKey(row.rowKey);
    try {
      await revoiceSingleSegment(
        row.scene.id,
        row.hasSegmentsArray ? row.segmentIndex : 0,
        {
          bypassCache: true,
          forceElevenLabs: true,
        }
      );
      if (isMountedRef.current) {
        delete baselineSpeedByRowRef.current[row.rowKey];
        setSpeedTimingWarningRows((prev) => {
          if (!prev[row.rowKey]) return prev;
          const next = { ...prev };
          delete next[row.rowKey];
          return next;
        });
        onSegmentEdited?.();
      }
    } finally {
      if (isMountedRef.current) {
        setActiveSegmentRevoiceKey((prev) =>
          prev === row.rowKey ? null : prev
        );
      }
    }
  };

  const applySegmentSpeedChoice = (targetSpeed: number) => {
    if (!updateSegmentSpeed) return;
    const normalized = normalizeTtsSpeed(targetSpeed);
    setSegmentSpeedDrafts((prev) => ({
      ...prev,
      [row.rowKey]: normalized.toFixed(2),
    }));
    if (Math.abs(normalized - currentSegSpeed) < 0.005) {
      return;
    }
    const rowBaseline =
      baselineSpeedByRowRef.current[row.rowKey] ?? currentSegSpeed;
    baselineSpeedByRowRef.current[row.rowKey] = rowBaseline;
    setApplyingSpeedRowKey(row.rowKey);
    void Promise.resolve(
      updateSegmentSpeed(row.scene.id, row.segmentIndex, normalized)
    ).finally(() => {
      if (!isMountedRef.current) return;
      setApplyingSpeedRowKey((prev) => (prev === row.rowKey ? null : prev));
      onSegmentEdited?.();
      if (Math.abs(normalized - rowBaseline) >= 0.005) {
        setSpeedTimingWarningRows((prev) => ({
          ...prev,
          [row.rowKey]: true,
        }));
      } else {
        delete baselineSpeedByRowRef.current[row.rowKey];
        setSpeedTimingWarningRows((prev) => {
          if (!prev[row.rowKey]) return prev;
          const next = { ...prev };
          delete next[row.rowKey];
          return next;
        });
      }
    });
  };

  const handleInsertSegmentAfter = () => {
    onBeforeEditStart?.();
    const insertedIdx = insertSegmentAfter(row.scene.id, row.segmentIndex);
    if (typeof insertedIdx === "number") {
      const nextRowKey = `${row.scene.id}::seg-${insertedIdx}`;
      if (onControlledStartEditing) {
        onControlledStartEditing(nextRowKey, "");
      } else {
        setLocalEditingKey(nextRowKey);
        setLocalDraftText("");
      }
      onSegmentEdited?.();
      onSegmentInserted?.(row.scene.id, insertedIdx);
    }
  };

  const handleDeleteSegment = () => {
    const remaining = Math.max(1, (row.scene.segments?.length ?? 1) - 1);
    cancelEditingRow();
    deleteSegment(row.scene.id, row.segmentIndex);
    onSegmentEdited?.();
    onSegmentDeleted?.(row.scene.id, row.segmentIndex, remaining);
  };

  const isExportingThisSeg =
    isExportingWebm &&
    activeExportTarget?.kind === "segment" &&
    activeExportTarget.sceneId === row.scene.id &&
    activeExportTarget.segmentIndex === row.segmentIndex;

  return (
    <div
      className={
        compact
          ? "rounded-xl border border-[#1E2534] bg-[#0B0E14]/70 p-3.5 sm:p-4 space-y-3"
          : "p-4 sm:p-5 space-y-3 hover:bg-[#161C28]/60 transition-colors"
      }
    >
      <div
        className={
          compact
            ? "flex flex-col gap-3"
            : "flex flex-col lg:flex-row lg:items-start justify-between gap-4"
        }
      >
        <div
          className={
            compact
              ? "w-full space-y-1.5"
              : "w-full lg:w-[450px] xl:w-[510px] lg:shrink-0 space-y-1.5"
          }
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-mono text-xs font-semibold text-[#D99B26] tabular-nums">
              {`SAHNE ${String(row.sceneIndex + 1).padStart(2, "0")} - BÖLÜM ${String(row.segmentIndex + 1).padStart(2, "0")}`}
            </span>
            <span className="font-semibold text-[#F3F1EC]">{row.label}</span>
            <span className="text-xs text-[#64748B]">
              · {row.scene.partLabel}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-[#94A3B8]">
            <span className={statusMeta.textClass}>{statusMeta.label}</span>
            <span className="text-[#475569]">·</span>
            <span>
              Süre:{" "}
              <strong className="font-medium text-[#CBD5E1]">
                {formatDurationLabel(
                  row.durationSec,
                  (row.hasVoice || hasServerAudio) && !draftVoiceMode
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
            <span className="text-[#475569]">·</span>
            <span>
              Hız:{" "}
              <strong className="font-medium text-[#CBD5E1]">
                {formatSpeedLabel(currentSegSpeed)}
              </strong>
            </span>
          </div>
        </div>

        <div
          className={
            compact
              ? "flex flex-wrap items-start justify-start gap-2 min-w-0"
              : "flex flex-wrap items-start justify-start lg:justify-end gap-2 flex-1 min-w-0"
          }
        >
          {hasExistingAudio ? (
            <>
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
                    speedOverride: parsedDraftSpeed,
                  })
                }
                disabled={!hasRowText || isExportingWebm}
                title={
                  isPlayingThis
                    ? "Önizleme sesini durdur"
                    : "Sunucudaki mevcut sesi dinle"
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
                <span>{isPlayingThis ? "Durdur" : "Sesi Dinle"}</span>
              </button>

              <div className="inline-flex flex-col items-start">
                <button
                  type="button"
                  onClick={() => {
                    setActiveConfirmVideoKey(null);
                    setActiveConfirmAudioKey((prev) =>
                      prev === row.rowKey ? null : row.rowKey
                    );
                  }}
                  disabled={voicingStatus.isGenerating || isExportingWebm}
                  title={
                    !isVoiceAndModelReady
                      ? "ElevenLabs seslendirme için model ve ses ayarını kontrol ederek üret"
                      : "Mevcut sesin üzerine yeniden ElevenLabs ses üret"
                  }
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#1A2130] hover:border-[#D99B26]/60 text-xs font-medium text-[#F3F1EC] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  {isTargetRevoicing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                  ) : (
                    <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                  )}
                  <span>
                    {isTargetRevoicing ? "Seslendiriliyor" : "Seslendir"}
                  </span>
                  {!isTargetRevoicing && hasServerAudio && (
                    <Check
                      className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                      strokeWidth={2.75}
                      aria-label="Sunucuda ses mevcut"
                    />
                  )}
                </button>
                {activeConfirmAudioKey === row.rowKey && (
                  <div className="mt-1.5 w-[210px] rounded-lg border border-amber-500/45 bg-[#1B150B] px-2.5 py-2 text-[11px] text-amber-100 space-y-1.5 shadow-lg">
                    <p className="leading-snug">
                      Bu BÖLÜM için tanımlı ses var. Üzerine yazılsın mı?
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveConfirmAudioKey(null);
                          void handleSegmentRevoice();
                        }}
                        className="px-2 py-1 rounded bg-[#D99B26] text-[#0B0E14] font-semibold hover:bg-[#E5A935] cursor-pointer whitespace-nowrap"
                      >
                        Evet, Üzerine Yaz
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveConfirmAudioKey(null)}
                        className="px-2 py-1 rounded border border-[#334155] bg-[#0B0E14] text-[#CBD5E1] hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        Vazgeç
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleSegmentRevoice()}
              disabled={voicingStatus.isGenerating || isExportingWebm}
              title={
                !isVoiceAndModelReady
                  ? "ElevenLabs seslendirme için model ve ses ayarını kontrol ederek üret"
                  : "Bu BÖLÜMÜ ElevenLabs ile seslendir"
              }
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#D99B26]/55 bg-[#D99B26]/14 hover:bg-[#D99B26]/24 text-xs font-semibold text-[#FDE68A] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {isTargetRevoicing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
              ) : (
                <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
              )}
              <span>{isTargetRevoicing ? "Seslendiriliyor" : "Seslendir"}</span>
              {!isTargetRevoicing && hasServerAudio && (
                <Check
                  className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                  strokeWidth={2.75}
                  aria-label="Sunucuda ses mevcut"
                />
              )}
            </button>
          )}

          {matchedServerVideoFile && (
            <button
              type="button"
              onClick={() =>
                onOpenVideoModal({
                  title: `SAHNE ${String(row.sceneIndex + 1).padStart(2, "0")} - BÖLÜM ${String(row.segmentIndex + 1).padStart(2, "0")} · ${row.label}`,
                  url: `/videos/${encodeURIComponent(matchedServerVideoFile)}`,
                  filename: matchedServerVideoFile,
                })
              }
              disabled={isExportingWebm}
              title={`Sunucudaki videoyu izle (${matchedServerVideoFile})`}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-emerald-500/45 bg-emerald-950/30 text-emerald-200 hover:border-emerald-400 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45"
            >
              <Video className="w-3.5 h-3.5 text-emerald-400" />
              <span>Video İzle</span>
            </button>
          )}

          {exportVideoWebm &&
            (isExportingThisSeg ? (
              <button
                type="button"
                onClick={() => cancelWebmExport?.()}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#D99B26]/70 bg-[#D99B26]/15 text-[#FDE68A] hover:bg-[#D99B26]/25 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                <span>Video (%{exportProgress}) · İptal</span>
              </button>
            ) : (
              <div className="inline-flex flex-col items-start">
                <button
                  type="button"
                  onClick={() => {
                    if (matchedServerVideoFile) {
                      setActiveConfirmAudioKey(null);
                      setActiveConfirmVideoKey((prev) =>
                        prev === row.rowKey ? null : row.rowKey
                      );
                      return;
                    }
                    exportVideoWebm({
                      sceneId: row.scene.id,
                      segmentIndex: row.segmentIndex,
                    });
                  }}
                  disabled={voicingStatus.isGenerating || isExportingWebm}
                  title={
                    matchedServerVideoFile
                      ? "Mevcut videonun üzerine yeni MP4 video üret"
                      : "Yalnızca bu BÖLÜMÜ ayrı 9:16 MP4 video olarak dışa aktar"
                  }
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/60 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Film className="w-3.5 h-3.5 text-[#D99B26]" />
                  <span>Video Yap</span>
                  {Boolean(matchedServerVideoFile) && (
                    <Check
                      className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                      strokeWidth={2.75}
                      aria-label="Sunucuda video mevcut"
                    />
                  )}
                </button>
                {activeConfirmVideoKey === row.rowKey && (
                  <div className="mt-1.5 w-[210px] rounded-lg border border-amber-500/45 bg-[#1B150B] px-2.5 py-2 text-[11px] text-amber-100 space-y-1.5 shadow-lg">
                    <p className="leading-snug">
                      Bu BÖLÜM için tanımlı video var. Üzerine yazılsın mı?
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveConfirmVideoKey(null);
                          exportVideoWebm({
                            sceneId: row.scene.id,
                            segmentIndex: row.segmentIndex,
                          });
                        }}
                        className="px-2 py-1 rounded bg-[#D99B26] text-[#0B0E14] font-semibold hover:bg-[#E5A935] cursor-pointer whitespace-nowrap"
                      >
                        Evet, Üzerine Yaz
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveConfirmVideoKey(null)}
                        className="px-2 py-1 rounded border border-[#334155] bg-[#0B0E14] text-[#CBD5E1] hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        Vazgeç
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}

          {refreshMediaInventoryForSegment && (
            <button
              type="button"
              onClick={() => {
                setRefreshingSegmentKey(row.rowKey);
                void refreshMediaInventoryForSegment(
                  row.scene.id,
                  row.segmentIndex
                ).finally(() => {
                  if (isMountedRef.current) {
                    setRefreshingSegmentKey((prev) =>
                      prev === row.rowKey ? null : prev
                    );
                  }
                });
              }}
              disabled={isRefreshingThis || isExportingWebm}
              title="Bu BÖLÜM için sunucudaki ses ve video kayıtlarını kontrol ederek butonları güncelle"
              className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#38BDF8]/65 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-[#38BDF8] ${
                  isRefreshingThis ? "animate-spin" : ""
                }`}
              />
              <span>Verileri Güncelle</span>
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              isEditingThis
                ? cancelEditingRow()
                : startEditingRow(row.rowKey, row.text)
            }
            disabled={voicingStatus.isGenerating || isExportingWebm}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#475569] text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45"
          >
            <Pencil className="w-3.5 h-3.5" />
            <span>{isEditingThis ? "Kapat" : "Metni Düzenle"}</span>
          </button>
        </div>
      </div>

      {isEditingThis ? (
        <div className="space-y-2.5 pt-1">
          <textarea
            aria-label={`${row.scene.title} - ${row.label} metni`}
            value={activeDraftText}
            onChange={(e) => changeDraftText(e.target.value)}
            rows={3}
            placeholder="Bu BÖLÜM için konuşma metnini yazın..."
            className="w-full rounded-xl border border-[#2A3346] bg-[#0B0E14] px-3.5 py-2.5 text-sm text-[#F3F1EC] leading-relaxed focus:outline-none focus:border-[#D99B26] resize-y"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={cancelEditingRow}
              className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-xs text-[#9CA3AF] hover:text-[#F3F1EC] cursor-pointer whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" />
              <span>Vazgeç</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSaveTranscript()}
              disabled={
                isSavingThis ||
                (!row.hasSegmentsArray && !activeDraftText.trim()) ||
                activeDraftText === row.text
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
          (Boş BÖLÜM — Metni Düzenle ile transkript girin)
        </p>
      )}

      <div className="pt-2.5 border-t border-[#1E2534]/80 flex flex-wrap items-center justify-between gap-2.5">
        {updateSegmentSpeed ? (
          <div
            aria-label={`BÖLÜM ${row.segmentIndex + 1} ses hızı`}
            className="inline-flex items-center gap-1.5 min-h-[34px] rounded-lg border border-[#2A3346] bg-[#0B0E14] px-2.5 py-1 text-xs"
          >
            <span className="text-[11px] text-[#94A3B8] mr-0.5 select-none">
              Ses Hızı:
            </span>
            <button
              type="button"
              disabled={
                parsedDraftSpeed <= MIN_TTS_SPEED + 0.001 ||
                voicingStatus.isGenerating ||
                isExportingWebm
              }
              onClick={() => {
                const nextVal = normalizeTtsSpeed(
                  parsedDraftSpeed - TTS_SPEED_STEP
                );
                setSegmentSpeedDrafts((prev) => ({
                  ...prev,
                  [row.rowKey]: nextVal.toFixed(2),
                }));
              }}
              aria-label="Hızı 0.05x azalt"
              className="w-6 h-6 rounded border border-[#2A3346] bg-[#131822] text-[#CBD5E1] hover:text-white hover:border-[#D99B26]/60 disabled:opacity-35 cursor-pointer font-mono"
            >
              -
            </button>
            <input
              type="number"
              min={MIN_TTS_SPEED}
              max={MAX_TTS_SPEED}
              step={TTS_SPEED_STEP}
              value={draftSegSpeedStr}
              disabled={
                voicingStatus.isGenerating ||
                isExportingWebm ||
                isApplyingSpeedThis
              }
              onChange={(e) => {
                setSegmentSpeedDrafts((prev) => ({
                  ...prev,
                  [row.rowKey]: e.target.value,
                }));
              }}
              onBlur={() => {
                const normalized =
                  parseManualSpeedInput(draftSegSpeedStr) ?? currentSegSpeed;
                setSegmentSpeedDrafts((prev) => ({
                  ...prev,
                  [row.rowKey]: normalized.toFixed(2),
                }));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  const normalized =
                    parseManualSpeedInput(draftSegSpeedStr) ?? currentSegSpeed;
                  applySegmentSpeedChoice(normalized);
                }
              }}
              className="w-14 bg-transparent text-center font-mono text-xs font-semibold text-[#F3F1EC] tabular-nums focus:outline-none"
            />
            <button
              type="button"
              disabled={
                parsedDraftSpeed >= MAX_TTS_SPEED - 0.001 ||
                voicingStatus.isGenerating ||
                isExportingWebm ||
                isApplyingSpeedThis
              }
              onClick={() => {
                const nextVal = normalizeTtsSpeed(
                  parsedDraftSpeed + TTS_SPEED_STEP
                );
                setSegmentSpeedDrafts((prev) => ({
                  ...prev,
                  [row.rowKey]: nextVal.toFixed(2),
                }));
              }}
              aria-label="Hızı 0.05x artır"
              className="w-6 h-6 rounded border border-[#2A3346] bg-[#131822] text-[#CBD5E1] hover:text-white hover:border-[#D99B26]/60 disabled:opacity-35 cursor-pointer font-mono"
            >
              +
            </button>
            <button
              type="button"
              disabled={
                !segSpeedDirty ||
                voicingStatus.isGenerating ||
                isExportingWebm ||
                isApplyingSpeedThis
              }
              onClick={() => {
                const normalized =
                  parseManualSpeedInput(draftSegSpeedStr) ?? currentSegSpeed;
                applySegmentSpeedChoice(normalized);
              }}
              title="BÖLÜM ses hızını uygula (0.70x - 1.20x)"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold transition-colors whitespace-nowrap ${
                segSpeedDirty && !isApplyingSpeedThis
                  ? "bg-[#D99B26] text-[#0B0E14] hover:bg-[#E5A935] cursor-pointer"
                  : "bg-[#131822] text-[#64748B] opacity-55 cursor-not-allowed"
              }`}
            >
              {isApplyingSpeedThis && (
                <Loader2 className="w-3 h-3 animate-spin" />
              )}
              <span>{isApplyingSpeedThis ? "Uygulanıyor…" : "Uygula"}</span>
            </button>
          </div>
        ) : (
          <div />
        )}

        <div className="flex flex-wrap items-center gap-2 ml-auto">
          {compact && undoDeleteSegment && deletedSegmentsCount > 0 && (
            <button
              type="button"
              disabled={
                isUndoingDelete || voicingStatus.isGenerating || isExportingWebm
              }
              onClick={() => {
                setIsUndoingDelete(true);
                void Promise.resolve(undoDeleteSegment()).finally(() => {
                  if (isMountedRef.current) {
                    setIsUndoingDelete(false);
                    onSegmentEdited?.();
                  }
                });
              }}
              title="Silinen son bölümü geri yükle"
              className="inline-flex items-center gap-1 min-h-[30px] px-2.5 py-1 rounded-md border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/65 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40"
            >
              {isUndoingDelete ? (
                <Loader2 className="w-3 h-3 animate-spin text-[#D99B26]" />
              ) : (
                <Undo2 className="w-3 h-3 text-[#D99B26]" />
              )}
              <span>Geri Al ({deletedSegmentsCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleInsertSegmentAfter}
            disabled={voicingStatus.isGenerating || isExportingWebm}
            title="Bu BÖLÜMÜN hemen altına yeni boş bir BÖLÜM ekle"
            className="inline-flex items-center gap-1 min-h-[30px] px-2.5 py-1 rounded-md border border-[#2A3346] bg-[#0B0E14] text-[#FDE68A] hover:border-[#D99B26]/70 hover:bg-[#1E170A] text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Plus className="w-3 h-3" />
            <span>Yeni BÖLÜM ekle</span>
          </button>

          <button
            type="button"
            onClick={handleDeleteSegment}
            disabled={
              voicingStatus.isGenerating ||
              isExportingWebm ||
              !row.hasSegmentsArray ||
              (row.scene.segments?.length ?? 0) <= 1
            }
            title={
              !row.hasSegmentsArray || (row.scene.segments?.length ?? 0) <= 1
                ? "SAHNEDE en az bir BÖLÜM kalmalıdır"
                : "Bu BÖLÜMÜ tamamen çıkar"
            }
            className="inline-flex items-center gap-1 min-h-[30px] px-2 py-1 rounded-md border border-[#2A3346] bg-[#0B0E14] text-[#94A3B8] hover:text-rose-300 hover:border-rose-500/50 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Trash2 className="w-3 h-3" />
            <span>BÖLÜMÜ Sil</span>
          </button>
        </div>
      </div>

      {hasSpeedTimingWarning && (
        <div
          role="status"
          className="rounded-lg border border-amber-500/40 bg-amber-950/35 px-3 py-1.5 text-xs text-amber-200"
        >
          Zamanlamayı yeni hıza göre düzenlemeyi unutmayın
        </div>
      )}
    </div>
  );
}
