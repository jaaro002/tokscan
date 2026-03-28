import { Router, type IRouter } from "express";
import { ScrapeTikTokBody, ScrapeTikTokResponse } from "@workspace/api-zod";
import { openai } from "@workspace/integrations-openai-ai-server";

const router: IRouter = Router();

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "https://www.tiktok.com/",
};

async function tryOembed(url: string) {
  const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
  try {
    const res = await fetch(oembedUrl, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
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

async function tryPageScrape(url: string) {
  try {
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000), redirect: "follow" });
    if (!res.ok) return null;
    const html = await res.text();

    const getMeta = (prop: string): string => {
      const ogMatch = html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))
        || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${prop}["']`, "i"))
        || html.match(new RegExp(`<meta[^>]+name=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))
        || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${prop}["']`, "i"));
      return ogMatch?.[1]?.trim() ?? "";
    };

    const title = getMeta("og:title") || getMeta("twitter:title");
    const description = getMeta("og:description") || getMeta("twitter:description");
    const thumbnail = getMeta("og:image") || getMeta("twitter:image");

    let author = "";
    const ldJsonMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const match of ldJsonMatches) {
      try {
        const ld = JSON.parse(match[1] ?? "");
        if (typeof ld === "object" && ld !== null) {
          if (typeof ld.author === "object" && ld.author !== null) {
            author = (ld.author as Record<string, string>).name ?? "";
          }
        }
      } catch {
        // ignore
      }
    }

    if (!author) {
      const m = url.match(/tiktok\.com\/@([^/?]+)/);
      author = m?.[1] ?? "";
    }

    const raw = [title, description].filter(Boolean).join(" | ");
    if (!raw) return null;

    return { title: title || null, author: author || null, description: description || null, thumbnail: thumbnail || null, rawCaption: raw, source: "page" };
  } catch {
    return null;
  }
}

async function generateSummary(rawCaption: string, author: string | null | undefined): Promise<string> {
  try {
    const prompt = `You are summarizing a TikTok video or slideshow based on its metadata. Given the following information, write a clear, engaging summary of what the content is about. Be specific and informative. If it's a list (like places to visit), enumerate them. If it's news or a story, summarize the key points. Keep it concise but complete (2-4 sentences or a short bulleted list if appropriate).

Author: ${author ?? "Unknown"}
Caption/Title: ${rawCaption}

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

  const data = (await tryOembed(url)) ?? (await tryPageScrape(url));
  if (!data) {
    res.status(502).json({ error: "Could not fetch TikTok metadata. The video may be private or unavailable." });
    return;
  }

  const summary = await generateSummary(data.rawCaption, data.author);

  const response = ScrapeTikTokResponse.parse({
    title: data.title,
    author: data.author,
    description: data.description,
    thumbnail: data.thumbnail,
    rawCaption: data.rawCaption,
    source: data.source,
    summary,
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
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).end();
      return;
    }
    const contentType = upstream.headers.get("content-type") ?? "image/jpeg";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    const buffer = await upstream.arrayBuffer();
    res.send(Buffer.from(buffer));
  } catch {
    res.status(502).json({ error: "Failed to proxy image" });
  }
});

export default router;
