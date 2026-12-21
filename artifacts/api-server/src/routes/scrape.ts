import { Router, type IRouter } from "express";
import { ScrapeTikTokBody, ScrapeTikTokResponse } from "@workspace/api-zod";
import { openai } from "@workspace/integrations-openai-ai-server";
import { spawn } from "child_process";
import { readdir, readFile, unlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import { existsSync } from "fs";
import { logger } from "../lib/logger";
import { extractVisuals, type Visual } from "../lib/visuals";

const router: IRouter = Router();

// yt-dlp location: env override, then the binary the Render build downloads
// into ./bin, then the old Replit path, then whatever is on PATH.
const YTDLP_PATH =
  process.env.YTDLP_PATH ??
  [
    join(process.cwd(), "bin", "yt-dlp"),
    "/home/runner/workspace/.pythonlibs/bin/yt-dlp",
  ].find((p) => existsSync(p)) ??
  "yt-dlp";

const OPENAI_MODEL = process.env.OPENAI_MODEL ?? "gpt-5.2";
const SUMMARY_UNAVAILABLE = "The AI summary is unavailable right now. The full transcript is below.";

// ── simple per-visitor rate limit (protects your OpenAI bill) ────────────────

const RATE_LIMIT_PER_HOUR = Number(process.env.RATE_LIMIT_PER_HOUR ?? 15);
const hits = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (recent.length >= RATE_LIMIT_PER_HOUR) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Referer": "https://www.tiktok.com/",
  "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
};

const MOBILE_HEADERS = {
  "User-Agent": "TikTok 26.2.0 rv:262018 (iPhone; iOS 14.4.2; en_US) Cronet",
  "Accept": "application/json",
  "Accept-Language": "en-US",
};

// ── helpers ───────────────────────────────────────────────────────────────────

function extractVideoId(url: string): string | null {
  return url.match(/\/video\/(\d+)/)?.[1] ?? null;
}

async function tryOembed(url: string) {
  const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
  try {
    const res = await fetch(oembedUrl, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, string>;
    const title = data.title?.trim() ?? "";
    const description = data.description?.trim() ?? title;
    const author = data.author_name?.trim() || url.match(/tiktok\.com\/@([^/?]+)/)?.[1] || "";
    const hasTikTokEmbed =
      data.provider_name?.toLowerCase() === "tiktok" &&
      typeof data.html === "string" &&
      /(?:tiktok\.com\/player\/v1\/|tiktok-embed)/i.test(data.html);

    // TikTok sometimes returns a valid player embed without caption, author, or
    // thumbnail fields. Keep that valid response so transcript extraction can
    // still run instead of incorrectly reporting the video as unavailable.
    if (!title && !author && !hasTikTokEmbed) return null;
    return {
      title: title || null,
      author: author || null,
      description: description || null,
      thumbnail: data.thumbnail_url ?? null,
      rawCaption: [title, description].filter(Boolean).join(" | "),
      source: "oembed",
    };
  } catch { return null; }
}

async function fetchPageHtml(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(15_000), redirect: "follow" });
    if (!res.ok) return null;
    return await res.text();
  } catch { return null; }
}

function parseMetaFromHtml(html: string, url: string) {
  const getMeta = (prop: string): string => {
    const m =
      html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i")) ||
      html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${prop}["']`, "i")) ||
      html.match(new RegExp(`<meta[^>]+name=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i")) ||
      html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${prop}["']`, "i"));
    return m?.[1]?.trim() ?? "";
  };
  const title = getMeta("og:title") || getMeta("twitter:title");
  const description = getMeta("og:description") || getMeta("twitter:description");
  const thumbnail = getMeta("og:image") || getMeta("twitter:image");
  let author = "";
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const ld = JSON.parse(m[1] ?? "");
      if (typeof ld?.author === "object") { author = (ld.author as any).name ?? ""; break; }
    } catch { /* ignore */ }
  }
  if (!author) author = url.match(/tiktok\.com\/@([^/?]+)/)?.[1] ?? "";
  const raw = [title, description].filter(Boolean).join(" | ");
  return raw ? { title: title || null, author: author || null, description: description || null, thumbnail: thumbnail || null, rawCaption: raw, source: "page" } : null;
}

// ── subtitle extraction ───────────────────────────────────────────────────────

interface SubtitleEntry {
  Url?: string; url?: string;
  LanguageCodeName?: string; languageCodeName?: string; language_code_name?: string;
  Format?: string; format?: string;
}

function collectSubtitleEntries(obj: unknown, depth = 0): SubtitleEntry[] {
  if (depth > 15 || !obj || typeof obj !== "object") return [];
  if (Array.isArray(obj)) return obj.flatMap((i) => collectSubtitleEntries(i, depth + 1));
  const rec = obj as Record<string, unknown>;
  const out: SubtitleEntry[] = [];
  for (const [k, v] of Object.entries(rec)) {
    if ((k === "subtitleInfos" || k === "captionInfos" || k === "subtitle_infos") && Array.isArray(v)) {
      out.push(...(v as SubtitleEntry[]));
    } else {
      out.push(...collectSubtitleEntries(v, depth + 1));
    }
  }
  return out;
}

function rankSubtitleEntries(entries: SubtitleEntry[]): string[] {
  const scored = entries.flatMap((e) => {
    const u = e.Url ?? e.url ?? "";
    if (!u) return [];
    const lang = (e.LanguageCodeName ?? e.languageCodeName ?? e.language_code_name ?? "").toLowerCase();
    const fmt = (e.Format ?? e.format ?? "").toLowerCase();
    const langScore = lang.startsWith("eng") ? 0 : lang.startsWith("en") ? 1 : 5;
    const fmtScore = fmt.includes("vtt") ? 0 : 1;
    return [{ url: u, score: langScore * 10 + fmtScore }];
  });
  scored.sort((a, b) => a.score - b.score);
  return [...new Set(scored.map((x) => x.url))];
}

/**
 * Strategy A: Parse script tags as JSON to find subtitle entries.
 * Handles the common TikTok JSON blob formats more robustly than pure regex.
 */
function subtitleUrlsFromPageJson(html: string): string[] {
  const entries: SubtitleEntry[] = [];

  for (const scriptMatch of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const content = scriptMatch[1] ?? "";
    if (!content.includes("subtitleInfo") && !content.includes("captionInfo") && !content.includes("subtitle_info")) continue;

    // Find the outermost JSON object(s) in this script
    let depth = 0;
    let start = -1;
    for (let i = 0; i < content.length; i++) {
      if (content[i] === "{") {
        if (depth === 0) start = i;
        depth++;
      } else if (content[i] === "}") {
        depth--;
        if (depth === 0 && start !== -1) {
          const candidate = content.slice(start, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            entries.push(...collectSubtitleEntries(parsed));
          } catch { /* not valid JSON — skip */ }
          start = -1;
        }
      }
    }
  }

  return rankSubtitleEntries(entries);
}

/**
 * Strategy B: Regex-scan the raw HTML for VTT CDN URLs directly.
 * Bypasses JSON parsing entirely — finds the URLs as raw strings.
 */
function subtitleUrlsFromRawHtml(html: string): string[] {
  const found = new Set<string>();

  // TikTok subtitle CDN URLs — unescape forward-slash unicode escapes
  const pattern = /"(?:Url|url)"\s*:\s*"(https?:\\?\/\\?\/[^"]{10,}(?:webvtt|\.vtt|\.srt)[^"]*)"/gi;
  for (const m of html.matchAll(pattern)) {
    try {
      const raw = m[1]!
        .replace(/\\u002F/gi, "/")
        .replace(/\\\//g, "/")
        .replace(/\\n/g, "")
        .trim();
      new URL(raw); // validate
      found.add(raw);
    } catch { /* invalid url */ }
  }

  // Also catch bare https CDN URLs for subtitle files in JSON values
  const cdnPattern = /"(https:\/\/(?:v\d+[a-z-]*\.tiktok(?:cdn|v4|-us)?\.com|sf\d+-[a-z]+\.tiktokstaticb\.com)[^"]+(?:webvtt|\.vtt)[^"]*)"/gi;
  for (const m of html.matchAll(cdnPattern)) {
    try {
      const raw = m[1]!.replace(/\\u002F/gi, "/").replace(/\\\//g, "/");
      new URL(raw);
      found.add(raw);
    } catch { /* invalid */ }
  }

  return [...found];
}

/**
 * Strategy C: TikTok unofficial mobile API — returns structured video data
 * including subtitle_infos when the video has auto-generated captions.
 */
async function subtitleUrlsFromMobileApi(videoId: string): Promise<string[]> {
  const endpoints = [
    `https://api16-normal-c-useast1a.tiktokv.com/aweme/v1/feed/?aweme_id=${videoId}&version_code=262018&device_type=iPhone13,3`,
    `https://api19-normal-c-useast1a.tiktokv.com/aweme/v1/feed/?aweme_id=${videoId}&version_code=262018&device_type=iPhone13,3`,
  ];
  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, { headers: MOBILE_HEADERS, signal: AbortSignal.timeout(8_000) });
      if (!res.ok) continue;
      const data = await res.json() as unknown;
      const entries = collectSubtitleEntries(data);
      if (entries.length > 0) return rankSubtitleEntries(entries);
    } catch { /* try next */ }
  }
  return [];
}

/**
 * Strategy D (primary): Use yt-dlp to download only the subtitle/caption file.
 * yt-dlp handles TikTok auth, bot detection, and subtitle extraction natively.
 */
async function tryYtDlpTranscript(url: string): Promise<string | null> {
  const sessionId = randomUUID();
  const outTemplate = join(tmpdir(), `tokscan-${sessionId}`);

  return new Promise((resolve) => {
    const args = [
      "--write-sub",          // write manual captions
      "--write-auto-sub",     // write auto-generated captions
      "--sub-lang", "en.*,en",
      "--sub-format", "vtt/srt/best",
      "--skip-download",      // don't download the video
      "--no-playlist",
      "--quiet",
      "--no-warnings",
      "--output", outTemplate,
      url,
    ];

    const proc = spawn(YTDLP_PATH, args, { timeout: 30_000 });
    const timer = setTimeout(() => { proc.kill(); resolve(null); }, 30_000);

    proc.on("close", async () => {
      clearTimeout(timer);
      try {
        // Find any subtitle files yt-dlp wrote
        const dir = tmpdir();
        const prefix = `tokscan-${sessionId}`;
        const files = (await readdir(dir)).filter(
          (f) => f.startsWith(prefix) && (f.endsWith(".vtt") || f.endsWith(".srt"))
        );

        for (const file of files) {
          try {
            const content = await readFile(join(dir, file), "utf8");
            const parsed = parseVtt(content);
            if (parsed && parsed.length > 15) {
              // Clean up all session files
              await Promise.all(files.map((f) => unlink(join(dir, f)).catch(() => {})));
              resolve(parsed);
              return;
            }
          } catch { /* try next file */ }
        }
        await Promise.all(files.map((f) => unlink(join(dir, f)).catch(() => {})));
        resolve(null);
      } catch {
        resolve(null);
      }
    });

    proc.on("error", () => { clearTimeout(timer); resolve(null); });
  });
}

/**
 * Parse a WebVTT or SRT file into clean plain text.
 */
function parseVtt(raw: string): string {
  return raw
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (!t || t === "WEBVTT") return false;
      if (/^\d+$/.test(t)) return false;
      if (/^\d{2}:\d{2}/.test(t)) return false;
      if (/^(NOTE|STYLE|REGION)\b/.test(t)) return false;
      return true;
    })
    .map((l) => l.replace(/<[^>]+>/g, "").trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

async function fetchSubtitleText(urls: string[]): Promise<string | null> {
  for (const url of urls.slice(0, 5)) {
    try {
      const res = await fetch(url, {
        headers: { Referer: "https://www.tiktok.com/", "User-Agent": BROWSER_HEADERS["User-Agent"] },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) continue;
      const text = await res.text();
      if (!text || text.length < 20) continue;
      const parsed = parseVtt(text);
      if (parsed && parsed.length > 15) return parsed;
    } catch { /* try next */ }
  }
  return null;
}

/**
 * Run all strategies in parallel — yt-dlp first, then URL-based fallbacks.
 * Returns the first non-null transcript found.
 */
async function tryGetTranscript(url: string, html: string | null, videoId: string | null): Promise<string | null> {
  // yt-dlp runs in parallel with the URL-scraping strategies
  const ytdlpPromise = tryYtDlpTranscript(url);

  const urlSources: Promise<string[]>[] = [];
  if (html) {
    urlSources.push(Promise.resolve(subtitleUrlsFromPageJson(html)));
    urlSources.push(Promise.resolve(subtitleUrlsFromRawHtml(html)));
  }
  if (videoId) urlSources.push(subtitleUrlsFromMobileApi(videoId));

  const [ytdlpResult, ...urlLists] = await Promise.all([ytdlpPromise, ...urlSources]);

  // yt-dlp result takes priority
  if (ytdlpResult) return ytdlpResult;

  // Fall back to URL-based subtitle fetching
  const seen = new Set<string>();
  const allUrls: string[] = [];
  for (const list of urlLists) {
    for (const u of list) {
      if (!seen.has(u)) { seen.add(u); allUrls.push(u); }
    }
  }
  return fetchSubtitleText(allUrls);
}

// ── summarisation ─────────────────────────────────────────────────────────────

async function generateSummary(
  rawCaption: string,
  author: string | null | undefined,
  transcript: string | null,
): Promise<string> {
  const hasTranscript = !!transcript && transcript.length > 20;
  if (!hasTranscript && !rawCaption.trim()) {
    return "TikTok returned an embed for this video, but no caption or transcript was available to summarize. Try another public video with captions enabled.";
  }
  try {
    const prompt = hasTranscript
      ? `You are summarising a TikTok video using its full word-for-word spoken transcript. Write a clear, factual, engaging summary of what is actually said. Be specific: name places, people, products, or steps if mentioned. Use 2–5 sentences or a short bulleted list where appropriate. Do NOT speculate beyond what the transcript says.

Author: ${author ?? "Unknown"}
Caption: ${rawCaption}
Full Transcript:
${transcript}

Write the summary now:`
      : `You are summarising a TikTok video. No spoken transcript was captured — only the creator's caption is available. Be honest that this summary is based only on the caption. 2–3 sentences.

Author: ${author ?? "Unknown"}
Caption: ${rawCaption}

Write the summary now (note it is caption-only):`;

    const completion = await openai.chat.completions.create({
      model: OPENAI_MODEL,
      max_completion_tokens: Number(process.env.OPENAI_MAX_TOKENS ?? 2000),
      messages: [{ role: "user", content: prompt }],
    });
    const text = completion.choices[0]?.message?.content?.trim();
    if (!text) {
      logger.warn(
        { model: OPENAI_MODEL, finishReason: completion.choices[0]?.finish_reason },
        "AI summary came back empty",
      );
    }
    return text || rawCaption || SUMMARY_UNAVAILABLE;
  } catch (err) {
    const e = err as { status?: number; message?: string; code?: string };
    logger.error(
      { model: OPENAI_MODEL, status: e?.status, code: e?.code, message: e?.message },
      "AI summary request failed",
    );
    return rawCaption || SUMMARY_UNAVAILABLE;
  }
}

// ── shared extraction (used by the website and the MCP connector) ─────────

export interface TikTokMetadata {
  title: string | null;
  author: string | null;
  description: string | null;
  thumbnail: string | null;
  rawCaption: string;
  source: string;
}

export interface TikTokExtraction {
  metadata: TikTokMetadata;
  transcript: string | null;
  /** On-screen visuals; empty unless requested with { visuals: true }. */
  visuals: Visual[];
}

export async function extractTikTok(
  url: string,
  options: { visuals?: boolean } = {},
): Promise<TikTokExtraction | null> {
  const videoId = extractVideoId(url);
  const [html, oembedData] = await Promise.all([fetchPageHtml(url), tryOembed(url)]);
  const metadata: TikTokMetadata | null = oembedData ?? (html ? parseMetaFromHtml(html, url) : null);
  if (!metadata) return null;
  // Frames are pulled alongside the transcript, so they add little wait.
  const [transcript, visuals] = await Promise.all([
    tryGetTranscript(url, html, videoId),
    options.visuals ? extractVisuals(url, html) : Promise.resolve([] as Visual[]),
  ]);
  return { metadata, transcript, visuals };
}

export { isRateLimited };

// ── routes ────────────────────────────────────────────────────────────────────

router.post("/scrape", async (req, res) => {
  const parsed = ScrapeTikTokBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request body" }); return; }

  const { url } = parsed.data;
  if (!url.includes("tiktok.com")) { res.status(400).json({ error: "Not a TikTok URL" }); return; }

  if (isRateLimited(req.ip ?? "unknown")) {
    res.status(429).json({ error: "You've hit the scan limit for this hour. Try again a bit later." });
    return;
  }

  const extracted = await extractTikTok(url);
  if (!extracted) {
    res.status(502).json({ error: "Could not fetch TikTok metadata. The video may be private or unavailable." });
    return;
  }
  const { metadata: pageMetadata, transcript } = extracted;

  const summary = await generateSummary(pageMetadata.rawCaption, pageMetadata.author, transcript);

  res.json(ScrapeTikTokResponse.parse({
    title: pageMetadata.title,
    author: pageMetadata.author,
    description: pageMetadata.description,
    thumbnail: pageMetadata.thumbnail,
    rawCaption: pageMetadata.rawCaption,
    source: pageMetadata.source,
    summary,
    transcript: transcript ?? null,
    transcriptSource: transcript ? "subtitles" : null,
  }));
});

router.get("/proxy-image", async (req, res) => {
  const imageUrl = req.query.url as string;
  if (!imageUrl) { res.status(400).json({ error: "Missing url parameter" }); return; }
  // Only proxy TikTok image CDNs, so the server can't be used as an open proxy.
  let host = "";
  try { host = new URL(imageUrl).hostname; } catch { /* invalid */ }
  if (!/(^|\.)(tiktokcdn(-[a-z]+)?\.com|tiktokcdn-us\.com|tiktokv\.com|tiktok\.com|ibytedtos\.com|byteoversea\.com|muscdn\.com)$/i.test(host)) {
    res.status(400).json({ error: "Unsupported image host" });
    return;
  }
  try {
    const upstream = await fetch(imageUrl, {
      headers: { Referer: "https://www.tiktok.com/" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!upstream.ok) { res.status(upstream.status).end(); return; }
    res.setHeader("Content-Type", upstream.headers.get("content-type") ?? "image/jpeg");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    res.status(502).json({ error: "Failed to proxy image" });
  }
});

export default router;
