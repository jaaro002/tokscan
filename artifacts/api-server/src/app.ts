import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { mountMcp, IS_SOCIAL_OCR } from "./mcp";
import { logger } from "./lib/logger";
import path from "node:path";
import { existsSync } from "node:fs";

const app: Express = express();

// Render (and Replit) sit behind a proxy; this makes req.ip the visitor's IP
// so the per-visitor rate limit works.
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
// Screenshots are bigger than the default 100 KB limit, so this route goes first.
app.use("/api/ocr", express.json({ limit: "12mb" }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// MCP connector for Claude (see src/mcp.ts)
mountMcp(app);

// Serve the built frontend from the same server, so one Render
// web service runs the whole app. (On Replit the frontend is served separately.)
// APP=social-ocr serves Social OCR instead of TokScan.
const staticDir =
  process.env.STATIC_DIR ??
  path.resolve(process.cwd(), "artifacts", IS_SOCIAL_OCR ? "social-ocr" : "tokscan", "dist/public");

if (existsSync(path.join(staticDir, "index.html"))) {
  app.use(express.static(staticDir, { maxAge: "1h", index: false }));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api") || req.path === "/mcp") return next();
    res.sendFile(path.join(staticDir, "index.html"));
  });
  logger.info({ staticDir }, "Serving frontend");
}

export default app;
