import { Router, type IRouter } from "express";
import { ScrapeTikTokBody, ScrapeTikTokResponse } from "@workspace/api-zod";
import { openai } from "@workspace/integrations-openai-ai-server";

const router: IRouter = Router();

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "https://www.tiktok.com/",
};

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
    return { title, author, description: title, thumbnail: thumb, rawCaption: title, source: "oembed" };
  } catch {
    return null;
  }
}

async function fetchPageHtml(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15_000),
      redirect: "follow",
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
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
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const ld = JSON.parse(match[1] ?? "");
      if (typeof ld === "object" && ld !== null && typeof ld.author === "object" && ld.author !== null) {
        author = (ld.author as Record<string, string>).name ?? "";
        break;
      }
    } catch { /* ignore */ }
  }
  if (!author) {
    const m = url.match(/tiktok\.com\/@([^/?]+)/);
    author = m?.[1] ?? "";
  }

  const raw = [title, description].filter(Boolean).join(" | ");
  return raw
    ? { title: title || null, author: author || null, description: description || null, thumbnail: thumbnail || null, rawCaption: raw, source: "page" }
    : null;
}

// ── subtitle / transcript extraction ─────────────────────────────────────────

interface SubtitleInfo {
  Url?: string;
  url?: string;
  LanguageCodeName?: string;
  languageCodeName?: string;
  Format?: string;
  format?: string;
}

/**
 * Walk any parsed JSON value and collect every subtitleInfos / captionInfos array.
 * Returns a flat list of all subtitle entries found anywhere in the tree.
 */
function collectSubtitleInfos(obj: unknown, depth = 0): SubtitleInfo[] {
  if (depth > 12 || obj === null || typeof obj !== "object") return [];
  const results: SubtitleInfo[] = [];
  if (Array.isArray(obj)) {
    for (const item of obj) results.push(...collectSubtitleInfos(item, depth + 1));
  } else {
    const rec = obj as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if ((key === "subtitleInfos" || key === "captionInfos") && Array.isArray(rec[key])) {
        results.push(...(rec[key] as SubtitleInfo[]));
      } else {
        results.push(...collectSubtitleInfos(rec[key], depth + 1));
      }
    }
  }
  return results;
}

/**
 * Extract subtitle/caption file URLs from TikTok's embedded page JSON blobs.
 * Tries all known JSON wrapper patterns and prefers English.
 */
function extractSubtitleUrls(html: string): string[] {
  const jsonBlobs: unknown[] = [];

  // 1. __UNIVERSAL_DATA_FOR_REHYDRATION__
  const uMatch = html.match(/__UNIVERSAL_DATA_FOR_REHYDRATION__\s*=\s*(\{[\s\S]+?\});\s*<\/script>/);
  if (uMatch) { try { jsonBlobs.push(JSON.parse(uMatch[1]!)); } catch { /* ignore */ } }

  // 2. SIGI_STATE
  const sMatch =
    html.match(/window\["SIGI_STATE"\]\s*=\s*(\{[\s\S]+?\});\s*<\/script>/) ||
    html.match(/\bSIGI_STATE\b\s*=\s*(\{[\s\S]+?\});\s*<\/script>/);
  if (sMatch) { try { jsonBlobs.push(JSON.parse(sMatch[1]!)); } catch { /* ignore */ } }

  // 3. __NEXT_DATA__
  const nMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]+?)<\/script>/);
  if (nMatch) { try { jsonBlobs.push(JSON.parse(nMatch[1]!)); } catch { /* ignore */ } }

  // 4. Any inline <script> that contains "subtitleInfos"
  if (jsonBlobs.length === 0 || !html.includes("subtitleInfos")) {
    for (const m of html.matchAll(/<script[^>]*>([\s\S]{200,}?)<\/script>/gi)) {
      const chunk = m[1]!;
      if (!chunk.includes("subtitleInfos") && !chunk.includes("captionInfos")) continue;
      // Try to extract just the relevant JSON-ish section
      const inner = chunk.match(/\{[\s\S]+\}/);
      if (inner) { try { jsonBlobs.push(JSON.parse(inner[0])); } catch { /* ignore */ } }
    }
  }

  const allEntries: SubtitleInfo[] = [];
  for (const blob of jsonBlobs) allEntries.push(...collectSubtitleInfos(blob));

  if (allEntries.length === 0) return [];

  // Sort: English first, then WebVTT format first
  const scored = allEntries.map((e) => {
    const lang = (e.LanguageCodeName ?? e.languageCodeName ?? "").toLowerCase();
    const fmt = (e.Format ?? e.format ?? "").toLowerCase();
    const u = e.Url ?? e.url ?? "";
    if (!u) return null;
    const langScore = lang.startsWith("eng") ? 0 : lang.startsWith("en") ? 1 : 2;
    const fmtScore = fmt === "webvtt" ? 0 : 1;
    return { url: u, score: langScore * 10 + fmtScore };
  }).filter((x): x is { url: string; score: number } => x !== null);

  scored.sort((a, b) => a.score - b.score);
  return scored.map((x) => x.url);
}

/**
 * Parse a WebVTT or plain-text subtitle file into clean spoken text.
 */
function parseVtt(vttText: string): string {
  return vttText
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (!t) return false;
      if (t === "WEBVTT") return false;
      if (/^\d+$/.test(t)) return false;                          // SRT index
      if (/^\d{2}:\d{2}/.test(t)) return false;                  // timestamp line
      if (t.startsWith("NOTE") || t.startsWith("STYLE") || t.startsWith("REGION")) return false;
      return true;
    })
    .map((l) => l.replace(/<[^>]+>/g, "").trim())                 // strip inline tags
    .filter(Boolean)
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Try to fetch and parse TikTok's auto-generated subtitle file.
 * Returns clean spoken text or null.
 */
async function tryGetSubtitles(html: string): Promise<string | null> {
  const urls = extractSubtitleUrls(html);
  if (urls.length === 0) return null;

  for (const url of urls.slice(0, 3)) {  // try top 3 candidates
    try {
      const res = await fetch(url, {
        headers: { Referer: "https://www.tiktok.com/" },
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

// ── summarisation ─────────────────────────────────────────────────────────────

async function generateSummary(
  rawCaption: string,
  author: string | null | undefined,
  transcript: string | null,
): Promise<string> {
  const hasTranscript = !!transcript && transcript.length > 20;
  try {
    const prompt = hasTranscript
      ? `You are summarising a TikTok video using its full word-for-word transcript. Write a clear, engaging summary of what is actually said. Be specific: if it mentions a list (places, tips, products, steps), enumerate them. If it's news or a story, cover the key points. Use 2–5 sentences or a short bulleted list where appropriate.

Author: ${author ?? "Unknown"}
Creator's Caption: ${rawCaption}
Full Transcript:
${transcript}

Write the summary now:`
      : `You are summarising a TikTok video based only on its caption (no transcript was available). Write a clear summary of what the content is likely about. 2–4 sentences.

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

  // 1. Always fetch the full page HTML — needed for both metadata and subtitles
  const html = await fetchPageHtml(url);

  // 2. Get metadata: oEmbed first (faster), fall back to parsing the page HTML
  const oembedData = await tryOembed(url);
  const pageMetadata = oembedData ?? (html ? parseMetaFromHtml(html, url) : null);

  if (!pageMetadata) {
    res.status(502).json({
      error: "Could not fetch TikTok metadata. The video may be private or unavailable.",
    });
    return;
  }

  // 3. Extract transcript from auto-generated subtitle file (primary strategy)
  let transcript: string | null = null;
  let transcriptSource: string | null = null;

  if (html) {
    transcript = await tryGetSubtitles(html);
    if (transcript) transcriptSource = "subtitles";
  }

  // 4. Generate AI summary — uses full transcript when available
  const summary = await generateSummary(pageMetadata.rawCaption, pageMetadata.author, transcript);

  const response = ScrapeTikTokResponse.parse({
    title: pageMetadata.title,
    author: pageMetadata.author,
    description: pageMetadata.description,
    thumbnail: pageMetadata.thumbnail,
    rawCaption: pageMetadata.rawCaption,
    source: pageMetadata.source,
    summary,
    transcript: transcript ?? null,
    transcriptSource: transcriptSource ?? null,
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
