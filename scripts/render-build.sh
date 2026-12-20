#!/usr/bin/env bash
# Build script used by Render (see render.yaml).
set -euo pipefail

corepack enable
pnpm install --frozen-lockfile

# Frontend (React) -> artifacts/tokscan/dist/public
NODE_ENV=production pnpm --filter @workspace/tokscan run build
# Backend (Express) -> artifacts/api-server/dist/index.mjs
NODE_ENV=production pnpm --filter @workspace/api-server run build

# yt-dlp: the primary way TokScan pulls a video's captions
mkdir -p bin
curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux -o bin/yt-dlp \
  && chmod +x bin/yt-dlp \
  || echo "yt-dlp download failed; TokScan will fall back to its other caption strategies"
