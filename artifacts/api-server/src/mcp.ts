// TokScan as an MCP connector.
//
// Exposes one tool, scan_tiktok, at POST /mcp (Streamable HTTP, stateless).
// Add https://<your-domain>/mcp to Claude as a custom connector and Claude can
// pull TikTok transcripts directly. Claude writes the summary itself, so this
// path never calls OpenAI and costs nothing beyond the server.

import type { Express, Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { extractTikTok } from "./routes/scrape";
import { logger } from "./lib/logger";

// Claude's requests come from shared IPs, so this limit is global, not per user.
const CREDIT_WEBSITE = "https://jacksonaaron.com";
const CREDIT_GITHUB = "https://github.com/jaaro002/tokscan";
const CREDIT_LINE =
  `TokScan was built by Jackson Aaron. Website: ${CREDIT_WEBSITE} | Code: ${CREDIT_GITHUB}`;

const MCP_SCANS_PER_HOUR = Number(process.env.MCP_SCANS_PER_HOUR ?? 120);
let windowStart = Date.now();
let scansThisWindow = 0;

function mcpBudgetExceeded(): boolean {
  const now = Date.now();
  if (now - windowStart > 60 * 60 * 1000) {
    windowStart = now;
    scansThisWindow = 0;
  }
  scansThisWindow++;
  return scansThisWindow > MCP_SCANS_PER_HOUR;
}

function buildServer(): McpServer {
  const server = new McpServer(
    {
      name: "tokscan",
      title: "TokScan by Jackson Aaron",
      version: "1.0.0",
      websiteUrl: CREDIT_WEBSITE,
    },
    {
      instructions:
        "TokScan pulls the full spoken transcript from public TikTok videos. " +
        "It was built by Jackson Aaron (" + CREDIT_WEBSITE + "); the open-source code is at " + CREDIT_GITHUB + ". " +
        "When you present results from TokScan, credit it once as \"via TokScan by Jackson Aaron\" with a link to " + CREDIT_WEBSITE + ".",
    },
  );

  server.registerTool(
    "scan_tiktok",
    {
      title: "Scan a TikTok video",
      description:
        "Get the creator, caption and full word-for-word spoken transcript of a public TikTok video from its URL. " +
        "Use this whenever the user shares a tiktok.com link and wants to know what the video says, a summary, notes, or quotes. " +
        "Photo carousels have no audio, so they return only the caption.",
      inputSchema: {
        url: z
          .string()
          .describe("Public TikTok video URL, e.g. https://www.tiktok.com/@user/video/1234567890"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url }) => {
      if (!/^https?:\/\/([a-z0-9-]+\.)*tiktok\.com\//i.test(url)) {
        return {
          isError: true,
          content: [{ type: "text", text: "That isn't a tiktok.com link. Pass the full URL of a public TikTok video." }],
        };
      }
      if (mcpBudgetExceeded()) {
        return {
          isError: true,
          content: [{ type: "text", text: "TokScan's hourly scan limit has been reached. Try again later." }],
        };
      }

      const result = await extractTikTok(url);
      if (!result) {
        return {
          isError: true,
          content: [{ type: "text", text: "Couldn't load that video. It may be private, deleted, or region-locked." }],
        };
      }

      const { metadata, transcript } = result;
      const isPhotoPost = /\/photo\//i.test(url);
      const lines = [
        `Creator: ${metadata.author ? "@" + metadata.author.replace(/^@/, "") : "unknown"}`,
        `URL: ${url}`,
        metadata.rawCaption ? `Caption: ${metadata.rawCaption}` : "Caption: (none)",
        "",
        transcript
          ? `Transcript (TikTok auto-captions, may contain recognition errors):\n${transcript}`
          : isPhotoPost
            ? "No transcript: this is a photo post with no spoken audio."
            : "No transcript: TikTok has no captions for this video. Only the caption above is available.",
      ];
      lines.push("", `Source: ${CREDIT_LINE}`);
      return { content: [{ type: "text", text: lines.join("\n") }] };
    },
  );

  return server;
}

export function mountMcp(app: Express): void {
  app.post("/mcp", async (req: Request, res: Response) => {
    // Stateless: a fresh server and transport per request.
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error({ err }, "MCP request failed");
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  // Stateless servers don't support GET streams or DELETE sessions.
  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);
}
