#!/usr/bin/env bash
# Build script used by Render (see render.yaml).
set -euo pipefail

# Render's /usr/bin is read-only, so install the pnpm shim into ./bin
# (the version comes from "packageManager" in package.json).
mkdir -p bin
corepack enable --install-directory "$PWD/bin" pnpm
export PATH="$PWD/bin:$PATH"
pnpm --version

pnpm install --frozen-lockfile

# Frontend (React) -> artifacts/<app>/dist/public. APP=social-ocr picks Social OCR.
NODE_ENV=production pnpm --filter "@workspace/${APP:-tokscan}" run build
# Backend (Express) -> artifacts/api-server/dist/index.mjs
NODE_ENV=production pnpm --filter @workspace/api-server run build

# yt-dlp: the primary way TokScan pulls a video's captions
mkdir -p bin
curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux -o bin/yt-dlp \
  && chmod +x bin/yt-dlp \
  || echo "yt-dlp download failed; TokScan will fall back to its other caption strategies"

# ffmpeg: grabs still frames for the MCP connector's on-screen visuals. It
# reads frames straight from TikTok's stream; the video is never saved.
# Skipped if the server already has ffmpeg; the build carries on without it.
if [ ! -x bin/ffmpeg ] && ! command -v ffmpeg >/dev/null 2>&1; then
  curl -fsSL https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz \
    | tar -xJ -C bin --strip-components=2 --wildcards '*/bin/ffmpeg' \
    && chmod +x bin/ffmpeg \
    || echo "ffmpeg download failed; TokScan will return transcripts without visuals"
fi
