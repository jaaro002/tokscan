export interface Scan {
  platform: string | null;
  url: string | null;
  title: string | null;
  author: string | null;
  summary: string | null;
  text: string | null;
  transcript: string | null;
  transcriptSource: "captions" | "speech-to-text" | null;
  links: string[];
  images: { label: string; image: string; text: string; description: string }[];
  notes: string[];
  chatText: string;
}

export class ScanError extends Error {
  constructor(message: string, readonly tryScreenshot = false) { super(message); }
}

export async function scan(body: { url: string } | { images: string[] }): Promise<Scan> {
  let res: Response;
  try {
    res = await fetch("/api/ocr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ScanError("Couldn't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new ScanError(data?.error ?? "Something went wrong. Try again in a minute.", !!data?.tryScreenshot);
  return data;
}

const MAX_SIDE = 2048;

/** Shrink a screenshot in the browser, so uploads stay quick on a phone. */
export async function toUpload(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.9);
  } catch {
    throw new ScanError(`${file.name || "That file"} couldn't be opened as an image. Use PNG, JPEG or WebP.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
