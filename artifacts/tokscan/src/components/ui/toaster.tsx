import { useToast } from "@/hooks/use-toast"
import { motion, AnimatePresence } from "framer-motion"
import { AlertCircle, CheckCircle2, Info } from "lucide-react"

export function Toaster() {
  const { toasts } = useToast()

  return (
    <div className="fixed bottom-0 right-0 z-50 p-6 flex flex-col gap-3 w-full md:w-auto md:min-w-[350px] md:max-w-[420px] pointer-events-none">
      <AnimatePresence>
        {toasts.map(
          ({ id, title, description, variant, open }) =>
            open && (
              <motion.div
                key={id}
                initial={{ opacity: 0, y: 20, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.95 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                className={`
                  pointer-events-auto flex items-start gap-4 w-full p-4 rounded-xl border shadow-2xl backdrop-blur-xl
                  ${
                    variant === "destructive"
                      ? "bg-destructive/10 border-destructive/30 text-destructive-foreground"
                      : variant === "success"
                      ? "bg-secondary/10 border-secondary/30 text-secondary-foreground"
                      : "bg-card/80 border-border/50 text-foreground"
                  }
                `}
              >
                <div className="mt-1 flex-shrink-0">
                  {variant === "destructive" && <AlertCircle className="w-5 h-5 text-destructive" />}
                  {variant === "success" && <CheckCircle2 className="w-5 h-5 text-secondary" />}
                  {(!variant || variant === "default") && <Info className="w-5 h-5 text-primary" />}
                </div>
                <div className="flex-1 space-y-1">
                  {title && <h3 className="font-display font-bold text-sm tracking-wide">{title}</h3>}
                  {description && <p className="text-sm opacity-90 leading-relaxed font-sans">{description}</p>}
                </div>
              </motion.div>
            )
        )}
      </AnimatePresence>
    </div>
  )
}
