import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useScrapeTikTok } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import {
  Loader2,
  Link2,
  Sparkles,
  ChevronDown,
  Video,
  FileText,
  ExternalLink,
  AlertTriangle,
  Copy,
  Mic,
  History,
} from "lucide-react";

export default function Home() {
  const [url, setUrl] = useState("");
  const [fullTextOpen, setFullTextOpen] = useState(false);
  const [scannedUrl, setScannedUrl] = useState("");
  const { toast } = useToast();

  const { mutate, isPending, data, error } = useScrapeTikTok({
    mutation: {
      onSuccess: () => {
        setFullTextOpen(false);
        toast({
          title: "Extraction Complete",
          description: "Your link is ready to read or copy.",
        });
      },
      onError: (err: any) => {
        toast({
          title: "Extraction Failed",
          description:
            err?.data?.error ||
            err.message ||
            "Couldn't read that link",
          variant: "destructive",
        });
      },
    },
  });

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setScannedUrl(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`);
    mutate({ data: { url: url.trim() } });
  };

  const copyForChat = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.chatText);
      toast({ title: "Copied", description: "Paste it into Claude, ChatGPT or any other chat." });
    } catch {
      toast({ title: "Couldn't copy", description: "Your browser blocked the clipboard.", variant: "destructive" });
    }
  };

  const transcript = data?.transcript ?? null;
  const rawCaption = (data?.rawCaption ?? "").trim();
  const hasTranscript = !!transcript && transcript.length > 10;
  const hasMeaningfulFullText = !!(transcript || rawCaption);

  return (
    <div className="min-h-screen relative flex flex-col" style={{ backgroundColor: "#0a0a0f" }}>
      {/* Background — single centered teal radial glow at top */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none z-0">
        <div
          style={{
            position: "absolute",
            top: "-15%",
            left: "50%",
            transform: "translateX(-50%)",
            width: "80%",
            height: "60%",
            borderRadius: "50%",
            background: "radial-gradient(ellipse at center, rgba(0,180,170,0.18) 0%, rgba(0,130,120,0.08) 40%, transparent 70%)",
            filter: "blur(60px)",
          }}
        />
      </div>

      <main className="flex-1 w-full max-w-3xl mx-auto px-6 py-24 relative z-10 flex flex-col items-center">

        {/* Hero Section */}
        <motion.div
          initial={{ opacity: 0, y: -24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: "easeOut" }}
          className="text-center mb-14"
        >
          {/* Badge pill */}
          <div className="inline-flex items-center gap-2 px-4 py-2 mb-8 rounded-full border"
            style={{
              background: "rgba(0,212,200,0.06)",
              borderColor: "rgba(0,212,200,0.2)",
            }}
          >
            <Sparkles className="w-3.5 h-3.5" style={{ color: "#00d4c8" }} />
            <span className="text-xs font-semibold uppercase tracking-widest" style={{ color: "#00d4c8", fontFamily: "Inter, sans-serif" }}>
              AI Powered Extraction
            </span>
          </div>

          {/* Headline */}
          <h1 className="font-display font-extrabold tracking-tight leading-tight mb-5">
            <span className="block text-white" style={{ fontSize: "clamp(2rem, 5.5vw, 3.5rem)", whiteSpace: "nowrap" }}>Don't watch it.</span>
            <span className="block" style={{ fontSize: "clamp(2rem, 5.5vw, 3.5rem)", whiteSpace: "nowrap" }}>
              <span style={{ color: "#00d4c8" }}>Summarize</span>
              {" "}
              <span style={{ color: "#ff6b6b" }}>it.</span>
            </span>
          </h1>

          {/* Subheadline */}
          <p style={{ color: "rgba(255,255,255,0.45)", fontSize: "1.05rem", fontWeight: 400 }}>
            Paste any social media link and get what it says, shares and shows, ready for your AI chat.
          </p>
        </motion.div>

        {/* URL Input Bar */}
        <motion.form
          initial={{ opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.5, delay: 0.15 }}
          onSubmit={onSubmit}
          className="w-full mb-4"
        >
          <div
            className="relative flex items-center w-full"
            style={{
              background: "rgba(255,255,255,0.04)",
              border: "1px solid rgba(255,255,255,0.09)",
              borderRadius: "9999px",
              backdropFilter: "blur(12px)",
              boxShadow: "0 0 0 0 transparent",
              transition: "box-shadow 0.25s",
            }}
            onFocusCapture={(e) => {
              (e.currentTarget as HTMLDivElement).style.boxShadow = "0 0 0 2px rgba(0,212,200,0.35)";
              (e.currentTarget as HTMLDivElement).style.borderColor = "rgba(0,212,200,0.4)";
            }}
            onBlurCapture={(e) => {
              (e.currentTarget as HTMLDivElement).style.boxShadow = "0 0 0 0 transparent";
              (e.currentTarget as HTMLDivElement).style.borderColor = "rgba(255,255,255,0.09)";
            }}
          >
            <div className="absolute left-6 flex items-center pointer-events-none">
              <Link2 className="w-5 h-5" style={{ color: "rgba(255,255,255,0.3)" }} />
            </div>
            <input
              type="text"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              aria-label="Link to scan"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Paste a link from any platform"
              disabled={isPending}
              style={{
                flex: 1,
                background: "transparent",
                border: "none",
                outline: "none",
                paddingLeft: "3.25rem",
                paddingRight: "9rem",
                paddingTop: "1.15rem",
                paddingBottom: "1.15rem",
                fontSize: "0.95rem",
                color: "rgba(255,255,255,0.85)",
                fontFamily: "Inter, sans-serif",
              }}
            />
            <button
              type="submit"
              disabled={!url.trim() || isPending}
              style={{
                position: "absolute",
                right: "0.35rem",
                height: "calc(100% - 0.7rem)",
                padding: "0 1.6rem",
                borderRadius: "9999px",
                background: isPending || !url.trim()
                  ? "rgba(255,107,107,0.35)"
                  : "linear-gradient(135deg, #ff6b6b 0%, #ff4757 100%)",
                border: "none",
                color: "white",
                fontWeight: 600,
                fontSize: "0.9rem",
                fontFamily: "Inter, sans-serif",
                cursor: !url.trim() || isPending ? "not-allowed" : "pointer",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                transition: "opacity 0.2s",
                letterSpacing: "0.01em",
                whiteSpace: "nowrap",
              }}
            >
              {isPending ? (
                <>
                  <Loader2 style={{ width: 16, height: 16, animation: "spin 1s linear infinite" }} />
                  Extracting…
                </>
              ) : (
                "Summarize"
              )}
            </button>
          </div>
        </motion.form>

        {/* Hint */}
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.35 }}
          className="flex items-center justify-center flex-wrap gap-2 text-xs text-center mb-16"
          style={{ color: "rgba(255,255,255,0.45)" }}
        >
          TikTok, YouTube, Instagram, X, Reddit, Facebook, Threads, LinkedIn, Bluesky and more. Public posts only.
        </motion.p>

        {/* Loading State */}
        <AnimatePresence mode="wait">
          {isPending && (
            <motion.div
              key="loading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="w-full flex flex-col items-center gap-6 py-12"
            >
              <div className="relative w-20 h-20">
                <div className="absolute inset-0 rounded-full" style={{ border: "2px solid rgba(0,212,200,0.12)" }} />
                <div
                  className="absolute inset-0 rounded-full"
                  style={{
                    border: "2px solid transparent",
                    borderTopColor: "#00d4c8",
                    animation: "spin 0.9s linear infinite",
                  }}
                />
                <div className="absolute inset-0 flex items-center justify-center">
                  <Sparkles className="w-7 h-7" style={{ color: "#00d4c8", opacity: 0.8 }} />
                </div>
              </div>
              <p className="font-display font-bold text-lg uppercase tracking-widest" style={{ color: "#00d4c8" }}>
                Extracting…
              </p>
            </motion.div>
          )}

          {/* Results */}
          {!isPending && data && (
            <motion.div
              key="results"
              initial={{ opacity: 0, y: 30 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, type: "spring", bounce: 0.3 }}
              className="w-full"
            >
              {/* Section label */}
              <div className="flex items-center gap-2 mb-5">
                <History className="w-4 h-4" style={{ color: "rgba(255,255,255,0.35)" }} />
                <span className="text-xs font-semibold uppercase tracking-widest" style={{ color: "rgba(255,255,255,0.35)" }}>
                  Extraction Result
                </span>
              </div>

              {/* Result card */}
              <div
                className="w-full rounded-2xl p-6 md:p-8"
                style={{
                  background: "rgba(255,255,255,0.035)",
                  border: "1px solid rgba(255,255,255,0.07)",
                  backdropFilter: "blur(20px)",
                }}
              >
                <div className="flex flex-col md:flex-row gap-7 items-start">
                  {/* Thumbnail */}
                  {data.thumbnail ? (
                    <div className="relative shrink-0 group">
                      <img
                        src={data.thumbnail}
                        alt={`Cover image from the ${data.platform} post`}
                        className="w-28 h-28 md:w-40 md:h-40 object-cover rounded-xl"
                        style={{ border: "1px solid rgba(255,255,255,0.08)" }}
                      />
                      <a
                        href={scannedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="absolute bottom-2 right-2 p-1.5 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity"
                        style={{ background: "rgba(0,0,0,0.75)" }}
                        title="Open the original"
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-white" />
                      </a>
                    </div>
                  ) : (
                    <div
                      className="w-28 h-28 md:w-40 md:h-40 rounded-xl flex items-center justify-center shrink-0"
                      style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.06)" }}
                    >
                      <Video className="w-10 h-10" style={{ color: "rgba(255,255,255,0.2)" }} />
                    </div>
                  )}

                  {/* Meta + Summary */}
                  <div className="flex flex-col flex-1 gap-5 min-w-0">
                    <div>
                      <h2 className="font-display font-bold text-white mb-1.5" style={{ fontSize: "1.45rem" }}>
                        {data.author || data.title || data.platform}
                      </h2>
                      <p className="text-xs font-semibold uppercase tracking-widest mb-1.5" style={{ color: "#00d4c8" }}>
                        {data.platform}
                      </p>
                      {data.author && data.title && (
                        <p className="text-sm line-clamp-1" style={{ color: "rgba(255,255,255,0.4)" }}>
                          {data.title}
                        </p>
                      )}
                    </div>

                    {/* Summary block */}
                    <div
                      className="relative rounded-xl p-5 overflow-hidden"
                      style={{
                        background: "rgba(0,0,0,0.35)",
                        border: "1px solid rgba(255,255,255,0.05)",
                      }}
                    >
                      {/* Left accent bar */}
                      <div
                        className="absolute top-0 left-0 w-[3px] h-full rounded-l-xl"
                        style={{ background: "linear-gradient(180deg, #00d4c8 0%, rgba(0,212,200,0.2) 100%)" }}
                      />
                      <div className="pl-3">
                        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest mb-3"
                          style={{ color: "#00d4c8" }}
                        >
                          <Sparkles className="w-3.5 h-3.5" /> AI Summary
                        </p>
                        <p className="text-base leading-relaxed whitespace-pre-wrap" style={{ color: "rgba(255,255,255,0.85)" }}>
                          {data.summary}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {data.notes.length > 0 && (
                  <ul className="mt-5 space-y-1.5 text-sm" style={{ color: "rgba(251,191,36,0.9)" }}>
                    {data.notes.map((note) => (
                      <li key={note} className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        {note}
                      </li>
                    ))}
                  </ul>
                )}

                <button
                  type="button"
                  onClick={copyForChat}
                  className="mt-6 w-full md:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-full text-sm font-semibold"
                  style={{ background: "#00d4c8", color: "#0a0a0f" }}
                >
                  <Copy className="w-4 h-4" /> Copy for your AI chat
                </button>

                {/* Full text expand */}
                {hasMeaningfulFullText && (
                  <div className="mt-7 pt-7" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                    <button
                      type="button"
                      onClick={() => setFullTextOpen((v) => !v)}
                      className="w-full flex items-center justify-between text-left group"
                    >
                      <span className="flex items-center gap-2 font-display font-bold" style={{ fontSize: "1rem", color: "rgba(255,255,255,0.85)" }}>
                        <Mic className="w-4.5 h-4.5" style={{ color: "#00d4c8" }} />
                        Full Text
                        {hasTranscript && (
                          <span
                            className="ml-1 px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider"
                            style={{
                              background: "rgba(0,212,200,0.1)",
                              border: "1px solid rgba(0,212,200,0.25)",
                              color: "#00d4c8",
                            }}
                          >
                            {data.transcriptSource === "captions" ? "Captions" : "Speech to text"}
                          </span>
                        )}
                      </span>
                      <motion.div
                        animate={{ rotate: fullTextOpen ? 180 : 0 }}
                        transition={{ duration: 0.22 }}
                      >
                        <ChevronDown className="w-5 h-5" style={{ color: "rgba(255,255,255,0.3)" }} />
                      </motion.div>
                    </button>

                    <AnimatePresence initial={false}>
                      {fullTextOpen && (
                        <motion.div
                          key="full-text"
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.28, ease: "easeInOut" }}
                          className="overflow-hidden"
                        >
                          <div className="mt-5 space-y-4">
                            {hasTranscript && (
                              <div
                                className="relative rounded-xl p-5 overflow-hidden"
                                style={{
                                  background: "rgba(0,0,0,0.4)",
                                  border: "1px solid rgba(0,212,200,0.15)",
                                }}
                              >
                                <div
                                  className="absolute top-0 left-0 w-[3px] h-full rounded-l-xl"
                                  style={{ background: "#00d4c8" }}
                                />
                                <div className="pl-3">
                                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest mb-3"
                                    style={{ color: "#00d4c8" }}
                                  >
                                    <Mic className="w-3.5 h-3.5" /> Everything Said in This Video
                                  </p>
                                  <p className="text-sm leading-relaxed whitespace-pre-wrap" style={{ color: "rgba(255,255,255,0.75)" }}>
                                    {transcript}
                                  </p>
                                </div>
                              </div>
                            )}
                            {rawCaption && (
                              <div
                                className="relative rounded-xl p-5 overflow-hidden"
                                style={{
                                  background: "rgba(0,0,0,0.3)",
                                  border: "1px solid rgba(255,255,255,0.05)",
                                }}
                              >
                                <div
                                  className="absolute top-0 left-0 w-[3px] h-full rounded-l-xl"
                                  style={{ background: "rgba(255,255,255,0.15)" }}
                                />
                                <div className="pl-3">
                                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest mb-3"
                                    style={{ color: "rgba(255,255,255,0.4)" }}
                                  >
                                    <FileText className="w-3.5 h-3.5" /> Post Text
                                  </p>
                                  <p className="text-sm leading-relaxed whitespace-pre-wrap" style={{ color: "rgba(255,255,255,0.5)" }}>
                                    {rawCaption}
                                  </p>
                                </div>
                              </div>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <footer
        className="relative z-10 w-full text-center text-xs pb-8 pt-4"
        style={{ color: "rgba(255,255,255,0.35)" }}
      >
        Built by{" "}
        <a href="https://jacksonaaron.com" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-white">
          Jackson Aaron
        </a>
        <span className="mx-2" style={{ color: "rgba(255,255,255,0.15)" }}>·</span>
        <a href="https://github.com/jaaro002/tokscan" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-white">
          Code on GitHub
        </a>
      </footer>

      <style>{`
        html, body { overflow-x: clip; }
        @keyframes spin { to { transform: rotate(360deg); } }
        input::placeholder { color: rgba(255,255,255,0.22); }
        input:focus { outline: none; }
      `}</style>
    </div>
  );
}
