#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${DISCORD_BOT_DIR:-$HOME/discord-bot}"
SERVICE_NAME="${DISCORD_BOT_SERVICE:-discordbot}"
BRANCH="${DISCORD_BOT_BRANCH:-main}"

cd "$REPO_DIR"

git fetch origin "$BRANCH" --quiet
LOCAL="$(git rev-parse HEAD)"
REMOTE="$(git rev-parse "origin/$BRANCH")"

if [ "$LOCAL" = "$REMOTE" ]; then
  exit 0
fi

PKG_CHANGED="$(git diff --name-only "$LOCAL" "$REMOTE" -- package.json package-lock.json || true)"

echo "[$(date -Is)] Cap nhat discord-bot: ${LOCAL:0:7} -> ${REMOTE:0:7}"
git reset --hard "origin/$BRANCH"

if [ -n "$PKG_CHANGED" ]; then
  echo "[$(date -Is)] package.json thay doi -> cai lai dependencies..."
  npm install --omit=dev --no-audit --no-fund
fi

sudo systemctl restart "$SERVICE_NAME"
echo "[$(date -Is)] Da khoi dong lai $SERVICE_NAME thanh cong!"
