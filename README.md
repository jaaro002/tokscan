# TokScan

Paste a public link from any social platform and get back what the post says, what is said in the video, and what its images show, ready for your AI chat.

Built by [Jackson Aaron](https://jacksonaaron.com) with Claude and Replit. Live at [tokscan.onrender.com](https://tokscan.onrender.com).

## How it works

1. TokScan works out the platform from the link, following short links first.
2. It reads the post with that platform's best public source:

| Platform | Source |
| --- | --- |
| TikTok | Page data, oEmbed, yt-dlp, mobile API |
| YouTube, Vimeo, Twitch, Facebook video and other video sites | yt-dlp |
| Instagram | Public embed page, then yt-dlp for reels |
| X | FxTwitter's public API, then X's embed service |
| Bluesky, Mastodon | Their public APIs |
| Reddit | Public JSON, with the top five comments |
| Threads, LinkedIn, Pinterest, articles, anything else | The page's own preview data and text |

3. For videos, it uses the platform's captions. If there are none, OpenAI turns the sound into text, within a daily limit.
4. Images, or still frames from a video, are shrunk and passed along. Videos are never saved.
5. On the website, OpenAI writes a summary that includes what the images show, and one button copies everything for Claude, ChatGPT or any other chat.

**Limits:** public posts only. Instagram, Facebook, LinkedIn, Reddit and sometimes YouTube turn away servers that aren't signed in, so some public links will still fail; TokScan says so instead of guessing.

**Safety:** links to private or internal network addresses are refused, on every redirect. yt-dlp runs only on known platforms.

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

Run the tests with `pnpm --filter @workspace/api-server test`.

## Social OCR

A second app on the same engine (`artifacts/social-ocr`). Paste a link, or add up to six screenshots when a post is private or its site blocks servers. It returns what the post says, what it shares, and the exact words inside its pictures, with one button to copy it all into an AI chat. It also serves the MCP tools at `/mcp`.

To deploy it beside TokScan: in Render, choose **New > Blueprint**, pick this repo, set the Blueprint Path to `render.social-ocr.yaml`, and enter a `GEMINI_API_KEY`.

| Name | Default | What it does |
| --- | --- | --- |
| `APP` | `tokscan` | `social-ocr` builds and serves Social OCR |
| `GEMINI_API_KEY` | | Uses Google Gemini instead of OpenAI, in either app |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Main Gemini model |
| `GEMINI_FALLBACK_MODEL` | `gemini-3.8-flash` | Used when the main one is busy, slow or out of quota |
| `OCR_MAX_IMAGES` | `8` | Most images read per scan |

On Gemini's free tier, Google may use what is sent to improve its products, and people may review it. Turn on billing for the key before inviting others to upload screenshots.

## Deploy on Render

The repo includes a `render.yaml` blueprint. In Render, choose **New > Blueprint**, pick this repo, and enter your `OPENAI_API_KEY` when asked.

Environment variables:

| Name | Required | Default | What it does |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | yes | | Your OpenAI key. Never commit it. |
| `OPENAI_MODEL` | no | `gpt-5.2` | Model used for summaries |
| `RATE_LIMIT_PER_HOUR` | no | `15` | Scans allowed per visitor per hour |
| `SUMMARY_IMAGES` | no | `4` | Most images sent to OpenAI for each website summary |
| `TRANSCRIBE_MODEL` | no | `gpt-4o-mini-transcribe` | Speech-to-text model for videos with no captions |
| `TRANSCRIBE_MAX_MINUTES` | no | `10` | Longest stretch of one video turned into text |
| `TRANSCRIBE_MINUTES_PER_DAY` | no | `60` | Daily speech-to-text limit across all visitors; `0` turns it off |
| `MAX_VIDEO_FRAMES` | no | `8` | Most still frames taken per video |
| `MAX_CAROUSEL_IMAGES` | no | `12` | Most images taken per post |
| `FFMPEG_PATH` | no | `./bin/ffmpeg`, then `ffmpeg` | Where to find ffmpeg |

## Use TokScan inside Claude (MCP connector)

TokScan also runs as an MCP server at `/mcp`. Its tool, `scan_link(url, include_visuals?)`, returns the creator, post text, transcript and images, which Claude reads directly. Pass `include_visuals: false` for a faster, text-only scan. The original `scan_tiktok` tool still works.

Claude writes the summary itself, so the only OpenAI cost here is speech-to-text for videos with no captions. Video frames are evenly spaced, so text that appears briefly between two of them can be missed.

To add it: in Claude, open **Settings > Connectors**, choose **Add custom connector**, and enter `https://tokscan.onrender.com/mcp`. Then paste any link in a chat and ask what it says. If you added TokScan before `scan_link` existed, disconnect and reconnect it so Claude sees the new tool.

The connector shares a global limit of `MCP_SCANS_PER_HOUR` scans (default 120).
