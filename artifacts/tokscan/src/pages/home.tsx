import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useScrapeTikTok } from "@workspace/api-client-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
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
  Images,
  Mic,
} from "lucide-react";

function isSlideshowUrl(url: string): boolean {
  return /tiktok\.com\/@[^/]+\/photo\//i.test(url);
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [fullTextOpen, setFullTextOpen] = useState(false);
  const { toast } = useToast();

  const { mutate, isPending, data, error } = useScrapeTikTok({
    mutation: {
      onSuccess: () => {
        setFullTextOpen(false);
        toast({
          title: "Scan Complete",
          description: "Successfully extracted TikTok content.",
          variant: "success" as any,
        });
      },
      onError: (err: any) => {
        toast({
          title: "Scan Failed",
          description:
            err?.response?.data?.error ||
            err.message ||
            "Failed to parse TikTok URL",
          variant: "destructive",
        });
      },
    },
  });

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    mutate({ data: { url: url.trim() } });
  };

  const slideshowWarning = isSlideshowUrl(url);
  const transcript = data?.transcript ?? null;
  const rawCaption = [data?.description, data?.rawCaption]
    .filter(Boolean)
    .join("\n\n")
    .trim();
  const hasTranscript = !!transcript && transcript.length > 10;
  const hasMeaningfulFullText = !!(transcript || rawCaption);

  return (
    <div className="min-h-screen relative flex flex-col">
      {/* Background Ambience */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none z-0">
        <div
          className="absolute top-[-20%] left-[-10%] w-[70%] h-[70%] rounded-full bg-primary/15 blur-[140px] opacity-70 animate-pulse"
          style={{ animationDuration: "8s" }}
        />
        <div
          className="absolute bottom-[-20%] right-[-10%] w-[70%] h-[70%] rounded-full bg-secondary/15 blur-[140px] opacity-70 animate-pulse"
          style={{ animationDuration: "12s", animationDelay: "2s" }}
        />
      </div>

      <main className="flex-1 w-full max-w-4xl mx-auto px-6 py-20 relative z-10 flex flex-col items-center">
        {/* Header Section */}
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: "easeOut" }}
          className="text-center mb-12"
        >
          <div className="inline-flex items-center justify-center p-2 mb-6 rounded-2xl bg-white/5 backdrop-blur-md border border-white/10 shadow-xl">
            <Sparkles className="w-5 h-5 text-secondary mr-2" />
            <span className="text-xs font-bold uppercase tracking-widest text-foreground/80 font-display">
              AI-Powered Extraction
            </span>
          </div>
          <h1 className="text-5xl md:text-7xl font-display font-extrabold tracking-tight mb-4">
            <span className="text-primary drop-shadow-[0_0_30px_rgba(255,45,85,0.4)]">
              Tok
            </span>
            <span className="text-secondary drop-shadow-[0_0_30px_rgba(105,201,208,0.4)]">
              Scan
            </span>
          </h1>
          <p className="text-lg md:text-xl text-muted-foreground font-sans tracking-wide uppercase">
            Paste a link. Get the story.
          </p>
        </motion.div>

        {/* Search Form */}
        <motion.form
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.5, delay: 0.1 }}
          onSubmit={onSubmit}
          className="w-full relative group"
        >
          <div className="absolute inset-0 bg-gradient-to-r from-primary/20 to-secondary/20 rounded-2xl blur-xl group-focus-within:opacity-100 opacity-50 transition-opacity duration-500" />
          <div className="relative flex items-center">
            <div className="absolute left-6 text-muted-foreground">
              <Link2 className="w-6 h-6" />
            </div>
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.tiktok.com/@user/video/123..."
              className="pl-16 pr-36 h-16 md:h-20 text-base md:text-lg bg-black/60 border-white/10 focus-visible:border-primary/50 shadow-2xl"
              disabled={isPending}
            />
            <Button
              type="submit"
              disabled={!url.trim() || isPending}
              className="absolute right-2 h-12 md:h-16 px-6 md:px-8 text-base tracking-wide"
            >
              {isPending ? (
                <>
                  <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                  Scanning
                </>
              ) : (
                "Scan URL"
              )}
            </Button>
          </div>
        </motion.form>

        {/* Slideshow warning — shown when URL looks like a photo/carousel post */}
        <AnimatePresence>
          {slideshowWarning && (
            <motion.div
              initial={{ opacity: 0, y: -8, height: 0 }}
              animate={{ opacity: 1, y: 0, height: "auto" }}
              exit={{ opacity: 0, y: -8, height: 0 }}
              transition={{ duration: 0.25 }}
              className="w-full mt-4 overflow-hidden"
            >
              <div className="flex items-start gap-3 px-5 py-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="text-sm leading-relaxed">
                  <span className="font-bold">Slideshow / carousel post detected.</span>{" "}
                  TikTok does not expose individual slide text via public metadata, so the summary will be based on the overall caption only — not each slide's content. Results may be limited.
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Hint text below input */}
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3 }}
          className="mt-3 text-xs text-muted-foreground/60 flex items-center gap-1.5"
        >
          <Video className="w-3.5 h-3.5" />
          Works best with video posts &nbsp;·&nbsp;
          <Images className="w-3.5 h-3.5" />
          Carousel/slideshow results may be limited
        </motion.p>

        {/* Loading State */}
        <AnimatePresence mode="wait">
          {isPending && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="w-full mt-16 flex flex-col items-center justify-center space-y-6"
            >
              <div className="relative w-24 h-24">
                <div className="absolute inset-0 border-4 border-primary/20 rounded-full" />
                <div className="absolute inset-0 border-4 border-primary rounded-full border-t-transparent animate-spin" />
                <div className="absolute inset-0 flex items-center justify-center">
                  <Video className="w-8 h-8 text-secondary animate-pulse" />
                </div>
              </div>
              <p className="font-display font-bold text-xl text-primary animate-pulse tracking-widest uppercase">
                Extracting Magic...
              </p>
            </motion.div>
          )}

          {/* Results State */}
          {!isPending && data && (
            <motion.div
              initial={{ opacity: 0, y: 40 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, type: "spring", bounce: 0.4 }}
              className="w-full mt-16 bg-card/60 backdrop-blur-2xl border border-white/10 rounded-3xl p-6 md:p-10 shadow-2xl shadow-black"
            >
              <div className="flex flex-col md:flex-row gap-8 items-start">
                {/* Thumbnail */}
                {data.thumbnail ? (
                  <div className="relative group shrink-0">
                    <div className="absolute inset-0 bg-primary/20 rounded-2xl blur-lg group-hover:bg-primary/40 transition-colors" />
                    <img
                      src={`/api/proxy-image?url=${encodeURIComponent(data.thumbnail)}`}
                      alt="TikTok Thumbnail"
                      className="relative w-32 h-32 md:w-48 md:h-48 object-cover rounded-2xl border-2 border-white/10 shadow-xl"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src =
                          data.thumbnail || "";
                      }}
                    />
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="absolute bottom-3 right-3 bg-black/80 p-2 rounded-lg backdrop-blur hover:bg-primary text-white transition-colors"
                      title="Open on TikTok"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  </div>
                ) : (
                  <div className="w-32 h-32 md:w-48 md:h-48 rounded-2xl bg-black/50 border border-white/5 flex items-center justify-center shrink-0">
                    <Video className="w-12 h-12 text-muted-foreground/50" />
                  </div>
                )}

                {/* Meta Info */}
                <div className="flex flex-col flex-1 gap-4 w-full">
                  <div>
                    <h2 className="text-3xl md:text-4xl font-display font-bold text-foreground mb-2">
                      {data.author ? `@${data.author}` : "Unknown Creator"}
                    </h2>
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="px-3 py-1 rounded-full bg-secondary/10 border border-secondary/30 text-secondary text-xs font-bold uppercase tracking-wider">
                        {data.source} source
                      </span>
                      {data.title && (
                        <span className="text-sm text-muted-foreground line-clamp-1">
                          {data.title}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Summary Block */}
                  <div className="mt-2 bg-black/40 border border-white/5 rounded-2xl p-6 relative overflow-hidden">
                    <div className="absolute top-0 left-0 w-1 h-full bg-gradient-to-b from-primary to-secondary" />
                    <h3 className="flex items-center gap-2 text-sm font-bold text-muted-foreground uppercase tracking-widest mb-3">
                      <FileText className="w-4 h-4 text-primary" /> AI Summary
                    </h3>
                    <p className="text-lg md:text-xl text-foreground/90 leading-relaxed font-sans font-medium">
                      {data.summary}
                    </p>
                  </div>
                </div>
              </div>

              {/* Full Text Expand */}
              {hasMeaningfulFullText && (
                <div className="mt-8 pt-8 border-t border-white/10">
                  <button
                    type="button"
                    onClick={() => setFullTextOpen((v) => !v)}
                    className="w-full flex items-center justify-between text-left group"
                  >
                    <span className="flex items-center gap-2 font-display font-bold text-lg text-foreground group-hover:text-primary transition-colors">
                      {hasTranscript ? (
                        <Mic className="w-5 h-5 text-secondary" />
                      ) : (
                        <FileText className="w-5 h-5 text-primary" />
                      )}
                      {hasTranscript ? "Full Video Transcript" : "Full Caption Text"}
                      {hasTranscript && (
                        <span className="ml-1 px-2 py-0.5 rounded-full bg-secondary/10 border border-secondary/30 text-secondary text-xs font-bold uppercase tracking-wider">
                          Whisper AI
                        </span>
                      )}
                    </span>
                    <motion.div
                      animate={{ rotate: fullTextOpen ? 180 : 0 }}
                      transition={{ duration: 0.25 }}
                    >
                      <ChevronDown className="w-5 h-5 text-muted-foreground group-hover:text-primary transition-colors" />
                    </motion.div>
                  </button>

                  <AnimatePresence initial={false}>
                    {fullTextOpen && (
                      <motion.div
                        key="full-text"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.3, ease: "easeInOut" }}
                        className="overflow-hidden"
                      >
                        <div className="mt-4 space-y-4">
                          {/* Transcript block */}
                          {hasTranscript && (
                            <div className="bg-black/60 border border-secondary/20 rounded-xl p-5">
                              <p className="text-xs font-bold text-secondary uppercase tracking-widest mb-3 flex items-center gap-1.5">
                                <Mic className="w-3.5 h-3.5" /> Audio Transcript
                              </p>
                              <p className="text-sm text-foreground/80 font-sans whitespace-pre-wrap leading-relaxed">
                                {transcript}
                              </p>
                            </div>
                          )}
                          {/* Raw caption block */}
                          {rawCaption && (
                            <div className="bg-black/60 border border-white/5 rounded-xl p-5">
                              <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-3 flex items-center gap-1.5">
                                <FileText className="w-3.5 h-3.5" /> Original Caption
                              </p>
                              <p className="text-sm text-foreground/60 font-sans whitespace-pre-wrap leading-relaxed">
                                {rawCaption}
                              </p>
                            </div>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}
