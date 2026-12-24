import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { scan, ScanError, toUpload, type Scan } from "./api";

const MAX_SCREENSHOTS = 6;

type State =
  | { step: "idle" }
  | { step: "reading"; what: "link" | "screenshots" }
  | { step: "failed"; message: string; tryScreenshot: boolean }
  | { step: "done"; result: Scan };

function CopyButton({ text, label, quiet }: { text: string; label: string; quiet?: boolean }) {
  const [state, setState] = useState<"ready" | "copied" | "failed">("ready");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("ready"), 2500);
  };
  return (
    <button type="button" className={quiet ? "copy quiet" : "copy"} onClick={copy}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label}</span>
    </button>
  );
}

function Result({ result }: { result: Scan }) {
  const { images } = result;
  const withText = images.filter((i) => i.text).length;
  const read = [
    result.text && "post text",
    result.transcript && (result.transcriptSource === "captions" ? "captions" : "speech"),
    images.length > 0 && `${images.length} ${images.length === 1 ? "picture" : "pictures"}${withText ? ` (${withText} with words)` : ""}`,
  ].filter(Boolean);
  const heading = result.title ?? (result.platform ? `${result.platform} post` : "Your screenshots");

  return (
    <article className="result">
      <header>
        <p className="source">
          {[result.platform, result.author].filter(Boolean).join(", ")}
          {result.url && <> <a href={result.url} target="_blank" rel="noopener noreferrer">Open the original</a></>}
        </p>
        <h2>{heading}</h2>
        {result.summary && <p className="summary">{result.summary}</p>}
        <div className="actions">
          <CopyButton text={result.chatText} label="Copy everything for my AI chat" />
        </div>
        {read.length > 0 && <p className="read">Read: {read.join(", ")}.</p>}
        {result.notes.length > 0 && (
          <ul className="notes">{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        )}
      </header>

      {(result.text || result.transcript) && (
        <section>
          <h3>What it says</h3>
          {result.text && <p className="words">{result.text}</p>}
          {result.transcript && (
            <>
              <h4>Spoken in the video {result.transcriptSource === "captions" ? "(from captions)" : "(from the sound)"}</h4>
              <p className="words">{result.transcript}</p>
            </>
          )}
        </section>
      )}

      {result.links.length > 0 && (
        <section>
          <h3>What it shares</h3>
          <ul className="links">
            {result.links.map((l) => (
              <li key={l}><a href={l} target="_blank" rel="noopener noreferrer nofollow">{l.replace(/^https?:\/\/(www\.)?/, "")}</a></li>
            ))}
          </ul>
        </section>
      )}

      {images.length > 0 && (
        <section>
          <h3>What it shows</h3>
          {images.map((img, i) => (
            <figure key={i}>
              <img src={img.image} alt={img.description || img.label} />
              <figcaption>
                <p className="label">{img.label}</p>
                {img.description && <p>{img.description}</p>}
                {img.text && (
                  <>
                    <p className="words"><mark>{img.text}</mark></p>
                    <CopyButton quiet text={img.text} label="Copy these words" />
                  </>
                )}
              </figcaption>
            </figure>
          ))}
        </section>
      )}
    </article>
  );
}

export default function App() {
  const [url, setUrl] = useState("");
  const [state, setState] = useState<State>({ step: "idle" });
  const [dragging, setDragging] = useState(false);
  const output = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const busy = useRef(false);

  const run = useCallback(async (what: "link" | "screenshots", work: () => Promise<Scan>) => {
    if (busy.current) return;
    busy.current = true;
    setState({ step: "reading", what });
    try {
      setState({ step: "done", result: await work() });
    } catch (err) {
      const e = err instanceof ScanError ? err : new ScanError("Something went wrong. Try again in a minute.");
      setState({ step: "failed", message: e.message, tryScreenshot: e.tryScreenshot });
    } finally {
      busy.current = false;
    }
  }, []);

  const readFiles = useCallback((files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name)).slice(0, MAX_SCREENSHOTS);
    if (!images.length) return;
    void run("screenshots", async () => scan({ images: await Promise.all(images.map(toUpload)) }));
  }, [run]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) { e.preventDefault(); readFiles(files); }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [readFiles]);

  useEffect(() => {
    if (state.step === "done" || state.step === "failed") output.current?.scrollIntoView({ block: "nearest" });
  }, [state.step]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (url.trim()) void run("link", () => scan({ url: url.trim() }));
  };
  const reading = state.step === "reading";

  return (
    <div
      className={dragging ? "page dragging" : "page"}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); readFiles([...e.dataTransfer.files]); }}
    >
      <p className="brand">Social OCR</p>
      <main>
        <h1>Get the <span className="selected">words</span> out of any post</h1>
        <p className="lede">
          Paste a link or add a screenshot. You get what it says, what it shares and the words inside its pictures, ready for your AI chat.
        </p>

        <form onSubmit={submit}>
          <label htmlFor="link">Link to a public post</label>
          <div className="field">
            <input
              id="link" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
              placeholder="Paste a link" value={url} onChange={(e) => setUrl(e.target.value)}
            />
            <button type="submit" disabled={reading || !url.trim()}>Read it</button>
          </div>
        </form>

        <div className="shots">
          <button type="button" onClick={() => picker.current?.click()} disabled={reading}>Add screenshots</button>
          <span>Up to {MAX_SCREENSHOTS}. You can also drop or paste them here. Best for private or blocked posts.</span>
          <input
            ref={picker} type="file" accept="image/*" multiple hidden
            onChange={(e) => { readFiles([...(e.target.files ?? [])]); e.target.value = ""; }}
          />
        </div>

        <div ref={output} aria-live="polite" aria-busy={reading}>
          {reading && (
            <p className="reading">
              <span className="sweep">{state.what === "link" ? "Reading the post" : "Reading your screenshots"}</span>
              <small>Videos can take up to a minute.</small>
            </p>
          )}
          {state.step === "failed" && (
            <div className="failed" role="alert">
              <p>{state.message}</p>
              {state.tryScreenshot && (
                <button type="button" onClick={() => picker.current?.click()}>Add a screenshot instead</button>
              )}
            </div>
          )}
        </div>
        {state.step === "done" && <Result result={state.result} />}
      </main>
      <footer>
        <p>Posts and screenshots are sent to Google Gemini to be read. Social OCR doesn't save them, but Google's own data terms apply, so leave out anything sensitive.</p>
        <p>
          Built by <a href="https://jacksonaaron.com" target="_blank" rel="noopener">Jackson Aaron</a>.{" "}
          <a href="https://github.com/jaaro002/tokscan" target="_blank" rel="noopener">Code on GitHub</a>
        </p>
      </footer>
    </div>
  );
}
