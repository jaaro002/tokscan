// One entry point for any link: work out the platform, then collect what the
// post says (text), what is said in it (transcript) and what it shows (images).

import { logger } from "./logger";
import { decodeEntities, htmlToText, parsePage } from "./html";
import { hlsDuration, inspectVideo, transcribe, type Stream } from "./media";
import { BlockedAddressError, safeFetch, USER_AGENT } from "./safe-fetch";
import { extractTikTok } from "./tiktok";
import { MAX_CAROUSEL_IMAGES, CONCURRENCY, framesFromStream, grabJpeg, mapLimit, type Visual } from "./visuals";

export interface Extraction {
  platform: string;
  /** Final address, after short links are followed. */
  url: string;
  title: string | null;
  author: string | null;
  /** The post's own words: caption, tweet, article, description. */
  text: string | null;
  transcript: string | null;
  transcriptSource: "captions" | "speech-to-text" | null;
  visuals: Visual[];
  visualKind: "images" | "frames" | null;
  thumbnail: string | null;
  /** What is missing and why, in plain words. */
  notes: string[];
}

export type ExtractionResult = { ok: true; post: Extraction } | { ok: false; error: string };

/** What a platform reader finds, before media is processed. */
interface Found {
  platform?: string;
  title?: string | null;
  author?: string | null;
  text?: string | null;
  images?: { url: string; alt?: string | null }[];
  thumbnail?: string | null;
  captions?: string | null;
  video?: Stream | null;
  audio?: Stream | null;
  notes?: string[];
}

const MAX_TEXT = 30_000;

// ── which platform ────────────────────────────────────────────────────────────

const PLATFORMS: [name: string, hosts: string[]][] = [
  ["TikTok", ["tiktok.com"]],
  ["YouTube", ["youtube.com", "youtu.be", "youtube-nocookie.com"]],
  ["Instagram", ["instagram.com", "instagr.am"]],
  ["X", ["x.com", "twitter.com", "fxtwitter.com", "vxtwitter.com", "fixupx.com"]],
  ["Facebook", ["facebook.com", "fb.watch", "fb.com"]],
  ["Threads", ["threads.net", "threads.com"]],
  ["Reddit", ["reddit.com", "redd.it"]],
  ["LinkedIn", ["linkedin.com"]],
  ["Pinterest", ["pinterest.com", "pin.it", "pinterest.co.uk", "pinterest.ca", "pinterest.com.au", "pinterest.de", "pinterest.fr"]],
  ["Bluesky", ["bsky.app"]],
  ["Snapchat", ["snapchat.com"]],
  ["Twitch", ["twitch.tv"]],
  ["Vimeo", ["vimeo.com"]],
  ["Dailymotion", ["dailymotion.com", "dai.ly"]],
  ["Rumble", ["rumble.com"]],
  ["Streamable", ["streamable.com"]],
  ["SoundCloud", ["soundcloud.com"]],
  ["Bilibili", ["bilibili.com", "b23.tv"]],
  ["Tumblr", ["tumblr.com"]],
];

/** Matches on the real hostname, so tiktok.com.evil.example is not TikTok. */
export function detectPlatform(url: string): string | null {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  return PLATFORMS.find(([, hosts]) => hosts.some((h) => host === h || host.endsWith(`.${h}`)))?.[0] ?? null;
}

/** Share links that only redirect to the real post. */
function isShareLink(url: string): boolean {
  const { hostname, pathname } = new URL(url);
  return (
    /(^|\.)(redd\.it|pin\.it|fb\.watch|b23\.tv)$/i.test(hostname) ||
    (/(^|\.)reddit\.com$/i.test(hostname) && /\/s\//.test(pathname)) ||
    (/(^|\.)(instagram|facebook)\.com$/i.test(hostname) && /^\/share\//.test(pathname))
  );
}

/** Accepts pasted links with no https:// and text around the link. */
export function normalizeUrl(input: string): string | null {
  const trimmed = input.trim();
  const candidate = trimmed.match(/https?:\/\/[^\s<>"]+/i)?.[0] ?? (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(trimmed) ? `https://${trimmed}` : null);
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    return u.username || u.password ? null : u.href;
  } catch { return null; }
}

// ── platform readers ──────────────────────────────────────────────────────────

async function getJson(url: string, headers?: Record<string, string>): Promise<any | null> {
  try {
    const res = await safeFetch(url, { headers: { Accept: "application/json", ...headers }, timeoutMs: 12_000 });
    return res.status === 200 ? res.json() : null;
  } catch { return null; }
}

const joinText = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join("\n\n") || null;

export function parseFxTweet(t: any): Found {
  const quote = t.quote;
  const article = t.article?.content?.blocks?.map((b: any) => b.text).filter(Boolean).join("\n\n");
  const poll = t.poll?.choices?.map((c: any) => `- ${c.label}: ${c.percentage}%`).join("\n");
  const card = t.external_link ?? null;
  const v = t.media?.videos?.[0];
  const stream = v?.url ? { url: v.url, headers: STREAM_HEADERS, duration: Number(v.duration) || 0 } : null;
  return {
    author: t.author?.screen_name ? `@${t.author.screen_name}` : null,
    text: joinText(
      t.text,
      article && `Article: ${t.article.title ?? ""}\n${article}`,
      poll && `Poll:\n${poll}`,
      quote && `Quoting @${quote.author?.screen_name}: ${quote.text}`,
      typeof card === "string" && `Link: ${card}`,
    ),
    images: [...(t.media?.photos ?? []), ...(quote?.media?.photos ?? [])].map((p: any) => ({ url: p.url, alt: p.altText })),
    thumbnail: v?.thumbnail_url ?? t.media?.photos?.[0]?.url ?? t.author?.avatar_url ?? null,
    video: stream,
    audio: v?.type === "gif" ? null : stream,
  };
}

async function readX(url: string): Promise<Found | null> {
  const id = url.match(/\/status(?:es)?\/(\d+)/)?.[1];
  if (!id) return null;
  const fx = await getJson(`https://api.fxtwitter.com/status/${id}`);
  if (fx?.tweet) return parseFxTweet(fx.tweet);

  // X's own embed service. It shortens long posts, so it is the second choice.
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
  const t = await getJson(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`);
  if (!t?.text) return null;
  const mp4 = t.video?.variants?.filter((v: any) => v.type === "video/mp4").at(-1)?.src;
  const stream = mp4 ? { url: mp4, headers: STREAM_HEADERS, duration: (t.video.durationMs ?? 0) / 1000 } : null;
  return {
    author: t.user?.screen_name ? `@${t.user.screen_name}` : null,
    text: joinText(decodeEntities(t.text), t.quoted_tweet && `Quoting @${t.quoted_tweet.user?.screen_name}: ${decodeEntities(t.quoted_tweet.text)}`),
    images: (t.photos ?? []).map((p: any) => ({ url: p.url })),
    thumbnail: t.video?.poster ?? t.photos?.[0]?.url ?? null,
    video: stream,
    audio: stream,
    notes: t.note_tweet ? ["This is a long post and may be cut short."] : [],
  };
}

export function parseBluesky(post: any): Found {
  const found: Found = { author: `@${post.author?.handle}`, text: post.record?.text ?? null, images: [], thumbnail: null };
  const readEmbed = (e: any) => {
    if (!e) return;
    if (e.images) found.images!.push(...e.images.map((i: any) => ({ url: i.fullsize, alt: i.alt })));
    if (e.playlist) {
      found.video = found.audio = { url: e.playlist, headers: STREAM_HEADERS, duration: 0 };
      found.thumbnail = e.thumbnail ?? null;
    }
    if (e.external) found.text = joinText(found.text, `Link: ${e.external.title}\n${e.external.description}\n${e.external.uri}`);
    if (e.media) readEmbed(e.media);
    const quoted = e.record?.record ?? e.record;
    const quotedText = quoted?.value?.text;
    if (quotedText) found.text = joinText(found.text, `Quoting @${quoted.author?.handle}: ${quotedText}`);
  };
  readEmbed(post.embed);
  found.thumbnail ??= found.images![0]?.url ?? null;
  return found;
}

async function readBluesky(url: string): Promise<Found | null> {
  const m = new URL(url).pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)/);
  if (!m) return null;
  const uri = encodeURIComponent(`at://${decodeURIComponent(m[1]!)}/app.bsky.feed.post/${m[2]}`);
  const data = await getJson(`https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${uri}&depth=0&parentHeight=0`);
  return data?.thread?.post ? parseBluesky(data.thread.post) : null;
}

export function parseReddit(data: any): Found | null {
  const p = data?.[0]?.data?.children?.[0]?.data;
  if (!p) return null;
  const media = p.crosspost_parent_list?.[0] ?? p;
  const rv = media.secure_media?.reddit_video ?? media.media?.reddit_video;
  const gallery = (media.gallery_data?.items ?? []).flatMap((i: any) => {
    const u = media.media_metadata?.[i.media_id]?.s?.u;
    return u ? [{ url: decodeEntities(u), alt: i.caption }] : [];
  });
  const preview = media.preview?.images?.[0]?.source?.url;
  const images = gallery.length ? gallery : !rv && preview ? [{ url: decodeEntities(preview) }] : [];
  const comments = (data[1]?.data?.children ?? [])
    .filter((c: any) => c.kind === "t1" && c.data?.body && !c.data.stickied)
    .slice(0, 5)
    .map((c: any) => `- u/${c.data.author} (${c.data.score}): ${decodeEntities(c.data.body)}`);
  const stream = (u?: string) => (u ? { url: decodeEntities(u), headers: STREAM_HEADERS, duration: Number(rv.duration) || 0 } : null);
  return {
    title: decodeEntities(p.title ?? ""),
    author: `u/${p.author} in r/${p.subreddit}`,
    text: joinText(
      decodeEntities(p.selftext || media.selftext || ""),
      !p.is_self && !rv && p.url && `Link: ${decodeEntities(p.url)}`,
      comments.length > 0 && `Top comments:\n${comments.join("\n")}`,
    ),
    images,
    thumbnail: preview ? decodeEntities(preview) : null,
    // Reddit's plain mp4 is silent; the HLS playlist carries the sound.
    video: rv ? stream(rv.fallback_url ?? rv.hls_url) : null,
    audio: rv?.has_audio !== false ? stream(rv?.hls_url) : null,
  };
}

async function readReddit(url: string): Promise<Found | null> {
  const path = new URL(url).pathname.replace(/\/$/, "");
  if (!/\/comments\//.test(path)) return null;
  return parseReddit(await getJson(`https://www.reddit.com${path}.json?raw_json=1&limit=10`));
}

/** Instagram's public embed page: the one view that needs no login. */
export function parseInstagramEmbed(html: string): Found | null {
  const raw = html.match(/"contextJSON"\s*:\s*("(?:\\.|[^"\\])*")/)?.[1];
  if (raw) {
    try {
      const ctx = JSON.parse(JSON.parse(raw));
      const media = ctx.gql_data?.shortcode_media ?? ctx.gql_data?.xdt_shortcode_media;
      if (media) {
        const slides = media.edge_sidecar_to_children?.edges?.map((e: any) => e.node) ?? [media];
        const clip = slides.find((s: any) => s.video_url);
        const stream = clip ? { url: clip.video_url, headers: STREAM_HEADERS, duration: Number(clip.video_duration) || 0 } : null;
        return {
          author: media.owner?.username ? `@${media.owner.username}` : null,
          text: media.edge_media_to_caption?.edges?.[0]?.node?.text ?? null,
          images: slides.filter((s: any) => !s.is_video && s.display_url).map((s: any) => ({ url: s.display_url })),
          thumbnail: media.display_url ?? null,
          video: stream,
          audio: stream,
        };
      }
    } catch { /* fall through to the visible markup */ }
  }
  const image = html.match(/<img[^>]+class="[^"]*EmbeddedMediaImage[^"]*"[^>]*>/i)?.[0].match(/\bsrc="([^"]+)"/)?.[1];
  const captionHtml = html.match(/<div class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/i)?.[1]
    ?? html.match(/<div class="Caption"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const author = html.match(/class="CaptionUsername"[^>]*>([^<]+)</i)?.[1] ?? html.match(/class="UsernameText"[^>]*>([^<]+)</i)?.[1];
  if (!image && !captionHtml) return null;
  const src = image ? decodeEntities(image) : null;
  return {
    author: author ? `@${author.trim()}` : null,
    text: captionHtml ? htmlToText(captionHtml.replace(/<a[^>]*class="CaptionUsername"[\s\S]*?<\/a>/i, "")) || null : null,
    images: src ? [{ url: src }] : [],
    thumbnail: src,
  };
}

async function readInstagram(url: string): Promise<Found | null> {
  const code = new URL(url).pathname.match(/\/(?:p|reels?|tv)\/([\w-]+)/)?.[1];
  if (!code) return null;
  try {
    const res = await safeFetch(`https://www.instagram.com/p/${code}/embed/captioned/`);
    return res.status === 200 ? parseInstagramEmbed(res.text()) : null;
  } catch { return null; }
}

/** Any Mastodon server: /@name/123456 has a matching public API address. */
async function readMastodon(url: string): Promise<Found | null> {
  const u = new URL(url);
  const id = u.pathname.match(/^\/@[^/]+\/(\d{6,})\/?$/)?.[1];
  if (!id) return null;
  const s = await getJson(`${u.origin}/api/v1/statuses/${id}`);
  if (!s?.account?.acct || typeof s.content !== "string") return null;
  const files: any[] = s.media_attachments ?? [];
  return {
    platform: "Mastodon",
    author: `@${s.account.acct}`,
    text: joinText(s.spoiler_text, htmlToText(s.content), s.card && `Link: ${s.card.title}\n${s.card.url}`),
    images: files.map((f) => ({ url: f.type === "image" ? f.url : f.preview_url, alt: f.description })).filter((f) => f.url),
    notes: files.some((f) => f.type === "video") ? ["This post has a video. Only its preview image was read."] : [],
  };
}

// Pages that answer "OK" but only show a sign-in wall or a bot check.
const WALL =
  /^(log ?in|sign ?(in|up)|instagram|facebook|linkedin|threads|reddit|x|pinterest|just a moment.*|attention required.*|access denied|forbidden|blocked|page not found|content not found|(log ?in|sign ?up|join).{0,40}(facebook|instagram|threads|linkedin).*)$/i;
export const isWall = (title: string | null) => {
  const t = (title ?? "").replace(/\s*[•|·-]\s*(instagram|facebook|linkedin|threads)$/i, "").trim();
  return WALL.test(t);
};

type PageResult = { found: Found | null; finalUrl: string };

async function readPage(url: string): Promise<PageResult> {
  const res = await safeFetch(url, { maxBytes: 4_000_000, truncate: true });
  if (res.contentType.startsWith("image/")) {
    return { finalUrl: res.url, found: { images: [{ url: res.url }], thumbnail: res.url } };
  }
  if (res.status >= 400 || !/html|text\/plain|^$/.test(res.contentType)) return { finalUrl: res.url, found: null };
  if (res.contentType.startsWith("text/plain")) return { finalUrl: res.url, found: { text: res.text() } };

  const page = parsePage(res.text(), res.url);
  if (isWall(page.title) || !(page.title || page.description || page.body)) return { finalUrl: res.url, found: null };
  const body = page.body && page.description && page.body.includes(page.description.slice(0, 60)) ? page.body : joinText(page.description, page.body);
  return {
    finalUrl: res.url,
    found: {
      title: page.title,
      author: page.author,
      text: body,
      images: page.images.map((u) => ({ url: u })),
      thumbnail: page.images[0] ?? null,
    },
  };
}

// ── putting it together ───────────────────────────────────────────────────────

async function imageVisuals(images: NonNullable<Found["images"]>, side?: number): Promise<Visual[]> {
  const list = images.slice(0, MAX_CAROUSEL_IMAGES);
  const out = await mapLimit(list, CONCURRENCY, async (img, i): Promise<Visual | null> => {
    try {
      const res = await safeFetch(img.url, { maxBytes: 15_000_000 });
      if (res.status !== 200) return null;
      const jpeg = await grabJpeg(res.body, {}, undefined, side);
      return jpeg && {
        label: `Image ${i + 1} of ${list.length}${img.alt ? ` (alt text: ${img.alt})` : ""}`,
        data: jpeg.toString("base64"),
        mimeType: "image/jpeg",
      };
    } catch { return null; }
  });
  return out.filter((v): v is Visual => !!v);
}

const READERS: Record<string, (url: string) => Promise<Found | null>> = {
  X: readX, Bluesky: readBluesky, Reddit: readReddit, Instagram: readInstagram,
};
/** Their readers already report any video, so yt-dlp is only needed if they fail. */
const COMPLETE = new Set(["X", "Reddit"]);
const NEVER_VIDEO = new Set(["Bluesky", "Pinterest", "Threads", "LinkedIn"]);
const STREAM_HEADERS = { "User-Agent": USER_AGENT };

function merge(base: Found | null, extra: Found | null): Found | null {
  if (!base || !extra) return base ?? extra;
  const out: Record<string, any> = { ...extra };
  for (const [k, v] of Object.entries(base)) if (v != null && !(Array.isArray(v) && !v.length)) out[k] = v;
  return out as Found;
}

async function inspect(url: string, platform: string): Promise<Found | null> {
  const v = await inspectVideo(url);
  // Elsewhere a missing stream means a blocked video, and its cover is only a cover.
  const images = platform === "Instagram" ? (v?.images ?? []).map((u) => ({ url: u })) : [];
  return v && {
    title: v.title, author: v.author, text: v.description, thumbnail: v.thumbnail, images,
    captions: v.captions, video: v.video, audio: v.audio,
  };
}

async function gather(url: string, platform: string | null): Promise<PageResult> {
  if (!platform) {
    const mastodon = await readMastodon(url);
    return mastodon ? { found: mastodon, finalUrl: url } : readPage(url);
  }
  let found = (await READERS[platform]?.(url)) ?? null;
  // yt-dlp runs only on known platforms, never on arbitrary hosts.
  if (!found?.video && !found?.images?.length && !(found && COMPLETE.has(platform)) && !NEVER_VIDEO.has(platform)) {
    found = merge(found, await inspect(url, platform));
  }
  // An Instagram reel's embed shows a cover image; the video needs yt-dlp.
  else if (platform === "Instagram" && !found?.video && /\/(reels?|tv)\//.test(url)) {
    const video = await inspect(url, platform);
    if (video?.video) found = { ...merge(found, video), images: video.images };
  }
  if (!found?.text && !found?.title) {
    const page = await readPage(url).catch(() => null);
    found = merge(found, page?.found ?? null);
  }
  return { found, finalUrl: url };
}

function unavailable(platform: string | null): string {
  const where = platform ?? "that site";
  return (
    `Couldn't read this link. The post may be private or deleted, or ${where} may be asking for a login or blocking automated visits. ` +
    "A screenshot of the post pasted into the chat works instead."
  );
}

export interface ScanOptions {
  visuals?: boolean;
  /** Longest side of returned images, in pixels. Small text needs more. */
  imageSide?: number;
}

export async function extractLink(input: string, options: ScanOptions = {}): Promise<ExtractionResult> {
  const started = Date.now();
  let url = normalizeUrl(input);
  if (!url) return { ok: false, error: "That doesn't look like a link. Paste the full address of a public post or page." };
  let platform = detectPlatform(url);
  const visualsWanted = options.visuals !== false;

  try {
    if (platform && isShareLink(url)) {
      url = (await safeFetch(url, { maxBytes: 1, truncate: true })).url;
      platform = detectPlatform(url);
    }
    let gathered: PageResult | null = null;
    if (platform !== "TikTok") {
      gathered = await gather(url, platform);
      // A short link (bit.ly, t.co, lnkd.in) may have led to a known platform.
      const landed = detectPlatform(gathered.finalUrl);
      if (!platform && landed) {
        url = gathered.finalUrl;
        platform = landed;
        gathered = platform === "TikTok" ? null : await gather(url, platform);
      }
    }
    const result = gathered
      ? await finish(url, platform, gathered.found, visualsWanted, options.imageSide)
      : await finishTikTok(url, visualsWanted, options.imageSide);
    logger.info({ platform, ok: result.ok, ms: Date.now() - started }, "Link scanned");
    return result;
  } catch (err) {
    if (err instanceof BlockedAddressError) return { ok: false, error: "That address isn't on the public internet, so it can't be scanned." };
    logger.warn({ platform, message: (err as Error)?.message }, "Link scan failed");
    return { ok: false, error: unavailable(platform) };
  }
}

async function finishTikTok(url: string, visualsWanted: boolean, imageSide?: number): Promise<ExtractionResult> {
  const result = await extractTikTok(url, { visuals: visualsWanted, imageSide });
  if (!result) return { ok: false, error: unavailable("TikTok") };
  const { metadata, visuals } = result;
  const isPhoto = /\/photo\//i.test(url);
  let transcript = result.transcript;
  let transcriptSource: Extraction["transcriptSource"] = transcript ? "captions" : null;
  const notes: string[] = [];
  // TikTok's oEmbed sometimes answers with no caption or cover; yt-dlp has both.
  const caption = metadata.description || metadata.rawCaption || null;
  const video = !isPhoto && (!transcript || !caption) ? await inspectVideo(url) : null;
  if (!transcript && !isPhoto) {
    const audio = video?.audio;
    if (audio) {
      const heard = await transcribe(audio);
      transcript = heard.text;
      if (heard.text) transcriptSource = "speech-to-text";
      if (heard.note) notes.push(heard.note);
    } else notes.push("TikTok has no captions for this video, and its audio couldn't be read.");
  }
  if (visualsWanted && !visuals.length) notes.push("No images could be captured for this post.");
  return {
    ok: true,
    post: {
      platform: "TikTok", url, title: metadata.title,
      author: metadata.author ? `@${metadata.author.replace(/^@/, "")}` : null,
      text: caption ?? video?.description ?? null,
      transcript, transcriptSource, visuals,
      visualKind: visuals.length ? (isPhoto ? "images" : "frames") : null,
      thumbnail: metadata.thumbnail ?? video?.thumbnail ?? null, notes,
    },
  };
}

async function finish(url: string, platform: string | null, found: Found | null, visualsWanted: boolean, imageSide?: number): Promise<ExtractionResult> {
  if (!found || !(found.text || found.title || found.images?.length || found.video || found.captions)) {
    return { ok: false, error: unavailable(platform) };
  }
  const notes = [...(found.notes ?? [])];
  const images = found.images ?? [];
  if (found.video && !found.video.duration && /\.m3u8/.test(found.video.url)) {
    const duration = await hlsDuration(found.video.url);
    found.video = { ...found.video, duration };
    if (found.audio) found.audio = { ...found.audio, duration };
  }

  const [heard, visuals] = await Promise.all([
    !found.captions && found.audio ? transcribe(found.audio) : null,
    !visualsWanted ? [] : Promise.all([
      imageVisuals(images, imageSide),
      found.video ? framesFromStream(found.video.url, found.video.headers, found.video.duration, imageSide) : [],
    ]).then((v) => v.flat()),
  ]);
  if (heard?.note) notes.push(heard.note);
  if (visualsWanted && !visuals.length && (images.length || found.video)) notes.push("Its images couldn't be loaded.");
  if (/\/(reels?|tv|watch|videos?|shorts)\b/.test(new URL(url).pathname) && !found.video && !found.captions) {
    notes.push("The video itself couldn't be opened, so this covers only the post's text and cover image.");
  }
  const text = found.text?.trim() || null;
  if (text && text.length > MAX_TEXT) notes.push(`The text is long; only the first ${MAX_TEXT.toLocaleString("en-US")} characters are included.`);

  return {
    ok: true,
    post: {
      platform: found.platform ?? platform ?? new URL(url).hostname.replace(/^www\./, ""),
      url,
      title: found.title || null,
      author: found.author ?? null,
      text: text?.slice(0, MAX_TEXT) ?? null,
      transcript: found.captions ?? heard?.text ?? null,
      transcriptSource: found.captions ? "captions" : heard?.text ? "speech-to-text" : null,
      visuals,
      visualKind: visuals.length ? (found.video && !images.length ? "frames" : "images") : null,
      thumbnail: found.thumbnail ?? images[0]?.url ?? null,
      notes,
    },
  };
}

/** The post as plain text, ready to paste into any LLM chat. */
export function formatPost(p: Extraction): string {
  const lines = [`Platform: ${p.platform}`, `Creator: ${p.author ?? "unknown"}`, `URL: ${p.url}`];
  if (p.title && !p.text?.startsWith(p.title)) lines.push(`Title: ${p.title}`);
  if (p.text) lines.push("", "Post text:", p.text);
  if (p.transcript) {
    lines.push("", `Transcript (${p.transcriptSource === "captions" ? "from captions" : "speech-to-text"}, may contain recognition errors):`, p.transcript);
  }
  if (p.notes.length) lines.push("", ...p.notes.map((n) => `Note: ${n}`));
  return lines.join("\n");
}

/** Small cover image, sent inline so the site needs no open image proxy. */
export async function thumbnailDataUrl(p: Extraction): Promise<string | null> {
  if (p.thumbnail) {
    try {
      const res = await safeFetch(p.thumbnail, { maxBytes: 15_000_000, timeoutMs: 8_000 });
      const jpeg = res.status === 200 ? await grabJpeg(res.body, {}, undefined, 320) : null;
      if (jpeg) return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
    } catch { /* use a captured image instead */ }
  }
  return p.visuals[0] ? `data:image/jpeg;base64,${p.visuals[0].data}` : null;
}
