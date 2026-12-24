// Visuals for the MCP connector: what is shown on screen, not just what is said.
//
// Photo carousels: TikTok's page data already lists every slide's image, so
// each one is fetched and shrunk to a JPEG.
//
// Videos: the video is never downloaded. yt-dlp only resolves the video's
// direct address (it fetches no media), then ffmpeg seeks to a few evenly
// spaced moments over HTTP and grabs one frame at each. ffmpeg reads only the
// bytes around each seek point and writes the frame to memory, not to disk.

import { spawn } from "child_process";
import { existsSync } from "fs";
import { join } from "path";
import { logger } from "./logger";

export interface Visual {
  /** Short label, e.g. "Frame at 0:12" or "Slide 3 of 7". */
  label: string;
  /** Base64 JPEG. */
  data: string;
  mimeType: "image/jpeg";
}

export const FFMPEG_PATH =
  process.env.FFMPEG_PATH ??
  [join(process.cwd(), "bin", "ffmpeg")].find((p) => existsSync(p)) ??
  "ffmpeg";

export const YTDLP_PATH =
  process.env.YTDLP_PATH ??
  [
    join(process.cwd(), "bin", "yt-dlp"),
    "/home/runner/workspace/.pythonlibs/bin/yt-dlp",
  ].find((p) => existsSync(p)) ??
  "yt-dlp";

const MAX_VIDEO_FRAMES = Number(process.env.MAX_VIDEO_FRAMES ?? 8);
export const MAX_CAROUSEL_IMAGES = Number(process.env.MAX_CAROUSEL_IMAGES ?? 12);
/** Longest side of each image, in pixels. */
const MAX_IMAGE_SIDE = 720;
/** Frames grabbed at once; each ffmpeg uses some memory on a small server. */
export const CONCURRENCY = 2;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// ── small helpers ─────────────────────────────────────────────────────────────

export function run(cmd: string, args: string[], timeoutMs: number, input?: Buffer): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(cmd, args, { stdio: [input ? "pipe" : "ignore", "pipe", "ignore"] });
    } catch {
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
    if (input && proc.stdin) {
      proc.stdin.on("error", () => {}); // the process may exit before reading it all
      proc.stdin.end(input);
    }
    proc.stdout?.on("data", (c: Buffer) => chunks.push(c));
    proc.on("error", () => { clearTimeout(timer); resolve(null); });
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 && chunks.length ? Buffer.concat(chunks) : null);
    });
  });
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

export function headerBlock(headers: Record<string, string>): string {
  return Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
}

/** Shrink any image or video frame to a JPEG, read from a URL, a file, or a Buffer. */
export function grabJpeg(source: string | Buffer, headers: Record<string, string>, seekSeconds?: number, maxSide = MAX_IMAGE_SIDE): Promise<Buffer | null> {
  const args = ["-hide_banner", "-loglevel", "error"];
  if (typeof source !== "string") {
    // ffmpeg guesses the format, and a "picture" could really be a playlist that
    // makes it open other addresses. Accept images only, and no other protocol.
    if (!isImage(source)) return Promise.resolve(null);
    args.push("-protocol_whitelist", "pipe");
  }
  if (typeof source === "string" && /^https?:/i.test(source)) {
    // Network protocols only, so a playlist can't point ffmpeg at local files.
    args.push("-protocol_whitelist", "http,https,httpproxy,tcp,tls,crypto");
    args.push("-headers", headerBlock(headers), "-rw_timeout", "15000000");
  }
  // -ss before -i seeks in the input, so only the bytes near that point are read.
  if (seekSeconds !== undefined) args.push("-ss", seekSeconds.toFixed(2));
  args.push(
    "-i", typeof source === "string" ? source : "pipe:0",
    "-frames:v", "1",
    "-vf", `scale='min(${maxSide},iw)':'min(${maxSide},ih)':force_original_aspect_ratio=decrease`,
    "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "5",
    "pipe:1",
  );
  return run(FFMPEG_PATH, args, 20_000, typeof source === "string" ? undefined : source);
}

/** JPEG, PNG, GIF, WebP, AVIF or HEIC, judged by content rather than name. */
export function isImage(b: Buffer): boolean {
  const ascii = (from: number, to: number) => b.toString("latin1", from, to);
  return (
    (b[0] === 0xff && b[1] === 0xd8) ||
    ascii(1, 4) === "PNG" ||
    ascii(0, 4) === "GIF8" ||
    (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") ||
    /^ftyp(avif|avis|heic|heix|mif1)$/.test(ascii(4, 12))
  );
}

function formatTime(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Evenly spaced moments, skipping the very start and end. */
export function frameTimes(duration: number, maxFrames = MAX_VIDEO_FRAMES): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [0];
  // Roughly one frame every 4 seconds, at least 1, at most maxFrames.
  const count = Math.max(1, Math.min(maxFrames, Math.round(duration / 4)));
  return Array.from({ length: count }, (_, i) => +(((i + 0.5) * duration) / count).toFixed(2));
}

// ── photo carousels ───────────────────────────────────────────────────────────

/** Find the carousel's slide image URLs in the page's embedded JSON. */
export function carouselImageUrls(html: string): string[] {
  const urls: string[] = [];
  const scripts = html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of scripts) {
    const body = m[1]?.trim() ?? "";
    if (!body.startsWith("{") || !body.includes("imagePost")) continue;
    let data: unknown;
    try { data = JSON.parse(body); } catch { continue; }

    const findImagePost = (obj: unknown, depth = 0): unknown[] | null => {
      if (!obj || typeof obj !== "object" || depth > 25) return null;
      const rec = obj as Record<string, unknown>;
      const ip = rec.imagePost as Record<string, unknown> | undefined;
      if (ip && Array.isArray(ip.images)) return ip.images;
      for (const v of Object.values(rec)) {
        const hit = findImagePost(v, depth + 1);
        if (hit) return hit;
      }
      return null;
    };

    for (const img of findImagePost(data) ?? []) {
      const rec = img as Record<string, any>;
      const list: unknown =
        rec?.imageURL?.urlList ?? rec?.display_image?.url_list ?? rec?.imageUrl?.urlList;
      const first = Array.isArray(list) ? list.find((u) => typeof u === "string") : undefined;
      if (first) urls.push(first);
    }
    if (urls.length) break;
  }
  return urls.slice(0, MAX_CAROUSEL_IMAGES);
}

async function carouselVisuals(urls: string[], side?: number): Promise<Visual[]> {
  const headers = { "User-Agent": USER_AGENT, Referer: "https://www.tiktok.com/" };
  const jpegs = await mapLimit(urls, CONCURRENCY, (u) => grabJpeg(u, headers, undefined, side));
  return jpegs.flatMap((buf, i) =>
    buf ? [{ label: `Slide ${i + 1} of ${urls.length}`, data: buf.toString("base64"), mimeType: "image/jpeg" as const }] : [],
  );
}

// ── videos ────────────────────────────────────────────────────────────────────

interface StreamInfo {
  url: string;
  headers: Record<string, string>;
  duration: number;
}

/** Ask yt-dlp for the video's direct address and headers. It downloads no media. */
async function resolveStream(pageUrl: string): Promise<StreamInfo | null> {
  const out = await run(
    YTDLP_PATH,
    [
      "--dump-json", "--no-playlist", "--quiet", "--no-warnings",
      // Smallest stream that still has readable on-screen text.
      "-f", "best[height<=720][vcodec!=none]/best[vcodec!=none]/best",
      pageUrl,
    ],
    30_000,
  );
  if (!out) return null;
  try {
    const info = JSON.parse(out.toString("utf8")) as Record<string, any>;
    const url: unknown = info.url;
    if (typeof url !== "string" || !/^https?:/i.test(url)) return null;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(info.http_headers ?? {})) {
      if (typeof v === "string") headers[k] = v;
    }
    // yt-dlp reports the cookies TikTok's CDN expects as one header string.
    if (typeof info.cookies === "string" && info.cookies) {
      const cookie = info.cookies
        .split(";")
        .map((p: string) => p.trim())
        .filter((p: string) => /^[^=\s]+=/.test(p) && !/^(domain|path|expires|max-age|secure|httponly|samesite)\b/i.test(p))
        .join("; ");
      if (cookie) headers.Cookie = cookie;
    }
    return { url, headers, duration: Number(info.duration) || 0 };
  } catch {
    return null;
  }
}

/** Grab frames from a stream URL (or a local file, for tests). */
export async function framesFromStream(source: string, headers: Record<string, string>, duration: number, side?: number): Promise<Visual[]> {
  const times = frameTimes(duration);
  const jpegs = await mapLimit(times, CONCURRENCY, (t) => grabJpeg(source, headers, t, side));
  const seen = new Set<string>();
  const visuals: Visual[] = [];
  jpegs.forEach((buf, i) => {
    if (!buf) return;
    const data = buf.toString("base64");
    if (seen.has(data)) return; // identical frames (a still screen) add nothing
    seen.add(data);
    visuals.push({ label: `Frame at ${formatTime(times[i]!)}`, data, mimeType: "image/jpeg" });
  });
  return visuals;
}

// ── entry point ───────────────────────────────────────────────────────────────

/**
 * Get what the post shows on screen. Never throws: on any failure it returns
 * an empty list and the caller still has the transcript.
 */
export async function extractVisuals(pageUrl: string, html: string | null, side?: number): Promise<Visual[]> {
  const started = Date.now();
  try {
    const slideUrls = html ? carouselImageUrls(html) : [];
    if (slideUrls.length) {
      const visuals = await carouselVisuals(slideUrls, side);
      logger.info({ kind: "carousel", count: visuals.length, ms: Date.now() - started }, "Visuals extracted");
      return visuals;
    }
    if (/\/photo\//i.test(pageUrl)) return [];

    const stream = await resolveStream(pageUrl);
    if (!stream) {
      logger.warn({ ms: Date.now() - started }, "Couldn't resolve a video stream for frames");
      return [];
    }
    const visuals = await framesFromStream(stream.url, stream.headers, stream.duration, side);
    logger.info({ kind: "video", count: visuals.length, duration: stream.duration, ms: Date.now() - started }, "Visuals extracted");
    return visuals;
  } catch (err) {
    logger.error({ err }, "Visual extraction failed");
    return [];
  }
}
