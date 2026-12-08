import JSZip from "jszip";
import { Mp3Encoder } from "@breezystack/lamejs";

export function getSegmentAudioFilename(
  sceneIndex: number,
  segmentIndexZeroBased: number
): string {
  return `sahne${sceneIndex}-${segmentIndexZeroBased + 1}.mp3`;
}

const LEGACY_STUDIO_AUDIO_RE = /^sahne(\d+)-(\d+)\.mp3$/i;
const CANONICAL_STUDIO_AUDIO_RE =
  /^sahne(\d+)-bölüm(\d+)(?:\s+-\s+([^\x00-\x1f\x7f/\\<>:"|?*]{1,120}))?\.mp3$/i;
const DESCRIPTIVE_STUDIO_AUDIO_RE =
  /^Sahne\s+(\d{1,})\s*[·-]\s*Bölüm\s+(\d{1,})(?:\s+-\s+([^\x00-\x1f\x7f/\\<>:"|?*]{1,120}))?\.mp3$/i;

export function sanitizeAudioFilenameSnippet(
  rawText: string,
  maxSnippetChars = 40
): string {
  const normalizedLines = (rawText || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[•\-–—*]+\s*/, "").trim())
    .filter(Boolean)
    .join(" ");

  const cleaned = normalizedLines
    .replace(/['’‘"“”]/g, "")
    .replace(/[<>:"/\\|?*\x00-\x1F\x7F]+/g, " ")
    .replace(/\.{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  let snippet = cleaned;
  if (cleaned.length > maxSnippetChars) {
    const sliced = cleaned.slice(0, maxSnippetChars);
    const lastSpace = sliced.lastIndexOf(" ");
    snippet = lastSpace >= 28 ? sliced.slice(0, lastSpace) : sliced;
  }
  return snippet
    .replace(/^[.\s,;:!\-]+|[.\s,;:!\-]+$/g, "")
    .replace(/[. ]+$/g, "")
    .trim();
}

export function buildDescriptiveAudioFilename(
  sceneIndex: number,
  segmentIndexZeroBased: number,
  rawText: string,
  maxSnippetChars = 40
): string {
  const padScene = String(Math.max(1, Math.floor(sceneIndex))).padStart(2, "0");
  const padSeg = String(Math.max(1, Math.floor(segmentIndexZeroBased) + 1)).padStart(
    2,
    "0"
  );
  const snippet = sanitizeAudioFilenameSnippet(rawText, maxSnippetChars);

  if (!snippet) {
    return `Sahne ${padScene} - Bölüm ${padSeg}.mp3`;
  }
  return `Sahne ${padScene} - Bölüm ${padSeg} - ${snippet}.mp3`;
}

export function parseAudioSlotFromFilename(filename: string): {
  sceneIndex: number;
  segmentIndexZeroBased: number;
} | null {
  if (!filename) return null;
  const canonical = CANONICAL_STUDIO_AUDIO_RE.exec(filename);
  if (canonical) {
    const sceneIndex = Number(canonical[1]);
    const segOneBased = Number(canonical[2]);
    if (
      Number.isInteger(sceneIndex) &&
      sceneIndex >= 1 &&
      Number.isInteger(segOneBased) &&
      segOneBased >= 1
    ) {
      return { sceneIndex, segmentIndexZeroBased: segOneBased - 1 };
    }
    return null;
  }
  const desc = DESCRIPTIVE_STUDIO_AUDIO_RE.exec(filename);
  if (desc) {
    const sceneIndex = Number(desc[1]);
    const segOneBased = Number(desc[2]);
    if (
      Number.isInteger(sceneIndex) &&
      sceneIndex >= 1 &&
      Number.isInteger(segOneBased) &&
      segOneBased >= 1
    ) {
      return { sceneIndex, segmentIndexZeroBased: segOneBased - 1 };
    }
  }
  const legacy = LEGACY_STUDIO_AUDIO_RE.exec(filename);
  if (legacy) {
    const sceneIndex = Number(legacy[1]);
    const segOneBased = Number(legacy[2]);
    if (
      Number.isInteger(sceneIndex) &&
      sceneIndex >= 1 &&
      Number.isInteger(segOneBased) &&
      segOneBased >= 1
    ) {
      return { sceneIndex, segmentIndexZeroBased: segOneBased - 1 };
    }
    return null;
  }
  return null;
}

export function isValidStudioAudioFilename(filename: string): boolean {
  if (
    !filename ||
    filename.length > 180 ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    /[<>:"|?*\x00-\x1f\x7f]/.test(filename) ||
    /[. ]\.mp3$/i.test(filename)
  ) {
    return false;
  }
  return parseAudioSlotFromFilename(filename) !== null;
}

export function remapAudioFilenameSlot(
  currentFilename: string,
  targetSceneIndex: number,
  targetSegmentIndexZeroBased: number,
  fallbackText = ""
): string {
  const padScene = String(Math.max(1, Math.floor(targetSceneIndex))).padStart(
    2,
    "0"
  );
  const padSeg = String(
    Math.max(1, Math.floor(targetSegmentIndexZeroBased) + 1)
  ).padStart(2, "0");
  const canonical = CANONICAL_STUDIO_AUDIO_RE.exec(currentFilename);
  const desc = canonical ? null : DESCRIPTIVE_STUDIO_AUDIO_RE.exec(currentFilename);
  const rawSnippet = canonical?.[3]?.trim() || desc?.[3]?.trim() || "";
  if (rawSnippet) {
    const cleanSnippet = sanitizeAudioFilenameSnippet(rawSnippet, 40);
    if (cleanSnippet) {
      return `Sahne ${padScene} - Bölüm ${padSeg} - ${cleanSnippet}.mp3`;
    }
  }
  if (fallbackText.trim()) {
    return buildDescriptiveAudioFilename(
      targetSceneIndex,
      targetSegmentIndexZeroBased,
      fallbackText
    );
  }
  return `Sahne ${padScene} - Bölüm ${padSeg}.mp3`;
}

const DESCRIPTIVE_STUDIO_VIDEO_RE =
  /^Sahne\s+(\d{1,})\s*[·-]\s*Bölüm\s+(\d{1,})(?:\s+-\s+([^\x00-\x1f\x7f/\\<>:"|?*]{1,120}))?(\s+\(Sessiz\))?\.mp4$/i;
const LEGACY_SEGMENT_VIDEO_RE =
  /^sahne-(\d+)-bolum-(\d+)-9x16(-sessiz)?\.mp4$/i;
const SCENE_VIDEO_RE =
  /^(?:Sahne\s+(\d{1,})\s*-\s*Video\s+9x16(\s+\(Sessiz\))?|sahne-(\d+)-video-9x16(-sessiz)?)\.mp4$/i;

export function buildDescriptiveVideoFilename(
  sceneIndex: number,
  segmentIndexZeroBased: number,
  rawText: string,
  silent = false,
  maxSnippetChars = 40
): string {
  const padScene = String(Math.max(1, Math.floor(sceneIndex))).padStart(2, "0");
  const padSeg = String(Math.max(1, Math.floor(segmentIndexZeroBased) + 1)).padStart(
    2,
    "0"
  );
  const snippet = sanitizeAudioFilenameSnippet(rawText, maxSnippetChars);
  const silentSuffix = silent ? " (Sessiz)" : "";
  if (!snippet) {
    return `Sahne ${padScene} - Bölüm ${padSeg}${silentSuffix}.mp4`;
  }
  return `Sahne ${padScene} - Bölüm ${padSeg} - ${snippet}${silentSuffix}.mp4`;
}

export function buildSceneVideoFilename(
  sceneIndex: number,
  silent = false
): string {
  const padScene = String(Math.max(1, Math.floor(sceneIndex))).padStart(2, "0");
  return `Sahne ${padScene} - Video 9x16${silent ? " (Sessiz)" : ""}.mp4`;
}

export type ParsedVideoSlot =
  | {
      kind: "segment";
      sceneIndex: number;
      segmentIndexZeroBased: number;
      silent: boolean;
    }
  | { kind: "scene"; sceneIndex: number; silent: boolean }
  | { kind: "full"; silent: boolean };

export function parseVideoSlotFromFilename(
  filename: string
): ParsedVideoSlot | null {
  if (!filename) return null;
  const silent = /(?:\(Sessiz\)|-sessiz)\.mp4$/i.test(filename);
  const segMatch =
    DESCRIPTIVE_STUDIO_VIDEO_RE.exec(filename) ||
    LEGACY_SEGMENT_VIDEO_RE.exec(filename);
  if (segMatch) {
    const sceneIndex = Number(segMatch[1]);
    const segOneBased = Number(segMatch[2]);
    if (
      Number.isInteger(sceneIndex) &&
      sceneIndex >= 1 &&
      Number.isInteger(segOneBased) &&
      segOneBased >= 1
    ) {
      return {
        kind: "segment",
        sceneIndex,
        segmentIndexZeroBased: segOneBased - 1,
        silent,
      };
    }
    return null;
  }
  const sceneMatch = SCENE_VIDEO_RE.exec(filename);
  if (sceneMatch) {
    const sceneIndex = Number(sceneMatch[1] || sceneMatch[3]);
    if (Number.isInteger(sceneIndex) && sceneIndex >= 1) {
      return { kind: "scene", sceneIndex, silent };
    }
    return null;
  }
  if (/^allah-bu-ornekle-ne-demek-istedi-9x16(?:-sessiz)?\.mp4$/i.test(filename)) {
    return { kind: "full", silent };
  }
  return null;
}

export function sortPreferredSlotFilenames(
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

export function sortPreferredVideoFilenames(
  candidates: string[],
  preferredFilename?: string
): string[] {
  return [...candidates].sort((a, b) => {
    if (preferredFilename) {
      if (a === preferredFilename) return -1;
      if (b === preferredFilename) return 1;
    }
    const aSilent = /(?:\(Sessiz\)|-sessiz)\.mp4$/i.test(a);
    const bSilent = /(?:\(Sessiz\)|-sessiz)\.mp4$/i.test(b);
    if (aSilent !== bSilent) return aSilent ? 1 : -1;
    const aCanon = /^Sahne \d{2} - Bölüm \d{2}/.test(a);
    const bCanon = /^Sahne \d{2} - Bölüm \d{2}/.test(b);
    if (aCanon !== bCanon) return aCanon ? -1 : 1;
    return a.localeCompare(b);
  });
}

function scaleFloat32ToInt16(channel: Float32Array): Int16Array {
  const out = new Int16Array(channel.length);
  for (let i = 0; i < channel.length; i++) {
    const s = Math.max(-1, Math.min(1, channel[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

export function encodeInt16PcmToMp3(
  left16: Int16Array,
  right16: Int16Array | null,
  sampleRate: number,
  kbps = 128
): Uint8Array {
  const channels = right16 ? 2 : 1;
  const encoder = new Mp3Encoder(channels, sampleRate, kbps);
  const blockSize = 1152;
  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  for (let i = 0; i < left16.length; i += blockSize) {
    const leftChunk = left16.subarray(i, i + blockSize);
    const mp3Buf =
      channels === 2 && right16
        ? encoder.encodeBuffer(leftChunk, right16.subarray(i, i + blockSize))
        : encoder.encodeBuffer(leftChunk);
    if (mp3Buf.length > 0) {
      const u8 = new Uint8Array(mp3Buf.buffer, mp3Buf.byteOffset, mp3Buf.byteLength);
      chunks.push(u8.slice());
      totalLen += u8.byteLength;
    }
  }

  const tail = encoder.flush();
  if (tail.length > 0) {
    const u8 = new Uint8Array(tail.buffer, tail.byteOffset, tail.byteLength);
    chunks.push(u8.slice());
    totalLen += u8.byteLength;
  }

  const result = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export function encodeAudioBufferToMp3(
  audioBuffer: AudioBuffer,
  kbps = 128
): Uint8Array {
  const channels = Math.min(2, Math.max(1, audioBuffer.numberOfChannels));
  const sampleRate = Math.max(8000, Math.round(audioBuffer.sampleRate || 24000));
  const left16 = scaleFloat32ToInt16(audioBuffer.getChannelData(0));
  const right16 =
    channels === 2 ? scaleFloat32ToInt16(audioBuffer.getChannelData(1)) : null;
  return encodeInt16PcmToMp3(left16, right16, sampleRate, kbps);
}

export async function encodePcm16WavToMp3(
  wavBytes: Uint8Array,
  audioCtx?: AudioContext,
  kbps = 128
): Promise<Uint8Array> {
  if (
    wavBytes.byteLength > 44 &&
    wavBytes[0] === 0x52 &&
    wavBytes[1] === 0x49 &&
    wavBytes[2] === 0x46 &&
    wavBytes[3] === 0x46
  ) {
    const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, 44);
    const audioFormat = view.getUint16(20, true);
    const numChannels = view.getUint16(22, true);
    const sampleRate = view.getUint32(24, true) || 24000;
    const bitsPerSample = view.getUint16(34, true);

    if (audioFormat === 1 && bitsPerSample === 16 && (numChannels === 1 || numChannels === 2)) {
      const pcmByteLen = wavBytes.byteLength - 44;
      const frameCount = Math.floor(pcmByteLen / (numChannels * 2));
      const pcmView = new DataView(
        wavBytes.buffer,
        wavBytes.byteOffset + 44,
        frameCount * numChannels * 2
      );

      if (numChannels === 1) {
        const left = new Int16Array(frameCount);
        for (let i = 0; i < frameCount; i++) {
          left[i] = pcmView.getInt16(i * 2, true);
        }
        return encodeInt16PcmToMp3(left, null, sampleRate, kbps);
      } else {
        const left = new Int16Array(frameCount);
        const right = new Int16Array(frameCount);
        for (let i = 0; i < frameCount; i++) {
          left[i] = pcmView.getInt16(i * 4, true);
          right[i] = pcmView.getInt16(i * 4 + 2, true);
        }
        return encodeInt16PcmToMp3(left, right, sampleRate, kbps);
      }
    }
  }

  if (audioCtx) {
    const decoded = await audioCtx.decodeAudioData(wavBytes.slice().buffer);
    return encodeAudioBufferToMp3(decoded, kbps);
  }

  throw new Error("Geçersiz WAV verisi MP3 formatına dönüştürülemedi.");
}

export interface ZipAudioEntry {
  filename: string;
  mp3Bytes: Uint8Array;
}

export async function buildAndDownloadAudioZip(
  entries: ZipAudioEntry[],
  zipFilename = "sekar-sesler-mp3.zip"
): Promise<void> {
  const zip = new JSZip();
  for (const entry of entries) {
    zip.file(entry.filename, entry.mp3Bytes, { binary: true });
  }
  const blob = await zip.generateAsync({
    type: "blob",
    compression: "STORE",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = zipFilename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
