import "dotenv/config";
import { spawn } from "child_process";
import crypto from "crypto";
import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const DEFAULT_MODEL_ID = "eleven_multilingual_v2";
const ALLOWED_MODELS = new Set([
  "eleven_multilingual_v2",
  "eleven_turbo_v2_5",
  "eleven_flash_v2_5",
]);
const VOICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const CACHE_KEY_PATTERN = /^[a-f0-9]{64}$/;
const CACHE_DIR = path.resolve(__dirname, ".tts-cache");
const STUDIO_SETTINGS_PATH = path.resolve(__dirname, ".studio-settings.json");
const CACHE_VERSION = "eleven-v1";
const MIN_TTS_SPEED = 0.7;
const MAX_TTS_SPEED = 1.2;
const DEFAULT_TTS_SPEED = 1.0;

const GITHUB_OWNER = "mehmet315";
const GITHUB_REPO = "SEKAR";
const GITHUB_API_BASE = "https://api.github.com";
const LEGACY_AUDIO_FILENAME_PATTERN = /^sahne(\d+)-(\d+)\.mp3$/i;
const CANONICAL_AUDIO_FILENAME_PATTERN =
  /^sahne(\d+)-bölüm(\d+)(?:\s+-\s+([^\x00-\x1f\x7f/\\<>:"|?*]{1,120}))?\.mp3$/i;
const DESCRIPTIVE_AUDIO_FILENAME_PATTERN =
  /^Sahne\s+(\d{1,})\s*[·-]\s*Bölüm\s+(\d{1,})(?:\s+-\s+([^\x00-\x1f\x7f/\\<>:"|?*]{1,120}))?\.mp3$/i;

function parseRepoAudioSlotKey(filename: string): string | null {
  const canonical = CANONICAL_AUDIO_FILENAME_PATTERN.exec(filename);
  if (canonical) {
    const s = Number(canonical[1]);
    const b = Number(canonical[2]);
    if (Number.isInteger(s) && s >= 1 && Number.isInteger(b) && b >= 1) {
      return `${s}-${b}`;
    }
    return null;
  }
  const desc = DESCRIPTIVE_AUDIO_FILENAME_PATTERN.exec(filename);
  if (desc) {
    const s = Number(desc[1]);
    const b = Number(desc[2]);
    if (Number.isInteger(s) && s >= 1 && Number.isInteger(b) && b >= 1) {
      return `${s}-${b}`;
    }
  }
  const legacy = LEGACY_AUDIO_FILENAME_PATTERN.exec(filename);
  if (legacy) {
    const s = Number(legacy[1]);
    const b = Number(legacy[2]);
    if (Number.isInteger(s) && s >= 1 && Number.isInteger(b) && b >= 1) {
      return `${s}-${b}`;
    }
    return null;
  }
  return null;
}

function buildZeroPaddedAudioFilename(filename: string): string | null {
  const canonical = CANONICAL_AUDIO_FILENAME_PATTERN.exec(filename);
  const desc = canonical ? null : DESCRIPTIVE_AUDIO_FILENAME_PATTERN.exec(filename);
  const legacy = canonical || desc ? null : LEGACY_AUDIO_FILENAME_PATTERN.exec(filename);
  const m = canonical || desc || legacy;
  if (!m) return null;

  const s = Number(m[1]);
  const b = Number(m[2]);
  if (!Number.isInteger(s) || s < 1 || !Number.isInteger(b) || b < 1) {
    return null;
  }
  const padScene = String(s).padStart(2, "0");
  const padSeg = String(b).padStart(2, "0");
  const rawSnippet = canonical?.[3] ?? desc?.[3] ?? "";
  let cleanSnippet = rawSnippet
    .replace(/[<>:"/\\|?*\x00-\x1F\x7F]+/g, " ")
    .replace(/\.{2,}/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s,;:!\-]+|[.\s,;:!\-]+$/g, "")
    .trim();
  if (cleanSnippet.length > 40) {
    const sliced = cleanSnippet.slice(0, 40);
    const lastSpace = sliced.lastIndexOf(" ");
    cleanSnippet = (lastSpace >= 28 ? sliced.slice(0, lastSpace) : sliced)
      .replace(/^[.\s,;:!\-]+|[.\s,;:!\-]+$/g, "")
      .trim();
  }
  return cleanSnippet
    ? `Sahne ${padScene} - Bölüm ${padSeg} - ${cleanSnippet}.mp3`
    : `Sahne ${padScene} - Bölüm ${padSeg}.mp3`;
}

function normalizeAudioFilenamesInDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const targetName = buildZeroPaddedAudioFilename(entry.name);
    if (!targetName || targetName === entry.name) continue;
    const fromAbs = path.resolve(dirPath, entry.name);
    const toAbs = path.resolve(dirPath, targetName);
    if (!fromAbs.startsWith(dirPath + path.sep) || !toAbs.startsWith(dirPath + path.sep)) {
      continue;
    }
    try {
      if (fs.existsSync(toAbs)) {
        const fromStat = fs.statSync(fromAbs);
        const toStat = fs.statSync(toAbs);
        if (fromStat.mtimeMs > toStat.mtimeMs) {
          fs.renameSync(fromAbs, toAbs);
        } else {
          fs.unlinkSync(fromAbs);
        }
      } else {
        fs.renameSync(fromAbs, toAbs);
      }
    } catch {
      // Ignore single-file rename error
    }
  }
}

function isValidRepoAudioFilename(filename: string): boolean {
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
  return parseRepoAudioSlotKey(filename) !== null;
}

const SEGMENT_VIDEO_FILENAME_PATTERN =
  /^Sahne\s+(\d{1,})\s*[·-]\s*Bölüm\s+(\d{1,})(?:\s+-\s+([^\x00-\x1f\x7f/\\<>:"|?*]{1,120}))?(?:\s+\(Sessiz\))?\.mp4$/i;
const LEGACY_SEGMENT_VIDEO_FILENAME_PATTERN =
  /^sahne-(\d+)-bolum-(\d+)-9x16(-sessiz)?\.mp4$/i;
const SCENE_VIDEO_FILENAME_PATTERN =
  /^(?:Sahne\s+(\d{1,})\s*-\s*Video\s+9x16(?:\s+\(Sessiz\))?|sahne-(\d+)-video-9x16(?:-sessiz)?)\.mp4$/i;

function parseRepoVideoSlotKey(filename: string): string | null {
  if (!filename) return null;
  const isSilent = /(?:\(Sessiz\)|-sessiz)\.mp4$/i.test(filename);
  const silentTag = isSilent ? ":silent" : "";
  const segMatch =
    SEGMENT_VIDEO_FILENAME_PATTERN.exec(filename) ||
    LEGACY_SEGMENT_VIDEO_FILENAME_PATTERN.exec(filename);
  if (segMatch) {
    const s = Number(segMatch[1]);
    const b = Number(segMatch[2]);
    if (Number.isInteger(s) && s >= 1 && Number.isInteger(b) && b >= 1) {
      return `seg-${s}-${b}${silentTag}`;
    }
    return null;
  }
  const sceneMatch = SCENE_VIDEO_FILENAME_PATTERN.exec(filename);
  if (sceneMatch) {
    const s = Number(sceneMatch[1] || sceneMatch[2]);
    if (Number.isInteger(s) && s >= 1) {
      return `scene-${s}${silentTag}`;
    }
    return null;
  }
  if (/^allah-bu-ornekle-ne-demek-istedi-9x16(?:-sessiz)?\.mp4$/i.test(filename)) {
    return `full${silentTag}`;
  }
  return null;
}

function isValidRepoVideoFilename(filename: string): boolean {
  if (
    !filename ||
    filename.length > 180 ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    /[<>:"|?*\x00-\x1f\x7f]/.test(filename) ||
    /[. ]\.mp4$/i.test(filename) ||
    !filename.toLowerCase().endsWith(".mp4")
  ) {
    return false;
  }
  return true;
}

function listLocalPublicVideoFilenames(publicVideosDir: string): string[] {
  if (!fs.existsSync(publicVideosDir)) return [];
  const entries = fs.readdirSync(publicVideosDir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isValidRepoVideoFilename(entry.name)) continue;
    const resolved = path.resolve(publicVideosDir, entry.name);
    if (!resolved.startsWith(publicVideosDir + path.sep)) continue;
    try {
      const stat = fs.lstatSync(resolved);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1024) continue;
      results.push(entry.name);
    } catch {
      // Skip unreadable file
    }
  }
  return results.sort((a, b) => a.localeCompare(b));
}

const GIT_SHA_PATTERN = /^[a-f0-9]{40}$/;
const MAX_MP3_BYTES_PER_FILE = 10 * 1024 * 1024;
const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_ASSET_BYTES = 45 * 1024 * 1024;
const MAX_COMMIT_FILES = 500;

const PHOTO_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".avif",
  ".svg",
]);

const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv"]);

const DOCUMENT_EXTENSIONS = new Set([
  ".pdf",
  ".txt",
  ".md",
  ".csv",
  ".json",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".rtf",
  ".xml",
  ".odt",
  ".ods",
]);

type MediaCategory = "photos" | "videos" | "documents";

interface MediaLibraryEntry {
  name: string;
  category: MediaCategory;
  url: string;
  ext: string;
  sizeBytes: number;
  updatedAtMs: number;
}

interface MediaLibrarySnapshot {
  photos: MediaLibraryEntry[];
  videos: MediaLibraryEntry[];
  documents: MediaLibraryEntry[];
  resolvedLogo: {
    name: string;
    url: string;
    sizeBytes: number;
    updatedAtMs: number;
  } | null;
}

interface CollectedRepoFile {
  repoPath: string;
  contentBase64: string;
  blobSha: string;
  bytes: number;
}

const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".tts-cache",
]);

const EXCLUDED_ROOT_FILES = new Set([
  ".env",
  ".studio-settings.json",
  ".audio-meta.json",
]);

const ALLOWED_ROOT_FILES = new Set([
  ".env.example",
  ".gitignore",
  "index.html",
  "metadata.json",
  "package.json",
  "server.ts",
  "tsconfig.json",
  "vite.config.ts",
]);

function computeGitBlobSha(buf: Buffer): string {
  const header = Buffer.from(`blob ${buf.byteLength}\0`, "utf8");
  return crypto.createHash("sha1").update(header).update(buf).digest("hex");
}

function getRepoFolder(repoPath: string): string {
  const idx = repoPath.lastIndexOf("/");
  return idx === -1 ? "/" : repoPath.slice(0, idx);
}

function classifyMediaCategory(
  filename: string,
  mimeType = ""
): MediaCategory | null {
  const ext = path.extname(filename).toLowerCase();
  if (PHOTO_EXTENSIONS.has(ext)) return "photos";
  if (VIDEO_EXTENSIONS.has(ext)) return "videos";
  if (DOCUMENT_EXTENSIONS.has(ext)) return "documents";

  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.startsWith("image/")) return "photos";
  if (lowerMime.startsWith("video/")) return "videos";
  if (lowerMime === "application/pdf" || lowerMime.startsWith("text/")) {
    return "documents";
  }
  return null;
}

function sanitizeUploadedMediaFilename(rawName: string): string {
  const normalized = rawName.replace(/\\/g, "/");
  const base = path.basename(normalized).trim();
  const ext = path.extname(base).toLowerCase();
  const stem = ext ? base.slice(0, -ext.length) : base;

  const trMapped = stem
    .replace(/[çÇ]/g, "c")
    .replace(/[ğĞ]/g, "g")
    .replace(/[ıİ]/g, "i")
    .replace(/[öÖ]/g, "o")
    .replace(/[şŞ]/g, "s")
    .replace(/[üÜ]/g, "u");

  const cleanStem = trMapped
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^\.+/, "")
    .slice(0, 96);

  const safeStem = cleanStem || `dosya_${Date.now()}`;
  const cleanExt = ext.replace(/[^a-z0-9.]/g, "");
  return `${safeStem}${cleanExt}`;
}

function sanitizeCustomFolderFilename(rawName: string): string {
  const normalized = rawName.replace(/\\/g, "/");
  const base = path.basename(normalized).trim();
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1F\x7F]+/g, "_")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 140);
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.startsWith(".env")) {
    return `dosya_${Date.now()}`;
  }
  return cleaned;
}

const BACKGROUND_PRESET_FILE_MAP: Record<string, string> = {
  "stone-wall": "bg_dim_stone_wall_1796172458899.jpg",
  "dim-room": "bg_dim_arch_room_1796172460390.jpg",
  "dark-library": "bg_dark_library_geo_1796172461068.jpg",
};

function getBackgroundImagesUpdatedAtMs(rootDir: string): number {
  const assetsImgDir = path.resolve(rootDir, "src", "assets", "images");
  let maxMtime = 0;
  for (const fname of Object.values(BACKGROUND_PRESET_FILE_MAP)) {
    const abs = path.resolve(assetsImgDir, fname);
    try {
      if (fs.existsSync(abs)) {
        const st = fs.statSync(abs);
        if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
      }
    } catch {
      // Ignore
    }
  }
  return maxMtime;
}

function resolveSafeTargetUploadDir(
  rootDir: string,
  rawFolder: string
): {
  absPublicOrAssetDir: string;
  absDistMirrorDir: string | null;
  repoFolder: string;
  urlPrefix: string | null;
} | null {
  const cleaned = rawFolder.replace(/\\/g, "/").trim().replace(/^\/+|\/+$/g, "");
  if (!cleaned) return null;
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0 || parts.length > 6) return null;
  for (const part of parts) {
    if (
      part === "." ||
      part === ".." ||
      part.startsWith(".") ||
      part === "node_modules" ||
      part === "dist" ||
      /[<>:"/\\|?*\x00-\x1F\x7F]/.test(part)
    ) {
      return null;
    }
  }

  const publicDir = path.resolve(rootDir, "public");
  const distDir = path.resolve(rootDir, "dist");
  const srcAssetsDir = path.resolve(rootDir, "src", "assets");

  if (parts[0] === "src") {
    if (parts[1] !== "assets") return null;
    const rel = parts.join("/");
    const abs = path.resolve(rootDir, ...parts);
    if (abs !== srcAssetsDir && !abs.startsWith(srcAssetsDir + path.sep)) {
      return null;
    }
    return {
      absPublicOrAssetDir: abs,
      absDistMirrorDir: null,
      repoFolder: rel,
      urlPrefix: null,
    };
  }

  const publicParts = parts[0] === "public" ? parts.slice(1) : parts;
  if (publicParts.length === 0) {
    return {
      absPublicOrAssetDir: publicDir,
      absDistMirrorDir: distDir,
      repoFolder: "public",
      urlPrefix: "",
    };
  }
  const abs = path.resolve(publicDir, ...publicParts);
  if (abs !== publicDir && !abs.startsWith(publicDir + path.sep)) {
    return null;
  }
  const distMirror = path.resolve(distDir, ...publicParts);
  const relSub = publicParts.join("/");
  return {
    absPublicOrAssetDir: abs,
    absDistMirrorDir: distMirror,
    repoFolder: `public/${relSub}`,
    urlPrefix: `/${relSub}`,
  };
}

function isSafeMediaEntryName(name: string): boolean {
  if (
    !name ||
    name.length > 255 ||
    name === "." ||
    name === ".." ||
    name === ".gitkeep" ||
    name.startsWith(".")
  ) {
    return false;
  }
  return !name.includes("/") && !name.includes("\\") && !/[\x00-\x1f\x7f]/.test(name);
}

function resolveLogoCandidateFromPhotos(
  photos: MediaLibraryEntry[]
): MediaLibrarySnapshot["resolvedLogo"] {
  if (photos.length === 0) return null;
  const pick =
    photos.find((p) => p.name.toLowerCase() === "logo.png") ||
    photos.find((p) => /^logo\.[a-z0-9]+$/i.test(p.name)) ||
    photos.find((p) => p.name.toLowerCase() === "nun.png") ||
    photos.find((p) => /^nun\.[a-z0-9]+$/i.test(p.name)) ||
    photos[0];
  if (!pick) return null;
  return {
    name: pick.name,
    url: `${pick.url}?v=${Math.floor(pick.updatedAtMs)}`,
    sizeBytes: pick.sizeBytes,
    updatedAtMs: pick.updatedAtMs,
  };
}

function listCategoryEntries(
  baseDir: string,
  category: MediaCategory,
  allowedExtensions: Set<string>
): MediaLibraryEntry[] {
  if (!fs.existsSync(baseDir)) return [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  const results: MediaLibraryEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isSafeMediaEntryName(entry.name)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!allowedExtensions.has(ext)) continue;
    const resolved = path.resolve(baseDir, entry.name);
    if (!resolved.startsWith(baseDir + path.sep)) continue;
    try {
      const stat = fs.lstatSync(resolved);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) continue;
      results.push({
        name: entry.name,
        category,
        url: `/${category}/${encodeURIComponent(entry.name)}`,
        ext,
        sizeBytes: stat.size,
        updatedAtMs: stat.mtimeMs,
      });
    } catch {
      // Skip unreadable file
    }
  }
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

function listPublicMediaLibrary(publicDir: string): MediaLibrarySnapshot {
  const photos = listCategoryEntries(
    path.resolve(publicDir, "photos"),
    "photos",
    PHOTO_EXTENSIONS
  );
  const videos = listCategoryEntries(
    path.resolve(publicDir, "videos"),
    "videos",
    VIDEO_EXTENSIONS
  );
  const documents = listCategoryEntries(
    path.resolve(publicDir, "documents"),
    "documents",
    DOCUMENT_EXTENSIONS
  );
  return {
    photos,
    videos,
    documents,
    resolvedLogo: resolveLogoCandidateFromPhotos(photos),
  };
}

function isExcludedEnvFile(name: string): boolean {
  if (!name.startsWith(".env")) return false;
  return name !== ".env.example";
}

function isSafeRepoRelativePath(relPath: string): boolean {
  if (!relPath || relPath.startsWith("/") || relPath.startsWith("\\")) {
    return false;
  }
  const parts = relPath.split("/").filter(Boolean);
  if (parts.length === 0) return false;
  return !parts.some((p) => p === "." || p === "..");
}

function isBinaryMediaRepoPath(repoPath: string): boolean {
  return (
    repoPath.startsWith("public/photos/") ||
    repoPath.startsWith("public/videos/") ||
    repoPath.startsWith("public/documents/") ||
    repoPath.startsWith("src/assets/")
  );
}

function collectProjectSourceFiles(
  rootDir: string,
  reservedRepoPaths: Set<string>
): CollectedRepoFile[] {
  const collected: CollectedRepoFile[] = [];
  const seenPaths = new Set<string>(reservedRepoPaths);

  const addFileIfSafe = (absFile: string, repoPath: string) => {
    const normalizedRepoPath = repoPath.split(path.sep).join("/");
    if (!isSafeRepoRelativePath(normalizedRepoPath)) return;
    if (seenPaths.has(normalizedRepoPath)) return;

    const baseName = path.basename(absFile);
    if (isExcludedEnvFile(baseName) || EXCLUDED_ROOT_FILES.has(baseName)) {
      return;
    }

    const resolved = path.resolve(absFile);
    if (!resolved.startsWith(rootDir + path.sep)) return;

    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) return;
    const isGitkeep = baseName === ".gitkeep";
    const maxBytes = isBinaryMediaRepoPath(normalizedRepoPath)
      ? MAX_MEDIA_ASSET_BYTES
      : MAX_SOURCE_FILE_BYTES;
    if ((!isGitkeep && stat.size <= 0) || stat.size > maxBytes) return;

    const buf = fs.readFileSync(resolved);
    if (buf.includes(0) && !isBinaryMediaRepoPath(normalizedRepoPath)) {
      return;
    }

    seenPaths.add(normalizedRepoPath);
    collected.push({
      repoPath: normalizedRepoPath,
      contentBase64: buf.toString("base64"),
      blobSha: computeGitBlobSha(buf),
      bytes: buf.byteLength,
    });
  };

  const walkDir = (absDir: string, repoPrefix: string) => {
    if (!fs.existsSync(absDir)) return;
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      if (isExcludedEnvFile(entry.name)) continue;
      const childAbs = path.join(absDir, entry.name);
      const childRepo = repoPrefix ? `${repoPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walkDir(childAbs, childRepo);
      } else if (entry.isFile()) {
        addFileIfSafe(childAbs, childRepo);
      }
    }
  };

  for (const rootFile of ALLOWED_ROOT_FILES) {
    const absFile = path.join(rootDir, rootFile);
    if (fs.existsSync(absFile)) {
      addFileIfSafe(absFile, rootFile);
    }
  }

  const srcDir = path.join(rootDir, "src");
  if (fs.existsSync(srcDir)) {
    walkDir(srcDir, "src");
  }

  const publicDir = path.join(rootDir, "public");
  if (fs.existsSync(publicDir)) {
    const publicEntries = fs.readdirSync(publicDir, { withFileTypes: true });
    for (const entry of publicEntries) {
      if (entry.name === "audio" || entry.name === "project-state.json") {
        continue;
      }
      const childAbs = path.join(publicDir, entry.name);
      const childRepo = `public/${entry.name}`;
      if (entry.isDirectory()) {
        walkDir(childAbs, childRepo);
      } else if (entry.isFile()) {
        addFileIfSafe(childAbs, childRepo);
      }
    }

    const publicAudioDir = path.join(publicDir, "audio");
    if (fs.existsSync(publicAudioDir)) {
      const gitkeepAbs = path.join(publicAudioDir, ".gitkeep");
      if (fs.existsSync(gitkeepAbs)) {
        addFileIfSafe(gitkeepAbs, "public/audio/.gitkeep");
      }
    }
  }

  return collected.sort((a, b) => a.repoPath.localeCompare(b.repoPath));
}

function getGitHubToken(): string {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw Object.assign(
      new Error(
        "GITHUB_TOKEN tanımlı değil. Secrets panelinden mehmet315/SEKAR deposuna yazma yetkili GitHub belirtecini ekleyin."
      ),
      { statusCode: 403, errorCode: "GITHUB_TOKEN_MISSING" }
    );
  }
  return token;
}

function isValidMp3Buffer(buf: Buffer): boolean {
  if (buf.byteLength < 128 || buf.byteLength > MAX_MP3_BYTES_PER_FILE) {
    return false;
  }
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    return true;
  }
  const scanLimit = Math.min(buf.byteLength - 1, 64);
  for (let i = 0; i < scanLimit; i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      return true;
    }
  }
  return false;
}

async function isMp3AudioSilent(mp3Buf: Buffer): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val: boolean) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const ff = spawn(
        "ffmpeg",
        ["-hide_banner", "-nostdin", "-f", "mp3", "-i", "pipe:0", "-af", "volumedetect", "-f", "null", "-"],
        { stdio: ["pipe", "ignore", "pipe"] }
      );
      let stderr = "";
      ff.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 16384) {
          stderr += chunk.toString("utf-8");
        }
      });
      ff.on("error", () => done(false));
      ff.stdin.on("error", () => {
        // Ignore EPIPE if ffmpeg closes early
      });
      const timer = setTimeout(() => {
        try {
          ff.kill("SIGKILL");
        } catch {
          // Ignore
        }
        done(false);
      }, 6000);
      ff.on("close", () => {
        clearTimeout(timer);
        const match = /max_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i.exec(stderr);
        if (!match) {
          done(false);
          return;
        }
        if (match[1].toLowerCase() === "-inf") {
          done(true);
          return;
        }
        const maxDb = Number(match[1]);
        done(Number.isFinite(maxDb) && maxDb <= -70);
      });
      ff.stdin.end(mp3Buf);
    } catch {
      done(false);
    }
  });
}

function isSafeLocalAudioFilename(name: string): boolean {
  if (!name || name.length > 255 || name === "." || name === "..") {
    return false;
  }
  if (
    name.includes("/") ||
    name.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(name)
  ) {
    return false;
  }
  return name.toLowerCase().endsWith(".mp3");
}

function listLocalPublicAudioFilenames(publicAudioDir: string): string[] {
  if (!fs.existsSync(publicAudioDir)) return [];
  const entries = fs.readdirSync(publicAudioDir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isSafeLocalAudioFilename(entry.name)) continue;
    const resolved = path.resolve(publicAudioDir, entry.name);
    if (!resolved.startsWith(publicAudioDir + path.sep)) continue;
    try {
      const stat = fs.lstatSync(resolved);
      if (
        !stat.isFile() ||
        stat.size < 128 ||
        stat.size > MAX_MP3_BYTES_PER_FILE
      ) {
        continue;
      }
      const buf = fs.readFileSync(resolved);
      if (isValidMp3Buffer(buf)) {
        results.push(entry.name);
      }
    } catch {
      // Skip unreadable entries
    }
  }
  return results.sort((a, b) => {
    const aCanon = /^Sahne \d{2} - Bölüm \d{2}/.test(a);
    const bCanon = /^Sahne \d{2} - Bölüm \d{2}/.test(b);
    if (aCanon !== bCanon) return aCanon ? -1 : 1;
    return a.localeCompare(b);
  });
}

async function githubApiRequest<T>(
  apiPath: string,
  token: string,
  init: { method?: "GET" | "POST" | "PATCH"; body?: unknown } = {}
): Promise<T> {
  const response = await fetch(`${GITHUB_API_BASE}${apiPath}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "sekar-video-studio",
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(45000),
  });

  const rawText = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const ghMessage =
      parsed && typeof parsed.message === "string" ? parsed.message : "";
    if (response.status === 401) {
      throw Object.assign(
        new Error(
          "GITHUB_TOKEN geçersiz veya süresi dolmuş. Secrets panelinden belirteci kontrol edin."
        ),
        { statusCode: 401, errorCode: "GITHUB_AUTH_ERROR" }
      );
    }
    if (response.status === 403 || response.status === 404) {
      throw Object.assign(
        new Error(
          `GitHub deposuna (${GITHUB_OWNER}/${GITHUB_REPO}) erişim/yazma reddedildi (${response.status}${ghMessage ? `: ${ghMessage}` : ""}). Token'ın repo / Contents: Read and write yetkisi olduğundan emin olun.`
        ),
        { statusCode: response.status, errorCode: "GITHUB_PERMISSION_ERROR" }
      );
    }
    throw Object.assign(
      new Error(
        `GitHub API hatası (${response.status})${ghMessage ? `: ${ghMessage}` : ""}`
      ),
      { statusCode: response.status, errorCode: "GITHUB_API_ERROR" }
    );
  }

  return (parsed ?? {}) as T;
}

function normalizeTtsSpeed(rawSpeed: unknown): number {
  const num =
    typeof rawSpeed === "number"
      ? rawSpeed
      : typeof rawSpeed === "string"
        ? Number(rawSpeed)
        : NaN;
  if (!Number.isFinite(num)) return DEFAULT_TTS_SPEED;
  const clamped = Math.min(MAX_TTS_SPEED, Math.max(MIN_TTS_SPEED, num));
  return Math.round(clamped * 100) / 100;
}

if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

interface ElevenLabsCharacterAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

interface WordTiming {
  word: string;
  startSec: number;
  endSec: number;
  startChar: number;
  endChar: number;
}

interface CachedTtsEntry {
  audioBase64: string;
  modelUsed: string;
  voiceId: string;
  speed?: number;
  sampleRate: number;
  alignment: ElevenLabsCharacterAlignment | null;
  normalizedAlignment: ElevenLabsCharacterAlignment | null;
  words: WordTiming[];
}

interface CacheMetadataFile {
  modelUsed: string;
  voiceId: string;
  speed?: number;
  sampleRate: number;
  alignment: ElevenLabsCharacterAlignment | null;
  normalizedAlignment: ElevenLabsCharacterAlignment | null;
  words: WordTiming[];
  createdAt: number;
}

const MAX_MEMORY_CACHE_ENTRIES = 40;
const memoryCache = new Map<string, CachedTtsEntry>();
const MAX_VOICE_NAME_CACHE_ENTRIES = 120;
const voiceNameCache = new Map<string, string | null>();

function setBoundedMemoryCache(key: string, value: CachedTtsEntry) {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  }
  memoryCache.set(key, value);
  while (memoryCache.size > MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) {
      memoryCache.delete(oldestKey);
    } else {
      break;
    }
  }
}

function resolveCacheFilePath(cacheKey: string, ext: "wav" | "json"): string {
  if (!CACHE_KEY_PATTERN.test(cacheKey)) {
    throw new Error("Geçersiz önbellek anahtarı.");
  }
  const resolved = path.resolve(CACHE_DIR, `${cacheKey}.${ext}`);
  if (!resolved.startsWith(CACHE_DIR + path.sep)) {
    throw new Error("Geçersiz önbellek dosya yolu.");
  }
  return resolved;
}

function getElevenLabsApiKey(): string {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) {
    throw Object.assign(
      new Error(
        "ELEVENLABS_API_KEY tanımlı değil. .env dosyanızdan veya Secrets panelinden API anahtarınızı ekleyin."
      ),
      { statusCode: 403, errorCode: "AUTH_ERROR" }
    );
  }
  return apiKey;
}

function resolveVoiceId(requestedVoiceId?: string): string {
  const trimmedReq =
    typeof requestedVoiceId === "string" ? requestedVoiceId.trim() : "";
  const isEnvAlias = !trimmedReq || trimmedReq.toLowerCase() === "env";
  const resolved = isEnvAlias
    ? process.env.ELEVENLABS_VOICE_ID?.trim() || ""
    : trimmedReq;

  if (!resolved) {
    throw Object.assign(
      new Error(
        "ELEVENLABS_VOICE_ID tanımlı değil. .env dosyanıza ElevenLabs Voice ID değerini ekleyin."
      ),
      { statusCode: 400, errorCode: "AUTH_ERROR" }
    );
  }

  if (!VOICE_ID_PATTERN.test(resolved)) {
    throw Object.assign(
      new Error(
        "Geçersiz ElevenLabs Voice ID biçimi. Lütfen ElevenLabs panelindeki geçerli Voice ID değerini kullanın."
      ),
      { statusCode: 400, errorCode: "TTS_ERROR" }
    );
  }

  return resolved;
}

function isQuotaError(err: unknown): boolean {
  const status =
    typeof err === "object" && err !== null && "statusCode" in err
      ? Number((err as { statusCode?: number }).statusCode)
      : typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status?: number }).status)
        : 0;
  if (status === 429) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("quota_exceeded") ||
    msg.includes("too_many_concurrent_requests") ||
    msg.includes("rate limit")
  );
}

function ensureWavBuffer(rawBuffer: Buffer, sampleRate = 24000): Buffer {
  if (
    rawBuffer.byteLength > 44 &&
    rawBuffer.toString("ascii", 0, 4) === "RIFF"
  ) {
    return rawBuffer;
  }

  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = rawBuffer.byteLength;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, rawBuffer]);
}

function getWavDurationSec(wavBuffer: Buffer): number {
  if (wavBuffer.byteLength <= 44) return 0;
  if (wavBuffer.toString("ascii", 0, 4) !== "RIFF") return 0;
  const numChannels = wavBuffer.readUInt16LE(22) || 1;
  const sampleRate = wavBuffer.readUInt32LE(24) || 24000;
  const bitsPerSample = wavBuffer.readUInt16LE(34) || 16;
  const bytesPerSec = sampleRate * numChannels * (bitsPerSample / 8);
  if (bytesPerSec <= 0) return 0;
  const pcmBytes = wavBuffer.byteLength - 44;
  return pcmBytes / bytesPerSec;
}

function validateWavDuration(
  wavBuffer: Buffer,
  text: string,
  speed = DEFAULT_TTS_SPEED
): boolean {
  const durationSec = getWavDurationSec(wavBuffer);
  if (durationSec <= 0) return false;
  const trimmedLen = text.trim().length;
  const speedScale = 1 / Math.max(1.0, normalizeTtsSpeed(speed));
  const baseMinSec =
    trimmedLen >= 100
      ? Math.max(3.0, trimmedLen / 25)
      : Math.max(0.28, trimmedLen / 32);
  return durationSec >= baseMinSec * speedScale;
}

function formatTextSnippet(text: string, maxLen = 60): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen)}...`;
}

function sanitizeAlignment(raw: unknown): ElevenLabsCharacterAlignment | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<ElevenLabsCharacterAlignment>;
  if (
    !Array.isArray(obj.characters) ||
    !Array.isArray(obj.character_start_times_seconds) ||
    !Array.isArray(obj.character_end_times_seconds)
  ) {
    return null;
  }
  const len = Math.min(
    obj.characters.length,
    obj.character_start_times_seconds.length,
    obj.character_end_times_seconds.length
  );
  if (len === 0) return null;
  return {
    characters: obj.characters.slice(0, len).map((c) => String(c ?? "")),
    character_start_times_seconds: obj.character_start_times_seconds
      .slice(0, len)
      .map((n) => (Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0)),
    character_end_times_seconds: obj.character_end_times_seconds
      .slice(0, len)
      .map((n) => (Number.isFinite(Number(n)) ? Math.max(0, Number(n)) : 0)),
  };
}

function extractWordsFromAlignment(
  alignment: ElevenLabsCharacterAlignment | null
): WordTiming[] {
  if (!alignment) return [];
  const {
    characters,
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  } = alignment;

  const words: WordTiming[] = [];
  let buf = "";
  let wordStartSec = 0;
  let wordEndSec = 0;
  let wordStartChar = -1;
  let wordEndChar = -1;

  const flush = () => {
    const trimmed = buf.trim();
    if (trimmed.length > 0 && wordStartChar >= 0) {
      words.push({
        word: trimmed,
        startSec: wordStartSec,
        endSec: Math.max(wordStartSec, wordEndSec),
        startChar: wordStartChar,
        endChar: wordEndChar,
      });
    }
    buf = "";
    wordStartChar = -1;
    wordEndChar = -1;
  };

  for (let i = 0; i < characters.length; i++) {
    const ch = characters[i] ?? "";
    if (!ch || /^\s+$/.test(ch)) {
      flush();
      continue;
    }
    const s = starts[i] ?? 0;
    const e = ends[i] ?? s;
    if (wordStartChar < 0) {
      wordStartChar = i;
      wordStartSec = s;
    }
    buf += ch;
    wordEndChar = i;
    wordEndSec = Math.max(wordStartSec, e);
  }
  flush();

  return words;
}

interface ElevenLabsFormatAttempt {
  outputFormat: "pcm_24000" | "pcm_22050";
  sampleRate: number;
}

const PCM_FORMAT_CANDIDATES: ElevenLabsFormatAttempt[] = [
  { outputFormat: "pcm_24000", sampleRate: 24000 },
  { outputFormat: "pcm_22050", sampleRate: 22050 },
];

async function callElevenLabsWithTimestamps(
  apiKey: string,
  modelId: string,
  text: string,
  voiceId: string,
  speed = DEFAULT_TTS_SPEED
): Promise<CachedTtsEntry> {
  const resolvedSpeed = normalizeTtsSpeed(speed);
  let formatErr: unknown = null;

  for (let fIdx = 0; fIdx < PCM_FORMAT_CANDIDATES.length; fIdx++) {
    const { outputFormat, sampleRate } = PCM_FORMAT_CANDIDATES[fIdx];
    const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
      voiceId
    )}/with-timestamps?output_format=${outputFormat}`;

    const voiceSettings: Record<string, unknown> = {
      stability: 0.55,
      similarity_boost: 0.78,
      style: 0.0,
      use_speaker_boost: true,
    };
    if (Math.abs(resolvedSpeed - DEFAULT_TTS_SPEED) >= 0.005) {
      voiceSettings.speed = resolvedSpeed;
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        voice_settings: voiceSettings,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      let parsedDetail = errText;
      try {
        const parsedJson = JSON.parse(errText) as {
          detail?: { message?: string; status?: string } | string;
          message?: string;
        };
        if (typeof parsedJson.detail === "string") {
          parsedDetail = parsedJson.detail;
        } else if (parsedJson.detail?.message) {
          parsedDetail = parsedJson.detail.message;
        } else if (parsedJson.message) {
          parsedDetail = parsedJson.message;
        }
      } catch {
        // Keep raw error body
      }

      const lowerDetail = parsedDetail.toLowerCase();
      const isFormatTierIssue =
        (response.status === 400 || response.status === 403) &&
        (lowerDetail.includes("output_format") ||
          lowerDetail.includes("pcm_24000") ||
          lowerDetail.includes("subscription") ||
          lowerDetail.includes("tier"));

      if (isFormatTierIssue && fIdx < PCM_FORMAT_CANDIDATES.length - 1) {
        formatErr = new Error(parsedDetail);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw Object.assign(
          new Error(
            `ElevenLabs yetkilendirme hatası (${response.status}): ${
              parsedDetail ||
              "ELEVENLABS_API_KEY veya ELEVENLABS_VOICE_ID yetkisiz."
            }`
          ),
          { statusCode: response.status, errorCode: "AUTH_ERROR" }
        );
      }

      if (response.status === 404) {
        throw Object.assign(
          new Error(
            `ElevenLabs Voice ID bulunamadı (404): ${voiceId}. Lütfen ELEVENLABS_VOICE_ID değerini kontrol edin.`
          ),
          { statusCode: 404, errorCode: "TTS_ERROR" }
        );
      }

      if (response.status === 429 || lowerDetail.includes("quota")) {
        throw Object.assign(
          new Error(
            `ElevenLabs kota veya istek sınırı aşıldı (${response.status}): ${
              parsedDetail || "Lütfen ElevenLabs karakter kotanızı kontrol edin."
            }`
          ),
          { statusCode: 429, errorCode: "QUOTA_EXCEEDED" }
        );
      }

      throw Object.assign(
        new Error(
          `ElevenLabs API hatası (${response.status}): ${
            parsedDetail || response.statusText
          }`
        ),
        { statusCode: response.status, errorCode: "TTS_ERROR" }
      );
    }

    const payload = (await response.json()) as {
      audio_base64?: string;
      alignment?: unknown;
      normalized_alignment?: unknown;
    };

    const rawBase64 = payload.audio_base64;
    if (!rawBase64 || typeof rawBase64 !== "string") {
      throw new Error(
        `ElevenLabs ses verisi (audio_base64) döndürmedi (model: ${modelId}, metin: "${formatTextSnippet(
          text,
          60
        )}").`
      );
    }

    const rawBuf = Buffer.from(rawBase64, "base64");
    const wavBuf = ensureWavBuffer(rawBuf, sampleRate);
    const alignment = sanitizeAlignment(payload.alignment);
    const normalizedAlignment = sanitizeAlignment(payload.normalized_alignment);
    const words = extractWordsFromAlignment(normalizedAlignment ?? alignment);

    return {
      audioBase64: wavBuf.toString("base64"),
      modelUsed: modelId,
      voiceId,
      speed: resolvedSpeed,
      sampleRate,
      alignment,
      normalizedAlignment,
      words,
    };
  }

  throw (
    formatErr ||
    new Error("ElevenLabs PCM çıktı formatı ile ses üretilemedi.")
  );
}

async function generateWithElevenLabs(
  text: string,
  voiceId: string,
  targetModel: string,
  speed = DEFAULT_TTS_SPEED
): Promise<CachedTtsEntry> {
  const apiKey = getElevenLabsApiKey();
  const resolvedSpeed = normalizeTtsSpeed(speed);
  let lastError: unknown;
  const maxAttempts = 3;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const result = await callElevenLabsWithTimestamps(
        apiKey,
        targetModel,
        text,
        voiceId,
        resolvedSpeed
      );
      const wavBuf = Buffer.from(result.audioBase64, "base64");
      if (!validateWavDuration(wavBuf, text, resolvedSpeed)) {
        const durSec = getWavDurationSec(wavBuf);
        lastError = new Error(
          `Üretilen ses klibi beklenenden kısa (${durSec.toFixed(
            2
          )} sn, metin: "${formatTextSnippet(text, 60)}").`
        );
        if (attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 900));
        }
        continue;
      }
      return result;
    } catch (err: unknown) {
      lastError = err;
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 500;

      if (
        status === 400 ||
        status === 401 ||
        status === 403 ||
        status === 404
      ) {
        throw err;
      }

      if (isQuotaError(err)) {
        if (attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          continue;
        }
        break;
      }

      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
    }
  }

  if (isQuotaError(lastError)) {
    const rawMsg =
      lastError instanceof Error ? lastError.message : String(lastError);
    throw Object.assign(new Error(rawMsg), {
      statusCode: 429,
      errorCode: "QUOTA_EXCEEDED",
    });
  }

  const finalMsg =
    lastError instanceof Error ? lastError.message : String(lastError);
  const hasSnippet = finalMsg.includes("metin:");
  const snippetSuffix = hasSnippet
    ? ""
    : ` (metin: "${formatTextSnippet(text, 60)}")`;
  throw new Error(
    `ElevenLabs TTS isteği başarısız oldu (${targetModel}): ${finalMsg}${snippetSuffix}`
  );
}

async function fetchGitHubRemoteTreeState(token: string): Promise<{
  branch: string;
  baseCommitSha: string;
  baseTreeSha: string;
  remoteShaByPath: Map<string, string>;
}> {
  const repoInfo = await githubApiRequest<{ default_branch?: string }>(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}`,
    token
  );
  const branch = repoInfo.default_branch?.trim() || "main";

  const refData = await githubApiRequest<{ object?: { sha?: string } }>(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/ref/heads/${encodeURIComponent(branch)}`,
    token
  );
  const baseCommitSha = refData.object?.sha || "";
  if (!GIT_SHA_PATTERN.test(baseCommitSha)) {
    throw new Error(`Dal (${branch}) başlangıç commit SHA alınamadı.`);
  }

  const baseCommit = await githubApiRequest<{ tree?: { sha?: string } }>(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/commits/${baseCommitSha}`,
    token
  );
  const baseTreeSha = baseCommit.tree?.sha || "";
  if (!GIT_SHA_PATTERN.test(baseTreeSha)) {
    throw new Error("Depo kök ağaç (tree) SHA alınamadı.");
  }

  const remoteTree = await githubApiRequest<{
    tree?: { path?: string; type?: string; sha?: string }[];
  }>(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees/${baseTreeSha}?recursive=1`,
    token
  );
  const remoteShaByPath = new Map<string, string>();
  if (Array.isArray(remoteTree.tree)) {
    for (const item of remoteTree.tree) {
      if (
        item &&
        item.type === "blob" &&
        typeof item.path === "string" &&
        typeof item.sha === "string"
      ) {
        remoteShaByPath.set(item.path, item.sha);
      }
    }
  }

  return { branch, baseCommitSha, baseTreeSha, remoteShaByPath };
}

async function startServer() {
  const app = express();

  const publicDir = path.resolve(__dirname, "public");
  const publicPhotosDir = path.resolve(publicDir, "photos");
  const publicVideosDir = path.resolve(publicDir, "videos");
  const publicDocumentsDir = path.resolve(publicDir, "documents");
  const publicAudioDir = path.resolve(publicDir, "audio");

  const distDir = path.resolve(__dirname, "dist");
  const distPhotosDir = path.resolve(distDir, "photos");
  const distVideosDir = path.resolve(distDir, "videos");
  const distDocumentsDir = path.resolve(distDir, "documents");
  const distAudioDir = path.resolve(distDir, "audio");
  const publicProjectStatePath = path.resolve(publicDir, "project-state.json");
  const distProjectStatePath = path.resolve(distDir, "project-state.json");

  for (const dir of [
    publicDir,
    publicPhotosDir,
    publicVideosDir,
    publicDocumentsDir,
    publicAudioDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  normalizeAudioFilenamesInDir(publicAudioDir);
  if (fs.existsSync(distAudioDir)) {
    normalizeAudioFilenamesInDir(distAudioDir);
  }
  for (const keepDir of [publicVideosDir, publicDocumentsDir, publicAudioDir]) {
    const keepFile = path.join(keepDir, ".gitkeep");
    if (!fs.existsSync(keepFile)) {
      fs.writeFileSync(keepFile, "", "utf-8");
    }
  }

  const writeFileAtomicServer = (targetPath: string, data: string | Buffer) => {
    const parentDir = path.dirname(targetPath);
    fs.mkdirSync(parentDir, { recursive: true });
    if (fs.existsSync(targetPath)) {
      const stat = fs.lstatSync(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`Güvenli olmayan hedef dosya: ${path.basename(targetPath)}`);
      }
    }
    const tmpPath = path.join(
      parentDir,
      `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}`
    );
    if (typeof data === "string") {
      fs.writeFileSync(tmpPath, data, "utf-8");
    } else {
      fs.writeFileSync(tmpPath, data);
    }
    fs.renameSync(tmpPath, targetPath);
  };

  const buildCurrentWorkspaceShaMap = (): Map<string, string> => {
    const map = new Map<string, string>();
    const files = collectProjectSourceFiles(__dirname, new Set());
    for (const f of files) {
      map.set(f.repoPath, f.blobSha);
    }
    if (fs.existsSync(publicProjectStatePath)) {
      try {
        const buf = fs.readFileSync(publicProjectStatePath);
        map.set("public/project-state.json", computeGitBlobSha(buf));
      } catch {
        // Ignore
      }
    }
    const audioFiles = listLocalPublicAudioFilenames(publicAudioDir);
    for (const name of audioFiles) {
      const resolved = path.resolve(publicAudioDir, name);
      if (!resolved.startsWith(publicAudioDir + path.sep)) continue;
      try {
        const buf = fs.readFileSync(resolved);
        map.set(`public/audio/${name}`, computeGitBlobSha(buf));
      } catch {
        // Ignore
      }
    }
    return map;
  };

  let bootSnapshotShas = buildCurrentWorkspaceShaMap();
  const sessionDeletedRepoPaths = new Set<string>();

  app.post(
    "/api/media/upload",
    express.raw({ type: "*/*", limit: "64mb" }),
    (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const rawQueryName =
          typeof req.query.filename === "string" ? req.query.filename : "";
        const rawHeaderName =
          typeof req.headers["x-filename"] === "string"
            ? decodeURIComponent(req.headers["x-filename"])
            : "";
        const rawName = (rawQueryName || rawHeaderName).trim();
        if (!rawName) {
          res.status(400).json({
            ok: false,
            error: "Yüklenecek dosya adı belirtilmedi.",
          });
          return;
        }

        const rawFolder =
          typeof req.query.folder === "string"
            ? req.query.folder
            : typeof req.headers["x-target-folder"] === "string"
              ? decodeURIComponent(req.headers["x-target-folder"])
              : "";
        const trimmedFolder = rawFolder.trim();

        const fileBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (fileBuf.byteLength <= 0) {
          res.status(400).json({
            ok: false,
            error: "Boş dosya yüklenemez.",
          });
          return;
        }
        if (fileBuf.byteLength > MAX_MEDIA_ASSET_BYTES) {
          res.status(413).json({
            ok: false,
            error: "Dosya boyutu 45 MB sınırını aşıyor.",
          });
          return;
        }

        if (trimmedFolder) {
          const resolvedTarget = resolveSafeTargetUploadDir(__dirname, trimmedFolder);
          if (!resolvedTarget) {
            res.status(400).json({
              ok: false,
              error:
                "Geçersiz hedef klasör. 'public/...' veya 'src/assets/...' altında geçerli bir klasör seçin.",
            });
            return;
          }

          const safeName = sanitizeCustomFolderFilename(rawName);
          fs.mkdirSync(resolvedTarget.absPublicOrAssetDir, { recursive: true });
          const targetAbsPath = path.resolve(
            resolvedTarget.absPublicOrAssetDir,
            safeName
          );
          if (
            !targetAbsPath.startsWith(
              resolvedTarget.absPublicOrAssetDir + path.sep
            )
          ) {
            res.status(400).json({ ok: false, error: "Geçersiz hedef dosya yolu." });
            return;
          }
          writeFileAtomicServer(targetAbsPath, fileBuf);

          if (resolvedTarget.absDistMirrorDir && fs.existsSync(distDir)) {
            fs.mkdirSync(resolvedTarget.absDistMirrorDir, { recursive: true });
            const distAbsPath = path.resolve(
              resolvedTarget.absDistMirrorDir,
              safeName
            );
            if (
              distAbsPath.startsWith(resolvedTarget.absDistMirrorDir + path.sep)
            ) {
              writeFileAtomicServer(distAbsPath, fileBuf);
            }
          }

          const repoPath = `${resolvedTarget.repoFolder}/${safeName}`;
          sessionDeletedRepoPaths.delete(repoPath);

          const detectedCategory =
            classifyMediaCategory(safeName) || "documents";
          const publicUrl =
            resolvedTarget.urlPrefix !== null
              ? `${resolvedTarget.urlPrefix}/${encodeURIComponent(safeName)}`
              : `/api/background/image/stone-wall?v=${Date.now()}`;

          const library = listPublicMediaLibrary(publicDir);
          res.json({
            ok: true,
            category: detectedCategory,
            folder: resolvedTarget.repoFolder,
            name: safeName,
            url: publicUrl,
            repoPath,
            sizeBytes: fileBuf.byteLength,
            backgroundUpdatedAtMs: getBackgroundImagesUpdatedAtMs(__dirname),
            library,
          });
          return;
        }

        const safeName = sanitizeUploadedMediaFilename(rawName);
        const mimeHint =
          typeof req.headers["x-mime-type"] === "string"
            ? req.headers["x-mime-type"]
            : typeof req.headers["content-type"] === "string"
              ? req.headers["content-type"]
              : "";
        const category = classifyMediaCategory(safeName, mimeHint);
        if (!category) {
          res.status(400).json({
            ok: false,
            error:
              "Desteklenmeyen dosya türü. Fotoğraf (PNG/JPG/WebP/SVG), video (MP4/WebM/MOV) veya doküman (PDF/TXT/MD/CSV/DOCX/XLSX/PPTX) yükleyebilirsiniz.",
          });
          return;
        }

        const targetPublicDir =
          category === "photos"
            ? publicPhotosDir
            : category === "videos"
              ? publicVideosDir
              : publicDocumentsDir;
        const targetDistDir =
          category === "photos"
            ? distPhotosDir
            : category === "videos"
              ? distVideosDir
              : distDocumentsDir;

        const targetPublicPath = path.resolve(targetPublicDir, safeName);
        if (!targetPublicPath.startsWith(targetPublicDir + path.sep)) {
          res.status(400).json({ ok: false, error: "Geçersiz hedef dosya yolu." });
          return;
        }
        writeFileAtomicServer(targetPublicPath, fileBuf);

        if (fs.existsSync(distDir)) {
          const targetDistPath = path.resolve(targetDistDir, safeName);
          if (targetDistPath.startsWith(targetDistDir + path.sep)) {
            writeFileAtomicServer(targetDistPath, fileBuf);
          }
        }

        const repoPath = `public/${category}/${safeName}`;
        sessionDeletedRepoPaths.delete(repoPath);

        const library = listPublicMediaLibrary(publicDir);
        res.json({
          ok: true,
          category,
          folder: `public/${category}`,
          name: safeName,
          url: `/${category}/${encodeURIComponent(safeName)}`,
          repoPath,
          sizeBytes: fileBuf.byteLength,
          backgroundUpdatedAtMs: getBackgroundImagesUpdatedAtMs(__dirname),
          library,
        });
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : "Dosya klasöre kaydedilemedi.";
        res.status(500).json({ ok: false, error: message });
      }
    }
  );

  app.get("/api/background/image/:presetId", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const presetId = String(req.params.presetId || "").trim();
    const filename = BACKGROUND_PRESET_FILE_MAP[presetId];
    if (!filename) {
      res.status(404).json({ ok: false, error: "Arka plan bulunamadı." });
      return;
    }
    const assetsImgDir = path.resolve(__dirname, "src", "assets", "images");
    const resolved = path.resolve(assetsImgDir, filename);
    if (!resolved.startsWith(assetsImgDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ ok: false, error: "Arka plan dosyası bulunamadı." });
      return;
    }
    res.sendFile(resolved);
  });

  app.use(express.json({ limit: "2mb" }));

  app.get("/api/media/library", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      backgroundUpdatedAtMs: getBackgroundImagesUpdatedAtMs(__dirname),
      ...listPublicMediaLibrary(publicDir),
    });
  });

  app.delete("/api/media/file", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = req.body as {
        category?: unknown;
        filename?: unknown;
      } | null;
      const category =
        body?.category === "photos" ||
        body?.category === "videos" ||
        body?.category === "documents"
          ? body.category
          : null;
      const filename =
        typeof body?.filename === "string" ? body.filename.trim() : "";

      if (!category || !isSafeMediaEntryName(filename)) {
        res.status(400).json({
          ok: false,
          error: "Geçersiz klasör veya dosya adı.",
        });
        return;
      }

      const targetPublicDir =
        category === "photos"
          ? publicPhotosDir
          : category === "videos"
            ? publicVideosDir
            : publicDocumentsDir;
      const targetDistDir =
        category === "photos"
          ? distPhotosDir
          : category === "videos"
            ? distVideosDir
            : distDocumentsDir;

      const resolvedPublic = path.resolve(targetPublicDir, filename);
      if (!resolvedPublic.startsWith(targetPublicDir + path.sep)) {
        res.status(400).json({ ok: false, error: "Geçersiz dosya yolu." });
        return;
      }
      if (fs.existsSync(resolvedPublic)) {
        const stat = fs.lstatSync(resolvedPublic);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          res.status(400).json({ ok: false, error: "Güvenli olmayan dosya." });
          return;
        }
        fs.unlinkSync(resolvedPublic);
      }

      const resolvedDist = path.resolve(targetDistDir, filename);
      if (
        resolvedDist.startsWith(targetDistDir + path.sep) &&
        fs.existsSync(resolvedDist)
      ) {
        const stat = fs.lstatSync(resolvedDist);
        if (stat.isFile() && !stat.isSymbolicLink()) {
          fs.unlinkSync(resolvedDist);
        }
      }

      const repoPath = `public/${category}/${filename}`;
      sessionDeletedRepoPaths.add(repoPath);

      res.json({
        ok: true,
        deleted: repoPath,
        library: listPublicMediaLibrary(publicDir),
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Dosya silinemedi.";
      res.status(500).json({ ok: false, error: message });
    }
  });

  app.get("/api/health", (_req, res) => {
    const envApiKey = process.env.ELEVENLABS_API_KEY?.trim();
    const hasApiKey = Boolean(envApiKey);
    const envVoiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || "";
    const hasVoiceId = Boolean(
      envVoiceId && VOICE_ID_PATTERN.test(envVoiceId)
    );

    let cacheFileCount = 0;
    try {
      cacheFileCount = fs
        .readdirSync(CACHE_DIR)
        .filter((f) => f.endsWith(".wav")).length;
    } catch {
      cacheFileCount = 0;
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      provider: "elevenlabs",
      hasApiKey,
      keySource: hasApiKey ? "ELEVENLABS_API_KEY" : null,
      hasVoiceId,
      voiceId: envVoiceId || null,
      cacheFileCount,
      defaultModel: DEFAULT_MODEL_ID,
    });
  });

  app.get("/api/studio/settings", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      if (!fs.existsSync(STUDIO_SETTINGS_PATH)) {
        res.json({ ok: true, settings: null });
        return;
      }
      const raw = fs.readFileSync(STUDIO_SETTINGS_PATH, "utf-8");
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object") {
        res.json({ ok: true, settings: null });
        return;
      }
      res.json({ ok: true, settings: parsed });
    } catch {
      res.json({ ok: true, settings: null });
    }
  });

  app.put("/api/studio/settings", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = req.body as Record<string, unknown> | null;
      if (!body || typeof body !== "object" || body.version !== 1) {
        res.status(400).json({ ok: false, error: "Geçersiz ayar biçimi." });
        return;
      }
      const serialized = JSON.stringify(body, null, 2);
      if (serialized.length > 512 * 1024) {
        res.status(413).json({ ok: false, error: "Ayar verisi çok büyük." });
        return;
      }
      const tmpPath = `${STUDIO_SETTINGS_PATH}.tmp`;
      fs.writeFileSync(tmpPath, serialized, "utf-8");
      fs.renameSync(tmpPath, STUDIO_SETTINGS_PATH);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, error: "Ayarlar kaydedilemedi." });
    }
  });

  app.get("/api/tts/voice/:voiceId", async (req, res) => {
    const rawVoiceId =
      typeof req.params.voiceId === "string" ? req.params.voiceId.trim() : "";
    if (
      !rawVoiceId ||
      rawVoiceId.toLowerCase() === "env" ||
      rawVoiceId.toLowerCase() === "default" ||
      !VOICE_ID_PATTERN.test(rawVoiceId)
    ) {
      res.json({ ok: false, voiceId: rawVoiceId, name: null });
      return;
    }

    if (voiceNameCache.has(rawVoiceId)) {
      const cachedName = voiceNameCache.get(rawVoiceId) ?? null;
      res.json({ ok: Boolean(cachedName), voiceId: rawVoiceId, name: cachedName });
      return;
    }

    const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) {
      res.json({ ok: false, voiceId: rawVoiceId, name: null });
      return;
    }

    try {
      const response = await fetch(
        `https://api.elevenlabs.io/v1/voices/${encodeURIComponent(rawVoiceId)}`,
        {
          method: "GET",
          headers: {
            "xi-api-key": apiKey,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(5000),
        }
      );

      if (!response.ok) {
        if (response.status === 404 || response.status === 400) {
          if (voiceNameCache.size >= MAX_VOICE_NAME_CACHE_ENTRIES) {
            const firstKey = voiceNameCache.keys().next().value;
            if (firstKey) voiceNameCache.delete(firstKey);
          }
          voiceNameCache.set(rawVoiceId, null);
        }
        res.json({ ok: false, voiceId: rawVoiceId, name: null });
        return;
      }

      const data = (await response.json()) as { name?: unknown };
      const resolvedName =
        typeof data.name === "string" && data.name.trim()
          ? data.name.trim()
          : null;

      if (voiceNameCache.size >= MAX_VOICE_NAME_CACHE_ENTRIES) {
        const firstKey = voiceNameCache.keys().next().value;
        if (firstKey) voiceNameCache.delete(firstKey);
      }
      voiceNameCache.set(rawVoiceId, resolvedName);
      res.json({
        ok: Boolean(resolvedName),
        voiceId: rawVoiceId,
        name: resolvedName,
      });
    } catch {
      res.json({ ok: false, voiceId: rawVoiceId, name: null });
    }
  });

  app.post("/api/tts", async (req, res) => {
    try {
      const {
        text,
        voiceId: requestedVoiceId,
        voiceName,
        preferredModel,
        speed: requestedSpeed,
        cacheOnly = false,
        bypassCache = false,
      } = req.body as {
        text?: string;
        voiceId?: string;
        voiceName?: string;
        preferredModel?: string;
        speed?: number;
        cacheOnly?: boolean;
        bypassCache?: boolean;
      };

      const cleanText = typeof text === "string" ? text.trim() : "";
      if (!cleanText || cleanText.length > 5000) {
        res.status(400).json({
          error: "Seslendirilecek metin 1 ile 5000 karakter arasında olmalıdır.",
        });
        return;
      }

      if (preferredModel && !ALLOWED_MODELS.has(preferredModel)) {
        res.status(400).json({
          error: `Geçersiz ElevenLabs TTS modeli seçildi: ${preferredModel}`,
        });
        return;
      }

      const targetModel =
        preferredModel && ALLOWED_MODELS.has(preferredModel)
          ? preferredModel
          : DEFAULT_MODEL_ID;

      const resolvedSpeed = normalizeTtsSpeed(requestedSpeed);
      const speedCacheSuffix =
        Math.abs(resolvedSpeed - DEFAULT_TTS_SPEED) >= 0.005
          ? `::spd=${resolvedSpeed.toFixed(2)}`
          : "";

      const rawVoiceCandidate = requestedVoiceId ?? voiceName;
      let resolvedVoiceId = "";
      try {
        resolvedVoiceId = resolveVoiceId(rawVoiceCandidate);
      } catch (voiceErr) {
        if (cacheOnly) {
          res.json({ cached: false });
          return;
        }
        throw voiceErr;
      }

      const cacheKey = crypto
        .createHash("sha256")
        .update(
          `${CACHE_VERSION}::${targetModel}::${resolvedVoiceId}::${cleanText}${speedCacheSuffix}`
        )
        .digest("hex");

      if (!bypassCache) {
        const cachedInMem = memoryCache.get(cacheKey);
        if (cachedInMem) {
          res.json({
            audioBase64: cachedInMem.audioBase64,
            mimeType: "audio/wav",
            modelUsed: cachedInMem.modelUsed,
            voiceId: cachedInMem.voiceId,
            speed: cachedInMem.speed ?? resolvedSpeed,
            alignment: cachedInMem.alignment,
            normalizedAlignment: cachedInMem.normalizedAlignment,
            words: cachedInMem.words,
            cached: true,
          });
          return;
        }

        const cacheWavPath = resolveCacheFilePath(cacheKey, "wav");
        const cacheMetaPath = resolveCacheFilePath(cacheKey, "json");
        if (fs.existsSync(cacheWavPath)) {
          const wavBuf = fs.readFileSync(cacheWavPath);
          if (validateWavDuration(wavBuf, cleanText, resolvedSpeed)) {
            let meta: Partial<CacheMetadataFile> = {};
            if (fs.existsSync(cacheMetaPath)) {
              try {
                meta = JSON.parse(
                  fs.readFileSync(cacheMetaPath, "utf-8")
                ) as Partial<CacheMetadataFile>;
              } catch {
                meta = {};
              }
            }
            const fileBase64 = wavBuf.toString("base64");
            const entry: CachedTtsEntry = {
              audioBase64: fileBase64,
              modelUsed: meta.modelUsed || targetModel,
              voiceId: meta.voiceId || resolvedVoiceId,
              speed: meta.speed ?? resolvedSpeed,
              sampleRate: meta.sampleRate || 24000,
              alignment: meta.alignment ?? null,
              normalizedAlignment: meta.normalizedAlignment ?? null,
              words: Array.isArray(meta.words) ? meta.words : [],
            };
            setBoundedMemoryCache(cacheKey, entry);
            res.json({
              audioBase64: entry.audioBase64,
              mimeType: "audio/wav",
              modelUsed: entry.modelUsed,
              voiceId: entry.voiceId,
              speed: entry.speed,
              alignment: entry.alignment,
              normalizedAlignment: entry.normalizedAlignment,
              words: entry.words,
              cached: true,
            });
            return;
          }
        }
      }

      if (cacheOnly) {
        res.json({
          cached: false,
        });
        return;
      }

      const generated = await generateWithElevenLabs(
        cleanText,
        resolvedVoiceId,
        targetModel,
        resolvedSpeed
      );

      const finalKey = crypto
        .createHash("sha256")
        .update(
          `${CACHE_VERSION}::${generated.modelUsed}::${generated.voiceId}::${cleanText}${speedCacheSuffix}`
        )
        .digest("hex");

      const audioBuf = Buffer.from(generated.audioBase64, "base64");
      const metaPayload: CacheMetadataFile = {
        modelUsed: generated.modelUsed,
        voiceId: generated.voiceId,
        speed: generated.speed ?? resolvedSpeed,
        sampleRate: generated.sampleRate,
        alignment: generated.alignment,
        normalizedAlignment: generated.normalizedAlignment,
        words: generated.words,
        createdAt: Date.now(),
      };

      setBoundedMemoryCache(finalKey, generated);
      fs.writeFileSync(resolveCacheFilePath(finalKey, "wav"), audioBuf);
      fs.writeFileSync(
        resolveCacheFilePath(finalKey, "json"),
        JSON.stringify(metaPayload)
      );

      res.json({
        audioBase64: generated.audioBase64,
        mimeType: "audio/wav",
        modelUsed: generated.modelUsed,
        voiceId: generated.voiceId,
        speed: generated.speed ?? resolvedSpeed,
        alignment: generated.alignment,
        normalizedAlignment: generated.normalizedAlignment,
        words: generated.words,
        cached: false,
      });
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : typeof err === "object" && err !== null && "status" in err
            ? Number((err as { status?: number }).status)
            : 500;

      const errorCode =
        typeof err === "object" && err !== null && "errorCode" in err
          ? String((err as { errorCode?: string }).errorCode)
          : status === 429
            ? "QUOTA_EXCEEDED"
            : status === 401 || status === 403
              ? "AUTH_ERROR"
              : "TTS_ERROR";

      const message =
        err instanceof Error
          ? err.message
          : "ElevenLabs seslendirme sırasında bir hata oluştu.";

      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: message,
        errorCode,
      });
    }
  });

  // Directory paths already initialized at top of startServer()

  app.get("/project-state.json", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const targetPath = fs.existsSync(publicProjectStatePath)
      ? publicProjectStatePath
      : fs.existsSync(distProjectStatePath)
        ? distProjectStatePath
        : null;
    if (!targetPath) {
      res.status(404).json({ error: "project-state.json bulunamadı." });
      return;
    }
    res.type("application/json").sendFile(targetPath);
  });

  const writeFileAtomic = (targetPath: string, data: string | Buffer) => {
    const parentDir = path.dirname(targetPath);
    fs.mkdirSync(parentDir, { recursive: true });
    if (fs.existsSync(targetPath)) {
      const stat = fs.lstatSync(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`Güvenli olmayan hedef dosya: ${path.basename(targetPath)}`);
      }
    }
    const tmpPath = path.join(
      parentDir,
      `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}`
    );
    if (typeof data === "string") {
      fs.writeFileSync(tmpPath, data, "utf-8");
    } else {
      fs.writeFileSync(tmpPath, data);
    }
    fs.renameSync(tmpPath, targetPath);
  };

  const resolveAudioFilePathInDir = (
    baseDir: string,
    filename: string
  ): string => {
    if (!isValidRepoAudioFilename(filename)) {
      throw Object.assign(
        new Error(`Geçersiz ses dosya adı: ${filename || "(boş)"}`),
        { statusCode: 400 }
      );
    }
    const resolved = path.resolve(baseDir, filename);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw Object.assign(new Error("Geçersiz ses dosya yolu."), {
        statusCode: 400,
      });
    }
    if (fs.existsSync(resolved)) {
      const stat = fs.lstatSync(resolved);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw Object.assign(
          new Error(`Güvenli olmayan ses dosyası: ${filename}`),
          { statusCode: 400 }
        );
      }
    }
    return resolved;
  };

  app.put(
    "/api/project-state",
    express.json({ limit: "3mb" }),
    (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const body = req.body as Record<string, unknown> | null;
        const candidate =
          body &&
          typeof body === "object" &&
          !Array.isArray(body) &&
          "projectState" in body &&
          body.projectState &&
          typeof body.projectState === "object"
            ? (body.projectState as Record<string, unknown>)
            : body;

        if (
          !candidate ||
          typeof candidate !== "object" ||
          Array.isArray(candidate) ||
          candidate.version !== 1 ||
          typeof candidate.scenes !== "object" ||
          candidate.scenes === null ||
          Array.isArray(candidate.scenes)
        ) {
          res.status(400).json({
            ok: false,
            error: "Geçersiz proje durumu (projectState) biçimi.",
          });
          return;
        }

        const serialized = JSON.stringify(candidate, null, 2) + "\n";
        if (Buffer.byteLength(serialized, "utf-8") > 2 * 1024 * 1024) {
          res.status(413).json({
            ok: false,
            error: "Proje durumu verisi boyut sınırını (2 MB) aşıyor.",
          });
          return;
        }

        writeFileAtomic(publicProjectStatePath, serialized);
        if (fs.existsSync(path.dirname(distProjectStatePath))) {
          writeFileAtomic(distProjectStatePath, serialized);
        }
        writeFileAtomic(STUDIO_SETTINGS_PATH, serialized);

        res.json({
          ok: true,
          updatedAt:
            typeof candidate.updatedAt === "number"
              ? candidate.updatedAt
              : Date.now(),
        });
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : "Proje durumu sunucu dosyalarına kaydedilemedi.";
        res.status(500).json({ ok: false, error: message });
      }
    }
  );

  const audioMetaPath = path.resolve(publicAudioDir, ".audio-meta.json");
  type AudioMetaEntry = { voiceId?: string; speed?: number; updatedAt?: number };
  const readAudioMetaMap = (): Record<string, AudioMetaEntry> => {
    try {
      if (!fs.existsSync(audioMetaPath)) return {};
      const raw = fs.readFileSync(audioMetaPath, "utf-8");
      const parsed = JSON.parse(raw) as { files?: Record<string, AudioMetaEntry> } | null;
      if (parsed && parsed.files && typeof parsed.files === "object") {
        return parsed.files;
      }
    } catch {
      // Ignore corrupt audio metadata
    }
    return {};
  };
  const writeAudioMetaMap = (filesMap: Record<string, AudioMetaEntry>) => {
    try {
      writeFileAtomic(
        audioMetaPath,
        JSON.stringify({ version: 1, files: filesMap }, null, 2) + "\n"
      );
    } catch {
      // Non-fatal metadata persistence failure
    }
  };

  app.get("/api/audio/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const files = listLocalPublicAudioFilenames(publicAudioDir).filter((name) =>
      isValidRepoAudioFilename(name)
    );
    const storedMeta = readAudioMetaMap();
    const projectSceneVoiceByIndex = new Map<number, string>();
    try {
      if (fs.existsSync(publicProjectStatePath)) {
        const psRaw = fs.readFileSync(publicProjectStatePath, "utf-8");
        const ps = JSON.parse(psRaw) as {
          scenes?: Record<string, { lastGeneratedVoiceId?: unknown }>;
        } | null;
        if (ps && ps.scenes && typeof ps.scenes === "object") {
          for (const [sid, patch] of Object.entries(ps.scenes)) {
            const m = /^scene-(\d+)$/i.exec(sid);
            const v =
              typeof patch?.lastGeneratedVoiceId === "string"
                ? patch.lastGeneratedVoiceId.trim()
                : "";
            if (
              m &&
              v &&
              v !== "public/audio" &&
              v !== "env" &&
              VOICE_ID_PATTERN.test(v)
            ) {
              projectSceneVoiceByIndex.set(Number(m[1]), v);
            }
          }
        }
      }
    } catch {
      // Ignore project-state fallback read error
    }

    const voiceByFile: Record<string, string> = {};
    const speedByFile: Record<string, number> = {};
    for (const file of files) {
      const storedSpeed = storedMeta[file]?.speed;
      if (
        typeof storedSpeed === "number" &&
        Number.isFinite(storedSpeed) &&
        storedSpeed >= 0.5 &&
        storedSpeed <= 2.0
      ) {
        speedByFile[file] = Math.round(storedSpeed * 100) / 100;
      }
      const explicitVoice = storedMeta[file]?.voiceId?.trim();
      if (
        explicitVoice &&
        explicitVoice !== "public/audio" &&
        explicitVoice !== "env"
      ) {
        voiceByFile[file] = explicitVoice;
        continue;
      }
      const slotKey = parseRepoAudioSlotKey(file);
      if (slotKey) {
        const sceneIdx = Number(slotKey.split("-")[0]);
        const fallbackVoice = projectSceneVoiceByIndex.get(sceneIdx);
        if (fallbackVoice) {
          voiceByFile[file] = fallbackVoice;
        }
      }
    }
    res.json({ ok: true, files, voiceByFile, speedByFile });
  });

  app.post(
    "/api/audio/sync-file",
    express.json({ limit: "15mb" }),
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const body = req.body as {
          filename?: unknown;
          base64?: unknown;
          voiceId?: unknown;
          speed?: unknown;
        } | null;

        const filename =
          typeof body?.filename === "string" ? body.filename.trim() : "";
        if (!isValidRepoAudioFilename(filename)) {
          res.status(400).json({
            ok: false,
            error: `Geçersiz ses dosya adı: ${filename || "(boş)"}`,
          });
          return;
        }

        const rawBase64 =
          typeof body?.base64 === "string"
            ? body.base64.replace(/\s+/g, "")
            : "";
        if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
          res.status(400).json({
            ok: false,
            error: `Geçersiz MP3 base64 verisi: ${filename}`,
          });
          return;
        }

        const mp3Buf = Buffer.from(rawBase64, "base64");
        if (!isValidMp3Buffer(mp3Buf)) {
          res.status(400).json({
            ok: false,
            error: `MP3 dosya biçimi veya boyutu geçersiz: ${filename}`,
          });
          return;
        }

        if (await isMp3AudioSilent(mp3Buf)) {
          res.status(422).json({
            ok: false,
            error: `Sessiz (boş) ses verisi sunucudaki dosyanın üzerine yazılamaz: ${filename}`,
          });
          return;
        }

        const slotKey = parseRepoAudioSlotKey(filename);
        const removedSlotNames: string[] = [];
        const cleanupOtherSlotFiles = (dirPath: string, trackDeleted: boolean) => {
          if (!slotKey || !fs.existsSync(dirPath)) return;
          const entries = fs.readdirSync(dirPath, { withFileTypes: true });
          for (const entry of entries) {
            if (!entry.isFile() || entry.name === filename) continue;
            if (!isValidRepoAudioFilename(entry.name)) continue;
            if (parseRepoAudioSlotKey(entry.name) !== slotKey) continue;
            const absOld = resolveAudioFilePathInDir(dirPath, entry.name);
            fs.unlinkSync(absOld);
            if (trackDeleted) {
              removedSlotNames.push(entry.name);
              sessionDeletedRepoPaths.add(`public/audio/${entry.name}`);
            }
          }
        };

        const targetPublicPath = resolveAudioFilePathInDir(
          publicAudioDir,
          filename
        );
        writeFileAtomic(targetPublicPath, mp3Buf);
        cleanupOtherSlotFiles(publicAudioDir, true);
        sessionDeletedRepoPaths.delete(`public/audio/${filename}`);

        if (fs.existsSync(path.dirname(distAudioDir))) {
          const targetDistPath = resolveAudioFilePathInDir(
            distAudioDir,
            filename
          );
          writeFileAtomic(targetDistPath, mp3Buf);
          cleanupOtherSlotFiles(distAudioDir, false);
        }

        const rawVoiceId =
          typeof body?.voiceId === "string" ? body.voiceId.trim() : "";
        const validVoiceId =
          rawVoiceId &&
          rawVoiceId !== "public/audio" &&
          rawVoiceId !== "env" &&
          VOICE_ID_PATTERN.test(rawVoiceId)
            ? rawVoiceId
            : undefined;
        const speedVal =
          typeof body?.speed === "number" && Number.isFinite(body.speed)
            ? normalizeTtsSpeed(body.speed)
            : undefined;
        const metaMap = readAudioMetaMap();
        for (const oldName of removedSlotNames) {
          delete metaMap[oldName];
        }
        metaMap[filename] = {
          ...(metaMap[filename] || {}),
          ...(validVoiceId ? { voiceId: validVoiceId } : {}),
          ...(typeof speedVal === "number" ? { speed: speedVal } : {}),
          updatedAt: Date.now(),
        };
        writeAudioMetaMap(metaMap);

        res.json({
          ok: true,
          filename,
          bytes: mp3Buf.byteLength,
          voiceId: metaMap[filename]?.voiceId ?? null,
        });
      } catch (err: unknown) {
        const status =
          typeof err === "object" && err !== null && "statusCode" in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 500;
        const message =
          err instanceof Error
            ? err.message
            : "Ses dosyası sunucuya kaydedilemedi.";
        res
          .status(status >= 400 && status < 600 ? status : 500)
          .json({ ok: false, error: message });
      }
    }
  );

  app.post("/api/audio/reconcile", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = req.body as {
        keepFilenames?: unknown;
        renames?: unknown;
      } | null;

      if (
        !Array.isArray(body?.keepFilenames) ||
        body.keepFilenames.length > MAX_COMMIT_FILES
      ) {
        res.status(400).json({
          ok: false,
          error: "Geçersiz keepFilenames listesi.",
        });
        return;
      }

      const keepSet = new Set<string>();
      for (const rawName of body.keepFilenames) {
        const name = typeof rawName === "string" ? rawName.trim() : "";
        if (!isValidRepoAudioFilename(name)) {
          res.status(400).json({
            ok: false,
            error: `Geçersiz dosya adı: ${name || "(boş)"}`,
          });
          return;
        }
        keepSet.add(name);
      }

      const validRenames: { from: string; to: string }[] = [];
      if (body.renames !== undefined) {
        if (
          !Array.isArray(body.renames) ||
          body.renames.length > MAX_COMMIT_FILES
        ) {
          res.status(400).json({
            ok: false,
            error: "Geçersiz renames listesi.",
          });
          return;
        }
        const seenFrom = new Set<string>();
        const seenTo = new Set<string>();
        for (const item of body.renames) {
          if (!item || typeof item !== "object") {
            res.status(400).json({ ok: false, error: "Geçersiz rename kaydı." });
            return;
          }
          const r = item as { from?: unknown; to?: unknown };
          const from = typeof r.from === "string" ? r.from.trim() : "";
          const to = typeof r.to === "string" ? r.to.trim() : "";
          if (
            !isValidRepoAudioFilename(from) ||
            !isValidRepoAudioFilename(to)
          ) {
            res.status(400).json({
              ok: false,
              error: `Geçersiz rename dosya adı: ${from} -> ${to}`,
            });
            return;
          }
          if (seenFrom.has(from) || seenTo.has(to)) {
            res.status(400).json({
              ok: false,
              error: "Tekrarlayan rename kaynağı veya hedefi.",
            });
            return;
          }
          seenFrom.add(from);
          seenTo.add(to);
          if (from !== to) {
            validRenames.push({ from, to });
          }
        }
      }

      const applyReconcileInDir = (dirPath: string) => {
        if (!fs.existsSync(dirPath)) return [] as string[];

        // Phase 1 & 2: Two-step collision-safe rename (also fallback by slot key)
        const staged: { tmpPath: string; toPath: string }[] = [];
        for (let i = 0; i < validRenames.length; i++) {
          const { from, to } = validRenames[i];
          let fromPath = resolveAudioFilePathInDir(dirPath, from);
          if (!fs.existsSync(fromPath)) {
            const fromSlot = parseRepoAudioSlotKey(from);
            if (fromSlot) {
              const slotMatch = fs
                .readdirSync(dirPath, { withFileTypes: true })
                .find(
                  (e) =>
                    e.isFile() &&
                    isValidRepoAudioFilename(e.name) &&
                    parseRepoAudioSlotKey(e.name) === fromSlot
                );
              if (slotMatch) {
                fromPath = resolveAudioFilePathInDir(dirPath, slotMatch.name);
              }
            }
          }
          const toPath = resolveAudioFilePathInDir(dirPath, to);
          if (!fs.existsSync(fromPath)) continue;
          const tmpPath = path.join(
            dirPath,
            `.remap-${process.pid}-${Date.now()}-${i}.tmp`
          );
          fs.renameSync(fromPath, tmpPath);
          staged.push({ tmpPath, toPath });
        }
        for (const pair of staged) {
          fs.renameSync(pair.tmpPath, pair.toPath);
        }

        // Phase 3: Remove obsolete studio audio files not in keepSet
        const removed: string[] = [];
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          if (!isValidRepoAudioFilename(entry.name)) continue;
          if (keepSet.has(entry.name)) continue;
          const absPath = resolveAudioFilePathInDir(dirPath, entry.name);
          fs.unlinkSync(absPath);
          removed.push(entry.name);
        }
        return removed;
      };

      const removedPublic = applyReconcileInDir(publicAudioDir);
      if (fs.existsSync(distAudioDir)) {
        applyReconcileInDir(distAudioDir);
      }

      for (const removedName of removedPublic) {
        sessionDeletedRepoPaths.add(`public/audio/${removedName}`);
      }
      for (const pair of validRenames) {
        sessionDeletedRepoPaths.delete(`public/audio/${pair.to}`);
      }

      const keptFiles = listLocalPublicAudioFilenames(publicAudioDir).filter(
        (name) => isValidRepoAudioFilename(name)
      );
      for (const kept of keptFiles) {
        sessionDeletedRepoPaths.delete(`public/audio/${kept}`);
      }

      if (validRenames.length > 0 || removedPublic.length > 0) {
        const metaMap = readAudioMetaMap();
        const stagedMeta: Record<string, AudioMetaEntry> = {};
        for (const pair of validRenames) {
          if (metaMap[pair.from]) {
            stagedMeta[pair.to] = metaMap[pair.from];
            delete metaMap[pair.from];
          }
        }
        Object.assign(metaMap, stagedMeta);
        for (const removedName of removedPublic) {
          delete metaMap[removedName];
        }
        writeAudioMetaMap(metaMap);
      }

      res.json({
        ok: true,
        removedFiles: removedPublic.sort((a, b) => a.localeCompare(b)),
        keptFiles,
      });
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 500;
      const message =
        err instanceof Error
          ? err.message
          : "Sunucu ses dosyaları güncellenemedi.";
      res
        .status(status >= 400 && status < 600 ? status : 500)
        .json({ ok: false, error: message });
    }
  });

  app.post("/api/audio/delete-files", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = req.body as { filenames?: unknown } | null;
      if (
        !Array.isArray(body?.filenames) ||
        body.filenames.length === 0 ||
        body.filenames.length > MAX_COMMIT_FILES
      ) {
        res.status(400).json({
          ok: false,
          error: "Geçersiz silinecek dosya listesi.",
        });
        return;
      }

      const targetNames: string[] = [];
      for (const rawName of body.filenames) {
        const name = typeof rawName === "string" ? rawName.trim() : "";
        if (!isValidRepoAudioFilename(name)) {
          res.status(400).json({
            ok: false,
            error: `Geçersiz ses dosya adı: ${name || "(boş)"}`,
          });
          return;
        }
        targetNames.push(name);
      }

      const targetSlots = new Set<string>();
      for (const name of targetNames) {
        const slot = parseRepoAudioSlotKey(name);
        if (slot) targetSlots.add(slot);
      }

      const deleteMatchingInDir = (dirPath: string, trackDeleted: boolean) => {
        const deleted: string[] = [];
        if (!fs.existsSync(dirPath)) return deleted;
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        const targetSet = new Set(targetNames);
        for (const entry of entries) {
          if (!entry.isFile() || !isValidRepoAudioFilename(entry.name)) continue;
          const slot = parseRepoAudioSlotKey(entry.name);
          if (!targetSet.has(entry.name) && (!slot || !targetSlots.has(slot))) {
            continue;
          }
          const absPath = resolveAudioFilePathInDir(dirPath, entry.name);
          fs.unlinkSync(absPath);
          deleted.push(entry.name);
          if (trackDeleted) {
            sessionDeletedRepoPaths.add(`public/audio/${entry.name}`);
          }
        }
        return deleted;
      };

      const deletedFiles = deleteMatchingInDir(publicAudioDir, true);
      if (fs.existsSync(distAudioDir)) {
        deleteMatchingInDir(distAudioDir, false);
      }

      if (deletedFiles.length > 0) {
        const metaMap = readAudioMetaMap();
        for (const df of deletedFiles) {
          delete metaMap[df];
        }
        writeAudioMetaMap(metaMap);
      }

      res.json({
        ok: true,
        deletedFiles: deletedFiles.sort((a, b) => a.localeCompare(b)),
      });
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 500;
      const message =
        err instanceof Error
          ? err.message
          : "Sunucu ses dosyaları silinemedi.";
      res
        .status(status >= 400 && status < 600 ? status : 500)
        .json({ ok: false, error: message });
    }
  });

  app.get("/api/github/status", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const includeTree = req.query.includeTree === "1";
    const localAudioFiles = listLocalPublicAudioFilenames(publicAudioDir);
    const token = process.env.GITHUB_TOKEN?.trim();
    if (!token) {
      res.status(403).json({
        ok: false,
        hasToken: false,
        repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
        localAudioFiles,
        error:
          "GITHUB_TOKEN tanımlı değil. Secrets panelinden mehmet315/SEKAR deposuna yazma yetkili GitHub belirtecini ekleyin.",
        errorCode: "GITHUB_TOKEN_MISSING",
      });
      return;
    }

    try {
      const repoInfo = await githubApiRequest<{
        default_branch?: string;
        permissions?: { push?: boolean; admin?: boolean };
      }>(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}`, token);

      const canPush = repoInfo.permissions?.push !== false;
      if (!canPush) {
        res.status(403).json({
          ok: false,
          hasToken: true,
          repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
          defaultBranch: repoInfo.default_branch || "main",
          canPush: false,
          localAudioFiles,
          error: `GITHUB_TOKEN hesabının ${GITHUB_OWNER}/${GITHUB_REPO} deposuna yazma (push) yetkisi bulunmuyor.`,
          errorCode: "GITHUB_PERMISSION_ERROR",
        });
        return;
      }

      let remoteTreeShas: Record<string, string> | undefined;
      if (includeTree) {
        const treeState = await fetchGitHubRemoteTreeState(token);
        remoteTreeShas = Object.fromEntries(treeState.remoteShaByPath.entries());
      }

      res.json({
        ok: true,
        hasToken: true,
        repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
        defaultBranch: repoInfo.default_branch || "main",
        canPush: true,
        localAudioFiles,
        ...(remoteTreeShas ? { remoteTreeShas } : {}),
      });
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 500;
      const errorCode =
        typeof err === "object" && err !== null && "errorCode" in err
          ? String((err as { errorCode?: string }).errorCode)
          : "GITHUB_API_ERROR";
      const message =
        err instanceof Error
          ? err.message
          : "GitHub depo durumu kontrol edilemedi.";
      res.status(status >= 400 && status < 600 ? status : 500).json({
        ok: false,
        hasToken: true,
        repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
        localAudioFiles,
        error: message,
        errorCode,
      });
    }
  });

  app.get("/api/github/diff", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const token = getGitHubToken();
      const { branch, remoteShaByPath } = await fetchGitHubRemoteTreeState(token);
      const currentMap = buildCurrentWorkspaceShaMap();

      const changedFiles: {
        path: string;
        folder: string;
        action: "added" | "modified" | "deleted";
        changedSinceAppLoad: boolean;
      }[] = [];
      let unchangedCount = 0;

      for (const [repoPath, localSha] of currentMap.entries()) {
        const remoteSha = remoteShaByPath.get(repoPath);
        const changedSinceAppLoad = bootSnapshotShas.get(repoPath) !== localSha;
        if (!remoteSha) {
          changedFiles.push({
            path: repoPath,
            folder: getRepoFolder(repoPath),
            action: "added",
            changedSinceAppLoad,
          });
        } else if (remoteSha !== localSha) {
          changedFiles.push({
            path: repoPath,
            folder: getRepoFolder(repoPath),
            action: "modified",
            changedSinceAppLoad,
          });
        } else {
          unchangedCount++;
        }
      }

      const deletedCandidates = new Set<string>(sessionDeletedRepoPaths);
      for (const bootPath of bootSnapshotShas.keys()) {
        if (!currentMap.has(bootPath)) {
          deletedCandidates.add(bootPath);
        }
      }
      for (const delPath of deletedCandidates) {
        if (!currentMap.has(delPath) && remoteShaByPath.has(delPath)) {
          changedFiles.push({
            path: delPath,
            folder: getRepoFolder(delPath),
            action: "deleted",
            changedSinceAppLoad: true,
          });
        }
      }

      changedFiles.sort((a, b) => a.path.localeCompare(b.path));
      const changedFolders = Array.from(
        new Set(changedFiles.map((f) => f.folder))
      ).sort((a, b) => a.localeCompare(b));

      res.json({
        ok: true,
        repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
        branch,
        changedFiles,
        changedFolders,
        unchangedCount,
      });
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 500;
      const message =
        err instanceof Error
          ? err.message
          : "GitHub farkı hesaplanamadı.";
      res
        .status(status >= 400 && status < 600 ? status : 500)
        .json({ ok: false, error: message });
    }
  });

  app.post(
    "/api/github/upload-blob",
    express.json({ limit: "15mb" }),
    async (req, res) => {
      try {
        const token = getGitHubToken();
        const body = req.body as {
          filename?: unknown;
          base64?: unknown;
        } | null;

        const filename =
          typeof body?.filename === "string" ? body.filename.trim() : "";
        if (!isValidRepoAudioFilename(filename)) {
          res.status(400).json({
            ok: false,
            error: `Geçersiz ses dosya adı: ${filename || "(boş)"}`,
          });
          return;
        }

        const rawBase64 =
          typeof body?.base64 === "string"
            ? body.base64.replace(/\s+/g, "")
            : "";
        if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
          res.status(400).json({
            ok: false,
            error: `Geçersiz MP3 base64 verisi: ${filename}`,
          });
          return;
        }

        const mp3Buf = Buffer.from(rawBase64, "base64");
        if (!isValidMp3Buffer(mp3Buf)) {
          res.status(400).json({
            ok: false,
            error: `MP3 dosya biçimi veya boyutu geçersiz: ${filename}`,
          });
          return;
        }

        const blob = await githubApiRequest<{ sha?: string }>(
          `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/blobs`,
          token,
          {
            method: "POST",
            body: {
              content: rawBase64,
              encoding: "base64",
            },
          }
        );

        if (!blob.sha || !GIT_SHA_PATTERN.test(blob.sha)) {
          throw new Error(`GitHub blob SHA alınamadı (${filename}).`);
        }

        res.json({
          ok: true,
          filename,
          path: `public/audio/${filename}`,
          sha: blob.sha,
          bytes: mp3Buf.byteLength,
        });
      } catch (err: unknown) {
        const status =
          typeof err === "object" && err !== null && "statusCode" in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 500;
        const errorCode =
          typeof err === "object" && err !== null && "errorCode" in err
            ? String((err as { errorCode?: string }).errorCode)
            : "GITHUB_UPLOAD_ERROR";
        const message =
          err instanceof Error
            ? err.message
            : "MP3 dosyası GitHub'a yüklenemedi.";
        res.status(status >= 400 && status < 600 ? status : 500).json({
          ok: false,
          error: message,
          errorCode,
        });
      }
    }
  );

  app.post("/api/github/commit-audio", async (req, res) => {
    try {
      const token = getGitHubToken();
      const body = req.body as {
        files?: unknown;
        includeLocalPublicAudio?: unknown;
        includeProjectSourceFiles?: unknown;
        projectState?: unknown;
        commitMessage?: unknown;
      } | null;

      const includeLocalPublicAudio = body?.includeLocalPublicAudio !== false;
      const includeProjectSourceFiles =
        body?.includeProjectSourceFiles !== false;

      let serializedProjectState: string | null = null;
      if (body?.projectState !== undefined && body.projectState !== null) {
        const ps = body.projectState as Record<string, unknown>;
        if (
          typeof ps !== "object" ||
          Array.isArray(ps) ||
          ps.version !== 1 ||
          typeof ps.scenes !== "object" ||
          ps.scenes === null ||
          Array.isArray(ps.scenes)
        ) {
          res.status(400).json({
            ok: false,
            error: "Gönderilen proje durumu (projectState) biçimi geçersiz.",
          });
          return;
        }
        const serialized = JSON.stringify(ps, null, 2) + "\n";
        if (Buffer.byteLength(serialized, "utf-8") > 2 * 1024 * 1024) {
          res.status(413).json({
            ok: false,
            error: "Proje durumu verisi boyut sınırını (2 MB) aşıyor.",
          });
          return;
        }
        serializedProjectState = serialized;
      }

      if (!Array.isArray(body?.files) || body.files.length > MAX_COMMIT_FILES) {
        res.status(400).json({
          ok: false,
          error: `Commit edilecek dosya listesi geçersiz (en fazla ${MAX_COMMIT_FILES} dosya).`,
        });
        return;
      }

      if (
        body.files.length === 0 &&
        !includeLocalPublicAudio &&
        !includeProjectSourceFiles &&
        !serializedProjectState
      ) {
        res.status(400).json({
          ok: false,
          error:
            "Commit edilecek en az bir dosya veya proje durumu gereklidir.",
        });
        return;
      }

      const browserAudioBlobs = new Map<string, string>();
      for (const item of body.files) {
        if (!item || typeof item !== "object") {
          res.status(400).json({ ok: false, error: "Geçersiz dosya kaydı." });
          return;
        }
        const entry = item as { filename?: unknown; sha?: unknown };
        const filename =
          typeof entry.filename === "string" ? entry.filename.trim() : "";
        const sha = typeof entry.sha === "string" ? entry.sha.trim() : "";
        if (
          !isValidRepoAudioFilename(filename) ||
          !GIT_SHA_PATTERN.test(sha)
        ) {
          res.status(400).json({
            ok: false,
            error: `Geçersiz dosya adı veya SHA: ${filename || "(boş)"}`,
          });
          return;
        }
        browserAudioBlobs.set(filename, sha);
      }

      const {
        branch,
        remoteShaByPath: initialRemoteShaByPath,
      } = await fetchGitHubRemoteTreeState(token);

      const syncedFiles: {
        path: string;
        folder: string;
        action: "added" | "modified" | "deleted";
        bytes?: number;
        changedSinceAppLoad: boolean;
      }[] = [];
      let unchangedFileCount = 0;

      // 1. Browser-cached MP3 blobs: compare SHA against remote tree
      const changedBrowserAudioBlobs = new Map<string, string>();
      for (const [filename, sha] of browserAudioBlobs.entries()) {
        const repoPath = `public/audio/${filename}`;
        const remoteSha = initialRemoteShaByPath.get(repoPath);
        if (remoteSha === sha) {
          unchangedFileCount++;
        } else {
          changedBrowserAudioBlobs.set(filename, sha);
          syncedFiles.push({
            path: repoPath,
            folder: "public/audio",
            action: remoteSha ? "modified" : "added",
            changedSinceAppLoad: bootSnapshotShas.get(repoPath) !== sha,
          });
        }
      }

      const cacheFileCount = changedBrowserAudioBlobs.size;
      let localFileCount = 0;

      // 2. Local public/audio/*.mp3 files not already covered by browser cache:
      // compare local Git Blob SHA-1 against remote tree BEFORE uploading!
      const localAudioCandidatesToUpload: {
        filename: string;
        repoPath: string;
        buf: Buffer;
        localSha: string;
        action: "added" | "modified";
      }[] = [];

      const localNames = includeLocalPublicAudio
        ? listLocalPublicAudioFilenames(publicAudioDir)
        : [];
      for (const name of localNames) {
        if (browserAudioBlobs.has(name)) continue;
        if (!isSafeLocalAudioFilename(name)) continue;
        const resolved = path.resolve(publicAudioDir, name);
        if (!resolved.startsWith(publicAudioDir + path.sep)) continue;
        const mp3Buf = fs.readFileSync(resolved);
        if (!isValidMp3Buffer(mp3Buf)) continue;

        const repoPath = `public/audio/${name}`;
        const localSha = computeGitBlobSha(mp3Buf);
        const remoteSha = initialRemoteShaByPath.get(repoPath);
        if (remoteSha === localSha) {
          unchangedFileCount++;
        } else {
          localAudioCandidatesToUpload.push({
            filename: name,
            repoPath,
            buf: mp3Buf,
            localSha,
            action: remoteSha ? "modified" : "added",
          });
        }
      }

      if (
        changedBrowserAudioBlobs.size + localAudioCandidatesToUpload.length >
        MAX_COMMIT_FILES
      ) {
        res.status(400).json({
          ok: false,
          error: `Toplam dosya sayısı sınırı (${MAX_COMMIT_FILES}) aşılıyor.`,
        });
        return;
      }

      if (localAudioCandidatesToUpload.length > 0) {
        let cursor = 0;
        const concurrency = Math.min(3, localAudioCandidatesToUpload.length);
        const localResults: {
          filename: string;
          repoPath: string;
          sha: string;
          bytes: number;
          action: "added" | "modified";
          localSha: string;
        }[] = [];

        const worker = async () => {
          while (true) {
            const idx = cursor++;
            if (idx >= localAudioCandidatesToUpload.length) break;
            const candidate = localAudioCandidatesToUpload[idx];
            const blob = await githubApiRequest<{ sha?: string }>(
              `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/blobs`,
              token,
              {
                method: "POST",
                body: {
                  content: candidate.buf.toString("base64"),
                  encoding: "base64",
                },
              }
            );
            if (!blob.sha || !GIT_SHA_PATTERN.test(blob.sha)) {
              throw new Error(
                `GitHub blob SHA alınamadı (${candidate.filename}).`
              );
            }
            localResults.push({
              filename: candidate.filename,
              repoPath: candidate.repoPath,
              sha: blob.sha,
              bytes: candidate.buf.byteLength,
              action: candidate.action,
              localSha: candidate.localSha,
            });
          }
        };

        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        for (const lr of localResults) {
          if (!changedBrowserAudioBlobs.has(lr.filename)) {
            changedBrowserAudioBlobs.set(lr.filename, lr.sha);
            localFileCount++;
            syncedFiles.push({
              path: lr.repoPath,
              folder: "public/audio",
              action: lr.action,
              bytes: lr.bytes,
              changedSinceAppLoad: bootSnapshotShas.get(lr.repoPath) !== lr.localSha,
            });
          }
        }
      }

      // 3. Project source + media files (src/**, public/photos/**, public/videos/**, public/documents/**, root):
      // compare each Git Blob SHA-1 against remote tree!
      const reservedRepoPaths = new Set<string>(["public/project-state.json"]);
      for (const audioName of localNames) {
        reservedRepoPaths.add(`public/audio/${audioName}`);
      }
      for (const audioName of browserAudioBlobs.keys()) {
        reservedRepoPaths.add(`public/audio/${audioName}`);
      }

      const allProjectSourceFiles = includeProjectSourceFiles
        ? collectProjectSourceFiles(__dirname, reservedRepoPaths)
        : [];
      const changedSourceFiles: (CollectedRepoFile & {
        action: "added" | "modified";
      })[] = [];

      for (const sf of allProjectSourceFiles) {
        const remoteSha = initialRemoteShaByPath.get(sf.repoPath);
        if (remoteSha === sf.blobSha) {
          unchangedFileCount++;
        } else {
          changedSourceFiles.push({
            ...sf,
            action: remoteSha ? "modified" : "added",
          });
        }
      }

      if (
        changedBrowserAudioBlobs.size + changedSourceFiles.length >
        MAX_COMMIT_FILES
      ) {
        res.status(400).json({
          ok: false,
          error: `Toplam dosya sayısı sınırı (${MAX_COMMIT_FILES}) aşılıyor.`,
        });
        return;
      }

      const sourceTreeEntries: {
        path: string;
        mode: "100644";
        type: "blob";
        sha: string;
      }[] = [];

      if (changedSourceFiles.length > 0) {
        let srcCursor = 0;
        const srcConcurrency = Math.min(4, changedSourceFiles.length);
        const createdSourceBlobs: {
          repoPath: string;
          sha: string;
          bytes: number;
          action: "added" | "modified";
          blobSha: string;
        }[] = new Array(changedSourceFiles.length);

        const srcWorker = async () => {
          while (true) {
            const idx = srcCursor++;
            if (idx >= changedSourceFiles.length) break;
            const sf = changedSourceFiles[idx];
            const blob = await githubApiRequest<{ sha?: string }>(
              `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/blobs`,
              token,
              {
                method: "POST",
                body: {
                  content: sf.contentBase64,
                  encoding: "base64",
                },
              }
            );
            if (!blob.sha || !GIT_SHA_PATTERN.test(blob.sha)) {
              throw new Error(`GitHub blob SHA alınamadı (${sf.repoPath}).`);
            }
            createdSourceBlobs[idx] = {
              repoPath: sf.repoPath,
              sha: blob.sha,
              bytes: sf.bytes,
              action: sf.action,
              blobSha: sf.blobSha,
            };
          }
        };

        await Promise.all(
          Array.from({ length: srcConcurrency }, () => srcWorker())
        );

        for (const cb of createdSourceBlobs) {
          sourceTreeEntries.push({
            path: cb.repoPath,
            mode: "100644",
            type: "blob",
            sha: cb.sha,
          });
          syncedFiles.push({
            path: cb.repoPath,
            folder: getRepoFolder(cb.repoPath),
            action: cb.action,
            bytes: cb.bytes,
            changedSinceAppLoad:
              bootSnapshotShas.get(cb.repoPath) !== cb.blobSha,
          });
        }
      }

      // 4. public/project-state.json: compare SHA (ignoring volatile savedToGithubAt-only difference if nothing else changed? Check against real serialized diff!)
      let projectStateBlobSha: string | null = null;
      if (serializedProjectState) {
        const psBuf = Buffer.from(serializedProjectState, "utf-8");
        const psLocalSha = computeGitBlobSha(psBuf);
        const psRemoteSha = initialRemoteShaByPath.get("public/project-state.json");

        // Compare ignoring only savedToGithubAt when nothing else actually differs on GitHub
        let onlyTimestampDiffers = false;
        if (psRemoteSha && psRemoteSha !== psLocalSha && fs.existsSync(publicProjectStatePath)) {
          try {
            const existingDiskRaw = fs.readFileSync(publicProjectStatePath, "utf-8");
            const existingDiskSha = computeGitBlobSha(Buffer.from(existingDiskRaw, "utf-8"));
            if (existingDiskSha === psRemoteSha) {
              const oldObj = JSON.parse(existingDiskRaw) as Record<string, unknown>;
              const newObj = JSON.parse(serializedProjectState) as Record<string, unknown>;
              const oldComparable = JSON.stringify({
                ...oldObj,
                savedToGithubAt: null,
                updatedAt: 0,
              });
              const newComparable = JSON.stringify({
                ...newObj,
                savedToGithubAt: null,
                updatedAt: 0,
              });
              if (oldComparable === newComparable) {
                onlyTimestampDiffers = true;
              }
            }
          } catch {
            // Fall through to normal upload
          }
        }

        if (psRemoteSha === psLocalSha || onlyTimestampDiffers) {
          unchangedFileCount++;
        } else {
          const psBlob = await githubApiRequest<{ sha?: string }>(
            `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/blobs`,
            token,
            {
              method: "POST",
              body: {
                content: psBuf.toString("base64"),
                encoding: "base64",
              },
            }
          );
          if (!psBlob.sha || !GIT_SHA_PATTERN.test(psBlob.sha)) {
            throw new Error(
              "public/project-state.json için GitHub blob SHA alınamadı."
            );
          }
          projectStateBlobSha = psBlob.sha;
          syncedFiles.push({
            path: "public/project-state.json",
            folder: "public",
            action: psRemoteSha ? "modified" : "added",
            bytes: psBuf.byteLength,
            changedSinceAppLoad:
              bootSnapshotShas.get("public/project-state.json") !== psLocalSha,
          });
        }
      }

      // 5. Deletions tracked since app load
      const currentWorkspacePaths = new Set<string>();
      for (const sf of allProjectSourceFiles) currentWorkspacePaths.add(sf.repoPath);
      for (const name of localNames) currentWorkspacePaths.add(`public/audio/${name}`);
      for (const name of browserAudioBlobs.keys()) currentWorkspacePaths.add(`public/audio/${name}`);
      if (serializedProjectState || fs.existsSync(publicProjectStatePath)) {
        currentWorkspacePaths.add("public/project-state.json");
      }

      const deletionCandidates = new Set<string>(sessionDeletedRepoPaths);
      for (const bootPath of bootSnapshotShas.keys()) {
        if (!currentWorkspacePaths.has(bootPath)) {
          deletionCandidates.add(bootPath);
        }
      }

      const deletedRepoPaths: string[] = [];
      for (const delPath of deletionCandidates) {
        if (
          !currentWorkspacePaths.has(delPath) &&
          initialRemoteShaByPath.has(delPath)
        ) {
          deletedRepoPaths.push(delPath);
          syncedFiles.push({
            path: delPath,
            folder: getRepoFolder(delPath),
            action: "deleted",
            changedSinceAppLoad: true,
          });
        }
      }

      const validFiles = Array.from(changedBrowserAudioBlobs.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([filename, sha]) => ({
          filename,
          sha,
        }));

      syncedFiles.sort((a, b) => a.path.localeCompare(b.path));
      const syncedFolders = Array.from(
        new Set(syncedFiles.map((f) => f.folder))
      ).sort((a, b) => a.localeCompare(b));

      const totalCommittedFiles =
        validFiles.length +
        sourceTreeEntries.length +
        deletedRepoPaths.length +
        (projectStateBlobSha ? 1 : 0);

      if (totalCommittedFiles === 0) {
        res.json({
          ok: true,
          noChanges: true,
          repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
          branch,
          fileCount: 0,
          sourceFileCount: 0,
          totalCommittedFiles: 0,
          unchangedFileCount,
          cacheFileCount: 0,
          localFileCount: 0,
          projectStateCommitted: false,
          syncedFiles: [],
          syncedFolders: [],
        });
        return;
      }

      const rawCommitMsg =
        typeof body.commitMessage === "string" ? body.commitMessage.trim() : "";
      const commitMessage =
        rawCommitMsg.length > 0 && rawCommitMsg.length <= 200
          ? rawCommitMsg
          : `feat(studio): ${totalCommittedFiles} değişiklik (${syncedFolders.join(", ")}) GitHub'a gönderildi`;

      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const refData = await githubApiRequest<{
            object?: { sha?: string };
          }>(
            `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/ref/heads/${encodeURIComponent(branch)}`,
            token
          );
          const baseCommitSha = refData.object?.sha || "";
          if (!GIT_SHA_PATTERN.test(baseCommitSha)) {
            throw new Error(`Dal (${branch}) başlangıç commit SHA alınamadı.`);
          }

          const baseCommit = await githubApiRequest<{
            tree?: { sha?: string };
          }>(
            `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/commits/${baseCommitSha}`,
            token
          );
          const baseTreeSha = baseCommit.tree?.sha || "";
          if (!GIT_SHA_PATTERN.test(baseTreeSha)) {
            throw new Error("Depo kök ağaç (tree) SHA alınamadı.");
          }

          const treeEntries: {
            path: string;
            mode: "100644";
            type: "blob";
            sha: string | null;
          }[] = [
            ...sourceTreeEntries,
            ...validFiles.map((f) => ({
              path: `public/audio/${f.filename}`,
              mode: "100644" as const,
              type: "blob" as const,
              sha: f.sha,
            })),
            ...deletedRepoPaths.map((delPath) => ({
              path: delPath,
              mode: "100644" as const,
              type: "blob" as const,
              sha: null,
            })),
          ];
          if (projectStateBlobSha) {
            treeEntries.push({
              path: "public/project-state.json",
              mode: "100644" as const,
              type: "blob" as const,
              sha: projectStateBlobSha,
            });
          }

          const newTree = await githubApiRequest<{ sha?: string }>(
            `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees`,
            token,
            {
              method: "POST",
              body: {
                base_tree: baseTreeSha,
                tree: treeEntries,
              },
            }
          );
          const newTreeSha = newTree.sha || "";
          if (!GIT_SHA_PATTERN.test(newTreeSha)) {
            throw new Error("Yeni Git ağacı oluşturulamadı.");
          }

          const createdCommit = await githubApiRequest<{
            sha?: string;
            html_url?: string;
          }>(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/commits`, token, {
            method: "POST",
            body: {
              message: commitMessage,
              tree: newTreeSha,
              parents: [baseCommitSha],
            },
          });
          const newCommitSha = createdCommit.sha || "";
          if (!GIT_SHA_PATTERN.test(newCommitSha)) {
            throw new Error("Git commit oluşturulamadı.");
          }

          await githubApiRequest<Record<string, unknown>>(
            `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/refs/heads/${encodeURIComponent(branch)}`,
            token,
            {
              method: "PATCH",
              body: {
                sha: newCommitSha,
                force: false,
              },
            }
          );

          if (serializedProjectState && projectStateBlobSha) {
            try {
              fs.mkdirSync(publicDir, { recursive: true });
              const tmpPublic = `${publicProjectStatePath}.tmp`;
              fs.writeFileSync(tmpPublic, serializedProjectState, "utf-8");
              fs.renameSync(tmpPublic, publicProjectStatePath);

              const distParent = path.dirname(distProjectStatePath);
              if (fs.existsSync(distParent)) {
                const tmpDist = `${distProjectStatePath}.tmp`;
                fs.writeFileSync(tmpDist, serializedProjectState, "utf-8");
                fs.renameSync(tmpDist, distProjectStatePath);
              }
            } catch {
              // GitHub commit already succeeded; local sync failure should not fail commit response
            }
          }

          // Advance baseline snapshot after successful commit
          bootSnapshotShas = buildCurrentWorkspaceShaMap();
          sessionDeletedRepoPaths.clear();

          res.json({
            ok: true,
            noChanges: false,
            repo: `${GITHUB_OWNER}/${GITHUB_REPO}`,
            branch,
            fileCount: validFiles.length,
            sourceFileCount: sourceTreeEntries.length,
            totalCommittedFiles,
            unchangedFileCount,
            cacheFileCount,
            localFileCount,
            projectStateCommitted: Boolean(projectStateBlobSha),
            syncedFiles,
            syncedFolders,
            commitSha: newCommitSha,
            commitUrl:
              typeof createdCommit.html_url === "string" &&
              createdCommit.html_url.startsWith(
                `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/commit/`
              )
                ? createdCommit.html_url
                : `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/commit/${newCommitSha}`,
          });
          return;
        } catch (err: unknown) {
          lastErr = err;
          const status =
            typeof err === "object" && err !== null && "statusCode" in err
              ? Number((err as { statusCode?: number }).statusCode)
              : 500;
          if ((status === 409 || status === 422) && attempt === 0) {
            continue;
          }
          throw err;
        }
      }

      throw lastErr ?? new Error("GitHub commit tamamlanamadı.");
    } catch (err: unknown) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 500;
      const errorCode =
        typeof err === "object" && err !== null && "errorCode" in err
          ? String((err as { errorCode?: string }).errorCode)
          : "GITHUB_COMMIT_ERROR";
      const message =
        err instanceof Error
          ? err.message
          : "GitHub commit işlemi sırasında hata oluştu.";
      res.status(status >= 400 && status < 600 ? status : 500).json({
        ok: false,
        error: message,
        errorCode,
      });
    }
  });

  const setSafeStaticHeaders = (res: express.Response, filePath: string) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".svg" || ext === ".xml") {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox"
      );
    }
  };

  app.use(
    "/photos",
    express.static(publicPhotosDir, { maxAge: 0, setHeaders: setSafeStaticHeaders })
  );
  if (process.env.NODE_ENV === "production") {
    app.use(
      "/photos",
      express.static(distPhotosDir, { maxAge: 0, setHeaders: setSafeStaticHeaders })
    );
  }
  app.use("/photos", (_req, res) => {
    res.status(404).end();
  });

  app.use(
    "/videos",
    express.static(publicVideosDir, { maxAge: 0, setHeaders: setSafeStaticHeaders })
  );
  if (process.env.NODE_ENV === "production") {
    app.use(
      "/videos",
      express.static(distVideosDir, { maxAge: 0, setHeaders: setSafeStaticHeaders })
    );
  }
  app.use("/videos", (_req, res) => {
    res.status(404).end();
  });

  app.use(
    "/documents",
    express.static(publicDocumentsDir, {
      maxAge: 0,
      setHeaders: setSafeStaticHeaders,
    })
  );
  if (process.env.NODE_ENV === "production") {
    app.use(
      "/documents",
      express.static(distDocumentsDir, {
        maxAge: 0,
        setHeaders: setSafeStaticHeaders,
      })
    );
  }
  app.use("/documents", (_req, res) => {
    res.status(404).end();
  });

  app.use("/audio", express.static(publicAudioDir));
  if (process.env.NODE_ENV === "production") {
    app.use("/audio", express.static(distAudioDir));
  }
  app.use("/audio", (_req, res) => {
    res.status(404).end();
  });

  interface Mp4JobState {
    id: string;
    dir: string;
    videoPath: string;
    audioPath: string | null;
    outputPath: string;
    videoBytes: number;
    audioBytes: number;
    durationSec: number;
    status: "uploading" | "converting" | "ready" | "error";
    progressPct: number;
    outputBytes: number;
    error: string | null;
    createdAt: number;
    proc: ReturnType<typeof spawn> | null;
  }

  const MP4_JOB_ID_PATTERN = /^[a-f0-9]{16,40}$/;
  const mp4Jobs = new Map<string, Mp4JobState>();
  const MP4_JOB_TTL_MS = 2 * 60 * 60 * 1000;
  const MAX_MP4_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
  const MAX_MP4_DOWNLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

  const cleanupMp4Job = (jobId: string) => {
    const job = mp4Jobs.get(jobId);
    if (!job) return;
    mp4Jobs.delete(jobId);
    if (job.proc && !job.proc.killed) {
      try {
        job.proc.kill("SIGTERM");
      } catch {
        // Ignore
      }
      job.proc = null;
    }
    try {
      fs.rmSync(job.dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  };

  const pruneExpiredMp4Jobs = () => {
    const now = Date.now();
    for (const [id, job] of mp4Jobs.entries()) {
      if (now - job.createdAt > MP4_JOB_TTL_MS) {
        cleanupMp4Job(id);
      }
    }
  };

  app.post("/api/video/mp4/init", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    pruneExpiredMp4Jobs();
    try {
      const body = (req.body || {}) as {
        videoExt?: unknown;
        hasSeparateAudio?: unknown;
        durationSec?: unknown;
      };
      const jobId = crypto.randomBytes(12).toString("hex");
      const dir = path.join(os.tmpdir(), `sekar-mp4-${jobId}`);
      fs.mkdirSync(dir, { recursive: true });
      const videoExt = body.videoExt === "mp4" ? "mp4" : "webm";
      const hasSeparateAudio = Boolean(body.hasSeparateAudio);
      const videoPath = path.join(dir, `input.${videoExt}`);
      const audioPath = hasSeparateAudio ? path.join(dir, "master.wav") : null;
      const outputPath = path.join(dir, "output.mp4");
      fs.writeFileSync(videoPath, Buffer.alloc(0));
      if (audioPath) {
        fs.writeFileSync(audioPath, Buffer.alloc(0));
      }
      const durationSec =
        typeof body.durationSec === "number" &&
        Number.isFinite(body.durationSec) &&
        body.durationSec > 0
          ? body.durationSec
          : 0;
      mp4Jobs.set(jobId, {
        id: jobId,
        dir,
        videoPath,
        audioPath,
        outputPath,
        videoBytes: 0,
        audioBytes: 0,
        durationSec,
        status: "uploading",
        progressPct: 0,
        outputBytes: 0,
        error: null,
        createdAt: Date.now(),
        proc: null,
      });
      res.json({ ok: true, jobId });
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : "MP4 dönüştürme oturumu başlatılamadı.";
      res.status(500).json({ ok: false, error: message });
    }
  });

  app.post(
    "/api/video/mp4/chunk/:jobId",
    express.raw({ type: "*/*", limit: "16mb" }),
    (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        const jobId = String(req.params.jobId || "").trim();
        if (!MP4_JOB_ID_PATTERN.test(jobId)) {
          res.status(400).json({ ok: false, error: "Geçersiz iş kimliği." });
          return;
        }
        const job = mp4Jobs.get(jobId);
        if (!job) {
          res.status(404).json({ ok: false, error: "Dönüştürme oturumu bulunamadı." });
          return;
        }
        if (job.status !== "uploading") {
          res.status(409).json({ ok: false, error: "Oturum artık parça kabul etmiyor." });
          return;
        }
        const kind = req.query.kind === "audio" ? "audio" : "video";
        const targetPath = kind === "audio" ? job.audioPath : job.videoPath;
        if (!targetPath) {
          res.status(400).json({ ok: false, error: "Bu oturumda ses dosyası ayrılmamış." });
          return;
        }
        const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (chunk.byteLength === 0) {
          res.status(400).json({ ok: false, error: "Boş veri parçası gönderildi." });
          return;
        }
        const nextTotal =
          (kind === "audio" ? job.audioBytes : job.videoBytes) + chunk.byteLength;
        if (nextTotal > MAX_MP4_UPLOAD_BYTES) {
          res.status(413).json({
            ok: false,
            error: "Dosya boyutu maksimum sınırı (2 GB) aşıyor.",
          });
          return;
        }
        fs.appendFileSync(targetPath, chunk);
        if (kind === "audio") {
          job.audioBytes = nextTotal;
        } else {
          job.videoBytes = nextTotal;
        }
        job.createdAt = Date.now();
        res.json({ ok: true, kind, totalBytes: nextTotal });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Parça yüklenemedi.";
        res.status(500).json({ ok: false, error: message });
      }
    }
  );

  app.post("/api/video/mp4/convert/:jobId", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const jobId = String(req.params.jobId || "").trim();
      if (!MP4_JOB_ID_PATTERN.test(jobId)) {
        res.status(400).json({ ok: false, error: "Geçersiz iş kimliği." });
        return;
      }
      const job = mp4Jobs.get(jobId);
      if (!job) {
        res.status(404).json({ ok: false, error: "Dönüştürme oturumu bulunamadı." });
        return;
      }
      if (job.status === "converting") {
        res.status(202).json({ ok: true, jobId, status: "converting" });
        return;
      }
      if (job.status === "ready") {
        res.json({ ok: true, jobId, status: "ready", totalBytes: job.outputBytes });
        return;
      }
      if (job.videoBytes < 1024 || !fs.existsSync(job.videoPath)) {
        res.status(400).json({ ok: false, error: "Geçersiz veya boş video verisi." });
        return;
      }
      const body = (req.body || {}) as { durationSec?: unknown };
      if (
        typeof body.durationSec === "number" &&
        Number.isFinite(body.durationSec) &&
        body.durationSec > 0
      ) {
        job.durationSec = body.durationSec;
      }

      const useSeparateAudio = Boolean(
        job.audioPath && fs.existsSync(job.audioPath) && job.audioBytes > 44
      );
      const ffmpegArgs = useSeparateAudio && job.audioPath
        ? [
            "-y",
            "-i",
            job.videoPath,
            "-i",
            job.audioPath,
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-profile:v",
            "high",
            "-level:v",
            "4.1",
            "-pix_fmt",
            "yuv420p",
            "-vsync",
            "cfr",
            "-r",
            "30",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-max_muxing_queue_size",
            "4096",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            job.outputPath,
          ]
        : [
            "-y",
            "-i",
            job.videoPath,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-profile:v",
            "high",
            "-level:v",
            "4.1",
            "-pix_fmt",
            "yuv420p",
            "-vsync",
            "cfr",
            "-r",
            "30",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-max_muxing_queue_size",
            "4096",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            job.outputPath,
          ];

      job.status = "converting";
      job.progressPct = 1;
      job.error = null;
      job.createdAt = Date.now();

      const stderrChunks: string[] = [];
      let stdoutBuf = "";
      const proc = spawn("ffmpeg", ffmpegArgs);
      job.proc = proc;

      proc.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.startsWith("out_time_us=") || line.startsWith("out_time_ms=")) {
            const rawNum = Number(line.split("=")[1]?.trim());
            if (Number.isFinite(rawNum) && rawNum >= 0 && job.durationSec > 0) {
              const outSec = rawNum / 1_000_000;
              const pct = Math.min(99, Math.max(1, Math.round((outSec / job.durationSec) * 100)));
              job.progressPct = Math.max(job.progressPct, pct);
              job.createdAt = Date.now();
            }
          }
        }
      });

      proc.stderr?.on("data", (d: Buffer) => {
        const text = d.toString("utf8");
        stderrChunks.push(text);
        if (stderrChunks.length > 25) stderrChunks.shift();
      });

      proc.on("error", (err) => {
        job.proc = null;
        if (!mp4Jobs.has(jobId)) return;
        job.status = "error";
        job.error = `FFmpeg başlatılamadı: ${err.message}`;
      });

      proc.on("close", (code) => {
        job.proc = null;
        if (!mp4Jobs.has(jobId)) return;
        if (code === 0 && fs.existsSync(job.outputPath)) {
          try {
            const stat = fs.statSync(job.outputPath);
            if (stat.size >= 1024) {
              job.outputBytes = stat.size;
              job.progressPct = 100;
              job.status = "ready";
              job.createdAt = Date.now();
              return;
            }
          } catch {
            // Fall through to error
          }
        }
        const tail = stderrChunks.join("").slice(-360).trim();
        job.status = "error";
        job.error = `Video MP4 formatına dönüştürülemedi (kod ${code ?? "?"})${tail ? `: ${tail}` : ""}`;
      });

      res.status(202).json({ ok: true, jobId, status: "converting" });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "MP4 dönüştürme başlatılamadı.";
      res.status(500).json({ ok: false, error: message });
    }
  });

  app.get("/api/video/mp4/status/:jobId", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const jobId = String(req.params.jobId || "").trim();
    if (!MP4_JOB_ID_PATTERN.test(jobId)) {
      res.status(400).json({ ok: false, error: "Geçersiz iş kimliği." });
      return;
    }
    const job = mp4Jobs.get(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: "Dönüştürme oturumu bulunamadı." });
      return;
    }
    job.createdAt = Date.now();
    res.json({
      ok: true,
      jobId,
      status: job.status,
      progressPct: job.progressPct,
      totalBytes: job.outputBytes,
      error: job.error,
    });
  });

  app.get("/api/video/mp4/download/:jobId", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const jobId = String(req.params.jobId || "").trim();
    if (!MP4_JOB_ID_PATTERN.test(jobId)) {
      res.status(400).json({ ok: false, error: "Geçersiz iş kimliği." });
      return;
    }
    const job = mp4Jobs.get(jobId);
    if (!job || job.status !== "ready" || !fs.existsSync(job.outputPath)) {
      res.status(404).json({ ok: false, error: "MP4 çıktısı henüz hazır değil." });
      return;
    }
    try {
      const stat = fs.statSync(job.outputPath);
      const totalBytes = stat.size;
      const rawOffset = Number(req.query.offset ?? 0);
      const rawLength = Number(req.query.length ?? MAX_MP4_DOWNLOAD_CHUNK_BYTES);
      const offset = Number.isFinite(rawOffset)
        ? Math.max(0, Math.min(totalBytes, Math.floor(rawOffset)))
        : 0;
      const maxLen = Math.min(
        MAX_MP4_DOWNLOAD_CHUNK_BYTES,
        Number.isFinite(rawLength) && rawLength > 0
          ? Math.floor(rawLength)
          : MAX_MP4_DOWNLOAD_CHUNK_BYTES
      );
      const length = Math.max(0, Math.min(maxLen, totalBytes - offset));
      job.createdAt = Date.now();
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(length));
      res.setHeader("X-Total-Bytes", String(totalBytes));
      if (length === 0) {
        res.status(200).end();
        return;
      }
      const stream = fs.createReadStream(job.outputPath, {
        start: offset,
        end: offset + length - 1,
      });
      stream.on("error", () => {
        if (!res.headersSent) {
          res.status(500).end();
        }
      });
      stream.pipe(res);
    } catch {
      res.status(500).json({ ok: false, error: "MP4 dosyası okunamadı." });
    }
  });

  app.get("/api/videos/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const files = listLocalPublicVideoFilenames(publicVideosDir);
    const details = files.map((name) => {
      const resolved = path.resolve(publicVideosDir, name);
      const st = fs.statSync(resolved);
      return {
        name,
        url: `/videos/${encodeURIComponent(name)}`,
        sizeBytes: st.size,
        updatedAtMs: Math.round(st.mtimeMs),
      };
    });
    res.json({ ok: true, files, details });
  });

  app.post("/api/video/mp4/save/:jobId", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const jobId = String(req.params.jobId || "").trim();
      if (!MP4_JOB_ID_PATTERN.test(jobId)) {
        res.status(400).json({ ok: false, error: "Geçersiz iş kimliği." });
        return;
      }
      const job = mp4Jobs.get(jobId);
      if (!job || job.status !== "ready" || !fs.existsSync(job.outputPath)) {
        res.status(404).json({ ok: false, error: "MP4 çıktısı henüz hazır değil." });
        return;
      }

      const body = (req.body || {}) as { filename?: unknown };
      const rawFilename =
        typeof body.filename === "string" ? body.filename.trim() : "";
      if (!isValidRepoVideoFilename(rawFilename)) {
        res.status(400).json({
          ok: false,
          error: `Geçersiz video dosya adı: ${rawFilename || "(boş)"}`,
        });
        return;
      }

      const targetPublicPath = path.resolve(publicVideosDir, rawFilename);
      if (!targetPublicPath.startsWith(publicVideosDir + path.sep)) {
        res.status(400).json({ ok: false, error: "Geçersiz video dosya yolu." });
        return;
      }
      if (fs.existsSync(targetPublicPath)) {
        const st = fs.lstatSync(targetPublicPath);
        if (st.isSymbolicLink() || !st.isFile()) {
          res.status(400).json({ ok: false, error: "Güvenli olmayan video dosyası." });
          return;
        }
      }

      const slotKey = parseRepoVideoSlotKey(rawFilename);
      const cleanupSlotVideosInDir = (dirPath: string, trackDeleted: boolean) => {
        if (!slotKey || !fs.existsSync(dirPath)) return;
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile() || entry.name === rawFilename) continue;
          if (!isValidRepoVideoFilename(entry.name)) continue;
          if (parseRepoVideoSlotKey(entry.name) !== slotKey) continue;
          const oldAbs = path.resolve(dirPath, entry.name);
          if (!oldAbs.startsWith(dirPath + path.sep)) continue;
          const oldStat = fs.lstatSync(oldAbs);
          if (oldStat.isSymbolicLink() || !oldStat.isFile()) continue;
          fs.unlinkSync(oldAbs);
          if (trackDeleted) {
            sessionDeletedRepoPaths.add(`public/videos/${entry.name}`);
          }
        }
      };

      const tmpPublicPath = path.join(
        publicVideosDir,
        `.${rawFilename}.tmp-${process.pid}-${Date.now()}`
      );
      fs.copyFileSync(job.outputPath, tmpPublicPath);
      fs.renameSync(tmpPublicPath, targetPublicPath);
      cleanupSlotVideosInDir(publicVideosDir, true);
      sessionDeletedRepoPaths.delete(`public/videos/${rawFilename}`);

      if (fs.existsSync(distDir)) {
        fs.mkdirSync(distVideosDir, { recursive: true });
        const targetDistPath = path.resolve(distVideosDir, rawFilename);
        if (targetDistPath.startsWith(distVideosDir + path.sep)) {
          const tmpDistPath = path.join(
            distVideosDir,
            `.${rawFilename}.tmp-${process.pid}-${Date.now()}`
          );
          fs.copyFileSync(job.outputPath, tmpDistPath);
          fs.renameSync(tmpDistPath, targetDistPath);
          cleanupSlotVideosInDir(distVideosDir, false);
        }
      }

      const files = listLocalPublicVideoFilenames(publicVideosDir);
      res.json({
        ok: true,
        filename: rawFilename,
        url: `/videos/${encodeURIComponent(rawFilename)}`,
        files,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Video sunucuya kaydedilemedi.";
      res.status(500).json({ ok: false, error: message });
    }
  });

  app.delete("/api/video/mp4/:jobId", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const jobId = String(req.params.jobId || "").trim();
    if (!MP4_JOB_ID_PATTERN.test(jobId)) {
      res.status(400).json({ ok: false, error: "Geçersiz iş kimliği." });
      return;
    }
    cleanupMp4Job(jobId);
    res.json({ ok: true });
  });

  app.post("/api/video/to-mp4", async (req, res) => {
    req.setTimeout(0);
    res.setTimeout(0);
    res.setHeader("Cache-Control", "no-store");

    const id = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    const inExt = contentType.includes("mp4") ? "mp4" : "webm";
    const inputPath = path.join(os.tmpdir(), `sekar-in-${id}.${inExt}`);
    const outputPath = path.join(os.tmpdir(), `sekar-out-${id}.mp4`);

    let ffmpegProc: ReturnType<typeof spawn> | null = null;
    let clientClosed = false;
    let cleanedUp = false;

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      for (const p of [inputPath, outputPath]) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // Ignore temp cleanup failure
        }
      }
    };

    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        if (ffmpegProc && !ffmpegProc.killed) {
          try {
            ffmpegProc.kill("SIGTERM");
          } catch {
            // Ignore
          }
        }
        cleanup();
      }
    });

    try {
      const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
      let totalBytes = 0;

      await new Promise<void>((resolve, reject) => {
        const writeStream = fs.createWriteStream(inputPath);
        let settled = false;
        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          try {
            writeStream.destroy();
          } catch {
            // Ignore
          }
          reject(err);
        };

        req.on("data", (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_UPLOAD_BYTES) {
            fail(
              Object.assign(
                new Error("Video dosyası maksimum yükleme sınırını (2 GB) aşıyor."),
                { statusCode: 413 }
              )
            );
          }
        });
        req.on("aborted", () => {
          fail(new Error("Video yüklemesi istemci tarafından iptal edildi."));
        });
        req.on("error", (err) => fail(err));
        writeStream.on("error", (err) => fail(err));
        writeStream.on("finish", () => {
          if (settled) return;
          settled = true;
          resolve();
        });
        req.pipe(writeStream);
      });

      if (clientClosed) {
        cleanup();
        return;
      }

      if (totalBytes < 1024) {
        cleanup();
        res.status(400).json({
          ok: false,
          error: "Geçersiz veya boş video verisi gönderildi.",
        });
        return;
      }

      await new Promise<void>((resolve, reject) => {
        const stderrChunks: string[] = [];
        ffmpegProc = spawn("ffmpeg", [
          "-y",
          "-i",
          inputPath,
          "-map",
          "0:v:0",
          "-map",
          "0:a:0?",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "22",
          "-profile:v",
          "high",
          "-level:v",
          "4.1",
          "-pix_fmt",
          "yuv420p",
          "-vsync",
          "cfr",
          "-r",
          "30",
          "-c:a",
          "aac",
          "-b:a",
          "160k",
          "-ar",
          "48000",
          "-ac",
          "2",
          "-max_muxing_queue_size",
          "4096",
          "-movflags",
          "+faststart",
          outputPath,
        ]);

        ffmpegProc.stderr?.on("data", (d: Buffer) => {
          const text = d.toString("utf8");
          stderrChunks.push(text);
          if (stderrChunks.length > 25) stderrChunks.shift();
        });

        ffmpegProc.on("error", (err) => {
          reject(new Error(`FFmpeg başlatılamadı: ${err.message}`));
        });

        ffmpegProc.on("close", (code) => {
          ffmpegProc = null;
          if (code === 0 && fs.existsSync(outputPath)) {
            resolve();
          } else {
            const tail = stderrChunks.join("").slice(-400).trim();
            reject(
              new Error(
                `Video MP4 formatına dönüştürülemedi (kod ${code ?? "?"})${tail ? `: ${tail}` : ""}`
              )
            );
          }
        });
      });

      if (clientClosed) {
        cleanup();
        return;
      }

      const stat = fs.statSync(outputPath);
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Length", String(stat.size));
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="sekar-9x16.mp4"'
      );

      await new Promise<void>((resolve, reject) => {
        const readStream = fs.createReadStream(outputPath);
        readStream.on("error", reject);
        res.on("finish", resolve);
        readStream.pipe(res);
      });
      cleanup();
    } catch (err: unknown) {
      cleanup();
      if (clientClosed || res.headersSent) return;
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 500;
      const message =
        err instanceof Error
          ? err.message
          : "Video MP4 formatına dönüştürülürken bir hata oluştu.";
      res
        .status(status >= 400 && status < 600 ? status : 500)
        .json({ ok: false, error: message });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const httpServer = app.listen(PORT, "0.0.0.0", () => {
    console.log(
      `Sekar Video Studio server (ElevenLabs TTS) running at http://localhost:${PORT}`
    );
  });
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 60000;
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});