// Reading what a web page says without a browser: meta tags, JSON-LD, and
// the visible text.

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…",
  mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", middot: "·",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[e.toLowerCase()] ?? whole;
  });
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    out[m[1]!.toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? "").trim();
  }
  return out;
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template|nav|header|footer|aside|form|button)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|blockquote|section|article|figcaption)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface PageInfo {
  title: string | null;
  description: string | null;
  author: string | null;
  images: string[];
  /** Full post or article text, when the page includes it. */
  body: string | null;
}

function jsonLdObjects(html: string): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  const add = (v: any) => {
    if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === "object") {
      out.push(v);
      if (v["@graph"]) add(v["@graph"]);
    }
  };
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { add(JSON.parse(m[1]!)); } catch { /* skip malformed blocks */ }
  }
  return out;
}

export function parsePage(html: string, pageUrl: string): PageInfo {
  const meta = new Map<string, string[]>();
  for (const m of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)) {
    const a = attributes(m[0]);
    const key = (a.property ?? a.name)?.toLowerCase();
    if (key && a.content) meta.set(key, [...(meta.get(key) ?? []), a.content]);
  }
  const first = (...keys: string[]) => {
    for (const k of keys) { const v = meta.get(k)?.[0]; if (v) return v; }
    return null;
  };

  let body: string | null = null;
  let author: string | null = null;
  for (const ld of jsonLdObjects(html)) {
    const text = ld.articleBody ?? (/Posting|Article/i.test(String(ld["@type"])) ? ld.text : null);
    if (!body && typeof text === "string" && text.trim()) body = decodeEntities(text).trim();
    const who = Array.isArray(ld.author) ? ld.author[0] : ld.author;
    const name = typeof who === "string" ? who : who?.name;
    if (!author && typeof name === "string") author = name;
  }
  if (!body) {
    const region = html.match(/<article\b[\s\S]*<\/article>/i)?.[0] ?? html.match(/<main\b[\s\S]*<\/main>/i)?.[0];
    const text = region ? htmlToText(region) : "";
    if (text.length > 200) body = text;
  }

  const images = [...(meta.get("og:image") ?? []), ...(meta.get("twitter:image") ?? [])].flatMap((u) => {
    try { return [new URL(u, pageUrl).href]; } catch { return []; }
  });

  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return {
    title: first("og:title", "twitter:title") ?? (titleTag ? decodeEntities(titleTag).trim() || null : null),
    description: first("og:description", "twitter:description", "description"),
    author: author ?? first("author", "article:author"),
    images: [...new Set(images)],
    body,
  };
}
