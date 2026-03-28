import { Link } from "wouter";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-background text-foreground">
      <div className="fixed inset-0 overflow-hidden pointer-events-none z-0">
        <div className="absolute top-[20%] left-[20%] w-[60%] h-[60%] rounded-full bg-destructive/10 blur-[120px]" />
      </div>
      
      <div className="max-w-md w-full text-center relative z-10 p-8 bg-card/40 backdrop-blur-xl border border-white/10 rounded-3xl shadow-2xl">
        <div className="flex justify-center mb-6">
          <div className="w-20 h-20 rounded-full bg-destructive/20 flex items-center justify-center border border-destructive/30 shadow-[0_0_30px_rgba(255,0,0,0.2)]">
            <AlertCircle className="w-10 h-10 text-destructive" />
          </div>
        </div>
        
        <h1 className="text-4xl font-display font-bold mb-4">404</h1>
        <p className="text-lg text-muted-foreground mb-8 font-sans">
          The page you're looking for doesn't exist or has been moved.
        </p>
        
        <Link href="/" className="inline-block w-full">
          <Button variant="default" className="w-full">
            Return to Scanner
          </Button>
        </Link>
      </div>
    </div>
  );
}
