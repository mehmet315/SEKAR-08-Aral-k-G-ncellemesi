import stoneWallImg from "../assets/images/bg_dim_stone_wall_1796172458899.jpg";
import archRoomImg from "../assets/images/bg_dim_arch_room_1796172460390.jpg";
import darkLibraryImg from "../assets/images/bg_dark_library_geo_1796172461068.jpg";

export type BackgroundPresetId =
  | "stone-wall"
  | "dim-room"
  | "dark-library"
  | "none"
  | "custom";

export interface BackgroundPresetOption {
  id: Exclude<BackgroundPresetId, "custom">;
  label: string;
  subtitle: string;
  previewUrl: string | null;
  opacity: number;
}

export const DEFAULT_BACKGROUND_PRESET: Exclude<BackgroundPresetId, "custom"> =
  "stone-wall";

export const BACKGROUND_PRESETS: BackgroundPresetOption[] = [
  {
    id: "stone-wall",
    label: "Loş Taş Duvar",
    subtitle: "Mat sıva & taş doku",
    previewUrl: stoneWallImg,
    opacity: 0.34,
  },
  {
    id: "dim-room",
    label: "Loş Mekan",
    subtitle: "Kemerli derinlik",
    previewUrl: archRoomImg,
    opacity: 0.28,
  },
  {
    id: "dark-library",
    label: "Koyu Kütüphane",
    subtitle: "Geometrik kabartma",
    previewUrl: darkLibraryImg,
    opacity: 0.32,
  },
  {
    id: "none",
    label: "Sade Karanlık",
    subtitle: "Düz gece zemini",
    previewUrl: null,
    opacity: 0,
  },
];

export interface CanvasBackgroundLayer {
  presetId: BackgroundPresetId;
  kind: "none" | "image" | "video";
  source: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement | null;
  naturalWidth: number;
  naturalHeight: number;
  /** Capped opacity (<= 0.38) so foreground diagrams and typography always retain crisp contrast */
  opacity: number;
}

export interface CustomBackgroundInfo {
  name: string;
  kind: "image" | "video";
  url: string;
}

export function isValidPersistedBackgroundPreset(
  value: unknown
): value is Exclude<BackgroundPresetId, "custom"> {
  return (
    value === "stone-wall" ||
    value === "dim-room" ||
    value === "dark-library" ||
    value === "none"
  );
}

export function getPresetOptionById(
  id: BackgroundPresetId
): BackgroundPresetOption | undefined {
  if (id === "custom") return undefined;
  return BACKGROUND_PRESETS.find((p) => p.id === id);
}

const bakedImageCanvasCache = new Map<string, HTMLCanvasElement>();

/**
 * Pre-bakes a background image ONCE onto a lightweight offscreen canvas with subtle
 * soft-focus smoothing and darkened luminance leveling.
 * Eliminates expensive per-frame `ctx.filter` calls during 30/60fps playback and video export.
 */
export function bakeSoftenedBackgroundCanvas(
  cacheKey: string,
  img: HTMLImageElement
): HTMLCanvasElement {
  const cached = bakedImageCanvasCache.get(cacheKey);
  if (cached) return cached;

  const natW = Math.max(1, img.naturalWidth || img.width || 720);
  const natH = Math.max(1, img.naturalHeight || img.height || 1280);

  const maxEdge = 1280;
  const scaleDown = Math.min(1, maxEdge / Math.max(natW, natH));
  const targetW = Math.max(320, Math.round(natW * scaleDown));
  const targetH = Math.max(320, Math.round(natH * scaleDown));

  const offscreen = document.createElement("canvas");
  offscreen.width = targetW;
  offscreen.height = targetH;
  const octx = offscreen.getContext("2d");

  if (octx) {
    octx.fillStyle = "#080C14";
    octx.fillRect(0, 0, targetW, targetH);

    // Draw slightly overscanned so edge blur never pulls transparent borders inward
    const bleed = 12;
    octx.save();
    if ("filter" in octx) {
      octx.filter = "blur(2.4px) brightness(0.82) contrast(0.94) saturate(0.82)";
    }
    octx.drawImage(
      img,
      -bleed,
      -bleed,
      targetW + bleed * 2,
      targetH + bleed * 2
    );
    octx.restore();

    // Soft ambient navy-slate wash baked in once so bright areas in user photos stay calm
    octx.fillStyle = "rgba(8, 12, 20, 0.24)";
    octx.fillRect(0, 0, targetW, targetH);
  }

  // Cap cache size to avoid retaining unbounded custom image uploads
  if (bakedImageCanvasCache.size > 10) {
    const firstKey = bakedImageCanvasCache.keys().next().value;
    if (firstKey) bakedImageCanvasCache.delete(firstKey);
  }
  bakedImageCanvasCache.set(cacheKey, offscreen);
  return offscreen;
}

export function clearBakedBackgroundCacheEntry(cacheKey: string): void {
  bakedImageCanvasCache.delete(cacheKey);
}

let cachedVignetteCanvas: HTMLCanvasElement | null = null;
let cachedVignetteKey = "";

/**
 * Pre-renders a subtle edge-darkening radial vignette scrim ONCE so each frame
 * only performs a single fast GPU `drawImage` call.
 */
export function getCachedVignetteOverlay(
  width: number,
  height: number
): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  // Half-res vignette stretches seamlessly and keeps memory tiny
  const vw = Math.max(180, Math.round(width * 0.5));
  const vh = Math.max(320, Math.round(height * 0.5));
  const key = `${vw}x${vh}`;
  if (cachedVignetteCanvas && cachedVignetteKey === key) {
    return cachedVignetteCanvas;
  }

  const canvas = document.createElement("canvas");
  canvas.width = vw;
  canvas.height = vh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Radial vignette darkening toward edges while leaving a calm dim center pocket
  const grad = ctx.createRadialGradient(
    vw * 0.5,
    vh * 0.44,
    Math.min(vw, vh) * 0.14,
    vw * 0.5,
    vh * 0.48,
    Math.max(vw, vh) * 0.68
  );
  grad.addColorStop(0, "rgba(10, 14, 22, 0.22)");
  grad.addColorStop(0.55, "rgba(8, 12, 19, 0.50)");
  grad.addColorStop(0.84, "rgba(6, 9, 15, 0.76)");
  grad.addColorStop(1, "rgba(5, 8, 13, 0.90)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, vw, vh);

  // Top & bottom subtle gradient veil to keep header 31...26 and lower subtitles ultra-legible
  const topGrad = ctx.createLinearGradient(0, 0, 0, vh * 0.24);
  topGrad.addColorStop(0, "rgba(6, 9, 15, 0.72)");
  topGrad.addColorStop(1, "rgba(6, 9, 15, 0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, vw, vh * 0.24);

  const botGrad = ctx.createLinearGradient(0, vh * 0.78, 0, vh);
  botGrad.addColorStop(0, "rgba(6, 9, 15, 0)");
  botGrad.addColorStop(1, "rgba(6, 9, 15, 0.78)");
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, vh * 0.78, vw, vh * 0.22);

  cachedVignetteCanvas = canvas;
  cachedVignetteKey = key;
  return canvas;
}

export const BACKGROUND_NUN_LOGO_URL = "/photos/logo.png";
export const FALLBACK_NUN_LOGO_URLS = [
  "/photos/logo.png",
  "/photos/Nun.png",
  "/photos/nun.png",
] as const;

let cachedNunLogoCanvas: HTMLCanvasElement | null = null;
let cachedNunLogoUrl: string | null = null;
let nunLogoLoadStarted = false;
const nunLogoLoadListeners = new Set<() => void>();

/**
 * Strips stray edge specks via 8-connected component filtering, tight-crops the
 * calligraphic Nun/logo glyph, and tints it as a calm stone/parchment relief for dark backgrounds.
 */
function bakeCleanedNunLogoCanvas(img: HTMLImageElement): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const w = Math.max(1, img.naturalWidth || img.width);
  const h = Math.max(1, img.naturalHeight || img.height);

  const scratch = document.createElement("canvas");
  scratch.width = w;
  scratch.height = h;
  const sctx = scratch.getContext("2d");
  if (!sctx) return null;
  sctx.drawImage(img, 0, 0, w, h);

  let minX = 0;
  let minY = 0;
  let maxX = w - 1;
  let maxY = h - 1;
  let cleanedGlyphCanvas = scratch;

  try {
    const imgData = sctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const total = w * h;
    const fgAlpha = new Uint8ClampedArray(total);

    // Check 4 corners to detect whether PNG already has a transparent background
    const cornerIndices = [
      0,
      Math.max(0, w - 1),
      Math.max(0, (h - 1) * w),
      Math.max(0, total - 1),
    ];
    let transparentCornerCount = 0;
    for (const cIdx of cornerIndices) {
      if (data[cIdx * 4 + 3] <= 16) {
        transparentCornerCount++;
      }
    }
    const hasTransparentBg = transparentCornerCount >= 2;

    for (let i = 0; i < total; i++) {
      const idx = i * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (a <= 12) continue;

      if (hasTransparentBg) {
        // Transparent PNG: preserve all foreground pixels regardless of light/white color
        fgAlpha[i] = a;
      } else {
        // Opaque canvas: strip near-white background cleanly
        const lum = (r * 299 + g * 587 + b * 114) / 1000;
        if (a < 250 || lum < 235) {
          fgAlpha[i] = Math.round(
            a * Math.min(1, Math.max(0, (245 - lum) / 55 + (a < 250 ? 1 : 0)))
          );
        }
      }
    }

    // Remove tiny stray pixel clusters (< 40px) using BFS
    const visited = new Uint8Array(total);
    const keepMask = new Uint8Array(total);
    const queue = new Int32Array(total);
    let foundAny = false;
    let bx0 = w;
    let by0 = h;
    let bx1 = 0;
    let by1 = 0;

    for (let start = 0; start < total; start++) {
      if (fgAlpha[start] === 0 || visited[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur / w) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const ni = ny * w + nx;
            if (fgAlpha[ni] > 0 && !visited[ni]) {
              visited[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }
      }

      if (tail >= 40) {
        foundAny = true;
        for (let k = 0; k < tail; k++) {
          const idx = queue[k];
          keepMask[idx] = 1;
          const kx = idx % w;
          const ky = (idx / w) | 0;
          if (kx < bx0) bx0 = kx;
          if (kx > bx1) bx1 = kx;
          if (ky < by0) by0 = ky;
          if (ky > by1) by1 = ky;
        }
      }
    }

    if (foundAny && bx1 >= bx0 && by1 >= by0) {
      minX = bx0;
      minY = by0;
      maxX = bx1;
      maxY = by1;

      for (let i = 0; i < total; i++) {
        const idx = i * 4;
        if (keepMask[i]) {
          // Warm stone-ivory relief tone matching the dark architectural background
          data[idx] = 236;
          data[idx + 1] = 232;
          data[idx + 2] = 223;
          data[idx + 3] = fgAlpha[i];
        } else {
          data[idx + 3] = 0;
        }
      }
      sctx.putImageData(imgData, 0, 0);
    } else {
      // Fallback: tint non-transparent pixels cleanly without erasing small glyphs
      const tintCanvas = document.createElement("canvas");
      tintCanvas.width = w;
      tintCanvas.height = h;
      const tctx = tintCanvas.getContext("2d");
      if (tctx) {
        tctx.drawImage(img, 0, 0, w, h);
        tctx.globalCompositeOperation = "source-in";
        tctx.fillStyle = "#ECE8DF";
        tctx.fillRect(0, 0, w, h);
        cleanedGlyphCanvas = tintCanvas;
      }
    }
  } catch {
    const tintCanvas = document.createElement("canvas");
    tintCanvas.width = w;
    tintCanvas.height = h;
    const tctx = tintCanvas.getContext("2d");
    if (tctx) {
      tctx.drawImage(img, 0, 0, w, h);
      tctx.globalCompositeOperation = "source-in";
      tctx.fillStyle = "#ECE8DF";
      tctx.fillRect(0, 0, w, h);
      cleanedGlyphCanvas = tintCanvas;
    }
  }

  const pad = 8;
  const cropW = Math.max(1, maxX - minX + 1);
  const cropH = Math.max(1, maxY - minY + 1);

  const shadowMask = document.createElement("canvas");
  shadowMask.width = cropW;
  shadowMask.height = cropH;
  const shctx = shadowMask.getContext("2d");
  if (shctx) {
    shctx.drawImage(cleanedGlyphCanvas, minX, minY, cropW, cropH, 0, 0, cropW, cropH);
    shctx.globalCompositeOperation = "source-in";
    shctx.fillStyle = "rgba(2, 5, 10, 0.85)";
    shctx.fillRect(0, 0, cropW, cropH);
  }

  const out = document.createElement("canvas");
  out.width = cropW + pad * 2;
  out.height = cropH + pad * 2;
  const octx = out.getContext("2d");
  if (!octx) return null;

  octx.save();
  octx.globalAlpha = 0.72;
  octx.drawImage(shadowMask, pad + 2, pad + 3);
  octx.restore();
  octx.drawImage(cleanedGlyphCanvas, minX, minY, cropW, cropH, pad, pad, cropW, cropH);

  return out;
}

async function resolvePublicPhotoLogoCandidates(
  preferredUrl?: string
): Promise<string[]> {
  const candidates: string[] = [];
  if (preferredUrl && preferredUrl.trim()) {
    candidates.push(preferredUrl.trim());
  }
  try {
    const res = await fetch("/api/media/library", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as {
        resolvedLogo?: { url?: string } | null;
        photos?: { name?: string; url?: string }[];
      };
      if (data?.resolvedLogo?.url) {
        candidates.push(data.resolvedLogo.url);
      }
      if (Array.isArray(data?.photos)) {
        for (const p of data.photos) {
          if (p?.url) candidates.push(p.url);
        }
      }
    }
  } catch {
    // Fallback to static paths below
  }
  for (const fallback of FALLBACK_NUN_LOGO_URLS) {
    candidates.push(fallback);
  }
  return Array.from(new Set(candidates));
}

function loadFirstValidLogoImage(
  urls: string[],
  index: number,
  onSuccess: (img: HTMLImageElement, url: string) => void,
  onExhausted: () => void
): void {
  if (index >= urls.length) {
    onExhausted();
    return;
  }
  const url = urls[index];
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => onSuccess(img, url);
  img.onerror = () => loadFirstValidLogoImage(urls, index + 1, onSuccess, onExhausted);
  img.src = url;
}

export function preloadBackgroundNunLogo(
  onLoad?: () => void,
  preferredUrl?: string
): void {
  if (typeof window === "undefined" || typeof Image === "undefined") return;
  if (cachedNunLogoCanvas && (!preferredUrl || preferredUrl === cachedNunLogoUrl)) {
    onLoad?.();
    return;
  }
  if (onLoad) {
    nunLogoLoadListeners.add(onLoad);
  }
  if (nunLogoLoadStarted) return;
  nunLogoLoadStarted = true;

  void resolvePublicPhotoLogoCandidates(preferredUrl).then((candidates) => {
    loadFirstValidLogoImage(
      candidates,
      0,
      (img, loadedUrl) => {
        const baked = bakeCleanedNunLogoCanvas(img);
        if (baked) {
          cachedNunLogoCanvas = baked;
          cachedNunLogoUrl = loadedUrl;
        }
        nunLogoLoadStarted = false;
        const callbacks = Array.from(nunLogoLoadListeners);
        nunLogoLoadListeners.clear();
        callbacks.forEach((cb) => cb());
      },
      () => {
        nunLogoLoadStarted = false;
        nunLogoLoadListeners.clear();
      }
    );
  });
}

export function reloadBackgroundNunLogo(
  onLoad?: () => void,
  preferredUrl?: string
): void {
  cachedNunLogoCanvas = null;
  cachedNunLogoUrl = null;
  nunLogoLoadStarted = false;
  preloadBackgroundNunLogo(onLoad, preferredUrl);
}

export function getCachedBackgroundNunCanvas(): HTMLCanvasElement | null {
  if (cachedNunLogoCanvas) return cachedNunLogoCanvas;
  preloadBackgroundNunLogo();
  return null;
}


