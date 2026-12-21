# TokScan

Paste a public TikTok link and get back the creator, an AI summary grounded in what was actually said, and the full word-for-word transcript.

Built by [Jackson Aaron](https://jacksonaaron.com) with Claude and Replit. Live at [tokscan.onrender.com](https://tokscan.onrender.com).

## How it works

1. The Express backend fetches the TikTok page and oEmbed data for the title, creator and thumbnail.
2. It pulls the video's captions. TikTok auto-generates `.vtt` subtitle files for most videos; TokScan tries yt-dlp first, then looks for the subtitle links in the page's own JSON, then falls back to TikTok's mobile API.
3. The timestamps are stripped to leave the plain spoken text.
4. OpenAI writes a short summary from the full transcript (or says clearly when only the caption was available).

Photo carousels have no audio, so the app warns that video posts work best.

## Stack

- Frontend: React + Vite + Tailwind (`artifacts/tokscan`)
- Backend: Express 5 on Node.js (`artifacts/api-server`)
- pnpm workspace monorepo, TypeScript throughout

## Run it yourself

Requires Node 24 and pnpm 10.

```bash
pnpm install
pnpm --filter @workspace/tokscan run build
pnpm --filter @workspace/api-server run build
OPENAI_API_KEY=sk-... PORT=8080 node artifacts/api-server/dist/index.mjs
```

Then open http://localhost:8080. The backend serves the built frontend.

## Deploy on Render

The repo includes a `render.yaml` blueprint. In Render, choose **New > Blueprint**, pick this repo, and enter your `OPENAI_API_KEY` when asked.

Environment variables:

| Name | Required | Default | What it does |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | yes | | Your OpenAI key. Never commit it. |
| `OPENAI_MODEL` | no | `gpt-5.2` | Model used for summaries |
| `RATE_LIMIT_PER_HOUR` | no | `15` | Scans allowed per visitor per hour |

## Use TokScan inside Claude (MCP connector)

TokScan also runs as an MCP server at `/mcp`, with one tool, `scan_tiktok(url)`, that returns the creator, caption and full transcript. Claude writes the summary itself, so this path makes no OpenAI calls.

To add it: in Claude, open **Settings > Connectors**, choose **Add custom connector**, and enter `https://tokscan.onrender.com/mcp`. Then paste a TikTok link in any chat and ask what it says.

The connector shares a global limit of `MCP_SCANS_PER_HOUR` scans (default 120).
