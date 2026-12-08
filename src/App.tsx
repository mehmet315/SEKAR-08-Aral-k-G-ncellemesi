import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Contrast,
  Download,
  ExternalLink,
  Film,
  FolderGit2,
  FolderOpen,
  Layers,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sigma,
  Subtitles,
  Upload,
  UploadCloud,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  ENV_VOICE_ID_TOKEN,
  NarratorVoiceOption,
  SEKAR_18_DIGITS,
  VideoScene,
} from "./data/episodePlan";
import {
  PLAYBACK_SPEEDS,
  TTS_MODEL_OPTIONS,
  TtsModelId,
  resolveActiveSegmentFlatIndex,
  useVideoStudio,
} from "./hooks/useVideoStudio";
import { AudioTrackingPanel } from "./components/AudioTrackingPanel";
import {
  SegmentControlCard,
  SegmentRowModel,
  ServerVideoModalState,
  ServerVideoPreviewModal,
  buildSegmentRowsForEntry,
} from "./components/SegmentControlCard";
import {
  buildProjectSrt,
  buildSceneSrt,
  downloadTextFile,
} from "./utils/exportFormats";
import {
  parseAudioSlotFromFilename,
  parseVideoSlotFromFilename,
} from "./utils/mp3ZipExport";
import { formatTimecode } from "./utils/wavUtils";

const PROOF_STEPS = [
  {
    step: "01",
    formula: "Müddessir 31 - Bakara 26",
    caption:
      "Açılış ayeti ve referansı sonrası 18 basamaklı Sekar sayısı (3,1578…26) 39 basamağa devirli kaydırılır; ardından ilk 23 basamağa dönülüp 360 / 114 sorusuyla Bölüm 2'ye geçilir.",
  },
  {
    step: "02",
    formula: "Çevre ∝ Çap · 2938 ↔ 3298",
    caption:
      "Çember büyüyüp küçülürken 114 ve 6236 ölçeği sabit kalır; nüzul sırasıyla 2938 ve 3298 noktaları 3118 merkezine ±180 yerleşir.",
  },
  {
    step: "03",
    formula: "Necm 7–9 · 360 İç Çemberi",
    caption:
      "2938 ve 3298 çap karşılıkları üzerinden iki 180 yayı merkezde birleşir; merkezden dışa 360 ışınla dış çevre 360 birim olarak ispatlanır.",
  },
  {
    step: "04",
    formula: "360 / 114 = 3,1578…26",
    caption:
      "Çevredeki 360 sayısı çaptaki 114 sureye bölünür; ilk iki basamağı 31, son iki basamağı 26 olan 18 basamaklı Sekar sabiti mühürlenir.",
  },
];

function formatShortModelName(modelId?: string): string {
  if (!modelId) return "—";
  const lower = modelId.toLowerCase();
  if (lower.includes("multilingual_v2")) return "Eleven Multilingual v2";
  if (lower.includes("turbo_v2_5")) return "Eleven Turbo v2.5";
  if (lower.includes("flash_v2_5")) return "Eleven Flash v2.5";
  if (lower.includes("pro")) return "Gemini 2.5 Pro";
  if (lower.includes("flash")) return "Gemini 2.5 Flash";
  return modelId;
}

function formatTurkishClockTime(timestamp?: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "";
  try {
    return new Date(timestamp).toLocaleTimeString("tr-TR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

export default function App() {
  const {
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
    customBackgroundError,
    isUploadingMedia,
    mediaLibraryNotice,
    uploadMediaFiles,
    togglePlay,
    playFromStart,
    beginScrub,
    endScrub,
    seekTo,
    jumpToScene,
    jumpToSegment,
    selectedSegmentAnchor,
    goToAdjacentSegment,
    toggleAudioPreview,
    voiceAllScenes,
    cancelVoicing,
    revoiceSingleScene,
    revoiceSingleSegment,
    updateSceneNarration,
    updateSegmentNarration,
    insertSegmentAfter,
    deleteSegment,
    undoDeleteSegment,
    deletedSegmentsCount,
    moveSceneOrder,
    updateSegmentSpeed,
    applyBrowserWorkspaceToServer,
    exportAllAudioZip,
    uploadAudioToGithub,
    inspectPendingGithubChanges,
    dismissGithubUploadNotification,
    exportVideoWebm,
    cancelWebmExport,
  } = useVideoStudio();

  const isExportBusy = isExportingWebm || isConvertingMp4;

  const [appliedSceneCardId, setAppliedSceneCardId] = useState<string | null>(
    null
  );
  const [applyingSceneCardId, setApplyingSceneCardId] = useState<string | null>(
    null
  );
  const [dirtySceneCards, setDirtySceneCards] = useState<
    Record<string, boolean>
  >({});

  const mediaRepoInputRef = useRef<HTMLInputElement | null>(null);
  const [targetUploadFolder, setTargetUploadFolder] =
    useState<string>("public/photos");
  const [customUploadFolder, setCustomUploadFolder] = useState<string>("");
  const [isGithubSyncModalOpen, setIsGithubSyncModalOpen] = useState(false);
  const [githubModalTab, setGithubModalTab] = useState<"synced" | "pending">(
    "synced"
  );
  const [globalVoiceDraft, setGlobalVoiceDraft] = useState<string>(() =>
    !voice || voice === ENV_VOICE_ID_TOKEN ? "" : voice
  );
  const [showSceneTimingReminder, setShowSceneTimingReminder] = useState(false);
  const [pendingOverwriteScene, setPendingOverwriteScene] = useState<{
    sceneId: string;
    sceneIndex: number;
    sceneTitle: string;
    existingCount: number;
    totalSegments: number;
  } | null>(null);
  const [editPanelReminderNotice, setEditPanelReminderNotice] = useState<
    string | null
  >(null);
  const [playerVideoModalState, setPlayerVideoModalState] =
    useState<ServerVideoModalState | null>(null);
  const [playerEditTimingWarning, setPlayerEditTimingWarning] = useState(false);

  useEffect(() => {
    setGlobalVoiceDraft(!voice || voice === ENV_VOICE_ID_TOKEN ? "" : voice);
  }, [voice]);

  useEffect(() => {
    if (!isGithubSyncModalOpen && !pendingOverwriteScene) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsGithubSyncModalOpen(false);
        setPendingOverwriteScene(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isGithubSyncModalOpen, pendingOverwriteScene]);

  const inspectSceneExistingElevenLabs = (
    targetScene: VideoScene,
    timelineHasVoice: boolean
  ) => {
    const totalSegments =
      targetScene.segments && targetScene.segments.length > 0
        ? targetScene.segments.length
        : 1;
    const matchedSlots = new Set<number>();

    for (const fname of serverAudioFiles) {
      const slot = parseAudioSlotFromFilename(fname);
      if (
        slot &&
        slot.sceneIndex === targetScene.index &&
        slot.segmentIndexZeroBased >= 0 &&
        slot.segmentIndexZeroBased < totalSegments
      ) {
        matchedSlots.add(slot.segmentIndexZeroBased);
      }
    }

    const asset = audioAssets[targetScene.id];
    if (asset) {
      if (asset.segmentSpans && asset.segmentSpans.length > 0) {
        asset.segmentSpans.forEach((sp, idx) => {
          const isPlaceholder = Boolean(asset.segmentAudios?.[idx]?.isPlaceholder);
          if (sp.segmentSource && !isPlaceholder) {
            matchedSlots.add(idx);
          }
        });
      } else if (asset.segmentAudios && asset.segmentAudios.length > 0) {
        asset.segmentAudios.forEach((sa, idx) => {
          if (!sa.isPlaceholder) {
            matchedSlots.add(idx);
          }
        });
      } else if (asset.durationSec > 0) {
        matchedSlots.add(0);
      }
    }

    const diag = sceneVoiceDiagnostics[targetScene.id];
    const diagHasAudio =
      Boolean(diag) &&
      (diag.source === "local-mp3" ||
        diag.source === "cache-idb" ||
        diag.source === "cache-server" ||
        diag.source === "api-fresh" ||
        diag.source === "mixed") &&
      !targetScene.audioCleared;

    if (
      matchedSlots.size === 0 &&
      !targetScene.audioCleared &&
      ((timelineHasVoice && !draftVoiceMode) || diagHasAudio)
    ) {
      matchedSlots.add(0);
    }

    return {
      hasExisting: matchedSlots.size > 0,
      existingCount: matchedSlots.size,
      totalSegments,
    };
  };

  const openGithubSyncModal = (tab?: "synced" | "pending") => {
    const nextTab = tab ?? (lastGithubSyncReport ? "synced" : "pending");
    setGithubModalTab(nextTab);
    setIsGithubSyncModalOpen(true);
    if (nextTab === "pending") {
      void inspectPendingGithubChanges();
    }
  };

  const handlePrimaryVoiceAndPlay = () => {
    if (isExportBusy) return;
    if (isPlaying) {
      togglePlay();
    } else if (draftVoiceMode || allVoiced) {
      playFromStart();
    } else {
      void voiceAllScenes(true, undefined, false);
    }
  };

  const remainingUnvoiced = Math.max(0, scenes.length - voicedCount);
  const voicedEntries = timeline.filter((t) => t.hasVoice);
  const allVoicedFromCache =
    !draftVoiceMode &&
    voicedEntries.length > 0 &&
    voicedEntries.every((t) => t.fromCache === true);
  const anyVoicedFresh =
    !draftVoiceMode && voicedEntries.some((t) => t.fromCache === false);
  const voicingPercent =
    voicingStatus.total > 0
      ? Math.round((voicingStatus.completed / voicingStatus.total) * 100)
      : 0;

  const activeScene = currentSceneEntry?.scene;
  const activeSceneHasVoice = activeScene
    ? Boolean(audioAssets[activeScene.id])
    : false;
  const activeSceneDiag = activeScene
    ? sceneVoiceDiagnostics[activeScene.id]
    : undefined;
  const isActiveSceneVoicing = Boolean(
    activeScene &&
      voicingStatus.isGenerating &&
      voicingStatus.activeSceneId === activeScene.id
  );

  const segmentNavState = (() => {
    if (timeline.length === 0) return null;
    const flat: {
      sceneId: string;
      sceneIndex: number;
      segmentIndex: number;
      shortCode: string;
      fullCode: string;
      name: string;
      startSec: number;
      row: SegmentRowModel;
    }[] = [];

    for (let entryIdx = 0; entryIdx < timeline.length; entryIdx++) {
      const entry = timeline[entryIdx];
      const sc = entry.scene;
      const sPad = String(sc.index).padStart(2, "0");
      const rows = buildSegmentRowsForEntry({
        entry,
        sceneIndex: entryIdx,
        asset: audioAssets[sc.id],
        draftVoiceMode,
        ttsSpeed,
        savedSegmentSpans: savedTimingState?.segmentSpansByScene?.[sc.id],
      });
      for (const row of rows) {
        const bPad = String(row.segmentIndex + 1).padStart(2, "0");
        const seg = sc.segments?.[row.segmentIndex];
        const cleanText = (row.text || "")
          .replace(/\[pausa?:[^\]]+\]/gi, " ")
          .replace(/\s+/g, " ")
          .trim();
        const snippet =
          cleanText.length > 42
            ? `${cleanText.slice(0, 39).trim()}…`
            : cleanText;
        const segName =
          seg?.customLabel?.trim() ||
          seg?.verseRef?.trim() ||
          seg?.visualPhase?.trim() ||
          snippet ||
          row.label ||
          sc.title;
        flat.push({
          sceneId: sc.id,
          sceneIndex: sc.index,
          segmentIndex: row.segmentIndex,
          shortCode: `S${sPad} · B${bPad}`,
          fullCode: `SAHNE ${sPad} · BÖLÜM ${bPad}`,
          name: segName,
          startSec: row.startSec,
          row,
        });
      }
    }

    if (flat.length === 0) return null;
    const activeIdx = resolveActiveSegmentFlatIndex(
      flat,
      currentTime,
      selectedSegmentAnchor,
      isPlaying
    );
    return {
      prev: activeIdx > 0 ? flat[activeIdx - 1] : null,
      current: flat[activeIdx],
      next: activeIdx < flat.length - 1 ? flat[activeIdx + 1] : null,
    };
  })();

  const isUsingEnvVoice = !voice || voice === ENV_VOICE_ID_TOKEN;
  const effectiveVoiceLabel = isUsingEnvVoice
    ? apiKeyStatus.serverVoiceId || "ELEVENLABS_VOICE_ID (.env)"
    : voice;
  const hasUsableVoice = isUsingEnvVoice
    ? !apiKeyStatus.checked || apiKeyStatus.voiceIdConfigured
    : voice.trim().length >= 8;
  const isVoiceAndModelReady = Boolean(ttsModel && hasUsableVoice);

  const normalizedSavedGlobalVoice = isUsingEnvVoice
    ? ENV_VOICE_ID_TOKEN
    : voice.trim();
  const normalizedDraftGlobalVoice = (() => {
    const trimmed = globalVoiceDraft.trim();
    if (!trimmed) return ENV_VOICE_ID_TOKEN;
    const lower = trimmed.toLowerCase();
    if (lower === "default" || lower === ENV_VOICE_ID_TOKEN) {
      return ENV_VOICE_ID_TOKEN;
    }
    if (
      apiKeyStatus.serverVoiceId &&
      trimmed === apiKeyStatus.serverVoiceId.trim()
    ) {
      return ENV_VOICE_ID_TOKEN;
    }
    return trimmed;
  })();
  const hasGlobalVoicePending =
    normalizedDraftGlobalVoice !== normalizedSavedGlobalVoice;

  const handleApplyGlobalVoice = () => {
    if (!hasGlobalVoicePending) return;
    setVoice(normalizedDraftGlobalVoice);
    if (normalizedDraftGlobalVoice === ENV_VOICE_ID_TOKEN) {
      setGlobalVoiceDraft("");
    } else {
      setGlobalVoiceDraft(normalizedDraftGlobalVoice);
    }
  };

  const getSceneModelVoiceMeta = (
    sceneId: string
  ): {
    modelUsed?: string;
    voiceUsed?: NarratorVoiceOption["id"];
    voicedAt?: number;
  } => {
    const asset = audioAssets[sceneId];
    const diag = sceneVoiceDiagnostics[sceneId];
    return {
      modelUsed: asset?.modelUsed || diag?.modelUsed,
      voiceUsed: asset?.voiceUsed || diag?.voiceUsed,
      voicedAt: asset?.voicedAt ?? diag?.updatedAt,
    };
  };

  const getSceneSourceMeta = (
    sceneId: string,
    hasVoice: boolean,
    fromCache?: boolean
  ): { label: string; badgeClass: string; detail?: string } => {
    if (draftVoiceMode) {
      return {
        label: "Taslak Ses",
        badgeClass: "text-emerald-400",
      };
    }
    const diag = sceneVoiceDiagnostics[sceneId];
    const mv = getSceneModelVoiceMeta(sceneId);
    const shortModel = mv.modelUsed ? formatShortModelName(mv.modelUsed) : "";
    const timeStr = formatTurkishClockTime(mv.voicedAt);
    const voiceLabel = mv.voiceUsed
      ? `${mv.voiceUsed}${timeStr ? ` - ${timeStr}` : ""}`
      : "";
    const mvText =
      shortModel && voiceLabel
        ? `${shortModel} · Ses: ${voiceLabel}`
        : shortModel
          ? shortModel
          : undefined;
    if (
      voicingStatus.isGenerating &&
      voicingStatus.activeSceneId === sceneId
    ) {
      return {
        label: "API İsteği…",
        badgeClass: "text-[#D99B26]",
      };
    }
    if (diag?.source === "error") {
      return {
        label:
          diag.errorCode === "QUOTA_EXCEEDED"
            ? "Kota Aşıldı (429)"
            : diag.errorCode === "AUTH_ERROR"
              ? "Anahtar Hatası"
              : "Hata",
        badgeClass: "text-red-400",
        detail: diag.errorMessage,
      };
    }
    if (diag?.source === "local-mp3") {
      const resolvedCode = String(
        mv.voiceUsed ||
          (!isUsingEnvVoice ? voice : apiKeyStatus.serverVoiceId) ||
          ""
      ).trim();
      const label = resolvedCode.endsWith("7b1NI")
        ? "ElevenLabs -Mehdi"
        : resolvedCode
          ? `ElevenLabs (${resolvedCode})`
          : "ElevenLabs Kaydı";
      return {
        label,
        badgeClass: "text-cyan-300",
        detail: `${diag.cachedSegments}/${diag.totalSegments} public/audio`,
      };
    }
    if (diag?.source === "api-fresh") {
      return {
        label: "API · Yeni Üretim",
        badgeClass: "text-amber-300",
        detail: `${mvText || shortModel || ""} · ${diag.apiSegments}/${diag.totalSegments} parça API`,
      };
    }
    if (diag?.source === "mixed") {
      return {
        label: `Kısmen API (${diag.apiSegments}/${diag.totalSegments})`,
        badgeClass: "text-sky-300",
        detail: `${mvText || shortModel || ""} · ${diag.cachedSegments} önbellek`,
      };
    }
    if (diag?.source === "cache-server") {
      return {
        label: "Sunucu Önbelleği",
        badgeClass: "text-emerald-400",
        detail: `${mvText || shortModel || ""} · ${diag.cachedSegments}/${diag.totalSegments} önbellek`,
      };
    }
    if (diag?.source === "cache-idb") {
      return {
        label: "Tarayıcı Belleği",
        badgeClass: "text-emerald-400",
        detail: mvText,
      };
    }
    if (hasVoice) {
      return fromCache
        ? { label: "Bellekten", badgeClass: "text-emerald-400", detail: mvText }
        : {
            label: "API · Yeni Üretim",
            badgeClass: "text-amber-300",
            detail: mvText,
          };
    }
    return {
      label: "Ses Yok",
      badgeClass: "text-[#64748B]",
    };
  };

  return (
    <div className="min-h-screen bg-[#0A0E16] text-[#F3F1EC] flex flex-col">
      {/* Top Control Bar */}
      <header className="border-b border-[#1E2534] bg-[#0A0E16]/95 sticky top-0 z-30 backdrop-blur-md">
        <div className="max-w-[1360px] mx-auto px-3 sm:px-6 h-[54px] sm:h-16 flex items-center justify-between gap-2 sm:gap-6">
          <a
            href="#video-sahnesi"
            className="font-display text-sm sm:text-xl font-semibold tracking-tight text-[#F3F1EC] whitespace-nowrap shrink-0 truncate max-w-[155px] sm:max-w-none"
          >
            Sekar Belgesel Stüdyosu
          </a>

          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-[#9CA3AF]">
            <a
              href="#video-sahnesi"
              className="hover:text-[#F3F1EC] transition-colors whitespace-nowrap shrink-0"
            >
              Belgesel Sahnesi (9:16)
            </a>
            <a
              href="#ses-takip-paneli"
              className="hover:text-[#F3F1EC] transition-colors whitespace-nowrap shrink-0"
            >
              Ses Takibi
            </a>
            <a
              href="#matematiksel-ozet"
              className="hover:text-[#F3F1EC] transition-colors whitespace-nowrap shrink-0"
            >
              Bölüm Özeti
            </a>
            <a
              href="#senaryo-editoru"
              className="hover:text-[#F3F1EC] transition-colors whitespace-nowrap shrink-0"
            >
              Sahne Senaryosu
            </a>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              role="switch"
              aria-checked={draftVoiceMode}
              onClick={() => setDraftVoiceMode(!draftVoiceMode)}
              disabled={isExportBusy}
              title="Açıkken ElevenLabs API yerine tarayıcının ücretsiz Türkçe ses motorunu kullanır"
              className={`inline-flex items-center gap-2 min-h-[40px] sm:min-h-[44px] px-2.5 sm:px-3.5 py-1.5 rounded-lg border text-[11px] sm:text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 ${
                draftVoiceMode
                  ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200"
                  : "border-[#2A3346] bg-[#131822] text-[#CBD5E1] hover:border-[#D99B26]/50"
              }`}
            >
              <span
                aria-hidden="true"
                className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                  draftVoiceMode ? "bg-emerald-500" : "bg-[#2A3346]"
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 transform rounded-full bg-[#0B0E14] transition-transform ${
                    draftVoiceMode ? "translate-x-3.5" : "translate-x-0.5"
                  }`}
                />
              </span>
              <span className="hidden xs:inline sm:inline">
                Taslak Ses (Ücretsiz)
              </span>
              <span className="xs:hidden sm:hidden">Taslak</span>
            </button>

            <button
              type="button"
              onClick={handlePrimaryVoiceAndPlay}
              disabled={
                voicingStatus.isGenerating ||
                isExportBusy ||
                (!draftVoiceMode && !allVoiced && !isVoiceAndModelReady)
              }
              title={
                !draftVoiceMode && !allVoiced && !isVoiceAndModelReady
                  ? "Seslendirme öncesinde model ve ses seçin"
                  : undefined
              }
              className="inline-flex items-center gap-1.5 sm:gap-2 min-h-[40px] sm:min-h-[44px] px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg text-xs sm:text-sm font-semibold bg-[#D99B26] text-[#0B0E14] hover:bg-[#E5A935] active:scale-[0.98] disabled:opacity-60 transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              {voicingStatus.isGenerating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span className="tabular-nums">
                    Ses ({voicingStatus.completed}/{voicingStatus.total})
                  </span>
                </>
              ) : isPlaying ? (
                <>
                  <Pause className="w-4 h-4" />
                  <span>Duraklat</span>
                </>
              ) : draftVoiceMode ? (
                <>
                  <Volume2 className="w-4 h-4" />
                  <span>Seslendir ve Oynat</span>
                </>
              ) : allVoiced ? (
                <>
                  <Play className="w-4 h-4" />
                  <span>Videoyu Oynat</span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4" />
                  <span>Seslendir ve Oynat</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-3 sm:px-6 pt-4 pb-24 sm:py-8 md:pb-12 space-y-8 sm:space-y-14">
        {/* Episode Stage */}
        <section id="video-sahnesi" className="space-y-4 sm:space-y-6">
          <div className="flex flex-col gap-4 sm:gap-5 border-b border-[#1E2534] pb-4 sm:pb-6">
            <div className="space-y-1.5 sm:space-y-2 w-full">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#D99B26] tabular-nums">
                <span>
                  BÖLÜM 01 · 9:16 DİKEY · SAHNE 01–
                  {String(scenes.length).padStart(2, "0")}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formatTimecode(totalDuration)} SÜRE</span>
                <span aria-hidden="true">·</span>
                <span>SEKAR: {SEKAR_18_DIGITS}</span>
              </div>
              <h1 className="font-display text-2xl sm:text-4xl font-semibold text-[#F3F1EC] tracking-tight text-balance">
                Allah Bu Örnekle Ne Demek İstedi?
              </h1>
            </div>

            {/* Export Actions */}
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 sm:gap-2.5 w-full">
              {isExportBusy ? (
                <button
                  type="button"
                  onClick={cancelWebmExport}
                  className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-3 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium border border-[#334155] bg-[#131822] text-[#F3F1EC] hover:bg-[#1C2433] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Loader2 className="w-4 h-4 animate-spin text-[#D99B26]" />
                  <span className="tabular-nums">
                    {isConvertingMp4
                      ? mp4ConvertStage === "audio"
                        ? "Ana ses hazırlanıyor… · İptal"
                        : mp4ConvertStage === "upload"
                          ? `MP4 için yükleniyor (%${exportProgress}) · İptal`
                          : mp4ConvertStage === "transcode"
                            ? `MP4'e dönüştürülüyor (%${exportProgress}) · İptal`
                            : mp4ConvertStage === "download"
                              ? `MP4 indiriliyor (%${exportProgress}) · İptal`
                                : "MP4'e dönüştürülüyor (YouTube/X)… · İptal"
                      : isExportingSilent
                        ? `Sessiz Kaydediliyor (%${exportProgress}) · İptal`
                        : `Kaydediliyor (%${exportProgress}) · İptal`}
                  </span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => exportVideoWebm()}
                    disabled={
                      draftVoiceMode || !allVoiced || voicingStatus.isGenerating
                    }
                    title={
                      draftVoiceMode
                        ? "Sesli video indirmek için Taslak Ses anahtarını kapatıp ElevenLabs sesini üretin"
                        : allVoiced
                          ? "YouTube ve X (Twitter) uyumlu H.264 + AAC .mp4 formatında 9:16 dikey video indir"
                          : "Sesli video çıktısı almak için önce tüm sahneleri seslendirin"
                    }
                    className="inline-flex items-center justify-center gap-1.5 sm:gap-2 min-h-[44px] px-3 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium border border-[#2A3346] bg-[#131822] text-[#F3F1EC] hover:border-[#D99B26]/60 disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Download className="w-4 h-4 text-[#D99B26] shrink-0" />
                    <span className="truncate">İndir ({aspectRatio} · MP4)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => exportVideoWebm({ silent: true })}
                    disabled={voicingStatus.isGenerating}
                    title="ElevenLabs seslendirme çağrısı yapmadan mevcut sahne zamanlamaları ve görsel animasyonlarla sessiz MP4 video indir"
                    className="inline-flex items-center justify-center gap-1.5 sm:gap-2 min-h-[44px] px-3 sm:px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium border border-[#2A3346] bg-[#131822] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/60 disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <VolumeX className="w-4 h-4 text-[#D99B26] shrink-0" />
                    <span className="truncate">Seslendirmeden İndir (MP4)</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  const srt = buildProjectSrt(timeline, audioAssets, ttsSpeed);
                  downloadTextFile(
                    "allah-bu-ornekle-ne-demek-istedi-youtube-x-altyazi.srt",
                    srt,
                    "text/plain;charset=utf-8"
                  );
                }}
                title="Tüm video için YouTube ve Twitter/X uyumlu altyazı dosyasını (.srt) indir"
                className="inline-flex items-center justify-center gap-1.5 sm:gap-2 min-h-[44px] px-3 sm:px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium border border-[#2A3346] bg-[#131822] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#34D399]/60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Subtitles className="w-4 h-4 text-[#34D399] shrink-0" />
                <span className="truncate">Altyazı (.srt)</span>
              </button>

              <button
                type="button"
                onClick={() => void exportAllAudioZip()}
                disabled={
                  draftVoiceMode ||
                  voicingStatus.isGenerating ||
                  isExportBusy ||
                  isExportingAudioZip
                }
                title="Üretilen tüm sesleri sahne ve bölüm adlarıyla (Sahne 01 - Bölüm 01 - ilk 35-40 karakter.mp3) ZIP olarak indir"
                className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium border border-dashed border-[#475569] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#D99B26]/70 disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {isExportingAudioZip ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26] shrink-0" />
                ) : (
                  <Archive className="w-3.5 h-3.5 text-[#D99B26] shrink-0" />
                )}
                <span className="truncate tabular-nums">
                  {isExportingAudioZip && audioZipProgress
                    ? `ZIP (${audioZipProgress.done}/${audioZipProgress.total})`
                    : "Tüm Sesleri ZIP İndir"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void uploadAudioToGithub()}
                disabled={
                  voicingStatus.isGenerating ||
                  isExportBusy ||
                  isExportingAudioZip ||
                  isUploadingToGithub
                }
                title="Yalnızca uygulama yüklendikten sonra değişiklik yapılan dosya ve klasörleri (kodlar, public/photos, public/videos, public/documents, public/project-state.json ve değişen sesler) GITHUB_TOKEN ile mehmet315/SEKAR deposuna gönder"
                className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium border border-dashed border-[#475569] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-emerald-400/70 disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {isUploadingToGithub ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
                ) : (
                  <UploadCloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                )}
                <span className="truncate tabular-nums">
                  {isUploadingToGithub && githubUploadProgress
                    ? githubUploadProgress.phase === "encoding"
                      ? `MP3 (${githubUploadProgress.done}/${githubUploadProgress.total})`
                      : githubUploadProgress.phase === "committing"
                        ? "Gönderiliyor..."
                        : `GitHub (${githubUploadProgress.done}/${githubUploadProgress.total})`
                    : "GitHub'a gönder"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => openGithubSyncModal()}
                disabled={isExportBusy}
                title="GitHub'a senkronize edilen dosya ve klasörlerin listesini aç"
                className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium border border-[#334155] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#38BDF8]/65 disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <FolderGit2 className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span className="truncate tabular-nums">
                  {lastGithubSyncReport
                    ? `Senkronize Edilenler (${lastGithubSyncReport.totalCommittedFiles})`
                    : "Senkronize Edilen Dosyalar"}
                </span>
              </button>
            </div>
          </div>

          {githubUploadNotification && (
            <div
              role="status"
              aria-live="polite"
              className={`rounded-xl border px-3.5 sm:px-4 py-3 text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                githubUploadNotification.type === "success"
                  ? "border-emerald-500/45 bg-emerald-950/35 text-emerald-100"
                  : "border-red-500/40 bg-red-950/35 text-red-200"
              }`}
            >
              <div className="flex items-start sm:items-center gap-2.5">
                {githubUploadNotification.type === "success" ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5 sm:mt-0" />
                )}
                <div className="space-y-0.5">
                  <p className="leading-relaxed">{githubUploadNotification.message}</p>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-emerald-300/90 font-mono">
                    {githubUploadNotification.commitSha && (
                      <span>
                        Commit: {githubUploadNotification.commitSha.slice(0, 7)}
                      </span>
                    )}
                    {githubUploadNotification.commitUrl &&
                      githubUploadNotification.commitUrl.startsWith(
                        "https://github.com/mehmet315/SEKAR/commit/"
                      ) && (
                        <>
                          <span>·</span>
                          <a
                            href={githubUploadNotification.commitUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline hover:text-emerald-200"
                          >
                            GitHub'da Görüntüle
                          </a>
                        </>
                      )}
                    {githubUploadNotification.type === "success" && (
                      <button
                        type="button"
                        onClick={() => openGithubSyncModal("synced")}
                        className="font-sans underline text-sky-300 hover:text-sky-200 cursor-pointer"
                      >
                        Dosya ve Klasörleri Gör
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={dismissGithubUploadNotification}
                aria-label="Bildirimi kapat"
                className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs font-medium shrink-0 cursor-pointer self-end sm:self-auto"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {voicingStatus.error && (
            <div
              role="alert"
              className="rounded-xl border border-red-500/40 bg-red-950/35 px-3.5 sm:px-4 py-3 text-xs sm:text-sm text-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <span className="leading-relaxed">{voicingStatus.error}</span>
              <button
                type="button"
                onClick={() => void voiceAllScenes(false, undefined, false)}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-red-500/20 hover:bg-red-500/35 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
              >
                Tekrar Dene
              </button>
            </div>
          )}

          {/* Two-Zone Stage + Control Deck */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
            {/* Left Stage: Video Ön İzleme Penceresi + SAHNE PANELİ */}
            <div className="lg:col-span-6 space-y-4 sm:space-y-5">
              <section
                id="video-on-izleme"
                className="rounded-2xl border border-[#1E2534] bg-[#131822] p-4 sm:p-5 space-y-3 scroll-mt-16"
              >
                <div className="flex items-center justify-between gap-2 text-xs font-mono text-[#94A3B8]">
                  <h2 className="text-sm font-sans font-semibold text-[#F3F1EC]">
                    Video Ön İzleme
                  </h2>
                  <span className="truncate tabular-nums">{aspectRatio}</span>
                </div>

                <div
                  className={`relative aspect-[9/16] w-full max-w-[380px] sm:max-w-[420px] mx-auto rounded-2xl overflow-hidden shadow-2xl transition-colors ${
                    highContrastPreview ? "bg-black" : "bg-[#06080D]"
                  }`}
                >
                  <canvas
                    ref={canvasRef}
                    width={canvasWidth}
                    height={canvasHeight}
                    onClick={isExportBusy ? undefined : togglePlay}
                    aria-disabled={isExportBusy}
                    className={`w-full h-full block font-[Verdana] transition-[filter] duration-200 ${
                      isExportBusy ? "cursor-not-allowed" : "cursor-pointer"
                    } ${
                      highContrastPreview
                        ? "[filter:brightness(1.28)_contrast(1.16)_saturate(1.18)]"
                        : ""
                    }`}
                  />
                </div>
              </section>

              {/* SAHNE PANELİ (Directly below Video Ön İzleme penceresi) */}
              <section
                id="sahne-paneli"
                className="rounded-2xl border border-[#1E2534] bg-[#131822] p-4 sm:p-5 space-y-3 scroll-mt-16"
              >
                <div className="flex items-center justify-between text-xs font-mono text-[#94A3B8]">
                  <span className="text-sm font-sans font-semibold text-[#F3F1EC]">
                    SAHNE PANELİ
                  </span>
                  <span className="tabular-nums">
                    {scenes.length} SAHNE · {apiKeyStatus.cacheFileCount} önbellek
                  </span>
                </div>

                {editPanelReminderNotice && (
                  <div
                    role="status"
                    className="rounded-xl border border-amber-500/45 bg-amber-950/30 p-3 text-xs text-amber-100 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                        <p className="leading-relaxed">{editPanelReminderNotice}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditPanelReminderNotice(null)}
                        aria-label="Hatırlatmayı kapat"
                        className="p-1 rounded hover:bg-amber-500/20 text-amber-200 cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          document
                            .getElementById("ses-takip-paneli")
                            ?.scrollIntoView({ behavior: "smooth", block: "start" });
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-400/50 bg-[#0B0E14] text-[11px] font-medium text-[#FDE68A] hover:border-amber-300 transition-colors cursor-pointer"
                      >
                        <span>Panele Git</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-[#1E2534] max-h-[460px] lg:max-h-[520px] overflow-y-auto pr-0.5">
                  {timeline.map((item) => {
                    const isActive =
                      currentSceneEntry?.scene.id === item.scene.id;
                    const isCurrentlyVoicing =
                      voicingStatus.isGenerating &&
                      voicingStatus.activeSceneId === item.scene.id;
                    const isExportingThisScene =
                      isExportBusy &&
                      activeExportTarget?.kind === "scene" &&
                      activeExportTarget.sceneId === item.scene.id;
                    const meta = getSceneSourceMeta(
                      item.scene.id,
                      item.hasVoice,
                      item.fromCache
                    );

                    const hasServerSceneVideo = serverVideoFiles.some((fname) => {
                      const slot = parseVideoSlotFromFilename(fname);
                      return (
                        slot !== null &&
                        slot.kind === "scene" &&
                        slot.sceneIndex === item.scene.index
                      );
                    });
                    const hasServerSceneAudio = serverAudioFiles.some((fname) => {
                      const slot = parseAudioSlotFromFilename(fname);
                      return slot !== null && slot.sceneIndex === item.scene.index;
                    });

                    return (
                      <div
                        key={item.scene.id}
                        className={`w-full min-h-[60px] py-2.5 px-2.5 rounded-lg transition-colors flex items-center justify-between gap-2 ${
                          isActive
                            ? "bg-[#D99B26]/12 text-[#F3F1EC]"
                            : "hover:bg-[#19202E] text-[#CBD5E1]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => jumpToScene(item.scene.id, true)}
                          disabled={isExportBusy}
                          className="flex-1 min-w-0 text-left space-y-0.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          <div className="flex items-center gap-2 text-xs font-mono text-[#94A3B8] tabular-nums">
                            <span
                              className={
                                isActive ? "text-[#D99B26]" : "text-[#94A3B8]"
                              }
                            >
                              {String(item.scene.index).padStart(2, "0")}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {formatTimecode(item.startSec)} –{" "}
                              {formatTimecode(item.endSec)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className={meta.badgeClass}>
                              {meta.label}
                            </span>
                          </div>
                          <div className="text-sm font-medium truncate">
                            {item.scene.title}
                          </div>
                          <div className="text-[11px] font-mono text-[#64748B] truncate">
                            {item.scene.partLabel}
                          </div>
                          {(() => {
                            const mv = getSceneModelVoiceMeta(item.scene.id);
                            const timeStr = formatTurkishClockTime(mv.voicedAt);
                            return (
                              <div className="text-[11px] font-mono leading-snug space-y-0.5 text-[#94A3B8]">
                                {draftVoiceMode ? (
                                  <>
                                    <div className="truncate text-emerald-400/90">
                                      Tarayıcı TTS
                                    </div>
                                    <div className="truncate text-emerald-400/80">
                                      Ses: Sistem Türkçe
                                    </div>
                                  </>
                                ) : mv.modelUsed || mv.voiceUsed ? (
                                  <>
                                    <div className="truncate text-[#CBD5E1]">
                                      {formatShortModelName(mv.modelUsed)}
                                    </div>
                                    <div className="truncate">
                                      Ses:{" "}
                                      <span className="text-[#FDE68A]">
                                        {mv.voiceUsed || "—"}
                                      </span>
                                      {timeStr ? (
                                        <span className="text-[#94A3B8]">
                                          {" "}
                                          - {timeStr}
                                        </span>
                                      ) : null}
                                    </div>
                                  </>
                                ) : (
                                  <>
                                    <div className="truncate text-[#64748B]">
                                      Model: —
                                    </div>
                                    <div className="truncate text-[#64748B]">
                                      Ses: —
                                    </div>
                                  </>
                                )}
                              </div>
                            );
                          })()}
                        </button>

                        <div className="flex flex-col items-end gap-1.5 shrink-0 max-w-[235px]">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {isExportingThisScene ? (
                              <button
                                type="button"
                                onClick={cancelWebmExport}
                                className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-[#D99B26]/70 bg-[#D99B26]/15 text-[#FDE68A] hover:bg-[#D99B26]/25 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                              >
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                                <span>%{exportProgress} · İptal</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  exportVideoWebm({ sceneId: item.scene.id })
                                }
                                disabled={
                                  voicingStatus.isGenerating ||
                                  isExportBusy ||
                                  draftVoiceMode ||
                                  !item.hasVoice
                                }
                                title={
                                  draftVoiceMode
                                    ? "Sahne videosu oluşturmak için Taslak Ses modunu kapatın"
                                    : !item.hasVoice
                                      ? "Video oluşturmak için önce bu sahneyi seslendirin"
                                      : "Yalnızca bu sahneyi 9:16 MP4 video olarak oluştur"
                                }
                                className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1.5 rounded-lg text-[11px] font-medium border border-[#2A3346] bg-[#0B0E14] hover:border-[#D99B26]/60 text-[#CBD5E1] hover:text-[#F3F1EC] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <Film className="w-3.5 h-3.5 text-[#D99B26]" />
                                <span>Video Yap</span>
                                {hasServerSceneVideo && (
                                  <Check
                                    className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                                    strokeWidth={2.75}
                                    aria-label="Sunucuda video mevcut"
                                  />
                                )}
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                setEditPanelReminderNotice(null);
                                const existing = inspectSceneExistingElevenLabs(
                                  item.scene,
                                  item.hasVoice
                                );
                                if (existing.hasExisting) {
                                  setPendingOverwriteScene({
                                    sceneId: item.scene.id,
                                    sceneIndex: item.scene.index,
                                    sceneTitle: item.scene.title,
                                    existingCount: existing.existingCount,
                                    totalSegments: existing.totalSegments,
                                  });
                                  return;
                                }
                                setShowSceneTimingReminder(true);
                                void revoiceSingleScene(item.scene.id, {
                                  bypassCache: true,
                                  forceElevenLabs: true,
                                });
                              }}
                              disabled={
                                voicingStatus.isGenerating ||
                                isExportBusy ||
                                !isVoiceAndModelReady
                              }
                              title={
                                !isVoiceAndModelReady
                                  ? "Seslendirme öncesinde model ve ses seçin"
                                  : "Bu sahnenin tüm bölümlerini sunucudaki mevcut kayıtların üzerine yazarak ElevenLabs ile yeniden seslendir"
                              }
                              className="inline-flex items-center gap-1 min-h-[38px] px-2.5 py-1.5 rounded-lg text-[11px] font-medium border border-[#2A3346] bg-[#0B0E14] hover:border-[#D99B26]/60 text-[#F3F1EC] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                            >
                              {isCurrentlyVoicing ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                              ) : (
                                <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                              )}
                              <span>
                                {isCurrentlyVoicing
                                  ? "Üretiliyor"
                                  : "Sahneyi ElevenLabs ile seslendir"}
                              </span>
                              {!isCurrentlyVoicing && hasServerSceneAudio && (
                                <Check
                                  className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                                  strokeWidth={2.75}
                                  aria-label="Sunucuda ses mevcut"
                                />
                              )}
                            </button>
                          </div>
                          {showSceneTimingReminder && (
                            <span className="text-[10px] leading-tight text-amber-300/90 text-right">
                              Zamanlamaları yeniden ayarlamayı unutmayın.
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>

            {/* Right Deck: Player (Unified Frame), Hedef Klasör & TTS Modeli */}
            <div className="lg:col-span-6 space-y-4 sm:space-y-5">
              <section
                id="oynatici"
                className="rounded-2xl border border-[#1E2534] bg-[#131822] p-4 sm:p-5 space-y-3.5 scroll-mt-16"
              >
                <div className="flex items-center justify-between gap-2 text-xs font-mono text-[#94A3B8]">
                  <h2 className="text-sm font-sans font-semibold text-[#F3F1EC]">
                    Player
                  </h2>
                  <span className="truncate tabular-nums">
                    {formatTimecode(currentTime)} / {formatTimecode(totalDuration)}
                  </span>
                </div>

                {/* Scrubber & Mobile-Friendly Touch Transport */}
                <div className="rounded-xl border border-[#1E2534] bg-[#0B0E14]/70 p-3 sm:p-4 space-y-2.5 sm:space-y-3">
                  <div className="flex items-center gap-2.5 sm:gap-3 min-h-[44px]">
                    <span className="text-xs font-mono text-[#CBD5E1] tabular-nums w-10 sm:w-11 shrink-0">
                      {formatTimecode(currentTime)}
                    </span>
                    <input
                      type="range"
                      aria-label="Video zaman çizelgesi"
                      min={0}
                      max={Math.max(0.1, totalDuration || 1)}
                      step={0.1}
                      value={Math.min(
                        currentTime,
                        Math.max(0.1, totalDuration || 1)
                      )}
                      onPointerDown={() => beginScrub()}
                      onTouchStart={() => beginScrub()}
                      onChange={(e) => seekTo(Number(e.target.value))}
                      onPointerUp={(e) =>
                        endScrub(Number((e.target as HTMLInputElement).value))
                      }
                      onPointerCancel={() => endScrub()}
                      onTouchEnd={(e) =>
                        endScrub(Number((e.target as HTMLInputElement).value))
                      }
                      onBlur={() => endScrub()}
                      disabled={isExportBusy}
                      className={`flex-1 accent-[#D99B26] h-3 bg-[#222938] rounded-lg touch-none ${
                        isExportBusy
                          ? "opacity-50 cursor-not-allowed"
                          : "cursor-pointer"
                      }`}
                    />
                    <span className="text-xs font-mono text-[#94A3B8] tabular-nums w-10 sm:w-11 text-right shrink-0">
                      {formatTimecode(totalDuration)}
                    </span>
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-1.5 sm:gap-2">
                      <button
                        type="button"
                        aria-label="Önceki bölüm"
                        onClick={() => goToAdjacentSegment(-1)}
                        disabled={isExportBusy}
                        className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg text-[#9CA3AF] hover:text-[#F3F1EC] hover:bg-[#1E2534] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                      >
                        <ChevronLeft className="w-5 h-5" />
                      </button>

                      <button
                        type="button"
                        onClick={togglePlay}
                        disabled={isExportBusy}
                        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium bg-[#1E2534] hover:bg-[#283145] active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed text-[#F3F1EC] transition-all cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {isPlaying ? (
                          <Pause className="w-4 h-4 text-[#D99B26]" />
                        ) : (
                          <Play className="w-4 h-4 text-[#D99B26]" />
                        )}
                        <span>{isPlaying ? "Duraklat" : "Oynat"}</span>
                      </button>

                      <button
                        type="button"
                        aria-label="Sonraki bölüm"
                        onClick={() => goToAdjacentSegment(1)}
                        disabled={isExportBusy}
                        className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg text-[#9CA3AF] hover:text-[#F3F1EC] hover:bg-[#1E2534] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                      >
                        <ChevronRight className="w-5 h-5" />
                      </button>

                      <button
                        type="button"
                        aria-label="Başa sar"
                        onClick={() => seekTo(0)}
                        disabled={isExportBusy}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-2.5 sm:px-3 py-2 rounded-lg text-xs sm:text-sm text-[#9CA3AF] hover:text-[#F3F1EC] hover:bg-[#1E2534] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="w-4 h-4" />
                        <span className="hidden sm:inline">Başa Sar</span>
                      </button>
                    </div>

                    {/* Speed (1x/2x), Kontrast & Bölüm No on Single Row */}
                    <div className="flex flex-nowrap items-center gap-1.5 sm:gap-2 overflow-x-auto">
                      <div
                        role="group"
                        aria-label="Oynatma hızı"
                        className="inline-flex items-center p-1 rounded-lg border border-[#2A3346] bg-[#131822] shrink-0"
                      >
                        {PLAYBACK_SPEEDS.map((spd) => (
                          <button
                            key={spd}
                            type="button"
                            onClick={() => setPlaybackSpeed(spd)}
                            disabled={isExportBusy}
                            className={`inline-flex items-center justify-center min-h-[36px] px-2.5 rounded-md text-xs font-mono font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 tabular-nums ${
                              playbackSpeed === spd
                                ? "bg-[#D99B26] text-[#0B0E14]"
                                : "text-[#9CA3AF] hover:text-[#F3F1EC]"
                            }`}
                          >
                            {spd}x
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={highContrastPreview}
                        onClick={() => setHighContrastPreview((v) => !v)}
                        title="Sahne önizleme ekranı için kontrast filtresini aç/kapat"
                        className={`inline-flex items-center gap-1.5 min-h-[44px] px-2.5 py-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                          highContrastPreview
                            ? "border-[#38BDF8]/70 bg-[#38BDF8]/15 text-[#E0F2FE]"
                            : "border-[#2A3346] bg-[#131822] text-[#9CA3AF] hover:text-[#F3F1EC]"
                        }`}
                      >
                        <Contrast
                          className={`w-4 h-4 shrink-0 ${
                            highContrastPreview ? "text-[#38BDF8]" : ""
                          }`}
                        />
                        <span>Kontrast</span>
                        <span
                          aria-hidden="true"
                          className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                            highContrastPreview ? "bg-[#38BDF8]" : "bg-[#2A3346]"
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-[#0B0E14] transition-transform ${
                              highContrastPreview
                                ? "translate-x-3.5"
                                : "translate-x-0.5"
                            }`}
                          />
                        </span>
                      </button>

                      <label
                        htmlFor="episode-number-input"
                        title="Alt sağdaki Nun logosunun içine yazılacak bölüm numarası"
                        className="inline-flex items-center gap-1.5 min-h-[44px] px-2.5 py-1.5 rounded-lg border border-[#2A3346] bg-[#131822] text-xs font-medium text-[#CBD5E1] shrink-0"
                      >
                        <span className="whitespace-nowrap text-[#94A3B8]">
                          Bölüm No
                        </span>
                        <input
                          id="episode-number-input"
                          type="text"
                          inputMode="numeric"
                          maxLength={12}
                          value={episodeNumber}
                          onChange={(e) => setEpisodeNumber(e.target.value)}
                          disabled={isExportBusy}
                          placeholder="1"
                          className="w-12 rounded-md border border-[#334155] bg-[#0B0E14] px-1.5 py-1 text-center font-mono text-xs font-semibold text-[#F3F1EC] focus:border-[#D99B26] focus:outline-none disabled:opacity-50"
                        />
                      </label>
                    </div>
                  </div>
                </div>

                {segmentNavState && (
                  <>
                    <div className="rounded-xl border border-[#1E2534] bg-[#0B0E14]/70 p-2 sm:p-2.5 grid grid-cols-3 items-stretch gap-2">
                      <button
                        type="button"
                        disabled={isExportBusy || !segmentNavState.prev}
                        onClick={() =>
                          segmentNavState.prev &&
                          jumpToSegment(
                            segmentNavState.prev.sceneId,
                            segmentNavState.prev.segmentIndex,
                            isPlaying
                          )
                        }
                        title={
                          segmentNavState.prev
                            ? `Önceki bölüm: ${segmentNavState.prev.fullCode} · ${segmentNavState.prev.name}`
                            : "İlk bölüm"
                        }
                        className="rounded-lg border border-[#1E2534] bg-[#0B0E14] hover:border-[#D99B26]/55 hover:bg-[#171E2C] disabled:opacity-35 disabled:cursor-not-allowed px-2.5 py-2 flex items-center gap-1.5 text-left transition-colors cursor-pointer min-w-0"
                      >
                        <ChevronLeft className="w-4 h-4 text-[#94A3B8] shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[10px] font-mono text-[#94A3B8] truncate tabular-nums">
                            {segmentNavState.prev
                              ? segmentNavState.prev.shortCode
                              : "Başlangıç"}
                          </div>
                          <div className="text-[11px] font-medium text-[#CBD5E1] truncate">
                            {segmentNavState.prev
                              ? segmentNavState.prev.name
                              : "—"}
                          </div>
                        </div>
                      </button>

                      <div className="rounded-lg border border-[#D99B26]/45 bg-[#0B0E14] px-2.5 py-2 flex flex-col items-center justify-center text-center min-w-0">
                        <span className="text-[11px] font-mono font-semibold text-[#D99B26] truncate max-w-full tabular-nums">
                          {segmentNavState.current.fullCode}
                        </span>
                        <span className="text-xs font-medium text-[#F3F1EC] truncate max-w-full">
                          {segmentNavState.current.name}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={isExportBusy || !segmentNavState.next}
                        onClick={() =>
                          segmentNavState.next &&
                          jumpToSegment(
                            segmentNavState.next.sceneId,
                            segmentNavState.next.segmentIndex,
                            isPlaying
                          )
                        }
                        title={
                          segmentNavState.next
                            ? `Sonraki bölüm: ${segmentNavState.next.fullCode} · ${segmentNavState.next.name}`
                            : "Son bölüm"
                        }
                        className="rounded-lg border border-[#1E2534] bg-[#0B0E14] hover:border-[#D99B26]/55 hover:bg-[#171E2C] disabled:opacity-35 disabled:cursor-not-allowed px-2.5 py-2 flex items-center justify-end gap-1.5 text-right transition-colors cursor-pointer min-w-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[10px] font-mono text-[#94A3B8] truncate tabular-nums">
                            {segmentNavState.next
                              ? segmentNavState.next.shortCode
                              : "Bitiş"}
                          </div>
                          <div className="text-[11px] font-medium text-[#CBD5E1] truncate">
                            {segmentNavState.next
                              ? segmentNavState.next.name
                              : "—"}
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
                      </button>
                    </div>

                    {playerEditTimingWarning && (
                      <div
                        role="status"
                        className="rounded-xl border border-amber-500/45 bg-amber-950/35 px-3 py-2 text-xs text-amber-100 flex items-start justify-between gap-2"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                          <p className="leading-snug">
                            Bu bölümde düzenleme yapıldı. Bütün sahne
                            zamanlamalarını yeniden düzenlemeyi unutmayın.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPlayerEditTimingWarning(false)}
                          aria-label="Zamanlama uyarısını kapat"
                          className="p-0.5 rounded hover:bg-amber-500/20 text-amber-200 cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    <SegmentControlCard
                      row={segmentNavState.current.row}
                      compact
                      audioAssets={audioAssets}
                      sceneVoiceDiagnostics={sceneVoiceDiagnostics}
                      serverAudioFiles={serverAudioFiles}
                      serverAudioVoiceByFile={serverAudioVoiceByFile}
                      serverVideoFiles={serverVideoFiles}
                      serverVoiceId={apiKeyStatus.serverVoiceId}
                      globalVoice={voice}
                      voicingStatus={voicingStatus}
                      draftVoiceMode={draftVoiceMode}
                      isExportingWebm={isExportBusy}
                      exportProgress={exportProgress}
                      activeExportTarget={activeExportTarget}
                      isVoiceAndModelReady={isVoiceAndModelReady}
                      ttsSpeed={ttsSpeed}
                      playingPreviewId={playingPreviewId}
                      toggleAudioPreview={toggleAudioPreview}
                      updateSceneNarration={updateSceneNarration}
                      updateSegmentNarration={updateSegmentNarration}
                      insertSegmentAfter={insertSegmentAfter}
                      deleteSegment={deleteSegment}
                      undoDeleteSegment={undoDeleteSegment}
                      deletedSegmentsCount={deletedSegmentsCount}
                      updateSegmentSpeed={updateSegmentSpeed}
                      revoiceSingleSegment={revoiceSingleSegment}
                      refreshMediaInventoryForSegment={
                        refreshMediaInventoryForSegment
                      }
                      applyBrowserWorkspaceToServer={
                        applyBrowserWorkspaceToServer
                      }
                      exportVideoWebm={exportVideoWebm}
                      cancelWebmExport={cancelWebmExport}
                      onOpenVideoModal={setPlayerVideoModalState}
                      onBeforeEditStart={() => {
                        if (isPlaying) {
                          togglePlay();
                        }
                      }}
                      onSegmentEdited={() => {
                        setPlayerEditTimingWarning(true);
                      }}
                      onSegmentInserted={(sceneId, insertedIdx) => {
                        jumpToSegment(sceneId, insertedIdx, false);
                      }}
                      onSegmentDeleted={(sceneId, deletedIdx, remainingCount) => {
                        setTimeout(() => {
                          jumpToSegment(
                            sceneId,
                            Math.max(0, Math.min(deletedIdx, remainingCount - 1)),
                            false
                          );
                        }, 0);
                      }}
                    />
                  </>
                )}
              </section>

              {/* Target-Folder File Upload Only */}
              <div className="rounded-2xl border border-[#1E2534] bg-[#131822] p-3.5 sm:p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                    <label
                      htmlFor="target-upload-folder"
                      className="text-xs font-medium text-[#CBD5E1] shrink-0"
                    >
                      Hedef Klasör:
                    </label>
                    <select
                      id="target-upload-folder"
                      value={targetUploadFolder}
                      disabled={isExportBusy || isUploadingMedia}
                      onChange={(e) => setTargetUploadFolder(e.target.value)}
                      className="min-h-[36px] rounded-lg border border-[#2A3346] bg-[#0B0E14] px-2.5 py-1 text-xs font-mono text-[#F3F1EC] focus:outline-none focus:border-[#D99B26] cursor-pointer disabled:opacity-50"
                    >
                      <option value="public/photos">public/photos</option>
                      <option value="public/videos">public/videos</option>
                      <option value="public/documents">public/documents</option>
                      <option value="public/audio">public/audio</option>
                      <option value="src/assets/images">src/assets/images</option>
                      <option value="custom">Diğer klasör…</option>
                    </select>

                    {targetUploadFolder === "custom" && (
                      <input
                        type="text"
                        value={customUploadFolder}
                        disabled={isExportBusy || isUploadingMedia}
                        onChange={(e) => setCustomUploadFolder(e.target.value)}
                        placeholder="Örn: public/photos/ek"
                        aria-label="Özel hedef klasör yolu"
                        className="min-h-[36px] flex-1 min-w-[160px] rounded-lg border border-[#2A3346] bg-[#0B0E14] px-2.5 py-1 text-xs font-mono text-[#F3F1EC] placeholder:text-[#64748B] focus:outline-none focus:border-[#D99B26]"
                      />
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      ref={mediaRepoInputRef}
                      type="file"
                      multiple
                      accept="image/*,video/*,audio/*,.pdf,.txt,.md,.csv,.json,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.rtf"
                      aria-label="Seçilen klasöre dosya yükle"
                      className="sr-only"
                      disabled={isExportBusy || isUploadingMedia}
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          const resolvedFolder =
                            targetUploadFolder === "custom"
                              ? customUploadFolder.trim() || "public/photos"
                              : targetUploadFolder;
                          void uploadMediaFiles(e.target.files, {
                            folder: resolvedFolder,
                          });
                        }
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => mediaRepoInputRef.current?.click()}
                      disabled={isExportBusy || isUploadingMedia}
                      title="Seçilen klasöre dosya yükle"
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#0B0E14] text-xs font-medium text-[#F3F1EC] hover:border-[#D99B26]/70 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {isUploadingMedia ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26] shrink-0" />
                      ) : (
                        <Upload className="w-3.5 h-3.5 text-[#D99B26] shrink-0" />
                      )}
                      <span>Dosya Yükle</span>
                    </button>
                  </div>
                </div>

                {mediaLibraryNotice && (
                  <p className="text-[11px] text-emerald-300 font-medium">
                    {mediaLibraryNotice}
                  </p>
                )}

                {customBackgroundError && (
                  <p
                    role="alert"
                    className="text-xs text-red-300 rounded-lg border border-red-500/35 bg-red-950/30 px-3 py-2"
                  >
                    {customBackgroundError}
                  </p>
                )}
              </div>

              <aside
                id="ses-ve-sahneler"
                className="rounded-2xl border border-[#1E2534] bg-[#131822] p-4 sm:p-5 space-y-4 sm:space-y-5 scroll-mt-16"
              >
              <div className="space-y-2.5 border-b border-[#1E2534] pb-4 sm:pb-5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={draftVoiceMode ? undefined : "tts-model"}
                    className="text-sm font-semibold text-[#F3F1EC]"
                  >
                    {draftVoiceMode ? "Taslak Ses (Tarayıcı)" : "TTS Modeli"}
                  </label>

                  {draftVoiceMode ? (
                    <span className="text-xs font-mono text-emerald-400">
                      API İsteği Kapalı
                    </span>
                  ) : voicingStatus.isGenerating ? (
                    <button
                      type="button"
                      onClick={cancelVoicing}
                      className="inline-flex items-center gap-1 min-h-[44px] px-2.5 text-xs font-medium text-red-300 hover:text-red-200 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>İptal Et</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void voiceAllScenes(false, undefined, allVoiced)
                      }
                      disabled={isExportBusy || !isVoiceAndModelReady}
                      title={
                        !isVoiceAndModelReady
                          ? "Seslendirme öncesinde TTS modeli ve ses seçin"
                          : undefined
                      }
                      className="min-h-[44px] px-2 text-xs font-medium text-[#D99B26] hover:text-[#FDE68A] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {allVoiced
                        ? "Yeniden Seslendir"
                        : voicedCount > 0
                          ? `Kalanını Seslendir (${remainingUnvoiced})`
                          : "Tümünü Seslendir"}
                    </button>
                  )}
                </div>

                {draftVoiceMode ? (
                  <p className="text-xs text-[#9CA3AF] leading-relaxed rounded-lg border border-emerald-500/25 bg-emerald-950/20 px-3 py-2.5">
                    Taslak Ses (Ücretsiz) modu açık. Sahneler tarayıcının
                    yerleşik Türkçe konuşma motoruyla okunur ve süreler konuşma
                    bitimine göre otomatik ilerler.
                  </p>
                ) : (
                  <>
                    <select
                      id="tts-model"
                      value={ttsModel}
                      onChange={(e) =>
                        setTtsModel(e.target.value as TtsModelId | "")
                      }
                      disabled={isExportBusy || voicingStatus.isGenerating}
                      className="w-full min-h-[44px] rounded-lg border border-[#2A3346] bg-[#0B0E14] px-3 py-2.5 text-sm text-[#F3F1EC] focus:outline-none focus:border-[#D99B26] disabled:opacity-60"
                    >
                      <option value="">TTS Modeli seçin...</option>
                      {TTS_MODEL_OPTIONS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="narrator-voice-id"
                          className="block text-xs font-semibold text-[#CBD5E1]"
                        >
                          ElevenLabs Voice ID (Varsayılan)
                        </label>
                        {(!isUsingEnvVoice || globalVoiceDraft.trim().length > 0) && (
                          <button
                            type="button"
                            onClick={() => setGlobalVoiceDraft("")}
                            disabled={
                              isExportBusy || voicingStatus.isGenerating
                            }
                            className="text-[11px] font-mono text-[#38BDF8] hover:text-[#7DD3FC] cursor-pointer disabled:opacity-50"
                          >
                            .env Varsayılanına Dön
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          id="narrator-voice-id"
                          type="text"
                          value={globalVoiceDraft}
                          onChange={(e) => setGlobalVoiceDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && hasGlobalVoicePending) {
                              e.preventDefault();
                              handleApplyGlobalVoice();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setGlobalVoiceDraft(isUsingEnvVoice ? "" : voice);
                            }
                          }}
                          placeholder={
                            apiKeyStatus.serverVoiceId
                              ? `.env (ELEVENLABS_VOICE_ID: ${apiKeyStatus.serverVoiceId})`
                              : "Varsayılan: .env (ELEVENLABS_VOICE_ID) veya Voice ID girin"
                          }
                          disabled={isExportBusy || voicingStatus.isGenerating}
                          className={`flex-1 min-w-0 min-h-[44px] rounded-lg border px-3 py-2.5 text-sm font-mono text-[#F3F1EC] placeholder:text-[#64748B] focus:outline-none disabled:opacity-60 transition-colors ${
                            hasGlobalVoicePending
                              ? "border-[#D99B26] bg-[#1D160B]"
                              : "border-[#2A3346] bg-[#0B0E14] focus:border-[#D99B26]"
                          }`}
                        />
                        <button
                          type="button"
                          onClick={handleApplyGlobalVoice}
                          disabled={
                            !hasGlobalVoicePending ||
                            isExportBusy ||
                            voicingStatus.isGenerating
                          }
                          title={
                            hasGlobalVoicePending
                              ? "Yeni varsayılan Voice ID'yi kalıcı olarak kaydet (mevcut önbellekteki sesler korunur)"
                              : "Uygulanacak değişiklik yok"
                          }
                          className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                            hasGlobalVoicePending
                              ? "bg-[#D99B26] text-[#0B0E14] hover:bg-[#E5A935] cursor-pointer"
                              : "border border-[#2A3346] bg-[#0B0E14] text-[#64748B] opacity-55 cursor-not-allowed"
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Uygula</span>
                        </button>
                      </div>
                      <p className="text-[11px] text-[#94A3B8]">
                        {hasGlobalVoicePending
                          ? "Değişikliğin geçerli olması için Uygula butonuna basın; mevcut önbellekteki sesler silinmez."
                          : "Varsayılan ses değiştiğinde yalnızca Uygula sonrasındaki üretimler yeni ID ile yapılır; önceki sesler korunur."}
                      </p>
                    </div>
                    {!isVoiceAndModelReady ? (
                      <p className="text-[11px] font-mono text-amber-300 rounded-lg border border-amber-500/30 bg-amber-950/20 px-2.5 py-2">
                        {!ttsModel
                          ? "Seslendirme başlatmak için model seçmeniz zorunludur."
                          : "ELEVENLABS_VOICE_ID tanımlı değil; .env'e ekleyin veya yukarıya Voice ID girin."}
                      </p>
                    ) : (
                      <p className="text-[11px] font-mono text-[#94A3B8] truncate">
                        Aktif Voice ID:{" "}
                        <span className="text-[#FDE68A]">
                          {effectiveVoiceLabel}
                        </span>{" "}
                        · Format:{" "}
                        <span className="text-[#38BDF8]">9:16 Dikey</span>
                      </p>
                    )}
                    {/* API & Aktif Bölüm Takip Paneli */}
                    <div className="rounded-xl border border-[#222938] bg-[#0B0E14] p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 rounded-full shrink-0 ${
                              apiKeyStatus.isCheckingApiKey || !apiKeyStatus.checked
                                ? "bg-[#38BDF8] animate-pulse"
                                : apiKeyStatus.lastCallResult === "quota-exceeded" ||
                                    apiKeyStatus.lastCallResult === "auth-error"
                                  ? "bg-red-400"
                                  : apiKeyStatus.apiKeyConfigured
                                    ? "bg-emerald-400"
                                    : "bg-amber-400"
                            }`}
                          />
                          <span className="text-[#CBD5E1] truncate">
                            ELEVENLABS_API_KEY:{" "}
                            <span
                              className={
                                apiKeyStatus.isCheckingApiKey || !apiKeyStatus.checked
                                  ? "text-[#7DD3FC]"
                                  : apiKeyStatus.apiKeyConfigured
                                    ? "text-emerald-300"
                                    : "text-amber-300"
                              }
                            >
                              {apiKeyStatus.isCheckingApiKey || !apiKeyStatus.checked
                                ? "Kontrol ediliyor..."
                                : apiKeyStatus.apiKeyConfigured
                                  ? "Sunucuda Tanımlı"
                                  : "Tanımlı Değil"}
                            </span>
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void refreshApiStatus(true)}
                          disabled={apiKeyStatus.isCheckingApiKey}
                          title="Sunucu API ve önbellek durumunu yenile"
                          className="inline-flex items-center gap-1 text-[#94A3B8] hover:text-[#F3F1EC] disabled:opacity-60 cursor-pointer shrink-0"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${
                              apiKeyStatus.isCheckingApiKey ? "animate-spin" : ""
                            }`}
                          />
                          <span>Yenile</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#94A3B8]">
                        <span className="truncate">
                          Voice ID (.env):{" "}
                          <span
                            className={
                              apiKeyStatus.voiceIdConfigured
                                ? "text-emerald-300"
                                : "text-amber-300"
                            }
                          >
                            {apiKeyStatus.serverVoiceId || "Tanımlı Değil"}
                          </span>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#94A3B8]">
                        <span>
                          Model:{" "}
                          <span
                            className={
                              ttsModel ? "text-[#E2E8F0]" : "text-amber-300"
                            }
                          >
                            {ttsModel
                              ? formatShortModelName(ttsModel)
                              : "Seçilmedi"}
                          </span>
                        </span>
                        <span>
                          Son Çağrı:{" "}
                          <span
                            className={
                              apiKeyStatus.lastCallResult === "ok"
                                ? "text-emerald-300"
                                : apiKeyStatus.lastCallResult === "quota-exceeded" ||
                                    apiKeyStatus.lastCallResult === "auth-error" ||
                                    apiKeyStatus.lastCallResult === "error"
                                  ? "text-red-300"
                                  : "text-[#CBD5E1]"
                            }
                          >
                            {apiKeyStatus.lastCallResult === "ok"
                              ? "Başarılı (API)"
                              : apiKeyStatus.lastCallResult === "quota-exceeded"
                                ? "Kota Aşıldı (429)"
                                : apiKeyStatus.lastCallResult === "auth-error"
                                  ? "Anahtar Yetkisiz"
                                  : apiKeyStatus.lastCallResult === "error"
                                    ? "Hata"
                                    : allVoicedFromCache
                                      ? "Önbellek Hazır"
                                      : anyVoicedFresh
                                        ? "Üretildi"
                                        : "Henüz İstek Yok"}
                          </span>
                        </span>
                      </div>

                      {activeScene && (
                        <div className="pt-2 border-t border-[#1E2534] flex items-center justify-between gap-2">
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-[11px] font-mono text-[#D99B26] truncate">
                              Aktif: {String(activeScene.index).padStart(2, "0")}.{" "}
                              {activeScene.title}
                            </div>
                            <div
                              className={`text-[11px] font-mono text-[#94A3B8] ${
                                activeSceneDiag?.source === "error"
                                  ? "break-words"
                                  : "truncate"
                              }`}
                            >
                              {(() => {
                                const meta = getSceneSourceMeta(
                                  activeScene.id,
                                  activeSceneHasVoice,
                                  currentSceneEntry?.fromCache
                                );
                                return (
                                  <>
                                    <span className={meta.badgeClass}>
                                      {meta.label}
                                    </span>
                                    {meta.detail ? ` · ${meta.detail}` : ""}
                                    {activeSceneDiag?.durationSec
                                      ? ` · ${activeSceneDiag.durationSec.toFixed(1)} sn`
                                      : ""}
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {voicingStatus.isGenerating && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-xs font-mono text-[#CBD5E1] tabular-nums">
                      <span>Seslendiriliyor…</span>
                      <span>
                        {voicingStatus.completed}/{voicingStatus.total} (%
                        {voicingPercent})
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[#0B0E14] overflow-hidden">
                      <div
                        className="h-full bg-[#D99B26] transition-all duration-300"
                        style={{ width: `${Math.max(8, voicingPercent)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
              </aside>
            </div>
          </div>
        </section>

        {/* Section 1.5: Audio Tracking & Quick Edit Panel */}
        <AudioTrackingPanel
          scenes={scenes}
          timeline={timeline}
          audioAssets={audioAssets}
          sceneVoiceDiagnostics={sceneVoiceDiagnostics}
          serverAudioFiles={serverAudioFiles}
          serverAudioVoiceByFile={serverAudioVoiceByFile}
          serverVideoFiles={serverVideoFiles}
          serverVoiceId={apiKeyStatus.serverVoiceId}
          globalVoice={voice}
          voicingStatus={voicingStatus}
          draftVoiceMode={draftVoiceMode}
          isExportingWebm={isExportBusy}
          exportProgress={exportProgress}
          activeExportTarget={activeExportTarget}
          isVoiceAndModelReady={isVoiceAndModelReady}
          ttsSpeed={ttsSpeed}
          applyGlobalTtsSpeed={applyGlobalTtsSpeed}
          playingPreviewId={playingPreviewId}
          toggleAudioPreview={toggleAudioPreview}
          updateSceneNarration={updateSceneNarration}
          updateSegmentNarration={updateSegmentNarration}
          insertSegmentAfter={insertSegmentAfter}
          deleteSegment={deleteSegment}
          undoDeleteSegment={undoDeleteSegment}
          deletedSegmentsCount={deletedSegmentsCount}
          moveSceneOrder={moveSceneOrder}
          updateSegmentSpeed={updateSegmentSpeed}
          revoiceSingleScene={revoiceSingleScene}
          revoiceSingleSegment={revoiceSingleSegment}
          refreshMediaInventoryForSegment={refreshMediaInventoryForSegment}
          applyBrowserWorkspaceToServer={applyBrowserWorkspaceToServer}
          exportVideoWebm={exportVideoWebm}
          cancelWebmExport={cancelWebmExport}
          savedSegmentSpansByScene={savedTimingState?.segmentSpansByScene}
        />

        <ServerVideoPreviewModal
          modal={playerVideoModalState}
          onClose={() => setPlayerVideoModalState(null)}
        />

        {/* Section 2: Mathematical Proof Summary */}
        <section
          id="matematiksel-ozet"
          className="space-y-5 sm:space-y-6 pt-2 scroll-mt-16"
        >
          <div className="border-b border-[#1E2534] pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 sm:gap-3">
            <div>
              <h2 className="font-display text-xl sm:text-2xl font-semibold text-[#F3F1EC] text-balance">
                4 Bölümlü Belgesel Özeti: Allah Bu Örnekle Ne Demek İstedi?
              </h2>
              <p className="text-xs sm:text-sm text-[#9CA3AF] mt-1 leading-relaxed">
                Müddessir 31 - Bakara 26 açılışı, 30 cm cetvel analojisi,
                çevre-çap doğru orantısı, nüzul simetrisi, merkez 360 iç
                çemberi, 360 ışın ispatı ve 360 / 114 Sekar sabiti.
              </p>
            </div>
            <span className="text-xs font-mono text-[#D99B26] tabular-nums break-all sm:break-normal">
              360 / 114 = {SEKAR_18_DIGITS}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
            {PROOF_STEPS.map((item) => (
              <div
                key={item.step}
                className="rounded-2xl border border-[#1E2534] bg-[#131822] p-4 sm:p-5 space-y-2"
              >
                <div className="text-xs font-mono text-[#D99B26] tabular-nums">
                  BÖLÜM {item.step}
                </div>
                <div className="font-mono text-lg sm:text-xl font-semibold text-[#F3F1EC] tabular-nums">
                  {item.formula}
                </div>
                <p className="text-xs sm:text-sm text-[#9CA3AF] leading-relaxed">
                  {item.caption}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Section 3: Editable Original Documentary Script */}
        <section
          id="senaryo-editoru"
          className="space-y-5 sm:space-y-6 pt-2 scroll-mt-16"
        >
          <div className="border-b border-[#1E2534] pb-4 flex flex-col lg:flex-row lg:items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-xl sm:text-2xl font-semibold text-[#F3F1EC] text-balance">
                Belgesel SAHNE Senaryosu (SAHNE 01–
                {String(scenes.length).padStart(2, "0")})
              </h2>
              <p className="text-xs sm:text-sm text-[#9CA3AF] mt-1">
                Metni kendi üslubunuza göre düzenleyip ilgili sahneyi anında
                dinleyebilir veya tek tek seslendirebilirsiniz.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span className="text-xs font-mono text-[#94A3B8] tabular-nums mr-1">
                {scenes.length} sahne · {voicedCount} sesli
              </span>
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
                title="Transkript geneli için YouTube ve Twitter/X uyumlu altyazı (.srt) indir"
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg border border-[#2A3346] bg-[#131822] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#34D399]/60 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Subtitles className="w-3.5 h-3.5 text-[#34D399]" />
                <span>Transkript Altyazı (.srt)</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
            {timeline.map((item) => {
              const hasAsset = Boolean(audioAssets[item.scene.id]);
              const isBusy =
                voicingStatus.isGenerating &&
                voicingStatus.activeSceneId === item.scene.id;

              return (
                <div
                  key={item.scene.id}
                  className="rounded-2xl border border-[#1E2534] bg-[#131822] p-4 sm:p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3 text-xs font-mono text-[#94A3B8] tabular-nums">
                      <span className="text-[#D99B26] truncate">
                        {item.scene.partLabel} · {item.scene.highlightMetric}
                      </span>
                      <span className="shrink-0">
                        {item.durationSec.toFixed(1)} sn
                      </span>
                    </div>

                    <h3 className="text-base sm:text-lg font-semibold text-[#F3F1EC]">
                      {item.scene.title}
                    </h3>
                    {(() => {
                      const mv = getSceneModelVoiceMeta(item.scene.id);
                      const timeStr = formatTurkishClockTime(mv.voicedAt);
                      return (
                        <div className="text-[11px] font-mono leading-snug space-y-0.5 text-[#94A3B8]">
                          {draftVoiceMode ? (
                            <>
                              <div className="text-emerald-400">
                                Tarayıcı TTS
                              </div>
                              <div className="text-emerald-400/80">
                                Ses: Sistem Türkçe
                              </div>
                            </>
                          ) : mv.modelUsed || mv.voiceUsed ? (
                            <>
                              <div className="text-[#CBD5E1]">
                                {formatShortModelName(mv.modelUsed)}
                              </div>
                              <div>
                                Ses:{" "}
                                <span className="text-[#FDE68A]">
                                  {mv.voiceUsed || "—"}
                                </span>
                                {timeStr ? (
                                  <span className="text-[#94A3B8]">
                                    {" "}
                                    - {timeStr}
                                  </span>
                                ) : null}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="text-[#64748B]">Model: —</div>
                              <div className="text-[#64748B]">Ses: —</div>
                            </>
                          )}
                        </div>
                      );
                    })()}

                    <textarea
                      aria-label={`${item.scene.title} seslendirme metni`}
                      value={item.scene.narration}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        if (nextVal !== item.scene.narration) {
                          setDirtySceneCards((prev) =>
                            prev[item.scene.id]
                              ? prev
                              : { ...prev, [item.scene.id]: true }
                          );
                        }
                        updateSceneNarration(item.scene.id, nextVal);
                      }}
                      rows={4}
                      className="w-full rounded-xl border border-[#222938] bg-[#0B0E14] px-3.5 py-2.5 text-sm text-[#E2E8F0] leading-relaxed focus:outline-none focus:border-[#D99B26] resize-y"
                    />

                    <p className="text-xs text-[#94A3B8] leading-relaxed">
                      <span className="font-mono text-[#D99B26]">Altyazı: </span>
                      {item.scene.subtitleText}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => jumpToScene(item.scene.id, true)}
                      disabled={isExportBusy}
                      className="min-h-[44px] px-2 text-xs font-medium text-[#CBD5E1] hover:text-[#F3F1EC] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Bu Sahneyi Oynat →
                    </button>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setApplyingSceneCardId(item.scene.id);
                          void applyBrowserWorkspaceToServer({
                            sceneId: item.scene.id,
                          })
                            .then(() => {
                              setDirtySceneCards((prev) => {
                                if (!prev[item.scene.id]) return prev;
                                const next = { ...prev };
                                delete next[item.scene.id];
                                return next;
                              });
                            })
                            .finally(() => {
                              setApplyingSceneCardId((prev) =>
                                prev === item.scene.id ? null : prev
                              );
                              setAppliedSceneCardId(item.scene.id);
                              window.setTimeout(() => {
                                setAppliedSceneCardId((prev) =>
                                  prev === item.scene.id ? null : prev
                                );
                              }, 2000);
                            });
                        }}
                        disabled={
                          !dirtySceneCards[item.scene.id] ||
                          applyingSceneCardId === item.scene.id ||
                          voicingStatus.isGenerating ||
                          isExportBusy
                        }
                        title={
                          dirtySceneCards[item.scene.id]
                            ? "Tarayıcıdaki metni ve ses verisini uygulamaya ve sunucuya hemen uygula"
                            : "Bu sahnede uygulanacak değişiklik yok"
                        }
                        className={`inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                          appliedSceneCardId === item.scene.id
                            ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-300 cursor-default"
                            : dirtySceneCards[item.scene.id] &&
                                applyingSceneCardId !== item.scene.id &&
                                !voicingStatus.isGenerating &&
                                !isExportBusy
                              ? "border-[#D99B26]/60 bg-[#D99B26]/12 text-[#FDE68A] hover:bg-[#D99B26] hover:text-[#0B0E14] cursor-pointer"
                              : "border-[#2A3346] bg-[#0B0E14] text-[#64748B] opacity-55 cursor-not-allowed"
                        }`}
                      >
                        {applyingSceneCardId === item.scene.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : appliedSceneCardId === item.scene.id ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {applyingSceneCardId === item.scene.id
                            ? "Uygulanıyor…"
                            : appliedSceneCardId === item.scene.id
                              ? "Uygulandı"
                              : "Uygula"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const srt = buildSceneSrt(
                            item,
                            audioAssets[item.scene.id],
                            ttsSpeed
                          );
                          downloadTextFile(
                            `sahne-${String(item.scene.index).padStart(2, "0")}-altyazi.srt`,
                            srt,
                            "text/plain;charset=utf-8"
                          );
                        }}
                        title="Bu sahneye ait YouTube ve Twitter/X uyumlu altyazıyı (.srt) indir"
                        className="inline-flex items-center gap-1 min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[#2A3346] bg-[#0B0E14] text-[#CBD5E1] hover:text-[#F3F1EC] hover:border-[#34D399]/60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Subtitles className="w-3.5 h-3.5 text-[#34D399]" />
                        <span>Altyazı (.srt)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void revoiceSingleScene(item.scene.id, {
                            bypassCache: hasAsset,
                          })
                        }
                        disabled={
                          voicingStatus.isGenerating ||
                          isExportBusy ||
                          (!draftVoiceMode && !isVoiceAndModelReady)
                        }
                        title={
                          !draftVoiceMode && !isVoiceAndModelReady
                            ? "Seslendirme öncesinde model ve ses seçin"
                            : undefined
                        }
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-medium border border-[#2A3346] bg-[#1A2130] hover:border-[#D99B26]/60 text-[#F3F1EC] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                        ) : draftVoiceMode ? (
                          <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                        )}
                        <span>
                          {draftVoiceMode
                            ? "Taslakla Oku"
                            : hasAsset
                              ? "Bu Bölümü Yeniden Seslendir"
                              : "Bu Bölümü Seslendir"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </main>

      {/* Mobile Fixed Bottom Thumb Navigation Bar */}
      <nav
        aria-label="Mobil hızlı gezinme"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0B0E14]/95 backdrop-blur-md border-t border-[#1E2534] pb-safe"
      >
        <div className="grid grid-cols-4 h-14 items-center">
          <a
            href="#video-sahnesi"
            className="flex flex-col items-center justify-center min-h-[44px] text-[#F3F1EC] hover:text-[#D99B26] transition-colors"
          >
            <Film className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5 whitespace-nowrap">
              Video
            </span>
          </a>
          <a
            href="#sahne-paneli"
            className="flex flex-col items-center justify-center min-h-[44px] text-[#9CA3AF] hover:text-[#F3F1EC] transition-colors"
          >
            <Layers className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5 whitespace-nowrap">
              Sahneler
            </span>
          </a>
          <a
            href="#matematiksel-ozet"
            className="flex flex-col items-center justify-center min-h-[44px] text-[#9CA3AF] hover:text-[#F3F1EC] transition-colors"
          >
            <Sigma className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5 whitespace-nowrap">
              Özet
            </span>
          </a>
          <a
            href="#senaryo-editoru"
            className="flex flex-col items-center justify-center min-h-[44px] text-[#9CA3AF] hover:text-[#F3F1EC] transition-colors"
          >
            <BookOpen className="w-5 h-5" />
            <span className="text-[11px] font-medium mt-0.5 whitespace-nowrap">
              Senaryo
            </span>
          </a>
        </div>
      </nav>

      {githubUploadNotification && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-16 md:bottom-5 right-4 left-4 sm:left-auto sm:max-w-md z-50 rounded-xl border px-4 py-3 shadow-2xl backdrop-blur-md flex items-start gap-3 ${
            githubUploadNotification.type === "success"
              ? "border-emerald-500/50 bg-[#0B1B15]/95 text-emerald-100"
              : "border-red-500/50 bg-[#230E12]/95 text-red-100"
          }`}
        >
          {githubUploadNotification.type === "success" ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0 text-xs sm:text-sm space-y-1">
            <p className="font-semibold">
              {githubUploadNotification.type === "success"
                ? "GitHub Yüklemesi Tamamlandı"
                : "GitHub Yükleme Hatası"}
            </p>
            <p className="leading-relaxed opacity-95">
              {githubUploadNotification.message}
            </p>
            {githubUploadNotification.commitSha && (
              <p className="text-[11px] font-mono text-emerald-300">
                Commit: {githubUploadNotification.commitSha.slice(0, 7)}
                {githubUploadNotification.commitUrl &&
                  githubUploadNotification.commitUrl.startsWith(
                    "https://github.com/mehmet315/SEKAR/commit/"
                  ) && (
                    <>
                      {" · "}
                      <a
                        href={githubUploadNotification.commitUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline hover:text-emerald-200"
                      >
                        GitHub'da Gör
                      </a>
                    </>
                  )}
              </p>
            )}
            {githubUploadNotification.type === "success" && (
              <button
                type="button"
                onClick={() => openGithubSyncModal("synced")}
                className="text-[11px] underline text-sky-300 hover:text-sky-200 cursor-pointer"
              >
                Senkronize Edilen Dosya ve Klasörleri Gör
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={dismissGithubUploadNotification}
            aria-label="Bildirimi kapat"
            className="p-1 rounded-md hover:bg-white/10 text-current opacity-80 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {isGithubSyncModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="github-sync-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setIsGithubSyncModalOpen(false);
            }
          }}
        >
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-[#2A3346] bg-[#0F141E] text-[#F3F1EC] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-[#1E2534] bg-[#131822]">
              <div className="flex items-center gap-2.5 min-w-0">
                <FolderGit2 className="w-5 h-5 text-[#38BDF8] shrink-0" />
                <div className="min-w-0">
                  <h2
                    id="github-sync-modal-title"
                    className="text-sm sm:text-base font-semibold truncate"
                  >
                    GitHub Senkronizasyon Raporu
                  </h2>
                  <p className="text-[11px] text-[#94A3B8]">
                    Sadece değişiklik yapılan dosya ve klasörler GitHub'a gönderilir
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsGithubSyncModalOpen(false)}
                aria-label="Pencereyi kapat"
                className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1E2534] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-2.5 border-b border-[#1E2534] bg-[#0B0E14]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setGithubModalTab("synced")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    githubModalTab === "synced"
                      ? "border-[#38BDF8]/70 bg-[#38BDF8]/15 text-[#E0F2FE]"
                      : "border-[#222938] bg-[#131822] text-[#94A3B8] hover:text-white"
                  }`}
                >
                  Son Senkronizasyon
                  {lastGithubSyncReport
                    ? ` (${lastGithubSyncReport.totalCommittedFiles})`
                    : ""}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGithubModalTab("pending");
                    void inspectPendingGithubChanges();
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    githubModalTab === "pending"
                      ? "border-emerald-400/70 bg-emerald-500/15 text-emerald-100"
                      : "border-[#222938] bg-[#131822] text-[#94A3B8] hover:text-white"
                  }`}
                >
                  Bekleyen Değişiklikler
                  {pendingGithubDiff
                    ? ` (${pendingGithubDiff.changedFiles.length})`
                    : ""}
                </button>
              </div>

              {githubModalTab === "pending" && (
                <button
                  type="button"
                  onClick={() => void inspectPendingGithubChanges()}
                  disabled={isCheckingGithubDiff}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#334155] bg-[#131822] text-xs text-[#CBD5E1] hover:text-white cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isCheckingGithubDiff ? "animate-spin" : ""}`}
                  />
                  <span>Tara</span>
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {githubModalTab === "synced" ? (
                lastGithubSyncReport ? (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                      <div className="rounded-xl border border-[#1E2534] bg-[#131822] p-2.5">
                        <div className="text-[10px] text-[#94A3B8]">Depo / Dal</div>
                        <div className="font-mono font-semibold text-[#F3F1EC] truncate">
                          {lastGithubSyncReport.repo} ({lastGithubSyncReport.branch})
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#1E2534] bg-[#131822] p-2.5">
                        <div className="text-[10px] text-[#94A3B8]">
                          Gönderilen Dosya
                        </div>
                        <div className="font-mono font-semibold text-emerald-300">
                          {lastGithubSyncReport.totalCommittedFiles} dosya
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#1E2534] bg-[#131822] p-2.5">
                        <div className="text-[10px] text-[#94A3B8]">
                          Değişen Klasör
                        </div>
                        <div className="font-mono font-semibold text-[#38BDF8]">
                          {lastGithubSyncReport.syncedFolders.length} klasör
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#1E2534] bg-[#131822] p-2.5">
                        <div className="text-[10px] text-[#94A3B8]">
                          Değişmeden Atlanan
                        </div>
                        <div className="font-mono font-semibold text-[#CBD5E1]">
                          {lastGithubSyncReport.unchangedFileCount} dosya
                        </div>
                      </div>
                    </div>

                    {lastGithubSyncReport.commitSha && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-3 py-2 text-xs">
                        <span className="font-mono text-emerald-200">
                          Commit: {lastGithubSyncReport.commitSha.slice(0, 7)} ·{" "}
                          {formatTurkishClockTime(lastGithubSyncReport.timestamp)}
                        </span>
                        {lastGithubSyncReport.commitUrl &&
                          lastGithubSyncReport.commitUrl.startsWith(
                            "https://github.com/mehmet315/SEKAR/commit/"
                          ) && (
                            <a
                              href={lastGithubSyncReport.commitUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 underline text-emerald-300 hover:text-emerald-200"
                            >
                              <span>GitHub'da Görüntüle</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <h3 className="text-xs font-semibold text-[#CBD5E1]">
                        Senkronize Edilen Klasörler
                      </h3>
                      {lastGithubSyncReport.syncedFolders.length === 0 ? (
                        <p className="text-xs text-[#64748B]">
                          Senkronize edilen klasör kaydı bulunmuyor.
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {lastGithubSyncReport.syncedFolders.map((folder) => (
                            <span
                              key={folder}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#2A3346] bg-[#131822] font-mono text-[11px] text-[#E2E8F0]"
                            >
                              <FolderOpen className="w-3 h-3 text-[#38BDF8]" />
                              <span>{folder === "/" ? "kök dizin (/)" : folder}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <h3 className="text-xs font-semibold text-[#CBD5E1]">
                        Senkronize Edilen Dosyalar
                      </h3>
                      <div className="divide-y divide-[#1E2534] rounded-xl border border-[#1E2534] bg-[#0B0E14]">
                        {lastGithubSyncReport.syncedFiles.map((file) => {
                          const actionLabel =
                            file.action === "added"
                              ? "Eklendi"
                              : file.action === "deleted"
                                ? "Silindi"
                                : "Güncellendi";
                          const actionCls =
                            file.action === "added"
                              ? "text-emerald-300 bg-emerald-500/15 border-emerald-500/35"
                              : file.action === "deleted"
                                ? "text-red-300 bg-red-500/15 border-red-500/35"
                                : "text-amber-300 bg-amber-500/15 border-amber-500/35";
                          return (
                            <div
                              key={file.path}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="font-mono text-[#F3F1EC] truncate">
                                  {file.path}
                                </p>
                                <p className="text-[10px] text-[#94A3B8]">
                                  Klasör:{" "}
                                  {file.folder === "/" ? "kök dizin" : file.folder}
                                  {typeof file.bytes === "number"
                                    ? ` · ${Math.max(1, Math.round(file.bytes / 1024))} KB`
                                    : ""}
                                </p>
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-medium shrink-0 ${actionCls}`}
                              >
                                {actionLabel}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="rounded-xl border border-[#1E2534] bg-[#131822] p-5 text-center space-y-2">
                    <p className="text-sm text-[#CBD5E1]">
                      Bu tarayıcıda henüz tamamlanmış bir GitHub gönderimi yok.
                    </p>
                    <p className="text-xs text-[#94A3B8]">
                      &ldquo;GitHub&apos;a gönder&rdquo; butonuna tıkladığınızda
                      değişen dosya ve klasörler burada listelenir veya
                      &ldquo;Bekleyen Değişiklikler&rdquo; sekmesinden
                      gönderilecek farkı inceleyebilirsiniz.
                    </p>
                  </div>
                )
              ) : isCheckingGithubDiff ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-[#94A3B8]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
                  <span>GitHub ile fark taranıyor…</span>
                </div>
              ) : githubDiffError ? (
                <div className="rounded-xl border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-200">
                  {githubDiffError}
                </div>
              ) : pendingGithubDiff ? (
                pendingGithubDiff.changedFiles.length === 0 ? (
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-5 text-center space-y-1">
                    <p className="text-sm font-medium text-emerald-200">
                      Bekleyen değişiklik yok
                    </p>
                    <p className="text-xs text-[#94A3B8]">
                      {pendingGithubDiff.repo} ({pendingGithubDiff.branch})
                      deposu ile tüm {pendingGithubDiff.unchangedCount} dosya
                      birebir güncel.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#CBD5E1]">
                      <span>
                        Gönderilmeye hazır:{" "}
                        <strong className="text-emerald-300">
                          {pendingGithubDiff.changedFiles.length} dosya
                        </strong>{" "}
                        ({pendingGithubDiff.changedFolders.length} klasör)
                      </span>
                      <span className="text-[#94A3B8]">
                        {pendingGithubDiff.unchangedCount} değişmemiş dosya
                        atlanacak
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {pendingGithubDiff.changedFolders.map((folder) => (
                        <span
                          key={folder}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#2A3346] bg-[#131822] font-mono text-[11px] text-[#E2E8F0]"
                        >
                          <FolderOpen className="w-3 h-3 text-emerald-400" />
                          <span>{folder === "/" ? "kök dizin (/)" : folder}</span>
                        </span>
                      ))}
                    </div>

                    <div className="divide-y divide-[#1E2534] rounded-xl border border-[#1E2534] bg-[#0B0E14]">
                      {pendingGithubDiff.changedFiles.map((file) => {
                        const actionLabel =
                          file.action === "added"
                            ? "Yeni"
                            : file.action === "deleted"
                              ? "Silinecek"
                              : "Değişti";
                        const actionCls =
                          file.action === "added"
                            ? "text-emerald-300 bg-emerald-500/15 border-emerald-500/35"
                            : file.action === "deleted"
                              ? "text-red-300 bg-red-500/15 border-red-500/35"
                              : "text-amber-300 bg-amber-500/15 border-amber-500/35";
                        return (
                          <div
                            key={file.path}
                            className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-mono text-[#F3F1EC] truncate">
                                {file.path}
                              </p>
                              <p className="text-[10px] text-[#94A3B8]">
                                {file.folder === "/" ? "kök dizin" : file.folder}
                                {file.changedSinceAppLoad
                                  ? " · Bu oturumda değişti"
                                  : ""}
                              </p>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[10px] font-medium shrink-0 ${actionCls}`}
                            >
                              {actionLabel}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 px-4 sm:px-5 py-3 border-t border-[#1E2534] bg-[#131822]">
              <button
                type="button"
                onClick={() => setIsGithubSyncModalOpen(false)}
                className="px-4 py-1.5 rounded-lg border border-[#334155] bg-[#0B0E14] text-xs font-medium text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingOverwriteScene && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="overwrite-scene-modal-title"
          onClick={() => setPendingOverwriteScene(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#2A3346] bg-[#131822] shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-[#1E2534] bg-[#0B0E14]">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <h3
                  id="overwrite-scene-modal-title"
                  className="text-sm font-semibold text-[#F3F1EC] truncate"
                >
                  Mevcut ElevenLabs Seslerinin Üzerine Yazılsın mı?
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPendingOverwriteScene(null)}
                aria-label="Kapat"
                className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1E2534] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3 text-xs sm:text-sm text-[#CBD5E1]">
              <p className="font-medium text-[#FDE68A]">
                SAHNE {String(pendingOverwriteScene.sceneIndex).padStart(2, "0")} ·{" "}
                {pendingOverwriteScene.sceneTitle}
              </p>
              <p className="leading-relaxed">
                Bu sahnenin{" "}
                <span className="font-semibold text-[#F3F1EC]">
                  {pendingOverwriteScene.existingCount} /{" "}
                  {pendingOverwriteScene.totalSegments}
                </span>{" "}
                bölümünde halihazırda ElevenLabs ile oluşturulmuş ses kaydı
                bulunuyor.
              </p>
              <p className="leading-relaxed text-[#94A3B8]">
                <span className="text-[#F3F1EC] font-medium">Evet</span>{" "}
                derseniz bu sahnedeki tüm mevcut seslerin üzerine yazılarak
                ElevenLabs ile yeni sesler üretilir. Panelde daha önce girilmiş
                okuma hızları korunur.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 px-4 sm:px-5 py-3 border-t border-[#1E2534] bg-[#0B0E14]">
              <button
                type="button"
                onClick={() => {
                  const sIdx = String(pendingOverwriteScene.sceneIndex).padStart(
                    2,
                    "0"
                  );
                  setPendingOverwriteScene(null);
                  setEditPanelReminderNotice(
                    `SAHNE ${sIdx} için mevcut ElevenLabs sesleri korundu. Eksik olan veya yalnızca güncellemek istediğiniz sesler için aşağıdaki Panel'i kullanabilirsiniz.`
                  );
                }}
                className="px-4 py-2 rounded-lg border border-[#334155] bg-[#131822] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#475569] cursor-pointer"
              >
                Hayır
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetId = pendingOverwriteScene.sceneId;
                  setPendingOverwriteScene(null);
                  setEditPanelReminderNotice(null);
                  setShowSceneTimingReminder(true);
                  void revoiceSingleScene(targetId, {
                    bypassCache: true,
                    forceElevenLabs: true,
                  });
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#D99B26] text-[#0B0E14] hover:bg-[#E5A935] text-xs font-semibold cursor-pointer"
              >
                <Mic className="w-3.5 h-3.5" />
                <span>Evet, Üzerine Yaz ve Seslendir</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
// === KODUN SONU ===