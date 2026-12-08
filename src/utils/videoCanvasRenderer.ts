import {
  ActiveVerseDisplay,
  SEKAR_18_DIGITS,
  SEKAR_FULL_NUMBER,
  TimedWordSpan,
  VideoScene,
  WordEmphasis,
  parseNarrationWithBullets,
} from "../data/episodePlan";
import {
  CanvasBackgroundLayer,
  getCachedBackgroundNunCanvas,
  getCachedVignetteOverlay,
} from "./backgroundDepth";
import { normalizeNumbersForTts } from "./turkishNumberNormalizer";

function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
}

function easeInOutCubic(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}

// ============================================================================
// ASHABI SUFFE & SABİT SEKAR RENK PALETİ (VİDEO BOYUNCA DEĞİŞMEZ)
// ============================================================================
const SEKAR_COLORS = {
  backdropCenter: "#101726",
  backdropMid: "#0A0E16",
  backdropEdge: "#06090F",
  block1Bg: "#2B2108",
  block1Border: "#FBBF24",
  block1Text: "#FEF3C7",
  block1Index: "#FDE68A",
  block2Bg: "#082F49",
  block2Border: "#38BDF8",
  block2Text: "#F0F9FF",
  block2Index: "#7DD3FC",
  pair31Bg: "#2563EB",
  pair31Border: "#2563EB",
  pair31Text: "#FFFFFF",
  pair31Label: "#60A5FA",
  pair26Bg: "#F97316",
  pair26Border: "#F97316",
  pair26Text: "#000000",
  pair26Label: "#F97316",
  orange2938: "#F97316",
  orange2938Light: "#FB923C",
  blue3298: "#3B82F6",
  blue3298Light: "#60A5FA",
  goldNeon: "#FBBF24",
  goldNeonLight: "#FDE68A",
  turquoise: "#38BDF8",
};

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (ctx.measureText(candidate).width > maxWidth && current) {
      lines.push(current);
      current = w;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function splitCaptionPhrase(text: string, progress: number): string {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return "";

  const totalChars = sentences.reduce((sum, s) => sum + s.length, 0);
  const targetChar = progress * totalChars;

  let acc = 0;
  for (const s of sentences) {
    acc += s.length;
    if (targetChar <= acc) {
      if (s.length > 82) {
        const mid = Math.floor(s.length / 2);
        const spaceIdx = s.indexOf(" ", mid);
        if (spaceIdx > 18 && spaceIdx < s.length - 12) {
          const sentProgress = 1 - (acc - targetChar) / s.length;
          return sentProgress < 0.5
            ? s.slice(0, spaceIdx)
            : s.slice(spaceIdx + 1);
        }
      }
      return s;
    }
  }
  return sentences[sentences.length - 1];
}

/**
 * Sabit Renkli Sekar Çifti Rozeti (Çerçevesiz, Sekar şeridiyle birebir uyumlu):
 * - "31" her zaman Mavi dolgu (#2563EB), beyaz metin (#FFFFFF)
 * - "26" her zaman Turuncu dolgu (#F97316), siyah metin (#000000)
 */
function drawSekarPairBadge(
  ctx: CanvasRenderingContext2D,
  numStr: string,
  x: number,
  y: number,
  fontSize: number,
  pairKind: "31" | "26",
  alpha = 1
) {
  const is31 = pairKind === "31";
  const fillColor = is31 ? SEKAR_COLORS.pair31Bg : SEKAR_COLORS.pair26Bg;
  const textColor = is31 ? SEKAR_COLORS.pair31Text : SEKAR_COLORS.pair26Text;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${fontSize}px "IBM Plex Mono", monospace`;

  const w = Math.max(fontSize * 1.65, ctx.measureText(numStr).width + 24);
  const h = fontSize * 1.42;

  ctx.fillStyle = fillColor;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, 10);
  ctx.fill();

  ctx.fillStyle = textColor;
  ctx.fillText(numStr, x, y + 1);
  ctx.restore();
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return [243, 241, 236];
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lerpColorHex(hexA: string, hexB: string, t: number): string {
  const k = clamp01(t);
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const r = Math.round(r1 + (r2 - r1) * k);
  const g = Math.round(g1 + (g2 - g1) * k);
  const b = Math.round(b1 + (b2 - b1) * k);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Konuşma sırasında dikkat çekilen kelimeleri neon kullanmadan yalnızca renk geçişiyle canlandıran satır çizici
 */
function measureEmphasizedLineWidth(
  ctx: CanvasRenderingContext2D,
  line: string,
  baseFontSize: number,
  fontWeight = 600
): number {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  ctx.save();
  ctx.font = `${fontWeight} ${baseFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
  const spaceW = ctx.measureText(" ").width;
  const totalW =
    words.reduce((acc, w) => acc + ctx.measureText(w).width, 0) +
    spaceW * Math.max(0, words.length - 1);
  ctx.restore();
  return totalW;
}

function drawEmphasizedTextLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  anchorX: number,
  y: number,
  baseFontSize: number,
  baseColor: string,
  emphasisWords: WordEmphasis[] | undefined,
  localProgress: number,
  align: "center" | "left" = "center",
  fontWeight = 600
) {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length === 0) return;

  ctx.font = `${fontWeight} ${baseFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
  const spaceW = ctx.measureText(" ").width;

  const wordMetrics = words.map((w) => {
    const clean = w.toLocaleLowerCase("tr-TR").replace(/[.,!?;:"'()“”│]/g, "");
    const match = emphasisWords?.find((ew) =>
      clean.includes(ew.word.toLocaleLowerCase("tr-TR"))
    );
    let color = baseColor;
    let isMatched = false;
    if (match) {
      isMatched = true;
      const animT =
        localProgress <= match.startRatio
          ? 0.35
          : clamp01(
              0.35 +
                0.65 *
                  ((localProgress - match.startRatio) /
                    Math.max(0.05, match.endRatio - match.startRatio))
            );
      color = lerpColorHex(baseColor, match.color || "#F97316", animT);
    }
    ctx.font = `${fontWeight} ${baseFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
    const width = ctx.measureText(w).width;
    return { w, width, color, highlighted: isMatched };
  });

  const totalW =
    wordMetrics.reduce((acc, item) => acc + item.width, 0) +
    spaceW * Math.max(0, wordMetrics.length - 1);

  let cursorX = align === "left" ? anchorX : anchorX - totalW / 2;
  ctx.textAlign = "left";

  for (const item of wordMetrics) {
    ctx.font = `${fontWeight} ${baseFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.fillStyle = item.color;
    ctx.fillText(item.w, cursorX, y);
    cursorX += item.width + spaceW;
  }
}

function stripArabicDiacritics(str: string): string {
  return str.replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "");
}

function getArabicWordFont(word: string, fontSize: number): string {
  const clean = stripArabicDiacritics(word);
  if (clean === "بهذا") {
    return `600 ${Math.round(fontSize * 0.94)}px "Noto Sans Arabic", "Noto Naskh Arabic", sans-serif`;
  }
  return `700 ${fontSize}px "Amiri", "Noto Naskh Arabic", "Noto Sans Arabic", serif`;
}

function measureColoredArabicLineWidth(
  ctx: CanvasRenderingContext2D,
  line: string,
  fontSize: number
): number {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  ctx.save();
  ctx.direction = "rtl";
  ctx.font = `700 ${fontSize}px "Amiri", "Noto Naskh Arabic", "Noto Sans Arabic", serif`;
  const spaceW = ctx.measureText(" ").width;
  let totalW = spaceW * Math.max(0, words.length - 1);
  for (const w of words) {
    ctx.font = getArabicWordFont(w, fontSize);
    totalW += ctx.measureText(w).width;
  }
  ctx.restore();
  return totalW;
}

/**
 * Arapça satırı sağdan sola (RTL) kelime kelime çizer;
 * tüm metin beyaz (#FFFFFF), yalnızca "مَثَلًا" (misal) kelimesi sarı (#FBBF24) renkte gösterilir.
 */
function drawColoredArabicLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  centerX: number,
  y: number,
  fontSize: number,
  highlightColor = "#F97316",
  typewriterWaveProgress = -1
) {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length === 0) return;

  ctx.save();
  ctx.direction = "rtl";
  ctx.font = `700 ${fontSize}px "Amiri", "Noto Naskh Arabic", "Noto Sans Arabic", serif`;
  const spaceW = ctx.measureText(" ").width;
  const wordWidths = words.map((w) => {
    ctx.font = getArabicWordFont(w, fontSize);
    return ctx.measureText(w).width;
  });
  const totalW =
    wordWidths.reduce((sum, w) => sum + w, 0) +
    spaceW * Math.max(0, words.length - 1);

  let rightCursorX = centerX + totalW / 2;
  ctx.textAlign = "right";

  const hasWave =
    typewriterWaveProgress >= 0 && typewriterWaveProgress <= 1;
  const wordCount = words.length;
  const wordWin = 0.34;
  const wordStep = wordCount > 1 ? (1 - wordWin) / (wordCount - 1) : 0;

  for (let i = 0; i < wordCount; i++) {
    const w = words[i];
    const wWidth = wordWidths[i];
    const wordFont = getArabicWordFont(w, fontSize);
    const normalized = stripArabicDiacritics(w);
    const isMisal = normalized.includes("مثلا");
    const fillCol = isMisal ? highlightColor : "#FFFFFF";

    let wordScale = 1;
    if (hasWave) {
      const wStart = i * wordStep;
      const wEnd = wStart + wordWin;
      if (typewriterWaveProgress > wStart && typewriterWaveProgress < wEnd) {
        const localT = clamp01((typewriterWaveProgress - wStart) / wordWin);
        wordScale = 1 + 0.22 * Math.sin(localT * Math.PI);
      }
    }

    if (wordScale > 1.001) {
      const wordCenterX = rightCursorX - wWidth / 2;
      ctx.save();
      ctx.translate(wordCenterX, y);
      ctx.scale(wordScale, wordScale);
      ctx.textAlign = "center";
      ctx.font = wordFont;
      ctx.fillStyle = fillCol;
      ctx.fillText(w, 0, 0);
      ctx.restore();
    } else {
      ctx.font = wordFont;
      ctx.fillStyle = fillCol;
      ctx.fillText(w, rightCursorX, y);
    }
    rightCursorX -= wWidth + spaceW;
  }
  ctx.restore();
}

interface SekarStripHighlight {
  color: string;
  intensity: number;
  scaleMult?: number;
  offsetX?: number;
  boxPulse?: number;
  boxOffsetX?: number;
}

interface SekarStripOptions {
  totalDigits: number;
  boxW: number;
  boxH: number;
  gap: number;
  rowY: number;
  revealCount: number;
  panProgress: number;
  clipX: number;
  clipW: number;
  showIndices?: boolean;
  highlightPairs?: boolean;
  repeatTone?: "distinct" | "none";
  highlightIndices?: Record<number, SekarStripHighlight>;
  pair31Pulse?: number;
  pair26Pulse?: number;
  pairPulses?: Record<number, number>;
  prefixText?: string;
  indexOffset?: number;
  forceRepeatStyle?: boolean;
  customOffsetX?: number;
  colorProgress?: number;
  extraGlowIndices?: number[];
  dotAfterFirstWidth?: number;
  digitAlphaMask?: (index0Based: number) => number;
  typewriterSweep?: number;
}

interface SekarStripLayoutResult {
  indexCoords: Record<number, { x: number; y: number }>;
  pairCoords: Record<number, { x: number; y: number }>;
  boxCenterCoords: Record<number, { x: number; y: number }>;
}

/**
 * Sabit ve Yüksek Kontrastlı Sekar Şeridi (Çerçevesiz):
 * - 31 hücreleri: Mavi dolgu (#2563EB), beyaz rakam (#FFFFFF)
 * - 26 hücreleri: Turuncu dolgu (#F97316), siyah rakam (#000000)
 * - Aradaki ve tekrar eden rakamlar: İlk 18 (#282F3B) ile 19+ (#343D4C) arası küçük gri ton farkı, açık gri rakam (#CBD5E1)
 * - Basamak numaraları: 18, 19 ve 37 hariç gri (ilk 18: #9CA3AF, sonraki blok: #6B7280); 18, 19 ve 37 parlayan beyaz (#FFFFFF)
 */
function drawConsistentSekarStrip(
  ctx: CanvasRenderingContext2D,
  opts: SekarStripOptions
): SekarStripLayoutResult {
  const {
    totalDigits,
    boxW,
    boxH,
    gap,
    rowY,
    revealCount,
    panProgress,
    clipX,
    clipW,
    showIndices = true,
    highlightPairs = true,
    repeatTone = "distinct",
    highlightIndices,
    pair31Pulse = 0,
    pair26Pulse = 0,
    pairPulses,
    prefixText,
    indexOffset = 0,
    forceRepeatStyle = false,
    customOffsetX,
    colorProgress = 1,
    extraGlowIndices,
    dotAfterFirstWidth = 0,
    digitAlphaMask,
    typewriterSweep = -1,
  } = opts;

  const prefixW = prefixText ? Math.max(24, boxW * 0.92) : 0;
  const totalStripW =
    totalDigits * boxW + (totalDigits - 1) * gap + dotAfterFirstWidth;
  const totalWithPrefixW = prefixW + totalStripW;

  const startBaseX = clipX + 28 + prefixW;
  const boundaryLocalX = 18 * (boxW + gap) + dotAfterFirstWidth - gap / 2;
  const fitsInside = totalWithPrefixW <= clipW - 12;

  const endBaseX = fitsInside
    ? clipX + (clipW - totalWithPrefixW) / 2 + prefixW
    : repeatTone === "distinct" && totalDigits > 18
      ? clipX + clipW / 2 - boundaryLocalX
      : clipX + clipW - 28 - totalStripW;

  const offsetX =
    typeof customOffsetX === "number"
      ? customOffsetX
      : fitsInside
        ? clipX + (clipW - totalWithPrefixW) / 2 + prefixW
        : startBaseX + (endBaseX - startBaseX) * clamp01(panProgress);

  const sizeT = clamp01((boxW - 24) / (48 - 24));
  const indexCoords: Record<number, { x: number; y: number }> = {};
  const pairCoords: Record<number, { x: number; y: number }> = {};
  const boxCenterCoords: Record<number, { x: number; y: number }> = {};
  const indexY = rowY + boxH + lerp(18, 24, sizeT);

  for (let i = 0; i < totalDigits; i++) {
    const bx = offsetX + i * (boxW + gap) + (i >= 1 ? dotAfterFirstWidth : 0);
    const displayIndex = indexOffset + i + 1;
    indexCoords[displayIndex] = { x: bx + boxW / 2, y: indexY };
    boxCenterCoords[displayIndex] = { x: bx + boxW / 2, y: rowY + boxH / 2 };
  }
  pairCoords[0] = {
    x: offsetX + boxW + (gap + dotAfterFirstWidth) / 2,
    y: rowY + boxH / 2,
  };
  if (totalDigits >= 18) {
    const bx16 = offsetX + 16 * (boxW + gap) + dotAfterFirstWidth;
    pairCoords[16] = { x: bx16 + boxW + gap / 2, y: rowY + boxH / 2 };
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(clipX - 36, rowY - 64, clipW + 72, boxH + 190);
  ctx.clip();

  if (prefixText && revealCount >= 1) {
    ctx.save();
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#F3F1EC";
    ctx.font = `700 ${Math.max(24, Math.round(boxW * 0.72))}px "IBM Plex Mono", monospace`;
    ctx.fillText(prefixText, offsetX - Math.max(6, gap), rowY + boxH / 2 + 2);
    ctx.restore();
  }

  const digitFontPx = Math.max(15, boxW * 1.12);
  const boxRadius = lerp(5, 8, sizeT);
  const deferredIndices: {
    displayIndex: number;
    cxPos: number;
    hl: SekarStripHighlight;
  }[] = [];
  const deferredBoxes: {
    bx: number;
    mod18: number;
    boxPulse: number;
    boxOffsetX: number;
    maskA: number;
    isSweepOnly?: boolean;
  }[] = [];

  if (dotAfterFirstWidth > 0 && revealCount >= 2) {
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#CBD5E1";
    ctx.font = `700 ${digitFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
    ctx.fillText(
      ".",
      offsetX + boxW + (gap + dotAfterFirstWidth) / 2,
      rowY + boxH / 2 + 5
    );
    ctx.restore();
  }

  for (let i = 0; i < totalDigits; i++) {
    if (i >= revealCount) continue;
    const bx = offsetX + i * (boxW + gap) + (i >= 1 ? dotAfterFirstWidth : 0);
    const mod18 = i % 18;
    const isRepeat =
      forceRepeatStyle || (repeatTone === "distinct" && indexOffset + i >= 18);
    const is31Digit = mod18 === 0 || mod18 === 1;
    const is26Digit = mod18 === 16 || mod18 === 17;
    const displayIndex = indexOffset + i + 1;
    const idxHl = highlightIndices?.[displayIndex];

    const isPulsedFirst31 =
      pair31Pulse > 0.01 && indexOffset === 0 && (i === 0 || i === 1);
    const isPulsedFirst26 =
      pair26Pulse > 0.01 && indexOffset === 0 && (i === 16 || i === 17);
    const pairStartIdx = i - (i % 2);
    const isPulsedMiddlePair =
      indexOffset === 0 &&
      pairStartIdx >= 2 &&
      pairStartIdx <= 14 &&
      (pairPulses?.[pairStartIdx] ?? 0) > 0.01;
    const sweepHead =
      typeof typewriterSweep === "number" && typewriterSweep >= 0 && indexOffset === 0
        ? typewriterSweep * (totalDigits + 2.4) - 1.2
        : -100;
    const sweepDist = Math.abs(i - sweepHead);
    const sweepWave =
      sweepHead > -50 && sweepDist < 1.85
        ? Math.pow(Math.cos((sweepDist / 1.85) * (Math.PI * 0.5)), 1.45)
        : 0;

    const rawBoxPulse = idxHl?.boxPulse ?? 0;
    const hasBoxPulse = rawBoxPulse > 0.01 || sweepWave > 0.01;
    const maskA = digitAlphaMask ? clamp01(digitAlphaMask(indexOffset + i)) : 1;

    if (hasBoxPulse) {
      const isSweepOnly = rawBoxPulse <= 0.01;
      deferredBoxes.push({
        bx,
        mod18,
        boxPulse: isSweepOnly ? sweepWave : Math.max(rawBoxPulse, sweepWave * 0.72),
        boxOffsetX: idxHl?.boxOffsetX ?? 0,
        maskA,
        isSweepOnly,
      });
    } else if (!isPulsedFirst31 && !isPulsedFirst26 && !isPulsedMiddlePair) {
      const colorSpan = Math.max(1, Math.min(totalDigits, revealCount));
      const colWave =
        colorProgress >= 1
          ? 1
          : clamp01((colorProgress * (colorSpan + 3) - i) / 3);
      const useColor = easeOutCubic(colWave);

      let targetBg = isRepeat ? "#343D4C" : "#282F3B";
      let targetDigitColor = "#CBD5E1";

      if (highlightPairs && is31Digit) {
        targetBg = "#2563EB";
        targetDigitColor = "#FFFFFF";
      } else if (highlightPairs && is26Digit) {
        targetBg = "#F97316";
        targetDigitColor = "#000000";
      }

      const neutralBg = "#202631";
      const neutralDigit = "#CBD5E1";

      const rawBg =
        useColor >= 0.99 ? targetBg : lerpColorHex(neutralBg, targetBg, useColor);
      const digitColor =
        useColor >= 0.99
          ? targetDigitColor
          : lerpColorHex(neutralDigit, targetDigitColor, useColor);
      const bg =
        maskA >= 0.99
          ? rawBg
          : maskA <= 0.01
            ? "#151A24"
            : lerpColorHex("#151A24", rawBg, maskA);

      const waveGlow =
        maskA > 0.25 && colorProgress > 0.01 && colorProgress < 0.99
          ? Math.sin(Math.PI * colWave)
          : 0;

      ctx.save();
      if (waveGlow > 0.05) {
        if (is31Digit || is26Digit) {
          ctx.shadowColor = is31Digit ? "rgba(96, 165, 250, 0.45)" : "rgba(251, 146, 60, 0.45)";
          ctx.shadowBlur = 5 * waveGlow;
        } else {
          ctx.shadowColor = "#94A3B8";
          ctx.shadowBlur = 14 * waveGlow;
        }
      }
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(bx, rowY, boxW, boxH, boxRadius);
      ctx.fill();
      ctx.restore();

      if (maskA > 0.02) {
        const digit = SEKAR_18_DIGITS[mod18];
        ctx.save();
        ctx.globalAlpha = maskA;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = digitColor;
        ctx.font = `700 ${digitFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
        ctx.fillText(digit, bx + boxW / 2, rowY + boxH / 2 + 2);
        ctx.restore();
      }
    }

    if (showIndices) {
      const baseIdxSize = boxW >= 72 ? 25 : lerp(12, 20, sizeT);
      const isGlowingBoundary =
        displayIndex === 18 ||
        displayIndex === 19 ||
        displayIndex === 37 ||
        Boolean(extraGlowIndices?.includes(displayIndex));

      if (idxHl && idxHl.intensity > 0.02) {
        deferredIndices.push({
          displayIndex,
          cxPos: bx + boxW / 2,
          hl: idxHl,
        });
      } else {
        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        if (isGlowingBoundary) {
          ctx.shadowColor = "rgba(255, 255, 255, 0.85)";
          ctx.shadowBlur = 12;
          ctx.fillStyle = "#FFFFFF";
          ctx.font = `700 ${(baseIdxSize + 2).toFixed(2)}px "IBM Plex Mono", monospace`;
        } else {
          ctx.fillStyle = displayIndex <= 17 ? "#9CA3AF" : "#6B7280";
          ctx.font = `600 ${baseIdxSize.toFixed(2)}px "IBM Plex Mono", monospace`;
        }
        ctx.fillText(String(displayIndex), bx + boxW / 2, indexY);
        ctx.restore();
      }
    }
  }

  // "Fatır 31" veya çift sayım okunurken ilk iki basamaktaki 31 çiftini büyütüp parlat
  if (pair31Pulse > 0.01 && indexOffset === 0 && revealCount >= 2) {
    const pairCenterX = offsetX + boxW + gap / 2;
    const pairCenterY = rowY + boxH / 2;
    const pairScale = 1 + 0.20 * pair31Pulse;

    ctx.save();
    const glowHalo = ctx.createRadialGradient(
      pairCenterX,
      pairCenterY,
      8,
      pairCenterX,
      pairCenterY,
      boxW * 1.65
    );
    glowHalo.addColorStop(0, `rgba(96, 165, 250, ${0.38 * pair31Pulse})`);
    glowHalo.addColorStop(0.55, `rgba(37, 99, 235, ${0.14 * pair31Pulse})`);
    glowHalo.addColorStop(1, "rgba(37, 99, 235, 0)");
    ctx.fillStyle = glowHalo;
    ctx.beginPath();
    ctx.arc(pairCenterX, pairCenterY, boxW * 1.65, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(pairCenterX, pairCenterY);
    ctx.scale(pairScale, pairScale);

    const fillCol = lerpColorHex("#2563EB", "#60A5FA", pair31Pulse * 0.58);
    for (let d = 0; d < 2; d++) {
      const localBx = offsetX + d * (boxW + gap) - pairCenterX;
      const localBy = -boxH / 2;
      ctx.save();
      ctx.shadowColor = `rgba(191, 219, 254, ${0.65 * pair31Pulse})`;
      ctx.shadowBlur = 18 * pair31Pulse;
      ctx.fillStyle = fillCol;
      ctx.beginPath();
      ctx.roundRect(localBx, localBy, boxW, boxH, boxRadius);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#FFFFFF";
      ctx.shadowColor = `rgba(255, 255, 255, ${0.62 * pair31Pulse})`;
      ctx.shadowBlur = 10 * pair31Pulse;
      ctx.font = `700 ${digitFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
      ctx.fillText(SEKAR_18_DIGITS[d], localBx + boxW / 2, 2);
      ctx.restore();
    }
    ctx.restore();
  }

  // Ara basamak çiftleri (57, 89, 47, 36, 84, 21, 05) çift çift sayılırken hafifçe büyütülüp parlatılır
  if (pairPulses && indexOffset === 0) {
    for (let evenIdx = 2; evenIdx <= 14; evenIdx += 2) {
      const pVal = pairPulses[evenIdx] ?? 0;
      if (pVal <= 0.01 || revealCount < evenIdx + 2) continue;
      const maskPair = digitAlphaMask
        ? Math.min(clamp01(digitAlphaMask(evenIdx)), clamp01(digitAlphaMask(evenIdx + 1)))
        : 1;
      if (maskPair <= 0.02) continue;

      const pairCenterX =
        offsetX + evenIdx * (boxW + gap) + dotAfterFirstWidth + boxW + gap / 2;
      const pairCenterY = rowY + boxH / 2;
      const pairScale = 1 + 0.20 * pVal;

      ctx.save();
      ctx.globalAlpha *= maskPair;
      const glowHalo = ctx.createRadialGradient(
        pairCenterX,
        pairCenterY,
        8,
        pairCenterX,
        pairCenterY,
        boxW * 1.65
      );
      glowHalo.addColorStop(0, `rgba(226, 232, 240, ${0.40 * pVal})`);
      glowHalo.addColorStop(0.55, `rgba(148, 163, 184, ${0.16 * pVal})`);
      glowHalo.addColorStop(1, "rgba(148, 163, 184, 0)");
      ctx.fillStyle = glowHalo;
      ctx.beginPath();
      ctx.arc(pairCenterX, pairCenterY, boxW * 1.65, 0, Math.PI * 2);
      ctx.fill();

      ctx.translate(pairCenterX, pairCenterY);
      ctx.scale(pairScale, pairScale);

      const fillCol = lerpColorHex("#282F3B", "#64748B", pVal * 0.80);
      const digitCol = lerpColorHex("#CBD5E1", "#FFFFFF", pVal * 0.95);
      for (let d = evenIdx; d < evenIdx + 2; d++) {
        const localBx = offsetX + d * (boxW + gap) + dotAfterFirstWidth - pairCenterX;
        const localBy = -boxH / 2;
        ctx.save();
        ctx.shadowColor = `rgba(241, 245, 249, ${0.65 * pVal})`;
        ctx.shadowBlur = 17 * pVal;
        ctx.fillStyle = fillCol;
        ctx.beginPath();
        ctx.roundRect(localBx, localBy, boxW, boxH, boxRadius);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = digitCol;
        ctx.shadowColor = `rgba(255, 255, 255, ${0.60 * pVal})`;
        ctx.shadowBlur = 9 * pVal;
        ctx.font = `700 ${digitFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
        ctx.fillText(SEKAR_18_DIGITS[d], localBx + boxW / 2, 2);
        ctx.restore();
      }
      ctx.restore();
    }
  }

  // "26" basamak değeri vurgulanırken 17. ve 18. basamaklardaki 26 çiftini turuncu parlatmayla büyüt
  if (pair26Pulse > 0.01 && indexOffset === 0 && revealCount >= 18) {
    const pairCenterX =
      offsetX + 16 * (boxW + gap) + dotAfterFirstWidth + boxW + gap / 2;
    const pairCenterY = rowY + boxH / 2;
    const pairScale = 1 + 0.20 * pair26Pulse;

    ctx.save();
    const glowHalo = ctx.createRadialGradient(
      pairCenterX,
      pairCenterY,
      8,
      pairCenterX,
      pairCenterY,
      boxW * 1.65
    );
    glowHalo.addColorStop(0, `rgba(251, 146, 60, ${0.42 * pair26Pulse})`);
    glowHalo.addColorStop(0.55, `rgba(234, 88, 12, ${0.16 * pair26Pulse})`);
    glowHalo.addColorStop(1, "rgba(234, 88, 12, 0)");
    ctx.fillStyle = glowHalo;
    ctx.beginPath();
    ctx.arc(pairCenterX, pairCenterY, boxW * 1.65, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(pairCenterX, pairCenterY);
    ctx.scale(pairScale, pairScale);

    const fillCol = lerpColorHex("#F97316", "#FDBA74", pair26Pulse * 0.52);
    for (let d = 16; d < 18; d++) {
      const localBx = offsetX + d * (boxW + gap) + dotAfterFirstWidth - pairCenterX;
      const localBy = -boxH / 2;
      ctx.save();
      ctx.shadowColor = `rgba(254, 215, 170, ${0.68 * pair26Pulse})`;
      ctx.shadowBlur = 18 * pair26Pulse;
      ctx.fillStyle = fillCol;
      ctx.beginPath();
      ctx.roundRect(localBx, localBy, boxW, boxH, boxRadius);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#0F172A";
      ctx.shadowColor = `rgba(255, 247, 237, ${0.52 * pair26Pulse})`;
      ctx.shadowBlur = 8 * pair26Pulse;
      ctx.font = `700 ${digitFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
      ctx.fillText(SEKAR_18_DIGITS[d], localBx + boxW / 2, 2);
      ctx.restore();
    }
    ctx.restore();
  }

  // Tekil veya ikili basamak kutusu parlatma ve daktilo dalgası
  if (deferredBoxes.length > 0) {
    for (const item of deferredBoxes) {
      const bp = item.boxPulse;
      const is31D = item.mod18 === 0 || item.mod18 === 1;
      const is26D = item.mod18 === 16 || item.mod18 === 17;
      const is31Or26 = is31D || is26D;
      const boxCx = item.bx + boxW / 2 + item.boxOffsetX;
      const boxCy = rowY + boxH / 2;
      const boxScale = item.isSweepOnly
        ? 1 + 0.18 * bp
        : 1 + (is31Or26 ? 0.18 : 0.34) * bp;

      ctx.save();
      ctx.globalAlpha *= item.maskA;
      const haloRgb = is26D
        ? "251, 146, 60"
        : is31D
          ? "96, 165, 250"
          : item.isSweepOnly
            ? "226, 232, 240"
            : "253, 230, 138";
      const haloR = boxW * (item.isSweepOnly ? 1.55 : is31Or26 ? 1.55 : 1.75);
      const glowHalo = ctx.createRadialGradient(
        boxCx,
        boxCy,
        6,
        boxCx,
        boxCy,
        haloR
      );
      const peakHaloA = item.isSweepOnly ? 0.34 : is31Or26 ? 0.36 : 0.56;
      glowHalo.addColorStop(0, `rgba(${haloRgb}, ${peakHaloA * bp})`);
      glowHalo.addColorStop(0.55, `rgba(${haloRgb}, ${peakHaloA * 0.4 * bp})`);
      glowHalo.addColorStop(1, `rgba(${haloRgb}, 0)`);
      ctx.fillStyle = glowHalo;
      ctx.beginPath();
      ctx.arc(boxCx, boxCy, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.translate(boxCx, boxCy);
      ctx.scale(boxScale, boxScale);

      const baseBg = is31D ? "#2563EB" : is26D ? "#F97316" : "#282F3B";
      const pulseBg = is31D
        ? lerpColorHex(baseBg, "#60A5FA", bp * (item.isSweepOnly ? 0.50 : 0.48))
        : is26D
          ? lerpColorHex(baseBg, "#FDBA74", bp * (item.isSweepOnly ? 0.46 : 0.45))
          : lerpColorHex(baseBg, "#64748B", bp * (item.isSweepOnly ? 0.68 : 0.78));

      ctx.save();
      ctx.shadowColor = is26D
        ? `rgba(254, 215, 170, ${0.58 * bp})`
        : is31D
          ? `rgba(191, 219, 254, ${0.58 * bp})`
          : `rgba(248, 250, 252, ${(item.isSweepOnly ? 0.62 : 0.90) * bp})`;
      ctx.shadowBlur = (item.isSweepOnly ? 15 : is31Or26 ? 15 : 24) * bp;
      ctx.fillStyle = pulseBg;
      ctx.beginPath();
      ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, boxRadius);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = is26D
        ? "#000000"
        : is31D
          ? "#FFFFFF"
          : lerpColorHex("#CBD5E1", "#FFFFFF", bp * 0.85);
      ctx.shadowColor = is26D
        ? `rgba(255, 247, 237, ${0.42 * bp})`
        : is31D
          ? `rgba(255, 255, 255, ${0.52 * bp})`
          : `rgba(255, 255, 255, ${(item.isSweepOnly ? 0.58 : 0.85) * bp})`;
      ctx.shadowBlur = (item.isSweepOnly ? 8 : is31Or26 ? 8 : 12) * bp;
      ctx.font = `700 ${digitFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
      ctx.fillText(SEKAR_18_DIGITS[item.mod18], 0, 2);
      ctx.restore();
      ctx.restore();
    }
  }

  // Büyütülüp parlatılan basamak numaraları (ör. Ala 18 & 19 sırasında 18 ve 19, 3.5x ölçek)
  if (deferredIndices.length > 0) {
    const baseIdxSize = boxW >= 72 ? 25 : lerp(12, 20, sizeT);
    for (const item of deferredIndices) {
      const t = item.hl.intensity;
      const targetMult = item.hl.scaleMult ?? 1.45;
      const s = 1 + (targetMult - 1) * t;
      const drawX = item.cxPos + (item.hl.offsetX ?? 0);

      ctx.save();
      const haloR = 38 * Math.max(1, s * 0.55);
      const halo = ctx.createRadialGradient(drawX, indexY, 3, drawX, indexY, haloR);
      halo.addColorStop(0, `rgba(255, 255, 255, ${0.72 * t})`);
      halo.addColorStop(0.5, `rgba(255, 255, 255, ${0.28 * t})`);
      halo.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(drawX, indexY, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.translate(drawX, indexY);
      ctx.scale(s, s);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = "rgba(255, 255, 255, 0.98)";
      ctx.shadowBlur = 24 * t;
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `700 ${(baseIdxSize + 2).toFixed(2)}px "IBM Plex Mono", monospace`;
      ctx.fillText(String(item.displayIndex), 0, 0);
      ctx.restore();
    }
  }

  ctx.restore();
  return { indexCoords, pairCoords, boxCenterCoords };
}

export interface RenderSegmentTiming {
  kind: "narrator" | "verse";
  text?: string;
  startProgress: number;
  endProgress: number;
  verseRef?: string;
  verseArabic?: string;
  verseTurkish?: string;
  verseLines?: {
    verseNumber: string;
    arabic: string;
    turkish: string;
    neonNumber?: boolean;
  }[];
  emphasisWords?: WordEmphasis[];
  wordTimings?: TimedWordSpan[];
  keepTurkishDock?: boolean;
  visualPhase?: string;
}

const TOP_WAIT_Y = 104;
const TOP_WAIT_SUB_Y = 96;
const TOP_WAIT_DIVIDER_Y = 172;
const TOP_WAIT_31_OFFSET = -456;
const TOP_WAIT_26_OFFSET = 456;
const SCENE1_OPENING_QUESTION_RAW = "Allah bu örnekle ne demek istedi?";
const SCENE1_OPENING_QUESTION = '"Allah bu örnekle ne demek istedi?"';
const SCENE1_OPENING_ARABIC =
  "مَاذَا أَرَادَ اللَّهُ بِهَٰذَا مَثَلًا ۚ كَذَٰلِكَ يُضِلُّ اللَّهُ مَنْ يَشَاءُ وَيَهْدِي مَنْ يَشَاءُ";
const SCENE1_OPENING_LINE2 =
  "Böylece Allah dilediğini saptırır, dilediğini hidayet eder...";

function measureTopQuestionFontSize(
  ctx: CanvasRenderingContext2D,
  _canvasWidth = 1080
): number {
  const badgeFontSize = 55;
  ctx.save();
  ctx.font = `700 ${badgeFontSize}px "IBM Plex Mono", monospace`;
  const w31 = Math.max(badgeFontSize * 1.65, ctx.measureText("31").width + 24);
  const w26 = Math.max(badgeFontSize * 1.65, ctx.measureText("26").width + 24);
  const pad = Math.max(8, badgeFontSize * 0.22);
  const dotsSpanW =
    TOP_WAIT_26_OFFSET - TOP_WAIT_31_OFFSET - (w31 / 2 + w26 / 2) - 2 * pad;
  const maxW = Math.max(240, dotsSpanW - 36);

  let chosen = 16;
  for (let fs = 36; fs >= 16; fs -= 0.5) {
    ctx.font = `600 ${fs}px "Plus Jakarta Sans", Arial, sans-serif`;
    const quoteW = ctx.measureText('"').width;
    const rawW = measureEmphasizedLineWidth(
      ctx,
      SCENE1_OPENING_QUESTION_RAW,
      fs,
      600
    );
    const totalW = rawW + quoteW * 2 + 4;
    if (totalW <= maxW) {
      chosen = fs;
      break;
    }
  }
  ctx.restore();
  return chosen;
}

function drawTopQuestionSentence(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  y: number,
  fontSize: number,
  baseColor: string,
  highlightColor: string,
  quoteAlpha: number,
  alpha: number,
  highlightProgress = 1
) {
  if (alpha <= 0.01) return;
  const rawW = measureEmphasizedLineWidth(
    ctx,
    SCENE1_OPENING_QUESTION_RAW,
    fontSize,
    600
  );

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textBaseline = "middle";
  drawEmphasizedTextLine(
    ctx,
    SCENE1_OPENING_QUESTION_RAW,
    centerX,
    y,
    fontSize,
    baseColor,
    [{ word: "örnekle", color: highlightColor, startRatio: 0, endRatio: 0.01 }],
    highlightProgress,
    "center",
    600
  );

  if (quoteAlpha > 0.01) {
    ctx.globalAlpha = alpha * clamp01(quoteAlpha);
    ctx.fillStyle = baseColor;
    ctx.font = `600 ${fontSize.toFixed(1)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = "right";
    ctx.fillText('"', centerX - rawW / 2 - 2, y);
    ctx.textAlign = "left";
    ctx.fillText('"', centerX + rawW / 2 + 2, y);
  }
  ctx.restore();
}

function measureScene1OpeningQuestion(
  ctx: CanvasRenderingContext2D,
  width: number
) {
  const maxW = width - 116;
  const leftTextX = 58;
  const arabicFontSize = 54;
  const arabicLineH = arabicFontSize * 1.56;
  ctx.save();
  ctx.font = `700 ${arabicFontSize}px "Amiri", "Noto Naskh Arabic", "Noto Sans Arabic", serif`;
  const arLines = wrapTextLines(ctx, SCENE1_OPENING_ARABIC, maxW);
  const arH = arLines.length * arabicLineH;
  const arToTrGap = arLines.length > 0 ? 44 : 0;

  let trFontSize = 34;
  for (const sent of [SCENE1_OPENING_QUESTION_RAW, SCENE1_OPENING_LINE2]) {
    while (trFontSize > 26) {
      ctx.font = `600 ${trFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
      if (ctx.measureText(sent).width <= maxW) break;
      trFontSize -= 1;
    }
  }
  ctx.restore();
  const line1W = measureEmphasizedLineWidth(
    ctx,
    SCENE1_OPENING_QUESTION_RAW,
    trFontSize,
    600
  );

  return {
    trFontSize,
    startCenterX: leftTextX + line1W / 2,
    startY: 580 + 124 + arH + arToTrGap,
  };
}

function getPhaseTiming(
  segmentTimings: RenderSegmentTiming[] | undefined,
  visualPhase: string,
  fallbackStart: number,
  fallbackEnd: number
) {
  const matches = segmentTimings?.filter((s) => s.visualPhase === visualPhase);
  if (matches && matches.length > 0) {
    return {
      startProgress: matches[0].startProgress,
      endProgress: matches[matches.length - 1].endProgress,
    };
  }
  return { startProgress: fallbackStart, endProgress: fallbackEnd };
}

function phaseProgress(
  p: number,
  timing: { startProgress: number; endProgress: number }
): number {
  return clamp01(
    (p - timing.startProgress) /
      Math.max(0.005, timing.endProgress - timing.startProgress)
  );
}

function pulseWindow(localP: number, start: number, end: number): number {
  if (localP <= start || localP >= end) return 0;
  const t = clamp01((localP - start) / Math.max(0.005, end - start));
  return Math.pow(Math.sin(t * Math.PI), 1.35);
}

function cleanWordToken(word: string): string {
  return word
    .toLocaleLowerCase("tr-TR")
    .replace(/[.,!?;:"'()“”‘’│…]/g, "")
    .trim();
}

function foldTurkishForMatch(token: string): string {
  return cleanWordToken(token)
    .replace(/[âä]/g, "a")
    .replace(/[îï]/g, "i")
    .replace(/[ûü]/g, "u")
    .replace(/ğ/g, "g")
    .replace(/ş/g, "s")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/['’]/g, "");
}

function tokenMatchesNeedle(token: string, needle: string): boolean {
  const clean = cleanWordToken(token);
  const cleanN = cleanWordToken(needle);
  if (!clean || !cleanN) return false;
  if (clean === cleanN || clean.includes(cleanN)) return true;
  const folded = foldTurkishForMatch(clean);
  const foldedN = foldTurkishForMatch(cleanN);
  return folded.length > 0 && foldedN.length > 0 && (folded === foldedN || folded.includes(foldedN));
}

function findWordIdxInTimings(
  words: TimedWordSpan[] | undefined,
  needles: string[],
  startFromIdx = 0
): number {
  if (!words || words.length === 0) return -1;
  for (let i = Math.max(0, startFromIdx); i < words.length; i++) {
    if (needles.some((n) => tokenMatchesNeedle(words[i].word, n))) {
      return i;
    }
  }
  return -1;
}

function findWordSequenceIdxInTimings(
  words: TimedWordSpan[] | undefined,
  patterns: (string | string[])[],
  startFromIdx = 0
): { startIdx: number; endIdx: number } {
  if (!words || words.length === 0) return { startIdx: -1, endIdx: -1 };
  const from = Math.max(0, startFromIdx);
  for (let i = from; i < words.length; i++) {
    for (const pat of patterns) {
      if (typeof pat === "string") {
        if (tokenMatchesNeedle(words[i].word, pat)) {
          return { startIdx: i, endIdx: i };
        }
      } else if (pat.length > 0 && i + pat.length <= words.length) {
        let allMatch = true;
        for (let k = 0; k < pat.length; k++) {
          if (!tokenMatchesNeedle(words[i + k].word, pat[k])) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          return { startIdx: i, endIdx: i + pat.length - 1 };
        }
      }
    }
  }
  return { startIdx: -1, endIdx: -1 };
}

function getWordRatioInTimings(
  words: TimedWordSpan[] | undefined,
  idx: number,
  fallbackRatio: number,
  useEnd = false
): number {
  if (!words || idx < 0 || idx >= words.length) return fallbackRatio;
  return useEnd ? words[idx].endRatio : words[idx].startRatio;
}

function findWordRatioInTimings(
  words: TimedWordSpan[] | undefined,
  needles: string[],
  fallbackRatio: number,
  startFromIdx = 0,
  useEnd = false
): number {
  const idx = findWordIdxInTimings(words, needles, startFromIdx);
  return getWordRatioInTimings(words, idx, fallbackRatio, useEnd);
}

function findWordSequenceRatioInTimings(
  words: TimedWordSpan[] | undefined,
  patterns: (string | string[])[],
  fallbackRatio: number,
  startFromIdx = 0,
  useEnd = false
): number {
  const { startIdx, endIdx } = findWordSequenceIdxInTimings(words, patterns, startFromIdx);
  const targetIdx = useEnd ? endIdx : startIdx;
  return getWordRatioInTimings(words, targetIdx, fallbackRatio, useEnd);
}

function buildEstimatedWordTimings(text?: string): TimedWordSpan[] | undefined {
  if (!text) return undefined;
  const rawWords = text.split(/\s+/).filter(Boolean);
  if (rawWords.length === 0) return undefined;
  const weights = rawWords.map((w) => Math.max(1, cleanWordToken(w).length) + 1.2);
  const sumW = weights.reduce((acc, w) => acc + w, 0) || rawWords.length;
  let acc = 0;
  return rawWords.map((word, idx) => {
    const startRatio = acc / sumW;
    acc += weights[idx];
    const endRatio = acc / sumW;
    return {
      word,
      startSec: startRatio,
      endSec: endRatio,
      startRatio,
      endRatio,
    };
  });
}

function segMatchesText(
  seg: RenderSegmentTiming,
  needles: string[]
): boolean {
  const raw = (seg.text || seg.wordTimings?.map((w) => w.word).join(" ") || "")
    .toLocaleLowerCase("tr-TR");
  const foldedRaw = foldTurkishForMatch(raw);
  return (
    raw.length > 0 &&
    needles.some((n) => raw.includes(n) || foldedRaw.includes(foldTurkishForMatch(n)))
  );
}

/**
 * Çember çevresine YALNIZCA dışa dönük 114 çentik ve X eksenine paralel (rotasyonsuz) 1..114 rakamlarını çizer.
 * 19'un katı sure çentikleri ve sayıları belirgin şekilde daha büyük ve vurgulu görünür.
 */
function drawCircumference114TicksAndNumbers(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  visibleCount: number,
  alpha: number,
  showAllTipNumbers = true,
  tipNumbersAlpha = 1,
  introExpandT = 0,
  minorTipNumbersAlpha?: number,
  showZeroWhileDrawing = false,
  layer: "all" | "ticks" | "numbers" = "all"
) {
  if (visibleCount <= 0 || alpha <= 0.01) return;
  const expand = clamp01(introExpandT);
  const scaleMult = lerp(1, 3, expand);
  const majorTickLen = 14 * scaleMult;
  const minorTickLen = lerp(11, 24, expand);
  const majorFontPx = Math.round(26 * scaleMult);
  const minorFontPx = Math.round(lerp(11, 15, expand));
  const majorLabelOffset = lerp(12, 42, expand);
  const minorLabelOffsetBase = lerp(13, 18, expand);
  const majorDotR = lerp(3.4, 5.2, expand);
  const majorLineW = lerp(5.2, 6.8, expand);
  const minorLineW = lerp(2.0, 2.5, expand);
  const resolvedMinorTipAlpha =
    minorTipNumbersAlpha !== undefined
      ? clamp01(minorTipNumbersAlpha)
      : showAllTipNumbers
        ? clamp01(tipNumbersAlpha)
        : 0;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  if (layer === "all" || layer === "ticks") {
    for (let i = 0; i < visibleCount; i++) {
      const a = -(i / 114) * Math.PI * 2;
      const isMajor = i % 19 === 0;
      const tickLen = isMajor ? majorTickLen : minorTickLen;

      ctx.strokeStyle = isMajor ? "#64748B" : "rgba(148, 163, 184, 0.84)";
      ctx.lineWidth = isMajor ? majorLineW : minorLineW;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.lineTo(cx + Math.cos(a) * (r + tickLen), cy + Math.sin(a) * (r + tickLen));
      ctx.stroke();

      if (isMajor) {
        ctx.fillStyle = "#64748B";
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * (r + tickLen), cy + Math.sin(a) * (r + tickLen), majorDotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  if (layer === "all" || layer === "numbers") {
    for (let i = 0; i < visibleCount; i++) {
      const a = -(i / 114) * Math.PI * 2;
      const isMajor = i % 19 === 0;
      const tickLen = isMajor ? majorTickLen : minorTickLen;
      const numAlpha = isMajor ? clamp01(tipNumbersAlpha) : resolvedMinorTipAlpha;
      if (numAlpha > 0.01) {
        const isZeroDraw = showZeroWhileDrawing && i === 0;
        const numLabel = isZeroDraw ? "0" : String(i === 0 ? 114 : i);
        const minorStagger = !isMajor && expand > 0.02 ? (i % 2 === 1 ? 15 * expand : 0) : 0;
        const labelR =
          r + tickLen + (isMajor ? majorLabelOffset : minorLabelOffsetBase + minorStagger);
        const lx = cx + Math.cos(a) * labelR;
        const ly = cy + Math.sin(a) * labelR;

        ctx.save();
        ctx.globalAlpha = alpha * numAlpha;
        ctx.font = isMajor
          ? `700 ${majorFontPx}px "IBM Plex Mono", monospace`
          : `600 ${minorFontPx}px "IBM Plex Mono", monospace`;
        ctx.strokeStyle = "rgba(6, 9, 15, 0.95)";
        ctx.lineWidth = isMajor ? 4.2 : 3;
        ctx.lineJoin = "round";
        ctx.strokeText(numLabel, lx, ly);
        ctx.fillStyle = isZeroDraw
          ? "#F8FAFC"
          : isMajor
            ? SEKAR_COLORS.orange2938Light
            : "rgba(148, 163, 184, 0.85)";
        ctx.fillText(numLabel, lx, ly);
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

/**
 * 360 birimini 60° aralıklarla açık gri renkte, 114 çentiklerinin arkasında daha ince ve uzun çizer;
 * rakamları (60, 120, 180, 240, 300, 360) 114 rakamlarının daha dışında yer alır.
 */
function drawCircumference360BlueTicksAndNumbers(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sweepRatio: number,
  alpha: number,
  layer: "all" | "ticks" | "numbers" = "all"
) {
  if (sweepRatio <= 0.005 || alpha <= 0.01) return;
  const anglesDeg = [60, 120, 180, 240, 300, 360];
  const tickLen = 46;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '700 22px "IBM Plex Mono", monospace';

  if (layer === "all" || layer === "ticks") {
    for (const deg of anglesDeg) {
      const ratio = deg / 360;
      if (sweepRatio + 0.005 < ratio) continue;
      const itemReveal = easeOutCubic(clamp01((sweepRatio - (ratio - 0.12)) / 0.12));
      const a = -ratio * Math.PI * 2;

      ctx.save();
      ctx.globalAlpha = alpha * itemReveal;
      ctx.strokeStyle = "#CBD5E1";
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.lineTo(cx + Math.cos(a) * (r + tickLen), cy + Math.sin(a) * (r + tickLen));
      ctx.stroke();
      ctx.restore();
    }
  }

  if (layer === "all" || layer === "numbers") {
    for (const deg of anglesDeg) {
      const ratio = deg / 360;
      if (sweepRatio + 0.005 < ratio) continue;
      const itemReveal = easeOutCubic(clamp01((sweepRatio - (ratio - 0.12)) / 0.12));
      const a = -ratio * Math.PI * 2;
      const labelR =
        deg === 180
          ? r + tickLen + 36
          : deg === 360
            ? r + tickLen + 26
            : r + tickLen + 24;

      ctx.save();
      ctx.globalAlpha = alpha * itemReveal;
      ctx.strokeStyle = "rgba(6, 9, 15, 0.95)";
      ctx.lineWidth = 4.2;
      ctx.lineJoin = "round";
      const lx = cx + Math.cos(a) * labelR;
      const ly = cy + Math.sin(a) * labelR;
      ctx.strokeText(String(deg), lx, ly);
      ctx.fillStyle = "#94A3B8";
      ctx.fillText(String(deg), lx, ly);
      ctx.restore();
    }
  }
  ctx.restore();
}

/**
 * Çember yayı boyunca iç kenara yakın kavisli çevre etiketi ("114 SURE", "6236 AYET", "360 BİRİM")
 */
function drawCurvedRimLabel(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  labelRadius: number,
  text: string,
  centerAngleRad: number,
  font: string,
  color: string,
  alpha = 1
) {
  if (!text || alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const chars = text.split("");
  const charWidths = chars.map((ch) => ctx.measureText(ch).width + 2.5);
  const totalWidth = charWidths.reduce((s, w) => s + w, 0);
  const totalAngle = totalWidth / Math.max(40, labelRadius);

  // Üst yarıda soldan sağa okunacak şekilde açı artışı (canvas y-aşağı olduğu için + açı saat yönüdür)
  const isTopHalf = Math.sin(centerAngleRad) <= 0;
  let angleCursor = isTopHalf
    ? centerAngleRad - totalAngle / 2
    : centerAngleRad + totalAngle / 2;

  for (let i = 0; i < chars.length; i++) {
    const stepAngle = charWidths[i] / Math.max(40, labelRadius);
    const charAngle = isTopHalf
      ? angleCursor + stepAngle / 2
      : angleCursor - stepAngle / 2;

    ctx.save();
    ctx.translate(
      cx + Math.cos(charAngle) * labelRadius,
      cy + Math.sin(charAngle) * labelRadius
    );
    ctx.rotate(isTopHalf ? charAngle + Math.PI / 2 : charAngle - Math.PI / 2);
    ctx.strokeText(chars[i], 0, 0);
    ctx.fillText(chars[i], 0, 0);
    ctx.restore();

    angleCursor += isTopHalf ? stepAngle : -stepAngle;
  }

  ctx.restore();
}

/**
 * Yatay eksen (çap) üzerindeki kısa boylu 114 çentik ve büyük puntolu 114 SURE / 6236 AYET yazıları
 */
function drawDiameterAxisTicksAndLabels(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  opts: {
    showTicks?: boolean;
    tickHalfLen?: number;
    tickColor?: string;
    tickWidth?: number;
    labelAlpha114?: number;
    labelAlpha6236?: number;
    label114Text?: string;
    label6236Text?: string;
    fontPx?: number;
    wingRatio?: number;
    yOffset?: number;
  } = {}
) {
  const {
    showTicks = true,
    tickHalfLen = 3.5,
    tickColor = SEKAR_COLORS.turquoise,
    tickWidth = 1.4,
    labelAlpha114 = 1,
    labelAlpha6236 = 1,
    label114Text = "114 SURE",
    label6236Text = "6236 AYET",
    fontPx = 28,
    wingRatio = 0.56,
    yOffset = -24,
  } = opts;

  if (showTicks) {
    ctx.save();
    ctx.strokeStyle = tickColor;
    ctx.lineWidth = Math.max(2.2, tickWidth * 1.75);
    ctx.lineCap = "round";
    ctx.setLineDash([0.5, 4.8]);
    const dotY = cy + Math.max(4, tickHalfLen + 1.5);
    ctx.beginPath();
    ctx.moveTo(cx - r + 4, dotY);
    ctx.lineTo(cx + r - 4, dotY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
  ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
  ctx.lineWidth = 4.5;
  ctx.lineJoin = "round";

  if (labelAlpha114 > 0.01) {
    ctx.globalAlpha = labelAlpha114;
    ctx.strokeText(label114Text, cx - r * wingRatio, cy + yOffset);
    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.fillText(label114Text, cx - r * wingRatio, cy + yOffset);
  }
  if (labelAlpha6236 > 0.01) {
    ctx.globalAlpha = labelAlpha6236;
    ctx.strokeText(label6236Text, cx + r * wingRatio, cy + yOffset);
    ctx.fillStyle = SEKAR_COLORS.turquoise;
    ctx.fillText(label6236Text, cx + r * wingRatio, cy + yOffset);
  }
  ctx.restore();
}

/**
 * Çember birimlerini 90° konumunda (üst merkezde) 114 / 360 / 6236 olarak alt alta,
 * eksen birimlerini ise merkez noktanın altında 114 / 360 / 6236 olarak alt alta çizer.
 */
function drawStackedCircleAndAxisUnits(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  opts: {
    circAlpha114?: number;
    circAlpha360?: number;
    circAlpha6236?: number;
    circLabel114?: string;
    circLabel360?: string;
    circLabel6236?: string;
    axisAlpha114?: number;
    axisAlpha360?: number;
    axisAlpha6236?: number;
    axisLabel114?: string;
    axisLabel360?: string;
    axisLabel6236?: string;
    axisScale114?: number;
    axisScale360?: number;
    axisScale6236?: number;
    circScale114?: number;
    circScale360?: number;
    circScale6236?: number;
    glow114?: number;
    glow360?: number;
    glow6236?: number;
    circGlow114?: number;
    circGlow360?: number;
    circGlow6236?: number;
    axisGlow114?: number;
    axisGlow360?: number;
    axisGlow6236?: number;
    fixedUnitCol?: boolean;
    unitAlpha114?: number;
    unitAlpha360?: number;
    unitAlpha6236?: number;
    unitGlow114?: number;
    unitGlow360?: number;
    unitGlow6236?: number;
    circOffsetX?: number;
    circTopRatio?: number;
    fontPx?: number;
    axisMergeT?: number;
    mergedCircLineProg?: number;
    mergedAxisLineProg?: number;
    preMergeCircLineAlpha?: number;
    arrowLightSlideT?: number;
    circArrowLightSlideT?: number;
    axisArrowLightSlideT?: number;
    overallAlpha?: number;
  } = {}
) {
  const {
    circAlpha114 = 0,
    circAlpha360 = 0,
    circAlpha6236 = 0,
    circLabel114 = "114 birim",
    circLabel360 = "360 birim",
    circLabel6236 = "6236 birim",
    axisAlpha114 = 0,
    axisAlpha360 = 0,
    axisAlpha6236 = 0,
    axisLabel114 = "114 birim",
    axisLabel360 = "360 birim",
    axisLabel6236 = "6236 birim",
    axisScale114 = 1,
    axisScale360 = 1,
    axisScale6236 = 1,
    circScale114 = 1,
    circScale360 = 1,
    circScale6236 = 1,
    glow114 = 0,
    glow360 = 0,
    glow6236 = 0,
    circGlow114 = glow114,
    circGlow360 = glow360,
    circGlow6236 = glow6236,
    axisGlow114 = glow114,
    axisGlow360 = glow360,
    axisGlow6236 = glow6236,
    fixedUnitCol = false,
    unitAlpha114 = 1,
    unitAlpha360 = 1,
    unitAlpha6236 = 1,
    unitGlow114 = 0,
    unitGlow360 = 0,
    unitGlow6236 = 0,
    circOffsetX = 18,
    circTopRatio = 0.72,
    fontPx = 24,
    axisMergeT = 0,
    mergedCircLineProg,
    mergedAxisLineProg,
    preMergeCircLineAlpha = 1,
    arrowLightSlideT = 0,
    circArrowLightSlideT,
    axisArrowLightSlideT,
    overallAlpha = 1,
  } = opts;

  const gAlpha = clamp01(overallAlpha);
  if (gAlpha <= 0.01) return;
  const effCircAlpha114 = circAlpha114 * gAlpha;
  const effCircAlpha360 = circAlpha360 * gAlpha;
  const effCircAlpha6236 = circAlpha6236 * gAlpha;
  const effAxisAlpha114 = axisAlpha114 * gAlpha;
  const effAxisAlpha360 = axisAlpha360 * gAlpha;
  const effAxisAlpha6236 = axisAlpha6236 * gAlpha;

  const mergeT = clamp01(axisMergeT);

  ctx.save();
  ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
  const unitColSpaceW = ctx.measureText(" ").width;
  const unitColBirimW = ctx.measureText("birim").width;
  const unitBlockW = unitColSpaceW + unitColBirimW;
  const getNumWordWidth = (lbl: string) => {
    const sIdx = lbl.indexOf(" ");
    return ctx.measureText(sIdx >= 0 ? lbl.slice(0, sIdx) : lbl).width;
  };
  const getUnitWordWidth = (lbl: string) => {
    const sIdx = lbl.indexOf(" ");
    if (sIdx < 0) return 0;
    return ctx.measureText(lbl.slice(sIdx + 1)).width;
  };
  const measureStackMaxW = (labels: string[]) => {
    let maxW = fixedUnitCol ? ctx.measureText("6236 birim").width : 0;
    for (const lbl of labels) {
      if (lbl) maxW = Math.max(maxW, ctx.measureText(lbl).width);
    }
    return maxW;
  };
  const unitColDereceW = ctx.measureText("derece").width;
  const circLabelsAll = [circLabel114, circLabel360, circLabel6236].filter(Boolean);
  const circNumMaxW = circLabelsAll.reduce(
    (acc, lbl) => Math.max(acc, getNumWordWidth(lbl)),
    ctx.measureText("6236").width
  );
  const circUnitMaxW = fixedUnitCol
    ? Math.max(unitColBirimW, unitColDereceW)
    : circLabelsAll.reduce(
        (acc, lbl) => Math.max(acc, getUnitWordWidth(lbl)),
        unitColBirimW
      );
  ctx.restore();

  const drawStackRow = (
    text: string,
    rightAnchorX: number,
    y: number,
    color: string,
    alpha: number,
    scale = 1,
    glow = 0,
    unitAlpha = 1,
    unitGlow = 0
  ) => {
    if (alpha <= 0.01) return;
    const effScale = scale * (1 + 0.24 * glow);
    const effAlpha = Math.min(1, alpha + 0.22 * glow);
    ctx.save();
    ctx.translate(rightAnchorX, y);
    if (effScale !== 1) ctx.scale(effScale, effScale);
    ctx.textBaseline = "middle";
    ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
    ctx.lineWidth = 4.5;
    ctx.lineJoin = "round";

    if (fixedUnitCol) {
      const spaceIdx = text.indexOf(" ");
      const numPart = spaceIdx >= 0 ? text.slice(0, spaceIdx) : text;
      const unitPart = spaceIdx >= 0 ? text.slice(spaceIdx + 1) : "";

      // Rakam kısmı her zaman sabit kalır (silinmez ve kaymaz)
      ctx.save();
      ctx.globalAlpha = effAlpha;
      ctx.textAlign = "right";
      if (glow > 0.02) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 24 * glow;
      }
      ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
      ctx.strokeText(numPart, -unitBlockW, 0);
      ctx.fillStyle = glow > 0.35 ? "#FFFFFF" : color;
      ctx.fillText(numPart, -unitBlockW, 0);
      if (glow > 0.05) {
        ctx.globalAlpha = effAlpha * glow * 0.65;
        ctx.fillStyle = color;
        ctx.fillText(numPart, -unitBlockW, 0);
      }
      ctx.restore();

      // Birim ismi (bağımsız parlatma, sönümlenme ve daktilo efektleri desteklenir)
      const uEffGlow = Math.max(glow, unitGlow);
      const uAlpha = Math.min(1, effAlpha * unitAlpha + 0.2 * unitGlow * unitAlpha);
      if (unitPart && uAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = uAlpha;
        ctx.textAlign = "left";
        if (uEffGlow > 0.02) {
          ctx.shadowColor = color;
          ctx.shadowBlur = 22 * uEffGlow;
        }
        ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
        ctx.strokeText(unitPart, -unitColBirimW, 0);
        ctx.fillStyle = uEffGlow > 0.25 ? "#FFFFFF" : color;
        ctx.fillText(unitPart, -unitColBirimW, 0);
        if (uEffGlow > 0.05) {
          ctx.globalAlpha = uAlpha * uEffGlow * 0.65;
          ctx.fillStyle = color;
          ctx.fillText(unitPart, -unitColBirimW, 0);
        }
        ctx.restore();
      }
    } else {
      ctx.globalAlpha = effAlpha;
      ctx.textAlign = "right";
      if (glow > 0.02) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 24 * glow;
      }
      ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
      ctx.strokeText(text, 0, 0);
      ctx.fillStyle = glow > 0.35 ? "#FFFFFF" : color;
      ctx.fillText(text, 0, 0);
      if (glow > 0.05) {
        ctx.globalAlpha = effAlpha * glow * 0.65;
        ctx.fillStyle = color;
        ctx.fillText(text, 0, 0);
      }
    }
    ctx.restore();
  };

  const drawBracketWithConnector = (
    rows: { label: string; y: number; alpha: number }[],
    rightAnchorX: number,
    mode: "circumference" | "axis",
    bracketAlphaMult = 1
  ) => {
    const visible = rows.filter((row) => row.alpha > 0.005);
    if (visible.length < 2) return;

    const topRow = visible[0];
    const botRow = visible[visible.length - 1];
    const bracketAlpha =
      visible.reduce((acc, row) => Math.max(acc, row.alpha), 0) *
      0.88 *
      clamp01(bracketAlphaMult);
    if (bracketAlpha <= 0.01) return;

    ctx.save();
    ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
    const maxDrawnUnitW = fixedUnitCol
      ? Math.max(
          unitColDereceW,
          visible.reduce(
            (acc, row) => Math.max(acc, getUnitWordWidth(row.label)),
            unitColBirimW
          )
        )
      : unitColBirimW;
    const maxDrawnNumW = fixedUnitCol
      ? visible.reduce(
          (acc, row) => Math.max(acc, getNumWordWidth(row.label)),
          0
        )
      : visible.reduce(
          (acc, row) => Math.max(acc, ctx.measureText(row.label).width),
          0
        );
    ctx.restore();

    ctx.save();
    const bracketTopY = topRow.y - fontPx * 0.42;
    const bracketBotY = botRow.y + fontPx * 0.42;
    const bracketMidY = (bracketTopY + bracketBotY) / 2;
    const spineX =
      rightAnchorX + Math.max(0, maxDrawnUnitW - unitColBirimW) + 16;
    const leftSpineX = fixedUnitCol
      ? rightAnchorX - unitBlockW - maxDrawnNumW - 16
      : rightAnchorX - maxDrawnNumW - 16;
    const armLen = 11;

    ctx.globalAlpha = bracketAlpha;
    ctx.strokeStyle =
      mode === "circumference"
        ? "rgba(226, 232, 240, 0.82)"
        : "rgba(148, 163, 184, 0.84)";
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Sağ tarafta sağa yaslı rakamları kapsayan köşeli parantez (])
    ctx.beginPath();
    ctx.moveTo(spineX - armLen, bracketTopY);
    ctx.lineTo(spineX, bracketTopY);
    ctx.lineTo(spineX, bracketBotY);
    ctx.lineTo(spineX - armLen, bracketBotY);
    ctx.stroke();

    const arrowColor =
      mode === "circumference"
        ? "rgba(226, 232, 240, 0.88)"
        : "rgba(203, 213, 225, 0.88)";
    ctx.strokeStyle = arrowColor;
    ctx.fillStyle = arrowColor;

    if (mode === "circumference") {
      // Köşeli parantezin orta yerinden çemberin çevresine uzanan ok
      const dy = bracketMidY - cy;
      const dxSq = r * r - dy * dy;
      if (dxSq > 100) {
        const rimX = cx + Math.sqrt(dxSq);
        const endX = rimX - 6;
        if (endX > spineX + 16) {
          const drawRightRimLine = (lineProg: number, lineAlphaMult: number) => {
            const pLine = clamp01(lineProg);
            if (pLine <= 0.005 || lineAlphaMult <= 0.01) return;
            const curEndX = lerp(spineX, endX, pLine);
            ctx.save();
            ctx.globalAlpha = bracketAlpha * lineAlphaMult;
            ctx.strokeStyle = arrowColor;
            ctx.fillStyle = arrowColor;
            ctx.beginPath();
            ctx.moveTo(spineX, bracketMidY);
            ctx.lineTo(curEndX, bracketMidY);
            ctx.stroke();

            const headProg = clamp01((pLine - 0.78) / 0.22);
            if (headProg > 0.01) {
              ctx.globalAlpha = bracketAlpha * lineAlphaMult * headProg;
              ctx.beginPath();
              ctx.moveTo(endX + 4, bracketMidY);
              ctx.lineTo(endX - 7, bracketMidY - 5);
              ctx.lineTo(endX - 7, bracketMidY + 5);
              ctx.closePath();
              ctx.fill();
            }
            ctx.restore();
          };

          if (mergedCircLineProg === undefined) {
            drawRightRimLine(1, 1);
          } else {
            if (preMergeCircLineAlpha > 0.01 && mergedCircLineProg <= 0.01) {
              drawRightRimLine(1, preMergeCircLineAlpha);
            }
            if (mergedCircLineProg > 0.005) {
              drawRightRimLine(mergedCircLineProg, 1);
            }
          }

          // Çevreye giden ok üzerinden kayan parlak ışık efekti + parlak nokta
          const slideRaw = clamp01(circArrowLightSlideT ?? arrowLightSlideT);
          const isCircArrowFull =
            mergedCircLineProg === undefined || mergedCircLineProg >= 0.99;
          if (slideRaw > 0.002 && slideRaw < 0.998 && isCircArrowFull) {
            const moveT = easeInOutCubic(clamp01(slideRaw / 0.94));
            const slideAlpha =
              easeOutCubic(clamp01(slideRaw / 0.08)) *
              (1 - easeOutCubic(clamp01((slideRaw - 0.92) / 0.08))) *
              gAlpha;
            if (slideAlpha > 0.01) {
              const dotX = lerp(spineX, rimX, moveT);
              const dotY = bracketMidY;
              const trailStart = Math.max(spineX, dotX - 70);
              const trailEnd = Math.min(endX + 4, dotX + 10);

              ctx.save();
              if (trailEnd > trailStart + 2) {
                const lightGrad = ctx.createLinearGradient(
                  trailStart,
                  dotY,
                  trailEnd,
                  dotY
                );
                lightGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
                lightGrad.addColorStop(0.55, "rgba(226, 232, 240, 0.78)");
                lightGrad.addColorStop(0.88, "rgba(255, 255, 255, 0.98)");
                lightGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

                ctx.globalAlpha = slideAlpha;
                ctx.shadowColor = "rgba(255, 255, 255, 0.95)";
                ctx.shadowBlur = 12;
                ctx.strokeStyle = lightGrad;
                ctx.lineWidth = 4.6;
                ctx.lineCap = "round";
                ctx.beginPath();
                ctx.moveTo(trailStart, dotY);
                ctx.lineTo(trailEnd, dotY);
                ctx.stroke();
              }

              const halo = ctx.createRadialGradient(dotX, dotY, 1, dotX, dotY, 16);
              halo.addColorStop(0, "rgba(255, 255, 255, 0.98)");
              halo.addColorStop(0.45, "rgba(255, 255, 255, 0.58)");
              halo.addColorStop(1, "rgba(255, 255, 255, 0)");
              ctx.globalAlpha = slideAlpha;
              ctx.shadowBlur = 0;
              ctx.fillStyle = halo;
              ctx.beginPath();
              ctx.arc(dotX, dotY, 16, 0, Math.PI * 2);
              ctx.fill();

              ctx.fillStyle = "#FFFFFF";
              ctx.beginPath();
              ctx.arc(dotX, dotY, 4.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            }
          }
        }
      }

      // Tek parçaya dönüştürüldüğünde sol tarafta ekseni ifade eden köşeli parantez ([) ve ardından eksene giden çizgi
      if (mergeT > 0.45) {
        const leftBracketIn = easeOutCubic(clamp01((mergeT - 0.45) / 0.48));
        if (leftBracketIn > 0.01) {
          const axisLineColor = "rgba(148, 163, 184, 0.86)";
          const axisArrowColor = "rgba(203, 213, 225, 0.90)";
          ctx.save();
          ctx.globalAlpha = bracketAlpha * leftBracketIn;
          ctx.strokeStyle = axisLineColor;
          ctx.lineWidth = 2.2;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.beginPath();
          ctx.moveTo(leftSpineX + armLen, bracketTopY);
          ctx.lineTo(leftSpineX, bracketTopY);
          ctx.lineTo(leftSpineX, bracketBotY);
          ctx.lineTo(leftSpineX + armLen, bracketBotY);
          ctx.stroke();
          ctx.restore();

          const axisLineP = clamp01(mergedAxisLineProg ?? 0);
          if (axisLineP > 0.005) {
            const targetAxisX = Math.max(cx - r * 0.62, leftSpineX - 44);
            const endAxisY = cy - 7;
            if (endAxisY > bracketMidY + 14 && leftSpineX > targetAxisX + 14) {
              const lenH = leftSpineX - targetAxisX;
              const lenV = endAxisY - bracketMidY;
              const totalLen = Math.max(1, lenH + lenV);
              const drawnLen = totalLen * axisLineP;

              ctx.save();
              ctx.globalAlpha = bracketAlpha * leftBracketIn;
              ctx.strokeStyle = axisArrowColor;
              ctx.fillStyle = axisArrowColor;
              ctx.lineWidth = 2.2;
              ctx.lineCap = "round";
              ctx.lineJoin = "round";
              ctx.beginPath();
              ctx.moveTo(leftSpineX, bracketMidY);
              if (drawnLen <= lenH) {
                ctx.lineTo(leftSpineX - drawnLen, bracketMidY);
              } else {
                ctx.lineTo(targetAxisX, bracketMidY);
                ctx.lineTo(targetAxisX, bracketMidY + (drawnLen - lenH));
              }
              ctx.stroke();

              const headP = clamp01((axisLineP - 0.80) / 0.20);
              if (headP > 0.01) {
                ctx.globalAlpha = bracketAlpha * leftBracketIn * headP;
                ctx.beginPath();
                ctx.moveTo(targetAxisX, endAxisY + 4);
                ctx.lineTo(targetAxisX - 5, endAxisY - 7);
                ctx.lineTo(targetAxisX + 5, endAxisY - 7);
                ctx.closePath();
                ctx.fill();
              }
              ctx.restore();

              // Eksene (çapa) giden ok üzerinden kayan parlak ışık efekti + parlak nokta
              const slideRaw = clamp01(axisArrowLightSlideT ?? arrowLightSlideT);
              if (
                slideRaw > 0.002 &&
                slideRaw < 0.998 &&
                axisLineP >= 0.99 &&
                leftBracketIn >= 0.95
              ) {
                const moveT = easeInOutCubic(clamp01(slideRaw / 0.94));
                const slideAlpha =
                  easeOutCubic(clamp01(slideRaw / 0.08)) *
                  (1 - easeOutCubic(clamp01((slideRaw - 0.92) / 0.08))) *
                  gAlpha;
                if (slideAlpha > 0.01) {
                  const lenToAxis = cy - bracketMidY;
                  const totalDotLen = lenH + lenToAxis;
                  const totalArrowLen = lenH + (endAxisY + 4 - bracketMidY);
                  const curDist = totalDotLen * moveT;
                  const pointAtAxisDist = (d: number) =>
                    d <= lenH
                      ? { x: leftSpineX - d, y: bracketMidY }
                      : { x: targetAxisX, y: bracketMidY + (d - lenH) };

                  const strokeSubSegment = (dStart: number, dEnd: number) => {
                    const c0 = Math.max(0, Math.min(totalArrowLen, dStart));
                    const c1 = Math.max(0, Math.min(totalArrowLen, dEnd));
                    if (c1 <= c0 + 1) return;
                    const p0 = pointAtAxisDist(c0);
                    const p1 = pointAtAxisDist(c1);
                    ctx.beginPath();
                    ctx.moveTo(p0.x, p0.y);
                    if (c0 < lenH && c1 > lenH) {
                      ctx.lineTo(targetAxisX, bracketMidY);
                    }
                    ctx.lineTo(p1.x, p1.y);
                    ctx.stroke();
                  };

                  const lDot = pointAtAxisDist(curDist);
                  ctx.save();
                  ctx.lineCap = "round";
                  ctx.lineJoin = "round";

                  ctx.globalAlpha = slideAlpha * 0.48;
                  ctx.shadowColor = "rgba(255, 255, 255, 0.88)";
                  ctx.shadowBlur = 14;
                  ctx.strokeStyle = "#CBD5E1";
                  ctx.lineWidth = 6.2;
                  strokeSubSegment(curDist - 70, curDist + 6);

                  ctx.globalAlpha = slideAlpha * 0.85;
                  ctx.shadowBlur = 8;
                  ctx.strokeStyle = "#F1F5F9";
                  ctx.lineWidth = 3.8;
                  strokeSubSegment(curDist - 36, curDist + 4);

                  ctx.globalAlpha = slideAlpha * 0.98;
                  ctx.shadowColor = "#FFFFFF";
                  ctx.shadowBlur = 6;
                  ctx.strokeStyle = "#FFFFFF";
                  ctx.lineWidth = 2.2;
                  strokeSubSegment(curDist - 16, curDist + 2);

                  const halo = ctx.createRadialGradient(
                    lDot.x,
                    lDot.y,
                    1,
                    lDot.x,
                    lDot.y,
                    16
                  );
                  halo.addColorStop(0, "rgba(255, 255, 255, 0.98)");
                  halo.addColorStop(0.45, "rgba(255, 255, 255, 0.58)");
                  halo.addColorStop(1, "rgba(255, 255, 255, 0)");
                  ctx.globalAlpha = slideAlpha;
                  ctx.shadowBlur = 0;
                  ctx.fillStyle = halo;
                  ctx.beginPath();
                  ctx.arc(lDot.x, lDot.y, 16, 0, Math.PI * 2);
                  ctx.fill();

                  ctx.fillStyle = "#FFFFFF";
                  ctx.beginPath();
                  ctx.arc(lDot.x, lDot.y, 4.5, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.restore();
                }
              }
            }
          }
        }
      }
    } else {
      // Köşeli parantezin orta yerinden yatay eksene uzanan dik açılı ok
      const targetX = Math.min(cx + r * 0.72, Math.max(spineX + 44, cx + r * 0.58));
      const endY = cy + 7;
      if (bracketMidY > endY + 14 && targetX > spineX + 14) {
        ctx.beginPath();
        ctx.moveTo(spineX, bracketMidY);
        ctx.lineTo(targetX, bracketMidY);
        ctx.lineTo(targetX, endY);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(targetX, endY - 4);
        ctx.lineTo(targetX - 5, endY + 7);
        ctx.lineTo(targetX + 5, endY + 7);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  };

  // Çember birimleri: 90° konumunda çember çevresine daha yakın, sağa yaslı alt alta 114, 360, 6236
  const circMaxW = measureStackMaxW([circLabel114, circLabel360, circLabel6236]);
  const visualMidOffset = fixedUnitCol
    ? (-unitBlockW - circNumMaxW + Math.max(0, circUnitMaxW - unitColBirimW)) / 2
    : -circMaxW / 2;
  const mergedCircRightX = cx - visualMidOffset;
  const circRightX = lerp(
    cx + circMaxW / 2 + circOffsetX,
    mergedCircRightX,
    mergeT
  );
  const circStep = Math.max(36, r * 0.125);
  const circTopY = cy - r * circTopRatio;
  drawStackRow(
    circLabel114,
    circRightX,
    circTopY,
    SEKAR_COLORS.goldNeonLight,
    effCircAlpha114,
    circScale114,
    circGlow114,
    unitAlpha114,
    unitGlow114
  );
  drawStackRow(
    circLabel360,
    circRightX,
    circTopY + circStep,
    "#7DD3FC",
    effCircAlpha360,
    circScale360,
    circGlow360,
    unitAlpha360,
    unitGlow360
  );
  drawStackRow(
    circLabel6236,
    circRightX,
    circTopY + circStep * 2,
    SEKAR_COLORS.turquoise,
    effCircAlpha6236,
    circScale6236,
    circGlow6236,
    unitAlpha6236,
    unitGlow6236
  );
  drawBracketWithConnector(
    [
      { label: circLabel114, y: circTopY, alpha: effCircAlpha114 },
      { label: circLabel360, y: circTopY + circStep, alpha: effCircAlpha360 },
      { label: circLabel6236, y: circTopY + circStep * 2, alpha: effCircAlpha6236 },
    ],
    circRightX,
    "circumference"
  );

  // Eksen birimleri: önce merkez noktanın altında görünür; birleşme sırasında 3 satır kayarak üst blokla tek parça olur
  const axisActiveLabels = [
    effAxisAlpha114 > 0.01 ? axisLabel114 : "",
    effAxisAlpha360 > 0.01 ? axisLabel360 : "",
    effAxisAlpha6236 > 0.01 ? axisLabel6236 : "",
  ];
  const axisMaxW = measureStackMaxW(axisActiveLabels);
  const axisBaseRightX = cx + axisMaxW / 2;
  const axisStep = Math.max(40, r * 0.142);
  const axisTopY = cy + r * 0.34;
  const oldAxisBracketFade = 1 - easeOutCubic(clamp01(mergeT / 0.28));
  const incomingRowCrossfade =
    mergeT <= 0.72 ? 1 : 1 - clamp01((mergeT - 0.72) / 0.28);

  if (mergeT < 0.995) {
    const curAxisRightX = lerp(axisBaseRightX, circRightX, mergeT);
    const curAxisY0 = lerp(axisTopY, circTopY, mergeT);
    const curAxisY1 = lerp(axisTopY + axisStep, circTopY + circStep, mergeT);
    const curAxisY2 = lerp(
      axisTopY + axisStep * 2,
      circTopY + circStep * 2,
      mergeT
    );

    drawStackRow(
      axisLabel114,
      curAxisRightX,
      curAxisY0,
      SEKAR_COLORS.goldNeonLight,
      effAxisAlpha114 * incomingRowCrossfade,
      axisScale114,
      axisGlow114,
      unitAlpha114,
      unitGlow114
    );
    drawStackRow(
      axisLabel360,
      curAxisRightX,
      curAxisY1,
      "#7DD3FC",
      effAxisAlpha360 * incomingRowCrossfade,
      axisScale360,
      axisGlow360,
      unitAlpha360,
      unitGlow360
    );
    drawStackRow(
      axisLabel6236,
      curAxisRightX,
      curAxisY2,
      SEKAR_COLORS.turquoise,
      effAxisAlpha6236 * incomingRowCrossfade,
      axisScale6236,
      axisGlow6236,
      unitAlpha6236,
      unitGlow6236
    );
    if (oldAxisBracketFade > 0.01) {
      drawBracketWithConnector(
        [
          { label: axisLabel114, y: axisTopY, alpha: effAxisAlpha114 },
          { label: axisLabel360, y: axisTopY + axisStep, alpha: effAxisAlpha360 },
          {
            label: axisLabel6236,
            y: axisTopY + axisStep * 2,
            alpha: effAxisAlpha6236,
          },
        ],
        axisBaseRightX,
        "axis",
        oldAxisBracketFade
      );
    }
  }
}

/**
 * 31 ve 26 rozetleri ile aralarındaki taban hizalı kesintisiz noktaları çizer
 */
function drawSekar3126WithDots(
  ctx: CanvasRenderingContext2D,
  x31: number,
  x26: number,
  badgeY: number,
  fontSize: number,
  alpha: number,
  dotsProgress = 1,
  dotColor = "#9CA3AF"
) {
  if (alpha <= 0.01) return;

  drawSekarPairBadge(ctx, "31", x31, badgeY, fontSize, "31", alpha);
  drawSekarPairBadge(ctx, "26", x26, badgeY, fontSize, "26", alpha);

  if (dotsProgress <= 0.01) return;

  ctx.save();
  ctx.font = `700 ${fontSize}px "IBM Plex Mono", monospace`;
  const w31 = Math.max(fontSize * 1.65, ctx.measureText("31").width + 24);
  const w26 = Math.max(fontSize * 1.65, ctx.measureText("26").width + 24);
  const pad = Math.max(8, fontSize * 0.22);
  const startDotX = x31 + w31 / 2 + pad;
  const endDotX = x26 - w26 / 2 - pad;

  if (endDotX > startDotX + 6) {
    const dotStep = Math.max(16, fontSize * 0.44);
    const dotCount = Math.max(3, Math.round((endDotX - startDotX) / dotStep) + 1);
    const dotY = badgeY + fontSize * 0.56; // Ayet metninin hafif altında, 31-26 alt hizasında
    const dotR = Math.max(3.2, fontSize * 0.088);
    const prog = clamp01(dotsProgress);

    ctx.fillStyle = dotColor;
    for (let i = 0; i < dotCount; i++) {
      const t = dotCount > 1 ? i / (dotCount - 1) : 0.5;
      const dotThreshold = t * 0.86;
      const dotAlpha = clamp01((prog - dotThreshold) / 0.14);
      if (dotAlpha <= 0.01) continue;
      const dotX = lerp(startDotX, endDotX, t);
      ctx.globalAlpha = alpha * dotAlpha;
      ctx.beginPath();
      ctx.arc(dotX, dotY, dotR * lerp(0.5, 1, dotAlpha), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Üstte kenarlara yakın 31 ........ 26 göstergesi
 * ve ortada noktaların hafif üzerinde "Allah bu örnekle ne demek istedi?" sorusu
 */
function drawWaitingTop3126(
  ctx: CanvasRenderingContext2D,
  cx: number,
  alpha: number,
  subtitleAlpha = alpha,
  canvasWidth = 1080,
  questionPulse = 0
) {
  drawSekar3126WithDots(
    ctx,
    cx + TOP_WAIT_31_OFFSET,
    cx + TOP_WAIT_26_OFFSET,
    TOP_WAIT_Y,
    55,
    alpha
  );

  if (subtitleAlpha > 0.01) {
    const qFontSize = measureTopQuestionFontSize(ctx, canvasWidth);
    const qScale = 1 + 0.075 * questionPulse;
    ctx.save();
    if (questionPulse > 0.01) {
      ctx.translate(cx, TOP_WAIT_SUB_Y);
      ctx.scale(qScale, qScale);
      ctx.translate(-cx, -TOP_WAIT_SUB_Y);
      ctx.shadowColor = `rgba(251, 146, 60, ${(0.55 * questionPulse).toFixed(2)})`;
      ctx.shadowBlur = 16 * questionPulse;
    }
    drawTopQuestionSentence(
      ctx,
      cx,
      TOP_WAIT_SUB_Y,
      qFontSize,
      questionPulse > 0.02
        ? lerpColorHex("#CBD5E1", "#FFFFFF", questionPulse * 0.65)
        : "rgba(203, 213, 225, 0.86)",
      questionPulse > 0.02
        ? lerpColorHex(SCENE1_ORANGE, "#FDBA74", questionPulse * 0.55)
        : SCENE1_ORANGE,
      1,
      subtitleAlpha
    );
    ctx.restore();

    const divY = TOP_WAIT_DIVIDER_Y;
    ctx.save();
    ctx.globalAlpha = subtitleAlpha * 0.65;
    ctx.strokeStyle = "#64748B";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, divY);
    ctx.lineTo(canvasWidth, divY);
    ctx.stroke();
    ctx.restore();
  }
}

interface BackgroundParallaxTransform {
  /** Always >= 1.06 overscan so parallax pan/zoom never reveals canvas edges */
  scale: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Computes a gentle, graded parallax depth transform (scale & pan) for the bottommost
 * background plane so it responds smoothly to each scene's circle zoom, scale, and camera focus
 * without competing with foreground readability or incurring heavy runtime math.
 */
function computeSceneBackgroundParallax(
  scene: VideoScene,
  p: number,
  globalTime: number,
  segmentTimings?: RenderSegmentTiming[]
): BackgroundParallaxTransform {
  const baseScale = 1.12;
  const ambientDriftX = Math.sin(globalTime * 0.22) * 8;
  const ambientDriftY = Math.cos(globalTime * 0.17) * 5;

  switch (scene.visualPreset) {
    case "verse-hook-26-31": {
      const breath = easeInOutCubic(p);
      return {
        scale: baseScale + 0.045 * breath,
        offsetX: ambientDriftX,
        offsetY: ambientDriftY - 12 * breath,
      };
    }

    case "ruler-to-circle-units": {
      const seg114 = getPhaseTiming(segmentTimings, "s2-circle-114-360", 0.28, 0.48);
      const seg6236 = getPhaseTiming(segmentTimings, "s2-circle-6236", 0.48, 0.62);
      const segSummary = getPhaseTiming(segmentTimings, "s2-circle-summary", 0.62, 0.74);
      const segRuler = getPhaseTiming(segmentTimings, "s2-ruler-zoom", 0.74, 1.0);

      let zoomW = 0;
      if (p >= seg114.startProgress && p < segRuler.startProgress) {
        const p114 = phaseProgress(p, seg114);
        const p6236 = phaseProgress(p, seg6236);
        const pSummary = phaseProgress(p, segSummary);
        const zoomIn = easeInOutCubic(clamp01(p114 / 0.24));
        const boost6236 =
          p >= seg6236.startProgress && p < segSummary.startProgress
            ? 0.15 * easeOutCubic(clamp01((p6236 - 0.2) / 0.35))
            : 0;
        const zoomOut =
          p >= segSummary.startProgress
            ? easeInOutCubic(clamp01(pSummary / 0.44))
            : 0;
        zoomW = clamp01((zoomIn + boost6236) * (1 - zoomOut));
      }

      const pRuler = p >= segRuler.startProgress ? phaseProgress(p, segRuler) : 0;
      const rulerZoom =
        0.075 * easeInOutCubic(clamp01((pRuler - 0.16) / 0.22)) +
        0.065 * easeInOutCubic(clamp01((pRuler - 0.42) / 0.22));

      return {
        scale: baseScale + 0.21 * zoomW + rulerZoom,
        offsetX: ambientDriftX * 0.8,
        offsetY: ambientDriftY + 34 * zoomW - 14 * easeInOutCubic(pRuler),
      };
    }

    case "circle-proportion-scale": {
      const { propSegEndP, segScale, segDiv } = resolveScene3PhaseTimings(segmentTimings);
      const pScale = phaseProgress(p, segScale);
      const pDiv = phaseProgress(p, segDiv);
      const postDivSpan = Math.max(0.04, propSegEndP - segDiv.endProgress);
      const postDivP =
        p >= segDiv.endProgress ? clamp01((p - segDiv.endProgress) / postDivSpan) : 0;

      // Mirror circle breathing scale (1.0 -> 1.12 -> 0.72 -> 1.0) at a calm ~28% depth ratio
      let circleScale = 1.0;
      if (p < segScale.endProgress) {
        if (pScale < 0.34) {
          circleScale = lerp(1.0, 1.12, easeInOutCubic(pScale / 0.34));
        } else if (pScale < 0.72) {
          circleScale = lerp(1.12, 0.72, easeInOutCubic((pScale - 0.34) / 0.38));
        } else {
          circleScale = lerp(0.72, 1.0, easeInOutCubic((pScale - 0.72) / 0.28));
        }
      }

      const axisZoomIn =
        p >= segDiv.startProgress ? easeInOutCubic(clamp01(pDiv / 0.22)) : 0;
      const axisZoomOut =
        p >= segDiv.endProgress ? easeInOutCubic(clamp01((postDivP - 0.26) / 0.34)) : 0;
      const axisFocusW =
        p >= segDiv.startProgress && p < propSegEndP ? axisZoomIn * (1 - axisZoomOut) : 0;

      const circleDelta = (circleScale - 1.0) * 0.26;
      return {
        scale: Math.max(1.05, baseScale + circleDelta + 0.22 * axisFocusW),
        offsetX: ambientDriftX * 0.7,
        offsetY: ambientDriftY - 26 * axisFocusW,
      };
    }

    case "nuzul-to-circle-merged": {
      const segBar = getPhaseTiming(segmentTimings, "s4-single-bar", 0.0, 0.12);
      const segRimCandA = getPhaseTiming(segmentTimings, "s4-circle-3118-land", 0.42, 0.49);
      const segRimCandB = getPhaseTiming(segmentTimings, "s4-circle-2938-3298", 0.49, 0.56);
      const segRimStartP = Math.min(segRimCandA.startProgress, segRimCandB.startProgress);
      const hasS4AxisFocus = Boolean(segmentTimings?.some((s) => s.visualPhase === "s4-axis-focus"));
      const hasS4AxisSlide = Boolean(segmentTimings?.some((s) => s.visualPhase === "s4-axis-slide"));
      const segAxisCandA = hasS4AxisFocus
        ? getPhaseTiming(segmentTimings, "s4-axis-focus", 0.76, 1.0)
        : getPhaseTiming(segmentTimings, "s4-axis-slide", 0.80, 1.0);
      const segAxisCandB = getPhaseTiming(segmentTimings, "s4-axis-slide", 0.80, 1.0);
      const hasS4Outro = Boolean(segmentTimings?.some((s) => s.visualPhase === "s4-outro"));
      const segOutro = getPhaseTiming(segmentTimings, "s4-outro", 0.90, 1.0);
      const exitP = hasS4Outro
        ? segOutro.startProgress
        : hasS4AxisSlide
          ? segAxisCandB.startProgress +
            (segAxisCandB.endProgress - segAxisCandB.startProgress) * 0.82
          : segAxisCandA.startProgress +
            Math.max(0.01, segAxisCandA.endProgress - segAxisCandA.startProgress) * 0.88;

      const pBar = phaseProgress(p, segBar);
      const slideT = easeInOutCubic(clamp01(pBar / 0.45));

      const rimFocusW =
        p >= segRimStartP && p < segAxisCandA.startProgress
          ? easeInOutCubic(clamp01((p - segRimStartP) / Math.max(0.01, (segAxisCandA.startProgress - segRimStartP) * 0.28)))
          : p >= segAxisCandA.startProgress && p < exitP
            ? 1 - easeInOutCubic(clamp01((p - segAxisCandA.startProgress) / Math.max(0.01, (segAxisCandA.endProgress - segAxisCandA.startProgress) * 0.28)))
            : 0;
      const axisFrameW =
        p >= segAxisCandA.startProgress && p < exitP
          ? easeInOutCubic(clamp01((p - segAxisCandA.startProgress) / Math.max(0.01, (segAxisCandA.endProgress - segAxisCandA.startProgress) * 0.28)))
          : p >= exitP
            ? 1 - easeInOutCubic(clamp01((p - exitP) / Math.max(0.02, (hasS4Outro ? segOutro.endProgress - exitP : 1.0 - exitP) * (hasS4Outro ? 0.52 : 0.85))))
            : 0;

      return {
        scale: baseScale - 0.025 * slideT + 0.14 * rimFocusW + 0.12 * axisFrameW,
        offsetX: ambientDriftX * 0.6 + 26 * rimFocusW + 20 * axisFrameW,
        offsetY: ambientDriftY - 26 * slideT,
      };
    }

    case "inner-circle-360-necm": {
      const n7 = getPhaseTiming(segmentTimings, "necm-7", 0.020, 0.039);
      const n8Approach = getPhaseTiming(segmentTimings, "necm-8-approach", 0.055, 0.069);
      const n8Hang = getPhaseTiming(segmentTimings, "necm-8-hang", 0.086, 0.099);
      const n12 = getPhaseTiming(segmentTimings, "necm-12", 0.252, 0.294);
      const n17 = getPhaseTiming(segmentTimings, "necm-17", 0.335, 0.365);
      const n18 = getPhaseTiming(segmentTimings, "necm-18", 0.382, 0.422);
      const p18Seg = getPhaseTiming(segmentTimings, "necm-phrase-18", 0.562, 0.635);
      const mSeg = getPhaseTiming(segmentTimings, "necm-musa", 0.647, 0.815);
      const nInner = getPhaseTiming(segmentTimings, "necm-inner-360", 0.831, 0.968);

      const horizonIn = easeInOutCubic(clamp01(phaseProgress(p, n7) / 0.45));
      const approachP = phaseProgress(p, n8Approach);
      const horizonWA = horizonIn * (1 - easeInOutCubic(clamp01(approachP / 0.78)));
      const closeIn =
        p <= n8Hang.startProgress
          ? 0
          : easeInOutCubic(clamp01((p - n8Hang.startProgress) / 0.16));
      const n12Out =
        p >= n12.startProgress
          ? easeInOutCubic(clamp01((p - n12.startProgress) / Math.max(0.01, n12.endProgress - n12.startProgress)))
          : 0;
      const closeWA = p < nInner.startProgress ? closeIn * (1 - n12Out) : 0;
      const approachWA =
        p < nInner.startProgress
          ? easeInOutCubic(clamp01(approachP / 0.78)) * (1 - closeIn)
          : 0;

      const n12PauseSpan = Math.max(0.01, n17.startProgress - n12.endProgress);
      const digitInStart = n12.endProgress + n12PauseSpan * 0.14;
      const digitIn =
        p >= digitInStart
          ? easeInOutCubic(clamp01((p - digitInStart) / (n12PauseSpan * 0.36)))
          : 0;
      const n17Span = Math.max(0.008, n17.endProgress - n17.startProgress);
      const n18Span = Math.max(0.008, n18.endProgress - n18.startProgress);
      const digitLeaveStart = n17.startProgress + n17Span * 0.32;
      const digitLeave =
        p <= digitLeaveStart
          ? 0
          : p < n17.endProgress
            ? lerp(0, 0.55, easeInOutCubic(clamp01((p - digitLeaveStart) / Math.max(0.005, n17.endProgress - digitLeaveStart))))
            : p < n18.startProgress + n18Span * 0.82
              ? lerp(0.55, 1, easeInOutCubic(clamp01((p - n17.endProgress) / Math.max(0.005, n18.startProgress + n18Span * 0.82 - n17.endProgress))))
              : 1;
      const digitFocusW = p < nInner.startProgress ? digitIn * (1 - digitLeave) : 0;
      const cardFocusIn =
        p >= p18Seg.startProgress
          ? easeInOutCubic(clamp01(phaseProgress(p, p18Seg) / 0.22))
          : 0;
      const cardFocusOut =
        p >= mSeg.startProgress
          ? easeInOutCubic(clamp01(phaseProgress(p, mSeg) / 0.26))
          : 0;
      const cardFocusW = cardFocusIn * (1 - cardFocusOut);

      const u = phaseProgress(p, nInner);
      const horizonWB =
        p >= nInner.startProgress
          ? easeInOutCubic(clamp01(u / 0.16)) * (1 - easeInOutCubic(clamp01((u - 0.16) / 0.24)))
          : 0;
      const closeInB =
        p >= nInner.startProgress ? easeInOutCubic(clamp01((u - 0.48) / 0.34)) : 0;
      const postGap = Math.max(0.005, 1 - nInner.endProgress);
      const zoomOutStartB = nInner.startProgress + (nInner.endProgress - nInner.startProgress) * 0.90;
      const zoomOutEndB = Math.min(0.99, nInner.endProgress + postGap * 0.72);
      const closeOutB =
        p >= zoomOutStartB
          ? easeInOutCubic(clamp01((p - zoomOutStartB) / Math.max(0.01, zoomOutEndB - zoomOutStartB)))
          : 0;
      const approachWB =
        p >= nInner.startProgress
          ? easeInOutCubic(clamp01((u - 0.16) / 0.24)) * (1 - closeInB) * (1 - closeOutB)
          : 0;
      const closeWB = p >= nInner.startProgress ? closeInB * (1 - closeOutB) : 0;

      const horizonW = Math.max(horizonWA, horizonWB);
      const approachW = Math.max(approachWA, approachWB);
      const closeW = Math.max(closeWA, closeWB);

      return {
        scale:
          baseScale +
          0.07 * horizonW +
          0.15 * approachW +
          0.28 * closeW +
          0.11 * digitFocusW +
          0.07 * cardFocusW,
        offsetX: ambientDriftX * 0.5 + 24 * horizonW + 18 * approachW - 10 * closeW,
        offsetY: ambientDriftY + 18 * digitFocusW - 22 * cardFocusW,
      };
    }

    case "inner-to-outer-360-rays": {
      const segModel = getPhaseTiming(segmentTimings, "s6-inner-model", 0.0, 1.0);
      const pModel = phaseProgress(p, segModel);
      const zoomInInner = easeInOutCubic(clamp01((pModel - 0.16) / 0.20));
      const zoomOutInner = easeInOutCubic(clamp01((pModel - 0.50) / 0.22));
      const innerZoomW = zoomInInner * (1 - zoomOutInner);

      return {
        scale: baseScale + 0.28 * innerZoomW,
        offsetX: ambientDriftX * 0.7,
        offsetY: ambientDriftY + 12 * innerZoomW,
      };
    }

    case "sekar-top-tasdik-bakara":
    case "sekar-top-fevkaha-value":
    case "sekar-top-belief-outro": {
      return {
        scale: baseScale + 0.025 * Math.sin(p * Math.PI),
        offsetX: ambientDriftX * 0.35,
        offsetY: ambientDriftY * 0.45,
      };
    }

    case "final-sekar-360-div-114":
    default: {
      const segIntro114 = getPhaseTiming(segmentTimings, "s7-intro-114", 0.11, 0.205);
      const segSetup = getPhaseTiming(segmentTimings, "s7-ratio-setup", 0.205, 0.285);
      const segAla = getPhaseTiming(segmentTimings, "s7-ala-18-19", 0.72, 0.96);
      const hasFatirSeg = Boolean(
        segmentTimings?.some((s) => s.visualPhase === "s7-fatir-31")
      );
      const segFatir = getPhaseTiming(segmentTimings, "s7-fatir-31", 0.855, 0.968);
      const p114 = phaseProgress(p, segIntro114);
      const pSetup = phaseProgress(p, segSetup);
      const pAla = phaseProgress(p, segAla);
      const pFatir = phaseProgress(p, segFatir);
      const cFocus =
        (p >= segIntro114.startProgress ? easeInOutCubic(clamp01((p114 - 0.14) / 0.28)) : 0) *
        (1 - (p >= segSetup.startProgress ? easeInOutCubic(clamp01(pSetup / 0.34)) : 0));
      const alaCapP = hasFatirSeg ? segFatir.startProgress : 0.995;
      const alaF =
        p >= segAla.startProgress && p < alaCapP
          ? easeInOutCubic(clamp01((pAla - 0.76) / 0.12)) *
            (1 -
              easeInOutCubic(
                clamp01(
                  (p - Math.min(alaCapP - 0.02, segAla.endProgress)) /
                    Math.max(0.008, (alaCapP - segAla.endProgress) * 0.75)
                )
              ))
          : 0;
      const fatirF =
        hasFatirSeg && p >= segFatir.startProgress
          ? easeInOutCubic(clamp01((pFatir - 0.82) / 0.12)) *
            (1 -
              easeInOutCubic(
                clamp01(
                  (p - (segFatir.endProgress + (1 - segFatir.endProgress) * 0.10)) /
                    Math.max(0.008, (1 - segFatir.endProgress) * 0.34)
                )
              ))
          : 0;
      const outroReturnStart = hasFatirSeg
        ? Math.min(0.955, segFatir.endProgress)
        : Math.min(0.955, segAla.endProgress);
      const outroReturnEnd = Math.min(0.988, outroReturnStart + Math.max(0.015, (1 - outroReturnStart) * 0.55));
      const outroReturn =
        p >= outroReturnStart
          ? easeInOutCubic(clamp01((p - outroReturnStart) / Math.max(0.01, outroReturnEnd - outroReturnStart)))
          : 0;
      const slowPush = easeInOutCubic(p) * (1 - outroReturn);
      return {
        scale: baseScale + 0.055 * slowPush + 0.18 * cFocus + 0.10 * alaF + 0.10 * fatirF,
        offsetX: ambientDriftX * 0.6 - 24 * alaF + 24 * fatirF,
        offsetY: ambientDriftY - 10 * slowPush - 14 * (alaF + fatirF),
      };
    }
  }
}

function drawBackgroundDepthLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  backgroundLayer: CanvasBackgroundLayer | null | undefined,
  parallax: BackgroundParallaxTransform,
  isFullscreenVerseActive: boolean
) {
  if (
    !backgroundLayer ||
    backgroundLayer.kind === "none" ||
    !backgroundLayer.source ||
    backgroundLayer.naturalWidth <= 0 ||
    backgroundLayer.naturalHeight <= 0 ||
    backgroundLayer.opacity <= 0.005
  ) {
    return;
  }

  // For HTMLVideoElement ensure at least current frame data is available
  if (
    backgroundLayer.kind === "video" &&
    "readyState" in backgroundLayer.source &&
    backgroundLayer.source.readyState < 2
  ) {
    return;
  }

  const natW = backgroundLayer.naturalWidth;
  const natH = backgroundLayer.naturalHeight;
  const coverScale = Math.max(width / natW, height / natH) * parallax.scale;
  const drawW = natW * coverScale;
  const drawH = natH * coverScale;
  const drawX = (width - drawW) * 0.5 + parallax.offsetX;
  const drawY = (height - drawH) * 0.5 + parallax.offsetY;

  // Keep opacity strictly subdued (and even calmer under fullscreen verse text)
  const effectiveOpacity = Math.min(
    0.38,
    backgroundLayer.opacity * (isFullscreenVerseActive ? 0.58 : 1)
  );

  ctx.save();
  ctx.globalAlpha = effectiveOpacity;
  ctx.drawImage(backgroundLayer.source, drawX, drawY, drawW, drawH);
  ctx.restore();

  // Apply pre-baked radial vignette & subtle top/bottom dark veil (zero per-frame gradient cost)
  const vignette = getCachedVignetteOverlay(width, height);
  if (vignette) {
    ctx.drawImage(vignette, 0, 0, width, height);
  }
}

const SEKAR_FOOTER_PROGRESS_GROUPS = [
  "3.1",
  "57",
  "89",
  "47",
  "36",
  "84",
  "21",
  "05",
  "26",
] as const;

function drawFooterSekarProgressAndNun(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  globalTime: number,
  totalDuration: number,
  isFullscreenVerseActive: boolean,
  episodeNumber = "1"
) {
  const baseColor = "#ECE8DF";
  const baseAlpha = isFullscreenVerseActive ? 0.14 : 0.22;
  const progressRatio = totalDuration > 0 ? clamp01(globalTime / totalDuration) : 0;
  const remainingSec =
    totalDuration > 0 ? Math.max(0, totalDuration - globalTime) : Infinity;
  const final3sFactor =
    totalDuration > 0 && remainingSec <= 3.0
      ? easeOutCubic(clamp01((3.05 - remainingSec) / 0.3))
      : 0;
  const finalMult = 1 + 0.5 * final3sFactor;

  // 1. Sağ alt Nun logosu konumu (%20 büyük, %30 daha açık ton, son 3 sn %50 parlaklık artışı)
  const nunCanvas = getCachedBackgroundNunCanvas();
  const targetH = Math.round(height * 0.082 * 0.8 * 1.2);
  const marginRight = 40;
  const marginBottom = 28;
  const targetW =
    nunCanvas && nunCanvas.width > 0 && nunCanvas.height > 0
      ? Math.round((nunCanvas.width / nunCanvas.height) * targetH)
      : targetH;
  const nunDrawX = width - marginRight - targetW;
  const nunDrawY = height - marginBottom - targetH;
  const nunMidY = nunDrawY + targetH * 0.5;

  // 1B. Sayfa dibindeki 3.1578... rakamlarının alt ekran kenarına olan mesafesi ile
  // üstündeki yatay çizgi arasındaki mesafeyi birebir eşitle
  ctx.save();
  ctx.font = '600 44px "IBM Plex Mono", monospace';
  const digitMetrics = ctx.measureText("315789473684210526");
  const digitAscent =
    Number.isFinite(digitMetrics.actualBoundingBoxAscent) &&
    digitMetrics.actualBoundingBoxAscent > 10
      ? digitMetrics.actualBoundingBoxAscent
      : 31;
  const digitDescent =
    Number.isFinite(digitMetrics.actualBoundingBoxDescent) &&
    digitMetrics.actualBoundingBoxDescent >= 0
      ? digitMetrics.actualBoundingBoxDescent
      : 0;
  ctx.restore();

  const maxGapForNunMid = Math.floor(
    (height - (nunMidY + 6) - (digitAscent + digitDescent)) / 2
  );
  const equalFooterGap = Math.min(34, Math.max(20, maxGapForNunMid));
  const textY = height - equalFooterGap - digitDescent;
  const dividerY = Math.round(textY - digitAscent - equalFooterGap);
  const dividerEndX = Math.max(0, nunDrawX - 18);
  ctx.save();
  ctx.strokeStyle = isFullscreenVerseActive
    ? "rgba(38, 49, 66, 0.65)"
    : "rgba(45, 58, 78, 0.88)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, dividerY);
  ctx.lineTo(dividerEndX, dividerY);
  ctx.stroke();
  ctx.restore();

  if (nunCanvas && nunCanvas.width > 0 && nunCanvas.height > 0) {
    const drawX = nunDrawX;
    const drawY = nunDrawY;

    const nunAlpha = Math.min(1, baseAlpha * finalMult);
    ctx.save();
    ctx.globalAlpha = nunAlpha;
    if (final3sFactor > 0.01) {
      ctx.shadowColor = `rgba(255, 250, 236, ${(0.55 * final3sFactor).toFixed(3)})`;
      ctx.shadowBlur = 16 * final3sFactor;
    }
    ctx.drawImage(nunCanvas, drawX, drawY, targetW, targetH);

    // Son 3 saniyede ekstra aydınlatma katmanı (+%50 görünürlük)
    if (final3sFactor > 0.01) {
      ctx.globalAlpha = Math.min(1, baseAlpha * 0.5 * final3sFactor);
      ctx.drawImage(nunCanvas, drawX, drawY, targetW, targetH);
    }

    const rawEp = episodeNumber.trim();
    const epText = rawEp.replace(/^0+(?=\d)/, "");
    if (epText.length > 0) {
      const epFontPx = Math.max(12, Math.round(targetW * 0.23 * 1.25));
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      ctx.shadowColor = "transparent";
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `700 ${epFontPx}px "IBM Plex Mono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        epText,
        drawX + targetW * 0.49,
        drawY + targetH * 0.545,
        targetW * 0.56
      );
      ctx.restore();
    }
    ctx.restore();
  }

  // 2. Sayfa altına ortalı, 2x büyük (44px) Sekar ilerleme metni (çift basamaklar %50 aydınlanır; 3.1 arası nokta boşluğu minimum)
  ctx.save();
  ctx.font = '600 44px "IBM Plex Mono", monospace';
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const charW = ctx.measureText("0").width;
  const tightDotW = Math.max(7.5, charW * 0.30);
  const dotTrimPx = Math.max(0, charW - tightDotW);
  const fullLabel = "3.15789473684210526";
  const totalW = ctx.measureText(fullLabel).width - dotTrimPx;
  const startX = width / 2 - totalW / 2;

  const groupCount = SEKAR_FOOTER_PROGRESS_GROUPS.length;
  let prefix = "";
  for (let k = 0; k < groupCount; k++) {
    const grp = SEKAR_PROGRESS_GROUP_SAFE(k);
    const gx = startX + ctx.measureText(prefix).width - (k > 0 ? dotTrimPx : 0);
    const pairLit =
      progressRatio > 0 ? clamp01((progressRatio * groupCount - k) / 0.18) : 0;
    const pairMult = 1 + 0.5 * pairLit;
    const groupAlpha = Math.min(1, baseAlpha * pairMult * finalMult);
    const brightMix = clamp01(0.32 * pairLit + 0.52 * final3sFactor);

    ctx.save();
    ctx.globalAlpha = groupAlpha;
    if (pairLit > 0.05 || final3sFactor > 0.01) {
      const glowStrength = Math.max(0.28 * pairLit, 0.72 * final3sFactor);
      ctx.shadowColor = `rgba(255, 250, 236, ${glowStrength.toFixed(3)})`;
      ctx.shadowBlur = 8 * pairLit + 14 * final3sFactor;
    }
    ctx.fillStyle =
      brightMix > 0.01 ? lerpColorHex(baseColor, "#FFFFFF", brightMix) : baseColor;
    if (k === 0 && grp === "3.1") {
      ctx.fillText("3", gx, textY);
      ctx.save();
      ctx.textAlign = "center";
      ctx.fillText(".", gx + charW + tightDotW / 2, textY);
      ctx.restore();
      ctx.fillText("1", gx + charW + tightDotW, textY);
    } else {
      ctx.fillText(grp, gx, textY);
    }
    ctx.restore();

    prefix += grp;
  }
  ctx.restore();
}

function SEKAR_PROGRESS_GROUP_SAFE(index: number): string {
  return SEKAR_FOOTER_PROGRESS_GROUPS[index] ?? "";
}

export function renderVideoFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  scene: VideoScene,
  sceneProgress: number,
  globalTime: number,
  totalDuration: number,
  showSubtitles: boolean,
  activeVerse?: ActiveVerseDisplay | null,
  segmentTimings?: RenderSegmentTiming[],
  sceneDurationSec?: number,
  backgroundLayer?: CanvasBackgroundLayer | null,
  episodeNumber = "1"
) {
  const p = clamp01(sceneProgress);

  // 1. Ashabı Suffe Matte Dark Backdrop (#0A0E16)
  const bgGrad = ctx.createRadialGradient(
    width * 0.5,
    height * 0.42,
    60,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.82
  );
  bgGrad.addColorStop(0, SEKAR_COLORS.backdropCenter);
  bgGrad.addColorStop(0.55, SEKAR_COLORS.backdropMid);
  bgGrad.addColorStop(1, SEKAR_COLORS.backdropEdge);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const isScene1 = scene.index === 1;
  const usesGenericVerseOverlayEarly =
    scene.visualPreset !== "inner-circle-360-necm" &&
    scene.visualPreset !== "verse-hook-26-31";
  const isFullscreenVerseEarly = Boolean(
    usesGenericVerseOverlayEarly &&
      activeVerse &&
      activeVerse.verseRef &&
      !activeVerse.visualPhase?.startsWith("necm-")
  );

  // 1b. Bottommost dim architectural/custom background depth layer with circle-responsive parallax
  if (backgroundLayer && backgroundLayer.kind !== "none") {
    const parallax = computeSceneBackgroundParallax(
      scene,
      p,
      globalTime,
      segmentTimings
    );
    drawBackgroundDepthLayer(
      ctx,
      width,
      height,
      backgroundLayer,
      parallax,
      isFullscreenVerseEarly
    );
  }

  const framePadX = 28;
  const framePadY = 24;

  // Sahne 1'de arka planda hiçbir şekil veya ızgara olmaz (yalnızca sade koyu zemin)
  if (!isScene1) {
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.022)";
    ctx.lineWidth = 1;
    const step = 90;
    for (let x = 0; x <= width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y <= height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  const { spokenText, bulletItems } = parseNarrationWithBullets(scene.narration);

  // Sahne 01 ve Sahne 05 özel sahne içi ayet gösterimine sahiptir; genel tam ekran ayet overlay'i açılmaz
  const usesGenericVerseOverlay =
    scene.visualPreset !== "inner-circle-360-necm" &&
    scene.visualPreset !== "verse-hook-26-31";

  const isFullscreenVerseActive = Boolean(
    usesGenericVerseOverlay &&
      activeVerse &&
      activeVerse.verseRef &&
      !activeVerse.visualPhase?.startsWith("necm-")
  );

  // Tam ekran ayet okunurken arka plandaki diyagramları temizce söndür (üst üste binme sıfır)
  const sceneDiagramOpacity = isFullscreenVerseActive
    ? activeVerse!.segmentProgress < 0.88
      ? 0.08
      : lerp(0.08, 1, clamp01((activeVerse!.segmentProgress - 0.88) / 0.12))
    : 1;

  // Sağ üstteki SEKAR köşe yazısı kullanıcı isteğiyle kaldırıldı

  const cx = width / 2;
  const cy = height * 0.46;

  // İlk sahneden üstte bekleyen büyük puntolu, yüksek kontrastlı 31....26 (Sahne 2–6 boyunca üstte, Sahne 7'de şeride iner)
  if (scene.index >= 2 && scene.index <= 6) {
    drawWaitingTop3126(ctx, cx, 0.96, 0.96, width);
  }

  const resolvedSceneDuration = sceneDurationSec ?? scene.defaultDurationSec;
  const hookVerseSegments = isScene1
    ? (segmentTimings?.filter((s) => s.visualPhase === "hook-verse") ?? [])
    : [];
  const hookArabicSeg = hookVerseSegments[0];
  const hookTurkishSeg =
    hookVerseSegments.length > 1
      ? hookVerseSegments[hookVerseSegments.length - 1]
      : hookVerseSegments[0];
  const hookIntroSeg = isScene1
    ? segmentTimings?.find((s) => s.visualPhase === "hook-intro")
    : undefined;
  const hookVerseTiming = isScene1
    ? getPhaseTiming(segmentTimings, "hook-verse", 0.0, 0.30)
    : undefined;

  if ((sceneDiagramOpacity > 0.01 && !(isScene1 && isFullscreenVerseActive)) || isScene1) {
    ctx.save();
    ctx.globalAlpha = isScene1 ? 1 : sceneDiagramOpacity;
    switch (scene.visualPreset) {
      case "verse-hook-26-31":
        drawVerseHook2631Scene(
          ctx,
          width,
          cx,
          cy,
          p,
          segmentTimings,
          bulletItems,
          resolvedSceneDuration,
          isFullscreenVerseActive,
          height
        );
        break;
      case "ruler-to-circle-units":
        drawRulerToCircleUnitsScene(
          ctx,
          width,
          cx,
          cy,
          p,
          segmentTimings,
          resolvedSceneDuration
        );
        break;
      case "circle-proportion-scale":
        drawCircleProportionScaleScene(ctx, cx, cy, p, segmentTimings, resolvedSceneDuration);
        break;
      case "nuzul-to-circle-merged":
        drawNuzulToCircleMergedScene(
          ctx,
          cx,
          cy,
          p,
          segmentTimings,
          resolvedSceneDuration
        );
        break;
      case "inner-circle-360-necm":
        drawInnerCircle360NecmScene(
          ctx,
          cx,
          cy,
          p,
          segmentTimings,
          resolvedSceneDuration
        );
        break;
      case "inner-to-outer-360-rays":
        drawInnerToOuter360RaysScene(ctx, cx, cy, p, segmentTimings);
        break;
      case "final-sekar-360-div-114":
        drawFinalSekar360Div114Scene(
          ctx,
          width,
          cx,
          cy,
          p,
          framePadX,
          globalTime,
          segmentTimings,
          resolvedSceneDuration
        );
        break;
      case "sekar-top-tasdik-bakara":
      case "sekar-top-fevkaha-value":
      case "sekar-top-belief-outro":
        drawSekarTopVerseStudyScene(
          ctx,
          width,
          cx,
          cy,
          p,
          scene.visualPreset,
          globalTime,
          segmentTimings,
          resolvedSceneDuration
        );
        break;
    }
    ctx.restore();
  }

  // Kalıcı [madde] kuralı: Sahne 1 dışındaki tüm sahnelerde (veya editörden eklenen metinlerde) madde listesi çiz
  if (!isScene1 && bulletItems.length > 0 && !isFullscreenVerseActive) {
    drawGenericSceneBulletCard(ctx, width, bulletItems, p);
  }

  // Daktilo Ayet Gösterimi (Kısa başlık + Arapça + Türkçe meal asla çakışmaz)
  if (activeVerse && activeVerse.verseRef && usesGenericVerseOverlay) {
    drawTypewriterVerseOverlay(
      ctx,
      width,
      height,
      activeVerse,
      isScene1,
      isScene1 && hookVerseTiming
        ? {
            sceneProgress: p,
            verseStartProgress: hookVerseTiming.startProgress,
            verseEndProgress: hookVerseTiming.endProgress,
            arabicStartProgress: hookArabicSeg?.startProgress,
            arabicEndProgress: hookArabicSeg?.endProgress,
            turkishStartProgress: hookTurkishSeg?.startProgress,
            turkishEndProgress: hookTurkishSeg?.endProgress,
            introStartProgress: hookIntroSeg?.startProgress,
            sceneDurationSec: resolvedSceneDuration,
          }
        : undefined
    );
  }

  // Senkronize Alt Altyazı (Eğer tam ekran ayet metni veya Necm ayet kartı Türkçeyi gösteriyorsa çifte yazı basmaz)
  const necmCommentStart =
    segmentTimings?.find((s) => s.visualPhase === "necm-sekar-18")
      ?.startProgress ??
    segmentTimings?.find((s) => s.visualPhase === "necm-context-18")
      ?.startProgress ??
    0.44;
  const isDisplayingNecmBox =
    scene.visualPreset === "inner-circle-360-necm" && p < necmCommentStart;
  const s1WisdomStart =
    segmentTimings?.find((s) => s.visualPhase === "s1-wisdom")
      ?.startProgress ?? 0.21;
  const isDisplayingScene1VerseIntro =
    scene.visualPreset === "verse-hook-26-31" && p < s1WisdomStart;
  const s7AlaStart =
    segmentTimings?.find((s) => s.visualPhase === "s7-ala-18-19")
      ?.startProgress ?? 0.720;
  const isDisplayingScene7Verses =
    scene.visualPreset === "final-sekar-360-div-114" && p >= s7AlaStart;
  const isDisplayingTopStudyVerses =
    scene.visualPreset === "sekar-top-tasdik-bakara" ||
    scene.visualPreset === "sekar-top-fevkaha-value" ||
    scene.visualPreset === "sekar-top-belief-outro";
  const s1Name19Seg = segmentTimings?.find(
    (s) => s.visualPhase === "s1-name-19"
  );
  const s1V27Word = s1Name19Seg?.wordTimings?.find((w, idx) => {
    if (idx < 6) return false;
    const clean = w.word
      .toLocaleLowerCase("tr-TR")
      .replace(/[.,!?;:"'()“”│…]/g, "");
    return clean.includes("sekarın") || clean.includes("sekarin");
  });
  const s1MudCardStart = s1Name19Seg
    ? s1Name19Seg.startProgress +
      Math.max(0.01, s1Name19Seg.endProgress - s1Name19Seg.startProgress) *
        (s1V27Word ? s1V27Word.startRatio : 0.54)
    : 1;
  const s1MudCardEnd = s1Name19Seg
    ? s1Name19Seg.endProgress + 2.2 / Math.max(15, resolvedSceneDuration)
    : 0;
  const isDisplayingScene1MudessirCard =
    scene.visualPreset === "verse-hook-26-31" &&
    Boolean(s1Name19Seg) &&
    p >= s1MudCardStart &&
    p <= s1MudCardEnd;
  const isDisplayingVerseText =
    isDisplayingNecmBox ||
    isDisplayingScene1VerseIntro ||
    isDisplayingScene1MudessirCard ||
    isDisplayingScene7Verses ||
    isDisplayingTopStudyVerses ||
    Boolean(activeVerse && activeVerse.verseRef && activeVerse.verseTurkish);

  if (showSubtitles && !isDisplayingVerseText) {
    const scrimH = 250;
    const scrim = ctx.createLinearGradient(0, height - scrimH, 0, height);
    scrim.addColorStop(0, "rgba(6, 9, 15, 0)");
    scrim.addColorStop(0.45, "rgba(6, 9, 15, 0.85)");
    scrim.addColorStop(1, "rgba(6, 9, 15, 0.97)");
    ctx.fillStyle = scrim;
    ctx.fillRect(0, height - scrimH, width, scrimH);

    const captionSource = scene.subtitleText
      ? parseNarrationWithBullets(scene.subtitleText).spokenText
      : spokenText;
    const phrase = splitCaptionPhrase(captionSource, p);
    if (phrase) {
      ctx.save();
      ctx.font = '500 33px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.textAlign = "center";
      const lines = wrapTextLines(ctx, phrase, width - 110);
      const lineStep = 45;
      const baseLineY = height - 150;
      const startY = baseLineY - (lines.length - 1) * lineStep;

      lines.forEach((line, idx) => {
        const y = startY + idx * lineStep;
        ctx.fillStyle = "rgba(0, 0, 0, 0.85)";
        ctx.fillText(line, cx + 2, y + 2);
        ctx.fillStyle = "#F8FAFC";
        ctx.fillText(line, cx, y);
      });
      ctx.restore();
    }
  }

  if (!scene.hideWatermark && sceneDiagramOpacity > 0.2) {
    drawBottomSekarWatermark(ctx, width, height);
  }

  // Arka fondan ayrılmış sabit ölçekli alt ilerleme göstergesi (3.15789473684210526) ve sağ alt Nun logosu
  drawFooterSekarProgressAndNun(
    ctx,
    width,
    height,
    globalTime,
    totalDuration,
    isFullscreenVerseActive,
    episodeNumber
  );
}

function drawBottomSekarWatermark(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
) {
  const cx = width / 2;
  const y = height - 36;

  ctx.save();
  ctx.textAlign = "center";
  ctx.font = '600 30px "IBM Plex Mono", monospace';
  const label = SEKAR_FULL_NUMBER;
  const textW = ctx.measureText(label).width;

  const lineLen = 68;
  const gap = 18;
  ctx.strokeStyle = "rgba(251, 191, 36, 0.34)";
  ctx.lineWidth = 1.4;

  ctx.beginPath();
  ctx.moveTo(cx - textW / 2 - gap - lineLen, y - 9);
  ctx.lineTo(cx - textW / 2 - gap, y - 9);
  ctx.moveTo(cx + textW / 2 + gap, y - 9);
  ctx.lineTo(cx + textW / 2 + gap + lineLen, y - 9);
  ctx.stroke();

  ctx.fillStyle = "rgba(253, 230, 138, 0.68)";
  ctx.fillText(label, cx, y);
  ctx.restore();
}

function measureBulletListHeight(
  ctx: CanvasRenderingContext2D,
  bullets: string[],
  maxWidth: number,
  fontSize: number,
  lineHeight: number,
  bulletGap: number
): number {
  if (bullets.length === 0) return 0;
  ctx.save();
  ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
  const textIndent = Math.max(40, Math.round(fontSize * 1.25));
  const textMaxW = maxWidth - textIndent;
  let totalH = 0;
  bullets.forEach((itemText, idx) => {
    const lines = wrapTextLines(ctx, itemText, textMaxW);
    totalH += lines.length * lineHeight;
    if (idx < bullets.length - 1) totalH += bulletGap;
  });
  ctx.restore();
  return totalH;
}

/**
 * Madde işaretli liste çizici:
 * - "[madde]" etiketi ayrıştırılmış metinleri sol hizalı, başlarında altın sarısı ◆ işaretiyle çizer.
 */
function drawBulletListBlock(
  ctx: CanvasRenderingContext2D,
  bullets: string[],
  startX: number,
  startY: number,
  maxWidth: number,
  fontSize: number,
  lineHeight: number,
  bulletGap: number,
  revealProgress: number,
  alpha = 1,
  itemAlphas?: number[]
): { endY: number; lastBulletStartT: number } {
  if (bullets.length === 0 || alpha <= 0.01) {
    return { endY: startY, lastBulletStartT: 0 };
  }

  ctx.save();
  ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
  const textIndent = Math.max(40, Math.round(fontSize * 1.25));
  const textMaxW = maxWidth - textIndent;
  const n = bullets.length;
  const lastBulletStartT = n > 1 ? ((n - 1) / n) * 0.56 : 0;

  let cursorY = startY;
  bullets.forEach((itemText, idx) => {
    const appearStart = n > 1 ? (idx / n) * 0.56 : 0;
    const itemAlpha =
      itemAlphas && idx < itemAlphas.length
        ? clamp01(itemAlphas[idx])
        : easeOutCubic(clamp01((revealProgress - appearStart) / 0.14));
    const lines = wrapTextLines(ctx, itemText, textMaxW);

    if (itemAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = alpha * itemAlpha;

      // Altın sarısı madde işareti (◆)
      ctx.textAlign = "left";
      ctx.fillStyle = SEKAR_COLORS.goldNeon;
      ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
      ctx.fillText("◆", startX, cursorY);

      ctx.fillStyle = "#F1F5F9";
      ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
      lines.forEach((ln, lIdx) => {
        ctx.fillText(ln, startX + textIndent, cursorY + lIdx * lineHeight);
      });
      ctx.restore();
    }

    cursorY += lines.length * lineHeight + bulletGap;
  });

  ctx.restore();
  return { endY: cursorY, lastBulletStartT };
}

/**
 * Sahne 1 dışındaki herhangi bir sahneye [madde] satırları eklendiğinde otomatik okunaklı kart çizer.
 */
function drawGenericSceneBulletCard(
  ctx: CanvasRenderingContext2D,
  width: number,
  bullets: string[],
  p: number
) {
  if (bullets.length === 0) return;
  const cardPadX = 56;
  const cardW = width - cardPadX * 2;
  const fontSize = 34;
  const lineH = 46;
  const bulletGap = 18;

  ctx.save();
  ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
  const textIndent = Math.max(40, Math.round(fontSize * 1.25));
  const textMaxW = cardW - 64 - textIndent;
  const totalLines = bullets.reduce(
    (sum, b) => sum + wrapTextLines(ctx, b, textMaxW).length,
    0
  );
  const boxH = 48 + totalLines * lineH + Math.max(0, bullets.length - 1) * bulletGap;
  const boxTopY = Math.max(1150, 1525 - boxH);

  ctx.fillStyle = "rgba(10, 14, 22, 0.9)";
  ctx.strokeStyle = "rgba(251, 191, 36, 0.34)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.roundRect(cardPadX, boxTopY, cardW, boxH, 18);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  drawBulletListBlock(
    ctx,
    bullets,
    cardPadX + 32,
    boxTopY + 46,
    cardW - 64,
    fontSize,
    lineH,
    bulletGap,
    clamp01(p * 1.15),
    1
  );
}

/**
 * Birleşik Daktilo Ayet Kartı Çizici (Sahne 01):
 * - Arapça beyaz (#FFFFFF), yalnızca "مَثَلًا" (misal) kelimesi sarı (#FBBF24)
 * - Türkçe sola yaslı iki cümle alt alta, yalnızca "örnek/örnekle" kelimesi renk animasyonlu (neonsuz)
 * - Türkçe seslendirme bittikten sonra Arapça yukarı kayarak kaybolur
 */
function drawTypewriterVerseOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  activeVerse: ActiveVerseDisplay,
  continuousTitleInScene1 = false,
  sceneTiming?: {
    sceneProgress: number;
    verseStartProgress: number;
    verseEndProgress: number;
    arabicStartProgress?: number;
    arabicEndProgress?: number;
    turkishStartProgress?: number;
    turkishEndProgress?: number;
    introStartProgress?: number;
    sceneDurationSec: number;
  }
) {
  const sp = clamp01(activeVerse.segmentProgress);
  const cx = width / 2;

  const linesData =
    activeVerse.verseLines && activeVerse.verseLines.length > 0
      ? activeVerse.verseLines
      : [
          {
            verseNumber: "",
            arabic: activeVerse.verseArabic || "",
            turkish: activeVerse.verseTurkish,
            neonNumber: false,
          },
        ];

  const fadeIn = sp < 0.06 ? lerp(0.92, 1, clamp01(sp / 0.06)) : 1;
  const fadeOut = continuousTitleInScene1
    ? 1
    : 1 - easeInOutCubic(clamp01((sp - 0.93) / 0.07));
  const overlayAlpha = fadeIn * fadeOut;
  if (overlayAlpha <= 0.01) return;

  const hasArabic = linesData.some((l) => Boolean(l.arabic.trim()));

  const arabicFontSize = linesData.length > 1 ? 48 : 54;
  const arabicLineH = arabicFontSize * 1.56;
  const arabicFont = `700 ${arabicFontSize}px "Amiri", "Noto Naskh Arabic", "Noto Sans Arabic", serif`;

  const maxW = width - 116;
  const leftTextX = 58;
  const contentW = maxW;

  let trFontSize = linesData.length > 1 ? 33 : 34;
  for (const item of linesData) {
    const rawSents = item.turkish
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const sent of rawSents) {
      while (trFontSize > 26) {
        ctx.font = `600 ${trFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
        if (ctx.measureText(sent).width <= contentW) break;
        trFontSize -= 1;
      }
    }
  }
  const trLineH = trFontSize * 1.48;
  const trFont = `600 ${trFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;

  // Sahne 01 zamanlaması:
  // - Arapça segment boyunca Arapça RTL yazılır; Türkçe segment başlayınca Türkçe meal yazılır;
  //   Türkçe seslendirme bittikten sonra Arapça ve 2. Türkçe cümle yerinde solarak kaybolur,
  //   1. Türkçe cümle ("...Allah bu örnekle ne demek istedi?...") "örnekle" sarı vurgulu halde kalır.
  let arTypeT = hasArabic ? clamp01((sp - 0.03) / 0.36) : 1;
  let trStart = hasArabic && activeVerse.hasArabicAudio ? 0.42 : 0.04;
  let trLocal = clamp01((sp - trStart) / (0.82 - trStart));
  let trTypeT = clamp01(trLocal / 0.72);
  let arabicFadeAlpha = 1;
  let line2FadeAlpha = 1;
  let arabicOffsetY = 0;
  let isTrRevealed = sp >= trStart;

  if (continuousTitleInScene1 && sceneTiming) {
    const effDur = sceneTiming.sceneDurationSec > 0 ? sceneTiming.sceneDurationSec : 65;
    const pNow = sceneTiming.sceneProgress;
    const arStartP = sceneTiming.arabicStartProgress ?? sceneTiming.verseStartProgress;
    const arEndP = sceneTiming.arabicEndProgress ?? sceneTiming.verseEndProgress;
    const hasDistinctTurkishSeg =
      typeof sceneTiming.turkishStartProgress === "number" &&
      typeof sceneTiming.turkishEndProgress === "number" &&
      sceneTiming.turkishStartProgress > arStartP + 0.01;

    if (hasDistinctTurkishSeg) {
      const trStartP = sceneTiming.turkishStartProgress!;
      const trEndP = sceneTiming.turkishEndProgress!;
      const introStartP = sceneTiming.introStartProgress ?? trEndP + 2.1 / effDur;

      arTypeT = hasArabic
        ? clamp01((pNow - arStartP) / Math.max(0.01, arEndP - arStartP))
        : 1;
      isTrRevealed = pNow >= trStartP;
      trLocal = clamp01((pNow - trStartP) / Math.max(0.01, trEndP - trStartP));
      trTypeT = clamp01(trLocal / 0.76);

      const pauseGap = Math.max(0.005, introStartP - trEndP);
      const fadeStartP = trEndP + Math.min(pauseGap * 0.7, 1.45 / effDur);
      const fadeEndP = Math.min(
        introStartP,
        fadeStartP + Math.max(0.004, Math.min(pauseGap * 0.28, 0.58 / effDur))
      );
      const verseFadeOutT = easeInOutCubic(
        clamp01((pNow - fadeStartP) / Math.max(0.004, fadeEndP - fadeStartP))
      );
      arabicFadeAlpha = 1 - verseFadeOutT;
      line2FadeAlpha = 1 - verseFadeOutT;
    } else {
      const speechSpan = Math.max(
        0.02,
        sceneTiming.verseEndProgress - sceneTiming.verseStartProgress
      );
      const speechP = clamp01(
        (pNow - sceneTiming.verseStartProgress) / speechSpan
      );
      arTypeT = hasArabic ? clamp01((speechP - 0.02) / 0.43) : 1;
      const trSpeechStart = hasArabic && activeVerse.hasArabicAudio ? 0.45 : 0.04;
      isTrRevealed = speechP >= trSpeechStart;
      trLocal = clamp01((speechP - trSpeechStart) / (0.88 - trSpeechStart));
      trTypeT = clamp01(trLocal / 0.72);

      const fadeStartP = sceneTiming.verseEndProgress + 1.5 / effDur;
      const fadeDurP = 0.6 / effDur;
      const verseFadeOutT = easeInOutCubic(
        clamp01((pNow - fadeStartP) / Math.max(0.004, fadeDurP))
      );
      arabicFadeAlpha = 1 - verseFadeOutT;
      line2FadeAlpha = 1 - verseFadeOutT;
    }
  } else if (!continuousTitleInScene1) {
    const sweepUpT = hasArabic ? easeInOutCubic(clamp01((sp - 0.82) / 0.13)) : 0;
    arabicOffsetY = lerp(0, -210, sweepUpT);
    arabicFadeAlpha = 1 - sweepUpT;
  }

  const measuredBlocks = linesData.map((item, idx) => {
    ctx.font = arabicFont;
    const arLines = item.arabic.trim()
      ? wrapTextLines(ctx, item.arabic.trim(), contentW)
      : [];

    ctx.font = trFont;
    const rawSentences = item.turkish
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const fullSentencesWrapped = rawSentences.flatMap((s) =>
      ctx.measureText(s).width <= contentW ? [s] : wrapTextLines(ctx, s, contentW)
    );

    const lineProgress = clamp01(trTypeT * linesData.length - idx);
    const totalLen = Math.max(1, item.turkish.length);
    const visChars = Math.max(1, Math.ceil(totalLen * lineProgress));
    const typedStr = item.turkish.slice(0, visChars);
    const showCursor = isTrRevealed && lineProgress > 0.01 && lineProgress < 0.99;
    const displaySentences = typedStr
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const trLines: string[] = [];
    if (isTrRevealed && displaySentences.length > 0) {
      displaySentences.forEach((ds, sIdx) => {
        const isLastDisplayed = sIdx === displaySentences.length - 1;
        const textWithCursor = isLastDisplayed && showCursor ? `${ds}│` : ds;
        if (ctx.measureText(textWithCursor).width <= contentW + 18) {
          trLines.push(textWithCursor);
        } else {
          trLines.push(...wrapTextLines(ctx, textWithCursor, contentW));
        }
      });
    }

    const arH = arLines.length > 0 ? arLines.length * arabicLineH : 0;
    const arToTrGap = arLines.length > 0 ? 44 : 0;
    const trReserveH =
      fullSentencesWrapped.length * trLineH + Math.max(0, rawSentences.length - 1) * 14;

    return {
      item,
      arLines,
      trLines,
      arH,
      arToTrGap,
      trReserveH,
      blockH: arH + arToTrGap + trReserveH,
    };
  });

  const blockGap = 48;
  const headerH = activeVerse.verseRef ? 124 : 0;
  const totalBlocksH =
    measuredBlocks.reduce((sum, b) => sum + b.blockH, 0) +
    Math.max(0, measuredBlocks.length - 1) * blockGap;
  const totalContentH = headerH + totalBlocksH;

  ctx.save();
  if (!continuousTitleInScene1) {
    ctx.fillStyle = `rgba(10, 14, 22, ${0.92 * overlayAlpha})`;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.globalAlpha = overlayAlpha;

  let cursorY = continuousTitleInScene1
    ? 580 + headerH
    : Math.max(240, height * 0.44 - totalContentH / 2);

  if (activeVerse.verseRef && !continuousTitleInScene1) {
    ctx.textAlign = "center";
    ctx.fillStyle = SEKAR_COLORS.goldNeon;
    let refFontSize = 58;
    ctx.font = `700 ${refFontSize}px "IBM Plex Mono", monospace`;
    const refW = ctx.measureText(activeVerse.verseRef).width;
    if (refW > width - 104) {
      refFontSize = Math.max(36, Math.floor(refFontSize * ((width - 104) / refW)));
      ctx.font = `700 ${refFontSize}px "IBM Plex Mono", monospace`;
    }
    ctx.fillText(activeVerse.verseRef, cx, cursorY);

    const lineHalfW = Math.min(
      width * 0.44,
      Math.max(240, ctx.measureText(activeVerse.verseRef).width * 0.54)
    );
    ctx.strokeStyle = "rgba(251, 191, 36, 0.42)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx - lineHalfW, cursorY + 38);
    ctx.lineTo(cx + lineHalfW, cursorY + 38);
    ctx.stroke();

    cursorY += headerH;
  }

  measuredBlocks.forEach((b, idx) => {
    const textAnchorX = leftTextX;

    // Arapça satırlar (beyaz, misal kelimesi sarı; seslendirmeden 1,5 sn sonra yerinde solarak kaybolur)
    if (b.arLines.length > 0 && arabicFadeAlpha > 0.01) {
      const itemArRatio = clamp01(arTypeT * linesData.length - idx);
      ctx.font = arabicFont;
      b.arLines.forEach((al, subIdx) => {
        const yPos = cursorY + subIdx * arabicLineH + arabicOffsetY;
        const lineRatio = clamp01(itemArRatio * b.arLines.length - subIdx);
        const fullW = ctx.measureText(al).width;
        const rightEdge = cx + fullW / 2 + 18;
        const revealW = (fullW + 36) * lineRatio;

        if (revealW > 1) {
          ctx.save();
          ctx.globalAlpha = overlayAlpha * arabicFadeAlpha;
          ctx.beginPath();
          ctx.rect(
            rightEdge - revealW,
            yPos - arabicFontSize * 0.98,
            revealW,
            arabicFontSize * 1.48
          );
          ctx.clip();
          drawColoredArabicLine(ctx, al, cx, yPos, arabicFontSize);
          ctx.restore();
        }
      });
    }

    cursorY += b.arH + b.arToTrGap;

    // Türkçe satırlar: ayet numarası varsa kutusuz "N - " önekiyle başlar
    if (isTrRevealed && b.trLines.length > 0) {
      let numPrefixW = 0;
      if (b.item.verseNumber) {
        const prefixText = `${b.item.verseNumber} - `;
        ctx.save();
        ctx.globalAlpha = overlayAlpha;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${trFontSize + 2}px "IBM Plex Mono", monospace`;
        ctx.fillStyle = b.item.neonNumber ? "#F97316" : "#CBD5E1";
        ctx.fillText(prefixText, textAnchorX, cursorY);
        numPrefixW = ctx.measureText(prefixText).width;
        ctx.restore();
      }
      b.trLines.forEach((wLine, wIdx) => {
        const baseY = cursorY + wIdx * (trLineH + 6);
        const lineAnchorX = wIdx === 0 ? textAnchorX + numPrefixW : textAnchorX;
        if (continuousTitleInScene1 && wIdx === 0) {
          ctx.save();
          ctx.textBaseline = "middle";
          drawEmphasizedTextLine(
            ctx,
            wLine,
            lineAnchorX,
            baseY,
            trFontSize,
            "#CBD5E1",
            activeVerse.emphasisWords,
            trLocal,
            "left",
            600
          );
          ctx.restore();
        } else {
          const lineAlpha = continuousTitleInScene1 ? line2FadeAlpha : 1;
          if (lineAlpha > 0.01) {
            ctx.save();
            ctx.globalAlpha = overlayAlpha * lineAlpha;
            ctx.textBaseline = "middle";
            drawEmphasizedTextLine(
              ctx,
              wLine,
              lineAnchorX,
              baseY,
              trFontSize,
              "#CBD5E1",
              activeVerse.emphasisWords,
              trLocal,
              "left",
              600
            );
            ctx.restore();
          }
        }
      });
    }

    cursorY += b.trReserveH + blockGap;
  });

  ctx.restore();
}

// ============================================================================
// SAHNE 01: Açılış — Tek Satır Arapça RTL Daktilo + Turuncu Vurgulu Türkçe
//           + Üstte "Müddessir 31 - Bakara 26" Daktilo
//           + 3,15789473684210526 (18) -> 39 Basamak Sola Kaydırma -> 23 Basamağa Ters Daktilo
//           + 360 / 114 & Sekar / 19 -> Bölüm 2 Geçişi
// ============================================================================
const SCENE1_ARABIC_TEXT = "مَاذَا أَرَادَ اللَّهُ بِهَٰذَا مَثَلًا";
if (typeof document !== "undefined" && document.fonts?.load) {
  void document.fonts.load('700 72px "Amiri"', SCENE1_ARABIC_TEXT);
  void document.fonts.load('700 72px "Noto Naskh Arabic"', SCENE1_ARABIC_TEXT);
  void document.fonts.load('600 72px "Noto Sans Arabic"', "بِهَٰذَا");
}
const SCENE1_TR_TEXT = '"Allah bu örnekle ne demek istedi?"';
const SCENE1_REF_TEXT = "Müddessir 31 - Bakara 26";
const SCENE1_ORANGE = "#F97316";
const SCENE1_BOUNDARY_INDICES = new Set([18, 19, 37]);

interface Scene1StripMetrics {
  slotW: number;
  boxW: number;
  boxH: number;
  commaW: number;
  digitFontSize: number;
  indexFontSize: number;
  highlightIndexFontSize: number;
}

function getScene1SekarStripMetrics(
  visibleDigitsFloat: number,
  commaCollapseT = 0
): Scene1StripMetrics {
  const zoomT = easeInOutCubic(clamp01((visibleDigitsFloat - 18) / 3));
  const baseCommaW = lerp(18, 14, zoomT);
  return {
    slotW: lerp(56.5, 44.5, zoomT),
    boxW: lerp(51.5, 40.5, zoomT),
    boxH: lerp(84, 68, zoomT),
    commaW: lerp(baseCommaW, 0, commaCollapseT),
    digitFontSize: lerp(68, 56, zoomT),
    indexFontSize: lerp(27, 23, zoomT),
    highlightIndexFontSize: lerp(29, 25, zoomT),
  };
}

function getScene1SekarStripOriginX(
  cx: number,
  visibleDigitsFloat: number,
  ellipsisT: number,
  commaCollapseT = 0
): number {
  const { slotW, commaW } = getScene1SekarStripMetrics(
    visibleDigitsFloat,
    commaCollapseT
  );
  const w18 = 18 * slotW + commaW;
  const w23 = 23 * slotW + commaW;
  const anchorRight = cx + w23 / 2;
  const ellipsisAdvance = ellipsisT * 42;
  const clampedFloat = Math.min(39, Math.max(1, visibleDigitsFloat));
  const currentStripW = clampedFloat * slotW + commaW + ellipsisAdvance;

  if (clampedFloat <= 18) {
    return cx - w18 / 2;
  }
  if (clampedFloat <= 23) {
    const t23 = (clampedFloat - 18) / 5;
    return lerp(cx - w18 / 2, cx - w23 / 2, t23);
  }
  return anchorRight - currentStripW;
}

function getScene1SekarPairCenterX(
  cx: number,
  visibleDigitsFloat: number,
  ellipsisT: number,
  firstDigitIndexZeroBased: number,
  commaCollapseT = 0
): number {
  const { slotW, commaW } = getScene1SekarStripMetrics(
    visibleDigitsFloat,
    commaCollapseT
  );
  const originX = getScene1SekarStripOriginX(
    cx,
    visibleDigitsFloat,
    ellipsisT,
    commaCollapseT
  );
  const slotLeft1 =
    firstDigitIndexZeroBased === 0
      ? originX
      : originX + firstDigitIndexZeroBased * slotW + commaW;
  const slotLeft2 =
    originX + (firstDigitIndexZeroBased + 1) * slotW + commaW;
  return (slotLeft1 + slotLeft2 + slotW) / 2;
}

function getScene1SekarDigitTarget(
  cx: number,
  stripY: number,
  visibleDigitsFloat: number,
  ellipsisT: number,
  digitIndexZeroBased: number,
  commaCollapseT = 0
): { x: number; boxY: number; indexY: number; indexFontSize: number } {
  const { slotW, boxH, commaW, highlightIndexFontSize } =
    getScene1SekarStripMetrics(visibleDigitsFloat, commaCollapseT);
  const originX = getScene1SekarStripOriginX(
    cx,
    visibleDigitsFloat,
    ellipsisT,
    commaCollapseT
  );
  const slotLeft =
    digitIndexZeroBased === 0
      ? originX
      : originX + digitIndexZeroBased * slotW + commaW;
  const x = slotLeft + slotW / 2;
  const indexY = stripY + boxH / 2 + 20;
  return {
    x,
    boxY: stripY,
    indexY,
    indexFontSize: highlightIndexFontSize,
  };
}

function drawScene1SekarStrip(
  ctx: CanvasRenderingContext2D,
  width: number,
  cx: number,
  y: number,
  visibleDigitsFloat: number,
  ellipsisT: number,
  alpha = 1,
  commaCollapseT = 0,
  index18PulseT = 0,
  firstReadProgress = -1,
  sekarSweepProgress = -1,
  index19PulseT = 0,
  index37PulseT = 0
) {
  if (visibleDigitsFloat <= 0.05 || alpha <= 0.01) return;

  const {
    slotW,
    boxW,
    boxH,
    commaW,
    digitFontSize,
    indexFontSize,
    highlightIndexFontSize,
  } = getScene1SekarStripMetrics(visibleDigitsFloat, commaCollapseT);
  const boxRadius = 5;
  const viewportX = 10;
  const viewportW = width - viewportX * 2;
  const maxVisibleDigits = Math.min(39, Math.ceil(visibleDigitsFloat));
  const originX = getScene1SekarStripOriginX(
    cx,
    visibleDigitsFloat,
    ellipsisT,
    commaCollapseT
  );

  let readGroupMin = -1;
  let readGroupMax = -1;
  if (firstReadProgress >= 0 && firstReadProgress <= 1) {
    if (firstReadProgress <= 0.16) {
      readGroupMin = 0;
      readGroupMax = 0;
    } else if (firstReadProgress <= 0.38) {
      readGroupMin = 1;
      readGroupMax = 4;
    } else if (firstReadProgress <= 0.66) {
      readGroupMin = 5;
      readGroupMax = 10;
    } else if (firstReadProgress <= 0.82) {
      readGroupMin = 11;
      readGroupMax = 13;
    } else {
      readGroupMin = 14;
      readGroupMax = 17;
    }
  }
  const sweepCenter =
    sekarSweepProgress >= 0 && sekarSweepProgress <= 1
      ? lerp(-1.5, 18.5, sekarSweepProgress)
      : -999;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.rect(viewportX, y - boxH / 2 - 28, viewportW, boxH + 112);
  ctx.clip();

  // Ondalık nokta (1. basamaktan hemen sonra; sahne sonunda hafifçe kaybolur)
  if (visibleDigitsFloat >= 1.15) {
    const commaFadeOut = 1 - easeOutCubic(clamp01(commaCollapseT / 0.55));
    const commaAlpha =
      clamp01((visibleDigitsFloat - 1.15) / 0.35) * commaFadeOut;
    if (commaAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = alpha * commaAlpha;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#CBD5E1";
      ctx.font = `700 ${Math.round(digitFontSize)}px "IBM Plex Mono", monospace`;
      ctx.fillText(".", originX + slotW + commaW / 2 - 1, y + 6);
      ctx.restore();
    }
  }

  const boxTop = y - boxH / 2;
  const boxBottom = y + boxH / 2;
  const cellTop = boxBottom + 4;
  const cellBottom = boxBottom + 36;
  const idxY = (cellTop + cellBottom) / 2;

  // Basamaklar (1..39): Çerçevesiz; 31 mavi/beyaz, 26 turuncu/siyah, aralar ve 19+ gri ton farkıyla, alt basamak numaraları (18, 19, 37 parlayan beyaz; diğerleri iki ton gri)
  for (let d = 0; d < maxVisibleDigits; d++) {
    const pos = d + 1;
    const digitReveal = clamp01(visibleDigitsFloat - d);
    if (digitReveal <= 0.01) continue;

    const mod18 = d % 18;
    const isRepeatBlock = d >= 18;
    const digitChar = SEKAR_18_DIGITS[mod18];
    const is31 = mod18 === 0 || mod18 === 1;
    const is26 = mod18 === 16 || mod18 === 17;
    const isBoundaryIdx = SCENE1_BOUNDARY_INDICES.has(pos);

    const isInReadGroup =
      readGroupMin >= 0 && d >= readGroupMin && d <= readGroupMax;
    const sweepBoost =
      sweepCenter > -100 && d < 18
        ? Math.exp(-Math.pow((d - sweepCenter) / 2.2, 2))
        : 0;
    const highlightBoost = Math.max(isInReadGroup ? 0.85 : 0, sweepBoost);

    const slotLeft = d === 0 ? originX : originX + d * slotW + commaW;
    const boxLeft = slotLeft + (slotW - boxW) / 2;
    const centerX = slotLeft + slotW / 2;

    const digitColor = is31
      ? "#FFFFFF"
      : is26
        ? "#000000"
        : highlightBoost > 0.35
          ? "#F8FAFC"
          : "#CBD5E1";

    ctx.save();
    ctx.globalAlpha = alpha * easeOutCubic(digitReveal);

    if (highlightBoost > 0.08) {
      if (is31 || is26) {
        ctx.shadowColor = `rgba(255, 255, 255, ${0.14 * highlightBoost})`;
        ctx.shadowBlur = 4 * highlightBoost;
      } else {
        ctx.shadowColor = `rgba(255, 255, 255, ${0.35 * highlightBoost})`;
        ctx.shadowBlur = 12 * highlightBoost;
      }
    }

    const baseGrayFill = isRepeatBlock ? "#343D4C" : "#282F3B";
    ctx.fillStyle = is31
      ? "#2563EB"
      : is26
        ? "#F97316"
        : highlightBoost > 0.12
          ? lerpColorHex(baseGrayFill, "#434E61", highlightBoost * 0.75)
          : baseGrayFill;
    ctx.beginPath();
    ctx.roundRect(boxLeft, boxTop, boxW, boxH, boxRadius);
    ctx.fill();

    ctx.shadowBlur = 0;

    // Büyük puntolu Sekar rakamı
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = digitColor;
    ctx.font = `700 ${Math.round(digitFontSize)}px "IBM Plex Mono", monospace`;
    ctx.fillText(digitChar, centerX, y + 2);

    // Alt basamak numarası (1..39; 18, 19 ve 37 parlayan beyaz; diğerleri ilk 18 vs 19+ arasında ton farklı gri)
    if (pos === 18 && index18PulseT > 0.01) {
      const halo = ctx.createRadialGradient(centerX, idxY, 3, centerX, idxY, 46);
      halo.addColorStop(0, `rgba(255, 255, 255, ${0.72 * index18PulseT})`);
      halo.addColorStop(0.55, `rgba(255, 255, 255, ${0.26 * index18PulseT})`);
      halo.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(centerX, idxY, 46, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.globalAlpha = alpha * easeOutCubic(digitReveal);
      ctx.shadowColor = "rgba(255, 255, 255, 0.96)";
      ctx.shadowBlur = 22 * Math.max(0.45, index18PulseT);
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `700 ${Math.round(highlightIndexFontSize + 9 * index18PulseT)}px "IBM Plex Mono", monospace`;
      ctx.fillText("18", centerX, idxY);
      ctx.restore();
    } else if (
      (pos === 19 && index19PulseT > 0.01) ||
      (pos === 37 && index37PulseT > 0.01)
    ) {
      const activePulse19 = pos === 19 ? index19PulseT : index37PulseT;
      const posLabel = String(pos);
      const halo19 = ctx.createRadialGradient(centerX, idxY, 3, centerX, idxY, 48);
      halo19.addColorStop(0, `rgba(255, 255, 255, ${0.76 * activePulse19})`);
      halo19.addColorStop(0.55, `rgba(255, 255, 255, ${0.28 * activePulse19})`);
      halo19.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = halo19;
      ctx.beginPath();
      ctx.arc(centerX, idxY, 48, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(centerX, idxY);
      const scale19Idx = 1 + 0.42 * activePulse19;
      ctx.scale(scale19Idx, scale19Idx);
      ctx.globalAlpha = alpha * easeOutCubic(digitReveal);
      ctx.shadowColor = "rgba(255, 255, 255, 0.98)";
      ctx.shadowBlur = 24 * Math.max(0.45, activePulse19);
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `700 ${Math.round(highlightIndexFontSize)}px "IBM Plex Mono", monospace`;
      ctx.fillText(posLabel, 0, 0);
      ctx.restore();
    } else if (isBoundaryIdx) {
      ctx.save();
      ctx.shadowColor = "rgba(255, 255, 255, 0.85)";
      ctx.shadowBlur = 12;
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `700 ${Math.round(highlightIndexFontSize)}px "IBM Plex Mono", monospace`;
      ctx.fillText(String(pos), centerX, idxY);
      ctx.restore();
    } else {
      ctx.fillStyle = pos <= 17 ? "#9CA3AF" : "#6B7280";
      ctx.font = `600 ${Math.round(indexFontSize)}px "IBM Plex Mono", monospace`;
      ctx.fillText(String(pos), centerX, idxY);
    }
    ctx.restore();
  }

  // 39. basamaktan sonra kompakt "..." (taşma/kırpılma olmadan)
  if (ellipsisT > 0.01) {
    const startDotsX = originX + 39 * slotW + commaW + 8;
    ctx.save();
    ctx.globalAlpha = alpha * easeOutCubic(ellipsisT);
    ctx.fillStyle = "#CBD5E1";
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      ctx.arc(startDotsX + k * 11, y + 8, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  ctx.restore();
}

interface Div24Token {
  char: string;
  kind: "nonSekar" | "comma" | "digit" | "ellipsis";
  cycleIndex: number; // -1 = Sekar dışı kısım & virgül & "...", 0 = virgülden sonraki Sekar kuyruğu, 1..N = tam 18 basamaklı Sekar döngüleri
  isSekar: boolean;
  is31: boolean;
  is26: boolean;
  is315: boolean;
}

const DIV24_FULL_CYCLES = 20; // 4 ("1,26") + 20 * 18 + 3 ("...") = 367 karakter (20 sütun, 19 satır)
const DIV7589_FULL_CYCLES = 20; // 11 ("3,994210526") + 20 * 18 + 3 ("...") = 374 karakter (20 sütun, 19 satır)
const DIV_NON_SEKAR_GRAY = "#CBD5E1"; // Sekar dışı (virgülden öncesi dahil) rakamlar için daha açık gri
const DIV_SEKAR_BODY = "#556072"; // Sekar'ın tekrarlayan basamakları için daha koyu gri
const DIV_SEKAR_26_GRAY = "#737F92"; // Sekar'ın son basamağı "26" için yalnızca ton farkı olan gri
const DIV_GREEN = "#4ADE80"; // Sekar başlangıcı "315" rakamları için yeşil renk

function buildDivTokens(
  integerPart: string,
  nonSekarDecimalPrefix: string,
  initialTail: string,
  fullCycles: number
): Div24Token[] {
  const list: Div24Token[] = [];
  for (const ch of integerPart) {
    list.push({
      char: ch,
      kind: "nonSekar",
      cycleIndex: -1,
      isSekar: false,
      is31: false,
      is26: false,
      is315: false,
    });
  }
  list.push({
    char: ",",
    kind: "comma",
    cycleIndex: -1,
    isSekar: false,
    is31: false,
    is26: false,
    is315: false,
  });
  for (const ch of nonSekarDecimalPrefix) {
    list.push({
      char: ch,
      kind: "nonSekar",
      cycleIndex: -1,
      isSekar: false,
      is31: false,
      is26: false,
      is315: false,
    });
  }

  const tailLen = initialTail.length;
  const endsWith26 = initialTail.endsWith("26");
  for (let i = 0; i < tailLen; i++) {
    list.push({
      char: initialTail[i],
      kind: "digit",
      cycleIndex: 0,
      isSekar: true,
      is31: false,
      is26: endsWith26 && i >= tailLen - 2,
      is315: false,
    });
  }

  for (let c = 1; c <= fullCycles; c++) {
    for (let d = 0; d < SEKAR_18_DIGITS.length; d++) {
      list.push({
        char: SEKAR_18_DIGITS[d],
        kind: "digit",
        cycleIndex: c,
        isSekar: true,
        is31: d === 0 || d === 1,
        is26: d === 16 || d === 17,
        is315: d >= 0 && d <= 2,
      });
    }
  }

  list.push(
    { char: ".", kind: "ellipsis", cycleIndex: -1, isSekar: true, is31: false, is26: false, is315: false },
    { char: ".", kind: "ellipsis", cycleIndex: -1, isSekar: true, is31: false, is26: false, is315: false },
    { char: ".", kind: "ellipsis", cycleIndex: -1, isSekar: true, is31: false, is26: false, is315: false }
  );
  return list;
}

const DIV24_TOKENS = buildDivTokens("1", "", "26", DIV24_FULL_CYCLES);
const DIV7589_TOKENS = buildDivTokens("3", "99", "4210526", DIV7589_FULL_CYCLES);

interface Div24Schedule {
  tokenStarts: number[];
  tokenRevealDur: number;
  pairStarts: number[];
  isActivelyTyping: boolean;
}

function getDivBlockTypeDur(blockIdx0: number, totalCycles: number): number {
  if (blockIdx0 === 0) return 0.5;
  if (blockIdx0 === 1) return 0.42;
  if (blockIdx0 === 2) return 0.34;
  if (blockIdx0 === 3) return 0.28;
  if (blockIdx0 === 4) return 0.2;
  if (blockIdx0 === totalCycles - 1) return 0.17;
  return 0.13;
}

function getDivBlockPostPause(blockIdx0: number, totalCycles: number): number {
  if (blockIdx0 >= totalCycles - 1) return 0;
  if (blockIdx0 === 0) return 0.4;
  if (blockIdx0 === 1) return 0.3;
  if (blockIdx0 === 2) return 0.2;
  return 0.1; // 4. bloktan sonra kalan tüm bloklarda duraksama 0.1 sn ile sınırlı
}

function computeDivSchedule(
  tokens: Div24Token[],
  prefixAndCommaLen: number,
  initialTailLen: number,
  fullCycles: number,
  elapsedSec: number,
  totalWindowSec: number,
  prefixStartSec: number,
  initTailStartSec: number,
  init26StartSec: number,
  block1StartSec: number,
  tailReserveSec = 0.9,
  fillWindow = false
): Div24Schedule {
  const totalTokens = tokens.length;
  const tokenStarts = new Array<number>(totalTokens).fill(9999);
  const pairStarts = new Array<number>(totalTokens).fill(9999);
  const tokenRevealDur = 0.095;

  // Tam kısım ve virgül ("1," veya "3,")
  const pStart = Math.max(0.22, prefixStartSec);
  for (let i = 0; i < prefixAndCommaLen; i++) {
    tokenStarts[i] = pStart + i * 0.09;
  }

  // Virgülden sonraki ilk bölüm (ör. "26" veya "994210526")
  const leadCount = Math.max(0, initialTailLen - 2);
  const tailBaseIdx = prefixAndCommaLen;
  const tStart = Math.max(pStart + prefixAndCommaLen * 0.09 + 0.12, initTailStartSec);
  const i26Start = Math.max(tStart + leadCount * 0.036, init26StartSec);

  if (leadCount > 0) {
    const leadStep = Math.max(0.028, (i26Start - tStart) / leadCount);
    for (let i = 0; i < leadCount; i++) {
      tokenStarts[tailBaseIdx + i] = tStart + i * leadStep;
    }
  }

  // İlk bölüm sonundaki "26" (0.5 sn duraksamadan önce aydınlanıp sönümlenerek gelir)
  if (initialTailLen >= 2) {
    const idx26A = tailBaseIdx + initialTailLen - 2;
    const idx26B = tailBaseIdx + initialTailLen - 1;
    tokenStarts[idx26A] = i26Start;
    tokenStarts[idx26B] = i26Start + 0.1;
    pairStarts[idx26A] = i26Start;
    pairStarts[idx26B] = i26Start;
  }

  // İlk 26'dan sonraki 0.5 sn duraklama sonrasında Block 1..N yazımı
  let baseBlocksTotal = 0;
  for (let b = 0; b < fullCycles; b++) {
    baseBlocksTotal +=
      getDivBlockTypeDur(b, fullCycles) + getDivBlockPostPause(b, fullCycles);
  }
  const availAfterB1 = Math.max(1.2, totalWindowSec - block1StartSec - tailReserveSec);
  const fitScale = fillWindow
    ? Math.max(0.42, availAfterB1 / Math.max(0.1, baseBlocksTotal))
    : availAfterB1 < baseBlocksTotal
      ? Math.max(0.42, availAfterB1 / baseBlocksTotal)
      : 1;

  let cursor = block1StartSec;
  const lastPreTok = tailBaseIdx + initialTailLen - 1;
  let activelyTyping =
    (elapsedSec >= tokenStarts[0] &&
      elapsedSec <= tokenStarts[Math.max(0, prefixAndCommaLen - 1)] + 0.12) ||
    (elapsedSec >= tStart && elapsedSec <= tokenStarts[lastPreTok] + 0.14);

  const blocksOrigin = tailBaseIdx + initialTailLen;
  for (let c = 1; c <= fullCycles; c++) {
    const bIdx = c - 1;
    const rawDur = getDivBlockTypeDur(bIdx, fullCycles) * fitScale;
    const digitsDur = c === fullCycles ? rawDur * 0.85 : rawDur;
    const blockStart = cursor;
    const step = digitsDur / SEKAR_18_DIGITS.length;
    const baseTokIdx = blocksOrigin + bIdx * SEKAR_18_DIGITS.length;

    for (let d = 0; d < SEKAR_18_DIGITS.length; d++) {
      tokenStarts[baseTokIdx + d] = blockStart + d * step;
    }

    // 31 çiftinin başlangıcı (d = 0,1) ve 26 çiftinin başlangıcı (d = 16,17)
    pairStarts[baseTokIdx] = tokenStarts[baseTokIdx];
    pairStarts[baseTokIdx + 1] = tokenStarts[baseTokIdx];
    pairStarts[baseTokIdx + 16] = tokenStarts[baseTokIdx + 16];
    pairStarts[baseTokIdx + 17] = tokenStarts[baseTokIdx + 16];

    if (c === fullCycles) {
      const ellStart = blockStart + digitsDur;
      const ellStep = (rawDur - digitsDur) / 3;
      const ellBase = blocksOrigin + fullCycles * SEKAR_18_DIGITS.length;
      for (let e = 0; e < 3; e++) {
        tokenStarts[ellBase + e] = ellStart + e * ellStep;
      }
    }

    const blockEnd = blockStart + rawDur;
    if (elapsedSec >= blockStart && elapsedSec <= blockEnd + 0.08) {
      activelyTyping = true;
    }

    cursor = blockEnd + getDivBlockPostPause(bIdx, fullCycles) * fitScale;
  }

  return {
    tokenStarts,
    tokenRevealDur,
    pairStarts,
    isActivelyTyping: activelyTyping,
  };
}

function drawScene1DivBackdropVeil(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  veilAlpha: number
) {
  if (veilAlpha <= 0.005) return;
  ctx.save();
  ctx.globalAlpha = veilAlpha;
  const veil = ctx.createRadialGradient(
    cx,
    height * 0.48,
    width * 0.12,
    cx,
    height * 0.5,
    height * 0.72
  );
  veil.addColorStop(0, "rgba(4, 7, 13, 0.985)");
  veil.addColorStop(0.7, "rgba(3, 6, 11, 0.992)");
  veil.addColorStop(1, "rgba(2, 4, 8, 0.996)");
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

function drawScene1DivShowcase(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  numeratorLabel: string,
  tokens: Div24Token[],
  panelAlpha: number,
  elapsedSec: number,
  schedule: Div24Schedule
) {
  if (panelAlpha <= 0.005) return;

  ctx.save();
  ctx.globalAlpha = panelAlpha;

  // Üst başlık: "24 / 19 =" veya "129 / 19 ="
  const headerY = 104;
  ctx.save();
  ctx.font = '700 72px "IBM Plex Mono", monospace';
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const wNum = ctx.measureText(numeratorLabel).width;
  const wSlash = ctx.measureText(" / ").width;
  const w19 = ctx.measureText("19").width;
  const wEq = ctx.measureText(" =").width;
  const totalHeadW = wNum + wSlash + w19 + wEq;
  const headStartX = cx - totalHeadW / 2;

  ctx.shadowColor = "rgba(56, 189, 248, 0.35)";
  ctx.shadowBlur = 16;
  ctx.fillStyle = "#38BDF8";
  ctx.fillText(numeratorLabel, headStartX, headerY);

  ctx.shadowBlur = 0;
  ctx.fillStyle = "#94A3B8";
  ctx.fillText(" / ", headStartX + wNum, headerY);

  ctx.shadowColor = "rgba(251, 191, 36, 0.38)";
  ctx.shadowBlur = 16;
  ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
  ctx.fillText("19", headStartX + wNum + wSlash, headerY);

  ctx.shadowBlur = 0;
  ctx.fillStyle = "#94A3B8";
  ctx.fillText(" =", headStartX + wNum + wSlash + w19, headerY);

  // Başlık altı ince ayırıcı çizgi
  ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(72, 160);
  ctx.lineTo(width - 72, 160);
  ctx.stroke();
  ctx.restore();

  // 20 sütunlu tam boy ızgara (önceki 58px puntonun %20 küçültülmüşü ~46px ile sayfa sonuna ulaşır)
  const cols = 20;
  const totalTokens = tokens.length;
  const totalRows = Math.ceil(totalTokens / cols);
  const sidePad = 72;
  const gridW = width - sidePad * 2;
  const cellW = gridW / cols;
  const fontSize = Math.round(cellW * 1.24 * 0.8); // ~46px (%20 daha küçük punto)
  const topY = 228;
  const bottomY = height - 134; // Alttaki ortalı Sekar progress ve Nun logosuyla çakışmaz
  const rowPitch = (bottomY - topY) / Math.max(1, totalRows - 1);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${fontSize}px "IBM Plex Mono", monospace`;

  let ellipsisCounter = 0;
  let visibleCount = 0;
  let lastCharX = sidePad + cellW * 0.5;
  let lastCharY = topY;

  for (let i = 0; i < totalTokens; i++) {
    const startSec = schedule.tokenStarts[i];
    const ageSec = elapsedSec - startSec;
    if (ageSec <= 0) continue;
    const reveal = clamp01(ageSec / schedule.tokenRevealDur);
    if (reveal <= 0.01) continue;

    visibleCount = i + 1;
    const tok = tokens[i];
    const row = Math.floor(i / cols);
    const col = i % cols;
    const rowY = topY + row * rowPitch;

    let drawX = sidePad + col * cellW + cellW / 2;
    let drawY = rowY;

    if (tok.kind === "comma") {
      drawX -= cellW * 0.14;
      drawY += fontSize * 0.07;
    } else if (tok.kind === "ellipsis") {
      const firstEllipsisCol = (totalTokens - 3) % cols;
      drawX =
        sidePad + (firstEllipsisCol + ellipsisCounter * 0.52) * cellW + cellW * 0.34;
      drawY += fontSize * 0.04;
      ellipsisCounter++;
    }

    lastCharX = drawX;
    lastCharY = rowY;

    // Sekar dışı kısım (virgülden öncesi dahil) daha açık gri; Sekar gövdesi koyu gri; 26 ton farklı gri; 315 yeşil
    const baseColor = !tok.isSekar
      ? DIV_NON_SEKAR_GRAY
      : tok.is315
        ? DIV_GREEN
        : tok.is26
          ? DIV_SEKAR_26_GRAY
          : DIV_SEKAR_BODY;

    // 26 ve 31 sahneye gelirken hafifçe aydınlatıp sönümlendirerek yerleştirme efekti
    let entryGlow = 0;
    if (tok.is31 || tok.is26) {
      const pairAge = elapsedSec - schedule.pairStarts[i];
      if (pairAge >= 0) {
        const dur = tok.cycleIndex === 0 ? 0.78 : 0.58;
        if (pairAge < dur) {
          const rise = easeOutCubic(clamp01(pairAge / 0.14));
          const fall = 1 - easeInOutCubic(clamp01((pairAge - 0.14) / (dur - 0.14)));
          entryGlow = rise * fall;
        }
      }
    }

    // Diğer rakamlarda yazım anında çok hafif giriş parıltısı
    const freshBoost =
      !tok.is31 && !tok.is26 && ageSec < 0.22
        ? (1 - easeOutCubic(ageSec / 0.22)) * 0.35
        : 0;

    const totalGlow = Math.max(entryGlow, freshBoost);
    const drawColor =
      totalGlow > 0.03
        ? lerpColorHex(baseColor, "#FFFFFF", Math.min(0.82, totalGlow * 0.78))
        : baseColor;
    const scaleBoost = 1 + entryGlow * 0.085;

    ctx.save();
    ctx.globalAlpha = panelAlpha * easeOutCubic(reveal);
    if (scaleBoost > 1.002) {
      ctx.translate(drawX, drawY);
      ctx.scale(scaleBoost, scaleBoost);
      ctx.translate(-drawX, -drawY);
    }
    if (entryGlow > 0.06) {
      ctx.shadowColor = `rgba(255, 255, 255, ${0.75 * entryGlow})`;
      ctx.shadowBlur = 22 * entryGlow;
    }
    ctx.fillStyle = drawColor;
    ctx.fillText(tok.char, drawX, drawY);
    ctx.restore();
  }

  // Nötr gümüş-gri daktilo imleci (duraksamalarda hafif soluklaşarak bekler)
  if (visibleCount > 0 && visibleCount < totalTokens) {
    const cursorOpacity = schedule.isActivelyTyping
      ? 0.85
      : 0.38 + 0.22 * Math.sin(elapsedSec * 7.5);
    ctx.save();
    ctx.globalAlpha = panelAlpha * cursorOpacity;
    ctx.fillStyle = "#D6DBE3";
    ctx.fillRect(
      lastCharX + cellW * 0.4,
      lastCharY - fontSize * 0.42,
      3,
      fontSize * 0.84
    );
    ctx.restore();
  }

  ctx.restore();
}

function drawVerseHook2631Scene(
  ctx: CanvasRenderingContext2D,
  width: number,
  cx: number,
  cy: number,
  p: number,
  segmentTimings?: RenderSegmentTiming[],
  _bulletItems: string[] = [],
  sceneDurationSec = 116.4,
  _isVerseOverlayActive = false,
  canvasHeight = Math.round(cy / 0.46)
) {
  const segArabic = getPhaseTiming(segmentTimings, "s1-arabic-open", 0.0, 0.032);
  const segTurkish = getPhaseTiming(
    segmentTimings,
    "s1-turkish-trans",
    0.035,
    0.068
  );
  const segVerseRef = getPhaseTiming(
    segmentTimings,
    "s1-verse-ref",
    0.072,
    0.145
  );
  const segWisdom = getPhaseTiming(segmentTimings, "s1-wisdom", 0.15, 0.34);
  const segExplain = getPhaseTiming(
    segmentTimings,
    "s1-explain-360-114",
    0.345,
    0.475
  );
  const segDiv24Meta = segmentTimings?.find(
    (s) => s.visualPhase === "s1-div24-19"
  );
  const segDiv24 =
    segDiv24Meta ??
    (!segmentTimings?.length
      ? { startProgress: 0.51, endProgress: 0.60 }
      : null);
  const segDiv129Meta = segmentTimings?.find(
    (s) => s.visualPhase === "s1-div129-19"
  );
  const segDiv129 =
    segDiv129Meta ??
    (!segmentTimings?.length
      ? { startProgress: 0.61, endProgress: 0.68 }
      : null);
  const segName19 = getPhaseTiming(segmentTimings, "s1-name-19", 0.655, 0.765);
  const legacyTransMatches =
    segmentTimings?.filter((s) => s.visualPhase === "s1-transition-part2") ?? [];
  const segTransQ1 =
    segmentTimings?.find((s) => s.visualPhase === "s1-trans-q1") ??
    legacyTransMatches[0] ??
    getPhaseTiming(segmentTimings, "s1-trans-q1", 0.77, 0.835);
  const segTransQ2 =
    segmentTimings?.find((s) => s.visualPhase === "s1-trans-q2") ??
    legacyTransMatches[1] ??
    getPhaseTiming(segmentTimings, "s1-trans-q2", 0.84, 0.915);
  const segTransFinal =
    segmentTimings?.find((s) => s.visualPhase === "s1-trans-final") ??
    legacyTransMatches[2] ??
    getPhaseTiming(segmentTimings, "s1-trans-final", 0.92, 0.995);
  const segTrans2 = {
    startProgress: segTransQ1.startProgress,
    endProgress: segTransFinal.endProgress,
  };

  const findWordIdx = (
    words: TimedWordSpan[] | undefined,
    needles: string[],
    startFromIdx = 0
  ): number => findWordIdxInTimings(words, needles, startFromIdx);
  const getWordRatio = (
    words: TimedWordSpan[] | undefined,
    idx: number,
    fallbackRatio: number,
    useEnd = false
  ): number => {
    if (!words || idx < 0 || idx >= words.length) return fallbackRatio;
    return useEnd ? words[idx].endRatio : words[idx].startRatio;
  };

  const wisdomSpan = Math.max(0.03, segWisdom.endProgress - segWisdom.startProgress);
  const wLocal =
    p >= segWisdom.startProgress
      ? clamp01((p - segWisdom.startProgress) / wisdomSpan)
      : 0;

  // s1-wisdom içindeki kelime zamanlamalarından (değiştirilmiş ses kaydı dahil) tetik oranları
  const segWisdomMeta = segmentTimings?.find(
    (s) => s.visualPhase === "s1-wisdom"
  );
  const wisWords = segWisdomMeta?.wordTimings;
  const findWisWordRatio = (
    needles: string[],
    fallbackRatio: number,
    startFromIdx = 0
  ): number => {
    const idx = findWordIdx(wisWords, needles, startFromIdx);
    return getWordRatio(wisWords, idx, fallbackRatio);
  };

  // "kelimesi kelimesine" (veya varsayılan metindeki "harfi harfine") kelime aralığı
  const idxKelime1Raw = findWordIdx(wisWords, ["kelimesi", "kelimesine"], 0);
  const idxKelime1 =
    idxKelime1Raw >= 0
      ? idxKelime1Raw
      : findWordIdx(wisWords, ["harfi", "harfine"], 0);
  const idxKelime2Raw =
    idxKelime1 >= 0
      ? findWordIdx(
          wisWords,
          idxKelime1Raw >= 0 ? ["kelimesine", "kelimesi"] : ["harfine", "harfi"],
          idxKelime1 + 1
        )
      : -1;
  const idxKelime2 =
    idxKelime2Raw >= 0 && idxKelime2Raw <= idxKelime1 + 2 ? idxKelime2Raw : idxKelime1;
  const rWisKelimeStart = getWordRatio(wisWords, idxKelime1, 0.14);
  const kelimeStartP = segWisdom.startProgress + wisdomSpan * rWisKelimeStart;
  const kelimeWaveDurP = 2.0 / Math.max(15, sceneDurationSec);
  const arKelimeWaveProgress =
    p >= kelimeStartP && p <= kelimeStartP + kelimeWaveDurP
      ? clamp01((p - kelimeStartP) / kelimeWaveDurP)
      : -1;

  const kelimeAfterIdx = idxKelime2 >= 0 ? idxKelime2 + 1 : 0;
  const idxBirth = findWordIdx(
    wisWords,
    ["numaraları", "numaralari", "otuzbir", "otuz", "31"],
    kelimeAfterIdx
  );
  const idxSayiEnd = findWordIdx(
    wisWords,
    [
      "yirmialtıdır",
      "yirmialtidir",
      "sayılarındadır",
      "sayilarindadir",
      "altıdır",
      "altidir",
      "sayılar",
      "sayilar",
      "26",
    ],
    Math.max(kelimeAfterIdx, idxBirth)
  );
  const rWisBirth = getWordRatio(wisWords, idxBirth, 0.42);
  const rWisSayiEnd = Math.max(
    rWisBirth + 0.08,
    getWordRatio(wisWords, idxSayiEnd, 0.56, true)
  );

  // "altı" kelimesinin "26 (yirmi altı)" içindeki "altı" ile çakışmaması için sıra numaraları sonrasından ara
  const afterSayiIdx = Math.max(
    kelimeAfterIdx,
    idxSayiEnd >= 0 ? idxSayiEnd + 1 : idxBirth + 3
  );
  const idxKurani2 = findWordIdx(
    wisWords,
    ["kuranı", "kuran'ı", "kur'an'ı", "kurani"],
    afterSayiIdx
  );
  const search6236From = Math.max(
    afterSayiIdx,
    idxKurani2 >= 0 ? idxKurani2 + 1 : afterSayiIdx
  );
  const idx6236Start = findWordIdx(
    wisWords,
    ["6236", "bin", "altı", "alti"],
    search6236From
  );
  const idxKilitleyen = findWordIdx(
    wisWords,
    ["kilitleyen", "kilitle"],
    Math.max(search6236From, idx6236Start)
  );
  const idxAyetKilit = findWordIdx(
    wisWords,
    ["ayet"],
    Math.max(search6236From, idx6236Start)
  );
  const after6236Idx = Math.max(
    search6236From,
    idxKilitleyen >= 0
      ? idxKilitleyen + 1
      : idxAyetKilit >= 0
        ? idxAyetKilit + 2
        : idx6236Start + 7
  );
  // "31 ile başlayıp" söylendiği anda Sekar gösterimi başlasın
  const idx31Baslayip = findWordIdx(
    wisWords,
    ["31", "otuzbir", "otuz", "başlayıp", "baslayip"],
    after6236Idx
  );
  const idxSekarArrCore = findWordIdx(
    wisWords,
    ["onsekiz", "sekiz", "basamaklı", "basamakli", "sayının", "sayinin"],
    after6236Idx
  );
  const prevIsOn =
    wisWords &&
    idxSekarArrCore > 0 &&
    wisWords[idxSekarArrCore - 1].word
      .toLocaleLowerCase("tr-TR")
      .replace(/[.,!?;:"'()“”│…]/g, "") === "on";
  const idxSekarArr =
    idx31Baslayip >= 0
      ? idx31Baslayip
      : prevIsOn
        ? idxSekarArrCore - 1
        : idxSekarArrCore;

  // Fazların birbirinin üstüne binmemesi için sıkı sıralı zaman sınırları:
  // birthT -> topSlideT -> dotsT & 6236 -> Sekar 18 basamak ("31 ile başlayıp")
  const minTopSlideAfterKelime =
    rWisKelimeStart +
    Math.min(0.24, kelimeWaveDurP / Math.max(0.03, wisdomSpan));
  const rWisTopSlide = Math.max(
    rWisBirth + 0.085,
    minTopSlideAfterKelime,
    Math.min(rWisSayiEnd - 0.005, rWisBirth + 0.135)
  );
  const rWis6236Raw = Math.max(
    rWisTopSlide + 0.06,
    getWordRatio(wisWords, idx6236Start, 0.60)
  );
  const topSlideDur = Math.min(
    0.095,
    Math.max(0.05, rWis6236Raw - rWisTopSlide - 0.004)
  );
  const rWisTopSlideEnd = rWisTopSlide + topSlideDur;
  const birthDur = Math.min(0.13, Math.max(0.075, rWisTopSlide - rWisBirth));

  const rWis6236Start = Math.max(rWisTopSlideEnd, rWis6236Raw);
  const rWisSekarArr = Math.max(
    rWis6236Start + 0.065,
    getWordRatio(wisWords, idxSekarArr, 0.76)
  );
  const rWis6236End = Math.min(
    rWisSekarArr - 0.008,
    Math.max(
      rWis6236Start + 0.065,
      getWordRatio(wisWords, idxKilitleyen, rWis6236Start + 0.10, true) + 0.015
    )
  );

  // 31 & 26 kopya doğuşu -> merkeze kayış -> sahne üstüne kayış fazları
  const birthT =
    p >= segWisdom.startProgress
      ? easeInOutCubic(clamp01((wLocal - rWisBirth) / birthDur))
      : 0;
  const topSlideT =
    p >= segWisdom.startProgress
      ? easeInOutCubic(clamp01((wLocal - rWisTopSlide) / topSlideDur))
      : 0;
  const titleFadeOut =
    p >= segWisdom.startProgress
      ? 1 - easeInOutCubic(clamp01((wLocal - rWisTopSlide) / (topSlideDur * 0.8)))
      : 1;

  const centerArabicY = 540;
  const centerTrY = 685;
  const refY = 810;
  const maxTextW = width - 44;

  // 1. ARAPÇA AÇILIŞ (Sağdan sola RTL, tek satır; Türkçe metin yukarı kayarken yavaşça ekrandan kaybolur)
  let arabicFontSize = 86;
  ctx.save();
  ctx.direction = "rtl";
  while (arabicFontSize > 44) {
    if (measureColoredArabicLineWidth(ctx, SCENE1_ARABIC_TEXT, arabicFontSize) <= maxTextW) {
      break;
    }
    arabicFontSize -= 2;
  }
  const arFadeAlpha = 1 - easeInOutCubic(topSlideT);
  const activeArFont = arabicFontSize;
  const activeArY = lerp(centerArabicY, 390, topSlideT);
  const arFullW = measureColoredArabicLineWidth(ctx, SCENE1_ARABIC_TEXT, activeArFont);
  ctx.restore();

  const arSpan = Math.max(0.008, segArabic.endProgress - segArabic.startProgress);
  const arRevealT =
    p <= segArabic.startProgress
      ? 0
      : clamp01((p - segArabic.startProgress) / arSpan);

  if (arRevealT > 0.005 && arFadeAlpha > 0.005) {
    const rightEdge = cx + arFullW / 2 + 18;
    const revealW = (arFullW + 36) * arRevealT;
    ctx.save();
    ctx.globalAlpha = arFadeAlpha;
    if (arRevealT < 0.995) {
      ctx.beginPath();
      ctx.rect(
        rightEdge - revealW,
        activeArY - activeArFont * 1.18,
        revealW,
        activeArFont * 2.36
      );
      ctx.clip();
    }
    drawColoredArabicLine(
      ctx,
      SCENE1_ARABIC_TEXT,
      cx,
      activeArY,
      activeArFont,
      SCENE1_ORANGE,
      arKelimeWaveProgress
    );
    ctx.restore();
  }

  // 2. AYET REFERANSI ("Müddessir 31 - Bakara 26" -> Türkçe çeviriden sonra 2 kat daha hızlı gelir)
  const refFontSize = 50;
  const refNumBaseSize = 56;
  ctx.save();
  ctx.font = `700 ${refFontSize}px "IBM Plex Mono", monospace`;
  const wMudPrefix = ctx.measureText("Müddessir ").width;
  const wMidDash = ctx.measureText(" - Bakara ").width;
  ctx.font = `700 ${refNumBaseSize}px "IBM Plex Mono", monospace`;
  const wNum31Base = ctx.measureText("31").width;
  const wNum26Base = ctx.measureText("26").width;
  const fullRefW = wMudPrefix + wNum31Base + wMidDash + wNum26Base;
  const refStartX = cx - fullRefW / 2;
  const titleX31 = refStartX + wMudPrefix + wNum31Base / 2;
  const titleX26 = refStartX + wMudPrefix + wNum31Base + wMidDash + wNum26Base / 2;
  ctx.restore();

  const segVerseRefMeta = segmentTimings?.find(
    (s) => s.visualPhase === "s1-verse-ref"
  );
  const vrWords = segVerseRefMeta?.wordTimings;
  const vrSpan = Math.max(0.01, segVerseRef.endProgress - segVerseRef.startProgress);
  const vrLocal =
    p >= segVerseRef.startProgress
      ? clamp01((p - segVerseRef.startProgress) / vrSpan)
      : -1;

  const idxVrCumle = findWordIdx(vrWords, ["cümle", "cumle"], 0);
  const rVrCumleEnd = Math.max(0.10, getWordRatio(vrWords, idxVrCumle, 0.18, true) + 0.02);

  const idxVrMud = findWordIdx(vrWords, ["müddessir", "muddessir"], 0);
  const idxVr31 = findWordIdx(vrWords, ["otuz", "31"], Math.max(0, idxVrMud));
  const vr31NextIsBir =
    vrWords &&
    idxVr31 >= 0 &&
    idxVr31 + 1 < vrWords.length &&
    vrWords[idxVr31 + 1].word
      .toLocaleLowerCase("tr-TR")
      .replace(/[.,!?;:"'()“”│…]/g, "") === "bir";
  const idxVr31End = vr31NextIsBir ? idxVr31 + 1 : idxVr31;
  const rVr31S = Math.max(0.16, getWordRatio(vrWords, idxVr31, 0.34) - 0.02);
  const rVr31E = Math.max(
    rVr31S + 0.06,
    getWordRatio(vrWords, idxVr31End, 0.56, true) + 0.02
  );

  const idxVrBakara = findWordIdx(
    vrWords,
    ["bakara"],
    Math.max(0, idxVr31End >= 0 ? idxVr31End + 1 : 0)
  );
  const idxVr26 = findWordIdx(
    vrWords,
    ["yirmi", "26", "altıncı", "altinci"],
    Math.max(0, idxVrBakara, idxVr31End >= 0 ? idxVr31End + 1 : 0)
  );
  const vr26NextIsAltinci =
    vrWords &&
    idxVr26 >= 0 &&
    idxVr26 + 1 < vrWords.length &&
    ["altıncı", "altinci", "altı", "alti"].some((n) =>
      vrWords[idxVr26 + 1].word
        .toLocaleLowerCase("tr-TR")
        .replace(/[.,!?;:"'()“”│…]/g, "")
        .includes(n)
    );
  const idxVr26End = vr26NextIsAltinci ? idxVr26 + 1 : idxVr26;
  const rVr26S = Math.max(
    rVr31E + 0.01,
    getWordRatio(vrWords, idxVr26, 0.60) - 0.02
  );
  const rVr26E = Math.max(
    rVr26S + 0.06,
    getWordRatio(vrWords, idxVr26End, 0.84, true) + 0.02
  );

  // "Müddessir 31" ve "Bakara 26" söylenirken başlıkta 31 ve 26 belirgin biçimde büyüyüp parlar
  const pulseRef31 = vrLocal >= 0 ? pulseWindow(vrLocal, rVr31S, rVr31E) : 0;
  const pulseRef26 = vrLocal >= 0 ? pulseWindow(vrLocal, rVr26S, rVr26E) : 0;

  const refTypeStart = segTurkish.endProgress;
  const baseRefTypeEnd = Math.max(
    refTypeStart + 0.012,
    segVerseRef.startProgress + vrSpan * Math.min(0.72, Math.max(0.18, rVr31S))
  );
  const refTypeEnd = Math.max(
    refTypeStart + 0.008,
    refTypeStart + (baseRefTypeEnd - refTypeStart) * 0.5
  );
  if (p >= refTypeStart && titleFadeOut > 0.01) {
    const refTypeT = clamp01((p - refTypeStart) / (refTypeEnd - refTypeStart));
    const refChars = Math.max(1, Math.ceil(SCENE1_REF_TEXT.length * refTypeT));
    const showRefCursor = refTypeT > 0.01 && refTypeT < 0.99;
    const refStr = SCENE1_REF_TEXT.slice(0, refChars);

    const s31 = 1 + 0.54 * pulseRef31;
    const s26 = 1 + 0.54 * pulseRef26;
    const pad31 = (s31 - 1) * wNum31Base * 0.46;
    const pad26 = (s26 - 1) * wNum26Base * 0.46;

    ctx.save();
    ctx.globalAlpha = titleFadeOut;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    let cursorX = refStartX - pad31 * 0.35;
    for (let i = 0; i < refStr.length; i++) {
      if (i === 10 && refStr.length >= 12) {
        cursorX += pad31;
        const pairStr = "31";
        const pairCx = cursorX + wNum31Base / 2;
        ctx.save();
        ctx.translate(pairCx, refY);
        ctx.scale(s31, s31);
        if (pulseRef31 > 0.01) {
          ctx.shadowColor = `rgba(96, 165, 250, ${(0.94 * pulseRef31).toFixed(2)})`;
          ctx.shadowBlur = 24 * pulseRef31;
        }
        ctx.font = `700 ${refNumBaseSize}px "IBM Plex Mono", monospace`;
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulseRef31 > 0.01
            ? lerpColorHex("#60A5FA", "#FFFFFF", 0.72 * pulseRef31)
            : "#60A5FA";
        ctx.fillText(pairStr, 0, 0);
        ctx.restore();
        cursorX += wNum31Base + pad31;
        i++;
        continue;
      }
      if (i === 22 && refStr.length >= 24) {
        cursorX += pad26;
        const pairStr = "26";
        const pairCx = cursorX + wNum26Base / 2;
        ctx.save();
        ctx.translate(pairCx, refY);
        ctx.scale(s26, s26);
        if (pulseRef26 > 0.01) {
          ctx.shadowColor = `rgba(249, 115, 22, ${(0.94 * pulseRef26).toFixed(2)})`;
          ctx.shadowBlur = 24 * pulseRef26;
        }
        ctx.font = `700 ${refNumBaseSize}px "IBM Plex Mono", monospace`;
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulseRef26 > 0.01
            ? lerpColorHex(SCENE1_ORANGE, "#FFFFFF", 0.72 * pulseRef26)
            : SCENE1_ORANGE;
        ctx.fillText(pairStr, 0, 0);
        ctx.restore();
        cursorX += wNum26Base + pad26;
        i++;
        continue;
      }

      const ch = refStr[i];
      const is31Idx = i === 10 || i === 11;
      const is26Idx = i === 22 || i === 23;
      ctx.font = `700 ${is31Idx || is26Idx ? refNumBaseSize : refFontSize}px "IBM Plex Mono", monospace`;
      const chW = ctx.measureText(ch).width;
      ctx.fillStyle = is31Idx
        ? "#60A5FA"
        : is26Idx
          ? SCENE1_ORANGE
          : "#CBD5E1";
      ctx.fillText(ch, cursorX, refY);
      cursorX += chW;
    }

    if (showRefCursor) {
      ctx.font = `700 ${refFontSize}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = "#CBD5E1";
      ctx.fillText("│", cursorX + 2, refY);
    }

    const lineHalfW = Math.min(width * 0.42, fullRefW * 0.56) * easeOutCubic(refTypeT);
    if (lineHalfW > 4) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - lineHalfW, refY + 42);
      ctx.lineTo(cx + lineHalfW, refY + 42);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3. TÜRKÇE ÇEVİRİ ("...Allah bu örnekle ne demek istedi?..." -> Bölüm 02'deki ölçek, konum ve renkle birebir sabitlenir)
  if (p >= segTurkish.startProgress) {
    let centerTrFontSize = 48;
    ctx.save();
    while (centerTrFontSize > 26) {
      ctx.font = `600 ${centerTrFontSize}px "Plus Jakarta Sans", Arial, sans-serif`;
      if (ctx.measureText(SCENE1_TR_TEXT).width <= width - 120) break;
      centerTrFontSize -= 1;
    }
    ctx.restore();

    const topTrFontSize = measureTopQuestionFontSize(ctx, width);
    const activeTrFont = lerp(centerTrFontSize, topTrFontSize, topSlideT);
    const activeTrY = lerp(centerTrY, TOP_WAIT_SUB_Y, topSlideT);
    const trR = Math.round(lerp(203, 203, topSlideT));
    const trG = Math.round(lerp(213, 213, topSlideT));
    const trB = Math.round(lerp(225, 225, topSlideT));
    const trA = lerp(1, 0.86, topSlideT);
    const activeTrBaseColor = `rgba(${trR}, ${trG}, ${trB}, ${trA.toFixed(3)})`;
    const activeTrAlpha = lerp(1, 0.96, topSlideT);
    const activeEmphasisColor = SCENE1_ORANGE;

    const trSpan = Math.max(
      0.008,
      segTurkish.endProgress - segTurkish.startProgress
    );
    const trTypeT = clamp01((p - segTurkish.startProgress) / trSpan);
    const visChars = Math.max(1, Math.ceil(SCENE1_TR_TEXT.length * trTypeT));
    const showCursor = trTypeT > 0.01 && trTypeT < 0.99;
    const visibleTrStr =
      SCENE1_TR_TEXT.slice(0, visChars) + (showCursor ? "│" : "");

    const segTurkishMeta = segmentTimings?.find(
      (s) => s.visualPhase === "s1-turkish-trans"
    );
    const trWords = segTurkishMeta?.wordTimings;
    const idxOrnekle = findWordIdxInTimings(trWords, ["örnekle", "ornekle"], 0);
    const hasCalibratedTiming = Boolean(trWords?.length);
    const calibratedEmphasis =
      hasCalibratedTiming && idxOrnekle >= 0 && trWords
        ? [
            {
              word: "örnekle",
              color: activeEmphasisColor,
              startRatio: trWords[idxOrnekle].startRatio,
              endRatio: trWords[idxOrnekle].endRatio,
            },
          ]
        : hasCalibratedTiming && segTurkishMeta?.emphasisWords?.length
          ? segTurkishMeta.emphasisWords.map((ew) => ({
              ...ew,
              color: activeEmphasisColor,
            }))
          : [
              {
                word: "örnekle",
                color: activeEmphasisColor,
                startRatio: 0,
                endRatio: 0.55,
              },
            ];
    const emphasisProgress = hasCalibratedTiming
      ? trTypeT
      : clamp01((trTypeT - 0.14) / 0.34);

    const fullActiveTrW = measureEmphasizedLineWidth(
      ctx,
      SCENE1_TR_TEXT,
      activeTrFont,
      600
    );
    const startLeftX = cx - fullActiveTrW / 2;

    // "Bu cümle" denildiği sırada Türkçe cümle büyütülüp küçültülerek vurgulanır
    const trBuCumlePulse =
      vrLocal >= 0 ? pulseWindow(vrLocal, 0, rVrCumleEnd) : 0;
    const trBuCumleScale = 1 + 0.12 * trBuCumlePulse;

    ctx.save();
    ctx.translate(cx, activeTrY);
    ctx.scale(trBuCumleScale, trBuCumleScale);
    ctx.translate(-cx, -activeTrY);
    if (trTypeT >= 0.99) {
      drawTopQuestionSentence(
        ctx,
        cx,
        activeTrY,
        activeTrFont,
        activeTrBaseColor,
        activeEmphasisColor,
        1,
        activeTrAlpha
      );
    } else {
      ctx.globalAlpha = activeTrAlpha;
      ctx.textBaseline = "middle";
      drawEmphasizedTextLine(
        ctx,
        visibleTrStr,
        startLeftX,
        activeTrY,
        activeTrFont,
        activeTrBaseColor,
        calibratedEmphasis,
        emphasisProgress,
        "left",
        600
      );
    }
    ctx.restore();
  }

  // 4. 31 VE 26 SAYILARI: Başlıktaki 31 & 26'dan doğan kopyalarla ortada kutular oluşur, sonra Bölüm 02'deki konum/ölçek/renkle en üste sabitlenir
  if (birthT > 0.01) {
    const center31X = cx - 150;
    const center26X = cx + 150;
    const centerBadgeY = 980;
    const top31X = cx + TOP_WAIT_31_OFFSET;
    const top26X = cx + TOP_WAIT_26_OFFSET;

    let x31: number;
    let y31: number;
    let x26: number;
    let y26: number;
    let badgeSize: number;

    if (topSlideT <= 0.001) {
      x31 = lerp(titleX31, center31X, birthT);
      y31 = lerp(refY, centerBadgeY, birthT);
      x26 = lerp(titleX26, center26X, birthT);
      y26 = lerp(refY, centerBadgeY, birthT);
      badgeSize = Math.round(lerp(42, 68, birthT));
    } else {
      x31 = lerp(center31X, top31X, topSlideT);
      y31 = lerp(centerBadgeY, TOP_WAIT_Y, topSlideT);
      x26 = lerp(center26X, top26X, topSlideT);
      y26 = lerp(centerBadgeY, TOP_WAIT_Y, topSlideT);
      badgeSize = Math.round(lerp(68, 55, topSlideT));
    }

    const rawBadgeAlpha = clamp01(birthT / 0.35);
    const badgeAlpha = topSlideT > 0.001 ? lerp(rawBadgeAlpha, 0.96, topSlideT) : rawBadgeAlpha;
    const glowStrength = badgeAlpha * (1 - topSlideT);

    // Ortada düşük şiddetli yumuşak halo (altlarına hiçbir metin yazılmaz)
    if (glowStrength > 0.02) {
      const glowPulse = 0.82 + 0.18 * Math.sin(wLocal * Math.PI * 6);
      const drawSoftHalo = (hx: number, hy: number, rgb: string) => {
        const g = ctx.createRadialGradient(hx, hy, 8, hx, hy, 105);
        g.addColorStop(0, `rgba(${rgb}, ${0.12 * glowStrength * glowPulse})`);
        g.addColorStop(0.55, `rgba(${rgb}, ${0.04 * glowStrength * glowPulse})`);
        g.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.save();
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(hx, hy, 105, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      };
      drawSoftHalo(x31, y31, "59, 130, 246");
      drawSoftHalo(x26, y26, "249, 115, 22");
    }

    // Üste tam olarak kaydıktan sonra aradaki boşluk Sekar gri noktalarıyla daktilo gibi doldurulur
    const dotsStartP = segWisdom.startProgress + wisdomSpan * rWisTopSlideEnd;
    const dotsDurP = Math.max(0.012, wisdomSpan * 0.085);
    const dotsT =
      p >= dotsStartP ? clamp01((p - dotsStartP) / dotsDurP) : 0;

    if (dotsT > 0.01) {
      drawSekar3126WithDots(
        ctx,
        x31,
        x26,
        y31,
        badgeSize,
        badgeAlpha,
        dotsT,
        "#9CA3AF"
      );
    } else {
      ctx.save();
      if (glowStrength > 0.05) {
        ctx.shadowColor = "rgba(59, 130, 246, 0.22)";
        ctx.shadowBlur = 10 * glowStrength;
      }
      drawSekarPairBadge(ctx, "31", x31, y31, badgeSize, "31", badgeAlpha);
      ctx.restore();

      ctx.save();
      if (glowStrength > 0.05) {
        ctx.shadowColor = "rgba(249, 115, 22, 0.22)";
        ctx.shadowBlur = 10 * glowStrength;
      }
      drawSekarPairBadge(ctx, "26", x26, y26, badgeSize, "26", badgeAlpha);
      ctx.restore();
    }

    // Üstte 31......26 ve "Allah bu örnekle..." altına boydan boya gri ayırıcı çizgi
    const dividerT = easeOutCubic(clamp01((topSlideT - 0.55) / 0.45));
    if (dividerT > 0.01) {
      const divY = TOP_WAIT_DIVIDER_Y;
      const halfDivW = (width / 2) * dividerT;
      ctx.save();
      ctx.globalAlpha = dividerT * 0.96 * 0.65;
      ctx.strokeStyle = "#64748B";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - halfDivW, divY);
      ctx.lineTo(cx + halfDivW, divY);
      ctx.stroke();
      ctx.restore();
    }
  }

  const sekarStripY = 1045;

  // 4B. "Kur'an'ı 6236 ayet olarak kilitleyen" sırasında 6236 sayısı gelip gider
  if (p >= segWisdom.startProgress && p < segExplain.startProgress) {
    if (wLocal >= rWis6236Start && wLocal <= rWis6236End) {
      const fade6236In = easeOutCubic(clamp01((wLocal - rWis6236Start) / 0.045));
      const fade6236Out = 1 - easeInOutCubic(clamp01((wLocal - (rWis6236End - 0.045)) / 0.045));
      const alpha6236 = fade6236In * fade6236Out;
      if (alpha6236 > 0.01) {
        const scale6236 = lerp(0.92, 1.0, fade6236In);
        const card6236Y = 720;
        ctx.save();
        ctx.translate(cx, card6236Y);
        ctx.scale(scale6236, scale6236);
        ctx.globalAlpha = alpha6236;

        const halo6236 = ctx.createRadialGradient(0, 0, 16, 0, 0, 220);
        halo6236.addColorStop(0, "rgba(45, 212, 191, 0.24)");
        halo6236.addColorStop(1, "rgba(45, 212, 191, 0)");
        ctx.fillStyle = halo6236;
        ctx.beginPath();
        ctx.arc(0, 0, 220, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "rgba(18, 22, 34, 0.94)";
        ctx.strokeStyle = "rgba(45, 212, 191, 0.65)";
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.roundRect(-195, -68, 390, 136, 20);
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = SEKAR_COLORS.turquoise;
        ctx.font = '700 84px "IBM Plex Mono", monospace';
        ctx.fillText("6236", 0, 4);
        ctx.restore();
      }
    }
  }

  // 4C. "Bu sayının asıl ismi Sekar..." (S01·B07) -> "SEKAR & 19" çerçeveli kutusu
  //     ve Müddessir 27 & 30 ayetlerinin tek ayet kartında eş zamanlı gösterimi
  const segName19Meta = segmentTimings?.find(
    (s) => s.visualPhase === "s1-name-19"
  );
  const name19Words = segName19Meta?.wordTimings;
  const findName19WordIdx = (needles: string[], startFromIdx = 0): number => {
    if (!name19Words || name19Words.length === 0) return -1;
    for (let i = Math.max(0, startFromIdx); i < name19Words.length; i++) {
      const clean = name19Words[i].word
        .toLocaleLowerCase("tr-TR")
        .replace(/[.,!?;:"'()“”│…]/g, "");
      if (needles.some((n) => clean === n || clean.includes(n))) {
        return i;
      }
    }
    return -1;
  };
  const getName19RatioAt = (
    idx: number,
    fallbackRatio: number,
    useEnd = false
  ): number => {
    if (!name19Words || idx < 0 || idx >= name19Words.length) {
      return fallbackRatio;
    }
    return useEnd ? name19Words[idx].endRatio : name19Words[idx].startRatio;
  };

  const idxName19Sekar1 = findName19WordIdx(["sekar"], 0);
  const idxName19Dokuz1Raw = findName19WordIdx(["dokuz", "19"], 0);
  const idxName19Dokuz1S =
    idxName19Dokuz1Raw > 0 &&
    name19Words &&
    name19Words[idxName19Dokuz1Raw - 1].word
      .toLocaleLowerCase("tr-TR")
      .replace(/[.,!?;:"'()“”│…]/g, "") === "on"
      ? idxName19Dokuz1Raw - 1
      : idxName19Dokuz1Raw;
  const idxName19Dokuz2Raw = findName19WordIdx(
    ["dokuz", "19"],
    Math.max(0, idxName19Dokuz1Raw + 1)
  );
  const idxName19Dokuz2S =
    idxName19Dokuz2Raw > 0 &&
    name19Words &&
    name19Words[idxName19Dokuz2Raw - 1].word
      .toLocaleLowerCase("tr-TR")
      .replace(/[.,!?;:"'()“”│…]/g, "") === "on"
      ? idxName19Dokuz2Raw - 1
      : idxName19Dokuz2Raw;
  const idxV27Start = findName19WordIdx(["sekarın", "sekarin"], 6);
  const idxV27BodyEnd =
    idxV27Start >= 0 ? findName19WordIdx(["misin"], idxV27Start) : -1;
  const idxV27MudAnchor = idxV27BodyEnd >= 0 ? idxV27BodyEnd : idxV27Start;
  const idxEarlyMud27 =
    idxV27MudAnchor >= 0
      ? findName19WordIdx(["müddessir", "muddessir"], idxV27MudAnchor)
      : -1;
  const idxUzerindeAfter27 = findName19WordIdx(
    ["üzerinde", "uzerinde"],
    Math.max(0, idxV27BodyEnd >= 0 ? idxV27BodyEnd + 1 : 0, idxV27Start)
  );
  const isLegacyMud27Before30 =
    idxEarlyMud27 >= 0 &&
    (idxUzerindeAfter27 < 0 || idxEarlyMud27 < idxUzerindeAfter27);

  let idxV27Mud = -1;
  let idxV27End = -1;
  let idxV30Start = -1;
  let idxV30_19 = -1;
  let idxV30BodyEnd = -1;
  let idxV30Mud = -1;
  let idxV30End = -1;

  if (isLegacyMud27Before30) {
    idxV27Mud = idxEarlyMud27;
    idxV27End = findName19WordIdx(["yedi", "27"], idxV27Mud);
    idxV30Start = findName19WordIdx(
      ["üzerinde", "uzerinde"],
      Math.max(0, idxV27End, idxV27Start)
    );
    idxV30_19 =
      idxV30Start >= 0
        ? findName19WordIdx(["ondokuz", "dokuz", "19"], idxV30Start)
        : -1;
    idxV30BodyEnd =
      idxV30Start >= 0
        ? findName19WordIdx(["vardır", "vardir"], idxV30Start)
        : -1;
    const idxV30MudAnchor = idxV30BodyEnd >= 0 ? idxV30BodyEnd : idxV30Start;
    idxV30Mud =
      idxV30MudAnchor >= 0
        ? findName19WordIdx(["müddessir", "muddessir"], idxV30MudAnchor)
        : -1;
    const idxV30EndAnchor = idxV30Mud >= 0 ? idxV30Mud : idxV30Start;
    idxV30End =
      idxV30EndAnchor >= 0
        ? findName19WordIdx(["otuz", "30"], idxV30EndAnchor)
        : -1;
  } else {
    idxV30Start = idxUzerindeAfter27;
    idxV30_19 =
      idxV30Start >= 0
        ? findName19WordIdx(["ondokuz", "dokuz", "19"], idxV30Start)
        : -1;
    idxV30BodyEnd =
      idxV30Start >= 0
        ? findName19WordIdx(["vardır", "vardir"], idxV30Start)
        : -1;
    const idxSharedMudAnchor =
      idxV30BodyEnd >= 0 ? idxV30BodyEnd + 1 : Math.max(0, idxV30Start, idxV27BodyEnd);
    const idxSharedMud = findName19WordIdx(
      ["müddessir", "muddessir"],
      idxSharedMudAnchor
    );
    idxV27Mud = idxSharedMud;
    idxV30Mud = idxSharedMud;
    const idx27Anchor = idxSharedMud >= 0 ? idxSharedMud : idxSharedMudAnchor;
    idxV27End = findName19WordIdx(["yedi", "27"], idx27Anchor);
    const idx30Anchor = Math.max(idx27Anchor, idxV27End >= 0 ? idxV27End + 1 : idx27Anchor);
    idxV30End = findName19WordIdx(["otuz", "30"], idx30Anchor);
  }

  const segTransFinalMeta = segmentTimings?.find(
    (s) => s.visualPhase === "s1-trans-final"
  );
  const finalWords = segTransFinalMeta?.wordTimings;
  const idxFinalSekar = findWordIdx(finalWords, ["sekarın", "sekarin", "sekar"], 0);
  const rFinSekarS = Math.max(0, getWordRatio(finalWords, idxFinalSekar, 0.575) - 0.015);
  const rFinSekarE = Math.max(
    rFinSekarS + 0.06,
    getWordRatio(finalWords, idxFinalSekar, 0.705, true) + 0.02
  );

  const sekar19StartP = segName19.startProgress;
  if (p >= sekar19StartP) {
    const nSpan = Math.max(
      0.01,
      segName19.endProgress - segName19.startProgress
    );
    const sekar19Alpha = easeOutCubic(
      clamp01((p - sekar19StartP) / Math.max(0.008, nSpan * 0.08))
    );

    if (sekar19Alpha > 0.01) {
      const sekar19Text = "SEKAR & 19";
      const typeSpanP = Math.max(0.012, nSpan * 0.11);
      const typeT = clamp01((p - sekar19StartP) / typeSpanP);
      const visCount = Math.max(1, Math.ceil(sekar19Text.length * typeT));
      const showCursor = typeT > 0.01 && typeT < 0.99;

      const inName19 =
        p >= segName19.startProgress && p <= segName19.endProgress;
      const nLocal = inName19
        ? clamp01((p - segName19.startProgress) / nSpan)
        : 0;

      const finalSpanForSekar = Math.max(
        0.01,
        segTransFinal.endProgress - segTransFinal.startProgress
      );
      const inFinalForSekar =
        p >= segTransFinal.startProgress && p <= segTransFinal.endProgress;
      const finalLocalForSekar = inFinalForSekar
        ? clamp01((p - segTransFinal.startProgress) / finalSpanForSekar)
        : 0;

      const rSekar1S = Math.max(0, getName19RatioAt(idxName19Sekar1, 0.12) - 0.01);
      const rSekar1E = Math.max(
        rSekar1S + 0.055,
        getName19RatioAt(idxName19Sekar1, 0.21, true) + 0.015
      );
      const rSekar2S = getName19RatioAt(idxV27Start, 0.566);
      const rSekar2E = Math.max(
        rSekar2S + 0.04,
        getName19RatioAt(idxV27Start, 0.615, true)
      );

      const rDokuz1S = Math.max(0, getName19RatioAt(idxName19Dokuz1S, 0.18) - 0.02);
      const rDokuz1E = Math.max(
        rDokuz1S + 0.055,
        getName19RatioAt(idxName19Dokuz1Raw, 0.24, true) + 0.02
      );
      const rDokuz2S = Math.max(
        rDokuz1E + 0.01,
        getName19RatioAt(idxName19Dokuz2S, 0.36) - 0.02
      );
      const rDokuz2E = Math.max(
        rDokuz2S + 0.055,
        getName19RatioAt(idxName19Dokuz2Raw, 0.43, true) + 0.02
      );
      const rDokuz3S = getName19RatioAt(
        idxV30_19,
        isLegacyMud27Before30 ? 0.855 : 0.735
      );
      const rDokuz3E = Math.max(
        rDokuz3S + 0.05,
        getName19RatioAt(idxV30_19, isLegacyMud27Before30 ? 0.905 : 0.785, true)
      );

      const pulseSekarName = inName19
        ? Math.max(
            pulseWindow(nLocal, rSekar1S, rSekar1E),
            pulseWindow(nLocal, rSekar2S, rSekar2E)
          )
        : 0;
      const pulseSekarFinal = inFinalForSekar
        ? pulseWindow(finalLocalForSekar, rFinSekarS, rFinSekarE)
        : 0;
      const pulseSekar = Math.max(pulseSekarName, pulseSekarFinal);
      const pulse19 = inName19
        ? Math.max(
            pulseWindow(nLocal, rDokuz1S, rDokuz1E),
            pulseWindow(nLocal, rDokuz2S, rDokuz2E),
            pulseWindow(nLocal, rDokuz3S, rDokuz3E)
          )
        : 0;

      const sCardW = 460;
      const sCardH = 104;
      const sCardX = cx - sCardW / 2;
      const sCardY = 1205; // Merkez y = 1257

      ctx.save();
      ctx.globalAlpha = sekar19Alpha;

      // Çerçeve sabit kalır; efekt yalnızca "SEKAR" ve "19" ifadelerinin kendisinde uygulanır
      ctx.fillStyle = "rgba(18, 22, 34, 0.94)";
      ctx.strokeStyle = "rgba(251, 191, 36, 0.65)";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.roundRect(sCardX, sCardY, sCardW, sCardH, 16);
      ctx.fill();
      ctx.stroke();

      ctx.font = '700 50px "IBM Plex Mono", monospace';
      ctx.textBaseline = "middle";
      const fullW = ctx.measureText(sekar19Text).width;
      const startTextX = cx - fullW / 2;
      const textY = sCardY + sCardH / 2 + 2;

      if (visCount < sekar19Text.length) {
        let charX = startTextX;
        ctx.textAlign = "left";
        for (let i = 0; i < visCount; i++) {
          const ch = sekar19Text[i];
          const chW = ctx.measureText(ch).width;
          ctx.fillStyle =
            i >= 5 && i <= 7 ? "#94A3B8" : SEKAR_COLORS.goldNeonLight;
          ctx.fillText(ch, charX, textY);
          charX += chW;
        }
        if (showCursor) {
          ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
          ctx.fillText("│", charX + 2, textY);
        }
      } else {
        const wSekar = ctx.measureText("SEKAR").width;
        const wAmp = ctx.measureText(" & ").width;
        const w19 = ctx.measureText("19").width;
        const centerSekarX = startTextX + wSekar / 2;
        const centerAmpX = startTextX + wSekar + wAmp / 2;
        const center19X = startTextX + wSekar + wAmp + w19 / 2;

        // Yalnızca "SEKAR" ifadesi büyütülüp küçültülür ve parlatılır
        ctx.save();
        ctx.translate(centerSekarX, textY);
        const sScale = 1 + 0.18 * pulseSekar;
        ctx.scale(sScale, sScale);
        if (pulseSekar > 0.01) {
          ctx.shadowColor = `rgba(251, 191, 36, ${0.95 * pulseSekar})`;
          ctx.shadowBlur = 26 * pulseSekar;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulseSekar > 0.01
            ? lerpColorHex(
                SEKAR_COLORS.goldNeonLight,
                "#FFFFFF",
                pulseSekar * 0.88
              )
            : SEKAR_COLORS.goldNeonLight;
        ctx.fillText("SEKAR", 0, 0);
        ctx.restore();

        // " & " sabit
        ctx.textAlign = "center";
        ctx.fillStyle = "#94A3B8";
        ctx.fillText(" & ", centerAmpX, textY);

        // Yalnızca "19" sayısı büyütülüp küçültülür ve parlatılır
        ctx.save();
        ctx.translate(center19X, textY);
        const nScale = 1 + 0.2 * pulse19;
        ctx.scale(nScale, nScale);
        if (pulse19 > 0.01) {
          ctx.shadowColor = `rgba(251, 191, 36, ${0.95 * pulse19})`;
          ctx.shadowBlur = 26 * pulse19;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulse19 > 0.01
            ? lerpColorHex(
                SEKAR_COLORS.goldNeonLight,
                "#FFFFFF",
                pulse19 * 0.9
              )
            : SEKAR_COLORS.goldNeonLight;
        ctx.fillText("19", 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // 4D. S01·B07 (s1-name-19): Müddessir 27 & Müddessir 30 seslendirmesiyle eş zamanlı
    //     tek ayet kartında alt alta gösterim (arada 28. ayeti temsilen 1 nokta) -> 1,5 sn sonra solarak kaybolur
    const safeDurForMud = Math.max(15, sceneDurationSec);
    const rV27Start = getName19RatioAt(idxV27Start, 0.54);
    const rV27BodyEnd = Math.max(
      rV27Start + 0.05,
      getName19RatioAt(idxV27BodyEnd, isLegacyMud27Before30 ? 0.675 : 0.67, true)
    );
    let rV27Mud: number;
    let rV27End: number;
    let rV30Start: number;
    let rV30_19S: number;
    let rV30_19E: number;
    let rV30BodyEnd: number;
    let rV30Mud: number;
    let rV30End: number;

    if (isLegacyMud27Before30) {
      rV27Mud = Math.max(
        rV27BodyEnd,
        getName19RatioAt(idxV27Mud, 0.706)
      );
      rV27End = Math.max(
        rV27Mud + 0.03,
        getName19RatioAt(idxV27End, 0.785, true)
      );
      rV30Start = Math.max(
        rV27End + 0.015,
        getName19RatioAt(idxV30Start, 0.82)
      );
      rV30_19S = Math.max(
        rV30Start + 0.015,
        getName19RatioAt(idxV30_19, 0.858)
      );
      rV30_19E = Math.max(
        rV30_19S + 0.02,
        getName19RatioAt(idxV30_19, 0.885, true)
      );
      rV30BodyEnd = Math.max(
        rV30_19E,
        getName19RatioAt(idxV30BodyEnd, 0.919, true)
      );
      rV30Mud = Math.max(
        rV30BodyEnd,
        getName19RatioAt(idxV30Mud, 0.931)
      );
      rV30End = Math.max(
        rV30Mud + 0.025,
        getName19RatioAt(idxV30End, 0.989, true)
      );
    } else {
      rV30Start = Math.max(
        rV27BodyEnd + 0.015,
        getName19RatioAt(idxV30Start, 0.695)
      );
      rV30_19S = Math.max(
        rV30Start + 0.015,
        getName19RatioAt(idxV30_19, 0.735)
      );
      rV30_19E = Math.max(
        rV30_19S + 0.02,
        getName19RatioAt(idxV30_19, 0.785, true)
      );
      rV30BodyEnd = Math.max(
        rV30_19E,
        getName19RatioAt(idxV30BodyEnd, 0.825, true)
      );
      rV27Mud = Math.max(
        rV30BodyEnd + 0.008,
        getName19RatioAt(idxV27Mud, 0.845)
      );
      rV27End = Math.max(
        rV27Mud + 0.03,
        getName19RatioAt(idxV27End, 0.915, true)
      );
      rV30Mud = rV27End;
      rV30End = Math.max(
        rV30Mud + 0.02,
        getName19RatioAt(idxV30End, 0.985, true)
      );
    }

    const mudCardStartP = segName19.startProgress + nSpan * rV27Start;
    const mudHoldSec = 1.5;
    const mudFadeOutSec = 0.65;
    const mudFadeStartP = segName19.endProgress + mudHoldSec / safeDurForMud;
    const mudCardEndP = mudFadeStartP + mudFadeOutSec / safeDurForMud;

    if (p >= mudCardStartP && p <= mudCardEndP) {
      const mudElapsedSec = Math.max(0, (p - mudCardStartP) * safeDurForMud);
      const mudCardIn = easeOutCubic(clamp01(mudElapsedSec / 0.28));
      const mudCardOut =
        p <= mudFadeStartP
          ? 1
          : 1 -
            easeInOutCubic(
              clamp01(
                (p - mudFadeStartP) / Math.max(0.001, mudCardEndP - mudFadeStartP)
              )
            );
      const mudCardAlpha = mudCardIn * mudCardOut;

      if (mudCardAlpha > 0.01) {
        const nRel = (p - segName19.startProgress) / nSpan;
        const cardW = 920;
        const cardH = 304;
        const cardX = cx - cardW / 2;
        const cardY = 1365;
        const textStartX = cardX + 44;
        const cardMaxW = cardW - 88;

        ctx.save();
        ctx.globalAlpha = mudCardAlpha;

        ctx.fillStyle = "rgba(10, 14, 22, 0.89)";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, 20);
        ctx.fill();
        ctx.stroke();

        const num27 = "27 - ";
        const body27 = "Sekarın ne olduğunu bilir misin?";
        const num30 = "30 - ";
        const body30 = "Üzerinde 19 vardır.";

        let mudFontPx = 38;
        while (mudFontPx > 28) {
          ctx.font = `700 ${mudFontPx + 4}px "IBM Plex Mono", monospace`;
          const wNum = ctx.measureText(num27).width;
          ctx.font = `600 ${mudFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
          const w27 = wNum + ctx.measureText(`${body27}│`).width;
          const w30 = wNum + ctx.measureText(`${body30}│`).width;
          if (w27 <= cardMaxW && w30 <= cardMaxW) break;
          mudFontPx -= 1;
        }

        const drawMudVerseLine = (
          numPrefix: string,
          bodyText: string,
          yPos: number,
          typeT: number,
          numPulse: number,
          highlightWord?: string,
          highlightGlow = 0
        ) => {
          if (typeT <= 0.01) return;
          const fullStr = `${numPrefix}${bodyText}`;
          const visChars = Math.max(1, Math.ceil(fullStr.length * typeT));
          const showLineCursor = typeT < 0.99;

          const visPrefix = fullStr.slice(
            0,
            Math.min(visChars, numPrefix.length)
          );
          const visBody =
            visChars > numPrefix.length
              ? fullStr.slice(numPrefix.length, visChars)
              : "";

          ctx.save();
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.font = `700 ${mudFontPx + 4}px "IBM Plex Mono", monospace`;
          ctx.fillStyle =
            numPulse > 0.05
              ? lerpColorHex("#CBD5E1", "#F8FAFC", 0.45 * numPulse)
              : "#CBD5E1";
          const prefixDraw =
            visPrefix +
            (showLineCursor && visChars <= numPrefix.length ? "│" : "");
          ctx.fillText(prefixDraw, textStartX, yPos);
          const prefixW = ctx.measureText(numPrefix).width;
          ctx.restore();

          if (visChars > numPrefix.length) {
            ctx.save();
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.font = `600 ${mudFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;

            const hlIdx = highlightWord ? visBody.indexOf(highlightWord) : -1;
            if (hlIdx >= 0 && highlightWord) {
              const before = visBody.slice(0, hlIdx);
              const target = visBody.slice(hlIdx, hlIdx + highlightWord.length);
              const after =
                visBody.slice(hlIdx + highlightWord.length) +
                (showLineCursor ? "│" : "");
              let curX = textStartX + prefixW;

              if (before) {
                ctx.fillStyle = "#CBD5E1";
                ctx.fillText(before, curX, yPos);
                curX += ctx.measureText(before).width;
              }
              ctx.save();
              ctx.font =
                highlightWord === "19"
                  ? `700 ${mudFontPx + 2}px "IBM Plex Mono", monospace`
                  : `700 ${mudFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
              const targetW = ctx.measureText(target).width;
              const hlScale = 1 + (highlightWord === "19" ? 0.24 : 0.14) * highlightGlow;
              ctx.translate(curX + targetW / 2, yPos);
              if (hlScale !== 1) ctx.scale(hlScale, hlScale);
              ctx.textAlign = "center";
              ctx.shadowColor = `rgba(249, 115, 22, ${(0.28 + 0.68 * highlightGlow).toFixed(2)})`;
              ctx.shadowBlur = 8 + 14 * highlightGlow;
              ctx.fillStyle =
                highlightGlow > 0.02
                  ? lerpColorHex("#F97316", "#FDBA74", 0.45 * highlightGlow)
                  : "#F97316";
              ctx.fillText(target, 0, 0);
              ctx.restore();
              curX += targetW;
              if (after) {
                ctx.fillStyle = "#CBD5E1";
                ctx.fillText(after, curX, yPos);
              }
            } else {
              ctx.fillStyle = "#CBD5E1";
              ctx.fillText(
                visBody + (showLineCursor ? "│" : ""),
                textStartX + prefixW,
                yPos
              );
            }
            ctx.restore();
          }
        };

        const type27T = clamp01(
          (nRel - rV27Start) / Math.max(0.03, rV27BodyEnd - rV27Start)
        );
        const pulse27Num = pulseWindow(nRel, rV27Mud, rV27End);
        const type30T = clamp01(
          (nRel - rV30Start) / Math.max(0.03, rV30BodyEnd - rV30Start)
        );
        const pulse30Num = pulseWindow(nRel, rV30Mud, rV30End);
        const onDokuzGlow = pulseWindow(nRel, rV30_19S, rV30_19E + 0.04);

        const y27 = cardY + 56;
        const yDot28 = cardY + 104;
        const y30 = cardY + 152;
        const dividerY = cardY + 202;
        const titleY = cardY + 250;

        drawMudVerseLine(num27, body27, y27, type27T, pulse27Num, "Sekarın", pulse27Num * 0.6);

        // İki ayet arasında 28'inci ayeti temsilen 1 adet nokta
        const dotStartR = Math.min(rV30Start - 0.008, (rV27BodyEnd + rV30Start) * 0.5);
        const dotAlpha = easeOutCubic(
          clamp01((nRel - dotStartR) / Math.max(0.015, rV30Start - dotStartR))
        );
        if (dotAlpha > 0.01) {
          ctx.save();
          ctx.globalAlpha = mudCardAlpha * dotAlpha * 0.92;
          ctx.fillStyle = "#94A3B8";
          ctx.beginPath();
          ctx.arc(textStartX + 18, yDot28, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        drawMudVerseLine(
          num30,
          body30,
          y30,
          type30T,
          pulse30Num,
          "19",
          onDokuzGlow
        );

        // Ayırıcı çizgi ve altta Sure Başlığı ("Müddessir Suresi 27 · 30")
        ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cardX + 36, dividerY);
        ctx.lineTo(cardX + cardW - 36, dividerY);
        ctx.stroke();

        const title27Reveal = easeOutCubic(
          clamp01((nRel - rV27Mud) / Math.max(0.025, rV27End - rV27Mud))
        );
        const title30Reveal = easeOutCubic(
          clamp01((nRel - rV30Mud) / Math.max(0.025, rV30End - rV30Mud))
        );

        if (title27Reveal > 0.01) {
          ctx.save();
          ctx.font = '700 36px "IBM Plex Mono", monospace';
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";

          const prefixStr = "Müddessir Suresi ";
          const s27 = "27";
          const sSep = " · ";
          const s30 = "30";

          const wPref = ctx.measureText(prefixStr).width;
          const w27 = ctx.measureText(s27).width;
          const wSep = ctx.measureText(sSep).width;
          const w30 = ctx.measureText(s30).width;
          const totalTitleW = wPref + w27 + wSep + w30;
          let tx = cx - totalTitleW / 2;

          ctx.globalAlpha = mudCardAlpha * title27Reveal;
          ctx.fillStyle = "#E2E8F0";
          ctx.fillText(prefixStr, tx, titleY);
          tx += wPref;

          ctx.save();
          ctx.translate(tx + w27 / 2, titleY);
          const s27Scale = 1 + 0.14 * pulse27Num;
          ctx.scale(s27Scale, s27Scale);
          ctx.textAlign = "center";
          ctx.fillStyle =
            pulse27Num > 0.02
              ? lerpColorHex("#CBD5E1", "#F8FAFC", 0.55 * pulse27Num)
              : "#CBD5E1";
          ctx.fillText(s27, 0, 0);
          ctx.restore();
          tx += w27;

          if (title30Reveal > 0.01) {
            ctx.globalAlpha = mudCardAlpha * title30Reveal;
            ctx.fillStyle = "#94A3B8";
            ctx.fillText(sSep, tx, titleY);
            tx += wSep;

            ctx.save();
            ctx.translate(tx + w30 / 2, titleY);
            const s30Scale = 1 + 0.14 * pulse30Num;
            ctx.scale(s30Scale, s30Scale);
            ctx.textAlign = "center";
            ctx.fillStyle =
              pulse30Num > 0.02
                ? lerpColorHex("#CBD5E1", "#F8FAFC", 0.55 * pulse30Num)
                : "#CBD5E1";
            ctx.fillText(s30, 0, 0);
            ctx.restore();
          }

          ctx.restore();
        }

        ctx.restore();
      }
    }
  }

  // 5. SEKAR SAYISI: s1-wisdom sonunda ("on sekiz basamaklı şu sayının ilk ve son basamaklarıdır") 18 basamak gelir ve SAHNEDE KALIR.
  //    "döngüsel olarak ortaya çıkar" ifadesiyle birlikte 18+ basamakların (19..39 -> 23) animasyonu başlar.
  let visibleDigitsFloat = 0;
  let ellipsisT = 0;
  let copyFlyT = 0;
  let copyFlyAlpha = 0;
  const firstReadProgress = -1;
  let sekarSweepProgress = -1;

  const sekarArrivalStartP = segWisdom.startProgress + wisdomSpan * rWisSekarArr;
  const sekarArrivalEndP =
    segWisdom.startProgress +
    wisdomSpan * Math.max(rWisSekarArr + 0.065, 0.975);
  const sekarArrivalSpan = Math.max(
    0.015,
    sekarArrivalEndP - sekarArrivalStartP
  );

  const expSpan = Math.max(
    0.01,
    segExplain.endProgress - segExplain.startProgress
  );
  const expLocal =
    p >= segExplain.startProgress
      ? clamp01((p - segExplain.startProgress) / expSpan)
      : 0;

  // s1-explain-360-114 içindeki kelime zamanlamalarından (değiştirilen ses kaydına göre) hassas tetik oranları
  const segExplainMeta = segmentTimings?.find(
    (s) => s.visualPhase === "s1-explain-360-114"
  );
  const expWords = segExplainMeta?.wordTimings;
  const findExpWordIdx = (needles: string[], startFromIdx = 0): number => {
    if (!expWords || expWords.length === 0) return -1;
    for (let i = Math.max(0, startFromIdx); i < expWords.length; i++) {
      const clean = expWords[i].word
        .toLocaleLowerCase("tr-TR")
        .replace(/[.,!?;:"'()“”│…]/g, "");
      if (needles.some((n) => clean === n || clean.includes(n))) {
        return i;
      }
    }
    return -1;
  };
  const getExpWordRatioAt = (
    idx: number,
    fallbackRatio: number,
    useEnd = false
  ): number => {
    if (!expWords || idx < 0 || idx >= expWords.length) return fallbackRatio;
    return useEnd ? expWords[idx].endRatio : expWords[idx].startRatio;
  };

  // Çember (360) -> Çap (114 sure) -> 360/114 Kartı -> Sekar 18 / 19 -> 24/19 Başlangıcı
  const idx360 = findExpWordIdx(["altmış", "360"]);
  const idx114 = findExpWordIdx(["dörde", "114"], Math.max(0, idx360));
  const idxCardBolum = findExpWordIdx(["bölümünün", "sonucudur"], Math.max(0, idx114));
  const afterCardSearchFrom = Math.max(0, idxCardBolum, idx114 >= 0 ? idx114 + 1 : 0);
  const seq18 = findWordSequenceIdxInTimings(
    expWords,
    [["on", "sekiz"], "onsekiz", "18", "sekiz"],
    afterCardSearchFrom
  );
  const idxSekiz = seq18.startIdx;
  const idxSekizEnd = seq18.endIdx >= 0 ? seq18.endIdx : idxSekiz;
  const idx18Basamak = findWordIdxInTimings(
    expWords,
    ["basamaklıdır", "basamaklı", "basamak"],
    Math.max(afterCardSearchFrom, idxSekizEnd + 1)
  );
  const seq19 = findWordSequenceIdxInTimings(
    expWords,
    [
      ["on", "dokuzuncu"],
      ["on", "dokuz"],
      "ondokuzuncu",
      "ondokuz",
      "dokuzuncu",
      "dokuz",
      "19",
    ],
    Math.max(afterCardSearchFrom, idxSekizEnd >= 0 ? idxSekizEnd + 1 : afterCardSearchFrom)
  );
  const idxDokuzuncu = seq19.startIdx;
  const idxDokuzEnd = seq19.endIdx >= 0 ? seq19.endIdx : idxDokuzuncu;
  const idx19Basamak = findWordIdxInTimings(
    expWords,
    ["basamakta", "basamak", "tekrarlar"],
    Math.max(afterCardSearchFrom, idxDokuzEnd + 1)
  );
  const idxKati = findExpWordIdx(["katı"], Math.max(0, idxDokuzEnd));

  const hasSplitDiv24 = Boolean(segDiv24);
  const r360End = clamp01(
    Math.max(
      hasSplitDiv24 ? 0.14 : 0.08,
      getExpWordRatioAt(idx360, hasSplitDiv24 ? 0.32 : 0.15, true)
    )
  );
  const r114Target = Math.max(
    r360End + (hasSplitDiv24 ? 0.03 : 0.02),
    getExpWordRatioAt(idx114, hasSplitDiv24 ? 0.48 : 0.21)
  );
  const rCardStart = Math.max(
    r114Target + (hasSplitDiv24 ? 0.03 : 0.022),
    getExpWordRatioAt(idxCardBolum, hasSplitDiv24 ? 0.54 : 0.23)
  );
  const rSekizStart = Math.max(
    rCardStart + (hasSplitDiv24 ? 0.04 : 0.035),
    getExpWordRatioAt(idxSekiz, hasSplitDiv24 ? 0.62 : 0.295)
  );
  const rSekizWordEnd = Math.max(
    rSekizStart + 0.024,
    getExpWordRatioAt(idxSekizEnd, rSekizStart + 0.045, true)
  );
  const r18BasamakEnd =
    idx18Basamak >= 0 && idx18Basamak <= idxSekizEnd + 2
      ? Math.max(rSekizWordEnd, getExpWordRatioAt(idx18Basamak, rSekizWordEnd + 0.025, true))
      : rSekizWordEnd + 0.028;
  const rCyclicStart = Math.max(
    rSekizStart + (hasSplitDiv24 ? 0.055 : 0.035),
    getExpWordRatioAt(idxDokuzuncu, hasSplitDiv24 ? 0.76 : 0.35)
  );
  const r19WordEnd = Math.max(
    rCyclicStart + 0.024,
    getExpWordRatioAt(idxDokuzEnd, rCyclicStart + 0.045, true)
  );
  const r19BasamakEnd =
    idx19Basamak >= 0 && idx19Basamak <= idxDokuzEnd + 3
      ? Math.max(r19WordEnd, getExpWordRatioAt(idx19Basamak, Math.min(0.98, r19WordEnd + 0.035), true))
      : Math.min(0.98, r19WordEnd + 0.04);

  let div24StartIdx = idxKati;
  if (idxKati >= 0 && expWords) {
    for (let k = idxKati - 1; k >= Math.max(0, idxKati - 3); k--) {
      const clean = expWords[k].word
        .toLocaleLowerCase("tr-TR")
        .replace(/[.,!?;:"'()“”│…]/g, "");
      if (
        clean === "on" ||
        clean.includes("ondokuz") ||
        clean.includes("dokuz") ||
        clean.includes("19")
      ) {
        div24StartIdx = k;
      }
    }
  }
  const div24StartRatio = Math.max(
    rCyclicStart + 0.04,
    getExpWordRatioAt(div24StartIdx, 0.448)
  );
  const safeSceneDurForClear = Math.max(15, sceneDurationSec);
  const div24StartP = segDiv24
    ? segDiv24.startProgress
    : segExplain.startProgress + expSpan * div24StartRatio;
  const div24ClearSec = 0.42;
  const div24EndP = segDiv129
    ? Math.min(
        segName19.startProgress,
        segDiv129.startProgress + div24ClearSec / safeSceneDurForClear
      )
    : segName19.startProgress;

  // "On sekiz basamaklıdır" sonrası 1 sn bekleme ardından "ve her on dokuzuncu basamakta bir döngüsel olarak kendini tekrarlar."
  // seslendirmesi başlarken sayı şeridine odaklanılır, 18->39 kaydırma başlar ve 19. basamak göründükten sonra
  // sahne ortasındaki 19 belirip 19. ve bir sonraki 19. basamak (37) üzerine uçuşarak kaybolur.
  const cyclicSpeakStartP = segExplain.startProgress + expSpan * rCyclicStart;
  const cyclicScrollStartP = segDiv24
    ? Math.min(div24StartP - 0.015, cyclicSpeakStartP)
    : cyclicSpeakStartP;
  const desiredCyclicDurP = Math.max(
    segExplain.endProgress - cyclicScrollStartP + 0.65 / safeSceneDurForClear,
    4.2 / safeSceneDurForClear
  );
  const cyclicScrollEndP = Math.max(
    cyclicScrollStartP + 0.015,
    Math.min(div24StartP - 0.006, cyclicScrollStartP + desiredCyclicDurP)
  );

  // "ve her on dokuzuncu basamakta..." sırasında sayı şeridine odaklanma faktörü
  const stripFocusIn =
    p >= cyclicScrollStartP && p < div24StartP
      ? easeInOutCubic(
          clamp01(
            (p - cyclicScrollStartP) / Math.max(0.004, 0.36 / safeSceneDurForClear)
          )
        )
      : 0;
  const stripFocusOutStartP = Math.max(
    cyclicScrollEndP,
    div24StartP - 0.44 / safeSceneDurForClear
  );
  const stripFocusOut =
    p >= stripFocusOutStartP && p < div24StartP
      ? easeInOutCubic(
          clamp01(
            (p - stripFocusOutStartP) /
              Math.max(0.004, div24StartP - stripFocusOutStartP)
          )
        )
      : p >= div24StartP
        ? 1
        : 0;
  const stripFocusT = stripFocusIn * (1 - stripFocusOut);

  // Sahne ortasında sırayla beliren 18 ve 19 sayılarının Sekar basamaklarına kayma pencereleri
  const fly18StartP = segExplain.startProgress + expSpan * rSekizStart;
  const fly18EndP = Math.min(
    cyclicScrollStartP - 0.004,
    Math.max(
      fly18StartP + 0.022,
      segExplain.startProgress + expSpan * (r18BasamakEnd + 0.016)
    )
  );
  const fly18Progress =
    p >= fly18StartP && p <= fly18EndP && fly18EndP > fly18StartP
      ? clamp01((p - fly18StartP) / (fly18EndP - fly18StartP))
      : -1;

  const cyclicSpan = Math.max(0.01, cyclicScrollEndP - cyclicScrollStartP);
  const cyclicU =
    p >= cyclicScrollStartP && p <= cyclicScrollEndP
      ? clamp01((p - cyclicScrollStartP) / cyclicSpan)
      : -1;

  if (p >= sekarArrivalStartP && p < segWisdom.endProgress) {
    const arrT = clamp01((p - sekarArrivalStartP) / sekarArrivalSpan);
    visibleDigitsFloat = lerp(0, 18, easeOutCubic(arrT));
  } else if (p >= segWisdom.endProgress && p < cyclicScrollStartP) {
    visibleDigitsFloat = 18;
  } else if (p >= cyclicScrollStartP && p < cyclicScrollEndP) {
    const u = clamp01((p - cyclicScrollStartP) / cyclicSpan);

    if (u < 0.46) {
      // 19..36 basamakları sola kayarak daktilo edilir (19. basamak u≈0.026'da görünür)
      visibleDigitsFloat = lerp(18, 36, u / 0.46);
    } else if (u < 0.52) {
      // 36. basamakta (...0526) kısa duraksama
      visibleDigitsFloat = 36;
    } else {
      // 37, 38, 39 (315) ve ... yazılır (37. basamak u≈0.587'de görünür)
      visibleDigitsFloat = lerp(36, 39, clamp01((u - 0.52) / 0.20));
      ellipsisT = clamp01((u - 0.66) / 0.12);
    }
  } else if (p >= cyclicScrollEndP && p < segName19.startProgress) {
    // 24 / 19 tam ekran gösterimi arka planı örttükten sonra alttaki Sekar şeridi 23 basamağa sakinçe yerleşir
    const postDivSec = Math.max(0, (p - div24StartP) * sceneDurationSec);
    if (postDivSec < 0.4) {
      visibleDigitsFloat = 39;
      ellipsisT = 1;
    } else {
      visibleDigitsFloat = 23;
      ellipsisT = 0;
    }
  } else if (p >= segName19.startProgress) {
    visibleDigitsFloat = 23;
    ellipsisT = 0;
  }

  // 19. basamak göründükten sonra (cyclicU >= 0.08) sahne ortasındaki 19 belirir;
  // görünür hale gelmiş olan 19. basamağın (pos 19) ve ardından bir sonraki 19. basamağın (pos 37) üzerine uçuşup kaybolur
  const fly19CycleU =
    cyclicU >= 0.08 && visibleDigitsFloat >= 19.2
      ? clamp01((cyclicU - 0.08) / 0.88)
      : -1;

  // "On sekiz basamaklıdır" denildiği sırada 18, "her on dokuzuncu basamakta..." denirken 19 ve 37 parlar
  let index18PulseT = 0;
  let index19PulseT = 0;
  let index37PulseT = 0;
  if (p >= segExplain.startProgress && p <= segExplain.endProgress) {
    const sweepStartR = Math.max(0.24, rSekizStart - 0.015);
    const sweepLenR = Math.max(0.04, rCyclicStart - sweepStartR + 0.01);
    if (expLocal >= sweepStartR && expLocal <= sweepStartR + sweepLenR) {
      sekarSweepProgress = clamp01((expLocal - sweepStartR) / sweepLenR);
    }
    const pulse18LenR = Math.max(0.05, r18BasamakEnd - rSekizStart + 0.02);
    if (expLocal >= rSekizStart && expLocal <= rSekizStart + pulse18LenR) {
      index18PulseT = Math.sin(clamp01((expLocal - rSekizStart) / pulse18LenR) * Math.PI);
    }
  }
  if (fly18Progress >= 0.72) {
    const impact18 = Math.sin(clamp01((fly18Progress - 0.72) / 0.28) * Math.PI);
    index18PulseT = Math.max(index18PulseT, impact18);
  }
  if (fly19CycleU >= 0.38 && fly19CycleU <= 0.64) {
    const impact19 = Math.sin(clamp01((fly19CycleU - 0.38) / 0.26) * Math.PI);
    index19PulseT = Math.max(index19PulseT, impact19);
  }
  if (fly19CycleU >= 0.76 && fly19CycleU <= 0.99) {
    const impact37 = Math.sin(clamp01((fly19CycleU - 0.76) / 0.23) * Math.PI);
    index37PulseT = Math.max(index37PulseT, impact37);
  }

  const name19SpanForComma = Math.max(
    0.01,
    segName19.endProgress - segName19.startProgress
  );
  const commaFadeStart = segName19.startProgress + name19SpanForComma * 0.55;
  const commaFadeEnd = Math.min(
    segTrans2.endProgress,
    segName19.endProgress +
      Math.max(0.015, (segTrans2.startProgress - segName19.endProgress) * 0.9)
  );
  const commaCollapseT =
    p >= commaFadeStart
      ? easeInOutCubic(
          clamp01(
            (p - commaFadeStart) /
              Math.max(0.012, commaFadeEnd - commaFadeStart)
          )
        )
      : 0;

  ctx.save();
  if (stripFocusT > 0.005) {
    const focusScale = 1 + 0.024 * stripFocusT;
    ctx.translate(cx, sekarStripY);
    ctx.scale(focusScale, focusScale);
    ctx.translate(-cx, -sekarStripY);
  }

  if (visibleDigitsFloat > 0.05) {
    drawScene1SekarStrip(
      ctx,
      width,
      cx,
      sekarStripY,
      visibleDigitsFloat,
      ellipsisT,
      1,
      commaCollapseT,
      index18PulseT,
      firstReadProgress,
      sekarSweepProgress,
      index19PulseT,
      index37PulseT
    );
  }

  // 5B. "18 basamaklıdır" sırasında sahne ortasında beliren 18'in 18. basamağa uçuşu
  if (fly18Progress >= 0 && fly18Progress <= 1 && visibleDigitsFloat >= 17.5) {
    const target = getScene1SekarDigitTarget(
      cx,
      sekarStripY,
      Math.max(18, visibleDigitsFloat),
      ellipsisT,
      17,
      commaCollapseT
    );
    const spawnY = 1285;
    const appearEnd = 0.22;
    const glideStart = 0.36;

    const appearT = easeOutCubic(clamp01(fly18Progress / appearEnd));
    const popBounce =
      fly18Progress < appearEnd
        ? lerp(0.68, 1.1, easeOutCubic(clamp01(fly18Progress / (appearEnd * 0.72)))) -
          0.1 * clamp01((fly18Progress - appearEnd * 0.72) / (appearEnd * 0.28))
        : 1;
    const glideT = easeInOutCubic(
      clamp01((fly18Progress - glideStart) / (1 - glideStart))
    );
    const fadeOut = 1 - easeInOutCubic(clamp01((fly18Progress - 0.78) / 0.22));
    const alpha = appearT * fadeOut;
    if (alpha > 0.01) {
      const arcLift = Math.sin(glideT * Math.PI) * 26;
      const curX = lerp(cx, target.x, glideT);
      const curY = lerp(spawnY, target.indexY, glideT) - arcLift * 0.35;
      const curFontSize = lerp(108 * popBounce, target.indexFontSize, glideT);

      ctx.save();
      ctx.globalAlpha = alpha;
      const haloR = lerp(120, 42, glideT);
      const halo = ctx.createRadialGradient(curX, curY, 6, curX, curY, haloR);
      halo.addColorStop(0, "rgba(253, 230, 138, 0.36)");
      halo.addColorStop(0.55, "rgba(255, 255, 255, 0.14)");
      halo.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(curX, curY, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = `rgba(253, 230, 138, ${(0.88 * (1 - glideT * 0.2)).toFixed(2)})`;
      ctx.shadowBlur = lerp(28, 16, glideT);
      ctx.fillStyle = lerpColorHex("#FDE68A", "#FFFFFF", 0.45 + 0.55 * glideT);
      ctx.font = `700 ${curFontSize.toFixed(2)}px "IBM Plex Mono", monospace`;
      ctx.fillText("18", curX, curY);
      ctx.restore();
    }
  }

  // 5C. 19. basamak göründükten sonra sahne ortasında beliren 19: önce 19. basamağa,
  //     ardından bir sonraki 19. basamak olan 37. basamağa da uçuşarak kaybolur
  if (fly19CycleU >= 0 && fly19CycleU <= 1 && visibleDigitsFloat >= 19.2) {
    const target19 = getScene1SekarDigitTarget(
      cx,
      sekarStripY,
      Math.max(19, visibleDigitsFloat),
      ellipsisT,
      18,
      commaCollapseT
    );
    const target37 = getScene1SekarDigitTarget(
      cx,
      sekarStripY,
      Math.max(37, visibleDigitsFloat),
      ellipsisT,
      36,
      commaCollapseT
    );
    const spawnY = 1285;
    const appearT = easeOutCubic(clamp01(fly19CycleU / 0.16));
    const popBounce =
      fly19CycleU < 0.16
        ? lerp(0.68, 1.12, easeOutCubic(clamp01(fly19CycleU / 0.11))) -
          0.12 * clamp01((fly19CycleU - 0.11) / 0.05)
        : 1;
    const fadeOut = 1 - easeInOutCubic(clamp01((fly19CycleU - 0.86) / 0.14));
    const alpha = appearT * fadeOut;

    if (alpha > 0.01) {
      let curX = cx;
      let curY = spawnY;
      let curFontSize = 112 * popBounce;
      let haloR = 128;

      if (fly19CycleU < 0.16) {
        curX = cx;
        curY = spawnY;
        curFontSize = 112 * popBounce;
      } else if (fly19CycleU < 0.46) {
        const tTo19 = easeInOutCubic(clamp01((fly19CycleU - 0.16) / 0.30));
        curX = lerp(cx, target19.x, tTo19);
        curY = lerp(spawnY, target19.indexY, tTo19) - Math.sin(tTo19 * Math.PI) * 24;
        curFontSize = lerp(112, target19.indexFontSize * 1.45, tTo19);
        haloR = lerp(128, 56, tTo19);
      } else if (fly19CycleU < 0.58) {
        curX = target19.x;
        curY = target19.indexY;
        curFontSize = target19.indexFontSize * 1.45;
        haloR = 58;
      } else {
        const tTo37 = easeInOutCubic(clamp01((fly19CycleU - 0.58) / 0.30));
        curX = lerp(target19.x, target37.x, tTo37);
        curY =
          lerp(target19.indexY, target37.indexY, tTo37) -
          Math.sin(tTo37 * Math.PI) * 72;
        curFontSize = lerp(
          target19.indexFontSize * 1.45,
          target37.indexFontSize,
          tTo37
        );
        haloR = lerp(58, 42, tTo37);
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      const halo = ctx.createRadialGradient(curX, curY, 6, curX, curY, haloR);
      halo.addColorStop(0, "rgba(253, 230, 138, 0.42)");
      halo.addColorStop(0.55, "rgba(255, 255, 255, 0.18)");
      halo.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(curX, curY, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = "rgba(253, 230, 138, 0.92)";
      ctx.shadowBlur = lerp(28, 16, clamp01((fly19CycleU - 0.4) / 0.5));
      ctx.fillStyle = lerpColorHex(
        "#FDE68A",
        "#FFFFFF",
        0.42 + 0.58 * clamp01((fly19CycleU - 0.16) / 0.6)
      );
      ctx.font = `700 ${curFontSize.toFixed(2)}px "IBM Plex Mono", monospace`;
      ctx.fillText("19", curX, curY);
      ctx.restore();
    }
  }
  ctx.restore();

  // Sekar'ın uzun görünümünde (39 basamak -> ikinci 18 basamak) ve 23 basamağa döndüğünde (ilk 18 basamak)
  // üstteki 31 ve 26'dan kopya oluşturup Sekar üzerindeki 31 ve 26 üzerine kaydırarak sönümleme efekti (2 kez)
  if (copyFlyAlpha > 0.02 && visibleDigitsFloat >= 38) {
    const target31X = getScene1SekarPairCenterX(cx, visibleDigitsFloat, ellipsisT, 18); // 19-20 (31)
    const target26X = getScene1SekarPairCenterX(cx, visibleDigitsFloat, ellipsisT, 34); // 35-36 (26)
    const fly31X = lerp(cx + TOP_WAIT_31_OFFSET, target31X, copyFlyT);
    const fly26X = lerp(cx + TOP_WAIT_26_OFFSET, target26X, copyFlyT);
    const flyY = lerp(TOP_WAIT_Y, sekarStripY, copyFlyT);
    const flyBadgeSize = Math.round(lerp(55, 46, copyFlyT));

    ctx.save();
    ctx.shadowColor = "rgba(59, 130, 246, 0.22)";
    ctx.shadowBlur = 7 * copyFlyAlpha;
    drawSekarPairBadge(ctx, "31", fly31X, flyY, flyBadgeSize, "31", copyFlyAlpha);
    ctx.restore();

    ctx.save();
    ctx.shadowColor = "rgba(249, 115, 22, 0.22)";
    ctx.shadowBlur = 7 * copyFlyAlpha;
    drawSekarPairBadge(ctx, "26", fly26X, flyY, flyBadgeSize, "26", copyFlyAlpha);
    ctx.restore();
  }

  // İkinci kez: Sekar 23 basamak olarak gösterildikten sonra ilk 18 basamak üzerindeki 31 (1-2) ve 26 (17-18) üzerine kayıp sönme
  const rV27Guard = getName19RatioAt(idxV27Start, 0.566);
  const fly2StartP = segName19.startProgress + name19SpanForComma * 0.02;
  const fly2EndP =
    segName19.startProgress +
    name19SpanForComma * Math.min(0.42, Math.max(0.18, rV27Guard - 0.02));
  if (p >= fly2StartP && p <= fly2EndP && visibleDigitsFloat >= 22.95 && visibleDigitsFloat <= 23.05) {
    const f2U = clamp01((p - fly2StartP) / Math.max(0.01, fly2EndP - fly2StartP));
    const copyFly2T = easeInOutCubic(clamp01(f2U / 0.72));
    const appear2 = easeOutCubic(clamp01(f2U / 0.14));
    const vanish2 = 1 - easeInOutCubic(clamp01((f2U - 0.70) / 0.30));
    const copyFly2Alpha = appear2 * vanish2;

    if (copyFly2Alpha > 0.02) {
      const target31X = getScene1SekarPairCenterX(cx, visibleDigitsFloat, 0, 0, commaCollapseT); // 1-2 (31)
      const target26X = getScene1SekarPairCenterX(cx, visibleDigitsFloat, 0, 16, commaCollapseT); // 17-18 (26)
      const fly31X = lerp(cx + TOP_WAIT_31_OFFSET, target31X, copyFly2T);
      const fly26X = lerp(cx + TOP_WAIT_26_OFFSET, target26X, copyFly2T);
      const flyY = lerp(TOP_WAIT_Y, sekarStripY, copyFly2T);
      const flyBadgeSize = Math.round(lerp(55, 46, copyFly2T));

      ctx.save();
      ctx.shadowColor = "rgba(59, 130, 246, 0.22)";
      ctx.shadowBlur = 7 * copyFly2Alpha;
      drawSekarPairBadge(ctx, "31", fly31X, flyY, flyBadgeSize, "31", copyFly2Alpha);
      ctx.restore();

      ctx.save();
      ctx.shadowColor = "rgba(249, 115, 22, 0.22)";
      ctx.shadowBlur = 7 * copyFly2Alpha;
      drawSekarPairBadge(ctx, "26", fly26X, flyY, flyBadgeSize, "26", copyFly2Alpha);
      ctx.restore();
    }
  }

  // 6. 0°->360° SAATİN TERSİ YÖNDE 1,5X BÜYÜK ÇEMBER (ÜSTTE) + CANLI 360 SAYACI + 0°->180° ÇAP ("114 sure")
  //    + ÇEMBERDEKİ 360 & 114 KOPYALARININ SAHNE ORTASINDAKİ ÇERÇEVELİ "360 / 114 =" KARTINI OLUŞTURMASI
  if (p >= segExplain.startProgress) {
    const q1Span = Math.max(0.01, segTransQ1.endProgress - segTransQ1.startProgress);
    const inQ1 = p >= segTransQ1.startProgress && p <= segTransQ1.endProgress;
    const q1Local = inQ1
      ? clamp01((p - segTransQ1.startProgress) / q1Span)
      : p > segTransQ1.endProgress
        ? 1
        : 0;

    const q2Span = Math.max(0.01, segTransQ2.endProgress - segTransQ2.startProgress);
    const inQ2 = p >= segTransQ2.startProgress && p <= segTransQ2.endProgress;
    const q2Local = inQ2 ? clamp01((p - segTransQ2.startProgress) / q2Span) : 0;

    const finalSpan = Math.max(
      0.01,
      segTransFinal.endProgress - segTransFinal.startProgress
    );
    const inFinal =
      p >= segTransFinal.startProgress && p <= segTransFinal.endProgress;
    const finalLocal = inFinal
      ? clamp01((p - segTransFinal.startProgress) / finalSpan)
      : 0;

    const segTransQ1Meta = segmentTimings?.find(
      (s) => s.visualPhase === "s1-trans-q1"
    );
    const q1Words = segTransQ1Meta?.wordTimings;
    const idxQ1_114 = findWordIdx(q1Words, ["dördün", "dordun", "114"], 0);
    const idxQ1_114Start =
      idxQ1_114 >= 2 &&
      q1Words &&
      q1Words[idxQ1_114 - 2].word
        .toLocaleLowerCase("tr-TR")
        .replace(/[.,!?;:"'()“”│…]/g, "")
        .includes("yüz")
        ? idxQ1_114 - 2
        : idxQ1_114;
    const rQ1_114S = Math.max(0, getWordRatio(q1Words, idxQ1_114Start, 0.54) - 0.015);
    const rQ1_114E = Math.max(
      rQ1_114S + 0.06,
      getWordRatio(q1Words, idxQ1_114, 0.64, true) + 0.02
    );

    const idxQ1_Peki = findWordIdx(
      q1Words,
      ["peki"],
      Math.max(0, idxQ1_114 + 1)
    );
    const idxQ1_360 = findWordIdx(
      q1Words,
      ["altmış", "altmis", "360"],
      Math.max(0, idxQ1_Peki, idxQ1_114 + 1)
    );
    const rQ1_360S = Math.max(
      rQ1_114E + 0.04,
      getWordRatio(q1Words, idxQ1_360, 0.86) - 0.03
    );
    const rQ1_360E = Math.max(
      rQ1_360S + 0.07,
      getWordRatio(q1Words, idxQ1_360, 0.95, true) + 0.03
    );
    const rQ1_FocusS = Math.max(
      rQ1_114E + 0.02,
      idxQ1_Peki >= 0 ? getWordRatio(q1Words, idxQ1_Peki, 0.81) : rQ1_360S - 0.05
    );

    const segTransQ2Meta = segmentTimings?.find(
      (s) => s.visualPhase === "s1-trans-q2"
    );
    const q2Words = segTransQ2Meta?.wordTimings;
    const idxQ2_360 = findWordIdx(q2Words, ["altmış", "altmis", "360"], 0);
    const rQ2_360S = Math.max(0, getWordRatio(q2Words, idxQ2_360, 0.02) - 0.02);
    const rQ2_360E = Math.max(
      rQ2_360S + 0.06,
      getWordRatio(q2Words, idxQ2_360, 0.16, true) + 0.025
    );

    const idxFin_360 = findWordSequenceIdxInTimings(
      finalWords,
      [
        "üçyüzatmış",
        "ucyuzatmis",
        "üçyüzaltmış",
        "ucyuzaltmis",
        ["üç", "yüz", "altmış"],
        ["üç", "yüz", "atmış"],
        "atmış",
        "atmis",
        "altmış",
        "altmis",
        "360",
      ],
      0
    ).startIdx;
    const rFin_360S = Math.max(0, getWordRatio(finalWords, idxFin_360, 0.29) - 0.02);
    const rFin_360E = Math.max(
      rFin_360S + 0.06,
      getWordRatio(finalWords, idxFin_360, 0.42, true) + 0.025
    );

    // Müddessir 27/30 kartı henüz ekrandayken ("y = 1365..1669") "360 nereden geldi?" yazısının üst üste binmesini engelle
    const mudCardBlockEndP =
      segName19.endProgress + (1.5 + 0.65) / Math.max(15, sceneDurationSec);
    const focus360StartP = Math.max(
      mudCardBlockEndP + 0.002,
      segTransQ1.startProgress + q1Span * rQ1_FocusS
    );
    const focus360T =
      p >= focus360StartP
        ? easeOutCubic(clamp01((p - focus360StartP) / Math.max(0.008, q1Span * 0.14)))
        : 0;

    // "Bu işlemdeki yüz on dördün Kur'an'ın sure sayısı olduğunu biliyoruz. Peki bu 360 nereden geldi?"
    // "Bu 360 bizim seçtiğimiz bir sayı mı..."
    // "Şimdi matematiksel ilkelere bağlı kalarak Kur'an-ı Kerim üzerinde bu 360 sayısına nasıl ulaştığımızı..."
    const pulse114 = inQ1 ? pulseWindow(q1Local, rQ1_114S, rQ1_114E) : 0;
    const pulse360B = inQ2 ? pulseWindow(q2Local, rQ2_360S, rQ2_360E) : 0;
    const pulse360C = inFinal ? pulseWindow(finalLocal, rFin_360S, rFin_360E) : 0;
    const pulse360 = Math.max(pulse360B, pulse360C);

    // "360 nereden geldi" sırasında 360 kırmızı çerçeve içine alınır ve sonraki bölüme 0.5 sn kalana dek yavaşça büyütülür,
    // ardından son 0.5 saniye içinde eski 1.0x ölçeğine geri çekilir
    const red360StartP = segTransQ1.startProgress + q1Span * rQ1_360S;
    const red360NextP = segTransQ2.startProgress;
    const pullBackDurP = Math.min(
      Math.max(0.002, (red360NextP - red360StartP) * 0.46),
      0.5 / Math.max(15, sceneDurationSec)
    );
    const pullBackStartP = Math.max(red360StartP + 0.002, red360NextP - pullBackDurP);
    let red360Grow = 0;
    if (p >= red360StartP && p < red360NextP) {
      if (p < pullBackStartP) {
        const growU = clamp01(
          (p - red360StartP) / Math.max(0.001, pullBackStartP - red360StartP)
        );
        red360Grow = lerp(growU, easeOutCubic(growU), 0.25);
      } else {
        const retU = clamp01(
          (p - pullBackStartP) / Math.max(0.001, red360NextP - pullBackStartP)
        );
        red360Grow = 1 - easeInOutCubic(retU);
      }
    }

    // 6A. Saatin tersi yönde (CCW) 1,5 kat büyük çember (y = 556, r = 216)
    const circleCenterY = 556;
    const circleR = 216;
    const circleAppearT = easeOutCubic(clamp01((expLocal - 0.005) / 0.03));
    const circleArcSpan = Math.max(0.08, r360End - 0.01);
    const circleArcT = easeInOutCubic(clamp01((expLocal - 0.01) / circleArcSpan));
    const diamStart = Math.max(0.10, r360End);
    const diamSpan = Math.max(0.04, r114Target - diamStart);
    const diamT = easeInOutCubic(clamp01((expLocal - diamStart) / diamSpan));
    const sureStart = diamStart + diamSpan * 0.25;
    const sureSpan = Math.min(0.048, Math.max(0.018, rCardStart - sureStart));
    const sureT = easeOutCubic(clamp01((expLocal - sureStart) / sureSpan));

    // Ayırıcı çizgi (TOP_WAIT_DIVIDER_Y = 172) ile çember tepe noktası (circleCenterY - circleR = 340) arasında dikey ve yatay tam orta
    const dividerTopY = TOP_WAIT_DIVIDER_Y;
    const circleTopY = circleCenterY - circleR;
    const counterPosY = Math.round((dividerTopY + circleTopY) / 2);
    const counterVal = Math.min(360, Math.round(360 * circleArcT));

    if (circleAppearT > 0.01) {
      const circleDim =
        (p >= segExplain.endProgress ? 0.84 : 1) * lerp(1, 0.22, stripFocusT);

      ctx.save();
      ctx.globalAlpha = circleAppearT * circleDim;

      // Arka plan sönük kılavuz çember halkası
      ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(cx, circleCenterY, circleR, 0, Math.PI * 2);
      ctx.stroke();

      // 0 dereceden başlayıp SAATİN TERSİ YÖNDE 360 dereceye tamamlanan çember yayı
      if (circleArcT > 0.004) {
        const endAngleCCW = -Math.PI * 2 * circleArcT;
        ctx.save();
        ctx.strokeStyle = SEKAR_COLORS.turquoise;
        ctx.lineWidth = 6.5;
        ctx.lineCap = "round";
        ctx.shadowColor = "rgba(45, 212, 191, 0.55)";
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.arc(cx, circleCenterY, circleR, 0, endAngleCCW, true);
        ctx.stroke();

        // Çizim ucunda parlayan nokta (tamamlanana dek)
        if (circleArcT < 0.995) {
          const tipX = cx + Math.cos(endAngleCCW) * circleR;
          const tipY = circleCenterY + Math.sin(endAngleCCW) * circleR;
          ctx.fillStyle = "#CCFBF1";
          ctx.beginPath();
          ctx.arc(tipX, tipY, 8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Çemberin üstünde çevre uzunluğunu temsil eden canlı 0 -> 360 sayacı (360 değerine ulaştığında tam ortada hizalı)
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle =
        circleArcT >= 0.995 ? SEKAR_COLORS.turquoise : "#A5F3FC";
      ctx.font = '700 48px "IBM Plex Mono", monospace';
      if (circleArcT >= 0.995) {
        ctx.shadowColor = "rgba(45, 212, 191, 0.45)";
        ctx.shadowBlur = 14;
      }
      ctx.fillText(String(counterVal), cx, counterPosY);
      ctx.restore();

      // Çember ve sayaç bitince 0° -> 180° doğru çizgisi (derece yazmadan) ve "114 sure"
      if (diamT > 0.005) {
        const x0 = cx + circleR;
        const x180 = lerp(cx + circleR, cx - circleR, diamT);
        ctx.save();
        ctx.strokeStyle = SEKAR_COLORS.goldNeonLight;
        ctx.lineWidth = 5;
        ctx.lineCap = "round";
        ctx.shadowColor = "rgba(251, 191, 36, 0.45)";
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.moveTo(x0, circleCenterY);
        ctx.lineTo(x180, circleCenterY);
        ctx.stroke();

        // 0° ve 180° uç noktalarında küçük altın çember noktaları
        ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
        ctx.beginPath();
        ctx.arc(x0, circleCenterY, 6.5, 0, Math.PI * 2);
        ctx.fill();
        if (diamT > 0.96) {
          ctx.beginPath();
          ctx.arc(cx - circleR, circleCenterY, 6.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      if (sureT > 0.01) {
        ctx.save();
        ctx.globalAlpha = circleAppearT * circleDim * sureT;
        ctx.font = '700 44px "IBM Plex Mono", monospace';
        const w114Label = ctx.measureText("114").width;
        ctx.font = '600 34px "Plus Jakarta Sans", Arial, sans-serif';
        const wSureLabel = ctx.measureText(" sure").width;
        const totalSureW = w114Label + wSureLabel;
        const sureStartX = cx - totalSureW / 2;
        const sureY = circleCenterY - 38;

        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
        ctx.font = '700 44px "IBM Plex Mono", monospace';
        ctx.fillText("114", sureStartX, sureY);

        ctx.fillStyle = "#CBD5E1";
        ctx.font = '600 34px "Plus Jakarta Sans", Arial, sans-serif';
        ctx.fillText(" sure", sureStartX + w114Label, sureY);
        ctx.restore();
      }

      ctx.restore();
    }

    // 6B. Çember üzerindeki 360 ve 114 sayılarının kopyaları çoğalıp sahne ortasındaki
    //     "360 / 114 =" çerçeveli matematiğini oluşturur; ardından "=" eklenir
    const copyUpStart = rCardStart;
    if (expLocal >= copyUpStart || p >= segExplain.endProgress) {
      const copyDownT =
        p >= segExplain.endProgress
          ? 1
          : easeInOutCubic(clamp01((expLocal - copyUpStart) / 0.05));
      const cardRevealT =
        p >= segExplain.endProgress
          ? 1
          : easeOutCubic(clamp01((expLocal - (copyUpStart + 0.015)) / 0.038));
      const slashAlpha =
        p >= segExplain.endProgress
          ? 1
          : easeOutCubic(clamp01((expLocal - (copyUpStart + 0.042)) / 0.02));
      const eqT =
        p >= segExplain.endProgress
          ? 1
          : easeOutCubic(clamp01((expLocal - (copyUpStart + 0.056)) / 0.02));

      const cardW = 460;
      const cardH = 98;
      const cardX = cx - cardW / 2;
      const cardY = 825; // Çember ile Sekar arasında orta çerçeve
      const cardCenterY = cardY + cardH / 2 + 2;

      ctx.save();
      ctx.globalAlpha = lerp(1, 0.22, stripFocusT);

      // Çerçeve sabit kalır; efekt yalnızca "360" ve "114" sayılarının kendisinde uygulanır
      if (cardRevealT > 0.01) {
        ctx.save();
        ctx.globalAlpha *= cardRevealT;
        ctx.fillStyle = "rgba(18, 22, 34, 0.94)";
        ctx.strokeStyle = "rgba(251, 191, 36, 0.65)";
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, 16);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.font = '700 50px "IBM Plex Mono", monospace';
      const w360 = ctx.measureText("360").width;
      const wSlash = ctx.measureText(" / ").width;
      const w114 = ctx.measureText("114").width;
      const wEq = ctx.measureText(" =").width;
      const totalRatioW = w360 + wSlash + w114 + wEq * eqT;
      const rStartX = cx - totalRatioW / 2;

      const shift360Left = 8 * red360Grow;
      const shiftRestRight = 14 * red360Grow;
      const target360CenterX = rStartX + w360 / 2 - shift360Left;
      const target114CenterX = rStartX + w360 + wSlash + w114 / 2 + shiftRestRight;

      // Çemberdeki orijinal 360 ve 114 konumlarından çoğalan kopyalar
      ctx.font = '700 44px "IBM Plex Mono", monospace';
      const w114Src = ctx.measureText("114").width;
      ctx.font = '600 34px "Plus Jakarta Sans", Arial, sans-serif';
      const wSureSrc = ctx.measureText(" sure").width;
      const src114X = cx - (w114Src + wSureSrc) / 2 + w114Src / 2;
      const src114Y = circleCenterY - 38;
      const src360X = cx;
      const src360Y = counterPosY;

      const cur360X = lerp(src360X, target360CenterX, copyDownT);
      const cur360Y = lerp(src360Y, cardCenterY, copyDownT);
      const cur360Font = Math.round(lerp(48, 50, copyDownT));

      const cur114X = lerp(src114X, target114CenterX, copyDownT);
      const cur114Y = lerp(src114Y, cardCenterY, copyDownT);
      const cur114Font = Math.round(lerp(44, 50, copyDownT));

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      // "/" işareti ve "=" işareti (360 çerçevesi öne geçebilsin diye önce çizilir)
      if (slashAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha *= slashAlpha;
        ctx.fillStyle = "#94A3B8";
        ctx.font = '700 50px "IBM Plex Mono", monospace';
        ctx.textAlign = "left";
        ctx.fillText(" / ", rStartX + w360 + shiftRestRight, cardCenterY);
        ctx.restore();
      }

      if (eqT > 0.01) {
        ctx.save();
        ctx.globalAlpha *= eqT;
        ctx.fillStyle = "#94A3B8";
        ctx.font = '700 50px "IBM Plex Mono", monospace';
        ctx.textAlign = "left";
        ctx.fillText(" =", rStartX + w360 + wSlash + w114 + shiftRestRight, cardCenterY);
        ctx.restore();
      }

      // Yalnızca "114" sayısı büyütülüp küçültülür ve parlatılır
      const scale114 = 1 + 0.18 * pulse114;
      ctx.save();
      ctx.translate(cur114X, cur114Y);
      ctx.scale(scale114, scale114);
      if (pulse114 > 0.01) {
        ctx.shadowColor = `rgba(251, 191, 36, ${0.95 * pulse114})`;
        ctx.shadowBlur = 26 * pulse114;
      }
      ctx.fillStyle =
        pulse114 > 0.01
          ? lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", pulse114 * 0.9)
          : SEKAR_COLORS.goldNeonLight;
      ctx.font = `700 ${cur114Font}px "IBM Plex Mono", monospace`;
      ctx.fillText("114", 0, 0);
      ctx.restore();

      // "360" sayısı (kırmızı çerçeveli büyüme aktifse çerçeveyle birlikte büyüyüp 0.5 sn içinde geri çekilir)
      const base360Color = lerpColorHex(
        SEKAR_COLORS.turquoise,
        SEKAR_COLORS.goldNeonLight,
        copyDownT
      );
      const scale360 =
        red360Grow > 0.001 ? 1 + 0.44 * red360Grow : 1 + 0.18 * pulse360;
      ctx.save();
      ctx.translate(cur360X, cur360Y);
      ctx.scale(scale360, scale360);
      if (red360Grow > 0.005) {
        const frameAlpha = clamp01(red360Grow / 0.14);
        ctx.save();
        ctx.globalAlpha *= frameAlpha;
        ctx.fillStyle = "rgba(239, 68, 68, 0.16)";
        ctx.strokeStyle = "#EF4444";
        ctx.lineWidth = 3.2;
        ctx.shadowColor = "rgba(239, 68, 68, 0.78)";
        ctx.shadowBlur = 18 * frameAlpha;
        ctx.beginPath();
        ctx.roundRect(-w360 / 2 - 12, -30, w360 + 24, 60, 12);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      if (red360Grow > 0.01) {
        ctx.shadowColor = `rgba(248, 113, 113, ${0.85 * clamp01(red360Grow * 1.4)})`;
        ctx.shadowBlur = 20 * clamp01(red360Grow * 1.4);
      } else if (pulse360 > 0.01) {
        ctx.shadowColor = `rgba(56, 189, 248, ${0.95 * pulse360})`;
        ctx.shadowBlur = 26 * pulse360;
      }
      ctx.fillStyle =
        red360Grow > 0.01
          ? lerpColorHex(base360Color, "#FEF2F2", clamp01(red360Grow * 0.75))
          : pulse360 > 0.01
            ? lerpColorHex(base360Color, "#FFFFFF", pulse360 * 0.88)
            : base360Color;
      ctx.font = `700 ${cur360Font}px "IBM Plex Mono", monospace`;
      ctx.fillText("360", 0, 0);
      ctx.restore();
      ctx.restore();
      ctx.restore();
    }

    // Kapanış cümlesinde ("Peki bu 360 nereden geldi?") SEKAR & 19'un altında temiz vurgu
    if (focus360T > 0.02) {
      ctx.save();
      ctx.globalAlpha = focus360T;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = SEKAR_COLORS.turquoise;
      ctx.font = '700 42px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.fillText("360 nereden geldi?", cx, 1395);
      ctx.restore();
    }
  }

  // 7. DEVASA "24 / 19 =" VE ARDINDAN 1.5 SN BEKLEME + TEMİZLENİP "75.89 / 19 =" GÖSTERİMİ
  const safeSceneDur = Math.max(15, sceneDurationSec);
  const divShowcaseEndP = segName19.startProgress;
  const veilStartP = segDiv129 ? Math.min(div24StartP, segDiv129.startProgress) : div24StartP;
  if (p >= veilStartP && p < divShowcaseEndP) {
    const veilElapsedSec = Math.max(0, (p - veilStartP) * safeSceneDur);
    const veilRemSec = Math.max(0, (divShowcaseEndP - p) * safeSceneDur);
    const veilIn = easeOutCubic(clamp01(veilElapsedSec / 0.32));
    const veilOutDur = segDiv129
      ? 1.0
      : Math.min(1.5, Math.max(0.55, ((div24EndP - div24StartP) * safeSceneDur) * 0.14));
    const veilOut = easeInOutCubic(clamp01(veilRemSec / veilOutDur));
    drawScene1DivBackdropVeil(ctx, width, canvasHeight, cx, veilIn * veilOut);
  }

  // 7A. "24 / 19 =" GÖSTERİMİ (1.5 saniyelik bekleme sonuna kadar kalır, "veya başka bir sayıyı..." başında temizlenir)
  if (p >= div24StartP && p < div24EndP) {
    const totalWindowSec = Math.max(
      3.5,
      (div24EndP - div24StartP) * safeSceneDur
    );
    const expDurSec = expSpan * safeSceneDur;
    const elapsedSec = Math.max(0, (p - div24StartP) * safeSceneDur);
    const remainingSec = Math.max(0, (div24EndP - p) * safeSceneDur);

    const fadeInAlpha = easeOutCubic(clamp01(elapsedSec / 0.32));
    const fadeOutAlpha = segDiv129
      ? p >= segDiv129.startProgress
        ? easeInOutCubic(clamp01(remainingSec / div24ClearSec))
        : 1
      : easeInOutCubic(
          clamp01(remainingSec / Math.min(1.5, Math.max(0.55, totalWindowSec * 0.14)))
        );
    const panelAlpha = fadeInAlpha * fadeOutAlpha;

    // Değiştirilen ses kaydındaki kelime zamanlamalarına (normalize TTS: "yirmi altı" / "otuz bir") göre tetikler
    const div24Words = segDiv24
      ? segDiv24Meta?.wordTimings?.length
        ? segDiv24Meta.wordTimings
        : buildEstimatedWordTimings(
            segDiv24Meta?.text ? normalizeNumbersForTts(segDiv24Meta.text) : undefined
          )
      : expWords;
    const scanFrom = segDiv24 ? 0 : Math.max(0, div24StartIdx);
    const findDiv24WordIdx = (needles: string[], startFromIdx = 0): number =>
      findWordIdxInTimings(div24Words, needles, startFromIdx);
    const getDiv24RatioAt = (
      idx: number,
      fallbackRatio: number,
      useEnd = false
    ): number => {
      if (!div24Words || idx < 0 || idx >= div24Words.length) {
        return fallbackRatio;
      }
      return useEnd ? div24Words[idx].endRatio : div24Words[idx].startRatio;
    };
    const div24SpeechDurSec = segDiv24
      ? Math.max(2.0, (segDiv24.endProgress - segDiv24.startProgress) * safeSceneDur)
      : expDurSec;

    const idxBolumu = findDiv24WordIdx(["bölümü", "bolumu"], scanFrom);
    const idxInit26 = findDiv24WordIdx(["yirmi", "26"], Math.max(scanFrom, idxBolumu));
    const idxGoruldukten = findDiv24WordIdx(
      ["görüldükten", "goruldukten"],
      Math.max(scanFrom, idxInit26)
    );
    const idxSonra2 =
      idxGoruldukten >= 0
        ? findDiv24WordIdx(["sonra"], idxGoruldukten)
        : -1;
    const validSonra2Idx =
      idxGoruldukten >= 0 && idxSonra2 >= 0 && idxSonra2 <= idxGoruldukten + 4
        ? idxSonra2
        : -1;
    const idxYine = findDiv24WordIdx(
      ["yine"],
      Math.max(scanFrom, validSonra2Idx >= 0 ? validSonra2Idx : idxGoruldukten)
    );

    const rBolumu = getDiv24RatioAt(idxBolumu, segDiv24 ? 0.34 : 0.613);
    const rInit26 = getDiv24RatioAt(idxInit26, segDiv24 ? 0.52 : 0.716);
    const rAfterEnd =
      validSonra2Idx >= 0
        ? getDiv24RatioAt(validSonra2Idx, segDiv24 ? 0.60 : 0.788, true)
        : getDiv24RatioAt(idxGoruldukten, segDiv24 ? 0.60 : 0.788, true);
    const rYine = getDiv24RatioAt(idxYine, segDiv24 ? 0.62 : 0.792);

    const ratioToElapsed = (r: number) =>
      Math.max(0, (segDiv24 ? r : r - div24StartRatio) * div24SpeechDurSec);

    const bolumuSec = ratioToElapsed(rBolumu);
    const init26WordSec = ratioToElapsed(rInit26);
    const afterEndSec = ratioToElapsed(rAfterEnd);
    const yineStartSec = ratioToElapsed(rYine);

    const prefixStartSec = Math.max(
      0.35,
      Math.min(bolumuSec - 0.3, init26WordSec - 0.55)
    );
    const init26StartSec = Math.max(
      prefixStartSec + 0.25,
      Math.min(init26WordSec, afterEndSec - 0.35)
    );
    const pause0StartSec = Math.max(init26StartSec + 0.28, afterEndSec);
    const block1StartSec = Math.max(yineStartSec, pause0StartSec + 0.5);

    const schedule = computeDivSchedule(
      DIV24_TOKENS,
      2,
      2,
      DIV24_FULL_CYCLES,
      elapsedSec,
      totalWindowSec,
      prefixStartSec,
      init26StartSec,
      init26StartSec,
      block1StartSec
    );

    drawScene1DivShowcase(
      ctx,
      width,
      cy * 2,
      cx,
      "24",
      DIV24_TOKENS,
      panelAlpha,
      elapsedSec,
      schedule
    );
  }

  // 7B. "Veya başka bir sayıyı on dokuza bölün, yine benzer bir model görürsünüz." ->
  //     Sahne temizlendikten hemen sonra aynı efektle "75.89 / 19 =" gösterimi,
  //     tamamlandıktan sonra 1.5 saniye sahnede bekleyip 1.0 saniye içinde çözülerek kaybolur
  if (segDiv129) {
    const div7589StartP = segDiv129.startProgress + 0.48 / safeSceneDur;
    const div7589EndP = segName19.startProgress;
    if (p >= div7589StartP && p < div7589EndP) {
      const totalWindow7589Sec = Math.max(
        3.5,
        (div7589EndP - div7589StartP) * safeSceneDur
      );
      const elapsed7589Sec = Math.max(0, (p - div7589StartP) * safeSceneDur);

      const div7589Words = segDiv129Meta?.wordTimings?.length
        ? segDiv129Meta.wordTimings
        : buildEstimatedWordTimings(
            segDiv129Meta?.text ? normalizeNumbersForTts(segDiv129Meta.text) : undefined
          );
      const div7589SpeechSpanSec = Math.max(
        1.5,
        (segDiv129.endProgress - segDiv129.startProgress) * safeSceneDur
      );
      let wordYineSec = Math.min(2.1, div7589SpeechSpanSec * 0.56);
      if (div7589Words && div7589Words.length > 0) {
        const modelMatch = findWordSequenceIdxInTimings(div7589Words, [
          "yine",
          ["benzer", "bir", "model"],
          ["benzer", "model"],
          "bölündüğünde",
          "bolundugunde",
          "görünür",
          "gorunur",
        ]);
        if (modelMatch.startIdx >= 0) {
          wordYineSec = Math.max(
            0.9,
            div7589Words[modelMatch.startIdx].startRatio * div7589SpeechSpanSec - 0.42
          );
        }
      }

      const prefix7589StartSec = 0.25;
      const tail7589StartSec = 0.72;
      const init26_7589StartSec = Math.max(
        tail7589StartSec + 0.34,
        Math.min(wordYineSec - 0.55, totalWindow7589Sec * 0.22)
      );
      const block1_7589StartSec = Math.max(init26_7589StartSec + 0.72, wordYineSec + 0.15);

      const holdAfter7589Sec = 1.5;
      const fadeOut7589Dur = 1.0;
      const totalTail7589Sec = holdAfter7589Sec + fadeOut7589Dur;

      const schedule7589 = computeDivSchedule(
        DIV7589_TOKENS,
        4,
        7,
        DIV7589_FULL_CYCLES,
        elapsed7589Sec,
        totalWindow7589Sec,
        prefix7589StartSec,
        tail7589StartSec,
        init26_7589StartSec,
        block1_7589StartSec,
        totalTail7589Sec + 0.1,
        true
      );

      const last7589TokStart =
        schedule7589.tokenStarts[DIV7589_TOKENS.length - 1] ??
        Math.max(0.5, totalWindow7589Sec - totalTail7589Sec);
      const anim7589DoneSec = last7589TokStart + schedule7589.tokenRevealDur;
      const remainingAfterAnim = Math.max(0.4, totalWindow7589Sec - anim7589DoneSec);
      const fadeOut7589StartSec =
        remainingAfterAnim >= totalTail7589Sec - 0.15
          ? anim7589DoneSec + holdAfter7589Sec
          : Math.max(anim7589DoneSec, totalWindow7589Sec - Math.min(fadeOut7589Dur, remainingAfterAnim));
      const actualFadeOut7589Dur = Math.max(
        0.25,
        Math.min(fadeOut7589Dur, totalWindow7589Sec - fadeOut7589StartSec)
      );

      const fadeIn7589 = easeOutCubic(clamp01(elapsed7589Sec / 0.32));
      const fadeOut7589 =
        elapsed7589Sec <= fadeOut7589StartSec
          ? 1
          : 1 -
            easeInOutCubic(
              clamp01((elapsed7589Sec - fadeOut7589StartSec) / actualFadeOut7589Dur)
            );
      const panel7589Alpha = fadeIn7589 * fadeOut7589;

      drawScene1DivShowcase(
        ctx,
        width,
        cy * 2,
        cx,
        "75.89",
        DIV7589_TOKENS,
        panel7589Alpha,
        elapsed7589Sec,
        schedule7589
      );
    }
  }
}

// ============================================================================
// SAHNE 02: Çember Birimleri (114 -> 360 -> 6236) -> Metre Analojisi
//           (1 Metre = 100 Santimetre = 1000 Milimetre aynı kenarda) -> Tutarlı Çember
// ============================================================================
function drawRulerToCircleUnitsScene(
  ctx: CanvasRenderingContext2D,
  _width: number,
  cx: number,
  _cy: number,
  p: number,
  segmentTimings?: RenderSegmentTiming[],
  sceneDurationSec = 62
) {
  ctx.save();

  const segIntro = getPhaseTiming(segmentTimings, "s2-circle-intro", 0.0, 0.42);
  const seg114_360 = getPhaseTiming(segmentTimings, "s2-div-114-360", 0.43, 0.56);
  const seg6236 = getPhaseTiming(segmentTimings, "s2-div-6236", 0.58, 0.65);
  const segSummary = getPhaseTiming(segmentTimings, "s2-units-summary", 0.66, 0.76);
  const segRuler = getPhaseTiming(segmentTimings, "s2-ruler-analogy", 0.78, 0.89);
  const segConsistent = getPhaseTiming(segmentTimings, "s2-consistent-circle", 0.91, 0.97);

  const circleCy = 710;
  const circleR = 355;

  const pIntro = phaseProgress(p, segIntro);
  const p114_360 = phaseProgress(p, seg114_360);
  const p6236 = phaseProgress(p, seg6236);
  const pSummary = phaseProgress(p, segSummary);

  const effectiveSceneDur = sceneDurationSec > 0 ? sceneDurationSec : 62;
  const consistentSpan = Math.max(0.01, segConsistent.endProgress - segConsistent.startProgress);
  const rulerWindowEnd = Math.min(
    1.0,
    segConsistent.startProgress + consistentSpan * 0.55
  );
  const inRulerPhase = p >= segRuler.startProgress && p < rulerWindowEnd;
  const rulerWindowSpan = Math.max(0.02, rulerWindowEnd - segRuler.startProgress);
  const rulerSlotP = inRulerPhase
    ? clamp01((p - segRuler.startProgress) / rulerWindowSpan)
    : 0;

  // 1 cm odaklanması (0.60) tamamlandıktan sonra 2 saniye beklenir, ardından cetvel kaybolur
  const mmZoomEndSlot = 0.60;
  const rulerWindowDurSec = Math.max(1, rulerWindowSpan * effectiveSceneDur);
  const holdSlots = 2.0 / rulerWindowDurSec;
  const fadeSlots = Math.min(0.10, 0.45 / rulerWindowDurSec);
  const fadeOutStartSlot = Math.min(0.90, mmZoomEndSlot + holdSlots);
  const endRulerSlot = Math.min(1.0, fadeOutStartSlot + fadeSlots);
  const rulerAlpha =
    inRulerPhase && rulerSlotP <= endRulerSlot
      ? easeOutCubic(clamp01(rulerSlotP / 0.06)) *
        (1 -
          easeInOutCubic(
            clamp01(
              (rulerSlotP - fadeOutStartSlot) /
                Math.max(0.02, endRulerSlot - fadeOutStartSlot)
            )
          ))
      : 0;

  const circleOpacity = inRulerPhase ? lerp(1, 0.1, rulerAlpha) : 1;

  const segIntroMeta = segmentTimings?.find((s) => s.visualPhase === "s2-circle-intro");
  const seg114Meta = segmentTimings?.find((s) => s.visualPhase === "s2-div-114-360");
  const seg6236Meta = segmentTimings?.find((s) => s.visualPhase === "s2-div-6236");

  const s2IntroWords = segIntroMeta?.wordTimings;
  const rS2SweepStart = findWordRatioInTimings(
    s2IntroWords,
    ["çemberin", "cemberin", "çevresine", "cevresine"],
    0.22,
    0,
    false
  );
  const rS2SweepEnd = Math.max(
    rS2SweepStart + 0.16,
    findWordRatioInTimings(
      s2IntroWords,
      ["yapacağız", "yapacagiz", "ölçümler", "olcumler"],
      0.54,
      0,
      true
    )
  );
  const rS2DiamStart = findWordRatioInTimings(
    s2IntroWords,
    ["çapına", "capina", "çap"],
    0.37,
    0,
    false
  );
  const rS2DiamEnd = Math.max(rS2DiamStart + 0.10, rS2SweepEnd);

  const s2_114Words = seg114Meta?.wordTimings;
  const idxS2_114 = findWordIdxInTimings(
    s2_114Words,
    ["114", "yüz", "yuz", "on", "dört", "dort"],
    1
  );
  const rS2_114 = Math.max(
    0.08,
    getWordRatioInTimings(s2_114Words, idxS2_114, 0.14, false)
  );
  const idxS2_360 = findWordIdxInTimings(
    s2_114Words,
    ["360", "altmış", "altmis", "üç", "uc"],
    Math.max(3, idxS2_114 + 2)
  );
  const rS2_360 = Math.max(
    rS2_114 + 0.24,
    getWordRatioInTimings(s2_114Words, idxS2_360, 0.50, false)
  );

  const s2_6236Words = seg6236Meta?.wordTimings;
  const rS2_6236 = Math.max(
    0.14,
    findWordRatioInTimings(s2_6236Words, ["6236", "bin", "altı", "alti"], 0.34, 2, false)
  );

  // --- ÇEMBER KATMANI (Metre analojisi sırasında geçici olarak iyice bulanık görünür) ---
  {
    const slot360Start = Math.max(0.36, rS2_360 - 0.04);
    const slot360 = clamp01((p114_360 - slot360Start) / Math.max(0.18, 1 - slot360Start));

    const segIntroSpan = Math.max(0.02, segIntro.endProgress - segIntro.startProgress);
    const sweepCompleteP = segIntro.startProgress + segIntroSpan * rS2SweepEnd;
    const shrinkDurP = Math.max(0.01, 3.6 / effectiveSceneDur);
    const shrinkT =
      p <= sweepCompleteP
        ? 0
        : easeInOutCubic(clamp01((p - sweepCompleteP) / shrinkDurP));
    const introExpandT = 1 - shrinkT;

    // 1) İlk çizimde 3x büyük çentikler ve 19'un katı rakamların kadraja sığması için hafif uzak açıyla başlar;
    //    çember 360°'ye tamamlandıktan sonraki 3,6 saniyede yavaşça 1/3 ölçeğine (1x) yaklaşır
    const introZoomWeight = introExpandT;

    // 2) Çember birimleri (114, 360, 6236) sahneye getirilirken rakamlara odaklanılıp uzaklaşılır
    let stackZoomWeight = 0;
    if (p >= seg114_360.startProgress && p < segRuler.startProgress) {
      const zoomIn114 = easeInOutCubic(clamp01(p114_360 / 0.22));
      const dipFor360 =
        p < seg6236.startProgress
          ? 0.42 * Math.sin(Math.PI * clamp01((slot360 - 0.04) / 0.68))
          : 0;
      const boost6236 =
        p >= seg6236.startProgress && p < segSummary.startProgress
          ? 0.14 * easeOutCubic(clamp01((p6236 - Math.max(0.18, rS2_6236 - 0.10)) / 0.35))
          : 0;
      const zoomOutDone =
        p >= segSummary.startProgress
          ? easeInOutCubic(clamp01(pSummary / 0.42))
          : 0;
      stackZoomWeight = clamp01((zoomIn114 - dipFor360 + boost6236) * (1 - zoomOutDone));
    }

    const camZoom = 1 - 0.05 * introZoomWeight + 0.78 * stackZoomWeight;
    const camFocusX = cx;
    const camFocusY = circleCy - circleR * 0.52 * stackZoomWeight;

    ctx.save();
    ctx.globalAlpha = circleOpacity;
    if (stackZoomWeight > 0.01) {
      ctx.beginPath();
      ctx.rect(0, 222, 1080, 1698);
      ctx.clip();
    }
    ctx.translate(cx, circleCy);
    ctx.scale(camZoom, camZoom);
    ctx.translate(-camFocusX, -camFocusY);

    // Çevre çizimi: "Kur'an'ın tüm sure ve ayetlerini bir çemberin hem çevresine..." (kelime zamanlamasına senkron)
    const sweepT =
      pIntro < rS2SweepStart
        ? 0
        : p < seg114_360.startProgress
          ? easeInOutCubic(
              clamp01((pIntro - rS2SweepStart) / Math.max(0.08, rS2SweepEnd - rS2SweepStart))
            )
          : 1;

    // 114 birimlik ilk yarı ve 360 birimlik ikinci yarı ("aynı zamanda 360 birimle de ifade edebiliriz")
    const sweep360T =
      p >= seg114_360.startProgress
        ? p < seg6236.startProgress
          ? easeInOutCubic(
              clamp01((p114_360 - slot360Start) / Math.max(0.18, 0.96 - slot360Start))
            )
          : 1
        : 0;
    const blueCircleFade =
      p < seg114_360.startProgress
        ? 0
        : p < seg6236.startProgress
          ? slot360 < 0.76
            ? 1
            : 1 - easeInOutCubic(clamp01((slot360 - 0.76) / 0.22))
          : 0;

    if (sweep360T > 0.005) {
      drawCircumference360BlueTicksAndNumbers(
        ctx,
        cx,
        circleCy,
        circleR,
        sweep360T,
        1,
        "ticks"
      );
    }

    // 114 Birim Çemberi (ana dış çember — açık gri)
    const visible114 = sweepT > 0.002 ? Math.max(1, Math.round(114 * sweepT)) : 0;
    if (sweepT > 0.002) {
      ctx.strokeStyle = "rgba(203, 213, 225, 0.84)";
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(cx, circleCy, circleR, 0, -Math.PI * 2 * sweepT, true);
      ctx.stroke();

      drawCircumference114TicksAndNumbers(
        ctx,
        cx,
        circleCy,
        circleR,
        visible114,
        1,
        false,
        1,
        introExpandT,
        introExpandT,
        sweepT < 0.995,
        "ticks"
      );
    }

    // 360 ölçeğinden söz edilirken beyaz parlayarak yeniden çizilen çember; animasyon bitince söner
    if (sweep360T > 0.005 && blueCircleFade > 0.01) {
      ctx.save();
      ctx.globalAlpha = circleOpacity * blueCircleFade * 0.72;
      ctx.strokeStyle = "#FFFFFF";
      ctx.shadowColor = "rgba(255, 255, 255, 0.75)";
      ctx.shadowBlur = 14;
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      ctx.arc(cx, circleCy, circleR, 0, -Math.PI * 2 * sweep360T, true);
      ctx.stroke();
      ctx.restore();
    }

    if (sweep360T > 0.005) {
      drawCircumference360BlueTicksAndNumbers(
        ctx,
        cx,
        circleCy,
        circleR,
        sweep360T,
        1,
        "numbers"
      );
    }
    if (sweepT > 0.002) {
      drawCircumference114TicksAndNumbers(
        ctx,
        cx,
        circleCy,
        circleR,
        visible114,
        1,
        false,
        1,
        introExpandT,
        introExpandT,
        sweepT < 0.995,
        "numbers"
      );
    }

    // Yatay çap + merkez dikey küçük çentik ("hem de çapına yerleştirerek")
    const diamT =
      p < segIntro.endProgress
        ? easeOutCubic(
            clamp01((pIntro - rS2DiamStart) / Math.max(0.08, rS2DiamEnd - rS2DiamStart))
          )
        : 1;
    if (diamT > 0.01) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.72)";
      ctx.lineWidth = 3.6;
      ctx.beginPath();
      ctx.moveTo(cx + circleR, circleCy);
      ctx.lineTo(lerp(cx + circleR, cx - circleR, diamT), circleCy);
      ctx.stroke();

      if (diamT >= 0.5) {
        ctx.save();
        ctx.globalAlpha = circleOpacity * clamp01((diamT - 0.5) / 0.15);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(cx, circleCy - 10);
        ctx.lineTo(cx, circleCy + 10);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 0° başlangıç noktası sağda
    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.beginPath();
    ctx.arc(cx + circleR, circleCy, lerp(7, 9, easeOutCubic(clamp01(pIntro / 0.14))), 0, Math.PI * 2);
    ctx.fill();

    // 1) 114 ve 360 BİRİM görünürlük zamanlamaları (seslendirmeyle senkron)
    const label114Alpha =
      p >= seg114_360.startProgress
        ? p < seg6236.startProgress
          ? easeOutCubic(clamp01((p114_360 - Math.max(0.06, rS2_114 - 0.04)) / 0.22))
          : 1
        : 0;

    const label30Alpha =
      p >= seg114_360.startProgress
        ? p < seg6236.startProgress
          ? easeOutCubic(clamp01((p114_360 - rS2_360) / 0.22))
          : 1
        : 0;

    // 2) RAKAMSIZ 6236 KÜÇÜK ÇENTİK (s2-div-6236 — "6236 alt birimle" söylenirken belirir)
    const ticks6236Start = Math.max(0.08, rS2_6236 - 0.16);
    const ticks6236T =
      p >= seg6236.startProgress
        ? p < segSummary.startProgress
          ? easeInOutCubic(clamp01((p6236 - ticks6236Start) / 0.46))
          : 1
        : 0;
    const label6236Alpha =
      p >= seg6236.startProgress
        ? p < segSummary.startProgress
          ? easeOutCubic(clamp01((p6236 - Math.max(0.14, rS2_6236 - 0.04)) / 0.26))
          : 1
        : 0;

    if (ticks6236T > 0.01) {
      ctx.save();
      ctx.strokeStyle = SEKAR_COLORS.turquoise;
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      ctx.setLineDash([0.5, 5.2]);
      ctx.beginPath();
      ctx.arc(cx, circleCy, circleR + 4, 0, -Math.PI * 2 * ticks6236T, true);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (diamT > 0.85) {
      drawDiameterAxisTicksAndLabels(ctx, cx, circleCy, circleR, {
        showTicks: false,
        tickHalfLen: 3.5,
        tickColor: SEKAR_COLORS.turquoise,
        tickWidth: 1.4,
        labelAlpha114: 0,
        labelAlpha6236: 0,
      });
    }

    // Çember birimleri 90° konumunda (üst merkezde) 114 / 360 / 6236 olarak alt alta (1.5x punto, sağa kaydırılmış)
    drawStackedCircleAndAxisUnits(ctx, cx, circleCy, circleR, {
      circAlpha114: label114Alpha * 0.96,
      circAlpha360: label30Alpha * 0.96,
      circAlpha6236: label6236Alpha * 0.96,
      circLabel114: "114 birim",
      circLabel360: "360 birim",
      circLabel6236: "6236 birim",
      axisAlpha114: 0,
      axisAlpha360: 0,
      axisAlpha6236: 0,
      circOffsetX: 28,
      circTopRatio: 0.72,
      fontPx: 37,
    });

    ctx.restore();
  }

  // --- CETVEL ANALOJİSİ KATMANI:
  //     Yalnızca rakamlar ve çentiklerden oluşan opak cetvel; 2 saniye bekletildikten sonra kaybolur ---
  if (rulerAlpha > 0.01) {
    ctx.save();
    ctx.fillStyle = `rgba(6, 9, 15, ${(0.82 * rulerAlpha).toFixed(3)})`;
    ctx.fillRect(0, 0, 1080, 1920);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = rulerAlpha;

    const zoomCmT = easeInOutCubic(clamp01((rulerSlotP - 0.16) / 0.18));
    const zoomMmT = easeInOutCubic(clamp01((rulerSlotP - 0.42) / 0.18));

    // Görünüm penceresi:
    // 1) 30 cm cetvel (-0.6 .. 30.6 cm)
    // 2) 3–4 santimetrelik alan (0, 1, 2, 3, 4 cm çentik ve rakamlarıyla: -0.22 .. 4.15 cm)
    // 3) 1 santimetrelik alana odaklanma (1..2 cm merkezde: 0.86 .. 2.14 cm, 100 küçük çentik ve 10'ar birimde numaralar)
    const startCm = lerp(lerp(-0.6, -0.22, zoomCmT), 0.86, zoomMmT);
    const endCm = lerp(lerp(30.6, 4.15, zoomCmT), 2.14, zoomMmT);
    const spanCm = Math.max(0.5, endCm - startCm);

    const viewLeft = lerp(60, -40, zoomCmT);
    const viewRight = lerp(1020, 1120, zoomCmT);
    const viewW = viewRight - viewLeft;
    const pxPerCm = viewW / spanCm;
    const cmToX = (cmVal: number) => viewLeft + (cmVal - startCm) * pxPerCm;

    const rulerH = lerp(lerp(132, 224, zoomCmT), 278, zoomMmT);
    const rulerY = circleCy - rulerH / 2;

    const physLeftX = cmToX(-0.6);
    const physRightX = cmToX(30.6);
    const drawLeft = Math.max(-16, physLeftX);
    const drawRight = Math.min(1096, physRightX);
    const drawW = Math.max(40, drawRight - drawLeft);

    // Tamamen opak, şeffaf olmayan cetvel gövdesi
    const cornerR = lerp(14, 0, clamp01(zoomCmT * 1.4));
    const bodyGrad = ctx.createLinearGradient(0, rulerY, 0, rulerY + rulerH);
    bodyGrad.addColorStop(0, "#2D3A4F");
    bodyGrad.addColorStop(0.5, "#212C3E");
    bodyGrad.addColorStop(1, "#182132");

    ctx.save();
    ctx.fillStyle = bodyGrad;
    ctx.strokeStyle = SEKAR_COLORS.goldNeon;
    ctx.lineWidth = lerp(3.2, 4.4, zoomCmT);
    ctx.beginPath();
    ctx.roundRect(drawLeft, rulerY, drawW, rulerH, cornerR);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.roundRect(
      drawLeft + 2,
      rulerY + 2,
      drawW - 4,
      rulerH - 4,
      Math.max(0, cornerR - 2)
    );
    ctx.clip();

    const firstCm = Math.max(0, Math.floor(startCm) - 1);
    const lastCm = Math.min(30, Math.ceil(endCm) + 1);

    // 1) 3–4 santim görünümünde her cm içindeki 10 alt çentik (mm)
    const subCmFade =
      easeOutCubic(clamp01((zoomCmT - 0.35) / 0.45)) *
      (1 - easeInOutCubic(clamp01((zoomMmT - 0.12) / 0.32)));
    if (subCmFade > 0.02) {
      ctx.save();
      ctx.globalAlpha = rulerAlpha * subCmFade;
      for (let c = firstCm; c < lastCm; c++) {
        for (let m = 1; m <= 9; m++) {
          const mx = cmToX(c + m * 0.1);
          if (mx < drawLeft - 4 || mx > drawRight + 4) continue;
          const isHalf = m === 5;
          ctx.strokeStyle = isHalf ? "#7DD3FC" : "rgba(56, 189, 248, 0.8)";
          ctx.lineWidth = isHalf ? 2.6 : 1.7;
          ctx.beginPath();
          ctx.moveTo(mx, rulerY);
          ctx.lineTo(mx, rulerY + (isHalf ? 54 : 34));
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 2) 1 santimetrelik alana (1..2 cm) odaklanıldığında 100 milimetreyi temsil eden küçük çentikler
    //    ve her 10 birimde bir uzun çentik + numaralar (0, 10, 20, ..., 90, 100)
    const microFade = easeOutCubic(clamp01((zoomMmT - 0.18) / 0.45));
    if (microFade > 0.02) {
      ctx.save();
      ctx.globalAlpha = rulerAlpha * microFade;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const majorTickLen = 62;
      const minorTickLen = 28;

      // Görünür aralıktaki 100'lü alt bölünüm (1 cm = 100 birim)
      for (let k = -20; k <= 120; k++) {
        const cmVal = 1.0 + k * 0.01;
        const mx = cmToX(cmVal);
        if (mx < drawLeft - 8 || mx > drawRight + 8) continue;

        const isTen = ((k % 10) + 10) % 10 === 0;
        const isBoundary = k === 0 || k === 100;

        if (!isBoundary) {
          ctx.strokeStyle = isTen ? "#7DD3FC" : "rgba(56, 189, 248, 0.72)";
          ctx.lineWidth = isTen ? 2.8 : 1.5;
          ctx.beginPath();
          ctx.moveTo(mx, rulerY);
          ctx.lineTo(mx, rulerY + (isTen ? majorTickLen : minorTickLen));
          ctx.stroke();
        }

        if (isTen && k >= 0 && k <= 100) {
          const labelX = k === 0 ? mx + 18 : k === 100 ? mx - 26 : mx;
          const labelY = rulerY + majorTickLen + 26;
          ctx.fillStyle = k === 50 ? "#BAE6FD" : "#7DD3FC";
          ctx.font = `700 ${k === 50 ? 24 : 22}px "IBM Plex Mono", monospace`;
          ctx.fillText(String(k), labelX, labelY);
        }
      }
      ctx.restore();
    }

    // 3) Santimetre çentikleri ve rakamları (0..4 cm ve 1..2 cm sınırları)
    const singleCmNumFade = clamp01((pxPerCm - 60) / 65);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let c = firstCm; c <= lastCm; c++) {
      const tx = cmToX(c);
      if (tx < drawLeft - 44 || tx > drawRight + 44) continue;
      const isFive = c % 5 === 0;

      const baseTickLen = isFive ? 56 : 36;
      const cmFocusLen = isFive ? 112 : 96;
      const tickLen = lerp(lerp(baseTickLen, cmFocusLen, zoomCmT), 178, zoomMmT);

      ctx.strokeStyle =
        isFive || zoomCmT > 0.35 ? SEKAR_COLORS.goldNeonLight : "#E2E8F0";
      ctx.lineWidth = isFive ? 3.4 : lerp(2.2, 4.2, zoomMmT);
      ctx.beginPath();
      ctx.moveTo(tx, rulerY);
      ctx.lineTo(tx, rulerY + tickLen);
      ctx.stroke();

      const numAlpha = isFive ? 1 : singleCmNumFade;
      if (numAlpha > 0.02) {
        ctx.save();
        ctx.globalAlpha = rulerAlpha * numAlpha;
        ctx.fillStyle =
          c >= 0 && c <= 4 && zoomCmT > 0.3 ? SEKAR_COLORS.goldNeon : "#F8FAFC";
        ctx.font = `700 ${Math.round(lerp(lerp(24, 38, zoomCmT), 42, zoomMmT))}px "IBM Plex Mono", monospace`;
        const cmLabel = zoomMmT > 0.45 ? `${c} cm` : String(c);
        ctx.fillText(cmLabel, tx, rulerY + tickLen + lerp(26, 40, zoomCmT));
        ctx.restore();
      }
    }

    ctx.restore(); // Cetvel gövdesi + kırpma bitti

    ctx.restore();
  }

  ctx.restore();
}

// ============================================================================
// SAHNE 03: Çevre ve Çap Arasındaki Sabit Doğru Orantı
// - Sahne 2'nin bitirdiği (cx, 710, r=355) çemberden silinmeden devam eder
// - Altta: "Çevre = 114 birim = 360 birim = 6236 birim"
//          "Çap = 114 birim = 360 birim = 6236 birim"
// ============================================================================
type Scene3SubSegSpan = {
  found: boolean;
  startProgress: number;
  endProgress: number;
  wordTimings?: TimedWordSpan[];
  text?: string;
};

function resolveScene3PhaseTimings(
  segmentTimings?: RenderSegmentTiming[]
): {
  propSegEndP: number;
  segScale: { startProgress: number; endProgress: number };
  segDiv: { startProgress: number; endProgress: number };
  segUnitMerge: Scene3SubSegSpan | null;
  segUnitNames: Scene3SubSegSpan | null;
} {
  const toSubSeg = (matches?: RenderSegmentTiming[]): Scene3SubSegSpan | null => {
    if (!matches || matches.length === 0) return null;
    return {
      found: true,
      startProgress: matches[0].startProgress,
      endProgress: matches[matches.length - 1].endProgress,
      wordTimings: matches[0].wordTimings,
      text: matches[0].text || matches[0].wordTimings?.map((w) => w.word).join(" "),
    };
  };

  const propSeg =
    segmentTimings?.find((s) => s.visualPhase === "s3-proportion-scale") ??
    segmentTimings?.find((s) =>
      segMatchesText(s, ["doğru orantılı", "dogru orantili", "eksen uzunluğu"])
    );
  const divSeg = segmentTimings?.find(
    (s) => s.visualPhase === "s3-axis-divisions"
  );

  const unitNamesMatches = segmentTimings?.filter(
    (s) =>
      s.visualPhase === "s3-unit-names" ||
      s.visualPhase === "s4-unit-names" ||
      segMatchesText(s, [
        "isimlerini değiştirmek",
        "isimlerini degistirmek",
        "birine sure",
        "diğerine ayet",
        "digerine ayet",
      ])
  );
  const segUnitNames = toSubSeg(unitNamesMatches);

  const propEndCandidate =
    propSeg?.endProgress ??
    divSeg?.endProgress ??
    segUnitNames?.startProgress ??
    0.9;

  const unitMergeMatches = segmentTimings?.filter((s) => {
    if (s.visualPhase === "s3-proportion-scale" || s.visualPhase === "s3-axis-divisions") {
      return false;
    }
    if (
      s.visualPhase === "s3-unit-names" ||
      s.visualPhase === "s4-unit-names" ||
      segMatchesText(s, [
        "isimlerini değiştirmek",
        "isimlerini degistirmek",
        "birine sure",
        "diğerine ayet",
        "digerine ayet",
      ])
    ) {
      return false;
    }
    if (
      s.visualPhase === "s3-unit-merge" ||
      s.visualPhase === "s4-unit-merge" ||
      s.visualPhase?.startsWith("s3-proportion-scale-ek-") ||
      segMatchesText(s, [
        "tek bir gösterimde",
        "birleştirebiliriz",
        "birlestirebiliriz",
        "birleştirme",
        "birlestirme",
      ])
    ) {
      return true;
    }
    if (propSeg && s.startProgress >= propSeg.endProgress - 0.002) {
      return !segUnitNames || s.endProgress <= segUnitNames.startProgress + 0.002;
    }
    return false;
  });
  const segUnitMerge = toSubSeg(unitMergeMatches);

  if (divSeg) {
    return {
      propSegEndP: propEndCandidate,
      segScale: propSeg ?? { startProgress: 0.0, endProgress: divSeg.startProgress },
      segDiv: divSeg,
      segUnitMerge,
      segUnitNames,
    };
  }
  const fallbackPropEnd =
    segUnitMerge?.startProgress ?? segUnitNames?.startProgress ?? 0.9;
  const baseProp = propSeg ?? { startProgress: 0.0, endProgress: fallbackPropEnd };
  const propSpan = Math.max(0.05, baseProp.endProgress - baseProp.startProgress);
  const words = propSeg?.wordTimings;
  let splitRatio = 0.25;
  let divEndRatio = 0.78;
  if (words && words.length > 0) {
    const seqScaleEnd = findWordSequenceIdxInTimings(
      words,
      [["oranda", "büyür"], ["oranda", "buyur"], "sahiptir"],
      0
    );
    const idxScaleEnd = seqScaleEnd.endIdx;
    if (idxScaleEnd >= 0) {
      splitRatio = Math.min(0.54, Math.max(0.18, words[idxScaleEnd].endRatio));
    }
    const idxBolunur = findWordIdxInTimings(
      words,
      ["bölünür", "bolunur", "edilmelidir"],
      idxScaleEnd >= 0 ? idxScaleEnd + 1 : 0
    );
    if (idxBolunur >= 0) {
      divEndRatio = Math.min(0.92, Math.max(splitRatio + 0.24, words[idxBolunur].endRatio));
    } else {
      const idxSayede = findWordIdxInTimings(
        words,
        ["sayede", "ölçekli", "olcekli"],
        idxScaleEnd >= 0 ? idxScaleEnd + 5 : 0
      );
      if (idxSayede >= 0) {
        divEndRatio = Math.min(0.92, Math.max(splitRatio + 0.24, words[idxSayede].startRatio));
      }
    }
  }
  const splitP = baseProp.startProgress + propSpan * splitRatio;
  const divEndP = baseProp.startProgress + propSpan * divEndRatio;
  return {
    propSegEndP: baseProp.endProgress,
    segScale: { startProgress: baseProp.startProgress, endProgress: splitP },
    segDiv: { startProgress: splitP, endProgress: divEndP },
    segUnitMerge,
    segUnitNames,
  };
}

function drawCircleProportionScaleScene(
  ctx: CanvasRenderingContext2D,
  cx: number,
  _cy: number,
  p: number,
  segmentTimings?: RenderSegmentTiming[],
  sceneDurationSec = 36
) {
  ctx.save();
  const effectiveSceneDur = sceneDurationSec > 0 ? sceneDurationSec : 36;
  const circleCy = 710;
  const baseR = 355;

  const {
    propSegEndP,
    segScale,
    segDiv,
    segUnitMerge,
    segUnitNames,
  } = resolveScene3PhaseTimings(segmentTimings);

  const pScale = phaseProgress(p, segScale);
  const pDiv = phaseProgress(p, segDiv);
  const postDivSpan = Math.max(0.04, propSegEndP - segDiv.endProgress);
  const postDivP =
    p >= segDiv.endProgress ? clamp01((p - segDiv.endProgress) / postDivSpan) : 0;

  let scale = 1.0;
  if (p < segScale.endProgress) {
    if (pScale < 0.34) {
      scale = lerp(1.0, 1.12, easeInOutCubic(pScale / 0.34));
    } else if (pScale < 0.72) {
      scale = lerp(1.12, 0.72, easeInOutCubic((pScale - 0.34) / 0.38));
    } else {
      scale = lerp(0.72, 1.0, easeInOutCubic((pScale - 0.72) / 0.28));
    }
  }

  const r = baseR * scale;

  // s3-axis-divisions sırasında eksen birimleri konuşulurken odaklanır;
  // son cümle ("Bu sayede çevre ile çap arasında...") ve beklemede kameradan yumuşakça uzaklaşılır
  const axisZoomIn =
    p >= segDiv.startProgress ? easeInOutCubic(clamp01(pDiv / 0.22)) : 0;
  const axisZoomOut =
    p >= segDiv.endProgress ? easeInOutCubic(clamp01((postDivP - 0.14) / 0.42)) : 0;
  const axisFocusWeight =
    p >= segDiv.startProgress && p < propSegEndP ? axisZoomIn * (1 - axisZoomOut) : 0;
  const axisCamZoom = 1 + 0.82 * axisFocusWeight;
  const axisFocusY = circleCy + r * 0.28 * axisFocusWeight;

  const speakPulseS3 = (val: number, start: number, end: number) =>
    val >= start && val <= end
      ? Math.sin(Math.PI * clamp01((val - start) / Math.max(0.001, end - start)))
      : 0;

  const pUnitMerge = segUnitMerge ? phaseProgress(p, segUnitMerge) : 0;
  const pUnitNames = segUnitNames ? phaseProgress(p, segUnitNames) : 0;
  const unitNamesStartP = segUnitNames ? segUnitNames.startProgress : 1.01;
  const mergeStartP = segUnitMerge
    ? segUnitMerge.startProgress
    : segUnitNames
      ? segUnitNames.startProgress
      : 1.01;

  const axisMergeT = segUnitMerge
    ? p >= unitNamesStartP
      ? 1
      : p >= segUnitMerge.startProgress
        ? easeInOutCubic(clamp01((pUnitMerge - 0.03) / 0.38))
        : 0
    : segUnitNames && p >= segUnitNames.startProgress
      ? 1
      : 0;
  const preMergeCircLineAlpha = segUnitMerge
    ? p < segUnitMerge.startProgress
      ? 1
      : 1 - easeOutCubic(clamp01(pUnitMerge / 0.18))
    : segUnitNames && p >= segUnitNames.startProgress
      ? 0
      : 1;
  const mergedCircLineProg = segUnitMerge
    ? p >= unitNamesStartP
      ? 1
      : p >= segUnitMerge.startProgress
        ? easeInOutCubic(clamp01((pUnitMerge - 0.43) / 0.24))
        : 0
    : segUnitNames && p >= segUnitNames.startProgress
      ? 1
      : undefined;
  const mergedAxisLineProg = segUnitMerge
    ? p >= unitNamesStartP
      ? 1
      : p >= segUnitMerge.startProgress
        ? easeInOutCubic(clamp01((pUnitMerge - 0.68) / 0.27))
        : 0
    : segUnitNames && p >= segUnitNames.startProgress
      ? 1
      : undefined;

  ctx.save();
  if (axisFocusWeight > 0.01) {
    ctx.beginPath();
    ctx.rect(0, 222, 1080, 1698);
    ctx.clip();
  }
  ctx.translate(cx, circleCy);
  ctx.scale(axisCamZoom, axisCamZoom);
  ctx.translate(-cx, -axisFocusY);

  // 360 60° çentik ve sayılar (19x çentiklerinin arkasında çentikler, hepsinin önünde rakamlar)
  const blue360Alpha = lerp(1, 0.72, easeOutCubic(clamp01(pScale / 0.25)));
  drawCircumference360BlueTicksAndNumbers(ctx, cx, circleCy, r, 1, blue360Alpha, "ticks");

  // Ana Dış Çember (Sahne 2'den açık gri renkte kesintisiz devralınır)
  ctx.strokeStyle = "rgba(203, 213, 225, 0.84)";
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(cx, circleCy, r, 0, Math.PI * 2);
  ctx.stroke();

  // Yatay Çap
  const axisActive = p >= segDiv.startProgress ? easeOutCubic(clamp01(pDiv / 0.18)) : 0;
  ctx.strokeStyle = axisActive > 0.1 ? "#CBD5E1" : "rgba(148, 163, 184, 0.72)";
  ctx.lineWidth = lerp(3.6, 4.6, axisActive);
  ctx.beginPath();
  ctx.moveTo(cx - r, circleCy);
  ctx.lineTo(cx + r, circleCy);
  ctx.stroke();

  // Çemberin merkezini işaret eden küçük dikey çentik
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.moveTo(cx, circleCy - 11);
  ctx.lineTo(cx, circleCy + 11);
  ctx.stroke();

  // Çevredeki 114 dış çentik (60x çentiklerinin önünde) ve ardından tüm rakamlar
  drawCircumference114TicksAndNumbers(ctx, cx, circleCy, r, 114, 1, false, 1, 0, undefined, false, "ticks");
  drawCircumference360BlueTicksAndNumbers(ctx, cx, circleCy, r, 1, blue360Alpha, "numbers");
  drawCircumference114TicksAndNumbers(ctx, cx, circleCy, r, 114, 1, false, 1, 0, undefined, false, "numbers");

  const s3DotsDoneP =
    segDiv.startProgress + (segDiv.endProgress - segDiv.startProgress) * 0.90;
  const s3DotsFadeStartP = s3DotsDoneP + 1.5 / effectiveSceneDur;
  const s3DotsFadeOut =
    p <= s3DotsFadeStartP
      ? 1
      : 1 - easeInOutCubic(clamp01((p - s3DotsFadeStartP) / (0.6 / effectiveSceneDur)));

  // Çevrede 6236 noktalar bütünü hissi (eksendeki 6236 noktalarla aynı anda çevreden silinir)
  if (s3DotsFadeOut > 0.01) {
    ctx.save();
    ctx.globalAlpha = s3DotsFadeOut;
    ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.setLineDash([0.5, 5.2]);
    ctx.beginPath();
    ctx.arc(cx, circleCy, r + 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  let axisA360 = 0;
  let axisA114 = 0;
  let axisA6236 = 0;

  // Eksen ölçekleri sırasıyla:
  // 1) Önce 114 birimi (altın kısa çentikler + 19'un katları 19, 38, 57, 76, 95, 114)
  // 2) Ardından 360 birimi (çevredeki gibi daha uzun mavi çentikler + 60'ar aralıkla 60, 120, 180, 240, 300, 360)
  // 3) Sonra hızlı 6236 nokta bütünü geçişi + alt tarafta "6236 ayet" yazısı
  if (p >= segDiv.startProgress) {
    const has360Axis = pDiv >= 0.36 || p >= segDiv.endProgress;
    const sweep360Axis =
      p >= segDiv.endProgress
        ? 1
        : easeOutCubic(clamp01((pDiv - 0.36) / 0.30));
    const degPoints = [60, 120, 180, 240, 300, 360];
    const tickLen360 = 48;

    const sweep114 =
      p >= segDiv.endProgress ? 1 : easeOutCubic(clamp01((pDiv - 0.08) / 0.26));
    const visibleMinor114 = Math.floor(114 * sweep114);
    const surePoints = [19, 38, 57, 76, 95, 114];

    // 1) Çentikler (önce arkada 60x açık gri uzun/ince çentikler, önünde 19x koyu gri kalın/kısa çentikler)
    if (has360Axis) {
      ctx.save();
      for (const deg of degPoints) {
        const ratio = deg / 360;
        if (sweep360Axis + 0.01 < ratio) continue;
        const itemFade = clamp01((sweep360Axis - (ratio - 0.14)) / 0.14);
        const tx = cx - r + ratio * (2 * r);

        ctx.globalAlpha = itemFade;
        ctx.strokeStyle = "#CBD5E1";
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(tx, circleCy);
        ctx.lineTo(tx, circleCy - tickLen360);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.78)";
    ctx.lineWidth = 1.6;
    for (let i = 1; i < visibleMinor114; i++) {
      if (i % 19 === 0) continue;
      const tx = cx - r + (i / 114) * (2 * r);
      ctx.beginPath();
      ctx.moveTo(tx, circleCy);
      ctx.lineTo(tx, circleCy - 11);
      ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    for (const val of surePoints) {
      const ratio = val / 114;
      if (sweep114 + 0.01 < ratio) continue;
      const itemFade = clamp01((sweep114 - (ratio - 0.14)) / 0.14);
      const tx = cx - r + ratio * (2 * r);

      ctx.globalAlpha = itemFade;
      ctx.strokeStyle = "#64748B";
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.moveTo(tx, circleCy);
      ctx.lineTo(tx, circleCy - 18);
      ctx.stroke();
    }
    ctx.restore();

    // 2) Rakamlar tüm çentiklerin önünde: 60x gri, 19x turuncu
    if (has360Axis) {
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 20px "IBM Plex Mono", monospace';
      ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
      ctx.lineWidth = 4.0;
      ctx.lineJoin = "round";
      for (const deg of degPoints) {
        const ratio = deg / 360;
        if (sweep360Axis + 0.01 < ratio) continue;
        const itemFade = clamp01((sweep360Axis - (ratio - 0.14)) / 0.14);
        const tx = cx - r + ratio * (2 * r);
        const labelX = deg === 360 ? tx - 20 : tx;
        const labelY = circleCy - tickLen360 - 18;
        ctx.globalAlpha = itemFade;
        ctx.strokeText(String(deg), labelX, labelY);
        ctx.fillStyle = "#94A3B8";
        ctx.fillText(String(deg), labelX, labelY);
      }
      ctx.restore();
      axisA360 =
        p >= segDiv.endProgress ? 1 : easeOutCubic(clamp01((pDiv - 0.44) / 0.2));
    }

    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = '700 18px "IBM Plex Mono", monospace';
    ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
    ctx.lineWidth = 4.0;
    ctx.lineJoin = "round";
    for (const val of surePoints) {
      const ratio = val / 114;
      if (sweep114 + 0.01 < ratio) continue;
      const itemFade = clamp01((sweep114 - (ratio - 0.14)) / 0.14);
      const tx = cx - r + ratio * (2 * r);
      const labelX = val === 114 ? tx - 18 : tx;
      const labelY = circleCy - 34;
      ctx.globalAlpha = itemFade;
      ctx.strokeText(String(val), labelX, labelY);
      ctx.fillStyle = SEKAR_COLORS.orange2938Light;
      ctx.fillText(String(val), labelX, labelY);
    }
    ctx.restore();
    axisA114 =
      p >= segDiv.endProgress ? 1 : easeOutCubic(clamp01((pDiv - 0.14) / 0.18));

    // 3) Hızlı 6236 nokta bütünü gösterimi (ilk gösterimden kısa süre sonra yumuşakça kalkar)
    if (pDiv >= 0.68 || p >= segDiv.endProgress) {
      const fast6236 =
        p >= segDiv.endProgress
          ? 1
          : easeOutCubic(clamp01((pDiv - 0.68) / 0.22));

      if (s3DotsFadeOut > 0.01) {
        const dotEndX = lerp(cx - r + 4, cx + r - 4, fast6236);
        const dotY = circleCy + 6;

        ctx.save();
        ctx.globalAlpha = s3DotsFadeOut;
        ctx.strokeStyle = "#7DD3FC";
        ctx.lineWidth = 2.6;
        ctx.lineCap = "round";
        ctx.setLineDash([0.5, 4.8]);
        ctx.beginPath();
        ctx.moveTo(cx - r + 4, dotY);
        ctx.lineTo(dotEndX, dotY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      const ayetLabelAlpha =
        p >= segDiv.endProgress
          ? 1
          : easeOutCubic(clamp01((pDiv - 0.74) / 0.18));
      axisA6236 = ayetLabelAlpha;
    }
  }

  // Çember birimleri 90° konumunda alt alta (114, 360, 6236),
  // Eksen birimleri ise merkez noktanın altında alt alta (114, 360, 6236);
  // Bölüm 02'de tek çatı altında birleşir ve Bölüm 03'te ("birim") -> ("sure", "derece", "ayet") dönüşür
  let unitLbl114 = "114 birim";
  let unitLbl360 = "360 birim";
  let unitLbl6236 = "6236 birim";
  let uAlpha114 = 1;
  let uAlpha360 = 1;
  let uAlpha6236 = 1;
  let uGlow114 = 0;
  let uGlow360 = 0;
  let uGlow6236 = 0;

  if (segUnitNames && p >= segUnitNames.startProgress) {
    const typeUnitWord = (prog: number, word: string) => {
      const count = Math.floor(prog * word.length + 0.001);
      if (prog >= 0.999) return word;
      if (count <= 0) return prog > 0.01 ? "│" : "";
      return `${word.slice(0, count)}│`;
    };
    const unitWords =
      segUnitNames.wordTimings && segUnitNames.wordTimings.length > 0
        ? segUnitNames.wordTimings
        : buildEstimatedWordTimings(segUnitNames.text);
    const rUnitFadeStart = findWordRatioInTimings(
      unitWords,
      ["değiştirmek", "degistirmek", "isimlerini"],
      0.20,
      2
    );
    const rUnitSure = findWordRatioInTimings(unitWords, ["sure"], 0.56, 6);
    const rUnitAyet = findWordRatioInTimings(unitWords, ["ayet"], 0.72, 8);
    const rUnitDerece = findWordRatioInTimings(
      unitWords,
      ["derece"],
      lerp(rUnitSure + 0.10, rUnitAyet - 0.04, 0.25),
      6
    );
    const rUnitClearEnd = Math.min(rUnitSure - 0.03, Math.max(rUnitFadeStart + 0.14, 0.34));
    const rUnitSureStart = Math.max(rUnitClearEnd, rUnitSure - 0.03);
    const rUnitDereceStart = Math.max(rUnitSureStart + 0.05, rUnitDerece - 0.03);
    const rUnitAyetStart = Math.min(0.84, Math.max(rUnitDereceStart + 0.05, rUnitAyet - 0.03));

    if (pUnitNames < rUnitClearEnd) {
      const fadeAt = Math.max(0.08, rUnitFadeStart - 0.02);
      const fadeBirim =
        pUnitNames < fadeAt
          ? 1
          : 1 -
            easeInOutCubic(
              clamp01((pUnitNames - fadeAt) / Math.max(0.08, rUnitClearEnd - fadeAt))
            );
      const glowBirim =
        pUnitNames <= rUnitClearEnd
          ? speakPulseS3(pUnitNames, Math.max(0.02, rUnitFadeStart - 0.12), rUnitClearEnd)
          : 0;
      uAlpha114 = fadeBirim;
      uAlpha360 = fadeBirim;
      uAlpha6236 = fadeBirim;
      uGlow114 = glowBirim;
      uGlow360 = glowBirim;
      uGlow6236 = glowBirim;
    } else {
      const tSure = clamp01((pUnitNames - rUnitSureStart) / 0.11);
      const tDerece = clamp01((pUnitNames - rUnitDereceStart) / 0.10);
      const ayetDur = Math.max(0.05, Math.min(0.11, 0.96 - rUnitAyetStart));
      const tAyet = clamp01((pUnitNames - rUnitAyetStart) / ayetDur);

      unitLbl114 = `114 ${typeUnitWord(tSure, "sure")}`;
      unitLbl360 = `360 ${typeUnitWord(tDerece, "derece")}`;
      unitLbl6236 = `6236 ${typeUnitWord(tAyet, "ayet")}`;

      uAlpha114 = tSure > 0.01 ? 1 : 0;
      uAlpha360 = tDerece > 0.01 ? 1 : 0;
      uAlpha6236 = tAyet > 0.01 ? 1 : 0;

      uGlow114 = speakPulseS3(tSure, 0.05, 0.95) * 0.45;
      uGlow360 = speakPulseS3(tDerece, 0.05, 0.95) * 0.45;
      uGlow6236 = speakPulseS3(tAyet, 0.05, 0.95) * 0.45;
    }
  }

  drawStackedCircleAndAxisUnits(ctx, cx, circleCy, r, {
    circAlpha114: 0.96,
    circAlpha360: 0.96,
    circAlpha6236: 0.96,
    circLabel114: unitLbl114,
    circLabel360: unitLbl360,
    circLabel6236: unitLbl6236,
    axisAlpha114: axisA114,
    axisAlpha360: axisA360,
    axisAlpha6236: axisA6236,
    axisLabel114: unitLbl114,
    axisLabel360: unitLbl360,
    axisLabel6236: unitLbl6236,
    fixedUnitCol: true,
    unitAlpha114: uAlpha114,
    unitAlpha360: uAlpha360,
    unitAlpha6236: uAlpha6236,
    unitGlow114: uGlow114,
    unitGlow360: uGlow360,
    unitGlow6236: uGlow6236,
    circOffsetX: 28 * Math.max(0.82, scale),
    circTopRatio: 0.72,
    fontPx: Math.round(lerp(37, 34, axisMergeT) * Math.max(0.82, scale)),
    axisMergeT,
    preMergeCircLineAlpha,
    mergedCircLineProg,
    mergedAxisLineProg,
  });

  // 0° başlangıç noktası (sağda)
  ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
  ctx.beginPath();
  ctx.arc(cx + r, circleCy, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const propSegMeta = segmentTimings?.find(
    (s) => s.visualPhase === "s3-proportion-scale"
  );
  const propWords = propSegMeta?.wordTimings;
  const propWordsAfterDiv = findWordIdxInTimings(
    propWords,
    ["sayede", "ölçekli", "olcekli"],
    Math.max(0, findWordIdxInTimings(propWords, ["bölünür", "bolunur", "edilmelidir"], 0) + 1)
  );
  const propWordsBaseP = propSegMeta?.startProgress ?? 0;
  const propWordsSpanP = Math.max(
    0.05,
    (propSegMeta?.endProgress ?? propSegEndP) - propWordsBaseP
  );
  const wordPFromIdx = (idx: number, fallbackP: number, useEnd = false) => {
    if (!propWords || idx < 0 || idx >= propWords.length) return fallbackP;
    return propWordsBaseP + propWordsSpanP * (useEnd ? propWords[idx].endRatio : propWords[idx].startRatio);
  };
  const idxS3Cevre2 =
    propWordsAfterDiv >= 0
      ? findWordIdxInTimings(propWords, ["çevre", "cevre"], propWordsAfterDiv)
      : -1;
  const idxS3Cap2 =
    propWordsAfterDiv >= 0
      ? findWordIdxInTimings(
          propWords,
          ["çap", "cap"],
          Math.max(propWordsAfterDiv, idxS3Cevre2 >= 0 ? idxS3Cevre2 + 1 : propWordsAfterDiv)
        )
      : -1;
  const idxS3Olcekli =
    propWordsAfterDiv >= 0
      ? findWordIdxInTimings(propWords, ["ölçekli", "olcekli", "ölçümler", "olcumler"], propWordsAfterDiv)
      : -1;
  const inB01PostDiv = p >= segDiv.endProgress && p < propSegEndP;
  const s3CevrePulse = inB01PostDiv
    ? pulseWindow(
        p,
        wordPFromIdx(idxS3Cevre2, segDiv.endProgress + postDivSpan * 0.14) - 0.01,
        wordPFromIdx(idxS3Cevre2, segDiv.endProgress + postDivSpan * 0.34, true) + 0.03
      )
    : 0;
  const s3CapPulse = inB01PostDiv
    ? pulseWindow(
        p,
        wordPFromIdx(idxS3Cap2, segDiv.endProgress + postDivSpan * 0.34) - 0.01,
        wordPFromIdx(idxS3Cap2, segDiv.endProgress + postDivSpan * 0.56, true) + 0.03
      )
    : 0;
  const s3MeasureGlow = inB01PostDiv
    ? pulseWindow(
        p,
        wordPFromIdx(idxS3Olcekli, segDiv.endProgress + postDivSpan * 0.45) - 0.01,
        Math.min(propSegEndP - 0.01, segDiv.endProgress + postDivSpan * 0.86)
      )
    : 0;

  // Çember altında yalnızca temiz birim eşitlikleri (Bölüm 02 birleştirme sırasında sönümlenir)
  const infoY = 1410;
  ctx.font = '700 32px "IBM Plex Mono", monospace';
  const eqRightExpr = "= 114 birim = 360 birim = 6236 birim";
  const eqSpaceW = ctx.measureText(" ").width;
  const row1TotalW =
    ctx.measureText("Çevre").width + eqSpaceW + ctx.measureText(eqRightExpr).width;
  const eqStartX =
    cx - row1TotalW / 2 + ctx.measureText("Çevre").width + eqSpaceW;
  const labelRightX = eqStartX - eqSpaceW;

  const eqMergeFadeDurP = segUnitMerge
    ? Math.max(0.01, (segUnitMerge.endProgress - segUnitMerge.startProgress) * 0.36)
    : 0.06;
  const eqMergeFadeOut =
    p < mergeStartP
      ? 1
      : 1 - easeOutCubic(clamp01((p - mergeStartP) / eqMergeFadeDurP));

  const showCevreEq =
    (p >= segDiv.startProgress ? 1 : easeOutCubic(clamp01((pScale - 0.38) / 0.18))) *
    eqMergeFadeOut;
  const showCapEq =
    (p >= segDiv.startProgress ? easeOutCubic(clamp01((pDiv - 0.16) / 0.24)) : 0) *
    eqMergeFadeOut;

  if (showCevreEq > 0.01) {
    ctx.save();
    ctx.globalAlpha = showCevreEq;
    const cevreHighlight = Math.max(s3CevrePulse, s3MeasureGlow * 0.45);
    if (cevreHighlight > 0.01) {
      ctx.shadowColor = `rgba(253, 230, 138, ${(0.85 * cevreHighlight).toFixed(2)})`;
      ctx.shadowBlur = 18 * cevreHighlight;
    }
    ctx.textAlign = "right";
    ctx.fillStyle =
      cevreHighlight > 0.01
        ? lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", 0.55 * cevreHighlight)
        : SEKAR_COLORS.goldNeonLight;
    ctx.fillText("Çevre", labelRightX, infoY);
    ctx.textAlign = "left";
    ctx.fillText(eqRightExpr, eqStartX, infoY);
    ctx.restore();
  }

  if (showCapEq > 0.01) {
    ctx.save();
    ctx.globalAlpha = showCapEq;
    const capHighlight = Math.max(s3CapPulse, s3MeasureGlow * 0.45);
    if (capHighlight > 0.01) {
      ctx.shadowColor = `rgba(45, 212, 191, ${(0.85 * capHighlight).toFixed(2)})`;
      ctx.shadowBlur = 18 * capHighlight;
    }
    ctx.textAlign = "right";
    ctx.fillStyle =
      capHighlight > 0.01
        ? lerpColorHex(SEKAR_COLORS.turquoise, "#FFFFFF", 0.55 * capHighlight)
        : SEKAR_COLORS.turquoise;
    ctx.fillText("Çap", labelRightX, infoY + 60);
    ctx.textAlign = "left";
    ctx.fillText(eqRightExpr, eqStartX, infoY + 60);
    ctx.restore();
  }

  ctx.restore();
}

// ============================================================================
// ============================================================================
// SAHNE 04: Dikey Çubuklardan Oluşan 6236 Nüzul Grafiği -> Çembere Kopya Taşımaları -> Çevreden Eksene Taşıma
// - Seslendirme transkriptiyle segment bazlı tam senkronizasyon
// - 3118, 2938 ve 3298 seslendirildikleri anda dilimli bardan çevreye kayar ve çevreye odaklanılır
// - Ardından eksen numaraları (3118, 2938, 3298) çevredeki konumlarından doğup eksen çentiklerine kayar
// - Yayların merkeze taşınıp bükülmesi Sahne 05 (Çap Karşılıkları ve Merkezde 360 İç Çemberi) bölümünde başlar
// ============================================================================
function resolveScene4SplitTimings(
  segmentTimings?: RenderSegmentTiming[]
) {
  const findSeg = (needles: string[], phase: string) => {
    const byPhase = segmentTimings?.filter((s) => s.visualPhase === phase);
    if (byPhase && byPhase.length > 0) return byPhase;
    const byText = segmentTimings?.filter((s) => segMatchesText(s, needles));
    return byText && byText.length > 0 ? byText : undefined;
  };

  const barMatches = findSeg(["nüzul sırasına", "nuzul sirasina"], "s4-single-bar");
  const segBar = barMatches
    ? {
        startProgress: barMatches[0].startProgress,
        endProgress: barMatches[barMatches.length - 1].endProgress,
        wordTimings: barMatches[0].wordTimings,
      }
    : { startProgress: 0.0, endProgress: 0.12, wordTimings: undefined };

  const mark180Matches = findSeg(
    ["rakamlardan oluştuğuna", "rakamlardan olusur", "yüzseksenbirim", "eşit uzaklık"],
    "s4-mark-180-equal"
  );
  const segMark180 = mark180Matches
    ? {
        startProgress: mark180Matches[0].startProgress,
        endProgress: mark180Matches[mark180Matches.length - 1].endProgress,
        wordTimings: mark180Matches[0].wordTimings,
      }
    : { startProgress: 0.25, endProgress: 0.36, wordTimings: undefined };

  const splitMatches = findSeg(
    ["elliyedişer", "elli yedişer", "iki cüze"],
    "s4-bar-split-halves"
  );
  const mark2938Matches = segmentTimings?.filter(
    (s) => s.visualPhase === "s4-mark-2938"
  );
  const mark3298Matches = segmentTimings?.filter(
    (s) => s.visualPhase === "s4-mark-3298"
  );

  if (
    mark2938Matches &&
    mark2938Matches.length > 0 &&
    mark3298Matches &&
    mark3298Matches.length > 0
  ) {
    return {
      segBar,
      segSplitHalves:
        splitMatches && splitMatches.length > 0
          ? {
              startProgress: splitMatches[0].startProgress,
              endProgress: splitMatches[splitMatches.length - 1].endProgress,
            }
          : {
              startProgress: segBar.endProgress,
              endProgress: mark2938Matches[0].startProgress,
            },
      segMark2938: {
        startProgress: mark2938Matches[0].startProgress,
        endProgress: mark2938Matches[mark2938Matches.length - 1].endProgress,
      },
      segMark3298: {
        startProgress: mark3298Matches[0].startProgress,
        endProgress: mark3298Matches[mark3298Matches.length - 1].endProgress,
      },
      segMark180,
      hasExplicitSplitMarks: true,
      slide2938DurRatio: 0.42,
      slide3298DurRatio: 0.34,
    };
  }

  const splitStart =
    splitMatches && splitMatches.length > 0
      ? splitMatches[0].startProgress
      : segBar.endProgress;
  const splitEnd =
    splitMatches && splitMatches.length > 0
      ? splitMatches[splitMatches.length - 1].endProgress
      : Math.max(splitStart + 0.02, segMark180.startProgress);
  const splitSpan = Math.max(0.01, splitEnd - splitStart);

  const rawSplitText = splitMatches?.[0]?.text;
  const words =
    splitMatches?.[0]?.wordTimings && splitMatches[0].wordTimings.length > 0
      ? splitMatches[0].wordTimings
      : buildEstimatedWordTimings(
          rawSplitText ? normalizeNumbersForTts(rawSplitText) : undefined
        );
  let r2938 = 0.49;
  let r3298 = 0.79;
  let r2938End = 0.61;
  let r3298End = 0.90;

  if (words && words.length > 0) {
    const seq2938 = findWordSequenceIdxInTimings(
      words,
      [
        "2938",
        "ikibindokuzyüzotuzsekiz",
        "dokuzyüzotuzsekiz",
        ["iki", "bin", "dokuz", "yüz", "otuz", "sekiz"],
        ["iki", "bin", "dokuz"],
      ],
      6
    );
    const idx2938 = seq2938.startIdx;
    if (idx2938 >= 0) {
      r2938 = clamp01(Math.max(0.32, Math.min(0.68, words[idx2938].startRatio - 0.01)));
      r2938End =
        seq2938.endIdx >= 0
          ? clamp01(Math.max(r2938 + 0.08, words[seq2938.endIdx].endRatio))
          : r2938 + 0.12;
    } else {
      const idxCuzde1 = findWordIdxInTimings(words, ["cüzde", "cuzde"], 8);
      if (idxCuzde1 >= 0) {
        r2938 = clamp01(Math.max(0.32, Math.min(0.66, words[idxCuzde1].endRatio)));
        r2938End = r2938 + 0.12;
      }
    }

    const seq3298 = findWordSequenceIdxInTimings(
      words,
      [
        "3298",
        "üçbinikiyüzdoksansekiz",
        "ikiyüzdoksansekiz",
        ["üç", "bin", "iki", "yüz", "doksan", "sekiz"],
        ["üç", "bin", "iki"],
      ],
      Math.max(8, seq2938.endIdx >= 0 ? seq2938.endIdx + 1 : 12)
    );
    const idx3298 = seq3298.startIdx;
    if (idx3298 >= 0) {
      r3298 = clamp01(
        Math.max(r2938 + 0.14, Math.min(0.90, words[idx3298].startRatio - 0.01))
      );
      r3298End =
        seq3298.endIdx >= 0
          ? clamp01(Math.max(r3298 + 0.08, words[seq3298.endIdx].endRatio))
          : Math.min(1, r3298 + 0.11);
    } else {
      r3298 = clamp01(Math.max(r2938 + 0.22, 0.79));
      r3298End = Math.min(1, r3298 + 0.11);
    }
  }

  const slide2938DurRatio = clamp01(
    Math.max(0.30, Math.min(0.44, (r2938End - r2938) / Math.max(0.05, r3298 - r2938)))
  );
  const slide3298DurRatio = clamp01(
    Math.max(0.32, Math.min(0.46, (r3298End - r3298) / Math.max(0.05, 1.0 - r3298)))
  );

  const t2938 = splitStart + splitSpan * r2938;
  const t3298 = splitStart + splitSpan * r3298;

  return {
    segBar,
    segSplitHalves: { startProgress: splitStart, endProgress: t2938 },
    segMark2938: { startProgress: t2938, endProgress: t3298 },
    segMark3298: { startProgress: t3298, endProgress: splitEnd },
    segMark180,
    hasExplicitSplitMarks: false,
    slide2938DurRatio,
    slide3298DurRatio,
  };
}

function drawNuzulToCircleMergedScene(
  ctx: CanvasRenderingContext2D,
  cx: number,
  _cy: number,
  p: number,
  segmentTimings?: RenderSegmentTiming[],
  sceneDurationSec = 112
) {
  ctx.save();
  const effectiveSceneDur = sceneDurationSec > 0 ? sceneDurationSec : 112;

  const {
    segBar,
    segSplitHalves,
    segMark2938,
    segMark3298,
    segMark180,
    hasExplicitSplitMarks,
    slide2938DurRatio,
    slide3298DurRatio,
  } = resolveScene4SplitTimings(segmentTimings);

  const resolveS4Seg = (
    needles: string[],
    phase: string,
    fallbackStart: number,
    fallbackEnd: number,
    excludeNeedles?: string[]
  ) => {
    const byPhase = segmentTimings?.filter((s) => s.visualPhase === phase);
    if (byPhase && byPhase.length > 0) {
      const segText =
        byPhase[0].text || byPhase[0].wordTimings?.map((w) => w.word).join(" ");
      return {
        found: true,
        startProgress: byPhase[0].startProgress,
        endProgress: byPhase[byPhase.length - 1].endProgress,
        wordTimings: byPhase[0].wordTimings,
        text: segText,
      };
    }
    const byText = segmentTimings?.filter(
      (s) =>
        segMatchesText(s, needles) &&
        (!excludeNeedles || !segMatchesText(s, excludeNeedles))
    );
    if (byText && byText.length > 0) {
      const segText =
        byText[0].text || byText[0].wordTimings?.map((w) => w.word).join(" ");
      return {
        found: true,
        startProgress: byText[0].startProgress,
        endProgress: byText[byText.length - 1].endProgress,
        wordTimings: byText[0].wordTimings,
        text: segText,
      };
    }
    return {
      found: false,
      startProgress: fallbackStart,
      endProgress: fallbackEnd,
      wordTimings: undefined as TimedWordSpan[] | undefined,
      text: undefined as string | undefined,
    };
  };

  const s4SegHas = (
    seg: { text?: string; wordTimings?: TimedWordSpan[] },
    needles: string[]
  ) =>
    segMatchesText(
      {
        kind: "narrator",
        visualPhase: "",
        startProgress: 0,
        endProgress: 0,
        text: seg.text,
        wordTimings: seg.wordTimings,
      },
      needles
    );

  const segCircleIntro = resolveS4Seg(
    ["nüzul dağılımını", "nuzul dagilimini", "çemberimizin çevresine"],
    "s4-circle-intro",
    0.34,
    0.40
  );
  // Önce metne göre eşle (kullanıcı araya Bölüm 05 ekleyip Bölüm 06'ya kaydırdığında kesin doğru bölümü yakalamak için)
  const unitNamesByText = segmentTimings?.filter((s) =>
    segMatchesText(s, [
      "isimlerini değiştirmek",
      "isimlerini degistirmek",
      "birine sure",
      "diğerine ayet",
    ])
  );
  const segUnitNames =
    unitNamesByText && unitNamesByText.length > 0
      ? {
          found: true,
          startProgress: unitNamesByText[0].startProgress,
          endProgress: unitNamesByText[unitNamesByText.length - 1].endProgress,
          wordTimings: unitNamesByText[0].wordTimings,
          text:
            unitNamesByText[0].text ||
            unitNamesByText[0].wordTimings?.map((w) => w.word).join(" "),
        }
      : resolveS4Seg(
          ["isimlerini değiştirmek", "isimlerini degistirmek", "birine sure", "diğerine ayet"],
          "s4-unit-names",
          0.40,
          0.47
        );
  // Sahne 04 · Bölüm 05: Çember altındaki ve üstündeki birimlerin birleştirme animasyonu için eklenen ara bölüm
  const unitMergeMatches = segmentTimings?.filter(
    (s) =>
      s.visualPhase === "s4-unit-merge" ||
      (s.visualPhase?.startsWith("s4-circle-intro-ek-") &&
        s.startProgress < segUnitNames.startProgress + 0.002) ||
      (segCircleIntro.found &&
        segUnitNames.found &&
        s.startProgress >= segCircleIntro.endProgress - 0.002 &&
        s.endProgress <= segUnitNames.startProgress + 0.002 &&
        s.visualPhase !== "s4-circle-intro" &&
        !segMatchesText(s, [
          "isimlerini değiştirmek",
          "isimlerini degistirmek",
          "nüzul dağılımını",
          "nuzul dagilimini",
        ]))
  );
  const segUnitMerge =
    unitMergeMatches && unitMergeMatches.length > 0
      ? {
          found: true,
          startProgress: unitMergeMatches[0].startProgress,
          endProgress: unitMergeMatches[unitMergeMatches.length - 1].endProgress,
          wordTimings: unitMergeMatches[0].wordTimings,
          text:
            unitMergeMatches[0].text ||
            unitMergeMatches[0].wordTimings?.map((w) => w.word).join(" "),
        }
      : null;
  const hasExplicitMergeSeg = Boolean(segUnitMerge);
  const seg3118Lift = resolveS4Seg(
    ["orta noktayı ifade"],
    "s4-circle-3118-lift",
    segUnitNames.endProgress,
    segUnitNames.endProgress,
    ["isimlerini"]
  );
  const seg3118Land = resolveS4Seg(
    ["180 derece noktasına taşıyalım", "tam orta noktasına, yani"],
    "s4-circle-3118-land",
    seg3118Lift.endProgress,
    seg3118Lift.endProgress,
    ["isimlerini", "birine sure"]
  );
  const hasExplicit3118Segs =
    seg3118Lift.found && s4SegHas(seg3118Lift, ["orta noktayı ifade"]);

  const seg6236 = resolveS4Seg(
    ["alt birimden oluş", "alt birimden olus", "tam orta noktası da"],
    "s4-circle-6236",
    0.47,
    0.55,
    ["sıfırdan itibaren", "sifirdan itibaren"]
  );
  const seg2938_3298 = resolveS4Seg(
    ["sıfırdan itibaren", "sifirdan itibaren", "burada olur", "çemberdeki yeri"],
    "s4-circle-2938-3298",
    0.55,
    0.64
  );
  const seg180Arcs = resolveS4Seg(
    ["yay olduğunu bize", "merkez noktasına 180", "uzunlukta iki yay", "nüzul sırasındaki bu matematik"],
    "s4-circle-180-arcs",
    seg2938_3298.endProgress,
    seg2938_3298.endProgress,
    ["alt birimden", "çemberimiz 6236"]
  );
  const has180ArcsSeg = seg180Arcs.found;
  const segAxisFocus = resolveS4Seg(
    ["merkez noktası ve 180", "iç açıları 360", "360 birimlik bir çember"],
    "s4-axis-focus",
    seg180Arcs.endProgress,
    seg180Arcs.endProgress,
    ["sıfırdan itibaren", "sifirdan itibaren", "burada olur"]
  );
  const hasAxisFocusSeg = segAxisFocus.found;
  const segAxisFocusEk = resolveS4Seg(
    ["361", "ondokuzun karesi", "hesaba katarak", "arada toplam"],
    "s4-axis-focus-ek-1",
    segAxisFocus.endProgress,
    segAxisFocus.endProgress
  );
  const hasAxisFocusEkSeg = segAxisFocusEk.found;
  const segAxisSlide = resolveS4Seg(
    ["eksen üzerine taşıyıp", "çap üzerine taşıyıp", "yayların ucunu", "tam merkezde duran 360", "tek yapmamız gereken"],
    "s4-axis-slide",
    1.01,
    1.01,
    ["soldan sağa doğru", "soldan saga dogru", "çapın tam orta yeri"]
  );
  const segOutro = resolveS4Seg(
    ["mühürlenmiş", "eksik veya fazla", "nüzul tertibindeki", "ortaya çıkamazdı"],
    "s4-outro",
    0.92,
    1.0
  );
  const hasExplicitS4Outro = segOutro.found;
  const slideWords11 =
    segAxisSlide.wordTimings && segAxisSlide.wordTimings.length > 0
      ? segAxisSlide.wordTimings
      : buildEstimatedWordTimings(
          segAxisSlide.text ? normalizeNumbersForTts(segAxisSlide.text) : undefined
        );
  const rSlideNecmStart = findWordSequenceRatioInTimings(
    slideWords11,
    ["necm", ["bu", "taşıma"], "muhammed", "tekrarlayarak"],
    0.80,
    14
  );
  const s4ExitStartP = hasExplicitS4Outro
    ? segOutro.startProgress
    : segAxisSlide.found
      ? segAxisSlide.startProgress +
        Math.max(0.01, segAxisSlide.endProgress - segAxisSlide.startProgress) *
          clamp01(Math.max(0.76, Math.min(0.90, rSlideNecmStart)))
      : hasAxisFocusSeg
        ? segAxisFocus.startProgress +
          Math.max(0.01, segAxisFocus.endProgress - segAxisFocus.startProgress) * 0.88
        : 0.96;
  const s4AxisFocusEndP = segAxisSlide.found ? segAxisSlide.startProgress : s4ExitStartP;
  const s4GuardEndP = hasExplicitS4Outro ? segOutro.startProgress : 1.01;

  // Mevcut senaryoda B06 ("6236 alt birimden... 3118"), B07 ("Sıfırdan... 2938..."),
  // opsiyonel B08 Ek-1 ("üçbinikiyüzdoksansekiz de burada olur."),
  // sonraki segment ("Her iki noktanın merkez noktasına olan uzaklığı da 180 birimdir, onları da çember üzerine taşıyalım."), ardından B10/B11/B12
  const circ6236Seg =
    seg3118Lift.found && s4SegHas(seg3118Lift, ["6236", "alt birimden"])
      ? seg3118Lift
      : seg6236;
  const rimPlacementSeg =
    seg3118Land.found && s4SegHas(seg3118Land, ["sıfırdan", "sifirdan", "burada olur"])
      ? seg3118Land
      : seg2938_3298;
  const seg3298LandEkRaw = segmentTimings?.find(
    (s) =>
      s.visualPhase === "s4-circle-3118-land-ek-1" ||
      (s.startProgress >= rimPlacementSeg.endProgress - 0.002 &&
        segMatchesText(s, ["üçbinikiyüzdoksansekiz", "3298", "burada olur"]) &&
        !segMatchesText(s, ["180", "yüzseksen", "uzaklığı", "uzakligi", "sıfırdan", "sifirdan"]))
  );
  const seg3298Ek = seg3298LandEkRaw
    ? {
        found: true,
        startProgress: seg3298LandEkRaw.startProgress,
        endProgress: seg3298LandEkRaw.endProgress,
        wordTimings: seg3298LandEkRaw.wordTimings,
        text:
          seg3298LandEkRaw.text ||
          seg3298LandEkRaw.wordTimings?.map((w) => w.word).join(" "),
      }
    : null;
  const rimPlacementEndP = seg3298Ek
    ? seg3298Ek.endProgress
    : rimPlacementSeg.endProgress;

  const glideMatchSeg = segmentTimings?.find(
    (s) =>
      s.visualPhase !== "s4-axis-slide" &&
      s.visualPhase !== "s4-axis-focus" &&
      s.visualPhase !== "s4-circle-180-arcs" &&
      s.visualPhase !== "s4-circle-3118-land" &&
      s.visualPhase !== "s4-circle-3118-land-ek-1" &&
      s.startProgress >= rimPlacementEndP - 0.002 &&
      segMatchesText(s, ["180", "yüzseksen", "yüz seksen", "yuz seksen"]) &&
      segMatchesText(s, ["uzaklığı", "uzakligi", "onları", "onlari", "taşıyalım", "tasiyalim"])
  );
  const b08Candidate = glideMatchSeg
    ? {
        found: true,
        startProgress: glideMatchSeg.startProgress,
        endProgress: glideMatchSeg.endProgress,
        wordTimings: glideMatchSeg.wordTimings,
        text:
          glideMatchSeg.text ||
          glideMatchSeg.wordTimings?.map((w) => w.word).join(" "),
      }
    : null;
  const segDiameterCopyRaw = segmentTimings?.find(
    (s) =>
      s.visualPhase === "s4-circle-6236-ek-1" ||
      (s.startProgress >= rimPlacementEndP - 0.002 &&
        s.visualPhase !== "s4-circle-6236" &&
        s.visualPhase !== "s4-circle-180-arcs" &&
        s.visualPhase !== "s4-axis-focus" &&
        s.visualPhase !== "s4-axis-slide" &&
        segMatchesText(s, [
          "çapın tam orta yeri",
          "capin tam orta yeri",
          "soldan sağa doğru",
          "soldan saga dogru",
          "çevredeki birimler çap",
        ]))
  );
  const segDiameterCopySlide = segDiameterCopyRaw
    ? {
        found: true,
        startProgress: segDiameterCopyRaw.startProgress,
        endProgress: segDiameterCopyRaw.endProgress,
        wordTimings: segDiameterCopyRaw.wordTimings,
        text:
          segDiameterCopyRaw.text ||
          segDiameterCopyRaw.wordTimings?.map((w) => w.word).join(" "),
      }
    : null;
  const hasDiameterCopySlideSeg = Boolean(segDiameterCopySlide);

  const b08Is180Glide = Boolean(b08Candidate);
  const seg180Glide = b08Is180Glide
    ? b08Candidate!
    : has180ArcsSeg
      ? seg180Arcs
      : null;
  const has180GlideSeg = Boolean(seg180Glide);
  const seg180GlidePostStart =
    b08Is180Glide &&
    segDiameterCopySlide &&
    segDiameterCopySlide.startProgress > seg180Glide!.startProgress
      ? segDiameterCopySlide.startProgress
      : b08Is180Glide && has180ArcsSeg && seg180Arcs.startProgress > seg180Glide!.startProgress
        ? seg180Arcs.startProgress
        : hasAxisFocusSeg
          ? segAxisFocus.startProgress
          : segAxisSlide.startProgress;
  const slidePrimarySeg = segAxisSlide;
  const usesSplitSlideFlow = false;
  const nextAfterRimStart = seg180Glide
    ? seg180Glide.startProgress
    : segDiameterCopySlide
      ? segDiameterCopySlide.startProgress
      : has180ArcsSeg
        ? seg180Arcs.startProgress
        : hasAxisFocusSeg
          ? segAxisFocus.startProgress
          : segAxisSlide.startProgress;

  const pBar = phaseProgress(p, segBar);
  const pSplitHalves = phaseProgress(p, segSplitHalves);
  const pMark2938 = phaseProgress(p, segMark2938);
  const pMark3298 = phaseProgress(p, segMark3298);
  const pMark180 = phaseProgress(p, segMark180);
  const pCircleIntro = phaseProgress(p, segCircleIntro);
  const pUnitMerge = segUnitMerge ? phaseProgress(p, segUnitMerge) : 0;
  const pUnitNames = phaseProgress(p, segUnitNames);
  const p3118Lift = hasExplicit3118Segs ? phaseProgress(p, seg3118Lift) : 0;
  const p3118Land = hasExplicit3118Segs ? phaseProgress(p, seg3118Land) : 0;
  const pCirc6236 = phaseProgress(p, circ6236Seg);
  const pRimPlacement = phaseProgress(p, rimPlacementSeg);
  const p3298Ek = seg3298Ek ? phaseProgress(p, seg3298Ek) : 0;
  const p180Glide = seg180Glide ? phaseProgress(p, seg180Glide) : 0;
  const pDiameterCopySlide = segDiameterCopySlide
    ? phaseProgress(p, segDiameterCopySlide)
    : 0;
  const p180Arcs = has180ArcsSeg ? phaseProgress(p, seg180Arcs) : 0;
  const pAxisFocus = hasAxisFocusSeg ? phaseProgress(p, segAxisFocus) : 0;
  const pAxisFocusEk = hasAxisFocusEkSeg ? phaseProgress(p, segAxisFocusEk) : 0;
  const pSlidePrimary = phaseProgress(p, slidePrimarySeg);
  const pAxisSlide = phaseProgress(p, segAxisSlide);
  const pOutro = hasExplicitS4Outro
    ? phaseProgress(p, segOutro)
    : clamp01((p - s4ExitStartP) / Math.max(0.01, 1.0 - s4ExitStartP));

  // Sahne 04 · Bölüm 09 (s4-circle-6236-ek-1): Çevredeki 3118, 2938, 3298 ve iki 180'in kopyalarının çapa kayma zamanlamaları
  const diamCopyWords = segDiameterCopySlide
    ? segDiameterCopySlide.wordTimings && segDiameterCopySlide.wordTimings.length > 0
      ? segDiameterCopySlide.wordTimings
      : buildEstimatedWordTimings(segDiameterCopySlide.text)
    : undefined;
  const rDiamCopy3118 = findWordSequenceRatioInTimings(
    diamCopyWords,
    [
      "3118",
      "üçbinyüzonsekiz",
      ["üç", "bin", "yüz"],
      ["orta", "yeri"],
      ["çap", "üzerine"],
      ["cap", "uzerine"],
      ["bu", "ölçüleri"],
    ],
    0.54,
    5
  );
  const rDiamCopy2938 = findWordSequenceRatioInTimings(
    diamCopyWords,
    ["2938", "ikibindokuzyüzotuzsekiz", ["iki", "bin", "dokuz"], ["soldan", "sağa"], ["soldan", "saga"], "soldan"],
    0.72,
    9
  );
  const rDiamCopy3298 = findWordSequenceRatioInTimings(
    diamCopyWords,
    [
      "3298",
      "üçbinikiyüzdoksansekiz",
      ["üç", "bin", "iki"],
      ["sağa", "yerleştirelim"],
      ["saga", "yerlestirelim"],
      "yerleştirelim",
      "yerlestirelim",
    ],
    0.86,
    Math.max(12, Math.floor((diamCopyWords?.length ?? 20) * 0.62))
  );
  const diamCopyStart3118 = clamp01(Math.max(0.28, Math.min(0.62, rDiamCopy3118 - 0.06)));
  const diamCopyEnd3118 = clamp01(Math.max(diamCopyStart3118 + 0.14, Math.min(0.76, rDiamCopy3118 + 0.08)));
  const diamCopyStart2938 = clamp01(Math.max(diamCopyStart3118 + 0.10, Math.min(0.80, rDiamCopy2938 - 0.07)));
  const diamCopyEnd2938 = clamp01(Math.max(diamCopyStart2938 + 0.12, Math.min(0.92, rDiamCopy2938 + 0.08)));
  const diamCopyStart3298 = clamp01(Math.max(diamCopyStart2938 + 0.08, Math.min(0.86, rDiamCopy3298 - 0.08)));
  const diamCopyEnd3298 = clamp01(Math.max(diamCopyStart3298 + 0.10, 0.99));

  const inDiamCopy = Boolean(
    segDiameterCopySlide && p >= segDiameterCopySlide.startProgress
  );
  const diamCopyDone = Boolean(
    segDiameterCopySlide && p >= segDiameterCopySlide.endProgress
  );
  const diamCopy3118Raw = !segDiameterCopySlide
    ? 0
    : diamCopyDone
      ? 1
      : inDiamCopy
        ? clamp01(
            (pDiameterCopySlide - diamCopyStart3118) /
              Math.max(0.05, diamCopyEnd3118 - diamCopyStart3118)
          )
        : 0;
  const diamCopy2938Raw = !segDiameterCopySlide
    ? 0
    : diamCopyDone
      ? 1
      : inDiamCopy
        ? clamp01(
            (pDiameterCopySlide - diamCopyStart2938) /
              Math.max(0.05, diamCopyEnd2938 - diamCopyStart2938)
          )
        : 0;
  const diamCopy3298Raw = !segDiameterCopySlide
    ? 0
    : diamCopyDone
      ? 1
      : inDiamCopy
        ? clamp01(
            (pDiameterCopySlide - diamCopyStart3298) /
              Math.max(0.05, diamCopyEnd3298 - diamCopyStart3298)
          )
        : 0;
  const diamCopy3118T = easeInOutCubic(diamCopy3118Raw);
  const diamCopy2938T = easeInOutCubic(diamCopy2938Raw);
  const diamCopy3298T = easeInOutCubic(diamCopy3298Raw);

  const speakPulse = (val: number, start: number, end: number) =>
    val >= start && val <= end
      ? Math.sin(Math.PI * clamp01((val - start) / Math.max(0.001, end - start)))
      : 0;

  // B08 ("Her iki noktanın merkez noktasına olan uzaklığı da 180 birimdir, onları da çember üzerine taşıyalım.") kelime zamanlamaları
  const glideWords = seg180Glide
    ? seg180Glide.wordTimings && seg180Glide.wordTimings.length > 0
      ? seg180Glide.wordTimings
      : buildEstimatedWordTimings(seg180Glide.text)
    : undefined;
  const glideMerkezIdx = findWordSequenceIdxInTimings(
    glideWords,
    ["merkez", ["merkez", "noktasına"]],
    0
  );
  const glide180Idx = findWordSequenceIdxInTimings(
    glideWords,
    ["180", "yüzseksen", ["yüz", "seksen"], "yuzseksen"],
    0
  );
  const glide180Idx2 =
    glide180Idx.endIdx >= 0
      ? findWordSequenceIdxInTimings(
          glideWords,
          ["180", "yüzseksen", ["yüz", "seksen"], "yuzseksen"],
          glide180Idx.endIdx + 1
        )
      : { startIdx: -1, endIdx: -1 };
  const glide2938Idx = findWordSequenceIdxInTimings(
    glideWords,
    ["2938", "ikibindokuzyüzotuzsekiz", "dokuzyüzotuzsekiz", ["iki", "bin", "dokuz"]],
    0
  );
  const glide3298Idx = findWordSequenceIdxInTimings(
    glideWords,
    ["3298", "üçbinikiyüzdoksansekiz", "ikiyüzdoksansekiz", ["üç", "bin", "iki"]],
    0
  );
  const glideOnlariIdx = findWordSequenceIdxInTimings(
    glideWords,
    ["onları", "onlari", ["onları", "da"], ["çember", "üzerine"], "taşıyalım", "tasiyalim"],
    Math.max(0, glide180Idx.endIdx + 1)
  );
  const rGlideMerkez =
    glideMerkezIdx.startIdx >= 0 && glideWords
      ? glideWords[glideMerkezIdx.startIdx].startRatio
      : 0.22;
  const rGlide180 =
    glide180Idx.startIdx >= 0 && glideWords
      ? glideWords[glide180Idx.startIdx].startRatio
      : 0.48;
  const rGlide180_2 =
    glide180Idx2.startIdx >= 0 && glideWords
      ? glideWords[glide180Idx2.startIdx].startRatio
      : -1;
  const rGlide2938 =
    glide2938Idx.startIdx >= 0 && glideWords
      ? glideWords[glide2938Idx.startIdx].startRatio
      : -1;
  const rGlide3298 =
    glide3298Idx.startIdx >= 0 && glideWords
      ? glideWords[glide3298Idx.startIdx].startRatio
      : -1;
  const rGlideOnlari =
    glideOnlariIdx.startIdx >= 0 && glideWords
      ? glideWords[glideOnlariIdx.startIdx].startRatio
      : Math.min(0.70, Math.max(0.56, rGlide180 + 0.14));
  const hasSeparateGlideTargets =
    rGlide2938 >= 0 && rGlide3298 >= 0 && rGlide3298 > rGlide2938 + 0.08;
  const inB08Speech =
    b08Is180Glide &&
    has180GlideSeg &&
    p >= seg180Glide!.startProgress &&
    p < seg180GlidePostStart;
  const b08PointsPulse =
    inB08Speech && !hasSeparateGlideTargets
      ? speakPulse(p180Glide, 0.02, Math.max(0.24, rGlideMerkez + 0.03))
      : 0;
  const pulse3118B08 =
    inB08Speech && !hasSeparateGlideTargets
      ? speakPulse(p180Glide, Math.max(0.12, rGlideMerkez - 0.03), Math.max(0.38, rGlide180 - 0.02))
      : 0;

  // B09 ("Kuran'ın nüzul sırasındaki bu matematik, merkez noktasına 180 birim uzunlukta iki yay gösteriyor.")
  const b09Words =
    seg180Arcs.wordTimings && seg180Arcs.wordTimings.length > 0
      ? seg180Arcs.wordTimings
      : buildEstimatedWordTimings(seg180Arcs.text);
  const rB09Merkez = findWordRatioInTimings(b09Words, ["merkez", "noktasına", "noktasina"], 0.44, 3);
  const rB09_180 = findWordSequenceRatioInTimings(
    b09Words,
    ["180", "yüzseksen", ["yüz", "seksen"], "birim", ["iki", "yay"]],
    0.62,
    5
  );
  const inB09Speech =
    has180ArcsSeg && p >= seg180Arcs.startProgress && p <= seg180Arcs.endProgress;
  const pulse3118B09 = inB09Speech
    ? speakPulse(p180Arcs, Math.max(0.24, rB09Merkez - 0.04), Math.min(0.80, rB09Merkez + 0.18))
    : 0;
  const pulseTwoArcsB09 = inB09Speech
    ? speakPulse(p180Arcs, Math.max(0.42, rB09_180 - 0.04), 0.99)
    : 0;

  // B11 ("Çevre üzerindeki bu ölçüler çap üzerinde de bulunduğuna göre, bu yayları... çap üzerine taşıyıp... Necm Suresi'nde...")
  const rS11Cevre1 = findWordRatioInTimings(slideWords11, ["çevre", "cevre"], 0.01, 0);
  const rS11Cap1 = findWordRatioInTimings(slideWords11, ["çapın", "capin", "çap", "cap"], 0.07, 1);
  const idxS11_6236 = findWordSequenceIdxInTimings(
    slideWords11,
    ["6236", ["altı", "bin"], "altıbinikiyüzotuzaltı", "ölçüler", "olculer"],
    2
  );
  const rS11_6236 = getWordRatioInTimings(slideWords11, idxS11_6236.startIdx, 0.24, false);
  const idxS11_Cap2 = findWordIdxInTimings(
    slideWords11,
    ["çap", "cap", "bulunduğuna", "bulunduguna", "bulunuyor"],
    Math.max(3, idxS11_6236.endIdx + 1)
  );
  const rS11_Cap2 = getWordRatioInTimings(slideWords11, idxS11_Cap2, 0.32, false);
  const searchAfterS11_2 = Math.max(6, (idxS11_Cap2 >= 0 ? idxS11_Cap2 : 6) + 1);
  const rS11Olculeri = findWordSequenceRatioInTimings(
    slideWords11,
    [["180", "birimlik"], "yayları", "yaylari", "ölçüleri", "olculeri"],
    0.45,
    searchAfterS11_2
  );
  const rS11Eksen = findWordSequenceRatioInTimings(
    slideWords11,
    [["çap", "üzerine"], ["cap", "uzerine"], "taşıyıp", "tasiyip", "eksen"],
    0.58,
    searchAfterS11_2
  );
  const rS11Merkez360 = findWordSequenceRatioInTimings(
    slideWords11,
    ["bükelim", "bukelim", "ucunu", "bükmek", "bukmek", "merkezde", ["tam", "merkezde"], "360"],
    0.72,
    searchAfterS11_2
  );
  const rS11Birimlere = findWordSequenceRatioInTimings(
    slideWords11,
    [["aynı", "birimlere"], "birimlere", "orantılı", "üzerinde", "uzerinde"],
    0.12,
    2
  );
  const idxS11Bulunuyor = findWordIdxInTimings(
    slideWords11,
    ["bulunduğuna", "bulunduguna", "bulunuyor"],
    Math.max(3, idxS11_6236.endIdx + 1)
  );
  const rS11ReachTarget =
    idxS11Bulunuyor >= 0 && slideWords11
      ? clamp01(Math.max(0.28, Math.min(0.42, slideWords11[idxS11Bulunuyor].startRatio)))
      : 0.34;

  // Sahne 04 · Bölüm 09: Metriklerden çevreye doğru ışık kaydırma zamanlaması + kamera kadrajı
  const inB09DiamCopySpeech = Boolean(
    segDiameterCopySlide &&
      p >= segDiameterCopySlide.startProgress &&
      p <= segDiameterCopySlide.endProgress
  );
  const b09SlideStart = 0.02;
  const b09SlideEnd = clamp01(
    Math.max(0.28, Math.min(0.40, diamCopyStart3118 + 0.04))
  );
  const b09CircArrowSlideT = inB09DiamCopySpeech
    ? clamp01(
        (pDiameterCopySlide - b09SlideStart) /
          Math.max(0.05, b09SlideEnd - b09SlideStart)
      )
    : 0;
  const b09UnitsPulse = inB09DiamCopySpeech
    ? speakPulse(pDiameterCopySlide, 0.01, Math.min(0.40, b09SlideEnd * 0.78))
    : 0;
  const circGlowB09 = inB09DiamCopySpeech
    ? speakPulse(
        pDiameterCopySlide,
        Math.max(0.10, b09SlideEnd * 0.55),
        Math.min(0.48, b09SlideEnd + 0.08)
      )
    : 0;

  const slideSegDurSec = Math.max(
    4.0,
    (segAxisSlide.endProgress - segAxisSlide.startProgress) * effectiveSceneDur
  );
  const units15DurR = Math.min(0.24, Math.max(0.06, 1.5 / slideSegDurSec));
  const b11UnitsStart = 0.02;
  const b11UnitsEnd = clamp01(b11UnitsStart + units15DurR);
  const b11SlideStart = Math.max(
    b11UnitsEnd - 0.01,
    b11UnitsStart + units15DurR * 0.85
  );
  const b11SlideDurR = Math.min(0.22, Math.max(0.10, 1.6 / slideSegDurSec));
  const b11SlideEnd = Math.min(
    0.46,
    Math.max(b11SlideStart + b11SlideDurR, rS11ReachTarget)
  );
  const b11SlideArrivalP =
    b11SlideStart + (b11SlideEnd - b11SlideStart) * 0.94;
  const b11FlashEnd = Math.min(0.54, b11SlideEnd + 0.08);
  const b11FadeOutStart = b11FlashEnd;
  const b11FadeOutDurR = Math.min(0.14, Math.max(0.05, 1.0 / slideSegDurSec));
  const unitsFadeOut = hasDiameterCopySlideSeg
    ? p <= segDiameterCopySlide!.endProgress
      ? 1
      : 1 -
        easeInOutCubic(
          clamp01(
            (p - segDiameterCopySlide!.endProgress) /
              Math.max(0.008, 1.65 / effectiveSceneDur)
          )
        )
    : p < segAxisSlide.startProgress
      ? 1
      : 1 -
        easeInOutCubic(
          clamp01((pAxisSlide - b11FadeOutStart) / Math.max(0.03, b11FadeOutDurR))
        );

  const inB11Speech = p >= segAxisSlide.startProgress && p < s4ExitStartP;
  const b11AllUnitsPulse =
    !hasDiameterCopySlideSeg && inB11Speech
      ? speakPulse(pAxisSlide, b11UnitsStart, b11UnitsEnd)
      : 0;
  const b11ArrowSlideT =
    !hasDiameterCopySlideSeg && inB11Speech
      ? clamp01((pAxisSlide - b11SlideStart) / Math.max(0.04, b11SlideEnd - b11SlideStart))
      : 0;
  const b11ArrivalPulse =
    !hasDiameterCopySlideSeg && inB11Speech
      ? 0.78 * speakPulse(pAxisSlide, b11SlideArrivalP, b11FlashEnd)
      : 0;
  const b11RimPreviewW =
    !hasDiameterCopySlideSeg && inB11Speech
      ? easeInOutCubic(clamp01(pAxisSlide / 0.08)) *
        (1 -
          easeInOutCubic(
            clamp01((pAxisSlide - b11FadeOutStart) / Math.max(0.06, b11FadeOutDurR))
          ))
      : 0;

  const circGlowB11 = Math.max(
    circGlowB09,
    hasDiameterCopySlideSeg
      ? inB11Speech
        ? Math.max(
            speakPulse(
              pAxisSlide,
              Math.max(0.0, rS11Cevre1 - 0.01),
              Math.max(0.08, rS11Cap1)
            ),
            0.65 *
              speakPulse(
                pAxisSlide,
                Math.max(0.14, rS11_6236 - 0.12),
                Math.max(0.22, rS11_6236 - 0.01)
              ),
            0.75 *
              speakPulse(
                pAxisSlide,
                Math.max(0.36, rS11Olculeri - 0.14),
                Math.max(0.45, rS11Olculeri - 0.02)
              )
          )
        : 0
      : b11ArrivalPulse
  );
  const axisGlowB11 = hasDiameterCopySlideSeg
    ? inB11Speech
      ? Math.max(
          speakPulse(
            pAxisSlide,
            Math.max(0.04, rS11Cap1 - 0.01),
            Math.min(0.22, Math.max(rS11Cap1 + 0.08, rS11Birimlere))
          ),
          speakPulse(
            pAxisSlide,
            Math.max(0.24, rS11_Cap2 - 0.02),
            Math.min(0.46, rS11_Cap2 + 0.12)
          )
        )
      : 0
    : b11ArrivalPulse;
  const pulse6236B11 =
    hasDiameterCopySlideSeg && inB11Speech
      ? speakPulse(
          pAxisSlide,
          Math.max(0.16, rS11_6236 - 0.03),
          Math.min(0.44, rS11_6236 + 0.12)
        )
      : 0;
  const pulseRimMeasuresB11 = inB11Speech
    ? speakPulse(
        pAxisSlide,
        Math.max(0.42, rS11Olculeri - 0.04),
        Math.min(0.76, Math.max(rS11Olculeri + 0.14, rS11Eksen))
      )
    : 0;
  const b12OverviewEndR = clamp01(Math.max(0.36, Math.min(0.54, rS11Olculeri - 0.02)));
  const b12OverviewCamW =
    hasDiameterCopySlideSeg && inB11Speech
      ? easeInOutCubic(clamp01(pAxisSlide / 0.12)) *
        (1 -
          easeInOutCubic(
            clamp01(
              (pAxisSlide - Math.max(0.28, b12OverviewEndR - 0.10)) / 0.12
            )
          ))
      : 0;

  // "114 sure", "360 birim" ve "6236 ayet" vurguları
  const pulse114Once =
    hasExplicit3118Segs && p >= seg3118Land.startProgress && p < circ6236Seg.startProgress
      ? speakPulse(p3118Land, 0.01, 0.16)
      : 0;
  const pulse360Once =
    hasExplicit3118Segs && p >= seg3118Land.startProgress && p < circ6236Seg.startProgress
      ? speakPulse(p3118Land, 0.17, 0.34)
      : 0;
  const pulse6236Once =
    hasExplicit3118Segs && p >= seg3118Land.startProgress && p < circ6236Seg.startProgress
      ? speakPulse(p3118Land, 0.34, 0.60)
      : 0;

  const circPulse114 = pulse114Once;
  const axisPulse114 = pulse114Once;
  const circPulse360 = pulse360Once;
  const axisPulse360 = pulse360Once;
  const circPulse6236 = pulse6236Once;
  const axisPulse6236 = pulse6236Once;

  // --- KAMERA ODAK AĞIRLIKLARI ---
  // 1) B03 ("s4-mark-180-equal") sırasında dilimli grafik bölgesine odaklanılır, B04 ("s4-circle-intro") sırasında geri çekilir
  const hasS4UnitFlow = segUnitNames.found || hasExplicitMergeSeg;
  const barFocusEndP = segUnitNames.found
    ? segUnitNames.startProgress
    : circ6236Seg.startProgress;
  const barFocusIn =
    p >= segMark180.startProgress
      ? easeInOutCubic(clamp01(pMark180 / 0.16))
      : 0;
  const barFocusOut =
    p >= segCircleIntro.startProgress
      ? easeInOutCubic(clamp01(pCircleIntro / 0.65))
      : 0;
  const barFocusW =
    p >= segMark180.startProgress && p < barFocusEndP
      ? clamp01(barFocusIn * (1 - barFocusOut))
      : 0;

  // 2) Çember 180° odaklanması (3118 uçuşu başladığı anda merkez noktası da görünecek şekilde odaklanır)
  const liftFocusStartP = hasExplicit3118Segs
    ? seg3118Lift.startProgress +
      Math.max(0.005, seg3118Lift.endProgress - seg3118Lift.startProgress) * 0.56
    : circ6236Seg.startProgress +
      Math.max(0.005, circ6236Seg.endProgress - circ6236Seg.startProgress) *
        clamp01(
          Math.max(
            0.40,
            findWordSequenceRatioInTimings(
              circ6236Seg.wordTimings?.length
                ? circ6236Seg.wordTimings
                : buildEstimatedWordTimings(
                    circ6236Seg.text ? normalizeNumbersForTts(circ6236Seg.text) : undefined
                  ),
              ["orta", "noktası", "üçbinyüzonsekizdir", ["üç", "bin", "yüz"], "3118"],
              0.50,
              4
            ) - 0.05
          )
        );
  const liftFocusDurP = Math.max(0.01, (rimPlacementSeg.startProgress - liftFocusStartP) * 0.72);

  let rimFocusW = 0;
  if (p >= liftFocusStartP && p < (hasAxisFocusSeg ? segAxisFocus.startProgress : segAxisSlide.startProgress)) {
    rimFocusW = easeInOutCubic(clamp01((p - liftFocusStartP) / liftFocusDurP));
  } else if (hasAxisFocusSeg && p >= segAxisFocus.startProgress && p < s4ExitStartP) {
    rimFocusW = 1 - easeInOutCubic(clamp01(pAxisFocus / 0.35));
  } else if (!hasAxisFocusSeg && p >= segAxisSlide.startProgress && p < s4ExitStartP) {
    rimFocusW = 1 - easeInOutCubic(clamp01(pAxisSlide / 0.26));
  }

  let axisFrameW = 0;
  if (hasAxisFocusSeg) {
    if (p >= segAxisFocus.startProgress && p < s4AxisFocusEndP) {
      axisFrameW = easeInOutCubic(clamp01(pAxisFocus / 0.35));
    } else if (segAxisSlide.found && p >= segAxisSlide.startProgress && p < s4ExitStartP) {
      axisFrameW = 1;
    } else if (p >= s4ExitStartP) {
      axisFrameW =
        1 -
        easeInOutCubic(
          clamp01(
            (pOutro - (hasExplicitS4Outro ? 0.08 : 0.05)) /
              (hasExplicitS4Outro ? 0.45 : 0.78)
          )
        );
    }
  } else {
    if (p >= segAxisSlide.startProgress && p < s4ExitStartP) {
      axisFrameW = easeInOutCubic(clamp01(pAxisSlide / 0.26));
    } else if (p >= s4ExitStartP) {
      axisFrameW =
        1 -
        easeInOutCubic(
          clamp01(
            (pOutro - (hasExplicitS4Outro ? 0.14 : 0.05)) /
              (hasExplicitS4Outro ? 0.48 : 0.78)
          )
        );
    }
  }

  const diamCopyCamW =
    segDiameterCopySlide &&
    p >= segDiameterCopySlide.startProgress &&
    p < (hasAxisFocusSeg ? segAxisFocus.startProgress : segAxisSlide.startProgress)
      ? easeInOutCubic(clamp01(pDiameterCopySlide / 0.18))
      : segDiameterCopySlide &&
          p >= (hasAxisFocusSeg ? segAxisFocus.startProgress : segAxisSlide.startProgress) &&
          p < s4ExitStartP
        ? 1 -
          easeInOutCubic(
            clamp01((hasAxisFocusSeg ? pAxisFocus : pAxisSlide) / 0.30)
          )
        : 0;

  const ekFocusCamIn =
    hasAxisFocusEkSeg && p >= segAxisFocusEk.startProgress && p < s4AxisFocusEndP
      ? easeInOutCubic(clamp01(pAxisFocusEk / 0.12))
      : 0;
  const ekFocusCamOut =
    hasAxisFocusEkSeg && p >= segAxisFocusEk.startProgress && p < s4AxisFocusEndP
      ? easeInOutCubic(clamp01((pAxisFocusEk - 0.88) / 0.12))
      : 0;
  const ekFocusCamW = ekFocusCamIn * (1 - ekFocusCamOut);

  const anyFocusW = clamp01(rimFocusW + axisFrameW);

  // --- 2938 & 3298 ÇEVRE YAYI + BAR ÇENTİK UÇUŞU ZAMANLAMALARI ---
  const b11Words = rimPlacementSeg.wordTimings?.length
    ? rimPlacementSeg.wordTimings
    : buildEstimatedWordTimings(
        rimPlacementSeg.text ? normalizeNumbersForTts(rimPlacementSeg.text) : undefined
      );
  const rB11_2938 = findWordSequenceRatioInTimings(
    b11Words,
    [
      "ikibindokuzyüzotuzsekiz",
      "dokuzyüzotuzsekiz",
      "2938",
      ["iki", "bin", "dokuz", "yüz"],
      ["iki", "bin", "dokuz"],
    ],
    seg3298Ek ? 0.65 : 0.40,
    2,
    false
  );
  const b11SpeechSpan = Math.max(
    0.01,
    rimPlacementSeg.endProgress - rimPlacementSeg.startProgress
  );

  let arc2938Prog = 0;
  let arc3298Prog = 0;
  let arc2938CompleteP = rimPlacementSeg.endProgress;
  let arc3298CompleteP = rimPlacementEndP;

  if (seg3298Ek) {
    const b07ArcEndR = clamp01(Math.max(0.28, Math.min(0.86, rB11_2938 + 0.04)));
    arc2938CompleteP = rimPlacementSeg.startProgress + b11SpeechSpan * b07ArcEndR;
    arc2938Prog =
      p >= nextAfterRimStart
        ? 1
        : p >= rimPlacementSeg.startProgress
          ? easeInOutCubic(clamp01(pRimPlacement / Math.max(0.08, b07ArcEndR)))
          : 0;

    const ekWords = seg3298Ek.wordTimings?.length
      ? seg3298Ek.wordTimings
      : buildEstimatedWordTimings(
          seg3298Ek.text ? normalizeNumbersForTts(seg3298Ek.text) : undefined
        );
    const rEk3298 = findWordSequenceRatioInTimings(
      ekWords,
      [
        "üçbinikiyüzdoksansekiz",
        "ikiyüzdoksansekiz",
        "3298",
        ["üç", "bin", "iki", "yüz"],
        ["üç", "bin", "iki"],
      ],
      0.24,
      0,
      false
    );
    const ekSpan = Math.max(0.008, seg3298Ek.endProgress - seg3298Ek.startProgress);
    const ekArcStartR = 0.04;
    const ekArcEndR = clamp01(Math.max(ekArcStartR + 0.24, Math.min(0.82, rEk3298 + 0.16)));
    arc3298CompleteP = seg3298Ek.startProgress + ekSpan * ekArcEndR;
    arc3298Prog =
      p >= nextAfterRimStart
        ? 1
        : p >= seg3298Ek.startProgress
          ? easeInOutCubic(
              clamp01((p3298Ek - ekArcStartR) / Math.max(0.08, ekArcEndR - ekArcStartR))
            )
          : 0;
  } else {
    const rB11_3298 = findWordSequenceRatioInTimings(
      b11Words,
      [
        "üçbinikiyüzdoksansekiz",
        "ikiyüzdoksansekiz",
        "3298",
        ["üç", "bin", "iki", "yüz"],
        ["üç", "bin", "iki"],
      ],
      0.72,
      5,
      false
    );
    const rB11Ve = findWordRatioInTimings(b11Words, ["ve"], 0.34, 2, false);
    const hasNewB11Text = s4SegHas(rimPlacementSeg, [
      "sıfırdan",
      "sifirdan",
      "burada",
      "ikibindokuzyüzotuzsekiz",
    ]);
    const b11Arc2938EndR = hasNewB11Text
      ? clamp01(Math.max(0.24, Math.min(0.56, rB11_2938 + 0.03)))
      : clamp01(Math.max(0.18, Math.min(0.42, rB11Ve)));
    const b11Arc3298StartR = hasNewB11Text
      ? Math.max(b11Arc2938EndR + 0.05, rB11_2938 + 0.10)
      : Math.max(b11Arc2938EndR + 0.05, rB11Ve + 0.04);
    const b11Arc3298EndR = hasNewB11Text
      ? clamp01(Math.max(b11Arc3298StartR + 0.14, Math.min(0.88, rB11_3298 + 0.04)))
      : clamp01(
          Math.max(
            b11Arc3298StartR + 0.16,
            Math.min(
              0.80,
              findWordRatioInTimings(b11Words, ["noktalarının", "noktalarinin", "çemberdeki"], 0.62, 5, false) + 0.06
            )
          )
        );
    arc2938CompleteP = rimPlacementSeg.startProgress + b11SpeechSpan * b11Arc2938EndR;
    arc3298CompleteP = rimPlacementSeg.startProgress + b11SpeechSpan * b11Arc3298EndR;
    arc2938Prog =
      p >= nextAfterRimStart
        ? 1
        : p >= rimPlacementSeg.startProgress
          ? easeInOutCubic(clamp01(pRimPlacement / Math.max(0.08, b11Arc2938EndR)))
          : 0;
    arc3298Prog =
      p >= nextAfterRimStart
        ? 1
        : p >= rimPlacementSeg.startProgress
          ? easeInOutCubic(
              clamp01(
                (pRimPlacement - b11Arc3298StartR) /
                  Math.max(0.08, b11Arc3298EndR - b11Arc3298StartR)
              )
            )
          : 0;
  }

  const labelFlyDurP = Math.max(0.004, 0.48 / effectiveSceneDur);
  const fly2938StartP = arc2938CompleteP;
  const fly2938DurP = Math.min(labelFlyDurP, Math.max(0.004, nextAfterRimStart - fly2938StartP));
  const arrived2938 =
    p >= nextAfterRimStart
      ? 1
      : p >= fly2938StartP
        ? easeInOutCubic(clamp01((p - fly2938StartP) / fly2938DurP))
        : 0;

  const fly3298StartP = arc3298CompleteP;
  const fly3298DurP = Math.min(labelFlyDurP, Math.max(0.004, nextAfterRimStart - fly3298StartP));
  const arrived3298 =
    p >= nextAfterRimStart
      ? 1
      : p >= fly3298StartP
        ? easeInOutCubic(clamp01((p - fly3298StartP) / fly3298DurP))
        : 0;

  const barTicks2SecP = 2.0 / effectiveSceneDur;
  const flyOrangeTicksStartP = arc2938CompleteP;
  const flyOrangeTicksDurP = Math.min(
    barTicks2SecP,
    Math.max(0.006, nextAfterRimStart - flyOrangeTicksStartP)
  );
  const orangeTicksFlyT =
    p >= nextAfterRimStart
      ? 1
      : p >= flyOrangeTicksStartP
        ? clamp01((p - flyOrangeTicksStartP) / flyOrangeTicksDurP)
        : 0;

  const flyBlueTicksStartP = arc3298CompleteP;
  const flyBlueTicksDurP = Math.min(
    barTicks2SecP,
    Math.max(0.006, nextAfterRimStart - flyBlueTicksStartP)
  );
  const blueTicksFlyT =
    p >= nextAfterRimStart
      ? 1
      : p >= flyBlueTicksStartP
        ? clamp01((p - flyBlueTicksStartP) / flyBlueTicksDurP)
        : 0;

  // --- DİKEY ÇUBUKLARDAN OLUŞAN NÜZUL GRAFİĞİ ---
  const midX = cx; // 540
  const outerSpan = 440;
  const sepGap = 135;
  const headerY = 286;
  const axisY = 432;
  const white180 = "#F8FAFC";

  // 2938 ve 3298 kaymaları seslendirmeyle tam senkron (tam söylenirken ve daha hızlı)
  const slideLeftT =
    p < segMark2938.startProgress
      ? 0
      : p >= segMark3298.startProgress
        ? 1
        : hasExplicitSplitMarks
          ? easeInOutCubic(clamp01((pMark2938 - 0.28) / 0.42))
          : easeInOutCubic(clamp01((pMark2938 - 0.01) / slide2938DurRatio));

  const slideRightT =
    p < segMark3298.startProgress
      ? 0
      : p >= segMark180.startProgress
        ? 1
        : hasExplicitSplitMarks
          ? easeInOutCubic(clamp01((pMark3298 - 0.25) / 0.34))
          : easeInOutCubic(clamp01((pMark3298 - 0.01) / slide3298DurRatio));

  const leftInnerX = lerp(midX, midX - sepGap, slideLeftT);
  const leftOuterX = midX - outerSpan;
  const rightInnerX = lerp(midX, midX + sepGap, slideRightT);
  const rightOuterX = midX + outerSpan;

  ctx.save();
  ctx.font = '700 45px "IBM Plex Mono", monospace';
  const w2938Bar = ctx.measureText("2938").width;
  const w3298Bar = ctx.measureText("3298").width;
  ctx.restore();

  const top3118Pos = { x: midX, y: axisY - 64 };
  const bar2938FinalPos = { x: midX - sepGap - 6 - w2938Bar / 2, y: axisY + 62 };
  const bar3298FinalPos = { x: midX + sepGap + 6 + w3298Bar / 2, y: axisY + 62 };
  const pos180Left = { x: (midX - sepGap + midX) / 2, y: axisY + 40 };
  const pos180Right = { x: (midX + midX + sepGap) / 2, y: axisY + 40 };

  const barCamZoom = 1 + 0.40 * barFocusW;
  const barFocusAnchorY = axisY + 14;
  const barScreenTargetY = lerp(barFocusAnchorY, 472, barFocusW);
  const barToScreenX = (wx: number) => cx + (wx - cx) * barCamZoom;
  const barToScreenY = (wy: number) => barScreenTargetY + (wy - barFocusAnchorY) * barCamZoom;

  const outroFadeBar =
    p >= s4ExitStartP
      ? 1 - easeInOutCubic(clamp01((pOutro - (hasExplicitS4Outro ? 0.08 : 0.05)) / (hasExplicitS4Outro ? 0.62 : 0.72)))
      : 1;
  const barFade =
    easeOutCubic(clamp01(pBar / 0.16)) * (1 - 0.72 * axisFrameW) * outroFadeBar;

  const rSlide180Word = rS11Olculeri;
  const rSlide180RepeatWord = rS11Olculeri;

  const orangeCopySweepT =
    p < segMark2938.startProgress
      ? 0
      : p >= segMark3298.startProgress
        ? 1
        : slideLeftT <= 0.30
          ? 0
          : easeInOutCubic(
              clamp01(
                (pMark2938 - (hasExplicitSplitMarks ? 0.56 : Math.min(0.46, slide2938DurRatio * 0.72))) /
                  (hasExplicitSplitMarks ? 0.36 : 0.40)
              )
            );
  const blueCopySweepT =
    p < segMark3298.startProgress
      ? 0
      : p >= segMark180.startProgress
        ? 1
        : slideRightT <= 0.30
          ? 0
          : easeInOutCubic(
              clamp01(
                (pMark3298 - (hasExplicitSplitMarks ? 0.50 : Math.min(0.44, slide3298DurRatio * 0.72))) /
                  (hasExplicitSplitMarks ? 0.38 : 0.40)
              )
            );

  if (barFade > 0.01) {
    ctx.save();
    ctx.globalAlpha = barFade;
    if (barFocusW > 0.005) {
      ctx.beginPath();
      ctx.rect(0, TOP_WAIT_DIVIDER_Y + 2, 1080, 1920 - TOP_WAIT_DIVIDER_Y - 2);
      ctx.clip();
      ctx.translate(cx, barScreenTargetY);
      ctx.scale(barCamZoom, barCamZoom);
      ctx.translate(-cx, -barFocusAnchorY);
    }

    ctx.textAlign = "center";
    ctx.fillStyle = "#F3F1EC";
    ctx.font = '700 34px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText("Nüzul sırasına göre Kur'an", cx, headerY);

    const sweepBarT =
      p >= segSplitHalves.startProgress
        ? 1
        : easeOutCubic(clamp01((pBar - 0.10) / 0.42));

    const ticksPerHalf = 57;
    const visibleLeftTicks = Math.floor(ticksPerHalf * clamp01(sweepBarT * 2));
    const visibleRightTicks = Math.floor(ticksPerHalf * clamp01((sweepBarT - 0.5) * 2));

    // 6236 ayeti temsil eden ana çentikler her iki yarıda da beyaz renkte
    ctx.fillStyle = "rgba(248, 250, 252, 0.90)";
    for (let i = 0; i < visibleLeftTicks; i++) {
      const ratio = i / (ticksPerHalf - 1);
      const tx = lerp(leftOuterX, leftInnerX - 4, ratio);
      ctx.fillRect(tx - 1.5, axisY - 15, 3.0, 30);
    }

    ctx.fillStyle = "rgba(248, 250, 252, 0.90)";
    for (let i = 0; i < visibleRightTicks; i++) {
      const ratio = i / (ticksPerHalf - 1);
      const tx = lerp(rightInnerX + 4, rightOuterX, ratio);
      ctx.fillRect(tx - 1.5, axisY - 15, 3.0, 30);
    }

    const s0Words = segBar.wordTimings;
    const rBar6236 = findWordSequenceRatioInTimings(
      s0Words,
      [
        "altıbinikiyüzotuzaltının",
        "altibinikiyuzotuzaltinin",
        "6236",
        ["altı", "bin", "iki", "yüz", "otuz"],
        "otuzaltının",
      ],
      0.52,
      6
    );
    const rBarMid = findWordRatioInTimings(s0Words, ["orta", "noktası", "noktasi"], 0.68, 8);
    const rBar3118 = findWordSequenceRatioInTimings(
      s0Words,
      ["yüzonsekiz", "yuzonsekiz", "3118", ["üç", "bin", "yüz"]],
      0.84,
      10
    );

    const pulse6236Bar =
      p >= segBar.startProgress && p < segSplitHalves.startProgress
        ? speakPulse(
            pBar,
            Math.max(0.32, rBar6236 - 0.03),
            Math.min(0.78, rBar6236 + 0.18)
          )
        : 0;
    ctx.fillStyle = "#94A3B8";
    ctx.font = '700 48px "IBM Plex Mono", monospace';
    ctx.textAlign = "center";
    ctx.fillText("0", leftOuterX, axisY + 66);
    ctx.save();
    ctx.translate(rightOuterX, axisY + 66);
    if (pulse6236Bar > 0.01) {
      const s = 1 + 0.34 * pulse6236Bar;
      ctx.scale(s, s);
      ctx.fillStyle = pulse6236Bar > 0.25 ? "#FFFFFF" : SEKAR_COLORS.turquoise;
    } else {
      ctx.fillStyle = "#94A3B8";
    }
    ctx.font = '700 48px "IBM Plex Mono", monospace';
    ctx.fillText("6236", 0, 0);
    ctx.restore();

    // Sabit duran 3118 dikey çizgisi ve sayısı
    const s6Words = circ6236Seg.wordTimings;
    const rMidIn6236 = findWordSequenceRatioInTimings(
      s6Words,
      ["orta", "noktası", "üçbinyüzonsekizdir", ["üç", "bin", "yüz"], "3118"],
      0.52,
      4
    );
    const pulse3118Bar = Math.max(
      p >= segBar.startProgress && p < segSplitHalves.startProgress
        ? speakPulse(pBar, Math.max(0.65, rBar3118 - 0.04), Math.min(0.99, rBar3118 + 0.14))
        : 0,
      hasExplicit3118Segs && p >= seg3118Lift.startProgress && p < seg3118Land.startProgress
        ? speakPulse(p3118Lift, 0.52, 0.85)
        : !hasExplicit3118Segs && p >= circ6236Seg.startProgress && p < rimPlacementSeg.startProgress
          ? speakPulse(pCirc6236, Math.max(0.42, rMidIn6236 - 0.04), Math.min(0.86, rMidIn6236 + 0.18))
          : 0
    );
    const midRevealThreshold = Math.max(0.55, rBarMid - 0.06);
    if (pBar > midRevealThreshold || p >= segSplitHalves.startProgress) {
      const midReveal =
        p >= segSplitHalves.startProgress
          ? 1
          : easeOutCubic(clamp01((pBar - midRevealThreshold) / 0.22));
      ctx.save();
      ctx.globalAlpha = barFade * midReveal;
      ctx.strokeStyle = "#F8FAFC";
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(midX, axisY - 36);
      ctx.lineTo(midX, axisY + 34);
      ctx.stroke();

      ctx.translate(top3118Pos.x, top3118Pos.y);
      if (pulse3118Bar > 0.01) {
        const s = 1 + 0.18 * pulse3118Bar;
        ctx.scale(s, s);
        ctx.shadowColor = "#FFFFFF";
        ctx.shadowBlur = 22 * pulse3118Bar;
      }
      ctx.textAlign = "center";
      ctx.fillStyle = "#F8FAFC";
      ctx.font = '700 48px "IBM Plex Mono", monospace';
      ctx.fillText("3118", 0, 0);
      ctx.restore();
    }

    // "Yüz on dört sureyi elli yedişer surelik iki eşit parçaya ayırdığımızda,"
    if (p >= segSplitHalves.startProgress) {
      const aSplit = easeOutCubic(clamp01(pSplitHalves / 0.45));
      ctx.save();
      ctx.globalAlpha = barFade * aSplit;
      ctx.textAlign = "center";
      ctx.fillStyle = SEKAR_COLORS.orange2938Light;
      ctx.font = '700 30px "IBM Plex Mono", monospace';
      ctx.fillText("İlk 57 Sure", (leftOuterX + leftInnerX) / 2, axisY - 38);
      ctx.fillStyle = SEKAR_COLORS.blue3298Light;
      ctx.fillText("Son 57 Sure", (rightInnerX + rightOuterX) / 2, axisY - 38);
      ctx.restore();
    }

    // B03 ("İki sayının da iki, üç, sekiz ve dokuz şeklinde aynı rakamlardan oluştuğuna...") sırasında 2938 & 3298 rakamlarının tek tek seslendirmeyle senkron vurgusu + şeffaf çemberler
    const b03Words = segMark180.wordTimings;
    const idxB03AfterIntro = Math.max(
      2,
      findWordIdxInTimings(b03Words, ["sayının", "sayinin", "da"], 0) + 1
    );
    const idxD2 = findWordIdxInTimings(b03Words, ["iki", "2"], idxB03AfterIntro);
    const rD2 = getWordRatioInTimings(b03Words, idxD2, 0.14, false);
    const idxD3 = findWordIdxInTimings(
      b03Words,
      ["üç", "uc", "3"],
      idxD2 >= 0 ? idxD2 + 1 : idxB03AfterIntro + 1
    );
    const rD3 = getWordRatioInTimings(b03Words, idxD3, rD2 + 0.07, false);
    const idxD8 = findWordIdxInTimings(
      b03Words,
      ["sekiz", "8"],
      idxD3 >= 0 ? idxD3 + 1 : idxB03AfterIntro + 2
    );
    const rD8 = getWordRatioInTimings(b03Words, idxD8, rD3 + 0.07, false);
    const idxD9 = findWordIdxInTimings(
      b03Words,
      ["dokuz", "9"],
      idxD8 >= 0 ? idxD8 + 1 : idxB03AfterIntro + 3
    );
    const rD9 = getWordRatioInTimings(b03Words, idxD9, rD8 + 0.08, false);
    const idxB03Olustuguna = findWordIdxInTimings(
      b03Words,
      ["oluştuğuna", "olustuguna", "rakamlardan"],
      idxD9 >= 0 ? idxD9 : idxB03AfterIntro + 4
    );
    const rB03DigitsEnd = getWordRatioInTimings(
      b03Words,
      idxB03Olustuguna,
      Math.min(0.56, rD9 + 0.10),
      true
    );

    const inB03DigitsWindow =
      p >= segMark180.startProgress && p < segCircleIntro.startProgress;
    const digitPulseMap: Record<string, number> = {
      "2": inB03DigitsWindow ? speakPulse(pMark180, Math.max(0.05, rD2 - 0.02), rD2 + 0.11) : 0,
      "3": inB03DigitsWindow ? speakPulse(pMark180, Math.max(0.08, rD3 - 0.02), rD3 + 0.11) : 0,
      "8": inB03DigitsWindow ? speakPulse(pMark180, Math.max(0.12, rD8 - 0.02), rD8 + 0.11) : 0,
      "9": inB03DigitsWindow ? speakPulse(pMark180, Math.max(0.16, rD9 - 0.02), rD9 + 0.12) : 0,
    };

    // Aradaki 180 birim ve küçük çizgiler için ortak çizici (BEYAZ)
    const rMark180Word = findWordSequenceRatioInTimings(
      segMark180.wordTimings,
      ["yüzseksenbirim", "yüzseksen", ["yüz", "seksen"], "180", "seksen"],
      0.66,
      6
    );
    const digitsCircleStart = Math.max(0.02, rD2 - 0.08);
    const digitsCircleEnd = Math.min(
      Math.max(digitsCircleStart + 0.16, rB03DigitsEnd + 0.04),
      Math.max(digitsCircleStart + 0.16, rMark180Word - 0.05)
    );
    const ptsCircleAlphaB03 = inB03DigitsWindow
      ? speakPulse(pMark180, digitsCircleStart, digitsCircleEnd)
      : 0;

    const glow180Bar = Math.max(
      p >= segMark180.startProgress && p < segCircleIntro.startProgress
        ? speakPulse(
            pMark180,
            Math.max(0.32, rMark180Word - 0.05),
            Math.min(0.95, rMark180Word + 0.20)
          )
        : 0,
      has180GlideSeg && p >= seg180Glide!.startProgress && p < seg180GlidePostStart
        ? speakPulse(
            p180Glide,
            hasSeparateGlideTargets ? 0.08 : Math.max(0.24, rGlide180 - 0.10),
            hasSeparateGlideTargets ? 0.62 : Math.min(0.88, rGlideOnlari + 0.08)
          )
        : 0,
      pulseTwoArcsB09,
      hasAxisFocusSeg && p >= segAxisFocus.startProgress && p < s4AxisFocusEndP
        ? speakPulse(pAxisFocus, 0.06, 0.36)
        : 0,
      pulseRimMeasuresB11 * 0.75
    );
    const circle180B03Start = Math.max(digitsCircleEnd + 0.02, rMark180Word - 0.04);
    const circle180B03Alpha = inB03DigitsWindow
      ? speakPulse(
          pMark180,
          circle180B03Start,
          Math.min(0.98, Math.max(circle180B03Start + 0.16, rMark180Word + 0.22))
        )
      : 0;
    const drawSoftBarHighlightCircle = (
      cxPos: number,
      cyPos: number,
      rad: number,
      cAlpha: number
    ) => {
      if (cAlpha <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = barFade * clamp01(cAlpha);
      ctx.fillStyle = "rgba(45, 212, 191, 0.13)";
      ctx.strokeStyle = "rgba(94, 234, 212, 0.40)";
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(cxPos, cyPos, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };
    const drawBarNumberWithDigits = (
      digitsText: string,
      baseColor: string,
      wholePulse: number,
      perDigitMap: Record<string, number>
    ) => {
      ctx.font = '700 45px "IBM Plex Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const chars = digitsText.split("");
      const totalW = ctx.measureText(digitsText).width;
      let cursorX = -totalW / 2;
      for (const ch of chars) {
        const chW = ctx.measureText(ch).width;
        const dPulse = Math.max(wholePulse, perDigitMap[ch] ?? 0);
        ctx.save();
        ctx.translate(cursorX + chW / 2, 0);
        if (dPulse > 0.01) {
          const s = 1 + 0.28 * dPulse;
          ctx.scale(s, s);
          ctx.shadowColor = baseColor;
          ctx.shadowBlur = 18 * dPulse;
        }
        ctx.fillStyle =
          dPulse > 0.12 ? lerpColorHex(baseColor, "#FFFFFF", dPulse * 0.78) : baseColor;
        ctx.fillText(ch, 0, 0);
        ctx.restore();
        cursorX += chW;
      }
    };
    const pulse180Bar = 1 + 0.42 * glow180Bar;
    const barSpanTickCount = 41;
    const drawWhite180Span = (
      fromCenterX: number,
      toEdgeX: number,
      labelPos: { x: number; y: number },
      spanAlpha: number,
      copySweepT: number,
      copyFlyT: number,
      copyColor: string
    ) => {
      // 1) Mevcut beyaz 6236 çentikleri (her çentiğin sağında ve solunda net boşluk bırakacak incelikte)
      ctx.save();
      ctx.globalAlpha = barFade * spanAlpha * 0.88;
      ctx.fillStyle = white180;
      for (let k = 0; k < barSpanTickCount; k++) {
        const tx = lerp(fromCenterX, toEdgeX, k / (barSpanTickCount - 1));
        ctx.fillRect(tx - 0.7, axisY - 13, 1.4, 26);
      }
      ctx.restore();

      // 2) 2938/3298 gösterilirken 3118 merkezinden geriye doğru mevcut beyaz çentiklerin üzerine çizilen turuncu/mavi çentikler
      // (Çembere uçuş sırasında dilim üzerindeki turuncu/mavi çentikler yerinde kalır; tam üstlerinden doğan kopya çentikler çembere kayar)
      if (copySweepT > 0.005) {
        const visibleCopies = Math.max(
          1,
          Math.floor(barSpanTickCount * clamp01(copySweepT))
        );
        ctx.save();
        for (let k = 0; k < visibleCopies; k++) {
          const ratio = k / (barSpanTickCount - 1);
          const staggerDelay = ratio * 0.42;
          const localFly =
            copyFlyT > 0.002
              ? clamp01((copyFlyT - staggerDelay) / 0.58)
              : 0;
          const copySpawnGlow =
            copyFlyT > 0.002 && localFly > 0.001 && localFly < 0.22
              ? Math.sin((localFly / 0.22) * Math.PI)
              : 0;

          const tx = lerp(fromCenterX, toEdgeX, ratio);
          const pop =
            copySweepT < 0.99
              ? Math.sin(
                  Math.PI *
                    clamp01((copySweepT * barSpanTickCount - k) / 2.2)
                )
              : 0;
          ctx.globalAlpha = barFade * spanAlpha;
          ctx.shadowColor = copyColor;
          ctx.shadowBlur = 8 * pop;
          ctx.fillStyle = pop > 0.1 ? lerpColorHex(copyColor, "#FFFFFF", pop * 0.45) : copyColor;
          ctx.fillRect(tx - 0.8, axisY - 15, 1.6, 30);

          if (copySpawnGlow > 0.02) {
            ctx.save();
            ctx.globalAlpha = barFade * spanAlpha * copySpawnGlow * 0.95;
            ctx.shadowColor = "#FFFFFF";
            ctx.shadowBlur = 10 * copySpawnGlow;
            ctx.fillStyle = lerpColorHex(copyColor, "#FFFFFF", 0.55 * copySpawnGlow);
            ctx.fillRect(tx - 1.0, axisY - 16, 2.0, 32);
            ctx.restore();
          }
        }
        ctx.restore();
      }

      if (circle180B03Alpha > 0.01) {
        drawSoftBarHighlightCircle(labelPos.x, labelPos.y - 9, 36, circle180B03Alpha * spanAlpha);
      }

      ctx.save();
      ctx.globalAlpha = barFade * spanAlpha;
      ctx.translate(labelPos.x, labelPos.y);
      if (pulse180Bar !== 1) ctx.scale(pulse180Bar, pulse180Bar);
      ctx.textAlign = "center";
      ctx.font = '700 26px "IBM Plex Mono", monospace';
      if (glow180Bar > 0.02) {
        ctx.strokeStyle = `rgba(254, 240, 138, ${glow180Bar.toFixed(2)})`;
        ctx.lineWidth = 2.4 * glow180Bar;
        ctx.lineJoin = "round";
        ctx.strokeText("180", 0, 0);
      }
      ctx.fillStyle = glow180Bar > 0.18 ? "#FEF08A" : white180;
      ctx.fillText("180", 0, 0);
      ctx.restore();
    };

    const orangeFlyBarT = p >= rimPlacementSeg.startProgress ? orangeTicksFlyT : 0;
    const blueFlyBarT = p >= rimPlacementSeg.startProgress ? blueTicksFlyT : 0;

    if (p >= segMark2938.startProgress) {
      const reveal2938 =
        p >= segMark3298.startProgress
          ? 1
          : hasExplicitSplitMarks
            ? easeOutCubic(clamp01((pMark2938 - 0.26) / 0.10))
            : easeOutCubic(clamp01(pMark2938 / 0.10));
      const cur2938X = lerp(top3118Pos.x, bar2938FinalPos.x, slideLeftT);
      const cur2938Y = lerp(top3118Pos.y, bar2938FinalPos.y, slideLeftT);

      if (reveal2938 > 0.01) {
        if (ptsCircleAlphaB03 > 0.01 && slideLeftT > 0.95) {
          drawSoftBarHighlightCircle(cur2938X, cur2938Y - 15, 66, ptsCircleAlphaB03 * reveal2938);
        }
        ctx.save();
        ctx.globalAlpha = barFade * reveal2938;
        if (slideLeftT > 0.25) {
          ctx.strokeStyle = SEKAR_COLORS.orange2938;
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(leftInnerX - 4, axisY - 18);
          ctx.lineTo(leftInnerX - 4, axisY + 28);
          ctx.stroke();
        }
        ctx.save();
        ctx.translate(cur2938X, cur2938Y);
        drawBarNumberWithDigits(
          "2938",
          SEKAR_COLORS.orange2938Light,
          b08PointsPulse,
          digitPulseMap
        );
        ctx.restore();
        ctx.restore();
      }

      if (slideLeftT > 0.20) {
        const a180L = clamp01((slideLeftT - 0.20) / 0.65);
        drawWhite180Span(
          midX - 6,
          leftInnerX - 0.5,
          pos180Left,
          a180L,
          orangeCopySweepT,
          orangeFlyBarT,
          SEKAR_COLORS.orange2938
        );
      }
    }

    if (p >= segMark3298.startProgress) {
      const reveal3298 =
        p >= segMark180.startProgress
          ? 1
          : hasExplicitSplitMarks
            ? easeOutCubic(clamp01((pMark3298 - 0.23) / 0.10))
            : easeOutCubic(clamp01(pMark3298 / 0.10));
      const cur3298X = lerp(top3118Pos.x, bar3298FinalPos.x, slideRightT);
      const cur3298Y = lerp(top3118Pos.y, bar3298FinalPos.y, slideRightT);

      if (reveal3298 > 0.01) {
        if (ptsCircleAlphaB03 > 0.01 && slideRightT > 0.95) {
          drawSoftBarHighlightCircle(cur3298X, cur3298Y - 15, 66, ptsCircleAlphaB03 * reveal3298);
        }
        ctx.save();
        ctx.globalAlpha = barFade * reveal3298;
        if (slideRightT > 0.25) {
          ctx.strokeStyle = SEKAR_COLORS.blue3298;
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(rightInnerX + 4, axisY - 18);
          ctx.lineTo(rightInnerX + 4, axisY + 28);
          ctx.stroke();
        }
        ctx.save();
        ctx.translate(cur3298X, cur3298Y);
        drawBarNumberWithDigits(
          "3298",
          SEKAR_COLORS.blue3298Light,
          b08PointsPulse,
          digitPulseMap
        );
        ctx.restore();
        ctx.restore();
      }

      if (slideRightT > 0.20) {
        const a180R = clamp01((slideRightT - 0.20) / 0.60);
        drawWhite180Span(
          midX + 6,
          rightInnerX + 0.5,
          pos180Right,
          a180R,
          blueCopySweepT,
          blueFlyBarT,
          SEKAR_COLORS.blue3298
        );
      }
    }

    ctx.restore(); // Üst grafik katmanı bitti
  }

  // --- ALT ÇEMBER (Sahne 3'ten (cx, 710, 355) silinmeden kayarak (cx, 1085, 325) olur) ---
  const slideT = easeInOutCubic(clamp01(pBar / 0.45));
  const circleCy = lerp(710, 1085, slideT);
  const radius = lerp(355, 325, slideT);
  const innerR = Math.round(radius * 0.175);
  const spread = 0.52;
  const nineAngle = -Math.PI;
  const angle2938 = nineAngle + spread;
  const angle3298 = nineAngle - spread;

  const pt3118 = { x: cx - radius, y: circleCy };

  const b09ArrowCamIn =
    segDiameterCopySlide && inB09DiamCopySpeech
      ? easeInOutCubic(clamp01(pDiameterCopySlide / 0.10))
      : 0;
  const b09ArrowCamOut =
    segDiameterCopySlide && p >= segDiameterCopySlide.startProgress
      ? easeInOutCubic(
          clamp01(
            (pDiameterCopySlide - Math.max(0.18, b09SlideEnd - 0.02)) / 0.14
          )
        )
      : 0;
  const b09CircArrowCamW = b09ArrowCamIn * (1 - b09ArrowCamOut);

  const rimFocusZoom = lerp(1.36, 1.24, diamCopyCamW);
  const rimFocusX = lerp(362, 405, diamCopyCamW);
  const baseCamZoomRaw =
    1 + (rimFocusZoom - 1) * rimFocusW + (hasDiameterCopySlideSeg ? 0.24 : 0.38) * axisFrameW;
  const baseCamFocusXRaw =
    cx + (rimFocusX - cx) * rimFocusW + ((hasDiameterCopySlideSeg ? 405 : 365) - cx) * axisFrameW;
  const withB09ArrowZoom = lerp(baseCamZoomRaw, 1.08, b09CircArrowCamW);
  const withB09ArrowX = lerp(baseCamFocusXRaw, 505, b09CircArrowCamW);
  const withB12OverviewZoom = lerp(withB09ArrowZoom, 0.94, b12OverviewCamW);
  const withB12OverviewX = lerp(withB09ArrowX, cx, b12OverviewCamW);
  const withB11PreviewZoom = lerp(withB12OverviewZoom, 1.22, b11RimPreviewW);
  const withB11PreviewX = lerp(withB12OverviewX, 460, b11RimPreviewW);
  const camZoom = lerp(withB11PreviewZoom, 1.32, ekFocusCamW);
  const camFocusX = lerp(withB11PreviewX, 398, ekFocusCamW);

  const worldToScreenX = (wx: number) => cx + (wx - camFocusX) * camZoom;
  const worldToScreenY = (wy: number) => circleCy + (wy - circleCy) * camZoom;

  // Sahne 3'te birleştirme yapılmadıysa (eski akış) alttaki formüller yumuşakça sönümlenir
  const s3CarryOut = hasS4UnitFlow ? 1 - easeOutCubic(clamp01(slideT / 0.55)) : 0;
  if (s3CarryOut > 0.02) {
    ctx.save();
    ctx.globalAlpha = s3CarryOut;
    const infoY = 1410;
    ctx.font = '700 32px "IBM Plex Mono", monospace';
    const eqRightExpr = "= 114 birim = 360 birim = 6236 birim";
    const eqSpaceW = ctx.measureText(" ").width;
    const row1TotalW =
      ctx.measureText("Çevre").width + eqSpaceW + ctx.measureText(eqRightExpr).width;
    const eqStartX =
      cx - row1TotalW / 2 + ctx.measureText("Çevre").width + eqSpaceW;
    const labelRightX = eqStartX - eqSpaceW;

    ctx.textAlign = "right";
    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.fillText("Çevre", labelRightX, infoY);
    ctx.textAlign = "left";
    ctx.fillText(eqRightExpr, eqStartX, infoY);

    ctx.textAlign = "right";
    ctx.fillStyle = SEKAR_COLORS.turquoise;
    ctx.fillText("Çap", labelRightX, infoY + 60);
    ctx.textAlign = "left";
    ctx.fillText(eqRightExpr, eqStartX, infoY + 60);
    ctx.restore();
  }

  const drawCircleAngleTick = (
    angle: number,
    color: string,
    reveal: number,
    halfLen = 18
  ) => {
    if (reveal <= 0.01) return;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    ctx.save();
    ctx.globalAlpha = reveal;
    ctx.strokeStyle = color;
    ctx.lineWidth = 4.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx + cosA * (radius - halfLen), circleCy + sinA * (radius - halfLen));
    ctx.lineTo(cx + cosA * (radius + halfLen), circleCy + sinA * (radius + halfLen));
    ctx.stroke();
    ctx.restore();
  };

  ctx.save();
  if (anyFocusW > 0.01) {
    const clipTop = lerp(0, 505, anyFocusW);
    const clipBot = 1920;
    ctx.beginPath();
    ctx.rect(0, clipTop, 1080, Math.max(10, clipBot - clipTop));
    ctx.clip();
  }
  ctx.translate(cx, circleCy);
  ctx.scale(camZoom, camZoom);
  ctx.translate(-camFocusX, -circleCy);

  // 60° ve 114 çentikleri (60x arkada ince/uzun açık gri, 19x önde kalın/kısa koyu gri, rakamlar hepsinin önünde)
  const ticks114AlphaS4 = Math.min(1, lerp(0.95, 0.65, slideT) + 0.30 * circGlowB11);
  drawCircumference360BlueTicksAndNumbers(ctx, cx, circleCy, radius, 1, 0.72, "ticks");

  // Taban dış çemberi (açık gri + B11 "Çevre" beyaz vurgusu)
  ctx.save();
  if (circGlowB11 > 0.01) {
    ctx.shadowColor = `rgba(255, 255, 255, ${(0.88 * circGlowB11).toFixed(2)})`;
    ctx.shadowBlur = 22 * circGlowB11;
  }
  ctx.strokeStyle =
    circGlowB11 > 0.01
      ? lerpColorHex("#CBD5E1", "#FFFFFF", circGlowB11)
      : `rgba(203, 213, 225, ${lerp(0.84, 0.62, slideT)})`;
  ctx.lineWidth = 4.5 + 3.2 * circGlowB11;
  ctx.beginPath();
  ctx.arc(cx, circleCy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Yatay çap & merkez küçük dikey çentik (gri + B11 beyaz vurgu)
  const centerPulse = Math.max(
    p >= segAxisFocus.startProgress && p < s4AxisFocusEndP
      ? Math.sin(Math.PI * clamp01(pAxisFocus / 0.25))
      : 0,
    pulse3118B08,
    pulse3118B09
  );
  ctx.save();
  if (axisGlowB11 > 0.01) {
    ctx.shadowColor = `rgba(255, 255, 255, ${(0.92 * axisGlowB11).toFixed(2)})`;
    ctx.shadowBlur = 20 * axisGlowB11;
  }
  ctx.strokeStyle =
    axisGlowB11 > 0.01
      ? lerpColorHex("#94A3B8", "#FFFFFF", axisGlowB11)
      : "rgba(148, 163, 184, 0.72)";
  ctx.lineWidth = 3 + 3.2 * axisGlowB11;
  ctx.beginPath();
  ctx.moveTo(cx - radius, circleCy);
  ctx.lineTo(cx + radius, circleCy);
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2.6 + centerPulse * 1.8;
  ctx.beginPath();
  ctx.moveTo(cx, circleCy - (10 + centerPulse * 5));
  ctx.lineTo(cx, circleCy + (10 + centerPulse * 5));
  ctx.stroke();

  // Çevrede 114 dış çentik (60x önünde) ve tüm çevre rakamları (çentiklerin önünde)
  drawCircumference114TicksAndNumbers(
    ctx,
    cx,
    circleCy,
    radius,
    114,
    ticks114AlphaS4,
    false,
    1,
    0,
    undefined,
    false,
    "ticks"
  );
  drawCircumference360BlueTicksAndNumbers(ctx, cx, circleCy, radius, 1, 0.72, "numbers");
  drawCircumference114TicksAndNumbers(
    ctx,
    cx,
    circleCy,
    radius,
    114,
    ticks114AlphaS4,
    false,
    1,
    0,
    undefined,
    false,
    "numbers"
  );
  drawDiameterAxisTicksAndLabels(ctx, cx, circleCy, radius, {
    showTicks: false,
    tickHalfLen: 3.5 + 1.8 * axisGlowB11,
    tickColor: "rgba(148, 163, 184, 0.7)",
    tickWidth: 1.3 + 1.1 * axisGlowB11,
    labelAlpha114: 0,
    labelAlpha6236: 0,
  });

  // Sahne 3'te birleştirme + isim dönüşümü zaten tamamlandığı için Sahne 4 doğrudan birleşik "114 sure / 360 derece / 6236 ayet" ile açılır;
  // eski akışta Sahne 4 içinde birim birleştirme/isimlendirme varsa aynı efektler korunur.
  let unitLbl114 = hasS4UnitFlow ? "114 birim" : "114 sure";
  let unitLbl360 = hasS4UnitFlow ? "360 birim" : "360 derece";
  let unitLbl6236 = hasS4UnitFlow ? "6236 birim" : "6236 ayet";
  let uAlpha114 = 1;
  let uAlpha360 = 1;
  let uAlpha6236 = 1;
  let uGlow114 = 0;
  let uGlow360 = 0;
  let uGlow6236 = 0;

  const typeUnitWord = (prog: number, word: string) => {
    const count = Math.floor(prog * word.length + 0.001);
    if (prog >= 0.999) return word;
    if (count <= 0) return prog > 0.01 ? "│" : "";
    return `${word.slice(0, count)}│`;
  };

  const unitWords = segUnitNames.wordTimings?.length
    ? segUnitNames.wordTimings
    : buildEstimatedWordTimings(
        segUnitNames.text ? normalizeNumbersForTts(segUnitNames.text) : undefined
      );
  const rUnitFadeStart = findWordRatioInTimings(
    unitWords,
    ["değiştirmek", "degistirmek", "isimlerini"],
    0.20,
    2
  );
  const rUnitSure = findWordRatioInTimings(unitWords, ["sure"], 0.56, 6);
  const rUnitAyet = findWordRatioInTimings(unitWords, ["ayet"], 0.72, 8);
  const rUnitDerece = findWordRatioInTimings(
    unitWords,
    ["derece"],
    lerp(rUnitSure + 0.10, rUnitAyet - 0.04, 0.25),
    6
  );
  const rUnitClearEnd = Math.min(rUnitSure - 0.03, Math.max(rUnitFadeStart + 0.14, 0.34));
  const rUnitSureStart = Math.max(rUnitClearEnd, rUnitSure - 0.03);
  const rUnitDereceStart = Math.max(rUnitSureStart + 0.05, rUnitDerece - 0.03);
  const rUnitAyetStart = Math.min(0.84, Math.max(rUnitDereceStart + 0.05, rUnitAyet - 0.03));

  const unitLockAtP = circ6236Seg.startProgress;
  if (hasS4UnitFlow) {
    if (p >= unitLockAtP) {
      unitLbl114 = "114 sure";
      unitLbl360 = "360 derece";
      unitLbl6236 = "6236 ayet";
    } else if (segUnitNames.found && p >= segUnitNames.startProgress) {
      if (pUnitNames < rUnitClearEnd) {
        const fadeAt = Math.max(0.08, rUnitFadeStart - 0.02);
        const fadeBirim =
          pUnitNames < fadeAt
            ? 1
            : 1 - easeInOutCubic(clamp01((pUnitNames - fadeAt) / Math.max(0.08, rUnitClearEnd - fadeAt)));
        const glowBirim =
          pUnitNames <= rUnitClearEnd
            ? speakPulse(pUnitNames, Math.max(0.02, rUnitFadeStart - 0.12), rUnitClearEnd)
            : 0;
        uAlpha114 = fadeBirim;
        uAlpha360 = fadeBirim;
        uAlpha6236 = fadeBirim;
        uGlow114 = glowBirim;
        uGlow360 = glowBirim;
        uGlow6236 = glowBirim;
      } else {
        const tSure = clamp01((pUnitNames - rUnitSureStart) / 0.11);
        const tDerece = clamp01((pUnitNames - rUnitDereceStart) / 0.10);
        const ayetDur = Math.max(0.05, Math.min(0.11, 0.96 - rUnitAyetStart));
        const tAyet = clamp01((pUnitNames - rUnitAyetStart) / ayetDur);

        unitLbl114 = `114 ${typeUnitWord(tSure, "sure")}`;
        unitLbl360 = `360 ${typeUnitWord(tDerece, "derece")}`;
        unitLbl6236 = `6236 ${typeUnitWord(tAyet, "ayet")}`;

        uAlpha114 = tSure > 0.01 ? 1 : 0;
        uAlpha360 = tDerece > 0.01 ? 1 : 0;
        uAlpha6236 = tAyet > 0.01 ? 1 : 0;

        uGlow114 = speakPulse(tSure, 0.05, 0.95) * 0.45;
        uGlow360 = speakPulse(tDerece, 0.05, 0.95) * 0.45;
        uGlow6236 = speakPulse(tAyet, 0.05, 0.95) * 0.45;
      }
    }
  }

  // Birleştirme durumu: Sahne 3'te tamamlandıysa doğrudan 1 olarak devam eder
  const unitMergeT = !hasS4UnitFlow
    ? 1
    : hasExplicitMergeSeg
      ? p >= segUnitNames.startProgress
        ? 1
        : p >= segUnitMerge!.startProgress
          ? easeInOutCubic(clamp01((pUnitMerge - 0.03) / 0.38))
          : 0
      : p >= rimPlacementSeg.startProgress
        ? 1
        : p >= unitLockAtP
          ? easeInOutCubic(clamp01((pCirc6236 - 0.02) / 0.22))
          : 0;
  const preMergeCircLineAlpha = !hasS4UnitFlow
    ? 0
    : hasExplicitMergeSeg
      ? p < segUnitMerge!.startProgress
        ? 1
        : 1 - easeOutCubic(clamp01(pUnitMerge / 0.18))
      : p < unitLockAtP
        ? 1
        : 1 - easeOutCubic(clamp01(pCirc6236 / 0.14));
  const mergedCircLineProg = !hasS4UnitFlow
    ? 1
    : hasExplicitMergeSeg
      ? p >= segUnitNames.startProgress
        ? 1
        : p >= segUnitMerge!.startProgress
          ? easeInOutCubic(clamp01((pUnitMerge - 0.43) / 0.24))
          : 0
      : p >= rimPlacementSeg.startProgress
        ? 1
        : p >= unitLockAtP
          ? easeInOutCubic(clamp01((pCirc6236 - 0.27) / 0.17))
          : 0;
  const mergedAxisLineProg = !hasS4UnitFlow
    ? 1
    : hasExplicitMergeSeg
      ? p >= segUnitNames.startProgress
        ? 1
        : p >= segUnitMerge!.startProgress
          ? easeInOutCubic(clamp01((pUnitMerge - 0.68) / 0.27))
          : 0
      : p >= rimPlacementSeg.startProgress
        ? 1
        : p >= unitLockAtP
          ? easeInOutCubic(clamp01((pCirc6236 - 0.47) / 0.19))
          : 0;

  drawStackedCircleAndAxisUnits(ctx, cx, circleCy, radius, {
    circAlpha114: lerp(0.96, 0.86, slideT),
    circAlpha360: lerp(0.96, 0.86, slideT),
    circAlpha6236: lerp(0.96, 0.86, slideT),
    circLabel114: unitLbl114,
    circLabel360: unitLbl360,
    circLabel6236: unitLbl6236,
    axisAlpha114: lerp(0.96, 0.86, slideT),
    axisAlpha360: lerp(0.96, 0.86, slideT),
    axisAlpha6236: lerp(0.96, 0.86, slideT),
    axisLabel114: unitLbl114,
    axisLabel360: unitLbl360,
    axisLabel6236: unitLbl6236,
    circGlow114: Math.max(circPulse114, b09UnitsPulse, b11AllUnitsPulse),
    circGlow360: Math.max(circPulse360, b09UnitsPulse, b11AllUnitsPulse),
    circGlow6236: Math.max(circPulse6236, b09UnitsPulse, pulse6236B11, b11AllUnitsPulse),
    axisGlow114: Math.max(axisPulse114, b09UnitsPulse, b11AllUnitsPulse),
    axisGlow360: Math.max(axisPulse360, b09UnitsPulse, b11AllUnitsPulse),
    axisGlow6236: Math.max(axisPulse6236, b09UnitsPulse, pulse6236B11, b11AllUnitsPulse),
    fixedUnitCol: true,
    unitAlpha114: uAlpha114,
    unitAlpha360: uAlpha360,
    unitAlpha6236: uAlpha6236,
    unitGlow114: uGlow114,
    unitGlow360: uGlow360,
    unitGlow6236: uGlow6236,
    circOffsetX: lerp(28, 18, slideT),
    circTopRatio: 0.72,
    fontPx: 34,
    axisMergeT: unitMergeT,
    preMergeCircLineAlpha,
    mergedCircLineProg,
    mergedAxisLineProg,
    circArrowLightSlideT: hasDiameterCopySlideSeg ? b09CircArrowSlideT : b11ArrowSlideT,
    axisArrowLightSlideT: hasDiameterCopySlideSeg ? 0 : b11ArrowSlideT,
    overallAlpha: unitsFadeOut,
  });

  // 0° başlangıç çentiği sağda
  drawCircleAngleTick(0, "#F8FAFC", 1, 14);
  if (p >= segCircleIntro.startProgress) {
    const zFade =
      p >= circ6236Seg.startProgress
        ? 1
        : easeOutCubic(clamp01((pCircleIntro - 0.35) / 0.35));
    if (zFade > 0.01) {
      ctx.save();
      ctx.globalAlpha = zFade;
      ctx.textAlign = "left";
      ctx.fillStyle = "#F8FAFC";
      ctx.font = '700 28px "IBM Plex Mono", monospace';
      ctx.fillText("0", cx + radius + 118, circleCy - 18);
      ctx.restore();
    }
  }

  // --- ZAMANLAMALI KAYMA İLERLEMELERİ (SESLENDİRMEYLE TAM SENKRON) ---
  // 1) 3118: Eski 13-segment düzeninde s4-circle-3118-lift/land ile; yeni akışta circ6236Seg ikinci yarısında ("tam orta noktası da üçbinyüzonsekizdir") taşınır
  const circ6236Words = circ6236Seg.wordTimings?.length
    ? circ6236Seg.wordTimings
    : buildEstimatedWordTimings(
        circ6236Seg.text ? normalizeNumbersForTts(circ6236Seg.text) : undefined
      );
  const r6236NumWord = findWordSequenceRatioInTimings(
    circ6236Words,
    ["6236", ["altı", "bin"], "altı"],
    0.14,
    1
  );
  const r6236MidWord = findWordSequenceRatioInTimings(
    circ6236Words,
    ["orta", "noktası", "üçbinyüzonsekizdir", ["üç", "bin", "yüz"], "3118"],
    0.50,
    4
  );
  const circ6236Span = Math.max(0.005, circ6236Seg.endProgress - circ6236Seg.startProgress);

  const lift3118At = hasExplicit3118Segs
    ? seg3118Lift.startProgress +
      Math.max(0.005, seg3118Lift.endProgress - seg3118Lift.startProgress) * 0.56
    : circ6236Seg.startProgress + circ6236Span * clamp01(Math.max(0.42, r6236MidWord - 0.04));
  const land3118At = hasExplicit3118Segs
    ? seg3118Land.startProgress +
      Math.max(0.005, seg3118Land.endProgress - seg3118Land.startProgress) * 0.96
    : circ6236Seg.startProgress + circ6236Span * 0.96;
  const landed3118CutoffP = rimPlacementSeg.startProgress;

  const raw3118 =
    p >= lift3118At
      ? clamp01((p - lift3118At) / Math.max(0.005, land3118At - lift3118At))
      : 0;
  const arrived3118 =
    p >= landed3118CutoffP
      ? 1
      : p >= lift3118At
        ? lerp(raw3118, easeInOutCubic(raw3118), 0.45)
        : 0;

  // (2938 & 3298 çevre yayı ve çubuk uçuşu zamanlamaları üstte hesaplandı)

  // --- ÇEVRE YAYI VE 6236 TAMAMLANMASI ---
  // circ6236Seg'de beyaz çevre yayı 0 -> -2π'ye tamamlanır ("Çemberimiz 6236 alt birimden oluşuyor...")
  const whiteSweepEndR = hasExplicit3118Segs ? 0.68 : Math.max(0.34, r6236MidWord - 0.04);
  let whiteSweepAngle = 0;
  if (p >= circ6236Seg.startProgress && p < rimPlacementSeg.startProgress) {
    whiteSweepAngle = lerp(
      0,
      -Math.PI * 2,
      easeInOutCubic(clamp01((pCirc6236 - 0.04) / Math.max(0.18, whiteSweepEndR - 0.04)))
    );
  } else if (p >= rimPlacementSeg.startProgress) {
    whiteSweepAngle = -Math.PI * 2;
  }

  if (whiteSweepAngle < -0.01) {
    ctx.strokeStyle = "#CBD5E1";
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.arc(cx, circleCy, radius, 0, whiteSweepAngle, true);
    ctx.stroke();
  }

  // IŞIKLI YAY (0° -> 2938 -> 3298 -> bekleme -> 6236 tam çember + beyaz sönme)
  if (p >= rimPlacementSeg.startProgress && p < nextAfterRimStart) {
    const b11GapSec = Math.max(
      0.22,
      (nextAfterRimStart - rimPlacementEndP) * effectiveSceneDur
    );
    let wait15Sec = 0;
    let complete6236Sec = 0;
    let fadeGlowSec = 0;
    if (b11GapSec >= 2.2) {
      wait15Sec = Math.min(1.5, b11GapSec * 0.46);
      complete6236Sec = Math.min(1.1, b11GapSec * 0.34);
      fadeGlowSec = b11GapSec - wait15Sec - complete6236Sec;
    } else {
      wait15Sec = b11GapSec * 0.24;
      complete6236Sec = b11GapSec * 0.46;
      fadeGlowSec = b11GapSec * 0.30;
    }

    const holdEndP =
      rimPlacementEndP + wait15Sec / effectiveSceneDur;
    const completeEndP = holdEndP + complete6236Sec / effectiveSceneDur;
    const fadeEndP = Math.min(
      nextAfterRimStart,
      completeEndP + fadeGlowSec / effectiveSceneDur
    );

    const arc6236Prog =
      p >= holdEndP
        ? easeInOutCubic(
            clamp01((p - holdEndP) / Math.max(0.002, completeEndP - holdEndP))
          )
        : 0;

    let glowEndAngle = 0;
    if (arc6236Prog > 0.001) {
      glowEndAngle = lerp(angle3298, -Math.PI * 2, arc6236Prog);
    } else if (arc3298Prog > 0.001) {
      glowEndAngle = lerp(angle2938, angle3298, arc3298Prog);
    } else {
      glowEndAngle = lerp(0, angle2938, arc2938Prog);
    }

    const glowInAlpha = easeOutCubic(clamp01(pRimPlacement / 0.04));
    const glowOutAlpha =
      p <= completeEndP
        ? 1
        : 1 -
          easeInOutCubic(
            clamp01((p - completeEndP) / Math.max(0.002, fadeEndP - completeEndP))
          );
    const glowArcAlpha = glowInAlpha * glowOutAlpha;

    if (glowArcAlpha > 0.01 && glowEndAngle < -0.008) {
      ctx.save();
      ctx.globalAlpha = glowArcAlpha;
      ctx.lineCap = "round";

      ctx.shadowColor = "rgba(255, 255, 255, 0.96)";
      ctx.shadowBlur = 24;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.56)";
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.arc(cx, circleCy, radius, 0, glowEndAngle, true);
      ctx.stroke();

      ctx.shadowColor = "#FFFFFF";
      ctx.shadowBlur = 12;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 7.5;
      ctx.beginPath();
      ctx.arc(cx, circleCy, radius, 0, glowEndAngle, true);
      ctx.stroke();

      if (arc6236Prog < 0.995) {
        const tipX = cx + Math.cos(glowEndAngle) * radius;
        const tipY = circleCy + Math.sin(glowEndAngle) * radius;
        const tipHalo = ctx.createRadialGradient(tipX, tipY, 2, tipX, tipY, 22);
        tipHalo.addColorStop(0, "rgba(255, 255, 255, 1)");
        tipHalo.addColorStop(0.45, "rgba(255, 255, 255, 0.72)");
        tipHalo.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.shadowBlur = 0;
        ctx.fillStyle = tipHalo;
        ctx.beginPath();
        ctx.arc(tipX, tipY, 22, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(tipX, tipY, 6.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // B11 ("Bir Merkez noktası ve 180 birimlik iki yay! Burada bize, 360 birimlik bir çember matematiğinin tarif edildiğini...") vurguları
  const b13Words = segAxisFocus.wordTimings?.length
    ? segAxisFocus.wordTimings
    : buildEstimatedWordTimings(
        segAxisFocus.text ? normalizeNumbersForTts(segAxisFocus.text) : undefined
      );
  const rB13MerkezStart = findWordRatioInTimings(b13Words, ["merkez"], 0.01, 0, false);
  const rB13MerkezEnd = findWordRatioInTimings(b13Words, ["noktası", "noktasi"], 0.16, 0, true);
  const rB13YayStart = findWordSequenceRatioInTimings(b13Words, ["180", ["yüz", "seksen"], "birimlik"], 0.14, 1, false);
  const rB13YayEnd = findWordRatioInTimings(b13Words, ["yay"], 0.36, 3, true);
  const rB13ImagStart = findWordSequenceRatioInTimings(
    b13Words,
    [["360", "birimlik"], ["üç", "yüz", "altmış", "birimlik"], ["üç", "yüz", "altmış"], ["iç", "açıları"], "açıları", "360", "çember"],
    0.42,
    4,
    false
  );

  const inB13Speech =
    hasAxisFocusSeg && p >= segAxisFocus.startProgress && p <= segAxisFocus.endProgress;
  const pulse3118B13 = inB13Speech
    ? speakPulse(
        pAxisFocus,
        Math.max(0.005, rB13MerkezStart),
        Math.max(rB13MerkezStart + 0.14, rB13MerkezEnd + 0.08)
      )
    : 0;
  const pulseTwoArcsB13 = inB13Speech
    ? speakPulse(
        pAxisFocus,
        Math.max(0.08, rB13YayStart),
        Math.max(rB13YayStart + 0.16, rB13YayEnd + 0.05)
      )
    : 0;

  const pulse3118Rim = Math.max(pulse3118B08, pulse3118B09, pulse3118B13, pulseRimMeasuresB11 * 0.75);
  const pulseTwoArcsRim = Math.max(pulseTwoArcsB09, pulseTwoArcsB13, pulseRimMeasuresB11 * 0.85);

  // 2938..3118 (SARI 180 yay) ve 3118..3298 (MAVİ 180 yay) + Dilimli grafikten 180 kayma zamanlaması (Bölüm 08 / seg180Glide)
  const fly180TopStartR = hasSeparateGlideTargets
    ? clamp01(Math.max(0.06, Math.min(0.48, Math.min(rGlide180, rGlide2938) - 0.04)))
    : clamp01(Math.max(0.42, Math.min(0.72, rGlideOnlari - 0.02)));
  const fly180TopEndR = hasSeparateGlideTargets
    ? clamp01(Math.max(fly180TopStartR + 0.22, Math.min(0.76, rGlide2938 + 0.14)))
    : clamp01(Math.max(fly180TopStartR + 0.20, 0.90));
  const botAnchorR =
    rGlide180_2 >= 0 && rGlide3298 >= 0
      ? Math.min(rGlide180_2, rGlide3298)
      : rGlide3298 >= 0
        ? rGlide3298
        : rGlide180_2;
  const fly180BotStartR = hasSeparateGlideTargets
    ? clamp01(Math.max(fly180TopStartR + 0.12, Math.min(0.72, botAnchorR - 0.08)))
    : clamp01(Math.min(0.78, fly180TopStartR + 0.05));
  const fly180BotEndR = hasSeparateGlideTargets
    ? clamp01(Math.max(fly180BotStartR + 0.20, Math.min(0.95, rGlide3298 + 0.15)))
    : clamp01(Math.max(fly180BotStartR + 0.20, 0.96));

  const fly180TopT = usesSplitSlideFlow
    ? p >= slidePrimarySeg.startProgress
      ? 1
      : 0
    : has180GlideSeg
      ? p >= seg180GlidePostStart
        ? 1
        : p >= seg180Glide!.startProgress
          ? easeInOutCubic(
              clamp01((p180Glide - fly180TopStartR) / Math.max(0.08, fly180TopEndR - fly180TopStartR))
            )
          : 0
      : p >= segAxisSlide.startProgress
        ? 1
        : 0;
  const fly180BotT = usesSplitSlideFlow
    ? p >= slidePrimarySeg.startProgress
      ? 1
      : 0
    : has180GlideSeg
      ? p >= seg180GlidePostStart
        ? 1
        : p >= seg180Glide!.startProgress
          ? easeInOutCubic(
              clamp01((p180Glide - fly180BotStartR) / Math.max(0.08, fly180BotEndR - fly180BotStartR))
            )
          : 0
      : p >= segAxisSlide.startProgress
        ? 1
        : 0;

  const arcGoldSweepT = usesSplitSlideFlow
    ? 1
    : has180GlideSeg
      ? p >= seg180GlidePostStart
        ? 1
        : easeInOutCubic(clamp01((fly180TopT - 0.12) / 0.86))
      : 1;
  const arcBlueSweepT = usesSplitSlideFlow
    ? 1
    : has180GlideSeg
      ? p >= seg180GlidePostStart
        ? 1
        : easeInOutCubic(clamp01((fly180BotT - 0.12) / 0.86))
      : 1;

  const goldArcAlpha = usesSplitSlideFlow
    ? p >= slidePrimarySeg.startProgress
      ? easeOutCubic(clamp01(pSlidePrimary / 0.14))
      : 0
    : has180GlideSeg
      ? p >= seg180GlidePostStart
        ? 1
        : p >= seg180Glide!.startProgress
          ? easeOutCubic(clamp01(arcGoldSweepT / 0.28))
          : 0
      : p >= segAxisSlide.startProgress
        ? easeOutCubic(clamp01(pAxisSlide / 0.14))
        : 0;
  const blueArcAlpha = usesSplitSlideFlow
    ? goldArcAlpha
    : has180GlideSeg
      ? p >= seg180GlidePostStart
        ? 1
        : p >= seg180Glide!.startProgress
          ? easeOutCubic(clamp01(arcBlueSweepT / 0.28))
          : 0
      : goldArcAlpha;
  const arcPulse180 = Math.max(
    has180GlideSeg && p >= seg180Glide!.startProgress && p < seg180GlidePostStart
      ? 3.0 * Math.sin(Math.PI * clamp01((Math.max(fly180TopT, fly180BotT) - 0.25) / 0.72))
      : 0,
    3.5 * pulseTwoArcsB09,
    3.0 * pulseRimMeasuresB11
  );
  const twoArcScale = 1 + 0.036 * pulseTwoArcsRim;

  if (goldArcAlpha > 0.01 && arcGoldSweepT > 0.005) {
    ctx.save();
    ctx.globalAlpha = goldArcAlpha;
    if (twoArcScale !== 1) {
      ctx.translate(cx, circleCy);
      ctx.scale(twoArcScale, twoArcScale);
      ctx.translate(-cx, -circleCy);
    }
    if (pulseTwoArcsRim > 0.02) {
      ctx.shadowColor = `rgba(249, 115, 22, ${(0.85 * pulseTwoArcsRim).toFixed(2)})`;
      ctx.shadowBlur = 24 * pulseTwoArcsRim;
    }
    ctx.strokeStyle =
      pulseTwoArcsRim > 0.02
        ? lerpColorHex(SEKAR_COLORS.orange2938, "#FDBA74", pulseTwoArcsRim * 0.72)
        : SEKAR_COLORS.orange2938;
    ctx.lineWidth = 10.5 + arcPulse180 + 5.0 * pulseTwoArcsRim;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, circleCy, radius, angle2938, lerp(angle2938, nineAngle, arcGoldSweepT), true);
    ctx.stroke();
    ctx.restore();
  }
  if (blueArcAlpha > 0.01 && arcBlueSweepT > 0.005) {
    ctx.save();
    ctx.globalAlpha = blueArcAlpha;
    if (twoArcScale !== 1) {
      ctx.translate(cx, circleCy);
      ctx.scale(twoArcScale, twoArcScale);
      ctx.translate(-cx, -circleCy);
    }
    if (pulseTwoArcsRim > 0.02) {
      ctx.shadowColor = `rgba(59, 130, 246, ${(0.85 * pulseTwoArcsRim).toFixed(2)})`;
      ctx.shadowBlur = 24 * pulseTwoArcsRim;
    }
    ctx.strokeStyle =
      pulseTwoArcsRim > 0.02
        ? lerpColorHex(SEKAR_COLORS.blue3298, "#93C5FD", pulseTwoArcsRim * 0.72)
        : SEKAR_COLORS.blue3298;
    ctx.lineWidth = 10.5 + arcPulse180 + 5.0 * pulseTwoArcsRim;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, circleCy, radius, angle3298, lerp(angle3298, nineAngle, arcBlueSweepT), false);
    ctx.stroke();
    ctx.restore();
  }

  // "6236" yazısı (0° yanında, circ6236Seg sırasında belirir ve B11/B13'te de vurgulanır)
  const rOutro6236 = findWordSequenceRatioInTimings(
    segOutro.wordTimings,
    ["altıbinikiyüzotuzaltı", ["altı", "bin", "iki"], "6236"],
    0.10,
    2
  );
  const show6236End =
    p >= rimPlacementSeg.startProgress
      ? 1
      : p >= circ6236Seg.startProgress
        ? easeOutCubic(clamp01((pCirc6236 - Math.max(0.06, r6236NumWord - 0.04)) / 0.24))
        : 0;
  if (show6236End > 0.01) {
    const p6236EndGlow = Math.max(
      p >= circ6236Seg.startProgress && p < rimPlacementSeg.startProgress
        ? speakPulse(pCirc6236, Math.max(0.04, r6236NumWord - 0.04), Math.min(0.46, r6236NumWord + 0.22))
        : 0,
      pulse6236B11,
      hasExplicitS4Outro && p >= segOutro.startProgress && p <= segOutro.endProgress
        ? speakPulse(pOutro, Math.max(0.03, rOutro6236 - 0.02), Math.min(0.28, rOutro6236 + 0.10))
        : 0
    );
    ctx.save();
    ctx.globalAlpha = show6236End;
    ctx.translate(cx + radius + 118, circleCy + 20);
    if (p6236EndGlow > 0.01) {
      const s = 1 + 0.26 * p6236EndGlow;
      ctx.scale(s, s);
      ctx.shadowColor = SEKAR_COLORS.turquoise;
      ctx.shadowBlur = 22 * p6236EndGlow;
    }
    ctx.textAlign = "left";
    ctx.fillStyle = p6236EndGlow > 0.2 ? "#FFFFFF" : "#F8FAFC";
    ctx.font = '700 28px "IBM Plex Mono", monospace';
    ctx.fillText("6236", 0, 0);
    ctx.restore();
  }

  // Çentikler (3118, 2938, 3298)
  if (p >= landed3118CutoffP) {
    const tick3118Scale = 1 + 0.32 * pulse3118Rim;
    drawCircleAngleTick(
      nineAngle,
      pulse3118Rim > 0.05 ? "#FEF08A" : "#F8FAFC",
      1,
      Math.round(18 * tick3118Scale)
    );
    if (pulse3118Rim > 0.02) {
      ctx.save();
      ctx.translate(pt3118.x, pt3118.y);
      ctx.scale(1 + 0.34 * pulse3118Rim, 1 + 0.34 * pulse3118Rim);
      ctx.shadowColor = "rgba(255, 255, 255, 0.95)";
      ctx.shadowBlur = 22 * pulse3118Rim;
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  } else if (arrived3118 > 0.55) {
    drawCircleAngleTick(nineAngle, "#F8FAFC", clamp01((arrived3118 - 0.55) / 0.40), 18);
  }

  const drawBoldPointTick = (
    angle: number,
    color: string,
    reveal: number,
    innerLen = 20,
    outerLen = 36
  ) => {
    if (reveal <= 0.01) return;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const popFlash = reveal < 1 ? Math.sin(reveal * Math.PI) : 0;
    ctx.save();
    ctx.globalAlpha = reveal;
    if (popFlash > 0.02) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 18 * popFlash;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 5.4 + 2.0 * popFlash;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx + cosA * (radius - innerLen), circleCy + sinA * (radius - innerLen));
    ctx.lineTo(cx + cosA * (radius + outerLen), circleCy + sinA * (radius + outerLen));
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.arc(cx + cosA * radius, circleCy + sinA * radius, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  // Dilimli grafikten uçarak çember üzerindeki 2938..3118 (turuncu) ve 3118..3298 (mavi) aralıklarına yerleşen kopya çentikler (2x yoğun, araları net ayrık)
  const barTickTotal = 41;
  if (orangeTicksFlyT > 0.002 && p < s4ExitStartP) {
    const landedFade = p >= nextAfterRimStart ? 0.56 : 0.90;
    ctx.save();
    ctx.strokeStyle = SEKAR_COLORS.orange2938;
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    for (let i = 0; i < barTickTotal; i++) {
      const ratio = i / (barTickTotal - 1);
      const staggerDelay = ratio * 0.42;
      const localT = clamp01((orangeTicksFlyT - staggerDelay) / 0.58);
      if (localT < 0.995) continue;
      const ang = lerp(nineAngle, angle2938, ratio);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      ctx.globalAlpha = landedFade;
      ctx.beginPath();
      ctx.moveTo(cx + ca * (radius - 10), circleCy + sa * (radius - 10));
      ctx.lineTo(cx + ca * (radius + 10), circleCy + sa * (radius + 10));
      ctx.stroke();
    }
    ctx.restore();
  }
  if (blueTicksFlyT > 0.002 && p < s4ExitStartP) {
    const landedFade = p >= nextAfterRimStart ? 0.56 : 0.90;
    ctx.save();
    ctx.strokeStyle = SEKAR_COLORS.blue3298;
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    for (let i = 0; i < barTickTotal; i++) {
      const ratio = i / (barTickTotal - 1);
      const staggerDelay = ratio * 0.42;
      const localT = clamp01((blueTicksFlyT - staggerDelay) / 0.58);
      if (localT < 0.995) continue;
      const ang = lerp(nineAngle, angle3298, ratio);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      ctx.globalAlpha = landedFade;
      ctx.beginPath();
      ctx.moveTo(cx + ca * (radius - 10), circleCy + sa * (radius - 10));
      ctx.lineTo(cx + ca * (radius + 10), circleCy + sa * (radius + 10));
      ctx.stroke();
    }
    ctx.restore();
  }

  if (p >= nextAfterRimStart) {
    drawBoldPointTick(angle2938, SEKAR_COLORS.orange2938, 1);
    drawBoldPointTick(angle3298, SEKAR_COLORS.blue3298, 1);
  } else if (p >= rimPlacementSeg.startProgress) {
    if (arc2938Prog >= 0.94) {
      const r2938Tick = easeOutCubic(
        clamp01((p - fly2938StartP) / Math.max(0.004, fly2938DurP * 0.45))
      );
      drawBoldPointTick(
        angle2938,
        SEKAR_COLORS.orange2938,
        Math.max(0.45, r2938Tick)
      );
    }
    if (arc3298Prog >= 0.94) {
      const r3298Tick = easeOutCubic(
        clamp01((p - fly3298StartP) / Math.max(0.004, fly3298DurP * 0.45))
      );
      drawBoldPointTick(
        angle3298,
        SEKAR_COLORS.blue3298,
        Math.max(0.45, r3298Tick)
      );
    }
  }

  // S04·B13 İkinci Cümle (opsiyonel legacy segment veya s4-axis-focus)
  if (hasAxisFocusSeg && p >= segAxisFocus.startProgress && p <= s4AxisFocusEndP) {
    const axisSpan = Math.max(
      0.01,
      segAxisFocus.endProgress - segAxisFocus.startProgress
    );
    const imagStartP = segAxisFocus.startProgress + axisSpan * rB13ImagStart;
    if (p >= imagStartP) {
      const imagFadeInDurP = Math.min(0.45 / effectiveSceneDur, axisSpan * 0.14);
      const imagInA = easeOutCubic(
        clamp01((p - imagStartP) / Math.max(0.003, imagFadeInDurP))
      );
      const ekFocusSpan = hasAxisFocusEkSeg
        ? Math.max(0.01, segAxisFocusEk.endProgress - segAxisFocusEk.startProgress)
        : 0;
      const imagFadeOutEndP = hasAxisFocusEkSeg
        ? Math.min(
            segAxisSlide.found ? segAxisSlide.startProgress : s4AxisFocusEndP,
            segAxisFocusEk.startProgress + Math.min(0.55 / effectiveSceneDur, ekFocusSpan * 0.10)
          )
        : segAxisSlide.found
          ? segAxisSlide.startProgress
          : s4AxisFocusEndP;
      const imagFadeOutStartP = Math.max(
        imagStartP + 0.004,
        Math.min(segAxisFocus.endProgress, imagFadeOutEndP - Math.min(0.50 / effectiveSceneDur, axisSpan * 0.14))
      );
      const imagOutA =
        p <= imagFadeOutStartP
          ? 1
          : 1 -
            easeInOutCubic(
              clamp01(
                (p - imagFadeOutStartP) /
                  Math.max(0.003, imagFadeOutEndP - imagFadeOutStartP)
              )
            );
      const imagAlpha = imagInA * imagOutA;

      if (imagAlpha > 0.01) {
        const pt2938World = {
          x: cx + Math.cos(angle2938) * radius,
          y: circleCy + Math.sin(angle2938) * radius,
        };
        const pt3298World = {
          x: cx + Math.cos(angle3298) * radius,
          y: circleCy + Math.sin(angle3298) * radius,
        };
        const rImag = Math.hypot(
          pt2938World.x - pt3118.x,
          pt2938World.y - pt3118.y
        );

        ctx.save();
        ctx.globalAlpha = imagAlpha * 0.82;
        ctx.strokeStyle = "#E2E8F0";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([10, 8]);
        ctx.shadowColor = "rgba(125, 211, 252, 0.42)";
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(pt3118.x, pt3118.y, rImag, 0, Math.PI * 2);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.globalAlpha = imagAlpha * 0.9;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(pt3118.x, pt3118.y, 5.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = SEKAR_COLORS.orange2938Light;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(pt2938World.x, pt2938World.y, 8, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = SEKAR_COLORS.blue3298Light;
        ctx.beginPath();
        ctx.arc(pt3298World.x, pt3298World.y, 8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // Hedef yerleşimler (dünya koordinatları)
  const target3118 = { x: pt3118.x - 118, y: pt3118.y + 8 };
  const target2938 = {
    x: cx + Math.cos(angle2938) * (radius + 88),
    y: circleCy + Math.sin(angle2938) * (radius + 88),
  };
  const target3298 = {
    x: cx + Math.cos(angle3298) * (radius + 88),
    y: circleCy + Math.sin(angle3298) * (radius + 88),
  };
  const midTopA = (angle2938 + nineAngle) / 2;
  const midBotA = (nineAngle + angle3298) / 2;
  const target180Top = {
    x: cx + Math.cos(midTopA) * (radius - 42),
    y: circleCy + Math.sin(midTopA) * (radius - 42),
  };
  const target180Bot = {
    x: cx + Math.cos(midBotA) * (radius - 42),
    y: circleCy + Math.sin(midBotA) * (radius - 42),
  };

  // Yerleşen çevre sayıları (uçuş >= 0.99 olunca dünya uzayında çizilir)
  if (p >= landed3118CutoffP || arrived3118 >= 0.99) {
    ctx.save();
    const s3118 = 1 + 0.24 * pulse3118Rim;
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    const w3118 = ctx.measureText("3118").width;
    const center3118X = target3118.x - w3118 / 2;
    ctx.translate(center3118X, target3118.y);
    if (s3118 !== 1) ctx.scale(s3118, s3118);
    if (pulse3118Rim > 0.02) {
      ctx.shadowColor = `rgba(255, 255, 255, ${(0.9 * pulse3118Rim).toFixed(2)})`;
      ctx.shadowBlur = 18 * pulse3118Rim;
    }
    ctx.textAlign = "center";
    ctx.fillStyle = pulse3118Rim > 0.1 ? "#FEF08A" : "#F8FAFC";
    ctx.fillText("3118", 0, 0);
    ctx.restore();
  }
  const rimPtsPulse = Math.max(b08PointsPulse, pulseRimMeasuresB11 * 0.85);
  if (p >= nextAfterRimStart || arrived2938 >= 0.99) {
    ctx.save();
    ctx.translate(target2938.x, target2938.y);
    if (rimPtsPulse > 0.01) {
      const s = 1 + 0.18 * rimPtsPulse;
      ctx.scale(s, s);
      ctx.shadowColor = SEKAR_COLORS.orange2938Light;
      ctx.shadowBlur = 16 * rimPtsPulse;
    }
    ctx.textAlign = "center";
    ctx.fillStyle =
      rimPtsPulse > 0.15
        ? lerpColorHex(SEKAR_COLORS.orange2938Light, "#FFFFFF", rimPtsPulse * 0.72)
        : SEKAR_COLORS.orange2938Light;
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    ctx.fillText("2938", 0, 0);
    ctx.restore();
  }
  if (p >= nextAfterRimStart || arrived3298 >= 0.99) {
    ctx.save();
    ctx.translate(target3298.x, target3298.y);
    if (rimPtsPulse > 0.01) {
      const s = 1 + 0.18 * rimPtsPulse;
      ctx.scale(s, s);
      ctx.shadowColor = SEKAR_COLORS.blue3298Light;
      ctx.shadowBlur = 16 * rimPtsPulse;
    }
    ctx.textAlign = "center";
    ctx.fillStyle =
      rimPtsPulse > 0.15
        ? lerpColorHex(SEKAR_COLORS.blue3298Light, "#FFFFFF", rimPtsPulse * 0.72)
        : SEKAR_COLORS.blue3298Light;
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    ctx.fillText("3298", 0, 0);
    ctx.restore();
  }

  // Yerleşen 180 etiketleri
  const rim180TopAlpha = usesSplitSlideFlow
    ? goldArcAlpha
    : has180GlideSeg
      ? p >= seg180GlidePostStart || fly180TopT >= 0.99
        ? 1
        : 0
      : goldArcAlpha;
  const rim180BotAlpha = usesSplitSlideFlow
    ? blueArcAlpha
    : has180GlideSeg
      ? p >= seg180GlidePostStart || fly180BotT >= 0.99
        ? 1
        : 0
      : blueArcAlpha;

  if (rim180TopAlpha > 0.01 || rim180BotAlpha > 0.01) {
    const glow180Rim = Math.max(
      has180GlideSeg && p >= seg180Glide!.startProgress && p < seg180GlidePostStart
        ? speakPulse(p180Glide, Math.max(0.25, fly180TopEndR - 0.14), Math.min(0.99, fly180BotEndR + 0.08))
        : 0,
      pulseTwoArcsRim,
      pulseRimMeasuresB11
    );
    const drawRim180Label = (tx: number, ty: number, lblAlpha: number) => {
      if (lblAlpha <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = lblAlpha;
      ctx.translate(tx, ty);
      if (glow180Rim > 0.01) {
        const s = 1 + 0.32 * glow180Rim;
        ctx.scale(s, s);
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 26px "IBM Plex Mono", monospace';
      ctx.strokeStyle =
        glow180Rim > 0.12
          ? `rgba(254, 240, 138, ${(0.55 + 0.45 * glow180Rim).toFixed(2)})`
          : "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = glow180Rim > 0.12 ? 3.2 : 4.5;
      ctx.fillStyle = glow180Rim > 0.2 ? "#FEF08A" : white180;
      ctx.strokeText("180", 0, 0);
      ctx.fillText("180", 0, 0);
      ctx.restore();
    };
    drawRim180Label(target180Top.x, target180Top.y, rim180TopAlpha);
    drawRim180Label(target180Bot.x, target180Bot.y, rim180BotAlpha);
  }

  // --- SAHNE 04 · BÖLÜM 09: ÇEVREDEKİ 3118, 2938, 3298 VE İKİ 180 KOPYALARININ ÇAPA IŞIKLI KAYMA ANİMASYONU ---
  if (hasDiameterCopySlideSeg && p >= segDiameterCopySlide!.startProgress) {
    const axis2938X = cx - innerR;
    const axis3298X = cx + innerR;

    ctx.save();
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    const w3118Rim = ctx.measureText("3118").width;
    const w2938Axis = ctx.measureText("2938").width;
    const w3298Axis = ctx.measureText("3298").width;
    ctx.restore();

    const glowOf = (rawVal: number) =>
      rawVal > 0.005 && rawVal < 0.995 ? Math.sin(Math.PI * clamp01(rawVal)) : 0;
    const glow3118 = glowOf(diamCopy3118Raw);
    const glow2938 = glowOf(diamCopy2938Raw);
    const glow3298 = glowOf(diamCopy3298Raw);

    const fade180OnExit =
      p >= s4ExitStartP
        ? 1 - easeInOutCubic(clamp01(pOutro / (hasExplicitS4Outro ? 0.38 : 0.65)))
        : 1;

    // 1) 3118 kopyası (sayı + çentik -> çapın tam orta yerine)
    if (diamCopy3118T > 0.004) {
      const tickSrcX = cx - radius;
      const tickCurX = lerp(tickSrcX, cx, diamCopy3118T);
      const tickAng = lerp(nineAngle, -Math.PI / 2, diamCopy3118T);
      const tHalf = lerp(16, 12, diamCopy3118T);
      const tCos = Math.cos(tickAng);
      const tSin = Math.sin(tickAng);

      ctx.save();
      ctx.globalAlpha = easeOutCubic(clamp01(diamCopy3118T / 0.14));
      if (glow3118 > 0.02) {
        ctx.shadowColor = "rgba(255, 255, 255, 0.95)";
        ctx.shadowBlur = 22 * glow3118;
      }
      ctx.strokeStyle = glow3118 > 0.05 ? "#FEF08A" : "#FFFFFF";
      ctx.lineWidth = 2.8 + 2.4 * glow3118;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(tickCurX - tCos * tHalf, circleCy - tSin * tHalf);
      ctx.lineTo(tickCurX + tCos * tHalf, circleCy + tSin * tHalf);
      ctx.stroke();
      ctx.restore();

      const start3118X = target3118.x - w3118Rim / 2;
      const cur3118X = lerp(start3118X, cx, diamCopy3118T);
      const cur3118Y = lerp(target3118.y, circleCy - 22, diamCopy3118T);
      ctx.save();
      ctx.globalAlpha = easeOutCubic(clamp01(diamCopy3118T / 0.14));
      ctx.translate(cur3118X, cur3118Y);
      if (glow3118 > 0.02) {
        const s = 1 + 0.18 * glow3118;
        ctx.scale(s, s);
        ctx.shadowColor = "rgba(255, 255, 255, 0.96)";
        ctx.shadowBlur = 24 * glow3118;
      }
      ctx.textAlign = "center";
      ctx.fillStyle = glow3118 > 0.08 ? "#FEF08A" : "#FFFFFF";
      ctx.font = `700 ${Math.round(lerp(34, 20, diamCopy3118T))}px "IBM Plex Mono", monospace`;
      ctx.fillText("3118", 0, 0);
      ctx.restore();
    }

    // 2) 2938 kopyası (sayı + turuncu çentik) & üst/sol 180 kopyası (sayı + aralıktaki turuncu çentikler)
    if (diamCopy2938T > 0.004) {
      // 180 yayındaki turuncu çentik kopyalarının çapa kayışı
      if (fade180OnExit > 0.01) {
        ctx.save();
        ctx.lineCap = "round";
        for (let i = 0; i < barTickTotal; i++) {
          const ratio = i / (barTickTotal - 1);
          const srcAng = lerp(nineAngle, angle2938, ratio);
          const sx = cx + Math.cos(srcAng) * radius;
          const sy = circleCy + Math.sin(srcAng) * radius;
          const dx = lerp(cx, axis2938X, ratio);
          const dy = circleCy;
          const curX = lerp(sx, dx, diamCopy2938T);
          const curY = lerp(sy, dy, diamCopy2938T);
          const tickAng = lerp(srcAng, -Math.PI / 2, diamCopy2938T);
          const halfH = lerp(10, 7, diamCopy2938T);
          const ca = Math.cos(tickAng);
          const sa = Math.sin(tickAng);
          ctx.globalAlpha =
            easeOutCubic(clamp01(diamCopy2938T / 0.14)) *
            lerp(0.92, 0.65, diamCopy2938T) *
            fade180OnExit;
          if (glow2938 > 0.02) {
            ctx.shadowColor = SEKAR_COLORS.orange2938Light;
            ctx.shadowBlur = 14 * glow2938;
          } else {
            ctx.shadowBlur = 0;
          }
          ctx.strokeStyle =
            glow2938 > 0.08
              ? lerpColorHex(SEKAR_COLORS.orange2938, "#FEF08A", glow2938 * 0.65)
              : SEKAR_COLORS.orange2938;
          ctx.lineWidth = lerp(1.8, 0.95, diamCopy2938T) + 0.85 * glow2938;
          ctx.beginPath();
          ctx.moveTo(curX - ca * halfH, curY - sa * halfH);
          ctx.lineTo(curX + ca * halfH, curY + sa * halfH);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2938 ana turuncu çentik kopyası
      {
        const sx = cx + Math.cos(angle2938) * radius;
        const sy = circleCy + Math.sin(angle2938) * radius;
        const curX = lerp(sx, axis2938X, diamCopy2938T);
        const curY = lerp(sy, circleCy, diamCopy2938T);
        const tickAng = lerp(angle2938, -Math.PI / 2, diamCopy2938T);
        const halfH = lerp(20, 12, diamCopy2938T);
        const ca = Math.cos(tickAng);
        const sa = Math.sin(tickAng);
        ctx.save();
        ctx.globalAlpha = easeOutCubic(clamp01(diamCopy2938T / 0.14));
        if (glow2938 > 0.02) {
          ctx.shadowColor = SEKAR_COLORS.orange2938Light;
          ctx.shadowBlur = 22 * glow2938;
        }
        ctx.strokeStyle =
          glow2938 > 0.08
            ? lerpColorHex(SEKAR_COLORS.orange2938Light, "#FFFFFF", glow2938 * 0.72)
            : SEKAR_COLORS.orange2938Light;
        ctx.lineWidth = 3.2 + 2.2 * glow2938;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(curX - ca * halfH, curY - sa * halfH);
        ctx.lineTo(curX + ca * halfH, curY + sa * halfH);
        ctx.stroke();
        ctx.restore();
      }

      // 2938 sayı kopyası
      {
        const dst2938CenterX = axis2938X - 10 - w2938Axis / 2;
        const curX = lerp(target2938.x, dst2938CenterX, diamCopy2938T);
        const curY = lerp(target2938.y, circleCy + 46, diamCopy2938T);
        ctx.save();
        ctx.globalAlpha = easeOutCubic(clamp01(diamCopy2938T / 0.14));
        ctx.translate(curX, curY);
        if (glow2938 > 0.02) {
          const s = 1 + 0.18 * glow2938;
          ctx.scale(s, s);
          ctx.shadowColor = SEKAR_COLORS.orange2938Light;
          ctx.shadowBlur = 22 * glow2938;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          glow2938 > 0.08
            ? lerpColorHex(SEKAR_COLORS.orange2938Light, "#FFFFFF", glow2938 * 0.72)
            : SEKAR_COLORS.orange2938Light;
        ctx.font = '700 34px "IBM Plex Mono", monospace';
        ctx.fillText("2938", 0, 0);
        ctx.restore();
      }

      // Sol 180 sayı kopyası
      if (fade180OnExit > 0.01) {
        const dst180X = (axis2938X + cx) / 2;
        const dst180Y = circleCy + 24;
        const curX = lerp(target180Top.x, dst180X, diamCopy2938T);
        const curY = lerp(target180Top.y, dst180Y, diamCopy2938T);
        ctx.save();
        ctx.globalAlpha =
          easeOutCubic(clamp01(diamCopy2938T / 0.14)) *
          lerp(1, 0.92, diamCopy2938T) *
          fade180OnExit;
        ctx.translate(curX, curY);
        if (glow2938 > 0.02) {
          const s = 1 + 0.22 * glow2938;
          ctx.scale(s, s);
          ctx.shadowColor = "#FEF08A";
          ctx.shadowBlur = 18 * glow2938;
        }
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${Math.round(lerp(26, 17, diamCopy2938T))}px "IBM Plex Mono", monospace`;
        ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
        ctx.lineWidth = 3.6;
        ctx.fillStyle = glow2938 > 0.08 ? "#FEF08A" : SEKAR_COLORS.orange2938Light;
        ctx.strokeText("180", 0, 0);
        ctx.fillText("180", 0, 0);
        ctx.restore();
      }
    }

    // 3) 3298 kopyası (sayı + mavi çentik) & alt/sağ 180 kopyası (sayı + aralıktaki mavi çentikler)
    if (diamCopy3298T > 0.004) {
      // 180 yayındaki mavi çentik kopyalarının çapa kayışı
      if (fade180OnExit > 0.01) {
        ctx.save();
        ctx.lineCap = "round";
        for (let i = 0; i < barTickTotal; i++) {
          const ratio = i / (barTickTotal - 1);
          const srcAng = lerp(nineAngle, angle3298, ratio);
          const sx = cx + Math.cos(srcAng) * radius;
          const sy = circleCy + Math.sin(srcAng) * radius;
          const dx = lerp(cx, axis3298X, ratio);
          const dy = circleCy;
          const curX = lerp(sx, dx, diamCopy3298T);
          const curY = lerp(sy, dy, diamCopy3298T);
          const tickAng = lerp(srcAng, -Math.PI / 2, diamCopy3298T);
          const halfH = lerp(10, 7, diamCopy3298T);
          const ca = Math.cos(tickAng);
          const sa = Math.sin(tickAng);
          ctx.globalAlpha =
            easeOutCubic(clamp01(diamCopy3298T / 0.14)) *
            lerp(0.92, 0.65, diamCopy3298T) *
            fade180OnExit;
          if (glow3298 > 0.02) {
            ctx.shadowColor = SEKAR_COLORS.blue3298Light;
            ctx.shadowBlur = 14 * glow3298;
          } else {
            ctx.shadowBlur = 0;
          }
          ctx.strokeStyle =
            glow3298 > 0.08
              ? lerpColorHex(SEKAR_COLORS.blue3298, "#FEF08A", glow3298 * 0.65)
              : SEKAR_COLORS.blue3298;
          ctx.lineWidth = lerp(1.8, 0.95, diamCopy3298T) + 0.85 * glow3298;
          ctx.beginPath();
          ctx.moveTo(curX - ca * halfH, curY - sa * halfH);
          ctx.lineTo(curX + ca * halfH, curY + sa * halfH);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3298 ana mavi çentik kopyası
      {
        const sx = cx + Math.cos(angle3298) * radius;
        const sy = circleCy + Math.sin(angle3298) * radius;
        const curX = lerp(sx, axis3298X, diamCopy3298T);
        const curY = lerp(sy, circleCy, diamCopy3298T);
        const tickAng = lerp(angle3298, -Math.PI / 2, diamCopy3298T);
        const halfH = lerp(20, 12, diamCopy3298T);
        const ca = Math.cos(tickAng);
        const sa = Math.sin(tickAng);
        ctx.save();
        ctx.globalAlpha = easeOutCubic(clamp01(diamCopy3298T / 0.14));
        if (glow3298 > 0.02) {
          ctx.shadowColor = SEKAR_COLORS.blue3298Light;
          ctx.shadowBlur = 22 * glow3298;
        }
        ctx.strokeStyle =
          glow3298 > 0.08
            ? lerpColorHex(SEKAR_COLORS.blue3298Light, "#FFFFFF", glow3298 * 0.72)
            : SEKAR_COLORS.blue3298Light;
        ctx.lineWidth = 3.2 + 2.2 * glow3298;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(curX - ca * halfH, curY - sa * halfH);
        ctx.lineTo(curX + ca * halfH, curY + sa * halfH);
        ctx.stroke();
        ctx.restore();
      }

      // 3298 sayı kopyası
      {
        const dst3298CenterX = axis3298X + 10 + w3298Axis / 2;
        const curX = lerp(target3298.x, dst3298CenterX, diamCopy3298T);
        const curY = lerp(target3298.y, circleCy + 46, diamCopy3298T);
        ctx.save();
        ctx.globalAlpha = easeOutCubic(clamp01(diamCopy3298T / 0.14));
        ctx.translate(curX, curY);
        if (glow3298 > 0.02) {
          const s = 1 + 0.18 * glow3298;
          ctx.scale(s, s);
          ctx.shadowColor = SEKAR_COLORS.blue3298Light;
          ctx.shadowBlur = 22 * glow3298;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          glow3298 > 0.08
            ? lerpColorHex(SEKAR_COLORS.blue3298Light, "#FFFFFF", glow3298 * 0.72)
            : SEKAR_COLORS.blue3298Light;
        ctx.font = '700 34px "IBM Plex Mono", monospace';
        ctx.fillText("3298", 0, 0);
        ctx.restore();
      }

      // Sağ 180 sayı kopyası
      if (fade180OnExit > 0.01) {
        const dst180X = (cx + axis3298X) / 2;
        const dst180Y = circleCy + 24;
        const curX = lerp(target180Bot.x, dst180X, diamCopy3298T);
        const curY = lerp(target180Bot.y, dst180Y, diamCopy3298T);
        ctx.save();
        ctx.globalAlpha =
          easeOutCubic(clamp01(diamCopy3298T / 0.14)) *
          lerp(1, 0.92, diamCopy3298T) *
          fade180OnExit;
        ctx.translate(curX, curY);
        if (glow3298 > 0.02) {
          const s = 1 + 0.22 * glow3298;
          ctx.scale(s, s);
          ctx.shadowColor = "#FEF08A";
          ctx.shadowBlur = 18 * glow3298;
        }
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${Math.round(lerp(26, 17, diamCopy3298T))}px "IBM Plex Mono", monospace`;
        ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
        ctx.lineWidth = 3.6;
        ctx.fillStyle = glow3298 > 0.08 ? "#FEF08A" : SEKAR_COLORS.blue3298Light;
        ctx.strokeText("180", 0, 0);
        ctx.fillText("180", 0, 0);
        ctx.restore();
      }
    }
  }

  // --- ÇEVREDEN EKSENE KAYAN NUMARALAR VE İZDÜŞÜM ÇİZGİLERİ (yalnız s4-axis-slide mevcutsa) ---
  if (segAxisSlide.found && p >= slidePrimarySeg.startProgress) {
    const axis2938X = cx - innerR;
    const axis3298X = cx + innerR;

    const rSlideEksen = rS11Eksen;
    const rSlideMerkez360 = rS11Merkez360;

    const projDrawStartR = clamp01(Math.max(0.45, rSlideEksen - 0.11));
    const projDrawEndR = clamp01(Math.max(projDrawStartR + 0.12, Math.min(0.76, rSlideEksen + 0.06)));
    const projDrawT =
      p >= segAxisSlide.startProgress
        ? easeInOutCubic(
            clamp01(
              (pAxisSlide - projDrawStartR) /
                Math.max(0.08, projDrawEndR - projDrawStartR)
            )
          )
        : 0;
    const projDashOutA =
      p >= s4ExitStartP
        ? 1 - easeOutCubic(clamp01(pOutro / (hasExplicitS4Outro ? 0.35 : 0.60)))
        : 1;
    const projDashA =
      p >= segAxisSlide.startProgress
        ? easeOutCubic(clamp01((pAxisSlide - projDrawStartR) / 0.05)) * projDashOutA
        : 0;

    if (projDashA > 0.02 && projDrawT > 0.005) {
      const rim2938X = cx + Math.cos(angle2938) * radius;
      const rim2938Y = circleCy + Math.sin(angle2938) * radius;
      const rim3298X = cx + Math.cos(angle3298) * radius;
      const rim3298Y = circleCy + Math.sin(angle3298) * radius;

      const cur2938X = lerp(rim2938X, axis2938X, projDrawT);
      const cur2938Y = lerp(rim2938Y, circleCy, projDrawT);
      const cur3298X = lerp(rim3298X, axis3298X, projDrawT);
      const cur3298Y = lerp(rim3298Y, circleCy, projDrawT);

      ctx.save();
      ctx.globalAlpha = projDashA * 0.65;
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 2;

      ctx.strokeStyle = SEKAR_COLORS.orange2938;
      ctx.beginPath();
      ctx.moveTo(rim2938X, rim2938Y);
      ctx.lineTo(cur2938X, cur2938Y);
      ctx.stroke();

      ctx.strokeStyle = SEKAR_COLORS.blue3298;
      ctx.beginPath();
      ctx.moveTo(rim3298X, rim3298Y);
      ctx.lineTo(cur3298X, cur3298Y);
      ctx.stroke();

      if (projDrawT > 0.02 && projDrawT < 0.99) {
        ctx.setLineDash([]);
        ctx.globalAlpha = projDashA * 0.92;
        ctx.fillStyle = SEKAR_COLORS.orange2938Light;
        ctx.beginPath();
        ctx.arc(cur2938X, cur2938Y, 3.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = SEKAR_COLORS.blue3298Light;
        ctx.beginPath();
        ctx.arc(cur3298X, cur3298Y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // "tam merkezde duran 360 birimlik çemberi görmek" yalnızca metinde geçiyorsa 360 önizlemesi gösterilir
    const drawInner360Preview = (segRef: { startProgress: number; endProgress: number; wordTimings?: TimedWordSpan[] }, rWord: number) => {
      const span = Math.max(0.01, segRef.endProgress - segRef.startProgress);
      const previewStartP =
        segRef.startProgress +
        span * clamp01(Math.max(0.66, rWord - 0.04));
      const previewFadeInSec = 0.25;
      const previewHoldSec = 2.6;
      const previewFadeOutSec = 0.65;
      const previewTotalSec = previewFadeInSec + previewHoldSec + previewFadeOutSec;
      const previewDurP = Math.min(
        previewTotalSec / effectiveSceneDur,
        Math.max(0.015, 0.995 - previewStartP)
      );
      if (p < previewStartP || p > previewStartP + previewDurP) return;
      const actualTotalSec = previewDurP * effectiveSceneDur;
      const elapsedSec = clamp01((p - previewStartP) / previewDurP) * actualTotalSec;
      const holdCutSec = Math.max(previewFadeInSec, actualTotalSec - previewFadeOutSec);
      const prevA =
        elapsedSec < previewFadeInSec
          ? easeOutCubic(elapsedSec / previewFadeInSec)
          : elapsedSec <= holdCutSec
            ? 1
            : 1 -
              easeInOutCubic(
                clamp01((elapsedSec - holdCutSec) / Math.max(0.15, actualTotalSec - holdCutSec))
              );
      if (prevA <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = 0.68 * prevA;
      ctx.strokeStyle = "#CBD5E1";
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.arc(cx, circleCy, innerR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalAlpha = 0.94 * prevA;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 24px "IBM Plex Mono", monospace';
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 4.2;
      ctx.lineJoin = "round";
      ctx.strokeText("360", cx, circleCy - innerR - 20);
      ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
      ctx.fillText("360", cx, circleCy - innerR - 20);
      ctx.restore();
    };
    if (s4SegHas(slidePrimarySeg, ["360", "merkezde"])) {
      drawInner360Preview(slidePrimarySeg, rSlideMerkez360);
    }

    if (!hasDiameterCopySlideSeg) {
      ctx.save();
      ctx.font = '700 34px "IBM Plex Mono", monospace';
      const w3118Rim = ctx.measureText("3118").width;
      const w2938Axis = ctx.measureText("2938").width;
      const w3298Axis = ctx.measureText("3298").width;
      ctx.restore();

      const slideBaseR = clamp01(Math.max(0.49, Math.min(0.66, rSlideEksen - 0.06)));
      const slideLocked = p >= s4GuardEndP;
      const tAxis3118 = slideLocked
        ? 1
        : easeInOutCubic(clamp01((pSlidePrimary - slideBaseR) / 0.11));
      const tAxis2938 = slideLocked
        ? 1
        : easeInOutCubic(clamp01((pSlidePrimary - (slideBaseR + 0.028)) / 0.11));
      const tAxis3298 = slideLocked
        ? 1
        : easeInOutCubic(clamp01((pSlidePrimary - (slideBaseR + 0.056)) / 0.11));

      const outroWords = segOutro.wordTimings;
      const rOutro2938 = findWordSequenceRatioInTimings(
        outroWords,
        ["ikibindokuzyüzotuzsekiz", "dokuzyüzotuzsekiz", ["iki", "bin", "dokuz"], "2938"],
        0.24,
        6
      );
      const rOutro3298 = findWordSequenceRatioInTimings(
        outroWords,
        ["üçbinikiyüzdoksansekiz", "ikiyüzdoksansekiz", ["üç", "bin", "iki"], "3298"],
        0.38,
        10
      );

      const pulseOutro2938 =
        hasExplicitS4Outro && p >= segOutro.startProgress
          ? speakPulse(pOutro, Math.max(0.14, rOutro2938 - 0.03), Math.min(0.46, rOutro2938 + 0.10))
          : 0;
      const pulseOutro3298 =
        hasExplicitS4Outro && p >= segOutro.startProgress
          ? speakPulse(pOutro, Math.max(0.28, rOutro3298 - 0.03), Math.min(0.62, rOutro3298 + 0.10))
          : 0;

      const drawAxisTickMark = (tx: number, alpha: number, color: string) => {
        if (alpha <= 0.01) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = color;
        ctx.lineWidth = 3.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(tx, circleCy - 12);
        ctx.lineTo(tx, circleCy + 12);
        ctx.stroke();
        ctx.restore();
      };
      drawAxisTickMark(axis2938X, clamp01((tAxis2938 - 0.45) / 0.45), SEKAR_COLORS.orange2938Light);
      drawAxisTickMark(axis3298X, clamp01((tAxis3298 - 0.45) / 0.45), SEKAR_COLORS.blue3298Light);

      if (tAxis3118 > 0.01) {
        const start3118X = target3118.x - w3118Rim / 2;
        const curX = lerp(start3118X, cx, tAxis3118);
        const curY = lerp(target3118.y, circleCy - 22, tAxis3118);
        ctx.save();
        ctx.globalAlpha = easeOutCubic(clamp01(tAxis3118 / 0.18));
        ctx.textAlign = "center";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = `700 ${Math.round(lerp(34, 20, tAxis3118))}px "IBM Plex Mono", monospace`;
        ctx.fillText("3118", curX, curY);
        ctx.restore();
      }

      if (tAxis2938 > 0.01) {
        const dst2938CenterX = axis2938X - 10 - w2938Axis / 2;
        const curX = lerp(target2938.x, dst2938CenterX, tAxis2938);
        const curY = lerp(target2938.y, circleCy + 46, tAxis2938);
        ctx.save();
        ctx.globalAlpha = easeOutCubic(clamp01(tAxis2938 / 0.18));
        ctx.translate(curX, curY);
        if (pulseOutro2938 > 0.01) {
          const s = 1 + 0.18 * pulseOutro2938;
          ctx.scale(s, s);
          ctx.shadowColor = SEKAR_COLORS.orange2938Light;
          ctx.shadowBlur = 18 * pulseOutro2938;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulseOutro2938 > 0.15
            ? lerpColorHex(SEKAR_COLORS.orange2938Light, "#FFFFFF", pulseOutro2938 * 0.75)
            : SEKAR_COLORS.orange2938Light;
        ctx.font = '700 34px "IBM Plex Mono", monospace';
        ctx.fillText("2938", 0, 0);
        ctx.restore();
      }

      if (tAxis3298 > 0.01) {
        const dst3298CenterX = axis3298X + 10 + w3298Axis / 2;
        const curX = lerp(target3298.x, dst3298CenterX, tAxis3298);
        const curY = lerp(target3298.y, circleCy + 46, tAxis3298);
        ctx.save();
        ctx.globalAlpha = easeOutCubic(clamp01(tAxis3298 / 0.18));
        ctx.translate(curX, curY);
        if (pulseOutro3298 > 0.01) {
          const s = 1 + 0.18 * pulseOutro3298;
          ctx.scale(s, s);
          ctx.shadowColor = SEKAR_COLORS.blue3298Light;
          ctx.shadowBlur = 18 * pulseOutro3298;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulseOutro3298 > 0.15
            ? lerpColorHex(SEKAR_COLORS.blue3298Light, "#FFFFFF", pulseOutro3298 * 0.75)
            : SEKAR_COLORS.blue3298Light;
        ctx.font = '700 34px "IBM Plex Mono", monospace';
        ctx.fillText("3298", 0, 0);
        ctx.restore();
      }
    }
  }

  // --- SAHNE 04 · BÖLÜM 11 (s4-axis-focus-ek-1): 2938..3298 DAHİL 361 BİRİM = 19² DÜNYA UZAYI VURGUSU ---
  let ek361State: {
    alpha: number;
    countVal: number;
    sweep361T: number;
    sweepAng: number;
    arcTipScreenX: number;
    arcTipScreenY: number;
    fly361T: number;
    eqPrefixReveal: number;
    sqReveal: number;
    sqPulse: number;
    p2938Glow: number;
    p3298Glow: number;
  } | null = null;
  if (hasAxisFocusEkSeg && p >= segAxisFocusEk.startProgress && p < s4AxisFocusEndP) {
    const ekWords = segAxisFocusEk.wordTimings?.length
      ? segAxisFocusEk.wordTimings
      : buildEstimatedWordTimings(
          segAxisFocusEk.text ? normalizeNumbersForTts(segAxisFocusEk.text) : undefined
        );
    const rEk2938 = findWordSequenceRatioInTimings(
      ekWords,
      ["2938", "ikibindokuzyüzotuzsekiz", ["iki", "bin", "dokuz"]],
      0.03,
      0,
      false
    );
    const rEk3298 = findWordSequenceRatioInTimings(
      ekWords,
      ["3298", "üçbinikiyüzdoksansekiz", ["üç", "bin", "iki"]],
      0.12,
      2,
      false
    );
    const rEkIkisi = findWordSequenceRatioInTimings(
      ekWords,
      [["her", "ikisini"], "ikisini", "hesaba", "saydığımızda", "saydigimizda"],
      0.30,
      6,
      false
    );
    const idx361First = findWordSequenceIdxInTimings(
      ekWords,
      ["361", ["üç", "yüz", "altmış", "bir"], ["uc", "yuz", "altmis", "bir"], "toplam"],
      10
    );
    const rEk361First = getWordRatioInTimings(ekWords, idx361First.startIdx, 0.56, false);
    const idx361Second = findWordSequenceIdxInTimings(
      ekWords,
      ["361", ["üç", "yüz", "altmış", "bir"], ["uc", "yuz", "altmis", "bir"]],
      idx361First.endIdx >= 0 ? idx361First.endIdx + 1 : 14
    );
    const rEk361Second = getWordRatioInTimings(ekWords, idx361Second.startIdx, 0.72, false);
    const rEk19Sq = findWordSequenceRatioInTimings(
      ekWords,
      [["ondokuzun", "karesidir"], ["on", "dokuzun", "karesidir"], "karesidir", "ondokuzun"],
      0.78,
      Math.max(15, idx361Second.endIdx),
      false
    );
    const rEkDevam = findWordSequenceRatioInTimings(
      ekWords,
      [["şimdi", "devam"], "devam", "edelim"],
      0.90,
      18,
      false
    );

    const fadeInEk = easeOutCubic(clamp01(pAxisFocusEk / 0.08));
    const fadeOutEk =
      pAxisFocusEk >= rEkDevam
        ? 1 - easeInOutCubic(clamp01((pAxisFocusEk - rEkDevam) / Math.max(0.06, 1 - rEkDevam)))
        : 1;
    const ekAlpha = fadeInEk * fadeOutEk;

    const p2938Glow = speakPulse(pAxisFocusEk, Math.max(0, rEk2938 - 0.02), Math.min(0.45, rEk2938 + 0.16));
    const p3298Glow = speakPulse(pAxisFocusEk, Math.max(0.04, rEk3298 - 0.02), Math.min(0.55, rEk3298 + 0.16));
    const sweepStartR = Math.max(0.20, rEkIkisi - 0.04);
    const sweepEndR = Math.max(sweepStartR + 0.18, Math.min(0.70, rEk361First + 0.06));
    const sweep361T = easeInOutCubic(
      clamp01((pAxisFocusEk - sweepStartR) / Math.max(0.06, sweepEndR - sweepStartR))
    );
    const countVal = Math.max(1, Math.min(361, Math.round(lerp(1, 361, sweep361T))));
    const flyStartR = Math.max(sweepEndR + 0.015, rEk361Second - 0.03);
    const flyEndR = Math.min(0.92, Math.max(flyStartR + 0.12, rEk19Sq + 0.03));
    const fly361T = easeInOutCubic(
      clamp01((pAxisFocusEk - flyStartR) / Math.max(0.06, flyEndR - flyStartR))
    );
    const eqPrefixReveal = easeOutCubic(
      clamp01((pAxisFocusEk - Math.max(sweepEndR, flyStartR - 0.04)) / 0.07)
    );
    const sqReveal = easeOutCubic(clamp01((fly361T - 0.88) / 0.12));
    const sqPulse = speakPulse(
      pAxisFocusEk,
      Math.max(0.68, flyEndR - 0.06),
      Math.min(0.96, rEk19Sq + 0.14)
    );

    if (ekAlpha > 0.01) {
      const sweepAng = lerp(angle2938, angle3298, sweep361T);
      const tipWorldX = cx + Math.cos(sweepAng) * (radius + 16);
      const tipWorldY = circleCy + Math.sin(sweepAng) * (radius + 16);

      ek361State = {
        alpha: ekAlpha,
        countVal,
        sweep361T,
        sweepAng,
        arcTipScreenX: worldToScreenX(tipWorldX),
        arcTipScreenY: worldToScreenY(tipWorldY),
        fly361T,
        eqPrefixReveal,
        sqReveal,
        sqPulse,
        p2938Glow,
        p3298Glow,
      };

      // Çevre yayı üzerinde 2938 -> 3118 -> 3298 dahil süpürme & uç nokta parıltısı
      if (sweep361T > 0.01) {
        ctx.save();
        ctx.globalAlpha = ekAlpha * 0.94;
        ctx.strokeStyle = "#FDE047";
        ctx.shadowColor = "rgba(253, 224, 71, 0.85)";
        ctx.shadowBlur = 18;
        ctx.lineWidth = 5.4;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(cx, circleCy, radius + 16, angle2938, sweepAng, true);
        ctx.stroke();

        ctx.fillStyle = "#FEF9C3";
        ctx.shadowColor = "rgba(254, 240, 138, 0.95)";
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(tipWorldX, tipWorldY, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const drawInclusiveEndRing = (ang: number, col: string, glowAmt: number, showAmt: number) => {
        if (showAmt <= 0.02) return;
        const px = cx + Math.cos(ang) * radius;
        const py = circleCy + Math.sin(ang) * radius;
        ctx.save();
        ctx.globalAlpha = ekAlpha * showAmt;
        ctx.strokeStyle = glowAmt > 0.05 ? "#FFFFFF" : col;
        ctx.shadowColor = col;
        ctx.shadowBlur = 14 + 14 * glowAmt;
        ctx.lineWidth = 3.2 + 1.6 * glowAmt;
        ctx.beginPath();
        ctx.arc(px, py, 13 + 4 * glowAmt, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      };
      const showLeftRing = Math.max(p2938Glow, sweep361T > 0.02 ? 1 : 0);
      const showRightRing = Math.max(p3298Glow, sweep361T > 0.88 ? clamp01((sweep361T - 0.88) / 0.12) : 0);
      drawInclusiveEndRing(angle2938, SEKAR_COLORS.orange2938Light, Math.max(p2938Glow, sqPulse * 0.6), showLeftRing);
      drawInclusiveEndRing(angle3298, SEKAR_COLORS.blue3298Light, Math.max(p3298Glow, sqPulse * 0.6), showRightRing);

      // Çap üzerindeki kopya 2938..3298 aralığı dahil altın köprü çizgisi
      if (hasDiameterCopySlideSeg && sweep361T > 0.02) {
        const axLeft = cx - innerR;
        const axRight = cx + innerR;
        const axCur = lerp(axLeft, axRight, sweep361T);
        ctx.save();
        ctx.globalAlpha = ekAlpha * 0.88;
        ctx.strokeStyle = "#FDE047";
        ctx.shadowColor = "rgba(253, 224, 71, 0.85)";
        ctx.shadowBlur = 14;
        ctx.lineWidth = 4.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(axLeft, circleCy);
        ctx.lineTo(axCur, circleCy);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  ctx.restore(); // Kamera dönüşümü bitti

  // --- DİLİMLİ GRAFİKTEN ÇEVREYE KOPYA UÇUŞ ANİMASYONLARI (EKRAN UZAYINDA) ---
  if (p >= lift3118At && p < landed3118CutoffP && arrived3118 > 0.01 && arrived3118 < 0.99) {
    ctx.save();
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    const w3118World = ctx.measureText("3118").width;
    const dstX = worldToScreenX(target3118.x - w3118World / 2);
    const dstY = worldToScreenY(target3118.y);
    const fx = lerp(top3118Pos.x, dstX, arrived3118);
    const fy = lerp(top3118Pos.y, dstY, arrived3118);
    ctx.textAlign = "center";
    ctx.fillStyle = "#F8FAFC";
    ctx.font = `700 ${Math.round(lerp(48, 34 * camZoom, arrived3118))}px "IBM Plex Mono", monospace`;
    ctx.fillText("3118", fx, fy);
    ctx.restore();
  }

  if (p >= rimPlacementSeg.startProgress && p < nextAfterRimStart && arrived2938 > 0.01 && arrived2938 < 0.99) {
    const dstX = worldToScreenX(target2938.x);
    const dstY = worldToScreenY(target2938.y);
    const fx = lerp(barToScreenX(bar2938FinalPos.x), dstX, arrived2938);
    const fy = lerp(barToScreenY(bar2938FinalPos.y), dstY, arrived2938);
    ctx.save();
    ctx.textAlign = "center";
    ctx.fillStyle = SEKAR_COLORS.orange2938Light;
    ctx.font = `700 ${Math.round(lerp(45 * barCamZoom, 34 * camZoom, arrived2938))}px "IBM Plex Mono", monospace`;
    ctx.fillText("2938", fx, fy);
    ctx.restore();
  }

  if (p >= rimPlacementSeg.startProgress && p < nextAfterRimStart && arrived3298 > 0.01 && arrived3298 < 0.99) {
    const dstX = worldToScreenX(target3298.x);
    const dstY = worldToScreenY(target3298.y);
    const fx = lerp(barToScreenX(bar3298FinalPos.x), dstX, arrived3298);
    const fy = lerp(barToScreenY(bar3298FinalPos.y), dstY, arrived3298);
    ctx.save();
    ctx.textAlign = "center";
    ctx.fillStyle = SEKAR_COLORS.blue3298Light;
    ctx.font = `700 ${Math.round(lerp(45 * barCamZoom, 34 * camZoom, arrived3298))}px "IBM Plex Mono", monospace`;
    ctx.fillText("3298", fx, fy);
    ctx.restore();
  }

  // Dilimli grafikten merkez 3118 ile 2938/3298 arasındaki turuncu ve mavi kopya çentiklerin çembere 2 şer saniyelik uçuşu (ekran uzayı)
  if (p >= rimPlacementSeg.startProgress && p < nextAfterRimStart) {
    const drawFlyingBarTicks = (
      flyProg: number,
      isOrange: boolean,
      color: string
    ) => {
      if (flyProg <= 0.002 || flyProg >= 0.999) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineCap = "round";
      for (let i = 0; i < barTickTotal; i++) {
        const ratio = i / (barTickTotal - 1);
        const staggerDelay = ratio * 0.42;
        const localRaw = clamp01((flyProg - staggerDelay) / 0.58);
        if (localRaw <= 0.005 || localRaw >= 0.995) continue;
        const tFly = easeInOutCubic(localRaw);

        const srcWorldX = isOrange
          ? lerp(midX - 6, leftInnerX - 0.5, ratio)
          : lerp(midX + 6, rightInnerX + 0.5, ratio);
        const srcX = barToScreenX(srcWorldX);
        const srcY = barToScreenY(axisY);

        const dstAngle = isOrange
          ? lerp(nineAngle, angle2938, ratio)
          : lerp(nineAngle, angle3298, ratio);
        const dstX = worldToScreenX(cx + Math.cos(dstAngle) * radius);
        const dstY = worldToScreenY(circleCy + Math.sin(dstAngle) * radius);

        const ctrlX = (srcX + dstX) / 2 + (isOrange ? -38 : 38);
        const ctrlY = (srcY + dstY) / 2 - 44;
        const inv = 1 - tFly;
        const curX = inv * inv * srcX + 2 * inv * tFly * ctrlX + tFly * tFly * dstX;
        const curY = inv * inv * srcY + 2 * inv * tFly * ctrlY + tFly * tFly * dstY;

        const tickAng = lerp(-Math.PI / 2, dstAngle, tFly);
        const halfH = lerp(14, 10 * camZoom, tFly);
        const ca = Math.cos(tickAng);
        const sa = Math.sin(tickAng);

        const copyHighlight = 1 - easeInOutCubic(clamp01(localRaw / 0.45));
        ctx.globalAlpha = easeOutCubic(clamp01(localRaw / 0.10)) * 0.96;
        ctx.strokeStyle =
          copyHighlight > 0.02
            ? lerpColorHex(color, "#FFFFFF", 0.36 * copyHighlight)
            : color;
        if (copyHighlight > 0.02) {
          ctx.shadowColor = color;
          ctx.shadowBlur = 8 * copyHighlight;
        } else {
          ctx.shadowBlur = 0;
        }
        ctx.lineWidth = lerp(1.8, 1.8 * camZoom, tFly);
        ctx.beginPath();
        ctx.moveTo(curX - ca * halfH, curY - sa * halfH);
        ctx.lineTo(curX + ca * halfH, curY + sa * halfH);
        ctx.stroke();
      }
      ctx.restore();
    };
    drawFlyingBarTicks(orangeTicksFlyT, true, SEKAR_COLORS.orange2938);
    drawFlyingBarTicks(blueTicksFlyT, false, SEKAR_COLORS.blue3298);
  }

  if (!usesSplitSlideFlow && has180GlideSeg && p >= seg180Glide!.startProgress && p < seg180GlidePostStart) {
    const drawFlying180Copy = (
      srcX: number,
      srcY: number,
      dstX: number,
      dstY: number,
      tFly: number,
      curveBiasX: number,
      accentHex: string
    ) => {
      if (tFly <= 0.005 || tFly >= 0.99) return;
      const arcLift = Math.sin(Math.PI * tFly);
      const ctrlX = (srcX + dstX) / 2 + curveBiasX;
      const ctrlY = (srcY + dstY) / 2 - 42;
      const inv = 1 - tFly;
      const curX = inv * inv * srcX + 2 * inv * tFly * ctrlX + tFly * tFly * dstX;
      const curY = inv * inv * srcY + 2 * inv * tFly * ctrlY + tFly * tFly * dstY;
      const fadeA = easeOutCubic(clamp01(tFly / 0.14));

      ctx.save();
      ctx.globalAlpha = fadeA * 0.46;
      ctx.setLineDash([6, 7]);
      ctx.strokeStyle = accentHex;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(srcX, srcY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, curX, curY);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.globalAlpha = fadeA;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const sPulse = 1 + 0.16 * arcLift;
      ctx.translate(curX, curY);
      ctx.scale(sPulse, sPulse);
      ctx.font = `700 ${Math.round(lerp(26, 26 * camZoom, tFly))}px "IBM Plex Mono", monospace`;
      ctx.shadowColor = accentHex;
      ctx.shadowBlur = 16 * arcLift;
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 4.5;
      ctx.fillStyle = arcLift > 0.25 ? "#FEF08A" : white180;
      ctx.strokeText("180", 0, 0);
      ctx.fillText("180", 0, 0);
      ctx.restore();
    };

    const dstTopX = worldToScreenX(target180Top.x);
    const dstTopY = worldToScreenY(target180Top.y);
    const dstBotX = worldToScreenX(target180Bot.x);
    const dstBotY = worldToScreenY(target180Bot.y);

    drawFlying180Copy(
      pos180Left.x,
      pos180Left.y,
      dstTopX,
      dstTopY,
      fly180TopT,
      -54,
      SEKAR_COLORS.orange2938Light
    );
    drawFlying180Copy(
      pos180Right.x,
      pos180Right.y,
      dstBotX,
      dstBotY,
      fly180BotT,
      -26,
      SEKAR_COLORS.blue3298Light
    );
  }

  // --- SAHNE 04 · BÖLÜM 11 (s4-axis-focus-ek-1): DIŞ SAYAÇ + UÇAN 361 + EKRAN KARTI ---
  if (ek361State && ek361State.alpha > 0.01) {
    const {
      alpha: ekA,
      countVal,
      sweep361T,
      sweepAng,
      arcTipScreenX,
      arcTipScreenY,
      fly361T,
      eqPrefixReveal,
      sqReveal,
      sqPulse,
      p2938Glow,
      p3298Glow,
    } = ek361State;

    // 1) Sarı yayın ucuyla birlikte çember dışında hareket eden "1 birim ... 361 birim" sayacı
    const counterFadeIn = easeOutCubic(clamp01((sweep361T - 0.005) / 0.05));
    const counterFadeOut =
      fly361T > 0.005 ? 1 - easeOutCubic(clamp01(fly361T / 0.22)) : 1;
    const counterAlpha = ekA * counterFadeIn * counterFadeOut;
    if (counterAlpha > 0.01 && sweep361T > 0.005) {
      const unitLabel = `${countVal} birim`;
      ctx.save();
      ctx.font = '700 22px "IBM Plex Mono", monospace';
      const tw = ctx.measureText(unitLabel).width;
      const badgeW = Math.max(116, tw + 24);
      const badgeH = 38;
      const badgeRightDesired = arcTipScreenX - 20;
      const badgeCenterX = Math.max(
        16 + badgeW / 2,
        Math.min(1064 - badgeW / 2, badgeRightDesired - badgeW / 2)
      );
      const badgeCenterY = arcTipScreenY - Math.sin(sweepAng) * 40;

      ctx.globalAlpha = counterAlpha * 0.72;
      ctx.strokeStyle = "#FDE047";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(badgeCenterX + badgeW / 2, badgeCenterY);
      ctx.lineTo(arcTipScreenX, arcTipScreenY);
      ctx.stroke();

      ctx.globalAlpha = counterAlpha;
      ctx.fillStyle = "rgba(10, 14, 22, 0.92)";
      ctx.strokeStyle = "rgba(253, 224, 71, 0.85)";
      ctx.lineWidth = 2;
      ctx.shadowColor = "rgba(253, 224, 71, 0.45)";
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.roundRect(
        badgeCenterX - badgeW / 2,
        badgeCenterY - badgeH / 2,
        badgeW,
        badgeH,
        10
      );
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = countVal >= 361 ? "#FEF08A" : "#FDE047";
      ctx.fillText(unitLabel, badgeCenterX, badgeCenterY + 1);
      ctx.restore();
    }

    // 2) Geniş ekran kartı + 19X19 = 361 hedef konumu
    const cardW = 960;
    const cardH = Math.round(lerp(126, 188, eqPrefixReveal));
    const cardX = cx - cardW / 2;
    const cardY = 1528;
    const row1Y = cardY + 42;
    const row2Y = cardY + 86;
    const row3Y = cardY + 142;

    ctx.save();
    ctx.font = '700 44px "IBM Plex Mono", monospace';
    const prefixStr = "19X19 = ";
    const suffixStr = "361";
    const wPrefix = ctx.measureText(prefixStr).width;
    const wSuffix = ctx.measureText(suffixStr).width;
    const formulaStartX = cx - (wPrefix + wSuffix) / 2;
    const slot361X = formulaStartX + wPrefix + wSuffix / 2;
    const slot361Y = row3Y;
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = ekA;
    ctx.fillStyle = "rgba(10, 14, 22, 0.92)";
    ctx.strokeStyle =
      sqPulse > 0.05
        ? `rgba(253, 224, 71, ${(0.50 + 0.45 * sqPulse).toFixed(2)})`
        : "rgba(148, 163, 184, 0.36)";
    ctx.lineWidth = 2.4;
    if (sqPulse > 0.05) {
      ctx.shadowColor = "rgba(253, 224, 71, 0.45)";
      ctx.shadowBlur = 22 * sqPulse;
    }
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, 20);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Satır 1: "2938 ve 3298 arasındaki toplam birim sayısı"
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const s2938 = "2938";
    const sVe = " ve ";
    const s3298 = "3298";
    const sRest = " arasındaki toplam birim sayısı";
    ctx.font = '700 32px "IBM Plex Mono", monospace';
    const w2938 = ctx.measureText(s2938).width;
    const w3298 = ctx.measureText(s3298).width;
    ctx.font = '600 31px "Plus Jakarta Sans", Arial, sans-serif';
    const wVe = ctx.measureText(sVe).width;
    const wRest = ctx.measureText(sRest).width;
    let curX = cx - (w2938 + wVe + w3298 + wRest) / 2;

    ctx.font = '700 32px "IBM Plex Mono", monospace';
    ctx.fillStyle = p2938Glow > 0.15 ? "#FFFFFF" : SEKAR_COLORS.orange2938Light;
    ctx.fillText(s2938, curX, row1Y);
    curX += w2938;

    ctx.font = '600 31px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillStyle = "#E2E8F0";
    ctx.fillText(sVe, curX, row1Y);
    curX += wVe;

    ctx.font = '700 32px "IBM Plex Mono", monospace';
    ctx.fillStyle = p3298Glow > 0.15 ? "#FFFFFF" : SEKAR_COLORS.blue3298Light;
    ctx.fillText(s3298, curX, row1Y);
    curX += w3298;

    ctx.font = '600 31px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillStyle = "#F8FAFC";
    ctx.fillText(sRest, curX, row1Y);

    // Satır 2: "(ikisi de dahil)"
    ctx.textAlign = "center";
    ctx.font = '500 25px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillStyle = "#CBD5E1";
    ctx.fillText("(ikisi de dahil)", cx, row2Y);

    // Satır 3: "19X19 = 361"
    if (eqPrefixReveal > 0.01) {
      ctx.save();
      ctx.globalAlpha = ekA * eqPrefixReveal;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = '700 44px "IBM Plex Mono", monospace';
      if (sqPulse > 0.05) {
        ctx.shadowColor = "rgba(253, 224, 71, 0.65)";
        ctx.shadowBlur = 14 * sqPulse;
      }
      ctx.fillStyle = "#FDE047";
      ctx.fillText(prefixStr, formulaStartX, slot361Y);
      ctx.restore();
    }

    if (sqReveal > 0.01) {
      ctx.save();
      ctx.globalAlpha = ekA * sqReveal;
      ctx.translate(slot361X, slot361Y);
      const sc = 1 + 0.12 * sqPulse;
      ctx.scale(sc, sc);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 44px "IBM Plex Mono", monospace';
      if (sqPulse > 0.05) {
        ctx.shadowColor = "rgba(253, 224, 71, 0.90)";
        ctx.shadowBlur = 20 * sqPulse;
      }
      ctx.fillStyle = sqPulse > 0.15 ? "#FEF9C3" : "#FDE047";
      ctx.fillText(suffixStr, 0, 0);
      ctx.restore();
    }
    ctx.restore();

    // 3) Çemberin üzerindeki yayların ucundan karta uçan "361"
    if (fly361T > 0.004 && fly361T < 0.98) {
      const srcX = arcTipScreenX - 18;
      const srcY = arcTipScreenY;
      const ctrlX = (srcX + slot361X) / 2 - 90;
      const ctrlY = (srcY + slot361Y) / 2 - 36;
      const inv = 1 - fly361T;
      const curFlyX = inv * inv * srcX + 2 * inv * fly361T * ctrlX + fly361T * fly361T * slot361X;
      const curFlyY = inv * inv * srcY + 2 * inv * fly361T * ctrlY + fly361T * fly361T * slot361Y;
      const arcLift = Math.sin(Math.PI * fly361T);
      const fadeFly =
        easeOutCubic(clamp01(fly361T / 0.10)) *
        (fly361T > 0.90 ? 1 - clamp01((fly361T - 0.90) / 0.08) : 1);

      ctx.save();
      ctx.globalAlpha = ekA * fadeFly * 0.45;
      ctx.setLineDash([6, 7]);
      ctx.strokeStyle = "#FDE047";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(srcX, srcY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, curFlyX, curFlyY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.globalAlpha = ekA * fadeFly;
      ctx.translate(curFlyX, curFlyY);
      const sLift = 1 + 0.18 * arcLift;
      ctx.scale(sLift, sLift);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `700 ${Math.round(lerp(30, 44, fly361T))}px "IBM Plex Mono", monospace`;
      ctx.shadowColor = "rgba(253, 224, 71, 0.95)";
      ctx.shadowBlur = 18;
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 4.5;
      ctx.fillStyle = "#FEF08A";
      ctx.strokeText("361", 0, 0);
      ctx.fillText("361", 0, 0);
      ctx.restore();
    }
  }

  ctx.restore();
}

// ============================================================================
// SAHNE 05: Çap Karşılıkları, Necm 7-18 Koreografisi ve Merkezde 360 İç Çemberi
// ============================================================================
function drawInnerCircle360NecmScene(
  ctx: CanvasRenderingContext2D,
  cx: number,
  _cy: number,
  p: number,
  segmentTimings?: RenderSegmentTiming[],
  sceneDurationSec = 87
) {
  ctx.save();

  const n7 = getPhaseTiming(segmentTimings, "necm-7", 0.020, 0.038);
  const n8Approach = getPhaseTiming(segmentTimings, "necm-8-approach", 0.054, 0.068);
  const n8Hang = getPhaseTiming(segmentTimings, "necm-8-hang", 0.084, 0.097);
  const nTwoBows = getPhaseTiming(segmentTimings, "necm-two-bows", 0.112, 0.125);
  const nCloser = getPhaseTiming(segmentTimings, "necm-closer", 0.136, 0.154);
  const n10 = getPhaseTiming(segmentTimings, "necm-10", 0.178, 0.209);
  const n11 = getPhaseTiming(segmentTimings, "necm-11", 0.216, 0.246);
  const n12 = getPhaseTiming(segmentTimings, "necm-12", 0.252, 0.294);
  const n17 = getPhaseTiming(segmentTimings, "necm-17", 0.335, 0.365);
  const n18 = getPhaseTiming(segmentTimings, "necm-18", 0.382, 0.422);
  const sekar18Seg = getPhaseTiming(segmentTimings, "necm-sekar-18", 0.438, 0.550);
  const phrase18Seg = getPhaseTiming(segmentTimings, "necm-phrase-18", 0.562, 0.635);
  const musaSeg = getPhaseTiming(segmentTimings, "necm-musa", 0.647, 0.815);
  const innerSeg = getPhaseTiming(segmentTimings, "necm-inner-360", 0.831, 0.968);

  const preSpeechSpan = Math.max(0.008, n7.startProgress);
  const focusDurP = Math.max(0.006, preSpeechSpan * 0.45);
  const enterT = easeInOutCubic(clamp01(p / focusDurP));
  const postRimClearT = easeInOutCubic(clamp01((enterT - 0.35) / 0.65));
  const circleCy = lerp(1085, 618, enterT);
  const outerR = lerp(325, 374, postRimClearT);
  const innerR = Math.round(outerR * 0.175);

  const spread = 0.52;
  const nineAngle = -Math.PI;

  const projRevealA = easeOutCubic(clamp01((phaseProgress(p, n7) - 0.18) / 0.55));
  const horizonFocusIn = easeInOutCubic(clamp01(p / focusDurP));

  const tN7Speech = clamp01(
    (p - n7.startProgress) / Math.max(0.005, n7.endProgress - n7.startProgress)
  );
  const ufukPulse =
    p >= n7.startProgress && p <= n7.endProgress
      ? 0.5 * (1 - Math.cos(4 * Math.PI * tN7Speech))
      : 0;

  const approachSlotSpan = Math.max(0.01, n8Hang.startProgress - n8Approach.startProgress);
  const approachSpan = Math.max(
    n8Approach.endProgress - n8Approach.startProgress,
    approachSlotSpan * 0.68
  );
  const rawApproachT = clamp01((p - n8Approach.startProgress) / approachSpan);
  const approachA =
    p <= n8Approach.startProgress
      ? 0
      : rawApproachT >= 1
        ? 1
        : easeInOutCubic(rawApproachT);

  const bend60 = (Math.PI * (2 / 3) - spread) / (Math.PI - spread);
  const bend30 = (Math.PI * (5 / 6) - spread) / (Math.PI - spread);
  const hangSlotSpan = Math.max(0.01, nTwoBows.startProgress - n8Hang.startProgress);
  const hangAnimSpan = Math.max(
    n8Hang.endProgress - n8Hang.startProgress,
    hangSlotSpan * 0.68
  );
  const twoBowsSlotSpan = Math.max(0.01, nCloser.startProgress - nTwoBows.startProgress);
  const twoBowsAnimSpan = Math.max(
    nTwoBows.endProgress - nTwoBows.startProgress,
    twoBowsSlotSpan * 0.72
  );
  const closerSlotSpan = Math.max(0.01, n10.startProgress - nCloser.startProgress);
  const closerAnimSpan = Math.max(
    nCloser.endProgress - nCloser.startProgress,
    closerSlotSpan * 0.66
  );

  const tHang = easeInOutCubic(
    clamp01((p - n8Hang.startProgress) / hangAnimSpan)
  );
  const tTwoBows = easeInOutCubic(
    clamp01((p - nTwoBows.startProgress) / twoBowsAnimSpan)
  );
  const tCloser = easeInOutCubic(
    clamp01((p - nCloser.startProgress) / closerAnimSpan)
  );

  let bendA = 0;
  if (p <= n8Hang.startProgress) {
    bendA = 0;
  } else if (p < nTwoBows.startProgress) {
    bendA = lerp(0, bend60, tHang);
  } else if (p < nCloser.startProgress) {
    bendA = lerp(bend60, bend30, tTwoBows);
  } else {
    bendA = lerp(bend30, 1, tCloser);
  }

  const musaSpan = Math.max(0.01, musaSeg.endProgress - musaSeg.startProgress);
  const musaResetStart = musaSeg.startProgress + musaSpan * 0.80;
  const musaResetSpan = Math.max(0.008, innerSeg.startProgress - musaResetStart);
  const musaResetP =
    p < musaResetStart
      ? 0
      : p >= innerSeg.startProgress
        ? 1
        : clamp01((p - musaResetStart) / musaResetSpan);
  const u = phaseProgress(p, innerSeg);

  const leaveHorizonT =
    p <= n8Approach.startProgress
      ? 0
      : easeInOutCubic(clamp01((p - n8Approach.startProgress) / (approachSpan * 0.78)));
  const horizonWeightA = horizonFocusIn * (1 - leaveHorizonT);

  // Kamera zamanlamaları:
  // 1) Necm 12 okunurken ("Gördüğü konusunda yine de onunla tartışacak mısınız") yavaşça çemberden uzaklaş
  // 2) Bekleme sırasında çember kadraja girince 13-16 noktaları konur, ardından üst-ortaya 3.15789473684210526 yazılırken o bölgeye odaklanılır
  // 3) Necm 17 ("Gözü kaymadı ve sınırı aşmadı") sırasında rakamlar parlatılıp uzaklaşmaya başlanır
  // 4) Necm 18 ("Andolsun Rabbinin en büyük ayetlerinden birini gördü") sırasında daha büyük ölçekte (1.14x) çember + Necm 7-18 kartı kadraja sığacak kadar uzaklaşılır
  // 5) Bölüm 12 ("necm-phrase-18") başladığında Necm 18 ve Sekar bölgesine odaklanılır
  const bendAnimStart = n8Hang.startProgress;
  const closerDoneP = nCloser.startProgress + closerAnimSpan;
  const bendTotalSpan = Math.max(0.01, closerDoneP - bendAnimStart);
  const camZoomInClose =
    p <= bendAnimStart
      ? 0
      : p < closerDoneP
        ? easeInOutCubic(clamp01((p - bendAnimStart) / bendTotalSpan))
        : 1;

  const n12Span = Math.max(0.008, n12.endProgress - n12.startProgress);
  const n12ZoomOutT =
    p >= n12.startProgress
      ? easeInOutCubic(clamp01((p - n12.startProgress) / n12Span))
      : 0;

  const n12PauseSpan = Math.max(0.01, n17.startProgress - n12.endProgress);
  const digitFocusStartP = n12.endProgress + n12PauseSpan * 0.14;
  const digitFocusIn =
    p >= digitFocusStartP
      ? easeInOutCubic(clamp01((p - digitFocusStartP) / (n12PauseSpan * 0.36)))
      : 0;

  const n17Span = Math.max(0.008, n17.endProgress - n17.startProgress);
  const n18Span = Math.max(0.008, n18.endProgress - n18.startProgress);
  const digitLeaveStartP = n17.startProgress + n17Span * 0.32;
  const n18ZoomDoneP = n18.startProgress + n18Span * 0.82;
  const digitLeaveT =
    p <= digitLeaveStartP
      ? 0
      : p < n17.endProgress
        ? lerp(
            0,
            0.55,
            easeInOutCubic(
              clamp01((p - digitLeaveStartP) / Math.max(0.004, n17.endProgress - digitLeaveStartP))
            )
          )
        : p < n18ZoomDoneP
          ? lerp(
              0.55,
              1,
              easeInOutCubic(
                clamp01((p - n17.endProgress) / Math.max(0.004, n18ZoomDoneP - n17.endProgress))
              )
            )
          : 1;

  const camZoomOutFinal =
    p >= musaResetStart
      ? easeInOutCubic(clamp01((musaResetP - 0.06) / 0.88))
      : 0;

  const closeFocusWeightA =
    camZoomInClose * (1 - n12ZoomOutT) * (1 - camZoomOutFinal);
  const approachPhaseWeightA =
    leaveHorizonT * (1 - camZoomInClose) * (1 - n12ZoomOutT) * (1 - camZoomOutFinal);
  const digitFocusWeightA =
    p < innerSeg.startProgress ? digitFocusIn * (1 - digitLeaveT) * (1 - camZoomOutFinal) : 0;
  const largeCircleWeightA =
    p < innerSeg.startProgress ? digitLeaveT * (1 - camZoomOutFinal) : 0;

  // Bölüm 12 ("necm-phrase-18") odaklanması
  const pS18 = phaseProgress(p, sekar18Seg);
  const pPhrase = phaseProgress(p, phrase18Seg);
  const cardFocusIn =
    p >= phrase18Seg.startProgress
      ? easeInOutCubic(clamp01(pPhrase / 0.22))
      : 0;
  const cardFocusOut =
    p >= musaSeg.startProgress
      ? easeInOutCubic(clamp01(phaseProgress(p, musaSeg) / 0.26))
      : 0;
  const cardFocusT = p < innerSeg.startProgress ? cardFocusIn * (1 - cardFocusOut) : 0;

  const resetUnbendT =
    p < musaResetStart
      ? 0
      : p >= innerSeg.startProgress
        ? 1
        : easeInOutCubic(clamp01((musaResetP - 0.04) / 0.54));
  const resetToRimT =
    p < musaResetStart
      ? 0
      : p >= innerSeg.startProgress
        ? 1
        : easeInOutCubic(clamp01((musaResetP - 0.36) / 0.58));

  const projB =
    p >= innerSeg.startProgress
      ? easeOutCubic(clamp01(u / 0.20)) * (1 - clamp01((u - 0.48) / 0.16))
      : 0;
  const approachB =
    p >= innerSeg.startProgress ? easeInOutCubic(clamp01((u - 0.16) / 0.30)) : 0;
  const bendB =
    p >= innerSeg.startProgress ? easeInOutCubic(clamp01((u - 0.50) / 0.32)) : 0;

  const approachT =
    p < musaResetStart
      ? approachA
      : p < innerSeg.startProgress
        ? 1 - resetToRimT
        : approachB;
  const bendT =
    p < musaResetStart
      ? bendA
      : p < innerSeg.startProgress
        ? 1 - resetUnbendT
        : bendB;

  const postInnerGap = Math.max(0.005, 1 - innerSeg.endProgress);
  const horizonBIn = easeInOutCubic(clamp01(u / 0.16));
  const leaveHorizonB = easeInOutCubic(clamp01((u - 0.16) / 0.24));
  const horizonWeightB = horizonBIn * (1 - leaveHorizonB);
  const camZoomInCloseB = easeInOutCubic(clamp01((u - 0.48) / 0.34));
  const zoomOutStartB =
    innerSeg.startProgress + (innerSeg.endProgress - innerSeg.startProgress) * 0.90;
  const zoomOutEndB = Math.min(0.99, innerSeg.endProgress + postGapOr(postInnerGap) * 0.72);
  const camZoomOutB =
    p >= zoomOutStartB
      ? easeInOutCubic(
          clamp01((p - zoomOutStartB) / Math.max(0.01, zoomOutEndB - zoomOutStartB))
        )
      : 0;
  const approachPhaseWeightB =
    leaveHorizonB * (1 - camZoomInCloseB) * (1 - camZoomOutB);
  const closeFocusWeightB = camZoomInCloseB * (1 - camZoomOutB);

  const horizonWeight = p < innerSeg.startProgress ? horizonWeightA : horizonWeightB;
  const approachPhaseWeight =
    p < innerSeg.startProgress ? approachPhaseWeightA : approachPhaseWeightB;
  const closeFocusWeight =
    p < innerSeg.startProgress ? closeFocusWeightA : closeFocusWeightB;
  const activeApproachForCam = p < innerSeg.startProgress ? approachA : approachB;

  const restingZoom = lerp(1.0, 1.03, largeCircleWeightA);
  const baseStageZoom =
    restingZoom +
    0.24 * horizonWeight +
    0.58 * approachPhaseWeight +
    1.25 * closeFocusWeight;
  const camZoom =
    digitFocusWeightA > 0.001
      ? lerp(baseStageZoom, 1.48, digitFocusWeightA)
      : baseStageZoom;
  const camFocusX =
    cx -
    outerR * 0.42 * horizonWeight -
    outerR * lerp(0.42, 0.16, activeApproachForCam) * approachPhaseWeight +
    innerR * 0.16 * closeFocusWeight;
  const camFocusY =
    circleCy +
    6 * largeCircleWeightA * (1 - digitFocusWeightA) -
    86 * digitFocusWeightA;

  // Necm 18 ("en büyük ayet") sırasında ana çember ve çember içindeki Sekar rakamları hafifçe parlar
  const n18Words = segmentTimings?.find((s) => s.visualPhase === "necm-18")?.wordTimings;
  const rEnBuyuk18 = findWordSequenceRatioInTimings(
    n18Words,
    [["en", "büyük"], "büyük", "ayetlerinden"],
    0.36,
    1
  );
  const n18PhraseStartP =
    n18.startProgress +
    n18Span * clamp01(Math.max(0.24, Math.min(0.72, rEnBuyuk18 - 0.04)));
  const n18PhraseRampP = Math.max(0.005, n18Span * 0.24);
  const n18EnBuyukIn =
    p >= n18PhraseStartP
      ? easeOutCubic(clamp01((p - n18PhraseStartP) / n18PhraseRampP))
      : 0;
  const n18EnBuyukOut =
    p >= sekar18Seg.startProgress
      ? 1 - easeInOutCubic(clamp01(pS18 / 0.18))
      : 1;
  const n18EnBuyukGlow = p < phrase18Seg.startProgress ? n18EnBuyukIn * n18EnBuyukOut : 0;

  // Kart ölçümleri ve konumları (kamera ve Sekar rakam uçuş hedefleri için önce hesaplanır)
  const expandT =
    p >= n10.startProgress ? easeInOutCubic(clamp01(phaseProgress(p, n10) / 0.28)) : 0;
  const expand17T =
    p >= n12.endProgress
      ? easeInOutCubic(clamp01((p - n12.endProgress) / (n12PauseSpan * 0.30)))
      : 0;
  const expand18Gap = Math.max(0.006, n18.startProgress - n17.endProgress);
  const expand18T =
    p >= n17.endProgress
      ? easeInOutCubic(clamp01((p - n17.endProgress) / (expand18Gap * 0.78)))
      : 0;
  const sekar18RowExpandT =
    p >= sekar18Seg.startProgress
      ? easeOutCubic(clamp01(pS18 / 0.16))
      : 0;

  const cardW = lerp(920, 940, expandT);
  const cardX = cx - cardW / 2;
  const baseCardY = lerp(lerp(1115, 1088, expandT), 1038, expand17T);
  const cardY = baseCardY + 72 * digitFocusWeightA;
  const textStartX = cardX + 42;
  const verseMaxW = cardW - 84;

  ctx.save();
  ctx.font = '700 28px "IBM Plex Mono", monospace';
  const pref12W = ctx.measureText("12 - ").width;
  const pref18W = ctx.measureText("18 - ").width;
  ctx.font = '600 28px "Plus Jakarta Sans", Arial, sans-serif';
  const wrapped12Count = wrapTextLines(
    ctx,
    "Gördüğü konusunda yine de onunla tartışacak mısınız?",
    verseMaxW - pref12W
  ).length;
  const wrapped18Lines = wrapTextLines(
    ctx,
    "Andolsun Rabbinin en büyük ayetlerinden birini gördü.",
    verseMaxW - pref18W
  );
  const wrapped18Count = wrapped18Lines.length;
  ctx.restore();

  const y12Rel_7_12 = 398;
  const y12LastBottomRel_7_12 = y12Rel_7_12 + (wrapped12Count - 1) * 36 + 14;
  const y17Rel = 494;
  const y18Rel = 546;
  const y18BottomRel = y18Rel + (wrapped18Count - 1) * 35 + 14;

  const h7_9 = 348;
  const h7_12 = y12LastBottomRel_7_12 + 28;
  const h7_17 = y17Rel + 14 + 26;
  const h7_18 = y18BottomRel + 26;
  const h7_18WithDigits = y18BottomRel + 88;

  const hA = lerp(h7_9, h7_12, expandT);
  const hB = lerp(hA, h7_17, expand17T);
  const hC = lerp(hB, h7_18, expand18T);
  const cardH = lerp(hC, h7_18WithDigits, sekar18RowExpandT);

  // Bölüm 12 ("necm-phrase-18") bölge odaklanması dönüşümü (hem çember hem kart birlikte odaklanır)
  const regionPivotY = baseCardY + y18Rel + 38;
  const regionDstPivotY = lerp(regionPivotY, 1185, cardFocusT);
  const regionZoom = lerp(1.0, 1.16, cardFocusT);

  const stageClipActive =
    horizonWeight + approachPhaseWeight + closeFocusWeight + digitFocusWeightA + cardFocusT >
    0.01;
  ctx.save();
  if (stageClipActive) {
    const stageTop = lerp(
      0,
      TOP_WAIT_DIVIDER_Y + 2,
      clamp01(
        horizonWeight * 0.6 +
          approachPhaseWeight +
          closeFocusWeight +
          digitFocusWeightA +
          cardFocusT
      )
    );
    const stageBot = cardFocusT > 0.01 ? 1736 : 1920;
    ctx.beginPath();
    ctx.rect(0, stageTop, 1080, Math.max(10, stageBot - stageTop));
    ctx.clip();
  }
  if (cardFocusT > 0.002) {
    ctx.translate(cx, regionDstPivotY);
    ctx.scale(regionZoom, regionZoom);
    ctx.translate(-cx, -regionPivotY);
  }

  // --- ÇEMBER KAMERA DÖNÜŞÜMÜ ---
  ctx.save();
  ctx.translate(cx, circleCy);
  ctx.scale(camZoom, camZoom);
  ctx.translate(-camFocusX, -camFocusY);

  const angle2938 = nineAngle + spread;
  const angle3298 = nineAngle - spread;

  const outerDimT = easeInOutCubic(
    clamp01(
      (p - focusDurP * 0.35) / Math.max(0.006, n7.startProgress - focusDurP * 0.35)
    )
  );
  const outerRCol = Math.round(lerp(lerp(203, 148, outerDimT), 241, n18EnBuyukGlow * 0.82));
  const outerGCol = Math.round(lerp(lerp(213, 163, outerDimT), 245, n18EnBuyukGlow * 0.82));
  const outerBCol = Math.round(lerp(lerp(225, 184, outerDimT), 249, n18EnBuyukGlow * 0.82));
  const outerACol = lerp(lerp(0.72, 0.15, outerDimT), 0.72, n18EnBuyukGlow);
  ctx.save();
  if (n18EnBuyukGlow > 0.01) {
    ctx.shadowColor = `rgba(248, 250, 252, ${(0.52 * n18EnBuyukGlow).toFixed(3)})`;
    ctx.shadowBlur = 16 * n18EnBuyukGlow;
  }
  ctx.strokeStyle = `rgba(${outerRCol}, ${outerGCol}, ${outerBCol}, ${outerACol.toFixed(3)})`;
  ctx.lineWidth = lerp(6.5, lerp(4.4, 3.6, outerDimT), enterT) + 1.8 * n18EnBuyukGlow;
  ctx.beginPath();
  ctx.arc(cx, circleCy, outerR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Yatay Çap & Merkez çentik
  ctx.strokeStyle = "rgba(148, 163, 184, 0.65)";
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(cx - outerR, circleCy);
  ctx.lineTo(cx + outerR, circleCy);
  ctx.stroke();

  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(cx, circleCy - 10);
  ctx.lineTo(cx, circleCy + 10);
  ctx.stroke();

  const handoffCleanFade =
    p > innerSeg.endProgress
      ? 1 -
        easeOutCubic(
          clamp01((p - innerSeg.endProgress - postInnerGap * 0.60) / (postInnerGap * 0.38))
        )
      : 1;

  const carryFade = 1 - easeOutCubic(clamp01(enterT / 0.42));
  const ticks114AlphaS5 =
    lerp(lerp(0.65, 0.72, enterT), 0.38, outerDimT) + 0.18 * n18EnBuyukGlow;
  if (carryFade > 0.02) {
    drawCircumference360BlueTicksAndNumbers(
      ctx,
      cx,
      circleCy,
      outerR,
      1,
      0.72 * carryFade,
      "ticks"
    );
  }
  drawCircumference114TicksAndNumbers(
    ctx,
    cx,
    circleCy,
    outerR,
    114,
    ticks114AlphaS5,
    false,
    0,
    0,
    undefined,
    false,
    "ticks"
  );
  if (carryFade > 0.02) {
    drawCircumference360BlueTicksAndNumbers(
      ctx,
      cx,
      circleCy,
      outerR,
      1,
      0.72 * carryFade,
      "numbers"
    );
  }
  drawDiameterAxisTicksAndLabels(ctx, cx, circleCy, outerR, {
    showTicks: false,
    tickHalfLen: 3.5,
    tickColor: SEKAR_COLORS.turquoise,
    tickWidth: 1.3,
    labelAlpha114: 0,
    labelAlpha6236: 0,
  });

  // 0° başlangıç çentiği sağda: üstte 0, altta 6236 kalıcı düzeni
  ctx.strokeStyle = "#F8FAFC";
  ctx.lineWidth = 4.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx + outerR, circleCy - 14);
  ctx.lineTo(cx + outerR, circleCy + 14);
  ctx.stroke();
  {
    const right0X = cx + outerR + lerp(118, 28, postRimClearT);
    const right0FontPx = Math.round(lerp(28, 20, enterT));
    ctx.save();
    ctx.globalAlpha = lerp(1, 0.85, enterT);
    ctx.textAlign = "left";
    ctx.fillStyle = "#F8FAFC";
    ctx.font = `700 ${right0FontPx}px "IBM Plex Mono", monospace`;
    ctx.fillText("0", right0X, circleCy - lerp(18, 13, enterT));
    ctx.fillText("6236", right0X, circleCy + lerp(20, 15, enterT));
    ctx.restore();
  }

  if (carryFade > 0.02) {
    const midTopA = (angle2938 + nineAngle) / 2;
    const midBotA = (nineAngle + angle3298) / 2;

    ctx.save();
    ctx.globalAlpha = carryFade;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = '700 26px "IBM Plex Mono", monospace';
    ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
    ctx.lineWidth = 4.5;
    ctx.fillStyle = "#F8FAFC";
    const t180X = cx + Math.cos(midTopA) * (outerR - 42);
    const t180Y = circleCy + Math.sin(midTopA) * (outerR - 42);
    const b180X = cx + Math.cos(midBotA) * (outerR - 42);
    const b180Y = circleCy + Math.sin(midBotA) * (outerR - 42);
    ctx.strokeText("180", t180X, t180Y);
    ctx.fillText("180", t180X, t180Y);
    ctx.strokeText("180", b180X, b180Y);
    ctx.fillText("180", b180X, b180Y);
    ctx.restore();
  }

  {
    const rimTickInner = lerp(20, 11, enterT);
    const rimTickOuter = lerp(36, 18, enterT);
    const rimLineW = lerp(5.4, 3.0, enterT);
    const rimDotR = lerp(5.2, 3.0, enterT);
    const rimLabelDist = outerR + lerp(88, 46, postRimClearT);
    const rimFontPx = Math.round(lerp(34, 20, enterT));
    const rimMarkerAlpha = lerp(1, 0.72, enterT);

    // 180° konumunda 3118 çentik ve sayısı 2938/3298 ile birlikte kalıcıdır
    {
      const ca180 = Math.cos(nineAngle);
      const sa180 = Math.sin(nineAngle);
      ctx.save();
      ctx.globalAlpha = lerp(1, 0.78, enterT);
      ctx.strokeStyle = "#F8FAFC";
      ctx.lineWidth = lerp(4.5, 3.0, enterT);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + ca180 * (outerR - lerp(18, 11, enterT)), circleCy + sa180 * (outerR - lerp(18, 11, enterT)));
      ctx.lineTo(cx + ca180 * (outerR + 18), circleCy + sa180 * (outerR + 18));
      ctx.stroke();

      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(cx + ca180 * outerR, circleCy + sa180 * outerR, rimDotR, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = "right";
      ctx.font = `700 ${rimFontPx}px "IBM Plex Mono", monospace`;
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      const x3118 = cx - outerR - lerp(118, 26, postRimClearT);
      const y3118 = circleCy + lerp(8, 6, enterT);
      ctx.strokeText("3118", x3118, y3118);
      ctx.fillStyle = "#F8FAFC";
      ctx.fillText("3118", x3118, y3118);
      ctx.restore();
    }

    const drawPermanentRimMarker = (
      angle: number,
      label: string,
      color: string,
      labelColor: string
    ) => {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      ctx.save();
      ctx.globalAlpha = rimMarkerAlpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = rimLineW;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + ca * (outerR - rimTickInner), circleCy + sa * (outerR - rimTickInner));
      ctx.lineTo(cx + ca * (outerR + rimTickOuter), circleCy + sa * (outerR + rimTickOuter));
      ctx.stroke();

      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(cx + ca * outerR, circleCy + sa * outerR, rimDotR, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `700 ${rimFontPx}px "IBM Plex Mono", monospace`;
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      const lx = cx + ca * rimLabelDist;
      const ly = circleCy + sa * rimLabelDist;
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = labelColor;
      ctx.fillText(label, lx, ly);
      ctx.restore();
    };

    drawPermanentRimMarker(angle2938, "2938", SEKAR_COLORS.orange2938, SEKAR_COLORS.orange2938Light);
    drawPermanentRimMarker(angle3298, "3298", SEKAR_COLORS.blue3298, SEKAR_COLORS.blue3298Light);
  }

  const outer2938 = {
    x: cx + Math.cos(angle2938) * outerR,
    y: circleCy + Math.sin(angle2938) * outerR,
  };
  const outer3298 = {
    x: cx + Math.cos(angle3298) * outerR,
    y: circleCy + Math.sin(angle3298) * outerR,
  };

  const refArcReveal = p < musaResetStart ? clamp01(approachT * 5) : 1;
  if (refArcReveal > 0.01) {
    const innerRefBlend = p >= innerSeg.startProgress ? clamp01(u / 0.25) : 0;
    const refOpacity =
      p >= innerSeg.startProgress
        ? lerp(0.38, 0.48, innerRefBlend)
        : 0.38 * refArcReveal;
    ctx.strokeStyle = `rgba(249, 115, 22, ${refOpacity})`;
    ctx.lineWidth = p >= innerSeg.startProgress ? lerp(3.5, 4.2, innerRefBlend) : 3.5;
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, nineAngle, angle2938, false);
    ctx.stroke();

    ctx.strokeStyle = `rgba(59, 130, 246, ${refOpacity})`;
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, nineAngle, angle3298, true);
    ctx.stroke();
  }

  if (horizonWeight > 0.05) {
    ctx.save();
    ctx.globalAlpha = horizonWeight * 0.9;
    ctx.textAlign = "right";
    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.font = '700 22px "IBM Plex Mono", monospace';
    ctx.fillText("EN YÜKSEK UFUK", cx - outerR * 0.48, circleCy - outerR * 0.78);
    ctx.restore();
  }

  const axis2938X = cx - innerR;
  const axis3298X = cx + innerR;

  const projAlpha =
    p < innerSeg.startProgress
      ? projRevealA * (1 - clamp01(bendA * 1.4))
      : projB;
  if (projAlpha > 0.02) {
    ctx.save();
    ctx.globalAlpha = projAlpha * 0.78;
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = p >= innerSeg.startProgress ? 2.6 : 2;

    ctx.strokeStyle = SEKAR_COLORS.orange2938;
    ctx.beginPath();
    ctx.moveTo(outer2938.x, outer2938.y);
    ctx.lineTo(axis2938X, circleCy);
    ctx.stroke();

    ctx.strokeStyle = SEKAR_COLORS.blue3298;
    ctx.beginPath();
    ctx.moveTo(outer3298.x, outer3298.y);
    ctx.lineTo(axis3298X, circleCy);
    ctx.stroke();
    ctx.restore();
  }

  {
    ctx.save();
    const axisPulse = p >= innerSeg.startProgress ? projB : 0;
    const drawNecmAxisTick = (tx: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.2 + axisPulse * 1.4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(tx, circleCy - (12 + axisPulse * 4));
      ctx.lineTo(tx, circleCy + (12 + axisPulse * 4));
      ctx.stroke();
    };
    drawNecmAxisTick(axis2938X, SEKAR_COLORS.orange2938Light);
    drawNecmAxisTick(axis3298X, SEKAR_COLORS.blue3298Light);

    ctx.textAlign = "right";
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    ctx.fillStyle = SEKAR_COLORS.orange2938Light;
    ctx.fillText("2938", axis2938X - 10, circleCy + 46);

    ctx.textAlign = "center";
    ctx.font = '700 20px "IBM Plex Mono", monospace';
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText("3118", cx, circleCy - 22);

    ctx.textAlign = "left";
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    ctx.fillStyle = SEKAR_COLORS.blue3298Light;
    ctx.fillText("3298", axis3298X + 10, circleCy + 46);
    ctx.restore();
  }

  const shrunkOuterR = outerR / 3;
  const unbentR = lerp(outerR, shrunkOuterR, approachT);
  const currentR = lerp(unbentR, innerR, bendT);
  const currentSweep = lerp(spread, Math.PI, bendT);
  const vertexX = lerp(cx - outerR, axis2938X, approachT);
  const arcCenterX = vertexX + currentR;
  const baseArcWidth = lerp(lerp(10.5, 5.5, enterT), 3.6, bendT);
  const pulseActive = approachT < 0.04 && bendT < 0.01 ? ufukPulse : 0;

  ctx.save();
  if (pulseActive > 0.005) {
    const s = 1 + 0.036 * pulseActive;
    ctx.translate(cx, circleCy);
    ctx.scale(s, s);
    ctx.translate(-cx, -circleCy);
    ctx.shadowBlur = 24 * pulseActive;
  }

  ctx.lineWidth = baseArcWidth + 2.4 * pulseActive;
  if (pulseActive > 0.005) {
    ctx.shadowColor = "rgba(249, 115, 22, 0.85)";
  }
  ctx.strokeStyle =
    pulseActive > 0.005
      ? lerpColorHex(SEKAR_COLORS.orange2938, "#FED7AA", pulseActive * 0.78)
      : SEKAR_COLORS.orange2938;
  ctx.beginPath();
  ctx.arc(
    arcCenterX,
    circleCy,
    currentR,
    nineAngle,
    nineAngle + currentSweep,
    false
  );
  ctx.stroke();

  if (pulseActive > 0.005) {
    ctx.shadowColor = "rgba(59, 130, 246, 0.85)";
  }
  ctx.strokeStyle =
    pulseActive > 0.005
      ? lerpColorHex(SEKAR_COLORS.blue3298, "#DBEAFE", pulseActive * 0.78)
      : SEKAR_COLORS.blue3298;
  ctx.beginPath();
  ctx.arc(
    arcCenterX,
    circleCy,
    currentR,
    nineAngle,
    nineAngle - currentSweep,
    true
  );
  ctx.stroke();
  ctx.restore();

  const afterCloseDurP = 1.15 / (sceneDurationSec > 0 ? sceneDurationSec : 87);
  const afterCloseStartA = closerDoneP - closerAnimSpan * 0.08;
  const afterCloseA =
    p >= afterCloseStartA
      ? easeInOutCubic(clamp01((p - afterCloseStartA) / afterCloseDurP))
      : 0;
  const innerSpanP = Math.max(0.01, innerSeg.endProgress - innerSeg.startProgress);
  const afterCloseStartB = innerSeg.startProgress + innerSpanP * 0.80;
  const afterCloseB =
    p >= afterCloseStartB
      ? easeInOutCubic(clamp01((p - afterCloseStartB) / afterCloseDurP))
      : 0;

  const arc180Fade =
    p < musaResetStart
      ? 1 - afterCloseA
      : p < innerSeg.startProgress
        ? clamp01((resetUnbendT - 0.22) / 0.42) * (1 - resetToRimT)
        : 1 - afterCloseB;

  if (handoffCleanFade > 0.02 && enterT > 0.02 && arc180Fade > 0.02) {
    // İlk kayma hareketinde (approachT > 0, bendT henüz başlamamışken) 180 sayıları eksendeki 2938/3298 ile
    // çakışmayacak şekilde dış uca doğru pürüzsüzce kayar ve yaylar bükülüp birleşirken sıçrama olmadan ortalanır.
    const inBendPhase = p < musaResetStart || p >= innerSeg.startProgress;
    const firstSlideTipW = inBendPhase
      ? easeInOutCubic(clamp01(approachT)) * (1 - easeInOutCubic(clamp01(bendT / 0.72)))
      : 0;
    const sweepPosFrac = lerp(0.50, 0.84, firstSlideTipW);
    const topMidA = nineAngle + currentSweep * sweepPosFrac;
    const botMidA = nineAngle - currentSweep * sweepPosFrac;
    const labelOffset = lerp(lerp(26, 20, bendT), 18, firstSlideTipW);
    const tipShiftX = 8 * firstSlideTipW;
    const topTipShiftY = -12 * firstSlideTipW;
    const botTipShiftY = 14 * firstSlideTipW;

    ctx.save();
    ctx.globalAlpha =
      (p >= innerSeg.startProgress ? handoffCleanFade : 1) * enterT * arc180Fade;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${lerp(24, 18, bendT).toFixed(2)}px "IBM Plex Mono", monospace`;

    ctx.fillStyle = SEKAR_COLORS.orange2938Light;
    ctx.fillText(
      "180",
      arcCenterX + Math.cos(topMidA) * (currentR + labelOffset) + tipShiftX,
      circleCy + Math.sin(topMidA) * (currentR + labelOffset) + topTipShiftY
    );

    ctx.fillStyle = SEKAR_COLORS.blue3298Light;
    ctx.fillText(
      "180",
      arcCenterX + Math.cos(botMidA) * (currentR + labelOffset) + tipShiftX,
      circleCy + Math.sin(botMidA) * (currentR + labelOffset) + botTipShiftY
    );
    ctx.restore();
  }

  const center360ResetFade =
    p >= musaResetStart && p < innerSeg.startProgress
      ? 1 - easeInOutCubic(clamp01(musaResetP / 0.18))
      : 1;
  if (bendT > 0.86 && center360ResetFade > 0.01) {
    const innerAlpha = clamp01((bendT - 0.86) / 0.14) * center360ResetFade;
    const center360Slide =
      p < musaResetStart
        ? afterCloseA
        : p < innerSeg.startProgress
          ? 1
          : afterCloseB;
    const center360Y = lerp(circleCy + 22, circleCy + innerR + 22, center360Slide);

    ctx.save();
    ctx.globalAlpha = innerAlpha;
    const glow = ctx.createRadialGradient(cx, circleCy, 6, cx, circleCy, innerR * 1.25);
    glow.addColorStop(0, "rgba(251, 191, 36, 0.24)");
    glow.addColorStop(1, "rgba(251, 191, 36, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, circleCy, innerR * 1.25, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = '700 28px "IBM Plex Mono", monospace';
    ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
    ctx.lineWidth = 4.2;
    ctx.lineJoin = "round";
    ctx.strokeText("360", cx, center360Y);
    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.fillText("360", cx, center360Y);
    ctx.restore();
  }

  // Sahne 05 · Bölüm 06 (necm-10): Çevre çemberin dışından başlayıp bir bütün olarak içe uzanarak
  // önce çemberin içini tamamen dolduran, ardından dıştan merkeze küçülerek kaybolan parlak beyaz ışık
  const n10Span = Math.max(0.004, n10.endProgress - n10.startProgress);
  const n10WaveStartP = n10.startProgress + n10Span * 0.03;
  const n10WaveEndP = Math.min(
    n11.startProgress - 0.002,
    n10.endProgress + Math.max(0, n11.startProgress - n10.endProgress) * 0.45
  );
  if (p >= n10WaveStartP && p <= n10WaveEndP) {
    const uW = clamp01(
      (p - n10WaveStartP) / Math.max(0.004, n10WaveEndP - n10WaveStartP)
    );
    if (uW > 0.002 && uW < 0.998) {
      const fadeIn = easeOutCubic(clamp01(uW / 0.08));
      const fadeOut = 1 - easeInOutCubic(clamp01((uW - 0.88) / 0.12));
      const waveA = fadeIn * fadeOut;

      if (waveA > 0.01) {
        const splitU = 0.48;
        const fillT = clamp01(uW / splitU);
        const collapseT = uW <= splitU ? 0 : clamp01((uW - splitU) / (1 - splitU));

        const rOuter =
          uW <= splitU
            ? lerp(outerR * 1.32, outerR * 1.06, easeOutCubic(fillT))
            : lerp(outerR * 1.06, 0, easeInOutCubic(collapseT));
        const rInner =
          uW <= splitU ? lerp(outerR * 1.24, 0, easeInOutCubic(fillT)) : 0;

        ctx.save();

        // 1) Doldurma ve daralma sırasında dış çember ile iç çemberden geçerken halkaları parlak beyaz aydınlat
        const outerRingCross =
          rInner <= outerR * 1.08 && rOuter >= outerR * 0.88
            ? Math.sin(
                Math.PI *
                  clamp01(
                    1 -
                      Math.abs(
                        (uW <= splitU ? rInner : rOuter) - outerR
                      ) /
                        (outerR * 0.22)
                  )
              )
            : 0;
        if (outerRingCross > 0.02) {
          ctx.save();
          ctx.globalAlpha = waveA * outerRingCross * 0.78;
          ctx.strokeStyle = "#FFFFFF";
          ctx.lineWidth = 4.5 + 3.0 * outerRingCross;
          ctx.shadowColor = "rgba(255, 255, 255, 0.98)";
          ctx.shadowBlur = 18 * outerRingCross;
          ctx.beginPath();
          ctx.arc(cx, circleCy, outerR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        const innerRingCross =
          rInner <= innerR * 1.3 && rOuter >= innerR * 0.6
            ? Math.sin(
                Math.PI *
                  clamp01(
                    1 -
                      Math.abs(
                        (uW <= splitU ? rInner : rOuter) - innerR
                      ) /
                        (innerR * 0.65)
                  )
              )
            : 0;
        if (innerRingCross > 0.02) {
          ctx.save();
          ctx.globalAlpha = waveA * innerRingCross * 0.88;
          ctx.strokeStyle = "#FFFFFF";
          ctx.lineWidth = 4.2 + 3.4 * innerRingCross;
          ctx.shadowColor = "rgba(255, 255, 255, 0.98)";
          ctx.shadowBlur = 20 * innerRingCross;
          ctx.beginPath();
          ctx.arc(cx, circleCy, innerR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // 2) Çemberin dışından merkeze doğru bir bütün halinde dolduran & sonra dıştan merkeze küçülen beyaz ışık kütlesi
        if (uW <= splitU) {
          // Aşama 1: Çemberin dışından (rOuter) içe doğru (rInner -> 0) kesintisiz ışık dalgası
          const solidOuter = Math.max(rInner + 1, rOuter);
          ctx.save();
          ctx.globalAlpha = waveA * lerp(0.58, 0.82, fillT);
          ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
          ctx.beginPath();
          ctx.arc(cx, circleCy, solidOuter, 0, Math.PI * 2);
          if (rInner > 0.5) {
            ctx.arc(cx, circleCy, rInner, 0, Math.PI * 2, true);
          }
          ctx.fill("evenodd");
          ctx.restore();

          if (rInner > 1.5) {
            // İçe ilerleyen parlak ön kenar çizgisi + yumuşak içe taşan hale
            const leadFeather = ctx.createRadialGradient(
              cx,
              circleCy,
              Math.max(0, rInner - 28),
              cx,
              circleCy,
              rInner + 6
            );
            leadFeather.addColorStop(0, "rgba(255, 255, 255, 0)");
            leadFeather.addColorStop(0.65, `rgba(255, 255, 255, ${(0.35 * waveA).toFixed(3)})`);
            leadFeather.addColorStop(1, `rgba(255, 255, 255, ${(0.88 * waveA).toFixed(3)})`);
            ctx.fillStyle = leadFeather;
            ctx.beginPath();
            ctx.arc(cx, circleCy, rInner + 6, 0, Math.PI * 2);
            ctx.fill();

            ctx.save();
            ctx.globalAlpha = waveA * 0.96;
            ctx.strokeStyle = "#FFFFFF";
            ctx.lineWidth = 3.2;
            ctx.shadowColor = "rgba(255, 255, 255, 0.98)";
            ctx.shadowBlur = 16;
            ctx.beginPath();
            ctx.arc(cx, circleCy, rInner, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        } else {
          // Aşama 2: İçi tamamen dolmuş ışık kütlesinin dıştan (rOuter -> 0) merkeze doğru küçülerek kaybolması
          const discOuter = Math.max(0.5, rOuter);
          const featherEdge = discOuter + Math.min(26, discOuter * 0.25 + 4);
          const discGrad = ctx.createRadialGradient(
            cx,
            circleCy,
            0,
            cx,
            circleCy,
            featherEdge
          );
          const coreStop = clamp01((discOuter * 0.86) / Math.max(1, featherEdge));
          const rimStop = clamp01(discOuter / Math.max(1, featherEdge));
          discGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.86 * waveA).toFixed(3)})`);
          discGrad.addColorStop(coreStop, `rgba(255, 255, 255, ${(0.82 * waveA).toFixed(3)})`);
          discGrad.addColorStop(rimStop, `rgba(255, 255, 255, ${(0.52 * waveA).toFixed(3)})`);
          discGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

          ctx.fillStyle = discGrad;
          ctx.beginPath();
          ctx.arc(cx, circleCy, featherEdge, 0, Math.PI * 2);
          ctx.fill();

          if (discOuter > 2) {
            ctx.save();
            ctx.globalAlpha = waveA * 0.95;
            ctx.strokeStyle = "#FFFFFF";
            ctx.lineWidth = lerp(3.4, 1.8, collapseT);
            ctx.shadowColor = "rgba(255, 255, 255, 0.98)";
            ctx.shadowBlur = 18;
            ctx.beginPath();
            ctx.arc(cx, circleCy, discOuter, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          if (collapseT >= 0.72) {
            const cPin = Math.sin(Math.PI * clamp01((collapseT - 0.72) / 0.28));
            const flashR = lerp(innerR * 0.42, 3, clamp01((collapseT - 0.78) / 0.22));
            const cGrad = ctx.createRadialGradient(
              cx,
              circleCy,
              0,
              cx,
              circleCy,
              Math.max(4, flashR)
            );
            cGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.98 * cPin).toFixed(3)})`);
            cGrad.addColorStop(0.5, `rgba(255, 255, 255, ${(0.52 * cPin).toFixed(3)})`);
            cGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
            ctx.fillStyle = cGrad;
            ctx.beginPath();
            ctx.arc(cx, circleCy, Math.max(4, flashR), 0, Math.PI * 2);
            ctx.fill();
          }
        }

        ctx.restore();
      }
    }
  }

  // Çemberin üst-ortasına daktilo efektiyle açık gri renkte 3.15789473684210526 yazımı
  // + Bölüm 11 ("necm-sekar-18") sırasında kartın altına uçuş için dünya->ekran kaynak koordinatları
  const digitTypeStartP = n12.endProgress + n12PauseSpan * 0.28;
  const digitTypeEndP = n12.endProgress + n12PauseSpan * 0.94;
  const sekarInCircleY = circleCy - outerR * 0.45;
  const circleDigitStep = 25.5;
  const circleDotSlotW = 10;
  const circleDigitsTotalW = 18 * circleDigitStep + circleDotSlotW;
  const circleDigitsStartX = cx - circleDigitsTotalW / 2;
  const circleDigitScreenCoords: Record<number, { x: number; y: number; fontPx: number }> = {};
  for (let i = 0; i < 18; i++) {
    const wx =
      circleDigitsStartX +
      i * circleDigitStep +
      (i >= 1 ? circleDotSlotW : 0) +
      circleDigitStep / 2;
    const wy = sekarInCircleY;
    circleDigitScreenCoords[i] = {
      x: cx + (wx - camFocusX) * camZoom,
      y: circleCy + (wy - camFocusY) * camZoom,
      fontPx: 28 * camZoom,
    };
  }

  const sekar18Span = Math.max(0.01, sekar18Seg.endProgress - sekar18Seg.startProgress);
  const flyStartP = sekar18Seg.startProgress + sekar18Span * 0.14;
  const flyEndP = Math.max(flyStartP + 0.015, phrase18Seg.startProgress - 0.006);
  const sekarFlyU =
    p >= phrase18Seg.startProgress
      ? 1
      : p <= flyStartP
        ? 0
        : clamp01((p - flyStartP) / (flyEndP - flyStartP));
  const sekarFlyLaunchOf = (idx: number) => (idx < 17 ? (idx / 16) * 0.36 : 0.38);
  const sekarFlyDurOf = (idx: number) => (idx < 17 ? 0.24 : 0.62);

  if (
    p >= digitTypeStartP &&
    p < phrase18Seg.startProgress &&
    center360ResetFade > 0.01
  ) {
    const typeT = clamp01(
      (p - digitTypeStartP) / Math.max(0.004, digitTypeEndP - digitTypeStartP)
    );
    // 19 karakter: "3", ".", ardından 17 basamak
    const visTokens = Math.max(1, Math.min(19, Math.ceil(19 * typeT)));
    const showCursor = typeT > 0.02 && typeT < 0.99;

    // Necm 17 ("Gözü kaymadı ve sınırı aşmadı.") sırasında daktilo sırasıyla hafifçe parlatıp eski haline getir
    const sweep17T =
      p >= n17.startProgress && p <= n17.endProgress
        ? clamp01((p - n17.startProgress) / Math.max(0.006, n17Span * 0.88))
        : -1;
    const sweep17Center = sweep17T >= 0 ? lerp(-0.14, 1.14, sweep17T) : -10;

    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Nokta (token index 1)
    if (visTokens >= 2) {
      const dotMask = sekarFlyU > 0 ? 1 - clamp01(sekarFlyU / 0.08) : 1;
      if (dotMask > 0.02) {
        const dotX = circleDigitsStartX + circleDigitStep + circleDotSlotW / 2;
        const sweepDot =
          sweep17T >= 0 ? clamp01(1 - Math.abs(0.03 - sweep17Center) / 0.16) : 0;
        const glowAmt = Math.max(sweepDot, n18EnBuyukGlow * 0.65);
        ctx.save();
        ctx.globalAlpha = center360ResetFade * dotMask;
        ctx.font = '700 28px "IBM Plex Mono", monospace';
        if (glowAmt > 0.02) {
          ctx.shadowColor = `rgba(255, 255, 255, ${(0.72 * glowAmt).toFixed(3)})`;
          ctx.shadowBlur = 12 * glowAmt;
        }
        ctx.fillStyle =
          glowAmt > 0.01
            ? lerpColorHex("#CBD5E1", "#FFFFFF", 0.78 * glowAmt)
            : "#CBD5E1";
        ctx.fillText(".", dotX, sekarInCircleY + 2);
        ctx.restore();
      }
    }

    let cursorAfterX = circleDigitsStartX + circleDigitStep;
    for (let i = 0; i < 18; i++) {
      const tokenNeeded = i === 0 ? 1 : i + 2;
      if (visTokens < tokenNeeded) continue;
      const launch = sekarFlyLaunchOf(i);
      const digitMask =
        sekarFlyU <= 0
          ? 1
          : sekarFlyU <= launch
            ? 1
            : 1 - clamp01((sekarFlyU - launch) / 0.05);
      if (digitMask <= 0.01) continue;

      const wx =
        circleDigitsStartX +
        i * circleDigitStep +
        (i >= 1 ? circleDotSlotW : 0) +
        circleDigitStep / 2;
      cursorAfterX = wx + circleDigitStep / 2;

      const sweepDist = sweep17T >= 0 ? Math.abs(i / 17 - sweep17Center) : 99;
      const sweepPulse =
        sweep17T >= 0 ? Math.pow(clamp01(1 - sweepDist / 0.16), 1.4) : 0;
      const combGlow = Math.max(sweepPulse, n18EnBuyukGlow * 0.75);
      const dScale = 1 + 0.14 * sweepPulse + 0.04 * n18EnBuyukGlow;

      ctx.save();
      ctx.globalAlpha = center360ResetFade * digitMask;
      ctx.translate(wx, sekarInCircleY);
      if (dScale > 1.002) {
        ctx.scale(dScale, dScale);
      }
      ctx.font = '700 28px "IBM Plex Mono", monospace';
      if (combGlow > 0.02) {
        ctx.shadowColor =
          n18EnBuyukGlow > sweepPulse
            ? `rgba(253, 230, 138, ${(0.72 * combGlow).toFixed(3)})`
            : `rgba(255, 255, 255, ${(0.82 * combGlow).toFixed(3)})`;
        ctx.shadowBlur = 14 * combGlow;
      }
      ctx.fillStyle =
        combGlow > 0.01
          ? lerpColorHex(
              "#CBD5E1",
              n18EnBuyukGlow > sweepPulse ? "#FEF3C7" : "#FFFFFF",
              0.86 * combGlow
            )
          : "#CBD5E1";
      ctx.fillText(SEKAR_18_DIGITS[i], 0, 0);
      ctx.restore();
    }

    if (showCursor) {
      ctx.save();
      ctx.globalAlpha = center360ResetFade * 0.85;
      ctx.fillStyle = "#CBD5E1";
      ctx.font = '600 28px "IBM Plex Mono", monospace';
      ctx.fillText("│", cursorAfterX + 5, sekarInCircleY - 1);
      ctx.restore();
    }
    ctx.restore();
  }

  ctx.restore(); // Çember kamera dönüşümü bitti

  // --- NECM AYETLERİ KARTI VE UÇUŞAN SEKAR RAKAMLARI ---
  const cardOutFade =
    p < musaResetStart
      ? 1
      : p >= innerSeg.startProgress
        ? 0
        : 1 - easeInOutCubic(clamp01(musaResetP / 0.24));

  if (cardOutFade > 0.02 && p >= n7.startProgress) {
    const cardEnter = easeOutCubic(clamp01(phaseProgress(p, n7) / 0.22));

    ctx.save();
    ctx.globalAlpha = cardOutFade * cardEnter;
    ctx.fillStyle = "rgba(10, 14, 22, 0.92)";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.36)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, 20);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#E2E8F0";
    ctx.font = '700 44px "IBM Plex Mono", monospace';
    ctx.fillText(
      p >= n18.startProgress
        ? "NECM SURESİ · 7 – 18"
        : p >= n17.startProgress
          ? "NECM SURESİ · 7 – 17"
          : p >= n10.startProgress
            ? "NECM SURESİ · 7 – 12"
            : "NECM SURESİ · 7 – 9",
      cardX + 36,
      cardY + 48
    );

    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cardX + 32, cardY + 82);
    ctx.lineTo(cardX + cardW - 32, cardY + 82);
    ctx.stroke();

    const drawBoxlessNecmVerse = (
      numStr: string,
      bodyText: string,
      yPos: number,
      alpha: number,
      fontPx: number,
      color: string,
      lineH = 38,
      opts?: {
        highlightPhrase?: string;
        highlightBaseColor?: string;
        phraseGlow?: number;
        letterWaveProgress?: number;
        num18Pulse?: number;
        typewriterChars?: number;
      }
    ) => {
      if (alpha <= 0.01) return;
      const prefixNum = numStr;
      const prefixSep = " - ";
      const fullPrefix = `${prefixNum}${prefixSep}`;
      ctx.save();
      ctx.globalAlpha = cardOutFade * alpha;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";

      ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
      const numW = ctx.measureText(prefixNum).width;
      const prefixW = ctx.measureText(fullPrefix).width;
      const bodyX = textStartX + prefixW;
      const bodyMaxW = verseMaxW - prefixW;
      ctx.font = `600 ${fontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
      const wrapped = wrapTextLines(ctx, bodyText, bodyMaxW);

      const num18Pulse = opts?.num18Pulse ?? 0;
      const hlPhrase = opts?.highlightPhrase;
      const phraseGlow = opts?.phraseGlow ?? 0;
      const letterWaveProgress = opts?.letterWaveProgress ?? -1;
      const maxVisibleChars =
        typeof opts?.typewriterChars === "number"
          ? Math.max(0, opts.typewriterChars)
          : bodyText.length;

      // Ayet numarası (18 turuncu renkte; Bölüm 12 sırasında hafifçe büyüyüp parlar)
      ctx.save();
      ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
      if (numStr === "18" && num18Pulse > 0.01) {
        const numCx = textStartX + numW / 2;
        const s = 1 + 0.20 * num18Pulse;
        ctx.translate(numCx, yPos);
        ctx.scale(s, s);
        ctx.translate(-numCx, -yPos);
        ctx.shadowColor = `rgba(251, 146, 60, ${(0.92 * num18Pulse).toFixed(3)})`;
        ctx.shadowBlur = 16 * num18Pulse;
        ctx.fillStyle = lerpColorHex("#F97316", "#FDE68A", 0.52 * num18Pulse);
      } else {
        ctx.fillStyle = numStr === "18" ? "#F97316" : "#CBD5E1";
      }
      ctx.fillText(prefixNum, textStartX, yPos);
      ctx.restore();

      ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = "#CBD5E1";
      ctx.fillText(prefixSep, textStartX + numW, yPos);

      ctx.font = `600 ${fontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
      const hlBaseColor = opts?.highlightBaseColor;
      const hlStart =
        hlPhrase && (hlBaseColor || phraseGlow > 0.01 || letterWaveProgress >= 0)
          ? bodyText.indexOf(hlPhrase)
          : -1;
      const hlEnd = hlStart >= 0 && hlPhrase ? hlStart + hlPhrase.length : -1;
      const hlLen = Math.max(1, hlEnd - hlStart);
      let searchFrom = 0;

      wrapped.forEach((ln, idx) => {
        const lineY = yPos + idx * lineH;
        const foundIdx = bodyText.indexOf(ln, searchFrom);
        const lineStart = foundIdx >= 0 ? foundIdx : searchFrom;
        const lineEnd = lineStart + ln.length;
        searchFrom = lineEnd;

        const visibleEndInLine = clamp01((maxVisibleChars - lineStart) / Math.max(1, ln.length));
        if (maxVisibleChars <= lineStart) return;
        const drawnLine =
          maxVisibleChars < lineEnd ? ln.slice(0, maxVisibleChars - lineStart) : ln;
        if (!drawnLine && visibleEndInLine <= 0) return;

        const ovStart = hlStart >= 0 ? Math.max(0, hlStart - lineStart) : 0;
        const ovEnd = hlEnd >= 0 ? Math.min(drawnLine.length, hlEnd - lineStart) : 0;

        if (hlStart >= 0 && ovEnd > ovStart) {
          const before = drawnLine.slice(0, ovStart);
          const target = drawnLine.slice(ovStart, ovEnd);
          const after = drawnLine.slice(ovEnd);

          let curX = bodyX;
          ctx.fillStyle = color;
          if (before) {
            ctx.fillText(before, curX, lineY);
            curX += ctx.measureText(before).width;
          }

          if (letterWaveProgress >= 0) {
            // Harf düzeyinde hafifçe büyütme ve parlatma
            const chBaseColor = hlBaseColor ?? color;
            for (let ci = 0; ci < target.length; ci++) {
              const ch = target[ci];
              const cw = ctx.measureText(ch).width;
              const globalCharIdx = lineStart + ovStart + ci - hlStart;
              const charT = hlLen > 1 ? globalCharIdx / (hlLen - 1) : 0;
              const charWinStart = charT * 0.72;
              const passed = clamp01((letterWaveProgress - charWinStart) / 0.22);
              const peak =
                letterWaveProgress >= charWinStart
                  ? Math.sin(clamp01((letterWaveProgress - charWinStart) / 0.26) * Math.PI)
                  : 0;
              const chGlow = Math.max(peak, 0.55 * passed) * phraseGlow;
              const chScale = 1 + (0.18 * peak + 0.05 * passed) * phraseGlow;

              if (ch.trim()) {
                const chCx = curX + cw / 2;
                ctx.save();
                ctx.translate(chCx, lineY);
                if (chScale > 1.002) {
                  ctx.scale(chScale, chScale);
                }
                ctx.shadowColor = hlBaseColor
                  ? `rgba(249, 115, 22, ${(0.92 * chGlow).toFixed(3)})`
                  : `rgba(253, 230, 138, ${(0.88 * chGlow).toFixed(3)})`;
                ctx.shadowBlur = 14 * chGlow;
                ctx.fillStyle = hlBaseColor
                  ? lerpColorHex(chBaseColor, "#FED7AA", 0.78 * chGlow)
                  : lerpColorHex(color, "#FDE68A", 0.92 * chGlow);
                ctx.fillText(ch, -cw / 2, 0);
                ctx.restore();
              }
              curX += cw;
            }
          } else {
            ctx.save();
            if (phraseGlow > 0.01) {
              ctx.shadowColor = `rgba(249, 115, 22, ${(0.75 * phraseGlow).toFixed(3)})`;
              ctx.shadowBlur = 14 * phraseGlow;
            }
            ctx.fillStyle = hlBaseColor
              ? phraseGlow > 0.01
                ? lerpColorHex(hlBaseColor, "#FDBA74", 0.65 * phraseGlow)
                : hlBaseColor
              : lerpColorHex(color, "#F97316", 0.92 * phraseGlow);
            ctx.fillText(target, curX, lineY);
            curX += ctx.measureText(target).width;
            ctx.restore();
          }

          if (after) {
            ctx.fillStyle = color;
            ctx.fillText(after, curX, lineY);
          }
        } else {
          ctx.fillStyle = color;
          ctx.fillText(drawnLine, bodyX, lineY);
        }
      });
      ctx.restore();
    };

    const dimEarly = "#CBD5E1";
    const earlyFontPx = Math.round(lerp(lerp(34, 29, expandT), 28, expand17T));
    const verseFontPx = Math.round(lerp(29, 28, expand17T));

    const a7 = easeOutCubic(clamp01(phaseProgress(p, n7) / 0.18));
    if (a7 > 0.01) {
      const y7 = lerp(lerp(cardY + 130, cardY + 118, expandT), cardY + 114, expand17T);
      drawBoxlessNecmVerse(
        "7",
        "O en yüksek ufuktaydı.",
        y7,
        a7 * lerp(1, 0.82, expandT),
        earlyFontPx,
        dimEarly,
        35,
        {
          highlightPhrase: "en yüksek ufuktaydı",
          highlightBaseColor: SEKAR_COLORS.orange2938Light,
          phraseGlow: 0.12,
        }
      );
    }

    if (p >= n8Approach.startProgress) {
      const a8 = easeOutCubic(clamp01(phaseProgress(p, n8Approach) / 0.18));
      const y8 = lerp(lerp(cardY + 214, cardY + 174, expandT), cardY + 166, expand17T);
      const line8 =
        p >= n8Hang.startProgress
          ? "Derken yaklaştı, sonra sarktı."
          : "Derken yaklaştı,";
      drawBoxlessNecmVerse(
        "8",
        line8,
        y8,
        a8 * lerp(1, 0.82, expandT),
        earlyFontPx,
        dimEarly
      );
    }

    if (p >= nTwoBows.startProgress) {
      const a9 = easeOutCubic(clamp01(phaseProgress(p, nTwoBows) / 0.18));
      const y9 = lerp(lerp(cardY + 298, cardY + 230, expandT), cardY + 218, expand17T);
      const line9 =
        p >= nCloser.startProgress
          ? "İki yay kadar, hatta daha da yakın."
          : "İki yay kadar,";
      drawBoxlessNecmVerse(
        "9",
        line9,
        y9,
        a9 * lerp(1, 0.82, expandT),
        earlyFontPx,
        dimEarly,
        35,
        {
          highlightPhrase: "İki yay kadar",
          highlightBaseColor: SEKAR_COLORS.orange2938Light,
          phraseGlow: 0.15,
        }
      );
    }

    if (p >= n10.startProgress) {
      const a10 = easeOutCubic(clamp01(phaseProgress(p, n10) / 0.18));
      const a11 = p >= n11.startProgress ? easeOutCubic(clamp01(phaseProgress(p, n11) / 0.18)) : 0;
      const a12 = p >= n12.startProgress ? easeOutCubic(clamp01(phaseProgress(p, n12) / 0.18)) : 0;

      const y10 = lerp(cardY + 286, cardY + 270, expand17T);
      const y11 = lerp(cardY + 342, cardY + 322, expand17T);
      const y12 = lerp(cardY + 398, cardY + 374, expand17T);
      const lineH12 = lerp(36, 35, expand17T);

      drawBoxlessNecmVerse(
        "10",
        "Böylece kuluna vahyedeceğini vahyetti.",
        y10,
        a10,
        verseFontPx,
        "#CBD5E1"
      );
      drawBoxlessNecmVerse(
        "11",
        "Gözünün gördüğünü gönlü yalanlamadı.",
        y11,
        a11,
        verseFontPx,
        "#CBD5E1"
      );
      drawBoxlessNecmVerse(
        "12",
        "Gördüğü konusunda yine de onunla tartışacak mısınız?",
        y12,
        a12,
        verseFontPx,
        "#CBD5E1",
        lineH12
      );

      // Bekleme sırasında 12. ayet ile 17. ayet arasındaki boşluğa eşit dağılmış 3 dikey nokta (13-16 ayetler)
      if (p > n12.endProgress) {
        const dotsStartP = n12.endProgress + n12PauseSpan * 0.05;
        const dotsLocal = clamp01((p - dotsStartP) / (n12PauseSpan * 0.30));
        const y12LastBottom = y12 + (wrapped12Count - 1) * lineH12 + 12;
        const y17Top = cardY + y17Rel - 12;
        const gapSpanPx = Math.max(24, y17Top - y12LastBottom);
        for (let k = 0; k < 3; k++) {
          const dA = easeOutCubic(clamp01((dotsLocal - k * 0.24) / 0.28));
          if (dA <= 0.01) continue;
          const dotY = y12LastBottom + ((k + 1) / 4) * gapSpanPx;
          ctx.save();
          ctx.globalAlpha = cardOutFade * dA * 0.92;
          ctx.fillStyle = "#94A3B8";
          ctx.beginPath();
          ctx.arc(textStartX + 18, dotY, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      // Necm 17
      if (p >= n17.startProgress) {
        const a17 = easeOutCubic(clamp01(phaseProgress(p, n17) / 0.20));
        drawBoxlessNecmVerse(
          "17",
          "Göz kaymadı ve sınırı aşmadı.",
          cardY + y17Rel,
          a17,
          verseFontPx,
          "#CBD5E1",
          35
        );
      }

      // Necm 18 + Bölüm 11 Sekar rakam uçuşu + Bölüm 12 harf/18/Sekar-18 eş zamanlı vurgusu
      let sim18PulseB12 = 0;
      if (p >= n18.startProgress) {
        const p18 = phaseProgress(p, n18);
        const a18 = easeOutCubic(clamp01(p18 / 0.14));
        const text18 = "Andolsun Rabbinin en büyük ayetlerinden birini gördü.";
        const typewriter18Chars =
          p >= n18.endProgress
            ? text18.length
            : Math.max(0, Math.min(text18.length, Math.ceil(text18.length * clamp01((p18 - 0.04) / 0.78))));

        const phrase18Words = segmentTimings?.find(
          (s) => s.visualPhase === "necm-phrase-18"
        )?.wordTimings;
        const rPhrase18Start = findWordSequenceRatioInTimings(
          phrase18Words,
          [["rabbinin", "en", "büyük"], "rabbinin"],
          0.48,
          4
        );
        const p18SweepStartR = clamp01(Math.max(0.36, Math.min(0.76, rPhrase18Start - 0.03)));
        const b12FadeOut =
          p >= musaSeg.startProgress
            ? 1 - easeInOutCubic(clamp01(phaseProgress(p, musaSeg) / 0.24))
            : 1;
        const b12SweepProgress =
          p >= phrase18Seg.startProgress
            ? clamp01((pPhrase - p18SweepStartR) / Math.max(0.14, 0.96 - p18SweepStartR))
            : -1;
        const b12Glow =
          p >= phrase18Seg.startProgress && b12SweepProgress > 0
            ? easeOutCubic(clamp01(b12SweepProgress / 0.20)) * b12FadeOut
            : 0;
        sim18PulseB12 =
          p >= phrase18Seg.startProgress && b12SweepProgress > 0
            ? Math.sin(Math.min(1, b12SweepProgress * 1.15) * Math.PI * 0.55) * b12FadeOut
            : 0;

        const dstBoxW = 35;
        const dstBoxH = 34;
        const dstGap = 4;
        const dstDotGap = 9;
        const dstTotalW = 18 * dstBoxW + 17 * dstGap + dstDotGap;
        const dstOriginX = cx - dstTotalW / 2;
        const dstRowY = cardY + y18BottomRel + 16;
        const dstCenterY = dstRowY + dstBoxH / 2;
        const dstIdxY = dstRowY + dstBoxH + 16;

        ctx.save();
        ctx.font = `700 ${verseFontPx}px "IBM Plex Mono", monospace`;
        const necm18NumW = ctx.measureText("18").width;
        ctx.restore();
        const necm18NumX = textStartX + necm18NumW / 2;
        const necm18NumY = cardY + y18Rel;

        const computeLast18Pos = (
          rawT: number,
          srcX: number,
          srcY: number,
          dstX: number,
          dstY: number
        ) => {
          const midPt = { x: necm18NumX + 16, y: necm18NumY - 18 };
          const splitT = 0.54;
          if (rawT <= splitT) {
            const t1 = clamp01(rawT / splitT);
            const u1 = lerp(t1, easeInOutCubic(t1), 0.55);
            const inv = 1 - u1;
            const ctrlX = cx * 0.56;
            const ctrlY = lerp(srcY, midPt.y, 0.46);
            return {
              x: inv * inv * srcX + 2 * inv * u1 * ctrlX + u1 * u1 * midPt.x,
              y: inv * inv * srcY + 2 * inv * u1 * ctrlY + u1 * u1 * midPt.y,
            };
          }
          const t2 = clamp01((rawT - splitT) / (1 - splitT));
          const u2 = lerp(t2, easeInOutCubic(t2), 0.55);
          const inv = 1 - u2;
          const ctrlX = (midPt.x + dstX) * 0.5;
          const ctrlY = lerp(midPt.y, dstY, 0.58) + 26;
          return {
            x: inv * inv * midPt.x + 2 * inv * u2 * ctrlX + u2 * u2 * dstX,
            y: inv * inv * midPt.y + 2 * inv * u2 * ctrlY + u2 * u2 * dstY,
          };
        };

        const launch17 = sekarFlyLaunchOf(17);
        const dur17 = sekarFlyDurOf(17);
        const raw17 =
          sekarFlyU <= launch17
            ? 0
            : sekarFlyU >= launch17 + dur17
              ? 1
              : (sekarFlyU - launch17) / dur17;
        let last18NearNecmGlow = 0;
        if (p >= sekar18Seg.startProgress && raw17 > 0.02 && raw17 < 0.98) {
          const src17 = circleDigitScreenCoords[17] ?? {
            x: cx + (17 - 8.5) * 25,
            y: sekarInCircleY,
            fontPx: 30,
          };
          const dst17X = dstOriginX + 17 * (dstBoxW + dstGap) + dstDotGap + dstBoxW / 2;
          const pos17 = computeLast18Pos(raw17, src17.x, src17.y, dst17X, dstCenterY);
          const distToNecm18 = Math.hypot(pos17.x - necm18NumX, pos17.y - necm18NumY);
          last18NearNecmGlow = easeInOutCubic(clamp01(1 - distToNecm18 / 380));
        }

        const useB12 = p >= phrase18Seg.startProgress;
        drawBoxlessNecmVerse(
          "18",
          text18,
          cardY + y18Rel,
          a18,
          verseFontPx,
          "#CBD5E1",
          35,
          {
            highlightPhrase: "Rabbinin en büyük ayetlerinden biri",
            highlightBaseColor: SEKAR_COLORS.orange2938Light,
            phraseGlow: useB12 ? b12Glow : n18EnBuyukGlow,
            letterWaveProgress: useB12 ? b12SweepProgress : -1,
            num18Pulse: Math.max(sim18PulseB12, last18NearNecmGlow),
            typewriterChars: typewriter18Chars,
          }
        );

        // Bölüm 11: Çemberin ortasındaki Sekar rakamları sırasıyla Necm 18'in altına uçuşur
        // (Taşınırken %60'a kadar 2-3x büyür, %60 sonrası hedef kutu ölçüsüne küçülür;
        // 6 ve 18 Necm 18 üzerinden geçer ve yaklaştıkça her iki sayı da parlar)
        if (p >= sekar18Seg.startProgress && sekarFlyU > 0) {
          // Nokta ("3.157...") 1. ve 2. rakam yerine ulaşınca arada görünür
          const dotDstLaunch = sekarFlyLaunchOf(1) + sekarFlyDurOf(1) * 0.72;
          const dotDstA = easeOutCubic(clamp01((sekarFlyU - dotDstLaunch) / 0.14));
          if (dotDstA > 0.01) {
            ctx.save();
            ctx.globalAlpha = cardOutFade * dotDstA;
            ctx.fillStyle = "#CBD5E1";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = '700 28px "IBM Plex Mono", monospace';
            ctx.fillText(".", dstOriginX + dstBoxW + (dstGap + dstDotGap) / 2, dstCenterY + 4);
            ctx.restore();
          }

          for (let i = 0; i < 18; i++) {
            const launch = sekarFlyLaunchOf(i);
            const dur = sekarFlyDurOf(i);
            const rawT =
              sekarFlyU <= launch
                ? 0
                : sekarFlyU >= launch + dur
                  ? 1
                  : (sekarFlyU - launch) / dur;
            if (rawT <= 0) continue;

            const flyT = easeInOutCubic(rawT);
            const srcCoord = circleDigitScreenCoords[i] ?? {
              x: cx + (i - 8.5) * 25,
              y: sekarInCircleY,
              fontPx: 30,
            };
            const dstX =
              dstOriginX + i * (dstBoxW + dstGap) + (i >= 1 ? dstDotGap : 0) + dstBoxW / 2;
            const isLast18 = i === 17;

            const pos = isLast18
              ? computeLast18Pos(rawT, srcCoord.x, srcCoord.y, dstX, dstCenterY)
              : {
                  x: lerp(srcCoord.x, dstX, flyT),
                  y: lerp(srcCoord.y, dstCenterY, flyT) + Math.sin(flyT * Math.PI) * 18,
                };
            const curX = pos.x;
            const curY = pos.y;

            const scaleFactor =
              rawT <= 0.60
                ? lerp(1.0, 2.6, easeOutCubic(clamp01(rawT / 0.60)))
                : lerp(2.6, 1.0, easeInOutCubic(clamp01((rawT - 0.60) / 0.40)));
            const baseFontPx = lerp(srcCoord.fontPx, dstBoxW * 0.88, flyT);
            const curFontPx = baseFontPx * scaleFactor;
            const curW = dstBoxW;
            const curH = dstBoxH;

            const isFlying = rawT < 1;
            const chipAlpha = easeInOutCubic(clamp01((rawT - 0.64) / 0.34));
            const b12DigitBoost = isLast18 ? sim18PulseB12 : 0;
            const last18Glow = isLast18 ? Math.max(sim18PulseB12, last18NearNecmGlow) : 0;

            ctx.save();
            ctx.globalAlpha = cardOutFade;

            if (isFlying && isLast18) {
              const haloR = Math.max(curW * 1.5, curFontPx * 1.35);
              const haloAlpha = 0.34 + 0.34 * last18NearNecmGlow;
              const halo = ctx.createRadialGradient(curX, curY, 4, curX, curY, haloR);
              halo.addColorStop(0, `rgba(251, 146, 60, ${haloAlpha.toFixed(3)})`);
              halo.addColorStop(1, "rgba(251, 146, 60, 0)");
              ctx.fillStyle = halo;
              ctx.beginPath();
              ctx.arc(curX, curY, haloR, 0, Math.PI * 2);
              ctx.fill();
            }

            // Kart içindeki rakam kutusu (%60 küçülme evresiyle birlikte belirir)
            if (chipAlpha > 0.02) {
              ctx.save();
              ctx.globalAlpha = cardOutFade * chipAlpha;
              if (b12DigitBoost > 0.02) {
                const s = 1 + 0.12 * b12DigitBoost;
                ctx.translate(curX, curY);
                ctx.scale(s, s);
                ctx.translate(-curX, -curY);
                ctx.shadowColor = `rgba(251, 146, 60, ${(0.70 * b12DigitBoost).toFixed(3)})`;
                ctx.shadowBlur = 14 * b12DigitBoost;
              }
              ctx.fillStyle =
                b12DigitBoost > 0.02
                  ? lerpColorHex("#222938", "#3B2614", 0.72 * b12DigitBoost)
                  : "#222938";
              ctx.beginPath();
              ctx.roundRect(curX - curW / 2, curY - curH / 2, curW, curH, 5);
              ctx.fill();
              ctx.restore();
            }

            ctx.save();
            if (last18Glow > 0.02) {
              const s = 1 + 0.12 * b12DigitBoost + 0.06 * last18NearNecmGlow;
              ctx.translate(curX, curY);
              ctx.scale(s, s);
              ctx.translate(-curX, -curY);
              ctx.shadowColor = `rgba(253, 230, 138, ${(0.88 * last18Glow).toFixed(3)})`;
              ctx.shadowBlur = 12 + 16 * last18Glow;
            } else if (isFlying) {
              ctx.shadowColor = isLast18
                ? "rgba(251, 146, 60, 0.72)"
                : "rgba(203, 213, 225, 0.45)";
              ctx.shadowBlur = isLast18 ? 16 : 8;
            }
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillStyle =
              last18Glow > 0.02
                ? lerpColorHex("#CBD5E1", "#FEF3C7", 0.88 * last18Glow)
                : "#CBD5E1";
            ctx.font = `700 ${curFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
            ctx.fillText(SEKAR_18_DIGITS[i], curX, curY + 1);
            ctx.restore();

            // Basamak değerleri: 1..17 yerine ulaştıkça sırasıyla yazılır;
            // 18. basamak değeri ("18") son basamak 6 ile birlikte Necm 18 üzerinden taşınır ve sadece "18" turuncudur;
            if (isLast18) {
              const travelIdxAlpha = easeOutCubic(clamp01(rawT / 0.22));
              const idxX = isFlying ? curX : dstX;
              const idxY = isFlying
                ? curY + Math.max(curH / 2 + 16, curFontPx * 0.56 + 14)
                : dstIdxY;
              const idxFontPx = 15 * (1 + (scaleFactor - 1) * 0.65);
              ctx.save();
              ctx.globalAlpha = cardOutFade * travelIdxAlpha;
              if (last18Glow > 0.02) {
                const s = 1 + 0.36 * b12DigitBoost + 0.14 * last18NearNecmGlow;
                ctx.translate(idxX, idxY);
                ctx.scale(s, s);
                ctx.translate(-idxX, -idxY);
                ctx.shadowColor = `rgba(251, 146, 60, ${(0.95 * last18Glow).toFixed(3)})`;
                ctx.shadowBlur = 14 + 16 * last18Glow;
              } else if (isFlying) {
                ctx.shadowColor = "rgba(249, 115, 22, 0.72)";
                ctx.shadowBlur = 12;
              }
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillStyle =
                last18Glow > 0.02
                  ? lerpColorHex("#F97316", "#FEF08A", 0.68 * last18Glow)
                  : "#F97316";
              ctx.font = `700 ${idxFontPx.toFixed(2)}px "IBM Plex Mono", monospace`;
              ctx.fillText("18", idxX, idxY);
              ctx.restore();
            } else if (rawT >= 0.82) {
              const landIdxAlpha = easeOutCubic(clamp01((rawT - 0.82) / 0.18));
              ctx.save();
              ctx.globalAlpha = cardOutFade * landIdxAlpha;
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillStyle = "#9CA3AF";
              ctx.font = '600 13px "IBM Plex Mono", monospace';
              ctx.fillText(String(i + 1), dstX, dstIdxY);
              ctx.restore();
            }
            ctx.restore();
          }
        }
      }
    }

    ctx.restore();
  }

  ctx.restore(); // Bölge odaklanma & klip sonu

  // --- SON BÖLÜM: "180 + 180 = 360" ve "Merkezde 360 Birimlik İç Çember" ---
  if (p >= innerSeg.startProgress && handoffCleanFade > 0.02) {
    const sumAlpha = easeOutCubic(clamp01((u - 0.62) / 0.18)) * handoffCleanFade;
    if (sumAlpha > 0.02) {
      ctx.save();
      ctx.globalAlpha = sumAlpha;
      ctx.textAlign = "center";

      ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
      ctx.font = '700 66px "IBM Plex Mono", monospace';
      ctx.fillText("180 + 180 = 360", cx, 1110);

      if (u > 0.74) {
        const subA = easeOutCubic(clamp01((u - 0.74) / 0.18));
        ctx.globalAlpha = sumAlpha * subA;
        ctx.fillStyle = SEKAR_COLORS.turquoise;
        ctx.font = '700 38px "Plus Jakarta Sans", Arial, sans-serif';
        ctx.fillText("Merkezde 360 Birimlik İç Çember", cx, 1192);
      }
      ctx.restore();
    }
  }

  ctx.restore();
}

function postGapOr(val: number): number {
  return Math.max(0.005, val);
}

// ============================================================================
// SAHNE 06: Merkezden Dış Çembere 360 Işın İspatı (0° Sağdan Saat Tersine)
// - Sahne 5 bitiş geometrisi (cx, 595, outerR=335, innerR=59) kesintisiz miras alınır
// - İç çember anlatılırken merkeze yaklaşıp uzaklaşılır
// - "114 Sure" ve "6236 Ayet" çap üzerinde seslendirme sırasında büyütülüp küçültülür
// - Çember altına "Çap = 114 Sure · 6236 Ayet Sabit" yazılmaz
// - 2938 ve 3298 rakamları iç çemberle kesişmeyecek şekilde sağa ve sola konumlanır
// ============================================================================
function drawInnerToOuter360RaysScene(
  ctx: CanvasRenderingContext2D,
  cx: number,
  _cy: number,
  p: number,
  segmentTimings?: RenderSegmentTiming[]
) {
  ctx.save();

  const segModel = getPhaseTiming(segmentTimings, "s6-inner-model", 0.0, 0.89);
  const pModel = phaseProgress(p, segModel);
  const s6Words = segmentTimings?.find(
    (s) => s.visualPhase === "s6-inner-model"
  )?.wordTimings;

  // 3 cümleli yeni Sahne 06 zamanlamaları:
  // 1) "Görüleceği üzere nüzul sırasına ... bize merkezde 360 birimlik bir çember olduğunu gösteriyor."
  // 2) "Merkezdeki 360 birimlik bu çember, aslında bütün çemberlerin 360 birim olarak ifade edilebileceğini bize söyler."
  // 3) "Yani çemberin iç açılarının neden 360 olduğunu artık öğrendiniz."
  const rNuzul = findWordRatioInTimings(s6Words, ["nüzul", "nuzul"], 0.06, 1);
  const seqCenter360 = findWordSequenceIdxInTimings(
    s6Words,
    ["merkezde", ["merkezdeki", "360"], ["üç", "yüz", "altmış"]],
    4
  );
  const rCenter360 = clamp01(
    getWordRatioInTimings(s6Words, seqCenter360.startIdx, 0.22, false)
  );
  const seqAllCircles = findWordSequenceIdxInTimings(
    s6Words,
    [["bütün", "çemberlerin"], "aslında", "bütün"],
    Math.max(12, seqCenter360.endIdx >= 0 ? seqCenter360.endIdx + 2 : 12)
  );
  const rAllCircles = clamp01(
    Math.max(rCenter360 + 0.16, getWordRatioInTimings(s6Words, seqAllCircles.startIdx, 0.48, false))
  );
  const seqAngles = findWordSequenceIdxInTimings(
    s6Words,
    [["iç", "açılarının"], "açılarının", "neden"],
    Math.max(18, seqAllCircles.endIdx >= 0 ? seqAllCircles.endIdx + 2 : 18)
  );
  const rAnglesStart = clamp01(
    Math.max(rAllCircles + 0.16, getWordRatioInTimings(s6Words, seqAngles.startIdx, 0.72, false))
  );

  // Sahne 5 bitiş geometrisi kesintisiz korunur
  const circleCy = 618;
  const outerR = 374;
  const innerR = Math.round(outerR * 0.175);
  const spread = 0.52;
  const nineAngle = -Math.PI;

  const speakPulse = (val: number, start: number, end: number) =>
    val >= start && val <= end
      ? Math.sin(Math.PI * clamp01((val - start) / Math.max(0.001, end - start)))
      : 0;

  const nuzulGlow = speakPulse(pModel, Math.max(0.02, rNuzul - 0.03), Math.min(rCenter360 + 0.05, 0.34));
  const innerCircleGlow = Math.max(
    speakPulse(pModel, Math.max(0.14, rCenter360 - 0.04), Math.min(rAllCircles + 0.02, rCenter360 + 0.24)),
    speakPulse(pModel, Math.max(rAnglesStart, 0.68), 0.94)
  );
  const outerCircleGlow = speakPulse(
    pModel,
    Math.max(0.40, rAllCircles - 0.03),
    Math.min(0.92, Math.max(rAnglesStart + 0.06, rAllCircles + 0.24))
  );

  // Merkez çembere yaklaşıp sahne sonunda Sahne 07 başlangıcına (camZoom = 1) pürüzsüz dönüş
  const zoomInInner = easeInOutCubic(
    clamp01((pModel - Math.max(0.10, rCenter360 - 0.06)) / 0.20)
  );
  const zoomOutInner = easeInOutCubic(
    clamp01((pModel - Math.max(0.44, rAllCircles - 0.04)) / 0.22)
  );
  const innerZoomWeight = zoomInInner * (1 - zoomOutInner);
  const camZoom = 1 + 1.18 * innerZoomWeight;

  const clipTop = lerp(0, TOP_WAIT_DIVIDER_Y + 2, innerZoomWeight);
  const clipBot = 1920;

  // İç açılar toplamı = 360° süpürme yayı (3. cümlede belirip Sahne 07 geçişinde temizce sönümlenir)
  const angleSweepT =
    pModel >= rAnglesStart
      ? easeInOutCubic(clamp01((pModel - rAnglesStart) / Math.max(0.10, 0.95 - rAnglesStart)))
      : 0;
  const infoPostFade =
    p > segModel.endProgress
      ? 1 - easeInOutCubic(clamp01((p - segModel.endProgress) / Math.max(0.02, 1.0 - segModel.endProgress)))
      : 1;

  ctx.save();
  if (innerZoomWeight > 0.01) {
    ctx.beginPath();
    ctx.rect(0, clipTop, 1080, Math.max(10, clipBot - clipTop));
    ctx.clip();
  }
  ctx.translate(cx, circleCy);
  ctx.scale(camZoom, camZoom);
  ctx.translate(-cx, -circleCy);

  // Dış Çember (Sahne 5 sonundaki soluk griden S06·B01 başında hafifçe eski rengine döner)
  const restoreOuterT = easeInOutCubic(clamp01((pModel - 0.02) / 0.28));
  const outerBaseR = Math.round(lerp(148, 203, restoreOuterT));
  const outerBaseG = Math.round(lerp(163, 213, restoreOuterT));
  const outerBaseB = Math.round(lerp(184, 225, restoreOuterT));
  const outerBaseA = lerp(0.15, 0.78, restoreOuterT);
  const outerBaseStroke = `rgba(${outerBaseR}, ${outerBaseG}, ${outerBaseB}, ${outerBaseA.toFixed(3)})`;

  ctx.save();
  ctx.strokeStyle =
    outerCircleGlow > 0.01
      ? lerpColorHex("#CBD5E1", "#FFFFFF", outerCircleGlow)
      : outerBaseStroke;
  ctx.lineWidth = lerp(3.6, 4.6, restoreOuterT) + 3.6 * outerCircleGlow;
  if (outerCircleGlow > 0.02) {
    ctx.shadowColor = "rgba(248, 250, 252, 0.92)";
    ctx.shadowBlur = 22 * outerCircleGlow;
  }
  ctx.beginPath();
  ctx.arc(cx, circleCy, outerR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  drawCircumference114TicksAndNumbers(
    ctx,
    cx,
    circleCy,
    outerR,
    114,
    lerp(0.38, 0.72, restoreOuterT) + 0.18 * nuzulGlow,
    false,
    0
  );

  const angle2938 = nineAngle + spread;
  const angle3298 = nineAngle - spread;
  ctx.save();
  if (nuzulGlow > 0.02) {
    ctx.shadowColor = "rgba(249, 115, 22, 0.72)";
    ctx.shadowBlur = 16 * nuzulGlow;
  }
  ctx.strokeStyle = `rgba(249, 115, 22, ${(0.42 + 0.44 * nuzulGlow).toFixed(2)})`;
  ctx.lineWidth = 7 + 3 * nuzulGlow;
  ctx.beginPath();
  ctx.arc(cx, circleCy, outerR, nineAngle, angle2938, false);
  ctx.stroke();

  if (nuzulGlow > 0.02) {
    ctx.shadowColor = "rgba(59, 130, 246, 0.72)";
  }
  ctx.strokeStyle = `rgba(59, 130, 246, ${(0.42 + 0.44 * nuzulGlow).toFixed(2)})`;
  ctx.beginPath();
  ctx.arc(cx, circleCy, outerR, nineAngle, angle3298, true);
  ctx.stroke();
  ctx.restore();

  // Çevre çember üzerindeki 3118 (180°), 2938 ve 3298 çentikleri ve rakamları küçültülmüş ölçekle kalıcıdır
  {
    {
      const ca180 = Math.cos(nineAngle);
      const sa180 = Math.sin(nineAngle);
      ctx.save();
      ctx.globalAlpha = 0.78;
      ctx.strokeStyle = "#F8FAFC";
      ctx.lineWidth = 3.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + ca180 * (outerR - 11), circleCy + sa180 * (outerR - 11));
      ctx.lineTo(cx + ca180 * (outerR + 18), circleCy + sa180 * (outerR + 18));
      ctx.stroke();

      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(cx + ca180 * outerR, circleCy + sa180 * outerR, 3.0, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = "right";
      ctx.font = '700 20px "IBM Plex Mono", monospace';
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      const x3118 = cx - outerR - 26;
      const y3118 = circleCy + 6;
      ctx.strokeText("3118", x3118, y3118);
      ctx.fillStyle = "#F8FAFC";
      ctx.fillText("3118", x3118, y3118);
      ctx.restore();
    }

    const drawS6RimMarker = (
      angle: number,
      label: string,
      color: string,
      labelColor: string
    ) => {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + ca * (outerR - 11), circleCy + sa * (outerR - 11));
      ctx.lineTo(cx + ca * (outerR + 18), circleCy + sa * (outerR + 18));
      ctx.stroke();

      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(cx + ca * outerR, circleCy + sa * outerR, 3.0, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 20px "IBM Plex Mono", monospace';
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      const lx = cx + ca * (outerR + 46);
      const ly = circleCy + sa * (outerR + 46);
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = labelColor;
      ctx.fillText(label, lx, ly);
      ctx.restore();
    };
    drawS6RimMarker(angle2938, "2938", SEKAR_COLORS.orange2938, SEKAR_COLORS.orange2938Light);
    drawS6RimMarker(angle3298, "3298", SEKAR_COLORS.blue3298, SEKAR_COLORS.blue3298Light);
  }

  // Yatay çap
  ctx.save();
  ctx.strokeStyle = "rgba(148, 163, 184, 0.65)";
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(cx - outerR, circleCy);
  ctx.lineTo(cx + outerR, circleCy);
  ctx.stroke();
  ctx.restore();

  drawDiameterAxisTicksAndLabels(ctx, cx, circleCy, outerR, {
    showTicks: false,
    tickHalfLen: 3.5,
    tickColor: SEKAR_COLORS.turquoise,
    tickWidth: 1.3,
    labelAlpha114: 0,
    labelAlpha6236: 0,
  });

  // İç açılar 360° derece süpürmesi (3. cümlede merkez çember çevresinde zarif açı yayı)
  if (angleSweepT > 0.01 && infoPostFade > 0.01) {
    const arcR = innerR + 18;
    ctx.save();
    ctx.globalAlpha = 0.85 * infoPostFade * Math.sin(Math.PI * Math.min(1, angleSweepT * 0.92 + 0.08));
    ctx.strokeStyle = SEKAR_COLORS.goldNeonLight;
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, circleCy, arcR, 0, -angleSweepT * Math.PI * 2, true);
    ctx.stroke();
    ctx.restore();
  }

  // İç Çember (açık gri; "Merkezdeki bu çember" sırasında parlayıp söner)
  ctx.save();
  ctx.strokeStyle =
    innerCircleGlow > 0.01
      ? lerpColorHex("#CBD5E1", "#FFFFFF", innerCircleGlow)
      : "#CBD5E1";
  ctx.lineWidth = 5.0 + 3.6 * innerCircleGlow;
  if (innerCircleGlow > 0.02) {
    ctx.shadowColor = "rgba(248, 250, 252, 0.95)";
    ctx.shadowBlur = 24 * innerCircleGlow;
  }
  ctx.beginPath();
  ctx.arc(cx, circleCy, innerR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  const axis2938X = cx - innerR;
  const axis3298X = cx + innerR;
  const drawAxisEqualTick = (tx: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tx, circleCy - 12);
    ctx.lineTo(tx, circleCy + 12);
    ctx.stroke();
  };
  drawAxisEqualTick(axis2938X, SEKAR_COLORS.orange2938Light);
  drawAxisEqualTick(axis3298X, SEKAR_COLORS.blue3298Light);

  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(cx, circleCy - 10);
  ctx.lineTo(cx, circleCy + 10);
  ctx.stroke();

  ctx.save();
  ctx.font = '700 34px "IBM Plex Mono", monospace';
  ctx.fillStyle = SEKAR_COLORS.orange2938Light;
  ctx.textAlign = "right";
  ctx.fillText("2938", axis2938X - 10, circleCy + 46);

  ctx.font = '700 20px "IBM Plex Mono", monospace';
  ctx.textAlign = "center";
  ctx.fillStyle = "#FFFFFF";
  ctx.fillText("3118", cx, circleCy - 22);

  ctx.font = '700 34px "IBM Plex Mono", monospace';
  ctx.textAlign = "left";
  ctx.fillStyle = SEKAR_COLORS.blue3298Light;
  ctx.fillText("3298", axis3298X + 10, circleCy + 46);
  ctx.restore();

  // "Merkezdeki bu çember," sırasında merkezdeki 360 hafifçe yanıp söner
  const blinkSpanStart = Math.max(0.10, rCenter360 - 0.04);
  const blinkSpanEnd = Math.min(0.68, blinkSpanStart + 0.36);
  const center360BlinkU = clamp01(
    (pModel - blinkSpanStart) / Math.max(0.10, blinkSpanEnd - blinkSpanStart)
  );
  const center360BlinkWave =
    pModel >= blinkSpanStart && pModel <= blinkSpanEnd
      ? 0.5 * (1 - Math.cos(4 * Math.PI * center360BlinkU))
      : 0;
  const center360BlinkEnv =
    pModel >= blinkSpanStart && pModel <= blinkSpanEnd
      ? Math.sin(Math.PI * center360BlinkU)
      : 0;

  const center360Y = circleCy + innerR + 22;
  ctx.save();
  ctx.translate(cx, center360Y);
  if (center360BlinkWave > 0.01) {
    const s = 1 + 0.16 * center360BlinkWave;
    ctx.scale(s, s);
    ctx.shadowColor = "rgba(254, 240, 138, 0.95)";
    ctx.shadowBlur = 22 * center360BlinkWave;
  }
  ctx.globalAlpha = 1 - 0.28 * center360BlinkEnv * (1 - center360BlinkWave);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '700 28px "IBM Plex Mono", monospace';
  ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
  ctx.lineWidth = 4.2;
  ctx.lineJoin = "round";
  ctx.strokeText("360", 0, 0);
  ctx.fillStyle =
    center360BlinkWave > 0.01
      ? lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", center360BlinkWave)
      : SEKAR_COLORS.goldNeonLight;
  ctx.fillText("360", 0, 0);
  ctx.restore();

  ctx.strokeStyle = "#F8FAFC";
  ctx.lineWidth = 4.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx + outerR, circleCy - 14);
  ctx.lineTo(cx + outerR, circleCy + 14);
  ctx.stroke();
  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.textAlign = "left";
  ctx.fillStyle = "#F8FAFC";
  ctx.font = '700 20px "IBM Plex Mono", monospace';
  ctx.fillText("0", cx + outerR + 28, circleCy - 13);
  ctx.fillText("6236", cx + outerR + 28, circleCy + 15);
  ctx.restore();

  ctx.restore(); // Kamera dönüşümü bitti

  // Çember altında 2. ve 3. cümle ile senkron özet satırları (Sahne 07 başlangıcında temizce sönümlenir)
  const eqAlpha =
    easeOutCubic(clamp01((pModel - Math.max(0.42, rAllCircles - 0.04)) / 0.12)) *
    infoPostFade;
  if (eqAlpha > 0.02) {
    ctx.save();
    ctx.textAlign = "center";
    ctx.globalAlpha = eqAlpha;
    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    ctx.fillText("İç Çember = 360  ·  Dış Çember = 360", cx, 1068);

    const degAlpha =
      easeOutCubic(clamp01((pModel - rAnglesStart) / 0.12)) * infoPostFade;
    if (degAlpha > 0.02) {
      ctx.globalAlpha = degAlpha;
      ctx.fillStyle = SEKAR_COLORS.turquoise;
      ctx.font = '700 32px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.fillText("İç Açılar Toplamı = 360°", cx, 1134);
    }
    ctx.restore();
  }

  ctx.restore();
}

// ============================================================================
// SAHNE 07: Final — Üstte Çember -> Altında 360 / 114 = (Yan Yana) -> Sekar (39->21) -> Ayet Kartları
// - Sekar ilk olarak 39 basamak gösterilip seslendirmeyle 21 basamağa geri sürüklenir
// - Ala Suresi 18 ve 19 kopyaları 0,5 sn arayla Sekar'daki parlayan 18 ve 19 üzerine taşınıp söner
// - Ayet numaraları çerçevesiz büyük punto ("18 - ...", "19 - ...", "31 - ..."), başlıklar metne yakın
// ============================================================================
function drawFinalSekar360Div114Scene(
  ctx: CanvasRenderingContext2D,
  width: number,
  cx: number,
  _cy: number,
  p: number,
  framePadX: number,
  globalTime: number,
  segmentTimings?: RenderSegmentTiming[],
  sceneDurationSec = 93.9
) {
  ctx.save();

  const hasIntroCenterSeg = Boolean(
    segmentTimings?.some((s) => s.visualPhase === "s7-intro-center")
  );
  const segIntroCenter = getPhaseTiming(segmentTimings, "s7-intro-center", 0.0, 0.0);
  const segRaysPre = getPhaseTiming(segmentTimings, "s7-intro-rays-pre", 0.0, 0.118);
  const segRaysPreMeta = segmentTimings?.find((s) => s.visualPhase === "s7-intro-rays-pre");
  const raysPreWords = segRaysPreMeta?.wordTimings?.length
    ? segRaysPreMeta.wordTimings
    : buildEstimatedWordTimings(
        segRaysPreMeta?.text ? normalizeNumbersForTts(segRaysPreMeta.text) : undefined
      );
  const hasExplicitRaysSeg = Boolean(
    segmentTimings?.some((s) => s.visualPhase === "s7-intro-rays")
  );
  const idxCevreStart = findWordIdxInTimings(raysPreWords, ["çevredeki", "cevredeki"]);
  const rCevreStart = !hasExplicitRaysSeg
    ? getWordRatioInTimings(raysPreWords, idxCevreStart, 0.42, false)
    : 1.0;
  const rGerekirEnd = !hasExplicitRaysSeg
    ? findWordSequenceRatioInTimings(
        raysPreWords,
        ["gerekir", "edilmesi"],
        0.84,
        Math.max(0, idxCevreStart + 1),
        true
      )
    : 1.0;
  const raysSpanEndRatio =
    !hasExplicitRaysSeg && rGerekirEnd > rCevreStart + 0.12 && rGerekirEnd < 0.94
      ? clamp01(rGerekirEnd + 0.015)
      : 1.0;
  const rEnBastaStart = !hasExplicitRaysSeg
    ? findWordSequenceRatioInTimings(
        raysPreWords,
        [["en", "başta"], ["en", "basta"], "yapmıştık", "yapmistik"],
        Math.max(0.84, raysSpanEndRatio),
        Math.max(0, idxCevreStart + 1),
        false
      )
    : 1.0;
  const segRays = hasExplicitRaysSeg
    ? getPhaseTiming(segmentTimings, "s7-intro-rays", 0.055, 0.110)
    : {
        startProgress:
          segRaysPre.startProgress +
          (segRaysPre.endProgress - segRaysPre.startProgress) * clamp01(rCevreStart),
        endProgress:
          segRaysPre.startProgress +
          (segRaysPre.endProgress - segRaysPre.startProgress) * raysSpanEndRatio,
      };
  const segIntro114 = getPhaseTiming(segmentTimings, "s7-intro-114", 0.118, 0.210);
  const segSetup = getPhaseTiming(segmentTimings, "s7-ratio-setup", 0.210, 0.285);
  const segSeal = getPhaseTiming(segmentTimings, "s7-seal-31-26", 0.285, 0.410);
  const segDigits = getPhaseTiming(segmentTimings, "s7-sekar-digits", 0.410, 0.520);
  const segDigitsEkMeta = segmentTimings?.find(
    (s) => s.visualPhase === "s7-sekar-digits-ek-1"
  );
  const hasActiveDigitsEkSeg = Boolean(
    segDigitsEkMeta && segDigitsEkMeta.endProgress > segDigitsEkMeta.startProgress + 0.002
  );
  const segDigitsEk = getPhaseTiming(
    segmentTimings,
    "s7-sekar-digits-ek-1",
    segDigits.endProgress,
    segDigits.endProgress + 0.04
  );
  const hasSeal2938Seg = Boolean(
    segmentTimings?.some((s) => s.visualPhase === "s7-seal-2938-3298")
  );
  const segSeal2938 = getPhaseTiming(segmentTimings, "s7-seal-2938-3298", 0.520, 0.720);
  const segAla = getPhaseTiming(segmentTimings, "s7-ala-18-19", 0.720, 0.985);
  const hasFatirSeg = Boolean(
    segmentTimings?.some((s) => s.visualPhase === "s7-fatir-31")
  );
  const segFatir = getPhaseTiming(segmentTimings, "s7-fatir-31", 0.995, 1.0);

  const findS7Meta = (phases: string[]) =>
    segmentTimings?.find((s) => s.visualPhase && phases.includes(s.visualPhase));
  const segBakaraIntroMeta = findS7Meta(["s7-bakara-26-intro", "s7-fatir-31-ek-1"]);
  const segBakaraVerseMeta = findS7Meta(["s7-bakara-26-verse", "s7-fatir-31-ek-2"]);
  const segBakaraFevkahaMeta = findS7Meta(["s7-bakara-fevkaha", "s7-fatir-31-ek-3"]);
  const segPlaceValueMeta = findS7Meta(["s7-sekar-place-value", "s7-fatir-31-ek-4"]);
  const segBeliefBakaraMeta = findS7Meta(["s7-belief-bakara-26", "s7-fatir-31-ek-5"]);
  const segBeliefMudFatirMeta = findS7Meta(["s7-belief-muddessir-fatir"]);
  const segGuidanceMeta = findS7Meta(["s7-guidance-misguidance", "s7-fatir-31-ek-6"]);
  const segDisbelieversMeta = findS7Meta(["s7-disbelievers-outro", "s7-fatir-31-ek-7"]);
  const hasClosingSegments = Boolean(
    segBakaraIntroMeta ||
      segBakaraVerseMeta ||
      segBakaraFevkahaMeta ||
      segPlaceValueMeta ||
      segBeliefBakaraMeta ||
      segBeliefMudFatirMeta ||
      segGuidanceMeta ||
      segDisbelieversMeta
  );
  const closingStartP =
    segBakaraIntroMeta?.startProgress ??
    segBakaraVerseMeta?.startProgress ??
    segBakaraFevkahaMeta?.startProgress ??
    segPlaceValueMeta?.startProgress ??
    segBeliefBakaraMeta?.startProgress ??
    segGuidanceMeta?.startProgress ??
    segDisbelieversMeta?.startProgress ??
    (hasFatirSeg ? segFatir.endProgress : 1.0);

  const segIntro114Meta = segmentTimings?.find((s) => s.visualPhase === "s7-intro-114");
  const segSealMeta = segmentTimings?.find((s) => s.visualPhase === "s7-seal-31-26");
  const segDigitsMeta = segmentTimings?.find((s) => s.visualPhase === "s7-sekar-digits");
  const segSeal2938Meta = segmentTimings?.find((s) => s.visualPhase === "s7-seal-2938-3298");
  const segAlaMeta = segmentTimings?.find((s) => s.visualPhase === "s7-ala-18-19");
  const segFatirMeta = segmentTimings?.find((s) => s.visualPhase === "s7-fatir-31");

  const pIntroCenter = phaseProgress(p, segIntroCenter);
  const pRaysPre = hasExplicitRaysSeg
    ? phaseProgress(p, segRaysPre)
    : clamp01(
        (p - segRaysPre.startProgress) /
          Math.max(0.005, segRays.startProgress - segRaysPre.startProgress)
      );
  const pRays = phaseProgress(p, segRays);
  const pIntro114 = phaseProgress(p, segIntro114);
  const pSetup = phaseProgress(p, segSetup);
  const pSeal = phaseProgress(p, segSeal);
  const pDigits = phaseProgress(p, segDigits);
  const pSeal2938 = phaseProgress(p, segSeal2938);
  const pAla = phaseProgress(p, segAla);
  const pFatir = phaseProgress(p, segFatir);
  const effectiveSceneDur = sceneDurationSec > 0 ? sceneDurationSec : 129;

  // s7-intro-rays-pre ("Merkezdeki çember 360 birim ile ifade ediliyorsa... çevredeki çemberin de... Biz bunu en başta yapmıştık.") kelime senkronu
  const rPreMerkez = findWordRatioInTimings(
    raysPreWords,
    ["merkezdeki", "merkez"],
    0.04
  );
  const rPre360End = findWordSequenceRatioInTimings(
    raysPreWords,
    ["360", ["üç", "yüz", "altmış"], ["uc", "yuz", "altmis"], "altmış", "altmis", "birim"],
    hasExplicitRaysSeg ? 0.55 : Math.max(0.18, rCevreStart - 0.12),
    0,
    true
  );
  const prePulseStart = clamp01(
    hasExplicitRaysSeg ? rPreMerkez : rPreMerkez / Math.max(0.20, rCevreStart)
  );
  const prePulseEnd = clamp01(
    Math.max(
      prePulseStart + 0.25,
      hasExplicitRaysSeg
        ? Math.min(0.86, rPre360End)
        : Math.min(0.92, rPre360End / Math.max(0.20, rCevreStart))
    )
  );
  const enBastaStartP =
    !hasExplicitRaysSeg && raysSpanEndRatio < 0.99
      ? segRaysPre.startProgress +
        (segRaysPre.endProgress - segRaysPre.startProgress) *
          clamp01(Math.max(raysSpanEndRatio - 0.01, rEnBastaStart - 0.02))
      : segRays.endProgress;
  const enBastaEndP = segRaysPre.endProgress;

  // Ala 18 & 19: "... Bunlar, önceki sayfalarda da vardır. İbrahim ve Musa'nın sayfalarında. ... Sekarın bittiği basamak onsekiz ve tekrarlamaya başladığı basamak ondokuz."
  const alaWords = segAlaMeta?.wordTimings?.length
    ? segAlaMeta.wordTimings
    : buildEstimatedWordTimings(
        segAlaMeta?.text ? normalizeNumbersForTts(segAlaMeta.text) : undefined
      );
  const idxAlaBunlar = findWordIdxInTimings(alaWords, ["bunlar"]);
  const rAlaBunlar = getWordRatioInTimings(alaWords, idxAlaBunlar, 0.42, false);
  const idxAlaIbrahim = findWordIdxInTimings(
    alaWords,
    ["ibrahim"],
    idxAlaBunlar >= 0 ? idxAlaBunlar + 1 : 0
  );
  const rAlaIbrahim = getWordRatioInTimings(
    alaWords,
    idxAlaIbrahim,
    Math.min(0.72, rAlaBunlar + 0.16),
    false
  );
  const idxAlaSayfa = findWordIdxInTimings(
    alaWords,
    ["sayfalarında", "sayfalarinda"],
    idxAlaIbrahim >= 0 ? idxAlaIbrahim : Math.max(0, idxAlaBunlar)
  );
  const rAlaSayfaEnd = getWordRatioInTimings(
    alaWords,
    idxAlaSayfa,
    Math.min(0.76, rAlaIbrahim + 0.12),
    true
  );
  const afterAlaVerseIdx =
    idxAlaSayfa >= 0
      ? idxAlaSayfa + 1
      : Math.max(0, (alaWords?.length ?? 12) - 12);
  const seqSekarBittigi = findWordSequenceIdxInTimings(
    alaWords,
    [
      ["sekarın", "bittiği"],
      ["sekar'ın", "bittiği"],
      ["sekarin", "bittigi"],
      ["bittiği", "basamak"],
      ["bittigi", "basamak"],
      ["son", "basamağı"],
      ["son", "basamagi"],
      ["sekarın", "son"],
      "basamağı",
      "basamagi",
      "bittiği",
      "bittigi",
    ],
    afterAlaVerseIdx
  );
  const search18StartIdx =
    seqSekarBittigi.endIdx >= 0 ? seqSekarBittigi.endIdx + 1 : afterAlaVerseIdx;
  const seqAla18 = findWordSequenceIdxInTimings(
    alaWords,
    ["18", "onsekiz", ["on", "sekiz"], "sekiz"],
    search18StartIdx
  );
  const rAla18Word = getWordRatioInTimings(alaWords, seqAla18.startIdx, 0.89, false);
  const after18Idx =
    seqAla18.endIdx >= 0 ? seqAla18.endIdx + 1 : search18StartIdx;
  const seqTekrarBasamak = findWordSequenceIdxInTimings(
    alaWords,
    [
      ["tekrarlamaya", "başladığı"],
      ["tekrarlamaya", "basladigi"],
      ["başladığı", "basamak"],
      ["basladigi", "basamak"],
      "tekrarlamaya",
      "başladığı",
      "basladigi",
    ],
    after18Idx
  );
  const search19StartIdx =
    seqTekrarBasamak.endIdx >= 0 ? seqTekrarBasamak.endIdx + 1 : after18Idx;
  const seqAla19 = findWordSequenceIdxInTimings(
    alaWords,
    ["19", "ondokuz", ["on", "dokuz"], "dokuz"],
    search19StartIdx
  );
  const rAla19Word = getWordRatioInTimings(
    alaWords,
    seqAla19.startIdx,
    Math.min(0.985, rAla18Word + 0.08),
    false
  );
  const alaFocusAnchorRatio =
    seqSekarBittigi.startIdx >= 0
      ? getWordRatioInTimings(
          alaWords,
          seqSekarBittigi.startIdx,
          Math.max(0.76, rAla18Word - 0.08),
          false
        )
      : findWordSequenceRatioInTimings(
          alaWords,
          ["âlâ", "ala"],
          Math.max(0.76, rAla18Word - 0.06),
          afterAlaVerseIdx,
          false
        );

  const alaSpan = Math.max(0.01, segAla.endProgress - segAla.startProgress);
  const alaEndCapP = hasFatirSeg ? segFatir.startProgress : 0.996;
  const ala18Start = segAla.startProgress + alaSpan * rAla18Word;
  const stagger05P = 0.5 / effectiveSceneDur;
  const ala19Start = Math.max(
    ala18Start + stagger05P * 0.7,
    segAla.startProgress + alaSpan * rAla19Word
  );
  const flyDurP = 1.05 / effectiveSceneDur;
  const fly18DurP = Math.min(
    flyDurP,
    Math.max(0.55 / effectiveSceneDur, (ala19Start - ala18Start) * 0.92)
  );
  const fly19DurP = Math.min(
    flyDurP,
    Math.max(0.55 / effectiveSceneDur, (alaEndCapP - ala19Start) * 0.92)
  );
  const pulseDurP = 1.35 / effectiveSceneDur;
  const pulse19DurP = Math.min(
    pulseDurP,
    Math.max(0.65 / effectiveSceneDur, (alaEndCapP - ala19Start) * 0.96)
  );

  const fly18Raw =
    p >= ala18Start ? clamp01((p - ala18Start) / fly18DurP) : 0;
  const fly19Raw =
    p >= ala19Start ? clamp01((p - ala19Start) / fly19DurP) : 0;

  const ala18PulseT =
    p >= ala18Start && p <= ala18Start + pulseDurP
      ? Math.sin(Math.PI * clamp01((p - ala18Start) / pulseDurP))
      : 0;
  const ala19PulseT =
    p >= ala19Start && p <= ala19Start + pulse19DurP
      ? Math.sin(Math.PI * clamp01((p - ala19Start) / pulse19DurP))
      : 0;

  // Fatır 31 kelime senkronu (geriye dönük uyumluluk — yalnızca aynı sahnede s7-fatir-31 varsa çalışır)
  const fatirWords = segFatirMeta?.wordTimings?.length
    ? segFatirMeta.wordTimings
    : buildEstimatedWordTimings(
        segFatirMeta?.text ? normalizeNumbersForTts(segFatirMeta.text) : undefined
      );
  const idxFatirIntroAyet = findWordIdxInTimings(fatirWords, ["ayet"]);
  const idxFatirQuoteStart = findWordIdxInTimings(
    fatirWords,
    ["öncekileri", "oncekileri", "kendinden"],
    idxFatirIntroAyet >= 0 ? idxFatirIntroAyet + 1 : 9
  );
  const rFatirQuoteStart = getWordRatioInTimings(fatirWords, idxFatirQuoteStart, 0.34, false);
  const idxFatirQuoteEnd = findWordIdxInTimings(
    fatirWords,
    ["görendir", "gorendir"],
    Math.max(0, idxFatirQuoteStart)
  );
  const rFatirQuoteEnd = getWordRatioInTimings(fatirWords, idxFatirQuoteEnd, 0.83, true);
  const rFatirTitleWord = findWordRatioInTimings(
    fatirWords,
    ["fatır", "fatir"],
    0.87,
    Math.max(0, idxFatirQuoteEnd)
  );

  const fatirSpan = Math.max(0.01, segFatir.endProgress - segFatir.startProgress);
  const postFatirSpan = Math.max(0.005, 1.0 - segFatir.endProgress);
  const fatirPulseStart = segFatir.startProgress + fatirSpan * rFatirTitleWord;
  const fatirPulseEnd = Math.min(
    1.0,
    segFatir.endProgress + Math.min(0.45 / effectiveSceneDur, postFatirSpan * 0.35)
  );
  const fatirPulseT =
    hasFatirSeg && p >= fatirPulseStart && p <= fatirPulseEnd && fatirPulseEnd > fatirPulseStart
      ? Math.sin(
          Math.PI * clamp01((p - fatirPulseStart) / (fatirPulseEnd - fatirPulseStart))
        )
      : 0;

  const intro114Span = Math.max(0.01, segSetup.startProgress - segIntro114.startProgress);
  const stackedIntroFrac = clamp01(Math.min(0.42, (2.0 / effectiveSceneDur) / intro114Span));
  const postStackedIntro = clamp01((pIntro114 - stackedIntroFrac) / Math.max(0.15, 1 - stackedIntroFrac));
  const stackedIntroNorm = clamp01(pIntro114 / Math.max(0.01, stackedIntroFrac));
  const inStackedIntro = p >= segIntro114.startProgress && pIntro114 < stackedIntroFrac;
  const stackedIntroAlpha = inStackedIntro
    ? easeOutCubic(clamp01(stackedIntroNorm / 0.14)) *
      (1 - easeInOutCubic(clamp01((stackedIntroNorm - 0.84) / 0.16)))
    : 0;
  const stackedIntroGlow = inStackedIntro
    ? Math.sin(Math.PI * clamp01((stackedIntroNorm - 0.14) / 0.36))
    : 0;
  const stackedArrowSlide = inStackedIntro
    ? clamp01((stackedIntroNorm - 0.42) / 0.42)
    : 0;
  const stackedImpactWhiteGlow = inStackedIntro
    ? Math.sin(Math.PI * clamp01((stackedIntroNorm - 0.72) / 0.24))
    : 0;

  // Odaklanma ve geri çekilme zamanlamaları (S07·B02 merkez 114 sure 2sn grafik sonrası, Ala 18-19)
  const introZoomIn =
    p >= segIntro114.startProgress
      ? easeInOutCubic(clamp01((pIntro114 - stackedIntroFrac) / 0.24))
      : 0;
  const introZoomOut =
    p >= segSetup.startProgress ? easeInOutCubic(clamp01(pSetup / 0.34)) : 0;
  const intro114FocusW = introZoomIn * (1 - introZoomOut);

  const alaFocusStartP =
    segAla.startProgress + alaSpan * Math.max(0.55, alaFocusAnchorRatio - 0.04);
  const alaFocusInEndP = Math.max(
    alaFocusStartP + 0.006,
    ala18Start + 0.15 / effectiveSceneDur
  );
  const alaFocusHoldEndP = Math.min(
    alaEndCapP - 0.35 / effectiveSceneDur,
    ala19Start + pulse19DurP * 0.90
  );
  const alaFocusOutEndP = Math.min(
    alaEndCapP,
    Math.max(alaFocusHoldEndP + 0.20 / effectiveSceneDur, alaFocusHoldEndP + 0.70 / effectiveSceneDur)
  );
  const alaFocusIn =
    p >= alaFocusStartP
      ? easeInOutCubic(
          clamp01((p - alaFocusStartP) / Math.max(0.005, alaFocusInEndP - alaFocusStartP))
        )
      : 0;
  const alaFocusOut =
    p >= alaFocusHoldEndP
      ? easeInOutCubic(
          clamp01((p - alaFocusHoldEndP) / Math.max(0.005, alaFocusOutEndP - alaFocusHoldEndP))
        )
      : 0;
  const alaFocusW = p < alaEndCapP ? alaFocusIn * (1 - alaFocusOut) : 0;

  const fatirFocusStartP = Math.max(
    segFatir.startProgress + fatirSpan * 0.65,
    fatirPulseStart - 0.45 / effectiveSceneDur
  );
  const fatirFocusInEndP = fatirPulseStart + 0.15 / effectiveSceneDur;
  const fatirFocusLimitP = hasClosingSegments
    ? Math.max(fatirFocusStartP + 0.01, closingStartP - 0.12 / effectiveSceneDur)
    : 0.985;
  const fatirFocusHoldEndP = Math.min(
    fatirFocusLimitP - 0.35 / effectiveSceneDur,
    fatirPulseEnd - 0.10 / effectiveSceneDur
  );
  const fatirFocusOutEndP = Math.min(
    fatirFocusLimitP,
    Math.max(
      fatirFocusHoldEndP + 0.25 / effectiveSceneDur,
      fatirFocusHoldEndP + 0.75 / effectiveSceneDur
    )
  );
  const fatirFocusIn =
    hasFatirSeg && p >= fatirFocusStartP
      ? easeInOutCubic(
          clamp01((p - fatirFocusStartP) / Math.max(0.005, fatirFocusInEndP - fatirFocusStartP))
        )
      : 0;
  const fatirFocusOut =
    hasFatirSeg && p >= fatirFocusHoldEndP
      ? easeInOutCubic(
          clamp01(
            (p - fatirFocusHoldEndP) / Math.max(0.005, fatirFocusOutEndP - fatirFocusHoldEndP)
          )
        )
      : 0;
  const fatirFocusW =
    !hasFatirSeg || (hasClosingSegments && p >= closingStartP)
      ? 0
      : fatirFocusIn * (1 - fatirFocusOut);

  const closingLastSeg =
    segDisbelieversMeta ??
    segGuidanceMeta ??
    segBeliefMudFatirMeta ??
    segBeliefBakaraMeta ??
    segPlaceValueMeta ??
    segBakaraFevkahaMeta ??
    segBakaraVerseMeta ??
    segBakaraIntroMeta;
  const outroStartP = hasClosingSegments && closingLastSeg
    ? Math.min(
        0.992,
        closingLastSeg.endProgress + Math.min(0.45 / effectiveSceneDur, (1.0 - closingLastSeg.endProgress) * 0.22)
      )
    : hasFatirSeg
      ? Math.min(
          0.982,
          Math.max(
            segFatir.endProgress + Math.min(0.35 / effectiveSceneDur, postFatirSpan * 0.20),
            fatirFocusOutEndP - 0.18 / effectiveSceneDur
          )
        )
      : 1.05;

  const speakPulse = (val: number, start: number, end: number) =>
    val >= start && val <= end
      ? Math.sin(Math.PI * clamp01((val - start) / Math.max(0.001, end - start)))
      : 0;

  // Kapanış bölümleri için Sekar şeridindeki 31 & 26 basamak değeri vurgusu (s7-sekar-place-value)
  let pv31Pulse = 0;
  let pv26Pulse = 0;
  if (segPlaceValueMeta) {
    const pvEndP =
      segBeliefBakaraMeta?.startProgress ??
      segGuidanceMeta?.startProgress ??
      segDisbelieversMeta?.startProgress ??
      1.0;
    if (p >= segPlaceValueMeta.startProgress && p < pvEndP) {
      const pvWords = segPlaceValueMeta.wordTimings?.length
        ? segPlaceValueMeta.wordTimings
        : buildEstimatedWordTimings(segPlaceValueMeta.text);
      const pvSpan = Math.max(0.01, segPlaceValueMeta.endProgress - segPlaceValueMeta.startProgress);
      const pPvLocal = clamp01((p - segPlaceValueMeta.startProgress) / pvSpan);
      const rPv31 = findWordSequenceRatioInTimings(pvWords, [["otuz", "bir"], "otuzbirin", "otuzbir", "31"], 0.18, 2);
      const rPv26 = findWordSequenceRatioInTimings(pvWords, [["yirmi", "altı"], ["yirmi", "alti"], "yirmialtı", "yirmialti", "26"], 0.34, 5);
      const rPvIlkSon = findWordSequenceRatioInTimings(pvWords, [["ilk", "ve", "son"], "basamaklarını", "basamaklarini"], 0.78, 10);
      const p31Peak = p <= segPlaceValueMeta.endProgress
        ? Math.max(
            speakPulse(pPvLocal, Math.max(0.05, rPv31 - 0.04), Math.min(0.95, rPv31 + 0.22)),
            speakPulse(pPvLocal, Math.max(0.50, rPvIlkSon - 0.04), 0.98) * 0.8
          )
        : 0;
      const p26Peak = p <= segPlaceValueMeta.endProgress
        ? Math.max(
            speakPulse(pPvLocal, Math.max(0.12, rPv26 - 0.04), Math.min(0.95, rPv26 + 0.22)),
            speakPulse(pPvLocal, Math.max(0.50, rPvIlkSon - 0.04), 0.98) * 0.8
          )
        : 0;
      pv31Pulse = Math.max(0.28, p31Peak);
      pv26Pulse = Math.max(0.28, p26Peak);
    }
  }

  // Yeni sıralama:
  // 1) s7-seal-31-26: Çember büyütülmüş ölçekte kalır; 360 / 114 = ve Sekar 21 kutu açılır ("Yani SEKAR. Diğer adıyla on dokuz." ile SEKAR & 19 sırayla gelir)
  // 2) s7-sekar-digits: "otuzbir, elliyedi, ... ve yirmi altı." okunurken 9 çift sırayla büyüyüp parlayarak dolar -> yavaşça 39 basamağa ilerler -> aynı hızla 21'e geri sürüklenip silinir
  const digitsWords = segDigitsMeta?.wordTimings?.length
    ? segDigitsMeta.wordTimings
    : buildEstimatedWordTimings(
        segDigitsMeta?.text ||
          "otuzbir, elliyedi, seksendokuz, kırkyedi, otuzaltı, seksendört, yirmibir, sıfırbeş ve yirmi altı."
      );
  const digitPairPatterns: (string | string[])[][] = [
    ["otuzbir", ["otuz", "bir"], "31"],
    ["elliyedi", ["elli", "yedi"], "57"],
    ["seksendokuz", ["seksen", "dokuz"], "89"],
    ["kırkyedi", ["kırk", "yedi"], "kirkyedi", "47"],
    ["otuzaltı", ["otuz", "altı"], "otuzalti", "36"],
    ["seksendört", ["seksen", "dört"], "seksendort", "84"],
    ["yirmibir", ["yirmi", "bir"], "21"],
    ["sıfırbeş", ["sıfır", "beş"], "sifirbes", "05"],
    ["yirmialtı", ["yirmi", "altı"], "yirmialti", "26"],
  ];
  const digitPairWindows: { startR: number; endR: number }[] = [];
  let searchPairWordIdx = 0;
  for (let pi = 0; pi < digitPairPatterns.length; pi++) {
    const match = findWordSequenceIdxInTimings(
      digitsWords,
      digitPairPatterns[pi],
      searchPairWordIdx
    );
    const fbStart = (pi / 9) * 0.86;
    const fbEnd = Math.min(0.96, fbStart + 0.095);
    const rawS =
      match.startIdx >= 0
        ? getWordRatioInTimings(digitsWords, match.startIdx, fbStart, false)
        : fbStart;
    const rawE =
      match.endIdx >= 0
        ? getWordRatioInTimings(digitsWords, match.endIdx, fbEnd, true)
        : Math.max(rawS + 0.08, fbEnd);
    const prevS = pi > 0 ? digitPairWindows[pi - 1].startR + 0.03 : 0;
    const sR = clamp01(Math.max(prevS, rawS));
    const eR = clamp01(Math.max(sR + 0.075, rawE));
    digitPairWindows.push({ startR: sR, endR: eR });
    if (match.endIdx >= 0) searchPairWordIdx = match.endIdx + 1;
  }
  const rDigitsStart = digitPairWindows[0]?.startR ?? 0.0;
  const rDigitsEndRaw = digitPairWindows[8]?.endR ?? 0.92;
  const fillEndR = clamp01(Math.max(0.62, Math.min(0.94, rDigitsEndRaw)));
  const afterDigitsStart = hasSeal2938Seg ? segSeal2938.startProgress : segAla.startProgress;
  const afterDigitsSpan = hasSeal2938Seg
    ? Math.max(0.01, segSeal2938.endProgress - segSeal2938.startProgress)
    : alaSpan;
  const ekSlotEndP = hasSeal2938Seg ? segSeal2938.startProgress : segAla.startProgress;
  const ekSpeechSpan = Math.max(0.006, segDigitsEk.endProgress - segDigitsEk.startProgress);
  const ekTotalSlotSpan = Math.max(0.01, ekSlotEndP - segDigitsEk.startProgress);
  const ekGuardP = Math.min(0.10 / effectiveSceneDur, ekTotalSlotSpan * 0.05);

  const expandStartP = hasActiveDigitsEkSeg
    ? segDigitsEk.startProgress + Math.min(0.004, ekSpeechSpan * 0.04)
    : afterDigitsStart + afterDigitsSpan * 0.02;
  const expandEndP = hasActiveDigitsEkSeg
    ? Math.min(
        ekSlotEndP - ekGuardP - 0.012,
        segDigitsEk.startProgress + Math.max(ekSpeechSpan * 0.72, ekTotalSlotSpan * 0.38)
      )
    : afterDigitsStart + afterDigitsSpan * 0.40;
  const retractStartP = hasActiveDigitsEkSeg
    ? Math.max(
        expandEndP + Math.min(0.20 / effectiveSceneDur, ekTotalSlotSpan * 0.12),
        Math.min(segDigitsEk.endProgress, segDigitsEk.startProgress + ekTotalSlotSpan * 0.62)
      )
    : afterDigitsStart + afterDigitsSpan * 0.56;
  const retractEndP = hasActiveDigitsEkSeg
    ? Math.max(retractStartP + 0.006, ekSlotEndP - ekGuardP)
    : afterDigitsStart + afterDigitsSpan * 0.88;

  // s7-seal-2938-3298 kelime senkronu ("Yani Kur'an sadece altıbinikiyüzotuzaltı ayet ... 2938 ... 3298 ... mühürlenmiş...")
  const seal2938Words = segSeal2938Meta?.wordTimings?.length
    ? segSeal2938Meta.wordTimings
    : buildEstimatedWordTimings(
        segSeal2938Meta?.text ? normalizeNumbersForTts(segSeal2938Meta.text) : undefined
      );
  const rS7_6236 = findWordSequenceRatioInTimings(
    seal2938Words,
    ["altıbinikiyüzotuzaltı", ["altı", "bin", "iki"], "6236"],
    0.08,
    2
  );
  const rS7_2938 = findWordSequenceRatioInTimings(
    seal2938Words,
    ["ikibindokuzyüzotuzsekiz", "dokuzyüzotuzsekiz", ["iki", "bin", "dokuz"], "2938"],
    0.24,
    6
  );
  const rS7_3298 = findWordSequenceRatioInTimings(
    seal2938Words,
    ["üçbinikiyüzdoksansekiz", "ikiyüzdoksansekiz", ["üç", "bin", "iki"], "3298"],
    0.38,
    10
  );

  const moveSekarDownT =
    p < segSeal.startProgress
      ? 0
      : p >= segDigits.startProgress
        ? 1
        : easeInOutCubic(clamp01(pSeal / 0.18));
  const fill18DigitsT =
    p < segDigits.startProgress
      ? 0
      : p >= segDigits.endProgress
        ? 1
        : clamp01((pDigits - rDigitsStart) / Math.max(0.28, fillEndR - rDigitsStart));
  const expand39T =
    p <= expandStartP
      ? 0
      : p >= expandEndP
        ? 1
        : easeInOutCubic(clamp01((p - expandStartP) / Math.max(0.005, expandEndP - expandStartP)));
  const retractRaw =
    p <= retractStartP
      ? 0
      : p >= retractEndP
        ? 1
        : clamp01((p - retractStartP) / Math.max(0.01, retractEndP - retractStartP));
  const retract21T = easeInOutCubic(retractRaw);

  // S07·B03 sırasında uzaklaşıldığında çember sahneyi daha fazla dolduracak şekilde biraz daha büyük ölçekli olur
  const circleEnlargeT =
    p < segSetup.startProgress
      ? 0
      : p >= segSeal.startProgress
        ? 1
        : easeInOutCubic(clamp01(pSetup / 0.48));
  const circleCy = lerp(618, 616, circleEnlargeT);
  const outerR = lerp(374, 378, circleEnlargeT);
  const innerR = Math.round(outerR * 0.175);

  // "31" ve "26" rozetleri s7-seal-31-26'da AYNI ANDA kopya göndererek 21 basamaklı şeritte yerlerine taşınır;
  // ekranın tepesindeki 31...26 ve ortasındaki "Allah bu örnekle ne demek istedi?" ayeti sahne boyunca sabit kalır
  const flyMoveT =
    p < segSeal.startProgress
      ? 0
      : p >= segDigits.startProgress
        ? 1
        : easeInOutCubic(clamp01((pSeal - 0.10) / 0.34));
  const flyArriveFade =
    p < segSeal.startProgress
      ? 1
      : p >= segDigits.startProgress
        ? 0
        : 1 - easeInOutCubic(clamp01((pSeal - 0.42) / 0.14));

  drawWaitingTop3126(ctx, cx, 0.96, 0.96, width);

  // --- SAHNE 07 KAMERA DÖNÜŞÜMÜ (S07·B02 Merkez Odak, Ala 18-19 Odak, Fatır 31 Odak) ---
  // Ala 18-19 ve Fatır 31 uçuşları ayet önündeki numaralardan ("18 -", "19 -", "31 -") başladığı için
  // kamera hem ayet önü numaraları hem de Sekar şeridindeki hedef basamakları kadraj içinde tutar;
  // video sonunda fatirFocusW = 0 olarak tam normal kamera pozisyonuna döner.
  const totalCamActive = clamp01(intro114FocusW + alaFocusW + fatirFocusW);
  const camZoom =
    1 + 1.10 * intro114FocusW + 0.18 * alaFocusW + 0.42 * fatirFocusW;
  const worldFocusX =
    cx + (520 - cx) * alaFocusW + (96 - cx) * fatirFocusW;
  const worldFocusY =
    circleCy + (1230 - circleCy) * alaFocusW + (1280 - circleCy) * fatirFocusW;
  const screenFocusX =
    cx + (540 - cx) * alaFocusW + (240 - cx) * fatirFocusW;
  const screenFocusY =
    circleCy + (1140 - circleCy) * alaFocusW + (1120 - circleCy) * fatirFocusW;
  const s7ClipTop = lerp(0, TOP_WAIT_DIVIDER_Y + 2, totalCamActive);

  ctx.save();
  if (totalCamActive > 0.005) {
    ctx.beginPath();
    ctx.rect(0, s7ClipTop, width, Math.max(10, 1920 - s7ClipTop));
    ctx.clip();
    ctx.translate(screenFocusX, screenFocusY);
    ctx.scale(camZoom, camZoom);
    ctx.translate(-worldFocusX, -worldFocusY);
  }

  // "çevredeki çemberin de 360 birim ile ifade edilmesi gerekir." başladığı anda
  // merkezden dış çembere 360 ışın süpürmesi gerçekleşir;
  // s7-intro-114 başında çentik/rakam animasyonları başlamadan ışınlar merkezden çevreye doğru silinir
  const raySweepT =
    p < segRays.startProgress
      ? 0
      : p >= segRays.endProgress
        ? 1
        : easeInOutCubic(pRays);
  const rayEraseT =
    p < segIntro114.startProgress
      ? 0
      : p >= segSetup.startProgress
        ? 1
        : easeInOutCubic(clamp01(pIntro114 / Math.max(0.08, stackedIntroFrac * 0.55)));
  const totalRays = 120;
  const sweptRays = Math.round(raySweepT * totalRays);
  const sweptDeg = Math.round(raySweepT * 360);
  const sweepEndAngle = -raySweepT * Math.PI * 2;

  const inSeal2938 =
    hasSeal2938Seg && p >= segSeal2938.startProgress && p <= segSeal2938.endProgress;
  const s7Seal6236Pulse = inSeal2938
    ? speakPulse(pSeal2938, Math.max(0.02, rS7_6236 - 0.02), Math.min(0.32, rS7_6236 + 0.12))
    : 0;
  const s7Seal2938Pulse = inSeal2938
    ? speakPulse(pSeal2938, Math.max(0.14, rS7_2938 - 0.03), Math.min(0.46, rS7_2938 + 0.12))
    : 0;
  const s7Seal3298Pulse = inSeal2938
    ? speakPulse(pSeal2938, Math.max(0.28, rS7_3298 - 0.03), Math.min(0.60, rS7_3298 + 0.12))
    : 0;

  const innerCircleGlow = Math.max(
    hasIntroCenterSeg && p < segRaysPre.startProgress
      ? speakPulse(pIntroCenter, 0.42, 0.88)
      : 0,
    p >= segRaysPre.startProgress && p < segRays.startProgress
      ? speakPulse(pRaysPre, prePulseStart, prePulseEnd)
      : 0
  );
  const enBastaRecallPulse =
    !hasExplicitRaysSeg &&
    raysSpanEndRatio < 0.99 &&
    p >= enBastaStartP &&
    p <= enBastaEndP &&
    enBastaEndP > enBastaStartP
      ? speakPulse(p, enBastaStartP, enBastaEndP)
      : 0;
  const outerCircleGlow = Math.max(
    p >= segRays.startProgress && p < segRays.endProgress
      ? speakPulse(pRays, 0.04, 0.68)
      : 0,
    enBastaRecallPulse * 0.92,
    stackedImpactWhiteGlow * 0.72,
    s7Seal6236Pulse * 0.85
  );

  const raysInfoFade =
    p < segRays.startProgress
      ? 0
      : p < segIntro114.startProgress
        ? 1
        : p < segSetup.startProgress
          ? 1 - easeOutCubic(clamp01(pIntro114 / 0.22))
          : 0;

  // Çember üzerindeki çentikler, 2938, 3118, 3298 ve 0 değerleri sahne boyunca kalıcıdır
  const ticksFade = 1;
  const axisMarkersFade = 1;

  // İç çemberden dış çembere uzanan 120 ışın (s7-intro-114 başında merkezden dış çevreye doğru silinerek kaybolur)
  if (sweptRays > 0 && rayEraseT < 0.995) {
    const rayStartR = lerp(innerR, outerR, rayEraseT);
    const rayFadeAlpha = 1 - easeInOutCubic(clamp01((rayEraseT - 0.70) / 0.30));
    if (rayFadeAlpha > 0.01 && rayStartR < outerR - 0.5) {
      ctx.save();
      ctx.globalAlpha = rayFadeAlpha;
      ctx.translate(cx, circleCy);
      ctx.strokeStyle = "rgba(253, 230, 138, 0.34)";
      ctx.lineWidth = 1.25;
      for (let i = 0; i < sweptRays; i++) {
        const a = -(i / totalRays) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * rayStartR, Math.sin(a) * rayStartR);
        ctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // Dış Çember (360 — açık gri; ışın süpürmesi sırasında hafifçe parlar)
  ctx.save();
  ctx.strokeStyle =
    outerCircleGlow > 0.01
      ? lerpColorHex("#CBD5E1", "#FFFFFF", outerCircleGlow)
      : p < segRays.startProgress
        ? "rgba(203, 213, 225, 0.78)"
        : "#CBD5E1";
  ctx.lineWidth =
    (p < segRays.startProgress ? 4.6 : 5.5) + 3.6 * outerCircleGlow;
  if (outerCircleGlow > 0.02) {
    ctx.shadowColor = "rgba(248, 250, 252, 0.92)";
    ctx.shadowBlur = 22 * outerCircleGlow;
  }
  ctx.beginPath();
  ctx.arc(cx, circleCy, outerR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  if (raySweepT > 0.005 && raySweepT < 0.999) {
    ctx.save();
    ctx.strokeStyle =
      outerCircleGlow > 0.01
        ? lerpColorHex("#CBD5E1", "#FFFFFF", outerCircleGlow)
        : "#CBD5E1";
    ctx.lineWidth = 5.5 + 3.4 * outerCircleGlow;
    if (outerCircleGlow > 0.02) {
      ctx.shadowColor = "rgba(248, 250, 252, 0.92)";
      ctx.shadowBlur = 22 * outerCircleGlow;
    }
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, 0, sweepEndAngle, true);
    ctx.stroke();
    ctx.restore();
  }

  drawCircumference114TicksAndNumbers(
    ctx,
    cx,
    circleCy,
    outerR,
    114,
    lerp(0.72, 0.58, raySweepT) * ticksFade,
    false,
    0
  );

  {
    const nineAngle = -Math.PI;
    const spread = 0.52;
    ctx.save();
    ctx.globalAlpha = axisMarkersFade;
    if (s7Seal2938Pulse > 0.02) {
      ctx.shadowColor = `rgba(249, 115, 22, ${(0.85 * s7Seal2938Pulse).toFixed(2)})`;
      ctx.shadowBlur = 22 * s7Seal2938Pulse;
    }
    ctx.strokeStyle =
      s7Seal2938Pulse > 0.02
        ? lerpColorHex(SEKAR_COLORS.orange2938, "#FDBA74", 0.55 + 0.45 * s7Seal2938Pulse)
        : "rgba(249, 115, 22, 0.42)";
    ctx.lineWidth = 7 + 6 * s7Seal2938Pulse;
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, nineAngle, nineAngle + spread, false);
    ctx.stroke();

    ctx.shadowBlur = 0;
    if (s7Seal3298Pulse > 0.02) {
      ctx.shadowColor = `rgba(59, 130, 246, ${(0.85 * s7Seal3298Pulse).toFixed(2)})`;
      ctx.shadowBlur = 22 * s7Seal3298Pulse;
    }
    ctx.strokeStyle =
      s7Seal3298Pulse > 0.02
        ? lerpColorHex(SEKAR_COLORS.blue3298, "#93C5FD", 0.55 + 0.45 * s7Seal3298Pulse)
        : "rgba(59, 130, 246, 0.42)";
    ctx.lineWidth = 7 + 6 * s7Seal3298Pulse;
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, nineAngle, nineAngle - spread, true);
    ctx.stroke();
    ctx.restore();

    // Çevre çember üzerindeki 3118 (180°), 2938 ve 3298 çentikleri ve rakamları küçültülmüş ölçekle kalıcıdır
    {
      const ca180 = Math.cos(nineAngle);
      const sa180 = Math.sin(nineAngle);
      ctx.save();
      ctx.globalAlpha = axisMarkersFade * 0.78;
      ctx.strokeStyle = "#F8FAFC";
      ctx.lineWidth = 3.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + ca180 * (outerR - 11), circleCy + sa180 * (outerR - 11));
      ctx.lineTo(cx + ca180 * (outerR + 18), circleCy + sa180 * (outerR + 18));
      ctx.stroke();

      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(cx + ca180 * outerR, circleCy + sa180 * outerR, 3.0, 0, Math.PI * 2);
      ctx.fill();

      ctx.textAlign = "right";
      ctx.font = '700 20px "IBM Plex Mono", monospace';
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      const x3118 = cx - outerR - 26;
      const y3118 = circleCy + 6;
      ctx.strokeText("3118", x3118, y3118);
      ctx.fillStyle = "#F8FAFC";
      ctx.fillText("3118", x3118, y3118);
      ctx.restore();
    }

    const drawS7RimMarker = (
      angle: number,
      label: string,
      color: string,
      labelColor: string,
      pulse: number
    ) => {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      ctx.save();
      ctx.globalAlpha = axisMarkersFade * lerp(0.72, 1.0, pulse);
      if (pulse > 0.02) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 16 * pulse;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.0 + 1.5 * pulse;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + ca * (outerR - 11), circleCy + sa * (outerR - 11));
      ctx.lineTo(cx + ca * (outerR + 18), circleCy + sa * (outerR + 18));
      ctx.stroke();

      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(cx + ca * outerR, circleCy + sa * outerR, 3.0 + 1.2 * pulse, 0, Math.PI * 2);
      ctx.fill();

      const lx = cx + ca * (outerR + 46);
      const ly = circleCy + sa * (outerR + 46);
      ctx.translate(lx, ly);
      if (pulse > 0.01) {
        const s = 1 + 0.22 * pulse;
        ctx.scale(s, s);
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 20px "IBM Plex Mono", monospace';
      ctx.strokeStyle = "rgba(6, 9, 15, 0.94)";
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      ctx.strokeText(label, 0, 0);
      ctx.fillStyle = pulse > 0.01 ? lerpColorHex(labelColor, "#FFFFFF", pulse * 0.7) : labelColor;
      ctx.fillText(label, 0, 0);
      ctx.restore();
    };
    drawS7RimMarker(nineAngle + spread, "2938", SEKAR_COLORS.orange2938, SEKAR_COLORS.orange2938Light, s7Seal2938Pulse);
    drawS7RimMarker(nineAngle - spread, "3298", SEKAR_COLORS.blue3298, SEKAR_COLORS.blue3298Light, s7Seal3298Pulse);
  }

  if (raySweepT > 0.3 && raysInfoFade > 0.01) {
    drawCurvedRimLabel(
      ctx,
      cx,
      circleCy,
      outerR - 30,
      "360 BİRİM ÇEVRE",
      -Math.PI * 0.5,
      '700 24px "IBM Plex Mono", monospace',
      SEKAR_COLORS.goldNeonLight,
      easeOutCubic(clamp01((raySweepT - 0.3) / 0.2)) * 0.94 * raysInfoFade
    );
  }

  if (raysInfoFade > 0.01) {
    const raysTitleAlpha = easeOutCubic(clamp01(pRays / 0.16)) * raysInfoFade;
    const eqAlpha = easeOutCubic(clamp01(pRays / 0.30)) * raysInfoFade;
    const infoY = 1065;
    ctx.save();
    ctx.textAlign = "center";
    if (raysTitleAlpha > 0.01) {
      ctx.globalAlpha = raysTitleAlpha;
      ctx.fillStyle = SEKAR_COLORS.goldNeon;
      ctx.font = '700 44px "IBM Plex Mono", monospace';
      ctx.fillText(`${sweptDeg} IŞIN`, cx, infoY);
    }
    if (eqAlpha > 0.01) {
      ctx.globalAlpha = eqAlpha;
      ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
      ctx.font = '700 38px "IBM Plex Mono", monospace';
      ctx.fillText("İç Çember = 360  ⟹  Dış Çevre = 360", cx, infoY + 74);
    }
    ctx.restore();
  }

  // Işınlar merkezden çevreye doğru silinip 2 sn "114 sure / 360 derece / 6236 ayet" grafiği gösterildikten sonra:
  // 1) 19x çentikleri eksenden hafifçe yukarı doğru doğar
  // 2) Çentikler doğduktan sonra üzerlerindeki rakamlar (19, 38, 57, 76, 95, 114) yavaşça belirir
  // 3) Merkezdeki çemberin içinin alt bölümünde yer alan "114 birim" yazısı çemberin üst konumuna kayar
  // 4) "birim" ışıklandırılıp söndürülerek "114 sure" olarak güncellenir ve sahnede kalır
  const tick19GrowT =
    p < segIntro114.startProgress
      ? 0
      : p >= segSetup.startProgress
        ? 1
        : easeOutCubic(clamp01((postStackedIntro - 0.06) / 0.26));
  const num19FadeT =
    p < segIntro114.startProgress
      ? 0
      : p >= segSetup.startProgress
        ? 1
        : easeOutCubic(clamp01((postStackedIntro - 0.30) / 0.26));

  const intro114Words = segIntro114Meta?.wordTimings?.length
    ? segIntro114Meta.wordTimings
    : buildEstimatedWordTimings(
        segIntro114Meta?.text ? normalizeNumbersForTts(segIntro114Meta.text) : undefined
      );
  const idx114Birim = findWordIdxInTimings(intro114Words, ["birim"]);
  const r114BirimStart = getWordRatioInTimings(intro114Words, idx114Birim, 0.78, false);
  const r114SureStart = findWordRatioInTimings(
    intro114Words,
    ["sure", "yani"],
    Math.min(0.90, r114BirimStart + 0.08),
    Math.max(0, idx114Birim + 1)
  );
  const move114Start = clamp01(Math.max(stackedIntroFrac + 0.14, Math.min(0.65, r114BirimStart - 0.14)));

  const show114Alpha =
    p >= segIntro114.startProgress
      ? easeOutCubic(clamp01((pIntro114 - Math.max(0.02, stackedIntroFrac - 0.04)) / 0.14))
      : 0;
  const move114UpT =
    p >= segSetup.startProgress
      ? 1
      : easeInOutCubic(clamp01((pIntro114 - move114Start) / 0.15));
  const glow114Setup =
    p >= segSetup.startProgress && p < segSeal.startProgress
      ? Math.sin(Math.PI * clamp01((pSetup - 0.42) / 0.30))
      : 0;
  const centerTop114SureY = lerp(
    circleCy + 28,
    circleCy - innerR - 42,
    move114UpT
  );
  const label114FontPx = Math.round(lerp(18, 32, move114UpT));

  // En dıştaki 360: Işın süpürmesi sırasında merkezdeki 360'ın kopyası çevre çemberin üstüne çıkar
  const center360Y = circleCy + innerR + 24;
  const rim360Pos = {
    x: cx,
    y: Math.max(TOP_WAIT_DIVIDER_Y + 34, circleCy - outerR - 34),
  };
  const fly360CopyT =
    p < segRays.startProgress
      ? 0
      : p >= segRays.endProgress
        ? 1
        : easeInOutCubic(clamp01((pRays - 0.10) / 0.78));
  const pulse360Phase =
    p >= segSetup.startProgress && p < segSeal.startProgress
      ? clamp01((pSetup - 0.14) / 0.30)
      : 0;
  const scale360 = 1 + 0.26 * Math.sin(Math.PI * pulse360Phase) + 0.14 * enBastaRecallPulse;

  if (fly360CopyT > 0.005) {
    const flyAlpha = clamp01(fly360CopyT * 2.4);
    const cur360X = lerp(cx, rim360Pos.x, fly360CopyT);
    const cur360Y = lerp(center360Y, rim360Pos.y, fly360CopyT);
    const cur360Size = Math.round(lerp(28, 58, fly360CopyT));
    ctx.save();
    ctx.globalAlpha = flyAlpha;
    ctx.translate(cur360X, cur360Y);
    if (scale360 !== 1) ctx.scale(scale360, scale360);
    if (enBastaRecallPulse > 0.02) {
      ctx.shadowColor = "rgba(254, 240, 138, 0.92)";
      ctx.shadowBlur = 20 * enBastaRecallPulse;
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle =
      enBastaRecallPulse > 0.1
        ? lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", enBastaRecallPulse * 0.72)
        : SEKAR_COLORS.goldNeonLight;
    ctx.font = `700 ${cur360Size}px "IBM Plex Mono", monospace`;
    ctx.fillText("360", 0, 0);
    ctx.restore();
  }

  // Yatay Çap (114 sure - gri ton ve beyaz parlama)
  const diamGlow =
    p < segIntro114.startProgress
      ? 0
      : p >= segSetup.startProgress
        ? 1
        : easeOutCubic(clamp01((pIntro114 - stackedIntroFrac) / 0.28));
  ctx.save();
  if (stackedImpactWhiteGlow > 0.02) {
    ctx.shadowColor = `rgba(255, 255, 255, ${(0.88 * stackedImpactWhiteGlow).toFixed(3)})`;
    ctx.shadowBlur = 16 * stackedImpactWhiteGlow;
  }
  ctx.strokeStyle =
    stackedImpactWhiteGlow > 0.05
      ? lerpColorHex("rgba(148, 163, 184, 0.65)", "#FFFFFF", stackedImpactWhiteGlow * 0.78)
      : diamGlow > 0.1
        ? "#CBD5E1"
        : "rgba(148, 163, 184, 0.65)";
  ctx.lineWidth = lerp(3.2, 4.6, diamGlow) + 1.8 * stackedImpactWhiteGlow;
  ctx.beginPath();
  ctx.moveTo(cx - outerR, circleCy);
  ctx.lineTo(cx + outerR, circleCy);
  ctx.stroke();
  ctx.restore();

  if (stackedIntroAlpha > 0.01) {
    drawStackedCircleAndAxisUnits(ctx, cx, circleCy, outerR, {
      circAlpha114: stackedIntroAlpha * 0.96,
      circAlpha360: stackedIntroAlpha * 0.96,
      circAlpha6236: stackedIntroAlpha * 0.96,
      circLabel114: "114 sure",
      circLabel360: "360 derece",
      circLabel6236: "6236 ayet",
      axisAlpha114: 0,
      axisAlpha360: 0,
      axisAlpha6236: 0,
      circGlow114: stackedIntroGlow * 0.85,
      circGlow360: stackedIntroGlow * 0.85,
      circGlow6236: stackedIntroGlow * 0.85,
      fixedUnitCol: true,
      circOffsetX: 18,
      circTopRatio: 0.74,
      fontPx: 30,
      axisMergeT: 1,
      preMergeCircLineAlpha: 0,
      mergedCircLineProg: 1,
      mergedAxisLineProg: 1,
      arrowLightSlideT: stackedArrowSlide,
    });
  }

  drawDiameterAxisTicksAndLabels(ctx, cx, circleCy, outerR, {
    showTicks: false,
    tickHalfLen: lerp(3.5, 4.0, diamGlow),
    tickColor: diamGlow > 0.1 ? "#CBD5E1" : "rgba(148, 163, 184, 0.75)",
    tickWidth: 1.2,
    labelAlpha114: 0,
    labelAlpha6236: 0,
  });

  // Çap üzerindeki 19x çentikleri ve numaraları gösterildikten 1 saniye sonra solarak kaybolur (114 birim/sure animasyonu devam eder)
  const axis19ShownAtP =
    segIntro114.startProgress +
    intro114Span * (stackedIntroFrac + (1 - stackedIntroFrac) * 0.56);
  const axis19FadeStartP = axis19ShownAtP + 1.0 / effectiveSceneDur;
  const axis19FadeDurP = 0.55 / effectiveSceneDur;
  const axis19FadeOut =
    p >= axis19FadeStartP
      ? 1 - easeInOutCubic(clamp01((p - axis19FadeStartP) / axis19FadeDurP))
      : 1;

  if (tick19GrowT > 0.01 && axis19FadeOut > 0.01) {
    ctx.save();
    ctx.globalAlpha = axis19FadeOut;

    // İnce ara sure çentikleri (1..113) eksenden yukarı doğru hafifçe doğar
    ctx.strokeStyle = "rgba(100, 116, 139, 0.48)";
    ctx.lineWidth = 1.1;
    const minorUpH = 9 * tick19GrowT;
    for (let i = 1; i < 114; i++) {
      if (i % 19 === 0) continue;
      const tx = cx - outerR + (i / 114) * (2 * outerR);
      ctx.beginPath();
      ctx.moveTo(tx, circleCy);
      ctx.lineTo(tx, circleCy - minorUpH);
      ctx.stroke();
    }

    // 19, 38, 57, 76, 95, 114 ana çentikleri eksenden yukarı doğru doğar; rakamları turuncu
    const surePoints = [19, 38, 57, 76, 95, 114];
    for (const val of surePoints) {
      const ratio = val / 114;
      const tx = cx - outerR + ratio * (2 * outerR);
      // Merkezdeki 3118 etiketiyle çakışmaması için 57 çentiği kısa tutulur
      const majorUpH = (val === 57 ? 7 : 22) * tick19GrowT;

      ctx.strokeStyle = "#64748B";
      ctx.lineWidth = 3.2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(tx, circleCy);
      ctx.lineTo(tx, circleCy - majorUpH);
      ctx.stroke();

      if (num19FadeT > 0.01) {
        ctx.save();
        ctx.globalAlpha = num19FadeT * axis19FadeOut;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${val === 57 ? 21 : 24}px "IBM Plex Mono", monospace`;
        const labelX = val === 114 ? tx - 24 : tx;
        const labelY = val === 57 ? circleCy - 43 : circleCy - 42;
        ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
        ctx.lineWidth = 4.2;
        ctx.lineJoin = "round";
        ctx.strokeText(String(val), labelX, labelY);
        ctx.fillStyle = SEKAR_COLORS.orange2938Light;
        ctx.fillText(String(val), labelX, labelY);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // İç 360 çemberi (açık gri; merkez çember anlatılırken hafifçe parlar)
  ctx.save();
  ctx.strokeStyle =
    innerCircleGlow > 0.01
      ? lerpColorHex("#CBD5E1", "#FFFFFF", innerCircleGlow)
      : "#CBD5E1";
  ctx.lineWidth = 5.0 + 3.4 * innerCircleGlow;
  if (innerCircleGlow > 0.02) {
    ctx.shadowColor = "rgba(248, 250, 252, 0.95)";
    ctx.shadowBlur = 22 * innerCircleGlow;
  }
  ctx.beginPath();
  ctx.arc(cx, circleCy, innerR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // "114 birim" (önce merkez çemberin içinin alt bölümünde, ardından çemberin üst konumuna kayar)
  if (show114Alpha > 0.01) {
    const scale114Lbl = 1 + 0.22 * glow114Setup;
    const swapStart = clamp01(r114SureStart);
    const swapWidthT =
      p >= segSetup.startProgress
        ? 1
        : easeInOutCubic(clamp01((pIntro114 - swapStart) / 0.08));
    const birimGlow =
      p < segSetup.startProgress
        ? speakPulse(pIntro114, clamp01(r114BirimStart - 0.02), clamp01(swapStart + 0.02))
        : 0;
    const birimOut =
      p >= segSetup.startProgress
        ? 1
        : clamp01((pIntro114 - clamp01(swapStart - 0.02)) / 0.05);
    const sureIn =
      p >= segSetup.startProgress
        ? 1
        : easeOutCubic(clamp01((pIntro114 - swapStart) / 0.10));
    const sureGlow =
      p < segSetup.startProgress
        ? speakPulse(pIntro114, swapStart, clamp01(swapStart + 0.10))
        : 0;

    ctx.save();
    ctx.globalAlpha = 0.96 * show114Alpha;
    ctx.translate(cx, centerTop114SureY);
    if (scale114Lbl !== 1) ctx.scale(scale114Lbl, scale114Lbl);
    ctx.font = `700 ${label114FontPx}px "IBM Plex Mono", monospace`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";

    const w114Space = ctx.measureText("114 ").width;
    const wBirim = ctx.measureText("birim").width;
    const wSure = ctx.measureText("sure").width;
    const total114W = lerp(w114Space + wBirim, w114Space + wSure, swapWidthT);
    const start114X = -total114W / 2;

    if (glow114Setup > 0.02) {
      ctx.shadowColor = SEKAR_COLORS.goldNeonLight;
      ctx.shadowBlur = 22 * glow114Setup;
    }
    ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
    ctx.lineWidth = 4.2;
    ctx.strokeText("114 ", start114X, 0);
    ctx.fillStyle =
      glow114Setup > 0.3 ? "#FFFFFF" : SEKAR_COLORS.goldNeonLight;
    ctx.fillText("114 ", start114X, 0);

    const unitX = start114X + w114Space;
    if (birimOut < 0.99) {
      ctx.save();
      ctx.globalAlpha = 0.96 * show114Alpha * (1 - birimOut);
      if (birimGlow > 0.02) {
        ctx.shadowColor = "rgba(255, 255, 255, 0.95)";
        ctx.shadowBlur = 26 * birimGlow;
      }
      ctx.strokeText("birim", unitX, 0);
      ctx.fillStyle = lerpColorHex(
        SEKAR_COLORS.turquoise,
        "#FFFFFF",
        birimGlow
      );
      ctx.fillText("birim", unitX, 0);
      ctx.restore();
    }

    if (sureIn > 0.01) {
      const activeGlow = Math.max(sureGlow, glow114Setup);
      ctx.save();
      ctx.globalAlpha = 0.96 * show114Alpha * sureIn;
      if (activeGlow > 0.02) {
        ctx.shadowColor = SEKAR_COLORS.goldNeonLight;
        ctx.shadowBlur = 24 * activeGlow;
      }
      ctx.strokeText("sure", unitX, 0);
      ctx.fillStyle =
        activeGlow > 0.3
          ? "#FFFFFF"
          : lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", sureGlow * 0.65);
      ctx.fillText("sure", unitX, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  // 2938, 3118, 3298 ve 0 işaretleri ile rakamları sahne boyunca kalıcıdır
  {
    const axis2938X = cx - innerR;
    const axis3298X = cx + innerR;
    ctx.save();
    ctx.globalAlpha = axisMarkersFade;
    ctx.strokeStyle = SEKAR_COLORS.orange2938Light;
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(axis2938X, circleCy - 12);
    ctx.lineTo(axis2938X, circleCy + 12);
    ctx.stroke();

    ctx.strokeStyle = SEKAR_COLORS.blue3298Light;
    ctx.beginPath();
    ctx.moveTo(axis3298X, circleCy - 12);
    ctx.lineTo(axis3298X, circleCy + 12);
    ctx.stroke();

    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(cx, circleCy - 10);
    ctx.lineTo(cx, circleCy + 10);
    ctx.stroke();

    ctx.save();
    ctx.translate(axis2938X - 10, circleCy + 46);
    if (s7Seal2938Pulse > 0.01) {
      const s2938 = 1 + 0.24 * s7Seal2938Pulse;
      ctx.scale(s2938, s2938);
      ctx.shadowColor = "rgba(251, 146, 60, 0.92)";
      ctx.shadowBlur = 20 * s7Seal2938Pulse;
    }
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    ctx.fillStyle =
      s7Seal2938Pulse > 0.01
        ? lerpColorHex(SEKAR_COLORS.orange2938Light, "#FFFFFF", s7Seal2938Pulse * 0.75)
        : SEKAR_COLORS.orange2938Light;
    ctx.textAlign = "right";
    ctx.fillText("2938", 0, 0);
    ctx.restore();

    ctx.font = '700 18px "IBM Plex Mono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "rgba(6, 9, 15, 0.96)";
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    ctx.strokeText("3118", cx, circleCy - 20);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText("3118", cx, circleCy - 20);

    ctx.save();
    ctx.translate(axis3298X + 10, circleCy + 46);
    if (s7Seal3298Pulse > 0.01) {
      const s3298 = 1 + 0.24 * s7Seal3298Pulse;
      ctx.scale(s3298, s3298);
      ctx.shadowColor = "rgba(59, 130, 246, 0.92)";
      ctx.shadowBlur = 20 * s7Seal3298Pulse;
    }
    ctx.font = '700 34px "IBM Plex Mono", monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle =
      s7Seal3298Pulse > 0.01
        ? lerpColorHex(SEKAR_COLORS.blue3298Light, "#DBEAFE", s7Seal3298Pulse * 0.8)
        : SEKAR_COLORS.blue3298Light;
    ctx.fillText("3298", 0, 0);
    ctx.restore();

    ctx.strokeStyle = "#F8FAFC";
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(cx + outerR, circleCy - 14);
    ctx.lineTo(cx + outerR, circleCy + 14);
    ctx.stroke();
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.textAlign = "left";
    ctx.fillStyle = "#F8FAFC";
    ctx.font = '700 20px "IBM Plex Mono", monospace';
    ctx.fillText("0", cx + outerR + 28, circleCy - 13);
    ctx.fillText("6236", cx + outerR + 28, circleCy + 15);
    ctx.restore();
    ctx.restore();
  }

  // Işın süpürmesi sırasında öndeki ışın çizgisi ve uç noktaları
  if (raySweepT > 0.005 && raySweepT < 0.995) {
    const leadXInner = cx + Math.cos(sweepEndAngle) * innerR;
    const leadYInner = circleCy + Math.sin(sweepEndAngle) * innerR;
    const leadXOuter = cx + Math.cos(sweepEndAngle) * outerR;
    const leadYOuter = circleCy + Math.sin(sweepEndAngle) * outerR;

    ctx.save();
    ctx.strokeStyle = "rgba(253, 230, 138, 0.34)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(leadXInner, leadYInner);
    ctx.lineTo(leadXOuter, leadYOuter);
    ctx.stroke();

    ctx.fillStyle = SEKAR_COLORS.turquoise;
    ctx.beginPath();
    ctx.arc(leadXInner, leadYInner, 7.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.beginPath();
    ctx.arc(leadXOuter, leadYOuter, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const inner360Pulse = Math.max(
    hasIntroCenterSeg && p < segRaysPre.startProgress
      ? speakPulse(pIntroCenter, 0.44, 0.86)
      : 0,
    p >= segRaysPre.startProgress && p < segRays.startProgress
      ? speakPulse(pRaysPre, prePulseStart, prePulseEnd)
      : 0
  );
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '700 28px "IBM Plex Mono", monospace';
  const inner360Y = circleCy + innerR + 24;
  ctx.translate(cx, inner360Y);
  if (inner360Pulse > 0.01) {
    const s = 1 + 0.16 * inner360Pulse;
    ctx.scale(s, s);
    ctx.shadowColor = "rgba(254, 240, 138, 0.95)";
    ctx.shadowBlur = 18 * inner360Pulse;
  }
  ctx.strokeStyle = "rgba(6, 9, 15, 0.92)";
  ctx.lineWidth = 4.6;
  ctx.lineJoin = "round";
  ctx.strokeText("360", 0, 0);
  ctx.fillStyle =
    inner360Pulse > 0.01
      ? lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", inner360Pulse)
      : SEKAR_COLORS.goldNeonLight;
  ctx.fillText("360", 0, 0);
  ctx.restore();

  // Bölme işlemindeki 114, merkez çemberin üstünde ortalanıp bekleyen "114 sure" yazısından kopyalanarak gelir
  ctx.save();
  ctx.font = '700 32px "IBM Plex Mono", monospace';
  const wFull114Src = ctx.measureText("114 sure").width;
  const wOnly114Src = ctx.measureText("114").width;
  ctx.restore();
  const cur114X = cx - wFull114Src / 2 + wOnly114Src / 2;
  const cur114Y = centerTop114SureY;

  // --- ÇEMBER ALTINDAKİ ÇEVRE = 360 / ÇAP = 114 KESİR MATEMATİĞİ (SAĞA YASLI, KÜÇÜLMEZ, KALICI) ---
  const fracFontPx = 34;
  const barY = 1016;
  const rowOffset = 30;
  const cevreRowY = barY - rowOffset;
  const capRowY = barY + rowOffset;

  const inlineShowT =
    p < segSetup.startProgress
      ? 0
      : p >= segSeal.startProgress
        ? 1
        : easeOutCubic(clamp01((pSetup - 0.10) / 0.14));
  const fly360T =
    p < segSetup.startProgress
      ? 0
      : p >= segSeal.startProgress
        ? 1
        : easeInOutCubic(clamp01((pSetup - 0.16) / 0.32));
  const fly114T =
    p < segSetup.startProgress
      ? 0
      : p >= segSeal.startProgress
        ? 1
        : easeInOutCubic(clamp01((pSetup - 0.44) / 0.30));
  const barAppearT =
    p < segSetup.startProgress
      ? 0
      : p >= segSeal.startProgress
        ? 1
        : easeOutCubic(clamp01((pSetup - 0.14) / 0.24));

  ctx.save();
  ctx.font = `700 ${fracFontPx}px "IBM Plex Mono", monospace`;
  const wCevrePart = ctx.measureText("Çevre = 360").width;
  const wCevrePrefix = ctx.measureText("Çevre = ").width;
  const w360Only = ctx.measureText("360").width;
  const w114Only = ctx.measureText("114").width;
  ctx.restore();

  const barRightX = width - 74;
  const fracLeftX = barRightX - 6 - wCevrePart;
  const numLeftX = fracLeftX + wCevrePrefix;
  const stacked360X = numLeftX + w360Only / 2;
  const stacked114X = numLeftX + w114Only / 2;
  const barLeftX = fracLeftX - 6;
  const barMidX = (barLeftX + barRightX) / 2;

  if (inlineShowT > 0.01) {
    ctx.save();
    ctx.textBaseline = "middle";
    ctx.font = `700 ${fracFontPx}px "IBM Plex Mono", monospace`;

    // "Çevre = " ve "Çap = " ifadeleri sahne sonuna kadar kalıcıdır
    ctx.save();
    ctx.globalAlpha = inlineShowT;
    ctx.textAlign = "right";
    ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
    ctx.fillText("Çevre = ", numLeftX, cevreRowY);

    ctx.fillStyle = SEKAR_COLORS.turquoise;
    ctx.fillText("Çap = ", numLeftX, capRowY);
    ctx.restore();

    const num360X = lerp(rim360Pos.x, stacked360X, fly360T);
    const num360Y = lerp(rim360Pos.y, cevreRowY, fly360T);
    const num114X = lerp(cur114X, stacked114X, fly114T);
    const num114Y = lerp(cur114Y, capRowY, fly114T);

    if (fly360T > 0.01) {
      ctx.save();
      ctx.globalAlpha = clamp01(fly360T * 1.6);
      ctx.textAlign = "center";
      ctx.font = `700 ${fracFontPx}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = SEKAR_COLORS.goldNeonLight;
      ctx.fillText("360", num360X, num360Y);
      ctx.restore();
    }
    if (fly114T > 0.01) {
      ctx.save();
      ctx.globalAlpha = clamp01(fly114T * 1.6);
      ctx.textAlign = "center";
      ctx.font = `700 ${fracFontPx}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = SEKAR_COLORS.turquoise;
      ctx.fillText("114", num114X, num114Y);
      ctx.restore();
    }

    // Üstte Çevre = 360, altta Çap = 114 arasında yatay bölü çizgisi
    if (barAppearT > 0.01) {
      const halfBarSpan = ((barRightX - barLeftX) / 2) * barAppearT;
      ctx.save();
      ctx.globalAlpha = barAppearT;
      ctx.strokeStyle = "#F3F1EC";
      ctx.lineWidth = 3.4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(barMidX - halfBarSpan, barY);
      ctx.lineTo(barMidX + halfBarSpan, barY);
      ctx.stroke();
      ctx.restore();
    }

    // Sekar alt satırda açıldığında sağdaki "=" işareti kesir çizgisi hizasında kalıcı görünür
    if (moveSekarDownT > 0.01) {
      ctx.save();
      ctx.globalAlpha = moveSekarDownT;
      ctx.textAlign = "center";
      ctx.fillStyle = "#F3F1EC";
      ctx.font = '700 36px "IBM Plex Mono", monospace';
      ctx.fillText("=", barRightX + 24, barY);
      ctx.restore();
    }
    ctx.restore();
  }

  // --- SEKAR ŞERİDİ (ÇEVRE=360 / ÇAP=114 ALTINDA): s7-seal-31-26'da 31 & 26 -> s7-sekar-digits'te 18 -> 39 -> yavaşça 21 BASAMAK ---
  let stripLayout: SekarStripLayoutResult | null = null;
  const sekarRowY = 1114;

  if (p >= segSeal.startProgress) {
    const stripAppearAlpha = easeOutCubic(clamp01(pSeal / 0.16));
    const base18W = lerp(38, 45, moveSekarDownT);
    const base18H = lerp(52, 54, moveSekarDownT);
    const base18Gap = lerp(3.2, 4, moveSekarDownT);

    const wBeforeRetract = lerp(base18W, 41, expand39T);
    const hBeforeRetract = lerp(base18H, 54, expand39T);
    const gBeforeRetract = lerp(base18Gap, 3.5, expand39T);

    const boxW21 = 45;
    const boxH21 = 54;
    const gap21 = 4;

    const boxW = lerp(wBeforeRetract, boxW21, retract21T);
    const boxH = lerp(hBeforeRetract, boxH21, retract21T);
    const gap = lerp(gBeforeRetract, gap21, retract21T);

    const clipX = 16;
    const clipW = width - 32;

    const row21StartW = 21 * base18W + 20 * base18Gap;
    const pos21StartX = cx - row21StartW / 2;

    const totalW39 = 39 * wBeforeRetract + 38 * gBeforeRetract;
    const panEnd39X = width - 56 - totalW39;
    const panX = lerp(pos21StartX, panEnd39X, expand39T);

    const row21W = 21 * boxW21 + 20 * gap21;
    const centered21X = cx - row21W / 2;
    const customOffsetX = lerp(panX, centered21X, retract21T);
    const rowY = lerp(barY - boxH / 2 + 54, sekarRowY, moveSekarDownT);

    const revealBeforeRetract = Math.round(
      lerp(21, 39, clamp01(expand39T / 0.85))
    );
    const retractFrontier = lerp(39, 21, clamp01((retract21T - 0.04) / 0.90));
    const totalReveal =
      retract21T > 0.01 ? Math.ceil(retractFrontier) : revealBeforeRetract;

    const digitPairPulses: Record<number, number> = {};
    let digitsCounting31Pulse = 0;
    let digitsCounting26Pulse = 0;
    if (p >= segDigits.startProgress && p <= segDigits.endProgress) {
      for (let pi = 0; pi < digitPairWindows.length; pi++) {
        const w = digitPairWindows[pi];
        const pulseV = speakPulse(
          pDigits,
          Math.max(0, w.startR - 0.018),
          Math.min(1.0, w.endR + 0.025)
        );
        if (pi === 0) {
          digitsCounting31Pulse = pulseV;
        } else if (pi === 8) {
          digitsCounting26Pulse = pulseV;
        } else if (pulseV > 0.01) {
          digitPairPulses[pi * 2] = pulseV;
        }
      }
    }

    const seal31Reveal = clamp01((pSeal - 0.08) / 0.22);
    const seal26Reveal = clamp01((pSeal - 0.22) / 0.22);
    const digitAlphaMask = (idx: number): number => {
      if (p >= retractEndP) return 1;
      if (idx === 0 || idx === 1) {
        return p >= segDigits.startProgress ? 1 : seal31Reveal;
      }
      if (idx === 16 || idx === 17) {
        return p >= segDigits.startProgress ? 1 : seal26Reveal;
      }
      if (p < segDigits.startProgress) return 0;
      if (idx >= 21 && retract21T > 0.01) {
        return clamp01(retractFrontier - idx);
      }
      if (idx >= 18) return clamp01((expand39T - 0.02) / 0.16);
      if (p >= segDigits.endProgress) return 1;
      const pairIdx = Math.floor(idx / 2);
      const pairWin = digitPairWindows[pairIdx];
      if (pairWin) {
        return clamp01((pDigits - (pairWin.startR - 0.025)) / 0.045);
      }
      const sweepPos = fill18DigitsT * 18;
      return clamp01(sweepPos - idx + 1);
    };

    const highlightIndices: Record<number, SekarStripHighlight> = {};

    // "Yani SEKAR. Diğer adıyla on dokuz." sırasında 19. basamak vurgulanır
    const sealWords = segSealMeta?.wordTimings?.length
      ? segSealMeta.wordTimings
      : buildEstimatedWordTimings(
          segSealMeta?.text ? normalizeNumbersForTts(segSealMeta.text) : undefined
        );
    const rSealSekar = findWordRatioInTimings(sealWords, ["sekar"], 0.76);
    const rSeal19 = findWordSequenceRatioInTimings(
      sealWords,
      ["19", ["on", "dokuz"], "dokuz"],
      0.89,
      0,
      false
    );
    const rSeal19End = findWordSequenceRatioInTimings(
      sealWords,
      ["19", ["on", "dokuz"], "dokuz"],
      0.99,
      0,
      true
    );

    if (p >= segSeal.startProgress && p < segDigits.startProgress) {
      const seal19Pulse =
        pSeal >= rSeal19 && pSeal <= Math.max(rSeal19 + 0.08, rSeal19End)
          ? Math.sin(
              Math.PI *
                clamp01(
                  (pSeal - rSeal19) /
                    Math.max(0.05, Math.max(rSeal19 + 0.08, rSeal19End) - rSeal19)
                )
            )
          : 0;
      if (seal19Pulse > 0.02) {
        highlightIndices[19] = {
          color: "#FFFFFF",
          intensity: seal19Pulse,
          scaleMult: 2.2,
        };
      }
    }

    // 39 basamaklı gösterimde 19, 36 ve 37. basamakların birlikte aydınlatılıp vurgulanması
    if (p >= expandStartP && p < retractStartP) {
      const pulseStartP = lerp(expandStartP, retractStartP, 0.42);
      const pulseEndP = retractStartP;
      const repeat1937Pulse =
        p >= pulseStartP && p <= pulseEndP && pulseEndP > pulseStartP
          ? Math.sin(
              Math.PI * clamp01((p - pulseStartP) / Math.max(0.004, pulseEndP - pulseStartP))
            )
          : 0;
      if (repeat1937Pulse > 0.02) {
        highlightIndices[19] = {
          color: "#FFFFFF",
          intensity: repeat1937Pulse,
          scaleMult: 2.1,
        };
        if (totalReveal >= 36) {
          highlightIndices[36] = {
            color: "#FFFFFF",
            intensity: repeat1937Pulse,
            scaleMult: 2.1,
            offsetX: totalReveal >= 37 ? -13 * repeat1937Pulse : 0,
          };
        }
        if (totalReveal >= 37) {
          highlightIndices[37] = {
            color: "#FFFFFF",
            intensity: repeat1937Pulse,
            scaleMult: 2.1,
            offsetX: 13 * repeat1937Pulse,
          };
        }
      }
    }

    if (ala18PulseT > 0.01) {
      highlightIndices[18] = {
        color: "#FFFFFF",
        intensity: ala18PulseT,
        scaleMult: 3.5,
        offsetX: -16 * ala18PulseT,
        boxPulse: ala18PulseT,
        boxOffsetX: -5 * ala18PulseT,
      };
    }
    if (ala19PulseT > 0.01) {
      highlightIndices[19] = {
        color: "#FFFFFF",
        intensity: ala19PulseT,
        scaleMult: 3.5,
        offsetX: 16 * ala19PulseT,
        boxPulse: ala19PulseT,
        boxOffsetX: 5 * ala19PulseT,
      };
    }

    ctx.save();
    ctx.globalAlpha = stripAppearAlpha;
    stripLayout = drawConsistentSekarStrip(ctx, {
      totalDigits: retract21T >= 0.99 ? 21 : 39,
      boxW,
      boxH,
      gap,
      rowY,
      revealCount: totalReveal,
      panProgress: 0,
      customOffsetX,
      clipX,
      clipW,
      showIndices: moveSekarDownT > 0.35,
      highlightPairs: true,
      colorProgress: 1,
      repeatTone: "distinct",
      highlightIndices,
      pair31Pulse: Math.max(fatirPulseT, pv31Pulse, digitsCounting31Pulse),
      pair26Pulse: Math.max(pv26Pulse, digitsCounting26Pulse),
      pairPulses: digitPairPulses,
      extraGlowIndices: [36],
      digitAlphaMask,
    });
    ctx.restore();

    // 39 basamağın sonunda kısa "..." (21'e dönerken yavaşça söner)
    if (totalReveal >= 39 && retract21T < 0.14) {
      const dotsAlpha =
        clamp01((expand39T - 0.85) / 0.14) * (1 - clamp01(retract21T / 0.14));
      if (dotsAlpha > 0.02) {
        const dotsX = customOffsetX + 39 * (boxW + gap) + 4;
        ctx.save();
        ctx.globalAlpha = dotsAlpha;
        ctx.fillStyle = "#CBD5E1";
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          ctx.arc(dotsX + k * 9, rowY + boxH / 2 + 10, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // "Yani SEKAR. Diğer adıyla on dokuz." sırasında "SEKAR", "&" ve "19" sırayla sahneye gelir
    const sekarBadgeStartRatio = clamp01(rSealSekar - 0.03);
    const sekarBadgeStartP =
      segSeal.startProgress + (segSeal.endProgress - segSeal.startProgress) * sekarBadgeStartRatio;
    const sekarBadgeFadeOut = hasSeal2938Seg
      ? p < segSeal2938.startProgress
        ? 1
        : 1 - easeOutCubic(clamp01(pSeal2938 / 0.08))
      : p < segAla.startProgress
        ? 1
        : 1 - easeOutCubic(clamp01((pAla - clamp01(rAlaBunlar - 0.11)) / 0.10));
    if (p >= sekarBadgeStartP && sekarBadgeFadeOut > 0.01) {
      const boxInT = easeOutCubic(clamp01((pSeal - sekarBadgeStartRatio) / 0.06));
      const sekarInT =
        p >= segDigits.startProgress
          ? 1
          : easeOutCubic(clamp01((pSeal - rSealSekar) / 0.06));
      const ampInT =
        p >= segDigits.startProgress
          ? 1
          : easeOutCubic(clamp01((pSeal - (rSealSekar + (rSeal19 - rSealSekar) * 0.55)) / 0.05));
      const n19InT =
        p >= segDigits.startProgress
          ? 1
          : easeOutCubic(clamp01((pSeal - rSeal19) / 0.06));

      const pulseSekarWord =
        p < segDigits.startProgress
          ? speakPulse(pSeal, rSealSekar, Math.min(rSeal19, rSealSekar + 0.09))
          : 0;
      const pulse19Word =
        p < segDigits.startProgress
          ? speakPulse(pSeal, rSeal19, Math.max(rSeal19 + 0.07, rSeal19End))
          : 0;

      const sCardW = 460;
      const sCardH = 100;
      const sCardX = cx - sCardW / 2;
      const sCardY = 1240;
      const textY = sCardY + sCardH / 2 + 2;

      ctx.save();
      ctx.globalAlpha = boxInT * sekarBadgeFadeOut;
      ctx.fillStyle = "rgba(18, 22, 34, 0.94)";
      ctx.strokeStyle = "rgba(251, 191, 36, 0.65)";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.roundRect(sCardX, sCardY, sCardW, sCardH, 16);
      ctx.fill();
      ctx.stroke();

      ctx.font = '700 50px "IBM Plex Mono", monospace';
      ctx.textBaseline = "middle";
      const wSekar = ctx.measureText("SEKAR").width;
      const wAmp = ctx.measureText(" & ").width;
      const w19 = ctx.measureText("19").width;
      const fullW = wSekar + wAmp + w19;
      const startTextX = cx - fullW / 2;
      const centerSekarX = startTextX + wSekar / 2;
      const centerAmpX = startTextX + wSekar + wAmp / 2;
      const center19X = startTextX + wSekar + wAmp + w19 / 2;

      if (sekarInT > 0.01) {
        ctx.save();
        ctx.globalAlpha = boxInT * sekarBadgeFadeOut * sekarInT;
        ctx.translate(centerSekarX, textY);
        const sScale = lerp(0.86, 1.0, sekarInT) + 0.18 * pulseSekarWord;
        ctx.scale(sScale, sScale);
        if (pulseSekarWord > 0.01) {
          ctx.shadowColor = `rgba(251, 191, 36, ${0.95 * pulseSekarWord})`;
          ctx.shadowBlur = 24 * pulseSekarWord;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulseSekarWord > 0.01
            ? lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", pulseSekarWord * 0.85)
            : SEKAR_COLORS.goldNeonLight;
        ctx.fillText("SEKAR", 0, 0);
        ctx.restore();
      }

      if (ampInT > 0.01) {
        ctx.save();
        ctx.globalAlpha = boxInT * sekarBadgeFadeOut * ampInT;
        ctx.translate(centerAmpX, textY);
        const aScale = lerp(0.82, 1.0, ampInT);
        ctx.scale(aScale, aScale);
        ctx.textAlign = "center";
        ctx.fillStyle = "#94A3B8";
        ctx.fillText(" & ", 0, 0);
        ctx.restore();
      }

      if (n19InT > 0.01) {
        ctx.save();
        ctx.globalAlpha = boxInT * sekarBadgeFadeOut * n19InT;
        ctx.translate(center19X, textY);
        const nScale = lerp(0.86, 1.0, n19InT) + 0.2 * pulse19Word;
        ctx.scale(nScale, nScale);
        if (pulse19Word > 0.01) {
          ctx.shadowColor = `rgba(251, 191, 36, ${0.95 * pulse19Word})`;
          ctx.shadowBlur = 24 * pulse19Word;
        }
        ctx.textAlign = "center";
        ctx.fillStyle =
          pulse19Word > 0.01
            ? lerpColorHex(SEKAR_COLORS.goldNeonLight, "#FFFFFF", pulse19Word * 0.9)
            : SEKAR_COLORS.goldNeonLight;
        ctx.fillText("19", 0, 0);
        ctx.restore();
      }

      ctx.restore();
    }

    // Eşzamanlı uçuş: "31" ve "26" rozetleri AYNI ANDA kopya göndererek 21 basamaklı şeritteki yerlerine taşınır
    if (flyMoveT > 0.01 && flyArriveFade > 0.01 && stripLayout) {
      const target31 = stripLayout.pairCoords[0];
      const target26 = stripLayout.pairCoords[16];
      const badgeSize = Math.round(lerp(44, 32, flyMoveT));

      if (target31) {
        drawSekarPairBadge(
          ctx,
          "31",
          lerp(cx + TOP_WAIT_31_OFFSET, target31.x, flyMoveT),
          lerp(TOP_WAIT_Y, target31.y, flyMoveT),
          badgeSize,
          "31",
          0.96 * flyArriveFade
        );
      }
      if (target26) {
        drawSekarPairBadge(
          ctx,
          "26",
          lerp(cx + TOP_WAIT_26_OFFSET, target26.x, flyMoveT),
          lerp(TOP_WAIT_Y, target26.y, flyMoveT),
          badgeSize,
          "26",
          0.96 * flyArriveFade
        );
      }
    }
  }

  // --- SEKAR ALTINDA GEÇİCİ 6236 MÜHÜR KARTI (s7-seal-2938-3298; 18+ kaydırma efekti ve Bölüm 07 başlamadan görünmez) ---
  const cardW = 956;
  const cardX = cx - cardW / 2;

  const sealCardGateP = Math.max(segSeal2938.startProgress, retractEndP);
  if (hasSeal2938Seg && p >= sealCardGateP && p < segAla.startProgress) {
    const sealCardIn = easeOutCubic(
      clamp01(
        (p - sealCardGateP) /
          Math.max(0.004, Math.min(0.45 / effectiveSceneDur, (segAla.startProgress - sealCardGateP) * 0.14))
      )
    );
    const sealCardOut = 1 - easeOutCubic(clamp01((pSeal2938 - 0.89) / 0.10));
    const sealCardAlpha = sealCardIn * sealCardOut;
    if (sealCardAlpha > 0.01) {
      const sCardY = 1240;
      const sCardH = 144;
      const show2938Row = easeOutCubic(
        clamp01((pSeal2938 - Math.max(0.14, rS7_2938 - 0.04)) / 0.08)
      );
      const show3298Row = easeOutCubic(
        clamp01((pSeal2938 - Math.max(0.28, rS7_3298 - 0.04)) / 0.08)
      );

      ctx.save();
      ctx.globalAlpha = sealCardAlpha;
      ctx.fillStyle = "rgba(10, 14, 22, 0.87)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.30)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(cardX, sCardY, cardW, sCardH, 20);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 32px "IBM Plex Mono", monospace';
      ctx.fillStyle =
        s7Seal6236Pulse > 0.02
          ? lerpColorHex("#F8FAFC", "#FDE68A", s7Seal6236Pulse)
          : "#F8FAFC";
      ctx.fillText("6236 AYET MÜHRÜ", cx, sCardY + 46);

      // İlk 57 Sure: 2938   +   İkinci 57 Sure: 3298
      const eqY = sCardY + 102;
      ctx.font = '700 30px "IBM Plex Mono", monospace';
      const leftStr = "İlk 57 Sure: 2938";
      const sepStr = "  +  ";
      const rightStr = "İkinci 57 Sure: 3298";
      const wLeft = ctx.measureText(leftStr).width;
      const wSep = ctx.measureText(sepStr).width;
      const wRight = ctx.measureText(rightStr).width;
      const totalEqW = wLeft + wSep + wRight;
      const startEqX = cx - totalEqW / 2;

      if (show2938Row > 0.01) {
        ctx.save();
        ctx.globalAlpha = sealCardAlpha * show2938Row;
        ctx.translate(startEqX + wLeft / 2, eqY);
        const scL = 1 + 0.10 * s7Seal2938Pulse;
        if (scL !== 1) ctx.scale(scL, scL);
        ctx.fillStyle = SEKAR_COLORS.orange2938Light;
        ctx.fillText(leftStr, 0, 0);
        ctx.restore();
      }
      if (show3298Row > 0.01) {
        ctx.save();
        ctx.globalAlpha = sealCardAlpha * show3298Row;
        ctx.fillStyle = "#94A3B8";
        ctx.fillText(sepStr, startEqX + wLeft + wSep / 2, eqY);
        ctx.translate(startEqX + wLeft + wSep + wRight / 2, eqY);
        const scR = 1 + 0.10 * s7Seal3298Pulse;
        if (scR !== 1) ctx.scale(scR, scR);
        ctx.fillStyle = SEKAR_COLORS.blue3298Light;
        ctx.fillText(rightStr, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }
  }

  // --- SEKAR ALTINDA İKİ AYRI ŞEFFAF (%13 GEÇİRGENLİK) AYET KARTI ---

  // Yardımcı: Sure başlığını ayet metninin altında çizip yalnızca sure adını büyütüp küçültür, her sayıyı bağımsız parlatır ve koordinatlarını döndürür
  const drawBottomSurahTitle = (
    prefixStr: string,
    parts: { text: string; isNum: boolean; pulse?: number }[],
    centerY: number,
    fontPx: number,
    alpha: number,
    titleScalePulse: number,
    numGlowHex: string
  ): Record<string, { x: number; y: number }> => {
    const partCoords: Record<string, { x: number; y: number }> = {};
    if (alpha <= 0.01) return partCoords;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, centerY);
    const titleScale = 1 + 0.16 * titleScalePulse;
    if (titleScale !== 1) ctx.scale(titleScale, titleScale);

    ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    const prefixW = ctx.measureText(prefixStr).width;
    const partWidths = parts.map((pt) => ctx.measureText(pt.text).width);
    const totalW = prefixW + partWidths.reduce((s, w) => s + w, 0);
    let cursorX = -totalW / 2;

    // Sure adı (yalnızca büyütülüp küçültülür)
    ctx.fillStyle = "#E2E8F0";
    ctx.fillText(prefixStr, cursorX, 0);
    cursorX += prefixW;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const ptPulse = part.pulse ?? titleScalePulse;
      if (part.isNum) {
        partCoords[part.text] = {
          x: cx + (cursorX + partWidths[i] / 2) * titleScale,
          y: centerY,
        };
      }
      ctx.save();
      if (part.isNum && ptPulse > 0.01) {
        ctx.shadowColor = "rgba(255, 255, 255, 0.96)";
        ctx.shadowBlur = 22 * ptPulse;
        ctx.fillStyle = lerpColorHex(numGlowHex, "#FFFFFF", 0.92 * ptPulse);
      } else {
        ctx.fillStyle = part.isNum ? numGlowHex : "#94A3B8";
      }
      ctx.fillText(part.text, cursorX, 0);
      ctx.restore();
      cursorX += partWidths[i];
    }
    ctx.restore();
    return partCoords;
  };

  const alaVerseNumCoords: Record<string, { x: number; y: number }> = {};
  const alaFatirExitFade =
    hasClosingSegments && p >= closingStartP - 0.45 / effectiveSceneDur
      ? 1 -
        easeInOutCubic(
          clamp01(
            (p - (closingStartP - 0.45 / effectiveSceneDur)) /
              Math.max(0.004, 0.65 / effectiveSceneDur)
          )
        )
      : 1;

  // KART 1: Âlâ Suresi 18 ve 19 ("Ve işte size ... Âlâ Suresi'nin on sekiz ve on dokuzuncu ayetleri:" -> "Bunlar...")
  if (p >= segAla.startProgress && alaFatirExitFade > 0.01) {
    const alaCardShowR = clamp01(rAlaBunlar - 0.05);
    const alaCardAlpha =
      easeOutCubic(clamp01((pAla - alaCardShowR) / 0.06)) * alaFatirExitFade;
    if (alaCardAlpha > 0.01) {
      const card1Y = 1214;
      const card1H = 222;

      ctx.save();
      ctx.globalAlpha = alaCardAlpha;
      // %13 geçirgenlikli şeffaf kart (%87 opaklık)
      ctx.fillStyle = "rgba(10, 14, 22, 0.87)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.30)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(cardX, card1Y, cardW, card1H, 20);
      ctx.fill();
      ctx.stroke();

      const textStartX = cardX + 44;
      const alaMaxW = cardW - 88;
      const line18Num = "18 - ";
      const line18Body = "Bunlar, önceki sayfalarda da vardır.";
      const line19Num = "19 - ";
      const line19Body = "İbrahim ve Musa'nın sayfalarında.";

      let alaFontPx = 40;
      while (alaFontPx > 28) {
        ctx.font = `700 ${alaFontPx + 6}px "IBM Plex Mono", monospace`;
        const wNum = ctx.measureText(line18Num).width;
        ctx.font = `600 ${alaFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
        const w18 = wNum + ctx.measureText(`${line18Body}│`).width;
        const w19 = wNum + ctx.measureText(`${line19Body}│`).width;
        if (w18 <= alaMaxW && w19 <= alaMaxW) break;
        alaFontPx -= 1;
      }

      const FINAL_ORANGE = "#F97316";

      const drawInlineNumberedVerseLine = (
        numKey: string,
        numPrefix: string,
        bodyText: string,
        yPos: number,
        typeT: number,
        numColor: string,
        pulseAmt: number,
        highlightPhrase?: string
      ) => {
        if (typeT <= 0.01) return;
        const fullStr = `${numPrefix}${bodyText}`;
        const visChars = Math.max(1, Math.ceil(fullStr.length * typeT));
        const showCursor = typeT < 0.99;

        const visPrefix = fullStr.slice(0, Math.min(visChars, numPrefix.length));
        const visBody =
          visChars > numPrefix.length
            ? fullStr.slice(numPrefix.length, visChars)
            : "";

        ctx.save();
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${alaFontPx + 6}px "IBM Plex Mono", monospace`;
        const numOnlyW = ctx.measureText(numKey).width;
        const prefixW = ctx.measureText(numPrefix).width;
        alaVerseNumCoords[numKey] = {
          x: textStartX + numOnlyW / 2,
          y: yPos,
        };

        const visNumStr = visPrefix.slice(0, numKey.length);
        const visDashStr = visPrefix.slice(numKey.length);
        if (visNumStr) {
          ctx.save();
          ctx.translate(textStartX + numOnlyW / 2, yPos);
          if (pulseAmt > 0.01) {
            const s = 1 + 0.30 * pulseAmt;
            ctx.scale(s, s);
            ctx.shadowColor = "rgba(255, 255, 255, 0.96)";
            ctx.shadowBlur = 22 * pulseAmt;
            ctx.fillStyle = lerpColorHex(numColor, "#FFFFFF", 0.90 * pulseAmt);
          } else {
            ctx.fillStyle = numColor;
          }
          ctx.textAlign = "center";
          ctx.fillText(visNumStr, 0, 0);
          ctx.restore();
        }
        if (visDashStr || (showCursor && visChars <= numPrefix.length)) {
          ctx.fillStyle = numColor;
          ctx.fillText(
            visDashStr + (showCursor && visChars <= numPrefix.length ? "│" : ""),
            textStartX + numOnlyW,
            yPos
          );
        }
        ctx.restore();

        if (visChars > numPrefix.length) {
          ctx.save();
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.font = `600 ${alaFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;

          const hlStart = highlightPhrase ? bodyText.indexOf(highlightPhrase) : -1;
          const hlEnd = hlStart >= 0 && highlightPhrase ? hlStart + highlightPhrase.length : -1;
          const typedBodyLen = visBody.length;
          const ovStart = hlStart >= 0 ? Math.min(typedBodyLen, hlStart) : 0;
          const ovEnd = hlEnd >= 0 ? Math.min(typedBodyLen, hlEnd) : 0;

          if (hlStart >= 0 && ovEnd > ovStart) {
            const before = visBody.slice(0, ovStart);
            const target = visBody.slice(ovStart, ovEnd);
            const after = visBody.slice(ovEnd) + (showCursor ? "│" : "");
            let curX = textStartX + prefixW;

            if (before) {
              ctx.fillStyle = "#CBD5E1";
              ctx.fillText(before, curX, yPos);
              curX += ctx.measureText(before).width;
            }
            ctx.fillStyle = FINAL_ORANGE;
            ctx.fillText(target, curX, yPos);
            curX += ctx.measureText(target).width;
            if (after) {
              ctx.fillStyle = "#CBD5E1";
              ctx.fillText(after, curX, yPos);
            }
          } else {
            ctx.fillStyle = "#CBD5E1";
            ctx.fillText(
              visBody + (showCursor ? "│" : ""),
              textStartX + prefixW,
              yPos
            );
          }
          ctx.restore();
        }
      };

      // Sure Başlığı ve ayırıcı çizgi kartın başında ("Âlâ Suresi 18 ve 19" — başlıktaki numaralar efektlenmez)
      const alaTitleY = card1Y + 46;
      const alaDividerY = card1Y + 88;
      drawBottomSurahTitle(
        "Âlâ Suresi ",
        [
          { text: "18", isNum: true, pulse: 0 },
          { text: " ve ", isNum: false, pulse: 0 },
          { text: "19", isNum: true, pulse: 0 },
        ],
        alaTitleY,
        60,
        alaCardAlpha,
        0,
        FINAL_ORANGE
      );

      ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cardX + 36, alaDividerY);
      ctx.lineTo(cardX + cardW - 36, alaDividerY);
      ctx.stroke();

      const type18T = clamp01(
        (pAla - rAlaBunlar) / Math.max(0.08, rAlaIbrahim - rAlaBunlar)
      );
      const type19T = clamp01(
        (pAla - rAlaIbrahim) / Math.max(0.08, rAlaSayfaEnd - rAlaIbrahim)
      );

      drawInlineNumberedVerseLine(
        "18",
        line18Num,
        line18Body,
        card1Y + 128,
        type18T,
        FINAL_ORANGE,
        ala18PulseT,
        "önceki sayfalarda"
      );
      drawInlineNumberedVerseLine(
        "19",
        line19Num,
        line19Body,
        card1Y + 182,
        type19T,
        FINAL_ORANGE,
        ala19PulseT,
        "İbrahim ve Musa'nın"
      );

      ctx.restore();
    }
  }

  // Ala 18 & 19 ayet önündeki numaraların parlayan kopyaları 0,5 sn arayla Sekar'daki parlayan 18 ve 19 üzerine uçup söner
  const drawFlyingAlaIndexCopy = (
    numStr: string,
    flyRaw: number,
    srcPos: { x: number; y: number } | undefined,
    dstPos: { x: number; y: number } | undefined,
    dstShiftX: number
  ) => {
    if (flyRaw <= 0.005 || flyRaw >= 0.995 || !srcPos || !dstPos) return;
    const moveT = easeInOutCubic(flyRaw);
    const appear = easeOutCubic(clamp01(flyRaw / 0.14));
    const fadeOut = 1 - easeInOutCubic(clamp01((flyRaw - 0.72) / 0.28));
    const flyAlpha = appear * fadeOut;
    if (flyAlpha <= 0.02) return;

    const curX = lerp(srcPos.x, dstPos.x + dstShiftX, moveT);
    const curY = lerp(srcPos.y, dstPos.y, moveT);
    const fontPx = lerp(46, 58, moveT);

    ctx.save();
    ctx.globalAlpha = flyAlpha;
    const haloR = lerp(48, 66, moveT);
    const halo = ctx.createRadialGradient(curX, curY, 4, curX, curY, haloR);
    halo.addColorStop(0, `rgba(255, 255, 255, ${0.85 * flyAlpha})`);
    halo.addColorStop(0.45, `rgba(249, 115, 22, ${0.50 * flyAlpha})`);
    halo.addColorStop(1, "rgba(249, 115, 22, 0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(curX, curY, haloR, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(251, 146, 60, 0.90)";
    ctx.shadowBlur = 24;
    ctx.fillStyle = "#FFFFFF";
    ctx.font = `700 ${Math.round(fontPx)}px "IBM Plex Mono", monospace`;
    ctx.fillText(numStr, curX, curY);
    ctx.restore();
  };

  if (stripLayout) {
    drawFlyingAlaIndexCopy(
      "18",
      fly18Raw,
      alaVerseNumCoords["18"],
      stripLayout.indexCoords[18],
      -16 * ala18PulseT
    );
    drawFlyingAlaIndexCopy(
      "19",
      fly19Raw,
      alaVerseNumCoords["19"],
      stripLayout.indexCoords[19],
      16 * ala19PulseT
    );
  }

  // KART 2: Fatır 31 ("Ve bu sayının kendinden önceki kitapları tasdik edici özelliğinin anlatıldığı otuzbir numaralı bir ayet." -> ayet metni -> "Fatır otuz bir.")
  const fatirVerseNumCoords: Record<string, { x: number; y: number }> = {};
  let card2BottomY = 1666;

  if (hasFatirSeg && p >= segFatir.startProgress && alaFatirExitFade > 0.01) {
    const fatirCardShowR = clamp01(rFatirQuoteStart - 0.05);
    const fatirCardAlpha =
      easeOutCubic(clamp01((pFatir - fatirCardShowR) / 0.06)) * alaFatirExitFade;
    if (fatirCardAlpha > 0.01) {
      const card2Y = 1458;
      const textStartX = cardX + 44;
      const textMaxW = cardW - 88;
      const fatirFirstSentence =
        "Kendinden öncekileri tasdik edici olarak sana kitaptan vahyettiğimiz, gerçeğin ta kendisidir.";
      const fatirBottomLine = "Şüphesiz Allah, haber alandır, görendir.";
      const fatirNumStr = "31";
      const fatirPrefix = "31 - ";
      const fatirBody = `${fatirFirstSentence} ${fatirBottomLine}`;

      let fatirFontPx = 34;
      ctx.save();
      while (fatirFontPx > 28) {
        ctx.font = `600 ${fatirFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
        if (ctx.measureText(fatirBottomLine).width <= textMaxW - 14) break;
        fatirFontPx -= 1;
      }
      const fatirLineH = Math.round(fatirFontPx * 1.3);

      ctx.font = `700 ${fatirFontPx + 6}px "IBM Plex Mono", monospace`;
      const fatirNumOnlyW = ctx.measureText(fatirNumStr).width;
      const fatirPrefixW = ctx.measureText(fatirPrefix).width;

      ctx.font = `600 ${fatirFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
      const fatirProtected = fatirFirstSentence.replace(
        "gerçeğin ta kendisidir.",
        "gerçeğin\u00A0ta\u00A0kendisidir."
      );
      const fatirWords = fatirProtected
        .split(/ +/)
        .filter(Boolean)
        .map((w) => w.replace(/\u00A0/g, " "));
      const wrappedFatir: string[] = [];
      let curLine = "";
      for (const word of fatirWords) {
        const availW = wrappedFatir.length === 0 ? textMaxW - fatirPrefixW : textMaxW;
        const cand = curLine ? `${curLine} ${word}` : word;
        if (ctx.measureText(cand).width > availW && curLine) {
          wrappedFatir.push(curLine);
          curLine = word;
        } else {
          curLine = cand;
        }
      }
      if (curLine) wrappedFatir.push(curLine);
      wrappedFatir.push(fatirBottomLine);

      const titleY = card2Y + 48;
      const dividerY = card2Y + 92;
      const firstTextY = dividerY + 44;
      const lastTextY = firstTextY + (Math.max(1, wrappedFatir.length) - 1) * fatirLineH;
      const card2H = lastTextY - card2Y + 38;
      card2BottomY = card2Y + card2H;

      fatirVerseNumCoords["31"] = {
        x: textStartX + fatirNumOnlyW / 2,
        y: firstTextY,
      };

      ctx.globalAlpha = fatirCardAlpha;
      // %13 geçirgenlikli şeffaf kart (%87 opaklık)
      ctx.fillStyle = "rgba(10, 14, 22, 0.87)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.30)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(cardX, card2Y, cardW, card2H, 20);
      ctx.fill();
      ctx.stroke();

      // Sure Başlığı ve ayırıcı çizgi kartın başında ("Fatır 31" — başlıktaki 31 efektlenmez)
      drawBottomSurahTitle(
        "Fatır ",
        [{ text: "31", isNum: true, pulse: 0 }],
        titleY,
        63,
        fatirCardAlpha,
        0,
        "#F97316"
      );

      ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cardX + 36, dividerY);
      ctx.lineTo(cardX + cardW - 36, dividerY);
      ctx.stroke();

      const totalFatirChars =
        fatirPrefix.length + wrappedFatir.reduce((sum, ln) => sum + ln.length, 0);
      const typeFatirT = clamp01(
        (pFatir - rFatirQuoteStart) / Math.max(0.25, rFatirQuoteEnd - rFatirQuoteStart)
      );
      const targetChars = Math.max(1, Math.ceil(totalFatirChars * typeFatirT));

      if (typeFatirT > 0.01) {
        const prefixChars = Math.min(targetChars, fatirPrefix.length);
        const showPrefixCursor = typeFatirT < 0.99 && targetChars <= fatirPrefix.length;
        const visPrefix = fatirPrefix.slice(0, prefixChars);
        const visNumStr = visPrefix.slice(0, fatirNumStr.length);
        const visDashStr = visPrefix.slice(fatirNumStr.length);

        ctx.save();
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${fatirFontPx + 6}px "IBM Plex Mono", monospace`;
        if (visNumStr) {
          ctx.save();
          ctx.translate(textStartX + fatirNumOnlyW / 2, firstTextY);
          if (fatirPulseT > 0.01) {
            const s = 1 + 0.30 * fatirPulseT;
            ctx.scale(s, s);
            ctx.shadowColor = "rgba(255, 255, 255, 0.96)";
            ctx.shadowBlur = 22 * fatirPulseT;
            ctx.fillStyle = lerpColorHex("#F97316", "#FFFFFF", 0.92 * fatirPulseT);
          } else {
            ctx.fillStyle = "#F97316";
          }
          ctx.textAlign = "center";
          ctx.fillText(visNumStr, 0, 0);
          ctx.restore();
        }
        if (visDashStr || showPrefixCursor) {
          ctx.fillStyle = "#F97316";
          ctx.fillText(
            visDashStr + (showPrefixCursor ? "│" : ""),
            textStartX + fatirNumOnlyW,
            firstTextY
          );
        }
        ctx.restore();

        let remaining = Math.max(0, targetChars - fatirPrefix.length);
        if (remaining > 0) {
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.font = `600 ${fatirFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;

          const fatirHlPhrase = "gerçeğin ta kendisidir";
          const fatirHlStart = fatirBody.indexOf(fatirHlPhrase);
          const fatirHlEnd = fatirHlStart >= 0 ? fatirHlStart + fatirHlPhrase.length : -1;
          let searchOffset = 0;

          for (let lIdx = 0; lIdx < wrappedFatir.length && remaining > 0; lIdx++) {
            const lineStr = wrappedFatir[lIdx];
            const foundAt = fatirBody.indexOf(lineStr, searchOffset);
            const lineBodyStart = foundAt >= 0 ? foundAt : searchOffset;
            searchOffset = lineBodyStart + lineStr.length;

            const take = Math.min(lineStr.length, remaining);
            remaining -= take;
            const isActiveTypingLine =
              typeFatirT < 0.99 &&
              (remaining === 0 || lIdx === wrappedFatir.length - 1);
            const visLine = lineStr.slice(0, take);
            const lineX = lIdx === 0 ? textStartX + fatirPrefixW : textStartX;
            const lineY = firstTextY + lIdx * fatirLineH;

            const ovStart =
              fatirHlStart >= 0 ? Math.max(0, Math.min(take, fatirHlStart - lineBodyStart)) : 0;
            const ovEnd =
              fatirHlEnd >= 0 ? Math.max(0, Math.min(take, fatirHlEnd - lineBodyStart)) : 0;

            if (fatirHlStart >= 0 && ovEnd > ovStart) {
              const before = visLine.slice(0, ovStart);
              const target = visLine.slice(ovStart, ovEnd);
              const after = visLine.slice(ovEnd) + (isActiveTypingLine ? "│" : "");
              let curX = lineX;

              if (before) {
                ctx.fillStyle = "#CBD5E1";
                ctx.fillText(before, curX, lineY);
                curX += ctx.measureText(before).width;
              }
              ctx.fillStyle = "#F97316";
              ctx.fillText(target, curX, lineY);
              curX += ctx.measureText(target).width;
              if (after) {
                ctx.fillStyle = "#CBD5E1";
                ctx.fillText(after, curX, lineY);
              }
            } else {
              ctx.fillStyle = "#CBD5E1";
              ctx.fillText(visLine + (isActiveTypingLine ? "│" : ""), lineX, lineY);
            }
          }
        }
      }

      ctx.restore();
    }
  }

  // Fatır ayeti önündeki "31" rakamı efektlenirken kopyası Sekar'daki "31" üzerine kayıp sönümlenir
  if (hasFatirSeg && stripLayout && p >= fatirPulseStart && p <= fatirPulseEnd) {
    const fatirFlyDurP = Math.min(
      0.95 / effectiveSceneDur,
      Math.max(0.005, (fatirPulseEnd - fatirPulseStart) * 0.72)
    );
    const fatirFlyRaw = clamp01((p - fatirPulseStart) / fatirFlyDurP);
    const src31 = fatirVerseNumCoords["31"];
    const dst31 = stripLayout.pairCoords[0];
    if (fatirFlyRaw > 0.01 && fatirFlyRaw < 0.99 && src31 && dst31) {
      const moveT = easeInOutCubic(fatirFlyRaw);
      const appear = easeOutCubic(clamp01(fatirFlyRaw / 0.16));
      const fadeOut = 1 - easeInOutCubic(clamp01((fatirFlyRaw - 0.72) / 0.28));
      const flyAlpha = appear * fadeOut;
      if (flyAlpha > 0.02) {
        const curX = lerp(src31.x, dst31.x, moveT);
        const curY = lerp(src31.y, dst31.y, moveT);
        const fontPx = lerp(40, 58, moveT);

        ctx.save();
        ctx.globalAlpha = flyAlpha;
        const haloR = lerp(42, 54, moveT);
        const halo = ctx.createRadialGradient(curX, curY, 4, curX, curY, haloR);
        halo.addColorStop(0, `rgba(255, 255, 255, ${0.38 * flyAlpha})`);
        halo.addColorStop(0.45, `rgba(96, 165, 250, ${0.20 * flyAlpha})`);
        halo.addColorStop(1, "rgba(37, 99, 235, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(curX, curY, haloR, 0, Math.PI * 2);
        ctx.fill();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.shadowColor = "rgba(96, 165, 250, 0.50)";
        ctx.shadowBlur = 10;
        ctx.fillStyle = lerpColorHex("#F97316", "#60A5FA", moveT);
        ctx.font = `700 ${Math.round(fontPx)}px "IBM Plex Mono", monospace`;
        ctx.fillText("31", curX, curY);
        ctx.restore();
      }
    }
  }

  ctx.restore(); // Sahne 07 kamera dönüşümü bitti

  ctx.restore();
}

// ============================================================================
// SAHNE 08 – 10: %5 Çember Fonu (Sekar'ın Altında) + Üstte 18 Basamaklı Sekar
//              + Büyük Okunaklı Kompakt Kartlar + Işıklı Sayı/Kelime Vurguları
// ============================================================================
function drawSekarTopVerseStudyScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  cx: number,
  _cy: number,
  p: number,
  visualPreset:
    | "sekar-top-tasdik-bakara"
    | "sekar-top-fevkaha-value"
    | "sekar-top-belief-outro",
  globalTime: number,
  segmentTimings?: RenderSegmentTiming[],
  sceneDurationSec = 60
) {
  ctx.save();

  const effectiveSceneDur = sceneDurationSec > 0 ? sceneDurationSec : 60;
  const isScene8 = visualPreset === "sekar-top-tasdik-bakara";
  const transT = isScene8
    ? easeInOutCubic(clamp01((p * effectiveSceneDur) / 0.90))
    : 1;

  // Segment yardımcıları
  const findSeg = (phase: string, defStart: number, defEnd: number): RenderSegmentTiming => {
    const found = segmentTimings?.find((s) => s.visualPhase === phase);
    if (found) return found;
    return {
      kind: "narrator",
      text: "",
      visualPhase: phase,
      startProgress: defStart,
      endProgress: defEnd,
      wordTimings: [],
    };
  };

  const speakPulse = (val: number, start: number, end: number) =>
    val >= start && val <= end
      ? Math.sin(Math.PI * clamp01((val - start) / Math.max(0.001, end - start)))
      : 0;

  const LIGHT_GRAY = "#CBD5E1";
  const MUTED_GRAY = "#94A3B8";
  const ACCENT_ORANGE = "#F97316";
  const ACCENT_BLUE = "#60A5FA";

  const wordStartRatio = (
    seg: RenderSegmentTiming,
    targets: (string | string[])[],
    fallback: number,
    minIdx = 0
  ) => {
    const wt = seg.wordTimings?.length
      ? seg.wordTimings
      : buildEstimatedWordTimings(seg.text ? normalizeNumbersForTts(seg.text) : undefined);
    const r = findWordSequenceRatioInTimings(wt, targets, fallback, minIdx, false);
    return seg.startProgress + (seg.endProgress - seg.startProgress) * clamp01(r);
  };

  const pulseAroundWord = (
    seg: RenderSegmentTiming,
    targets: (string | string[])[],
    fallback: number,
    minIdx = 0,
    durSec = 1.55
  ) => {
    const centerP = wordStartRatio(seg, targets, fallback, minIdx);
    const halfP = Math.max(0.004, (durSec * 0.5) / effectiveSceneDur);
    return speakPulse(p, centerP - halfP * 0.35, centerP + halfP * 1.15);
  };

  let topQuestionPulse = 0;
  let pair31Pulse = 0;
  let pair26Pulse = 0;
  let sekarTypewriterSweep = -1;
  let card31Pulse = 0;
  let card26Pulse = 0;
  let cardSivriPulse = 0;
  let cardDahaBuyukPulse = 0;
  let cardFevkahaPulse = 0;

  if (visualPreset === "sekar-top-tasdik-bakara") {
    const segFatir = findSeg("s8-fatir-31", 0.0, 0.380);
    const segBakIntro = findSeg("s8-bakara-26-intro", 0.380, 0.578);
    const segBakVerse = findSeg("s8-bakara-26-verse", 0.578, 1.0);

    if (p < segBakIntro.startProgress) {
      pair31Pulse = Math.max(
        pulseAroundWord(segFatir, [["otuz", "bir"], "otuzbir", "31"], 0.24, 2, 1.6),
        pulseAroundWord(segFatir, ["fatır", "fatir", ["otuz", "bir"]], 0.88, 12, 1.7)
      );
    } else if (p < segBakVerse.startProgress) {
      pair31Pulse = pulseAroundWord(segBakIntro, [["iki", "ayetten"], "iki"], 0.35, 3, 1.3) * 0.55;
      pair26Pulse = pulseAroundWord(
        segBakIntro,
        [["yirmi", "altıncı"], ["yirmi", "alti"], "bakara", "26"],
        0.58,
        6,
        1.65
      );
    } else {
      const start26P =
        speakPulse(p, segBakVerse.startProgress, segBakVerse.startProgress + 1.4 / effectiveSceneDur) *
        0.65;
      const end26P = pulseAroundWord(
        segBakVerse,
        [["bakara", "yirmi"], ["yirmi", "altı"], "26"],
        0.90,
        16,
        1.75
      );
      pair26Pulse = Math.max(start26P, end26P);
    }
  } else if (visualPreset === "sekar-top-fevkaha-value") {
    const segFevk = findSeg("s9-bakara-fevkaha", 0.0, 0.566);
    const segPv = findSeg("s9-sekar-place-value", 0.566, 1.0);

    if (p < segPv.startProgress) {
      const p26A = pulseAroundWord(segFevk, ["26", ["yirmi", "altı"]], 0.05, 0, 1.6);
      const pSivri = pulseAroundWord(segFevk, [["çok", "küçük"], "küçük", "örnek"], 0.14, 2, 1.6);
      const pFevkW = pulseAroundWord(segFevk, ["fevkahaa", "fevkaha", "fevk"], 0.46, 12, 1.75);
      const pDahaBuyuk = Math.max(
        pulseAroundWord(segFevk, [["bundan", "daha", "üstün"], ["daha", "üstün"], ["daha", "ustun"]], 0.23, 5, 1.55),
        pulseAroundWord(segFevk, [["ondan", "daha", "büyük"], ["daha", "büyük"], ["daha", "buyuk"]], 0.56, 22, 1.65),
        pulseAroundWord(segFevk, [["ondan", "daha", "üstün"], ["ondan", "daha", "ustun"]], 0.65, 28, 1.65),
        pulseAroundWord(
          segFevk,
          [["en", "iyisini"], ["en", "üstününü"], ["en", "ustununu"], "fevkalâde", "fevkalade"],
          0.85,
          36,
          1.75
        )
      );
      pair26Pulse = p26A;
      card26Pulse = p26A;
      cardSivriPulse = pSivri;
      cardFevkahaPulse = pFevkW;
      cardDahaBuyukPulse = pDahaBuyuk;
      pair31Pulse = Math.max(pFevkW, pDahaBuyuk) * 0.72;
      card31Pulse = pair31Pulse;
    } else {
      const p31A = pulseAroundWord(segPv, [["otuz", "bir"], "otuzbir", "31"], 0.20, 2, 1.8);
      const p26A = pulseAroundWord(segPv, [["yirmi", "altı"], "yirmialtı", "26"], 0.38, 5, 1.8);
      const pTrilyon = pulseAroundWord(
        segPv,
        ["trilyonlarca", ["daha", "büyük"]],
        0.54,
        7,
        1.8
      );
      const pIlkSon = pulseAroundWord(
        segPv,
        [["ilk", "ve", "son"], "basamaklarını", "basamaklarini"],
        0.80,
        11,
        1.85
      );
      pair31Pulse = Math.max(p31A, pIlkSon);
      pair26Pulse = Math.max(p26A, pIlkSon);
      card31Pulse = pair31Pulse;
      card26Pulse = pair26Pulse;
      cardDahaBuyukPulse = pTrilyon;
    }
  } else {
    const segBeliefB = findSeg("s10-belief-bakara-26", 0.0, 0.157259);
    const segBeliefM = findSeg("s10-belief-muddessir-fatir", 0.163077, 0.331078);
    const segBeliefMEk1 = findSeg("s10-belief-muddessir-fatir-ek-1", 0.339134, 0.464812);
    const segBeliefMEk2 = findSeg("s10-belief-muddessir-fatir-ek-2", 0.470183, 0.673631);
    const segGuid = findSeg("s10-guidance-misguidance", 0.679002, 0.904793);
    const segOut = findSeg("s10-disbelievers-outro", 0.912849, 0.974936);

    if (p < segBeliefM.startProgress) {
      pair26Pulse = pulseAroundWord(
        segBeliefB,
        [["bakara", "yirmi"], ["yirmi", "altıda"], "26"],
        0.08,
        0,
        1.65
      );
      const beliefBWords = segBeliefB.wordTimings?.length
        ? segBeliefB.wordTimings
        : buildEstimatedWordTimings(segBeliefB.text);
      const rSweepStart = findWordSequenceRatioInTimings(
        beliefBWords,
        [
          ["bunun", "rablerinden"],
          ["rablerinden", "gelen", "matematiksel"],
          ["matematiksel", "bir", "kanıt"],
          ["bunun", "kitap"],
          ["kitap", "üzerindeki"],
        ],
        0.60,
        22,
        false
      );
      const rSweepEnd = findWordSequenceRatioInTimings(
        beliefBWords,
        ["deniliyor", ["mutmain", "olurlar"], "mutmain", "yatışır", ["düşmezler", "deniliyor"], "düşmezler"],
        0.97,
        30,
        true
      );
      const sweepStartP =
        segBeliefB.startProgress +
        (segBeliefB.endProgress - segBeliefB.startProgress) * clamp01(rSweepStart);
      const sweepEndP =
        segBeliefB.startProgress +
        (segBeliefB.endProgress - segBeliefB.startProgress) * clamp01(rSweepEnd);
      if (p >= sweepStartP && p <= sweepEndP) {
        sekarTypewriterSweep = clamp01(
          (p - sweepStartP) / Math.max(0.01, sweepEndP - sweepStartP)
        );
      }
    } else if (p < segBeliefMEk1.startProgress) {
      const pMud = pulseAroundWord(
        segBeliefM,
        [["müddessir", "otuz"], ["otuz", "birde"], "müddessir"],
        0.09,
        2,
        1.65
      );
      const pSekar = pulseAroundWord(segBeliefM, ["sekar'ın", "sekarin", "sekar"], 0.23, 8, 1.55) * 0.72;
      const pBak = pulseAroundWord(
        segBeliefM,
        [["bakara", "yirmi", "altı"], ["bakara", "26"], "bakara"],
        0.87,
        35,
        1.6
      );
      pair31Pulse = Math.max(pMud, pSekar);
      pair26Pulse = Math.max(pBak, pSekar);
    } else if (p < segBeliefMEk2.startProgress) {
      const pMudEk1 = pulseAroundWord(
        segBeliefMEk1,
        [["müddessir", "otuzbirdeki"], "otuzbirdeki", "müddessir"],
        0.04,
        0,
        1.6
      );
      const pSekarEk1 = pulseAroundWord(segBeliefMEk1, ["sekar'ın", "sekarin", "sekar"], 0.61, 13, 1.65) * 0.85;
      pair31Pulse = Math.max(pMudEk1, pSekarEk1);
      pair26Pulse = pSekarEk1;
    } else if (p < segGuid.startProgress) {
      const pFat1 = pulseAroundWord(
        segBeliefMEk2,
        [["fatır", "otuz"], "fatır", "fatir"],
        0.02,
        0,
        1.65
      );
      const pFat2 = pulseAroundWord(
        segBeliefMEk2,
        ["otuzbirinci", ["otuz", "birinci"], "fatır"],
        0.50,
        20,
        1.65
      );
      pair31Pulse = Math.max(pFat1, pFat2);
    } else if (p < segOut.startProgress) {
      pair26Pulse = pulseAroundWord(
        segGuid,
        [["bakara", "yirmi"], ["yirmi", "altıda"], "26"],
        0.06,
        0,
        1.65
      );
      pair31Pulse = pulseAroundWord(
        segGuid,
        [["müddessir", "otuz"], ["otuz", "birde"]],
        0.36,
        6,
        1.65
      );
    } else {
      topQuestionPulse = pulseAroundWord(
        segOut,
        [["allah", "bu", "örnekle"], "örnekle", "ornekle", "istedi"],
        0.25,
        1,
        1.95
      );
      const twin = topQuestionPulse * 0.72;
      pair31Pulse = twin;
      pair26Pulse = twin;
    }
  }

  // 1. En üstteki sabit 31 ... "Allah bu örnekle ne demek istedi?" ... 26 göstergesi & divider
  drawWaitingTop3126(ctx, cx, 0.96, 0.96, width, topQuestionPulse);

  // 2. Arka plan çemberi: Sekar şeridinin altında kalacak şekilde aşağı kaydırılır ve %5 görünürlükle arka fon olur
  const circleAlpha = isScene8 ? lerp(0.88, 0.045, transT) : 0.045;
  const circleCy = isScene8 ? lerp(616, 980, transT) : 980;
  const outerR = 378;
  const innerR = Math.round(outerR * 0.175);

  if (circleAlpha > 0.005) {
    ctx.save();
    ctx.globalAlpha = circleAlpha;

    ctx.strokeStyle = "#CBD5E1";
    ctx.lineWidth = 5.2;
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, 0, Math.PI * 2);
    ctx.stroke();

    drawCircumference114TicksAndNumbers(
      ctx,
      cx,
      circleCy,
      outerR,
      114,
      0.62,
      false,
      0
    );

    const nineAngle = -Math.PI;
    const spread = 0.52;
    ctx.strokeStyle = "rgba(249, 115, 22, 0.52)";
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, nineAngle, nineAngle + spread, false);
    ctx.stroke();

    ctx.strokeStyle = "rgba(59, 130, 246, 0.52)";
    ctx.beginPath();
    ctx.arc(cx, circleCy, outerR, nineAngle, nineAngle - spread, true);
    ctx.stroke();

    ctx.strokeStyle = "rgba(148, 163, 184, 0.72)";
    ctx.lineWidth = 4.0;
    ctx.beginPath();
    ctx.moveTo(cx - outerR, circleCy);
    ctx.lineTo(cx + outerR, circleCy);
    ctx.stroke();

    ctx.strokeStyle = "#CBD5E1";
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.arc(cx, circleCy, innerR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#CBD5E1";
    ctx.font = '700 26px "IBM Plex Mono", monospace';
    ctx.fillText("360", cx, circleCy + innerR + 24);
    ctx.font = '700 18px "IBM Plex Mono", monospace';
    ctx.fillText("3118", cx, circleCy - 20);
    ctx.font = '700 32px "IBM Plex Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText("2938", cx - innerR - 10, circleCy + 42);
    ctx.textAlign = "left";
    ctx.fillText("3298", cx + innerR + 10, circleCy + 42);

    ctx.restore();
  }

  // 3. Sekar şeridi üst konumda — SADECE İLK 18 RAKAM taşınır ve biraz daha aşağıya konumlanır
  const sekarRowY = isScene8 ? lerp(1078, 290, transT) : 290;
  const boxW21 = 45;
  const boxH21 = 58;
  const gap21 = 4;
  const row21W = 21 * boxW21 + 20 * gap21;
  const centered21X = cx - row21W / 2;

  const boxW18 = 49;
  const boxH18 = 62;
  const gap18 = 5;
  const row18W = 18 * boxW18 + 17 * gap18;
  const centered18X = cx - row18W / 2;

  const activeBoxW = isScene8 ? lerp(boxW21, boxW18, transT) : boxW18;
  const activeBoxH = isScene8 ? lerp(boxH21, boxH18, transT) : boxH18;
  const activeGap = isScene8 ? lerp(gap21, gap18, transT) : gap18;
  const activeOffsetX = isScene8 ? lerp(centered21X, centered18X, transT) : centered18X;
  const show21WhileFading = isScene8 && transT < 0.52;
  const sekarDigitMask = (idx: number) =>
    idx >= 18 ? 1 - easeOutCubic(clamp01(transT / 0.45)) : 1;

  drawConsistentSekarStrip(ctx, {
    totalDigits: show21WhileFading ? 21 : 18,
    boxW: activeBoxW,
    boxH: activeBoxH,
    gap: activeGap,
    rowY: sekarRowY,
    revealCount: show21WhileFading ? 21 : 18,
    panProgress: 0,
    customOffsetX: activeOffsetX,
    clipX: 16,
    clipW: width - 32,
    showIndices: true,
    highlightPairs: true,
    colorProgress: 1,
    repeatTone: "distinct",
    pair31Pulse,
    pair26Pulse,
    digitAlphaMask: isScene8 ? sekarDigitMask : undefined,
    typewriterSweep: sekarTypewriterSweep,
  });

  // Kart metin düzeni ve giriş/çıkış animasyon yardımcıları
  type RichSpan = { text: string; color?: string; bold?: boolean; mono?: boolean };
  type StyledChar = { ch: string; color: string; bold: boolean; mono: boolean };

  const layoutRichLines = (
    spans: RichSpan[],
    maxW: number,
    fontPx: number,
    defaultColor = LIGHT_GRAY
  ): StyledChar[][] => {
    const setStyleFont = (bold: boolean, mono: boolean) => {
      ctx.font = mono
        ? `${bold ? 700 : 600} ${fontPx + 2}px "IBM Plex Mono", monospace`
        : `${bold ? 700 : 600} ${fontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
    };
    const atoms: { isNewline: boolean; isSpace: boolean; chars: StyledChar[]; width: number }[] = [];
    for (const sp of spans) {
      const col = sp.color ?? defaultColor;
      const bold = Boolean(sp.bold);
      const mono = Boolean(sp.mono);
      setStyleFont(bold, mono);
      const isAccentSpan = Boolean(sp.color && sp.color !== defaultColor) && !sp.text.includes("\n");
      if (isAccentSpan && sp.text.trim().length > 0) {
        const spanW = ctx.measureText(sp.text).width;
        const chars: StyledChar[] = [];
        for (const ch of sp.text) {
          chars.push({ ch, color: col, bold, mono });
        }
        atoms.push({ isNewline: false, isSpace: false, chars, width: spanW });
        continue;
      }
      const parts = sp.text.split(/(\n|[ \t]+)/);
      for (const pt of parts) {
        if (!pt) continue;
        if (pt === "\n") {
          atoms.push({ isNewline: true, isSpace: false, chars: [], width: 0 });
        } else {
          const isSpace = /^[ \t]+$/.test(pt);
          const chars: StyledChar[] = [];
          for (const ch of pt) {
            chars.push({ ch, color: col, bold, mono });
          }
          atoms.push({
            isNewline: false,
            isSpace,
            chars,
            width: ctx.measureText(pt).width,
          });
        }
      }
    }

    // Boşluksuz bitişik atomları (örn. renklendirilmiş ifade + noktalama) tek bütün olarak birleştir
    // Kısa son noktalama işaretleri (örn. .", ...") asla tek başına alt satıra düşmesin
    const tokens: { isNewline: boolean; isSpace: boolean; chars: StyledChar[]; width: number }[] = [];
    for (const at of atoms) {
      if (at.isNewline || at.isSpace) {
        tokens.push(at);
        continue;
      }
      const prev = tokens[tokens.length - 1];
      const atomStr = at.chars.map((c) => c.ch).join("");
      const isShortTrailingPunct =
        at.chars.length <= 4 && /^[.,!?;:"'”’…]+$/.test(atomStr);
      if (
        prev &&
        !prev.isNewline &&
        !prev.isSpace &&
        (prev.width + at.width <= maxW || isShortTrailingPunct)
      ) {
        prev.chars.push(...at.chars);
        prev.width += at.width;
      } else {
        tokens.push({ ...at, chars: [...at.chars] });
      }
    }

    const lines: StyledChar[][] = [];
    let curLine: StyledChar[] = [];
    let curW = 0;
    for (const tok of tokens) {
      if (tok.isNewline) {
        lines.push(curLine);
        curLine = [];
        curW = 0;
        continue;
      }
      if (tok.isSpace && curLine.length === 0) continue;
      if (curLine.length > 0 && !tok.isSpace && curW + tok.width > maxW) {
        lines.push(curLine);
        curLine = [...tok.chars];
        curW = tok.width;
      } else {
        curLine.push(...tok.chars);
        curW += tok.width;
      }
    }
    if (curLine.length > 0 || lines.length === 0) {
      lines.push(curLine);
    }
    return lines;
  };

  const drawRichLines = (
    lines: StyledChar[][],
    anchorX: number,
    firstY: number,
    lineH: number,
    fontPx: number,
    revealRatio: number,
    showCursor = false,
    align: "left" | "center" = "left",
    maxFitW?: number
  ) => {
    const totalChars = lines.reduce((s, ln) => s + ln.length, 0);
    if (totalChars <= 0 || revealRatio <= 0.005) return;
    const targetChars = Math.max(1, Math.ceil(totalChars * clamp01(revealRatio)));
    let remaining = targetChars;
    const setStyleFont = (bold: boolean, mono: boolean) => {
      ctx.font = mono
        ? `${bold ? 700 : 600} ${fontPx + 2}px "IBM Plex Mono", monospace`
        : `${bold ? 700 : 600} ${fontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
    };

    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    for (let li = 0; li < lines.length && remaining > 0; li++) {
      const ln = lines[li];
      const take = Math.min(ln.length, remaining);
      remaining -= take;
      const isActiveLine =
        showCursor && revealRatio < 0.99 && (remaining === 0 || li === lines.length - 1);

      let lineTotalW = 0;
      for (let ci = 0; ci < ln.length; ci++) {
        setStyleFont(ln[ci].bold, ln[ci].mono);
        lineTotalW += ctx.measureText(ln[ci].ch).width;
      }
      const fitScaleX =
        maxFitW && lineTotalW > maxFitW ? Math.max(0.84, maxFitW / lineTotalW) : 1;
      let curX = align === "center" ? anchorX - (lineTotalW * fitScaleX) / 2 : anchorX;
      const curY = firstY + li * lineH;

      ctx.save();
      if (fitScaleX < 0.999) {
        ctx.translate(curX, curY);
        ctx.scale(fitScaleX, 1);
        ctx.translate(-curX, -curY);
      }

      let runStart = 0;
      while (runStart < take) {
        const base = ln[runStart];
        let runEnd = runStart + 1;
        while (
          runEnd < take &&
          ln[runEnd].color === base.color &&
          ln[runEnd].bold === base.bold &&
          ln[runEnd].mono === base.mono
        ) {
          runEnd += 1;
        }
        const runStr = ln
          .slice(runStart, runEnd)
          .map((c) => c.ch)
          .join("");
        setStyleFont(base.bold, base.mono);
        ctx.fillStyle = base.color;
        ctx.fillText(runStr, curX, curY);
        curX += ctx.measureText(runStr).width;
        runStart = runEnd;
      }
      if (isActiveLine) {
        ctx.fillStyle = ACCENT_ORANGE;
        ctx.font = `600 ${fontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
        ctx.fillText("│", curX, curY);
      }
      ctx.restore();
    }
    ctx.restore();
  };

  const animatedCardSlot = (
    startP: number,
    endP: number,
    nextStartP: number | undefined,
    holdToSceneEnd = false
  ) => {
    const outEndP = holdToSceneEnd ? 1.05 : nextStartP ?? 1.0;
    const inDur = Math.min(0.55 / effectiveSceneDur, Math.max(0.006, (endP - startP) * 0.30));
    const outDur = Math.min(0.50 / effectiveSceneDur, Math.max(0.005, (outEndP - startP) * 0.25));
    if (p < startP || (!holdToSceneEnd && p > outEndP + 0.002)) {
      return { active: false, alpha: 0, offsetY: 0, scale: 1, localP: 0 };
    }
    const inT = easeOutCubic(clamp01((p - startP) / Math.max(0.003, inDur)));
    const outT =
      !holdToSceneEnd && nextStartP !== undefined && p >= nextStartP - outDur
        ? easeInOutCubic(clamp01((p - (nextStartP - outDur)) / Math.max(0.003, outDur)))
        : 0;
    const alpha = inT * (1 - outT);
    const offsetY = lerp(38, 0, inT) + lerp(0, -34, outT);
    const scale = lerp(0.965, 1.0, inT) * lerp(1.0, 0.97, outT);
    const localP = clamp01((p - startP) / Math.max(0.005, endP - startP));
    return { active: alpha > 0.01, alpha, offsetY, scale, localP };
  };

  const cardW = visualPreset === "sekar-top-belief-outro" ? 1052 : 1032;
  const cardX = cx - cardW / 2;

  const drawCardSurface = (
    x: number,
    y: number,
    w: number,
    h: number,
    borderColor = "rgba(148, 163, 184, 0.28)",
    borderWidth = 2
  ) => {
    ctx.fillStyle = "rgba(10, 14, 22, 0.90)";
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = borderWidth;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 24);
    ctx.fill();
    ctx.stroke();
  };

  type HeaderPart = { text: string; color?: string; pulse?: number };

  const drawCardHeader = (
    titleOrParts: string | HeaderPart[],
    yTop: number,
    xLeft: number,
    w: number,
    fontPx = 63,
    accentTail?: { text: string; color: string; pulse?: number }
  ) => {
    const parts: HeaderPart[] =
      typeof titleOrParts === "string"
        ? accentTail
          ? [{ text: titleOrParts, color: LIGHT_GRAY }, accentTail]
          : [{ text: titleOrParts, color: LIGHT_GRAY }]
        : titleOrParts;

    const titleOffsetY = Math.max(44, Math.round(fontPx * 0.82));
    const dividerOffsetY = Math.max(86, Math.round(fontPx * 1.56));

    ctx.save();
    ctx.font = `700 ${fontPx}px "IBM Plex Mono", monospace`;
    ctx.textBaseline = "middle";
    const widths = parts.map((pt) => ctx.measureText(pt.text).width);
    const totalW = widths.reduce((a, b) => a + b, 0);
    let curX = cx - totalW / 2;

    for (let i = 0; i < parts.length; i++) {
      const pt = parts[i];
      const ptW = widths[i];
      const midX = curX + ptW / 2;
      const ptPulse = pt.pulse ?? 0;
      const baseCol = pt.color ?? LIGHT_GRAY;

      ctx.save();
      ctx.translate(midX, yTop + titleOffsetY);
      if (ptPulse > 0.01) {
        const s = 1 + 0.14 * ptPulse;
        ctx.scale(s, s);
        ctx.shadowColor = "rgba(249, 115, 22, 0.55)";
        ctx.shadowBlur = 14 * ptPulse;
      }
      ctx.textAlign = "center";
      ctx.fillStyle =
        ptPulse > 0.01 ? lerpColorHex(baseCol, "#FFFFFF", ptPulse * 0.65) : baseCol;
      ctx.fillText(pt.text, 0, 0);
      ctx.restore();
      curX += ptW;
    }

    ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(xLeft + 44, yTop + dividerOffsetY);
    ctx.lineTo(xLeft + w - 44, yTop + dividerOffsetY);
    ctx.stroke();
    ctx.restore();
  };

  // =========================================================================
  // SAHNE 08: FATIR 31 & BAKARA 26
  // =========================================================================
  if (visualPreset === "sekar-top-tasdik-bakara") {
    const segFatir = findSeg("s8-fatir-31", 0.0, 0.380);
    const segBakIntro = findSeg("s8-bakara-26-intro", 0.380, 0.578);
    const segBakVerse = findSeg("s8-bakara-26-verse", 0.578, 1.0);

    // KART 1: Fatır 31 (alt fazladan boşluk olmadan kompakt yükseklik; "Şüphesiz Allah, haber alandır, görendir." alt satırda tek satır)
    {
      const fatirWords = segFatir.wordTimings?.length
        ? segFatir.wordTimings
        : buildEstimatedWordTimings(
            segFatir.text ? normalizeNumbersForTts(segFatir.text) : undefined
          );
      const rQuoteStart = findWordSequenceRatioInTimings(
        fatirWords,
        ["kendinden", "öncekileri", "oncekileri"],
        0.34,
        6
      );
      const rQuoteEnd = findWordSequenceRatioInTimings(
        fatirWords,
        ["görendir", "gorendir"],
        0.84,
        12,
        true
      );
      const cardEnterP =
        segFatir.startProgress +
        (segFatir.endProgress - segFatir.startProgress) * Math.max(0.06, rQuoteStart - 0.14);
      const slot = animatedCardSlot(cardEnterP, segFatir.endProgress, segBakIntro.startProgress);

      if (slot.active) {
        const padX = 46;
        const maxCardTextW = cardW - padX * 2;
        const singleBottomLine = "Şüphesiz Allah, haber alandır, görendir.";
        let fontPx = 40;
        ctx.save();
        while (fontPx > 30) {
          ctx.font = `600 ${fontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
          if (ctx.measureText(singleBottomLine).width <= maxCardTextW - 14) break;
          fontPx -= 1;
        }
        ctx.restore();
        const lineH = Math.round(fontPx * 1.4);
        const firstLineYOffset = 150;
        const lines = layoutRichLines(
          [
            { text: "31 - ", color: ACCENT_ORANGE, bold: true, mono: true },
            { text: "Kendinden öncekileri tasdik edici olarak sana kitaptan vahyettiğimiz, " },
            { text: "gerçeğin ta kendisidir", color: ACCENT_ORANGE, bold: true },
            { text: `.\n${singleBottomLine}` },
          ],
          maxCardTextW,
          fontPx,
          LIGHT_GRAY
        );
        const cH =
          firstLineYOffset +
          Math.max(0, lines.length - 1) * lineH +
          Math.ceil(fontPx * 0.5) +
          34;
        const cY = 1040 - cH / 2;

        const quoteStartP =
          segFatir.startProgress + (segFatir.endProgress - segFatir.startProgress) * rQuoteStart;
        const quoteEndP =
          segFatir.startProgress + (segFatir.endProgress - segFatir.startProgress) * rQuoteEnd;
        const typeProg = clamp01((p - quoteStartP) / Math.max(0.05, quoteEndP - quoteStartP));

        ctx.save();
        ctx.globalAlpha = slot.alpha;
        ctx.translate(cx, cY + cH / 2 + slot.offsetY);
        ctx.scale(slot.scale, slot.scale);
        ctx.translate(-cx, -(cY + cH / 2));

        drawCardSurface(cardX, cY, cardW, cH);
        drawCardHeader(
          [
            { text: "Fatır ", color: LIGHT_GRAY },
            { text: "31", color: ACCENT_ORANGE },
          ],
          cY,
          cardX,
          cardW,
          66
        );
        drawRichLines(
          lines,
          cardX + padX,
          cY + firstLineYOffset,
          lineH,
          fontPx,
          Math.max(0.08, typeProg),
          true,
          "left",
          maxCardTextW
        );
        ctx.restore();
      }
    }

    // KART 2: Bakara 26'ya Yakın Bakış
    {
      const slot = animatedCardSlot(
        segBakIntro.startProgress,
        segBakIntro.endProgress,
        segBakVerse.startProgress
      );
      if (slot.active) {
        const bIntroWords = segBakIntro.wordTimings?.length
          ? segBakIntro.wordTimings
          : buildEstimatedWordTimings(segBakIntro.text);
        const rOrnekle = findWordRatioInTimings(bIntroWords, ["örnekle", "ornekle"], 0.16);
        const rTamami = findWordSequenceRatioInTimings(
          bIntroWords,
          [["ayetin", "tamamı"], "tamamı", "tamami"],
          0.76
        );
        const orneklePulse = speakPulse(
          slot.localP,
          Math.max(0.04, rOrnekle - 0.04),
          Math.min(0.65, rOrnekle + 0.16)
        );
        const tamamiA = easeOutCubic(
          clamp01((slot.localP - Math.max(0.55, rTamami - 0.06)) / 0.16)
        );

        const cH = 462;
        const cY = 1040 - cH / 2;

        ctx.save();
        ctx.globalAlpha = slot.alpha;
        ctx.translate(cx, cY + cH / 2 + slot.offsetY);
        ctx.scale(slot.scale, slot.scale);
        ctx.translate(-cx, -(cY + cH / 2));

        drawCardSurface(cardX, cY, cardW, cH);
        drawCardHeader(
          [
            { text: "Bakara ", color: LIGHT_GRAY },
            { text: "26", color: ACCENT_ORANGE },
          ],
          cY,
          cardX,
          cardW,
          66
        );

        const chipW = 290;
        const chipH = 66;
        const leftChipX = cx - 340;
        const rightChipX = cx + 340 - chipW;
        const chipY = cY + 140;

        ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(leftChipX, chipY, chipW, chipH, 14);
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.roundRect(rightChipX, chipY, chipW, chipH, 14);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = "rgba(148, 163, 184, 0.42)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(leftChipX + chipW + 12, chipY + chipH / 2);
        ctx.lineTo(rightChipX - 12, chipY + chipH / 2);
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = '700 32px "IBM Plex Mono", monospace';
        ctx.fillStyle = LIGHT_GRAY;
        ctx.fillText("Müddessir 31", leftChipX + chipW / 2, chipY + chipH / 2 + 1);
        ctx.fillText("Bakara 26", rightChipX + chipW / 2, chipY + chipH / 2 + 1);

        const qLines = layoutRichLines(
          [
            { text: '"Allah bu ' },
            {
              text: "örnekle",
              color:
                orneklePulse > 0.05
                  ? lerpColorHex(ACCENT_ORANGE, "#FED7AA", 0.55 * orneklePulse)
                  : ACCENT_ORANGE,
              bold: true,
            },
            { text: ' ne demek istedi?"' },
          ],
          cardW - 88,
          44,
          LIGHT_GRAY
        );
        drawRichLines(qLines, cx, cY + 298, 56, 44, 1, false, "center");

        if (tamamiA > 0.01) {
          ctx.save();
          ctx.globalAlpha = slot.alpha * tamamiA;
          ctx.font = '600 34px "Plus Jakarta Sans", Arial, sans-serif';
          ctx.fillStyle = MUTED_GRAY;
          ctx.fillText("Ayetin tamamı şöyle:", cx, cY + 410);
          ctx.restore();
        }
        ctx.restore();
      }
    }

    // KART 3: Bakara 26 Tam Ayet Metni (alt fazladan boşluk kaldırıldı)
    {
      const slot = animatedCardSlot(
        segBakVerse.startProgress,
        segBakVerse.endProgress,
        undefined,
        true
      );
      if (slot.active) {
        const bWords = segBakVerse.wordTimings?.length
          ? segBakVerse.wordTimings
          : buildEstimatedWordTimings(segBakVerse.text);
        const rEnd = findWordSequenceRatioInTimings(
          bWords,
          ["saptırmaz", "saptirmaz", ["bakara", "yirmi"]],
          0.86,
          Math.max(0, (bWords?.length ?? 10) - 8),
          true
        );
        const typeProg = clamp01(slot.localP / Math.max(0.35, rEnd));

        const padX = 42;
        const fontPx = 37;
        const lineH = 52;
        const firstLineYOffset = 150;
        const lines = layoutRichLines(
          [
            { text: "26 - ", color: ACCENT_ORANGE, bold: true, mono: true },
            { text: "Şüphesiz Allah " },
            { text: "bir sivrisineği", color: ACCENT_ORANGE, bold: true },
            { text: " de, " },
            { text: "ondan daha üstün olanı", color: ACCENT_ORANGE, bold: true },
            { text: " da örnek vermekten çekinmez. Böylece inananlar, kuşkusuz bunun " },
            { text: "Rablerinden gelen bir gerçek", color: ACCENT_ORANGE, bold: true },
            { text: " olduğunu bilirler.\nİnkârcılar ise, '" },
            { text: "Allah bu örnekle ne demek istedi", color: ACCENT_ORANGE, bold: true },
            { text: "' derler. Oysa Allah bununla " },
            { text: "birçoğunu saptırır, birçoğunu da hidayete erdirir", color: ACCENT_ORANGE, bold: true },
            { text: ". Ancak O, fasıklardan başkasını saptırmaz." },
          ],
          cardW - padX * 2,
          fontPx,
          LIGHT_GRAY
        );
        const cH =
          firstLineYOffset +
          Math.max(0, lines.length - 1) * lineH +
          Math.ceil(fontPx * 0.5) +
          34;
        const cY = Math.max(440, 1050 - cH / 2);

        ctx.save();
        ctx.globalAlpha = slot.alpha;
        ctx.translate(cx, cY + cH / 2 + slot.offsetY);
        ctx.scale(slot.scale, slot.scale);
        ctx.translate(-cx, -(cY + cH / 2));

        drawCardSurface(cardX, cY, cardW, cH);
        drawCardHeader(
          [
            { text: "Bakara ", color: LIGHT_GRAY },
            { text: "26", color: ACCENT_ORANGE },
          ],
          cY,
          cardX,
          cardW,
          66
        );
        drawRichLines(
          lines,
          cardX + padX,
          cY + firstLineYOffset,
          lineH,
          fontPx,
          typeProg,
          true,
          "left"
        );
        ctx.restore();
      }
    }
  }

  // =========================================================================
  // SAHNE 09: BAKARA 26 · 'FEVKAHA' (TEK KART KALIR, 26 & 31 IŞIKLANDIRILIR)
  // =========================================================================
  else if (visualPreset === "sekar-top-fevkaha-value") {
    const segFevk = findSeg("s9-bakara-fevkaha", 0.0, 0.566);

    const slot = animatedCardSlot(
      segFevk.startProgress,
      1.0,
      undefined,
      true
    );
    if (slot.active) {
      const fWords = segFevk.wordTimings?.length
        ? segFevk.wordTimings
        : buildEstimatedWordTimings(segFevk.text);
      const rFevk = findWordRatioInTimings(fWords, ["fevkahaa", "fevkaha", "fevk"], 0.50);
      const fevkLocalP =
        segFevk.endProgress > segFevk.startProgress
          ? clamp01((p - segFevk.startProgress) / (segFevk.endProgress - segFevk.startProgress))
          : 1;
      const fevkIn =
        p >= segFevk.endProgress
          ? 1
          : easeOutCubic(clamp01((fevkLocalP - Math.max(0.20, rFevk - 0.06)) / 0.14));

      const bottomQFontPx = 52;
      const bottomQLineH = 66;
      const bottomFirstYOffset = 408;
      const bottomQ = layoutRichLines(
        [
          { text: '"...ondan ' },
          {
            text: "daha üstün olanı",
            color:
              cardDahaBuyukPulse > 0.04
                ? lerpColorHex(ACCENT_ORANGE, "#FED7AA", cardDahaBuyukPulse * 0.55)
                : ACCENT_ORANGE,
            bold: true,
          },
          { text: ' da örnek vermekten çekinmez."' },
        ],
        cardW - 72,
        bottomQFontPx,
        LIGHT_GRAY
      );
      const cH =
        bottomFirstYOffset +
        Math.max(0, bottomQ.length - 1) * bottomQLineH +
        Math.ceil(bottomQFontPx * 0.5) +
        34;
      const cY = 1040 - cH / 2;

      ctx.save();
      ctx.globalAlpha = slot.alpha;
      ctx.translate(cx, cY + cH / 2 + slot.offsetY);
      ctx.scale(slot.scale, slot.scale);
      ctx.translate(-cx, -(cY + cH / 2));

      drawCardSurface(cardX, cY, cardW, cH);
      drawCardHeader(
        [
          { text: "Bakara ", color: LIGHT_GRAY },
          { text: "26", color: ACCENT_ORANGE },
          { text: " · ", color: LIGHT_GRAY },
          { text: "'Fevkaha'", color: LIGHT_GRAY, pulse: cardFevkahaPulse },
        ],
        cY,
        cardX,
        cardW,
        66
      );

      const colGap = 28;
      const subW = (cardW - 96 - colGap) / 2;
      const leftX = cardX + 48;
      const rightX = leftX + subW + colGap;
      const subY = cY + 132;
      const subH = 224;

      const drawSubcardTitleWithPulse = (
        centerX: number,
        titleY: number,
        parts: { text: string; kind: "normal" | "num26" | "num31" | "fevkaha" }[],
        titleFontPx = 36
      ) => {
        ctx.save();
        ctx.font = `700 ${titleFontPx}px "IBM Plex Mono", monospace`;
        ctx.textBaseline = "middle";
        const widths = parts.map((pt) => ctx.measureText(pt.text).width);
        const totalW = widths.reduce((a, b) => a + b, 0);
        let curX = centerX - totalW / 2;

        for (let i = 0; i < parts.length; i++) {
          const pt = parts[i];
          const w = widths[i];
          const midX = curX + w / 2;
          let pulseAmt = 0;
          let baseCol = LIGHT_GRAY;
          let glowRgb = "255, 255, 255";
          if (pt.kind === "num26") {
            pulseAmt = card26Pulse;
            baseCol = ACCENT_ORANGE;
            glowRgb = "251, 146, 60";
          } else if (pt.kind === "num31") {
            pulseAmt = card31Pulse;
            baseCol = ACCENT_BLUE;
            glowRgb = "96, 165, 250";
          } else if (pt.kind === "fevkaha") {
            pulseAmt = cardFevkahaPulse;
            baseCol = LIGHT_GRAY;
            glowRgb = "251, 146, 60";
          }

          ctx.save();
          ctx.translate(midX, titleY);
          if (pulseAmt > 0.01) {
            const sc = 1 + 0.24 * pulseAmt;
            ctx.scale(sc, sc);
            ctx.shadowColor = `rgba(${glowRgb}, ${(0.88 * pulseAmt).toFixed(2)})`;
            ctx.shadowBlur = 20 * pulseAmt;
          }
          ctx.textAlign = "center";
          ctx.fillStyle =
            pulseAmt > 0.01
              ? lerpColorHex(baseCol, "#FFFFFF", pulseAmt * 0.75)
              : baseCol;
          ctx.fillText(pt.text, 0, 0);
          ctx.restore();
          curX += w;
        }
        ctx.restore();
      };

      // İkincil Kart 1: "26 * Küçük örnek" -> ortada sadece "bir sivrisineği"
      const leftBorderCol =
        card26Pulse > 0.04
          ? `rgba(249, 115, 22, ${(0.34 + 0.52 * card26Pulse).toFixed(2)})`
          : "rgba(148, 163, 184, 0.28)";
      ctx.fillStyle = "rgba(255, 255, 255, 0.03)";
      ctx.strokeStyle = leftBorderCol;
      ctx.lineWidth = card26Pulse > 0.04 ? 2 + 1.4 * card26Pulse : 2;
      ctx.beginPath();
      ctx.roundRect(leftX, subY, subW, subH, 18);
      ctx.fill();
      ctx.stroke();

      drawSubcardTitleWithPulse(
        leftX + subW / 2,
        subY + 44,
        [
          { text: "26", kind: "num26" },
          { text: " * Küçük örnek", kind: "normal" },
        ],
        35
      );

      ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(leftX + 26, subY + 82);
      ctx.lineTo(leftX + subW - 26, subY + 82);
      ctx.stroke();

      ctx.save();
      ctx.translate(leftX + subW / 2, subY + 154);
      if (cardSivriPulse > 0.01) {
        const scS = 1 + 0.14 * cardSivriPulse;
        ctx.scale(scS, scS);
        ctx.shadowColor = `rgba(249, 115, 22, ${(0.65 * cardSivriPulse).toFixed(2)})`;
        ctx.shadowBlur = 16 * cardSivriPulse;
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 42px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.fillStyle =
        cardSivriPulse > 0.01
          ? lerpColorHex(ACCENT_ORANGE, "#FED7AA", cardSivriPulse * 0.55)
          : ACCENT_ORANGE;
      ctx.fillText("bir sivrisineği", 0, 0);
      ctx.restore();

      // İkincil Kart 2: "fevkaha * 31" -> ortada sadece "daha büyük"
      if (fevkIn > 0.01) {
        const rightBorderCol =
          card31Pulse > 0.04
            ? `rgba(96, 165, 250, ${(0.34 + 0.52 * card31Pulse).toFixed(2)})`
            : "rgba(148, 163, 184, 0.28)";
        ctx.save();
        ctx.globalAlpha = slot.alpha * fevkIn;
        ctx.fillStyle = "rgba(255, 255, 255, 0.03)";
        ctx.strokeStyle = rightBorderCol;
        ctx.lineWidth = card31Pulse > 0.04 ? 2 + 1.4 * card31Pulse : 2;
        ctx.beginPath();
        ctx.roundRect(rightX, subY, subW, subH, 18);
        ctx.fill();
        ctx.stroke();

        drawSubcardTitleWithPulse(
          rightX + subW / 2,
          subY + 44,
          [
            { text: "fevkaha", kind: "fevkaha" },
            { text: " * ", kind: "normal" },
            { text: "31", kind: "num31" },
          ],
          35
        );

        ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(rightX + 26, subY + 82);
        ctx.lineTo(rightX + subW - 26, subY + 82);
        ctx.stroke();

        ctx.save();
        ctx.translate(rightX + subW / 2, subY + 154);
        if (cardDahaBuyukPulse > 0.01) {
          const scD = 1 + 0.16 * cardDahaBuyukPulse;
          ctx.scale(scD, scD);
          ctx.shadowColor = `rgba(249, 115, 22, ${(0.70 * cardDahaBuyukPulse).toFixed(2)})`;
          ctx.shadowBlur = 18 * cardDahaBuyukPulse;
        }
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = '700 44px "Plus Jakarta Sans", Arial, sans-serif';
        ctx.fillStyle =
          cardDahaBuyukPulse > 0.01
            ? lerpColorHex(ACCENT_ORANGE, "#FED7AA", cardDahaBuyukPulse * 0.65)
            : ACCENT_ORANGE;
        ctx.fillText("daha büyük", 0, 0);
        ctx.restore();

        ctx.restore();
      }

      drawRichLines(bottomQ, cx, cY + bottomFirstYOffset, bottomQLineH, bottomQFontPx, 1, false, "center", cardW - 72);
      ctx.restore();
    }
  }

  // =========================================================================
  // SAHNE 10: İNANANLARIN TASDİKİ, HİDAYET VE KAPANIŞ
  // =========================================================================
  else {
    const segBeliefB = findSeg("s10-belief-bakara-26", 0.0, 0.157259);
    const segBeliefM = findSeg("s10-belief-muddessir-fatir", 0.163077, 0.331078);
    const segBeliefMEk1 = findSeg("s10-belief-muddessir-fatir-ek-1", 0.339134, 0.464812);
    const segBeliefMEk2 = findSeg("s10-belief-muddessir-fatir-ek-2", 0.470183, 0.673631);
    const segGuid = findSeg("s10-guidance-misguidance", 0.679002, 0.904793);
    const segOut = findSeg("s10-disbelievers-outro", 0.912849, 0.974936);
    const padCardX = 34;
    const textMaxW = cardW - padCardX * 2;

    // KART GRUBU 1: Bakara 26 + Müddessir 31 (+ Yahudi ve Hristiyanlar açıklaması) + Fatır 31 + Fatır 19
    {
      const beliefStartP = segBeliefB.startProgress;
      const beliefNextP = segGuid.startProgress;
      const outDur = Math.min(0.50 / effectiveSceneDur, Math.max(0.005, beliefNextP - beliefStartP));
      if (p >= beliefStartP && p <= beliefNextP + 0.002) {
        const bAlphaIn = easeOutCubic(clamp01((p - beliefStartP) / (0.45 / effectiveSceneDur)));
        const bOutT =
          p >= beliefNextP - outDur
            ? easeInOutCubic(clamp01((p - (beliefNextP - outDur)) / Math.max(0.003, outDur)))
            : 0;
        const bAlpha = bAlphaIn * (1 - bOutT);
        const groupOutY = lerp(0, -34, bOutT);

        if (bAlpha > 0.01) {
          const fatWords = segBeliefMEk2.wordTimings?.length
            ? segBeliefMEk2.wordTimings
            : buildEstimatedWordTimings(segBeliefMEk2.text);
          const fatir19Seq = findWordSequenceIdxInTimings(
            fatWords,
            [
              ["fatır", "suresi'nin", "ondokuzuncu"],
              ["ondokuzuncu", "ayetini"],
              ["görenle", "görmeyen"],
              ["fatır", "on", "dokuz"],
              ["fatır", "19"],
              "ondokuzuncu",
              "görenle",
            ],
            10
          );
          const hasSpokenFatir19 = fatir19Seq.startIdx >= 0;
          const kastStartP = segBeliefMEk1.startProgress;
          const fatirStartP = segBeliefMEk2.startProgress;
          const fatir19StartP = hasSpokenFatir19
            ? segBeliefMEk2.startProgress +
              (segBeliefMEk2.endProgress - segBeliefMEk2.startProgress) *
                getWordRatioInTimings(fatWords, fatir19Seq.startIdx, 0.27, false)
            : fatirStartP +
              Math.max(0.01, (segBeliefMEk2.endProgress - fatirStartP) * 0.28);

          const inB = easeOutCubic(clamp01((p - beliefStartP) / (0.45 / effectiveSceneDur)));
          const inM =
            p >= segBeliefM.startProgress
              ? easeOutCubic(clamp01((p - segBeliefM.startProgress) / (0.45 / effectiveSceneDur)))
              : 0;
          const noteFadeDur = Math.min(0.40 / effectiveSceneDur, Math.max(0.004, (fatirStartP - kastStartP) * 0.25));
          const inKastNote =
            p >= kastStartP && p < fatirStartP + noteFadeDur * 0.8
              ? easeOutCubic(clamp01((p - kastStartP) / Math.max(0.003, noteFadeDur))) *
                (p >= fatirStartP - noteFadeDur * 0.4
                  ? 1 -
                    easeInOutCubic(
                      clamp01((p - (fatirStartP - noteFadeDur * 0.4)) / Math.max(0.003, noteFadeDur * 1.1))
                    )
                  : 1)
              : 0;
          const inF =
            p >= fatirStartP
              ? easeOutCubic(clamp01((p - fatirStartP) / (0.45 / effectiveSceneDur)))
              : 0;
          const inF19 =
            p >= fatir19StartP
              ? easeOutCubic(clamp01((p - fatir19StartP) / (0.45 / effectiveSceneDur)))
              : 0;

          const bakaraActive = p >= beliefStartP && p < segBeliefM.startProgress;
          const mudActive = p >= segBeliefM.startProgress && p < fatirStartP;
          const fatirActive = p >= fatirStartP;

          // Fatır 31 ve Fatır 19 kartları seslendirme sırasında aynı anda 2 kez hafifçe büyüyüp küçülür
          const fatirElapsedSec = (p - fatir19StartP) * effectiveSceneDur;
          const fatirTotalPulseSec = 3.6;
          const fatirPairPulse =
            p >= fatir19StartP && fatirElapsedSec >= 0 && fatirElapsedSec <= fatirTotalPulseSec
              ? (0.5 - 0.5 * Math.cos((fatirElapsedSec / fatirTotalPulseSec) * Math.PI * 4)) *
                (1 - bOutT)
              : 0;

          // Bakara 26 kartında "bilirler..." ifadesinin alt satıra taşmaması ve 4 kartın ferah sığması için 38px
          const pFontPx = 38;
          const pLineH = 50;
          const pFirstLineOffset = 114;

          const cardSpecs: {
            titleParts: HeaderPart[];
            runs: RichSpan[];
            enterT: number;
            isFocused: boolean;
            pairPulse?: number;
            singleLine?: boolean;
          }[] = [
            {
              titleParts: [
                { text: "Bakara ", color: LIGHT_GRAY },
                { text: "26", color: ACCENT_ORANGE },
              ],
              runs: [
                { text: '"...Böylece inananlar, kuşkusuz bunun ' },
                { text: "Rablerinden gelen bir gerçek", color: ACCENT_ORANGE, bold: true },
                { text: ' olduğunu bilirler..."' },
              ],
              enterT: inB,
              isFocused: bakaraActive,
            },
            {
              titleParts: [
                { text: "Müddessir ", color: LIGHT_GRAY },
                { text: "31", color: ACCENT_ORANGE },
              ],
              runs: [
                { text: '"...kitap verilenler de ' },
                { text: "kesin bir bilgiyle inansın", color: ACCENT_ORANGE, bold: true },
                { text: ",\niman edenlerin de " },
                { text: "imanları artsın", color: ACCENT_ORANGE, bold: true },
                { text: ",\nkitap verilenler ve inananlar " },
                { text: "kuşkuya kapılmasın", color: ACCENT_ORANGE, bold: true },
                { text: '..."' },
              ],
              enterT: inM,
              isFocused: mudActive,
            },
            {
              titleParts: [
                { text: "Fatır ", color: LIGHT_GRAY },
                { text: "31", color: ACCENT_ORANGE },
              ],
              runs: [
                { text: '"sana kitaptan vahyettiğimiz, ' },
                { text: "gerçeğin ta kendisidir", color: ACCENT_ORANGE, bold: true },
                { text: '."' },
              ],
              enterT: inF,
              isFocused: fatirActive,
              pairPulse: fatirPairPulse,
              singleLine: true,
            },
            {
              titleParts: [
                { text: "Fatır ", color: LIGHT_GRAY },
                { text: "19", color: ACCENT_ORANGE },
              ],
              runs: [
                { text: '"Görenle görmeyen ' },
                { text: "bir değildir", color: ACCENT_ORANGE, bold: true },
                { text: '."' },
              ],
              enterT: inF19,
              isFocused: fatirActive,
              pairPulse: fatirPairPulse,
            },
          ];

          const measuredCards = cardSpecs.map((spec) => {
            let cardFontPx = pFontPx;
            let lines = layoutRichLines(spec.runs, textMaxW, cardFontPx, LIGHT_GRAY);
            if (spec.singleLine) {
              while (lines.length > 1 && cardFontPx > 24) {
                cardFontPx -= 1;
                lines = layoutRichLines(spec.runs, textMaxW, cardFontPx, LIGHT_GRAY);
              }
            }
            const cardLineH = Math.round(pLineH * (cardFontPx / pFontPx));
            const hPx =
              pFirstLineOffset +
              Math.max(0, lines.length - 1) * cardLineH +
              Math.ceil(cardFontPx * 0.5) +
              26;
            return { ...spec, lines, hPx, fontPx: cardFontPx, lineH: cardLineH };
          });

          const stackGap = 24;
          const totalStackH =
            measuredCards.reduce((sum, c) => sum + c.hPx, 0) +
            (measuredCards.length - 1) * stackGap;
          let curCardY = Math.max(420, 1065 - totalStackH / 2);

          for (let ci = 0; ci < measuredCards.length; ci++) {
            const mc = measuredCards[ci];
            const isFatirSlot = ci === 2;

            // Fatır 31 henüz girmeden önce, aynı alt yuvada "Kitap verilenler: Yahudi ve Hristiyanlar" açıklaması gösterilir
            if (isFatirSlot && inKastNote > 0.01) {
              const noteFontPx = 40;
              const noteLineH = 54;
              const noteLines = layoutRichLines(
                [
                  { text: "Kitap verilenler: " },
                  { text: "Yahudi ve Hristiyanlar", color: ACCENT_ORANGE, bold: true },
                  { text: "\nSekar'ın matematiği Kur'an hakkındaki " },
                  { text: "şüpheleri giderir", color: ACCENT_ORANGE, bold: true },
                  { text: "." },
                ],
                textMaxW,
                noteFontPx,
                LIGHT_GRAY
              );
              const noteH =
                116 +
                Math.max(0, noteLines.length - 1) * noteLineH +
                Math.ceil(noteFontPx * 0.5) +
                28;
              const noteSlideY = lerp(28, 0, inKastNote) + groupOutY;
              ctx.save();
              ctx.globalAlpha = bAlpha * inKastNote;
              ctx.translate(cx, curCardY + noteH / 2 + noteSlideY);
              ctx.scale(lerp(0.97, 1.0, inKastNote), lerp(0.97, 1.0, inKastNote));
              ctx.translate(-cx, -(curCardY + noteH / 2));

              drawCardSurface(
                cardX,
                curCardY,
                cardW,
                noteH,
                "rgba(249, 115, 22, 0.42)",
                2.0
              );
              ctx.font = '700 38px "IBM Plex Mono", monospace';
              ctx.textAlign = "left";
              ctx.textBaseline = "middle";
              ctx.fillStyle = ACCENT_ORANGE;
              ctx.fillText("Müddessir 31 · Kitap Verilenler", cardX + padCardX, curCardY + 42);

              ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(cardX + padCardX, curCardY + 74);
              ctx.lineTo(cardX + cardW - padCardX, curCardY + 74);
              ctx.stroke();

              drawRichLines(
                noteLines,
                cardX + padCardX,
                curCardY + 116,
                noteLineH,
                noteFontPx,
                1,
                false,
                "left",
                textMaxW
              );
              ctx.restore();
            }

            if (mc.enterT > 0.01) {
              const pairPulse = mc.pairPulse ?? 0;
              const slideY = lerp(34, 0, mc.enterT) + groupOutY;
              const sc = lerp(0.97, 1.0, mc.enterT) * (1 + 0.036 * pairPulse);
              ctx.save();
              ctx.globalAlpha = bAlpha * mc.enterT;
              ctx.translate(cx, curCardY + mc.hPx / 2 + slideY);
              ctx.scale(sc, sc);
              ctx.translate(-cx, -(curCardY + mc.hPx / 2));

              if (pairPulse > 0.01) {
                ctx.shadowColor = `rgba(249, 115, 22, ${(0.38 * pairPulse).toFixed(2)})`;
                ctx.shadowBlur = 18 * pairPulse;
              }
              const cardBorderColor =
                pairPulse > 0.01
                  ? `rgba(249, 115, 22, ${(0.38 + 0.44 * pairPulse).toFixed(2)})`
                  : mc.isFocused
                    ? "rgba(203, 213, 225, 0.56)"
                    : "rgba(148, 163, 184, 0.24)";
              const cardBorderW =
                pairPulse > 0.01 ? 2.2 + 0.9 * pairPulse : mc.isFocused ? 2.4 : 1.6;
              drawCardSurface(
                cardX,
                curCardY,
                cardW,
                mc.hPx,
                cardBorderColor,
                cardBorderW
              );
              ctx.shadowBlur = 0;

              ctx.font = '700 44px "IBM Plex Mono", monospace';
              ctx.textAlign = "left";
              ctx.textBaseline = "middle";
              let titleCurX = cardX + padCardX;
              for (const tp of mc.titleParts) {
                ctx.fillStyle = tp.color ?? LIGHT_GRAY;
                ctx.fillText(tp.text, titleCurX, curCardY + 42);
                titleCurX += ctx.measureText(tp.text).width;
              }

              ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(cardX + padCardX, curCardY + 76);
              ctx.lineTo(cardX + cardW - padCardX, curCardY + 76);
              ctx.stroke();

              drawRichLines(
                mc.lines,
                cardX + padCardX,
                curCardY + pFirstLineOffset,
                mc.lineH,
                mc.fontPx,
                1,
                false,
                "left",
                textMaxW
              );
              ctx.restore();
            }
            curCardY += mc.hPx + stackGap;
          }
        }
      }
    }

    // KART 2: Hidayet ve Saptırma Vurgusu (cümle sonundaki ." alt satıra taşmayacak punto)
    {
      const slot = animatedCardSlot(
        segGuid.startProgress,
        segGuid.endProgress,
        segOut.startProgress
      );
      if (slot.active) {
        const gWords = segGuid.wordTimings?.length
          ? segGuid.wordTimings
          : buildEstimatedWordTimings(segGuid.text);
        const rMudStart = findWordRatioInTimings(gWords, ["müddessir", "muddessir"], 0.30);
        const rResult = findWordSequenceRatioInTimings(
          gWords,
          [["sekar", "ve"], "sapmasına", "vesile"],
          0.68
        );
        const mudCardIn = easeOutCubic(
          clamp01((slot.localP - Math.max(0.18, rMudStart - 0.08)) / 0.14)
        );
        const resIn = easeOutCubic(
          clamp01((slot.localP - Math.max(0.50, rResult - 0.06)) / 0.16)
        );

        const gFontPx = 40;
        const gLineH = 54;
        const sFontPx = 40;
        const sLineH = 52;

        const bLines = layoutRichLines(
          [
            { text: "Bakara 26: ", color: LIGHT_GRAY, bold: true, mono: true },
            { text: '"(Allah) bununla ' },
            {
              text: "birçoğunu saptırır, birçoğunu da hidayet eder",
              color: ACCENT_ORANGE,
              bold: true,
            },
            { text: '."' },
          ],
          textMaxW,
          gFontPx,
          LIGHT_GRAY
        );
        const mLines = layoutRichLines(
          [
            { text: "Müddessir 31: ", color: LIGHT_GRAY, bold: true, mono: true },
            { text: '"Böylece Allah ' },
            {
              text: "dilediğini saptırır, dilediğini hidayet eder",
              color: ACCENT_ORANGE,
              bold: true,
            },
            { text: '."' },
          ],
          textMaxW,
          gFontPx,
          LIGHT_GRAY
        );
        const sLines = layoutRichLines(
          [
            { text: "Sekar ve matematiği: kimilerinin " },
            { text: "sapmasına", color: ACCENT_ORANGE, bold: true },
            { text: ",\nkimilerinin " },
            { text: "hidayetine", color: ACCENT_ORANGE, bold: true },
            { text: " vesile olur." },
          ],
          cardW - 104,
          sFontPx,
          LIGHT_GRAY
        );

        const bOffsetY = 148;
        const bBottomOffset = bOffsetY + Math.max(0, bLines.length - 1) * gLineH + 22;
        const mOffsetY = bBottomOffset + 74;
        const mBottomOffset = mOffsetY + Math.max(0, mLines.length - 1) * gLineH + 22;
        const boxOffsetY = mBottomOffset + 48;
        const boxH = 40 + Math.max(0, sLines.length - 1) * sLineH + 44;
        const cH = boxOffsetY + boxH + 38;
        const cY = Math.max(436, 1080 - cH / 2);

        ctx.save();
        ctx.globalAlpha = slot.alpha;
        ctx.translate(cx, cY + cH / 2 + slot.offsetY);
        ctx.scale(slot.scale, slot.scale);
        ctx.translate(-cx, -(cY + cH / 2));

        drawCardSurface(cardX, cY, cardW, cH);
        drawCardHeader(
          [
            { text: "Bakara ", color: LIGHT_GRAY },
            { text: "26", color: ACCENT_ORANGE },
            { text: " ↔ Müddessir ", color: LIGHT_GRAY },
            { text: "31", color: ACCENT_ORANGE },
          ],
          cY,
          cardX,
          cardW,
          63
        );

        drawRichLines(bLines, cardX + padCardX, cY + bOffsetY, gLineH, gFontPx, 1, false, "left", textMaxW);

        if (mudCardIn > 0.01) {
          ctx.save();
          ctx.globalAlpha = slot.alpha * mudCardIn;
          drawRichLines(mLines, cardX + padCardX, cY + mOffsetY, gLineH, gFontPx, 1, false, "left", textMaxW);
          ctx.restore();
        }

        if (resIn > 0.01) {
          ctx.save();
          ctx.globalAlpha = slot.alpha * resIn;
          ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
          ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.roundRect(cardX + padCardX, cY + boxOffsetY, cardW - padCardX * 2, boxH, 16);
          ctx.fill();
          ctx.stroke();

          drawRichLines(sLines, cx, cY + boxOffsetY + 46, sLineH, sFontPx, 1, false, "center", cardW - 104);
          ctx.restore();
        }
        ctx.restore();
      }
    }

    // KAPANIŞ: Tepedeki "...Allah bu örnekle ne demek istedi..." ifadesinin kopyası yavaşça ortaya kayar, altında SEKAR & 19 belirir
    {
      const outWords = segOut.wordTimings?.length
        ? segOut.wordTimings
        : buildEstimatedWordTimings(segOut.text);
      const rAllahStart = findWordSequenceRatioInTimings(
        outWords,
        [["allah", "bu", "örnekle"], "allah"],
        0.16,
        1,
        false
      );
      const rSpeechEnd = findWordSequenceRatioInTimings(
        outWords,
        ["veriyor", "haber", "küçümseyeceklerini"],
        0.78,
        8,
        true
      );
      const outSpan = Math.max(0.01, segOut.endProgress - segOut.startProgress);
      const glideStartP = segOut.startProgress + outSpan * Math.max(0.06, rAllahStart - 0.06);
      const glideEndP = segOut.startProgress + outSpan * Math.min(0.80, rSpeechEnd);

      if (p >= glideStartP) {
        const glideRaw = clamp01((p - glideStartP) / Math.max(0.01, glideEndP - glideStartP));
        const glideT = easeInOutCubic(glideRaw);
        const copyAlpha = easeOutCubic(clamp01(glideRaw / 0.14));
        const topQFontSize = measureTopQuestionFontSize(ctx, width);
        const copyFontSize = lerp(topQFontSize, 42, glideT);
        const copyY = lerp(TOP_WAIT_SUB_Y, 835, glideT);

        if (copyAlpha > 0.01) {
          ctx.save();
          ctx.shadowColor = "rgba(4, 7, 13, 0.92)";
          ctx.shadowBlur = lerp(8, 16, glideT);
          drawTopQuestionSentence(
            ctx,
            cx,
            copyY,
            copyFontSize,
            lerpColorHex("#CBD5E1", "#E2E8F0", glideT),
            ACCENT_ORANGE,
            1,
            copyAlpha,
            1
          );
          ctx.restore();
        }
      }

      const outroStartP = Math.min(
        0.985,
        glideEndP + Math.min(0.25 / effectiveSceneDur, (1.0 - glideEndP) * 0.08)
      );
      if (p >= outroStartP) {
        const pOutro = clamp01((p - outroStartP) / Math.max(0.005, 1.0 - outroStartP));
        const outroAlpha = easeOutCubic(clamp01(pOutro / 0.28));
        const enterFlare =
          pOutro <= 0.45 ? Math.sin(Math.PI * clamp01(pOutro / 0.45)) : 0;
        if (outroAlpha > 0.01) {
          const finalBannerY = 985;
          const scaleIn = lerp(0.92, 1.0, outroAlpha) + 0.05 * enterFlare;

          ctx.save();
          ctx.globalAlpha = outroAlpha;
          ctx.translate(cx, finalBannerY);
          ctx.scale(scaleIn, scaleIn);
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";
          ctx.font = '700 72px "IBM Plex Mono", monospace';

          const wSekar = ctx.measureText("SEKAR").width;
          const wAmp = ctx.measureText(" & ").width;
          const w19 = ctx.measureText("19").width;
          const totalW = wSekar + wAmp + w19;
          const startX = -totalW / 2;

          const textShimmer = 0.7 + 0.3 * Math.sin(globalTime * 2.4);
          const softGlow = 10 + 6 * enterFlare + 4 * textShimmer;

          ctx.shadowColor = "rgba(254, 240, 138, 0.55)";
          ctx.shadowBlur = softGlow;
          ctx.fillStyle = lerpColorHex(
            "#FDE68A",
            "#FEF9C3",
            0.35 + 0.35 * textShimmer + 0.3 * enterFlare
          );
          ctx.fillText("SEKAR", startX, 0);

          ctx.shadowColor = "rgba(226, 232, 240, 0.45)";
          ctx.shadowBlur = softGlow * 0.85;
          ctx.fillStyle = lerpColorHex(
            "#CBD5E1",
            "#F8FAFC",
            0.35 + 0.35 * textShimmer + 0.3 * enterFlare
          );
          ctx.fillText(" & ", startX + wSekar, 0);

          ctx.shadowColor = "rgba(255, 255, 255, 0.65)";
          ctx.shadowBlur = softGlow;
          ctx.fillStyle = lerpColorHex(
            "#E2E8F0",
            "#FFFFFF",
            0.45 + 0.35 * textShimmer + 0.2 * enterFlare
          );
          ctx.fillText("19", startX + wSekar + wAmp, 0);
          ctx.restore();
        }
      }
    }
  }

  ctx.restore();
}