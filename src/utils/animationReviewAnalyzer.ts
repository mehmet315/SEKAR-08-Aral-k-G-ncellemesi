import {
  EPISODE_1_SCENES,
  VideoScene,
  parseNarrationWithBullets,
} from "../data/episodePlan";

export interface ReviewAudioChangeRecord {
  id: string;
  type:
    | "revoice-segment"
    | "revoice-scene"
    | "edit-text"
    | "delete-segment"
    | "insert-segment"
    | "settings-change";
  sceneId: string;
  sceneIndex: number;
  sceneTitle: string;
  segmentIndex?: number;
  segmentLabel?: string;
  oldText?: string;
  newText?: string;
  oldDurationSec?: number;
  newDurationSec?: number;
  deltaSec?: number;
  rippleShiftedCount?: number;
  timestamp: number;
}

export interface ReviewTimelineEntryLike {
  scene: VideoScene;
  startSec: number;
  endSec: number;
  durationSec: number;
  hasVoice: boolean;
}

export interface ReviewSceneAudioLike {
  durationSec: number;
  speedUsed?: number;
  segmentSpans?: {
    text?: string;
    startProgress: number;
    endProgress: number;
    startSec?: number;
    endSec?: number;
    visualPhase?: string;
    segmentSource?: string;
  }[];
}

export type AnimationReviewActionType =
  | "ekleme"
  | "cikarma"
  | "gorsel-revizyon"
  | "zamanlama"
  | "uyumlu";

export interface SegmentChangeFinding {
  segmentCode: string;
  segmentIndex: number;
  visualPhase: string;
  status: "modified" | "removed" | "added" | "revoiced" | "unchanged";
  oldText?: string;
  newText?: string;
  addedTokens: string[];
  removedTokens: string[];
  durationDeltaSec?: number;
  note: string;
}

export interface SceneAnimationReview {
  sceneId: string;
  sceneIndex: number;
  sceneTitle: string;
  visualPreset: string;
  startSec: number;
  endSec: number;
  currentDurationSec: number;
  baselineDurationSec: number;
  durationDeltaSec: number;
  actions: AnimationReviewActionType[];
  summaryNote: string;
  affectedPhases: string[];
  segmentFindings: SegmentChangeFinding[];
  recentChanges: ReviewAudioChangeRecord[];
}

export interface AnimationReviewReport {
  generatedAt: number;
  summary: {
    totalScenes: number;
    modifiedScenesCount: number;
    additionsCount: number;
    removalsCount: number;
    visualRevisionsCount: number;
    timingUpdatesCount: number;
    totalDurationSec: number;
    baselineTotalDurationSec: number;
    totalDeltaSec: number;
    recentChangeCount: number;
  };
  sceneReviews: SceneAnimationReview[];
  promptText: string;
}

const PRESET_VISUAL_DESCRIPTIONS: Record<string, string> = {
  "verse-hook-26-31":
    "Müddessir 31 - Bakara 26 Arapça/Türkçe ayet kartı, 31↔26 köprü çizimi, 18→39→23 basamaklı Sekar devirli kaydırma şeridi, 129÷19 bölme ve 360/114 soru fazları",
  "ruler-to-circle-units":
    "114 / 360 / 6236 çember birim çentikleri, 1 m / 100 cm / 1000 mm cetvel analojisi ve çoklu ölçek karşılaştırması",
  "circle-proportion-scale":
    "Çevre ∝ Çap büyütme/küçültme oran animasyonu ve eksen bölünümleri (114, 360, 6236)",
  "nuzul-to-circle-merged":
    "6236 ayet / 114 sure iki eşit yarı çubuğu (57+57), 3118 merkez noktası, ±180 yayları ve 2938↔3298 çember yerleşimi ile eksen yansıması",
  "inner-circle-360-necm":
    "Necm 7–18 gökyüzü sahnesi, iki yay kadar yakınlaşma animasyonu, 18 basamak & Musa bağlantısı, 2938/3298 yaylarının eksende 360 iç çemberine bükülmesi",
  "inner-to-outer-360-rays":
    "Merkezdeki 360 iç çemberden dış çember çevresine 360 ışın projeksiyonu",
  "final-sekar-360-div-114":
    "360 / 114 bölme denklemi, 31…26 mühürleme, 18 basamaklı Sekar okuma vurguları, 6236 mührü ve Âlâ 18–19 kartı",
  "sekar-top-tasdik-bakara":
    "Üstte Sekar şeridi ve %5 çember fonu eşliğinde Fâtır 31 tasdik ayeti ve Bakara 26 tam metin kartları (31/26 Sekar vurgulu)",
  "sekar-top-fevkaha-value":
    "Üstte 18 basamaklı Sekar şeridi ve altta %5 çember fonu üzerinde Bakara 26 · 'Fevkaha' kompakt karşılaştırma kartı (26 ve 31 ışıklandırma vurgulu)",
  "sekar-top-belief-outro":
    "Üstte 18 basamaklı Sekar şeridi altında Bakara 26 / Müddessir 31 / Fâtır 31 paralellik kartları, hidayet-saptırma vurgusu ve SEKAR & 19 kapanışı",
};

const KEY_CONCEPT_REGEX =
  /\b(\d{1,18}|otuz\s+bir|yirmi\s+altı|on\s+sekiz|onsekiz|on\s+dokuz|ondokuz|yüz\s+on\s+dört|üç\s+yüz\s+altmış|altı\s+bin\s+iki\s+yüz\s+otuz\s+altı|müddessir|bakara|necm|âlâ|ala|fatır|fâtır|sekar|musa|ibrahim|çember|çap|eksen|çevre|yay|ışın|cetvel|nüzul|360|114|6236|3118|2938|3298)\b/gi;

function extractConceptTokens(text: string): string[] {
  const matches = text.toLocaleLowerCase("tr-TR").match(KEY_CONCEPT_REGEX) || [];
  return Array.from(new Set(matches.map((m) => m.replace(/\s+/g, " ").trim())));
}

function normalizeSentenceTokens(text: string): string[] {
  return text
    .toLocaleLowerCase("tr-TR")
    .replace(/\[madde\]/gi, " madde ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function computeAddedRemovedWords(oldText: string, newText: string): {
  addedTokens: string[];
  removedTokens: string[];
} {
  const oldCounts = new Map<string, number>();
  for (const tok of normalizeSentenceTokens(oldText)) {
    oldCounts.set(tok, (oldCounts.get(tok) || 0) + 1);
  }
  const newTokens = normalizeSentenceTokens(newText);
  const newCounts = new Map<string, number>();
  for (const tok of newTokens) {
    newCounts.set(tok, (newCounts.get(tok) || 0) + 1);
  }

  const added: string[] = [];
  const removed: string[] = [];
  for (const [tok, count] of newCounts.entries()) {
    const prev = oldCounts.get(tok) || 0;
    if (count > prev) added.push(tok);
  }
  for (const [tok, count] of oldCounts.entries()) {
    const next = newCounts.get(tok) || 0;
    if (count > next) removed.push(tok);
  }
  return {
    addedTokens: added.slice(0, 12),
    removedTokens: removed.slice(0, 12),
  };
}

function fmtSignedSec(sec: number): string {
  const rounded = Math.round(sec * 10) / 10;
  if (Math.abs(rounded) < 0.05) return "0.0 sn";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} sn`;
}

export function analyzeAnimationsAgainstTranscript(params: {
  scenes: VideoScene[];
  timeline: ReviewTimelineEntryLike[];
  audioAssets: Record<string, ReviewSceneAudioLike | undefined>;
  audioChangeLog?: ReviewAudioChangeRecord[];
  ttsSpeed: number;
}): AnimationReviewReport {
  const { scenes, timeline, audioAssets, audioChangeLog = [], ttsSpeed } = params;

  const baselineById = new Map<string, VideoScene>(
    EPISODE_1_SCENES.map((sc) => [sc.id, sc])
  );
  const timelineById = new Map<string, ReviewTimelineEntryLike>(
    timeline.map((t) => [t.scene.id, t])
  );

  const sceneReviews: SceneAnimationReview[] = [];
  let totalCurrentDur = 0;
  let totalBaselineDur = 0;

  for (const scene of scenes) {
    const baseline = baselineById.get(scene.id);
    const tl = timelineById.get(scene.id);
    const asset = audioAssets[scene.id];

    const currentDurationSec =
      asset?.durationSec ?? tl?.durationSec ?? scene.defaultDurationSec;
    const baselineDurationSec =
      baseline?.defaultDurationSec ?? scene.defaultDurationSec;
    const durationDeltaSec = currentDurationSec - baselineDurationSec;

    totalCurrentDur += currentDurationSec;
    totalBaselineDur += baselineDurationSec;

    const recentChanges = audioChangeLog.filter((c) => c.sceneId === scene.id);
    const segmentFindings: SegmentChangeFinding[] = [];
    const actionsSet = new Set<AnimationReviewActionType>();
    const affectedPhasesSet = new Set<string>();

    const currentSegments = scene.segments ?? [];
    const baselineSegments = baseline?.segments ?? [];

    if (currentSegments.length > 0 && baselineSegments.length > 0) {
      // Match by visualPhase first, then index fallback
      const usedBaseIndices = new Set<number>();
      currentSegments.forEach((curSeg, segIdx) => {
        const segCode = `Sahne ${String(scene.index).padStart(2, "0")} · Bölüm ${String(segIdx + 1).padStart(2, "0")}`;
        const phase = curSeg.visualPhase || `segment-${segIdx + 1}`;
        let matchedBaseIdx = -1;
        if (curSeg.visualPhase) {
          matchedBaseIdx = baselineSegments.findIndex(
            (b, bIdx) => !usedBaseIndices.has(bIdx) && b.visualPhase === curSeg.visualPhase
          );
        }
        if (matchedBaseIdx < 0 && segIdx < baselineSegments.length && !usedBaseIndices.has(segIdx)) {
          matchedBaseIdx = segIdx;
        }

        const segChanges = recentChanges.filter((c) => c.segmentIndex === segIdx);
        const segDelta = segChanges.reduce((sum, c) => sum + (c.deltaSec ?? 0), 0);

        if (matchedBaseIdx < 0) {
          actionsSet.add("ekleme");
          affectedPhasesSet.add(phase);
          segmentFindings.push({
            segmentCode: segCode,
            segmentIndex: segIdx,
            visualPhase: phase,
            status: "added",
            newText: curSeg.text,
            addedTokens: normalizeSentenceTokens(curSeg.text).slice(0, 10),
            removedTokens: [],
            durationDeltaSec: segDelta || undefined,
            note: `Yeni konuşma parçası eklendi; "${phase}" fazı için eşleşen görsel/yazı animasyonu eklenmeli.`,
          });
          return;
        }

        usedBaseIndices.add(matchedBaseIdx);
        const baseSeg = baselineSegments[matchedBaseIdx];
        const textChanged = baseSeg.text.trim() !== curSeg.text.trim();
        const curBullets = parseNarrationWithBullets(curSeg.text).bulletItems.length;
        const baseBullets = parseNarrationWithBullets(baseSeg.text).bulletItems.length;

        if (textChanged) {
          const { addedTokens, removedTokens } = computeAddedRemovedWords(
            baseSeg.text,
            curSeg.text
          );
          const oldConcepts = extractConceptTokens(baseSeg.text);
          const newConcepts = extractConceptTokens(curSeg.text);
          const addedConcepts = newConcepts.filter((c) => !oldConcepts.includes(c));
          const removedConcepts = oldConcepts.filter((c) => !newConcepts.includes(c));

          if (addedConcepts.length > 0 || curBullets > baseBullets || addedTokens.length > removedTokens.length + 2) {
            actionsSet.add("ekleme");
          }
          if (removedConcepts.length > 0 || curBullets < baseBullets || removedTokens.length > addedTokens.length + 2) {
            actionsSet.add("cikarma");
          }
          actionsSet.add("gorsel-revizyon");
          affectedPhasesSet.add(phase);

          const notes: string[] = [];
          if (addedConcepts.length > 0) {
            notes.push(`Yeni kavram/sayı vurgusu (${addedConcepts.join(", ")}) için görsel öğe eklenmesi gerekebilir.`);
          }
          if (removedConcepts.length > 0) {
            notes.push(`Kaldırılan kavram/sayı (${removedConcepts.join(", ")}) varsa sahneden çıkarılmalı.`);
          }
          if (notes.length === 0) {
            notes.push(`Metin güncellendi; "${phase}" fazındaki kelime vurgusu (emphasis) ve ekran yazıları gözden geçirilmeli.`);
          }

          segmentFindings.push({
            segmentCode: segCode,
            segmentIndex: segIdx,
            visualPhase: phase,
            status: "modified",
            oldText: baseSeg.text,
            newText: curSeg.text,
            addedTokens,
            removedTokens,
            durationDeltaSec: Math.abs(segDelta) >= 0.05 ? segDelta : undefined,
            note: notes.join(" "),
          });
        } else if (segChanges.some((c) => c.type === "revoice-segment" || Math.abs(c.deltaSec ?? 0) >= 0.1)) {
          actionsSet.add("zamanlama");
          affectedPhasesSet.add(phase);
          segmentFindings.push({
            segmentCode: segCode,
            segmentIndex: segIdx,
            visualPhase: phase,
            status: "revoiced",
            newText: curSeg.text,
            addedTokens: [],
            removedTokens: [],
            durationDeltaSec: Math.abs(segDelta) >= 0.05 ? segDelta : undefined,
            note: `Ses yeniden üretildi (${Math.abs(segDelta) >= 0.05 ? fmtSignedSec(segDelta) : "aynı süre"}); kelime ve animasyon geçiş zamanlaması ripple ile kaydırıldı.`,
          });
        }
      });

      // Any baseline segments removed?
      baselineSegments.forEach((baseSeg, bIdx) => {
        if (!usedBaseIndices.has(bIdx)) {
          const phase = baseSeg.visualPhase || `segment-${bIdx + 1}`;
          actionsSet.add("cikarma");
          affectedPhasesSet.add(phase);
          segmentFindings.push({
            segmentCode: `Sahne ${String(scene.index).padStart(2, "0")} · Eski Bölüm ${String(bIdx + 1).padStart(2, "0")}`,
            segmentIndex: bIdx,
            visualPhase: phase,
            status: "removed",
            oldText: baseSeg.text,
            addedTokens: [],
            removedTokens: normalizeSentenceTokens(baseSeg.text).slice(0, 10),
            note: `Bu parça konuşma metninden çıkarıldı; "${phase}" görsel fazı veya bekleme süresi sadeleştirilmeli/çıkarılmalı.`,
          });
        }
      });
    } else if (baseline && baseline.narration.trim() !== scene.narration.trim()) {
      const { addedTokens, removedTokens } = computeAddedRemovedWords(
        baseline.narration,
        scene.narration
      );
      if (addedTokens.length > 0) actionsSet.add("ekleme");
      if (removedTokens.length > 0) actionsSet.add("cikarma");
      actionsSet.add("gorsel-revizyon");
      affectedPhasesSet.add(scene.visualPreset);
      segmentFindings.push({
        segmentCode: `Sahne ${String(scene.index).padStart(2, "0")} · Bölüm 01`,
        segmentIndex: 0,
        visualPhase: scene.visualPreset,
        status: "modified",
        oldText: baseline.narration,
        newText: scene.narration,
        addedTokens,
        removedTokens,
        note: "Sahne anlatım metni toplu olarak değiştirildi; görsel fazlar güncel metne göre gözden geçirilmeli.",
      });
    }

    const totalRecentDelta = recentChanges.reduce((sum, c) => sum + (c.deltaSec ?? 0), 0);
    if (
      Math.abs(durationDeltaSec) >= 0.8 ||
      Math.abs(totalRecentDelta) >= 0.1 ||
      recentChanges.some((c) => c.type === "revoice-scene" || c.type === "revoice-segment")
    ) {
      actionsSet.add("zamanlama");
    }

    if (actionsSet.size === 0) {
      actionsSet.add("uyumlu");
    }

    const actions = Array.from(actionsSet);
    const affectedPhases = Array.from(affectedPhasesSet);

    let summaryNote = "Konuşma metni ve animasyon yapısı başlangıç senaryosuyla uyumlu.";
    if (!actions.includes("uyumlu") || actions.length > 1) {
      const parts: string[] = [];
      if (actions.includes("ekleme")) parts.push("yeni metin/kavram için görsel ekleme");
      if (actions.includes("cikarma")) parts.push("çıkarılan ifade için sadeleştirme");
      if (actions.includes("gorsel-revizyon")) parts.push("metin/vurgu revizyonu");
      if (actions.includes("zamanlama")) {
        parts.push(
          `süre farkına göre (${fmtSignedSec(Math.abs(totalRecentDelta) >= 0.05 ? totalRecentDelta : durationDeltaSec)}) zamanlama senkronu`
        );
      }
      summaryNote = `Önerilen aksiyon: ${parts.join(", ")}.`;
    }

    sceneReviews.push({
      sceneId: scene.id,
      sceneIndex: scene.index,
      sceneTitle: scene.title,
      visualPreset: scene.visualPreset,
      startSec: tl?.startSec ?? 0,
      endSec: tl?.endSec ?? currentDurationSec,
      currentDurationSec,
      baselineDurationSec,
      durationDeltaSec,
      actions,
      summaryNote,
      affectedPhases,
      segmentFindings,
      recentChanges,
    });
  }

  const modifiedReviews = sceneReviews.filter(
    (r) => !(r.actions.length === 1 && r.actions[0] === "uyumlu")
  );
  const additionsCount = sceneReviews.filter((r) => r.actions.includes("ekleme")).length;
  const removalsCount = sceneReviews.filter((r) => r.actions.includes("cikarma")).length;
  const visualRevisionsCount = sceneReviews.filter((r) =>
    r.actions.includes("gorsel-revizyon")
  ).length;
  const timingUpdatesCount = sceneReviews.filter((r) =>
    r.actions.includes("zamanlama")
  ).length;

  // Build ready-to-copy AI Studio update prompt
  const promptLines: string[] = [
    "Güncel konuşma metinleri (transkript) ve yeni ses sürelerine göre sahne animasyonlarını (src/utils/videoCanvasRenderer.ts ve src/data/episodePlan.ts) aşağıdaki değişikliklere uyumlu hale getir:",
    "",
    `Genel Durum: Toplam süre ${totalCurrentDur.toFixed(1)} sn (başlangıç: ${totalBaselineDur.toFixed(1)} sn, fark: ${fmtSignedSec(totalCurrentDur - totalBaselineDur)}), genel okuma hızı: ${ttsSpeed.toFixed(2)}x.`,
    "",
  ];

  if (audioChangeLog.length > 0) {
    promptLines.push("Son Ses ve Metin Güncellemeleri (Ripple Edit Kaydı):");
    audioChangeLog.slice(-10).forEach((ch) => {
      const code = `Sahne ${String(ch.sceneIndex).padStart(2, "0")}${typeof ch.segmentIndex === "number" ? ` · Bölüm ${String(ch.segmentIndex + 1).padStart(2, "0")}` : ""}`;
      const deltaStr =
        typeof ch.deltaSec === "number" && Math.abs(ch.deltaSec) >= 0.05
          ? ` | Süre farkı (delta): ${fmtSignedSec(ch.deltaSec)}`
          : "";
      const rippleStr =
        typeof ch.rippleShiftedCount === "number" && ch.rippleShiftedCount > 0
          ? ` | ${ch.rippleShiftedCount} sonraki öğe blok kaydırıldı`
          : "";
      promptLines.push(`- [${code}] ${ch.sceneTitle}${ch.segmentLabel ? ` (${ch.segmentLabel})` : ""}: ${ch.type}${deltaStr}${rippleStr}`);
    });
    promptLines.push("");
  }

  if (modifiedReviews.length === 0) {
    promptLines.push(
      "Tüm sahnelerin konuşma metinleri başlangıç senaryosuyla aynı; yalnız yeni ses süreleri ve segment zamanlamalarıyla animasyon geçiş hızlarının (segmentTimings / phaseProgress) kusursuz hizalanıp hizalanmadığını doğrula."
    );
  } else {
    promptLines.push("İncelenmesi ve Güncellenmesi Gereken Sahneler:");
    for (const rev of modifiedReviews) {
      const presetDesc =
        PRESET_VISUAL_DESCRIPTIONS[rev.visualPreset] || rev.visualPreset;
      promptLines.push(
        `### Sahne ${String(rev.sceneIndex).padStart(2, "0")} — ${rev.sceneTitle} (visualPreset: ${rev.visualPreset})`
      );
      promptLines.push(
        `- Zaman Aralığı: ${rev.startSec.toFixed(1)} sn – ${rev.endSec.toFixed(1)} sn (Süre: ${rev.currentDurationSec.toFixed(1)} sn, Başlangıç farkı: ${fmtSignedSec(rev.durationDeltaSec)})`
      );
      promptLines.push(`- Mevcut Görsel Yapı: ${presetDesc}`);
      promptLines.push(`- Önerilen İşlem: ${rev.summaryNote}`);
      if (rev.affectedPhases.length > 0) {
        promptLines.push(`- Etkilenen Fazlar (visualPhase): ${rev.affectedPhases.join(", ")}`);
      }
      for (const f of rev.segmentFindings) {
        promptLines.push(`  * [${f.segmentCode} · ${f.visualPhase}] (${f.status.toUpperCase()}): ${f.note}`);
        if (f.oldText && f.oldText !== f.newText) {
          promptLines.push(`    Eski Metin: "${f.oldText}"`);
        }
        if (f.newText) {
          promptLines.push(`    Güncel Metin: "${f.newText}"`);
        }
        if (typeof f.durationDeltaSec === "number") {
          promptLines.push(`    Parça Süre Farkı (delta): ${fmtSignedSec(f.durationDeltaSec)}`);
        }
      }
      promptLines.push("");
    }
  }

  promptLines.push("Yapılacak Kurallar:");
  promptLines.push("1. Yukarıdaki her revizyon için yalnızca ilgili visualPreset / visualPhase çizim fonksiyonunda ekleme, çıkarma veya görsel düzeltme yap; değişmeyen sahne animasyonlarını koru.");
  promptLines.push("2. Tüm sahne geçişlerini ve iç animasyon gecikmelerini güncel segmentTimings (startProgress/endProgress) ve yeni ses sürelerine göre senkronize tut.");
  promptLines.push("3. Değişiklik sonrası compile ve lint doğrulaması yap.");

  return {
    generatedAt: Date.now(),
    summary: {
      totalScenes: scenes.length,
      modifiedScenesCount: modifiedReviews.length,
      additionsCount,
      removalsCount,
      visualRevisionsCount,
      timingUpdatesCount,
      totalDurationSec: totalCurrentDur,
      baselineTotalDurationSec: totalBaselineDur,
      totalDeltaSec: totalCurrentDur - totalBaselineDur,
      recentChangeCount: audioChangeLog.length,
    },
    sceneReviews,
    promptText: promptLines.join("\n"),
  };
}
