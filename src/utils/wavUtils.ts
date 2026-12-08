export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Concatenates multiple PCM WAV files (44-byte RIFF header, mono, 16-bit PCM)
 * by stripping the 44-byte header from clips after the first and updating RIFF/data chunk sizes.
 */
export function concatenateWavBuffers(wavClips: Uint8Array[]): Blob {
  if (wavClips.length === 0) {
    return new Blob([], { type: "audio/wav" });
  }
  if (wavClips.length === 1) {
    return new Blob([wavClips[0].slice().buffer], { type: "audio/wav" });
  }

  const header = wavClips[0].slice(0, 44);
  const pcmParts = wavClips.map((clip) => clip.slice(44));
  const totalPcmBytes = pcmParts.reduce((sum, part) => sum + part.byteLength, 0);

  const merged = new Uint8Array(44 + totalPcmBytes);
  merged.set(header, 0);

  let offset = 44;
  for (const part of pcmParts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }

  const view = new DataView(merged.buffer);
  // ChunkSize = 36 + Subchunk2Size
  view.setUint32(4, 36 + totalPcmBytes, true);
  // Subchunk2Size = total PCM bytes
  view.setUint32(40, totalPcmBytes, true);

  return new Blob([merged.buffer], { type: "audio/wav" });
}

export function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export interface WavSegmentInput {
  wavBytes: Uint8Array;
  gainMultiplier: number;
  pauseBeforeSec?: number;
  pauseAfterSec?: number;
  compactInternalPauses?: boolean;
}

export interface StitchedWavSpan {
  startSec: number;
  endSec: number;
  trimStartSec: number;
  trimmedRawDurSec: number;
}

export interface StitchedWavResult {
  mergedWav: Uint8Array;
  spans: StitchedWavSpan[];
  totalSec: number;
}

function resamplePcm16Mono(
  pcmBytes: Uint8Array,
  fromRate: number,
  toRate: number
): Uint8Array {
  if (fromRate === toRate || fromRate <= 0 || toRate <= 0) return pcmBytes;
  const srcCount = Math.floor(pcmBytes.byteLength / 2);
  if (srcCount <= 1) return pcmBytes;
  const dstCount = Math.max(1, Math.round((srcCount * toRate) / fromRate));
  const srcView = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, srcCount * 2);
  const outBytes = new Uint8Array(dstCount * 2);
  const dstView = new DataView(outBytes.buffer);
  const ratio = (srcCount - 1) / Math.max(1, dstCount - 1);

  for (let i = 0; i < dstCount; i++) {
    const pos = i * ratio;
    const idx0 = Math.floor(pos);
    const idx1 = Math.min(srcCount - 1, idx0 + 1);
    const frac = pos - idx0;
    const s0 = srcView.getInt16(idx0 * 2, true);
    const s1 = srcView.getInt16(idx1 * 2, true);
    const sample = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac)));
    dstView.setInt16(i * 2, sample, true);
  }
  return outBytes;
}

function compactLongSilencesInPcm(
  pcmBytes: Uint8Array,
  sampleRate: number
): Uint8Array {
  const totalSamples = Math.floor(pcmBytes.byteLength / 2);
  if (totalSamples === 0) return pcmBytes;

  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, totalSamples * 2);
  const gapThreshold = 220;
  const minLongSilenceSamples = Math.round(sampleRate * 0.08);
  const keepEdgeSamples = Math.round(sampleRate * 0.022);
  const xfadeSamples = Math.min(keepEdgeSamples, Math.round(sampleRate * 0.006));

  const outSamples: number[] = [];
  let i = 0;

  while (i < totalSamples) {
    const s = view.getInt16(i * 2, true);
    if (Math.abs(s) >= gapThreshold) {
      outSamples.push(s);
      i++;
      continue;
    }

    const runStart = i;
    while (i < totalSamples && Math.abs(view.getInt16(i * 2, true)) < gapThreshold) {
      i++;
    }
    const runEnd = i;
    const runLen = runEnd - runStart;

    if (runLen <= minLongSilenceSamples || runLen <= keepEdgeSamples * 2) {
      for (let k = runStart; k < runEnd; k++) {
        outSamples.push(view.getInt16(k * 2, true));
      }
      continue;
    }

    const preEnd = runStart + keepEdgeSamples - xfadeSamples;
    for (let k = runStart; k < preEnd; k++) {
      outSamples.push(view.getInt16(k * 2, true));
    }

    for (let k = 0; k < xfadeSamples; k++) {
      const a = view.getInt16((preEnd + k) * 2, true);
      const b = view.getInt16((runEnd - keepEdgeSamples + k) * 2, true);
      const t = (k + 1) / (xfadeSamples + 1);
      outSamples.push(Math.round(a * (1 - t) + b * t));
    }

    for (let k = runEnd - keepEdgeSamples + xfadeSamples; k < runEnd; k++) {
      outSamples.push(view.getInt16(k * 2, true));
    }
  }

  const outBytes = new Uint8Array(outSamples.length * 2);
  const outView = new DataView(outBytes.buffer);
  for (let k = 0; k < outSamples.length; k++) {
    outView.setInt16(k * 2, outSamples[k], true);
  }
  return outBytes;
}

interface ProcessedSegmentPcm {
  finalPcm: Uint8Array;
  trimStartSec: number;
  trimmedRawDurSec: number;
}

function processSegmentToPcm(
  seg: WavSegmentInput,
  targetSampleRate: number
): ProcessedSegmentPcm {
  const raw = seg.wavBytes;
  if (raw.byteLength <= 44) {
    return {
      finalPcm: new Uint8Array(0),
      trimStartSec: 0,
      trimmedRawDurSec: 0,
    };
  }
  const segHeaderView = new DataView(
    raw.buffer,
    raw.byteOffset,
    Math.min(44, raw.byteLength)
  );
  const segSampleRate =
    raw.byteLength >= 28
      ? segHeaderView.getUint32(24, true) || targetSampleRate
      : targetSampleRate;
  const pcmLen = Math.max(0, raw.byteLength - 44);
  const sampleCount = Math.floor(pcmLen / 2);
  if (sampleCount === 0) {
    return {
      finalPcm: new Uint8Array(0),
      trimStartSec: 0,
      trimmedRawDurSec: 0,
    };
  }
  const srcView = new DataView(raw.buffer, raw.byteOffset + 44, sampleCount * 2);

  // Detect actual speech onset/offset so TTS leading/trailing dead silence doesn't shift visual cues
  const silenceThreshold = 240; // ~ -42 dBFS
  let firstActive = 0;
  let lastActive = sampleCount - 1;
  while (
    firstActive < sampleCount &&
    Math.abs(srcView.getInt16(firstActive * 2, true)) < silenceThreshold
  ) {
    firstActive++;
  }
  while (
    lastActive > firstActive &&
    Math.abs(srcView.getInt16(lastActive * 2, true)) < silenceThreshold
  ) {
    lastActive--;
  }

  // If clip is pure silence (e.g., an unvoiced sibling placeholder), preserve full duration without trimming to 1 sample
  const isPureSilence = firstActive >= sampleCount;
  const leadPad = Math.round(segSampleRate * 0.035);
  const trailPad = Math.round(segSampleRate * 0.05);
  const trimStart = isPureSilence ? 0 : Math.max(0, firstActive - leadPad);
  const trimEnd = isPureSilence
    ? sampleCount
    : Math.min(sampleCount, lastActive + 1 + trailPad);
  const trimmedCount = Math.max(1, trimEnd - trimStart);
  const fadeSamples = isPureSilence
    ? 0
    : Math.min(Math.round(segSampleRate * 0.008), Math.floor(trimmedCount / 4));

  const scaledPcm = new Uint8Array(trimmedCount * 2);
  const dstView = new DataView(scaledPcm.buffer);
  const gain = seg.gainMultiplier;

  for (let i = 0; i < trimmedCount; i++) {
    const s = srcView.getInt16((trimStart + i) * 2, true);
    let env = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) env = i / fadeSamples;
      else if (i >= trimmedCount - fadeSamples) env = (trimmedCount - 1 - i) / fadeSamples;
    }
    const clamped = Math.max(-32768, Math.min(32767, Math.round(s * gain * env)));
    dstView.setInt16(i * 2, clamped, true);
  }

  const normalizedRatePcm =
    segSampleRate !== targetSampleRate
      ? resamplePcm16Mono(scaledPcm, segSampleRate, targetSampleRate)
      : scaledPcm;

  const finalPcm =
    seg.compactInternalPauses && !isPureSilence
      ? compactLongSilencesInPcm(normalizedRatePcm, targetSampleRate)
      : normalizedRatePcm;

  return {
    finalPcm,
    trimStartSec: trimStart / segSampleRate,
    trimmedRawDurSec: trimmedCount / segSampleRate,
  };
}

export function createSilenceWav(durationSec: number, sampleRate = 24000): Uint8Array {
  const safeRate = Math.max(8000, Math.round(sampleRate || 24000));
  const safeDur = Math.max(0.05, Number.isFinite(durationSec) ? durationSec : 1);
  const sampleCount = Math.max(1, Math.round(safeRate * safeDur));
  const dataSize = sampleCount * 2;
  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer);

  wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  view.setUint32(4, 36 + dataSize, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  view.setUint32(40, dataSize, true);
  return wav;
}

/**
 * Stitches multiple 16-bit mono PCM WAV clips with per-segment RMS gain normalization,
 * configurable inter-segment breath pauses, and optional trailing scene padding.
 */
export function stitchSegmentedWavs(
  segments: WavSegmentInput[],
  pauseSec = 0.22,
  trailingPauseSec = 0
): StitchedWavResult {
  if (segments.length === 0) {
    return { mergedWav: new Uint8Array(0), spans: [], totalSec: 0 };
  }

  const firstView = new DataView(
    segments[0].wavBytes.buffer,
    segments[0].wavBytes.byteOffset,
    segments[0].wavBytes.byteLength
  );
  const sampleRate = firstView.getUint32(24, true) || 24000;
  const numChannels = firstView.getUint16(22, true) || 1;
  const bytesPerSample = 2 * numChannels;
  const bytesPerSec = sampleRate * bytesPerSample;

  const processedParts: Uint8Array[] = [];
  const spans: StitchedWavSpan[] = [];
  let cursorBytes = 0;

  segments.forEach((seg, idx) => {
    const processed = processSegmentToPcm(seg, sampleRate);

    const leadSilenceSec = Math.max(0, seg.pauseBeforeSec ?? 0);
    if (leadSilenceSec > 0) {
      const leadBytes = Math.round(sampleRate * leadSilenceSec) * numChannels * 2;
      if (leadBytes > 0) {
        processedParts.push(new Uint8Array(leadBytes));
        cursorBytes += leadBytes;
      }
    }

    const startSec = cursorBytes / bytesPerSec;
    cursorBytes += processed.finalPcm.byteLength;
    const endSec = cursorBytes / bytesPerSec;
    spans.push({
      startSec,
      endSec,
      trimStartSec: processed.trimStartSec,
      trimmedRawDurSec: processed.trimmedRawDurSec,
    });
    processedParts.push(processed.finalPcm);

    if (idx < segments.length - 1) {
      const gapSec = Math.max(0, seg.pauseAfterSec ?? pauseSec);
      const gapBytes = Math.round(sampleRate * gapSec) * numChannels * 2;
      if (gapBytes > 0) {
        processedParts.push(new Uint8Array(gapBytes));
        cursorBytes += gapBytes;
      }
    }
  });

  if (trailingPauseSec > 0) {
    const tailBytes = Math.round(sampleRate * trailingPauseSec) * numChannels * 2;
    if (tailBytes > 0) {
      processedParts.push(new Uint8Array(tailBytes));
      cursorBytes += tailBytes;
    }
  }

  const merged = new Uint8Array(44 + cursorBytes);
  merged.set(segments[0].wavBytes.slice(0, 44), 0);

  let writeOffset = 44;
  for (const part of processedParts) {
    merged.set(part, writeOffset);
    writeOffset += part.byteLength;
  }

  const outView = new DataView(merged.buffer);
  outView.setUint32(4, 36 + cursorBytes, true);
  outView.setUint32(40, cursorBytes, true);

  return {
    mergedWav: merged,
    spans,
    totalSec: cursorBytes / bytesPerSec,
  };
}

export interface ReplaceSegmentInMergedWavResult {
  mergedWav: Uint8Array;
  newSpeechStartSec: number;
  newSpeechEndSec: number;
  deltaSec: number;
  totalSec: number;
  trimStartSec: number;
  trimmedRawDurSec: number;
}

/**
 * Replaces ONLY the PCM byte slice [oldStartSec, oldEndSec] of an existing merged scene WAV
 * with newly processed single-segment PCM audio, leaving all sibling prefix/suffix audio bytes untouched.
 * Returns exact speech boundaries and deltaSec for block-shifting (ripple editing) subsequent cues.
 */
export function replaceSegmentInMergedWav(params: {
  existingMergedWav: Uint8Array;
  oldStartSec: number;
  oldEndSec: number;
  newSegInput: WavSegmentInput;
}): ReplaceSegmentInMergedWavResult {
  const { existingMergedWav, oldStartSec, oldEndSec, newSegInput } = params;

  if (existingMergedWav.byteLength <= 44) {
    const stitched = stitchSegmentedWavs(
      [newSegInput],
      newSegInput.pauseAfterSec ?? 0.45,
      newSegInput.pauseAfterSec ?? 0
    );
    const sp = stitched.spans[0] ?? {
      startSec: 0,
      endSec: stitched.totalSec,
      trimStartSec: 0,
      trimmedRawDurSec: stitched.totalSec,
    };
    return {
      mergedWav: stitched.mergedWav,
      newSpeechStartSec: sp.startSec,
      newSpeechEndSec: sp.endSec,
      deltaSec: sp.endSec - Math.max(0, oldEndSec - oldStartSec),
      totalSec: stitched.totalSec,
      trimStartSec: sp.trimStartSec,
      trimmedRawDurSec: sp.trimmedRawDurSec,
    };
  }

  const headerView = new DataView(
    existingMergedWav.buffer,
    existingMergedWav.byteOffset,
    44
  );
  const sampleRate = headerView.getUint32(24, true) || 24000;
  const numChannels = headerView.getUint16(22, true) || 1;
  const bitsPerSample = headerView.getUint16(34, true) || 16;
  const bytesPerSampleFrame = Math.max(1, numChannels * (bitsPerSample / 8));
  const bytesPerSec = sampleRate * bytesPerSampleFrame;
  const totalOldPcmBytes = Math.max(0, existingMergedWav.byteLength - 44);
  const totalOldFrames = Math.floor(totalOldPcmBytes / bytesPerSampleFrame);

  const startFrame = Math.max(
    0,
    Math.min(totalOldFrames, Math.round(Math.max(0, oldStartSec) * sampleRate))
  );
  const endFrame = Math.max(
    startFrame,
    Math.min(totalOldFrames, Math.round(Math.max(0, oldEndSec) * sampleRate))
  );

  const oldStartByte = startFrame * bytesPerSampleFrame;
  const oldEndByte = endFrame * bytesPerSampleFrame;

  const prefixPcm = existingMergedWav.subarray(44, 44 + oldStartByte);
  const suffixPcm = existingMergedWav.subarray(44 + oldEndByte);

  const processed = processSegmentToPcm(newSegInput, sampleRate);
  const newPcm = processed.finalPcm;

  const totalNewPcmBytes =
    prefixPcm.byteLength + newPcm.byteLength + suffixPcm.byteLength;
  const mergedWav = new Uint8Array(44 + totalNewPcmBytes);
  mergedWav.set(existingMergedWav.subarray(0, 44), 0);
  mergedWav.set(prefixPcm, 44);
  mergedWav.set(newPcm, 44 + prefixPcm.byteLength);
  mergedWav.set(suffixPcm, 44 + prefixPcm.byteLength + newPcm.byteLength);

  const outView = new DataView(mergedWav.buffer);
  outView.setUint32(4, 36 + totalNewPcmBytes, true);
  outView.setUint32(40, totalNewPcmBytes, true);

  const newSpeechStartSec = prefixPcm.byteLength / bytesPerSec;
  const newSpeechEndSec =
    (prefixPcm.byteLength + newPcm.byteLength) / bytesPerSec;
  const alignedOldEndSec = oldEndByte / bytesPerSec;
  const deltaSec = newSpeechEndSec - alignedOldEndSec;

  return {
    mergedWav,
    newSpeechStartSec,
    newSpeechEndSec,
    deltaSec,
    totalSec: totalNewPcmBytes / bytesPerSec,
    trimStartSec: processed.trimStartSec,
    trimmedRawDurSec: processed.trimmedRawDurSec,
  };
}

/**
 * Converts a decoded Web Audio API AudioBuffer to a 16-bit mono PCM WAV Uint8Array.
 */
export function audioBufferToPcm16Wav(audioBuffer: AudioBuffer): Uint8Array {
  const numChannels = Math.max(1, audioBuffer.numberOfChannels);
  const sampleRate = Math.max(8000, Math.round(audioBuffer.sampleRate || 24000));
  const length = audioBuffer.length;
  const dataSize = length * 2;
  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer);

  // RIFF header
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  view.setUint32(4, 36 + dataSize, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  wav.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (let c = 0; c < numChannels; c++) {
      sum += channels[c][i];
    }
    const sample = Math.max(-1, Math.min(1, sum / numChannels));
    const int16 = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
    view.setInt16(44 + i * 2, int16, true);
  }

  return wav;
}

/**
 * Slices a 16-bit PCM WAV buffer by [startSec, endSec].
 */
export function sliceWavBySeconds(
  wavBytes: Uint8Array,
  startSec: number,
  endSec: number
): Uint8Array {
  if (wavBytes.byteLength <= 44) return new Uint8Array(0);
  const headerView = new DataView(wavBytes.buffer, wavBytes.byteOffset, 44);
  const sampleRate = headerView.getUint32(24, true) || 24000;
  const numChannels = headerView.getUint16(22, true) || 1;
  const bitsPerSample = headerView.getUint16(34, true) || 16;
  const bytesPerSampleFrame = Math.max(1, numChannels * (bitsPerSample / 8));
  const totalPcmBytes = Math.max(0, wavBytes.byteLength - 44);
  const totalFrames = Math.floor(totalPcmBytes / bytesPerSampleFrame);

  const startFrame = Math.max(
    0,
    Math.min(totalFrames, Math.floor(Math.max(0, startSec) * sampleRate))
  );
  const endFrame = Math.max(
    startFrame,
    Math.min(totalFrames, Math.ceil(Math.max(0, endSec) * sampleRate))
  );
  const sliceBytes = (endFrame - startFrame) * bytesPerSampleFrame;
  const out = new Uint8Array(44 + sliceBytes);
  out.set(wavBytes.slice(0, 44), 0);
  if (sliceBytes > 0) {
    out.set(
      wavBytes.slice(
        44 + startFrame * bytesPerSampleFrame,
        44 + endFrame * bytesPerSampleFrame
      ),
      44
    );
  }
  const outView = new DataView(out.buffer);
  outView.setUint32(4, 36 + sliceBytes, true);
  outView.setUint32(40, sliceBytes, true);
  return out;
}

/**
 * Scans a 16-bit mono PCM WAV buffer for active speech onset/offset in seconds.
 */
export function findActiveSpeechWindowSec(wavBytes: Uint8Array): {
  startSec: number;
  endSec: number;
  totalSec: number;
} {
  if (wavBytes.byteLength <= 44) {
    return { startSec: 0, endSec: 0, totalSec: 0 };
  }
  const headerView = new DataView(wavBytes.buffer, wavBytes.byteOffset, 44);
  const sampleRate = headerView.getUint32(24, true) || 24000;
  const sampleCount = Math.floor((wavBytes.byteLength - 44) / 2);
  const totalSec = sampleCount / sampleRate;
  if (sampleCount === 0) {
    return { startSec: 0, endSec: 0, totalSec: 0 };
  }
  const pcmView = new DataView(
    wavBytes.buffer,
    wavBytes.byteOffset + 44,
    sampleCount * 2
  );
  const silenceThreshold = 240;
  let firstActive = 0;
  let lastActive = sampleCount - 1;
  while (
    firstActive < sampleCount &&
    Math.abs(pcmView.getInt16(firstActive * 2, true)) < silenceThreshold
  ) {
    firstActive++;
  }
  while (
    lastActive > firstActive &&
    Math.abs(pcmView.getInt16(lastActive * 2, true)) < silenceThreshold
  ) {
    lastActive--;
  }
  if (firstActive >= sampleCount) {
    return { startSec: 0, endSec: totalSec, totalSec };
  }
  return {
    startSec: firstActive / sampleRate,
    endSec: Math.max(firstActive / sampleRate + 0.05, (lastActive + 1) / sampleRate),
    totalSec,
  };
}

export function isAudioBufferSilent(
  audioBuffer: AudioBuffer | null | undefined,
  minPeak = 0.001
): boolean {
  if (!audioBuffer || audioBuffer.length === 0 || audioBuffer.numberOfChannels === 0) {
    return true;
  }
  const channels = audioBuffer.numberOfChannels;
  for (let c = 0; c < channels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      if (Math.abs(data[i]) >= minPeak) {
        return false;
      }
    }
  }
  return true;
}

export function isPcm16WavSilent(
  wavBytes: Uint8Array | null | undefined,
  minPeakInt16 = 32
): boolean {
  if (!wavBytes || wavBytes.byteLength <= 44) return true;
  if (
    wavBytes[0] === 0x52 &&
    wavBytes[1] === 0x49 &&
    wavBytes[2] === 0x46 &&
    wavBytes[3] === 0x46
  ) {
    const headerView = new DataView(wavBytes.buffer, wavBytes.byteOffset, 44);
    const audioFormat = headerView.getUint16(20, true);
    const bitsPerSample = headerView.getUint16(34, true);
    if (audioFormat !== 1 || bitsPerSample !== 16) {
      return false;
    }
  }
  const sampleCount = Math.floor((wavBytes.byteLength - 44) / 2);
  if (sampleCount === 0) return true;
  const pcmView = new DataView(
    wavBytes.buffer,
    wavBytes.byteOffset + 44,
    sampleCount * 2
  );
  for (let i = 0; i < sampleCount; i++) {
    if (Math.abs(pcmView.getInt16(i * 2, true)) >= minPeakInt16) {
      return false;
    }
  }
  return true;
}

/**
 * Pitch-preserving WSOLA time-stretching for 16-bit PCM WAV buffers.
 * speedFactor > 1.0 speeds up (shorter duration); < 1.0 slows down (longer duration).
 */
export function timeStretchPcm16MonoWav(
  wavBytes: Uint8Array,
  speedFactor: number
): Uint8Array {
  if (!wavBytes || wavBytes.byteLength <= 44) return wavBytes;
  const clampedFactor = Number.isFinite(speedFactor)
    ? Math.max(0.5, Math.min(2.0, speedFactor))
    : 1;
  if (Math.abs(clampedFactor - 1) < 0.004) {
    return wavBytes.slice();
  }

  const headerView = new DataView(
    wavBytes.buffer,
    wavBytes.byteOffset,
    Math.min(44, wavBytes.byteLength)
  );
  const audioFormat = headerView.getUint16(20, true) || 1;
  const numChannels = Math.max(1, headerView.getUint16(22, true) || 1);
  const sampleRate = headerView.getUint32(24, true) || 24000;
  const bitsPerSample = headerView.getUint16(34, true) || 16;
  if (audioFormat !== 1 || bitsPerSample !== 16) {
    return wavBytes.slice();
  }

  const bytesPerFrame = 2 * numChannels;
  const frameCount = Math.floor((wavBytes.byteLength - 44) / bytesPerFrame);
  if (frameCount < 256) {
    return wavBytes.slice();
  }

  const rawView = new DataView(
    wavBytes.buffer,
    wavBytes.byteOffset + 44,
    frameCount * bytesPerFrame
  );

  // Extract channel arrays
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    const arr = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i++) {
      arr[i] = rawView.getInt16((i * numChannels + ch) * 2, true);
    }
    channels.push(arr);
  }

  let winLen = Math.round(sampleRate * 0.044);
  if (winLen % 2 !== 0) winLen += 1;
  winLen = Math.max(128, Math.min(winLen, Math.floor(frameCount / 2) * 2));
  const synHop = Math.max(32, Math.floor(winLen / 2));
  const anaHop = synHop * clampedFactor;
  const searchRadius = Math.max(16, Math.round(sampleRate * 0.01));

  if (frameCount <= winLen + searchRadius + 4) {
    return wavBytes.slice();
  }

  const hann = new Float32Array(winLen);
  for (let k = 0; k < winLen; k++) {
    hann[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / winLen));
  }

  const outFrameCount = Math.max(
    winLen,
    Math.round(frameCount / clampedFactor)
  );
  const outChannels = channels.map(() => new Float32Array(outFrameCount + winLen));
  const weightSum = new Float32Array(outFrameCount + winLen);

  const guide = channels[0];
  let outPos = 0;
  let frameIdx = 0;
  let prevNaturalPos = 0;

  while (outPos < outFrameCount) {
    const nominalIn = Math.round(frameIdx * anaHop);
    if (nominalIn >= frameCount - 1) break;

    let bestIn = Math.max(0, Math.min(frameCount - winLen, nominalIn));
    if (frameIdx > 0 && prevNaturalPos + winLen <= frameCount) {
      const minCand = Math.max(0, nominalIn - searchRadius);
      const maxCand = Math.min(frameCount - winLen, nominalIn + searchRadius);
      if (maxCand > minCand) {
        let bestCorr = -Infinity;
        // Stride 2 for fast normalized cross-correlation
        for (let cand = minCand; cand <= maxCand; cand++) {
          let dot = 0;
          let normRef = 0;
          let normCand = 0;
          for (let k = 0; k < winLen; k += 2) {
            const a = guide[prevNaturalPos + k];
            const b = guide[cand + k];
            dot += a * b;
            normRef += a * a;
            normCand += b * b;
          }
          const denom = Math.sqrt(normRef * normCand);
          const corr = denom > 1e-3 ? dot / denom : 0;
          if (corr > bestCorr) {
            bestCorr = corr;
            bestIn = cand;
          }
        }
      }
    }

    const avail = Math.min(winLen, frameCount - bestIn);
    for (let k = 0; k < avail; k++) {
      const w = hann[k];
      weightSum[outPos + k] += w;
      for (let ch = 0; ch < numChannels; ch++) {
        outChannels[ch][outPos + k] += channels[ch][bestIn + k] * w;
      }
    }

    prevNaturalPos = Math.min(frameCount - winLen, bestIn + synHop);
    outPos += synHop;
    frameIdx += 1;
  }

  const outDataSize = outFrameCount * bytesPerFrame;
  const outWav = new Uint8Array(44 + outDataSize);
  outWav.set(wavBytes.slice(0, 44), 0);
  const outHeader = new DataView(outWav.buffer);
  outHeader.setUint32(4, 36 + outDataSize, true);
  outHeader.setUint32(40, outDataSize, true);

  const outPcmView = new DataView(outWav.buffer, 44, outDataSize);
  for (let i = 0; i < outFrameCount; i++) {
    const w = weightSum[i];
    for (let ch = 0; ch < numChannels; ch++) {
      const val = w > 1e-6 ? outChannels[ch][i] / w : 0;
      const clamped = Math.max(-32768, Math.min(32767, Math.round(val)));
      outPcmView.setInt16((i * numChannels + ch) * 2, clamped, true);
    }
  }

  return outWav;
}

