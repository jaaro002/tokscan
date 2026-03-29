import { Router, type IRouter } from "express";
import { ScrapeTikTokBody, ScrapeTikTokResponse } from "@workspace/api-zod";
import { openai } from "@workspace/integrations-openai-ai-server";
import { toFile } from "openai";
import { spawn } from "child_process";
import { writeFile, unlink, readFile } from "fs/promises";
import { randomUUID } from "crypto";
import { tmpdir } from "os";
import { join } from "path";

const router: IRouter = Router();

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "https://www.tiktok.com/",
};

const MAX_VIDEO_BYTES = 30 * 1024 * 1024; // 30 MB cap

// ── metadata helpers ──────────────────────────────────────────────────────────

async function tryOembed(url: string) {
  const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
  try {
    const res = await fetch(oembedUrl, {
      headers: HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, string>;
    const title = data.title ?? "";
    const author = data.author_name ?? "";
    const thumb = data.thumbnail_url ?? "";
    if (!title && !author) return null;
    return {
      title,
      author,
      description: title,
      thumbnail: thumb,
      rawCaption: title,
      source: "oembed",
    };
  } catch {
    return null;
  }
}

async function tryPageScrape(url: string) {
  try {
    const res = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15_000),
      redirect: "follow",
    });
    if (!res.ok) return null;
    const html = await res.text();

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
    for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const ld = JSON.parse(match[1] ?? "");
        if (typeof ld === "object" && ld !== null) {
          if (typeof ld.author === "object" && ld.author !== null) {
            author = (ld.author as Record<string, string>).name ?? "";
          }
        }
      } catch { /* ignore */ }
    }
    if (!author) {
      const m = url.match(/tiktok\.com\/@([^/?]+)/);
      author = m?.[1] ?? "";
    }

    const raw = [title, description].filter(Boolean).join(" | ");
    if (!raw) return null;

    return {
      title: title || null,
      author: author || null,
      description: description || null,
      thumbnail: thumbnail || null,
      rawCaption: raw,
      source: "page",
      _html: html,
    };
  } catch {
    return null;
  }
}

// ── video URL extraction ──────────────────────────────────────────────────────

function extractVideoUrl(html: string): string | null {
  // TikTok embeds video data in several JSON blobs — try each one

  // 1. __UNIVERSAL_DATA_FOR_REHYDRATION__ (most common recent format)
  const universalMatch = html.match(/__UNIVERSAL_DATA_FOR_REHYDRATION__\s*=\s*(\{.+?\})(?=;<\/script>)/s);
  if (universalMatch) {
    try {
      const obj = JSON.parse(universalMatch[1]!);
      const scope = obj?.__DEFAULT_SCOPE__;
      const detail = scope?.["webapp.video-detail"]?.itemInfo?.itemStruct;
      const addr = detail?.video?.playAddr || detail?.video?.downloadAddr;
      if (addr && typeof addr === "string") return decodeURI(addr);
    } catch { /* continue */ }
  }

  // 2. SIGI_STATE (older format, still common)
  const sigiMatch = html.match(/window\["SIGI_STATE"\]\s*=\s*(\{.+?\})(?=;<\/script>)/s) ||
                    html.match(/SIGI_STATE\s*=\s*(\{.+?\})(?=;<\/script>)/s);
  if (sigiMatch) {
    try {
      const obj = JSON.parse(sigiMatch[1]!);
      const items = obj?.ItemModule;
      if (items) {
        const first = Object.values(items)[0] as any;
        const addr = first?.video?.playAddr || first?.video?.downloadAddr;
        if (addr && typeof addr === "string") return decodeURI(addr);
      }
    } catch { /* continue */ }
  }

  // 3. __NEXT_DATA__
  const nextMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>(\{.+?\})<\/script>/s);
  if (nextMatch) {
    try {
      const obj = JSON.parse(nextMatch[1]!);
      const addr =
        obj?.props?.pageProps?.itemInfo?.itemStruct?.video?.playAddr ||
        obj?.props?.pageProps?.itemInfo?.itemStruct?.video?.downloadAddr;
      if (addr && typeof addr === "string") return decodeURI(addr);
    } catch { /* continue */ }
  }

  // 4. Fallback: search for playAddr anywhere in JSON-like context
  const addrMatch = html.match(/"playAddr"\s*:\s*"([^"]+)"/);
  if (addrMatch) {
    try { return decodeURI(addrMatch[1]!); } catch { /* ignore */ }
  }

  return null;
}

// ── audio transcription ───────────────────────────────────────────────────────

async function extractAudioMp3(videoBuffer: Buffer): Promise<Buffer> {
  const inputPath = join(tmpdir(), `tokscan-in-${randomUUID()}`);
  const outputPath = join(tmpdir(), `tokscan-out-${randomUUID()}.mp3`);
  try {
    await writeFile(inputPath, videoBuffer);
    await new Promise<void>((resolve, reject) => {
      const ff = spawn("ffmpeg", [
        "-i", inputPath,
        "-vn",                // drop video stream
        "-acodec", "libmp3lame",
        "-ar", "16000",       // 16 kHz — sufficient for STT
        "-ac", "1",           // mono
        "-q:a", "5",          // moderate quality
        "-y",
        outputPath,
      ]);
      ff.stderr.on("data", () => {});
      ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
      ff.on("error", reject);
    });
    return await readFile(outputPath);
  } finally {
    await Promise.all([unlink(inputPath).catch(() => {}), unlink(outputPath).catch(() => {})]);
  }
}

async function tryTranscribeVideo(videoUrl: string): Promise<string | null> {
  try {
    // Download video — stream and cap at MAX_VIDEO_BYTES
    const res = await fetch(videoUrl, {
      headers: { ...HEADERS, Range: `bytes=0-${MAX_VIDEO_BYTES - 1}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok || !res.body) return null;

    const chunks: Buffer[] = [];
    let total = 0;
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.length;
      if (total >= MAX_VIDEO_BYTES) { reader.cancel(); break; }
    }
    if (chunks.length === 0) return null;

    const videoBuffer = Buffer.concat(chunks);
    const audioBuffer = await extractAudioMp3(videoBuffer);

    const file = await toFile(audioBuffer, "audio.mp3", { type: "audio/mpeg" });
    const response = await openai.audio.transcriptions.create({
      file,
      model: "gpt-4o-mini-transcribe",
      response_format: "json",
    });
    const text = (response as any).text?.trim();
    return text && text.length > 10 ? text : null;
  } catch (err) {
    console.warn("Transcription failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// ── summarisation ─────────────────────────────────────────────────────────────

async function generateSummary(
  rawCaption: string,
  author: string | null | undefined,
  transcript: string | null,
): Promise<string> {
  const hasTranscript = transcript && transcript.length > 20;
  try {
    const prompt = hasTranscript
      ? `You are summarising a TikTok video using its audio transcript. Write a clear, engaging summary of what is actually said or shown. Be specific: if it's a list (places, tips, products), enumerate them. If it's news or a story, cover the key points. Use 2–5 sentences or a short bulleted list.

Author: ${author ?? "Unknown"}
Caption: ${rawCaption}
Full Transcript:
${transcript}

Write the summary now:`
      : `You are summarising a TikTok video based only on its caption metadata (no transcript was available). Write a clear, engaging summary of what the content is likely about based on the caption. Be informative. 2–4 sentences.

Author: ${author ?? "Unknown"}
Caption: ${rawCaption}

Write the summary now:`;

    const completion = await openai.chat.completions.create({
      model: "gpt-5.2",
      max_completion_tokens: 512,
      messages: [{ role: "user", content: prompt }],
    });
    return completion.choices[0]?.message?.content?.trim() ?? rawCaption;
  } catch {
    return rawCaption;
  }
}

// ── routes ────────────────────────────────────────────────────────────────────

router.post("/scrape", async (req, res) => {
  const parsed = ScrapeTikTokBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }

  const { url } = parsed.data;
  if (!url.includes("tiktok.com")) {
    res.status(400).json({ error: "Not a TikTok URL" });
    return;
  }

  // 1. Get page metadata (oEmbed first, then page scrape)
  const oembedData = await tryOembed(url);
  const pageData = oembedData ? null : await tryPageScrape(url);
  const data = oembedData ?? pageData;

  if (!data) {
    res.status(502).json({
      error: "Could not fetch TikTok metadata. The video may be private or unavailable.",
    });
    return;
  }

  // 2. Try to transcribe — extract video URL from page HTML
  let transcript: string | null = null;
  const html = (pageData as any)?._html ?? null;
  
  // If we only got oEmbed data, fetch the page anyway to extract the video URL
  let pageHtml = html;
  if (!pageHtml) {
    try {
      const pageRes = await fetch(url, {
        headers: HEADERS,
        signal: AbortSignal.timeout(15_000),
        redirect: "follow",
      });
      if (pageRes.ok) pageHtml = await pageRes.text();
    } catch { /* ignore */ }
  }

  if (pageHtml) {
    const videoUrl = extractVideoUrl(pageHtml);
    if (videoUrl) {
      transcript = await tryTranscribeVideo(videoUrl);
    }
  }

  // 3. Generate AI summary (uses transcript when available)
  const summary = await generateSummary(data.rawCaption, data.author, transcript);

  const response = ScrapeTikTokResponse.parse({
    title: data.title,
    author: data.author,
    description: data.description,
    thumbnail: data.thumbnail,
    rawCaption: data.rawCaption,
    source: data.source,
    summary,
    transcript: transcript ?? null,
    transcriptSource: transcript ? "whisper" : null,
  });

  res.json(response);
});

router.get("/proxy-image", async (req, res) => {
  const imageUrl = req.query.url as string;
  if (!imageUrl) {
    res.status(400).json({ error: "Missing url parameter" });
    return;
  }
  try {
    const upstream = await fetch(imageUrl, {
      headers: { Referer: "https://www.tiktok.com/" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!upstream.ok) { res.status(upstream.status).end(); return; }
    const contentType = upstream.headers.get("content-type") ?? "image/jpeg";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    res.status(502).json({ error: "Failed to proxy image" });
  }
});

export default router;
