import {
  parseNarrationWithBullets,
  TimedWordSpan,
} from "../data/episodePlan";
import type {
  SceneAudioAsset,
  TimelineEntry,
} from "../hooks/useVideoStudio";
import { getSceneSegmentTimings } from "../hooks/useVideoStudio";

export function formatSrtTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const totalMs = Math.round(safe * 1000);
  const hrs = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = "text/plain;charset=utf-8"
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

interface SrtCue {
  startSec: number;
  endSec: number;
  text: string;
}

function wrapSubtitleLines(text: string, maxCharsPerLine = 42): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";

  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxCharsPerLine) {
      current = `${current} ${w}`;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);

  if (lines.length <= 2) {
    return lines.join("\n");
  }

  const joined = words.join(" ");
  const mid = Math.floor(joined.length / 2);
  let bestSplit = -1;
  let bestDist = Infinity;
  for (let i = 0; i < joined.length; i++) {
    if (joined[i] === " ") {
      const dist = Math.abs(i - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestSplit = i;
      }
    }
  }
  if (bestSplit > 0) {
    return `${joined.slice(0, bestSplit)}\n${joined.slice(bestSplit + 1)}`;
  }
  return lines.join("\n");
}

function splitTextIntoSubtitleChunks(
  rawText: string,
  maxChunkChars = 78
): string[] {
  const cleaned = parseNarrationWithBullets(rawText)
    .spokenText.replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];

  const sentences = cleaned
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];

  for (const sentence of sentences) {
    if (sentence.length <= maxChunkChars) {
      chunks.push(sentence);
      continue;
    }

    const clauses = sentence
      .split(/(?<=[,;:])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);

    let buffer = "";
    const flushBuffer = () => {
      if (buffer.trim()) {
        chunks.push(buffer.trim());
        buffer = "";
      }
    };

    for (const clause of clauses) {
      if (clause.length <= maxChunkChars) {
        if (!buffer) {
          buffer = clause;
        } else if (buffer.length + 1 + clause.length <= maxChunkChars) {
          buffer = `${buffer} ${clause}`;
        } else {
          flushBuffer();
          buffer = clause;
        }
      } else {
        flushBuffer();
        const words = clause.split(/\s+/).filter(Boolean);
        let wordLine = "";
        for (const word of words) {
          if (!wordLine) {
            wordLine = word;
          } else if (wordLine.length + 1 + word.length <= maxChunkChars) {
            wordLine = `${wordLine} ${word}`;
          } else {
            chunks.push(wordLine);
            wordLine = word;
          }
        }
        if (wordLine) chunks.push(wordLine);
      }
    }
    flushBuffer();
  }

  return chunks;
}

function buildCuesForWindow(opts: {
  rawText: string;
  startSec: number;
  endSec: number;
  wordTimings?: TimedWordSpan[];
}): SrtCue[] {
  const chunks = splitTextIntoSubtitleChunks(opts.rawText);
  if (chunks.length === 0) return [];

  const segStart = Math.max(0, opts.startSec);
  const segEnd = Math.max(segStart + 0.25, opts.endSec);
  const segDur = segEnd - segStart;

  const words = opts.wordTimings?.filter((w) => w && w.word.trim().length > 0);
  const firstRatio =
    words && words.length > 0 && typeof words[0].startRatio === "number"
      ? Math.max(0, Math.min(0.95, words[0].startRatio))
      : 0;
  const lastRatio =
    words &&
    words.length > 0 &&
    typeof words[words.length - 1].endRatio === "number"
      ? Math.max(firstRatio + 0.02, Math.min(1, words[words.length - 1].endRatio!))
      : 1;

  const activeStart = segStart + firstRatio * segDur;
  const activeEnd = Math.max(activeStart + 0.25, segStart + lastRatio * segDur);
  const activeSpan = activeEnd - activeStart;

  const flatRawWords = chunks.flatMap((c) => c.split(/\s+/).filter(Boolean));
  if (words && words.length === flatRawWords.length && words.length > 0) {
    const cues: SrtCue[] = [];
    let wordCursor = 0;
    for (const chunk of chunks) {
      const count = chunk.split(/\s+/).filter(Boolean).length;
      const firstWord = words[wordCursor];
      const lastWord = words[Math.min(words.length - 1, wordCursor + count - 1)];
      wordCursor += count;
      const r0 = typeof firstWord.startRatio === "number" ? firstWord.startRatio : 0;
      const r1 = typeof lastWord.endRatio === "number" ? lastWord.endRatio : 1;
      const cStart = segStart + Math.max(0, Math.min(1, r0)) * segDur;
      const cEnd = Math.max(
        cStart + 0.25,
        segStart + Math.max(0, Math.min(1, r1)) * segDur
      );
      cues.push({
        startSec: cStart,
        endSec: cEnd,
        text: wrapSubtitleLines(chunk),
      });
    }
    return cues;
  }

  const weights = chunks.map((c) => Math.max(1, c.replace(/\s+/g, "").length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const cues: SrtCue[] = [];
  let acc = 0;
  for (let i = 0; i < chunks.length; i++) {
    const w = weights[i];
    const cStart = activeStart + (acc / totalWeight) * activeSpan;
    acc += w;
    const cEnd =
      i === chunks.length - 1
        ? activeEnd
        : activeStart + (acc / totalWeight) * activeSpan;
    cues.push({
      startSec: cStart,
      endSec: Math.max(cStart + 0.25, cEnd),
      text: wrapSubtitleLines(chunks[i]),
    });
  }
  return cues;
}

function formatCuesAsSrt(rawCues: SrtCue[]): string {
  if (rawCues.length === 0) return "";

  const normalized: SrtCue[] = [];
  let prevEndMs = 0;

  for (let i = 0; i < rawCues.length; i++) {
    const cue = rawCues[i];
    const startMs = Math.max(prevEndMs, Math.round(cue.startSec * 1000));
    let endMs = Math.max(startMs + 250, Math.round(cue.endSec * 1000));
    if (i < rawCues.length - 1) {
      const nextStartMs = Math.round(rawCues[i + 1].startSec * 1000);
      if (nextStartMs > startMs + 250 && endMs > nextStartMs) {
        endMs = nextStartMs;
      }
    }
    prevEndMs = endMs;
    normalized.push({
      startSec: startMs / 1000,
      endSec: endMs / 1000,
      text: cue.text,
    });
  }

  return (
    normalized
      .map(
        (cue, idx) =>
          `${idx + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text}`
      )
      .join("\n\n") + "\n"
  );
}

function collectSceneSrtCues(
  entry: TimelineEntry,
  asset?: SceneAudioAsset,
  globalTtsSpeed?: number
): SrtCue[] {
  const { scene, startSec, endSec, durationSec } = entry;
  const spans = getSceneSegmentTimings(scene, asset, globalTtsSpeed);

  if (scene.segments && scene.segments.length > 0) {
    const cues: SrtCue[] = [];
    scene.segments.forEach((seg, segIdx) => {
      const span = spans?.[segIdx];
      const startProgress = span
        ? span.startProgress
        : segIdx / scene.segments!.length;
      const endProgress = span
        ? span.endProgress
        : (segIdx + 1) / scene.segments!.length;
      const segStart = startSec + startProgress * durationSec;
      const segEnd = startSec + Math.max(startProgress, endProgress) * durationSec;
      cues.push(
        ...buildCuesForWindow({
          rawText: seg.text,
          startSec: segStart,
          endSec: segEnd,
          wordTimings: span?.wordTimings,
        })
      );
    });
    return cues;
  }

  return buildCuesForWindow({
    rawText: scene.narration,
    startSec,
    endSec,
    wordTimings: asset?.alignmentWords,
  });
}

export function buildProjectSrt(
  timeline: TimelineEntry[],
  audioAssets: Record<string, SceneAudioAsset>,
  globalTtsSpeed?: number
): string {
  const allCues = timeline.flatMap((entry) =>
    collectSceneSrtCues(entry, audioAssets[entry.scene.id], globalTtsSpeed)
  );
  return formatCuesAsSrt(allCues);
}

export function buildSceneSrt(
  entry: TimelineEntry,
  asset?: SceneAudioAsset,
  globalTtsSpeed?: number
): string {
  return formatCuesAsSrt(collectSceneSrtCues(entry, asset, globalTtsSpeed));
}

export function buildSegmentSrt(opts: {
  entry: TimelineEntry;
  segmentIndex: number;
  hasSegmentsArray: boolean;
  text: string;
  startSec: number;
  endSec: number;
  asset?: SceneAudioAsset;
  globalTtsSpeed?: number;
}): string {
  const spans = getSceneSegmentTimings(
    opts.entry.scene,
    opts.asset,
    opts.globalTtsSpeed
  );
  const span = opts.hasSegmentsArray ? spans?.[opts.segmentIndex] : undefined;
  const wordTimings = opts.hasSegmentsArray
    ? span?.wordTimings
    : opts.asset?.alignmentWords;

  const cues = buildCuesForWindow({
    rawText: opts.text,
    startSec: opts.startSec,
    endSec: opts.endSec,
    wordTimings,
  });
  return formatCuesAsSrt(cues);
}
